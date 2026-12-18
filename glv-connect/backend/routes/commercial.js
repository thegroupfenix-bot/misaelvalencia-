"use strict";

const express = require("express");
const db      = require("../db/database");
const consecutivo = require("../services/consecutivo");
const { bitacora, cifrasDelCuerpo } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const M = require("../services/money");
const OT = require("../services/operationTerms");
// GOS-45 · Las cuatro consultas de este archivo que buscan la tarifa o la
// regla vigente usaban `date('now')`, que es UTC, y las dos que crean una
// matriz de precios estampaban `new Date().toISOString()`, que también.
//
// Entre las 19:00 y la medianoche de Bogotá eso hacía dos cosas a la vez: una
// tarifa creada en ese rato quedaba con fecha de mañana y por tanto NO se
// aplicaba al cotizar, y una que vencía hoy ya no se encontraba. Las dos
// mueven el precio que se le ofrece a un cliente.
//
// Ahora llaman al fragmento único, `fechaLocal.vigenteSql`, que además arregla
// el otro defecto que arrastraban: comparar la fecha '2026-12-07' contra el
// instante '2026-12-07 00:14:49' le quitaba un día a toda vigencia.
const fecha = require("../utils/fechaLocal");
const tenant = require("../services/tenantScope");
const hreq = require("../services/healthRequirements");

// ─── GOS-233 · El alcance de empresa en comercial ───────────────────────────
//
// Falla cerrado, como en el resto del sistema: en una ruta no hay llamada
// interna sin usuario, hay un usuario mal configurado.
//
// El nombre de la columna va a la vista en el texto de la consulta, que es lo
// que la detectora de fugas puede leer, y el `IS NULL` deja ver lo que no se
// pudo atribuir —la decisión está escrita en `routes/documents.js`—.
// La empresa de una fila nueva: la de quien la crea. Un operador de plataforma
// —que cruza empresas— tiene que decir en cuál, porque escribirle la suya
// metería la cotización en una empresa que estaba mirando de paso.
// ─── GOS-236 · UNA SOLA FORMA DE LEER UNA COTIZACIÓN ────────────────────────
//
// Nueve sitios de este archivo hacían `SELECT * FROM commercial_quotes WHERE
// id = ?` y después escribían. Acotar nueve copias a mano es cómo una se queda
// sin el filtro: va UNA función, y el fragmento para los UPDATE sale de la
// misma.
//
// Devuelve `null` cuando la cotización no es de esta empresa o no existe, y la
// ruta responde 404 en los dos casos: la diferencia ya diría que existe.
function cotizacionPropia(req, id) {
  const f = filtroDeEmpresa(req);
  if (!f.ok) return null;
  return db.prepare(`SELECT * FROM commercial_quotes
    WHERE id = ? AND (? = 1 OR organization_id = ? OR organization_id IS NULL)`)
    .get(id, ...f.params) || null;
}

// El fragmento para que cada UPDATE derive su propio filtro en vez de apoyarse
// en la lectura de arriba: una guarda vecina se borra en un refactor.
function filtroQ(req) {
  const f = filtroDeEmpresa(req);
  return f.ok
    ? { sql: "(? = 1 OR organization_id = ? OR organization_id IS NULL)", params: f.params }
    : { sql: "organization_id IS NULL", params: [] };
}

function empresaDelActor(req) {
  const sc = tenant.scope(req.user);
  if (!sc.ok) return null;
  if (sc.crossOrg) {
    const pedida = Number(req.body?.organization_id);
    return Number.isInteger(pedida) && pedida > 0 ? pedida : (sc.organizationId ?? null);
  }
  return sc.organizationId ?? null;
}

function filtroDeEmpresa(req) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  return { ok: true,
    sql: "(? = 1 OR organization_id = ? OR organization_id IS NULL)",
    params: [cruza, cruza ? null : f.args[0]] };
}

const router = express.Router();
router.use(authenticate);

const VALID_INCOTERMS = ["EXW","FCA","FAS","FOB","CFR","CIF","CPT","CIP","DAP","DPU","DDP"];

// ── Helpers ───────────────────────────────────────────────────────────────────

function quoteAudit(quoteId, action, actor, actorRole, before, after, result, detail) {
  try {
    db.prepare(`
      INSERT INTO commercial_quote_audit (quote_id, action, actor, actor_role, before_json, after_json, result, detail)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      quoteId, action, actor, actorRole,
      before ? JSON.stringify(before) : null,
      after  ? JSON.stringify(after)  : null,
      result || "OK",
      detail || null
    );
  } catch (e) {
    console.error("[commercial_quote_audit] failed to write:", e.message);
  }
}

function sanitizeForClient(quote) {
  const { base_cost, freight_cost, insurance_cost, operational_cost,
          total_cost_per_unit, target_margin, internal_notes, min_authorized_price,
          matrix_id, rule_id, ...pub } = quote;
  return pub;
}

function nextQuoteNumber() {
  // GOS-64 · El año de la serie, del día de la OPERACIÓN y no del reloj del
  // proceso. En UTC, el 31 de diciembre después de las 19:00 de Bogotá el
  // reloj ya dice el año entrante: el consecutivo saldría en la serie del año
  // que viene y la que cierra quedaría con un hueco que nadie puede explicar.
  const year = consecutivo.anioDeLaSerie();
  const seq = db.prepare(
    "UPDATE doc_id_sequences SET last_seq = last_seq + 1 WHERE type = 'QUOTE' RETURNING last_seq"
  ).get();
  return `GLV-Q-${year}-${String(seq.last_seq).padStart(5, "0")}`;
}

// ── PRICE MATRIX ──────────────────────────────────────────────────────────────

// GET /commercial/price-matrix  (level >= 40, not CLIENT/SUPPLIER)
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// El nivel 20 de consulta de cotizaciones se conserva: lo usa el portal
// del cliente, y subirlo dejaria clientes sin ver su propia cotizacion.
// Aprobar y rechazar comparten la accion APROBAR: decidir es una sola
// responsabilidad, y el sentido de la decision no cambia quien puede
// tomarla.
const verCom = requirePermOrLevel("commercial", "VER_TARIFA", 40);
const ver20 = requirePermOrLevel("commercial", "VER", 20);
const crear40 = requirePermOrLevel("commercial", "CREAR", 40);
const crear70 = requirePermOrLevel("commercial", "CREAR_TARIFA", 70);
const editar70 = requirePermOrLevel("commercial", "EDITAR", 70);
const aprobar = requirePermOrLevel("commercial", "APROBAR", 70);

router.get("/price-matrix", verCom, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") {
    return res.status(403).json({ error: "Acceso denegado — clientes externos no acceden a la matriz de precios." });
  }
  try {
    // GOS-377 · El filtro de empresa va DENTRO de la consulta. Lo que esta lista
    // muestra es la estructura de costo y el piso autorizado: ver el de otra
    // empresa del grupo es ver hasta donde puede negociar el vecino.
    const emp = filtroDeEmpresa(req);
    if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
    const rows = db.prepare(`
      SELECT m.*, p.name_es AS product_name
      FROM commercial_price_matrix m
      LEFT JOIN pc_products p ON p.id = m.product_id
      WHERE ${emp.sql.replace(/organization_id/g, "m.organization_id")}
      ORDER BY m.updated_at DESC
    `).all(...emp.params);
    return res.json(rows);
  } catch (e) {
    console.error("[GET /commercial/price-matrix]", e.message);
    return res.status(500).json({ error: "Error recuperando la matriz de precios." });
  }
});

// POST /commercial/price-matrix  (level >= 70 = COMMERCIAL_DIRECTOR+)
// ─── La validación de la matriz, en UN solo sitio ───────────────────────────
//
// EL DEFECTO QUE CIERRA
//
// `POST /price-matrix` validaba con cuidado: base_cost número >= 0,
// target_margin entre 0 y 0,99. `PATCH /price-matrix/:id` validaba SOLO
// `status`, y recalculaba el precio de venta desde el estado fusionado.
//
// Con eso, el precio autorizado de una ruta se podía dejar así —medido, no
// supuesto:
//
//   target_margin = 1      ->  sale_price = Infinity, y SQLite lo guarda
//   target_margin = 1.5    ->  sale_price = -20, un precio negativo
//   base_cost = -1000      ->  todo negativo
//   base_cost = "abc"      ->  "abc" + 0 + 0 + 0 = "abc000", NaN, guarda NULL
//   target_margin = null   ->  1 - null = 1, vende al costo sin un solo error
//
// Y `calculate` dice, con razón, que "todos los valores de precio salen
// exclusivamente de la matriz autorizada". Así que esos números pasaban a las
// cotizaciones del cliente.
//
// La validación no FALTABA en el código: faltaba en uno de los dos caminos.
// Por eso se extrae en lugar de copiarse: dos copias de la misma regla es
// exactamente cómo apareció esta diferencia.
const CAMPOS_COSTO = ["base_cost", "freight_cost", "insurance_cost", "operational_cost"];

function validarMatriz(m) {
  for (const c of CAMPOS_COSTO) {
    const v = m[c];
    if (v === undefined || v === null) {
      // base_cost es obligatorio; los otros tres tienen 0 por omisión, así que
      // si llegan nulos en un PATCH es porque alguien los borró a propósito.
      if (c === "base_cost") return `${c} es obligatorio.`;
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return `${c} debe ser un número (llegó ${JSON.stringify(v)}).`;
    }
    if (v < 0) return `${c} no puede ser negativo.`;
  }
  const tm = m.target_margin;
  if (typeof tm !== "number" || !Number.isFinite(tm) || tm < 0 || tm >= 1) {
    return "target_margin debe estar entre 0 y 0.99 (porcentaje decimal).";
  }
  return null;
}

// El precio de venta y el mínimo, derivados. Nunca vienen del cliente.
//
// El costo total se suma en unidades menores enteras: los cuatro componentes
// son columnas REAL y sumarlos con `+` arrastra el error de cada uno.
//
// El precio unitario SÍ se queda con seis decimales, y eso es a propósito: un
// precio por kilo puede valer legítimamente menos de un centavo, y redondearlo
// al exponente de la moneda lo convertiría en cero. Lo que tiene que caer en
// el exponente es el TOTAL de la línea, y de eso se encarga `lineTotal` al
// cotizar.
//
// GOS-27 · EL 1 % ERA DE OTRA COSA.
//
// Esto decía `RECARGO_MINIMO = 1.01` y el comentario decía que no cambiaba el
// número porque no sabía si ese 1 % era el que el dueño quería. Pregunté, y la
// respuesta cambió el planteamiento:
//
//   "venta de producto es el 12 % mínimo, en costo de armado de transporte
//    mínimo el 8 %, en armado de descargue, ensacado y almacenado mínimo el
//    12 %. En venta de productos agregamos el 12 al 15 %. Para protección o
//    reserva mínimo del 3 al 5 %."
//
// El mínimo no es un colchón sobre el costo: es el MARGEN del negocio, va del
// 8 al 12 % según qué se esté armando, y no hay UNO sino uno por tipo de
// operación. Un mínimo del 1 % dejaba autorizar cotizaciones muy por debajo de
// lo que la empresa necesita para operar, y lo dejaba pasar sin que nadie
// firmara nada.
//
// Ahora sale de `operation_terms`, que un usuario autorizado configura. El
// dueño fue explícito en que no quiere que el programador fije los
// porcentajes.
//
// El despeje es el mismo de siempre —margen sobre PRECIO, no sobre costo— así
// que un mínimo del 12 % da un precio mínimo de costo / 0,88.
function derivarPrecios(m, moneda) {
  // `sumRates` y no `sum`: estos cuatro son PRECIOS UNITARIOS, no importes.
  // `sum` redondea al exponente de la moneda, y con eso un costo legítimo de
  // 0,0042 dólares por kilo se convierte en cero y el precio de venta de la
  // ruta queda en cero. Me pasó al escribir esto, y lo detectó una prueba.
  const costoTotal = M.sumRates(CAMPOS_COSTO.map(c => m[c]), moneda);
  const venta = parseFloat((costoTotal / (1 - m.target_margin)).toFixed(6));

  // El mínimo autorizado se despeja del margen MÍNIMO del tipo de operación.
  const codigoTipo = m.operation_terms_code || "VENTA_PRODUCTO";
  const tipo = OT.porCodigo(codigoTipo);
  if (!tipo) {
    // No se inventa un mínimo. Sin condiciones comerciales para el tipo, la
    // entrada de matriz no se puede autorizar: dejarla pasar con un mínimo
    // supuesto es volver al 1 % con otro nombre.
    throw new Error(
      `No hay condiciones comerciales activas para el tipo de operación ` +
      `"${codigoTipo}". Un usuario autorizado tiene que agregarlo en ` +
      `Condiciones Comerciales antes de crear precios para él.`);
  }
  const margenMin = Number(tipo.margin_min_pct) || 0;
  const minimo = parseFloat((costoTotal / (1 - margenMin / 100)).toFixed(6));

  if (!Number.isFinite(venta) || !Number.isFinite(minimo)) {
    // No debería ocurrir con la validación delante, pero si ocurre es mejor
    // que se caiga que guardar Infinity como el precio autorizado de una ruta.
    throw new Error(`Precio derivado no finito (venta ${venta}, mínimo ${minimo})`);
  }
  return { costoTotal, venta, minimo,
           tipo: tipo.code, margen_minimo_pct: margenMin,
           objetivo: tipo.margin_target_min_pct == null ? null
             : { desde: tipo.margin_target_min_pct, hasta: tipo.margin_target_max_pct } };
}

router.post("/price-matrix", crear70, (req, res) => {
  try {
    const {
      product_id, product_code, origin_country, destination_country,
      incoterm = "CIF", currency = "USD", unit = "kg",
      base_cost, freight_cost = 0, insurance_cost = 0, operational_cost = 0,
      target_margin = 0.15, valid_from, valid_until,
      // GOS-27 · De qué tipo de operación es esta entrada. De ahí sale el
      // margen mínimo que la autoriza. Por omisión, venta de producto.
      operation_terms_code = "VENTA_PRODUCTO",
    } = req.body;

    // GOS-377 · De que empresa es este precio, y se decide ANTES de validar el
    // formulario: si no se puede establecer, el aviso llega antes de que alguien
    // llene doce campos. Un precio sin empresa seria visible para las tres, y el
    // filtro de lectura deja pasar las filas con empresa nula a proposito --es
    // la convencion de este archivo para lo heredado--, asi que una escritura
    // sin estampar abriria el hueco por el otro lado.
    const empresaActual = empresaDelActor(req);
    if (empresaActual == null) {
      return res.status(403).json({ ok: false, error: "SIN_EMPRESA",
        detail: "Su usuario no tiene empresa asignada, y un precio sin empresa " +
                "quedaria visible para todo el grupo. Pidale a un administrador " +
                "que se la asigne." });
    }

    if (!origin_country || !destination_country || base_cost == null) {
      return res.status(400).json({ error: "origin_country, destination_country y base_cost son obligatorios." });
    }
    if (!VALID_INCOTERMS.includes(incoterm)) {
      return res.status(400).json({ error: `Incoterm inválido. Válidos: ${VALID_INCOTERMS.join(", ")}` });
    }
    const campos = { base_cost, freight_cost, insurance_cost, operational_cost,
                     target_margin, operation_terms_code };
    const malo = validarMatriz(campos);
    if (malo) return res.status(400).json({ error: malo });

    // El tipo tiene que existir y estar activo ANTES de insertar: si no, la
    // entrada queda sin margen mínimo que la autorice y `derivarPrecios`
    // lanzaría después, desde otra pantalla.
    if (!OT.porCodigo(operation_terms_code)) {
      return res.status(400).json({
        error: `No hay condiciones comerciales activas para "${operation_terms_code}".`,
        code: "TIPO_OPERACION_DESCONOCIDO",
        disponibles: OT.listar().map(t => t.code),
      });
    }

    // Backend calculates sale_price and min_authorized_price — never from client
    const { venta: sale_price, minimo: min_authorized_price } = derivarPrecios(campos, currency);

    const result = db.prepare(`
      INSERT INTO commercial_price_matrix
        (product_id, product_code, origin_country, destination_country, incoterm,
         currency, unit, base_cost, freight_cost, insurance_cost, operational_cost,
         target_margin, min_authorized_price, sale_price, valid_from, valid_until, created_by,
         operation_terms_code, organization_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      product_id || null, product_code || null, origin_country, destination_country, incoterm,
      currency, unit, base_cost, freight_cost || 0, insurance_cost || 0, operational_cost || 0,
      target_margin, min_authorized_price, sale_price,
      valid_from || fecha.hoy(),
      valid_until || null,
      req.user.username,
      operation_terms_code,
      empresaActual
    );

    // La relectura se acota tambien: el id es propio --viene del INSERT de esta
    // misma peticion-- pero la detectora la marca igual, y tiene razon. Una
    // consulta que depende de que la linea de arriba siga ahi se abre el dia que
    // alguien la mueve, y queda pareciendo correcta.
    const matrix = db.prepare(
      "SELECT * FROM commercial_price_matrix WHERE id = ? AND organization_id IS ?")
      .get(result.lastInsertRowid, empresaActual);
    bitacora(req, {
      action: 'PRICE_MATRIX_CREATED',
      username: req.user.username,
      docId: String(matrix.id),
      ip: req.ip || ""
    });
    return res.status(201).json(matrix);
  } catch (e) {
    console.error("[POST /commercial/price-matrix]", e.message);
    return res.status(500).json({ error: "Error creando entrada de matriz de precios." });
  }
});

// PATCH /commercial/price-matrix/:id  (level >= 70)
router.patch("/price-matrix/:id", editar70, (req, res) => {
  try {
    // GOS-377 · El id viene de la peticion, asi que la pertenencia se comprueba
    // EN LA CONSULTA. A una entrada ajena se responde «no encontrada» y no
    // «no autorizado»: decir que existe pero es de otro ya revela que esa ruta
    // y ese producto tienen precio en otra empresa del grupo.
    const empresaActual = empresaDelActor(req);
    if (empresaActual == null) {
      return res.status(403).json({ ok: false, error: "SIN_EMPRESA",
        detail: "Su usuario no tiene empresa asignada." });
    }
    const existing = db.prepare(
      "SELECT * FROM commercial_price_matrix WHERE id = ? AND organization_id IS ?")
      .get(req.params.id, empresaActual);
    if (!existing) return res.status(404).json({ error: "Entrada de matriz no encontrada." });

    const allowed = ["origin_country","destination_country","incoterm","currency","unit",
                     "base_cost","freight_cost","insurance_cost","operational_cost",
                     "target_margin","valid_from","valid_until","status","product_id","product_code",
                     "operation_terms_code"];
    const sets = [], params = [];
    for (const key of allowed) {
      if (req.body[key] !== undefined) { sets.push(`${key} = ?`); params.push(req.body[key]); }
    }
    if (sets.length === 0) return res.status(400).json({ error: "No hay campos para actualizar." });
    if (req.body.status && !["ACTIVE","INACTIVE","SUPERSEDED"].includes(req.body.status)) {
      return res.status(400).json({ error: "status inválido." });
    }

    // Recalculate derived fields from merged state
    //
    // Se valida el ESTADO FUSIONADO, no el cuerpo de la petición: un PATCH que
    // solo manda `target_margin` tiene que validarse contra los costos que ya
    // están guardados, porque el precio se deriva de los dos juntos.
    const merged = { ...existing, ...req.body };
    const malo = validarMatriz(merged);
    if (malo) return res.status(400).json({ error: malo });

    if (req.body.operation_terms_code !== undefined &&
        !OT.porCodigo(req.body.operation_terms_code)) {
      return res.status(400).json({
        error: `No hay condiciones comerciales activas para ` +
               `"${req.body.operation_terms_code}".`,
        code: "TIPO_OPERACION_DESCONOCIDO",
        disponibles: OT.listar().map(t => t.code),
      });
    }

    const { venta: sale_price, minimo: min_authorized_price } =
      derivarPrecios(merged, merged.currency);
    sets.push("sale_price = ?", "min_authorized_price = ?", "updated_at = datetime('now')");
    params.push(sale_price, min_authorized_price, req.params.id);

    // La escritura se acota POR SI MISMA y no por la lectura de arriba: una
    // guarda que vive unas lineas mas arriba se borra en un refactor sin que
    // nada avise, y el UPDATE queda abierto pareciendo correcto.
    params.push(empresaActual);
    db.prepare(`UPDATE commercial_price_matrix SET ${sets.join(", ")} WHERE id = ? AND organization_id IS ?`)
      .run(...params);
    bitacora(req, {
      action: 'PRICE_MATRIX_UPDATED',
      username: req.user.username,
      docId: String(req.params.id),
      ip: req.ip || ""
    });

    return res.json(db.prepare(
      "SELECT * FROM commercial_price_matrix WHERE id = ? AND organization_id IS ?")
      .get(req.params.id, empresaActual));
  } catch (e) {
    console.error("[PATCH /commercial/price-matrix/:id]", e.message);
    return res.status(500).json({ error: "Error actualizando la matriz de precios." });
  }
});

// ── COMMERCIAL RULES ──────────────────────────────────────────────────────────

// GET /commercial/rules  (level >= 40, not CLIENT/SUPPLIER)
router.get("/rules", verCom, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") {
    return res.status(403).json({ error: "Acceso denegado — clientes externos no acceden a reglas comerciales." });
  }
  try {
    // GOS-377 · Mismo motivo que la matriz: lo que esta lista muestra es el
    // descuento maximo autorizado y el piso de precio de cada ruta.
    const emp = filtroDeEmpresa(req);
    if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
    const rows = db.prepare(`
      SELECT r.*, p.name_es AS product_name
      FROM commercial_rules r
      LEFT JOIN pc_products p ON p.id = r.product_id
      WHERE ${emp.sql.replace(/organization_id/g, "r.organization_id")}
      ORDER BY r.updated_at DESC
    `).all(...emp.params);
    return res.json(rows);
  } catch (e) {
    console.error("[GET /commercial/rules]", e.message);
    return res.status(500).json({ error: "Error recuperando reglas comerciales." });
  }
});

// POST /commercial/rules  (level >= 70)
// ─── La validación de la regla comercial, en UN solo sitio ──────────────────
//
// El mismo defecto que la matriz de precios, en el mismo archivo. `POST /rules`
// validaba `max_discount_pct` entre 0 y 100. `PATCH /rules/:id` no validaba
// NADA: ni el estado, ni el descuento, ni el piso de precio.
//
// Lo que eso dejaba hacer, medido:
//
//   min_price_floor = "abc"  ->  SQLite guarda el TEXTO "abc" en la columna
//                                REAL (afinidad), money.js lanza al leerlo, y
//                                cotizar esa ruta devuelve 500. La regla se ve
//                                normal en el listado.
//   status = "BANANA"        ->  la regla deja de ser ACTIVE, y como
//                                `calculate` EXIGE una regla vigente, esa ruta
//                                deja de poder cotizarse con un 422 que dice
//                                "no existe regla comercial" mientras la regla
//                                está ahí, a la vista.
//   max_discount_pct = 500   ->  un descuento del 500%.
//
// `min_price_floor` no se validaba en NINGUNO de los dos caminos, no solo en
// el PATCH: es el piso que decide si una cotización se bloquea por precio
// bajo, así que un texto ahí rompe el bloqueo que protege el margen.
const ESTADOS_REGLA = ["ACTIVE", "INACTIVE", "SUPERSEDED"];

function validarRegla(r) {
  if (r.status !== undefined && r.status !== null && !ESTADOS_REGLA.includes(r.status)) {
    // Sin esto, un estado mal escrito desactiva la regla en silencio y la
    // ruta deja de cotizar sin que nada señale por qué.
    return `status inválido. Válidos: ${ESTADOS_REGLA.join(", ")}.`;
  }
  const d = r.max_discount_pct;
  if (d !== undefined && d !== null) {
    if (typeof d !== "number" || !Number.isFinite(d) || d < 0 || d > 100) {
      return "max_discount_pct debe estar entre 0 y 100.";
    }
  }
  const piso = r.min_price_floor;
  if (piso !== undefined && piso !== null) {
    if (typeof piso !== "number" || !Number.isFinite(piso)) {
      return `min_price_floor debe ser un número (llegó ${JSON.stringify(piso)}).`;
    }
    if (piso < 0) return "min_price_floor no puede ser negativo.";
  }
  const vol = r.min_volume;
  if (vol !== undefined && vol !== null) {
    if (typeof vol !== "number" || !Number.isFinite(vol) || vol <= 0) {
      // Un volumen mínimo de cero o negativo hace que la regla aplique a todo,
      // que es lo contrario de poner un mínimo.
      return "min_volume debe ser un número mayor que cero.";
    }
  }
  return null;
}

router.post("/rules", crear70, (req, res) => {
  try {
    const {
      product_id, product_code, origin_country, destination_country, incoterm,
      min_volume, min_volume_unit = "kg", currency = "USD",
      min_price_floor, max_discount_pct = 0, valid_from, valid_until, notes,
    } = req.body;

    // De que empresa es esta regla, ANTES de validar el formulario.
    const empresaDeLaRegla = empresaDelActor(req);
    if (empresaDeLaRegla == null) {
      return res.status(403).json({ ok: false, error: "SIN_EMPRESA",
        detail: "Su usuario no tiene empresa asignada, y una regla sin empresa " +
                "autorizaria descuentos en todo el grupo." });
    }

    const maloRegla = validarRegla({ max_discount_pct, min_price_floor, min_volume });
    if (maloRegla) return res.status(400).json({ error: maloRegla });

    const result = db.prepare(`
      INSERT INTO commercial_rules
        (product_id, product_code, origin_country, destination_country, incoterm,
         min_volume, min_volume_unit, currency, min_price_floor, max_discount_pct,
         valid_from, valid_until, notes, created_by, organization_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      product_id || null, product_code || null, origin_country || null, destination_country || null, incoterm || null,
      min_volume || null, min_volume_unit, currency,
      min_price_floor || null, max_discount_pct,
      valid_from || fecha.hoy(),
      valid_until || null, notes || null,
      req.user.username,
      empresaDeLaRegla
    );

    const rule = db.prepare(
      "SELECT * FROM commercial_rules WHERE id = ? AND organization_id IS ?")
      .get(result.lastInsertRowid, empresaDeLaRegla);
    bitacora(req, {
      action: 'COMMERCIAL_RULE_CREATED',
      username: req.user.username,
      docId: String(rule.id),
      ip: req.ip || ""
    });
    return res.status(201).json(rule);
  } catch (e) {
    console.error("[POST /commercial/rules]", e.message);
    return res.status(500).json({ error: "Error creando regla comercial." });
  }
});

// PATCH /commercial/rules/:id  (level >= 70)
router.patch("/rules/:id", editar70, (req, res) => {
  try {
    const empresaDeLaRegla = empresaDelActor(req);
    if (empresaDeLaRegla == null) {
      return res.status(403).json({ ok: false, error: "SIN_EMPRESA",
        detail: "Su usuario no tiene empresa asignada." });
    }
    const existing = db.prepare(
      "SELECT * FROM commercial_rules WHERE id = ? AND organization_id IS ?")
      .get(req.params.id, empresaDeLaRegla);
    if (!existing) return res.status(404).json({ error: "Regla no encontrada." });

    const allowed = ["product_id","product_code","origin_country","destination_country","incoterm",
                     "min_volume","min_volume_unit","currency","min_price_floor","max_discount_pct",
                     "valid_from","valid_until","status","notes"];
    const sets = [], params = [];
    for (const key of allowed) {
      if (req.body[key] !== undefined) { sets.push(`${key} = ?`); params.push(req.body[key]); }
    }
    if (sets.length === 0) return res.status(400).json({ error: "No hay campos para actualizar." });

    // Se valida lo que LLEGA, no el estado fusionado: a diferencia de la
    // matriz de precios, aquí no se deriva ningún valor de la combinación de
    // campos, así que lo que ya está guardado no tiene por qué volver a
    // pasar la validación —y si una regla vieja tiene un valor que hoy no
    // aceptaríamos, un PATCH de otro campo no debería quedar bloqueado por
    // eso.
    const maloRegla = validarRegla(req.body);
    if (maloRegla) return res.status(400).json({ error: maloRegla });

    sets.push("updated_at = datetime('now')");
    params.push(req.params.id);

    // Se acota por si misma, no por la lectura de arriba.
    params.push(empresaDeLaRegla);
    db.prepare(`UPDATE commercial_rules SET ${sets.join(", ")} WHERE id = ? AND organization_id IS ?`)
      .run(...params);
    bitacora(req, {
      action: 'COMMERCIAL_RULE_UPDATED',
      username: req.user.username,
      docId: String(req.params.id),
      ip: req.ip || ""
    });
    return res.json(db.prepare(
      "SELECT * FROM commercial_rules WHERE id = ? AND organization_id IS ?")
      .get(req.params.id, empresaDeLaRegla));
  } catch (e) {
    console.error("[PATCH /commercial/rules/:id]", e.message);
    return res.status(500).json({ error: "Error actualizando regla comercial." });
  }
});

// ── COMMERCIAL QUOTES ─────────────────────────────────────────────────────────

// GET /commercial/quotes
router.get("/quotes", ver20, (req, res) => {
  try {
    const isClient = req.user.role === "CLIENT" || req.user.role === "SUPPLIER";
    // GOS-236 · El filtro de empresa va DENTRO del literal: la detectora lee el
    // texto de la consulta y una concatenación posterior le resulta invisible.
    const emp = filtroDeEmpresa(req);
    if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
    let sql = `
      SELECT q.*, p.name_es AS product_name_lookup, c.glv_code AS client_glv
      FROM commercial_quotes q
      LEFT JOIN pc_products p ON p.id = q.product_id
      LEFT JOIN clients c ON c.id = q.client_id
      WHERE (? = 1 OR q.organization_id = ? OR q.organization_id IS NULL)
    `;
    const params = [...emp.params];
    if (isClient) {
      if (!req.user.linked_client_id) return res.json([]);
      sql += " AND q.client_id = ? AND q.status = 'APPROVED'";
      params.push(req.user.linked_client_id);
    }

    // ─── GOS-446 · EL FILTRO DE ESTADO, QUE LA PANTALLA YA MANDABA ──────────
    //
    // La bandeja de aprobación pide `?status=PENDING_APPROVAL` y esta ruta no
    // leía el parámetro, así que devolvía TODAS. La pantalla no vuelve a
    // filtrar —pinta lo que llega—, de modo que quien aprueba cotizaciones veía
    // mezcladas las ya aprobadas y las rechazadas. Medido: con una pendiente y
    // una aprobada sembradas, la bandeja recibía las dos.
    //
    // Va DESPUÉS del filtro del cliente y no en su lugar: para el rol CLIENTE
    // el estado está fijado en APPROVED por su propia regla, y un `?status=`
    // en la petición no puede aflojarla. Si los dos se piden, se exigen los
    // dos, y un cliente pidiendo otro estado recibe vacío en vez de lo ajeno.
    const estado = String(req.query.status || "").trim();
    if (estado) { sql += " AND q.status = ?"; params.push(estado); }

    sql += " ORDER BY q.updated_at DESC LIMIT 100";

    const rows = db.prepare(sql).all(...params);
    // Lo no atribuido se VE marcado, igual que en documentos y tareas.
    const conMarca = rows.map(q => ({ ...q, sin_empresa: q.organization_id == null }));
    const result = isClient ? conMarca.map(sanitizeForClient) : conMarca;
    return res.json(result);
  } catch (e) {
    console.error("[GET /commercial/quotes]", e.message);
    return res.status(500).json({ error: "Error recuperando cotizaciones." });
  }
});

// GET /commercial/quotes/:id
router.get("/quotes/:id", ver20, (req, res) => {
  try {
    const empQ = filtroDeEmpresa(req);
    if (!empQ.ok) return res.status(403).json({ error: empQ.error, detail: empQ.detail });
    const quote = db.prepare(`
      SELECT q.*, p.name_es AS product_name_lookup, c.glv_code AS client_glv
      FROM commercial_quotes q
      LEFT JOIN pc_products p ON p.id = q.product_id
      LEFT JOIN clients c ON c.id = q.client_id
      WHERE q.id = ?
        AND (? = 1 OR q.organization_id = ? OR q.organization_id IS NULL)
    `).get(req.params.id, ...empQ.params);
    if (!quote) return res.status(404).json({ error: "Cotización no encontrada." });

    const isClient = req.user.role === "CLIENT" || req.user.role === "SUPPLIER";
    if (isClient) {
      if (req.user.linked_client_id !== quote.client_id) return res.status(403).json({ error: "Acceso denegado." });
      if (quote.status !== "APPROVED") return res.status(404).json({ error: "Cotización no encontrada." });
      return res.json(sanitizeForClient(quote));
    }

    const audit = db.prepare(
      "SELECT * FROM commercial_quote_audit WHERE quote_id = ? ORDER BY ts DESC LIMIT 50"
    ).all(quote.id);
    return res.json({ ...quote, audit });
  } catch (e) {
    console.error("[GET /commercial/quotes/:id]", e.message);
    return res.status(500).json({ error: "Error recuperando cotización." });
  }
});

// POST /commercial/quotes  — create draft (level >= 40, NOT CLIENT/SUPPLIER)
router.post("/quotes", crear40, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") {
    return res.status(403).json({ error: "Clientes externos no pueden crear cotizaciones." });
  }
  try {
    const {
      product_id, product_code, quantity, unit = "kg",
      incoterm = "CIF", currency = "USD",
      client_id, payment_conditions, validity_days = 15, internal_notes,
    } = req.body;
    // GOS-354 · Con `let` porque se NORMALIZAN más abajo: el código validado es
    // el que se guarda y el que consulta la admisibilidad. Guardar lo que llegó
    // del formulario y consultar lo normalizado deja las dos cosas en desacuerdo.
    let { origin_country, destination_country } = req.body;

    if (!origin_country || !destination_country || quantity == null) {
      return res.status(400).json({ error: "origin_country, destination_country y quantity son obligatorios." });
    }
    if (typeof quantity !== "number" || quantity <= 0) {
      return res.status(400).json({ error: "quantity debe ser un número positivo." });
    }
    // GOS-249 · Los días de validez de la cotización. `validity_days || 15`
    // dejaba entrar la cadena, y de ahí sale la FECHA de vencimiento: con
    // "1.500" la cotización vencía en día y medio en vez de en quince días, y
    // el cliente la recibía ya vencida.
    const numQ = cifrasDelCuerpo(req.body, { validity_days: {} });
    if (!numQ.ok) return res.status(400).json(numQ.error);
    if (!VALID_INCOTERMS.includes(incoterm)) {
      return res.status(400).json({ error: `Incoterm inválido. Válidos: ${VALID_INCOTERMS.join(", ")}` });
    }

    // GOS-352 · ¿Está abierto ese destino? La pregunta que nadie hacía.
    //
    // `health_requirement_routes` registra qué parejas origen-destino alguien
    // confirmó y cuáles RETIRÓ, y hasta hoy ninguna línea fuera del módulo de
    // ganadería la consultaba. Se podía cotizar a un destino que una persona
    // cerró a propósito, con fecha, autor y motivo escritos en la tabla.
    //
    // RETIRADA bloquea porque es una afirmación de una persona. SIN_DATO no
    // bloquea porque es silencio: el sistema no puede distinguir «esta ruta está
    // cerrada» de «esta ruta no se ha cargado todavía», y bloquear con el
    // catálogo a medio llenar dejaría al grupo sin poder cotizar a ningún
    // destino. El motivo completo está en `services/healthRequirements.js`.
    // GOS-354 · EL PAÍS TIENE QUE EXISTIR, y es lo que hacía esquivable el
    // bloqueo que yo mismo acababa de poner.
    //
    // Nada validaba los códigos de país al cotizar. Dos consecuencias, y la
    // segunda es mía:
    //
    //   1 · se podía cotizar a un país que no existe —«XX», «Pepe»— y la
    //       cotización quedaba guardada con un destino que nadie puede embarcar;
    //   2 · el bloqueo de ruta retirada o vencida (GOS-352, GOS-353) se ESQUIVA
    //       escribiendo el destino distinto: con «DZA» o «Argelia» en vez de
    //       «DZ», la consulta no encuentra la ruta cerrada y el sistema responde
    //       «nadie ha confirmado» en vez de bloquear. Una guarda cuya premisa
    //       nadie hace cumplir es una guarda que PARECE estar.
    //
    // No inventa una convención: `routes/clients.js` ya valida el código contra
    // `country_catalog` antes de asociarle un país a un cliente. Esto aplica la
    // misma, en el sitio donde se compromete el dinero.
    const paisValido = (c) => db.prepare(
      "SELECT 1 FROM country_catalog WHERE code = ? AND active = 1").get(c);
    const oPais = String(origin_country).trim().toUpperCase();
    const dPais = String(destination_country).trim().toUpperCase();
    for (const [campo, valor] of [["origin_country", oPais], ["destination_country", dPais]]) {
      if (!paisValido(valor)) {
        return res.status(400).json({
          error: "PAIS_DESCONOCIDO",
          detail: `«${valor}» no es un país del catálogo. Use el código de dos ` +
            `letras (CO, DZ, SA). Un destino que no está en el catálogo deja la ` +
            `cotización con una ruta que nadie puede comprobar ni bloquear.`,
          campo,
        });
      }
    }

    // Normalizados: la consulta de admisibilidad se hace con el MISMO código que
    // se validó, no con lo que llegó del formulario.
    origin_country = oPais;
    destination_country = dPais;

    const adm = hreq.admisibilidadDeRuta(origin_country, destination_country);

    // GOS-353 · La habilitación caducó. Bloquea igual que la retirada —una fecha
    // de vencimiento solo existe si una persona la escribió, así que es una
    // afirmación y no silencio— pero el mensaje es OTRO a propósito: el papel se
    // renueva, el destino no se cerró. Mandar a renovar un protocolo y mandar a
    // averiguar por qué cerró un país son dos tareas distintas, y un solo
    // mensaje para las dos manda a la persona a buscar el problema equivocado.
    if (adm.estado === "VENCIDA") {
      return res.status(409).json({
        error: "RUTA_VENCIDA",
        detail: `La habilitación de la ruta ${String(origin_country).toUpperCase()} → ` +
          `${String(destination_country).toUpperCase()} VENCIÓ` +
          (adm.vencio ? ` el ${String(adm.vencio).slice(0, 10)}` : "") +
          ". El destino no está cerrado: el protocolo caducó. Renuévelo y " +
          "vuelva a confirmar la ruta en Ganadería con la nueva vigencia.",
        origin_country, destination_country, vencio: adm.vencio ?? null,
      });
    }

    if (adm.estado === "RETIRADA") {
      return res.status(409).json({
        error: "RUTA_RETIRADA",
        detail: `La ruta ${String(origin_country).toUpperCase()} → ` +
          `${String(destination_country).toUpperCase()} fue RETIRADA` +
          (adm.desde ? ` el ${String(adm.desde).slice(0, 10)}` : "") +
          (adm.motivo ? `: ${adm.motivo}` : ".") +
          " Cotizar a un destino cerrado es el error que cuesta un contenedor " +
          "devuelto. Si la habilitación se recuperó, vuelva a confirmar la ruta " +
          "en Ganadería antes de cotizar.",
        origin_country, destination_country,
      });
    }

    let product_name_es = null;
    if (product_id) {
      const prod = db.prepare("SELECT name_es FROM pc_products WHERE id = ?").get(product_id);
      product_name_es = prod ? prod.name_es : null;
    }

    const quote_number = nextQuoteNumber();
    const dias = numQ.vals.validity_days ?? 15;
    // ─── GOS-472 · LA VIGENCIA SE CUENTA DESDE EL DÍA DE LA OPERACIÓN ───────
    //
    // Decía `new Date(Date.now() + dias * 86400000).toISOString()`, que cuenta
    // desde el día de UTC. Entre las 19:00 y la medianoche de Bogotá, UTC ya es
    // mañana: una cotización a 30 días quedaba venciendo a 31 por el calendario
    // de la operación.
    //
    // No es un detalle de presentación: `valid_until` es hasta cuándo el precio
    // está fijado. Un día de más es un día más de precio fijado que nadie
    // aprobó, y cinco horas de cada día las cotizaciones salían con ese día.
    //
    // POR QUÉ EL BARRIDO QUE YA EXISTE NO LO VIO: `fechas-del-negocio` busca
    // `new Date().toISOString()` —con paréntesis VACÍOS— y acá la forma es
    // `new Date(Date.now() + …)`. Misma falta, otra escritura. El barrido se
    // amplía en ese mismo archivo.
    //
    // Se ancla a MEDIODÍA del día local y no a medianoche: sumar días sobre una
    // medianoche cae en el borde de un cambio de horario y devuelve el día
    // anterior. El repositorio ya usa ese mediodía en sus pruebas.
    const valid_until = new Date(
      Date.parse(`${fecha.hoy()}T12:00:00Z`) + dias * 86400000
    ).toISOString().slice(0, 10);

    const result = db.prepare(`
      INSERT INTO commercial_quotes
        (quote_number, status, product_id, product_code, product_name_es, quantity, unit,
         origin_country, destination_country, incoterm, currency, client_id,
         payment_conditions, validity_days, valid_until, internal_notes, created_by,
         organization_id)
      VALUES (?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      quote_number,
      product_id || null, product_code || null, product_name_es,
      quantity, unit, origin_country, destination_country, incoterm, currency,
      client_id || null, payment_conditions || null, dias, valid_until,
      internal_notes || null, req.user.username,
      // GOS-236 · La empresa se ESTAMPA al crear. Una cotización que nace sin
      // dueño no se puede acotar después, y acá lo que queda expuesto es el
      // precio mínimo autorizado.
      empresaDelActor(req)
    );

    const empC = filtroDeEmpresa(req);
    const quote = db.prepare(`SELECT * FROM commercial_quotes
      WHERE id = ? AND (? = 1 OR organization_id = ? OR organization_id IS NULL)`)
      .get(result.lastInsertRowid, ...(empC.ok ? empC.params : [0, null]));
    quoteAudit(quote.id, "QUOTE_CREATED", req.user.username, req.user.role,
      null, { quote_number, status: "DRAFT", quantity, origin_country, destination_country }, "OK");

    // GOS-352 · El silencio queda REGISTRADO, no solo mostrado.
    //
    // Cuando nadie ha confirmado ni retirado la ruta, la cotización se emite
    // —es silencio, no un cierre— pero el hecho entra a la bitácora de la
    // cotización. Un aviso que solo se pinta en la pantalla se pierde con el
    // refresco, y después nadie puede decir si se cotizó a ciegas o sobre una
    // ruta comprobada. Con la línea en la bitácora, el día que un embarque se
    // devuelva se puede saber cuál de las dos cosas pasó.
    let aviso = null;
    // GOS-360 · La ruta está habilitada pero fue REABIERTA tras un cierre. No
    // bloquea —alguien con autoridad la reabrió— pero quien cotiza tiene que
    // saber que ese destino estuvo cerrado y por qué. La diferencia entre un
    // destino sin historia y uno que se reabrió tras un brote es exactamente lo
    // que alguien querría esconder reconfirmando la ruta, así que se dice.
    if (adm.estado === "CONFIRMADA" && adm.reabierta_tras) {
      aviso = `La ruta ${String(origin_country).toUpperCase()} → ` +
        `${String(destination_country).toUpperCase()} está habilitada, pero ` +
        `estuvo RETIRADA y se reabrió` +
        (adm.reabierta_el ? ` el ${String(adm.reabierta_el).slice(0, 10)}` : "") +
        `. Motivo del cierre anterior: ${adm.reabierta_tras}.`;
      quoteAudit(quote.id, "RUTA_REABIERTA", req.user.username, req.user.role,
        null, { origin_country, destination_country }, "AVISO", aviso);
    }
    if (adm.estado === "SIN_DATO") {
      aviso = `Nadie ha confirmado todavía la ruta ` +
        `${String(origin_country).toUpperCase()} → ` +
        `${String(destination_country).toUpperCase()}. La cotización se emite, ` +
        `pero el expediente sanitario de esa ruta está sin verificar: ` +
        `confírmela en Ganadería antes de comprometer el embarque.`;
      quoteAudit(quote.id, "RUTA_SIN_CONFIRMAR", req.user.username, req.user.role,
        null, { origin_country, destination_country }, "AVISO", aviso);
    }

    return res.status(201).json(aviso ? { ...quote, aviso_ruta: aviso } : quote);
  } catch (e) {
    console.error("[POST /commercial/quotes]", e.message);
    return res.status(500).json({ error: "Error creando cotización." });
  }
});

// POST /commercial/quotes/:id/calculate
// CRITICAL: Backend recalculates ALL price fields from authorized matrix.
// Browser-submitted price values are COMPLETELY IGNORED.
router.post("/quotes/:id/calculate", crear40, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") {
    return res.status(403).json({ error: "Clientes externos no pueden calcular cotizaciones." });
  }
  try {
    const empR = filtroDeEmpresa(req);
    if (!empR.ok) return res.status(403).json({ error: empR.error, detail: empR.detail });
    const quote = db.prepare(`SELECT * FROM commercial_quotes
      WHERE id = ? AND (? = 1 OR organization_id = ? OR organization_id IS NULL)`)
      .get(req.params.id, ...empR.params);
    if (!quote) return res.status(404).json({ error: "Cotización no encontrada." });
    if (quote.price_locked) return res.status(409).json({ error: "Cotización aprobada — precio bloqueado." });
    if (!["DRAFT","REJECTED"].includes(quote.status)) {
      return res.status(409).json({ error: "Solo cotizaciones en DRAFT o REJECTED pueden recalcularse." });
    }

    // Find active matrix entry — most specific first, then fall back to route-only
    //
    // GOS-377 · La busqueda se acota por la empresa DE LA COTIZACION, no por la
    // del actor. Es mas preciso: un operador que cruza a proposito calculando
    // una cotizacion de Miami tiene que gobernarse por el piso de Miami, no por
    // el suyo. Sin esto, la entrada «mas especifica» se tomaba sin mirar de
    // quien era, asi que el precio autorizado de una empresa podia gobernar la
    // cotizacion de otra --y el resultado sale coherente consigo mismo, que es
    // lo que lo hace dificil de ver--.
    //
    // Si la cotizacion no tiene empresa, no encuentra matriz y la ruta responde
    // que no hay precio autorizado. Es la falla segura: se niega a cotizar en
    // vez de cotizar con el piso de otro.
    let matrix = null;
    const routeParams = [quote.origin_country, quote.destination_country, quote.incoterm,
                         quote.organization_id ?? null];

    if (quote.product_id) {
      matrix = db.prepare(`
        SELECT * FROM commercial_price_matrix
        WHERE status = 'ACTIVE'
          AND origin_country = ? AND destination_country = ? AND incoterm = ?
          AND organization_id IS ?
          AND product_id = ?
          AND ${fecha.vigenteSql()}
        ORDER BY id DESC LIMIT 1
      `).get(...routeParams, quote.product_id);
    }

    if (!matrix && quote.product_code) {
      matrix = db.prepare(`
        SELECT * FROM commercial_price_matrix
        WHERE status = 'ACTIVE'
          AND origin_country = ? AND destination_country = ? AND incoterm = ?
          AND organization_id IS ?
          AND product_code = ?
          AND ${fecha.vigenteSql()}
        ORDER BY id DESC LIMIT 1
      `).get(...routeParams, quote.product_code);
    }

    // Route-level fallback (no product restriction)
    if (!matrix) {
      matrix = db.prepare(`
        SELECT * FROM commercial_price_matrix
        WHERE status = 'ACTIVE'
          AND origin_country = ? AND destination_country = ? AND incoterm = ?
          AND organization_id IS ?
          AND product_id IS NULL AND product_code IS NULL
          AND ${fecha.vigenteSql()}
        ORDER BY id DESC LIMIT 1
      `).get(...routeParams);
    }

    if (!matrix) {
      quoteAudit(quote.id, "CALCULATION_FAILED", req.user.username, req.user.role,
        { status: quote.status }, null, "BLOCKED", "No active price matrix entry found for route/product");
      return res.status(422).json({
        error: "No existe entrada activa en la matriz de precios para este producto y ruta.",
        blocked: true,
      });
    }

    // Find applicable commercial rule (product-specific first, then route-level).
    // Rules are only applicable when: active, not expired, AND min_volume is met by this order.
    const rule = db.prepare(`
      SELECT * FROM commercial_rules
      WHERE status = 'ACTIVE'
        AND organization_id IS ?
        AND (product_id = ? OR product_id IS NULL)
        AND (origin_country = ? OR origin_country IS NULL)
        AND (destination_country = ? OR destination_country IS NULL)
        AND (incoterm = ? OR incoterm IS NULL)
        AND ${fecha.vigenteSql()}
        AND (min_volume IS NULL OR min_volume <= ?)
      ORDER BY
        CASE WHEN product_id IS NOT NULL THEN 1 ELSE 0 END DESC,
        CASE WHEN origin_country IS NOT NULL THEN 1 ELSE 0 END DESC,
        CASE WHEN destination_country IS NOT NULL THEN 1 ELSE 0 END DESC,
        CASE WHEN incoterm IS NOT NULL THEN 1 ELSE 0 END DESC,
        id DESC
      LIMIT 1
    `).get(
      // Por la empresa DE LA COTIZACION, igual que la matriz: una cotizacion de
      // Miami tiene que autorizarse con el descuento maximo de Miami.
      quote.organization_id ?? null,
      quote.product_id || null,
      quote.origin_country, quote.destination_country, quote.incoterm,
      quote.quantity
    );

    // A commercial rule is mandatory for every calculation.
    // No active, valid, volume-matching rule → reject the request before any price is computed.
    if (!rule) {
      quoteAudit(quote.id, "CALCULATION_FAILED", req.user.username, req.user.role,
        { status: quote.status }, null, "BLOCKED",
        "No applicable commercial rule found — no active, valid, volume-matching rule for this product/route/incoterm");
      return res.status(422).json({
        error: "No existe regla comercial vigente, activa y aplicable para este producto, ruta, Incoterm y cantidad.",
        code: "COMMERCIAL_RULE_NOT_APPLICABLE",
        blocked: true,
      });
    }

    // All price values come exclusively from the authorized matrix
    //
    // ─── LA MONEDA DE LA MATRIZ MANDA, Y TIENE QUE COINCIDIR ─────────────────
    //
    // Los números salen de la matriz de precios; la etiqueta de moneda la
    // traía la cotización. El UPDATE de abajo nunca tocaba `currency`, así que
    // una matriz en USD alimentando una cotización en COP producía precios de
    // dólares ETIQUETADOS EN PESOS, sin un solo error.
    //
    // Un kilo a 4,50 presentado como 4,50 pesos, o 18.000 pesos presentados
    // como 18.000 dólares. No es un centavo: es la cotización que se le manda
    // al cliente y que después se convierte en factura.
    //
    // No se convierte automáticamente. Convertir exige una TRM y una regla de
    // cuál se usa —la del día de la cotización, la del embarque, la pactada en
    // el contrato— y eso es decisión del dueño, no mía. Así que se rechaza
    // diciendo las dos monedas, que es lo que permite arreglarlo.
    if (matrix.currency && quote.currency && matrix.currency !== quote.currency) {
      quoteAudit(quote.id, "CALCULATION_FAILED", req.user.username, req.user.role,
        { currency: quote.currency }, { matrix_currency: matrix.currency }, "BLOCKED",
        `Moneda de la cotización (${quote.currency}) distinta a la de la matriz (${matrix.currency})`);
      return res.status(422).json({
        error: `La cotización está en ${quote.currency} y la matriz de precios autorizada ` +
               `para esta ruta está en ${matrix.currency}. No se convierte automáticamente: ` +
               `hace falta decidir con qué tasa y de qué fecha.`,
        code: "CURRENCY_MISMATCH",
        quote_currency: quote.currency, matrix_currency: matrix.currency,
        blocked: true,
      });
    }
    const moneda = matrix.currency || quote.currency || M.DEFAULT_CURRENCY;

    const base_cost          = matrix.base_cost;
    const freight_cost       = matrix.freight_cost;
    const insurance_cost     = matrix.insurance_cost;
    const operational_cost   = matrix.operational_cost;

    // Los cuatro costos son columnas REAL y sumarlos con `+` acumula el error
    // de cada uno. Se suman con `sumRates` y NO con `sum`, porque son precios
    // UNITARIOS y no importes: `sum` redondea al exponente de la moneda, y con
    // eso un costo legítimo de 0,0042 dólares por kilo se vuelve cero.
    //
    // Esa es la versión corregida. La primera que escribí usaba `sum` y tenía
    // exactamente ese defecto; lo encontró una prueba del precio unitario que
    // había escrito para otra cosa.
    const total_cost_per_unit = M.sumRates(
      [base_cost, freight_cost, insurance_cost, operational_cost], moneda);

    const target_margin      = matrix.target_margin;
    const price_per_unit     = matrix.sale_price;
    const min_authorized_price = matrix.min_authorized_price;

    // `total_value` se guardaba como (precio × cantidad).toFixed(4).
    //
    // Cuatro decimales no son la precisión de NINGUNA moneda que este sistema
    // maneje para un total: el dólar tiene dos, el dinar tres, el yen cero. Un
    // total con medio centavo no se puede facturar, y esta cotización es la
    // que se convierte en factura electrónica.
    //
    // Peor: `toFixed` redondea sobre el texto decimal de un doble que ya es
    // inexacto. 1,005 × 3 da 3.0149999999999997 en coma flotante, y toFixed(4)
    // lo deja en 3,015 —medio centavo— cuando en dólares son 3,02.
    //
    // `lineTotal` multiplica en unidades menores con escala extra y redondea
    // UNA sola vez al exponente de la moneda. Es el mismo cálculo que ya hace
    // la facturación, así que la cotización y la factura dan igual.
    const total_value = M.toDecimal(M.lineTotal({
      unitPrice: price_per_unit, quantity: quote.quantity, currency: moneda,
    }));

    // Check effective floor from rule (rule is guaranteed non-null at this point)
    const ruleFloor    = rule.min_price_floor || 0;
    // El piso efectivo se compara en unidades menores enteras: con flotantes,
    // un precio exactamente igual al mínimo puede quedar por debajo por un
    // error de representación y bloquear una cotización legítima.
    const minMatriz = M.fromDecimal(min_authorized_price || 0, moneda);
    const minRegla  = M.fromDecimal(ruleFloor, moneda);
    const minMoney  = M.max(minMatriz, minRegla);
    const effectiveMin = M.toDecimal(minMoney);

    if (M.lt(M.fromDecimal(price_per_unit || 0, moneda), minMoney)) {
      try {
        // GOS-236 · La tarea hereda la empresa DE LA COTIZACIÓN. Antes nacía
        // sin empresa, así que el aviso de «precio inferior al mínimo» de una
        // empresa aparecía en la lista de las tres —y ese aviso dice el
        // mínimo autorizado—.
        db.prepare(`
          INSERT INTO tasks (title, description, priority, status, organization_id)
          VALUES (?, ?, 'high', 'pending',
                  (SELECT organization_id FROM commercial_quotes WHERE id = ?))
        `).run(
          `PRECIO INFERIOR AL MÍNIMO — ${quote.quote_number}`,
          `Cotización ${quote.quote_number}: precio calculado (${price_per_unit}) es inferior al mínimo autorizado (${effectiveMin}). Requiere revisión del COMMERCIAL_DIRECTOR.`
        );
      } catch (_) {}

      quoteAudit(quote.id, "PRICE_BELOW_MINIMUM", req.user.username, req.user.role,
        { price_per_unit: quote.price_per_unit }, { price_per_unit, effectiveMin }, "BLOCKED",
        `Precio ${price_per_unit} < mínimo ${effectiveMin}`);

      return res.status(422).json({
        error: "Precio calculado inferior al mínimo autorizado. Se creó tarea interna para revisión.",
        price_per_unit, min_authorized_price: effectiveMin, blocked: true,
      });
    }

    const now = new Date().toISOString();
    const fqc = filtroQ(req);
    db.prepare(`
      UPDATE commercial_quotes SET
        base_cost = ?, freight_cost = ?, insurance_cost = ?, operational_cost = ?,
        total_cost_per_unit = ?, target_margin = ?, price_per_unit = ?,
        total_value = ?, min_authorized_price = ?,
        -- La moneda se guarda junto con los números que la matriz autorizó.
        -- Antes no se tocaba, así que una cotización podía quedar con cifras
        -- de una moneda y la etiqueta de otra y nadie lo veía.
        currency = ?,
        matrix_id = ?, rule_id = ?,
        calculated_by = ?, calculated_at = ?,
        status = 'DRAFT', updated_at = datetime('now')
      WHERE id = ? AND ${fqc.sql}
    `).run(
      base_cost, freight_cost, insurance_cost, operational_cost,
      total_cost_per_unit, target_margin, price_per_unit,
      total_value, min_authorized_price,
      moneda,
      matrix.id, rule.id,
      req.user.username, now,
      quote.id, ...fqc.params
    );

    const updated = cotizacionPropia(req, quote.id);
    quoteAudit(quote.id, "CALCULATED", req.user.username, req.user.role,
      { price_per_unit: quote.price_per_unit, status: quote.status },
      { price_per_unit, total_value, matrix_id: matrix.id, rule_id: rule.id },
      "OK");

    return res.json(updated);
  } catch (e) {
    console.error("[POST /commercial/quotes/:id/calculate]", e.message);
    return res.status(500).json({ error: "Error calculando cotización." });
  }
});

// POST /commercial/quotes/:id/submit  (level >= 40, NOT CLIENT/SUPPLIER)
router.post("/quotes/:id/submit", crear40, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") {
    return res.status(403).json({ error: "Acceso denegado." });
  }
  try {
    const quote = cotizacionPropia(req, req.params.id);
    if (!quote) return res.status(404).json({ error: "Cotización no encontrada." });
    if (quote.status !== "DRAFT") return res.status(409).json({ error: "Solo DRAFT puede enviarse a aprobación." });
    if (!quote.price_per_unit) return res.status(422).json({ error: "Calcule la cotización antes de enviarla." });

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE commercial_quotes SET
        status = 'PENDING_APPROVAL', submitted_by = ?, submitted_at = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(req.user.username, now, quote.id);

    const updated = cotizacionPropia(req, quote.id);
    quoteAudit(quote.id, "SUBMITTED", req.user.username, req.user.role,
      { status: "DRAFT" }, { status: "PENDING_APPROVAL", submitted_by: req.user.username }, "OK");

    try {
      // ALCANCE GLOBAL A PROPOSITO: busca a quién AVISARLE por su cargo —la
      // PREGUNTA 12 del dueño—. Acotarlo puede dejar la tarea de aprobación sin
      // destinatario si la empresa no tiene a nadie en esos cargos, y una tarea
      // sin dueño es una tarea que nadie cierra. No la decido yo.
      const approver = db.prepare(
        "SELECT id FROM users WHERE role IN ('COMMERCIAL_DIRECTOR','DIRECTOR','SUPER_ADMIN') AND active = 1 ORDER BY id LIMIT 1"
      ).get();
      db.prepare(`
        INSERT INTO tasks (title, description, priority, assigned_to, created_by, status)
        VALUES (?, ?, 'high', ?, NULL, 'pending')
      `).run(
        `COTIZACIÓN PENDIENTE APROBACIÓN — ${quote.quote_number}`,
        `Cotización ${quote.quote_number} requiere aprobación comercial. Precio calculado por backend: ${quote.price_per_unit} ${quote.currency}/${quote.unit}.`,
        approver ? approver.id : null
      );
    } catch (_) {}

    return res.json(updated);
  } catch (e) {
    console.error("[POST /commercial/quotes/:id/submit]", e.message);
    return res.status(500).json({ error: "Error enviando cotización a aprobación." });
  }
});

// POST /commercial/quotes/:id/approve  (level >= 70)
router.post("/quotes/:id/approve", aprobar, (req, res) => {
  try {
    const quote = cotizacionPropia(req, req.params.id);
    if (!quote) return res.status(404).json({ error: "Cotización no encontrada." });
    if (quote.status !== "PENDING_APPROVAL") {
      return res.status(409).json({ error: "Solo cotizaciones PENDING_APPROVAL pueden aprobarse." });
    }
    if (!quote.price_per_unit) {
      return res.status(422).json({ error: "Cotización sin precio calculado — recalcule antes de aprobar." });
    }
    if (quote.price_per_unit < quote.min_authorized_price) {
      quoteAudit(quote.id, "APPROVAL_BLOCKED", req.user.username, req.user.role,
        { price_per_unit: quote.price_per_unit }, null, "BLOCKED",
        `Precio ${quote.price_per_unit} < mínimo ${quote.min_authorized_price}`);
      return res.status(422).json({
        error: "Precio inferior al mínimo autorizado. No se puede aprobar.",
        blocked: true,
      });
    }

    const now = new Date().toISOString();
    const fq = filtroQ(req);
    db.prepare(`
      UPDATE commercial_quotes SET
        status = 'APPROVED', approved_by = ?, approved_at = ?,
        price_locked = 1, updated_at = datetime('now')
      WHERE id = ? AND ${fq.sql}
    `).run(req.user.username, now, quote.id, ...fq.params);

    const updated = cotizacionPropia(req, quote.id);

    // ─── GOS-446 · EL COMENTARIO DE LA APROBACIÓN, QUE SE PERDÍA ────────────
    //
    // La pantalla manda `{ comment }` al aprobar y esta ruta no lo leía: se
    // caía entero. El rechazo, en cambio, guarda su motivo en la columna
    // `rejection_reason` Y en la bitácora. Esa asimetría era el defecto:
    // «aprobada sujeta a que confirmen el flete» es parte de la aprobación, y
    // sin ella queda un visto bueno sin su condición.
    //
    // Va al `detail` de la bitácora de la cotización, que existe para esto, y
    // no a una columna nueva: el comentario es del ACTO de aprobar, no un
    // atributo de la cotización —la próxima aprobación tendría el suyo—.
    const comentario = String(req.body?.comment || "").trim().slice(0, 500);

    // El comentario va en `detail`, el OCTAVO argumento. Lo puse de séptimo y
    // cayó en `result`, que es donde va el «OK»: la prueba lo encontró con el
    // detalle en nulo. Leer la firma habría costado menos que contar.
    quoteAudit(quote.id, "APPROVED", req.user.username, req.user.role,
      { status: "PENDING_APPROVAL" },
      { status: "APPROVED", approved_by: req.user.username, price_locked: 1 },
      "OK", comentario || null);

    bitacora(req, {
      action: 'COMMERCIAL_QUOTE_APPROVED',
      username: req.user.username,
      docId: quote.quote_number,
      ip: req.ip || ""
    });

    return res.json(updated);
  } catch (e) {
    console.error("[POST /commercial/quotes/:id/approve]", e.message);
    return res.status(500).json({ error: "Error aprobando cotización." });
  }
});

// POST /commercial/quotes/:id/reject  (level >= 70)
router.post("/quotes/:id/reject", aprobar, (req, res) => {
  try {
    const quote = cotizacionPropia(req, req.params.id);
    if (!quote) return res.status(404).json({ error: "Cotización no encontrada." });
    if (!["PENDING_APPROVAL","DRAFT"].includes(quote.status)) {
      return res.status(409).json({ error: "Cotización no puede rechazarse en su estado actual." });
    }
    const { reason } = req.body;

    const now = new Date().toISOString();
    const fq = filtroQ(req);
    db.prepare(`
      UPDATE commercial_quotes SET
        status = 'REJECTED', rejected_by = ?, rejected_at = ?,
        rejection_reason = ?, updated_at = datetime('now')
      WHERE id = ? AND ${fq.sql}
    `).run(req.user.username, now, reason || null, quote.id, ...fq.params);

    const updated = cotizacionPropia(req, quote.id);
    quoteAudit(quote.id, "REJECTED", req.user.username, req.user.role,
      { status: quote.status }, { status: "REJECTED", rejection_reason: reason }, "OK");

    bitacora(req, {
      action: 'COMMERCIAL_QUOTE_REJECTED',
      username: req.user.username,
      docId: quote.quote_number,
      ip: req.ip || ""
    });

    return res.json(updated);
  } catch (e) {
    console.error("[POST /commercial/quotes/:id/reject]", e.message);
    return res.status(500).json({ error: "Error rechazando cotización." });
  }
});

// POST /commercial/quotes/:id/link-document  (level >= 40, NOT CLIENT/SUPPLIER)
router.post("/quotes/:id/link-document", crear40, (req, res) => {
  if (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") {
    return res.status(403).json({ error: "Acceso denegado." });
  }
  try {
    const quote = cotizacionPropia(req, req.params.id);
    if (!quote) return res.status(404).json({ error: "Cotización no encontrada." });
    if (quote.status !== "APPROVED") {
      return res.status(409).json({ error: "Solo cotizaciones APPROVED pueden vincularse a documentos." });
    }

    const { doc_id } = req.body;
    if (!doc_id) return res.status(400).json({ error: "doc_id es obligatorio." });

    // ─── GOS-233 · Vincular un documento AJENO a una cotización propia ──────
    //
    // Acá la fuga era de ESCRITURA: sin filtro de empresa, una empresa del
    // grupo vinculaba el documento de otra a su cotización, y el UPDATE de
    // abajo le escribía `quote_id` DENTRO del documento ajeno. No es leer de
    // más: es modificar el expediente comercial de otra empresa.
    const fdoc = filtroDeEmpresa(req);
    if (!fdoc.ok) return res.status(403).json({ error: fdoc.error, detail: fdoc.detail });
    const doc = db.prepare(`SELECT id, type FROM documents
      WHERE id = ? AND ${fdoc.sql}`).get(doc_id, ...fdoc.params);
    // 404 y no 403: un documento de otra empresa no debe distinguirse de uno
    // que no existe.
    if (!doc) return res.status(404).json({ error: "Documento no encontrado." });
    if (!["SCO","FCO","SPA"].includes(doc.type)) {
      return res.status(400).json({ error: "Solo SCO, FCO y SPA pueden vincularse a cotizaciones." });
    }

    const fq = filtroQ(req);
    db.prepare(`UPDATE commercial_quotes SET doc_id = ?, updated_at = datetime('now')
      WHERE id = ? AND ${fq.sql}`).run(doc_id, quote.id, ...fq.params);
    // La escritura deriva su propio filtro: la guarda vecina se borra en un
    // refactor y el UPDATE queda abierto sin que nada avise.
    const vinculado = db.prepare(`UPDATE documents SET quote_id = ?
      WHERE id = ? AND ${fdoc.sql}`).run(quote.id, doc_id, ...fdoc.params);
    if (!vinculado.changes) {
      return res.status(404).json({ error: "Documento no encontrado." });
    }

    const updated = cotizacionPropia(req, quote.id);
    quoteAudit(quote.id, "DOCUMENT_LINKED", req.user.username, req.user.role,
      { doc_id: quote.doc_id }, { doc_id, doc_type: doc.type }, "OK");

    return res.json(updated);
  } catch (e) {
    console.error("[POST /commercial/quotes/:id/link-document]", e.message);
    return res.status(500).json({ error: "Error vinculando cotización a documento." });
  }
});

module.exports = router;
