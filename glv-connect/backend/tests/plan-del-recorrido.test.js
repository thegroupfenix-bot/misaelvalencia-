"use strict";
// GOS-198 · Una torre que sabía dónde va el camión y no si va tarde.
//
// EL DEFECTO
//
// `ct_checkpoints` tenía tabla —secuencia, nombre, coordenadas, obligatorio y
// la hora prevista de paso— y **nadie la escribía nunca**. Y los cinco
// corredores de `ct_routes` están sembrados desde el primer arranque y
// **tampoco los leía nadie**: no había forma de verlos ni de ponerle puntos a
// ninguno.
//
// GOS-197 cerró el «dónde va»: las posiciones. Lo que seguía faltando es contra
// qué comparar, y eso es el plan del recorrido. Sin puntos de control, la
// pregunta que hace el cliente —«¿va tarde?»— no tiene respuesta posible.
//
// LO QUE NO SE CONSTRUYE, Y ES A PROPÓSITO
//
// El sistema NO declara que el camión «pasó» por un punto. Decidirlo exige un
// radio —a cuántos metros de la coordenada cuenta como paso— y ese radio es la
// misma decisión del dueño que quedó abierta en la pregunta 21. Con un radio
// inventado, un camión que pasa por la vía de al lado quedaría registrado como
// que llegó, y el retraso se mediría contra un paso que no ocurrió.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-plan-recorrido";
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

const JEFE = H.seed("plan_jefe", "SUPER_ADMIN");
const MI_ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
                 .get(JEFE.id).organization_id;

let n = 0;
function despacho({ routeId = null, departedAt = null, org = MI_ORG } = {}) {
  const i = ++n;
  return db.prepare(`INSERT INTO ct_dispatches
      (dispatch_code, state, organization_id, route_id, departed_at)
    VALUES (?, 'EN_RUTA', ?, ?, ?)`)
    .run(`DSP-P-${String(i).padStart(4, "0")}`, org, routeId, departedAt)
    .lastInsertRowid;
}

// Un corredor propio por prueba: los sembrados se comparten entre pruebas y un
// punto que una deje puesto cambiaría lo que otra mide.
let c = 0;
function corredor(transitHours = 24) {
  const i = ++c;
  return db.prepare(`INSERT INTO ct_routes
      (code, name, origin, destination, distance_km, transit_hours)
    VALUES (?,?,?,?,?,?)`)
    .run(`TST-${i}`, `Corredor de prueba ${i}`, "Barranquilla", "Bogotá",
         1000, transitHours).lastInsertRowid;
}

describe("El plan del recorrido y sus puntos de control", () => {

test("los corredores sembrados ahora se pueden VER, que antes no se podía", async () => {
  const r = await call("GET", "/control-tower/routes", { token: JEFE.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const codigos = r.body.routes.map(x => x.code);
  // Los cinco están sembrados desde el primer arranque y ninguna consulta los
  // leía: el corredor existía y no se podía ni listar.
  for (const esperado of ["BAQ-BOG", "BAQ-MDE", "BAQ-BGA", "BAQ-VPR", "BAQ-STM"]) {
    assert.ok(codigos.includes(esperado), `falta el corredor ${esperado}`);
  }
  const bog = r.body.routes.find(x => x.code === "BAQ-BOG");
  assert.equal(typeof bog.puntos, "number",
    "cada corredor dice cuántos puntos de control tiene: un corredor en cero " +
    "es uno contra el que todavía no se puede medir nada");
});

test("un corredor sin puntos lo DICE, y después acepta los puntos en orden", async () => {
  const t = { token: JEFE.token };
  const ruta = corredor(24);

  const vacio = await call("GET", `/control-tower/routes/${ruta}/checkpoints`, t);
  assert.equal(vacio.status, 200, JSON.stringify(vacio.body));
  assert.deepEqual(vacio.body.puntos, []);
  assert.equal(vacio.body.sin_puntos, true,
    "un corredor sin puntos no es uno «sin novedad»: es uno contra el que no " +
    "se puede medir ningún retraso, y se dice");

  for (const [seq, nombre, eta] of [[1, "Peaje Papiros", 1.5],
                                    [3, "Alto de la Línea", 14],
                                    [2, "Puerta de Hierro", 6]]) {
    const r = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
      { ...t, body: { sequence: seq, name: nombre, eta_hours: eta,
                      latitude: 10.8, longitude: -74.7 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.aviso, null, "con coordenada no debe avisar nada");
  }

  const lista = await call("GET", `/control-tower/routes/${ruta}/checkpoints`, t);
  assert.equal(lista.body.sin_puntos, false);
  assert.deepEqual(lista.body.puntos.map(p => p.name),
    ["Peaje Papiros", "Puerta de Hierro", "Alto de la Línea"],
    "se teclearon desordenados a propósito: el recorrido se entrega en el " +
    "orden de la secuencia, no en el orden en que alguien los escribió");
});

test("un punto sin coordenada se guarda y AVISA que no se puede cruzar con el rastro", async () => {
  const t = { token: JEFE.token };
  const ruta = corredor(24);

  const r = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 1, name: "Báscula de salida", eta_hours: 0.5 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(String(r.body.aviso), /coordenada/i,
    "sirve para el orden y NO para cruzarlo con el rastro, que viene en " +
    "coordenadas. Se dice al guardar, no se descubre el día que alguien " +
    "intente compararlos");
});

test("el plan imposible se rechaza: secuencia repetida, hora después del viaje, hora fuera de orden", async () => {
  const t = { token: JEFE.token };
  const ruta = corredor(24);

  const ok = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 2, name: "Puerta de Hierro", eta_hours: 6 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  const repetida = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 2, name: "Otro punto", eta_hours: 7 } });
  assert.equal(repetida.body.error, "SECUENCIA_OCUPADA",
    "dos puntos con la misma secuencia dejan el recorrido sin orden, y el " +
    "orden es lo único que hace que un punto esté antes que otro");
  assert.equal(repetida.body.ocupada_por, "Puerta de Hierro",
    "y nombra el que ya está, para que no haya que ir a buscarlo");

  const tarde = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 9, name: "Punto imposible", eta_hours: 30 } });
  assert.equal(tarde.body.error, "ETA_MAYOR_QUE_TRANSITO",
    "el corredor entero son 24 horas: un punto DEL camino no puede estar " +
    "previsto a las 30. O la hora está mal o el tránsito está mal, y guardarlo " +
    "haría que el recorrido se mida contra un plan imposible");
  assert.equal(tarde.body.transito_horas, 24);

  const antes = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 3, name: "Hacia atrás", eta_hours: 4 } });
  assert.equal(antes.body.error, "ETA_FUERA_DE_ORDEN",
    "el punto 3 no puede estar previsto antes que el 2: el orden del " +
    "recorrido tiene que coincidir con el reloj");
  assert.equal(antes.body.choca_con, "Puerta de Hierro");

  const despues = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 1, name: "Hacia adelante", eta_hours: 8 } });
  assert.equal(despues.body.error, "ETA_FUERA_DE_ORDEN",
    "y tampoco al revés: el 1 no puede estar después del 2. Se comprueba " +
    "contra los vecinos guardados, no contra el orden en que se teclearon");

  const seq = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 0, name: "Cero", eta_hours: 1 } });
  assert.equal(seq.body.error, "SECUENCIA_INVALIDA");

  const sinNombre = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 7, name: "   ", eta_hours: 1 } });
  assert.equal(sinNombre.body.error, "NOMBRE_REQUERIDO",
    "un punto sin nombre no se puede nombrar en una llamada a la " +
    "transportadora, que es para lo que existe");

  const noExiste = await call("POST", "/control-tower/routes/99999/checkpoints",
    { ...t, body: { sequence: 1, name: "X" } });
  assert.equal(noExiste.body.error, "RUTA_NO_EXISTE");
});

test("el plan del despacho pone la hora prevista de cada punto desde la SALIDA real", async () => {
  const t = { token: JEFE.token };
  const ruta = corredor(24);
  for (const [seq, nombre, eta] of [[1, "Peaje Papiros", 1.5],
                                    [2, "Puerta de Hierro", 6]]) {
    const r = await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
      { ...t, body: { sequence: seq, name: nombre, eta_hours: eta } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  const d = despacho({ routeId: ruta, departedAt: "2026-12-07 06:00:00" });
  const plan = await call("GET", `/control-tower/dispatches/${d}/route-plan`, t);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.equal(plan.body.sin_salida, false);
  assert.equal(plan.body.sin_ruta, false);
  assert.equal(plan.body.sin_puntos, false);

  assert.deepEqual(plan.body.puntos.map(p => p.hora_prevista),
    ["2026-12-07 07:30:00", "2026-12-07 12:00:00"],
    "la hora prevista es la salida real más las horas del plan: 06:00 + 1,5 y " +
    "06:00 + 6. Es la única cifra contra la que un retraso se puede defender");

  assert.equal(plan.body.paso_no_detectado, true,
    "y el sistema NO dice que el camión pasó por ninguno: para eso falta el " +
    "radio de la pregunta 21. Decirlo es mejor que dejar creer que una " +
    "columna vacía significa «no pasó»");
});

test("sin salida registrada NO se inventa la hora prevista desde la creación", async () => {
  const t = { token: JEFE.token };
  const ruta = corredor(24);
  await call("POST", `/control-tower/routes/${ruta}/checkpoints`,
    { ...t, body: { sequence: 1, name: "Peaje Papiros", eta_hours: 1.5 } });

  const d = despacho({ routeId: ruta, departedAt: null });
  const plan = await call("GET", `/control-tower/dispatches/${d}/route-plan`, t);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.equal(plan.body.sin_salida, true);
  assert.equal(plan.body.puntos.length, 1,
    "los puntos del plan se entregan igual: el orden del recorrido se conoce " +
    "antes de salir");
  assert.equal(plan.body.puntos[0].hora_prevista, null,
    "y NINGUNA hora de reloj. Calcularla desde la creación del despacho diría " +
    "que el camión va tarde por haberse creado ayer, y ésa es la clase de " +
    "cifra inventada que hace que nadie crea en la pantalla");
});

test("un despacho sin corredor asignado no es un corredor sin puntos, y se distingue", async () => {
  const t = { token: JEFE.token };
  const d = despacho({ routeId: null, departedAt: "2026-12-07 06:00:00" });

  const plan = await call("GET", `/control-tower/dispatches/${d}/route-plan`, t);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  assert.equal(plan.body.sin_ruta, true,
    "sin corredor asignado no hay plan posible, y eso NO se presenta como un " +
    "recorrido sin puntos: son dos cosas distintas de arreglar, y una pantalla " +
    "que las confunda manda a configurar el corredor equivocado");
  assert.deepEqual(plan.body.puntos, []);
});

test("el plan de un despacho de otra empresa no se ve", async () => {
  const t = { token: JEFE.token };
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(MI_ORG);
  if (!otra) return; // una sola empresa sembrada: nada que cruzar

  const ajeno = despacho({ routeId: corredor(24),
                           departedAt: "2026-12-07 06:00:00", org: otra.id });
  const plan = await call("GET", `/control-tower/dispatches/${ajeno}/route-plan`, t);
  assert.equal(plan.status, 404, JSON.stringify(plan.body));
  assert.equal(plan.body.error, "DISPATCH_NOT_FOUND");
});

});
