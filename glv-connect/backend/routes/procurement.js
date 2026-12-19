"use strict";

const express = require("express");
const fechaLocal = require("../utils/fechaLocal");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");
const M = require("../services/money");
const importCosting = require("../services/importCosting");
const toleranciaMerma = require("../services/toleranciaMerma");
const { cifrasDelCuerpo, topeLimite } = require("./_helpers");

// GOS-65 · POR QUÉ NO SE REDONDEA POR LÍNEA
//
// Mi primera versión de este arreglo usaba `M.lineTotal` por línea y sumaba los
// totales redondeados. Medido, eso CAMBIA el total: cuatro líneas que al final
// dan 33,35 pasan a dar 33,37.
//
// Redondear por línea o al final es una política CONTABLE, no una decisión
// técnica, y el dueño pidió no asumir reglas de negocio sin preguntar. El
// sistema venía redondeando al final, así que se conserva: los productos se
// suman a escala 6 —exacto, sin punto flotante— y se redondea una sola vez con
// el exponente de la moneda.
//
// Queda como pregunta en docs/COLA_DE_TRABAJO.md: una factura normalmente
// redondea por línea, y si su contador lo quiere así, el cambio es de una
// línea y hay que decirlo porque mueve totales.
const ESCALA_PRODUCTO = 6;


const router = express.Router();
router.use(authenticate);

const REQUEST_STATUSES = new Set(["draft", "submitted", "approved", "rejected", "cancelled"]);
const ORDER_STATUSES = new Set(["draft", "issued", "partially_received", "received", "cancelled"]);
const MOVEMENT_TYPES = new Set(["receipt", "issue", "reservation", "release", "transfer_in", "transfer_out", "adjustment_in", "adjustment_out"]);


// ─── GOS-108 · El filtro de empresa, y por qué este FALLA CERRADO ───────────
//
// La forma que usan las otras rutas —`routes/portOps.js`— traduce un alcance
// irresoluble a `1=1`, que en una ruta significa VER TODO. En un servicio eso
// está razonado y escrito (`filtroDeActor`: una llamada interna sin usuario no
// debe hacer desaparecer datos), pero en una ruta NO hay llamada interna: hay
// una petición con su usuario, y un usuario cuya empresa no se puede resolver
// está mal configurado, no es un administrador del grupo.
//
// Así que acá devuelve `ok: false` y la ruta responde 403. Es la regla que
// `services/tenantScope.js` escribió en su primera línea —«falla cerrado»— y
// que la traducción a `1=1` deshace sin querer.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  return { ok: true, sql: f.sql || "1=1", params: f.args || [],
           y: f.sql ? ` AND ${f.sql}` : "",
           organizationId: f.crossOrg ? null : f.args[0] };
}

// La empresa a la que se escribe una fila nueva. Para un operador de
// plataforma —que cruza la frontera— no hay una sola, así que se le exige
// decirlo: escribirle la fundadora por omisión metería inventario de GLV
// Colombia en una empresa que él estaba mirando de paso.
function empresaDestino(req) {
  const s = tenant.scope(req.user);
  if (!s.ok) return { ok: false, error: s.error, detail: s.detail };
  if (s.crossOrg) {
    const pedida = Number(req.body?.organization_id);
    if (!Number.isInteger(pedida) || pedida <= 0) {
      return { ok: false, error: "ORGANIZACION_DESTINO_REQUERIDA",
        detail: "Un operador de plataforma cruza empresas, así que tiene que " +
                "decir en cuál se crea esto: mande organization_id." };
    }
    return { ok: true, organizationId: pedida };
  }
  return { ok: true, organizationId: s.organizationId };
}

// ─── GOS-110 · Las dos patas de una reclasificación de insumos ──────────────
//
// Dos INSERT que entran o no entran JUNTOS. Si entrara solo el que mete, el
// total subiría, que es el defecto que esto cierra.
//
// El costo de la pata que entra NO lo manda el cliente: es el costo vigente de
// lo que sale. Reclasificar no revalúa —el saco es el mismo— y dejar que lo
// mande quien captura permitiría subir el valor del inventario con un cambio
// de referencia.
function reclasificarInsumo(req, res, p) {
  const duenoDestino = db.prepare(
    `SELECT organization_id FROM inventory_items WHERE id=? AND ${p.filtro.sql}`)
    .get(p.haciaItem, ...p.filtro.params)?.organization_id;
  const bodegaDestino = db.prepare(
    `SELECT organization_id, currency FROM warehouses WHERE id=? AND ${p.filtro.sql}`)
    .get(p.haciaBodega, ...p.filtro.params);
  if (duenoDestino == null || bodegaDestino == null) {
    return res.status(404).json({ error: "El artículo o la bodega de destino no existen.",
      code: "DESTINO_INEXISTENTE" });
  }
  if (duenoDestino !== p.empresa || bodegaDestino.organization_id !== p.empresa) {
    return res.status(409).json({ error: "El destino de la reclasificación es de otra " +
      "empresa. Reclasificar no mueve stock entre empresas.",
      code: "DESTINO_DE_OTRA_EMPRESA" });
  }
  const disponible = availableStock(p.itemId, p.warehouseId, p.empresa).available;
  if (disponible < p.cantidad) {
    return res.status(409).json({ error: "Stock disponible insuficiente para reclasificar.",
      code: "STOCK_INSUFICIENTE", disponible });
  }

  const kardex = currentUnitCost(p.itemId, p.warehouseId, p.empresa);
  const costo = kardex.costo;
  const monedaOrigen = db.prepare(
    "SELECT currency FROM warehouses WHERE id = ? AND organization_id = ?")
    .get(p.warehouseId, p.empresa)?.currency ?? null;
  const ins = db.prepare(`INSERT INTO inventory_movements
    (item_id,warehouse_id,movement_type,quantity,unit_cost,currency,operation_id,notes,
     adjustment_cause,created_by,organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);

  const escribir = db.transaction(() => {
    const sale = ins.run(p.itemId, p.warehouseId, "adjustment_out", p.cantidad, costo,
      monedaOrigen, p.operationId, p.notes, p.causa, req.user.id, p.empresa);
    const entra = ins.run(p.haciaItem, p.haciaBodega, "adjustment_in", p.cantidad, costo,
      bodegaDestino.currency ?? monedaOrigen, p.operationId, p.notes, p.causa,
      req.user.id, p.empresa);
    return { sale: sale.lastInsertRowid, entra: entra.lastInsertRowid };
  });

  const ids = escribir();
  event("inventory_movement", ids.sale, "reclassification", req.user.id,
    { from: { item_id: p.itemId, warehouse_id: p.warehouseId },
      to: { item_id: p.haciaItem, warehouse_id: p.haciaBodega },
      quantity: p.cantidad, unit_cost: costo,
      // GOS-286 · Con qué se calculó el costo, en la bitácora de la
      // reclasificación igual que en la del movimiento.
      costo_moneda: kardex.moneda,
      movimientos_de_otra_moneda_excluidos: kardex.excluidos,
      costo_desde_estandar: kardex.desde_costo_estandar });
  return res.status(201).json({ adjustment_cause: p.causa, total_sin_cambio: true,
    unit_cost: costo,
    out: db.prepare("SELECT * FROM inventory_movements WHERE id=? AND organization_id=?")
      .get(ids.sale, p.empresa),
    in: db.prepare("SELECT * FROM inventory_movements WHERE id=? AND organization_id=?")
      .get(ids.entra, p.empresa) });
}

function code(prefix) {
    // GOS-195 · El día del código sale de la operación, igual que en
  // `services/consecutivo.js`: un documento creado a las 20:00 de Bogotá
  // llevaba la fecha de mañana en su propio código.
  return prefix + "-" + fechaLocal.hoy().replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 7).toUpperCase();
}
function event(entityType, entityId, action, userId, details = {}) {
  db.prepare("INSERT INTO entity_events (entity_type,entity_id,action,actor_id,details_json) VALUES (?,?,?,?,?)")
    .run(entityType, String(entityId), action, userId, JSON.stringify(details));
}
// GOS-108 · Los dos ayudantes reciben la empresa y la filtran. El artículo y
// la bodega ya vienen comprobados por la ruta, así que un movimiento de otra
// empresa para ese par no puede existir; se filtra igual porque la condición
// que solo es cierta «por construcción» es la que se rompe cuando alguien
// agrega el siguiente llamador.
function availableStock(itemId, warehouseId, organizationId) {
  const received = db.prepare(`SELECT COALESCE(SUM(CASE
      WHEN movement_type IN ('receipt','transfer_in','adjustment_in') THEN quantity
      WHEN movement_type IN ('issue','transfer_out','adjustment_out') THEN -quantity
      ELSE 0 END),0) quantity
    FROM inventory_movements WHERE item_id=? AND warehouse_id=?
      AND organization_id=?`).get(itemId, warehouseId, organizationId).quantity;
  const reserved = db.prepare("SELECT COALESCE(SUM(quantity),0) quantity FROM inventory_reservations WHERE item_id=? AND warehouse_id=? AND status='active'")
    .get(itemId, warehouseId).quantity;
  return { physical: received, available: received - reserved, reserved };
}
// GOS-65 · EL COSTO PROMEDIO: LOS PRODUCTOS Y LA SUMA, EN UNIDADES MENORES
//
// Acá iba un `SUM(CASE ... quantity * unit_cost ...)` sobre columnas REAL y el
// resultado se dividía por la cantidad. Son tres operaciones en punto flotante
// encadenadas —producto, suma, división— y el resultado es el costo con el que
// se valora CADA salida de inventario desde ese momento.
//
// O sea: el error no se queda en una pantalla, entra como dato en el siguiente
// movimiento y se arrastra.
//
// Ahora los productos se suman a escala 6 —exacto— y se redondea una sola vez
// antes de dividir. La cantidad se suma aparte porque son UNIDADES, no dinero.
// ─── GOS-286 · EL COSTO PROMEDIO ES DE UNA MONEDA ───────────────────────────
//
// EL DEFECTO, Y CÓMO SE ESCONDIÓ
//
// Acá decía, en un comentario: «`inventory_movements` no tiene columna de
// moneda». **La tiene desde GOS-103**, y el comentario se quedó. Mientras
// tanto la función sumaba TODOS los movimientos de la bodega con el motor de
// dinero fijado en «USD», pasara lo que pasara.
//
// Y una bodega SÍ puede tener dos monedas: declarar su moneda se puede repetir
// —`UPDATE warehouses SET currency = ?`—, así que una bodega que valoraba en
// dólares y pasó a pesos tiene movimientos de las dos. El promedio los sumaba
// en el mismo renglón.
//
// Esto no se queda en una pantalla: el número que sale de acá es el `unit_cost`
// con el que se valora CADA SALIDA de inventario, y entra como dato en el
// siguiente movimiento. Un costo en dólares usado para valorar una salida en
// pesos se arrastra hacia adelante.
//
// `/stock` ya separaba por moneda desde GOS-103. O sea: la regla estaba
// escrita dos veces y se arregló una sola, que es el defecto que más veces ha
// aparecido en este repositorio.
//
// LO QUE SE HACE, Y LO QUE NO
//
// Se promedia SOLO la moneda en la que esa bodega valora hoy. Los movimientos
// de otra moneda quedan FUERA y se cuentan, porque un costo en dólares no se
// vuelve pesos porque alguien cambie la declaración de la bodega —es la misma
// decisión de GOS-103 con la valorización—.
//
// Los movimientos SIN moneda son los anteriores a que existiera la columna.
// Entran solo cuando la bodega tampoco tiene moneda declarada, que es el caso
// puramente viejo. Si la bodega ya declaró moneda, atribuirles esa moneda
// sería adivinar, así que se excluyen y se cuentan.
//
// La cantidad se suma aparte porque son UNIDADES, no dinero.
function currentUnitCost(itemId, warehouseId, organizationId) {
  const ENTRADA = ["receipt", "transfer_in", "adjustment_in"];
  const SALIDA  = ["issue", "transfer_out", "adjustment_out"];

  // La moneda en que esta bodega valora. El filtro de empresa va EN la
  // consulta, al lado de la fila que trae.
  const moneda = db.prepare(
    "SELECT currency FROM warehouses WHERE id = ? AND organization_id = ?")
    .get(warehouseId, organizationId)?.currency ?? null;
  const objetivo = moneda ? String(moneda).toUpperCase() : null;

  const movs = db.prepare(
    `SELECT movement_type, quantity, unit_cost, currency FROM inventory_movements
      WHERE item_id=? AND warehouse_id=? AND organization_id=?`)
    .all(itemId, warehouseId, organizationId);

  const valores = [];
  let cantidad = 0, excluidos = 0;
  for (const m of movs) {
    const signo = ENTRADA.includes(m.movement_type) ? 1
                : SALIDA.includes(m.movement_type) ? -1 : 0;
    if (!signo) continue;

    const suya = m.currency ? String(m.currency).toUpperCase() : null;
    // Cuenta si es de la moneda de la bodega, o si no hay moneda en ninguno de
    // los dos lados (el caso viejo entero).
    const cuenta = objetivo ? suya === objetivo : suya === null;
    if (!cuenta) { excluidos += 1; continue; }

    valores.push(signo * Number(m.quantity ?? 0) * Number(m.unit_cost ?? 0));
    cantidad += signo * Number(m.quantity ?? 0);
  }

  // El motor de dinero trabaja en LA moneda de la bodega y no en un «USD» fijo.
  //
  // PERO ESTO NO CAMBIA NINGÚN NÚMERO HOY, Y SE DICE: saboteé la línea —dejarla
  // en «USD» fijo— y las cuatro pruebas siguieron verdes. El motivo, medido:
  // COP, USD y BRL están registradas con exponente 2, así que `roundAggregate`
  // se comporta igual con las tres y el resultado es indistinguible.
  //
  // Se deja igual porque pasar la moneda real es lo correcto y porque el día
  // que se registre una moneda sin centavos —yen, peso chileno— redondear con
  // la convención del dólar le dejaría decimales que esa moneda no usa. Lo que
  // NO se hace es presentarlo como un defecto corregido: el defecto corregido
  // es el de arriba, que sí se mide.
  const unidad = objetivo || "USD";
  const balance = {
    value: M.roundAggregate(
      M.toDecimal(M.sumRates(valores, unidad, ESCALA_PRODUCTO)), unidad),
    quantity: cantidad,
  };

  const costo = (Number(balance.quantity) > 0 && Number(balance.value) >= 0)
    ? Number(balance.value) / Number(balance.quantity)
    : Math.max(0, Number(db.prepare(
        "SELECT standard_cost FROM inventory_items WHERE id=? AND organization_id=?")
        .get(itemId, organizationId)?.standard_cost) || 0);

  // Se devuelve el número Y con qué se calculó: quien escriba el movimiento
  // deja constancia de cuántos quedaron fuera. Un costo con movimientos
  // excluidos en silencio es el mismo defecto en otra forma.
  return { costo, moneda: objetivo, excluidos,
           desde_costo_estandar: !(Number(balance.quantity) > 0 && Number(balance.value) >= 0) };
}

// GOS-24 · El eje aditivo, con los niveles conservados como puerta heredada.
//
// Compras e inventario decidian solo por ROLE_LEVEL, asi que conceder la
// funcion de comprador o de almacenista no abria nada. Ahora concede quien
// tenga la accion del modulo O alcance el nivel que ya se exigia, y queda
// registrado cual de los dos decidio.
//
// Las dos puertas se conservan tal cual estaban —40 para compras, 45 para
// inventario, 65 para aprobar y emitir— porque bajarlas o subirlas al migrar
// seria cambiar quien puede comprar sin que nadie lo haya decidido.
const verCompra    = requirePermOrLevel("procurement", "VER",     40);
const crearCompra  = requirePermOrLevel("procurement", "CREAR",   40);
const editarCompra = requirePermOrLevel("procurement", "EDITAR",  40);
const verInv       = requirePermOrLevel("procurement", "VER_INVENTARIO",     45);
const crearInv     = requirePermOrLevel("procurement", "CREAR_INVENTARIO",   45);
const editarInv    = requirePermOrLevel("procurement", "EDITAR_INVENTARIO",  45);
const aprobar      = requirePermOrLevel("procurement", "APROBAR", 65);
const crear65      = requirePermOrLevel("procurement", "CREAR_BODEGA",   65);
const verEventos   = requirePermOrLevel("procurement", "VER_EVENTOS",     55);

router.get("/requests", verCompra, (req, res) => {
  const f = filtro(req, "r");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const rows = db.prepare(`SELECT r.*,u.name requested_name,a.name approved_name,
    (SELECT COUNT(*) FROM purchase_request_items i WHERE i.request_id=r.id) item_count
    FROM purchase_requests r JOIN users u ON u.id=r.requested_by LEFT JOIN users a ON a.id=r.approved_by
    WHERE ${f.sql}
    ORDER BY r.created_at DESC LIMIT 200`).all(...f.params);
  res.json(rows);
});
// ─── GOS-247 · LAS CIFRAS DE COMPRAS E INVENTARIO ───────────────────────────
//
// TODO este módulo leía sus cifras con `Number(...)`, y `Number("1.500")` es
// 1,5. No es un descuido de un sitio: son ocho escrituras con la misma forma,
// porque la convención del módulo era ésa.
//
// QUÉ CUESTA ACÁ, QUE ES DISTINTO DE OTROS MÓDULOS
//
// La cantidad y el costo unitario de un movimiento de inventario son el VALOR
// del inventario, que es una cifra del balance. Un ingreso de 1.500 unidades
// registrado como 1,5 no solo deja el stock mal: deja el activo mal, y el
// descuadre aparece en el inventario físico meses después, cuando ya nadie
// sabe de qué movimiento salió.
//
// Y una cantidad recibida mal hace algo peor todavía: `received_quantity` de la
// orden de compra se incrementa con ella, así que la orden queda pareciendo
// pendiente —o sobre-recibida— y el pago al proveedor se decide sobre eso.
//
// LAS LÍNEAS SE LEEN UNA POR UNA Y SE NOMBRA LA LÍNEA. Una línea mala en medio
// de una lista buena es el caso que se cuela, y un error que dice «cantidad
// inválida» sin decir cuál obliga a revisar las quince a mano.
function cifrasDeLineas(items, campos) {
  for (const [i, item] of items.entries()) {
    const r = cifrasDelCuerpo(item, campos);
    if (!r.ok) {
      return { ok: false, error: { ...r.error, line: i + 1,
        detail: `${r.error.detail} (línea ${i + 1}: ${item.description || item.item_id || "sin descripción"})` } };
    }
    item._num = r.vals;
  }
  return { ok: true };
}

router.post("/requests", crearCompra, (req, res) => {
  const { title, description = null, priority = "medium", department = null, cost_center = null, operation_id = null, needed_by = null, items } = req.body || {};
  if (!title || !Array.isArray(items) || items.length === 0) return res.status(400).json({ error: "Título e ítems son obligatorios." });
  if (items.some(i => !i.description || !i.unit)) return res.status(400).json({ error: "Cada ítem requiere descripción, cantidad y unidad." });
  const numSC = cifrasDeLineas(items, { quantity: { requerido: true, permitirCero: false }, estimated_cost: {} });
  if (!numSC.ok) return res.status(400).json(numSC.error);
  const destino = empresaDestino(req);
  if (!destino.ok) return res.status(403).json({ error: destino.detail, code: destino.error });
  const create = db.transaction(() => {
    const result = db.prepare(`INSERT INTO purchase_requests (code,title,description,priority,department,cost_center,operation_id,requested_by,needed_by,organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(code("SC"), title.trim(), description, priority, department, cost_center, operation_id, req.user.id, needed_by, destino.organizationId);
    const add = db.prepare(`INSERT INTO purchase_request_items (request_id,item_id,description,quantity,unit,estimated_cost,currency)
      VALUES (?,?,?,?,?,?,?)`);
    for (const item of items) add.run(result.lastInsertRowid, item.item_id || null, item.description.trim(), item._num.quantity, item.unit, item._num.estimated_cost, item.currency || "USD");
    event("purchase_request", result.lastInsertRowid, "created", req.user.id, { items: items.length });
    return result.lastInsertRowid;
  });
  const id = create();
  res.status(201).json(db.prepare("SELECT * FROM purchase_requests WHERE id=? AND organization_id=?").get(id, destino.organizationId));
});
router.post("/requests/:id/submit", editarCompra, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const request = db.prepare(`SELECT * FROM purchase_requests WHERE id=? AND ${f.sql}`).get(req.params.id, ...f.params);
  if (!request) return res.status(404).json({ error: "Solicitud no encontrada." });
  if (request.requested_by !== req.user.id && (ROLE_LEVEL[req.user.role] || 0) < 65) return res.status(403).json({ error: "Solo el solicitante o supervisión puede enviar la solicitud." });
  if (request.status !== "draft") return res.status(409).json({ error: "La solicitud ya fue procesada." });
  db.prepare(`UPDATE purchase_requests SET status='submitted',updated_at=datetime('now') WHERE id=? AND ${f.sql}`).run(request.id, ...f.params);
  event("purchase_request", request.id, "submitted", req.user.id);
  res.json(db.prepare(`SELECT * FROM purchase_requests WHERE id=? AND ${f.sql}`).get(request.id, ...f.params));
});
router.post("/requests/:id/approve", aprobar, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const request = db.prepare(`SELECT * FROM purchase_requests WHERE id=? AND ${f.sql}`).get(req.params.id, ...f.params);
  if (!request) return res.status(404).json({ error: "Solicitud no encontrada." });
  if (request.requested_by === req.user.id) return res.status(403).json({ error: "El solicitante no puede aprobar su propia solicitud." });
  if (request.status !== "submitted") return res.status(409).json({ error: "La solicitud debe estar enviada para aprobación." });
  const decision = req.body?.decision;
  if (!["approved", "rejected"].includes(decision)) return res.status(400).json({ error: "Decisión inválida." });
  db.prepare(`UPDATE purchase_requests SET status=?,approved_by=?,approved_at=datetime('now'),rejection_reason=?,updated_at=datetime('now') WHERE id=? AND ${f.sql}`)
    .run(decision, req.user.id, decision === "rejected" ? (req.body.reason || null) : null, request.id, ...f.params);
  event("purchase_request", request.id, decision, req.user.id, { reason: req.body?.reason || null });
  res.json(db.prepare(`SELECT * FROM purchase_requests WHERE id=? AND ${f.sql}`).get(request.id, ...f.params));
});

// GOS-65 · EL TOTAL DE LA ORDEN SE CALCULA EN UNIDADES MENORES
//
// Acá había `SUM(quantity*unit_cost)` con `roundAggregate` aplicado después. Y
// esto es PEOR que una suma: es un PRODUCTO por línea, hecho en punto flotante,
// y después sumado también en punto flotante. El redondeo del final no
// recupera lo perdido —el error ya está dentro del número que devolvió SQLite—.
//
// Mi propio barrido de GOS-65 NO vio este sitio: buscaba `SUM(` seguido de una
// palabra de dinero, y acá la primera palabra es `quantity`. Lo encontré
// cruzando la lista de una prueba anterior. Un detector que solo mira el
// nombre que va pegado a `SUM(` deja pasar los productos, que son justo los
// que acumulan dos errores en vez de uno.
//
// Ahora los productos se suman a escala 6 —exacto, sin punto flotante— y se
// redondea UNA sola vez al final, que es la política que el sistema ya tenía.
// Ver ESCALA_PRODUCTO.
router.get("/orders", verCompra, (req, res) => {
  const f = filtro(req, "o");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const ordenes = db.prepare(`SELECT o.*,u.name created_name,a.name approved_name
    FROM purchase_orders o JOIN users u ON u.id=o.created_by
    LEFT JOIN users a ON a.id=o.approved_by
    WHERE ${f.sql}
    ORDER BY o.created_at DESC LIMIT 200`).all(...f.params);

  // Las líneas se alcanzan solo a través de su orden, que ya viene acotada:
  // `lineasDe` se llama con los ids de `ordenes` y con ningún otro.
  const lineasDe = db.prepare(
    `SELECT purchase_order_id, quantity, unit_cost FROM purchase_order_items
      WHERE purchase_order_id = ?`);

  res.json(ordenes.map(o => {
    const moneda = o.currency || "USD";
    const productos = lineasDe.all(o.id)
      .map(l => Number(l.quantity ?? 0) * Number(l.unit_cost ?? 0));
    return { ...o, total: M.roundAggregate(
      M.toDecimal(M.sumRates(productos, moneda, ESCALA_PRODUCTO)), moneda) };
  }));
});
// ─── GOS-208 · EL DETALLE DE LA ORDEN, QUE NO EXISTÍA ───────────────────────
//
// `POST /orders/:id/receipts` recibe mercancía contra la orden: mueve el
// inventario de la bodega, crea el lote y marca cuánto se recibió de cada línea.
// Estaba SIN PANTALLA, y construirla era imposible por una razón anterior:
// NINGUNA consulta devolvía las líneas con lo que falta por recibir. El listado
// de órdenes lee `quantity` y `unit_cost` solo para calcular el total, así que
// no había de dónde sacar qué recibir ni cuánto.
//
// Un endpoint de escritura cuya pantalla no se puede construir porque falta la
// lectura es la misma clase de hueco que la factura sin su XML (GOS-207): dos
// piezas bien escritas y nada que las conecte.
router.get("/orders/:id(\\d+)", verCompra, (req, res) => {
  const f = filtro(req, "o");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const order = db.prepare(`SELECT o.*, u.name created_name, a.name approved_name
      FROM purchase_orders o JOIN users u ON u.id = o.created_by
      LEFT JOIN users a ON a.id = o.approved_by
     WHERE o.id = ? AND ${f.sql}`).get(Number(req.params.id), ...f.params);
  if (!order) return res.status(404).json({ error: "Orden no encontrada." });

  // Las líneas se alcanzan solo a través de su orden, que ya viene acotada.
  // ALCANCE COMPROBADO ARRIBA: la consulta de la orden filtró por empresa y
  // devolvió 404 si no es suya.
  const items = db.prepare(`SELECT id, item_id, description, quantity, unit,
      unit_cost, received_quantity
    FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`)
    .all(order.id);

  const moneda = order.currency || "USD";
  res.json({
    ...order,
    total: M.roundAggregate(M.toDecimal(M.sumRates(
      items.map(l => Number(l.quantity ?? 0) * Number(l.unit_cost ?? 0)),
      moneda, ESCALA_PRODUCTO)), moneda),
    items: items.map(l => ({
      ...l,
      // Lo que FALTA, calculado en un solo sitio. Si cada pantalla lo resta por
      // su cuenta, una lo redondea distinto y el recibo se pasa de lo pedido.
      pendiente: Number(l.quantity ?? 0) - Number(l.received_quantity ?? 0),
    })),
    // Recibir exige que la orden esté emitida: el servidor lo rechaza con un
    // 409, y decirlo acá deja que la pantalla no ofrezca el formulario en vez
    // de ofrecerlo para que falle.
    puede_recibir: ["issued", "partially_received"].includes(order.status),
  });
});

router.post("/orders", crearInv, (req, res) => {
  const { request_id = null, supplier_name, supplier_tax_id = null, currency = "USD", cost_center = null, operation_id = null, expected_date = null, items } = req.body || {};
  if (!supplier_name || !Array.isArray(items) || !items.length) return res.status(400).json({ error: "Proveedor e ítems son obligatorios." });
  if (items.some(i => !i.description || !i.unit)) return res.status(400).json({ error: "Cada ítem requiere descripción, cantidad, unidad y costo." });
  // El costo unitario SÍ puede ser cero —una muestra, un obsequio del
  // proveedor— y la cantidad no.
  const numOC = cifrasDeLineas(items, {
    quantity: { requerido: true, permitirCero: false },
    unit_cost: { requerido: true },
  });
  if (!numOC.ok) return res.status(400).json(numOC.error);
  const destino = empresaDestino(req);
  if (!destino.ok) return res.status(403).json({ error: destino.detail, code: destino.error });
  if (request_id) {
    // La solicitud que respalda la orden tiene que ser de la misma empresa:
    // sin esto, una empresa emite su orden amparada en la solicitud aprobada
    // de otra, y la aprobación deja de significar algo.
    const request = db.prepare(
      "SELECT status FROM purchase_requests WHERE id=? AND organization_id=?")
      .get(request_id, destino.organizationId);
    if (!request || request.status !== "approved") return res.status(409).json({ error: "La orden requiere una solicitud aprobada." });
  }
  const create = db.transaction(() => {
    const result = db.prepare(`INSERT INTO purchase_orders (code,request_id,supplier_name,supplier_tax_id,currency,cost_center,operation_id,expected_date,created_by,organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(code("OC"), request_id, supplier_name.trim(), supplier_tax_id, currency, cost_center, operation_id, expected_date, req.user.id, destino.organizationId);
    const add = db.prepare(`INSERT INTO purchase_order_items (purchase_order_id,item_id,description,quantity,unit,unit_cost) VALUES (?,?,?,?,?,?)`);
    for (const item of items) add.run(result.lastInsertRowid, item.item_id || null, item.description.trim(), item._num.quantity, item.unit, item._num.unit_cost);
    event("purchase_order", result.lastInsertRowid, "created", req.user.id, { items: items.length, request_id });
    return result.lastInsertRowid;
  });
  const id = create();
  res.status(201).json(db.prepare("SELECT * FROM purchase_orders WHERE id=? AND organization_id=?").get(id, destino.organizationId));
});
router.post("/orders/:id/issue", aprobar, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const order = db.prepare(`SELECT * FROM purchase_orders WHERE id=? AND ${f.sql}`).get(req.params.id, ...f.params);
  if (!order) return res.status(404).json({ error: "Orden no encontrada." });
  if (order.status !== "draft") return res.status(409).json({ error: "La orden ya fue emitida." });
  if (order.created_by === req.user.id) return res.status(403).json({ error: "El creador no puede emitir su propia orden." });
  db.prepare(`UPDATE purchase_orders SET status='issued',approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND ${f.sql}`).run(req.user.id, order.id, ...f.params);
  event("purchase_order", order.id, "issued", req.user.id);
  res.json(db.prepare(`SELECT * FROM purchase_orders WHERE id=? AND ${f.sql}`).get(order.id, ...f.params));
});
router.post("/orders/:id/receipts", editarInv, (req, res) => {
  const { warehouse_id, document_ref = null, notes = null, items } = req.body || {};
  if (!warehouse_id || !Array.isArray(items) || !items.length) return res.status(400).json({ error: "Bodega e ítems recibidos son obligatorios." });
  // GOS-247 · LA CANTIDAD RECIBIDA, que es la que más duele de las ocho.
  //
  // Con ella se incrementa `received_quantity` de la orden de compra, así que
  // una recepción de 1.500 unidades leída como 1,5 deja la orden pareciendo
  // pendiente de 1.498,5 —y el pago al proveedor se decide sobre eso—. Y la
  // comprobación de abajo compara contra `source.quantity`, que SÍ está bien
  // guardada: la recepción pasaba el tope con holgura y nadie veía nada raro.
  const numREC = cifrasDeLineas(items, { quantity: { requerido: true, permitirCero: false } });
  if (!numREC.ok) return res.status(400).json(numREC.error);
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const order = db.prepare(`SELECT * FROM purchase_orders WHERE id=? AND ${f.sql}`).get(req.params.id, ...f.params);
  if (!order) return res.status(404).json({ error: "Orden no encontrada." });
  if (!["issued", "partially_received"].includes(order.status)) return res.status(409).json({ error: "La orden debe estar emitida para recibir mercancía." });

  // GOS-108 · La bodega donde se recibe tiene que ser de quien recibe. Es la
  // otra vía de entrada al inventario: sin esto, recibir una orden «en» la
  // bodega de otra empresa le mete mercancía que nunca compró.
  //
  // La orden, la bodega y el movimiento que se escribe: los tres acotados.
  const empresa = db.prepare(
    `SELECT organization_id FROM warehouses WHERE id=? AND ${f.sql}`)
    .get(warehouse_id, ...f.params)?.organization_id;
  if (empresa == null) return res.status(404).json({ error: "Bodega no encontrada." });
  // La orden y la bodega tienen que ser de la misma empresa. Las dos están
  // acotadas por separado, y sin esta comprobación un operador de plataforma
  // —el único que cruza— podría recibir la orden de una en la bodega de otra.
  if (order.organization_id !== empresa) {
    return res.status(409).json({ error: "La orden y la bodega son de empresas distintas.",
      code: "ORDEN_Y_BODEGA_DE_EMPRESAS_DISTINTAS" });
  }
  const receipt = db.transaction(() => {
    const result = db.prepare(`INSERT INTO goods_receipts (code,purchase_order_id,warehouse_id,received_by,document_ref,notes,organization_id) VALUES (?,?,?,?,?,?,?)`)
      .run(code("REC"), order.id, warehouse_id, req.user.id, document_ref, notes, empresa);
    const addLine = db.prepare("INSERT INTO goods_receipt_items (receipt_id,purchase_order_item_id,quantity,lot_code,expiry_date) VALUES (?,?,?,?,?)");
    // ALCANCE COMPROBADO ARRIBA: la línea va atada a `order.id`, y la orden se
    // trajo acotada y además se comprobó contra la empresa de la bodega —el 409
    // de ORDEN_Y_BODEGA_DE_EMPRESAS_DISTINTAS, veinte líneas arriba—.
    const orderLine = db.prepare("SELECT * FROM purchase_order_items WHERE id=? AND purchase_order_id=?");
    const receiveLine = db.prepare("UPDATE purchase_order_items SET received_quantity=received_quantity+? WHERE id=?");
    const findLot = db.prepare("SELECT id FROM inventory_lots WHERE item_id=? AND lot_code=?");
    const createLot = db.prepare("INSERT INTO inventory_lots (item_id,lot_code,supplier_name,expiry_date,operation_id) VALUES (?,?,?,?,?)");
    // ─── GOS-502 · EL COSTO RECIBIDO VIAJA CON SU MONEDA ────────────────────
    //
    // Hasta acá la recepción guardaba `unit_cost` SIN moneda, siendo el único
    // de los tres escritores de movimientos que no la ponía --los dos de
    // ajuste sí, tomándola de la bodega-- y siendo además el único que la
    // CONOCE con certeza: viene de la orden de compra.
    //
    // `inventory_movements.currency` existe desde hace tiempo, admite nulo, y
    // esta ruta nunca la llenaba. Una columna que se guarda y no decide nada
    // es el mismo patrón de las fugas entre empresas y del `unidad` del saldo
    // de contratos: está ahí, parece que cubre el riesgo, y no cubre nada.
    //
    // Hoy el informe ejecutivo recupera la moneda volviendo a la orden por un
    // JOIN. Funciona para lo que entró por recepción y NO para lo demás, así
    // que un ajuste manual aporta su costo a un total cuya moneda se dedujo
    // de otros movimientos. Con la moneda escrita en el movimiento, el dato
    // es cierto por sí mismo y no por su vecindario.
    //
    // LO QUE ESTO NO HACE, Y ES A PROPÓSITO: no convierte. Si la orden está en
    // dólares y la bodega declara pesos, el movimiento queda en dólares y
    // dice que está en dólares. Convertir exige una TRM --cuál y de qué
    // fecha-- y eso es la P40, que el dueño no ha contestado. Inventarme una
    // tasa sería poner un número que parece correcto, que es justo lo que no
    // se hace acá.
    const movement = db.prepare(`INSERT INTO inventory_movements (item_id,lot_id,warehouse_id,movement_type,quantity,unit_cost,currency,operation_id,reference_type,reference_id,notes,created_by,organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const line of items) {
      const source = orderLine.get(line.purchase_order_item_id, order.id);
      const qty = line._num.quantity;
      if (!source || !(qty > 0) || source.received_quantity + qty > source.quantity + 0.000001) throw new Error("Cantidad de recepción inválida.");
      addLine.run(result.lastInsertRowid, source.id, qty, line.lot_code || null, line.expiry_date || null);
      receiveLine.run(qty, source.id);
      // GOS-108 · El artículo de la línea tiene que ser de la misma empresa que
      // la bodega. La orden de compra todavía no tiene alcance, así que esta
      // es la comprobación que impide que una línea apunte al artículo de otra
      // empresa y el movimiento quede contado dos veces.
      if (source.item_id) {
        const duenoDelArticulo = db.prepare(
          "SELECT organization_id FROM inventory_items WHERE id=?")
          .get(source.item_id)?.organization_id;
        if (duenoDelArticulo !== empresa) {
          throw new Error("El artículo de la línea es de otra empresa que la bodega.");
        }
      }
      let lotId = null;
      if (source.item_id && line.lot_code) {
        const existing = findLot.get(source.item_id, line.lot_code);
        lotId = existing?.id || createLot.run(source.item_id, line.lot_code, order.supplier_name, line.expiry_date || null, order.operation_id).lastInsertRowid;
      }
      if (source.item_id) movement.run(source.item_id, lotId, warehouse_id, "receipt", qty, source.unit_cost, order.currency ?? null, order.operation_id, "goods_receipt", result.lastInsertRowid, notes, req.user.id, empresa);
    }
    // ALCANCE COMPROBADO ARRIBA: cuelga de `order.id`, y la orden se trajo
    // acotada y comprobada contra la empresa de la bodega (el 409 de
    // ORDEN_Y_BODEGA_DE_EMPRESAS_DISTINTAS).
    const remaining = db.prepare("SELECT COUNT(*) c FROM purchase_order_items WHERE purchase_order_id=? AND received_quantity < quantity").get(order.id).c;
    db.prepare("UPDATE purchase_orders SET status=?,updated_at=datetime('now') WHERE id=? AND organization_id=?").run(remaining ? "partially_received" : "received", order.id, empresa);
    event("goods_receipt", result.lastInsertRowid, "received", req.user.id, { order_id: order.id, items: items.length });
    return result.lastInsertRowid;
  });
  try { const id = receipt(); res.status(201).json(db.prepare("SELECT * FROM goods_receipts WHERE id=? AND organization_id=?").get(id, empresa)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// GOS-308 · Las actas de recepción, que se podían crear y no leer.
//
// Hasta acá `goods_receipts` no tenía NINGUNA ruta de lectura: la fila se veía
// una sola vez, en la respuesta del POST que la creó. El acta es el documento
// que dice qué llegó de verdad contra lo que se pidió, a qué bodega, quién lo
// recibió, cuándo y con qué remisión del proveedor — el papel con el que se
// reclama un faltante.
//
// El movimiento de inventario que genera sí se ve en el kardex, y guarda
// `reference_type='goods_receipt'` con el id. Pero no había a quién preguntarle
// por ese id, así que el rastro existía CORTADO EN EL ÚLTIMO TRAMO.
//
// Y una recepción parcial es el caso normal: una orden se recibe en varias
// actas. Sin lista no hay forma de saber cuántas van ni cuál trajo qué.
//
// El proveedor sale de `purchase_orders.supplier_name`, que la orden guarda
// desnormalizado: el nombre que iba en el papel el día de la compra, que es el
// que corresponde al acta aunque el proveedor se renombre después.
router.get("/receipts", verInv, (req, res) => {
  const f = filtro(req, "g");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const porOrden = req.query.order_id ? Number(req.query.order_id) : null;
  res.json({ ok: true,
    receipts: db.prepare(`SELECT g.*, o.code AS order_code,
          o.supplier_name, w.name AS warehouse_name, u.name AS received_name,
          (SELECT COUNT(*) FROM goods_receipt_items i WHERE i.receipt_id = g.id)
            AS line_count
        FROM goods_receipts g
        JOIN purchase_orders o ON o.id = g.purchase_order_id
        LEFT JOIN warehouses w ON w.id = g.warehouse_id
        LEFT JOIN users u ON u.id = g.received_by
       WHERE ${f.sql}${porOrden ? " AND g.purchase_order_id = ?" : ""}
       ORDER BY g.received_at DESC, g.id DESC LIMIT ?`)
      .all(...f.params, ...(porOrden ? [porOrden] : []),
           topeLimite(req.query.limit || 100)) });
});

router.get("/receipts/:id(\\d+)", verInv, (req, res) => {
  const f = filtro(req, "g");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const acta = db.prepare(`SELECT g.*, o.code AS order_code, o.supplier_name,
        o.currency, w.name AS warehouse_name, u.name AS received_name
      FROM goods_receipts g
      JOIN purchase_orders o ON o.id = g.purchase_order_id
      LEFT JOIN warehouses w ON w.id = g.warehouse_id
      LEFT JOIN users u ON u.id = g.received_by
     WHERE g.id = ? AND ${f.sql}`).get(Number(req.params.id), ...f.params);
  // 404 y no 403 para el acta ajena: un 403 confirmaría que ese número existe.
  if (!acta) return res.status(404).json({ error: "Acta no encontrada." });

  // Los renglones se alcanzan SOLO a través de su acta, que ya vino acotada y
  // respondió 404 si no es de quien pregunta.
  // ALCANCE COMPROBADO ARRIBA: cuelgan de `acta.id`.
  //
  // Lo pedido y lo recibido en total salen del renglón de la ORDEN, no de una
  // resta hecha acá: si cada lectura resta por su cuenta, dos pantallas dan
  // cifras distintas del mismo faltante.
  const items = db.prepare(`SELECT i.id, i.quantity, i.lot_code, i.expiry_date,
        p.description, p.unit, p.quantity AS ordered_quantity,
        p.received_quantity AS received_total
      FROM goods_receipt_items i
      JOIN purchase_order_items p ON p.id = i.purchase_order_item_id
     WHERE i.receipt_id = ? ORDER BY i.id`).all(acta.id);

  res.json({ ...acta, items });
});

router.get("/warehouses", verInv, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  res.json(db.prepare(`SELECT * FROM warehouses WHERE active=1 AND ${f.sql}
    ORDER BY name`).all(...f.params));
});
router.post("/warehouses", crear65, (req, res) => {
  const { code: warehouseCode, name, country = null, address = null, currency = null } = req.body || {};
  if (!warehouseCode || !name) return res.status(400).json({ error: "Código y nombre son obligatorios." });
  // GOS-103 · La moneda en que esta bodega valora su inventario. Se valida
  // contra el motor de dinero y no contra una lista propia: una segunda lista
  // de monedas es cómo se separa de la que calcula.
  if (currency) {
    try { M.currencyInfo(currency); }
    catch { return res.status(400).json({ error: `La moneda "${currency}" no está registrada en el sistema.` }); }
  }
  const destino = empresaDestino(req);
  if (!destino.ok) return res.status(403).json({ error: destino.detail, code: destino.error });
  try { const result = db.prepare("INSERT INTO warehouses (code,name,country,address,currency,organization_id) VALUES (?,?,?,?,?,?)").run(warehouseCode.trim().toUpperCase(), name.trim(), country, address, currency ? String(currency).toUpperCase() : null, destino.organizationId);
    event("warehouse", result.lastInsertRowid, "created", req.user.id); res.status(201).json(db.prepare("SELECT * FROM warehouses WHERE id=? AND organization_id=?").get(result.lastInsertRowid, destino.organizationId)); }
  catch (_) { res.status(409).json({ error: "El código de bodega ya existe." }); }
});

// ─── GOS-103 · Declarar la moneda de una bodega que ya existe ────────────────
//
// Hace falta porque las bodegas se crearon antes de que la columna existiera, y
// sin esto la única forma de declararla sería crear la bodega de nuevo.
//
// Lo que NO hace: tocar los movimientos ya registrados. Un costo capturado en
// dólares no se vuelve pesos porque alguien declare después que la bodega es
// colombiana, y reescribirlos cambiaría una valorización que ya se reportó. Los
// movimientos viejos siguen sin moneda y la consulta de existencias los dice
// aparte; los nuevos heredan la de la bodega.
router.patch("/warehouses/:id/currency", crear65, (req, res) => {
  const { currency } = req.body || {};
  if (!currency) return res.status(400).json({ error: "Falta la moneda." });
  try { M.currencyInfo(currency); }
  catch { return res.status(400).json({ error: `La moneda "${currency}" no está registrada en el sistema.` }); }

  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  // GOS-108 · La bodega de otra empresa responde 404, no 403: un 403 confirma
  // que existe, y cuántas bodegas tiene la otra empresa ya es información que
  // no corresponde. Es el mismo criterio de `assertOwned`.
  const w = db.prepare(`SELECT id, code, currency FROM warehouses
    WHERE id = ? AND ${f.sql}`).get(req.params.id, ...f.params);
  if (!w) return res.status(404).json({ error: "Bodega no encontrada." });

  const nueva = String(currency).toUpperCase();
  const sinMoneda = db.prepare(`SELECT COUNT(*) n FROM inventory_movements
    WHERE warehouse_id = ? AND currency IS NULL AND ${f.sql}`).get(w.id, ...f.params).n;

  db.prepare(`UPDATE warehouses SET currency = ? WHERE id = ? AND ${f.sql}`)
    .run(nueva, w.id, ...f.params);
  event("warehouse", w.id, "currency_declared", req.user.id,
        { from: w.currency, to: nueva, movimientos_sin_moneda: sinMoneda });

  res.json({ ok: true, id: w.id, code: w.code, currency: nueva,
    movimientos_sin_moneda: sinMoneda,
    ...(sinMoneda > 0
      ? { aviso: `Esta bodega tiene ${sinMoneda} movimiento(s) registrados ANTES ` +
            `de declarar la moneda, y NO se les asigna ${nueva}: un costo ` +
            `capturado en otra moneda no cambia porque ahora se declare ésta. ` +
            `Siguen contándose aparte en la valorización. Los nuevos movimientos ` +
            `sí la heredan.` }
      : {}) });
});
router.get("/items", verInv, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  res.json(db.prepare(`SELECT * FROM inventory_items WHERE active=1 AND ${f.sql}
    ORDER BY name LIMIT 500`).all(...f.params));
});
router.post("/items", crearInv, (req, res) => {
  const { sku, name, description = null, unit, minimum_stock = 0, standard_cost = 0, currency = "USD" } = req.body || {};
  if (!sku || !name || !unit) return res.status(400).json({ error: "SKU, nombre, unidad y valores válidos son obligatorios." });
  // GOS-247 · `standard_cost` es el costo con el que se valoriza el inventario
  // y `minimum_stock` el punto de reorden. Los dos pueden ser CERO —un artículo
  // sin costo estándar y sin mínimo es normal— y ninguno negativo.
  const numIT = cifrasDelCuerpo(req.body || {}, { minimum_stock: {}, standard_cost: {} });
  if (!numIT.ok) return res.status(400).json(numIT.error);
  const destino = empresaDestino(req);
  if (!destino.ok) return res.status(403).json({ error: destino.detail, code: destino.error });
  try { const result = db.prepare(`INSERT INTO inventory_items (sku,name,description,unit,minimum_stock,standard_cost,currency,created_by,organization_id) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(sku.trim().toUpperCase(), name.trim(), description, unit,
      numIT.vals.minimum_stock ?? 0, numIT.vals.standard_cost ?? 0, currency, req.user.id, destino.organizationId);
    event("inventory_item", result.lastInsertRowid, "created", req.user.id); res.status(201).json(db.prepare("SELECT * FROM inventory_items WHERE id=? AND organization_id=?").get(result.lastInsertRowid, destino.organizationId)); }
  catch (_) { res.status(409).json({ error: "El SKU ya existe." }); }
});
router.post("/movements", editarInv, (req, res) => {
  // GOS-219 · `location_id` se LEE del cuerpo. Mi primera versión lo usaba más
  // abajo sin sacarlo de acá: habría reventado con «location_id is not
  // defined» en cuanto alguien registrara un movimiento. `node --check` no lo
  // ve —es un error de ejecución, no de sintaxis— y lo encontré leyendo la
  // línea de la que salen las demás variables.
  const { item_id, warehouse_id, movement_type, quantity, unit_cost = 0, operation_id = null, notes = null, location_id = null } = req.body || {};
  if (!item_id || !warehouse_id || !MOVEMENT_TYPES.has(movement_type)) return res.status(400).json({ error: "Datos de movimiento inválidos." });
  // GOS-247 · El movimiento manual: la cantidad y el costo unitario SON el
  // valor del inventario, que es una cifra del balance. Un ingreso de 1.500
  // unidades registrado como 1,5 deja el activo mal, y el descuadre aparece en
  // el inventario físico meses después, cuando ya nadie sabe de qué movimiento
  // salió.
  const numMV = cifrasDelCuerpo(req.body || {}, {
    quantity: { requerido: true, permitirCero: false }, unit_cost: {},
  });
  if (!numMV.ok) return res.status(400).json(numMV.error);

  // ─── GOS-108 · El artículo y la bodega tienen que ser de quien registra ───
  //
  // Es la puerta que el auditor cruzó: mandaba el `warehouse_id` de otra
  // empresa en el cuerpo de la petición y el movimiento entraba. Un ajuste de
  // salida con causa MERMA sobre una bodega ajena deja el inventario de otra
  // empresa en cero, y con 200.
  //
  // Se comprueba ACÁ ARRIBA, antes de las reglas de causa y de la
  // disponibilidad, por lo mismo que el dictamen veterinario: quien no tiene
  // derecho a tocar esto no debe enterarse por el último mensaje, y las
  // comprobaciones de abajo leen el stock de la bodega que todavía no se ha
  // verificado que sea suya.
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const duenoDelMovimiento = db.prepare(
    `SELECT organization_id FROM inventory_items WHERE id=? AND ${f.sql}`)
    .get(item_id, ...f.params)?.organization_id;
  const duenoDeLaBodega = db.prepare(
    `SELECT organization_id FROM warehouses WHERE id=? AND ${f.sql}`)
    .get(warehouse_id, ...f.params)?.organization_id;
  if (duenoDelMovimiento == null || duenoDeLaBodega == null) {
    return res.status(404).json({ error: "El artículo o la bodega no existen.",
      code: "ARTICULO_O_BODEGA_INEXISTENTE" });
  }
  // Y las dos tienen que ser de la MISMA empresa. Sin esto, un operador de
  // plataforma —el único que cruza la frontera— podría meter el artículo de
  // una empresa en la bodega de otra, y el movimiento quedaría contado dos
  // veces según por dónde se lo mire.
  if (duenoDelMovimiento !== duenoDeLaBodega) {
    return res.status(409).json({ error: "El artículo y la bodega son de empresas " +
      "distintas. Un movimiento pertenece a una sola.",
      code: "ARTICULO_Y_BODEGA_DE_EMPRESAS_DISTINTAS" });
  }
  const empresa = duenoDeLaBodega;

  // ─── GOS-101 · UN AJUSTE DE INVENTARIO TIENE QUE DECIR POR QUÉ ────────────
  //
  // La misma regla que acabo de poner en los movimientos de bodega portuaria, y
  // la pongo ACÁ TAMBIÉN A PROPÓSITO: este sistema tiene DOS inventarios —el
  // portuario, en kilos y por lote, y éste, por SKU— y dejar la regla en uno
  // solo deja abierto el camino fácil. Quien necesite cuadrar un saldo que no
  // cuadra usa el módulo que no pregunta.
  //
  // Que sean dos inventarios distintos no lo discuto: uno guarda carga de
  // clientes y el otro insumos de GLV, y fundirlos sería una decisión del
  // negocio. Lo que no puede ser distinto es la exigencia de explicar un ajuste.
  //
  // LA DIFERENCIA DE FORMA, Y POR QUÉ LA COMPROBACIÓN NO ES IDÉNTICA
  //
  // Allá el AJUSTE es un tipo y el SIGNO de la cantidad dice la dirección, así
  // que causa y signo podían contradecirse —una MERMA que sumaba—. Acá la
  // dirección está en el TIPO (`adjustment_in` / `adjustment_out`) y la
  // cantidad es siempre positiva, así que esa contradicción no existe: lo que
  // se comprueba es que la causa concuerde con el tipo.
  const CAUSAS_AJUSTE = ["MERMA", "SOBRANTE", "RECLASIFICACION", "OTRO"];
  const esAjuste = movement_type === "adjustment_in" || movement_type === "adjustment_out";
  let causaAjuste = null;
  if (esAjuste) {
    causaAjuste = String(req.body?.adjustment_cause || "").toUpperCase();
    if (!CAUSAS_AJUSTE.includes(causaAjuste)) {
      return res.status(400).json({ error: "Un ajuste de inventario tiene que decir su " +
        "causa: MERMA, SOBRANTE, RECLASIFICACION u OTRO. Sin causa, un ajuste es un " +
        "cambio de saldo que nadie puede explicar después.",
        code: "CAUSA_DE_AJUSTE_REQUERIDA", validas: CAUSAS_AJUSTE });
    }
    if (!String(notes || "").trim()) {
      return res.status(400).json({ error: "Escriba en la nota qué pasó. La causa " +
        "clasifica; la nota es lo que alguien va a leer en seis meses.",
        code: "MOTIVO_DE_AJUSTE_REQUERIDO" });
    }
    if (causaAjuste === "MERMA" && movement_type === "adjustment_in") {
      return res.status(400).json({ error: "Una merma es stock que se perdió: va como " +
        "ajuste de SALIDA. Si el stock apareció, la causa es SOBRANTE.",
        code: "MERMA_NO_SUMA" });
    }
    if (causaAjuste === "SOBRANTE" && movement_type === "adjustment_out") {
      return res.status(400).json({ error: "Un sobrante es stock que apareció: va como " +
        "ajuste de ENTRADA. Si el stock se perdió, la causa es MERMA.",
        code: "SOBRANTE_NO_RESTA" });
    }

    // ─── GOS-110 · LA RECLASIFICACIÓN TIENE DOS PATAS, ACÁ TAMBIÉN ─────────
    //
    // La pongo en los DOS inventarios por lo mismo que la causa del ajuste:
    // dejar la regla en uno solo deja abierto el camino fácil. Quien quiera
    // cuadrar un saldo que no cuadra usa el módulo que no pregunta.
    //
    // Acá la dirección está en el TIPO, no en el signo, así que una pata sola
    // no «suma» nada por sí misma: lo que falta es la otra mitad. Un
    // `adjustment_in` de 500 con causa RECLASIFICACION mete 500 sacos que
    // nadie sacó de ninguna parte.
    if (causaAjuste === "RECLASIFICACION") {
      const destino = req.body?.reclass_to || {};
      const haciaItem = destino.item_id ?? null;
      const haciaBodega = destino.warehouse_id ?? null;
      if (haciaItem == null && haciaBodega == null) {
        return res.status(400).json({ error: "Una reclasificación es el mismo stock " +
          "cambiando de referencia o de bodega, así que tiene DOS patas y el total " +
          "no se mueve. Mande reclass_to con item_id o warehouse_id de destino. Si " +
          "lo que quiere es que el saldo cambie, la causa es MERMA, SOBRANTE u OTRO.",
          code: "RECLASIFICACION_SIN_DESTINO" });
      }
      if (String(haciaItem ?? item_id) === String(item_id) &&
          String(haciaBodega ?? warehouse_id) === String(warehouse_id)) {
        return res.status(400).json({ error: "El destino es el mismo artículo y la " +
          "misma bodega que el origen: eso no reclasifica nada.",
          code: "RECLASIFICACION_AL_MISMO_SITIO" });
      }
      return reclasificarInsumo(req, res, {
        itemId: item_id, warehouseId: warehouse_id, empresa,
        cantidad: numMV.vals.quantity, causa: causaAjuste, notes,
        haciaItem: haciaItem ?? item_id, haciaBodega: haciaBodega ?? warehouse_id,
        operationId: operation_id, filtro: f });
    }
  } else if (req.body?.adjustment_cause) {
    return res.status(400).json({ error: `La causa de ajuste solo aplica a un ajuste, ` +
      `y este movimiento es ${movement_type}.`, code: "CAUSA_SOLO_EN_AJUSTE" });
  }

  const reducing = ["issue", "transfer_out", "adjustment_out"].includes(movement_type);
  const receiving = ["receipt", "transfer_in", "adjustment_in"].includes(movement_type);
  if (reducing && availableStock(item_id, warehouse_id, empresa).available < numMV.vals.quantity) return res.status(409).json({ error: "Stock disponible insuficiente." });
  const requestedCost = numMV.vals.unit_cost ?? 0;
  if (receiving && (!Number.isFinite(requestedCost) || requestedCost < 0)) return res.status(400).json({ error: "El costo unitario de ingreso es inválido." });
  // Salidas toman el costo vigente del kardex. El cliente no puede alterar la valoración.
  // GOS-286 · El kardex devuelve el costo Y con qué se calculó: en qué moneda y
  // cuántos movimientos quedaron fuera por ser de otra.
  const kardex = reducing ? currentUnitCost(item_id, warehouse_id, empresa) : null;
  const appliedCost = reducing ? kardex.costo : (receiving ? requestedCost : 0);
  // GOS-103 · La moneda del movimiento la pone la BODEGA y no el cliente: el
  // costo de un movimiento está en la moneda en que esa bodega valora su
  // inventario, y dejar que lo mande quien captura permitiría meter pesos y
  // dólares en la misma bodega, que es el defecto que esto cierra.
  //
  // Si la bodega no tiene moneda declarada, queda en nulo: igual que hoy, sin
  // romper el registro.
  const monedaBodega = db.prepare(
    "SELECT currency FROM warehouses WHERE id = ? AND organization_id = ?")
    .get(warehouse_id, empresa)?.currency ?? null;

  // GOS-219 · LA UBICACIÓN DENTRO DE LA BODEGA, que la columna esperaba desde
  // el principio. Se comprueba contra ESTA bodega: una ubicación de otra
  // pondría la mercancía en un sitio que no es de aquí, y el inventario diría
  // que está donde no está.
  let ubicacion = null;
  if (location_id != null && String(location_id).trim() !== "") {
    // El filtro de empresa va ACÁ y no se apoya en que la bodega se comprobó
    // arriba: la detectora de «se salva por el vecindario» lo pidió, y tiene
    // razón —el id de la ubicación viene de la petición—.
    const fl = filtro(req, "wl");
    const u = db.prepare(`SELECT l.id FROM warehouse_locations l
      JOIN warehouses wl ON wl.id = l.warehouse_id
      WHERE l.id = ? AND l.warehouse_id = ? AND l.active = 1 AND ${fl.sql}`)
      .get(Number(location_id), warehouse_id, ...fl.params);
    if (!u) {
      return res.status(409).json({
        error: "La ubicación no es de esta bodega, o está inactiva.",
        code: "UBICACION_DE_OTRA_BODEGA" });
    }
    ubicacion = u.id;
  }

  const result = db.prepare(`INSERT INTO inventory_movements (item_id,warehouse_id,location_id,movement_type,quantity,unit_cost,currency,operation_id,notes,adjustment_cause,created_by,organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(item_id, warehouse_id, ubicacion, movement_type, numMV.vals.quantity, appliedCost, monedaBodega, operation_id, notes, causaAjuste, req.user.id, empresa);
  // GOS-286 · Los movimientos que el kardex dejó fuera quedan EN LA BITÁCORA.
  // Un costo calculado excluyendo movimientos en silencio es el mismo defecto
  // en otra forma: después nadie puede explicar de dónde salió la cifra.
  event("inventory_movement", result.lastInsertRowid, movement_type, req.user.id,
        { item_id, warehouse_id, quantity: numMV.vals.quantity,
          ...(kardex ? { costo_moneda: kardex.moneda,
                         movimientos_de_otra_moneda_excluidos: kardex.excluidos,
                         costo_desde_estandar: kardex.desde_costo_estandar } : {}) });
  res.status(201).json(db.prepare("SELECT * FROM inventory_movements WHERE id=? AND organization_id=?").get(result.lastInsertRowid, empresa));
});
router.get("/kardex", verInv, (req, res) => {
  const { item_id, warehouse_id } = req.query;
  const f = filtro(req, "m");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const values=[...f.params];
  let extra = "";
  if (item_id) { extra += " AND m.item_id=?"; values.push(item_id); }
  if (warehouse_id) { extra += " AND m.warehouse_id=?"; values.push(warehouse_id); }
  // El filtro va DENTRO de la plantilla y no concatenado después, y no es
  // cosmética: la detectora de fugas lee el literal de plantilla, así que un
  // `WHERE` pegado con `+` la deja sin nada que mirar. Lo descubrí acá: la
  // consulta estaba acotada de verdad y salió marcada igual, con razón —una
  // consulta cuyo alcance no se puede leer en el sitio es una que el próximo
  // cambio deja abierta sin que nada avise—.
  const sql = `SELECT m.*,i.sku,i.name,w.code warehouse_code,w.name warehouse_name,l.lot_code
    FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id JOIN warehouses w ON w.id=m.warehouse_id
    LEFT JOIN inventory_lots l ON l.id=m.lot_id
    WHERE ${f.sql}${extra}
    ORDER BY m.created_at DESC LIMIT 1000`;
  res.json(db.prepare(sql).all(...values));
});
// ─── GOS-219 · LAS UBICACIONES DE BODEGA ────────────────────────────────────
//
// `warehouse_locations` tenía tabla y nadie la escribía, y `inventory_movements`
// tiene una columna `location_id` que **ninguna ruta llenaba**. O sea: el
// inventario sabe cuánto hay y no DÓNDE ESTÁ, y la columna para decirlo llevaba
// ahí desde el principio sin que nada pudiera usarla.
//
// Una ubicación pertenece a UNA bodega —`UNIQUE(warehouse_id, code)`—, así que
// aceptar la de otra bodega pondría la mercancía en un sitio que no es de esa
// bodega. Es la comprobación que importa acá.
router.get("/warehouses/:id(\\d+)/locations", verInv, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const bod = db.prepare(`SELECT id FROM warehouses WHERE id = ? AND ${f.sql}`)
    .get(Number(req.params.id), ...f.params);
  if (!bod) return res.status(404).json({ error: "Bodega no encontrada." });
  res.json({ ok: true, locations: db.prepare(`SELECT * FROM warehouse_locations
    WHERE warehouse_id = ? ORDER BY code`).all(bod.id) });
});

router.post("/warehouses/:id(\\d+)/locations", crear65, (req, res) => {
  const { code, name = null } = req.body || {};
  const codigo = String(code || "").trim().toUpperCase();
  if (!codigo) {
    return res.status(400).json({ error: "El código de la ubicación es obligatorio.",
      code: "CODIGO_REQUERIDO" });
  }
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const bod = db.prepare(`SELECT id FROM warehouses WHERE id = ? AND ${f.sql}`)
    .get(Number(req.params.id), ...f.params);
  if (!bod) return res.status(404).json({ error: "Bodega no encontrada." });

  // El INSERT se acota solo contra su bodega, que ya viene acotada por empresa.
  const fu = filtro(req, "w2");
  try {
    const info = db.prepare(`INSERT INTO warehouse_locations
        (warehouse_id, code, name, active)
      SELECT w2.id, ?,?,1 FROM warehouses w2 WHERE w2.id = ? AND ${fu.sql}`)
      .run(codigo, name ? String(name).trim() : null, bod.id, ...fu.params);
    if (!info.changes) return res.status(404).json({ error: "Bodega no encontrada." });
    res.status(201).json({ ok: true, id: info.lastInsertRowid, code: codigo });
  } catch (_) {
    // `UNIQUE(warehouse_id, code)`: dos ubicaciones con el mismo código en la
    // misma bodega dejarían sin saber a cuál se mandó la mercancía.
    res.status(409).json({ error: `La bodega ya tiene una ubicación ${codigo}.`,
      code: "UBICACION_DUPLICADA" });
  }
});

// ─── GOS-218 · LAS RESERVAS DE INVENTARIO ───────────────────────────────────
//
// `inventory_reservations` se LEE en dos sitios —la grilla de existencias
// calcula `reserved` y `available = physical - reserved`, y `availableStock`
// BLOQUEA una salida cuando lo disponible no alcanza— y NADIE la escribía.
//
// O sea: la columna «disponible» era siempre igual a «físico», así que el
// sistema deja prometer dos veces la misma mercancía y la guarda que impide
// sacar lo que ya está comprometido no podía proteger nada.
//
// LO QUE NO SE PUEDE RESERVAR: más de lo disponible. Una reserva por encima de
// lo que hay no reserva nada —promete mercancía que no existe— y es justo el
// defecto que esta tabla existe para cerrar.
router.get("/reservations", verInv, (req, res) => {
  // La reserva NO lleva columna de empresa: es hija del artículo y de la
  // bodega, y se acota por las dos. Mi primera versión le pedía filtro a la
  // reserva misma y reventó con «no such column: r.organization_id» — la base
  // me corrigió una suposición que yo no había comprobado.
  const fi = filtro(req, "i"), fw = filtro(req, "w");
  if (!fi.ok) return res.status(403).json({ error: fi.detail, code: fi.error });
  // Las tres acotadas: la reserva, el artículo y la bodega. Es la lección del
  // CROSS JOIN de la grilla de existencias (GOS-108).
  res.json({ ok: true, reservations: db.prepare(`SELECT r.*, i.sku, i.name AS item_name,
      i.unit, w.code AS warehouse_code, w.name AS warehouse_name,
      u.name AS created_name
    FROM inventory_reservations r
    JOIN inventory_items i ON i.id = r.item_id
    JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN users u ON u.id = r.created_by
   WHERE ${fi.sql} AND ${fw.sql}
   ORDER BY r.status, r.id DESC LIMIT 200`)
    .all(...fi.params, ...fw.params) });
});

router.post("/reservations", crearInv, (req, res) => {
  const { item_id, warehouse_id, quantity, operation_id = null } = req.body || {};
  // GOS-247 · La reserva compromete stock: una reserva de 1.500 unidades leída
  // como 1,5 deja disponible lo que ya está prometido a otra operación, y la
  // mercancía se despacha dos veces.
  const numRS = cifrasDelCuerpo(req.body || {}, {
    quantity: { requerido: true, permitirCero: false },
  });
  if (!numRS.ok) return res.status(400).json(numRS.error);
  const cantidad = numRS.vals.quantity;
  if (!item_id || !warehouse_id) {
    return res.status(400).json({ error: "Artículo, bodega y cantidad mayor que cero son obligatorios." });
  }
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });

  // El artículo y la bodega, cada uno acotado por separado: con uno solo se
  // podría reservar el artículo de una empresa en la bodega de otra.
  const art = db.prepare(`SELECT id, organization_id FROM inventory_items
    WHERE id = ? AND ${f.sql}`).get(item_id, ...f.params);
  if (!art) return res.status(404).json({ error: "Artículo no encontrado." });
  const bod = db.prepare(`SELECT id, organization_id FROM warehouses
    WHERE id = ? AND ${f.sql}`).get(warehouse_id, ...f.params);
  if (!bod) return res.status(404).json({ error: "Bodega no encontrada." });
  if (art.organization_id !== bod.organization_id) {
    return res.status(409).json({ error: "El artículo y la bodega son de empresas distintas.",
      code: "ARTICULO_Y_BODEGA_DE_EMPRESAS_DISTINTAS" });
  }

  // Lo disponible YA descuenta las reservas activas, así que esto impide
  // reservar dos veces lo mismo: es el cálculo que la tabla existe para
  // alimentar.
  const existencias = availableStock(art.id, bod.id, bod.organization_id);
  if (existencias.available < cantidad) {
    return res.status(409).json({
      error: "No hay disponible para reservar esa cantidad.",
      code: "DISPONIBLE_INSUFICIENTE",
      fisico: existencias.physical, reservado: existencias.reserved,
      disponible: existencias.available, pedido: cantidad,
      detail: `Hay ${existencias.physical} en bodega y ${existencias.reserved} ` +
              `ya reservado, así que disponible queda ${existencias.available}. ` +
              `Una reserva por encima de eso promete mercancía que no existe.` });
  }

  // EL INSERT SE ACOTA SOLO contra el artículo, que ya está acotado por
  // empresa: no inserta nada si el artículo no es de quien reserva. Lo pidió el
  // detector de fugas porque `operation_id` viene de la petición, y tiene razón
  // —el alcance no puede depender de que las dos guardas de arriba sigan
  // estando cerca—.
  const fins = filtro(req, "i3");
  const info = db.prepare(`INSERT INTO inventory_reservations
      (item_id, warehouse_id, operation_id, quantity, status, created_by)
    SELECT i3.id, ?,?,?, 'active', ?
      FROM inventory_items i3 WHERE i3.id = ? AND ${fins.sql}`)
    .run(bod.id, operation_id, cantidad, req.user.id, art.id, ...fins.params);
  if (!info.changes) return res.status(404).json({ error: "Artículo no encontrado." });
  event("inventory_reservation", info.lastInsertRowid, "created", req.user.id,
        { item_id: art.id, warehouse_id: bod.id, quantity: cantidad });

  const despues = availableStock(art.id, bod.id, bod.organization_id);
  res.status(201).json({ ok: true, id: info.lastInsertRowid, quantity: cantidad,
    disponible_despues: despues.available,
    ...(despues.available === 0
      ? { aviso: "Con esta reserva el disponible queda en CERO: no se puede " +
                 "sacar nada más de este artículo en esta bodega hasta que se " +
                 "libere o se reciba mercancía." }
      : {}) });
});

// Liberar una reserva: no se borra, se marca. Una reserva que desaparece deja
// sin explicar por qué el disponible cambió.
router.patch("/reservations/:id/release", crearInv, (req, res) => {
  const f = filtro(req, "i");
  const fw = filtro(req, "w");
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const r = db.prepare(`SELECT r.id, r.status, r.item_id, r.warehouse_id
      FROM inventory_reservations r
      JOIN inventory_items i ON i.id = r.item_id
      JOIN warehouses w ON w.id = r.warehouse_id
     WHERE r.id = ? AND ${f.sql} AND ${fw.sql}`)
    .get(Number(req.params.id), ...f.params, ...fw.params);
  if (!r) return res.status(404).json({ error: "Reserva no encontrada." });
  if (r.status !== "active") {
    return res.status(409).json({ error: `La reserva ya está ${r.status}.`,
      code: "RESERVA_NO_ACTIVA" });
  }

  // El UPDATE se acota solo contra el artículo y la bodega: la reserva no tiene
  // columna de empresa —es hija de las dos— y el alcance no puede depender de
  // que la guarda de arriba siga estando cerca.
  const fu = filtro(req, "i2"), fu2 = filtro(req, "w2");
  const hecho = db.prepare(`UPDATE inventory_reservations
     SET status = 'released'
   WHERE id = ? AND status = 'active' AND EXISTS (
     SELECT 1 FROM inventory_items i2
      WHERE i2.id = inventory_reservations.item_id AND ${fu.sql})
     AND EXISTS (
     SELECT 1 FROM warehouses w2
      WHERE w2.id = inventory_reservations.warehouse_id AND ${fu2.sql})`)
    .run(r.id, ...fu.params, ...fu2.params);
  if (!hecho.changes) return res.status(404).json({ error: "Reserva no encontrada." });
  event("inventory_reservation", r.id, "released", req.user.id, {});
  res.json({ ok: true, id: r.id, status: "released" });
});

router.get("/stock", verInv, (req, res) => {
  // GOS-108 · Se acotan las TRES: el artículo, la bodega y el movimiento. Con
  // el CROSS JOIN de abajo, acotar solo una de las dos primeras dejaría la
  // grilla de los artículos de una empresa contra las bodegas de la otra.
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const fi = filtro(req, "i"), fw = filtro(req, "w"), fm = filtro(req, "m");
  const rows=db.prepare(`SELECT i.id item_id,i.sku,i.name,i.unit,i.minimum_stock,w.id warehouse_id,w.code warehouse_code,w.name warehouse_name,
    COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity ELSE 0 END),0) physical,
    COALESCE((SELECT SUM(r.quantity) FROM inventory_reservations r WHERE r.item_id=i.id AND r.warehouse_id=w.id AND r.status='active'),0) reserved,
    COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity ELSE 0 END),0)
     - COALESCE((SELECT SUM(r.quantity) FROM inventory_reservations r WHERE r.item_id=i.id AND r.warehouse_id=w.id AND r.status='active'),0) available,
    w.currency AS warehouse_currency,
    0 AS inventory_value
    FROM inventory_items i CROSS JOIN warehouses w LEFT JOIN inventory_movements m ON m.item_id=i.id AND m.warehouse_id=w.id AND ${fm.sql}
    WHERE i.active=1 AND w.active=1 AND ${fi.sql} AND ${fw.sql}
    GROUP BY i.id,w.id HAVING physical != 0 OR reserved != 0 OR i.minimum_stock > 0 ORDER BY i.name,w.name`)
    .all(...fm.params, ...fi.params, ...fw.params);

  // GOS-65 · EL VALOR DEL INVENTARIO, EN UNIDADES MENORES
  //
  // Acá iba `SUM(m.quantity*m.unit_cost)`: un producto en punto flotante por
  // cada movimiento, sumado también en punto flotante, con un redondeo al
  // final que no recupera lo perdido. La consulta devuelve ahora 0 en esa
  // columna y el valor se calcula abajo, movimiento por movimiento, con el
  // motor de dinero.
  //
  // LAS CANTIDADES SE SIGUEN SUMANDO EN SQL, Y ESO ESTÁ BIEN
  //
  // `physical`, `reserved` y `available` son UNIDADES, no dinero. Sumar sacos
  // en SQL no tiene el problema del dinero: no hay centavos que perder y la
  // cifra no va a un documento legal. Tocarlas sería cambiar lo que funciona
  // por simetría.
  //
  // LA MONEDA, QUE SÍ ESTÁ GUARDADA
  //
  // GOS-286 · ESTE COMENTARIO ESTABA DESACTUALIZADO Y SE CORRIGIÓ.
  //
  // Decía que «el movimiento no la guarda», tres líneas encima de la consulta
  // que LEE `currency`. La columna existe desde GOS-103 y esta función ya
  // separa por moneda, con `SIN_MONEDA` para los movimientos anteriores a que
  // la columna existiera.
  //
  // Lo dejo escrito en vez de solo borrarlo porque es la octava nota de este
  // repositorio que describía como pendiente algo ya cerrado, y las notas
  // desactualizadas se equivocan siempre en la misma dirección: hacen creer que
  // falta una guarda que sí está, o —como la gemela de `currentUnitCost`— que
  // no hay un dato que sí hay, y entonces el código se escribe sin usarlo.
  // El filtro se vuelve a pedir ACÁ, al lado de su consulta, aunque `f` ya
  // existe arriba: la detectora comprueba que el constructor esté CERCA, y
  // tiene razón en exigirlo. Un filtro declarado sesenta líneas más arriba se
  // lee igual de bien hoy y se pierde en la próxima edición.
  const fe = filtro(req);
  const entradas = db.prepare(
    `SELECT item_id, warehouse_id, quantity, unit_cost, currency
       FROM inventory_movements
      WHERE movement_type IN ('receipt','transfer_in','adjustment_in')
        AND ${fe.sql}`).all(...fe.params);

  // ─── GOS-103 · SE AGRUPA POR MONEDA, Y LO SIN MONEDA SE DICE APARTE ──────
  //
  // Antes esto sumaba todos los costos en un solo número y devolvía
  // `inventory_value_sin_moneda: true` para avisar de que la cifra no
  // significaba nada. Ahora la bodega declara su moneda, el movimiento la
  // hereda, y la valorización se agrupa por moneda: una cifra de pesos y una
  // de dólares, cada una con su nombre, que es la «sección de inventario en
  // Colombia en pesos» de la respuesta 12.
  //
  // Los movimientos viejos no tienen moneda y NO se les inventa una. Un
  // movimiento de 2025 en una bodega colombiana pudo haberse capturado en
  // dólares, y rellenarlo desde el país de la bodega escribiría en la base una
  // suposición mía. Se cuentan aparte y se dicen.
  const valorDe = new Map();
  for (const e of entradas) {
    const clave = `${e.item_id}|${e.warehouse_id}`;
    if (!valorDe.has(clave)) valorDe.set(clave, new Map());
    const porMoneda = valorDe.get(clave);
    const moneda = e.currency || "SIN_MONEDA";
    if (!porMoneda.has(moneda)) porMoneda.set(moneda, []);
    porMoneda.get(moneda).push(Number(e.quantity ?? 0) * Number(e.unit_cost ?? 0));
  }

  res.json(rows.map(r => {
    const porMoneda = valorDe.get(`${r.item_id}|${r.warehouse_id}`) || new Map();
    const valores = {};
    for (const [moneda, lista] of porMoneda) {
      // La escala de producto se mantiene: el costo unitario lleva más
      // decimales que el importe, y redondear antes de sumar los pierde.
      const cod = moneda === "SIN_MONEDA" ? "USD" : moneda;
      valores[moneda] = M.roundAggregate(
        M.toDecimal(M.sumRates(lista, cod, ESCALA_PRODUCTO)), cod);
    }
    const monedas = Object.keys(valores).filter(m => m !== "SIN_MONEDA");
    return { ...r,
      // La moneda en que esa bodega valora su inventario.
      warehouse_currency: r.warehouse_currency ?? null,
      // Un valor por moneda. Es lo que permite leer el inventario colombiano en
      // pesos y el resto en dólares sin sumarlos.
      inventory_value_by_currency: valores,
      // `inventory_value` se conserva para no romper la pantalla y los informes
      // que ya lo leen, y solo trae cifra cuando hay UNA sola moneda: un número
      // suelto que mezcle pesos y dólares es el defecto que esto cierra.
      inventory_value: monedas.length === 1 ? valores[monedas[0]] : null,
      inventory_value_currency: monedas.length === 1 ? monedas[0] : null,
      // Y se dice qué falta, en vez de una bandera que solo decía «no se sabe».
      ...(valores.SIN_MONEDA !== undefined
        ? { valor_sin_moneda: valores.SIN_MONEDA,
            aviso: "Hay movimientos SIN moneda declarada, de antes de que la " +
                   "bodega la tuviera. No se les asigna una: un costo capturado " +
                   "en dólares no se vuelve pesos por estar en una bodega " +
                   "colombiana. Declare la moneda de la bodega y los nuevos " +
                   "movimientos la heredan." }
        : {}),
      ...(monedas.length > 1
        ? { aviso_mezcla: `Esta bodega tiene existencias valoradas en ` +
              `${monedas.join(" y ")}. No se suman: un total que mezcla pesos y ` +
              `dólares no es un total.` }
        : {}),
    };
  }));
});
// GOS-307 · La bitácora se acota POR EL PADRE, porque `entity_events` no tiene
// columna de empresa: la tabla es global por construcción, así que no hay dónde
// poner el filtro. Hasta acá, `GET /events/:type/:id` devolvía las anotaciones
// de cualquier id de cualquier empresa —y los ids son enteros corridos, así que
// no había nada que adivinar—. Lo que salía es `actor_name` por el JOIN, o sea
// quién de la otra empresa hizo cada cosa, y `details_json`, donde compras
// guarda el costo unitario con su moneda y los renglones de una recepción.
//
// Mismo defecto que GOS-221 cerró en la bitácora del cliente, en otra tabla.
//
// El mapa dice, por tipo, de qué tabla cuelga la entidad y por dónde se llega a
// su empresa. `inventory_reservation` NO tiene columna propia: se acota por su
// bodega. Lo que NO esté en el mapa se rechaza —dejar pasar lo desconocido es
// lo que volvería esto decoración el día que alguien registre un tipo nuevo—.
const PADRE_DE_LA_BITACORA = {
  purchase_request:     { sql: "SELECT organization_id AS org FROM purchase_requests WHERE id = ?" },
  purchase_order:       { sql: "SELECT organization_id AS org FROM purchase_orders WHERE id = ?" },
  goods_receipt:        { sql: "SELECT organization_id AS org FROM goods_receipts WHERE id = ?" },
  inventory_item:       { sql: "SELECT organization_id AS org FROM inventory_items WHERE id = ?" },
  warehouse:            { sql: "SELECT organization_id AS org FROM warehouses WHERE id = ?" },
  inventory_movement:   { sql: "SELECT organization_id AS org FROM inventory_movements WHERE id = ?" },
  inventory_reservation: { sql: `SELECT w.organization_id AS org
                                   FROM inventory_reservations r
                                   JOIN warehouses w ON w.id = r.warehouse_id
                                  WHERE r.id = ?` },
};
router.get("/events/:type/:id", verEventos, (req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });

  const padre = PADRE_DE_LA_BITACORA[req.params.type];
  if (!padre) return res.status(400).json({
    error: "TIPO_DE_ENTIDAD_DESCONOCIDO",
    detail: `No sé de qué empresa es un «${req.params.type}», así que no puedo ` +
            `decidir quién puede ver su bitácora. Tipos conocidos: ` +
            Object.keys(PADRE_DE_LA_BITACORA).join(", ") + ".",
  });

  const dueno = db.prepare(padre.sql).get(req.params.id);
  // 404 y no 403, que es la convención del repositorio para el id ajeno: un 403
  // confirmaría que ese número existe. El id inexistente y el ajeno responden
  // igual a propósito.
  if (!dueno || (f.organizationId !== null && dueno.org !== f.organizationId)) {
    return res.status(404).json({ error: "NO_ENCONTRADO",
      detail: "No hay bitácora para esa entidad." });
  }

  res.json(db.prepare(`SELECT e.*, u.name actor_name FROM entity_events e
      LEFT JOIN users u ON u.id = e.actor_id
     WHERE e.entity_type = ? AND e.entity_id = ?
     ORDER BY e.created_at DESC`).all(req.params.type, String(req.params.id)));
});

// ─── GOS-503 · EL COSTEO DE NACIONALIZACIÓN DE UNA ORDEN ────────────────────
//
// Dos rutas y ninguna lógica: el cálculo vive en el servicio, que a su vez
// reutiliza el motor aduanero de `agribusiness`. Una tercera copia de la
// fórmula en la capa de rutas es como se separan las tres.
//
// Leer el costeo pide VER compras; escribirlo pide EDITAR. No va bajo
// APROBAR: cargar el flete y el arancel es trabajo de quien arma la
// importación, no una autorización.
router.get("/orders/:id(\\d+)/costeo", verCompra, (req, res) => {
  const r = importCosting.leer(req.params.id, req.user);
  if (!r.ok) return res.status(r.error === "ORDEN_NO_ENCONTRADA" ? 404 : 403).json(r);
  res.json(r);
});

router.put("/orders/:id(\\d+)/costeo", editarCompra, (req, res) => {
  const r = importCosting.guardar(req.params.id, req.body || {}, req.user);
  if (!r.ok) {
    const estado = r.error === "ORDEN_NO_ENCONTRADA" ? 404
                 : r.error === "USUARIO_SIN_ALCANCE" ? 403 : 400;
    return res.status(estado).json(r);
  }
  res.json(r);
});

// ─── GOS-507 · LAS TOLERANCIAS DE MERMA, CON SU FUNDAMENTO ──────────────────
//
// Quien recibe un buque tiene derecho a ver de dónde sale el 5 % que el
// sistema aplica, sin buscarlo en un decreto. Y a ver que el trayecto
// terrestre NO tiene porcentaje cargado, con el motivo, en vez de suponer
// que el sistema está comparando algo que no compara.
router.get("/tolerancias-merma", verCompra, (_req, res) => {
  res.json({ ok: true, tolerancias: toleranciaMerma.todas() });
});

module.exports=router;
