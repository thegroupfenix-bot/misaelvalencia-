"use strict";
// GOS-171 · La pantalla de la torre lee campos reales, incluidos los del «no».
//
// LO QUE MÁS IMPORTA DE ESTE ARCHIVO
//
// Dos de los tres endpoints contestan con CÓDIGO DE ERROR cuando la respuesta es
// «no», y traen la cifra: el piso del flete devuelve `FREIGHT_BELOW_MINIMUM` con
// el flete, el mínimo y cuánto falta.
//
// Esa es la respuesta por la que se preguntó. Si la pantalla la pintara como
// fallo —«algo salió mal»— escondería el dato y quien despacha reintentaría la
// misma consulta esperando otro resultado.
//
// Así que acá se afirma lo que casi nunca se prueba: QUE LOS CAMPOS DEL CAMINO
// DE ERROR EXISTEN Y TRAEN NÚMEROS. Es el camino que nadie mide, y en este
// módulo es el que decide si un camión sale.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-torre";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const H = require("./helpers/func-harness");
const C = require("./helpers/campos-de-pantalla");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const DESPACHADOR = H.seed("torre_op", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "TorreDeControl.jsx");

// `r` es el resultado de una consulta, `q` una fila de la cola del RNDC.
// `e` no va: el ayudante lo rechaza porque es el evento del navegador.
const RECORRE = ["r", "q"];

const PROPIOS = [
  "datos", "error", "queue", "ok",
  // La pantalla construye estos a partir de lo que escribe quien la usa.
  "note",
];

describe("La pantalla de la torre lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 12,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: DESPACHADOR.token };
  const { anotar, vistas } = C.anotador();

  // ─── El flete, por los TRES caminos ──────────────────────────────────────
  //
  // Por encima del mínimo, por debajo, y sin referencia. Los tres devuelven
  // campos distintos, y la pantalla pinta los tres de forma distinta: si solo
  // se probara el camino bueno, los campos del «no» quedarían sin medir y son
  // los que llevan la cifra.
  const arriba = await call("POST", "/control-tower/freight/check-floor",
    { ...t, body: { freightValue: 3000000, sicetacMinimum: 2600000 } });
  assert.equal(arriba.status, 200, JSON.stringify(arriba.body));
  anotar(arriba.body);

  const abajo = await call("POST", "/control-tower/freight/check-floor",
    { ...t, body: { freightValue: 2400000, sicetacMinimum: 2600000 } });
  assert.notEqual(abajo.status, 200,
    "un flete por debajo del mínimo contesta con código de error: es la " +
    "respuesta, no un fallo");
  anotar(abajo.body);

  const sinReferencia = await call("POST", "/control-tower/freight/check-floor",
    { ...t, body: { freightValue: 2400000, sicetacMinimum: null } });
  assert.equal(sinReferencia.status, 200, JSON.stringify(sinReferencia.body));
  anotar(sinReferencia.body);

  // ─── La novedad ──────────────────────────────────────────────────────────
  const porPeso = await call("POST", "/control-tower/issues/evaluate", { ...t, body: {
    deliveredAt: "2026-11-01", detectedAt: "2026-11-03", notorious: false,
    cargoMeasure: "PESO", plannedKg: 30000, quantityKg: 29700,
    tolerancePct: 0.5, detectedPlace: "Bodega del cliente" } });
  assert.equal(porPeso.status, 200, JSON.stringify(porPeso.body));
  anotar(porPeso.body);

  const porUnidades = await call("POST", "/control-tower/issues/evaluate", { ...t, body: {
    deliveredAt: "2026-11-01", detectedAt: "2026-11-02", notorious: false,
    cargoMeasure: "UNIDADES", plannedKg: 1000, quantityUnits: 980,
    tolerancePct: 1 } });
  assert.equal(porUnidades.status, 200, JSON.stringify(porUnidades.body));
  anotar(porUnidades.body);

  // Las fechas AL REVÉS, que es el defecto 34: la pantalla lo pinta primero y
  // en rojo, y para eso necesita que el campo exista.
  const alReves = await call("POST", "/control-tower/issues/evaluate", { ...t, body: {
    deliveredAt: "2026-11-03", detectedAt: "2026-11-01", notorious: false,
    cargoMeasure: "PESO", plannedKg: 30000, quantityKg: 29700 } });
  anotar(alReves.body);

  // ─── La cola del RNDC ────────────────────────────────────────────────────
  const encolado = await call("POST", "/control-tower/rndc/enqueue", { ...t, body: {
    processId: "11", processName: "Manifiesto de carga",
    documentKind: "MANIFIESTO", payload: "{}" } });
  assert.equal(encolado.status, 200, JSON.stringify(encolado.body));
  anotar(encolado.body);

  const cola = await call("GET", "/control-tower/rndc/queue", t);
  (cola.body.queue || []).forEach(anotar);

  assert.ok(vistas.size > 20,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron lo creado y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("la torre de control", faltan,
              "tests/pantalla-torre-lee-campos-reales.test.js"));
});

test("el «no» del flete trae la CIFRA, no solo el nombre del error", async () => {
  // La afirmación que justifica el archivo. Sin estos tres números la pantalla
  // solo podría decir «no se puede», que es el dato que no sirve: nadie sabe
  // cuánto hay que subir el flete.
  const r = await call("POST", "/control-tower/freight/check-floor",
    { token: DESPACHADOR.token,
      body: { freightValue: 2400000, sicetacMinimum: 2600000 } });

  assert.equal(r.body.error, "FREIGHT_BELOW_MINIMUM", JSON.stringify(r.body));
  for (const campo of ["freight", "minimum", "shortfall", "detail"]) {
    assert.ok(campo in r.body,
      `falta ${campo} en el «no»: ${JSON.stringify(r.body)}`);
  }
  assert.equal(r.body.shortfall, 200000,
    "el faltante tiene que venir calculado: si la pantalla lo restara, " +
    "habría dos aritméticas del mismo número");
  assert.equal(r.body.shortfall, r.body.minimum - r.body.freight,
    "y tiene que cuadrar con los otros dos, o la pantalla mostraría tres " +
    "cifras que no se explican entre sí");
});

test("sin referencia del mínimo NO dice que cumple", async () => {
  // La diferencia que la pantalla pinta en amarillo y no en verde: «no se
  // comparó» no es «cumple». Si el servicio devolviera `ok` sin más, la
  // pantalla no tendría con qué distinguirlos.
  const r = await call("POST", "/control-tower/freight/check-floor",
    { token: DESPACHADOR.token,
      body: { freightValue: 2400000, sicetacMinimum: null } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.checked, false,
    "`checked: false` es lo que permite decir «no se verificó» en vez de " +
    "«cumple»");
  assert.ok(r.body.note, "y trae la nota que la pantalla muestra");
});

test("las fechas al revés se señalan, y es el defecto 34", async () => {
  // Con la detección anterior a la entrega, el reclamo salía SIEMPRE en plazo.
  // Las dos casillas están juntas en el formulario y se intercambian.
  const t = { token: DESPACHADOR.token };
  const r = await call("POST", "/control-tower/issues/evaluate", { ...t, body: {
    deliveredAt: "2026-11-03", detectedAt: "2026-11-01", notorious: false,
    cargoMeasure: "PESO", plannedKg: 30000, quantityKg: 29700 } });

  assert.ok(r.body.fechas_incoherentes,
    `las fechas invertidas tienen que venir señaladas: ${JSON.stringify(r.body)}`);
  assert.notEqual(r.body.within_deadline, true,
    "y NO puede decir que está en plazo: con esas fechas el plazo no se " +
    "puede contar, y un reclamo que dijera estar en plazo sería falso");
});

test("encolar dos veces el mismo proceso no duplica el envío", async () => {
  // La idempotencia que la pantalla explica. Si el segundo encolado creara otra
  // fila, el registro recibiría el mismo manifiesto dos veces.
  const t = { token: DESPACHADOR.token };
  const cuerpo = { processId: "32", processName: "Remesa",
                   documentKind: "REMESA", payload: '{"uno":1}' };

  const uno = await call("POST", "/control-tower/rndc/enqueue", { ...t, body: cuerpo });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));
  assert.equal(uno.body.duplicate, false);

  const dos = await call("POST", "/control-tower/rndc/enqueue", { ...t, body: cuerpo });
  assert.equal(dos.status, 200, JSON.stringify(dos.body));
  assert.equal(dos.body.duplicate, true,
    "el segundo tiene que volver marcado como duplicado, que es lo que la " +
    "pantalla muestra como «ya estaba encolado» y no como fallo");
  assert.equal(dos.body.id, uno.body.id, "y es la MISMA fila, no otra");

  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM ct_rndc_queue WHERE process_id = '32'").get().c, 1,
    "en la base queda UNA fila: dos filas serían dos envíos al registro");
});

});
