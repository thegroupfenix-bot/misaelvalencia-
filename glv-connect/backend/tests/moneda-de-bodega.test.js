"use strict";
// GOS-213 · Una bodega sin moneda, y sin forma de declararla.
//
// EL HUECO
//
// Las bodegas se crearon antes de que la columna de moneda existiera, así que
// hay bodegas **sin moneda declarada**. `PATCH /warehouses/:id/currency` existía
// sin pantalla, y la lista de bodegas del panel mostraba código, nombre y país
// —no la moneda—, así que **ni se veía cuáles le faltan**.
//
// Una bodega sin moneda hace que la valorización de su inventario sea un número
// sin unidad. El tablero ya avisa cuando mezcla monedas; esto es lo que permite
// arreglarlo.
//
// LO QUE SE MIDE
//
// Que la moneda se declare y se vea en la lista —que es de donde la pantalla
// saca cuáles faltan—, que una moneda que el servidor no conoce se rechace, y
// sobre todo que **declararla no toque los movimientos ya registrados**: un
// costo capturado en otra moneda no cambia porque ahora se declare ésta, y
// reescribirlo cambiaría una valorización que ya se reportó. La respuesta dice
// cuántos quedaron sin ella, que es el aviso que la pantalla muestra.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-moneda-bodega";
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

const JEFE = H.seed("mon_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function bodega() {
  const r = await call("POST", "/procurement/warehouses",
    { ...T(), body: { code: `BOD-M${++n}`, name: `Bodega ${n}` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}

describe("La moneda de una bodega", () => {

test("el servidor SIRVE las monedas que conoce, para que la pantalla no las copie", async () => {
  const r = await call("GET", "/finance/currencies", T());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const codigos = Object.keys(r.body.currencies ?? {});
  assert.ok(codigos.includes("COP") && codigos.includes("USD"),
    "la lista que el servidor ACEPTA tiene que venir de él: una escrita en la " +
    "pantalla ofrecería monedas que no entran, y el día que se agregue una la " +
    "pantalla no la tendría: " + JSON.stringify(codigos));
  assert.ok(r.body.default, "y cuál es la de por omisión");
});

test("una moneda que el servidor no conoce no entra", async () => {
  const id = await bodega();
  const r = await call("PATCH", `/procurement/warehouses/${id}/currency`,
    { ...T(), body: { currency: "XYZ" } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(String(r.body.error), /XYZ/,
    "y el rechazo nombra la moneda, para que se vea qué se escribió mal");
});

test("declarar la moneda la deja visible en la lista, que es de donde salen las que faltan", async () => {
  const id = await bodega();

  const antes = await call("GET", "/procurement/warehouses", T());
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  const mia = antes.body.find(b => b.id === id);
  assert.ok(mia, "la bodega tiene que estar en la lista");
  assert.ok(!mia.currency,
    "nace sin moneda declarada, que es el caso que la pantalla tiene que " +
    "mostrar en amarillo");

  const r = await call("PATCH", `/procurement/warehouses/${id}/currency`,
    { ...T(), body: { currency: "COP" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.currency, "COP");

  const despues = await call("GET", "/procurement/warehouses", T());
  assert.equal(despues.body.find(b => b.id === id).currency, "COP",
    "y la lista lo dice: sin esto no habría forma de saber a cuáles les falta");
});

test("declarar la moneda NO toca los movimientos ya registrados, y lo DICE", async () => {
  const id = await bodega();

  // Dos movimientos sin moneda, como los que quedaron de antes de que la
  // columna existiera.
  const art = await call("POST", "/procurement/items",
    { ...T(), body: { sku: `ART-M${++n}`, name: `Artículo ${n}`, unit: "und" } });
  assert.equal(art.status < 300, true, JSON.stringify(art.body));
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  for (const q of [10, 5]) {
    db.prepare(`INSERT INTO inventory_movements
        (item_id, warehouse_id, movement_type, quantity, unit_cost,
         created_by, organization_id)
      VALUES (?,?, 'receipt', ?, 1000, ?, ?)`)
      .run(art.body.id, id, q, JEFE.id, org);
  }

  const r = await call("PATCH", `/procurement/warehouses/${id}/currency`,
    { ...T(), body: { currency: "USD" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.movimientos_sin_moneda, 2,
    "la respuesta DICE cuántos quedaron sin moneda: es el aviso que la " +
    "pantalla muestra, y sin él nadie sabría que la valorización va a contar " +
    "esos dos aparte");
  assert.match(String(r.body.aviso), /NO se les asigna|aparte/i,
    "y lo explica: " + JSON.stringify(r.body));

  const sinMoneda = db.prepare(`SELECT COUNT(*) n FROM inventory_movements
    WHERE warehouse_id = ? AND currency IS NULL`).get(id).n;
  assert.equal(sinMoneda, 2,
    "los movimientos viejos siguen SIN moneda: un costo capturado en otra no " +
    "cambia porque ahora se declare ésta, y reescribirlo cambiaría una " +
    "valorización que ya se reportó");
});

test("la bodega de otra empresa responde 404 y no cambia de moneda", async () => {
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  const ajena = db.prepare(`INSERT INTO warehouses
      (code, name, active, organization_id) VALUES (?,?,1,?)`)
    .run(`BOD-AJENA-${++n}`, "Bodega ajena", otra.id).lastInsertRowid;

  const r = await call("PATCH", `/procurement/warehouses/${ajena}/currency`,
    { ...T(), body: { currency: "USD" } });
  assert.equal(r.status, 404,
    "cambiarle la moneda a la bodega de otra empresa le cambia la unidad de " +
    "toda su valorización: " + JSON.stringify(r.body));

  const sigue = db.prepare("SELECT currency FROM warehouses WHERE id = ?")
    .get(ajena);
  assert.ok(!sigue.currency, "y no se tocó");
});

});
