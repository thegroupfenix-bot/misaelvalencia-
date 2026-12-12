"use strict";
// GOS-73 · Las cuatro hijas del despacho terrestre, acotadas por empresa.
//
// QUÉ CUELGA DEL DESPACHO Y POR QUÉ IMPORTA CADA UNA
//
//   `ct_advances`          el anticipo de flete: plata que SALE.
//   `ct_rndc_queue`        el radicado del manifiesto, que es con lo que el
//                          conductor responde en un puesto de control.
//   `ct_delivery_issues`   la novedad de entrega: el papel con el que se le
//                          reclama a un transportador.
//   `ct_events`            el movimiento del despacho.
//
// DOS TÉCNICAS, Y LA DIFERENCIA ES SI EL PADRE PUEDE RESPONDER
//
// Evento y novedad tienen `dispatch_id` NOT NULL: su empresa es la de su
// despacho, siempre, así que se acotan POR EL PADRE y no reciben columna
// propia. Escribir el mismo hecho en dos sitios es cómo uno de los dos se
// queda viejo.
//
// Anticipo y cola lo tienen NULLABLE y de verdad llega nulo: un anticipo de
// combustible se pide antes de que exista el despacho, y `enqueueRndc` inserta
// `dispatchId ?? null`. Una fila sin padre no tiene a quién preguntarle de qué
// empresa es, así que columna propia.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-hijas";

const db = require("../db/database");
const ct = require("../services/controlTower");
const ec = require("../services/entityCreate");

let seq = 0;
function organizacion(code) {
  return db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES (?,?,?,'PROPIA','COP')`)
    .run(code, `Empresa ${code}`, `${code} SAS`).lastInsertRowid;
}

function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

// GLV y una segunda empresa del grupo. Las dos PROPIAS: el caso real no es un
// cliente espiando, es una empresa hermana que comparte patio y camiones.
const ORG_A = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const ORG_B = organizacion("HNA73");
const ANA  = usuario("h73_ana",  ORG_A);
const BETO = usuario("h73_beto", ORG_B);

function despacho(quien, { placa = "XYZ789" } = {}) {
  const r = ec.createDispatch({
    carrier_name: "Transportes del Caribe", vehicle_plate: placa,
    origin: "Cartagena", destination: "Bogotá", client_name: "Molinos SAS",
    product: "Maíz", cargo_measure: "PESO", planned_kg: 30000,
    freight_value: 2000000,
  }, quien.id);
  assert.ok(r.ok, JSON.stringify(r));
  return r.id;
}

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/control-tower", require("../routes/control-tower"));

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

// ─── El anticipo de flete ───────────────────────────────────────────────────

test("el saldo de un anticipo de otra empresa responde que no existe", () => {
  const d = despacho(BETO);
  const a = ec.createAdvance({
    dispatch_id: d, carrier_name: "Transportes del Caribe",
    freight_value: 2000000, advance_value: 600000, advance_pct: 30,
    concept: "COMBUSTIBLE" }, BETO.id);
  assert.ok(a.ok, JSON.stringify(a));

  // Con el id a secas se veía el flete, el valor y cuánto falta por legalizar.
  assert.equal(ct.advanceBalance(a.id, ANA.id), null);
  // Y para su dueña sigue funcionando: lo que se protege no se apaga.
  const suyo = ct.advanceBalance(a.id, BETO.id);
  assert.equal(suyo.advance_value, 600000);
  assert.equal(suyo.pending, 600000);
});

test("el consolidado por transportadora no suma los anticipos de las dos empresas", () => {
  // ESTA ES LA PEOR DE LAS DIEZ, y no es una fuga de lectura.
  //
  // `advancesByCarrier` es la cifra con la que alguien le cobra a un
  // transportador lo que no ha legalizado. Sumaba las cuatro empresas del
  // grupo bajo el mismo nombre de transportadora: el cobro salía por el total
  // de todas.
  const dA = despacho(ANA);
  ec.createAdvance({ dispatch_id: dA, carrier_name: "Rápido Único",
    freight_value: 1000000, advance_value: 400000, concept: "COMBUSTIBLE" }, ANA.id);
  const dB = despacho(BETO);
  ec.createAdvance({ dispatch_id: dB, carrier_name: "Rápido Único",
    freight_value: 1000000, advance_value: 700000, concept: "COMBUSTIBLE" }, BETO.id);

  const deAna  = ct.advancesByCarrier(ANA.id).find(c => c.carrier === "Rápido Único");
  const deBeto = ct.advancesByCarrier(BETO.id).find(c => c.carrier === "Rápido Único");

  assert.ok(deAna && deBeto, "la transportadora no aparece en ninguno de los dos");
  // Cada una ve lo suyo, y ninguna ve la suma.
  // GOS-137 · `total` pasó a llamarse `advance_total`, que es el nombre que la
  // pantalla ya leía. Lo que esta prueba defiende no cambia.
  assert.equal(deAna.advance_total, 400000);
  assert.equal(deBeto.advance_total, 700000);
  assert.notEqual(deAna.advance_total, 1100000);
  // Y el conteo de anticipos tampoco se mezcla: era uno cada una.
  assert.equal(deAna.advances, 1);
  assert.equal(deBeto.advances, 1);
});

// ─── La cola del RNDC ───────────────────────────────────────────────────────

test("no se encola un envío al RNDC contra el despacho de otra empresa", () => {
  // Era MÁS que una fuga de lectura: `enqueueRndc` no recibía el usuario, así
  // que nunca comprobaba de quién era el despacho. El radicado que devolviera
  // el RNDC se iba a escribir en el manifiesto ajeno, y ese número es el que
  // un conductor da en un puesto de control.
  const dAjeno = despacho(BETO);
  const r = ct.enqueueRndc({ dispatchId: dAjeno, processId: "3",
    documentKind: "MANIFIESTO", payload: { x: 1 }, userId: ANA.id });

  assert.equal(r.ok, false);
  assert.equal(r.error, "DISPATCH_NOT_FOUND");
  // Y no quedó nada encolado contra el despacho ajeno.
  const n = db.prepare("SELECT COUNT(*) c FROM ct_rndc_queue WHERE dispatch_id = ?")
    .get(dAjeno).c;
  assert.equal(n, 0);
});

test("el envío encolado se queda con la empresa de su despacho", () => {
  const d = despacho(BETO);
  const r = ct.enqueueRndc({ dispatchId: d, processId: "3",
    documentKind: "MANIFIESTO", payload: { y: 2 }, userId: BETO.id });
  assert.ok(r.ok, JSON.stringify(r));

  const fila = db.prepare("SELECT organization_id FROM ct_rndc_queue WHERE id = ?").get(r.id);
  assert.equal(fila.organization_id, ORG_B);
});

test("un envío SIN despacho se queda con la empresa de quien encola", () => {
  // Es el caso que impide acotar la cola por el padre: `dispatchId ?? null`
  // existe y se usa —cumplimientos, novedades, terceros—. Una fila así no
  // tiene padre a quien preguntarle.
  const r = ct.enqueueRndc({ processId: "11", documentKind: "OTRO",
    payload: { solo: "cumplimiento" }, userId: ANA.id });
  assert.ok(r.ok, JSON.stringify(r));
  const fila = db.prepare("SELECT dispatch_id, organization_id FROM ct_rndc_queue WHERE id = ?")
    .get(r.id);
  assert.equal(fila.dispatch_id, null);
  assert.equal(fila.organization_id, ORG_A);
});

test("no se marca el resultado de una radicación de otra empresa", () => {
  const d = despacho(BETO);
  const q = ct.enqueueRndc({ dispatchId: d, processId: "3",
    documentKind: "MANIFIESTO", payload: { z: 3 }, userId: BETO.id });
  assert.ok(q.ok);

  const r = ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-AJENO", userId: ANA.id });
  assert.equal(r.ok, false);
  assert.equal(r.error, "QUEUE_ITEM_NOT_FOUND");

  // Ni el radicado ni los intentos se tocaron.
  const fila = db.prepare("SELECT radication_no, attempts, status FROM ct_rndc_queue WHERE id = ?")
    .get(q.id);
  assert.equal(fila.radication_no, null);
  assert.equal(fila.attempts, 0);
  assert.equal(fila.status, "PENDIENTE");

  // Y el manifiesto del despacho ajeno quedó intacto.
  assert.equal(db.prepare("SELECT rndc_manifiesto FROM ct_dispatches WHERE id = ?")
    .get(d).rndc_manifiesto, null);
});

test("su dueña sí marca el resultado y el radicado llega al despacho", () => {
  const d = despacho(BETO);
  const q = ct.enqueueRndc({ dispatchId: d, processId: "3",
    documentKind: "MANIFIESTO", payload: { w: 4 }, userId: BETO.id });
  const r = ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-9001", userId: BETO.id });

  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.en_el_despacho, true);
  assert.equal(db.prepare("SELECT rndc_manifiesto FROM ct_dispatches WHERE id = ?")
    .get(d).rndc_manifiesto, "RAD-9001");
});

test("la cola que se lista es solo la de la empresa de quien pregunta", async () => {
  const dB = despacho(BETO);
  ct.enqueueRndc({ dispatchId: dB, processId: "3", documentKind: "REMESA",
    payload: { solo: "de beto" }, userId: BETO.id });

  const r = await call("GET", "/control-tower/rndc/queue", ANA);
  assert.equal(r.status, 200);
  assert.ok(r.body.queue.every(q => q.dispatch_id !== dB),
    "la cola de Ana trae un envío de la empresa de Beto");
});

// ─── La novedad de entrega, acotada POR EL PADRE ────────────────────────────

test("las novedades que se listan son las de los despachos propios", async () => {
  const dB = despacho(BETO);
  db.prepare(`INSERT INTO ct_delivery_issues
    (issue_code, dispatch_id, issue_type, detected_at)
    VALUES (?,?,'FALTANTE','2026-12-05 10:00')`).run(`NOV-${++seq}`, dB);

  const deAna = await call("GET", "/control-tower/issues", ANA);
  assert.equal(deAna.status, 200);
  assert.ok(deAna.body.issues.every(i => i.dispatch_id !== dB),
    "Ana ve la novedad de un despacho de la empresa de Beto");

  // Y su dueña la ve: acotar no es apagar.
  const deBeto = await call("GET", "/control-tower/issues", BETO);
  assert.ok(deBeto.body.issues.some(i => i.dispatch_id === dB));
});

test("una novedad huérfana no existe, y por eso la novedad no lleva columna propia", () => {
  // Es la razón por la que `ct_delivery_issues` se acota por el padre en vez
  // de recibir su propia `organization_id`: la base misma impide la fila sin
  // despacho, así que el padre SIEMPRE puede responder de qué empresa es.
  assert.throws(() => db.prepare(`INSERT INTO ct_delivery_issues
    (issue_code, dispatch_id, issue_type, detected_at)
    VALUES (?,NULL,'FALTANTE','2026-12-05 10:00')`).run(`NOV-X-${++seq}`),
    /NOT NULL/i);
});

// ─── El evento del despacho ─────────────────────────────────────────────────

test("avanzar el despacho de otra empresa no deja evento ni mueve el estado", () => {
  const d = despacho(BETO);
  const antes = db.prepare("SELECT COUNT(*) c FROM ct_events WHERE dispatch_id = ?").get(d).c;

  const r = ct.transition(d, "ASIGNADO", { userId: ANA.id });
  assert.equal(r.ok, false);
  assert.equal(r.error, "DISPATCH_NOT_FOUND");

  assert.equal(db.prepare("SELECT COUNT(*) c FROM ct_events WHERE dispatch_id = ?").get(d).c,
    antes, "quedó un evento sobre un despacho que no se movió");
  assert.equal(db.prepare("SELECT state FROM ct_dispatches WHERE id = ?").get(d).state,
    "CREADO");
});

test("el evento y el avance del despacho viven o mueren juntos", () => {
  // GOS-73 · El INSERT del evento confiaba en el UPDATE de la línea de arriba:
  // si el filtro dejaba el UPDATE en cero filas, el evento se insertaba igual.
  // Hoy el UPDATE en cero lanza y deshace la transacción entera.
  //
  // No es alcanzable por HTTP —el SELECT del principio ya comprobó el
  // alcance— y por eso se comprueba el invariante y no el camino: lo que esta
  // prueba fija es que nunca hay un evento más que avances.
  const d = despacho(ANA);
  assert.ok(ct.transition(d, "ASIGNADO", { userId: ANA.id }).ok);

  const eventos = db.prepare(
    "SELECT COUNT(*) c FROM ct_events WHERE dispatch_id = ?").get(d).c;
  assert.equal(eventos, 1);
  assert.equal(db.prepare("SELECT state FROM ct_dispatches WHERE id = ?").get(d).state,
    "ASIGNADO");
});

// ─── GOS-80 · El pesaje de un despacho ajeno ────────────────────────────────

test("no se registra tara ni destara sobre el despacho de otra empresa", async () => {
  // EL DEFECTO, QUE NO ERA DE LA CONSULTA SINO DEL LLAMADOR
  //
  // `recordWeights` SÍ acota —`WHERE id = ? AND ${a.sql}`— pero la ruta la
  // llamaba sin `userId`, y `filtroDeUsuario(undefined)` devuelve `1=1` a
  // propósito. El filtro estaba escrito y sin alimentar.
  //
  // Medido antes del arreglo, contra un despacho de otra empresa:
  //   sin userId          -> { ok: true, net_kg: 36000 }   escribió el pesaje
  //   con el userId real  -> { ok: false, DISPATCH_NOT_FOUND }
  //
  // El peso neto es lo que va a la remesa y lo que decide el faltante que se
  // le reclama a un transportador.
  const dAjeno = despacho(BETO);

  const r = await call("POST", `/control-tower/dispatches/${dAjeno}/weights`, ANA,
    { tareKg: 15000, grossKg: 51000 });

  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.error, "DISPATCH_NOT_FOUND");

  // Y el despacho ajeno quedó sin pesos: ni tara, ni bruto, ni neto.
  const fila = db.prepare(
    "SELECT tare_kg, gross_kg, net_kg FROM ct_dispatches WHERE id = ?").get(dAjeno);
  assert.equal(fila.tare_kg, null);
  assert.equal(fila.gross_kg, null);
  assert.equal(fila.net_kg, null);
});

test("y su dueña sí lo pesa", async () => {
  // Acotar no es apagar: el caso legítimo tiene que seguir funcionando.
  const d = despacho(BETO);
  const r = await call("POST", `/control-tower/dispatches/${d}/weights`, BETO,
    { tareKg: 15000, grossKg: 51000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.net_kg, 36000);
});

test("el cuerpo de la petición NO puede elegir con qué empresa se acota", async () => {
  // La segunda mitad del defecto: la ruta esparcía `...req.body` en un
  // servicio que recibe identidad, así que un `userId` en el cuerpo entraba
  // como la identidad con la que se acota. Hoy los campos se nombran y la
  // identidad sale de la sesión.
  const dAjeno = despacho(BETO);

  const r = await call("POST", `/control-tower/dispatches/${dAjeno}/weights`, ANA,
    { tareKg: 15000, grossKg: 51000, userId: BETO.id });

  assert.notEqual(r.status, 200,
    "el cuerpo eligió la empresa de Beto y el pesaje entró");
  assert.equal(r.body.error, "DISPATCH_NOT_FOUND");
});

// ─── GOS-81 · El anticipo no se cuelga del despacho de otra empresa ─────────

test("un anticipo sobre el despacho de otra empresa se rechaza", () => {
  // EL DEFECTO ESTABA EN EL MISMO ARCHIVO QUE SU CONTRAEJEMPLO
  //
  // `createIssue` comprobaba el despacho con el filtro de empresa;
  // `createAdvance`, cincuenta líneas más arriba, lo tomaba tal como llegaba.
  // Medido antes del arreglo:
  //
  //   anticipo de Ana sobre el despacho de Beto  ->  ok: true
  //   novedad  de Ana sobre el MISMO despacho    ->  DESPACHO_NO_EXISTE
  //
  // El anticipo queda a nombre de quien lo crea, así que la otra empresa no lo
  // ve. El daño es que una empresa registra un anticipo de caja contra un
  // flete que no es suyo: la reconciliación de «qué anticipos hay contra este
  // despacho» queda falsa en las dos, y la legalización se haría contra el
  // viaje equivocado.
  const dAjeno = despacho(BETO);

  const r = ec.createAdvance({
    dispatch_id: dAjeno, carrier_name: "Rápido Único",
    freight_value: 2000000, advance_value: 600000, advance_pct: 30,
    concept: "COMBUSTIBLE" }, ANA.id);

  assert.equal(r.ok, false, JSON.stringify(r));
  // El MISMO código que la novedad: quien lo recibe no tiene que aprender dos
  // nombres para el mismo rechazo.
  assert.equal(r.error, "DESPACHO_NO_EXISTE");

  assert.equal(db.prepare("SELECT COUNT(*) c FROM ct_advances WHERE dispatch_id = ?")
    .get(dAjeno).c, 0, "quedó un anticipo colgado del despacho ajeno");
});

test("y un anticipo SIN despacho sigue siendo válido", () => {
  // Es por lo que la columna es nula: un anticipo de combustible se pide antes
  // de que el despacho exista. Comprobar no puede volverse exigir.
  const r = ec.createAdvance({
    carrier_name: "Rápido Único", freight_value: 1000000,
    advance_value: 300000, advance_pct: 30, concept: "COMBUSTIBLE" }, ANA.id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT dispatch_id FROM ct_advances WHERE id = ?")
    .get(r.id).dispatch_id, null);
});

test("sobre su propio despacho sí se cuelga", () => {
  const d = despacho(BETO);
  const r = ec.createAdvance({
    dispatch_id: d, carrier_name: "Rápido Único", freight_value: 2000000,
    advance_value: 600000, advance_pct: 30, concept: "COMBUSTIBLE" }, BETO.id);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT dispatch_id FROM ct_advances WHERE id = ?")
    .get(r.id).dispatch_id, d);
});
