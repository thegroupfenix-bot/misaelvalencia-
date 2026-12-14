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
  // GOS-168 · `organization_id` va EXPLÍCITA en nulo, no omitida.
  //
  // Esta siembra crea un usuario SIN empresa a propósito: es el caso que la
  // prueba mide. La detectora de arneses prohíbe sembrar una tabla acotada sin su
  // empresa, y lo que pide es que la siembra PIENSE en la columna —escribirla en
  // nulo es justamente eso—. Omitirla y declararla en nulo producen la misma
  // fila; la diferencia es que una lo dice y la otra parece un olvido.
  const huerfano = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('sst_huerfano','x','SUPER_ADMIN','huerfano','h@t.glv',1,NULL)`).run().lastInsertRowid;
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

// ─── GOS-157 · Ligar un hallazgo cruzaba la frontera por el id ──────────────
//
// EL DEFECTO
//
// `ligarHallazgo(tabla, idColumna)` fabrica DOS rutas:
//
//   PATCH /sst/incidents/:id/finding
//   PATCH /sst/inspection-items/:id/finding
//
// y las dos consultaban así:
//
//   SELECT id, finding_id FROM ${tabla} WHERE id = ?        ← sin alcance
//   SELECT id, finding_code, status FROM mg_findings WHERE id = ?   ← sin alcance
//
// Las dos tablas tienen columna de organización y las dos están registradas en
// `ORG_SCOPED`. Ninguna de las dos consultas la miraba, así que por el id:
//
//  1. La empresa A LIGA el accidente de B a un hallazgo. Es una ESCRITURA en
//     la fila de otra empresa, y queda anotada a nombre del usuario de A.
//  2. La empresa A liga su propio accidente a un hallazgo de B, así que la
//     acción correctiva de A queda colgada de un hallazgo que A no puede ver y
//     que B va a cerrar sin saber qué más estaba colgado de él.
//  3. La respuesta DEVUELVE el `finding_code` de la otra empresa, y el 409 de
//     «ya tiene hallazgo» devuelve el código del hallazgo ajeno. El id ajeno
//     se vuelve un buscador de códigos de la otra empresa.
//
// POR QUÉ LAS DETECTORAS DE FUGA NO LO VIERON
//
// Escribí acá primero que la culpa era la ventana de 25 líneas de la detectora
// estricta: que un `filtro(` cualquiera de este archivo, sin relación con esta
// consulta, le servía de vecino. Lo medí —deshice el arreglo y corrí
// `tests/tenant-isolation.test.js`, 42 de 42 en verde— y la razón es otra, y
// peor.
//
// `tablasDe(sql)` saca el nombre de la tabla con
// `\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z_][a-zA-Z0-9_]*)`. Acá la consulta
// dice `FROM ${tabla}`, y `$` no entra en `[a-zA-Z_]`. La detectora no extrae
// NINGUNA tabla, concluye que la consulta no toca nada acotado, y la salta
// entera. No la excusó: no la vio.
//
// Una consulta cuyo NOMBRE DE TABLA es una variable era invisible para las dos
// detectoras de fuga. Eso queda cerrado en `tests/tenant-isolation.test.js`
// con su propia regla, medida en las dos direcciones.

test("la empresa A no puede ligar el accidente de B a un hallazgo", async () => {
  const b = await call("POST", "/sst/incidents", DE_B, {
    incident_type: "ACCIDENTE", occurred_at: "2026-11-20",
    description: "ACCIDENTE DE B QUE A NO DEBE TOCAR", location: "Muelle 9",
    person_name: "Trabajador de B", person_document: "CC-B-999" });
  assert.equal(b.status, 200, JSON.stringify(b.body));

  // Un hallazgo de A, para que lo único ajeno sea el accidente.
  const hallazgoA = db.prepare(`INSERT INTO mg_findings
    (finding_code, source, finding_type, description, status, created_by, organization_id)
    VALUES ('HAL-A-001','AUDITORIA','NO_CONFORMIDAD','Hallazgo de A','ABIERTO',?,?)`)
    .run(DE_A.id, ORG_A).lastInsertRowid;

  const r = await call("PATCH", `/sst/incidents/${b.body.id}/finding`, DE_A,
    { finding_id: hallazgoA });

  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT finding_id FROM sst_incidents WHERE id = ?")
    .get(b.body.id).finding_id, null,
    "el accidente de B sigue sin hallazgo: A no escribió en su fila");
});

test("un hallazgo de otra empresa no sirve para ligar, y su código no se filtra",
     async () => {
  const a = await call("POST", "/sst/incidents", DE_A, {
    incident_type: "ACCIDENTE", occurred_at: "2026-11-21",
    description: "ACCIDENTE DE A", location: "Muelle 3",
    person_name: "Trabajador de A", person_document: "CC-A-333" });
  assert.equal(a.status, 200, JSON.stringify(a.body));

  const hallazgoB = db.prepare(`INSERT INTO mg_findings
    (finding_code, source, finding_type, description, status, created_by, organization_id)
    VALUES ('HAL-B-SECRETO','AUDITORIA','NO_CONFORMIDAD','Hallazgo de B','ABIERTO',?,?)`)
    .run(DE_B.id, ORG_B).lastInsertRowid;

  const r = await call("PATCH", `/sst/incidents/${a.body.id}/finding`, DE_A,
    { finding_id: hallazgoB });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "HALLAZGO_NO_EXISTE",
    "para A ese hallazgo no existe, y es la verdad que A puede saber");
  assert.ok(!JSON.stringify(r.body).includes("HAL-B-SECRETO"),
    "el código del hallazgo de B NO puede venir en la respuesta");
  assert.equal(db.prepare("SELECT finding_id FROM sst_incidents WHERE id = ?")
    .get(a.body.id).finding_id, null,
    "y el accidente de A no quedó colgado de un hallazgo que no puede ver");
});

test("el ítem de inspección de otra empresa tampoco se liga", async () => {
  // La hija NO tiene columna de organización: se acota por su inspección. Es
  // el caso que una consulta por id nunca iba a resolver sola.
  const insB = await call("POST", "/sst/inspections", DE_B, {
    inspection_type: "GENERAL", location: "Bodega de B",
    items: [{ item: "Extintor sin carga", result: "NO_CONFORME", severity: "ALTA" }] });
  assert.equal(insB.status, 200, JSON.stringify(insB.body));

  const itemB = db.prepare(
    "SELECT id FROM sst_inspection_items WHERE inspection_id = ?").get(insB.body.id).id;

  const hallazgoA = db.prepare(`INSERT INTO mg_findings
    (finding_code, source, finding_type, description, status, created_by, organization_id)
    VALUES ('HAL-A-002','INSPECCION','NO_CONFORMIDAD','Otro hallazgo de A','ABIERTO',?,?)`)
    .run(DE_A.id, ORG_A).lastInsertRowid;

  const r = await call("PATCH", `/sst/inspection-items/${itemB}/finding`, DE_A,
    { finding_id: hallazgoA });

  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT finding_id FROM sst_inspection_items WHERE id = ?")
    .get(itemB).finding_id, null);
});

test("y la empresa dueña SÍ liga lo suyo: el arreglo no cerró la puerta buena",
     async () => {
  // El borde que importa: una prueba que solo comprobara los 404 quedaría
  // verde el día que la ruta deje de funcionar para todo el mundo.
  const a = await call("POST", "/sst/incidents", DE_A, {
    incident_type: "ACCIDENTE", occurred_at: "2026-11-22",
    description: "ACCIDENTE DE A PARA LIGAR", location: "Muelle 4",
    person_name: "Trabajador de A", person_document: "CC-A-444" });
  assert.equal(a.status, 200, JSON.stringify(a.body));

  const hallazgoA = db.prepare(`INSERT INTO mg_findings
    (finding_code, source, finding_type, description, status, created_by, organization_id)
    VALUES ('HAL-A-003','AUDITORIA','NO_CONFORMIDAD','Hallazgo propio','ABIERTO',?,?)`)
    .run(DE_A.id, ORG_A).lastInsertRowid;

  const r = await call("PATCH", `/sst/incidents/${a.body.id}/finding`, DE_A,
    { finding_id: hallazgoA });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.finding_code, "HAL-A-003");
  assert.equal(db.prepare("SELECT finding_id FROM sst_incidents WHERE id = ?")
    .get(a.body.id).finding_id, hallazgoA);
});

test("el operador de plataforma sigue cruzando a propósito", async () => {
  // La marca del usuario es la única puerta que cruza, y tiene que seguir
  // abierta: si el arreglo la cerrara, el operador no podría arreglar nada.
  const b = await call("POST", "/sst/incidents", DE_B, {
    incident_type: "ACCIDENTE", occurred_at: "2026-11-23",
    description: "ACCIDENTE DE B PARA EL OPERADOR", location: "Muelle 10",
    person_name: "Trabajador de B", person_document: "CC-B-010" });
  assert.equal(b.status, 200, JSON.stringify(b.body));

  const hallazgoB = db.prepare(`INSERT INTO mg_findings
    (finding_code, source, finding_type, description, status, created_by, organization_id)
    VALUES ('HAL-B-002','AUDITORIA','NO_CONFORMIDAD','Hallazgo de B','ABIERTO',?,?)`)
    .run(DE_B.id, ORG_B).lastInsertRowid;

  const r = await call("PATCH", `/sst/incidents/${b.body.id}/finding`, OPERADOR,
    { finding_id: hallazgoB });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

// ─── GOS-159 · Dar por ejecutada la actividad del plan de otra empresa ──────
//
// EL DEFECTO
//
//   router.post("/activities/:id/execute", ... (req, res) => {
//     const a = db.prepare("SELECT id, status FROM sst_plan_activities
//                            WHERE id = ?").get(req.params.id);   ← sin alcance
//
// `sst_plan_activities` no tiene columna de empresa: se acota por su plan
// anual, y el plan anual sí la tiene y está registrado en `ORG_SCOPED`. La
// consulta no mira ninguna de las dos.
//
// Con eso, la empresa A marca como EJECUTADA una actividad del plan anual de B
// y le escribe la referencia de evidencia. El plan anual de SST es lo que se
// presenta ante la ARL y ante el Ministerio: su porcentaje de avance se calcula
// sobre estas filas. A le sube el avance a B con una evidencia que B no tiene,
// y B lo descubre cuando alguien le pida el soporte.
//
// POR QUÉ LA DETECTORA ESTRICTA NO LO VIO, Y ESTA VEZ SÍ ES LA VENTANA
//
// En GOS-157 supuse que el culpable era la ventana de 25 líneas y me equivoqué
// —el problema era otro, y lo corregí—. Acá la ventana SÍ es el motivo: hay un
// `const f = filtro(req);` diecisiete líneas más arriba, en el manejador
// VECINO, que no tiene nada que ver con esta consulta. La regla pide que el
// constructor se vea cerca, y «cerca» aceptó un vecino ajeno.
//
// No ensancho ni aprieto la regla en este commit: apretarla marcaría consultas
// legítimas de todo el sistema y eso es un trabajo con su propia medición.
// Queda nombrado en `docs/COLA_DE_TRABAJO.md` con esta prueba de conducta al
// lado, que es la que no se puede fingir.

test("una empresa no da por ejecutada la actividad del plan de la otra", async () => {
  const planB = await call("POST", "/sst/plans", DE_B, { year: 2034 });
  assert.equal(planB.status, 200, JSON.stringify(planB.body));

  const actB = await call("POST", `/sst/plans/${planB.body.id}/activities`, DE_B,
    { description: "Capacitación en alturas", phva: "HACER" });
  assert.equal(actB.status, 200, JSON.stringify(actB.body));

  const r = await call("POST", `/sst/activities/${actB.body.id}/execute`, DE_A,
    { evidence_ref: "EVIDENCIA-INVENTADA-POR-A", executed_date: "2026-12-01" });

  assert.equal(r.status, 404, JSON.stringify(r.body));

  const fila = db.prepare(`SELECT status, evidence_ref FROM sst_plan_activities
                            WHERE id = ?`).get(actB.body.id);
  assert.notEqual(fila.status, "EJECUTADA",
    "la actividad de B sigue sin ejecutar: A no le subió el avance de su plan");
  assert.equal(fila.evidence_ref, null,
    "y no quedó una referencia de evidencia que B no puede sustentar");
});

test("y cada empresa sí ejecuta lo suyo", async () => {
  // El borde: una prueba que solo mirara el 404 quedaría verde el día que la
  // ruta deje de funcionar para todo el mundo.
  const plan = await call("POST", "/sst/plans", DE_A, { year: 2035 });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const act = await call("POST", `/sst/plans/${plan.body.id}/activities`, DE_A,
    { description: "Inspección de extintores", phva: "VERIFICAR" });
  assert.equal(act.status, 200, JSON.stringify(act.body));

  const r = await call("POST", `/sst/activities/${act.body.id}/execute`, DE_A,
    { evidence_ref: "ACTA-001" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT status FROM sst_plan_activities WHERE id = ?")
    .get(act.body.id).status, "EJECUTADA");
});

test("sin evidencia no se ejecuta, y eso no cambió", async () => {
  // La regla que ya existía: «una actividad sin evidencia no cuenta para el
  // avance del plan». El arreglo del alcance no puede haberla movido de orden,
  // porque entonces alguien recibiría «no existe» cuando lo que le falta es el
  // soporte.
  const plan = await call("POST", "/sst/plans", DE_A, { year: 2036 });
  const act = await call("POST", `/sst/plans/${plan.body.id}/activities`, DE_A,
    { description: "Simulacro de evacuación" });
  const r = await call("POST", `/sst/activities/${act.body.id}/execute`, DE_A, {});
  assert.equal(r.body.error, "EVIDENCE_REQUIRED", JSON.stringify(r.body));
});

// ─── GOS-160 · Leer las actividades del plan de otra empresa ────────────────
//
// EL DEFECTO
//
//   router.get("/plans/:id/activities", ... (req, res) => {
//     activities: db.prepare(`SELECT a.*, u.name AS responsible_name
//       FROM sst_plan_activities a ... WHERE a.plan_id = ?`).all(req.params.id)
//
// Ni filtro ni comprobación de que el plan sea de la empresa. Con el número de
// un plan ajeno, una empresa lee el plan de trabajo anual de la otra: sus
// actividades, sus fechas, sus responsables por nombre, sus evidencias.
//
// Es la hermana de lectura del defecto de GOS-159, que era de escritura. La
// encontré leyendo este mismo contrato para construir la pantalla: la ESCRITURA
// la cerré en el ciclo anterior y la LECTURA de al lado quedó abierta, que es
// el mismo patrón de media regla que llevo todo el día cerrando.
//
// Lo que NO se filtra es el `progress`: `planProgress` ya recibe el usuario y
// resuelve su propio alcance —devuelve ceros para un plan ajeno—, así que ahí
// la regla ya estaba.

test("las actividades del plan de otra empresa no se leen", async () => {
  const planB = await call("POST", "/sst/plans", DE_B, { year: 2037 });
  assert.equal(planB.status, 200, JSON.stringify(planB.body));
  const actB = await call("POST", `/sst/plans/${planB.body.id}/activities`, DE_B,
    { description: "ACTIVIDAD SOLO DE B", phva: "HACER",
      planned_date: "2037-03-01" });
  assert.equal(actB.status, 200, JSON.stringify(actB.body));

  const r = await call("GET", `/sst/plans/${planB.body.id}/activities`, DE_A);

  // 404 y no una lista vacía: una lista vacía diría «ese plan no tiene
  // actividades», que es falso, y quien lo lea concluiría que no hay nada que
  // hacer. El plan simplemente no es suyo.
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.ok(!JSON.stringify(r.body || {}).includes("ACTIVIDAD SOLO DE B"),
    "la descripción de la actividad de B no puede venir en la respuesta");
});

test("y cada empresa lee las suyas, con su avance", async () => {
  const plan = await call("POST", "/sst/plans", DE_A, { year: 2038 });
  await call("POST", `/sst/plans/${plan.body.id}/activities`, DE_A,
    { description: "Capacitación propia", phva: "HACER" });

  const r = await call("GET", `/sst/plans/${plan.body.id}/activities`, DE_A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.activities.length, 1);
  assert.equal(r.body.activities[0].description, "Capacitación propia");
  // El avance viene en `avance_pct`. Lo afirmo acá porque la pantalla lo lee
  // con ese nombre, y yo lo había escrito como `percent` de memoria: un campo
  // con otro nombre es una pantalla que muestra un guion y no falla.
  assert.ok("avance_pct" in r.body.progress,
    `el avance se llama avance_pct: ${JSON.stringify(r.body.progress)}`);
});
