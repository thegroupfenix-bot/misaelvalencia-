"use strict";
// GOS-183 · El control de documentos podía aprobar versiones que nunca podían
// existir.
//
// EL DEFECTO
//
// `mg_document_versions` tenía tabla, tenía `POST /management/versions/:id/
// approve` con su regla de que quien redacta no aprueba, y tenía
// `GET /documents/:id/current`. Lo que NO existía en ninguna parte del sistema
// era un INSERT: lo busqué en servicios, rutas y siembra y no hay uno solo.
//
// O sea que el control documental estaba estructuralmente muerto: nunca podía
// haber una versión que aprobar, y «cuál es la vigente» respondía que ninguna,
// para siempre. En un sistema de gestión documental eso no es una pantalla que
// falta, es la mitad del módulo — y una pantalla para el botón de aprobar
// habría sido un botón para algo que no puede pasar.
//
// LO QUE ESTE ARCHIVO FIJA
//
// 1 · Se puede crear una versión, nace en BORRADOR y se puede aprobar.
// 2 · Aprobarla deja OBSOLETA la anterior, en la misma transacción. Una sola
//     versión rige a la vez: es el punto del control documental.
// 3 · QUIEN REDACTA NO APRUEBA, y se afirma con el código exacto del rechazo.
// 4 · La versión repetida se rechaza nombrando el estado de la que ya está:
//     dos versiones con el mismo nombre dejan el historial sin poder decir cuál
//     rigió cuándo.
// 5 · La versión NO se genera sola. El esquema de numeración es del dueño; una
//     inventada por mí quedaría escrita en cada procedimiento firmado.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-versiones-doc";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

// DOS personas, y hacen falta las dos: la regla del módulo es que quien
// prepara no aprueba, así que con un solo usuario no se puede llegar a una
// versión vigente. Es el mismo caso que ya me faltó en la liberación de
// embarques.
const REDACTA = H.seed("ver_redacta", "DIRECTOR");
const APRUEBA = H.seed("ver_aprueba", "CORPORATE_ADMIN");

let docSeq = 0;
function documento() {
  const code = `PR-${++docSeq}`;
  return db.prepare(`INSERT INTO mg_documents (code, title, doc_type, norms)
    VALUES (?, ?, 'PROCEDIMIENTO', 'ISO9001')`)
    .run(code, `Procedimiento ${docSeq}`).lastInsertRowid;
}

describe("Versiones de documento del sistema de gestión", () => {

test("antes no se podía crear ninguna versión, y ahora sí", async () => {
  const doc = documento();

  // El estado de partida: sin versiones, «cuál es la vigente» no encuentra
  // nada. Era el estado PERMANENTE del módulo.
  const antes = await call("GET", `/management/documents/${doc}/current`,
                           { token: REDACTA.token });
  assert.equal(antes.status, 404,
    "sin versiones no hay vigente, y eso era así para siempre porque nada " +
    "insertaba una");

  const r = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0",
      change_reason: "Primera emisión del procedimiento" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "BORRADOR",
    "nace en borrador: nacer vigente se saltaría la aprobación, que es donde " +
    "vive la regla de que quien redacta no aprueba");
  assert.equal(r.body.version, "1.0");

  const lista = await call("GET", `/management/documents/${doc}/versions`,
                           { token: REDACTA.token });
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.equal(lista.body.versions.length, 1);
  assert.equal(lista.body.versions[0].prepared_by, REDACTA.id,
    "quien preparó queda registrado, y no es opcional: sin él la regla de " +
    "que quien redacta no aprueba no se puede aplicar");
});

test("la versión NO se genera sola", async () => {
  const doc = documento();

  const r = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { change_reason: "Sin decir qué versión" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "VERSION_REQUERIDA",
    "el esquema de numeración es del dueño —puede usar letras— y una " +
    "numeración inventada por mí quedaría escrita en cada procedimiento firmado");
});

test("quien redacta NO aprueba, y lo dice el servidor", async () => {
  const doc = documento();

  const creada = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0", change_reason: "Emisión" } });
  assert.equal(creada.status, 200, JSON.stringify(creada.body));

  // La misma persona que la preparó intenta aprobarla.
  const propia = await call("POST", `/management/versions/${creada.body.id}/approve`,
    { token: REDACTA.token, body: {} });
  assert.equal(propia.status, 400, JSON.stringify(propia.body));
  assert.equal(propia.body.error, "SELF_APPROVAL_FORBIDDEN",
    "la pantalla no ofrece el botón sobre un borrador propio porque el " +
    "servidor lo rechaza. Este requisito no se arregla con ningún documento: " +
    "hace falta otra persona");

  // Otra persona sí.
  const ajena = await call("POST", `/management/versions/${creada.body.id}/approve`,
    { token: APRUEBA.token, body: {} });
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));

  const v = db.prepare("SELECT * FROM mg_document_versions WHERE id = ?")
              .get(creada.body.id);
  assert.equal(v.status, "VIGENTE");
  assert.equal(v.approved_by, APRUEBA.id,
    "y queda registrado QUIÉN aprobó: una aprobación sin autor no se puede " +
    "defender ante una auditoría");
  assert.ok(v.valid_from, "y desde cuándo rige");
});

test("aprobar una versión deja OBSOLETA la anterior", async () => {
  const doc = documento();

  const uno = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0", change_reason: "Emisión" } });
  await call("POST", `/management/versions/${uno.body.id}/approve`,
             { token: APRUEBA.token, body: {} });

  const dos = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "2.0",
      change_reason: "Se agregó el paso de verificación en báscula" } });
  const r = await call("POST", `/management/versions/${dos.body.id}/approve`,
                       { token: APRUEBA.token, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const filas = db.prepare(
    "SELECT version, status, valid_until FROM mg_document_versions WHERE document_id = ? ORDER BY id")
    .all(doc);

  assert.equal(filas[0].status, "OBSOLETA",
    "una sola versión rige a la vez: es el punto del control documental, y " +
    "por eso la pantalla lo advierte ANTES nombrando la que va a quedar " +
    "obsoleta");
  assert.ok(filas[0].valid_until,
    "y la obsoleta queda con la fecha en que dejó de regir, o el historial no " +
    "puede decir cuál regía en una fecha dada");
  assert.equal(filas[1].status, "VIGENTE");

  // Y «cuál es la vigente» ahora responde, que es lo que no podía hacer nunca.
  const actual = await call("GET", `/management/documents/${doc}/current`,
                            { token: REDACTA.token });
  assert.equal(actual.status, 200, JSON.stringify(actual.body));
  assert.equal(actual.body.version.version, "2.0");
});

test("una versión repetida se rechaza diciendo en qué estado está la que ya hay", async () => {
  const doc = documento();

  await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0", change_reason: "Emisión" } });

  const r = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0", change_reason: "Otra vez" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "VERSION_EN_USO");
  assert.equal(r.body.state, "BORRADOR",
    "el rechazo dice en qué estado está la que ya hay: «ya existe» sin más " +
    "deja a la persona sin saber si la suya se perdió o si hay que renombrarla");
});

test("una versión sin motivo del cambio se crea, y el servidor avisa", async () => {
  const doc = documento();

  const r = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.aviso,
    "la columna admite nulo, así que NO lo bloqueo: exigirlo es una regla del " +
    "dueño, no mía. Pero una versión sin motivo escrito es lo primero que " +
    "pregunta una auditoría documental, así que el servidor avisa");
  assert.ok(/auditor/i.test(r.body.aviso),
    `el aviso tiene que decir por qué importa, no solo que falta: ` +
    `"${r.body.aviso}"`);

  // El aviso viaja en `aviso`, que es el campo que la pantalla muestra POR
  // ENCIMA del mensaje de éxito: si el servidor tiene algo que advertir, es más
  // importante que «listo».
});

test("no se aprueba dos veces la misma versión", async () => {
  const doc = documento();
  const uno = await call("POST", `/management/documents/${doc}/versions`,
    { token: REDACTA.token, body: { version: "1.0", change_reason: "Emisión" } });

  await call("POST", `/management/versions/${uno.body.id}/approve`,
             { token: APRUEBA.token, body: {} });
  const otra = await call("POST", `/management/versions/${uno.body.id}/approve`,
                          { token: APRUEBA.token, body: {} });

  assert.equal(otra.status, 400, JSON.stringify(otra.body));
  assert.equal(otra.body.error, "ALREADY_CURRENT",
    "el doble clic sobre el botón de aprobar no puede volver a correr la " +
    "transición: dejaría la misma versión obsoleta y vigente a la vez");
});

});
