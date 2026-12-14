"use strict";
// ─── GOS-425 · LA RESOLUCIÓN DE LA DIAN DE UNA EMPRESA, VISTA DESDE LA OTRA ─
//
// Cuarta de las 38 tablas que estaban sostenidas sólo por la detectora
// estática. Y de las cuatro que llevo, ésta es la que guarda algo que no es
// sólo información de negocio:
//
// Una resolución de la DIAN lleva el prefijo, el RANGO autorizado, cuánto se ha
// consumido, hasta cuándo vale y la CLAVE TÉCNICA. Ver la resolución de otra
// empresa del grupo es saber cuánto factura y con qué credencial numera.
//
// La contingencia dice otra cosa igual de delicada: que a esa empresa se le
// cayó la facturación, cuándo, y que tiene 48 horas corriendo para transmitir
// lo pendiente.
//
// POR QUÉ ESTA PRUEBA EXISTE AUNQUE EL CÓDIGO YA LO EXPLIQUE
//
// La ruta de salud de la resolución lleva un comentario que dice que se acotó
// —GOS-133— y por qué: «recibe CUALQUIER id, y sin acotar devolvía el estado de
// la resolución de otra empresa». Eso es una LECTURA del código. Lo que vale es
// la conducta, y hasta hoy nada la medía: con el identificador de la resolución
// de la empresa A en la mano, la empresa B tiene que recibir 404 y no el rango
// ni la clave.
//
// Es la fuga clásica: la LISTA acota y el DETALLE no, porque el detalle se
// escribió después y se apoyó en que «ya se filtró arriba». Esa guarda vecina se
// borra en un refactor sin que nada avise.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-fe";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("FEB", "Otra del grupo");

// Valores que no se parecen a nada más del sistema: si aparecen en la respuesta
// de la otra empresa, aparecen por fuga y no por coincidencia.
const CLAVE_TECNICA_A = "clave-tecnica-solo-de-A-9f3c";
const RESOLUCION_A = "RES-SOLO-DE-A-0001";
const EVIDENCIA_A = "Caida del proveedor, ticket SOLO-DE-A";

let server, base, DE_A, DE_B, ID_RESOLUCION_A;

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("fe_de_a", "SUPER_ADMIN");
  DE_B = H.seed("fe_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "einvoicing");
  }

  ID_RESOLUCION_A = db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, doc_type, prefix, number_from, number_to, current_number,
     valid_from, valid_until, technical_key, active, created_by, created_at, organization_id)
    VALUES (?,'FACTURA_VENTA','FEA',1,1000,1,'2026-01-01','2027-12-31',?,1,?,datetime('now'),?)`)
    .run(RESOLUCION_A, CLAVE_TECNICA_A, DE_A.id, orgDe(DE_A)).lastInsertRowid;

  db.prepare(`INSERT INTO fe_contingencies
    (organization_id, kind, started_at, evidence, created_at)
    VALUES (?,'PROVEEDOR',datetime('now'),?,datetime('now'))`)
    .run(orgDe(DE_A), EVIDENCIA_A);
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

test("la resolución de la DIAN de una empresa no aparece en la lista de la otra", async () => {
  const propia = await call("/einvoicing/resolutions", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(RESOLUCION_A),
    "la empresa A no ve su PROPIA resolución: la prueba no está midiendo lo que cree");

  const ajena = await call("/einvoicing/resolutions", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const texto = JSON.stringify(ajena.body);
  assert.ok(!texto.includes(RESOLUCION_A),
    "la empresa B ve la resolución de la A: su prefijo, su rango y hasta cuándo vale");
  assert.ok(!texto.includes(CLAVE_TECNICA_A),
    "la empresa B ve la CLAVE TÉCNICA de la A, que es con lo que se numera ante la DIAN");
});

test("y pidiendo la salud por identificador tampoco: el detalle acota igual que la lista", async () => {
  // La fuga clásica. Esta ruta recibe CUALQUIER identificador, así que es el
  // sitio natural donde una lista bien acotada se vuelve inútil.
  const propia = await call(`/einvoicing/resolutions/${ID_RESOLUCION_A}/health`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body && propia.body.ok !== false,
    "la empresa A no puede ver la salud de su propia resolución: la prueba no mide nada");

  const ajena = await call(`/einvoicing/resolutions/${ID_RESOLUCION_A}/health`, DE_B);
  assert.equal(ajena.status, 404,
    `la empresa B recibió ${ajena.status} preguntando por la resolución de la A: ` +
    `${JSON.stringify(ajena.body).slice(0, 200)}`);
  assert.ok(!JSON.stringify(ajena.body).includes(CLAVE_TECNICA_A),
    "la respuesta del rechazo trae la clave técnica de la otra empresa");
});

test("la contingencia de una empresa no la ve la otra", async () => {
  // Que a una empresa se le haya caído la facturación —y que tenga el plazo
  // corriendo— es información de su operación, no del grupo.
  const propia = await call("/einvoicing/contingencies", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(EVIDENCIA_A),
    "la empresa A no ve su propia contingencia: la prueba no mide nada");

  const ajena = await call("/einvoicing/contingencies", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!JSON.stringify(ajena.body).includes(EVIDENCIA_A),
    "la empresa B ve que a la A se le cayó la facturación, y con qué evidencia");
});

test("y lo pendiente del plazo de 48 horas tampoco cruza", async () => {
  // Esta lectura es la que la pantalla pone arriba de todo, porque es lo que
  // hay que ver ANTES de que el plazo se acabe. Si cruzara, una empresa vería
  // el reloj de la otra corriendo.
  const ajena = await call("/einvoicing/contingencies/pending", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!JSON.stringify(ajena.body).includes(EVIDENCIA_A),
    "la empresa B ve el plazo de 48 horas que está corriendo en la A");
});
