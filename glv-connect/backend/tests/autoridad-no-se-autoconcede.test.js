"use strict";
// ─── GOS-106 · NADIE SE CONCEDE AUTORIDAD A SÍ MISMO ────────────────────────
//
// EL DEFECTO, QUE LO ENCONTRÓ EL AUDITOR DE SEGURIDAD Y VERIFIQUÉ EN VIVO
//
// `POST /authority/grant` estaba detrás de `authority.CREAR`. El respaldo por
// nivel de `permissionAccess` concede CREAR a todo nivel ≥ 40, y el módulo
// `authority` tiene nivel mínimo 40. Así que un AGENTE podía:
//
//   POST /authority/grant
//   { userId: <su propio id>, authorityCode: "DIRECCION", scope: "*",
//     limitMinor: 99999999999, limitCurrency: "COP" }   →  200 ok
//
// y quedaba con la autoridad de DIRECCIÓN, rango 90, con techo de 99.999
// millones de pesos, en una fila cuyo `granted_by` le apuntaba a él mismo.
//
// LO QUE ESO COSTABA, Y ES POR LO QUE ES BLOQUEANTE
//
// Todo control de monto de GOS —la caja menor, la factura de proveedor, el
// gasto sobre el umbral, el pago a proveedor— pregunta por la autoridad de
// quien aprueba. Si la autoridad se auto-concede, EL TECHO LO ELIGE QUIEN LO VA
// A USAR, y todos los topes del sistema pasan a ser decorativos.
//
// Y había una segunda puerta al mismo sitio, más sigilosa: `POST
// /authority/delegate` leía `fromUserId` DEL CUERPO, así que se podía delegar a
// sí mismo la autoridad de otra persona y la fila quedaba marcada
// `delegated: 1`, igual que un turno legítimo.
//
// LAS TRES PUERTAS QUE SE CIERRAN, Y POR QUÉ HACEN FALTA LAS TRES
//
//   1. La acción pasa a exigir APROBAR, que sube el respaldo por nivel a 70.
//      Sola no alcanza: un director de nivel 75 la seguiría teniendo.
//   2. Nadie se concede a sí mismo. Sola no alcanza: dos personas se la
//      conceden mutuamente y quedan las dos arriba.
//   3. Solo se concede autoridad POR DEBAJO del propio rango. Es la que de
//      verdad gobierna, y las dos primeras la sostienen.
//
// La regla es del dueño y la ha dicho de tres formas: «autorizaciones los jefes
// o coordinadores según asignación» (respuesta 24), la autorización del gasto
// la firma el jefe de área y no quien gastó (respuesta 3), y «quien liquida no
// aprueba su propia liquidación», que ya estaba en el código.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-autoridad-autoconcesion";
process.env.NODE_ENV = "test";

const express = require("express");
const cookieParser = require("cookie-parser");
const H = require("./helpers/func-harness");
const db = H.db;
const au = require("../services/authority");

// El arnés compartido no monta `/authority`, así que se monta acá.
function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use("/authority", require("../routes/authority"));
  return a;
}

let srv, call;
before(async () => { const s = await H.start(app()); srv = s.server; call = H.client(s.base); });
after(() => srv.close());

const AGENTE = H.seed("aut_agente", "AGENTE");
const DIRECTOR = H.seed("aut_director", "DIRECTOR");
const ADMIN = H.seed("aut_admin", "SUPER_ADMIN");

describe("Nadie se concede autoridad a sí mismo", () => {

const rangoDe = (code) =>
  db.prepare("SELECT rank FROM authorities WHERE code = ?").get(code)?.rank;

// ─── LA PUERTA 1 · EL NIVEL ────────────────────────────────────────────────

test("BLOQUEANTE CERRADO: un AGENTE ya no puede conceder autoridad", async () => {
  const r = await call("POST", "/authority/grant", { token: AGENTE.token, body: {
    userId: AGENTE.id, authorityCode: "DIRECCION", scope: "*",
    limitMinor: 99999999999, limitCurrency: "COP", reason: "me la concedo yo" }});
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.match(r.body.error, /authority\.APROBAR/);
  // Y no quedó nada escrito: un intento rechazado no es una concesión.
  assert.deepEqual(au.authoritiesOf(AGENTE.id), []);
});

// ─── LA PUERTA 2 · LA AUTO-CONCESIÓN ───────────────────────────────────────

test("un SUPER_ADMIN tampoco se la concede a sí mismo", async () => {
  // La prohibición NO tiene excepción por rol, y es a propósito: si el
  // administrador pudiera dársela a sí mismo, la regla sería una costumbre.
  // Para el arranque del sistema puede concederla a OTRO —al representante
  // legal— y eso queda registrado con su nombre.
  const r = await call("POST", "/authority/grant", { token: ADMIN.token, body: {
    userId: ADMIN.id, authorityCode: "DIRECCION", scope: "*",
    limitMinor: 1000000, limitCurrency: "COP", reason: "para mí" }});
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "AUTO_CONCESION_PROHIBIDA");
  // El mensaje dice QUÉ SE PIERDE si se permitiera, no solo que está prohibido.
  assert.match(r.body.detail, /decorativos/);
});

test("el ARRANQUE funciona: el administrador nombra al primero", async () => {
  // El problema clásico de esta regla: si solo concede quien tiene rango
  // mayor y nadie tiene rango, nadie puede conceder la primera y el sistema
  // queda trabado. La salida es el SUPER_ADMIN, que puede conceder cualquier
  // rango a OTRA persona.
  const r = await call("POST", "/authority/grant", { token: ADMIN.token, body: {
    userId: DIRECTOR.id, authorityCode: "DIRECCION", scope: "*",
    limitMinor: 500000000, limitCurrency: "COP",
    reason: "Representante legal, acta de nombramiento" }});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const tiene = au.authoritiesOf(DIRECTOR.id);
  assert.equal(tiene.length, 1);
  assert.equal(tiene[0].authority_code, "DIRECCION");
  // Y queda escrito QUIÉN la concedió, que es lo que se revisa después.
  assert.equal(tiene[0].granted_by, ADMIN.id);
});

// ─── LA PUERTA 3 · EL RANGO ────────────────────────────────────────────────

test("solo se concede autoridad POR DEBAJO de la propia", async () => {
  // Sin esta regla, las dos anteriores no alcanzan: dos personas con la puerta
  // abierta se conceden mutuamente el rango máximo y suben las dos.
  //
  // El DIRECTOR tiene DIRECCION (rango 90) de la prueba anterior.
  const jefe = H.seed("aut_jefe", "DIRECTOR");

  // Rango menor: pasa.
  const bajo = await call("POST", "/authority/grant", { token: DIRECTOR.token, body: {
    userId: jefe.id, authorityCode: "JEFE_AREA", scope: "OPERACIONES",
    limitMinor: 2000000, limitCurrency: "COP", reason: "Nombramiento de jefatura" }});
  assert.equal(bajo.status, 200, JSON.stringify(bajo.body));

  // El MISMO rango que el propio: no pasa. «Por debajo» es estricto, porque si
  // no, dos direcciones se multiplican entre ellas.
  const igual = await call("POST", "/authority/grant", { token: DIRECTOR.token, body: {
    userId: jefe.id, authorityCode: "DIRECCION", scope: "*",
    limitMinor: 999999999, limitCurrency: "COP", reason: "otro director" }});
  assert.equal(igual.status, 400, JSON.stringify(igual.body));
  assert.equal(igual.body.error, "RANGO_INSUFICIENTE_PARA_CONCEDER");
  assert.equal(igual.body.mi_rango, rangoDe("DIRECCION"));
});

test("quien no tiene ninguna autoridad no puede conceder ninguna", async () => {
  // Un director de nivel 75 pasa la puerta del permiso y NO pasa la del rango:
  // el nivel dice qué pantallas abre una persona, el rango dice de cuánta plata
  // responde, y mezclarlos es lo que dejó que un nivel 40 se diera rango 90.
  const otro = H.seed("aut_sin_autoridad", "DIRECTOR");
  const destino = H.seed("aut_destino", "AGENTE");
  const r = await call("POST", "/authority/grant", { token: otro.token, body: {
    userId: destino.id, authorityCode: "JEFE_AREA", scope: "OPERACIONES",
    limitMinor: 1000000, limitCurrency: "COP", reason: "nombro yo" }});
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "RANGO_INSUFICIENTE_PARA_CONCEDER");
  assert.equal(r.body.mi_rango, 0);
  // El mensaje dice la salida: quien ya responde por un rango mayor, o el
  // administrador cuando se nombra la primera.
  assert.match(r.body.detail, /administrador del sistema/);
});

// ─── LA SEGUNDA PUERTA AL MISMO SITIO · LA DELEGACIÓN ──────────────────────

test("BLOQUEANTE CERRADO: no se delega la autoridad de otra persona", async () => {
  // Era la puerta sigilosa: la fila queda marcada `delegated: 1`, igual que un
  // turno legítimo, así que al revisar no se distingue de una delegación real.
  const ladron = H.seed("aut_ladron", "DIRECTOR");
  const r = await call("POST", "/authority/delegate", { token: ladron.token, body: {
    fromUserId: DIRECTOR.id, toUserId: ladron.id, authorityCode: "DIRECCION",
    scope: "*", validFrom: "2026-01-01", validUntil: "2027-12-31",
    reason: "me la paso yo mismo" }});
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error, "SOLO_SE_DELEGA_LO_PROPIO");
  assert.deepEqual(au.authoritiesOf(ladron.id), []);
});

test("y el cuerpo con otro id se RECHAZA, no se ignora", async () => {
  // Atender en silencio un intento de mover privilegio es dejar sin rastro
  // justo lo que hay que revisar. Mandar el propio id SÍ pasa: es redundante,
  // no es un intento.
  const propio = await call("POST", "/authority/delegate", { token: DIRECTOR.token, body: {
    fromUserId: DIRECTOR.id, toUserId: AGENTE.id, authorityCode: "DIRECCION",
    scope: "*", validFrom: "2026-01-01", validUntil: "2027-12-31",
    reason: "turno de vacaciones" }});
  assert.notEqual(propio.status, 403,
    "delegar lo propio mandando el propio id no es un intento de robo");
});

test("delegar lo propio sigue funcionando: no se rompió el turno legítimo", async () => {
  // La mitad que más importa de un control: que no estorbe donde el uso es
  // legítimo. El jefe que sale de vacaciones y deja a alguien al frente es el
  // caso que la delegación existe para atender.
  const suplente = H.seed("aut_suplente", "AGENTE");
  const r = await call("POST", "/authority/delegate", { token: DIRECTOR.token, body: {
    toUserId: suplente.id, authorityCode: "DIRECCION", scope: "*",
    validFrom: "2026-01-01", validUntil: "2027-12-31",
    reason: "Vacaciones del 15 al 30, queda al frente" }});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const tiene = au.authoritiesOf(suplente.id);
  assert.equal(tiene.length, 1);
  assert.equal(tiene[0].delegated, 1);
  assert.equal(tiene[0].from_user_id, DIRECTOR.id);
});

});
