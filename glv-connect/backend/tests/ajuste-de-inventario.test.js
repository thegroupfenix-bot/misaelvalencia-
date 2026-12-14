"use strict";
// ─── GOS-101 · EL AJUSTE DE INVENTARIO DE INSUMOS ───────────────────────────
//
// POR QUÉ ESTE ARCHIVO EXISTE APARTE
//
// La misma regla quedó en los DOS inventarios de este sistema: el portuario
// —`warehouse_movements`, en kilos y por lote, probado en
// `port-operations-api.test.js`— y éste, el de insumos por SKU.
//
// Y están los dos a propósito. Dejar la regla en uno solo deja abierto el
// camino fácil: quien necesite cuadrar un saldo que no cuadra usa el módulo que
// no pregunta. Que sean dos inventarios distintos no lo discuto —uno guarda
// carga de clientes y el otro insumos de GLV, y fundirlos sería una decisión
// del negocio—; lo que no puede ser distinto es la exigencia de explicar un
// ajuste.
//
// LA FORMA DE LA COMPROBACIÓN NO ES IDÉNTICA, Y ESO TAMBIÉN SE PRUEBA
//
// Allá el AJUSTE es un tipo y el SIGNO de la cantidad dice la dirección, así
// que causa y signo podían contradecirse: una MERMA de +800 aumentaba el
// inventario. Acá la dirección va en el TIPO —`adjustment_in` /
// `adjustment_out`— y la cantidad es siempre positiva por un CHECK de la
// tabla, así que esa contradicción no existe: lo que se comprueba es que la
// causa concuerde con el tipo.
//
// Este módulo NO TENÍA NINGUNA PRUEBA de sus movimientos. Lo medí antes de
// escribir: `grep` de `/procurement/movements` sobre tests/ no daba nada.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-ajuste-inventario";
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

describe("El ajuste del inventario de insumos dice por qué", () => {

let server, base, TOKEN, ITEM, BODEGA, EMPRESA, UID;

before(() => new Promise(r => {
  // GOS-108 · El autor TIENE empresa, y la bodega, el artículo y el
  // movimiento se siembran con la misma. Desde que el inventario tiene
  // alcance, una fila sembrada sin empresa es invisible para toda consulta
  // acotada: el arnés quedaría probando que no hay stock, no la regla de la
  // causa del ajuste. Lo marcó la detectora de arneses irreales.
  EMPRESA = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed,organization_id)
    VALUES ('aj_inv',?,'SUPER_ADMIN','Ajuste','aj_inv@t.glv',1,0,1,?)`)
    .run(bcrypt.hashSync("x", 10), EMPRESA).lastInsertRowid;
  UID = id;
  TOKEN = jwt.sign({ id, username: "aj_inv", role: "SUPER_ADMIN" },
                   process.env.JWT_SECRET, { expiresIn: "1h" });

  // Las columnas se leyeron de `PRAGMA table_info`, no de memoria: mi primera
  // versión de este arnés le puso `created_by` a `warehouses` —que no la
  // tiene— y `uom` a `inventory_items` —que se llama `unit`—. Es la enésima
  // vez en esta sesión que un arnés inventado me hace perder una corrida, y el
  // esquema siempre tenía razón.
  BODEGA = db.prepare(`INSERT INTO warehouses (code, name, organization_id)
    VALUES ('BOD-AJ','Bodega de la prueba',?)`).run(EMPRESA).lastInsertRowid;
  ITEM = db.prepare(`INSERT INTO inventory_items (sku, name, unit, created_by, organization_id)
    VALUES ('SKU-AJ','Sacos de polipropileno','UN',?,?)`).run(id, EMPRESA).lastInsertRowid;

  // Existencia inicial, para que una salida tenga de dónde salir.
  db.prepare(`INSERT INTO inventory_movements
    (item_id, warehouse_id, movement_type, quantity, unit_cost, created_by, organization_id)
    VALUES (?,?,'receipt',10000,1200,?,?)`).run(ITEM, BODEGA, id, EMPRESA);

  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function mover(body) {
  const res = await fetch(`${base}/procurement/movements`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${TOKEN}` },
    body: JSON.stringify({ item_id: ITEM, warehouse_id: BODEGA, ...body }),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

test("un ajuste de salida sin causa no entra", async () => {
  const r = await mover({ movement_type: "adjustment_out", quantity: 800 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "CAUSA_DE_AJUSTE_REQUERIDA");
  assert.deepEqual(r.body.validas, ["MERMA", "SOBRANTE", "RECLASIFICACION", "OTRO"]);
});

test("un ajuste de entrada sin causa tampoco", async () => {
  // Las dos direcciones. El de entrada es el que crea stock de la nada, así que
  // si solo se vigilara la salida quedaría abierto justo el que inventa
  // existencias.
  const r = await mover({ movement_type: "adjustment_in", quantity: 800, unit_cost: 1200 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "CAUSA_DE_AJUSTE_REQUERIDA");
});

test("con causa pero sin nota, tampoco", async () => {
  const r = await mover({ movement_type: "adjustment_out", quantity: 800,
                          adjustment_cause: "MERMA" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "MOTIVO_DE_AJUSTE_REQUERIDO");
});

test("una MERMA que ENTRA stock se rechaza, y dice la causa correcta", async () => {
  // Es lo que significan las palabras, no una regla de negocio: una merma es
  // stock que se perdió. Si entró, es un sobrante.
  const r = await mover({ movement_type: "adjustment_in", quantity: 800, unit_cost: 1200,
                          adjustment_cause: "MERMA", notes: "se perdió en bodega" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "MERMA_NO_SUMA");
  assert.match(r.body.error, /SOBRANTE/);
});

test("un SOBRANTE que SALE se rechaza igual", async () => {
  const r = await mover({ movement_type: "adjustment_out", quantity: 800,
                          adjustment_cause: "SOBRANTE", notes: "apareció un lote" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "SOBRANTE_NO_RESTA");
  assert.match(r.body.error, /MERMA/);
});

test("el ajuste completo entra y la causa QUEDA guardada", async () => {
  // La causa tiene que quedar en la fila, no solo pasar la validación: un
  // informe de «cuánta merma hubo este mes» se responde con esa columna, y sin
  // ella la exigencia habría sido un trámite.
  const r = await mover({ movement_type: "adjustment_out", quantity: 800,
                          adjustment_cause: "merma",
                          notes: "Conteo físico del 30: faltan 800 sacos, rotos en el cargue" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const fila = db.prepare(
    "SELECT adjustment_cause, notes FROM inventory_movements WHERE id = ?").get(r.body.id);
  assert.equal(fila.adjustment_cause, "MERMA", "la causa se normaliza a mayúsculas");
  assert.match(fila.notes, /Conteo físico/);
});

// ─── GOS-110 · ESTA PRUEBA CAMBIÓ, Y EL MOTIVO IMPORTA ─────────────────────
//
// Decía «la RECLASIFICACION vale en las dos direcciones» y comprobaba que las
// dos patas entran por separado. La descripción era correcta y el control
// estaba a medias: nada obligaba a que la segunda pata existiera, así que un
// `adjustment_in` de 500 con causa RECLASIFICACION metía 500 sacos que nadie
// sacó de ninguna parte.
test("GOS-110: la reclasificación escribe las dos patas y el total no cambia", async () => {
  const OTRO = db.prepare(`INSERT INTO inventory_items
    (sku, name, unit, created_by, organization_id)
    VALUES ('SKU-AJ-B','Sacos de segunda','UN',?,?)`)
    .run(UID, EMPRESA).lastInsertRowid;

  const total = () => db.prepare(`SELECT COALESCE(SUM(CASE
      WHEN movement_type IN ('receipt','transfer_in','adjustment_in') THEN quantity
      ELSE -quantity END),0) q
    FROM inventory_movements WHERE warehouse_id = ?`).get(BODEGA).q;
  const antes = total();

  const r = await mover({ movement_type: "adjustment_out", quantity: 500,
    adjustment_cause: "RECLASIFICACION", reclass_to: { item_id: OTRO },
    notes: "de referencia A a referencia B" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.out.quantity, 500);
  assert.equal(r.body.in.quantity, 500);
  assert.equal(r.body.in.item_id, OTRO);
  assert.equal(total(), antes, "el total de la bodega no se movió");

  // El costo de la pata que entra es el vigente de lo que sale, no uno que
  // mande el cliente: reclasificar no revalúa el inventario.
  assert.equal(r.body.in.unit_cost, r.body.out.unit_cost);
});

test("GOS-110: una reclasificación de una sola pata se rechaza", async () => {
  const r = await mover({ movement_type: "adjustment_in", quantity: 500, unit_cost: 1200,
    adjustment_cause: "RECLASIFICACION", notes: "cuadrar el saldo" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "RECLASIFICACION_SIN_DESTINO");
  assert.match(r.body.error, /MERMA/);
});

test("GOS-110: no se reclasifica más de lo que hay", async () => {
  const OTRO = db.prepare("SELECT id FROM inventory_items WHERE sku='SKU-AJ-B'").get().id;
  const r = await mover({ movement_type: "adjustment_out", quantity: 99999999,
    adjustment_cause: "RECLASIFICACION", reclass_to: { item_id: OTRO },
    notes: "pasar todo a segunda" });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, "STOCK_INSUFICIENTE");
});

test("una causa de ajuste en un movimiento que NO es ajuste se rechaza", async () => {
  const r = await mover({ movement_type: "issue", quantity: 100,
                          adjustment_cause: "MERMA" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "CAUSA_SOLO_EN_AJUSTE");
});

test("una salida normal sigue sin pedir explicación", async () => {
  // La mitad que más importa de un control: que no estorbe donde no hay riesgo.
  // Una salida de insumos se explica sola —se consumieron— y es el movimiento
  // más frecuente del módulo. Esta prueba impide que la exigencia se extienda
  // por simetría.
  const r = await mover({ movement_type: "issue", quantity: 100 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const fila = db.prepare(
    "SELECT adjustment_cause FROM inventory_movements WHERE id = ?").get(r.body.id);
  assert.equal(fila.adjustment_cause, null);
});

});
