"use strict";
// GOS-56 · Dos empresas del grupo no se ven los registros de SST.
//
// EL DEFECTO (segunda mitad de GRAVE 6 del auditor de seguridad)
//
// Once tablas `sst_*` no tenían columna de organización, así que ninguna
// consulta la filtraba. Y eran INVISIBLES para las dos detectoras de fuga: la
// estricta exige `organization_id` en el SQL de las tablas registradas en
// `ORG_SCOPED`, y una tabla SIN la columna nunca entraba a esa lista.
//
// El punto ciego era la ausencia de la columna, no la consulta. De 249 tablas,
// solo 18 estaban en el registro.
//
// POR QUÉ PESA MÁS ACÁ QUE EN OTROS MÓDULOS
//
// Un permiso de trabajo en altura, un examen médico ocupacional y un accidente
// son de UNA empresa. Si el grupo opera dos, el responsable de SST de una no
// tiene por qué ver los accidentes de la otra, y menos los exámenes médicos de
// su gente —que además son dato sensible de salud bajo la Ley 1581, cifrados
// desde GOS-49—.
//
// POR QUÉ ESTA PRUEBA Y NO SOLO LOS DETECTORES
//
// Los detectores miden la FORMA del código: que la consulta mencione el
// alcance. Esta mide la CONDUCTA: que la empresa A no vea lo de la B. Las dos
// hacen falta, y la de conducta es la que no se puede fingir —ya hubo dos
// pruebas en este repositorio que pasaban afirmando lo contrario de la
// realidad porque medían el texto del archivo y no lo que el sistema hace—.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-sst-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/sst");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'SSTB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('SSTB', 'Portuaria del Caribe', 'OPERADOR_PORTUARIO')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org, { operador = 0 } = {}) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id, platform_operator)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org, operador).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'sst')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("sst_de_a", ORG_A);
const DE_B = usuario("sst_de_b", ORG_B);
// El operador de plataforma es el único que cruza la frontera, y es una marca
// del usuario, NO un rol: los tres de acá son SUPER_ADMIN y solo uno cruza.
const OPERADOR = usuario("sst_operador", ORG_A, { operador: 1 });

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

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("el accidente de una empresa no aparece en la lista de la otra", async () => {
  const a = await call("POST", "/sst/incidents", DE_A, {
    incident_type: "ACCIDENTE", occurred_at: "2026-11-15",
    description: "ACCIDENTE SOLO DE A", location: "Muelle 1",
    person_name: "Trabajador de A", person_document: "CC-A-111" });
  assert.equal(a.status, 200, JSON.stringify(a.body));

  const b = await call("POST", "/sst/incidents", DE_B, {
    incident_type: "ACCIDENTE", occurred_at: "2026-11-16",
    description: "ACCIDENTE SOLO DE B", location: "Muelle 2",
    person_name: "Trabajador de B", person_document: "CC-B-222" });
  assert.equal(b.status, 200, JSON.stringify(b.body));

  // Cada INSERT selló su empresa.
  assert.equal(db.prepare("SELECT organization_id FROM sst_incidents WHERE id = ?")
                 .get(a.body.id).organization_id, ORG_A);
  assert.equal(db.prepare("SELECT organization_id FROM sst_incidents WHERE id = ?")
                 .get(b.body.id).organization_id, ORG_B);

  const listaA = await call("GET", "/sst/incidents", DE_A);
  const codigosA = listaA.body.incidents.map(i => i.incident_code);
  assert.ok(codigosA.includes(a.body.incident_code), "A ve lo suyo");
  assert.ok(!codigosA.includes(b.body.incident_code),
    "A NO puede ver el accidente de B: es la salud de la gente de otra empresa");

  const listaB = await call("GET", "/sst/incidents", DE_B);
  const codigosB = listaB.body.incidents.map(i => i.incident_code);
  assert.ok(codigosB.includes(b.body.incident_code));
  assert.ok(!codigosB.includes(a.body.incident_code));
});

test("un examen médico de otra empresa no se lista ni se alcanza", async () => {
  // El caso más sensible del módulo: nombre, documento, aptitud y restricciones
  // de una persona. Dato sensible de salud bajo la Ley 1581.
  const ex = await call("POST", "/sst/medical-exams", DE_B, {
    person_name: "Ana de la Empresa B", person_document: "CC-B-333",
    exam_type: "INGRESO", performed_at: "2026-11-10",
    aptitude: "APTO", restrictions: "Ninguna" });
  assert.equal(ex.status, 200, JSON.stringify(ex.body));

  const listaA = await call("GET", "/sst/medical-exams", DE_A);
  assert.equal(listaA.status, 200);
  const textoA = JSON.stringify(listaA.body);
  assert.ok(!textoA.includes("CC-B-333") && !textoA.includes("Ana de la Empresa B"),
    "el examen médico de otra empresa no puede asomar, ni descifrado");
});

test("un permiso de trabajo de otra empresa no se puede cerrar ni anular", async () => {
  // El caso que más pesa en la operación: un permiso de trabajo en altura. Si A
  // pudiera cerrar el permiso de B, dejaría a alguien trabajando con un permiso
  // que su propio responsable de SST cree abierto.
  const p = await call("POST", "/sst/permits", DE_B, {
    permit_type: "ALTURAS", task: "Cambio de luminaria en bodega",
    location: "Bodega 3", height_meters: 6,
    valid_from: "2026-12-08 07:00", valid_until: "2026-12-08 17:00",
    rescue_plan: "Plan de rescate vigente" });
  assert.equal(p.status, 200, JSON.stringify(p.body));

  // A no lo ve en su lista.
  const listaA = await call("GET", "/sst/permits", DE_A);
  assert.ok(!listaA.body.permits.map(x => x.permit_number).includes(p.body.permit_number));

  // A no lo puede leer por id.
  assert.equal((await call("GET", `/sst/permits/${p.body.id}`, DE_A)).status, 404,
    "404 y no 403: distinguirlos le diría a A qué ids de permiso existen en B");

  // Ni cerrarlo.
  assert.equal((await call("POST", `/sst/permits/${p.body.id}/close`, DE_A)).status, 404);
  assert.equal(db.prepare("SELECT status FROM sst_work_permits WHERE id = ?")
                 .get(p.body.id).status, "ABIERTO",
    "el permiso de B sigue abierto: cerrarlo desde A dejaría a alguien en el aire");

  // Y B sí puede.
  assert.equal((await call("POST", `/sst/permits/${p.body.id}/close`, DE_B)).status, 200);
});

test("el operador de plataforma SÍ ve las dos empresas", async () => {
  // Es el único que cruza la frontera, y lo habilita una marca del usuario y no
  // un rol: los tres usuarios de esta prueba son SUPER_ADMIN y solo uno cruza.
  //
  // Ya me equivoqué una vez leyendo la clave equivocada de `scope` —
  // `platformOperator` en lugar de `crossOrg` — y el efecto fue que el operador
  // quedaba acotado a su propia empresa, o sea el único que NO podía auditar el
  // grupo. Esta prueba existe para que no vuelva a pasar en SST.
  const lista = await call("GET", "/sst/incidents", OPERADOR);
  assert.equal(lista.status, 200);
  const descripciones = lista.body.incidents.map(i => i.description);
  assert.ok(descripciones.includes("ACCIDENTE SOLO DE A"));
  assert.ok(descripciones.includes("ACCIDENTE SOLO DE B"),
    "el operador de plataforma tiene que ver el grupo completo: es su trabajo");
});

test("el tablero de una empresa no cuenta los accidentes de la otra", async () => {
  // Un indicador mezclado es peor que ninguno: la tasa de accidentalidad se
  // reporta a la ARL y al Ministerio.
  const tA = await call("GET", "/sst/dashboard?period=2026-11", DE_A);
  const tB = await call("GET", "/sst/dashboard?period=2026-11", DE_B);
  assert.equal(tA.status, 200, JSON.stringify(tA.body));
  assert.equal(tB.status, 200, JSON.stringify(tB.body));

  // Cada una cuenta uno: el suyo.
  assert.equal(tA.body.accidentes_mes, 1);
  assert.equal(tB.body.accidentes_mes, 1);
});

test("los peligros sembrados quedaron atribuidos y no se ven desde la otra empresa", async () => {
  // La siembra de peligros típicos de descargue de granel quedó en NULL al
  // agregar la columna, y el filtro la volvía invisible para todos. Se atribuye
  // a la organización propia en `db/schema/tenancy.js`, que ya hace eso con los
  // usuarios y la operación, y con el mismo motivo escrito.
  //
  // NO se trató el NULL como «catálogo compartido»: sería un hueco permanente,
  // porque cualquier INSERT que olvide la columna quedaría visible para todas.
  const deA = await call("GET", "/sst/hazards", DE_A);
  assert.equal(deA.status, 200);
  assert.ok(deA.body.hazards.some(h => h.code === "PEL-001"),
    "la empresa propia sí ve los peligros sembrados");

  const deB = await call("GET", "/sst/hazards", DE_B);
  assert.ok(!deB.body.hazards.some(h => h.code === "PEL-001"),
    "y la otra empresa no: son de la operación de GLV, no un catálogo");
});

test("un usuario sin organización no ve nada, y lo dice", async () => {
  // Falla cerrado, que es la disciplina del resto del sistema: `ok: false`
  // significa «no se devuelve nada», nunca «se devuelve todo».
  const huerfano = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active)
    VALUES ('sst_huerfano','x','SUPER_ADMIN','huerfano','h@t.glv',1)`).run().lastInsertRowid;
  db.prepare("UPDATE users SET organization_id = NULL WHERE id = ?").run(huerfano);
  const quien = { id: huerfano, username: "sst_huerfano", role: "SUPER_ADMIN",
                  token: jwt.sign({ id: huerfano, username: "sst_huerfano", role: "SUPER_ADMIN" },
                                  process.env.JWT_SECRET, { expiresIn: "1h" }) };
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'sst')")
    .run(huerfano);

  const r = await call("GET", "/sst/incidents", quien);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "USUARIO_SIN_ORGANIZACION");
  assert.match(r.body.detail, /está mal configurado/,
    "el mensaje tiene que decir que es configuración y no permisos, o nadie sabe qué arreglar");
});
