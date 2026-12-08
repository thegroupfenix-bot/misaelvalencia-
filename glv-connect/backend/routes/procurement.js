"use strict";

const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const M = require("../services/money");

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

db.exec(`
  CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    country TEXT,
    address TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS warehouse_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    code TEXT NOT NULL,
    name TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(warehouse_id, code)
  );
  CREATE TABLE IF NOT EXISTS inventory_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    unit TEXT NOT NULL,
    minimum_stock REAL NOT NULL DEFAULT 0,
    standard_cost REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS inventory_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    lot_code TEXT NOT NULL,
    supplier_name TEXT,
    expiry_date TEXT,
    operation_id TEXT REFERENCES operations(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(item_id, lot_code)
  );
  CREATE TABLE IF NOT EXISTS purchase_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    priority TEXT NOT NULL DEFAULT 'medium',
    department TEXT,
    cost_center TEXT,
    operation_id TEXT REFERENCES operations(id),
    requested_by INTEGER NOT NULL REFERENCES users(id),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    rejection_reason TEXT,
    needed_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS purchase_request_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES inventory_items(id),
    description TEXT NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit TEXT NOT NULL,
    estimated_cost REAL,
    currency TEXT NOT NULL DEFAULT 'USD'
  );
  CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    request_id INTEGER REFERENCES purchase_requests(id),
    supplier_name TEXT NOT NULL,
    supplier_tax_id TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    currency TEXT NOT NULL DEFAULT 'USD',
    cost_center TEXT,
    operation_id TEXT REFERENCES operations(id),
    expected_date TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS purchase_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES inventory_items(id),
    description TEXT NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit TEXT NOT NULL,
    unit_cost REAL NOT NULL CHECK(unit_cost >= 0),
    received_quantity REAL NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS goods_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    received_by INTEGER NOT NULL REFERENCES users(id),
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    document_ref TEXT,
    notes TEXT
  );
  CREATE TABLE IF NOT EXISTS goods_receipt_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id INTEGER NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
    purchase_order_item_id INTEGER NOT NULL REFERENCES purchase_order_items(id),
    quantity REAL NOT NULL CHECK(quantity > 0),
    lot_code TEXT,
    expiry_date TEXT
  );
  CREATE TABLE IF NOT EXISTS inventory_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    lot_id INTEGER REFERENCES inventory_lots(id),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    location_id INTEGER REFERENCES warehouse_locations(id),
    movement_type TEXT NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit_cost REAL NOT NULL DEFAULT 0,
    operation_id TEXT REFERENCES operations(id),
    reference_type TEXT,
    reference_id INTEGER,
    notes TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS inventory_reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    operation_id TEXT REFERENCES operations(id),
    quantity REAL NOT NULL CHECK(quantity > 0),
    status TEXT NOT NULL DEFAULT 'active',
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS entity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_id INTEGER REFERENCES users(id),
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_movements_item_warehouse ON inventory_movements(item_id, warehouse_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_events_entity ON entity_events(entity_type, entity_id, created_at);
`);

// GOS-101 · La causa del ajuste de inventario. Va por ALTER y no en el CREATE
// de arriba porque la tabla ya existe en las instalaciones desplegadas, y un
// CREATE TABLE IF NOT EXISTS con una columna más no la agrega: la salta en
// silencio y el INSERT revienta en producción con «no such column».
//
// Es el mismo cuidado que `safeAlter` da en db/database.js. Acá no está
// disponible, así que el try/catch dice lo mismo: si la columna ya existe,
// SQLite lanza y no hay nada que hacer.
try { db.exec("ALTER TABLE inventory_movements ADD COLUMN adjustment_cause TEXT"); }
catch { /* la columna ya existe */ }

// ─── GOS-103 · LA MONEDA DEL INVENTARIO · respuesta 12 del dueño ────────────
//
// > «Colombia: fletes en pesos para transporte terrestre, marítimos en dólares,
// >  inventarios en dólares. En Colombia debemos tener una sección de
// >  inventario en pesos.»                                     (respuesta 12)
//
// EL DEFECTO QUE ESTO CIERRA, Y LO HABÍA ESCRITO YO MISMO
//
// `inventory_movements.unit_cost` es una columna de DINERO SIN COLUMNA DE
// MONEDA, en un sistema que maneja COP, USD y BRL. La valorización de
// existencias sumaba costos de monedas desconocidas en un solo número y
// devolvía `inventory_value_sin_moneda: true` para decir que la cifra no
// significaba nada. Está anotado en docs/COLA_DE_TRABAJO.md como defecto de
// integridad financiera desde antes de hoy.
//
// Lo que faltaba para cerrarlo era la respuesta 12, y ya está: el inventario se
// valora en dólares Y Colombia necesita el suyo en pesos. Las dos cosas a la
// vez. Eso no es una contradicción: es que LA MONEDA ES DE LA BODEGA, no del
// sistema.
//
// POR QUÉ LA MONEDA NO SE DEDUCE DEL PAÍS DE LA BODEGA
//
// Era tentador: la bodega tiene país, así que CO daría COP y US daría USD. Pero
// la respuesta 12 dice las dos cosas sobre Colombia —inventarios en dólares, y
// una sección en pesos— así que una bodega colombiana puede ser de las dos
// clases. Deducirlo del país elegiría una de las dos lecturas y la escribiría
// en la base como si el dueño la hubiera dicho.
//
// Se declara por bodega, y hasta que se declare el movimiento se guarda SIN
// moneda, igual que hoy. Eso es deliberado: exigirla rompería el registro de
// movimientos en una instalación donde ninguna bodega la tiene declarada
// todavía, y mejorar no es dañar lo que funciona.
try { db.exec("ALTER TABLE warehouses ADD COLUMN currency TEXT"); }
catch { /* la columna ya existe */ }
try { db.exec("ALTER TABLE inventory_movements ADD COLUMN currency TEXT"); }
catch { /* la columna ya existe */ }

function code(prefix) {
  return prefix + "-" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 7).toUpperCase();
}
function event(entityType, entityId, action, userId, details = {}) {
  db.prepare("INSERT INTO entity_events (entity_type,entity_id,action,actor_id,details_json) VALUES (?,?,?,?,?)")
    .run(entityType, String(entityId), action, userId, JSON.stringify(details));
}
function availableStock(itemId, warehouseId) {
  const received = db.prepare(`SELECT COALESCE(SUM(CASE
      WHEN movement_type IN ('receipt','transfer_in','adjustment_in') THEN quantity
      WHEN movement_type IN ('issue','transfer_out','adjustment_out') THEN -quantity
      ELSE 0 END),0) quantity
    FROM inventory_movements WHERE item_id=? AND warehouse_id=?`).get(itemId, warehouseId).quantity;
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
function currentUnitCost(itemId, warehouseId) {
  const ENTRADA = ["receipt", "transfer_in", "adjustment_in"];
  const SALIDA  = ["issue", "transfer_out", "adjustment_out"];
  const movs = db.prepare(
    `SELECT movement_type, quantity, unit_cost FROM inventory_movements
      WHERE item_id=? AND warehouse_id=?`).all(itemId, warehouseId);

  const valores = [];
  let cantidad = 0;
  for (const m of movs) {
    const signo = ENTRADA.includes(m.movement_type) ? 1
                : SALIDA.includes(m.movement_type) ? -1 : 0;
    if (!signo) continue;
    valores.push(signo * Number(m.quantity ?? 0) * Number(m.unit_cost ?? 0));
    cantidad += signo * Number(m.quantity ?? 0);
  }
  const balance = {
    // `inventory_movements` no tiene columna de moneda; ver la nota de
    // `/stock`. Dos decimales, y queda anotado como deuda.
    value: M.roundAggregate(
      M.toDecimal(M.sumRates(valores, "USD", ESCALA_PRODUCTO)), "USD"),
    quantity: cantidad,
  };

  if (Number(balance.quantity) > 0 && Number(balance.value) >= 0) return Number(balance.value) / Number(balance.quantity);
  const item = db.prepare("SELECT standard_cost FROM inventory_items WHERE id=?").get(itemId);
  return Math.max(0, Number(item?.standard_cost) || 0);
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

router.get("/requests", verCompra, (_req, res) => {
  const rows = db.prepare(`SELECT r.*,u.name requested_name,a.name approved_name,
    (SELECT COUNT(*) FROM purchase_request_items i WHERE i.request_id=r.id) item_count
    FROM purchase_requests r JOIN users u ON u.id=r.requested_by LEFT JOIN users a ON a.id=r.approved_by
    ORDER BY r.created_at DESC LIMIT 200`).all();
  res.json(rows);
});
router.post("/requests", crearCompra, (req, res) => {
  const { title, description = null, priority = "medium", department = null, cost_center = null, operation_id = null, needed_by = null, items } = req.body || {};
  if (!title || !Array.isArray(items) || items.length === 0) return res.status(400).json({ error: "Título e ítems son obligatorios." });
  if (items.some(i => !i.description || !(Number(i.quantity) > 0) || !i.unit)) return res.status(400).json({ error: "Cada ítem requiere descripción, cantidad y unidad." });
  const create = db.transaction(() => {
    const result = db.prepare(`INSERT INTO purchase_requests (code,title,description,priority,department,cost_center,operation_id,requested_by,needed_by)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(code("SC"), title.trim(), description, priority, department, cost_center, operation_id, req.user.id, needed_by);
    const add = db.prepare(`INSERT INTO purchase_request_items (request_id,item_id,description,quantity,unit,estimated_cost,currency)
      VALUES (?,?,?,?,?,?,?)`);
    for (const item of items) add.run(result.lastInsertRowid, item.item_id || null, item.description.trim(), Number(item.quantity), item.unit, item.estimated_cost || null, item.currency || "USD");
    event("purchase_request", result.lastInsertRowid, "created", req.user.id, { items: items.length });
    return result.lastInsertRowid;
  });
  const id = create();
  res.status(201).json(db.prepare("SELECT * FROM purchase_requests WHERE id=?").get(id));
});
router.post("/requests/:id/submit", editarCompra, (req, res) => {
  const request = db.prepare("SELECT * FROM purchase_requests WHERE id=?").get(req.params.id);
  if (!request) return res.status(404).json({ error: "Solicitud no encontrada." });
  if (request.requested_by !== req.user.id && (ROLE_LEVEL[req.user.role] || 0) < 65) return res.status(403).json({ error: "Solo el solicitante o supervisión puede enviar la solicitud." });
  if (request.status !== "draft") return res.status(409).json({ error: "La solicitud ya fue procesada." });
  db.prepare("UPDATE purchase_requests SET status='submitted',updated_at=datetime('now') WHERE id=?").run(request.id);
  event("purchase_request", request.id, "submitted", req.user.id);
  res.json(db.prepare("SELECT * FROM purchase_requests WHERE id=?").get(request.id));
});
router.post("/requests/:id/approve", aprobar, (req, res) => {
  const request = db.prepare("SELECT * FROM purchase_requests WHERE id=?").get(req.params.id);
  if (!request) return res.status(404).json({ error: "Solicitud no encontrada." });
  if (request.requested_by === req.user.id) return res.status(403).json({ error: "El solicitante no puede aprobar su propia solicitud." });
  if (request.status !== "submitted") return res.status(409).json({ error: "La solicitud debe estar enviada para aprobación." });
  const decision = req.body?.decision;
  if (!["approved", "rejected"].includes(decision)) return res.status(400).json({ error: "Decisión inválida." });
  db.prepare(`UPDATE purchase_requests SET status=?,approved_by=?,approved_at=datetime('now'),rejection_reason=?,updated_at=datetime('now') WHERE id=?`)
    .run(decision, req.user.id, decision === "rejected" ? (req.body.reason || null) : null, request.id);
  event("purchase_request", request.id, decision, req.user.id, { reason: req.body?.reason || null });
  res.json(db.prepare("SELECT * FROM purchase_requests WHERE id=?").get(request.id));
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
router.get("/orders", verCompra, (_req, res) => {
  const ordenes = db.prepare(`SELECT o.*,u.name created_name,a.name approved_name
    FROM purchase_orders o JOIN users u ON u.id=o.created_by
    LEFT JOIN users a ON a.id=o.approved_by
    ORDER BY o.created_at DESC LIMIT 200`).all();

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
router.post("/orders", crearInv, (req, res) => {
  const { request_id = null, supplier_name, supplier_tax_id = null, currency = "USD", cost_center = null, operation_id = null, expected_date = null, items } = req.body || {};
  if (!supplier_name || !Array.isArray(items) || !items.length) return res.status(400).json({ error: "Proveedor e ítems son obligatorios." });
  if (items.some(i => !i.description || !(Number(i.quantity) > 0) || !(Number(i.unit_cost) >= 0) || !i.unit)) return res.status(400).json({ error: "Cada ítem requiere descripción, cantidad, unidad y costo." });
  if (request_id) {
    const request = db.prepare("SELECT status FROM purchase_requests WHERE id=?").get(request_id);
    if (!request || request.status !== "approved") return res.status(409).json({ error: "La orden requiere una solicitud aprobada." });
  }
  const create = db.transaction(() => {
    const result = db.prepare(`INSERT INTO purchase_orders (code,request_id,supplier_name,supplier_tax_id,currency,cost_center,operation_id,expected_date,created_by)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(code("OC"), request_id, supplier_name.trim(), supplier_tax_id, currency, cost_center, operation_id, expected_date, req.user.id);
    const add = db.prepare(`INSERT INTO purchase_order_items (purchase_order_id,item_id,description,quantity,unit,unit_cost) VALUES (?,?,?,?,?,?)`);
    for (const item of items) add.run(result.lastInsertRowid, item.item_id || null, item.description.trim(), Number(item.quantity), item.unit, Number(item.unit_cost));
    event("purchase_order", result.lastInsertRowid, "created", req.user.id, { items: items.length, request_id });
    return result.lastInsertRowid;
  });
  const id = create();
  res.status(201).json(db.prepare("SELECT * FROM purchase_orders WHERE id=?").get(id));
});
router.post("/orders/:id/issue", aprobar, (req, res) => {
  const order = db.prepare("SELECT * FROM purchase_orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({ error: "Orden no encontrada." });
  if (order.status !== "draft") return res.status(409).json({ error: "La orden ya fue emitida." });
  if (order.created_by === req.user.id) return res.status(403).json({ error: "El creador no puede emitir su propia orden." });
  db.prepare("UPDATE purchase_orders SET status='issued',approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') WHERE id=?").run(req.user.id, order.id);
  event("purchase_order", order.id, "issued", req.user.id);
  res.json(db.prepare("SELECT * FROM purchase_orders WHERE id=?").get(order.id));
});
router.post("/orders/:id/receipts", editarInv, (req, res) => {
  const { warehouse_id, document_ref = null, notes = null, items } = req.body || {};
  if (!warehouse_id || !Array.isArray(items) || !items.length) return res.status(400).json({ error: "Bodega e ítems recibidos son obligatorios." });
  const order = db.prepare("SELECT * FROM purchase_orders WHERE id=?").get(req.params.id);
  if (!order) return res.status(404).json({ error: "Orden no encontrada." });
  if (!["issued", "partially_received"].includes(order.status)) return res.status(409).json({ error: "La orden debe estar emitida para recibir mercancía." });
  const receipt = db.transaction(() => {
    const result = db.prepare(`INSERT INTO goods_receipts (code,purchase_order_id,warehouse_id,received_by,document_ref,notes) VALUES (?,?,?,?,?,?)`)
      .run(code("REC"), order.id, warehouse_id, req.user.id, document_ref, notes);
    const addLine = db.prepare("INSERT INTO goods_receipt_items (receipt_id,purchase_order_item_id,quantity,lot_code,expiry_date) VALUES (?,?,?,?,?)");
    const orderLine = db.prepare("SELECT * FROM purchase_order_items WHERE id=? AND purchase_order_id=?");
    const receiveLine = db.prepare("UPDATE purchase_order_items SET received_quantity=received_quantity+? WHERE id=?");
    const findLot = db.prepare("SELECT id FROM inventory_lots WHERE item_id=? AND lot_code=?");
    const createLot = db.prepare("INSERT INTO inventory_lots (item_id,lot_code,supplier_name,expiry_date,operation_id) VALUES (?,?,?,?,?)");
    const movement = db.prepare(`INSERT INTO inventory_movements (item_id,lot_id,warehouse_id,movement_type,quantity,unit_cost,operation_id,reference_type,reference_id,notes,created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const line of items) {
      const source = orderLine.get(line.purchase_order_item_id, order.id);
      const qty = Number(line.quantity);
      if (!source || !(qty > 0) || source.received_quantity + qty > source.quantity + 0.000001) throw new Error("Cantidad de recepción inválida.");
      addLine.run(result.lastInsertRowid, source.id, qty, line.lot_code || null, line.expiry_date || null);
      receiveLine.run(qty, source.id);
      let lotId = null;
      if (source.item_id && line.lot_code) {
        const existing = findLot.get(source.item_id, line.lot_code);
        lotId = existing?.id || createLot.run(source.item_id, line.lot_code, order.supplier_name, line.expiry_date || null, order.operation_id).lastInsertRowid;
      }
      if (source.item_id) movement.run(source.item_id, lotId, warehouse_id, "receipt", qty, source.unit_cost, order.operation_id, "goods_receipt", result.lastInsertRowid, notes, req.user.id);
    }
    const remaining = db.prepare("SELECT COUNT(*) c FROM purchase_order_items WHERE purchase_order_id=? AND received_quantity < quantity").get(order.id).c;
    db.prepare("UPDATE purchase_orders SET status=?,updated_at=datetime('now') WHERE id=?").run(remaining ? "partially_received" : "received", order.id);
    event("goods_receipt", result.lastInsertRowid, "received", req.user.id, { order_id: order.id, items: items.length });
    return result.lastInsertRowid;
  });
  try { const id = receipt(); res.status(201).json(db.prepare("SELECT * FROM goods_receipts WHERE id=?").get(id)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

router.get("/warehouses", verInv, (_req, res) => res.json(db.prepare("SELECT * FROM warehouses WHERE active=1 ORDER BY name").all()));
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
  try { const result = db.prepare("INSERT INTO warehouses (code,name,country,address,currency) VALUES (?,?,?,?,?)").run(warehouseCode.trim().toUpperCase(), name.trim(), country, address, currency ? String(currency).toUpperCase() : null);
    event("warehouse", result.lastInsertRowid, "created", req.user.id); res.status(201).json(db.prepare("SELECT * FROM warehouses WHERE id=?").get(result.lastInsertRowid)); }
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

  const w = db.prepare("SELECT id, code, currency FROM warehouses WHERE id = ?").get(req.params.id);
  if (!w) return res.status(404).json({ error: "Bodega no encontrada." });

  const nueva = String(currency).toUpperCase();
  const sinMoneda = db.prepare(`SELECT COUNT(*) n FROM inventory_movements
    WHERE warehouse_id = ? AND currency IS NULL`).get(w.id).n;

  db.prepare("UPDATE warehouses SET currency = ? WHERE id = ?").run(nueva, w.id);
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
router.get("/items", verInv, (_req, res) => res.json(db.prepare("SELECT * FROM inventory_items WHERE active=1 ORDER BY name LIMIT 500").all()));
router.post("/items", crearInv, (req, res) => {
  const { sku, name, description = null, unit, minimum_stock = 0, standard_cost = 0, currency = "USD" } = req.body || {};
  if (!sku || !name || !unit || Number(minimum_stock) < 0 || Number(standard_cost) < 0) return res.status(400).json({ error: "SKU, nombre, unidad y valores válidos son obligatorios." });
  try { const result = db.prepare(`INSERT INTO inventory_items (sku,name,description,unit,minimum_stock,standard_cost,currency,created_by) VALUES (?,?,?,?,?,?,?,?)`)
    .run(sku.trim().toUpperCase(), name.trim(), description, unit, Number(minimum_stock), Number(standard_cost), currency, req.user.id);
    event("inventory_item", result.lastInsertRowid, "created", req.user.id); res.status(201).json(db.prepare("SELECT * FROM inventory_items WHERE id=?").get(result.lastInsertRowid)); }
  catch (_) { res.status(409).json({ error: "El SKU ya existe." }); }
});
router.post("/movements", editarInv, (req, res) => {
  const { item_id, warehouse_id, movement_type, quantity, unit_cost = 0, operation_id = null, notes = null } = req.body || {};
  if (!item_id || !warehouse_id || !MOVEMENT_TYPES.has(movement_type) || !(Number(quantity) > 0)) return res.status(400).json({ error: "Datos de movimiento inválidos." });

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
  } else if (req.body?.adjustment_cause) {
    return res.status(400).json({ error: `La causa de ajuste solo aplica a un ajuste, ` +
      `y este movimiento es ${movement_type}.`, code: "CAUSA_SOLO_EN_AJUSTE" });
  }

  const reducing = ["issue", "transfer_out", "adjustment_out"].includes(movement_type);
  const receiving = ["receipt", "transfer_in", "adjustment_in"].includes(movement_type);
  if (reducing && availableStock(item_id, warehouse_id).available < Number(quantity)) return res.status(409).json({ error: "Stock disponible insuficiente." });
  const requestedCost = Number(unit_cost);
  if (receiving && (!Number.isFinite(requestedCost) || requestedCost < 0)) return res.status(400).json({ error: "El costo unitario de ingreso es inválido." });
  // Salidas toman el costo vigente del kardex. El cliente no puede alterar la valoración.
  const appliedCost = reducing ? currentUnitCost(item_id, warehouse_id) : (receiving ? requestedCost : 0);
  // GOS-103 · La moneda del movimiento la pone la BODEGA y no el cliente: el
  // costo de un movimiento está en la moneda en que esa bodega valora su
  // inventario, y dejar que lo mande quien captura permitiría meter pesos y
  // dólares en la misma bodega, que es el defecto que esto cierra.
  //
  // Si la bodega no tiene moneda declarada, queda en nulo: igual que hoy, sin
  // romper el registro.
  const monedaBodega = db.prepare("SELECT currency FROM warehouses WHERE id = ?")
    .get(warehouse_id)?.currency ?? null;

  const result = db.prepare(`INSERT INTO inventory_movements (item_id,warehouse_id,movement_type,quantity,unit_cost,currency,operation_id,notes,adjustment_cause,created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(item_id, warehouse_id, movement_type, Number(quantity), appliedCost, monedaBodega, operation_id, notes, causaAjuste, req.user.id);
  event("inventory_movement", result.lastInsertRowid, movement_type, req.user.id, { item_id, warehouse_id, quantity: Number(quantity) });
  res.status(201).json(db.prepare("SELECT * FROM inventory_movements WHERE id=?").get(result.lastInsertRowid));
});
router.get("/kardex", verInv, (req, res) => {
  const { item_id, warehouse_id } = req.query;
  let sql = `SELECT m.*,i.sku,i.name,w.code warehouse_code,w.name warehouse_name,l.lot_code
    FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id JOIN warehouses w ON w.id=m.warehouse_id
    LEFT JOIN inventory_lots l ON l.id=m.lot_id`;
  const parts=[], values=[];
  if (item_id) { parts.push("m.item_id=?"); values.push(item_id); }
  if (warehouse_id) { parts.push("m.warehouse_id=?"); values.push(warehouse_id); }
  if (parts.length) sql += " WHERE " + parts.join(" AND ");
  res.json(db.prepare(sql + " ORDER BY m.created_at DESC LIMIT 1000").all(...values));
});
router.get("/stock", verInv, (_req, res) => {
  const rows=db.prepare(`SELECT i.id item_id,i.sku,i.name,i.unit,i.minimum_stock,w.id warehouse_id,w.code warehouse_code,w.name warehouse_name,
    COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity ELSE 0 END),0) physical,
    COALESCE((SELECT SUM(r.quantity) FROM inventory_reservations r WHERE r.item_id=i.id AND r.warehouse_id=w.id AND r.status='active'),0) reserved,
    COALESCE(SUM(CASE WHEN m.movement_type IN ('receipt','transfer_in','adjustment_in') THEN m.quantity WHEN m.movement_type IN ('issue','transfer_out','adjustment_out') THEN -m.quantity ELSE 0 END),0)
     - COALESCE((SELECT SUM(r.quantity) FROM inventory_reservations r WHERE r.item_id=i.id AND r.warehouse_id=w.id AND r.status='active'),0) available,
    w.currency AS warehouse_currency,
    0 AS inventory_value
    FROM inventory_items i CROSS JOIN warehouses w LEFT JOIN inventory_movements m ON m.item_id=i.id AND m.warehouse_id=w.id
    WHERE i.active=1 AND w.active=1 GROUP BY i.id,w.id HAVING physical != 0 OR reserved != 0 OR i.minimum_stock > 0 ORDER BY i.name,w.name`).all();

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
  // LA MONEDA: `inventory_movements` NO TIENE COLUMNA DE MONEDA
  //
  // Un `unit_cost` sin moneda, en un sistema que maneja COP, USD y BRL. La
  // orden de compra sí la tiene, pero el movimiento no la guarda ni apunta a la
  // orden de forma obligatoria, así que desde acá no se puede saber.
  //
  // Se calcula con dos decimales y SE DICE en la respuesta que el valor no
  // está cualificado por moneda. Lo que NO se hace es inventar la moneda ni
  // dejar un aviso de «hay dos monedas» que no podría detectarlas: un aviso
  // que no puede dispararse es peor que ninguno, porque hace creer que algo se
  // está comprobando.
  //
  // Anotado en docs/COLA_DE_TRABAJO.md: una columna de dinero sin columna de
  // moneda es un defecto de integridad financiera, y agregarla es una decisión
  // sobre datos que ya existen.
  const entradas = db.prepare(
    `SELECT item_id, warehouse_id, quantity, unit_cost, currency
       FROM inventory_movements
      WHERE movement_type IN ('receipt','transfer_in','adjustment_in')`).all();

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
router.get("/events/:type/:id", verEventos, (req,res) => res.json(db.prepare("SELECT e.*,u.name actor_name FROM entity_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.entity_type=? AND e.entity_id=? ORDER BY e.created_at DESC").all(req.params.type,req.params.id)));

module.exports=router;
