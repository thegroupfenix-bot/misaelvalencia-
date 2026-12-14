"use strict";
// GOS-197 · Una torre de control que no podía decir dónde va el camión.
//
// EL DEFECTO
//
// `ct_positions` y `ct_alerts` tenían tabla, con sus columnas completas —la
// posición con velocidad, rumbo, odómetro e ignición; la alerta con contacto,
// escalamiento y resolución— y **nadie las escribía nunca**.
//
// Una torre de control sin posiciones no puede decir dónde va el camión, y sin
// alertas registradas no puede explicar después por qué avisó **ni demostrar
// que avisó**. Lo encontró el barrido de tablas que nadie escribe (GOS-186).
//
// LO QUE NO DECIDÍ, Y ES LA PARTE IMPORTANTE
//
// CUÁNDO se levanta una alerta sola —a qué velocidad, cuántos metros fuera de
// ruta, cuántos minutos detenido— es política del negocio: depende de lo que
// GLV haya acordado con sus clientes y sus transportadoras. Un umbral inventado
// por mí haría que la torre avise de lo que no importa y calle lo que sí, y a
// la tercera alerta falsa nadie vuelve a mirar la pantalla. Queda como pregunta
// 20.
//
// Lo que se construyó es lo mecánico: registrar la posición que llega, levantar
// la alerta cuando el operador ve algo, y los tres pasos que una torre hace con
// ella —contactar, escalar, cerrar—, que son justo las columnas que la tabla ya
// tenía sin llenar.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-rastro-alertas";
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

const JEFE = H.seed("rastro_jefe", "SUPER_ADMIN");
const MI_ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
                 .get(JEFE.id).organization_id;

let n = 0;
function despacho(org = MI_ORG) {
  const i = ++n;
  return db.prepare(`INSERT INTO ct_dispatches
      (dispatch_code, state, organization_id)
    VALUES (?, 'EN_RUTA', ?)`)
    .run(`DSP-R-${String(i).padStart(4, "0")}`, org).lastInsertRowid;
}

describe("El rastro del viaje y las alertas", () => {

test("antes no había rastro, y la respuesta lo DICE en vez de fingir calma", async () => {
  const t = { token: JEFE.token };
  const d = despacho();

  const vacio = await call("GET", `/control-tower/dispatches/${d}/positions`, t);
  assert.equal(vacio.status, 200, JSON.stringify(vacio.body));
  assert.deepEqual(vacio.body.posiciones, []);
  assert.equal(vacio.body.sin_rastro, true,
    "sin posiciones NO se dice «detenido» ni «sin novedad»: se dice que no hay " +
    "rastro. Un vacío presentado como normalidad es lo que hace que nadie " +
    "pregunte por el camión que dejó de reportar");
  assert.equal(vacio.body.ultima, null);

  const r = await call("POST", `/control-tower/dispatches/${d}/positions`,
    { ...t, body: { recorded_at: "2026-12-07 08:15:00",
      latitude: 10.9685, longitude: -74.7813, speed_kmh: 62, heading: 180,
      odometer_km: 154_320, ignition: 1, provider: "Wialon" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const con = await call("GET", `/control-tower/dispatches/${d}/positions`, t);
  assert.equal(con.body.sin_rastro, false);
  assert.equal(con.body.posiciones.length, 1);
  assert.equal(con.body.ultima.speed_kmh, 62,
    "la última es lo que la torre pregunta primero: dónde va y a qué velocidad");
  assert.equal(con.body.ultima.provider, "Wialon");
});

test("el rastro va de la más vieja a la más nueva, y la última es la última", async () => {
  const t = { token: JEFE.token };
  const d = despacho();

  // Se mandan DESORDENADAS a propósito: las posiciones llegan por red y no
  // siempre en orden. Si la consulta ordenara por id en vez de por hora, la
  // «última» sería la que llegó de último y no la más reciente del camión.
  for (const [hora, km] of [["2026-12-07 10:00:00", 100],
                            ["2026-12-07 08:00:00", 50],
                            ["2026-12-07 09:00:00", 75]]) {
    const r = await call("POST", `/control-tower/dispatches/${d}/positions`,
      { ...t, body: { recorded_at: hora, latitude: 10.9, longitude: -74.8,
                      odometer_km: km } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  const rastro = await call("GET", `/control-tower/dispatches/${d}/positions`, t);
  assert.equal(rastro.body.posiciones.length, 3);
  assert.deepEqual(rastro.body.posiciones.map(p => p.odometer_km), [50, 75, 100],
    "ordenadas por la hora del REPORTE, no por el orden en que llegaron");
  assert.equal(rastro.body.ultima.odometer_km, 100,
    "y la última es la más reciente del camión, que es la que la torre mira");
});

test("una posición imposible se rechaza y no entra al rastro", async () => {
  const t = { token: JEFE.token };
  const d = despacho();

  for (const [lat, lon, err] of [[95, -74, "LATITUD_INVALIDA"],
                                 [10, -200, "LONGITUD_INVALIDA"],
                                 ["abc", -74, "LATITUD_INVALIDA"]]) {
    const r = await call("POST", `/control-tower/dispatches/${d}/positions`,
      { ...t, body: { latitude: lat, longitude: lon } });
    assert.equal(r.status, 400, `${lat}/${lon}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, err);
  }

  const rastro = await call("GET", `/control-tower/dispatches/${d}/positions`, t);
  assert.equal(rastro.body.posiciones.length, 0,
    "una posición fuera de rango pone el camión en un sitio que no existe: " +
    "guardarla ensucia el rastro de todas las demás");
});

test("la alerta recorre los tres pasos de una torre de control", async () => {
  const t = { token: JEFE.token };
  const d = despacho();

  const alta = await call("POST", `/control-tower/dispatches/${d}/alerts`,
    { ...t, body: { alert_type: "parada_no_prevista", severity: "MEDIA",
      latitude: 10.9, longitude: -74.8,
      detail: "Detenido 40 minutos en la variante" } });
  assert.equal(alta.status, 200, JSON.stringify(alta.body));
  assert.equal(alta.body.alert_type, "PARADA_NO_PREVISTA",
    "el tipo se normaliza en mayúsculas: «desvio» y «DESVIO» no pueden ser dos " +
    "tipos distintos cuando alguien cuente las alertas del mes");

  // 1 · Contactar al conductor.
  const contacto = await call("PATCH", `/control-tower/alerts/${alta.body.id}`,
    { ...t, body: { accion: "CONTACTO",
      resultado: "El conductor reporta pinchazo; cambiando llanta" } });
  assert.equal(contacto.status, 200, JSON.stringify(contacto.body));

  // 2 · Escalar.
  const escala = await call("PATCH", `/control-tower/alerts/${alta.body.id}`,
    { ...t, body: { accion: "ESCALAR", escalated_to: "Jefe de operaciones" } });
  assert.equal(escala.status, 200, JSON.stringify(escala.body));
  assert.ok(escala.body.aviso,
    "escalar sube la severidad a ALTA y se dice: escalar es declarar que deja " +
    "de ser rutina");

  // 3 · Cerrar.
  const cierre = await call("PATCH", `/control-tower/alerts/${alta.body.id}`,
    { ...t, body: { accion: "CERRAR",
      resultado: "Llanta cambiada, viaje reanudado 11:20" } });
  assert.equal(cierre.status, 200, JSON.stringify(cierre.body));

  const fila = db.prepare("SELECT * FROM ct_alerts WHERE id = ?")
                 .get(alta.body.id);
  assert.ok(fila.contacted_at, "quedó el contacto");
  assert.equal(fila.contact_result, "El conductor reporta pinchazo; cambiando llanta");
  assert.equal(fila.escalated_to, "Jefe de operaciones");
  assert.equal(fila.severity, "ALTA");
  assert.equal(fila.status, "CERRADA");
  assert.equal(fila.resolution, "Llanta cambiada, viaje reanudado 11:20");
  assert.equal(fila.closed_by, JEFE.id,
    "y quién la cerró, desde la sesión: una alerta cerrada sin autor no " +
    "explica nada después");

  // Las cuatro columnas que la tabla tenía sin llenar, ahora llenas.
  const lista = await call("GET", `/control-tower/dispatches/${d}/alerts`, t);
  assert.equal(lista.body.alerts.length, 1);
  assert.ok(lista.body.alerts[0].closed_by_name,
    "y la consulta trae el nombre, no el número");
});

test("cada paso exige decir en qué quedó", async () => {
  const t = { token: JEFE.token };
  const d = despacho();
  const a = await call("POST", `/control-tower/dispatches/${d}/alerts`,
    { ...t, body: { alert_type: "DESVIO" } });

  const sinResultado = await call("PATCH", `/control-tower/alerts/${a.body.id}`,
    { ...t, body: { accion: "CONTACTO" } });
  assert.equal(sinResultado.body.error, "RESULTADO_REQUERIDO",
    "registrar un contacto sin decir en qué quedó es anotar que se llamó, no " +
    "que se verificó");

  const sinDestino = await call("PATCH", `/control-tower/alerts/${a.body.id}`,
    { ...t, body: { accion: "ESCALAR" } });
  assert.equal(sinDestino.body.error, "DESTINATARIO_REQUERIDO",
    "escalar sin decir a quién deja la alerta en el aire");

  const sinResolucion = await call("PATCH", `/control-tower/alerts/${a.body.id}`,
    { ...t, body: { accion: "CERRAR" } });
  assert.equal(sinResolucion.body.error, "RESOLUCION_REQUERIDA");

  const inventada = await call("PATCH", `/control-tower/alerts/${a.body.id}`,
    { ...t, body: { accion: "ARCHIVAR", resultado: "x" } });
  assert.equal(inventada.body.error, "ACCION_INVALIDA");
  assert.deepEqual(inventada.body.valid, ["CONTACTO", "ESCALAR", "CERRAR"],
    "y el rechazo enumera las válidas en vez de dejar adivinando");
});

test("una alerta cerrada no se reabre", async () => {
  const t = { token: JEFE.token };
  const d = despacho();
  const a = await call("POST", `/control-tower/dispatches/${d}/alerts`,
    { ...t, body: { alert_type: "DESVIO" } });

  await call("PATCH", `/control-tower/alerts/${a.body.id}`,
    { ...t, body: { accion: "CERRAR", resultado: "falsa alarma" } });

  const otra = await call("PATCH", `/control-tower/alerts/${a.body.id}`,
    { ...t, body: { accion: "CERRAR", resultado: "otra cosa" } });
  assert.equal(otra.body.error, "ALERTA_YA_CERRADA");
  assert.ok(/es otra alerta/i.test(otra.body.detail),
    `si el problema volvió es OTRA alerta, y el rastro tiene que mostrar las ` +
    `dos: "${otra.body.detail}"`);

  // La resolución de la primera no se pisó.
  const fila = db.prepare("SELECT resolution FROM ct_alerts WHERE id = ?")
                 .get(a.body.id);
  assert.equal(fila.resolution, "falsa alarma");
});

test("nada de esto cruza de empresa", async () => {
  const OTRA = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1")
                 .get(MI_ORG);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");
  const ajena = despacho(OTRA.id);
  const t = { token: JEFE.token };

  // Reportar una posición en el despacho de otra empresa.
  const pos = await call("POST", `/control-tower/dispatches/${ajena}/positions`,
    { ...t, body: { latitude: 10.9, longitude: -74.8 } });
  assert.equal(pos.status, 400, JSON.stringify(pos.body));
  assert.equal(pos.body.error, "DISPATCH_NOT_FOUND",
    "un despacho de otra empresa responde «no existe»: distinguirlo diría qué " +
    "despachos tienen las otras empresas del grupo");

  // Leer su rastro.
  const rastro = await call("GET", `/control-tower/dispatches/${ajena}/positions`, t);
  assert.equal(rastro.status, 404, JSON.stringify(rastro.body));

  // Levantar una alerta en él.
  const al = await call("POST", `/control-tower/dispatches/${ajena}/alerts`,
    { ...t, body: { alert_type: "DESVIO" } });
  assert.equal(al.body.error, "DISPATCH_NOT_FOUND");

  // Y atender una alerta ajena: se siembra directo para que exista.
  const alertaAjena = db.prepare(`INSERT INTO ct_alerts
      (dispatch_id, alert_type, raised_at) VALUES (?, 'DESVIO', '2026-12-07')`)
    .run(ajena).lastInsertRowid;
  const atender = await call("PATCH", `/control-tower/alerts/${alertaAjena}`,
    { ...t, body: { accion: "CERRAR", resultado: "no es mía" } });
  assert.equal(atender.body.error, "ALERTA_NO_EXISTE");

  const sigue = db.prepare("SELECT status FROM ct_alerts WHERE id = ?")
                  .get(alertaAjena).status;
  assert.equal(sigue, "ABIERTA", "y la ajena sigue abierta");

  // Nada quedó escrito en el rastro ajeno.
  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM ct_positions WHERE dispatch_id = ?").get(ajena).c, 0);
});

});
