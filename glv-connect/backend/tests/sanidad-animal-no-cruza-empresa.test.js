"use strict";
// ─── GOS-427 · EL EXPEDIENTE SANITARIO DE UN LOTE, VISTO DESDE LA OTRA ──────
//
// Sexta de las 38 tablas que estaban sostenidas sólo por la detectora estática.
//
// El expediente sanitario es el papel con el que el ganado cruza una frontera:
// qué veterinario lo revisó y con qué tarjeta profesional, cuántas cabezas
// quedaron aptas y cuántas no, y los hallazgos. Para el negocio es el permiso
// de embarque; para la otra empresa del grupo sería saber qué le pasó al lote
// de la vecina y cuántos animales le rechazaron.
//
// EL CAMINO QUE SE APRIETA es el expediente POR IDENTIFICADOR DE LOTE, que
// recibe cualquier número. Es el mismo sitio donde han aparecido las fugas de
// los ciclos anteriores: la lista acota y el detalle se apoya en el vecino.
//
// LO QUE NO SE PRUEBA ACÁ, y se dice: el contenido sanitario en sí —qué exige
// Argelia o el Golfo— no está construido todavía, porque depende de requisitos
// que el dueño tiene que confirmar y que no me invento. Esta prueba mide el
// AISLAMIENTO de lo que ya existe, no la completitud del expediente.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-sanidad";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("SAB", "Otra del grupo");

const LOTE_A = "LOTE-SOLO-DE-A";
const HALLAZGO_A = "Hallazgo reservado de la empresa A";
const VETERINARIO_A = "TP-SOLO-DE-A-999";

let server, base, DE_A, DE_B, ID_LOTE_A;

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("sa_de_a", "SUPER_ADMIN");
  DE_B = H.seed("sa_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "livestock");
  }

  ID_LOTE_A = db.prepare(
    `INSERT INTO animal_lots (lot_code, species_code, head_count, organization_id)
     VALUES (?,'BOVINO',120,?)`).run(LOTE_A, orgDe(DE_A)).lastInsertRowid;

  db.prepare(`INSERT INTO vet_inspections
    (inspection_code, lot_id, inspection_kind, performed_at, veterinarian, license_number,
     head_inspected, head_fit, head_unfit, findings, verdict, created_by, organization_id)
    VALUES ('INSP-SOLO-A',?,'APTITUD',datetime('now'),'Dra. Prueba',?,
            120,118,2,?,'APTO',?,?)`)
    .run(ID_LOTE_A, VETERINARIO_A, HALLAZGO_A, DE_A.id, orgDe(DE_A));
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

test("el expediente sanitario de un lote no se entrega a la otra empresa", async () => {
  const propio = await call(`/livestock/lots/${ID_LOTE_A}/health-dossier`, DE_A);
  assert.equal(propio.status, 200,
    `la empresa A no puede ver el expediente de su propio lote (${propio.status}): ` +
    `la prueba no está midiendo lo que cree — ${JSON.stringify(propio.body).slice(0, 200)}`);

  const ajeno = await call(`/livestock/lots/${ID_LOTE_A}/health-dossier`, DE_B);
  const texto = JSON.stringify(ajeno.body);
  assert.equal(ajeno.status, 404,
    `la empresa B recibió ${ajeno.status} pidiendo el expediente del lote de la A: ` +
    `${texto.slice(0, 200)}`);
  assert.ok(!texto.includes(LOTE_A),
    "la respuesta del rechazo nombra el lote de la otra empresa");
});

test("y las pruebas sanitarias del lote tampoco", async () => {
  // La otra lectura por identificador. Si el expediente acota y ésta no, da
  // igual: por acá sale lo mismo.
  const ajenas = await call(`/livestock/lots/${ID_LOTE_A}/health-tests`, DE_B);
  const texto = JSON.stringify(ajenas.body);
  assert.ok(ajenas.status === 404 || ajenas.status === 403 || !texto.includes(LOTE_A),
    `la empresa B recibió ${ajenas.status} con las pruebas sanitarias del lote de la A: ` +
    `${texto.slice(0, 200)}`);
  assert.ok(!texto.includes(HALLAZGO_A),
    "la empresa B ve los hallazgos del veterinario sobre el lote de la A");
});

test("y la tarjeta profesional del veterinario no viaja a la otra empresa", async () => {
  // El número de la tarjeta profesional identifica a una persona concreta y es
  // lo que la autoridad sanitaria del destino verifica. No es un dato del
  // grupo: es de quien firmó.
  for (const ruta of [`/livestock/lots/${ID_LOTE_A}/health-dossier`,
                      `/livestock/lots/${ID_LOTE_A}/health-tests`]) {
    const r = await call(ruta, DE_B);
    assert.ok(!JSON.stringify(r.body).includes(VETERINARIO_A),
      `por ${ruta} la empresa B recibe la tarjeta profesional del veterinario de la A`);
  }
});
