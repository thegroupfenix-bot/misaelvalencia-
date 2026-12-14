"use strict";
// ─── GOS-431 · LA CUENTA BANCARIA DE UNA EMPRESA, VISTA DESDE LA OTRA ───────
//
// POR QUÉ ESTE GRUPO
//
// De las 38 tablas con columna de empresa que están sostenidas SÓLO por la
// detectora estática, las bancarias son las que más pesan de las sueltas: el
// número de la cuenta, el banco donde está, y el saldo de cierre del extracto.
// No es un dato comercial — es cuánta plata tiene la otra empresa del grupo y
// dónde la tiene.
//
// La prueba contable de GOS-421 cubrió cuentas, períodos, comprobantes y
// balance; NO cubrió estas dos tablas, porque la conciliación bancaria vive en
// su propio servicio y su propio enrutador.
//
// LO QUE ESTA PRUEBA NO HACE: no lee el código ni cuenta filtros. Siembra en la
// empresa A, pregunta como la empresa B y mira lo que vuelve.
//
// LAS DOS FORMAS: la lista (¿aparece en el listado ajeno?) y el DETALLE POR
// IDENTIFICADOR (¿se puede pedir el extracto ajeno sabiendo su número?). La
// segunda es la que se olvida: una lista acotada con un detalle abierto deja la
// puerta cerrada y la ventana no.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-banco";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("BCO", "Otra del grupo");

// Valores distintivos: si alguno de estos aparece del otro lado, no hay duda de
// dónde salió. Un «1» o un «100» podrían ser coincidencia.
const CODIGO_CUENTA = "BCO-SOLO-A";
const BANCO = "Banco que solo conoce la A";
const ULTIMOS4 = "4417";
const CIERRE = 999777;

let server, base, DE_A, DE_B, CUENTA_A, EXTRACTO_A;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("bco_de_a", "SUPER_ADMIN");
  DE_B = H.seed("bco_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "accounting");
  }

  // Las columnas salen del ESQUEMA, no de la memoria.
  CUENTA_A = db.prepare(`INSERT INTO acc_bank_accounts
    (organization_id, code, name, bank_name, account_last4, currency,
     gl_account_code, active, created_at)
    VALUES (?,?,?,?,?,'COP','11100501',1,datetime('now'))`)
    .run(orgDe(DE_A), CODIGO_CUENTA, "Cuenta corriente de la A", BANCO, ULTIMOS4)
    .lastInsertRowid;

  EXTRACTO_A = db.prepare(`INSERT INTO acc_bank_statements
    (organization_id, bank_account_id, period_from, period_to,
     opening_minor, closing_minor, currency, status, created_at)
    VALUES (?,?,'2031-05-01','2031-05-31',100000,?,'COP','ABIERTO',datetime('now'))`)
    .run(orgDe(DE_A), CUENTA_A, CIERRE)
    .lastInsertRowid;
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

const lista = (b) => Array.isArray(b) ? b
  : Array.isArray(b?.cuentas) ? b.cuentas
  : Array.isArray(b?.extractos) ? b.extractos
  : Array.isArray(b?.accounts) ? b.accounts
  : Array.isArray(b?.statements) ? b.statements
  : Array.isArray(b?.data) ? b.data
  : Array.isArray(b?.rows) ? b.rows : null;

test("la cuenta bancaria de una empresa no aparece en la lista de la otra", async () => {
  const propia = await call("/bank-reconciliation/bank-accounts", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const mias = lista(propia.body);
  assert.ok(mias, `la respuesta no trae lista reconocible: ${JSON.stringify(propia.body).slice(0, 200)}`);
  assert.ok(mias.some(c => c.code === CODIGO_CUENTA),
    "la empresa A no ve su PROPIA cuenta bancaria: la prueba no mide lo que cree");

  const ajena = await call("/bank-reconciliation/bank-accounts", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const suyas = lista(ajena.body) || [];
  assert.ok(!suyas.some(c => c.code === CODIGO_CUENTA),
    "la empresa B ve la cuenta bancaria de la A");
  assert.ok(!JSON.stringify(suyas).includes(ULTIMOS4),
    "los últimos cuatro dígitos de la cuenta de la A llegaron a la B");
  assert.ok(!JSON.stringify(suyas).includes(BANCO),
    "el banco donde la A tiene su plata llegó a la B");
});

test("el extracto bancario de una empresa no aparece en la lista de la otra", async () => {
  const propia = await call("/bank-reconciliation/bank-statements", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const mios = lista(propia.body);
  assert.ok(mios, `la respuesta no trae lista reconocible: ${JSON.stringify(propia.body).slice(0, 200)}`);
  assert.ok(mios.some(e => Number(e.closing_minor) === CIERRE),
    "la empresa A no ve su PROPIO extracto: la prueba no mide lo que cree");

  const ajena = await call("/bank-reconciliation/bank-statements", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const suyos = lista(ajena.body) || [];
  assert.ok(!suyos.some(e => Number(e.closing_minor) === CIERRE),
    "la empresa B ve el extracto de la A. El saldo de cierre es cuánta plata " +
    "tiene la otra empresa del grupo en el banco.");
});

// El detalle POR IDENTIFICADOR. El identificador es un número corrido, así que
// adivinarlo no cuesta nada: si la lista acota y el detalle no, el aislamiento
// sólo esconde el número, no lo protege.
test("el estado de conciliación ajeno no se puede pedir por su identificador", async () => {
  const propia = await call(
    `/bank-reconciliation/bank-statements/${EXTRACTO_A}/status`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  // `saldo_extracto` leído del servicio, no adivinado: un respaldo sobre un
  // nombre inventado (`a ?? b`) esconde el error en vez de evitarlo — si el
  // nombre fuera otro, la prueba mediría `undefined` y seguiría verde.
  assert.equal(Number(propia.body?.saldo_extracto), CIERRE,
    "la empresa A no ve el cierre de su propio extracto: la prueba no mide lo que cree");

  const ajena = await call(
    `/bank-reconciliation/bank-statements/${EXTRACTO_A}/status`, DE_B);
  assert.equal(ajena.status, 404,
    `la empresa B obtuvo el estado del extracto de la A: ${JSON.stringify(ajena.body).slice(0, 200)}`);
  assert.ok(!JSON.stringify(ajena.body || {}).includes(String(CIERRE)),
    "el saldo de cierre de la A se filtró en el cuerpo del rechazo");
});

test("los candidatos a emparejar de un extracto ajeno tampoco", async () => {
  const propia = await call(
    `/bank-reconciliation/bank-statements/${EXTRACTO_A}/candidates`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));

  const ajena = await call(
    `/bank-reconciliation/bank-statements/${EXTRACTO_A}/candidates`, DE_B);
  assert.equal(ajena.status, 404,
    "la empresa B pudo listar los asientos candidatos de un extracto de la A. " +
    "Esos asientos son los movimientos de la cuenta de bancos de la otra empresa.");
});
