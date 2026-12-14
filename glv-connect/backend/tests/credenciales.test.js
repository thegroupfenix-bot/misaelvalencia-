"use strict";
// GOS-62 · Credenciales profesionales.
//
// LO QUE ESTO PROTEGE
//
// `animalHealth` recibía el número de tarjeta profesional en el CUERPO de la
// petición y lo escribía en el dictamen sin comprobar nada. El dictamen es el
// papel con el que un lote embarca: un dígito mal copiado viajaba al documento
// y nadie podía comprobar después que esa licencia existiera.
//
// La pieza que hace que esto sirva es UNA: la verificación por otra persona.
// Sin ella, registrar la credencial solo cambia dónde se teclea el número.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-credenciales";

const db = require("../db/database");
const cred = require("../services/credentials");

let seq = 0;
function usuario(nombre, rol, { org = null } = {}) {
  const oid = org ?? db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, oid)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const VET      = usuario("cred_vet", "VETERINARIO");
const DIRECCION = usuario("cred_dir", "SUPER_ADMIN");
const OPERARIO = usuario("cred_oper", "OPERADOR");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/credentials", require("../routes/credentials"));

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

test("los catálogos vienen del servidor y distinguen lo que habilita", async () => {
  // La lista no se escribe en el frontend. Una lista copiada se separa de la
  // que valida, y eso dejó dos tercios de los hallazgos sin gravedad
  // reconocida antes de GOS-50.
  const r = await call("GET", "/credentials/catalogs", OPERARIO);
  assert.equal(r.status, 200);
  const tp = r.body.kinds.find(k => k.code === "TARJETA_PROFESIONAL");
  assert.equal(tp.habilita, 1, "la tarjeta profesional habilita a firmar");
  const cert = r.body.kinds.find(k => k.code === "CERTIFICADO");
  assert.equal(cert.habilita, 0, "un curso acredita, no habilita");
  assert.ok(r.body.disciplines.some(d => d.code === "ZOOTECNIA"),
    "el dueño nombró a los zootecnistas: la disciplina tiene que estar");
});

test("cualquiera registra la suya propia, sin pedir nivel", async () => {
  // A propósito sin puerta: si hubiera que tener nivel para registrar su propia
  // tarjeta, no se registraría, y el número seguiría tecleándose a mano en cada
  // dictamen. Que es el defecto que este módulo cierra.
  const r = await call("POST", "/credentials", VET, {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario", number: "MV-77001",
    issuing_authority: "COMVEZCOL" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.verificada, false,
    "nunca nace verificada: registrar y verificar son dos actos distintos");
  assert.match(r.body.aviso, /SIN el soporte/);
});

test("el título es obligatorio porque el tipo solo no dice nada", async () => {
  const r = await call("POST", "/credentials", VET, {
    kind: "CERTIFICADO", title: "x" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "TITULO_REQUERIDO");
  assert.equal(typeof r.body.detail, "string");
});

test("nadie registra una credencial a nombre de otro sin la puerta alta", async () => {
  // Registrar a nombre de otro es afirmar algo sobre un tercero.
  const r = await call("POST", "/credentials", OPERARIO, {
    user_id: VET.id, kind: "CERTIFICADO", title: "Curso inventado" });
  assert.equal(r.status, 403);
  assert.match(r.body.detail, /a nombre de otra persona/);
});

test("NADIE VERIFICA SU PROPIA CREDENCIAL", async () => {
  // Lo encontré probando el servicio: el veterinario podía verificar su propia
  // tarjeta. No es una verificación, es la misma persona afirmando dos veces lo
  // mismo, y el efecto sería peor que no verificar nada: `sirve_para_firmar` se
  // pondría en verdadero y el dictamen saldría presentando como comprobada una
  // licencia que nadie miró.
  const propia = await call("POST", "/credentials", DIRECCION, {
    kind: "TARJETA_PROFESIONAL", discipline: "AUDITORIA",
    title: "Auditor", number: "AU-1" });
  assert.equal(propia.status, 200, JSON.stringify(propia.body));

  const r = await call("POST", `/credentials/${propia.body.id}/verificar`,
    DIRECCION, { note: "la miré yo mismo y está bien" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "NO_SE_AUTOVERIFICA");
});

test("la verificación exige decir contra qué, y no se repite", async () => {
  const c = await call("POST", "/credentials", VET, {
    kind: "TARJETA_EXPERTO", discipline: "ZOOTECNIA",
    title: "Experto en nutrición animal", number: "ZO-5" });

  // Sin constancia: una verificación sin decir contra qué es una firma en
  // blanco, y dentro de dos años nadie sabrá qué se comprobó.
  const sinNota = await call("POST", `/credentials/${c.body.id}/verificar`,
    DIRECCION, {});
  assert.equal(sinNota.status, 400);
  assert.equal(sinNota.body.error, "CONSTANCIA_REQUERIDA");

  const ok = await call("POST", `/credentials/${c.body.id}/verificar`,
    DIRECCION, { note: "cotejado con el original físico" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.match(ok.body.aviso, /Usted respondió por ella/);

  // Y no se reescribe: reescribir una verificación borra quién respondió.
  const otra = await call("POST", `/credentials/${c.body.id}/verificar`,
    DIRECCION, { note: "otra vez" });
  assert.equal(otra.status, 400);
  assert.equal(otra.body.error, "YA_VERIFICADA");
});

test("un operario no puede verificar nada", async () => {
  const c = await call("POST", "/credentials", VET, {
    kind: "CERTIFICADO", title: "Curso de manejo de carga", number: "CC-9" });
  const r = await call("POST", `/credentials/${c.body.id}/verificar`,
    OPERARIO, { note: "yo digo que sí" });
  assert.ok(r.status === 403 || r.status === 401, `dio ${r.status}`);
});

test("sin verificar no habilita a firmar, y la respuesta dice POR QUÉ no", async () => {
  // El motivo separado importa: «falta el número» y «está sin verificar» se
  // arreglan de formas distintas, y un aviso que los junta no le dice a nadie
  // qué hacer.
  const nuevo = usuario("cred_vet2", "VETERINARIO");
  await call("POST", "/credentials", nuevo, {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario", number: "MV-88002" });

  const antes = await call("GET",
    "/credentials/puedo-firmar?disciplina=MEDICINA_VETERINARIA", nuevo);
  assert.equal(antes.body.puede, false);
  assert.equal(antes.body.motivo, "SIN_VERIFICAR");
  assert.match(antes.body.detalle, /NADIE la ha verificado/);

  const mias = await call("GET", "/credentials/mias", nuevo);
  const c = mias.body.credenciales.find(x => x.number === "MV-88002");
  await call("POST", `/credentials/${c.id}/verificar`, DIRECCION,
    { note: "consultado en el registro del COMVEZCOL" });

  const despues = await call("GET",
    "/credentials/puedo-firmar?disciplina=MEDICINA_VETERINARIA", nuevo);
  assert.equal(despues.body.puede, true);
  assert.equal(despues.body.credencial.number, "MV-88002");
  assert.equal(despues.body.credencial.sirve_para_firmar, true);
});

test("una credencial vencida no habilita, y lo dice", async () => {
  const quien = usuario("cred_aud", "SUPER_ADMIN");
  const c = await call("POST", "/credentials", quien, {
    kind: "LICENCIA_SST", discipline: "SST", title: "Licencia SST",
    number: "SST-1", valid_until: "2020-01-01" });
  const mias = await call("GET", "/credentials/mias", quien);
  const id = mias.body.credenciales.find(x => x.number === "SST-1").id;
  await call("POST", `/credentials/${id}/verificar`, DIRECCION,
    { note: "cotejado con el original" });

  const r = await call("GET", "/credentials/puedo-firmar?disciplina=SST", quien);
  assert.equal(r.body.puede, false);
  assert.equal(r.body.motivo, "VENCIDA");
  assert.match(r.body.detalle, /vencida desde el 2020-01-01/);
});

test("una credencial sin fecha de vencimiento NO se trata como vencida", async () => {
  // Una tarjeta profesional colombiana no caduca. Si el sistema tratara el NULL
  // como vencido, ningún veterinario podría firmar nunca; si inventara una
  // fecha, avisaría de un vencimiento que no existe. Las dos cosas son errores
  // y van en direcciones opuestas.
  const mias = await call("GET", "/credentials/mias", VET);
  const tp = mias.body.credenciales.find(x => x.number === "MV-77001");
  assert.equal(tp.valid_until, null);
  assert.equal(tp.vencida, false);
});

test("el menú crece desde la pantalla, y lo nuevo entra marcado", async () => {
  // El dueño: «agregar otro si este no aparece en el menú, que se pueda
  // agregar, así el sistema va tomando esos nuevos datos para una
  // actualización». Entra como PROPUESTO: usable desde ya, pero marcado, para
  // que un dato suelto no se vuelva categoría oficial.
  const r = await call("POST", "/credentials/catalogs/kind", VET, {
    code: "tarjeta basc", label: "Tarjeta BASC", habilita: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.code, "TARJETA_BASC", "el código se normaliza");
  assert.equal(r.body.status, "PROPUESTO");

  const cat = await call("GET", "/credentials/catalogs", VET);
  const nuevo = cat.body.kinds.find(k => k.code === "TARJETA_BASC");
  assert.equal(nuevo.status, "PROPUESTO");

  // Y se puede usar ya: si no, la persona se queda sin registrar su papel
  // esperando que alguien le abra la categoría.
  const uso = await call("POST", "/credentials", VET, {
    kind: "TARJETA_BASC", title: "Tarjeta BASC de seguridad", number: "BASC-3" });
  assert.equal(uso.status, 200, JSON.stringify(uso.body));

  // Dirección lo vuelve oficial.
  const ok = await call("POST", "/credentials/catalogs/kind/TARJETA_BASC/estado",
    DIRECCION, { status: "ACTIVO" });
  assert.equal(ok.status, 200);
  const cat2 = await call("GET", "/credentials/catalogs", VET);
  assert.equal(cat2.body.kinds.find(k => k.code === "TARJETA_BASC").status, "ACTIVO");
});

test("un operario no vuelve oficial una categoría propuesta", async () => {
  await call("POST", "/credentials/catalogs/discipline", OPERARIO,
    { code: "CALIDAD", label: "Calidad" });
  const r = await call("POST", "/credentials/catalogs/discipline/CALIDAD/estado",
    OPERARIO, { status: "ACTIVO" });
  assert.ok(r.status === 403 || r.status === 401, `dio ${r.status}`);
});

test("una credencial de otra empresa del grupo no se ve ni se verifica", async () => {
  // Es la frontera que GOS-56 cerró en SST y vale igual acá: verificar la
  // credencial de alguien de otra empresa sería atestiguar sobre una persona
  // que no es de la suya.
  const otra = db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES ('CRDX','Otra','Otra SAS','CLIENTE','COP')`).run().lastInsertRowid;
  const ajeno = usuario("cred_ajeno", "VETERINARIO", { org: otra });
  const c = await call("POST", "/credentials", ajeno, {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario", number: "MV-OTRA" });
  assert.equal(c.status, 200, JSON.stringify(c.body));

  const vista = await call("GET", `/credentials/de/${ajeno.id}`, DIRECCION);
  assert.deepEqual(vista.body.credenciales, [],
    "dirección de GLV no ve las credenciales de otra empresa del grupo");

  const r = await call("POST", `/credentials/${c.body.id}/verificar`, DIRECCION,
    { note: "cotejado con el original" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "NO_DISPONIBLE");
  // Y no se distingue «no existe» de «es de otra empresa»: distinguirlas diría
  // qué ids existen en las otras empresas.
  assert.match(r.body.detail, /no existe o no es de su organización/);
});

test("el mismo número no se registra dos veces para la misma persona", async () => {
  const r = await call("POST", "/credentials", VET, {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario otra vez", number: "MV-77001" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "YA_REGISTRADA");
});

test("la baja exige motivo y saca la credencial de lo que habilita", async () => {
  const quien = usuario("cred_baja", "ZOOTECNISTA");
  const c = await call("POST", "/credentials", quien, {
    kind: "TARJETA_PROFESIONAL", discipline: "ZOOTECNIA",
    title: "Zootecnista", number: "ZT-1" });
  const mias = await call("GET", "/credentials/mias", quien);
  const id = mias.body.credenciales.find(x => x.number === "ZT-1").id;
  await call("POST", `/credentials/${id}/verificar`, DIRECCION,
    { note: "cotejado con el original" });
  assert.equal((await call("GET",
    "/credentials/puedo-firmar?disciplina=ZOOTECNIA", quien)).body.puede, true);

  const sinMotivo = await call("POST", `/credentials/${id}/baja`, DIRECCION, {});
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO");

  const baja = await call("POST", `/credentials/${id}/baja`, DIRECCION,
    { reason: "el gremio reportó la tarjeta como suspendida" });
  assert.equal(baja.status, 200);
  assert.equal((await call("GET",
    "/credentials/puedo-firmar?disciplina=ZOOTECNIA", quien)).body.puede, false);
});

// ─── El enganche con el dictamen veterinario ────────────────────────────────

test("el dictamen toma la licencia de la credencial verificada, no del cuerpo", async () => {
  // ESTE ES EL DEFECTO QUE TODO ESTO CIERRA
  //
  // `animalHealth` recibía `licenseNumber` por el cuerpo y lo escribía tal
  // cual. Ahora, si hay credencial verificada, el número sale de ahí —y aunque
  // quien llame mande otro en el cuerpo, gana el registrado—.
  const vet = usuario("cred_dict", "VETERINARIO");
  const c = await call("POST", "/credentials", vet, {
    kind: "TARJETA_PROFESIONAL", discipline: "MEDICINA_VETERINARIA",
    title: "Médico Veterinario", number: "MV-REAL" });
  const mias = await call("GET", "/credentials/mias", vet);
  const id = mias.body.credenciales.find(x => x.number === "MV-REAL").id;
  await call("POST", `/credentials/${id}/verificar`, DIRECCION,
    { note: "consultado en el registro del COMVEZCOL" });

  const h = cred.habilitanteDe(vet.id, "MEDICINA_VETERINARIA");
  assert.equal(h.ok, true);
  assert.equal(h.credencial.number, "MV-REAL");

  const lot = db.prepare(`INSERT INTO animal_lots
    (lot_code, species_code, head_count, created_by, organization_id)
    VALUES ('LOT-CRED','BOV',10,?,
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(vet.id, vet.id).lastInsertRowid;

  const ah = require("../services/animalHealth");
  const r = ah.assessFitness({
    lotId: lot,
    assessments: [{ tag: "A1", fit: true }],
    // Un número DISTINTO en el cuerpo: tiene que perder contra el registrado.
    licenseNumber: "MV-TECLEADO-MAL",
    userId: vet.id,
  });

  assert.equal(r.licencia, "MV-REAL",
    "el número del cuerpo no puede ganarle a la credencial verificada: es " +
    "justo el camino por el que un dígito mal copiado llegaba al documento");
  assert.equal(r.licencia_verificada, true);

  const fila = db.prepare(
    `SELECT license_number FROM vet_inspections WHERE lot_id = ?`).get(lot);
  assert.equal(fila.license_number, "MV-REAL",
    "y lo guardado tiene que ser el número verificado, no el declarado");
});

test("sin credencial, el dictamen se registra igual pero DICE que no se comprobó", async () => {
  // No se bloquea. Si una credencial vencida o ausente debe impedir firmar un
  // dictamen es una regla del negocio y no la tengo: está anotada como pregunta
  // para el dueño. Bloquear por una regla que no puedo citar dejaría un
  // embarque sin dictamen, que es peor que un dictamen con un aviso.
  const vet = usuario("cred_sin", "VETERINARIO");
  const lot = db.prepare(`INSERT INTO animal_lots
    (lot_code, species_code, head_count, created_by, organization_id)
    VALUES ('LOT-SIN','BOV',5,?,
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(vet.id, vet.id).lastInsertRowid;

  const ah = require("../services/animalHealth");
  const r = ah.assessFitness({
    lotId: lot, assessments: [{ tag: "B1", fit: true }],
    licenseNumber: "MV-DECLARADO",
    userId: vet.id,
  });

  assert.equal(r.licencia, "MV-DECLARADO", "no se pierde lo declarado");
  assert.equal(r.licencia_verificada, false);
  assert.match(r.aviso, /TAL COMO SE DECLARÓ/);
  assert.match(r.aviso, /No tiene registrada/);
  assert.ok(r.inspection_id, "el dictamen se registra igual");
});
