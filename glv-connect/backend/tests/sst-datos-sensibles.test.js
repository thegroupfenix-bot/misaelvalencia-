"use strict";
// GOS-49 · Los datos de salud y de identidad de SST quedan cifrados en la base.
//
// EL DEFECTO (GRAVE 6 del auditor de seguridad)
//
// Once tablas `sst_*` guardaban en texto plano el nombre y el documento de
// identidad de personas, y con ellos datos de salud: la aptitud de un examen
// médico ocupacional, sus restricciones y recomendaciones, el tipo de lesión de
// un accidente y la parte del cuerpo afectada.
//
// Bajo la Ley 1581 de 2012 un dato de salud es DATO SENSIBLE, con protección
// reforzada. Que el módulo tenga puerta no alcanza: el dato no puede quedar
// legible para quien llegue a la base —un respaldo, una consulta directa, el
// archivo de la base que este repositorio incluso tiene versionado—.
//
// LO PARTICULAR DE ESTE DEFECTO
//
// `routes/sst.js` YA rechazaba guardar el diagnóstico, con esta explicación:
// «El diagnóstico es dato sensible y queda en custodia del médico, no en el
// sistema». Quien lo escribió entendió la sensibilidad perfectamente. Pero la
// aptitud, las restricciones, las recomendaciones y el documento de identidad
// —del mismo expediente y de la misma persona— quedaron en claro.
//
// Es el patrón que se repitió todo el proyecto: el principio correcto aplicado
// a un campo y no a los de al lado.
//
// CÓMO SE MIDE, Y POR QUÉ ASÍ
//
// Estas pruebas NO comprueban que exista una llamada a cifrar. Eso es lo que
// hacía la prueba de vigencia que pasaba con el defecto presente, haciendo grep
// de una palabra. Acá se guarda un dato por la ruta real y después se lee la
// FILA CRUDA de la base: si el dato aparece ahí, está en claro, y no hay
// argumento que valga.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-sst-sensibles";
// La clave de cifrado se pone ACÁ, antes de cargar los módulos: el sistema la
// lee de la variable de entorno en cada operación. Sin ella el cifrado no se
// aplica —es la convención del sistema, y en producción `bloqueaSinCifrado`
// responde 503 antes de guardar— así que una prueba del cifrado tiene que
// configurarlo.
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const pii = require("../utils/piiCrypto");
const router = require("../routes/sst");

let seq = 0;
function mkUser(nombre, rol) {
  const org = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?, 'x', ?, ?, ?, 1, ?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
}

const ADMIN_ID = mkUser("sens_admin", "SUPER_ADMIN");
const ADMIN = jwt.sign(
  { id: ADMIN_ID, username: "sens_admin", role: "SUPER_ADMIN" },
  process.env.JWT_SECRET, { expiresIn: "1h" });

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/sst", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    metodo, method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${ADMIN}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// El dato con el que se mide: si aparece así en la base, está en claro.
const DOCUMENTO = "CC-1098765432";
const NOMBRE    = "Ana Lucia Restrepo Gaviria";

test("el montaje tiene clave de cifrado, o esta prueba no mide nada", () => {
  assert.equal(pii.isConfigured(), true,
    "sin PII_ENCRYPTION_KEY el sistema guarda en claro por convención, así que " +
    "una prueba del cifrado sin clave pasaría afirmando lo contrario de lo que cree");
});

test("un examen médico no deja la salud ni la identidad legibles en la base", async () => {
  const r = await call("POST", "/sst/medical-exams", {
    person_name: NOMBRE,
    person_document: DOCUMENTO,
    position: "Operario de patio",
    exam_type: "INGRESO",
    performed_at: "2026-11-02",
    valid_until: "2027-11-02",
    provider: "IPS Salud Ocupacional",
    aptitude: "APTO_CON_RESTRICCIONES",
    restrictions: "No levantar cargas superiores a 15 kg",
    recommendations: "Control auditivo en seis meses",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const cruda = db.prepare("SELECT * FROM sst_medical_exams WHERE id = ?").get(r.body.id);

  // Lo que identifica a la persona.
  assert.notEqual(cruda.person_document, DOCUMENTO,
    "el documento de identidad está en claro en la base");
  assert.notEqual(cruda.person_name, NOMBRE,
    "el nombre está en claro en la base");

  // Y lo que habla de su cuerpo. Es la parte que el archivo ya protegía para el
  // diagnóstico y no para sus vecinos.
  assert.notEqual(cruda.aptitude, "APTO_CON_RESTRICCIONES");
  assert.notEqual(cruda.restrictions, "No levantar cargas superiores a 15 kg");
  assert.notEqual(cruda.recommendations, "Control auditivo en seis meses");

  // Nada del dato puede asomar en ninguna columna, ni partido.
  const todo = JSON.stringify(cruda);
  for (const trozo of ["1098765432", "Restrepo", "15 kg", "auditivo"]) {
    assert.ok(!todo.includes(trozo),
      `«${trozo}» aparece legible en la fila: ${todo.slice(0, 200)}`);
  }

  // Y lo que importa de la otra mitad: quien tiene permiso SÍ lo lee.
  const lista = await call("GET", "/sst/medical-exams");
  assert.equal(lista.status, 200);
  const mio = lista.body.exams.find(e => e.exam_code === r.body.exam_code);
  assert.ok(mio, "el examen tiene que aparecer en la lista");
  assert.equal(mio.person_document, DOCUMENTO,
    "cifrar sin poder descifrar no es proteger, es perder el dato");
  assert.equal(mio.person_name, NOMBRE);
  assert.equal(mio.aptitude, "APTO_CON_RESTRICCIONES");
});

test("un accidente no deja la lesión ni la identidad legibles en la base", async () => {
  const r = await call("POST", "/sst/incidents", {
    incident_type: "ACCIDENTE",
    occurred_at: "2026-11-20",
    location: "Patio de contenedores",
    person_name: NOMBRE,
    person_document: DOCUMENTO,
    position: "Operario de patio",
    description: "Golpe durante el estibado manual de bultos",
    injury_type: "Fractura",
    body_part: "Mano derecha",
    witnesses: "Jorge Mario Pineda",
    lost_days: 12,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const cruda = db.prepare("SELECT * FROM sst_incidents WHERE id = ?").get(r.body.id);
  assert.notEqual(cruda.person_document, DOCUMENTO);
  assert.notEqual(cruda.injury_type, "Fractura");
  assert.notEqual(cruda.body_part, "Mano derecha");
  assert.notEqual(cruda.witnesses, "Jorge Mario Pineda");

  // El RELATO del hecho y el sitio NO se cifran, y es a propósito: los lee el
  // comité y alimentan los indicadores. Cifrarlos apagaría el módulo sin
  // proteger a nadie más de lo que ya protege cifrar quién es la persona.
  assert.equal(cruda.description, "Golpe durante el estibado manual de bultos",
    "el relato del hecho se deja legible a propósito");
  assert.equal(cruda.location, "Patio de contenedores");
  // Y los días perdidos, que son el indicador de severidad.
  assert.equal(cruda.lost_days, 12);

  const lista = await call("GET", "/sst/incidents");
  const mio = lista.body.incidents.find(i => i.incident_code === r.body.incident_code);
  assert.equal(mio.person_document, DOCUMENTO);
  assert.equal(mio.body_part, "Mano derecha");
});

test("una entrega de dotación no deja el documento legible, ni en la bitácora", async () => {
  const r = await call("POST", "/sst/ppe", {
    person_name: NOMBRE,
    person_document: DOCUMENTO,
    position: "Operario de patio",
    reason: "NUEVO",
    items: [{ item: "Casco", quantity: 1 }, { item: "Botas", quantity: 1 }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const cruda = db.prepare("SELECT * FROM sst_ppe_deliveries WHERE id = ?").get(r.body.id);
  assert.notEqual(cruda.person_document, DOCUMENTO);
  assert.notEqual(cruda.person_name, NOMBRE);

  // LA PUERTA DE AL LADO, que es donde este defecto se escapaba.
  //
  // La bitácora guardaba `person: b.person_document`. Cifrar la columna y
  // dejar el mismo dato en claro en `audit_log` —que cualquier auditor
  // consulta con buscador— no protege a nadie. Es el mismo defecto que apareció
  // en el maestro de conductores de operaciones portuarias.
  const bitacora = db.prepare(
    `SELECT details FROM audit_log WHERE action = 'SST_PPE_DELIVERY'
      ORDER BY id DESC LIMIT 1`).get();
  assert.ok(bitacora, "la entrega tiene que dejar rastro");
  const texto = String(bitacora.details || "");
  assert.ok(!texto.includes(DOCUMENTO) && !texto.includes("1098765432"),
    `la bitácora guardó el documento de identidad en claro: ${texto}`);
  // Pero sí queda por dónde llegar a la fila si hay que revisarla.
  assert.ok(texto.includes(r.body.delivery_code),
    "tiene que quedar el consecutivo, que es la forma de auditar sin exponer");
});

test("el tablero de vencimientos muestra el nombre descifrado", async () => {
  // El tablero sale de un servicio distinto de la ruta, y ese fue justo el
  // camino que se me habría olvidado: la misma columna, leída desde otro
  // archivo. Si no se descifra acá, el tablero de SST muestra texto cifrado
  // donde va un nombre y nadie entiende por qué.
  const sst = require("../services/occupationalSafety");
  const r = sst.upcomingExpirations(400);
  const mio = r.examenes.find(e => e.person_name === NOMBRE);
  assert.ok(mio,
    "el nombre tiene que llegar descifrado al tablero: " +
    JSON.stringify(r.examenes.slice(0, 3)));
});
