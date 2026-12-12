"use strict";
// GOS-250 · El barrido de cifras, quinta tanda, y cierra el frente.
//
// LO QUE QUEDABA DE VERDAD ERA POCO, Y DECIRLO ES LA MITAD DEL TRABAJO
//
// El medidor marcaba treinta y dos escrituras. Al medirlas una por una, casi
// todas ya estaban defendidas por una guarda PROPIA del módulo que el medidor
// no sabe reconocer, y la forma de la guarda es distinta en cada caso:
//
//   · las COORDENADAS no son ambiguas y no necesitan lector. Una latitud va de
//     -90 a 90, así que no hay agrupación de miles posible: el punto solo puede
//     ser decimal. Y el rango ya está comprobado.
//   · el PLAZO DE REINTEGRO y la MATRIZ DE RIESGOS exigen enteros, así que
//     «1.500» se cae por no ser entero.
//   · los REQUISITOS SANITARIOS tienen su propio lector de días.
//
// Lo que sí quedaba abierto es lo que esta prueba defiende: los tres pesos de
// la operación del cliente, las horas de una capacitación y la precisión del
// GPS de una firma.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-barrido-5";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("barrido5", "SUPER_ADMIN");
  for (const m of ["client-reports", "management", "control-tower"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(U.id, m);
  }
});
after(() => server && server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── Los tres pesos de la operación del cliente ─────────────────────────────

test("el peso declarado de una operación no entra ambiguo: de él sale la merma", async () => {
  // De estos tres pesos NO sale un dato informativo: sale la MERMA que se le
  // reporta al cliente, y la merma es lo que un cliente discute y lo que
  // sustenta o hunde un reclamo al transportador o al armador.
  const mal = await call("POST", "/client-reports/operations",
    { client_name: "Cliente de prueba", declared_kg: "1.500", received_kg: 1480 });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");
  assert.equal(mal.body.field, "declared_kg");

  const bien = await call("POST", "/client-reports/operations", {
    client_name: "Cliente de prueba", declared_kg: "1500000",
    received_kg: "1480000", delivered_kg: "1475000",
  });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const o = db.prepare(`SELECT declared_kg d, received_kg r, delivered_kg e
    FROM client_operations ORDER BY id DESC LIMIT 1`).get();
  assert.equal(typeof o.d, "number");
  assert.equal(o.d, 1_500_000);
  assert.equal(o.r, 1_480_000);
  assert.equal(o.e, 1_475_000);
});

test("la merma que se le reporta al cliente sale de números, no de texto", () => {
  // Lo que importa no es que la cifra se guarde: es que el PORCENTAJE que se
  // le manda al cliente tenga sentido. Un declarado de 1,5 contra un recibido
  // de 1.480.000 da una merma de noventa y ocho millones por ciento.
  const cr = require("../services/clientReports");
  // `operationSummary` recibe el ID, no la fila: mi primera versión le pasó la
  // fila y la consulta se quedó sin parámetros. La leí del servicio en vez de
  // adivinarla.
  const fila = db.prepare(
    "SELECT id FROM client_operations ORDER BY id DESC LIMIT 1").get();
  const resumen = cr.operationSummary(fila.id, U.id);
  assert.ok(resumen, "no hubo resumen");
  const merma = resumen.merma_descargue_pct;
  assert.ok(merma !== null && Number.isFinite(merma), `merma = ${merma}`);
  assert.ok(merma > 0 && merma < 10,
    `la merma salió en ${merma} %: con 1.500.000 declarados y 1.480.000 ` +
    `recibidos tiene que ser del orden del 1,3 %`);
});

// ─── Las horas de una capacitación ──────────────────────────────────────────

test("las horas de una capacitación no entran ambiguas", () => {
  // Entran en el indicador de horas de formación por trabajador, que se
  // reporta, y en la constancia que se le da a la persona.
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA NO MEDÍA NADA, otra vez.
  //
  // Llamaba a `registrarCapacitacion`, que no existe —se llama
  // `crearCapacitacion`— y tenía una salida «si el servicio no expone la
  // función, pasa». O sea: el nombre estaba mal, la salida se activaba y la
  // prueba quedaba verde sin tocar el arreglo. Es el MISMO patrón que yo mismo
  // marqué en GOS-247, cometido dos ciclos después. El nombre se leyó de los
  // exports y la salida se quitó: si la función no existe, esto revienta, que
  // es lo que debe pasar.
  const mg = require("../services/managementCore");
  const r = mg.crearCapacitacion({ topic: "Trabajo en alturas",
    durationHours: "1.500", userId: U.id });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "NUMERO_AMBIGUO");
  assert.equal(r.field, "duration_hours");
});

// ─── La precisión del GPS de una firma ──────────────────────────────────────

test("la precisión del GPS de una firma no entra ambigua, y la coordenada NO se toca", () => {
  // La distinción de esta tanda, en un solo caso: la COORDENADA no es ambigua
  // —va de -90 a 90, así que no hay agrupación de miles posible— y la
  // PRECISIÓN sí, porque está en metros. Una firma con precisión de 1,5 m dice
  // que la persona estaba donde dice; con 1.500 m dice que estaba en algún
  // lugar del puerto.
  const cifras = require("../utils/cifras");
  // La coordenada: el lector NO se le aplica, y esta prueba fija ese criterio.
  assert.equal(cifras.numeroAmbiguo("4.650"), true,
    "el lector general SÍ considera ambigua la forma; por eso la coordenada no pasa por él");
  // Y la precisión sí se lee.
  const p = cifras.leerCifra("1.500", "gps_accuracy");
  assert.equal(p.ok, false);
  assert.equal(p.error, "NUMERO_AMBIGUO");
  const q = cifras.leerCifra("1500", "gps_accuracy");
  assert.equal(q.value, 1500);
});

// ─── Lo que NO se tocó, fijado para que nadie lo "arregle" encima ───────────

test("una latitud con punto decimal sigue entrando, y el rango sigue gobernando", () => {
  const ct = require("../services/controlTower");
  // 4,65 es Bogotá. Si alguien le pusiera el lector de cifras a la latitud,
  // esto se pondría rojo, que es justo lo que tiene que pasar.
  const dentro = ct.registrarPosicion({ dispatchId: 999_999, latitude: "4.650",
    longitude: "-74.100", userId: U.id });
  assert.notEqual(dentro.error, "NUMERO_AMBIGUO",
    "se le aplicó el lector de cifras a una coordenada: una latitud no puede " +
    "tener separador de miles, así que el punto solo puede ser decimal");

  // Y el rango sigue siendo la guarda que importa.
  const fuera = ct.registrarPosicion({ dispatchId: 999_999, latitude: 95,
    longitude: 0, userId: U.id });
  assert.equal(fuera.ok, false);
  assert.equal(fuera.error, "LATITUD_INVALIDA");
});

test("el plazo de reintegro sigue exigiendo un entero", () => {
  // Exige entero, así que «1.500» se cae por no ser entero y no hace falta
  // lector. Queda fijado para que el barrido no agregue una guarda sobre otra.
  const fx = require("../services/fxDeclarations");
  const r = fx.fijarPlazo({ days: "1.500", source: "DCIP-83 capítulo 3" },
    { id: U.id, role: "SUPER_ADMIN" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "PLAZO_INVALIDO");
});

// ─── Las dos últimas del frente ─────────────────────────────────────────────

test("el peso promedio de una raza no entra ambiguo", async () => {
  // Es el dato con el que se estima cuántas cabezas caben en un embarque y
  // cuánto va a pesar: un promedio de 1,5 kg en vez de 450 convierte la
  // estimación en nada.
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(U.id, "price-center");
  const mal = await call("POST", "/price-center/breeds",
    { species: "BOVINO", name: "Brahman ambiguo", avg_weight_kg: "1.500" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");
  assert.equal(mal.body.field, "avg_weight_kg");

  const bien = await call("POST", "/price-center/breeds",
    { species: "BOVINO", name: "Brahman", avg_weight_kg: "450" });
  assert.equal(bien.status, 201, JSON.stringify(bien.body));
  const b = db.prepare("SELECT avg_weight_kg a FROM pc_breeds WHERE id=?").get(bien.body.id);
  assert.equal(typeof b.a, "number");
  assert.equal(b.a, 450);
});

test("el puntaje de una capacitación no entra ambiguo", () => {
  // Es la evidencia de que la persona aprobó, y lo que se le muestra a un
  // auditor cuando pregunta si el trabajador está formado para la tarea.
  const mg = require("../services/managementCore");
  const cap = mg.crearCapacitacion({ topic: "Manejo de montacargas",
    durationHours: 8, userId: U.id });
  assert.equal(cap.ok, true, JSON.stringify(cap));
  const r = mg.registrarAsistencia({ trainingId: cap.id, personName: "Prueba Prueba",
    score: "1.500", userId: U.id });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "NUMERO_AMBIGUO");
  assert.equal(r.field, "score");
});
