"use strict";
// GOS-219 · El inventario sabía cuánto hay y no dónde está.
//
// EL DEFECTO
//
// `warehouse_locations` tenía tabla y nadie la escribía, y
// `inventory_movements` tiene una columna `location_id` que **ninguna ruta
// llenaba**. La columna para decir dónde quedó la mercancía dentro de la bodega
// llevaba ahí desde el principio sin que nada pudiera usarla.
//
// LO QUE IMPORTA COMPROBAR
//
// Una ubicación pertenece a **una** bodega —la clave es `UNIQUE(warehouse_id,
// code)`—, así que aceptar la de otra bodega pondría la mercancía en un sitio
// que no es de aquí **y el inventario diría que está donde no está**. Eso es
// peor que no registrar la ubicación: un dato equivocado manda a buscar al
// lugar errado.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-ubicaciones";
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

const JEFE = H.seed("ubi_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function bodega() {
  const r = await call("POST", "/procurement/warehouses",
    { ...T(), body: { code: `BOD-U${++n}`, name: `Bodega ${n}` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}
async function articulo() {
  const r = await call("POST", "/procurement/items",
    { ...T(), body: { sku: `ART-U${++n}`, name: `Artículo ${n}`, unit: "und" } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}

describe("Las ubicaciones de bodega", () => {

test("una bodega arranca sin ubicaciones, y después acepta las suyas", async () => {
  const bod = await bodega();

  const vacio = await call("GET", `/procurement/warehouses/${bod}/locations`, T());
  assert.equal(vacio.status, 200, JSON.stringify(vacio.body));
  assert.deepEqual(vacio.body.locations, []);

  const r = await call("POST", `/procurement/warehouses/${bod}/locations`,
    { ...T(), body: { code: "p1-a3", name: "Pasillo 1, estante A3" } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.code, "P1-A3",
    "el código se guarda en mayúsculas, para que «p1-a3» y «P1-A3» no sean dos " +
    "ubicaciones distintas en la misma bodega");

  const l = await call("GET", `/procurement/warehouses/${bod}/locations`, T());
  assert.equal(l.body.locations.length, 1);
  assert.equal(l.body.locations[0].name, "Pasillo 1, estante A3");
});

test("dos ubicaciones con el mismo código en la misma bodega no entran", async () => {
  const bod = await bodega();
  const uno = await call("POST", `/procurement/warehouses/${bod}/locations`,
    { ...T(), body: { code: "MUELLE" } });
  assert.equal(uno.status, 201, JSON.stringify(uno.body));

  const dos = await call("POST", `/procurement/warehouses/${bod}/locations`,
    { ...T(), body: { code: "muelle" } });
  assert.equal(dos.body.code, "UBICACION_DUPLICADA",
    "dos ubicaciones con el mismo código dejarían sin saber a cuál se mandó la " +
    "mercancía: " + JSON.stringify(dos.body));

  // Y la MISMA sigla en otra bodega sí: el código es único por bodega, no por
  // sistema.
  const otra = await bodega();
  const enOtra = await call("POST", `/procurement/warehouses/${otra}/locations`,
    { ...T(), body: { code: "MUELLE" } });
  assert.equal(enOtra.status, 201,
    "«muelle» existe en varias bodegas y eso es normal: el código es único POR " +
    "bodega: " + JSON.stringify(enOtra.body));
});

test("el movimiento guarda la ubicación, que es la columna que nadie llenaba", async () => {
  const bod = await bodega(), art = await articulo();
  const u = await call("POST", `/procurement/warehouses/${bod}/locations`,
    { ...T(), body: { code: "A1" } });
  assert.equal(u.status, 201, JSON.stringify(u.body));

  const mov = await call("POST", "/procurement/movements", { ...T(), body: {
    item_id: art, warehouse_id: bod, movement_type: "receipt", quantity: 10,
    unit_cost: 1000, location_id: u.body.id } });
  assert.equal(mov.status < 300, true, JSON.stringify(mov.body));

  const fila = db.prepare(
    "SELECT location_id FROM inventory_movements WHERE item_id = ? ORDER BY id DESC LIMIT 1")
    .get(art);
  assert.equal(fila.location_id, u.body.id,
    "la columna `location_id` existía desde el principio y NINGUNA ruta la " +
    "llenaba: el inventario sabía cuánto hay y no dónde está");
});

test("la ubicación de OTRA bodega no entra: diría que está donde no está", async () => {
  const bodA = await bodega(), bodB = await bodega(), art = await articulo();
  const uB = await call("POST", `/procurement/warehouses/${bodB}/locations`,
    { ...T(), body: { code: "B9" } });
  assert.equal(uB.status, 201, JSON.stringify(uB.body));

  const mov = await call("POST", "/procurement/movements", { ...T(), body: {
    item_id: art, warehouse_id: bodA, movement_type: "receipt", quantity: 5,
    unit_cost: 1000, location_id: uB.body.id } });
  assert.equal(mov.status, 409, JSON.stringify(mov.body));
  assert.equal(mov.body.code, "UBICACION_DE_OTRA_BODEGA",
    "un dato de ubicación equivocado es PEOR que no tenerlo: manda a buscar la " +
    "mercancía al lugar errado: " + JSON.stringify(mov.body));

  const cuantos = db.prepare(
    "SELECT COUNT(*) c FROM inventory_movements WHERE item_id = ?").get(art).c;
  assert.equal(cuantos, 0, "y el movimiento no entró");
});

test("un movimiento SIN ubicación sigue entrando: no todo se ubica", async () => {
  const bod = await bodega(), art = await articulo();
  const mov = await call("POST", "/procurement/movements", { ...T(), body: {
    item_id: art, warehouse_id: bod, movement_type: "receipt", quantity: 7,
    unit_cost: 500 } });
  assert.equal(mov.status < 300, true, JSON.stringify(mov.body));
  const fila = db.prepare(
    "SELECT location_id FROM inventory_movements WHERE item_id = ?").get(art);
  assert.equal(fila.location_id, null,
    "la ubicación es opcional: exigirla haría que nadie pudiera registrar un " +
    "movimiento hasta configurar la bodega entera, y eso es lo que hace que la " +
    "gente registre fuera del sistema");
});

test("la bodega de otra empresa no acepta ubicaciones ni las muestra", async () => {
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  const ajena = db.prepare(`INSERT INTO warehouses
      (code, name, active, organization_id) VALUES (?,?,1,?)`)
    .run(`BOD-AJU-${++n}`, "Bodega ajena", otra.id).lastInsertRowid;

  const crear = await call("POST", `/procurement/warehouses/${ajena}/locations`,
    { ...T(), body: { code: "X1" } });
  assert.equal(crear.status, 404, JSON.stringify(crear.body));

  const ver = await call("GET", `/procurement/warehouses/${ajena}/locations`, T());
  assert.equal(ver.status, 404,
    "las ubicaciones dicen cómo está organizada la bodega de la otra empresa: " +
    JSON.stringify(ver.body));
});

});
