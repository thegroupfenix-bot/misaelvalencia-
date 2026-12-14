"use strict";
// ─── GOS-433 · LA FACTURA COMERCIAL Y LA SEDE, VISTAS DESDE LA OTRA EMPRESA ─
//
// POR QUÉ ESTAS DOS TABLAS
//
// `commercial_documents` es la proforma y la factura comercial de exportación:
// el documento con el que el cliente del exterior paga y con el que la carga
// pasa la aduana de destino. Lleva el valor del embarque. `legal_entities` es
// la SEDE que la emite, y la sede ES la empresa: emitir con la sede de Miami es
// actuar como Miami.
//
// Las dos figuraban sostenidas sólo por la detectora estática en el contador de
// cobertura. Las dos lecturas son lista + DETALLE POR IDENTIFICADOR.
//
// LO QUE ESTA PRUEBA NO HACE: no lee el código ni cuenta filtros. Siembra en la
// empresa A, pregunta como la empresa B y mira lo que vuelve.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-comercial";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("CMD", "Otra del grupo");

// Valores distintivos: si alguno aparece del otro lado no hay duda de dónde
// salió. Un «1» o un «100» podrían ser coincidencia.
const NUMERO = "PRO-SOLO-A-0001";
const SEDE = "Sede que solo la A usa S.A.S.";
const NIT_SEDE = "900555111";
const TOTAL = 847300000;

let server, base, DE_A, DE_B, SEDE_A, DOC_A, CLIENTE;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("cmd_de_a", "SUPER_ADMIN");
  DE_B = H.seed("cmd_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "finance");
  }

  // El maestro de clientes NO lleva empresa: comprobado contra el esquema. Un
  // solo cliente, de las dos.
  CLIENTE = db.prepare("INSERT INTO clients (name) VALUES (?)")
    .run("Importador que le compra a las dos").lastInsertRowid;

  // Las columnas salen del ESQUEMA, no de la memoria.
  SEDE_A = db.prepare(`INSERT INTO legal_entities
    (legal_name, country_code, tax_id, address, created_by, organization_id, active)
    VALUES (?,'CO',?,'Calle de la A',?,?,1)`)
    .run(SEDE, NIT_SEDE, DE_A.id, orgDe(DE_A)).lastInsertRowid;

  DOC_A = db.prepare(`INSERT INTO commercial_documents
    (document_number, document_type, legal_entity_id, client_id, currency_code,
     issue_date, subtotal_minor, total_minor, created_by, organization_id)
    VALUES (?,'PROFORMA',?,?,'USD','2031-06-01',?,?,?,?)`)
    .run(NUMERO, SEDE_A, CLIENTE, TOTAL, TOTAL, DE_A.id, orgDe(DE_A)).lastInsertRowid;
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id).organization_id;
}

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("la factura comercial de una empresa no aparece en la lista de la otra", async () => {
  const propia = await call("/finance/commercial-documents", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const vistoPorA = JSON.stringify(propia.body);
  assert.ok(vistoPorA.includes(NUMERO),
    `la empresa A no ve su PROPIA proforma: la prueba no mide lo que cree. ${vistoPorA.slice(0, 250)}`);

  const ajena = await call("/finance/commercial-documents", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const vistoPorB = JSON.stringify(ajena.body);
  assert.ok(!vistoPorB.includes(NUMERO),
    "la empresa B ve la proforma de la A");
  assert.ok(!vistoPorB.includes(String(TOTAL)),
    "el valor del embarque de la A llegó a la B");
});

test("la proforma ajena no se puede abrir por su identificador", async () => {
  const propia = await call(`/finance/commercial-documents/${DOC_A}`, DE_A);
  assert.equal(propia.status, 200,
    `la empresa A no puede abrir su propia proforma: ${JSON.stringify(propia.body).slice(0, 250)}`);
  assert.ok(JSON.stringify(propia.body).includes(NUMERO),
    "el detalle propio no trae el número: la prueba no mide lo que cree");

  const ajena = await call(`/finance/commercial-documents/${DOC_A}`, DE_B);
  const suyo = JSON.stringify(ajena.body || {});
  assert.ok(!suyo.includes(NUMERO),
    `la empresa B abrió la proforma de la A: ${suyo.slice(0, 250)}`);
  assert.ok(!suyo.includes(String(TOTAL)),
    "el valor del embarque de la A se filtró en el cuerpo del rechazo");
});

// LA SEDE ES LA EMPRESA. Si la B pudiera elegir la sede de la A al emitir,
// estaría facturando como la A — con su razón social y su NIT en el documento
// que la aduana de destino va a leer.
test("la sede de una empresa no se le ofrece a la otra", async () => {
  const propia = await call("/finance/legal-entities", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(SEDE),
    "la empresa A no ve su PROPIA sede: la prueba no mide lo que cree");

  const ajena = await call("/finance/legal-entities", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const vistoPorB = JSON.stringify(ajena.body);
  assert.ok(!vistoPorB.includes(SEDE),
    "la empresa B puede elegir la sede de la A para emitir: facturaría como la A");
  assert.ok(!vistoPorB.includes(NIT_SEDE),
    "el NIT de la sede de la A llegó a la B");
});

// NO HAY `GET /legal-entities/:id`: lo comprobé contra el enrutador antes de
// escribir esta prueba. Una afirmación contra una ruta inexistente daría 404
// para las dos empresas y pasaría EN VACÍO, que es peor que no tenerla.
//
// Lo que sí existe por identificador es MODIFICAR, y pesa más que leer: cambiar
// la autorización de facturación o la dirección de la sede de otra empresa
// altera lo que va impreso en un documento que lee una aduana.
test("la empresa B no puede modificar la sede de la A", async () => {
  const antes = db.prepare("SELECT address FROM legal_entities WHERE id = ?")
    .get(SEDE_A).address;

  const res = await fetch(`${base}/finance/legal-entities/${SEDE_A}`, {
    method: "PATCH", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${DE_B.token}` },
    body: JSON.stringify({ address: "Dirección puesta por la otra empresa" }),
  });
  assert.equal(res.status, 404,
    "la empresa B modificó —o pudo intentar modificar— la sede de la A");

  const despues = db.prepare("SELECT address FROM legal_entities WHERE id = ?")
    .get(SEDE_A).address;
  assert.equal(despues, antes,
    "la dirección de la sede de la A cambió: el rechazo no impidió la escritura");

  // Contrapeso: la A sí puede modificar la suya. Sin esto, un filtro que
  // negara todo pasaría la mitad de arriba y nadie podría editar nada.
  const propia = await fetch(`${base}/finance/legal-entities/${SEDE_A}`, {
    method: "PATCH", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${DE_A.token}` },
    body: JSON.stringify({ address: "Dirección corregida por su dueña" }),
  });
  assert.equal(propia.status, 200,
    `la empresa A no puede modificar su propia sede: ${(await propia.text()).slice(0, 250)}`);
});
