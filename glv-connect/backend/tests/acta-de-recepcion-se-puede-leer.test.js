"use strict";
// GOS-308 · El acta de recepción se podía crear y no se podía leer.
//
// DE DÓNDE SALIÓ
//
// GOS-307 barrió las 83 tablas con columna de empresa y dejó esto anotado:
// `goods_receipts` NO TIENE RUTA DE LECTURA. Se revisaron los once `router.get`
// de compras y ninguno la devuelve. La única vez que esa fila se ve es en la
// respuesta 201 del POST que la creó —y eso dura lo que dura la pantalla—.
//
// LO QUE PESA
//
// El acta de recepción es el documento que dice QUÉ LLEGÓ DE VERDAD contra lo
// que se pidió, en qué bodega, quién lo recibió, cuándo, y con qué remisión del
// proveedor. Es el papel con el que se reclama un faltante y con el que se
// defiende una diferencia de inventario.
//
// El movimiento que genera sí se ve en el kardex. Pero desde el kardex no se
// puede volver al acta: el movimiento guarda `reference_type='goods_receipt'` y
// el id, y no había a quién preguntarle por ese id. O sea que el rastro
// existía y estaba cortado en el último tramo.
//
// Y una recepción PARCIAL es el caso normal, no el raro: una orden se recibe en
// varias actas. Sin lista no hay forma de saber cuántas van ni cuál trajo qué.
//
// LO QUE ESTA PRUEBA DEFIENDE, Y POR QUÉ CADA COSA
//
// 1 · Que la lista exista y que cada empresa vea SOLO la suya. Esta tabla tiene
//     columna de empresa, así que el filtro va escrito en la consulta.
// 2 · Que el detalle traiga los RENGLONES con su lote: dos líneas de un mismo
//     acta pueden venir en lotes distintos, y un acta sin renglones no sirve
//     para reclamar nada.
// 3 · Que acotar NO SEA APAGAR: devolver la lista vacía siempre pasaría el
//     punto 1 sin defender nada.
// 4 · Que el acta diga de qué ORDEN es, por su código y no por su número
//     interno: un acta que no nombra su orden no se puede cruzar con nada.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-acta-recepcion";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/procurement");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'ACT'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('ACT', 'Actas del Caribe', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'procurement')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("acta_de_a", ORG_A);
const DE_B = usuario("acta_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/procurement", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    headers: { Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// El acta se siembra directo. Crearla por HTTP exigiría proveedor, orden
// emitida, aprobaciones, bodega y artículo —y lo que se mide acá es la LECTURA,
// no el camino de escritura, que ya tiene sus propias pruebas.
function actaDe(org, quien, { ordenCode }) {
  // El proveedor va POR NOMBRE en la orden: `purchase_orders.supplier_name` es
  // obligatoria y la tabla `suppliers` no tiene columna `name` —lo escribí de
  // memoria y falló con error de SQL, que es la forma ruidosa—.
  ++seq;
  const orden = db.prepare(`INSERT INTO purchase_orders
    (code, supplier_name, status, created_by, organization_id)
    VALUES (?,?,?,?,?)`)
    .run(ordenCode, `Prov ${seq}`, "partially_received", quien.id, org).lastInsertRowid;
  const linea = db.prepare(`INSERT INTO purchase_order_items
    (purchase_order_id, description, quantity, unit, unit_cost, received_quantity)
    VALUES (?,?,?,?,?,?)`)
    .run(orden, "Sacos de maíz", 100, "sc", 50, 40).lastInsertRowid;
  const bodega = db.prepare(`INSERT INTO warehouses (code, name, organization_id)
    VALUES (?, ?, ?)`).run(`BOD-${seq}`, `Bodega ${seq}`, org).lastInsertRowid;
  const acta = db.prepare(`INSERT INTO goods_receipts
    (code, purchase_order_id, warehouse_id, received_by, received_at,
     document_ref, notes, organization_id)
    VALUES (?,?,?,?,datetime('now'),?,?,?)`)
    .run(`GR-${seq}`, orden, bodega, quien.id, `REM-${seq}`,
         "Llegó con un saco roto", org).lastInsertRowid;
  db.prepare(`INSERT INTO goods_receipt_items
    (receipt_id, purchase_order_item_id, quantity, lot_code, expiry_date)
    VALUES (?,?,?,?,?)`).run(acta, linea, 40, `LOTE-${seq}`, "2027-01-31");
  return { acta, orden, ordenCode, bodega };
}

test("el acta de una empresa no sale en la lista de la otra", async () => {
  const mia = actaDe(ORG_A, DE_A, { ordenCode: "PO-AISLA-1" });

  const propia = await call("/procurement/receipts", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const filas = propia.body.receipts;
  assert.ok(Array.isArray(filas) && filas.some(r => r.id === mia.acta),
    "la dueña no ve su propia acta, así que esto no estaría midiendo el cruce: " +
    JSON.stringify(propia.body).slice(0, 220));

  const ajena = await call("/procurement/receipts", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.receipts.some(r => r.id === mia.acta),
    "el acta de recepción de una empresa apareció en la lista de otra: dice qué " +
    "le llegó, de qué proveedor, a qué bodega y quién lo recibió");
});

test("acotar no es apagar: la empresa B ve sus propias actas", async () => {
  // La forma más fácil de pasar la prueba de arriba es devolver la lista vacía
  // siempre. Esto la vuelve una medición.
  const suya = actaDe(ORG_B, DE_B, { ordenCode: "PO-DE-B-1" });
  const r = await call("/procurement/receipts", DE_B);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.receipts.some(x => x.id === suya.acta),
    "la empresa B perdió su propia acta: el filtro acota, no apaga");
});

test("el acta dice de qué orden es, por su código", async () => {
  // Un acta que solo trae el número interno de la orden no se puede cruzar con
  // nada: el código es lo que aparece en el papel del proveedor.
  const mia = actaDe(ORG_A, DE_A, { ordenCode: "PO-CODIGO-1" });
  const r = await call("/procurement/receipts", DE_A);
  const fila = r.body.receipts.find(x => x.id === mia.acta);
  assert.ok(fila, "no salió el acta recién creada");
  assert.equal(fila.order_code, "PO-CODIGO-1");
  assert.ok(fila.warehouse_name, "el acta no dice en qué bodega se recibió");
  assert.ok(fila.received_name, "el acta no dice quién recibió");
});

test("el detalle del acta trae los renglones con su lote", async () => {
  const mia = actaDe(ORG_A, DE_A, { ordenCode: "PO-DETALLE-1" });

  const r = await call(`/procurement/receipts/${mia.acta}`, DE_A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.id, mia.acta);
  assert.ok(Array.isArray(r.body.items) && r.body.items.length === 1,
    "un acta sin renglones no sirve para reclamar nada: " +
    JSON.stringify(r.body).slice(0, 220));
  const l = r.body.items[0];
  assert.equal(Number(l.quantity), 40);
  assert.ok(l.lot_code, "el renglón no dice en qué lote entró");
  assert.ok(l.description, "el renglón no dice qué se recibió");
  // La remisión del proveedor es el papel con el que se reclama un faltante, y
  // se afirma contra lo SEMBRADO —no contra lo que la respuesta diga—: comparar
  // un campo consigo mismo pasa siempre, y ya me pasó en esta sesión.
  const sembrado = db.prepare("SELECT document_ref FROM goods_receipts WHERE id = ?")
    .get(mia.acta).document_ref;
  assert.equal(r.body.document_ref, sembrado);
  assert.ok(sembrado, "la siembra no puso remisión, así que esto no mide nada");
});

test("la empresa B no puede abrir el acta de A por su número", async () => {
  const mia = actaDe(ORG_A, DE_A, { ordenCode: "PO-AJENA-1" });
  const r = await call(`/procurement/receipts/${mia.acta}`, DE_B);
  // 404 y no 403: un 403 confirmaría que ese número existe.
  assert.equal(r.status, 404, JSON.stringify(r.body));
});

// ─── Y que la respuesta LLEGUE A LA PANTALLA ────────────────────────────────
//
// Dos veces en esta sesión una ruta correcta y una pantalla correcta no se
// entendieron porque el nombre del campo no coincidía, y la pantalla quedó en
// blanco o sin botón. Tres pruebas que miran cada punta por separado pasan
// igual. Esta exige que los nombres sean LOS MISMOS en las dos.
test("los campos del acta se leen con el mismo nombre en la pantalla", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..",
    "frontend", "src", "components", "RecibirMercancia.jsx"), "utf8");

  // Primero la premisa: que la pantalla de verdad llame estas rutas. Sin esto,
  // lo de abajo pasaría leyendo un archivo que no tiene nada que ver.
  assert.match(pantalla, /\/procurement\/receipts\?/,
    "la pantalla no pide la lista de actas");
  assert.match(pantalla, /\/procurement\/receipts\/\$\{id\}/,
    "la pantalla no pide el detalle del acta");

  // Los campos se derivan de la RESPUESTA REAL, no de una lista escrita a mano:
  // una copia a mano se desfasa y entonces mide lo vieja que está la copia.
  const fuente = fs.readFileSync(path.join(__dirname, "..", "routes",
    "procurement.js"), "utf8");
  const bloque = fuente.slice(fuente.indexOf("GOS-308 · Las actas"),
                              fuente.indexOf('router.get("/warehouses"'));
  const alias = [...new Set([...bloque.matchAll(/AS ([a-z_]+)/g)].map(m => m[1]))];
  assert.ok(alias.length >= 5,
    `se esperaban los alias de la consulta, salieron ${alias.length}: ${alias}`);
  for (const campo of alias) {
    assert.ok(pantalla.includes(`.${campo}`),
      `la consulta devuelve «${campo}» y ninguna pantalla lo lee: o el campo ` +
      `sobra en la respuesta, o la pantalla está mostrando un hueco`);
  }
});
