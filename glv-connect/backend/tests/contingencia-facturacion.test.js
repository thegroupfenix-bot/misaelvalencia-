"use strict";
// ─── GOS-94 · LA CONTINGENCIA DE FACTURACIÓN ────────────────────────────────
//
// > «Generación y transmisión inmediata: el mismo día en que ocurre la venta o
// >  la prestación. Excepción por contingencia: SOLO CON FALLA TECNOLÓGICA
// >  COMPROBADA, 48 horas calendario después de restablecido el servicio.»
//                                                   (respuesta 17 del dueño)
//
// LO QUE ESTE ARCHIVO VIGILA, Y POR QUÉ CADA COSA
//
// La respuesta tiene tres piezas y las tres son fáciles de implementar mal:
//
//   «COMPROBADA»           una contingencia que se declara con un clic y sin
//                          papel no es una excepción, es un botón para borrar
//                          el incumplimiento. Hay prueba de que la evidencia
//                          es obligatoria.
//   «DESPUÉS DE            el reloj NO arranca cuando la falla empieza. Es la
//    RESTABLECIDO»         pieza que más fácil se pierde: implementarla como
//                          «48 horas desde la caída» sería exigir transmitir
//                          contra un servicio que no responde.
//   48 HORAS CALENDARIO    pasado el plazo la excepción se acaba, y eso
//                          también tiene que quedar dicho.
//
// Y vigila la decisión que tomé yo: ESTO NO BLOQUEA. Negarse a transmitir una
// factura tarde la deja incumplida para siempre y sin rastro de que alguien lo
// intentara. Se transmite y queda escrito.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fe-contingencia";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const db = require("../db/database");
const fe = require("../services/einvoicing");
const cont = require("../services/feContingencia");
const fecha = require("../utils/fechaLocal");
const tenant = require("../services/tenantScope");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/einvoicing", require("../routes/einvoicing"));

describe("Contingencia de facturación electrónica", () => {

let server, base, ADMIN, ORG;

// Los días se cuentan en la zona de la OPERACIÓN y no con el reloj del
// servidor, que corre en UTC: de 19:00 a medianoche de Bogotá el servidor ya
// cree que es mañana. Es el mismo defecto que estas pruebas vigilan, y se
// colaría dentro de las pruebas si se escribiera `new Date()` acá.
const dia = (n) => fecha.diaLocalDe(
  new Date(Date.parse(`${fecha.hoy()}T12:00:00Z`) + n * 86400000).toISOString());

const LINEA = { description: "Urea granular", quantity: 10, uom: "TM",
                unit_price: 2000000, tax_rate: 0 };

before(() => new Promise(r => {
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES ('fe_cont',?,'SUPER_ADMIN','Contingencia','fe_cont@t.glv',1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run(bcrypt.hashSync("x", 10)).lastInsertRowid;
  ADMIN = jwt.sign({ id, username: "fe_cont", role: "SUPER_ADMIN" },
                   process.env.JWT_SECRET, { expiresIn: "1h" });
  ORG = db.prepare("SELECT organization_id o FROM users WHERE id = ?").get(id).o
     ?? tenant.organizacionFundadora();
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

const limpiar = () => db.prepare("DELETE FROM fe_contingencies").run();

// Un documento emitido el día que se pida, listo para transmitir. Se crea por
// el servicio y no por SQL para que la fecha pase por las mismas
// comprobaciones que en producción... salvo la de los días de adelanto, que no
// aplica porque acá siempre miramos hacia atrás.
function docEmitido(diaDeEmision) {
  const d = fe.createDocument({ clientName: "Agro Caribe SAS", clientNit: "900123456",
    issueDate: diaDeEmision, lines: [LINEA] });
  assert.ok(d.ok, JSON.stringify(d));
  db.prepare("UPDATE fe_documents SET status = 'NUMERADO', full_number = ? WHERE id = ?")
    .run(`PRU-${d.id}`, d.id);
  return d.id;
}

const eventos = (id) => db.prepare(
  "SELECT event_type, code, message FROM fe_events WHERE document_id = ? ORDER BY id").all(id);

// ─── «COMPROBADA» ───────────────────────────────────────────────────────────

test("una contingencia sin evidencia no se declara", () => {
  limpiar();
  const r = cont.declarar({ kind: "PROVEEDOR", evidence: "" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "EVIDENCIA_REQUERIDA");
  // El mensaje tiene que decir QUÉ sirve de prueba. «Falta la evidencia» a
  // secas se satisface escribiendo un punto.
  assert.match(r.detail, /caso que abrió el proveedor|aviso de la DIAN|correo/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fe_contingencies").get().n, 0);
});

test("ni con espacios en blanco por evidencia", () => {
  limpiar();
  assert.equal(cont.declarar({ evidence: "   " }).error, "EVIDENCIA_REQUERIDA");
});

test("con evidencia se declara, y el plazo NO empieza ahí", () => {
  limpiar();
  const r = cont.declarar({ kind: "PROVEEDOR",
    evidence: "Caso 4421 abierto con el proveedor: la API responde 503 desde las 08:00." });
  assert.equal(r.ok, true, JSON.stringify(r));
  // Es la pieza que más fácil se pierde al implementar la respuesta: «48 horas
  // DESPUÉS DE RESTABLECIDO el servicio». Mientras la falla sigue abierta no
  // hay plazo que contar, porque no se puede exigir transmitir contra un
  // servicio caído.
  assert.match(r.detail, /NO empieza ahora/);
  const c = db.prepare("SELECT * FROM fe_contingencies WHERE id = ?").get(r.id);
  assert.equal(c.restored_at, null);
  assert.equal(cont.plazoDe(c), null, "sin restablecimiento no hay plazo");
});

test("una falla que empieza en el futuro no empezó", () => {
  limpiar();
  const r = cont.declarar({ evidence: "Caso 1", startedAt: `${dia(3)} 08:00:00` });
  assert.equal(r.error, "INICIO_EN_EL_FUTURO");
});

test("dos contingencias abiertas de la misma clase no", () => {
  // Si hubiera dos abiertas, la pregunta «¿cuál contingencia amparaba esta
  // factura?» no tendría una sola respuesta, y esa pregunta es exactamente la
  // que hay que poder contestar.
  limpiar();
  assert.equal(cont.declarar({ kind: "DIAN", evidence: "Aviso DIAN del 8" }).ok, true);
  const r = cont.declarar({ kind: "DIAN", evidence: "Otro aviso" });
  assert.equal(r.error, "YA_HAY_CONTINGENCIA_ABIERTA");
  // Pero otra CLASE sí: que falle el proveedor no impide que fallen además los
  // servicios de la DIAN, y son dos problemas con dos responsables.
  assert.equal(cont.declarar({ kind: "PROVEEDOR", evidence: "Caso 4421" }).ok, true);
});

// ─── «48 HORAS DESPUÉS DE RESTABLECIDO» ─────────────────────────────────────

test("el restablecimiento arranca el reloj, y son 48 horas", () => {
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  const r = cont.restablecer(d.id, { restoredAt: `${dia(-1)} 10:00:00` });
  assert.equal(r.ok, true, JSON.stringify(r));
  // 48 horas calendario exactas desde el restablecimiento, no desde la caída.
  assert.equal(r.vence, `${dia(1)} 10:00:00`);
  assert.match(r.detail, /48 horas calendario/);
});

test("el servicio no se restablece antes de caerse", () => {
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-1)} 10:00:00` });
  const r = cont.restablecer(d.id, { restoredAt: `${dia(-2)} 08:00:00` });
  assert.equal(r.error, "RESTABLECIMIENTO_ANTES_DEL_INICIO");
});

test("el restablecimiento no se mueve una segunda vez", () => {
  // Mover ese instante cambiaría el plazo de TODAS las facturas amparadas en
  // esta contingencia, hacia atrás o hacia adelante. Es el mismo cuidado que
  // tiene el consecutivo: un dato del que cuelgan otros no se reescribe.
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: `${dia(-1)} 10:00:00` });
  const r = cont.restablecer(d.id, { restoredAt: `${dia(0)} 10:00:00` });
  assert.equal(r.error, "YA_RESTABLECIDA");
});

// ─── EL DICTAMEN: LOS CINCO CASOS ───────────────────────────────────────────

test("emitida hoy y transmitida hoy está a tiempo", () => {
  limpiar();
  const r = cont.dictamen({ issueDate: fecha.hoy(), organizationId: ORG });
  assert.equal(r.estado, "A_TIEMPO");
  assert.equal(r.a_tiempo, true);
  assert.equal(r.dias_tarde, 0);
});

test("emitida ayer y sin contingencia: incumplimiento desnudo", () => {
  limpiar();
  const r = cont.dictamen({ issueDate: dia(-1), organizationId: ORG });
  assert.equal(r.estado, "TARDE_SIN_CONTINGENCIA");
  assert.equal(r.a_tiempo, false);
  assert.equal(r.dias_tarde, 1);
  // El mensaje dice que se transmite igual. Si dijera solo «tarde», quien lo
  // lee pensaría que hay algo que no se puede hacer y buscaría la forma de
  // cambiar la fecha, que es el daño de verdad.
  assert.match(r.detail, /Se transmite/);
});

test("emitida durante una falla abierta: amparada, y sin plazo corriendo", () => {
  limpiar();
  const d = cont.declarar({ kind: "PROVEEDOR", evidence: "Caso 4421",
                            startedAt: `${dia(-2)} 08:00:00` });
  const r = cont.dictamen({ issueDate: dia(-1), organizationId: ORG });
  assert.equal(r.estado, "EN_CONTINGENCIA");
  assert.equal(r.a_tiempo, true, "no se le reprocha mientras el servicio está caído");
  assert.equal(r.contingencia_id, d.id);
});

test("restablecida hace poco: dentro del plazo", () => {
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: fecha.ahora() });
  const r = cont.dictamen({ issueDate: dia(-1), organizationId: ORG });
  assert.equal(r.estado, "DENTRO_DEL_PLAZO");
  assert.equal(r.a_tiempo, true);
});

test("restablecida hace cuatro días: la excepción se acabó", () => {
  // Es la mitad que convierte el plazo en un plazo. Sin esto, declarar una
  // contingencia una vez ampararía cualquier retraso para siempre.
  limpiar();
  const d = cont.declarar({ kind: "DIAN", evidence: "Aviso DIAN",
                            startedAt: `${dia(-5)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: `${dia(-4)} 08:00:00` });
  const r = cont.dictamen({ issueDate: dia(-5), organizationId: ORG });
  assert.equal(r.estado, "FUERA_DEL_PLAZO");
  assert.equal(r.a_tiempo, false);
  assert.match(r.detail, /48 horas vencieron/);
});

test("la contingencia de una empresa NO ampara a la de otra", () => {
  // Una falla en el proveedor de GLV Services SAS no excusa a GLV Global Food
  // Services LLC: responden ante autoridades distintas. Si esto cruzara, una
  // factura transmitida tarde quedaría amparada en la falla de otro país.
  limpiar();
  cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  const otra = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1").get(ORG);
  assert.ok(otra, "hacen falta dos empresas para que esta prueba mida algo");
  const r = cont.dictamen({ issueDate: dia(-1), organizationId: otra.id });
  assert.equal(r.estado, "TARDE_SIN_CONTINGENCIA");
});

// ─── LO QUE PASA AL TRANSMITIR DE VERDAD ────────────────────────────────────

test("transmitir tarde NO se bloquea, y queda el registro", () => {
  // LA DECISIÓN QUE MÁS CONVIENE DEJAR PROBADA.
  //
  // La lectura cómoda de «transmisión el mismo día» sería negarse a transmitir
  // después. Eso dejaría la obligación incumplida PARA SIEMPRE y sin rastro de
  // que alguien lo intentó. Transmitir tarde es una falta; no transmitir nunca
  // es la misma falta más la imposibilidad de corregirla.
  limpiar();
  const id = docEmitido(dia(-3));
  const r = fe.transition(id, "ENVIANDO");

  assert.equal(r.ok, true, "transmitir tarde tiene que poder hacerse");
  assert.equal(r.oportunidad.estado, "TARDE_SIN_CONTINGENCIA");
  assert.equal(r.oportunidad.dias_tarde, 3);

  const ev = eventos(id);
  const tardio = ev.find(e => e.event_type === "TRANSMISION_TARDIA");
  assert.ok(tardio, `no quedó el registro de la transmisión tardía: ${JSON.stringify(ev)}`);
  assert.equal(tardio.code, "TARDE_SIN_CONTINGENCIA");
  assert.ok(ev.some(e => e.event_type === "ENVIANDO"), "y el envío también se registró");
  assert.equal(db.prepare("SELECT status FROM fe_documents WHERE id = ?").get(id).status,
    "ENVIANDO");
});

test("transmitir el mismo día no deja registro de tardanza", () => {
  // La otra mitad de la alarma: que NO salte cuando no debe. Un evento
  // «transmisión tardía» en cada factura normal enseña a ignorarlo.
  limpiar();
  const id = docEmitido(fecha.hoy());
  const r = fe.transition(id, "ENVIANDO");
  assert.equal(r.ok, true);
  assert.equal(r.oportunidad, undefined);
  assert.equal(eventos(id).some(e => e.event_type === "TRANSMISION_TARDIA"), false);
});

test("transmitir amparado en contingencia tampoco deja tardanza", () => {
  limpiar();
  const d = cont.declarar({ kind: "PROVEEDOR", evidence: "Caso 4421",
                            startedAt: `${dia(-3)} 08:00:00` });
  const id = docEmitido(dia(-2));
  const r = fe.transition(id, "ENVIANDO");
  assert.equal(r.ok, true);
  assert.equal(r.oportunidad, undefined, "amparada no es tardía");
  assert.equal(eventos(id).some(e => e.event_type === "TRANSMISION_TARDIA"), false);
  assert.equal(cont.dictamen({ issueDate: dia(-2), organizationId: ORG }).contingencia_id, d.id);
});

// ─── LO PENDIENTE CON EL PLAZO CORRIENDO ────────────────────────────────────

test("lo que quedó sin transmitir aparece con las horas que faltan", () => {
  // Sin esto la contingencia sería un registro que nadie lee. El valor está en
  // ver lo pendiente ANTES de que las 48 horas se acaben: después ya no hay
  // nada que hacer salvo responder por ello.
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: fecha.ahora() });
  const id = docEmitido(dia(-1));

  const p = cont.pendientesDelPlazo();
  const mio = p.find(x => x.contingencia_id === d.id);
  assert.ok(mio, `la contingencia no apareció entre las pendientes: ${JSON.stringify(p)}`);
  assert.equal(mio.vencido, false);
  assert.ok(mio.horas_restantes > 47 && mio.horas_restantes <= 48,
    `quedan ${mio.horas_restantes} horas y debería quedar casi 48`);
  assert.ok(mio.documentos.some(x => x.id === id),
    "el documento sin transmitir tiene que estar en la lista");
});

test("lo pendiente con el plazo YA vencido se marca vencido", () => {
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-6)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: `${dia(-4)} 08:00:00` });
  docEmitido(dia(-5));

  const mio = cont.pendientesDelPlazo().find(x => x.contingencia_id === d.id);
  assert.ok(mio);
  assert.equal(mio.vencido, true);
  assert.ok(mio.horas_restantes < 0);
  assert.match(mio.detail, /vencieron/);
});

test("un documento ya transmitido deja de aparecer como pendiente", () => {
  // Si apareciera igual, la lista crecería hasta volverse ilegible y nadie
  // distinguiría lo que falta de lo que ya salió.
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: fecha.ahora() });
  const id = docEmitido(dia(-1));
  fe.transition(id, "ENVIANDO");

  // Se pregunta por ESTE documento y no por la contingencia entera: en la
  // ventana pueden quedar documentos de otras pruebas, y una aserción sobre el
  // conjunto estaría midiendo el arnés en vez de la conducta.
  const mio = cont.pendientesDelPlazo().find(x => x.contingencia_id === d.id);
  assert.equal(mio?.documentos.some(x => x.id === id) ?? false, false,
    "ya se transmitió: no puede seguir contándose como pendiente");
});

// ─── LAS RUTAS ──────────────────────────────────────────────────────────────

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Cookie: `glv_token=${ADMIN}` },
    body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

test("la contingencia se declara y se restablece por la API", async () => {
  limpiar();
  const r = await call("POST", "/einvoicing/contingencies",
    { kind: "PROVEEDOR", evidence: "Caso 4421: la API responde 503 desde las 08:00." });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const sin = await call("POST", "/einvoicing/contingencies", { kind: "DIAN", evidence: "" });
  assert.equal(sin.status, 400);
  assert.equal(sin.body.error, "EVIDENCIA_REQUERIDA");

  const rest = await call("POST", `/einvoicing/contingencies/${r.body.id}/restore`, {});
  assert.equal(rest.status, 200, JSON.stringify(rest.body));
  assert.ok(rest.body.vence);

  const lista = await call("GET", "/einvoicing/contingencies");
  assert.equal(lista.status, 200);
  assert.equal(lista.body.horas_de_plazo, 48);
  const c = lista.body.contingencies.find(x => x.id === r.body.id);
  assert.ok(c.restored_at);
  assert.ok(c.plazo?.vence, "la lista trae el plazo calculado, no solo las fechas");
});

test("la pantalla puede preguntar qué quedó pendiente", async () => {
  limpiar();
  const d = cont.declarar({ evidence: "Caso 4421", startedAt: `${dia(-2)} 08:00:00` });
  cont.restablecer(d.id, { restoredAt: fecha.ahora() });
  docEmitido(dia(-1));
  const r = await call("GET", "/einvoicing/contingencies/pending");
  assert.equal(r.status, 200);
  assert.ok(r.body.pendientes.some(x => x.contingencia_id === d.id));
});

});
