"use strict";
// ─── GOS-426 · LAS FACTURAS DE PROVEEDOR Y SUS EVENTOS TRIBUTARIOS ──────────
//
// Quinta de las 38 tablas que estaban sostenidas sólo por la detectora
// estática. Es el módulo de la respuesta del dueño sobre el programa contable:
// «para las compras a crédito, el ERP sólo almacenará los estados de los
// eventos tributarios que se gestionen de forma manual en la plataforma externa
// para asegurar la deducibilidad de impuestos».
//
// Lo que una fuga entregaría: a quién le compra la otra empresa, cuánto, con
// qué impuestos, y el acuse de recibo con el que sustenta la deducción.
//
// EL CAMINO QUE MÁS SE APRIETA es la lectura de eventos tributarios POR
// IDENTIFICADOR DE FACTURA. Esa ruta recibe cualquier número, así que es el
// sitio natural donde una lista bien acotada se vuelve inútil: el detalle se
// escribe después y se apoya en que «ya se filtró arriba», y esa guarda vecina
// se borra en un refactor sin que nada avise.
//
// LO QUE EL ESQUEMA ME CORRIGIÓ ANTES DE ESCRIBIR, ejerciendo la siembra en un
// guion suelto: escribí de memoria `ORDEN`, `DIRECTA` y `REGISTRADA`, y los
// tres están fuera de las listas que la tabla permite —`COMPRA`/`SERVICIO`,
// `REVISION_CONTABILIDAD`/`CAJA_MENOR`, y los cinco estados reales—. Una
// siembra que la base rechaza hace que la prueba no mida nada; una que entra
// con valores que el sistema no produciría mide un estado que no existe.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-proveedores";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("PRB", "Otra del grupo");

// Valores que no se parecen a nada más del sistema.
const PROVEEDOR_A = "Proveedor Reservado de A";
const FACTURA_A = "FP-SOLO-DE-A-0001";
const EVENTO_A = "EVENTO-SOLO-DE-A-777";
const TOTAL_A = 1_190_000;

let server, base, DE_A, DE_B, ID_PROVEEDOR_A, ID_FACTURA_A;

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("pr_de_a", "SUPER_ADMIN");
  DE_B = H.seed("pr_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "suppliers");
  }

  ID_PROVEEDOR_A = db.prepare(
    "INSERT INTO suppliers (supplier_code, legal_name, organization_id) VALUES ('PROV-SOLO-A',?,?)")
    .run(PROVEEDOR_A, orgDe(DE_A)).lastInsertRowid;

  // Los valores salen de los CHECK de la tabla, no de la memoria. Ver la nota
  // de arriba.
  ID_FACTURA_A = db.prepare(`INSERT INTO supplier_invoices
    (supplier_id, supplier_number, issue_date, currency, subtotal_minor, taxes_minor,
     deductions_minor, total_minor, order_kind, order_id, route, state,
     organization_id, created_by, created_at)
    VALUES (?,?,'2026-11-10','COP',1000000,190000,0,?,'COMPRA',1,
            'REVISION_CONTABILIDAD','RECIBIDA',?,?,datetime('now'))`)
    .run(ID_PROVEEDOR_A, FACTURA_A, TOTAL_A, orgDe(DE_A), DE_A.id).lastInsertRowid;

  db.prepare(`INSERT INTO si_tax_events
    (invoice_id, event_type, external_ref, event_date, registered_by, organization_id, created_at)
    VALUES (?,'ACUSE_RECIBO',?,'2026-11-11',?,?,datetime('now'))`)
    .run(ID_FACTURA_A, EVENTO_A, DE_A.id, orgDe(DE_A));
});
after(() => server && server.close());

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("las facturas de un proveedor de una empresa no las ve la otra", async () => {
  const propia = await call(`/suppliers/${ID_PROVEEDOR_A}/invoices`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(FACTURA_A),
    "la empresa A no ve su PROPIA factura: la prueba no está midiendo lo que cree");

  const ajena = await call(`/suppliers/${ID_PROVEEDOR_A}/invoices`, DE_B);
  const texto = JSON.stringify(ajena.body);
  assert.ok(ajena.status === 403 || ajena.status === 404 || !texto.includes(FACTURA_A),
    `la empresa B recibió ${ajena.status} con las facturas del proveedor de la A: ` +
    `a quién le compra y por cuánto — ${texto.slice(0, 200)}`);
  assert.ok(!texto.includes(String(TOTAL_A)),
    "la empresa B ve el importe de una compra de la A");
});

test("y los eventos tributarios por identificador de factura tampoco", async () => {
  // El camino del detalle: recibe CUALQUIER identificador de factura.
  const propios = await call(`/suppliers/invoices/${ID_FACTURA_A}/eventos-tributarios`, DE_A);
  assert.equal(propios.status, 200, JSON.stringify(propios.body));
  assert.ok(JSON.stringify(propios.body).includes(EVENTO_A),
    "la empresa A no ve su propio evento tributario: la prueba no mide nada");

  const ajenos = await call(`/suppliers/invoices/${ID_FACTURA_A}/eventos-tributarios`, DE_B);
  const texto = JSON.stringify(ajenos.body);
  assert.ok(!texto.includes(EVENTO_A),
    `la empresa B ve el acuse con el que la A sustenta su deducción de impuestos ` +
    `(estado ${ajenos.status}): ${texto.slice(0, 200)}`);
});

test("y el proveedor de una empresa no aparece en la lista de la otra", async () => {
  // El proveedor en sí también es información: a quién le compra el grupo y
  // bajo qué razón social.
  const propia = await call("/suppliers", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(PROVEEDOR_A),
    "la empresa A no ve su propio proveedor: la prueba no mide nada");

  const ajena = await call("/suppliers", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!JSON.stringify(ajena.body).includes(PROVEEDOR_A),
    "la empresa B ve los proveedores de la A");
});
