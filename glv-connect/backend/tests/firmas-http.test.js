"use strict";
// Firmas por HTTP: los dos caminos que el dueño pidió.
//
//   «Al ser en línea debemos facilitar que en la celda de firma aparezca dónde
//    ingresar el identificador o autenticarse ahí mismo, en ese formato en
//    línea. Pero también que el funcionario generador pueda enviarlo al
//    coordinador o jefe en turno vía ERP interna; éste abre el mensaje, que es
//    el formato, y lo firma, el cual vuelve al funcionario firmado y
//    autenticado.»
//
// EL AGUJERO QUE ESTAS PRUEBAS FIJAN, Y ERA MÍO
//
// La primera versión del servicio recibía `reauthAt` del CUERPO de la petición.
// Cualquiera mandaba la hora actual y se saltaba la reautenticación entera: la
// guarda existía y no guardaba nada.
//
// Es el mismo defecto que este módulo vino a cerrar —confiarle al cliente un
// dato que debe PROBAR algo— un nivel más arriba. Arreglé el nombre del
// firmante y dejé que el cliente afirmara haber escrito su contraseña.
//
// Lo encontré al escribir la ruta: cuando tuve que decidir de dónde salía ese
// campo, se vio que no salía de ninguna parte.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-firmas-http";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const db = require("../db/database");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/firmas", require("../routes/firmas"));

describe("Firmas por HTTP", () => {

let server, base;
const CLAVE = "Firmar1234!";
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

let n = 0;
function usuario(rol, cargo = null) {
  const u = `fh_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,position,
     first_login,profile_completed)
    VALUES (?,?,?,?,?,1,?,?,0,1)`)
    .run(u, bcrypt.hashSync(CLAVE, 10), rol, `Persona ${n}`, `${u}@t.glv`, ORG, cargo)
    .lastInsertRowid;
  const token = jwt.sign({ id, username: u, role: rol }, process.env.JWT_SECRET,
                         { expiresIn: "1h" });
  return { id, role: rol, name: `Persona ${n}`, token };
}

let permisoSeq = 0;
const permiso = () => db.prepare(`INSERT INTO sst_work_permits
    (permit_number, permit_type, task, valid_from, valid_until, status)
  VALUES (?, 'ALTURAS', 'Soldadura', '2026-01-01', '2026-12-31', 'ABIERTO')`)
  .run(`PTH-${++permisoSeq}`).lastInsertRowid;

before(() => new Promise(r => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function call(method, path, user, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json",
               ...(user ? { Cookie: `glv_token=${user.token}` } : {}) },
    ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

// ─── 1 · Autenticarse en la celda de firma ──────────────────────────────────

test("sin cookie no se puede ni reautenticar ni firmar", async () => {
  assert.equal((await call("POST", "/firmas/reauth", null, { password: CLAVE })).status, 401);
  assert.equal((await call("POST", "/firmas/firmar", null, {})).status, 401);
});

test("la contraseña correcta registra la reautenticación", async () => {
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const r = await call("POST", "/firmas/reauth", dir, { password: CLAVE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.vigencia_minutos, 5);

  const fila = db.prepare("SELECT at FROM sig_reauth WHERE user_id = ?").get(dir.id);
  assert.ok(fila, "tiene que quedar en el SERVIDOR, no en el cliente");
});

test("la contraseña incorrecta no registra nada y queda en auditoría", async () => {
  const dir = usuario("DIRECTOR");
  const r = await call("POST", "/firmas/reauth", dir, { password: "la-que-no-es" });
  assert.equal(r.status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sig_reauth WHERE user_id = ?")
    .get(dir.id).n, 0);
  // Alguien escribiendo mal la contraseña una vez al firmar es un dedo; diez
  // veces sobre documentos distintos es otra cosa, y hay que poder verlo.
  assert.ok(db.prepare(
    "SELECT 1 FROM audit_log WHERE action = 'FIRMA_REAUTENTICACION_FALLIDA' LIMIT 1").get());
});

test("mandar la hora en el cuerpo NO vale como reautenticarse", async () => {
  // El agujero que tenía mi primera versión.
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const r = await call("POST", "/firmas/firmar", dir, {
    entity_type: "sst_work_permit", entity_id: permiso(), cargo: "DIRECTOR",
    document_hash: "h", reauth_at: new Date().toISOString(),
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "REAUTENTICACION_REQUERIDA");
});

test("reautenticarse y firmar en el mismo formato", async () => {
  // El camino que el dueño describió: la celda de firma pide la contraseña y
  // firma ahí mismo.
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const id = permiso();

  assert.equal((await call("POST", "/firmas/reauth", dir,
    { password: CLAVE, entity_type: "sst_work_permit", entity_id: id })).status, 200);

  const r = await call("POST", "/firmas/firmar", dir, {
    entity_type: "sst_work_permit", entity_id: id, cargo: "DIRECTOR",
    document_hash: "h", latitude: 10.96, longitude: -74.79,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.firmante, dir.name);
  assert.equal(r.body.cargo_verificado, true);
});

test("la confirmación dada para un documento no sirve para otro", async () => {
  // Sin alcance, escribir la contraseña para firmar un recibo de caja serviría
  // para firmar un permiso de alturas en los cinco minutos siguientes.
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const a = permiso();
  const b = permiso();
  await call("POST", "/firmas/reauth", dir,
    { password: CLAVE, entity_type: "sst_work_permit", entity_id: a });

  const otro = await call("POST", "/firmas/firmar", dir, {
    entity_type: "sst_work_permit", entity_id: b, cargo: "DIRECTOR", document_hash: "h" });
  assert.equal(otro.status, 400);
  assert.equal(otro.body.error, "REAUTENTICACION_REQUERIDA");
});

// ─── 2 · Mandar a firmar por el ERP ─────────────────────────────────────────

test("el generador manda el documento al jefe de turno", async () => {
  const generador = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const id = permiso();

  const r = await call("POST", "/firmas/pedir", generador, {
    entity_type: "sst_work_permit", entity_id: id,
    requested_role: "Jefe de Turno", requested_to: jefe.id,
    document_hash: "h-envio", message: "Andamio del muelle 3",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.para, jefe.name);

  // Le llega a su bandeja, y la bandeja sale del token: nadie ve lo que le
  // toca firmar a otro.
  const bandeja = await call("GET", "/firmas/pendientes", jefe);
  assert.equal(bandeja.status, 200);
  assert.equal(bandeja.body.pendientes.length, 1);
  assert.equal(bandeja.body.pendientes[0].requested_by_name, generador.name);

  const ajena = await call("GET", "/firmas/pendientes", generador);
  assert.equal(ajena.body.pendientes.length, 0, "el generador no ve lo del jefe");
});

test("el doble clic del generador no llena la bandeja del jefe", async () => {
  const generador = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const id = permiso();
  const cuerpo = { entity_type: "sst_work_permit", entity_id: id,
                   requested_role: "Jefe de Turno", requested_to: jefe.id,
                   document_hash: "h-doble" };

  const a = await call("POST", "/firmas/pedir", generador, cuerpo);
  const b = await call("POST", "/firmas/pedir", generador, cuerpo);
  assert.equal(a.status, 201);
  assert.equal(b.status, 200, "la segunda devuelve la que ya estaba");
  assert.equal(b.body.duplicada, true);
  assert.equal(b.body.id, a.body.id);
  assert.equal((await call("GET", "/firmas/pendientes", jefe)).body.pendientes.length, 1);
});

test("el jefe firma y el aviso VUELVE al generador", async () => {
  // «el cual vuelve al funcionario firmado y autenticado», dicho por el dueño.
  const generador = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const id = permiso();

  const pedido = await call("POST", "/firmas/pedir", generador, {
    entity_type: "sst_work_permit", entity_id: id,
    requested_role: "Jefe de Turno", requested_to: jefe.id, document_hash: "h-ok" });

  await call("POST", "/firmas/reauth", jefe,
    { password: CLAVE, entity_type: "sst_work_permit", entity_id: id });

  const r = await call("POST", `/firmas/solicitudes/${pedido.body.id}/firmar`, jefe,
    { document_hash: "h-ok" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.firmante, jefe.name);

  const aviso = db.prepare(
    `SELECT title FROM authority_notices
      WHERE user_id = ? AND notice_kind = 'FIRMA_RECIBIDA' ORDER BY id DESC LIMIT 1`)
    .get(generador.id);
  assert.ok(aviso, "el aviso tiene que volver al generador");
  assert.match(aviso.title, new RegExp(jefe.name));
});

test("una solicitud ajena no se puede firmar", async () => {
  const generador = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const otro = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const id = permiso();

  const pedido = await call("POST", "/firmas/pedir", generador, {
    entity_type: "sst_work_permit", entity_id: id,
    requested_role: "Jefe de Turno", requested_to: jefe.id, document_hash: "h-ajena" });

  await call("POST", "/firmas/reauth", otro, { password: CLAVE });
  const r = await call("POST", `/firmas/solicitudes/${pedido.body.id}/firmar`, otro,
    { document_hash: "h-ajena" });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error, "NO_ES_SU_SOLICITUD");
});

test("si el documento cambió en el camino, no se firma", async () => {
  // El resumen se congela al enviar. Sin eso, el jefe firmaría algo distinto
  // de lo que se le mandó y nadie lo notaría.
  const generador = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const id = permiso();

  const pedido = await call("POST", "/firmas/pedir", generador, {
    entity_type: "sst_work_permit", entity_id: id,
    requested_role: "Jefe de Turno", requested_to: jefe.id, document_hash: "h-original" });

  await call("POST", "/firmas/reauth", jefe, { password: CLAVE });
  const r = await call("POST", `/firmas/solicitudes/${pedido.body.id}/firmar`, jefe,
    { document_hash: "h-CAMBIADO" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "DOCUMENTO_CAMBIO_DESDE_EL_ENVIO");
  assert.match(r.body.detail, /pida que se lo reenvíen/);
});

test("el jefe puede negarse, y tiene que decir por qué", async () => {
  const generador = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const id = permiso();
  const pedido = await call("POST", "/firmas/pedir", generador, {
    entity_type: "sst_work_permit", entity_id: id,
    requested_role: "Jefe de Turno", requested_to: jefe.id, document_hash: "h-rech" });

  const sinMotivo = await call("POST", `/firmas/solicitudes/${pedido.body.id}/rechazar`,
    jefe, {});
  assert.equal(sinMotivo.status, 400);
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO");

  const r = await call("POST", `/firmas/solicitudes/${pedido.body.id}/rechazar`, jefe,
    { note: "Falta el arnés certificado" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const aviso = db.prepare(
    `SELECT body FROM authority_notices
      WHERE user_id = ? AND notice_kind = 'FIRMA_RECHAZADA' ORDER BY id DESC LIMIT 1`)
    .get(generador.id);
  assert.match(aviso.body, /arnés certificado/,
    "el motivo tiene que llegarle, o vuelve a mandar lo mismo");
});

test("nadie se manda una solicitud de firma a sí mismo", async () => {
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const r = await call("POST", "/firmas/pedir", dir, {
    entity_type: "sst_work_permit", entity_id: permiso(),
    requested_role: "DIRECTOR", requested_to: dir.id, document_hash: "h" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "NO_SE_PIDE_A_SI_MISMO");
});

test("no se pide firma de un documento inexistente", async () => {
  const gen = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const r = await call("POST", "/firmas/pedir", gen, {
    entity_type: "sst_work_permit", entity_id: 999999,
    requested_role: "Jefe de Turno", requested_to: jefe.id, document_hash: "h" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "DOCUMENTO_NO_EXISTE");
});

// ─── 3 · El silencio no firma ───────────────────────────────────────────────

test("una solicitud vencida se marca y se avisa al generador", async () => {
  const gen = usuario("AGENTE");
  const jefe = usuario("JEFE_OPERACION_TIERRA", "Jefe de Turno");
  const pedido = await call("POST", "/firmas/pedir", gen, {
    entity_type: "sst_work_permit", entity_id: permiso(),
    requested_role: "Jefe de Turno", requested_to: jefe.id,
    document_hash: "h-vence", due_at: "2020-01-01" });

  const r = await call("POST", "/firmas/barrer-vencidas", gen, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.vencidas >= 1);

  assert.equal(db.prepare("SELECT state FROM sig_requests WHERE id = ?")
    .get(pedido.body.id).state, "VENCIDA");
  assert.ok(db.prepare(
    `SELECT 1 FROM authority_notices WHERE user_id = ? AND notice_kind = 'FIRMA_VENCIDA'`)
    .get(gen.id), "el generador tiene que enterarse de que nadie respondió");
});

// ─── 4 · Leer y verificar ───────────────────────────────────────────────────

test("la lectura dice quién firmó y si el cargo se verificó", async () => {
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const id = permiso();
  await call("POST", "/firmas/reauth", dir, { password: CLAVE });
  await call("POST", "/firmas/firmar", dir, {
    entity_type: "sst_work_permit", entity_id: id, cargo: "DIRECTOR",
    document_hash: "h-lectura" });

  const r = await call("GET", `/firmas/de/sst_work_permit/${id}`, dir);
  assert.equal(r.status, 200);
  const f = r.body.signatures[0];
  assert.equal(f.user_id, dir.id);
  assert.equal(f.role_verified, 1);
  assert.ok("revoked_at" in f);
});

test("la integridad detecta que el documento cambió", async () => {
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const id = permiso();
  const doc = { permiso: "ALT-9", altura_m: 12 };

  const fm = require("../services/firmas");
  await call("POST", "/firmas/reauth", dir, { password: CLAVE });
  await call("POST", "/firmas/firmar", dir, {
    entity_type: "sst_work_permit", entity_id: id, cargo: "DIRECTOR",
    document_hash: fm.resumenDe(doc) });

  const igual = await call("POST", `/firmas/integridad/sst_work_permit/${id}`, dir,
    { document: doc });
  assert.equal(igual.body.alterado, false);

  const cambiado = await call("POST", `/firmas/integridad/sst_work_permit/${id}`, dir,
    { document: { ...doc, altura_m: 25 } });
  assert.equal(cambiado.body.alterado, true);
  assert.equal(cambiado.body.desajustadas.length, 1);
});

test("anular una firma exige motivo y la deja marcada", async () => {
  const dir = usuario("DIRECTOR", "Director de Operaciones");
  const id = permiso();
  await call("POST", "/firmas/reauth", dir, { password: CLAVE });
  const f = await call("POST", "/firmas/firmar", dir, {
    entity_type: "sst_work_permit", entity_id: id, cargo: "DIRECTOR",
    document_hash: "h-anular" });

  assert.equal((await call("POST", `/firmas/${f.body.id}/anular`, dir, {})).status, 400);
  assert.equal((await call("POST", `/firmas/${f.body.id}/anular`, dir,
    { reason: "Permiso cancelado" })).status, 200);

  const r = await call("GET", `/firmas/de/sst_work_permit/${id}`, dir);
  assert.ok(r.body.signatures[0].revoked_at, "sigue ahí, marcada");
  assert.equal(r.body.signatures[0].revoked_reason, "Permiso cancelado");
});

});
