"use strict";
// GOS-233 · Vincular un documento a una cotización no cruza de empresa.
//
// DE LAS CUATRO CONSULTAS QUE GOS-232 DEJÓ MEDIDAS, ÉSTA ERA LA CARA
//
// Las otras tres eran lecturas —el tablero de finanzas, la lectura de vuelta al
// crear, los documentos de una operación—. Ésta era una **escritura**: sin
// filtro de empresa, una empresa del grupo vinculaba el documento de otra a su
// propia cotización, y el UPDATE le metía `quote_id` **dentro del documento
// ajeno**.
//
// No es leer de más: es **modificar el expediente comercial de otra empresa**.
//
// Se mide con el arnés compartido —que monta los mismos enrutadores que
// `server.js`— en vez de levantar un segundo servidor dentro de otra prueba:
// intentarlo así dejó la suite esperando dos veces, y una prueba que cuelga no
// mide nada.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-vinculo-documento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("VDB", "Otra del grupo");

let server, base, DE_A, DIR_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A  = H.seed("vinc_de_a", "SUPER_ADMIN");
  DIR_B = H.seed("vinc_dir_b", "CORPORATE_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DIR_B]) {
    for (const m of ["sco", "fco", "spa", "commercial"]) {
      db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
        .run(u.id, m);
    }
  }
});
after(() => server && server.close());

// El corte es parte de la medición: un manejador sin red deja la petición
// esperando en vez de responder (GOS-230).
async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("la empresa B no puede vincular el documento de A a su cotización", async () => {
  const doc = await call("POST", "/documents", DE_A, {
    type: "SCO", client: "Comprador del Golfo", destination: "Argel",
    product: "Urea granulada", total_value: 10250000, date: "2027-01-15" });
  assert.equal(doc.status, 201, JSON.stringify(doc.body));
  const id = doc.body.id;

  const antes = db.prepare("SELECT quote_id FROM documents WHERE id = ?").get(id);

  // LOS NOMBRES REALES, leídos del esquema: `quote_number`. Y `commercial_quotes`
  // NO tiene columna de empresa —queda anotado como frente siguiente—, así que
  // la cotización de B se distingue por su autor.
  // Las NOT NULL sin valor por omisión, leídas del esquema en vez de a tientas:
  // `quote_number`, `quantity`, `origin_country` y `destination_country`.
  const cot = db.prepare(`INSERT INTO commercial_quotes
    (quote_number, status, quantity, origin_country, destination_country,
     created_by, created_at, organization_id)
    VALUES (?,'APPROVED',100,'CO','DZ',?,datetime('now'),
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(`COT-B-${Date.now()}`, DIR_B.id, DIR_B.id).lastInsertRowid;

  const r = await call("POST", `/commercial/quotes/${cot}/link-document`, DIR_B,
    { doc_id: id });

  const despues = db.prepare("SELECT quote_id FROM documents WHERE id = ?").get(id);
  assert.equal(despues.quote_id, antes.quote_id,
    `el documento de A quedó vinculado a una cotización de B (respuesta ` +
    `${r.status}): no alcanza con responder error, la escritura no puede haber ` +
    `ocurrido`);
  assert.equal(r.status, 404,
    "y el documento ajeno se responde como inexistente, no como prohibido: " +
    JSON.stringify(r.body));
});

test("la dueña SÍ puede vincular su propio documento", async () => {
  // Sin esto, la prueba de arriba pasaría con la función apagada.
  const doc = await call("POST", "/documents", DE_A, {
    type: "SCO", client: "Comprador del Golfo", destination: "Argel",
    product: "Urea granulada", total_value: 500, date: "2027-01-16" });
  assert.equal(doc.status, 201, JSON.stringify(doc.body));

  const cot = db.prepare(`INSERT INTO commercial_quotes
    (quote_number, status, quantity, origin_country, destination_country,
     created_by, created_at, organization_id)
    VALUES (?,'APPROVED',100,'CO','DZ',?,datetime('now'),
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(`COT-A-${Date.now()}`, DE_A.id, DE_A.id).lastInsertRowid;

  const r = await call("POST", `/commercial/quotes/${cot}/link-document`, DE_A,
    { doc_id: doc.body.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare("SELECT quote_id FROM documents WHERE id = ?").get(doc.body.id);
  assert.equal(fila.quote_id, cot,
    "el vínculo no quedó escrito: el filtro apagó la función en vez de acotarla");
});
