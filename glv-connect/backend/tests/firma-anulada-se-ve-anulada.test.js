"use strict";
// ─── GOS-434 · UNA FIRMA ANULADA TIENE QUE VERSE ANULADA ────────────────────
//
// QUÉ ESTABA MAL, MEDIDO POR LA RUTA REAL ANTES DE TOCAR NADA
//
// Dos funciones listaban las mismas firmas y NO decían lo mismo:
//
//   `firmas.firmasDe`   → `s.*` + el nombre del usuario: trae `user_id`,
//                         `role_verified`, `reauth_at`, a nombre de quién se
//                         firmó, y `revoked_at`.
//   `sst.signaturesOf`  → una lista de columnas escrita A MANO que OMITÍA
//                         `revoked_at`, `user_id` y `role_verified`.
//
// GOS-38 arregló la ruta genérica `/sst/signatures/:tipo/:id` para que use la
// primera, y dejó escrito en el comentario de al lado que la brecha quedaba
// cerrada. Quedó cerrada en UNO de tres sitios: los PERMISOS DE TRABAJO
// (`GET /sst/permits`) y las ENTREGAS DE DOTACIÓN (`GET /sst/ppe`)
// seguían usando la copia pobre.
//
// COMPROBADO POR CONDUCTA, no leyendo el código: se sembró un permiso de
// ALTURAS con una firma ANULADA y `GET /sst/permits` la devolvió así:
//   {"id":1,"signer_role":"DIRECTOR","signer_name":"Firmante",...}
// sin una sola señal de que estuviera anulada.
//
// En un permiso de alturas la firma es lo único que separa a alguien de subirse
// a un andamio —lo dice el propio comentario de GOS-51 en ese servicio—. Y sin
// `user_id`, una firma fabricada era indistinguible de una legítima: ésa era la
// tercera recomendación de la auditoría de identidad, dada por cerrada y
// cerrada a medias.
//
// Es la forma de defecto más repetida de este proyecto: LA REGLA ESTABA
// ESCRITA DOS VECES Y SE ARREGLÓ UNA SOLA. Por eso la copia pobre se BORRA en
// vez de corregirse: mientras siga exportada, el próximo que monte una ruta con
// ella reabre el agujero en una línea. Es la misma decisión que GOS-51 tomó con
// el firmante viejo, en este mismo archivo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-firma-anulada";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const MOTIVO = "anulada a propósito por la prueba";

let server, base, QUIEN, ORG;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  QUIEN = H.seed("firma_anulada", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(QUIEN.id, "sst");
  ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(QUIEN.id).organization_id;
});
after(() => server && server.close());

async function call(ruta) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// Las columnas salen del ESQUEMA, no de la memoria.
function firmaAnulada(entityType, entityId) {
  return db.prepare(`INSERT INTO sig_signatures
    (entity_type, entity_id, signer_role, signer_name, user_id, method,
     signed_at, revoked_at, revoked_reason)
    VALUES (?,?,'DIRECTOR','Firmante de prueba',?, 'TRAZO_TABLET',
            datetime('now'), datetime('now'), ?)`)
    .run(entityType, entityId, QUIEN.id, MOTIVO).lastInsertRowid;
}

// ── LA RUTA QUE ESTABA ROTA ────────────────────────────────────────────────
test("el permiso de alturas muestra que su firma fue anulada", async () => {
  const permiso = db.prepare(`INSERT INTO sst_work_permits
    (permit_number, permit_type, task, valid_from, valid_until, organization_id)
    VALUES ('PT-ALT-9001','ALTURAS','Trabajo en andamio','2031-07-01','2031-07-02',?)`)
    .run(ORG).lastInsertRowid;
  firmaAnulada("sst_work_permit", permiso);

  const r = await call("/sst/permits");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mio = (r.body?.permits || []).find(p => p.permit_number === "PT-ALT-9001");
  assert.ok(mio, `la ruta no devuelve el permiso sembrado: la prueba no mide nada. ${JSON.stringify(r.body).slice(0, 250)}`);

  const firma = (mio.signatures || [])[0];
  assert.ok(firma, "el permiso vuelve sin su firma: la prueba no mide lo que cree");
  assert.ok(firma.revoked_at,
    "la firma anulada de un permiso de ALTURAS se devuelve como si valiera. " +
    "En un permiso de alturas la firma es lo único que separa a alguien de " +
    "subirse a un andamio.");
  assert.equal(firma.revoked_reason, MOTIVO,
    "no se devuelve por qué se anuló la firma");
  assert.equal(firma.user_id, QUIEN.id,
    "no se devuelve quién REGISTRÓ la firma: una fabricada sería " +
    "indistinguible de una legítima");
});

test("la entrega de dotación también muestra la anulación", async () => {
  const entrega = db.prepare(`INSERT INTO sst_ppe_deliveries
    (delivery_code, person_name, person_document, items_json, organization_id)
    VALUES ('EPP-9001','Trabajador de prueba','1098765432','[]',?)`)
    .run(ORG).lastInsertRowid;
  firmaAnulada("sst_ppe_delivery", entrega);

  const r = await call("/sst/ppe");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mia = (r.body?.deliveries || []).find(d => d.id === entrega);
  assert.ok(mia, `la ruta no devuelve la entrega sembrada: ${JSON.stringify(r.body).slice(0, 250)}`);

  const firma = (mia.signatures || [])[0];
  assert.ok(firma, "la entrega vuelve sin su firma: la prueba no mide lo que cree");
  assert.ok(firma.revoked_at,
    "la firma anulada de una entrega de dotación se devuelve como si valiera");
  assert.equal(firma.user_id, QUIEN.id,
    "no se devuelve quién registró la firma de la entrega");
});

// ── LA QUE YA ESTABA BIEN, COMO CONTRAPESO ─────────────────────────────────
//
// Si esta se pone roja junto con las de arriba, el defecto no era de una copia:
// es que `firmasDe` dejó de traer la anulación, y entonces hay que arreglar esa
// y no reescribir las otras dos.
test("la ruta genérica de firmas sigue trayendo la anulación", async () => {
  const ENTIDAD = 9042;
  firmaAnulada("sst_work_permit", ENTIDAD);

  const r = await call(`/sst/signatures/sst_work_permit/${ENTIDAD}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const lista = r.body?.signatures || r.body?.firmas || [];
  assert.equal(lista.length, 1,
    `la ruta genérica no devuelve la firma sembrada: ${JSON.stringify(r.body).slice(0, 250)}`);
  assert.ok(lista[0].revoked_at,
    "por la ruta genérica, la firma anulada volvió a parecer válida");
});

// ── EL TRINQUETE ───────────────────────────────────────────────────────────
//
// Si alguien vuelve a escribir una segunda lista de columnas a mano para las
// firmas, esto se pone rojo. No es cosmética: la primera vez la copia pobre
// convivió con la buena durante varios ciclos, con un comentario al lado que
// afirmaba que la brecha estaba cerrada.
test("no hay una segunda función que liste firmas con columnas escritas a mano", () => {
  const sst = require("../services/occupationalSafety");
  assert.equal(typeof sst.signaturesOf, "undefined",
    "`occupationalSafety.signaturesOf` volvió a existir. Las firmas se leen por " +
    "`firmas.firmasDe`, que es la única que trae la anulación y el registrante.");

  const fs = require("node:fs");
  const fuente = fs.readFileSync(require.resolve("../services/occupationalSafety"), "utf8");
  assert.ok(!/FROM\s+sig_signatures/i.test(fuente),
    "`occupationalSafety.js` volvió a consultar `sig_signatures` directo. " +
    "Si hace falta otra columna, se agrega en `firmas.firmasDe`.");
});
