"use strict";
// GOS-160 · Cada campo que la pantalla de SST lee existe en la respuesta.
//
// POR QUÉ ESTE ARCHIVO
//
// `tests/pantalla-lee-campos-reales.test.js` mide UNA pantalla, la de
// documentos comerciales, con su ruta escrita a mano en una constante. La de
// SST —novecientas líneas nuevas, seis endpoints— no estaba cubierta por nada.
//
// Y es justo la clase de defecto que este proyecto ya pagó tres veces: una
// pantalla que lee `carrier` donde el servidor manda otra cosa muestra cinco
// columnas en blanco, no falla, y nadie se entera. En esta misma pantalla yo
// escribí `progress.percent` cuando el campo se llama `avance_pct`: el aviso
// habría dicho «Avance del plan: —%» con el respaldo que yo mismo había puesto,
// y el error se habría escondido detrás de mi propio guion.
//
// QUÉ MIDE, Y CUÁL ES SU LÍMITE, DICHO
//
// Extrae del archivo de la pantalla los campos que lee por las variables con
// que recorre cada lista —`h.code`, `ins.inspection_code`, `e.delivery_code`...—
// y comprueba que cada nombre exista en la UNIÓN de lo que devuelven los seis
// endpoints de SST, con datos reales creados por sus propias rutas.
//
// El límite: un campo que exista en OTRO endpoint del módulo pasa. No distingue
// de cuál lo lee. Lo digo en vez de insinuar que mide más, porque lo que sí
// atrapa es el caso real —un nombre que no existe en NINGUNA parte, que es
// cómo se ven `percent`, `net_weight` o `annual_plans`— y apretarlo más
// exigiría atar cada variable a su consulta, que es un analizador y no una
// prueba.
//
// La cuenta mínima de campos extraídos está afirmada: si la expresión deja de
// reconocer la forma del archivo, la prueba diría «cero campos mal» siendo que
// no miró ninguno, y eso ya pasó dos veces en este repositorio.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// El entorno va ANTES del arnés: el arnés carga la base y firma los tokens al
// importarse, y sin el secreto revienta con «secretOrPrivateKey must have a
// value» antes de que corra una sola prueba.
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-sst";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || require("node:crypto").randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const ADMIN = H.seed("sstp_admin", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Sst.jsx");

// Las variables con que la pantalla recorre cada lista. Están acá y no en una
// expresión genérica porque `f.activity` o `cab.location` son el FORMULARIO
// —lo que la pantalla manda— y no lo que lee de la respuesta: medirlos juntos
// confundiría las dos direcciones.
// `e` NO está en la lista, y es la lección que esta misma prueba destapó: en
// todo el repositorio `e` es el EVENTO del navegador —`e.target.value`—, así
// que incluirlo hacía que `target` apareciera como «campo que el servidor no
// devuelve». Era un falso positivo, la misma colisión de ancla de una letra que
// ya costó tres en la detectora de campos de las tablas.
//
// Lo que se arregló fue el NOMBRE en la pantalla —la fila de entregas se llama
// `ent` y la de exámenes `ex`—, no la excusa acá: excusar `target` habría
// dejado el ancla ambigua y con ella cualquier campo leído por `e.` sin medir.
const RECORRE = ["h", "ins", "ent", "ex", "a", "it", "p"];

function camposQueLee() {
  const fuente = fs.readFileSync(PANTALLA, "utf8")
    // Los comentarios se BLANQUEAN, no se borran: este archivo nombra campos
    // dentro de los comentarios que explican los defectos, y contarlos como
    // uso real volvería la prueba inútil justo donde está la explicación.
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  const leidos = new Set();
  const re = new RegExp(`\\b(?:${RECORRE.join("|")})\\.([a-z_][a-z0-9_]*)`, "g");
  for (const m of fuente.matchAll(re)) leidos.add(m[1]);
  return leidos;
}

// Lo que la pantalla construye o recibe por otra vía, no de una respuesta.
const PROPIOS = new Set([
  "id",          // lo trae todo y además se usa como llave de React
  // Viene de `/management/findings`, que es OTRO módulo: la pantalla ofrece los
  // hallazgos abiertos para ligar un no conforme, y esos no los devuelve SST.
  // No se excusa el campo por comodidad: se nombra de dónde viene.
  "finding_code", "description",
  "map", "filter", "length", "trim", "slice", "join",  // métodos, no campos
  "replace", "split", "some", "every", "forEach",
  "k", "t", "v", "c",   // claves de las listas de opciones de la pantalla
  "score",       // objeto anidado; sus campos se miden aparte
  "items",       // viene en varias respuestas y se arma en otras
  "progress",    // objeto anidado del plan
]);

describe("La pantalla de SST lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta de SST", async () => {
  const leidos = camposQueLee();
  assert.ok(leidos.size > 15,
    `la extracción encontró ${leidos.size} campos. Si bajó tanto, la expresión ` +
    `dejó de reconocer la forma del archivo y esta prueba no mide nada.`);

  // ─── Datos reales, creados por las rutas de la pantalla ──────────────────
  const t = { token: ADMIN.token };

  const peligro = await call("POST", "/sst/hazards", { ...t, body: {
    activity: "Descargue de granel", hazard_desc: "Material particulado",
    hazard_class: "FISICO", nd: 6, ne: 3, nc: 25, effects: "Irritación",
    exposed_count: 12, proposed_controls: "Respirador" } });
  assert.equal(peligro.status, 200, JSON.stringify(peligro.body));

  const insp = await call("POST", "/sst/inspections", { ...t, body: {
    inspection_type: "LOCATIVA", location: "Bodega 3", summary: "Recorrido",
    items: [{ item: "Extintores", result: "NO_CONFORME", severity: "ALTA",
              observation: "Sin carga" }] } });
  assert.equal(insp.status, 200, JSON.stringify(insp.body));

  const epp = await call("POST", "/sst/ppe", { ...t, body: {
    person_name: "Trabajador de prueba", person_document: "CC-1",
    position: "Operario", reason: "NUEVO",
    items: [{ item: "Casco", qty: 1, talla: "M" }] } });
  assert.equal(epp.status, 200, JSON.stringify(epp.body));

  const emo = await call("POST", "/sst/medical-exams", { ...t, body: {
    person_name: "Trabajador de prueba", person_document: "CC-1",
    position: "Operario", exam_type: "INGRESO", performed_at: "2026-12-01",
    valid_until: "2027-12-01", provider: "IPS", aptitude: "APTO" } });
  assert.equal(emo.status, 200, JSON.stringify(emo.body));

  const auto = await call("POST", "/sst/assessments",
                          { ...t, body: { year: 2041, standard_set: "60" } });
  assert.equal(auto.status, 200, JSON.stringify(auto.body));
  const cal = await call("PUT", `/sst/assessments/${auto.body.id}/items`, { ...t, body: {
    items: [{ standard_code: "1.1.1", standard_name: "Responsable del SG-SST",
              cycle: "PLANEAR", max_score: 0.5, obtained: 0.5, complies: "SI" }] } });
  assert.equal(cal.status, 200, JSON.stringify(cal.body));

  const plan = await call("POST", "/sst/plans", { ...t, body: { year: 2041 } });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const actividad = await call("POST", `/sst/plans/${plan.body.id}/activities`,
    { ...t, body: { description: "Capacitación", phva: "HACER",
                    planned_date: "2041-03-01" } });
  assert.equal(actividad.status, 200, JSON.stringify(actividad.body));

  // ─── Las claves que de verdad llegan ─────────────────────────────────────
  const devueltos = new Set();
  const anotar = (fila) => {
    if (!fila || typeof fila !== "object") return;
    for (const k of Object.keys(fila)) devueltos.add(k);
  };

  const hz = await call("GET", "/sst/hazards", t);
  (hz.body.hazards || []).forEach(anotar);

  const ins = await call("GET", "/sst/inspections", t);
  (ins.body.inspections || []).forEach(x => {
    anotar(x); (x.items || []).forEach(anotar);
  });

  const pp = await call("GET", "/sst/ppe", t);
  (pp.body.deliveries || []).forEach(x => {
    anotar(x);
    // Los elementos de la entrega viajan DENTRO de `items_json` y la ruta los
    // devuelve ya convertidos en `items`. Sin recorrerlos, `qty` y `talla`
    // salían como campos inexistentes cuando el servidor sí los devuelve: la
    // prueba no estaba mirando donde el dato vive.
    (x.items || []).forEach(anotar);
  });

  const ex = await call("GET", "/sst/medical-exams", t);
  (ex.body.exams || []).forEach(anotar);

  const au = await call("GET", "/sst/assessments", t);
  (au.body.assessments || []).forEach(anotar);

  const pl = await call("GET", "/sst/plans", t);
  (pl.body.plans || []).forEach(anotar);

  const ac = await call("GET", `/sst/plans/${plan.body.id}/activities`, t);
  (ac.body.activities || []).forEach(anotar);

  assert.ok(devueltos.size > 25,
    `las respuestas trajeron ${devueltos.size} claves distintas: si son tan ` +
    `pocas, las rutas no devolvieron las filas creadas y la comparación de ` +
    `abajo no significa nada`);

  const faltan = [...leidos].filter(c => !devueltos.has(c) && !PROPIOS.has(c));
  assert.deepEqual(faltan.sort(), [],
    `la pantalla de SST lee ${faltan.length} campo(s) que NINGUNA respuesta de ` +
    `SST devuelve. No falla: muestra un guion o una columna en blanco, y quien ` +
    `la mira concluye que el dato no existe.\\n\\n` +
    `Campos: ${faltan.join(", ")}\\n\\n` +
    `Si el campo es legítimo y viene por otra vía, agréguelo a PROPIOS en este ` +
    `archivo con su motivo. Si es un nombre escrito de memoria, léalo del ` +
    `servidor.`);
});

test("los campos anidados que la pantalla lee también existen", async () => {
  // `a.score.total` y `r.progress.avance_pct` no los ve la extracción de
  // arriba, porque van en un objeto anidado. Son los dos que más importan: el
  // avance del plan y la calificación de la autoevaluación son las cifras que
  // la empresa reporta.
  //
  // `avance_pct` es exactamente el que yo escribí como `percent`.
  const t = { token: ADMIN.token };
  const fuente = fs.readFileSync(PANTALLA, "utf8")
    .replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

  const plan = await call("POST", "/sst/plans", { ...t, body: { year: 2042 } });
  const ac = await call("GET", `/sst/plans/${plan.body.id}/activities`, t);
  assert.ok(ac.body.progress, JSON.stringify(ac.body).slice(0, 200));

  for (const m of fuente.matchAll(/\bprogress\.([a-z_][a-z0-9_]*)/g)) {
    assert.ok(m[1] in ac.body.progress,
      `la pantalla lee progress.${m[1]} y el servidor manda ` +
      `${Object.keys(ac.body.progress).join(", ")}`);
  }

  const auto = await call("POST", "/sst/assessments",
                          { ...t, body: { year: 2042, standard_set: "60" } });
  const cal = await call("PUT", `/sst/assessments/${auto.body.id}/items`, { ...t, body: {
    items: [{ standard_code: "2.1.1", standard_name: "Política", cycle: "PLANEAR",
              max_score: 1, obtained: 1, complies: "SI" }] } });
  assert.ok(cal.body.score, JSON.stringify(cal.body).slice(0, 200));

  for (const m of fuente.matchAll(/\bscore\.([a-z_][a-z0-9_]*)/g)) {
    assert.ok(m[1] in cal.body.score,
      `la pantalla lee score.${m[1]} y el servidor manda ` +
      `${Object.keys(cal.body.score).join(", ")}`);
  }
});

test("la respuesta de crear un peligro trae el nivel que la pantalla muestra",
     async () => {
  // La pantalla NO calcula el nivel de riesgo: lo muestra del servidor, para no
  // tener dos aritméticas del mismo número. Entonces el aviso depende de que la
  // respuesta traiga esos tres campos, y eso no lo cubre la comparación de
  // arriba porque son de una respuesta de ESCRITURA, no de una lista.
  const r = await call("POST", "/sst/hazards", { token: ADMIN.token, body: {
    activity: "Trabajo en altura", hazard_desc: "Caída de altura",
    hazard_class: "CONDICIONES_SEGURIDAD", nd: 6, ne: 3, nc: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  for (const campo of ["code", "nr", "risk_level", "acceptability"]) {
    assert.ok(campo in r.body,
      `falta ${campo} en la respuesta: ${JSON.stringify(r.body)}`);
  }
  // Y el número es el de la norma: 6 × 3 = 18 de probabilidad, × 100 = 1800,
  // que es nivel I y no aceptable. Si esto cambia, cambió la aritmética de la
  // GTC 45 y no el formato de la respuesta.
  assert.equal(r.body.nr, 1800);
  assert.equal(r.body.risk_level, "I");
});

});
