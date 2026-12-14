"use strict";
// GOS-179 · La pantalla de condiciones comerciales lee campos reales, y los
// 90 y 120 días del dueño viven en UN solo sitio.
//
// QUÉ CUBRE Y POR QUÉ IMPORTA
//
// `POST /operation-terms` y `PATCH /operation-terms/:id` son el espacio que el
// dueño pidió por escrito —«así se fijan porcentajes, anticipos, forma de pago,
// adicional tiempos de pago, en qué momento»—. El servidor lo tenía completo y
// no había dónde usarlo: las condiciones solo se podían cambiar por API, y el
// margen mínimo es lo que decide qué cotizaciones se autorizan solas.
//
// LO QUE ESTE ARCHIVO FIJA, QUE NO ES LA PANTALLA
//
// 1 · EL AVISO DEL PLAZO SALE DEL SERVIDOR. Su respuesta C4 fue «90 días máximo
//     normal, pero hay casos de 120 días». Esos números vivían dentro de
//     `services/einvoicing.js`; ahora viven en `services/plazosAcordados.js` y
//     los leen los dos módulos. Escribirlos en la pantalla habría sido la
//     tercera copia de una respuesta del dueño.
//
//     Se afirma acá que el servicio devuelve el aviso al crear y al cambiar, y
//     que distingue TRES tramos: dentro de lo normal, excepcional —que el dueño
//     nombró— y fuera de lo acordado. Juntar los dos últimos haría que un plazo
//     de 120 se viera igual que uno de 300, y uno de ellos él lo dijo.
//
// 2 · NO BLOQUEA. Un plazo de 150 días no es un error de digitación, es un
//     acuerdo que el dueño no ha mencionado. El sistema avisa y deja pasar,
//     porque bloquear lo pondría a decidir una condición comercial que no le
//     corresponde. Hay prueba de que el documento SE CREA.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-condiciones";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const H = require("./helpers/func-harness");
const C = require("./helpers/campos-de-pantalla");
const plazos = require("../services/plazosAcordados");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("cond_jefe", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "CondicionesComerciales.jsx");

// `t` es un tipo de operación, `f` una fila del historial, `p` una entrada del
// catálogo de porcentajes que la pantalla arma, `editando` el tipo abierto.
const RECORRE = ["t", "f", "p", "editando", "campos"];

const PROPIOS = [
  "datos", "error", "terms", "history", "ok",
  // Las dos claves del catálogo de porcentajes, que la pantalla escribe.
  "k", "h",
];

describe("La pantalla de condiciones comerciales lee campos reales", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 12,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: JEFE.token };
  const { anotar, vistas } = C.anotador();

  const lista = await call("GET", "/operation-terms?all=1", t);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  const terms = lista.body.terms || [];
  assert.ok(terms.length > 0,
    "el catálogo de tipos de operación no puede venir vacío: sin tipos, una " +
    "cotización no tiene margen mínimo contra el que compararse");
  terms.forEach(anotar);

  // Se CAMBIA uno de verdad, para que el historial traiga filas. Sin un cambio
  // el historial viene vacío y las seis columnas que la pantalla muestra en esa
  // tabla no se comparan contra nada: la prueba diría que está bien sin haber
  // mirado un tercio de lo que lee. Es el defecto que cometí en GOS-178.
  const victima = terms[0];
  const cambio = await call("PATCH", `/operation-terms/${victima.id}`, { ...t, body: {
    notes: "Nota puesta por la prueba de campos",
    reason: "Verificar que el historial registra el cambio" } });
  assert.equal(cambio.status, 200, JSON.stringify(cambio.body));

  const uno = await call("GET", `/operation-terms/${victima.code}`, t);
  assert.equal(uno.status, 200, JSON.stringify(uno.body));
  anotar(uno.body.terms);
  const hist = uno.body.history || [];
  assert.ok(hist.length > 0,
    `el historial no puede venir vacío después de cambiar: ` +
    `${JSON.stringify(uno.body).slice(0, 200)}`);
  hist.forEach(anotar);

  assert.ok(vistas.size > 20,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las ` +
    `rutas no devolvieron lo pedido y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("las condiciones comerciales", faltan,
              "tests/pantalla-condiciones-comerciales.test.js"));
});

test("los 90 y 120 días del dueño están en UN solo sitio", () => {
  // El archivo existe y los expone. Si alguien los volviera a escribir dentro
  // de otro módulo, esta prueba no lo vería —no es un detector de copias— pero
  // sí fija que ESTE es el sitio donde están y que los dos tramos son
  // distintos, que es lo que una copia tiende a aplanar.
  assert.equal(plazos.PLAZO_NORMAL, 90,
    "«90 días máximo normal», respuesta C4 del dueño");
  assert.equal(plazos.PLAZO_EXCEPCIONAL, 120,
    "«pero hay casos de 120 días», la misma respuesta");

  assert.equal(plazos.evaluarPlazo(30), null,
    "treinta días está dentro de lo normal y no merece aviso: un sistema que " +
    "avisa de todo enseña a ignorar los avisos");
  assert.equal(plazos.evaluarPlazo(90), null, "noventa es el máximo normal");

  const cien = plazos.evaluarPlazo(100);
  assert.equal(cien.nivel, "EXCEPCIONAL",
    "cien días pasa de lo normal pero está por debajo de los 120 que el dueño " +
    "mencionó: es excepcional y acordado");

  const trescientos = plazos.evaluarPlazo(300);
  assert.equal(trescientos.nivel, "FUERA_DE_LO_ACORDADO",
    "trescientos está por encima del caso más largo que él nombró");
  assert.notEqual(cien.nivel, trescientos.nivel,
    "si los dos tramos dieran lo mismo, un plazo de 120 —que el dueño dijo " +
    "que existe— se vería igual que uno de 300, y uno de ellos él lo dijo");

  // Y el aviso dice los números, no «fuera de rango»: quien lo lee tiene que
  // poder saber contra qué se comparó sin abrir el código.
  assert.ok(trescientos.aviso.includes("120"),
    `el aviso tiene que citar el plazo acordado: "${trescientos.aviso}"`);
});

test("el servidor avisa del plazo al crear, y NO bloquea", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/operation-terms", { ...t, body: {
    code: "PRUEBA_PLAZO_LARGO", name: "Prueba de plazo largo",
    margin_min_pct: 12, payment_term_days: 150,
    payment_trigger: "contra documentos" } });

  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.ok, true,
    "un plazo de 150 días NO se bloquea: el plazo lo acuerda el dueño, no el " +
    "sistema. Bloquearlo pondría al sistema a decidir una condición comercial");
  assert.ok(r.body.aviso,
    `pero tiene que avisar: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.plazo.nivel, "FUERA_DE_LO_ACORDADO");

  // Y el aviso llega por el campo `aviso`, que es el que `useAccion` muestra
  // POR ENCIMA del mensaje de éxito. No es casual: si el servidor tiene algo
  // que advertir, es más importante que «listo».
  assert.ok(r.body.aviso.includes("150"),
    `el aviso tiene que nombrar el plazo que se guardó: "${r.body.aviso}"`);
});

test("dentro de lo normal no hay aviso que estorbe", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/operation-terms", { ...t, body: {
    code: "PRUEBA_PLAZO_NORMAL", name: "Prueba de plazo normal",
    margin_min_pct: 12, payment_term_days: 60,
    payment_trigger: "contra entrega" } });

  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.aviso, undefined,
    "sesenta días está dentro de lo acordado: un aviso acá enseñaría a " +
    "ignorar los avisos de verdad");
});

test("el margen objetivo por debajo del mínimo se rechaza, con los dos números", async () => {
  const t = { token: JEFE.token };

  // Los dos números son válidos por separado —0 a 99,99— así que esto pasa
  // desapercibido si nadie compara el par. El efecto es una banda de
  // negociación que el sistema bloquea entera.
  const r = await call("POST", "/operation-terms", { ...t, body: {
    code: "PRUEBA_INVERTIDO", name: "Prueba de rango invertido",
    margin_min_pct: 20, margin_target_min_pct: 10, margin_target_max_pct: 30 } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "DATOS_INVALIDOS");
  assert.ok(String(r.body.detail).includes("10") && String(r.body.detail).includes("20"),
    `el rechazo tiene que decir los dos números, porque cada uno es válido ` +
    `por separado y el problema es el par: "${r.body.detail}"`);
});

test("el código no se puede cambiar, y el servidor lo dice", async () => {
  const t = { token: JEFE.token };

  const creado = await call("POST", "/operation-terms", { ...t, body: {
    code: "PRUEBA_CODIGO", name: "Prueba de código", margin_min_pct: 15 } });
  assert.equal(creado.status, 201, JSON.stringify(creado.body));

  const r = await call("PATCH", `/operation-terms/${creado.body.id}`, { ...t, body: {
    code: "OTRO_CODIGO", reason: "Intentar renombrar" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "CODIGO_INMUTABLE",
    "la pantalla bloquea el campo al editar porque el servidor lo rechaza: " +
    "ofrecer un campo que va a ser rechazado enseña que los botones mienten");
});

});
