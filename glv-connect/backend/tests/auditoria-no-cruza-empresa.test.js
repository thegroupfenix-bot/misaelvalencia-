"use strict";
// GOS-200 · La auditoría interna de una empresa la podía vaciar la otra.
//
// EL DEFECTO
//
// `mg_audits` TIENE columna de organización y la alta la sella. Lo que no
// filtraba por empresa era la lectura ni la escritura:
//
//   auditSummary(id)              → `SELECT * FROM mg_audits WHERE id = ?`
//   buildChecklist({ auditId })   → lo mismo, y después
//                                   `DELETE FROM mg_audit_items WHERE audit_id = ?`
//
// Ninguna de las dos recibía quién pregunta. Así que con el número de una
// auditoría ajena se podía leer su porcentaje de cumplimiento —el dato con el
// que esa empresa se presenta ante un certificador— y, peor, **regenerarle la
// lista de verificación**, que borra todos sus ítems sin responder.
//
// POR QUÉ EL DETECTOR DE FUGAS NO LO VIO
//
// Porque `mg_audits` no está en `ORG_SCOPED`, y ese registro es el que el
// detector usa para saber qué vigilar. Una tabla con columna de empresa que no
// está en el registro es invisible para las dos detectoras: la estricta no la
// mira, y la heredada la descarta justamente por tener columna propia.
//
// MEDIDO: hay 31 tablas con columna de organización fuera del registro. No
// afirmo que las 31 sean huecos —muchos servicios filtran a mano—, y las que
// comprobé están nombradas en `docs/COLA_DE_TRABAJO.md`. Ésta sí lo era, y esta
// prueba mide la CONDUCTA y no la forma del código: que la empresa B no pueda
// tocar la auditoría de A.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-auditoria-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/management-core");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'AUDB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('AUDB', 'Certificadora del Caribe', 'OPERADOR_PORTUARIO')`)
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

const DE_A = usuario("aud_de_a", ORG_A);
const DE_B = usuario("aud_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/management", router);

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

// Una auditoría de A, con su norma, para que la lista se pueda generar.
async function auditoriaDeA() {
  // `scope` es obligatorio: una auditoría sin alcance no es auditable, así lo
  // exige la norma y así lo rechaza `createAudit`.
  const r = await call("POST", "/management/audits", DE_A, {
    scope: "Procesos de comercio exterior", norms: ["ISO9001"],
    audit_type: "INTERNA", planned_from: "2026-12-20", planned_to: "2026-12-21" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

test("la empresa B no puede generar la lista de verificación de una auditoría de A", async () => {
  const id = await auditoriaDeA();

  const propia = await call("POST", `/management/audits/${id}/checklist`, DE_A, {});
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.created > 0,
    "la dueña sí la genera, o esta prueba no estaría midiendo el cruce: " +
    JSON.stringify(propia.body));
  const generados = propia.body.created;

  const ajena = await call("POST", `/management/audits/${id}/checklist`, DE_B, {});
  assert.notEqual(ajena.status, 200,
    "la empresa B regeneró la lista de verificación de una auditoría de A. " +
    "Regenerar BORRA los ítems sin responder, así que no es una lectura " +
    "indebida: es vaciarle el trabajo a otra empresa. Respuesta: " +
    JSON.stringify(ajena.body));

  // Y los ítems de A siguen ahí. Una respuesta de error que de todas formas
  // borró la fila sería peor que el 200.
  const quedan = db.prepare(
    "SELECT COUNT(*) n FROM mg_audit_items WHERE audit_id = ?").get(id).n;
  assert.equal(quedan, generados,
    "el rechazo tiene que ser ANTES de borrar: quedaron " + quedan +
    " de " + generados + " ítems");
});

test("la empresa B no ve el porcentaje de cumplimiento de una auditoría de A", async () => {
  const id = await auditoriaDeA();
  await call("POST", `/management/audits/${id}/checklist`, DE_A, {});

  const propio = await call("GET", `/management/audits/${id}/summary`, DE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));

  const ajeno = await call("GET", `/management/audits/${id}/summary`, DE_B);
  assert.notEqual(ajeno.status, 200,
    "el porcentaje de cumplimiento es el dato con el que una empresa se " +
    "presenta ante un certificador, y la otra lo estaba leyendo con solo " +
    "tener el número: " + JSON.stringify(ajeno.body));
});

test("la empresa B no responde los ítems de una auditoría de A", async () => {
  const id = await auditoriaDeA();
  await call("POST", `/management/audits/${id}/checklist`, DE_A, {});

  const items = await call("GET", `/management/audits/${id}/items`, DE_A);
  assert.equal(items.status, 200, JSON.stringify(items.body));
  const uno = (items.body.pendientes ?? items.body.items ?? [])[0];
  assert.ok(uno, "hacen falta ítems para medir esto: " + JSON.stringify(items.body));

  const ajeno = await call("POST", `/management/audit-items/${uno.id}/evaluate`,
    DE_B, { result: "CONFORME" });
  assert.notEqual(ajeno.status, 200,
    "un resultado puesto por otra empresa queda firmado como si fuera de la " +
    "auditada: " + JSON.stringify(ajeno.body));
});

test("la lista de ítems de una auditoría ajena tampoco se ve", async () => {
  const id = await auditoriaDeA();
  await call("POST", `/management/audits/${id}/checklist`, DE_A, {});

  const ajeno = await call("GET", `/management/audits/${id}/items`, DE_B);
  assert.notEqual(ajeno.status, 200,
    "los ítems traen las preguntas y los hallazgos de la auditada: " +
    JSON.stringify(ajeno.body));
});
