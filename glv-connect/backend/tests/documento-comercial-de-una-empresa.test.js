"use strict";
// ─── GOS-109 · LA FACTURA COMERCIAL NO CRUZA DE UNA EMPRESA A OTRA ──────────
//
// La segunda fuga que midió el auditor de seguridad, y la más grave de las dos
// porque tenía ESCRITURA: la otra empresa del grupo LEÍA la proforma y la
// factura comercial, las EMITÍA y las ANULABA. 200 en las tres.
//
// POR QUÉ EL EJE DE PERMISOS NO LO DETENÍA
//
// `financeManager` —que decide si alguien ve los documentos DE LOS DEMÁS—
// devolvía verdadero, y con razón: el auditor era gerente financiero DE SU
// empresa. Ese eje responde «sobre cuáles de estos datos», no «sobre qué
// datos». Son dos ejes y hacían falta los dos.
//
// Y DOS COLUMNAS CON HISTORIAS DISTINTAS
//
//   `commercial_documents`  no tenía la columna, así que era invisible para
//                           las tres detectoras de alcance, igual que el
//                           inventario de GOS-108.
//
//   `legal_entities`        TENÍA la columna desde GOS-95 y nadie la leía. Esa
//                           es la peor de las tres situaciones, porque parece
//                           acotada: el desplegable de sedes mostraba las tres
//                           a todo el mundo, así que una empresa podía emitir
//                           su proforma con la razón social y el NIT de otra.
//                           Mismo patrón que la solicitud de autorización de
//                           GOS-83.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-doc-comercial-empresa";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ORG = (code) => db.prepare("SELECT id FROM organizations WHERE code = ?").get(code).id;
const SEDE = (code) => db.prepare(`SELECT e.id FROM legal_entities e
  JOIN organizations o ON o.id = e.organization_id WHERE o.code = ?`).get(code).id;

// Dos empresas del grupo, con un gerente financiero cada una. Los dos son
// SUPER_ADMIN de LA SUYA, que es justo la situación que el auditor usó: el
// permiso lo tenía, lo que faltaba era la frontera.
const CO = H.seed("dc_co", "SUPER_ADMIN");
const US = H.seed("dc_us", "SUPER_ADMIN", { orgId: ORG("GLVUS") });

const LINEA = { description: "Carne bovina deshuesada", quantity: "20", unit: "TM",
                unit_price_minor: 480000 };

const cliente = () => {
  const c = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get();
  return c ? c.id
    : db.prepare("INSERT INTO clients (type, name, created_by) VALUES ('buyer','Comprador SA',?)")
        .run(CO.id).lastInsertRowid;
};

const emitirBorrador = (quien, pais) => call("POST", "/finance/commercial-documents",
  { token: quien.token, body: {
    document_type: "COMMERCIAL_INVOICE", legal_entity_id: SEDE(pais),
    client_id: cliente(), currency_code: "USD", language: "es",
    issue_date: "2026-12-09", lines: [LINEA] } });

describe("El documento comercial es de una empresa", () => {

// ─── 1 · LEER ───────────────────────────────────────────────────────────────

test("la otra empresa NO ve el documento en la lista", async () => {
  const mio = await emitirBorrador(CO, "GLV");
  assert.equal(mio.status, 201, JSON.stringify(mio.body));
  assert.equal(mio.body.organization_id, ORG("GLV"));

  const lista = await call("GET", "/finance/commercial-documents", { token: US.token });
  assert.equal(lista.status, 200);
  assert.ok(!lista.body.some(d => d.id === mio.body.id),
    "la factura de Colombia trae cliente, cantidades y precios: no se ve desde Miami");
});

test("la otra empresa NO lo lee por su id", async () => {
  const mio = await emitirBorrador(CO, "GLV");
  const res = await call("GET", `/finance/commercial-documents/${mio.body.id}`,
    { token: US.token });
  assert.equal(res.status, 404,
    "404 y no 403: un 403 confirma que el documento existe");
});

test("cada empresa SÍ ve los suyos: no se cerró de más", async () => {
  // Mejorar no es dañar lo que funciona. Sin esta mitad, un filtro mal armado
  // que devolviera nada a todo el mundo pasaría las dos pruebas de arriba.
  const mio = await emitirBorrador(US, "GLVUS");
  assert.equal(mio.status, 201, JSON.stringify(mio.body));
  const lista = await call("GET", "/finance/commercial-documents", { token: US.token });
  assert.ok(lista.body.some(d => d.id === mio.body.id));
  const uno = await call("GET", `/finance/commercial-documents/${mio.body.id}`,
    { token: US.token });
  assert.equal(uno.status, 200);
});

// ─── 2 · EMITIR Y ANULAR, QUE ES LO QUE TENÍA ESCRITURA ─────────────────────

test("la otra empresa NO emite el borrador ajeno", async () => {
  const mio = await emitirBorrador(CO, "GLV");
  const res = await call("POST", `/finance/commercial-documents/${mio.body.id}/issue`,
    { token: US.token });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /no encontrado/);

  const sigue = db.prepare("SELECT lifecycle_status FROM commercial_documents WHERE id=?")
    .get(mio.body.id);
  assert.equal(sigue.lifecycle_status, "DRAFT",
    "el documento de Colombia sigue en borrador: nadie de otra empresa lo emitió");
});

test("la otra empresa NO anula el documento ajeno", async () => {
  const mio = await emitirBorrador(CO, "GLV");
  const res = await call("POST", `/finance/commercial-documents/${mio.body.id}/cancel`,
    { token: US.token, body: { reason: "anular la factura de la otra empresa" } });
  assert.equal(res.status, 404);
  const sigue = db.prepare("SELECT lifecycle_status, cancel_reason FROM commercial_documents WHERE id=?")
    .get(mio.body.id);
  assert.equal(sigue.lifecycle_status, "DRAFT");
  assert.equal(sigue.cancel_reason, null);
});

test("emitir y anular lo propio sigue funcionando", async () => {
  const mio = await emitirBorrador(CO, "GLV");
  const emitido = await call("POST", `/finance/commercial-documents/${mio.body.id}/issue`,
    { token: CO.token });
  assert.equal(emitido.status, 200, JSON.stringify(emitido.body));
  assert.equal(emitido.body.lifecycle_status, "ISSUED");

  const anulado = await call("POST", `/finance/commercial-documents/${mio.body.id}/cancel`,
    { token: CO.token, body: { reason: "error en la cantidad embarcada" } });
  assert.equal(anulado.status, 200);
  assert.equal(anulado.body.lifecycle_status, "CANCELLED");
});

// ─── 3 · LA SEDE: LA COLUMNA QUE EXISTÍA Y NADIE LEÍA ───────────────────────

test("el desplegable de sedes muestra SOLO la de su empresa", async () => {
  const deCO = await call("GET", "/finance/legal-entities", { token: CO.token });
  assert.equal(deCO.status, 200);
  assert.ok(deCO.body.length > 0, "Colombia tiene su sede sembrada");
  assert.ok(deCO.body.every(e => e.id === SEDE("GLV")),
    `la lista de sedes de Colombia solo puede traer la suya: ${JSON.stringify(deCO.body)}`);
});

test("no se emite un documento con la sede de otra empresa", async () => {
  // Es el daño concreto: la proforma saldría con la razón social y el NIT de
  // otra empresa del grupo, y es el documento con el que un cliente paga.
  const res = await call("POST", "/finance/commercial-documents", { token: CO.token, body: {
    document_type: "PROFORMA", legal_entity_id: SEDE("GLVUS"), client_id: cliente(),
    currency_code: "USD", language: "en", issue_date: "2026-12-09", lines: [LINEA] } });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /[Ee]ntidad legal/);
});

// ─── 4 · EL USUARIO MAL CONFIGURADO ────────────────────────────────────────

test("un usuario sin empresa no ve la facturación entera: no ve nada", async () => {
  const sinOrg = H.seed("dc_sin_org", "SUPER_ADMIN", { orgId: null });
  const res = await call("GET", "/finance/commercial-documents", { token: sinOrg.token });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, "USUARIO_SIN_ORGANIZACION");
});

});
