"use strict";
// ─── GOS-108 · EL INVENTARIO NO CRUZA DE UNA EMPRESA DEL GRUPO A OTRA ───────
//
// Lo midió el auditor adversario —el que opera como un funcionario deshonesto—
// y lo hizo con 200 en las tres:
//
//   1. el administrador de una empresa VEÍA el inventario valorizado de otra,
//   2. lo AJUSTABA a cero con causa MERMA,
//   3. y le CAMBIABA la moneda de valorización.
//
// POR QUÉ NINGUNA DE LAS TRES DETECTORAS LO VIO, QUE ES LO QUE IMPORTA
//
// `warehouses`, `inventory_items` e `inventory_movements` no tenían columna
// `organization_id`. Una tabla sin la columna no está en `ORG_SCOPED` ni en
// `GLOBAL_TABLES`, así que es INVISIBLE para las tres detectoras a la vez: la
// estricta solo mira las registradas, y la de deuda heredada busca el filtro
// cerca de consultas que tocan registradas.
//
// Es el mismo punto ciego que ya cobró en las once tablas de SST (GOS-56), y
// que quedó escrito allí con estas palabras: «el punto ciego era la ausencia
// de la columna, no la consulta». Lo volví a pagar en el inventario, que es
// donde está la mercancía.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// Cada una de las tres puertas que el auditor cruzó, más las dos que habría
// cruzado después: la recepción de mercancía «en» la bodega de otra empresa, y
// el tablero ejecutivo, que sumaba el valor del inventario de las tres
// empresas en un solo KPI.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-inventario-empresa";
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
// `routes/governance.js` se monta porque es quien CREA `operational_alerts`, y
// el tablero ejecutivo la consulta. Es el mismo defecto de fondo que este
// commit arregla en el inventario —esquema dentro de un archivo de ruta, así
// que la tabla no existe hasta que alguien carga esa ruta— anotado acá en vez
// de disimulado con un try/catch.
app.use("/governance", require("../routes/governance"));
app.use("/reports", require("../routes/reports"));

describe("El inventario es de una empresa", () => {

let server, base;
const A = {}, B = {};

before(() => new Promise(r => {
  // Dos empresas del grupo. La A es la fundadora —ahí está sembrado todo lo
  // que existía— y la B se crea para esta prueba.
  A.org = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
  B.org = db.prepare(`INSERT INTO organizations (code,name,kind,status,base_currency)
    VALUES ('INVB','Empresa B del grupo','PROPIA','ACTIVA','USD')`).run().lastInsertRowid;

  for (const [nombre, e] of [["a", A], ["b", B]]) {
    e.uid = db.prepare(`INSERT INTO users
      (username,password,role,name,email,active,first_login,profile_completed,organization_id)
      VALUES (?,?,'SUPER_ADMIN',?,?,1,0,1,?)`)
      .run(`inv_${nombre}`, bcrypt.hashSync("x", 10), `Admin ${nombre}`,
           `inv_${nombre}@t.glv`, e.org).lastInsertRowid;
    e.token = jwt.sign({ id: e.uid, username: `inv_${nombre}`, role: "SUPER_ADMIN" },
                       process.env.JWT_SECRET, { expiresIn: "1h" });
    // Bodega, artículo y existencia de cada una. Se siembran CON su empresa:
    // una fila sin empresa es invisible para toda consulta acotada, y el arnés
    // quedaría probando que no hay nada en vez de probar el aislamiento.
    e.bodega = db.prepare(`INSERT INTO warehouses (code,name,currency,organization_id)
      VALUES (?,?,?,?)`).run(`BOD-${nombre.toUpperCase()}`, `Bodega ${nombre}`,
                             "USD", e.org).lastInsertRowid;
    e.item = db.prepare(`INSERT INTO inventory_items (sku,name,unit,created_by,organization_id)
      VALUES (?,?, 'UN',?,?)`).run(`SKU-${nombre.toUpperCase()}`, `Insumo ${nombre}`,
                                   e.uid, e.org).lastInsertRowid;
    db.prepare(`INSERT INTO inventory_movements
      (item_id,warehouse_id,movement_type,quantity,unit_cost,currency,created_by,organization_id)
      VALUES (?,?,'receipt',1000,50,'USD',?,?)`).run(e.item, e.bodega, e.uid, e.org);
  }

  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function api(quien, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

// ─── 1 · VER ────────────────────────────────────────────────────────────────

test("cada empresa ve SUS bodegas y ninguna más", async () => {
  const mias = await api(B, "GET", "/procurement/warehouses");
  assert.equal(mias.status, 200);
  const codigos = mias.body.map(w => w.code);
  assert.ok(codigos.includes("BOD-B"), "B tiene que ver su propia bodega");
  assert.ok(!codigos.includes("BOD-A"),
    "B NO puede ver la bodega de A: era el primer hallazgo del auditor");
});

test("cada empresa ve SUS artículos y ninguno más", async () => {
  const res = await api(B, "GET", "/procurement/items");
  assert.ok(res.body.some(i => i.sku === "SKU-B"));
  assert.ok(!res.body.some(i => i.sku === "SKU-A"));
});

test("el inventario VALORIZADO de la otra empresa no aparece", async () => {
  const res = await api(B, "GET", "/procurement/stock");
  assert.equal(res.status, 200);
  assert.ok(res.body.length > 0, "B tiene existencias propias");
  for (const fila of res.body) {
    assert.notEqual(fila.warehouse_code, "BOD-A",
      "la valorización de la bodega de A no puede salir en la de B");
    assert.notEqual(fila.sku, "SKU-A");
  }
});

test("el CROSS JOIN no cruza los artículos de una con las bodegas de la otra", async () => {
  // Es la trampa propia de esta consulta: acotar solo el artículo dejaría la
  // grilla de los artículos de B contra TODAS las bodegas, la de A incluida.
  const res = await api(B, "GET", "/procurement/stock");
  const bodegas = new Set(res.body.map(f => f.warehouse_id));
  assert.ok(!bodegas.has(A.bodega));
});

test("el kardex de la otra empresa sale vacío, no ajeno", async () => {
  const res = await api(B, "GET", `/procurement/kardex?warehouse_id=${A.bodega}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 0,
    "pedir el kardex de una bodega ajena devuelve nada, no sus movimientos");
});

// ─── 2 · AJUSTAR ────────────────────────────────────────────────────────────

test("NO se puede ajustar a cero el inventario de la otra empresa", async () => {
  // El hallazgo, tal como el auditor lo ejecutó: el `warehouse_id` ajeno va en
  // el CUERPO de la petición, que es el camino que ningún menú ofrece.
  const res = await api(B, "POST", "/procurement/movements", {
    item_id: A.item, warehouse_id: A.bodega, movement_type: "adjustment_out",
    quantity: 1000, adjustment_cause: "MERMA",
    notes: "Vaciar el inventario de la otra empresa del grupo.",
  });
  assert.equal(res.status, 404, "la bodega ajena no existe para quien pregunta");
  assert.equal(res.body.code, "ARTICULO_O_BODEGA_INEXISTENTE");

  // Y lo que de verdad importa: el saldo de A sigue donde estaba.
  const saldo = db.prepare(`SELECT COALESCE(SUM(CASE
      WHEN movement_type IN ('receipt','transfer_in','adjustment_in') THEN quantity
      ELSE -quantity END),0) q
    FROM inventory_movements WHERE warehouse_id = ?`).get(A.bodega).q;
  assert.equal(saldo, 1000, "el inventario de A no se movió");
});

test("se responde 404 y no 403, a propósito", async () => {
  // Un 403 confirma que la bodega existe, y cuántas bodegas tiene la otra
  // empresa ya es información que no corresponde. Mismo criterio que
  // `assertOwned`.
  const res = await api(B, "POST", "/procurement/movements", {
    item_id: B.item, warehouse_id: A.bodega, movement_type: "receipt",
    quantity: 1, unit_cost: 1 });
  assert.equal(res.status, 404);
});

test("el artículo de una empresa no entra en la bodega de la otra", async () => {
  const res = await api(A, "POST", "/procurement/movements", {
    item_id: B.item, warehouse_id: A.bodega, movement_type: "receipt",
    quantity: 5, unit_cost: 10 });
  assert.equal(res.status, 404,
    "para A, el artículo de B no existe");
});

test("el movimiento propio sigue funcionando, y queda con su empresa", async () => {
  // Mejorar no es dañar lo que funciona: el camino legítimo tiene que seguir
  // entrando, y el movimiento tiene que quedar marcado con su empresa.
  const res = await api(B, "POST", "/procurement/movements", {
    item_id: B.item, warehouse_id: B.bodega, movement_type: "receipt",
    quantity: 10, unit_cost: 7 });
  assert.equal(res.status, 201);
  assert.equal(res.body.organization_id, B.org);
});

// ─── 3 · LA MONEDA DE VALORIZACIÓN ──────────────────────────────────────────

test("NO se puede cambiar la moneda de valorización de la otra empresa", async () => {
  const res = await api(B, "PATCH", `/procurement/warehouses/${A.bodega}/currency`,
    { currency: "COP" });
  assert.equal(res.status, 404);
  const sigue = db.prepare("SELECT currency FROM warehouses WHERE id = ?").get(A.bodega);
  assert.equal(sigue.currency, "USD",
    "la moneda en que A valoriza su inventario no la cambia otra empresa");
});

// ─── 4 · LA OTRA VÍA DE ENTRADA: LA RECEPCIÓN DE MERCANCÍA ──────────────────

test("no se recibe mercancía EN la bodega de otra empresa", async () => {
  const orden = await api(B, "POST", "/procurement/orders", {
    supplier_name: "Proveedor de B", currency: "USD",
    items: [{ description: "Sacos", quantity: 10, unit: "UN", unit_cost: 3 }] });
  assert.equal(orden.status, 201);
  assert.equal(orden.body.organization_id, B.org);

  // Se emite con otro usuario de B, porque el creador no emite su propia orden.
  const otro = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed,organization_id)
    VALUES ('inv_b2',?,'SUPER_ADMIN','Otro B','inv_b2@t.glv',1,0,1,?)`)
    .run(bcrypt.hashSync("x", 10), B.org).lastInsertRowid;
  const tokenOtro = { token: jwt.sign({ id: otro, username: "inv_b2", role: "SUPER_ADMIN" },
                                      process.env.JWT_SECRET, { expiresIn: "1h" }) };
  const emitida = await api(tokenOtro, "POST", `/procurement/orders/${orden.body.id}/issue`);
  assert.equal(emitida.status, 200);

  const linea = db.prepare(
    "SELECT id FROM purchase_order_items WHERE purchase_order_id = ?").get(orden.body.id).id;
  const recibo = await api(B, "POST", `/procurement/orders/${orden.body.id}/receipts`, {
    warehouse_id: A.bodega,
    items: [{ purchase_order_item_id: linea, quantity: 10 }] });
  assert.equal(recibo.status, 404,
    "recibir en la bodega de otra empresa le metería mercancía que nunca compró");
});

test("la orden de compra de la otra empresa no se ve ni se emite", async () => {
  const propia = await api(A, "POST", "/procurement/orders", {
    supplier_name: "Proveedor de A", currency: "USD",
    items: [{ description: "Estibas", quantity: 2, unit: "UN", unit_cost: 100 }] });
  assert.equal(propia.status, 201);

  const lista = await api(B, "GET", "/procurement/orders");
  assert.ok(!lista.body.some(o => o.id === propia.body.id),
    "B no ve la orden de compra de A: trae proveedor, precios y cantidades");

  const emitir = await api(B, "POST", `/procurement/orders/${propia.body.id}/issue`);
  assert.equal(emitir.status, 404);
});

test("la solicitud que respalda una orden tiene que ser de la misma empresa", async () => {
  const sol = await api(A, "POST", "/procurement/requests", {
    title: "Solicitud de A", items: [{ description: "Sacos", quantity: 1, unit: "UN" }] });
  assert.equal(sol.status, 201);
  db.prepare("UPDATE purchase_requests SET status='approved' WHERE id=?").run(sol.body.id);

  const res = await api(B, "POST", "/procurement/orders", {
    request_id: sol.body.id, supplier_name: "Proveedor de B", currency: "USD",
    items: [{ description: "Sacos", quantity: 1, unit: "UN", unit_cost: 1 }] });
  assert.equal(res.status, 409,
    "una empresa no emite su orden amparada en la solicitud aprobada de otra");
});

// ─── 5 · EL TABLERO EJECUTIVO ───────────────────────────────────────────────

test("el KPI del valor del inventario no suma las empresas del grupo", async () => {
  const deB = await api(B, "GET", "/reports/executive");
  assert.equal(deB.status, 200);
  const bodegas = deB.body.inventory_by_warehouse;
  // Las dos mitades. Sin la primera, un tablero vacío —o un nombre de campo
  // que yo escribiera mal— haría pasar esta prueba sin comprobar nada: es el
  // defecto que ya cometí hoy dos veces, afirmar sobre una lista que nunca
  // tuvo lo que debía tener.
  assert.ok(Array.isArray(bodegas) && bodegas.some(w => w.code === "BOD-B"),
    "el tablero de B tiene que traer SU bodega");
  assert.ok(!bodegas.some(w => w.code === "BOD-A"),
    "el valor por bodega de A no puede salir en el tablero de B");
});

// ─── 6 · EL USUARIO MAL CONFIGURADO NO VE TODO ──────────────────────────────

test("un usuario sin empresa no ve el inventario entero: no ve nada", async () => {
  // Es la diferencia entre fallar cerrado y fallar abierto, y la razón por la
  // que este archivo no usa la traducción a `1=1` que usan otras rutas: en una
  // ruta no hay llamada interna sin usuario, hay un usuario mal configurado.
  // GOS-168 · `organization_id` va EXPLÍCITA en nulo, no omitida.
  //
  // Esta siembra crea un usuario SIN empresa a propósito: es el caso que la
  // prueba mide. La detectora de arneses prohíbe sembrar una tabla acotada sin su
  // empresa, y lo que pide es que la siembra PIENSE en la columna —escribirla en
  // nulo es justamente eso—. Omitirla y declararla en nulo producen la misma
  // fila; la diferencia es que una lo dice y la otra parece un olvido.
  const huerfano = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed,organization_id)
    VALUES ('inv_sin_org',?,'SUPER_ADMIN','Sin empresa','inv_sin@t.glv',1,0,1,NULL)`)
    .run(bcrypt.hashSync("x", 10)).lastInsertRowid;
  const quien = { token: jwt.sign({ id: huerfano, username: "inv_sin_org", role: "SUPER_ADMIN" },
                                  process.env.JWT_SECRET, { expiresIn: "1h" }) };
  const res = await api(quien, "GET", "/procurement/warehouses");
  assert.equal(res.status, 403);
  assert.equal(res.body.code, "USUARIO_SIN_ORGANIZACION");
});

});
