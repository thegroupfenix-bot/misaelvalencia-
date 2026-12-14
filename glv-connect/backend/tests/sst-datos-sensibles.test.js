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
  // El usuario va igual que en la ruta: sin él el alcance falla cerrado.
  const r = sst.upcomingExpirations(400, { id: ADMIN_ID, username: "sens_admin", role: "SUPER_ADMIN" });
  const mio = r.examenes.find(e => e.person_name === NOMBRE);
  assert.ok(mio,
    "el nombre tiene que llegar descifrado al tablero: " +
    JSON.stringify(r.examenes.slice(0, 3)));
});

// ─── GOS-52 · El reporte del accidente a la ARL ─────────────────────────────
//
// `POST /sst/incidents` avisaba «el reporte a la aseguradora de riesgos
// laborales vence en 2 días hábiles», y las tres columnas para cerrar ese ciclo
// —furat_sent, furat_sent_at, furat_reference— aparecían UNA sola vez en todo el
// repositorio: en el CREATE TABLE.
//
// El sistema avisaba de un plazo legal y no tenía dónde registrar que se
// cumplió. Al día siguiente nadie podía saber cuáles ya se habían reportado.

async function accidente(cuando, tipo = "ACCIDENTE") {
  const r = await call("POST", "/sst/incidents", {
    incident_type: tipo, occurred_at: cuando,
    location: "Patio", description: "Golpe durante el estibado",
    person_name: NOMBRE, person_document: DOCUMENTO,
    injury_type: "Contusión", body_part: "Pie izquierdo", lost_days: 3,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

test("GOS-52: registrar el FURAT deja la referencia con la que se demuestra", async () => {
  const id = await accidente("2026-11-25");

  // Antes: 0 para siempre, sin forma de cambiarlo.
  assert.equal(db.prepare("SELECT furat_sent FROM sst_incidents WHERE id = ?")
                 .get(id).furat_sent, 0);

  const r = await call("POST", `/sst/incidents/${id}/furat`,
    { reference: "ARL-FURAT-2026-55123", sent_at: "2026-11-26" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare("SELECT * FROM sst_incidents WHERE id = ?").get(id);
  assert.equal(fila.furat_sent, 1);
  assert.equal(fila.furat_reference, "ARL-FURAT-2026-55123");
  assert.equal(fila.furat_sent_at, "2026-11-26");
  assert.equal(r.body.dias_corridos, 1);
});

test("sin la referencia de la ARL no se puede decir que se envió", async () => {
  // Es el dato que pide un inspector. Decir «ya lo mandé» sin número no se
  // puede demostrar ante nadie.
  const id = await accidente("2026-11-20");
  const r = await call("POST", `/sst/incidents/${id}/furat`, {});
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "REFERENCIA_REQUERIDA");
  assert.equal(db.prepare("SELECT furat_sent FROM sst_incidents WHERE id = ?")
                 .get(id).furat_sent, 0);
});

test("un accidente ya reportado no se vuelve a reportar encima", async () => {
  // Un segundo reporte del mismo hecho no reemplaza al primero: si hubo
  // corrección, va con la ARL. Sobreescribir la referencia borraría el número
  // con el que se demuestra el reporte que sí se hizo en plazo.
  const id = await accidente("2026-11-18");
  await call("POST", `/sst/incidents/${id}/furat`, { reference: "ARL-PRIMERO" });
  const otra = await call("POST", `/sst/incidents/${id}/furat`, { reference: "ARL-SEGUNDO" });
  assert.equal(otra.status, 409);
  assert.equal(otra.body.error, "YA_REPORTADO");
  assert.equal(db.prepare("SELECT furat_reference FROM sst_incidents WHERE id = ?")
                 .get(id).furat_reference, "ARL-PRIMERO");
});

test("lo que falta por reportar se puede consultar, del más viejo primero", async () => {
  // La pregunta de quien tiene que ponerse al día, que no se podía hacer.
  const viejo = await accidente("2026-10-01");
  const nuevo = await accidente("2026-12-01");

  const r = await call("GET", "/sst/furat/pendientes");
  assert.equal(r.status, 200);
  const ids = r.body.pendientes.map(p => p.id);
  assert.ok(ids.includes(viejo) && ids.includes(nuevo));
  assert.ok(ids.indexOf(viejo) < ids.indexOf(nuevo),
    "el más viejo va primero: es el que más urge");

  // Y trae los días corridos para ordenar por urgencia.
  const delViejo = r.body.pendientes.find(p => p.id === viejo);
  assert.ok(delViejo.dias_corridos > 0);

  // GOS-61 · Y AHORA TRAE LA FECHA DE VENCIMIENTO, NO UNA NOTA QUE SE DISCULPA
  //
  // Acá se exigía una `nota` que decía que los días eran CORRIDOS y que los
  // hábiles necesitaban un calendario de festivos que el sistema no tenía. Ese
  // era el marcador honesto de GOS-52; el calendario existe desde GOS-61, así
  // que lo que hay que exigir es la fecha.
  //
  // El 1 de octubre de 2026 es jueves: dos días hábiles son el viernes 2 y el
  // lunes 5. Contado en días corridos habría dado el sábado 3, que no es un
  // plazo: es una fecha legal inventada.
  assert.equal(delViejo.vence_el, "2026-10-05");
  assert.equal(delViejo.vencido, true, "un accidente de octubre ya venció");
  assert.ok(delViejo.habiles_restantes < 0,
    "el retraso se dice en días hábiles negativos, no en null");
  assert.equal(delViejo.nota, undefined,
    "la nota que avisaba de su propia imprecisión ya no hace falta");

  // Un reportado sale de la lista.
  await call("POST", `/sst/incidents/${viejo}/furat`, { reference: "ARL-YA" });
  const r2 = await call("GET", "/sst/furat/pendientes");
  assert.ok(!r2.body.pendientes.map(p => p.id).includes(viejo));
});

test("reportar un «incidente» en FURAT se registra, pero avisa", async () => {
  // El FURAT es el Formato Único de Reporte de ACCIDENTE de trabajo: un
  // incidente sin lesión no se reporta ahí. Se avisa en vez de bloquear porque
  // el alcance exacto es regulatorio y no tengo la norma a la vista; bloquear
  // por una regla que no puedo citar sería peor.
  const id = await accidente("2026-11-10", "INCIDENTE");
  const r = await call("POST", `/sst/incidents/${id}/furat`, { reference: "ARL-INC" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.aviso, /ACCIDENTE de trabajo/);
  assert.equal(db.prepare("SELECT furat_sent FROM sst_incidents WHERE id = ?")
                 .get(id).furat_sent, 1, "se registra igual: el envío ocurrió");

  // Y un incidente no aparece en los pendientes, porque no es reportable.
  const otro = await accidente("2026-11-11", "INCIDENTE");
  const p = await call("GET", "/sst/furat/pendientes");
  assert.ok(!p.body.pendientes.map(x => x.id).includes(otro));
});

test("la bitácora del FURAT guarda la referencia y NO los datos de la persona", async () => {
  const id = await accidente("2026-11-05");
  await call("POST", `/sst/incidents/${id}/furat`, { reference: "ARL-BITACORA-1" });

  const fila = db.prepare(`SELECT details FROM audit_log
    WHERE action = 'SST_FURAT_REPORTADO' ORDER BY id DESC LIMIT 1`).get();
  assert.ok(fila);
  const texto = String(fila.details || "");
  assert.match(texto, /ARL-BITACORA-1/,
    "la referencia sí: es con lo que se demuestra ante un inspector");
  for (const dato of [DOCUMENTO, "1098765432", "Restrepo"]) {
    assert.ok(!texto.includes(dato),
      `la bitácora guardó un dato personal de la persona lesionada: ${dato}`);
  }
});

// ─── GOS-55 · La acción correctiva tiene que tener dueño ────────────────────
//
// EL DEFECTO
//
// `sst_incidents.finding_id` y `sst_inspection_items.finding_id` existen, con
// su clave externa a `mg_findings`, y NADIE las escribía: `grep "finding_id"`
// sobre routes/ y services/ daba cero.
//
// La investigación de un accidente guarda causas y acciones como TEXTO LIBRE y
// pone el estado en INVESTIGADO. Y ahí se acaba: esa acción no tiene
// responsable, no tiene plazo y nadie verifica que sirvió.
//
// `mg_findings` existe precisamente para eso, y `closeFinding` se niega a
// cerrar un hallazgo sin causa raíz, acción y verificación de eficacia. La
// columna que une las dos cosas estaba puesta y vacía.
//
// La cadena era: accidente -> investigación -> prosa. Lo que la norma pide es
// accidente -> investigación -> acción con dueño y plazo -> verificación.

// GOS-157 · El hallazgo se siembra CON empresa.
//
// Sembraba `organization_id` en NULL, y pasaba porque la consulta que lo busca
// no miraba la empresa —y eso era una fuga: se ligaba el accidente de una
// empresa al hallazgo de otra—. Al acotarla, estas cuatro pruebas quedaron
// rojas por el ARNÉS y no por el sistema.
//
// Es la novena vez en este proyecto que el arnés es menos realista que el
// sistema. El arreglo nunca es aflojar la consulta: ningún hallazgo real nace
// sin empresa, porque lo levanta una persona que trabaja en una.
function hallazgo(codigo) {
  return db.prepare(`INSERT INTO mg_findings
    (finding_code, source, finding_type, description, status, organization_id)
    VALUES (?, 'SST', 'NC_MENOR', 'Acción correctiva del accidente', 'ABIERTO',
            (SELECT id FROM organizations WHERE code = 'GLV'))`)
    .run(codigo).lastInsertRowid;
}

test("GOS-55: investigar sin hallazgo avisa de que la acción no tiene dueño", async () => {
  const id = await accidente("2026-11-28");
  const r = await call("PATCH", `/sst/incidents/${id}/investigate`, {
    immediate_causes: "Piso mojado sin señalizar",
    basic_causes: "No hay inspección de orden y aseo en el turno de la noche",
    actions: "Implementar ronda de aseo nocturna",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.aviso, /no tiene responsable ni plazo/i,
    "sin hallazgo la acción correctiva es texto: nadie la debe ni la vence");

  // La investigación SÍ queda registrada: no se bloquea por el aviso.
  const fila = db.prepare("SELECT status, actions FROM sst_incidents WHERE id = ?").get(id);
  assert.equal(fila.status, "INVESTIGADO");
  assert.equal(fila.actions, "Implementar ronda de aseo nocturna");
});

test("ligar el hallazgo le da dueño y plazo a la acción, y el aviso desaparece", async () => {
  const id = await accidente("2026-11-27");
  const h = hallazgo("HAL-SST-001");

  const lig = await call("PATCH", `/sst/incidents/${id}/finding`, { finding_id: h });
  assert.equal(lig.status, 200, JSON.stringify(lig.body));
  assert.equal(lig.body.finding_code, "HAL-SST-001");
  assert.equal(db.prepare("SELECT finding_id FROM sst_incidents WHERE id = ?").get(id)
                 .finding_id, h);

  // Y ahora investigar no avisa: la acción ya tiene dónde vivir.
  const r = await call("PATCH", `/sst/incidents/${id}/investigate`, {
    immediate_causes: "c", basic_causes: "b", actions: "a" });
  assert.equal(r.status, 200);
  assert.equal(r.body.aviso, undefined,
    "un aviso que sale siempre se aprende a ignorar: con el hallazgo ligado no hay nada que avisar");
});

test("un hallazgo que no existe no se liga", async () => {
  const id = await accidente("2026-11-26");
  const r = await call("PATCH", `/sst/incidents/${id}/finding`, { finding_id: 999999 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "HALLAZGO_NO_EXISTE");
  assert.equal(db.prepare("SELECT finding_id FROM sst_incidents WHERE id = ?").get(id)
                 .finding_id, null);

  // Y sin decir cuál, tampoco.
  const sin = await call("PATCH", `/sst/incidents/${id}/finding`, {});
  assert.equal(sin.body.error, "FINDING_ID_REQUERIDO");
});

test("un accidente ya ligado no se repunta a otro hallazgo", async () => {
  // Cambiarlo dejaría al primer hallazgo sin el hecho que lo originó. Si la
  // acción correctiva cambió, eso se registra EN el hallazgo, que para eso
  // tiene causa raíz y verificación de eficacia.
  const id = await accidente("2026-11-24");
  const a = hallazgo("HAL-SST-A");
  const b = hallazgo("HAL-SST-B");
  await call("PATCH", `/sst/incidents/${id}/finding`, { finding_id: a });

  const r = await call("PATCH", `/sst/incidents/${id}/finding`, { finding_id: b });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "YA_TIENE_HALLAZGO");
  assert.equal(r.body.finding_code, "HAL-SST-A");
  assert.equal(db.prepare("SELECT finding_id FROM sst_incidents WHERE id = ?").get(id)
                 .finding_id, a, "conserva el primero");

  // Ligarlo al MISMO no es un error: es idempotente.
  assert.equal((await call("PATCH", `/sst/incidents/${id}/finding`,
    { finding_id: a })).status, 200);
});

test("los accidentes investigados sin hallazgo se pueden listar", async () => {
  // La pregunta que hace quien responde por el sistema de gestión ante una
  // auditoría, y que no se podía hacer.
  const huerfano = await accidente("2026-11-23");
  await call("PATCH", `/sst/incidents/${huerfano}/investigate`, {
    immediate_causes: "c", basic_causes: "b", actions: "queda en prosa" });

  const conDueno = await accidente("2026-11-22");
  await call("PATCH", `/sst/incidents/${conDueno}/finding`,
    { finding_id: hallazgo("HAL-SST-C") });
  await call("PATCH", `/sst/incidents/${conDueno}/investigate`, {
    immediate_causes: "c", basic_causes: "b", actions: "con dueño" });

  const r = await call("GET", "/sst/incidents/sin-hallazgo");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.pendientes.map(p => p.id);
  assert.ok(ids.includes(huerfano), "el que no tiene dueño tiene que salir");
  assert.ok(!ids.includes(conDueno), "y el que sí lo tiene, no");

  // Y trae qué hacer, con la ruta exacta: el aviso sirve si dice el siguiente paso.
  const p = r.body.pendientes.find(x => x.id === huerfano);
  assert.match(p.nota, /responsable ni plazo/i);
  assert.match(p.nota, new RegExp(`/sst/incidents/${huerfano}/finding`));
});

test("un ítem de inspección también puede ligar su hallazgo", async () => {
  // La misma columna vacía estaba en sst_inspection_items, y se arregla con el
  // mismo ayudante: una inspección que encuentra algo y no genera hallazgo deja
  // el hallazgo en el papel de la inspección y en ninguna parte más.
  const insp = db.prepare(`INSERT INTO sst_inspections
    (inspection_code, inspection_type, performed_at, organization_id)
    VALUES ('INS-SST-1', 'LOCATIVA', '2026-11-20', (SELECT id FROM organizations WHERE code = 'GLV'))`).run().lastInsertRowid;
  const item = db.prepare(`INSERT INTO sst_inspection_items
    (inspection_id, item, result) VALUES (?, 'Extintores vigentes', 'NO_CONFORME')`)
    .run(insp).lastInsertRowid;

  const h = hallazgo("HAL-SST-INSP");
  const r = await call("PATCH", `/sst/inspection-items/${item}/finding`, { finding_id: h });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT finding_id FROM sst_inspection_items WHERE id = ?")
                 .get(item).finding_id, h);
});
