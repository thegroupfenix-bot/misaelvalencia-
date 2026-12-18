"use strict";
// GOS-204 · El tablero ejecutivo sumaba las compras de las otras empresas.
//
// EL DEFECTO, Y ES DISTINTO A LOS TRES CICLOS ANTERIORES
//
// `purchase_orders` y `purchase_requests` son las dos últimas con peso de dinero
// de la lista de 31 que midió GOS-200. Y acá sí hay defecto: el tablero
// ejecutivo calcula su filtro de empresa —lo usa para el inventario— y TRES de
// sus cifras lo ignoran:
//
//   pendingRequests  COUNT(*) FROM purchase_requests WHERE status IN (…)
//   pendingOrders    COUNT(*) FROM purchase_orders   WHERE status IN (…)
//   overdueOrders    la LISTA de órdenes vencidas, con NOMBRE DE PROVEEDOR
//
// Las dos primeras son cifras equivocadas presentadas como las de esa empresa,
// que es peor que un número faltante: sobre ellas se decide. La tercera es una
// fuga de datos: el tablero de una empresa del grupo mostraba el código de la
// orden, el proveedor y la fecha de las órdenes vencidas de las otras dos.
//
// LO QUE NO SE TOCA, Y POR QUÉ
//
// La cifra de alertas operativas (`operational_alerts`) cuelga de `tasks`, que
// NO tiene columna de empresa: que un supervisor vea las tareas de las tres es
// el comportamiento por omisión declarado mientras el dueño contesta la
// pregunta 15. Acotarla acá decidiría esa pregunta por él, en una cifra de un
// tablero, sin decirlo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-tablero-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/reports");
// `operational_alerts` la CREA el enrutador de gobernanza al cargarse, y el
// tablero ejecutivo la consulta. Sin esta línea el informe revienta con un 500
// que no tiene nada que ver con el alcance: es el mismo tropiezo que ya me
// costó una falsa alarma en esta sesión —creer que una tabla no existía cuando
// lo que faltaba era cargar el enrutador que la crea—.
require("../routes/governance");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'RPTB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('RPTB', 'Comercializadora del Norte', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'management')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("rpt_de_a", ORG_A);
const DE_B = usuario("rpt_de_b", ORG_B);

// Una orden de compra VENCIDA y una solicitud pendiente, de la empresa que se
// diga. Por SQL a propósito: lo que se mide es el tablero, no el alta.
function comprasDe(org, marca) {
  // `title` es NOT NULL: lo leí de `PRAGMA table_info` después de que el
  // INSERT reventara. Es el quinto nombre o requisito de columna que escribo de
  // memoria hoy y la base me corrige; las cinco veces el esquema tenía razón.
  const req = db.prepare(`INSERT INTO purchase_requests
      (code, title, requested_by, status, organization_id)
    VALUES (?,?,?, 'submitted', ?)`)
    .run(`REQ-${marca}-${++seq}`, `Solicitud ${marca}`, DE_A.id, org)
    .lastInsertRowid;
  const ord = db.prepare(`INSERT INTO purchase_orders
      (code, request_id, supplier_name, status, expected_date, created_by,
       organization_id)
    VALUES (?,?,?, 'issued', '2026-01-15', ?, ?)`)
    .run(`OC-${marca}-${seq}`, req, `Proveedor de ${marca}`, DE_A.id, org)
    .lastInsertRowid;
  return { req, ord, proveedor: `Proveedor de ${marca}` };
}

// GOS-481 · LO QUE EL ENCABEZADO DE ESTE ARCHIVO AFIRMABA Y NADIE PROBABA.
//
// Arriba dice que el tablero «calcula su filtro de empresa —lo usa para el
// inventario—», y las tres pruebas de abajo afirman COMPRAS. El valor del
// inventario se calcula desde `inventory_movements` y no había nada que fijara
// su aislamiento: una bodega de otra empresa habría entrado al valor del
// inventario de esta sin que nada avisara.
//
// Es el mismo caso que ya me salió con la tabla de permisos: el comentario
// describe una defensa que la prueba de al lado no está midiendo.
//
// La entrada se siembra con su empresa en las TRES tablas —artículo, bodega y
// movimiento—: una fila sin empresa es invisible para cualquier consulta
// acotada, así que sembrarla mal haría pasar la prueba por la razón
// equivocada.
function inventarioDe(org, marca, cantidad, costo) {
  const item = db.prepare(`INSERT INTO inventory_items
      (sku, name, unit, standard_cost, currency, active, created_by, organization_id)
    VALUES (?,?, 'KG', ?, 'COP', 1, ?, ?)`)
    .run(`SKU-${marca}-${++seq}`, `Artículo ${marca}`, costo, DE_A.id, org)
    .lastInsertRowid;
  const bod = db.prepare(`INSERT INTO warehouses
      (code, name, active, currency, organization_id)
    VALUES (?,?, 1, 'COP', ?)`)
    .run(`BOD-${marca}-${seq}`, `Bodega ${marca}`, org).lastInsertRowid;
  db.prepare(`INSERT INTO inventory_movements
      (item_id, warehouse_id, movement_type, quantity, unit_cost, currency,
       created_by, organization_id)
    VALUES (?,?, 'receipt', ?, ?, 'COP', ?, ?)`)
    .run(item, bod, cantidad, costo, DE_A.id, org);
  return { item, bod };
}

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/reports", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function tablero(quien) {
  const res = await fetch(`${base}/reports/executive`, {
    headers: { Cookie: `glv_token=${quien.token}` } });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("las cifras de compras cuentan solo las de la empresa que pregunta", async () => {
  const antesA = await tablero(DE_A);
  assert.equal(antesA.status, 200, JSON.stringify(antesA.body));
  // LOS NOMBRES REALES, leídos de la respuesta: las cifras viven en `kpis` y se
  // llaman `pending_purchase_orders` y `pending_purchase_requests`. Mi primera
  // versión las buscaba en la raíz con dos nombres inventados y los dos daban
  // `undefined`: sin esta afirmación de tipo, las comparaciones de abajo
  // habrían sido `undefined === undefined`, verdes y sin medir nada. Es el
  // mismo defecto del `?? 0` del saldo del anticipo.
  const pedidosA = antesA.body.kpis.pending_purchase_orders;
  const solicitudesA = antesA.body.kpis.pending_purchase_requests;
  assert.equal(typeof pedidosA, "number",
    "hace falta leer la cifra con su nombre real, o esto no mide nada: " +
    JSON.stringify(Object.keys(antesA.body.kpis || {})));
  assert.equal(typeof solicitudesA, "number");

  // Dos compras de la empresa B. El tablero de A no puede moverse.
  comprasDe(ORG_B, "B");
  comprasDe(ORG_B, "B2");

  const despuesA = await tablero(DE_A);
  assert.equal(despuesA.body.kpis.pending_purchase_orders, pedidosA,
    "el tablero de A contó las órdenes de compra de B: es una cifra de otra " +
    "empresa presentada como la suya, y sobre ella se decide");
  assert.equal(despuesA.body.kpis.pending_purchase_requests, solicitudesA,
    "y lo mismo con las solicitudes de compra pendientes");

  // Y una compra PROPIA sí tiene que moverlo, o la comprobación de arriba
  // pasaría también con un tablero que siempre devuelve el mismo número.
  comprasDe(ORG_A, "A");
  const conPropia = await tablero(DE_A);
  assert.equal(conPropia.body.kpis.pending_purchase_orders, pedidosA + 1,
    "una orden PROPIA sí tiene que subir la cifra, o el tablero está " +
    "devolviendo un número fijo y lo de arriba no mide el alcance");
});

test("la lista de órdenes vencidas no trae el proveedor de otra empresa", async () => {
  const deB = comprasDe(ORG_B, "VENC-B");
  const deA = comprasDe(ORG_A, "VENC-A");

  const vistoPorA = await tablero(DE_A);
  assert.equal(vistoPorA.status, 200, JSON.stringify(vistoPorA.body));
  const vencidas = vistoPorA.body.overdue_orders ?? [];

  assert.ok(vencidas.some(o => o.id === deA.ord),
    "la orden vencida PROPIA tiene que estar, o lo de abajo no mide nada: " +
    JSON.stringify(vencidas.map(o => o.code)));
  assert.ok(!vencidas.some(o => o.id === deB.ord),
    "el tablero de A trajo una orden vencida de B, con su código, su fecha y " +
    "el NOMBRE DEL PROVEEDOR: " + JSON.stringify(vencidas));
  assert.ok(!vencidas.some(o => String(o.supplier_name || "").includes("VENC-B")),
    "y tampoco por el nombre del proveedor: " +
    JSON.stringify(vencidas.map(o => o.supplier_name)));
});

test("el tablero de B tampoco ve las compras de A", async () => {
  const deA = comprasDe(ORG_A, "SOLO-A");

  const vistoPorB = await tablero(DE_B);
  assert.equal(vistoPorB.status, 200, JSON.stringify(vistoPorB.body));
  const vencidas = vistoPorB.body.overdue_orders ?? [];
  assert.ok(!vencidas.some(o => o.id === deA.ord),
    "el aislamiento tiene que valer en las dos direcciones, no solo a favor " +
    "de la empresa fundadora: " + JSON.stringify(vencidas));
});

// ─── GOS-481 · EL VALOR DEL INVENTARIO ─────────────────────────────────────

test("el valor del inventario no suma la bodega de otra empresa", async () => {
  // Control positivo primero: sin esto, un inventario que saliera en cero por
  // cualquier otra razón haría pasar la comprobación de abajo sin medir nada.
  const antes = await tablero(DE_A);
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  const base = Number(antes.body.kpis?.inventory_value ?? 0);

  inventarioDe(ORG_A, "INV-A", 10, 1000);
  const conPropio = await tablero(DE_A);
  const propio = Number(conPropio.body.kpis?.inventory_value ?? 0);
  assert.ok(propio > base,
    `el control positivo falló: el inventario propio no subió el valor ` +
    `(antes ${base}, después ${propio})`);

  // Y ahora lo que importa: una bodega de la OTRA empresa, con mucho más
  // valor, no puede moverle el número a esta.
  inventarioDe(ORG_B, "INV-B", 10000, 50000);
  const conAjeno = await tablero(DE_A);
  assert.equal(Number(conAjeno.body.kpis?.inventory_value ?? 0), propio,
    "el valor del inventario de A cambió al meterle existencias a B: la " +
    "consulta de movimientos no está acotada por empresa");
});

test("y el inventario de B no trae el de A", async () => {
  const antes = Number((await tablero(DE_B)).body.kpis?.inventory_value ?? 0);
  inventarioDe(ORG_A, "SOLO-INV-A", 7000, 30000);
  const despues = Number((await tablero(DE_B)).body.kpis?.inventory_value ?? 0);
  assert.equal(despues, antes,
    "el aislamiento del inventario tiene que valer en las dos direcciones");
});
