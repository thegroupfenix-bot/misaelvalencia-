"use strict";
// ─── GOS-436 · LA REMISIÓN DE UNA EMPRESA, VISTA DESDE LA OTRA ──────────────
//
// POR QUÉ ESTA TABLA
//
// `ct_remissions` es una de las once que quedaban sostenidas sólo por la
// detectora estática. La remisión es el documento que ACOMPAÑA LA CARGA: dice
// qué salió, cuánto, y de qué despacho. Quien la tenga sabe qué está moviendo
// la otra empresa del grupo y en qué cantidad.
//
// TRES LECTURAS, NO DOS, y la tercera es la que se olvida. La ruta por
// identificador de despacho devuelve DOS cosas en la misma respuesta: la lista
// de remisiones de ese despacho y `viva`, la remisión EMITIDA vigente. Son dos
// consultas distintas en el servicio, y basta con que a una le falte el filtro
// para que la otra tape la fuga: la lista llega vacía y `viva` trae la ajena.
//
// LO QUE ESTA PRUEBA NO HACE: no lee el código ni cuenta filtros. Siembra en la
// empresa A, pregunta como la empresa B y mira lo que vuelve.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-remisiones";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("REM", "Otra del grupo");

// Valores distintivos: si alguno aparece del otro lado no hay duda de dónde
// salió. Un «1» o un «100» podrían ser coincidencia.
const CODIGO = "REM-SOLO-A-0001";
const DESPACHO = "DSP-SOLO-A-0001";

let server, base, DE_A, DE_B, DESPACHO_A, REMISION_A;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("rem_de_a", "SUPER_ADMIN");
  DE_B = H.seed("rem_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      // `control-tower`, leído del enrutador. Puse «logistics» de memoria y la
      // prueba pasó igual porque el nivel del rol alcanza: una concesión que
      // no concede nada hace creer que la ruta está cubierta por permiso.
      .run(u.id, "control-tower");
  }

  // Las columnas y los valores permitidos salen del ESQUEMA, no de la memoria:
  // `quantity_source` tiene CHECK y sólo acepta PESAJE, CONTEO o PLAN.
  DESPACHO_A = db.prepare(
    "INSERT INTO ct_dispatches (dispatch_code, organization_id) VALUES (?,?)")
    .run(DESPACHO, orgDe(DE_A)).lastInsertRowid;

  REMISION_A = db.prepare(`INSERT INTO ct_remissions
    (remission_code, dispatch_id, quantity_source, issued_at, status, organization_id)
    VALUES (?,?,'PESAJE','2031-08-01','EMITIDA',?)`)
    .run(CODIGO, DESPACHO_A, orgDe(DE_A)).lastInsertRowid;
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

test("la remisión de una empresa no aparece en la lista de la otra", async () => {
  const propia = await call("/remissions", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const vistoPorA = JSON.stringify(propia.body);
  assert.ok(vistoPorA.includes(CODIGO),
    `la empresa A no ve su PROPIA remisión: la prueba no mide lo que cree. ${vistoPorA.slice(0, 250)}`);

  const ajena = await call("/remissions", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!JSON.stringify(ajena.body).includes(CODIGO),
    "la empresa B ve la remisión de la A: ese documento dice qué carga se movió " +
    "y en qué cantidad");
});

// La ruta por identificador de despacho. El identificador es un número
// corrido, así que adivinarlo no cuesta nada.
test("ni la lista ni la remisión viva de un despacho ajeno se entregan", async () => {
  const propia = await call(`/remissions/despacho/${DESPACHO_A}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.equal(propia.body?.total, 1,
    `la empresa A no ve la remisión de su propio despacho: ${JSON.stringify(propia.body).slice(0, 250)}`);
  assert.ok(propia.body?.viva,
    "la empresa A no ve su remisión VIVA: sin eso, la mitad de abajo no mide nada");

  const ajena = await call(`/remissions/despacho/${DESPACHO_A}`, DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.equal(ajena.body?.total, 0,
    "la empresa B obtuvo la lista de remisiones de un despacho de la A");

  // LA QUE SE OLVIDA. `viva` es una consulta aparte en el servicio; si la lista
  // acota y ésta no, la respuesta llega con total 0 y la remisión ajena adentro.
  assert.ok(!ajena.body?.viva,
    "la lista llegó vacía pero `viva` trae la remisión de la A: son dos " +
    "consultas distintas y sólo una está acotada");
  assert.ok(!JSON.stringify(ajena.body).includes(CODIGO),
    "el código de la remisión de la A se coló en la respuesta de la B");
});
