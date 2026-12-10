"use strict";
// GOS-211 · Un accidente que nunca se investigaba.
//
// EL HUECO
//
// `PATCH /sst/incidents/:id/investigate` existía sin pantalla. Un accidente que
// nunca se investiga deja el sistema de gestión **sin la causa y sin la
// acción**, que es lo primero que pide un inspector — y la pantalla de
// pendientes de SST ya MOSTRABA la fecha de investigación, así que la columna
// estaba ahí, vacía para siempre, sin forma de llenarla.
//
// LA LECTURA SÍ ESTABA, comprobado antes de empezar: `GET /sst/incidents`
// devuelve las filas completas. Segundo ciclo seguido en que la regla de
// búsqueda de GOS-209 dice «no hace falta construir la lectura», y acierta.
//
// LO QUE SE MIDE
//
// Que las TRES obligatorias se exijan de verdad —causas inmediatas, causas
// básicas y acciones—, porque un accidente con causa y sin acción se repite y
// una acción sin causa no se sabe si sirve; que la investigación deje el estado
// y la fecha, que es lo que la lista usa para saber qué falta; y el AVISO que
// el servidor devuelve cuando la acción correctiva no tiene dueño, que es la
// mitad del valor de la operación.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-investigar-incidente";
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

const JEFE = H.seed("inv_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function incidente() {
  const r = await call("POST", "/sst/incidents", { ...T(), body: {
    incident_type: "ACCIDENTE", occurred_at: "2026-12-05",
    description: `Caída en el muelle ${++n}`, location: "Muelle 3",
    person_name: "Trabajador de prueba", person_document: `CC-${n}` } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id ?? r.body.incident?.id;
}

describe("Investigar un accidente", () => {

test("un accidente recién registrado aparece SIN investigar", async () => {
  const id = await incidente();

  const l = await call("GET", "/sst/incidents?limit=200", T());
  assert.equal(l.status, 200, JSON.stringify(l.body));
  const mio = l.body.incidents.find(i => i.id === id);
  assert.ok(mio, "la lista tiene que traerlo, que es de donde la pantalla saca " +
    "los pendientes");
  assert.equal(mio.investigated_at, null,
    "sin fecha de investigación: es la columna que la pantalla ya mostraba y " +
    "que no había forma de llenar");
});

test("las tres obligatorias se exigen: causa inmediata, causa básica y acción", async () => {
  const id = await incidente();

  const casos = [
    [{ basic_causes: "b", actions: "a" }, "IMMEDIATE_CAUSES_REQUIRED"],
    [{ immediate_causes: "i", actions: "a" }, "BASIC_CAUSES_REQUIRED"],
    [{ immediate_causes: "i", basic_causes: "b" }, "ACTIONS_REQUIRED"],
  ];
  for (const [body, error] of casos) {
    const r = await call("PATCH", `/sst/incidents/${id}/investigate`,
      { ...T(), body });
    assert.equal(r.body.error, error,
      "un accidente con causa y sin acción se repite, y una acción sin causa " +
      "no se sabe si sirve: " + JSON.stringify(r.body));
  }

  const l = await call("GET", "/sst/incidents?limit=200", T());
  assert.equal(l.body.incidents.find(i => i.id === id).investigated_at, null,
    "y ninguno de los tres rechazos dejó la investigación a medias");
});

test("la investigación completa deja estado, fecha y las causas guardadas", async () => {
  const id = await incidente();

  const r = await call("PATCH", `/sst/incidents/${id}/investigate`, { ...T(), body: {
    immediate_causes: "Piso mojado sin señalizar",
    basic_causes: "No hay rutina de inspección del turno de la noche",
    actions: "Inspección por turno con lista de verificación firmada",
    method: "Árbol de causas" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const l = await call("GET", "/sst/incidents?limit=200", T());
  const mio = l.body.incidents.find(i => i.id === id);
  assert.ok(mio.investigated_at, "queda la fecha, que es la que pide el inspector");
  assert.equal(mio.status, "INVESTIGADO");
  assert.match(mio.basic_causes, /turno de la noche/,
    "y las causas BÁSICAS se guardan: son las que explican por qué existía la " +
    "condición, y sin ellas el accidente se repite");
  assert.equal(mio.method, "Árbol de causas");
});

test("el aviso DICE que la acción correctiva no tiene dueño, que es la mitad del valor", async () => {
  const id = await incidente();

  const r = await call("PATCH", `/sst/incidents/${id}/investigate`, { ...T(), body: {
    immediate_causes: "Arnés en mal estado",
    basic_causes: "Sin revisión periódica del equipo de alturas",
    actions: "Reemplazar los arneses y revisar cada mes" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(String(r.body.aviso), /responsable|plazo|texto/i,
    "sin hallazgo ligado, la acción correctiva es PROSA: nadie la debe, nadie " +
    "la vence y nadie verifica que sirvió. El servidor lo dice y la pantalla " +
    "lo muestra: " + JSON.stringify(r.body));

  // Y el accidente aparece en la lista de los que no tienen dueño, que es donde
  // se resuelve.
  const sin = await call("GET", "/sst/incidents/sin-hallazgo", T());
  assert.equal(sin.status, 200, JSON.stringify(sin.body));
  assert.ok((sin.body.pendientes ?? []).some(x => x.id === id),
    "la investigación sin hallazgo cae en la lista de acciones sin dueño: " +
    JSON.stringify(sin.body));
});

test("el accidente de otra empresa no se investiga desde acá", async () => {
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  // `incident_code` es NOT NULL: lo leí del rechazo de la base. Décimo nombre
  // o requisito de columna que escribo de memoria hoy.
  const ajeno = db.prepare(`INSERT INTO sst_incidents
      (incident_code, incident_type, occurred_at, description, status,
       organization_id)
    VALUES (?,'ACCIDENTE','2026-12-05','Accidente ajeno','REPORTADO',?)`)
    .run(`INC-AJENO-${++n}`, otra.id).lastInsertRowid;

  const r = await call("PATCH", `/sst/incidents/${ajeno}/investigate`,
    { ...T(), body: { immediate_causes: "i", basic_causes: "b", actions: "a" } });
  assert.equal(r.status, 404,
    "investigar el accidente de otra empresa es escribirle su expediente de " +
    "SST, y la investigación queda firmada a nombre de quien no es: " +
    JSON.stringify(r.body));

  const sigue = db.prepare(
    "SELECT investigated_at FROM sst_incidents WHERE id = ?").get(ajeno);
  assert.equal(sigue.investigated_at, null, "y no se tocó");
});

});
