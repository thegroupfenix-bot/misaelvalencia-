"use strict";
// GOS-205 · El soporte emitido de una empresa lo podía anular la otra.
//
// EL DEFECTO
//
// `doc_issuances` es el registro de los soportes que GOS emite: el acta de
// recibo de un descargue, la entrega de dotación, el informe de operación. La
// fila dice qué se emitió, con qué número, a qué áreas se distribuyó y con qué
// huella del contenido.
//
// La tabla TIENE columna de organización y la emisión la sella. Lo que no
// filtraba era nada más: ni la lectura, ni la reimpresión, ni la ANULACIÓN. Las
// rutas pasan `Number(req.params.id)` directo y el servicio consulta por id a
// secas:
//
//   getIssuance(id)     SELECT * FROM doc_issuances WHERE id = ?
//   reprint({id})       SELECT … WHERE id = ?   → UPDATE … WHERE id = ?
//   voidIssuance({id})  SELECT … WHERE id = ?   → UPDATE … WHERE id = ?
//
// Anular el soporte de otra empresa le deja una operación SIN SU PAPEL: el acta
// con la que se defiende un recibo, o la entrega de dotación con la que se
// responde en una inspección de trabajo. Y el sistema dice que fue anulado con
// motivo, así que parece una decisión de esa empresa y no lo fue.
//
// Reimprimirlo es menos grave y tampoco es inocuo: la reimpresión sube el
// contador y queda registrada, así que el soporte de la otra empresa aparece
// reimpreso por alguien que no es suyo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-soporte-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/doc-support");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'DSB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('DSB', 'Portuaria del Golfo', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'management')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("ds_de_a", ORG_A);
const DE_B = usuario("ds_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/doc-support", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// Un soporte emitido por A. El tipo de documento se lee del catálogo de
// plantillas del sistema y no se escribe de memoria.
async function soporteDeA() {
  const kind = db.prepare(
    "SELECT doc_kind FROM doc_templates ORDER BY doc_kind LIMIT 1").get().doc_kind;
  const r = await call("POST", "/doc-support/issue", DE_A, {
    docKind: kind, title: `Soporte de A ${++seq}`,
    sourceEntity: "dispatch", sourceId: seq });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

test("la empresa B no anula el soporte emitido por A", async () => {
  const id = await soporteDeA();

  const ajena = await call("POST", `/doc-support/issuances/${id}/void`, DE_B,
    { reason: "Anulado desde otra empresa" });
  assert.notEqual(ajena.status, 200,
    "B anuló un soporte de A: eso deja una operación de A sin el papel con el " +
    "que se defiende, y el sistema lo muestra anulado CON MOTIVO, así que " +
    "parece una decisión de A y no lo fue. Respuesta: " +
    JSON.stringify(ajena.body));

  const estado = db.prepare(
    "SELECT status FROM doc_issuances WHERE id = ?").get(id).status;
  assert.notEqual(estado, "ANULADO",
    "y el rechazo tiene que ser ANTES de anular: quedó en " + estado);

  // La misma anulación, hecha por A, SÍ funciona: sin esto el rechazo de
  // arriba podría venir de un permiso o de un campo que falta, y la prueba
  // diría «aislado» sin haber medido el alcance.
  const propia = await call("POST", `/doc-support/issuances/${id}/void`, DE_A,
    { reason: "Emitido por error de digitación" });
  assert.equal(propia.status, 200,
    "la dueña tiene que poder anularlo, o esta prueba no mide el alcance: " +
    JSON.stringify(propia.body));
});

test("la empresa B no reimprime ni lee el soporte de A", async () => {
  const id = await soporteDeA();

  const reimpresion = await call("POST", `/doc-support/issuances/${id}/reprint`,
    DE_B, { reason: "Reimpreso desde otra empresa" });
  assert.notEqual(reimpresion.status, 200,
    "B reimprimió un soporte de A: sube su contador de reimpresiones y queda " +
    "registrado a nombre de alguien que no es de esa empresa. Respuesta: " +
    JSON.stringify(reimpresion.body));

  const veces = db.prepare(
    "SELECT reprinted_count FROM doc_issuances WHERE id = ?").get(id).reprinted_count;
  assert.equal(veces, 0, "y el contador no se movió");

  const lectura = await call("GET", `/doc-support/issuances/${id}`, DE_B);
  assert.notEqual(lectura.status, 200,
    "B leyó el soporte de A, con su número, su título y su huella de " +
    "contenido: " + JSON.stringify(lectura.body));

  // Y A sí lo lee y lo reimprime.
  const propia = await call("GET", `/doc-support/issuances/${id}`, DE_A);
  assert.equal(propia.status, 200,
    "la dueña tiene que verlo, o lo de arriba no mide el alcance: " +
    JSON.stringify(propia.body));
  const suya = await call("POST", `/doc-support/issuances/${id}/reprint`, DE_A,
    { reason: "El original se mojó en el muelle" });
  assert.equal(suya.status, 200, JSON.stringify(suya.body));
});
