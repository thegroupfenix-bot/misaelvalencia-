"use strict";
// ─── GOS-430 · EL SISTEMA DE GESTIÓN: RIESGOS, CAPACITACIONES Y REVISIONES ──
//
// Octavo y último grupo grande de las 38 tablas que estaban sostenidas sólo por
// la detectora estática.
//
// Lo que guarda: la matriz de riesgos de la empresa —qué puede salir mal y
// cuánto duele—, las capacitaciones de su gente y las revisiones por la
// dirección. Para una certificación son el expediente que el auditor pide; para
// la otra empresa del grupo serían los riesgos que la vecina reconoce por
// escrito.
//
// ESTO TAMBIÉN TOCA UNA PREGUNTA ABIERTA DEL DUEÑO, y por eso la prueba mide el
// aislamiento y no la agregación: está pendiente decidir si las auditorías y
// los indicadores del sistema de gestión son POR EMPRESA o DEL GRUPO. Si algún
// día la respuesta es «del grupo», esta prueba habrá que cambiarla a propósito
// y con su motivo escrito — que es muy distinto de que hoy cruce sin que nadie
// lo haya decidido.
//
// EL CAMINO QUE SE APRIETA, igual que en los siete grupos anteriores: la
// capacitación POR IDENTIFICADOR y su COBERTURA. Las dos reciben cualquier
// número, y es donde una lista bien acotada se vuelve inútil.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-gestion";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("MGB", "Otra del grupo");

const RIESGO_A = "Riesgo reservado de la empresa A";
const TEMA_A = "Tema de capacitación reservado de A";
const REVISION_A = "REV-SOLO-DE-A";
const ANIO_REVISION = 2099;

let server, base, DE_A, DE_B, ID_CAPACITACION_A;

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("mg_de_a", "SUPER_ADMIN");
  DE_B = H.seed("mg_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "management");
  }
  const org = orgDe(DE_A);

  db.prepare("INSERT INTO mg_risks (code, description, organization_id) VALUES ('R-SOLO-A',?,?)")
    .run(RIESGO_A, org);

  ID_CAPACITACION_A = db.prepare(
    "INSERT INTO mg_trainings (training_code, topic, organization_id) VALUES ('CAP-SOLO-A',?,?)")
    .run(TEMA_A, org).lastInsertRowid;

  db.prepare("INSERT INTO mg_management_reviews (review_code, year, organization_id) VALUES (?,?,?)")
    .run(REVISION_A, ANIO_REVISION, org);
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

test("la matriz de riesgos de una empresa no la ve la otra", async () => {
  const propia = await call("/management/risks", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(RIESGO_A),
    "la empresa A no ve su PROPIO riesgo: la prueba no está midiendo lo que cree");

  const ajena = await call("/management/risks", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!JSON.stringify(ajena.body).includes(RIESGO_A),
    "la empresa B ve la matriz de riesgos de la A: lo que la vecina reconoce " +
    "por escrito que puede salirle mal");
});

test("las capacitaciones tampoco, ni en la lista ni pidiéndolas por identificador", async () => {
  const propias = await call("/management/trainings", DE_A);
  assert.equal(propias.status, 200, JSON.stringify(propias.body));
  assert.ok(JSON.stringify(propias.body).includes(TEMA_A),
    "la empresa A no ve su propia capacitación: la prueba no mide nada");

  const ajenas = await call("/management/trainings", DE_B);
  assert.ok(!JSON.stringify(ajenas.body).includes(TEMA_A),
    "la empresa B ve las capacitaciones de la A");

  // El detalle por identificador: recibe CUALQUIER número.
  const detalle = await call(`/management/trainings/${ID_CAPACITACION_A}`, DE_B);
  assert.ok(!JSON.stringify(detalle.body).includes(TEMA_A),
    `pidiendo la capacitación por su identificador, la empresa B la recibe ` +
    `(estado ${detalle.status})`);
});

test("y la cobertura de una capacitación ajena tampoco se entrega", async () => {
  // La cobertura dice QUIÉNES fueron y quiénes faltaron. Es la lectura que más
  // se parece a una lista de personas, y la que el auditor mira.
  const propia = await call(`/management/trainings/${ID_CAPACITACION_A}/coverage`, DE_A);
  assert.equal(propia.status, 200,
    `la empresa A no puede ver la cobertura de su propia capacitación (${propia.status}): ` +
    `la prueba no mide nada — ${JSON.stringify(propia.body).slice(0, 200)}`);

  const ajena = await call(`/management/trainings/${ID_CAPACITACION_A}/coverage`, DE_B);
  const texto = JSON.stringify(ajena.body);
  assert.ok(!texto.includes(TEMA_A),
    `la empresa B recibe la cobertura de una capacitación de la A (estado ${ajena.status}): ` +
    `${texto.slice(0, 200)}`);
});

test("y la revisión por la dirección no cruza", async () => {
  const propia = await call("/management/management-reviews", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(REVISION_A),
    "la empresa A no ve su propia revisión: la prueba no mide nada");

  const ajena = await call("/management/management-reviews", DE_B);
  assert.ok(!JSON.stringify(ajena.body).includes(REVISION_A),
    "la empresa B ve las revisiones por la dirección de la A");
});
