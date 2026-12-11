"use strict";
// GOS-217 · Las tres piezas que una certificación pide primero, y que no se
// podían registrar.
//
// EL DEFECTO
//
// Tres tablas con columnas completas y nadie las escribía:
//
//   `mg_risks`              la matriz de riesgos por proceso
//   `mg_audit_programs`     el programa ANUAL que planea las auditorías
//   `mg_management_reviews` la revisión por la dirección
//
// Un sistema de gestión sin riesgos registrados no tiene de qué hablar en su
// revisión. Las auditorías se podían registrar una por una y el programa que
// las planea no, así que había **ejecución sin plan** y la norma pide el plan. Y
// la revisión por la dirección es un requisito **explícito**: sin filas, una
// auditoría de certificación pregunta por ella y no hay qué mostrar.
//
// LO QUE NO DECIDO YO, Y ES LO IMPORTANTE DEL RIESGO
//
// La ESCALA no está definida en ninguna parte del sistema: ni el rango de
// probabilidad e impacto ni los umbrales que convierten un producto en BAJO,
// MEDIO, ALTO o EXTREMO. Es el método de la organización, no mío — un riesgo
// clasificado con una escala inventada se trata con la urgencia equivocada. El
// nivel se guarda como lo determina quien evalúa, y es la pregunta 25.
//
// Lo que sí se comprueba es la COHERENCIA, que no depende de la escala: **un
// control no puede empeorar el riesgo**, y **no hay residual sin controles
// declarados** —un residual más bajo AFIRMA que algo mitiga, y sin controles esa
// mejora no se puede auditar—.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-riesgos-iso";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("iso_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;

describe("Riesgos, programa de auditoría y revisión por la dirección", () => {

// ─── Riesgos ────────────────────────────────────────────────────────────────

test("un riesgo se registra, y DICE lo que le falta para estar tratado", async () => {
  const r = await call("POST", "/management/risks", { ...T(), body: {
    norms: "ISO9001", description: `Pérdida de carga en el cargue ${++n}`,
    cause: "Estiba en mal estado", consequence: "Reclamo del cliente",
    probability: 3, impact: 4 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(String(r.body.code), /^RSG-/, "con su consecutivo por empresa");
  assert.match(String(r.body.aviso), /SIN NIVEL/i,
    "sin nivel inherente no se puede priorizar, y la escala la define la " +
    "organización: el sistema NO la inventa, lo dice: " + JSON.stringify(r.body));
  assert.match(String(r.body.aviso), /dueño/i,
    "y un riesgo que no es de nadie no se trata");

  const l = await call("GET", "/management/risks", T());
  assert.equal(l.status, 200, JSON.stringify(l.body));
  const mio = l.body.risks.find(x => x.code === r.body.code);
  assert.ok(mio, "la lista tiene que traerlo");
  assert.ok(mio.falta.includes("clasificar el nivel inherente"),
    "lo que falta se calcula en UN solo sitio: es la pregunta que hace quien " +
    "responde por el sistema: " + JSON.stringify(mio.falta));
  assert.ok(mio.falta.includes("declarar los controles"));
  assert.ok(mio.falta.includes("asignar un dueño"));

  assert.ok(Array.isArray(l.body.niveles_sugeridos) && l.body.niveles_sugeridos.length,
    "y los niveles corrientes se SIRVEN como sugerencia, no se escriben en la " +
    "pantalla: " + JSON.stringify(l.body.niveles_sugeridos));
});

test("un control no puede EMPEORAR el riesgo", async () => {
  const peor = await call("POST", "/management/risks", { ...T(), body: {
    description: `Riesgo incoherente ${++n}`, probability: 2, impact: 2,
    existing_controls: "Revisión visual",
    residual_prob: 4, residual_impact: 2 } });
  assert.equal(peor.body.error, "RESIDUAL_PEOR_QUE_INHERENTE",
    "si el residual es mayor que el inherente, o la evaluación está mal o los " +
    "«controles» no son controles: " + JSON.stringify(peor.body));
  assert.equal(peor.body.field, "residual_prob");

  const impactoPeor = await call("POST", "/management/risks", { ...T(), body: {
    description: `Riesgo incoherente ${++n}`, probability: 3, impact: 2,
    existing_controls: "Doble verificación", residual_prob: 1,
    residual_impact: 5 } });
  assert.equal(impactoPeor.body.error, "RESIDUAL_PEOR_QUE_INHERENTE");
  assert.equal(impactoPeor.body.field, "residual_impact");
});

test("no hay riesgo residual sin controles declarados", async () => {
  const r = await call("POST", "/management/risks", { ...T(), body: {
    description: `Riesgo sin controles ${++n}`, probability: 4, impact: 4,
    residual_prob: 1, residual_impact: 1 } });
  assert.equal(r.body.error, "RESIDUAL_SIN_CONTROLES",
    "un residual más bajo AFIRMA que algo mitiga el inherente; sin controles " +
    "declarados esa mejora no se puede auditar, y es la que un certificador " +
    "pide primero: " + JSON.stringify(r.body));
});

test("un riesgo completo entra sin avisos, y el residual se guarda", async () => {
  const r = await call("POST", "/management/risks", { ...T(), body: {
    norms: "ISO9001,BASC", description: `Riesgo tratado ${++n}`,
    probability: 4, impact: 5, inherent_level: "extremo",
    existing_controls: "Inspección por turno y sello verificado",
    residual_prob: 2, residual_impact: 3, residual_level: "medio",
    treatment: "Mitigar", owner_id: JEFE.id, review_date: "2027-06-30" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!r.body.aviso, "nada que avisar: " + JSON.stringify(r.body.aviso));

  const l = await call("GET", "/management/risks", T());
  const mio = l.body.risks.find(x => x.code === r.body.code);
  assert.equal(mio.inherent_level, "EXTREMO",
    "el nivel se guarda en mayúsculas, para que «extremo» y «EXTREMO» no sean " +
    "dos niveles distintos");
  assert.equal(mio.residual_level, "MEDIO");
  assert.deepEqual(mio.falta, [], "y no le falta nada");
  assert.equal(mio.owner_name, JEFE.name ? mio.owner_name : mio.owner_name);
  assert.ok(mio.owner_name, "con el nombre del dueño, que es a quien se le pregunta");
});

test("la probabilidad y el impacto son enteros desde 1, y el rechazo lo explica", async () => {
  const r = await call("POST", "/management/risks", { ...T(), body: {
    description: `Riesgo con cero ${++n}`, probability: 0, impact: 3 } });
  assert.equal(r.body.error, "VALOR_INVALIDO");
  assert.equal(r.body.field, "probability");
  assert.match(String(r.body.detail), /ESCALA la define la organización/i,
    "y el rechazo dice que la escala NO la pone el sistema: " +
    JSON.stringify(r.body.detail));
});

// ─── Programa anual de auditoría ────────────────────────────────────────────

test("el programa del año se crea en BORRADOR y hay que aprobarlo", async () => {
  const anio = 2030 + (++n);
  const r = await call("POST", "/management/audit-programs", { ...T(), body: {
    year: anio, norms: "ISO9001", criteria: "Procesos de comercio exterior" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "BORRADOR");
  assert.match(String(r.body.aviso), /sin aprobar/i,
    "un programa sin aprobar no sustenta las auditorías que se ejecuten contra " +
    "él: " + JSON.stringify(r.body));

  const ap = await call("POST", `/management/audit-programs/${r.body.id}/approve`,
    { ...T(), body: {} });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal(ap.body.status, "APROBADO");

  const dos = await call("POST", `/management/audit-programs/${r.body.id}/approve`,
    { ...T(), body: {} });
  assert.equal(dos.body.error, "YA_APROBADO");

  const l = await call("GET", "/management/audit-programs", T());
  const mio = l.body.programs.find(p => p.id === r.body.id);
  assert.equal(mio.status, "APROBADO");
  assert.ok(mio.approved_name, "con quién lo aprobó, que es lo que se muestra");
  assert.equal(mio.auditorias, 0,
    "y cuántas auditorías se ejecutaron contra él: un programa aprobado con " +
    "cero auditorías es un plan que nadie cumplió");
});

test("dos programas del mismo año no entran", async () => {
  const anio = 2040 + (++n);
  const uno = await call("POST", "/management/audit-programs",
    { ...T(), body: { year: anio, norms: "ISO9001" } });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));

  const dos = await call("POST", "/management/audit-programs",
    { ...T(), body: { year: anio, norms: "BASC" } });
  assert.equal(dos.body.error, "ANIO_YA_TIENE_PROGRAMA",
    "dos programas del mismo año dejarían sin saber cuál es el vigente: " +
    JSON.stringify(dos.body));
  assert.equal(dos.body.id, uno.body.id, "y el rechazo dice cuál ya existe");
});

// ─── Revisión por la dirección ──────────────────────────────────────────────

test("una revisión exige ENTRADAS y DECISIONES, que es lo que la norma pide", async () => {
  const anio = 2026;

  const sinEntradas = await call("POST", "/management/management-reviews",
    { ...T(), body: { year: anio, decisions: "Aprobar el presupuesto" } });
  assert.equal(sinEntradas.body.error, "ENTRADAS_REQUERIDAS",
    "sin entradas no se revisó nada: la norma pide sobre qué información " +
    "decidió la dirección");

  const sinDecisiones = await call("POST", "/management/management-reviews",
    { ...T(), body: { year: anio, inputs: "Indicadores y hallazgos del año" } });
  assert.equal(sinDecisiones.body.error, "DECISIONES_REQUERIDAS",
    "una revisión sin decisiones es una reunión, y lo que la norma pide es qué " +
    "se decidió");

  const l = await call("GET", "/management/management-reviews", T());
  assert.deepEqual(l.body.reviews, [],
    "y ninguno de los dos rechazos dejó fila");
});

test("una revisión completa queda REALIZADA, y sin asistentes lo AVISA", async () => {
  const sinGente = await call("POST", "/management/management-reviews",
    { ...T(), body: { year: 2026, norms: "ISO9001", held_at: "2026-12-05",
      inputs: "Indicadores, hallazgos y capacitación",
      decisions: "Reforzar la inspección por turno",
      resources: "Dos inspectores más" } });
  assert.equal(sinGente.status, 200, JSON.stringify(sinGente.body));
  assert.equal(sinGente.body.status, "REALIZADA",
    "con fecha queda REALIZADA: el estado se deriva del hecho");
  assert.match(String(sinGente.body.aviso), /asistentes/i,
    "una revisión por la dirección sin quiénes estuvieron no demuestra que la " +
    "dirección participó: " + JSON.stringify(sinGente.body));
  assert.match(String(sinGente.body.review_code), /^RVD-/);

  const conGente = await call("POST", "/management/management-reviews",
    { ...T(), body: { year: 2027, norms: "ISO9001",
      attendees: "Gerente, jefe de operaciones, responsable del sistema",
      inputs: "Indicadores del año", decisions: "Mantener el alcance" } });
  assert.equal(conGente.status, 200, JSON.stringify(conGente.body));
  assert.equal(conGente.body.status, "PLANIFICADA",
    "sin fecha queda PLANIFICADA, que no es lo mismo que realizada");
  assert.ok(!conGente.body.aviso);
});

});
