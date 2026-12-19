"use strict";
const express=require("express");
const db=require("../db/database");
const {authenticate}=require("../middleware/auth");
const {requireLevel}=require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");
const M = require("../services/money");
const fechaLocal = require("../utils/fechaLocal");

// ─── GOS-108 · El tablero ejecutivo también es de UNA empresa ───────────────
//
// Al acotar el inventario, la detectora marcó cuatro consultas de este
// archivo, y tenía razón: el valor del inventario, el conteo de stock bajo y
// el valor POR BODEGA sumaban las empresas del grupo en una sola cifra. Un
// gerente de Miami veía la mercancía de Colombia dentro de su propio KPI.
//
// Falla cerrado, igual que en compras: un usuario cuya empresa no se puede
// resolver no ve el tablero, en vez de verlo entero.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  return { ok: true, sql: f.sql || "1=1", params: f.args || [] };
}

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

const router=express.Router();
router.use(authenticate);

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
const verEjec = requirePermOrLevel("management", "VER", 65);

router.get("/executive",verEjec,(req,res)=>{
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ error: f.detail, code: f.error });
  const fi = filtro(req, "i"), fw = filtro(req, "w"), fm = filtro(req, "m");
  const scalar=(sql,...args)=>db.prepare(sql).get(...args)?.value || 0;
  const openAlerts=scalar("SELECT COUNT(*) value FROM operational_alerts WHERE status='open'");
  // ─── GOS-204 · TRES CIFRAS QUE IGNORABAN EL FILTRO DE ESTE MISMO TABLERO ─
  //
  // El informe calcula `filtro(req)` arriba y lo usa para el inventario, y
  // estas dos cifras no lo usaban: el tablero de una empresa del grupo contaba
  // las solicitudes y las órdenes de compra de las otras dos. No es un dato
  // faltante, es una cifra equivocada presentada como la suya, y sobre ella se
  // decide.
  //
  // La de alertas operativas NO se acota, y es a propósito: `operational_alerts`
  // cuelga de `tasks`, que no tiene columna de empresa. Que un supervisor vea
  // las tareas de las tres es el comportamiento declarado mientras el dueño
  // conteste la PREGUNTA 15. Acotarla acá decidiría esa pregunta por él, en una
  // cifra de un tablero y sin decirlo.
  const fr = filtro(req, "r"), fo = filtro(req, "o");
  const pendingRequests=scalar(`SELECT COUNT(*) value FROM purchase_requests r
    WHERE r.status IN ('draft','submitted') AND ${fr.sql}`, ...fr.params);
  const pendingOrders=scalar(`SELECT COUNT(*) value FROM purchase_orders o
    WHERE o.status IN ('issued','partially_received') AND ${fo.sql}`, ...fo.params);
  const lowStock=scalar(`SELECT COUNT(*) value FROM (
    SELECT i.id,w.id,COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity ELSE 0 END),0) physical
    FROM inventory_items i CROSS JOIN warehouses w LEFT JOIN inventory_movements m ON m.item_id=i.id AND m.warehouse_id=w.id AND ${fm.sql}
    WHERE i.active=1 AND w.active=1 AND ${fi.sql} AND ${fw.sql} GROUP BY i.id,w.id HAVING physical < i.minimum_stock
  )`, ...fm.params, ...fi.params, ...fw.params);
  // GOS-65 · El valor del inventario se calcula en unidades menores.
  //
  // Acá iba un `SUM(CASE ... quantity*unit_cost ...)` con `roundAggregate`
  // aplicado después. Eso es un producto en punto flotante por movimiento,
  // sumado también en punto flotante, y redondear al final NO recupera lo
  // perdido: el error ya está dentro del número que devolvió SQLite. Medido:
  // cien valores de 1 234 567,89 dan 123 456 788,99999999.
  //
  // Los movimientos se leen y se calculan abajo, cuando ya se sabe la moneda.
  const movimientosInv = db.prepare(
    `SELECT warehouse_id, movement_type, quantity, unit_cost
       FROM inventory_movements WHERE ${f.sql}`).all(...f.params);

  // DOS COSAS DISTINTAS, Y LA SEGUNDA ES LA GRAVE.
  //
  // La primera: la suma viene de columnas REAL y acumula el error de cada
  // movimiento. Se redondea en el borde.
  //
  // La segunda: `inventory_movements` NO guarda moneda. La hereda de la orden
  // de compra que la origino, y las ordenes si tienen moneda. Si hay ordenes
  // en monedas distintas, esta suma esta sumando pesos con dolares y el
  // numero no significa nada —y no se nota, porque sale un numero.
  //
  // No se inventa una respuesta: se mide. Si detecta mas de una moneda detras
  // de los movimientos, lo DICE en la respuesta en lugar de callarlo. Que
  // hacer con eso —convertir a una moneda de presentacion con que TRM, o
  // mostrar el valor separado por moneda— es decision del propietario, y esta
  // como pregunta en docs/COLA_DE_TRABAJO.md.
  // GOS-502 · AHORA LA MONEDA SE LEE DEL PROPIO MOVIMIENTO.
  //
  // El comentario de arriba decia que `inventory_movements` NO guarda moneda.
  // Era cierto cuando se escribio y dejo de serlo: la columna existe, los dos
  // escritores de ajuste siempre la llenaron, y desde GOS-502 la recepcion
  // tambien --tomandola de la orden, que es quien la conoce--.
  //
  // El JOIN de antes solo veia lo que entro por recepcion. Un ajuste manual,
  // un traslado o una salida aportaban su costo a un total cuya moneda se
  // habia deducido de OTROS movimientos, asi que el aviso de monedas
  // mezcladas podia callarse justo cuando habia mezcla.
  //
  // Se conserva el camino viejo como respaldo, y no por prudencia vaga: los
  // movimientos escritos ANTES de este cambio tienen la columna en nulo, y
  // sin el respaldo su moneda se perderia y el aviso diria que no hay mezcla
  // donde la hay. El respaldo se puede quitar el dia que no quede ninguno.
  const fmc = filtro(req, "m");
  const monedasInventario = db.prepare(`SELECT DISTINCT
      COALESCE(m.currency, o.currency) AS c
    FROM inventory_movements m
    LEFT JOIN goods_receipts g ON g.id = m.reference_id AND m.reference_type = 'goods_receipt'
    LEFT JOIN purchase_orders o ON o.id = g.purchase_order_id
    WHERE COALESCE(m.currency, o.currency) IS NOT NULL AND ${fmc.sql}`)
    .all(...fmc.params).map(r => r.c);
  const monedaInventario = monedasInventario.length === 1
    ? monedasInventario[0] : M.DEFAULT_CURRENCY;
  // El signo por tipo de movimiento, en un solo lugar: estaba escrito dos
  // veces en el mismo CASE de SQL y una tercera en la consulta por bodega.
  const ENTRADA_INV = ["receipt", "transfer_in", "adjustment_in"];
  const SALIDA_INV  = ["issue", "transfer_out", "adjustment_out"];
  const signoInv = (tipo) => ENTRADA_INV.includes(tipo) ? 1
                           : SALIDA_INV.includes(tipo) ? -1 : 0;
  // Los productos NO se redondean por línea: eso cambiaría el total, y
  // redondear por línea o al final es una política contable que no me toca
  // decidir. Se suman a escala 6 —exacto, sin punto flotante— y se redondea
  // una sola vez, que es lo que el sistema ya hacía. Ver ESCALA_PRODUCTO.
  const valorDeMovimiento = (m) => {
    const s = signoInv(m.movement_type);
    if (!s) return 0;
    return s * Number(m.quantity ?? 0) * Number(m.unit_cost ?? 0);
  };

  const inventoryValue = M.roundAggregate(M.toDecimal(M.sumRates(
    movimientosInv.map(valorDeMovimiento), monedaInventario, ESCALA_PRODUCTO)),
    monedaInventario);
  // GOS-204 · Ésta era la peor de las tres: no es una cifra, es la LISTA, con
  // el código de la orden, la fecha y el NOMBRE DEL PROVEEDOR de las órdenes
  // vencidas de las otras empresas del grupo.
  const fov = filtro(req, "o");
  const overdueOrders=db.prepare(`SELECT o.id,o.code,o.supplier_name,o.expected_date,o.status,
    CAST(julianday('now')-julianday(o.expected_date) AS INTEGER) late_days
    FROM purchase_orders o WHERE o.expected_date IS NOT NULL AND date(o.expected_date)<date('now')
    AND o.status IN ('issued','partially_received') AND ${fov.sql}
    ORDER BY o.expected_date LIMIT 50`).all(...fov.params);
  // Igual por bodega: la agrupación pasa a memoria porque la SUMA tenía que
  // salir de SQL. Reusa los movimientos ya leídos y la misma función de signo,
  // en vez de repetir el CASE por tercera vez.
  const fb = filtro(req);
  const bodegas = db.prepare(
    `SELECT id, code, name FROM warehouses WHERE active=1 AND ${fb.sql}`)
    .all(...fb.params);
  const porBodega = new Map();
  for (const m of movimientosInv) {
    if (!porBodega.has(m.warehouse_id)) porBodega.set(m.warehouse_id, []);
    porBodega.get(m.warehouse_id).push(valorDeMovimiento(m));
  }
  const inventoryByWarehouse = bodegas
    .map(w => ({ ...w, value: M.roundAggregate(M.toDecimal(M.sumRates(
      porBodega.get(w.id) || [], monedaInventario, ESCALA_PRODUCTO)),
      monedaInventario) }))
    .sort((a, b) => b.value - a.value);
  // GOS-235 · El tablero listaba las tareas pendientes de TODO el grupo: una
  // empresa veía la agenda de la otra. Lo no atribuido se ve, igual que en la
  // lista de tareas.
  // EL CONTRATO REAL del ayudante de este archivo: devuelve `{ok, sql, params}`
  // y NO `organizationId`. Mi primera versión leyó un campo que no existe —
  // séptima vez que escribo un nombre de memoria en esta sesión— y el filtro
  // habría quedado comparando contra `undefined`, que en SQL no es igual a
  // nada: la lista habría salido vacía para todos.
  const ft = filtro(req, "t");
  if (!ft.ok) return res.status(403).json({ error: ft.error, detail: ft.detail });
  const cruzaT = ft.sql === "1=1" ? 1 : 0;
  const idEmpresaT = cruzaT ? null : ft.params[0];
  const openTasks=db.prepare(`SELECT t.id,t.title,t.module,t.department,t.deadline,t.priority,u.name assigned_name
    FROM tasks t LEFT JOIN users u ON u.id=t.assigned_to
    WHERE t.status NOT IN ('completed','approved','rejected')
      AND (t.organization_id = ? OR t.organization_id IS NULL OR ? = 1)
    ORDER BY CASE WHEN t.deadline<datetime('now') THEN 0 ELSE 1 END,t.deadline LIMIT 25`)
    .all(idEmpresaT, cruzaT);
  // GOS-489 · DE QUÉ EMPRESA ES ESTE INFORME.
  //
  // El tablero no lo decía porque en pantalla se sobreentiende: cada quien ve
  // el suyo. En un PDF no se sobreentiende NADA: se descarga, se reenvía y se
  // lee tres meses después sin nadie al lado que lo explique. Un informe
  // ejecutivo del grupo que no dice a cuál de las tres empresas corresponde no
  // se puede archivar.
  //
  // Sale del alcance de quien pregunta, no de un parámetro: pedirlo por la
  // petición sería dejar que alguien rotule su informe con el nombre de otra.
  const alc = tenant.scope(req.user);
  const empresa = alc.ok && alc.organizationId != null
    ? db.prepare("SELECT name, code FROM organizations WHERE id = ?")
        .get(alc.organizationId) : null;

  res.json({generated_at:new Date().toISOString(),
    organization_name: empresa?.name || null,
    organization_code: empresa?.code || null,
    kpis:{open_alerts:openAlerts,pending_purchase_requests:pendingRequests,pending_purchase_orders:pendingOrders,low_stock_items:lowStock,inventory_value:inventoryValue,
      inventory_currency:monedaInventario,
      // Quien lea el tablero tiene derecho a saber que el numero suma monedas
      // distintas. Un total sin moneda parece exacto y no lo es.
      inventory_mixed_currencies:monedasInventario.length>1,
      inventory_currencies_found:monedasInventario},
    overdue_orders:overdueOrders,inventory_by_warehouse:inventoryByWarehouse,open_tasks:openTasks});
});
// ─── GOS-488 · LA SERIE POR MES ─────────────────────────────────────────────
//
// Un informe ejecutivo sin una tendencia no es un informe ejecutivo: es una
// foto. `/reports/executive` devuelve el presente —cuánto hay hoy, cuántas
// órdenes están vencidas hoy— y nada decía si eso sube o baja.
//
// DE DÓNDE SALEN LOS MESES, Y POR QUÉ NO DE `created_at`
//
// El patrón de la casa agrupa por FECHA DEL NEGOCIO —`voucher_date`,
// `issue_date`, `doc_date`— y nunca por `created_at`, que es la marca técnica
// de cuándo se escribió la fila y se guarda con `datetime('now')`, es decir EN
// UTC. Una operación registrada a las ocho de la noche del 31 en Bogotá tiene
// `created_at` del día 1 del mes siguiente: agrupar por ahí mueve el cierre de
// mes cinco horas y mete ventas de un mes en el otro.
//
// Por eso la serie NO sale de `operations`, que solo tiene `created_at` y
// `updated_at`. Sale de las dos tablas que sí llevan fecha de negocio, plata en
// unidades menores ENTERAS y moneda propia.
//
// LAS TRES REGLAS QUE HACEN QUE EL NÚMERO SEA DEFENDIBLE
//
//   1. POR MONEDA, NUNCA SUMADAS. Es la misma regla del gráfico de bodegas y de
//      GOS-465/466: un total que suma pesos con dólares parece exacto y no lo
//      es. Acá ni siquiera se ofrece el total mezclado — se devuelve una serie
//      por moneda y quien dibuje decide.
//
//   2. POR TIPO DE DOCUMENTO, NUNCA SUMADOS. `commercial_documents` guarda
//      PROFORMA y COMMERCIAL_INVOICE, y el MISMO embarque pasa por las dos: la
//      proforma primero, la factura comercial después. Sumarlas cuenta el
//      embarque DOS VECES y duplica el mes. Separadas dicen además algo que el
//      total escondería: cuánto se proformó contra cuánto se facturó.
//
//   3. LO ANULADO NO CUENTA. Un documento cancelado no es negocio, y dejarlo
//      dentro infla el mes con plata que nadie va a cobrar.
//
// Y la plata se devuelve en UNIDADES MENORES, tal como está guardada. Dividir
// por cien acá metería coma flotante en el único sitio del sistema donde el
// dinero es entero.
router.get("/series", verEjec, (req, res) => {
  const f = filtro(req, "d");
  if (!f.ok) return res.status(403).json({ ok: false, error: f.error, detail: f.detail });

  // El tope existe para que una serie larga no se vuelva una consulta sin
  // límite. Doce meses es un año móvil, que es como se lee una tendencia.
  const meses = Math.min(Math.max(Number(req.query.meses) || 12, 1), 36);
  const desde = new Date(Date.parse(`${fechaLocal.hoy()}T12:00:00Z`));
  desde.setUTCMonth(desde.getUTCMonth() - (meses - 1));
  const desdeMes = `${desde.getUTCFullYear()}-${String(desde.getUTCMonth() + 1).padStart(2, "0")}`;

  const comercial = db.prepare(`
    SELECT substr(d.issue_date, 1, 7) AS mes,
           d.currency_code            AS moneda,
           d.document_type            AS tipo,
           COUNT(*)                   AS cuantos,
           SUM(COALESCE(d.total_minor, 0)) AS total_minor
      FROM commercial_documents d
     WHERE d.issue_date IS NOT NULL
       AND substr(d.issue_date, 1, 7) >= ?
       AND d.cancelled_at IS NULL
       AND ${f.sql}
     GROUP BY mes, moneda, tipo
     ORDER BY mes, moneda, tipo`).all(desdeMes, ...f.params);

  const fp = filtro(req, "s");
  const proveedor = db.prepare(`
    SELECT substr(s.issue_date, 1, 7) AS mes,
           s.currency                 AS moneda,
           COUNT(*)                   AS cuantos,
           SUM(COALESCE(s.total_minor, 0)) AS total_minor
      FROM supplier_invoices s
     WHERE s.issue_date IS NOT NULL
       AND substr(s.issue_date, 1, 7) >= ?
       AND ${fp.sql}
     GROUP BY mes, moneda
     ORDER BY mes, moneda`).all(desdeMes, ...fp.params);

  // Los meses SIN movimiento se devuelven igual, en cero. Un hueco en una
  // serie se dibuja como una línea que salta de marzo a mayo, y eso se lee como
  // «no hubo datos» cuando lo que hubo fue CERO: son cosas distintas y la
  // segunda es información.
  const etiquetas = [];
  for (let i = 0; i < meses; i++) {
    const d = new Date(Date.parse(`${fechaLocal.hoy()}T12:00:00Z`));
    d.setUTCMonth(d.getUTCMonth() - (meses - 1 - i));
    etiquetas.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }

  // LA CONVERSIÓN A UNIDADES MAYORES VA ACÁ, DONDE ESTÁ EL MOTOR DE DINERO.
  //
  // La serie se guarda y se suma en unidades MENORES, enteras, que es lo que
  // hace que el total sea exacto. Pero un gráfico necesita un número para
  // calcular el alto de un punto, y dejar que la pantalla divida por cien sería
  // meter una regla de moneda donde no se sabe de monedas: funciona con el
  // peso, el dólar y el real —los tres de dos decimales— y se rompe callado el
  // día que entre una sin centavos.
  //
  // Se devuelven LAS DOS: `total_minor` sigue siendo la cifra autoritativa, y
  // `total` es la misma pasada por el motor, para dibujar.
  const conMayor = (filas) => filas.map(f => ({
    ...f,
    total: M.toDecimal(M.fromMinor(Number(f.total_minor || 0), f.moneda || "COP")),
  }));

  res.json({
    generated_at: new Date().toISOString(),
    meses: etiquetas,
    // Se dice de dónde salen los meses. Quien lea una tendencia tiene derecho a
    // saber qué fecha la ordena: no es lo mismo la de emisión que la de pago.
    fecha_usada: "issue_date",
    comercial: conMayor(comercial),
    proveedor: conMayor(proveedor),
    monedas: [...new Set([...comercial.map(r => r.moneda),
                          ...proveedor.map(r => r.moneda)].filter(Boolean))],
  });
});

module.exports=router;
