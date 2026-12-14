"use strict";
// GOS-208 · Recibir mercancía contra una orden de compra.
//
// EL HUECO, QUE TENÍA DOS MITADES
//
// `POST /procurement/orders/:id/receipts` es la entrada de mercancía al
// inventario: crea el movimiento de la bodega, crea o reusa el lote y marca
// cuánto se recibió de cada línea. Estaba SIN PANTALLA.
//
// Y construirla era imposible por una razón anterior: **ninguna consulta
// devolvía las líneas con lo que falta por recibir**. El listado de órdenes leía
// cantidad y costo solo para calcular el total, así que no había de dónde sacar
// qué recibir ni cuánto. Dos piezas bien escritas y nada que las conecte, igual
// que la factura sin su XML de GOS-207.
//
// LO QUE ESTA PRUEBA MIDE
//
// Que el detalle nuevo diga lo PENDIENTE y lo diga bien después de un recibo
// parcial —porque es la cifra sobre la que la pantalla deja escribir—, que un
// recibo mueva el inventario de verdad, y los dos rechazos que la pantalla usa
// para no ofrecer lo que va a fallar: la orden sin emitir y el renglón que se
// pasa de lo pedido.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-recibir-mercancia";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("recibir_jefe", "SUPER_ADMIN");
// QUIEN CREA NO EMITE. El sistema lo rechaza —«El creador no puede emitir su
// propia orden»— y es correcto: es la segregación que impide que una sola
// persona se autorice la compra. Así que la prueba necesita DOS personas, igual
// que la operación real. Lo descubrí al primer intento de correrla.
const OTRO = H.seed("recibir_otro", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });
const T2 = () => ({ token: OTRO.token });

let n = 0;

// Una bodega y un artículo de la empresa de quien recibe, por las rutas reales.
async function bodega() {
  const r = await call("POST", "/procurement/warehouses",
    { ...T(), body: { code: `BOD-${++n}`, name: `Bodega ${n}` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id ?? r.body.warehouse?.id;
}

async function articulo() {
  const r = await call("POST", "/procurement/items",
    // `sku`, no `code`: el artículo de inventario se identifica por SKU, y lo
    // leí del rechazo. Octavo nombre de memoria del día.
    { ...T(), body: { sku: `ART-${++n}`, name: `Artículo ${n}`, unit: "und",
                      minimum_stock: 0 } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id ?? r.body.item?.id;
}

// Una orden EMITIDA con una línea de 100 unidades.
async function ordenEmitida(itemId, cantidad = 100) {
  const c = await call("POST", "/procurement/orders",
    { ...T(), body: { supplier_name: `Proveedor ${++n}`, currency: "COP",
      items: [{ item_id: itemId, description: "Sacos de fertilizante",
                quantity: cantidad, unit: "und", unit_cost: 5000 }] } });
  assert.equal(c.status < 300, true, JSON.stringify(c.body));
  const id = c.body.id ?? c.body.order?.id;
  const e = await call("POST", `/procurement/orders/${id}/issue`,
    { ...T2(), body: {} });
  assert.equal(e.status < 300, true, JSON.stringify(e.body));
  return id;
}

describe("Recibir mercancía contra una orden", () => {

test("el detalle de la orden dice lo que FALTA, y lo dice bien tras un recibo parcial", async () => {
  const art = await articulo();
  const bod = await bodega();
  const id = await ordenEmitida(art, 100);

  const antes = await call("GET", `/procurement/orders/${id}`, T());
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  assert.equal(antes.body.items.length, 1,
    "el detalle tiene que traer las líneas, que es lo que NINGUNA consulta " +
    "devolvía: " + JSON.stringify(antes.body));
  assert.equal(antes.body.items[0].pendiente, 100,
    "sin recibir nada, falta todo");
  assert.equal(antes.body.puede_recibir, true);

  const linea = antes.body.items[0].id;
  const r = await call("POST", `/procurement/orders/${id}/receipts`,
    { ...T(), body: { warehouse_id: bod, document_ref: "REM-001",
      items: [{ purchase_order_item_id: linea, quantity: 40,
                lot_code: "L-001" }] } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));

  const despues = await call("GET", `/procurement/orders/${id}`, T());
  assert.equal(despues.body.items[0].received_quantity, 40);
  assert.equal(despues.body.items[0].pendiente, 60,
    "lo pendiente lo calcula el SERVIDOR: si cada pantalla lo resta por su " +
    "cuenta, una lo redondea distinto y el recibo se pasa de lo pedido");
  assert.equal(despues.body.puede_recibir, true,
    "una orden parcialmente recibida sigue recibiendo");
});

test("lo recibido entra al inventario de la bodega, que es el punto", async () => {
  const art = await articulo();
  const bod = await bodega();
  const id = await ordenEmitida(art, 50);
  const det = await call("GET", `/procurement/orders/${id}`, T());
  const linea = det.body.items[0].id;

  const movimientosAntes = db.prepare(
    `SELECT COUNT(*) c FROM inventory_movements
      WHERE item_id = ? AND warehouse_id = ?`).get(art, bod).c;

  const r = await call("POST", `/procurement/orders/${id}/receipts`,
    { ...T(), body: { warehouse_id: bod,
      items: [{ purchase_order_item_id: linea, quantity: 50,
                lot_code: "L-UNICO" }] } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));

  const mov = db.prepare(
    `SELECT movement_type, quantity FROM inventory_movements
      WHERE item_id = ? AND warehouse_id = ? ORDER BY id DESC LIMIT 1`)
    .get(art, bod);
  assert.equal(movimientosAntes, 0, "antes del recibo no había movimiento");
  assert.equal(mov.movement_type, "receipt",
    "recibir mercancía ESCRIBE la entrada del inventario, no solo marca la " +
    "orden: sin el movimiento, la bodega no sabe que la mercancía llegó");
  assert.equal(Number(mov.quantity), 50);

  // Y el lote quedó creado con su código, que es con lo que se rastrea después.
  const lote = db.prepare(
    "SELECT lot_code FROM inventory_lots WHERE item_id = ? ORDER BY id DESC LIMIT 1")
    .get(art);
  assert.equal(lote.lot_code, "L-UNICO");
});

test("un renglón con más de lo pedido no entra, y NO entra nada del recibo", async () => {
  const art = await articulo();
  const bod = await bodega();
  const id = await ordenEmitida(art, 10);
  const det = await call("GET", `/procurement/orders/${id}`, T());
  const linea = det.body.items[0].id;

  const r = await call("POST", `/procurement/orders/${id}/receipts`,
    { ...T(), body: { warehouse_id: bod,
      items: [{ purchase_order_item_id: linea, quantity: 11 }] } });
  assert.equal(r.status >= 400, true,
    "once de diez no se recibe: lo que llegó de más se resuelve con el " +
    "proveedor antes de entrarlo al inventario. Respuesta: " +
    JSON.stringify(r.body));

  const movs = db.prepare(
    "SELECT COUNT(*) c FROM inventory_movements WHERE item_id = ?").get(art).c;
  assert.equal(movs, 0,
    "y el rechazo es ANTES de mover el inventario: un recibo que entra a " +
    "medias deja la bodega diciendo una cantidad que nadie recibió");

  const sigue = await call("GET", `/procurement/orders/${id}`, T());
  assert.equal(sigue.body.items[0].received_quantity, 0);
  assert.equal(sigue.body.items[0].pendiente, 10);
});

test("contra una orden en borrador no se recibe, y el detalle lo DICE antes", async () => {
  const art = await articulo();
  const bod = await bodega();
  const c = await call("POST", "/procurement/orders",
    { ...T(), body: { supplier_name: `Proveedor ${++n}`, currency: "COP",
      items: [{ item_id: art, description: "Sin emitir", quantity: 5,
                unit: "und", unit_cost: 1000 }] } });
  assert.equal(c.status < 300, true, JSON.stringify(c.body));
  const id = c.body.id ?? c.body.order?.id;

  const det = await call("GET", `/procurement/orders/${id}`, T());
  assert.equal(det.status, 200, JSON.stringify(det.body));
  assert.equal(det.body.puede_recibir, false,
    "el detalle lo dice ANTES, así que la pantalla no ofrece el formulario. " +
    "Ofrecerlo para que falle enseña que los botones mienten");

  const linea = det.body.items[0].id;
  const r = await call("POST", `/procurement/orders/${id}/receipts`,
    { ...T(), body: { warehouse_id: bod,
      items: [{ purchase_order_item_id: linea, quantity: 5 }] } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
});

test("la orden de otra empresa responde 404, no sus líneas", async () => {
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  const ajena = db.prepare(`INSERT INTO purchase_orders
      (code, supplier_name, status, created_by, organization_id)
    VALUES (?,?,'issued',?,?)`)
    .run(`OC-AJENA-${++n}`, "Proveedor ajeno", JEFE.id, otra.id).lastInsertRowid;

  const det = await call("GET", `/procurement/orders/${ajena}`, T());
  assert.equal(det.status, 404,
    "las líneas de una orden ajena traen qué compró la otra empresa, a quién " +
    "y a cuánto: " + JSON.stringify(det.body));
});

});
