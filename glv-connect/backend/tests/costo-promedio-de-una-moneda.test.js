"use strict";
// GOS-286 · El costo promedio del kardex es de UNA moneda
//
// EL DEFECTO, Y CÓMO SE ESCONDIÓ DETRÁS DE UN COMENTARIO
//
// `currentUnitCost` llevaba escrito: «`inventory_movements` no tiene columna de
// moneda». La tiene desde GOS-103. El comentario se quedó, y mientras tanto la
// función sumaba TODOS los movimientos de la bodega con el motor de dinero
// fijado en «USD», fuera cual fuera la moneda de la bodega.
//
// Y una bodega sí puede tener dos monedas: declarar su moneda se puede repetir,
// así que una bodega que valoraba en dólares y pasó a pesos tiene movimientos
// de las dos. El promedio los sumaba en el mismo renglón.
//
// POR QUÉ IMPORTA MÁS QUE UNA PANTALLA MAL
//
// El número que sale de ahí es el `unit_cost` con el que se valora CADA SALIDA
// de inventario, y entra como dato en el movimiento siguiente: se arrastra.
//
// `/stock` ya separaba por moneda desde GOS-103. La regla estaba escrita dos
// veces y se arregló una sola, que es el defecto más repetido de este
// repositorio.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// 1. Que el promedio use SOLO la moneda en que la bodega valora hoy.
// 2. Que los movimientos de otra moneda se cuenten, no se descarten en silencio.
// 3. Que los movimientos SIN moneda —anteriores a la columna— entren solo
//    cuando la bodega tampoco tiene moneda declarada.
// 4. Que quede en la bitácora con qué se calculó el costo.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-costo-promedio-moneda";
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const db = require("../db/database");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/procurement", require("../routes/procurement"));

describe("El costo promedio es de una moneda", () => {

let server, base, TOKEN, UID, ITEM, EMPRESA;

before(() => new Promise(r => {
  EMPRESA = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
  UID = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed,organization_id)
    VALUES ('gos286_alm',?,'SUPER_ADMIN','Almacén','gos286@t.glv',1,0,1,?)`)
    .run(bcrypt.hashSync("x", 10), EMPRESA).lastInsertRowid;
  TOKEN = jwt.sign({ id: UID, username: "gos286_alm", role: "SUPER_ADMIN" },
                   process.env.JWT_SECRET, { expiresIn: "1h" });
  ITEM = db.prepare(`INSERT INTO inventory_items (sku, name, unit, created_by, organization_id)
    VALUES ('SKU-286','Sacos','UN',?,?)`).run(UID, EMPRESA).lastInsertRowid;
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function api(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Cookie: `glv_token=${TOKEN}` },
    body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

const bodega = (code, moneda) =>
  db.prepare("INSERT INTO warehouses (code,name,country,currency,organization_id) VALUES (?,?,?,?,?)")
    .run(code, `Bodega ${code}`, "CO", moneda, EMPRESA).lastInsertRowid;

const entrada = (wid, cantidad, costo) =>
  api("POST", "/procurement/movements", { item_id: ITEM, warehouse_id: wid,
    movement_type: "receipt", quantity: cantidad, unit_cost: costo });

const salida = (wid, cantidad) =>
  api("POST", "/procurement/movements", { item_id: ITEM, warehouse_id: wid,
    movement_type: "issue", quantity: cantidad });

// La tabla y las columnas se leyeron del código, no de memoria: `event()` de
// `routes/procurement.js` escribe en `entity_events` —no en `audit_log`— con
// `details_json`. Escribirlo de memoria me costó dos corridas acá mismo, que es
// la quinta vez en esta sesión que adivino un esquema en vez de leerlo.
const bitacoraDe = (movId) => {
  const e = db.prepare(`SELECT details_json FROM entity_events
      WHERE entity_type = 'inventory_movement' AND entity_id = ?
      ORDER BY id DESC LIMIT 1`).get(String(movId));
  return e && e.details_json ? JSON.parse(e.details_json) : null;
};

test("la salida se valora con el promedio de LA MONEDA DE LA BODEGA", async () => {
  // La bodega valoraba en dólares: entra a 10.
  const w = bodega("BOD-286-A", "USD");
  assert.equal((await entrada(w, 10, 10)).status, 201);

  // Y pasa a pesos. Los movimientos viejos siguen en dólares: GOS-103 decidió
  // que declarar la moneda NO reescribe lo ya capturado.
  db.prepare("UPDATE warehouses SET currency = 'COP' WHERE id = ?").run(w);
  assert.equal((await entrada(w, 10, 4000)).status, 201);

  // Ahora una salida. Con el defecto, el promedio era (10·10 + 10·4000)/20 =
  // 2005 —dólares sumados con pesos—. Con la moneda de la bodega, el promedio
  // es solo el de pesos: 4000.
  const s = await salida(w, 5);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const mov = db.prepare("SELECT unit_cost, currency FROM inventory_movements WHERE id = ?")
    .get(s.body.id);
  assert.equal(mov.currency, "COP");
  assert.equal(Number(mov.unit_cost), 4000,
    "la salida se valoró sumando dos monedas: " + JSON.stringify(mov));
  assert.notEqual(Number(mov.unit_cost), 2005,
    "ése es exactamente el promedio mezclado que este defecto producía");
});

test("los movimientos de otra moneda se CUENTAN en la bitácora", async () => {
  const w = bodega("BOD-286-B", "USD");
  assert.equal((await entrada(w, 10, 10)).status, 201);
  db.prepare("UPDATE warehouses SET currency = 'COP' WHERE id = ?").run(w);
  assert.equal((await entrada(w, 10, 4000)).status, 201);

  const s = await salida(w, 1);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const d = bitacoraDe(s.body.id);
  assert.ok(d, "el movimiento no dejó bitácora");
  assert.equal(d.costo_moneda, "COP", JSON.stringify(d));
  assert.equal(d.movimientos_de_otra_moneda_excluidos, 1,
    "un costo calculado excluyendo movimientos en silencio es el mismo defecto " +
    "en otra forma: después nadie puede explicar de dónde salió la cifra. " +
    JSON.stringify(d));
});

test("sin moneda declarada, los movimientos viejos SÍ entran", async () => {
  // El caso puramente viejo: bodega sin moneda y movimientos sin moneda.
  // Excluirlos acá dejaría el kardex sin nada con qué valorar y la salida
  // saldría al costo estándar, que es peor que usar el costo real que existe.
  const w = bodega("BOD-286-C", null);
  assert.equal((await entrada(w, 10, 70)).status, 201);
  assert.equal(db.prepare(`SELECT currency FROM inventory_movements
      WHERE warehouse_id = ? ORDER BY id DESC LIMIT 1`).get(w).currency, null,
    "la siembra no quedó sin moneda: esta prueba dejó de medir el caso viejo");

  const s = await salida(w, 2);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(Number(db.prepare("SELECT unit_cost FROM inventory_movements WHERE id = ?")
    .get(s.body.id).unit_cost), 70, "los movimientos sin moneda quedaron fuera del promedio");
  const d = bitacoraDe(s.body.id);
  assert.equal(d.movimientos_de_otra_moneda_excluidos, 0, JSON.stringify(d));
  assert.equal(d.costo_moneda, null, JSON.stringify(d));
});

test("con moneda declarada, un movimiento sin moneda NO se le atribuye", async () => {
  // Atribuirle la moneda de la bodega a un movimiento que no la tiene sería
  // adivinar, y el costo adivinado entra como dato en la siguiente salida.
  const w = bodega("BOD-286-D", null);
  assert.equal((await entrada(w, 10, 70)).status, 201);     // sin moneda
  db.prepare("UPDATE warehouses SET currency = 'COP' WHERE id = ?").run(w);
  assert.equal((await entrada(w, 10, 4000)).status, 201);   // en COP

  const s = await salida(w, 1);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(Number(db.prepare("SELECT unit_cost FROM inventory_movements WHERE id = ?")
    .get(s.body.id).unit_cost), 4000,
    "el movimiento sin moneda se contó como si fuera pesos");
  assert.equal(bitacoraDe(s.body.id).movimientos_de_otra_moneda_excluidos, 1);
});

});
