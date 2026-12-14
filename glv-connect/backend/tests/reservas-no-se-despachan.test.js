"use strict";
// GOS-367 · Las reservas de inventario: el defecto que NO existe, fijado.
//
// QUÉ VINE A BUSCAR
//
// Lo disponible se calcula como `físico − reservado activo`. Si la mercancía
// saliera de la bodega con la reserva todavía activa, lo disponible bajaría DOS
// VECES por el mismo stock: el mismo lote quedaría comprometido dos veces.
//
// Y medí dos cosas que lo hacían plausible: ninguna salida toca
// `inventory_reservations` —solo `routes/procurement.js` la escribe— y la ruta
// de liberar hay que llamarla A MANO.
//
// POR QUÉ NO PASA, Y ES LO QUE ESTE ARCHIVO DEFIENDE
//
// Porque NO SE PUEDE DESPACHAR MERCANCÍA RESERVADA. Todo movimiento que reduce
// existencias comprueba lo disponible, que ya descuenta las reservas, y lo
// rechaza. Reservadas 100 de 100, lo disponible queda en cero y la salida se
// niega: hay que liberar primero. El doble compromiso no es alcanzable.
//
// Eso estaba bien y NO ESTABA PROBADO. Estas pruebas lo fijan, que es lo único
// que impide que un cambio futuro en la fórmula de disponible lo abra sin que
// nadie se entere.
//
// LO QUE SE REVIRTIÓ, Y POR QUÉ SE DICE
//
// Había agregado a la lista de reservas un dato nuevo —cuánto se despachó ya
// contra la misma operación— ANTES de comprobar que el defecto existía. Al
// comprobarlo resultó que no existe, así que el dato se revirtió: no se deja
// código que no arregla nada apoyado en una premisa falsa, por útil que parezca.
//
// NOTA DE MÉTODO: la primera versión abría UN SERVIDOR POR PRUEBA y se colgó más
// de dos minutos. `tests/reservas-de-inventario.test.js` ya tenía el patrón que
// funciona —un servidor para todo el archivo, bodegas e ítems creados POR LA
// API—. Seguir la convención que ya existe habría costado menos que depurarla.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-reservas-no-despachan";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("rnd_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function bodega() {
  const r = await call("POST", "/procurement/warehouses",
    { ...T(), body: { code: `BOD-N${++n}`, name: `Bodega ${n}` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}
async function articulo() {
  const r = await call("POST", "/procurement/items",
    { ...T(), body: { sku: `ART-N${++n}`, name: `Artículo ${n}`, unit: "und" } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}
const mover = (itemId, warehouseId, tipo, cantidad, operationId) =>
  call("POST", "/procurement/movements", { ...T(), body: {
    item_id: itemId, warehouse_id: warehouseId, movement_type: tipo,
    quantity: cantidad, unit_cost: 1000,
    ...(operationId ? { operation_id: operationId } : {}) } });

// EL ID SE PONE A MANO, y costó tres vueltas: `operations.id` es
// `TEXT PRIMARY KEY`, no `INTEGER PRIMARY KEY`. En SQLite una clave primaria que
// no sea INTEGER ADMITE NULOS salvo que se declare NOT NULL, así que insertar
// sin id guarda la fila con `id = NULL`: `lastInsertRowid` devuelve un número
// que NO es el id, la fila existe y ninguna clave foránea la encuentra.
function operacion(codigo) {
  db.prepare(`INSERT INTO operations
      (id, product_category, product_name, organization_id, created_by)
     VALUES (?, 'GANADO', ?, ?, ?)`).run(codigo, codigo, H.GLV, JEFE.id);
  return codigo;
}
const reservar = (itemId, warehouseId, operationId, cantidad) =>
  call("POST", "/procurement/reservations", { ...T(), body: {
    item_id: itemId, warehouse_id: warehouseId, operation_id: operationId,
    quantity: cantidad } });

test("NO se puede despachar mercancía reservada", async () => {
  // La protección que hace imposible el doble compromiso, y que no estaba
  // probada. Si un cambio futuro en la fórmula de disponible la quitara, el
  // stock quedaría comprometido dos veces y nadie se enteraría hasta que
  // alguien no pudiera reservar algo que sí está en la bodega.
  const w = await bodega(), it = await articulo(), op = operacion("OP-N1");
  assert.ok((await mover(it, w, "receipt", 100)).status < 300);

  const r = await reservar(it, w, op, 100);
  assert.ok(r.status < 300, JSON.stringify(r.body));

  const salida = await mover(it, w, "issue", 100, op);
  assert.equal(salida.status, 409,
    "con 100 reservados de 100 físicos, lo disponible es CERO y la salida " +
    `tiene que negarse: hay que liberar la reserva primero. ${JSON.stringify(salida.body)}`);
  assert.match(String(salida.body.error), /disponible/i);
});

test("una reserva parcial deja despachar SOLO lo no reservado", async () => {
  // El caso intermedio, que es el que de verdad ocurre: 60 reservados de 100
  // dejan 40 libres. Despachar 41 no cabe; 40 sí.
  const w = await bodega(), it = await articulo(), op = operacion("OP-N2");
  assert.ok((await mover(it, w, "receipt", 100)).status < 300);
  assert.ok((await reservar(it, w, op, 60)).status < 300);

  const demas = await mover(it, w, "issue", 41, op);
  assert.equal(demas.status, 409, "41 no caben en los 40 que quedan libres");

  const cabe = await mover(it, w, "issue", 40, op);
  assert.ok(cabe.status < 300, `40 sí caben. ${JSON.stringify(cabe.body)}`);
});

test("reservar de más está bloqueado: lo disponible ya descuenta las reservas", async () => {
  const w = await bodega(), it = await articulo(), op = operacion("OP-N3");
  assert.ok((await mover(it, w, "receipt", 100)).status < 300);
  assert.ok((await reservar(it, w, op, 100)).status < 300);

  const extra = await reservar(it, w, op, 1);
  assert.equal(extra.status, 409,
    `con 100 reservados de 100 físicos no queda nada que reservar. ${JSON.stringify(extra.body)}`);
});

test("ninguna operación queda con la clave primaria en NULO", () => {
  // LA TRAMPA DEL ESQUEMA, nombrada y vigilada.
  //
  // `operations.id` es TEXT PRIMARY KEY, y en SQLite eso admite nulos. Una fila
  // con `id = NULL` existe, cuenta en los totales y NINGUNA clave foránea la
  // encuentra: no se le puede reservar stock, ni vincular un documento, ni
  // atribuirle un costo. Sería una operación fantasma.
  //
  // Hoy no pasa, y lo medí: la única inserción de la aplicación pone el id con
  // `genOperationId`. Por eso NO se reconstruye la clave primaria —no hay nada
  // roto, y en SQLite cambiarla obliga a recrear la tabla—. Esta prueba existe
  // para que el día que alguien agregue una segunda ruta y se olvide, se entere
  // acá y no por una clave foránea que falla en otro módulo tres semanas después.
  const nulos = db.prepare(
    "SELECT COUNT(*) c FROM operations WHERE id IS NULL").get().c;
  assert.equal(nulos, 0,
    "una operación sin id es una operación fantasma: existe, cuenta en los " +
    "totales y ninguna clave foránea la encuentra");
});
