"use strict";
// GOS-218 · «Disponible» era siempre igual a «físico».
//
// EL DEFECTO
//
// `inventory_reservations` se LEE en dos sitios:
//
//   la grilla de existencias calcula `reserved` y
//   `available = physical - reserved`
//
//   `availableStock` BLOQUEA una salida cuando lo disponible no alcanza
//
// y **nadie la escribía**. Así que la columna «disponible» era siempre igual a
// «físico»: el sistema dejaba **prometer dos veces la misma mercancía**, y la
// guarda que impide sacar lo que ya está comprometido no podía proteger nada.
//
// LO QUE SE MIDE
//
// Que la reserva baje el disponible de verdad —que es lo único que la hace
// servir—, que no se pueda reservar más de lo disponible, que una salida por
// encima de lo reservado se bloquee, y que liberar la reserva devuelva el
// disponible. Y que la reserva no se borre: se marca, porque una reserva que
// desaparece deja sin explicar por qué el disponible cambió.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-reservas";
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

const JEFE = H.seed("rsv_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function bodega() {
  const r = await call("POST", "/procurement/warehouses",
    { ...T(), body: { code: `BOD-R${++n}`, name: `Bodega ${n}` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}
async function articulo() {
  const r = await call("POST", "/procurement/items",
    { ...T(), body: { sku: `ART-R${++n}`, name: `Artículo ${n}`, unit: "und" } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}

// Mercancía en bodega, por el camino del movimiento.
async function entrada(itemId, warehouseId, cantidad) {
  const r = await call("POST", "/procurement/movements", { ...T(), body: {
    item_id: itemId, warehouse_id: warehouseId, movement_type: "receipt",
    quantity: cantidad, unit_cost: 1000 } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
}

function existencias(itemId, warehouseId) {
  return db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN movement_type IN ('receipt','transfer_in','adjustment_in')
        THEN quantity WHEN movement_type IN ('issue','transfer_out','adjustment_out')
        THEN -quantity ELSE 0 END),0) fisico
    FROM inventory_movements WHERE item_id = ? AND warehouse_id = ?`)
    .get(itemId, warehouseId).fisico;
}

describe("Las reservas de inventario", () => {

test("la reserva BAJA el disponible, que es lo único que la hace servir", async () => {
  const art = await articulo(), bod = await bodega();
  await entrada(art, bod, 100);

  const antes = await call("GET", "/procurement/stock", T());
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  const fila = (antes.body.stock ?? antes.body).find
    ? ((antes.body.stock ?? antes.body)).find(x => x.item_id === art && x.warehouse_id === bod)
    : null;
  assert.ok(fila, "la grilla tiene que traer el par artículo/bodega: " +
    JSON.stringify(Object.keys(antes.body)));
  assert.equal(fila.physical, 100);
  assert.equal(fila.reserved, 0);
  assert.equal(fila.available, 100,
    "sin reservas, disponible es igual a físico — y eso era SIEMPRE, porque " +
    "nada escribía la tabla");

  const r = await call("POST", "/procurement/reservations", { ...T(), body: {
    item_id: art, warehouse_id: bod, quantity: 30 } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.disponible_despues, 70);

  const despues = await call("GET", "/procurement/stock", T());
  const f2 = (despues.body.stock ?? despues.body)
    .find(x => x.item_id === art && x.warehouse_id === bod);
  assert.equal(f2.physical, 100, "el físico no se mueve: la mercancía sigue ahí");
  assert.equal(f2.reserved, 30);
  assert.equal(f2.available, 70,
    "y el disponible baja: es la diferencia entre lo que hay y lo que ya está " +
    "comprometido, que es lo que evita prometerlo dos veces");
});

test("no se puede reservar más de lo disponible, y el rechazo da las tres cifras", async () => {
  const art = await articulo(), bod = await bodega();
  await entrada(art, bod, 50);

  await call("POST", "/procurement/reservations",
    { ...T(), body: { item_id: art, warehouse_id: bod, quantity: 40 } });

  const r = await call("POST", "/procurement/reservations",
    { ...T(), body: { item_id: art, warehouse_id: bod, quantity: 20 } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, "DISPONIBLE_INSUFICIENTE");
  assert.equal(r.body.fisico, 50);
  assert.equal(r.body.reservado, 40);
  assert.equal(r.body.disponible, 10,
    "el rechazo da las TRES cifras: sin ellas, quien lo lee no sabe si le " +
    "falta mercancía o si alguien ya la reservó, y son dos problemas distintos");

  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM inventory_reservations WHERE item_id = ?").get(art).c,
    1, "y la segunda reserva no entró");
});

test("una salida por encima de lo reservado se bloquea", async () => {
  const art = await articulo(), bod = await bodega();
  await entrada(art, bod, 10);
  await call("POST", "/procurement/reservations",
    { ...T(), body: { item_id: art, warehouse_id: bod, quantity: 8 } });

  // Quedan 2 disponibles de 10 físicos: sacar 5 tiene mercancía en bodega pero
  // está comprometida.
  const salida = await call("POST", "/procurement/movements", { ...T(), body: {
    item_id: art, warehouse_id: bod, movement_type: "issue", quantity: 5 } });
  assert.equal(salida.status, 409, JSON.stringify(salida.body));
  assert.match(String(salida.body.error), /disponible/i,
    "hay 10 en bodega y 8 reservados: la guarda que bloquea esto existía y no " +
    "podía proteger nada porque las reservas nunca se escribían: " +
    JSON.stringify(salida.body));

  assert.equal(existencias(art, bod), 10, "y no salió nada");

  // Lo que SÍ cabe en lo disponible sale.
  const cabe = await call("POST", "/procurement/movements", { ...T(), body: {
    item_id: art, warehouse_id: bod, movement_type: "issue", quantity: 2 } });
  assert.equal(cabe.status < 300, true, JSON.stringify(cabe.body));
  assert.equal(existencias(art, bod), 8);
});

test("liberar la reserva devuelve el disponible, y no la borra", async () => {
  const art = await articulo(), bod = await bodega();
  await entrada(art, bod, 20);
  const r = await call("POST", "/procurement/reservations",
    { ...T(), body: { item_id: art, warehouse_id: bod, quantity: 20 } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(String(r.body.aviso), /CERO/,
    "con el disponible en cero no se puede sacar nada más, y eso se dice: " +
    JSON.stringify(r.body));

  const lib = await call("PATCH", `/procurement/reservations/${r.body.id}/release`,
    { ...T(), body: {} });
  assert.equal(lib.status, 200, JSON.stringify(lib.body));

  const fila = db.prepare(
    "SELECT status FROM inventory_reservations WHERE id = ?").get(r.body.id);
  assert.equal(fila.status, "released",
    "NO se borra: una reserva que desaparece deja sin explicar por qué el " +
    "disponible cambió");

  const stock = await call("GET", "/procurement/stock", T());
  const f = (stock.body.stock ?? stock.body)
    .find(x => x.item_id === art && x.warehouse_id === bod);
  assert.equal(f.reserved, 0, "y deja de contar como reservada");
  assert.equal(f.available, 20);

  const dos = await call("PATCH", `/procurement/reservations/${r.body.id}/release`,
    { ...T(), body: {} });
  assert.equal(dos.body.code, "RESERVA_NO_ACTIVA");
});

test("el artículo y la bodega tienen que ser de la misma empresa", async () => {
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  const art = await articulo();
  const bodAjena = db.prepare(`INSERT INTO warehouses
      (code, name, active, organization_id) VALUES (?,?,1,?)`)
    .run(`BOD-AJ-${++n}`, "Bodega ajena", otra.id).lastInsertRowid;

  const r = await call("POST", "/procurement/reservations",
    { ...T(), body: { item_id: art, warehouse_id: bodAjena, quantity: 1 } });
  assert.equal(r.status, 404,
    "reservar en la bodega de otra empresa le compromete mercancía que no es " +
    "suya: " + JSON.stringify(r.body));

  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM inventory_reservations WHERE warehouse_id = ?")
    .get(bodAjena).c, 0);
});

test("la lista de reservas trae el artículo y la bodega con nombre", async () => {
  const art = await articulo(), bod = await bodega();
  await entrada(art, bod, 5);
  const r = await call("POST", "/procurement/reservations",
    { ...T(), body: { item_id: art, warehouse_id: bod, quantity: 5 } });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const l = await call("GET", "/procurement/reservations", T());
  assert.equal(l.status, 200, JSON.stringify(l.body));
  const mia = l.body.reservations.find(x => x.id === r.body.id);
  assert.ok(mia, "la lista tiene que traerla");
  assert.ok(mia.item_name && mia.warehouse_name,
    "con los nombres y no solo los ids: una pantalla que muestre «artículo 47 " +
    "en bodega 3» no le dice nada a quien la lee");
  assert.ok(mia.created_name, "y quién la hizo, que es a quien se le pregunta");
});

});
