"use strict";
// GOS-216 · La cobertura de capacitación que daba cero para siempre.
//
// EL DEFECTO
//
// `mg_trainings` y `mg_training_attendance` tenían tabla y **nadie las
// escribía**, y `trainingCoverage` calcula la cobertura sobre la segunda. O
// sea: el indicador de cobertura de capacitación **daba cero para siempre** —y
// la pantalla de indicadores de GOS-209 lo iba a mostrar en amarillo sin que
// nadie pudiera arreglarlo—.
//
// Había además una ruta para CONSULTAR la cobertura y ninguna para crear la
// capacitación ni registrar a quién asistió: la consulta existía y la respuesta
// era siempre la misma.
//
// LO QUE SE MIDE
//
// Que la cobertura se calcule de verdad cuando hay asistentes; que «sin
// asistentes» se distinga de «cobertura cero», porque son dos cosas distintas y
// solo una es un problema del curso; y las dos contradicciones que una auditoría
// encuentra primero: **aprobado sin asistir** y **firmado sin asistir**.
//
// LO QUE NO DECIDO YO: con cuánta nota se aprueba. `passed` llega como dato y
// no se deduce de `score`, porque el umbral es de cada curso y de la norma que
// lo exija.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-capacitaciones";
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

const JEFE = H.seed("cap_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
async function capacitacion(extra = {}) {
  const r = await call("POST", "/management/trainings", { ...T(), body: {
    topic: `Trabajo en alturas ${++n}`, norms: "SGSST", mandatory: true,
    instructor: "Instructor certificado", duration_hours: 8,
    location: "Aula del puerto", ...extra } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

describe("Las capacitaciones y su asistencia", () => {

test("una capacitación nueva DICE que no tiene cobertura todavía", async () => {
  const c = await capacitacion();
  assert.match(String(c.training_code), /^CAP-/,
    "con su consecutivo: " + c.training_code);
  assert.match(String(c.aviso), /cobertura/i,
    "una capacitación sin asistentes NO es cobertura cero: es que todavía no " +
    "se registró a nadie, y decirlo evita que se lea como un curso al que " +
    "nadie fue: " + JSON.stringify(c));

  const d = await call("GET", `/management/trainings/${c.id}`, T());
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.cobertura.convocados, 0);
  assert.equal(d.body.cobertura.cobertura_pct, null,
    "sin convocados no se puede dividir: un cero acá diría que el curso falló");
});

test("sin fecha queda PLANIFICADA; con fecha, REALIZADA", async () => {
  const sin = await capacitacion();
  assert.equal(sin.status, "PLANIFICADA");

  const con = await capacitacion({ held_at: "2026-12-05" });
  assert.equal(con.status, "REALIZADA",
    "el estado se DERIVA del hecho y no se recibe: una capacitación " +
    "«realizada» sin fecha es una afirmación que no se puede auditar");
});

test("la cobertura se calcula de verdad, y es lo que el indicador necesitaba", async () => {
  const c = await capacitacion({ held_at: "2026-12-05" });

  // Cuatro convocados: tres asistieron, dos firmaron.
  const gente = [
    { person_name: "Ana Pérez", attended: true, signed: true, passed: true, score: 90 },
    { person_name: "Luis Gómez", attended: true, signed: true, passed: true, score: 85 },
    { person_name: "Marta Ruiz", attended: true, signed: false },
    { person_name: "Jorge Díaz", attended: false },
  ];
  for (const p of gente) {
    const r = await call("POST", `/management/trainings/${c.id}/attendance`,
      { ...T(), body: p });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  const d = await call("GET", `/management/trainings/${c.id}`, T());
  const cob = d.body.cobertura;
  assert.equal(cob.convocados, 4);
  assert.equal(cob.asistieron, 3);
  assert.equal(cob.cobertura_pct, 75,
    "tres de cuatro es 75 %: es la cifra que el indicador de cobertura daba " +
    "en CERO para siempre porque nadie podía llenar la tabla");
  assert.equal(cob.firmados, 2,
    "y las firmas se cuentan aparte de la asistencia: lo que una auditoría " +
    "pide es la asistencia FIRMADA");
  assert.equal(cob.aprobados, 2);

  assert.equal(d.body.asistentes.length, 4,
    "y la lista nombra a cada uno, que es el acta");
});

test("una asistencia sin firma AVISA en el momento, no cuando llega el auditor", async () => {
  const c = await capacitacion({ held_at: "2026-12-05" });
  const r = await call("POST", `/management/trainings/${c.id}/attendance`,
    { ...T(), body: { person_name: "Pedro Sin Firma", attended: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(String(r.body.aviso), /firma/i,
    "una asistencia sin firma es la que una auditoría de certificación no " +
    "acepta, y decirlo al registrarla es lo que permite arreglarla: " +
    JSON.stringify(r.body));
});

test("no se aprueba ni se firma quien no asistió", async () => {
  const c = await capacitacion({ held_at: "2026-12-05" });

  const aprobado = await call("POST", `/management/trainings/${c.id}/attendance`,
    { ...T(), body: { person_name: "Ausente Aprobado", attended: false,
                      passed: true, score: 100 } });
  assert.equal(aprobado.body.error, "APROBO_SIN_ASISTIR",
    "es la contradicción que una auditoría encuentra primero, y guardarla " +
    "dejaría la cobertura diciendo algo imposible: " +
    JSON.stringify(aprobado.body));

  const firmado = await call("POST", `/management/trainings/${c.id}/attendance`,
    { ...T(), body: { person_name: "Ausente Firmante", attended: false,
                      signed: true } });
  assert.equal(firmado.body.error, "FIRMO_SIN_ASISTIR");

  const d = await call("GET", `/management/trainings/${c.id}`, T());
  assert.equal(d.body.cobertura.convocados, 0,
    "y ninguno de los dos rechazos dejó fila");
});

test("una norma inventada no entra, y el rechazo DICE cuáles valen", async () => {
  const r = await call("POST", "/management/trainings", { ...T(), body: {
    topic: "Curso de algo", norms: "ISO-INVENTADA" } });
  assert.equal(r.body.error, "NORMA_INVALIDA",
    "una capacitación que dice cubrir una norma inventada no cubre nada en la " +
    "revisión por la dirección: " + JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.valid) && r.body.valid.length,
    "y el rechazo nombra las válidas, para que la pantalla no las adivine: " +
    JSON.stringify(r.body));
});

test("el tema es obligatorio y la persona también", async () => {
  const sinTema = await call("POST", "/management/trainings",
    { ...T(), body: { norms: "SGSST" } });
  assert.equal(sinTema.body.error, "TEMA_REQUERIDO");

  const c = await capacitacion();
  const sinPersona = await call("POST", `/management/trainings/${c.id}/attendance`,
    { ...T(), body: { attended: true } });
  assert.equal(sinPersona.body.error, "PERSONA_REQUERIDA",
    "una asistencia sin nombre no demuestra que alguien fue");

  const noExiste = await call("POST", "/management/trainings/999999/attendance",
    { ...T(), body: { person_name: "Alguien" } });
  assert.equal(noExiste.body.error, "CAPACITACION_NO_EXISTE");
});

test("la capacitación de otra empresa no se ve ni se le registra asistencia", async () => {
  const db = H.db;
  const mia = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(JEFE.id).organization_id;
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(mia);
  if (!otra) return; // una sola empresa sembrada

  const ajena = db.prepare(`INSERT INTO mg_trainings
      (training_code, topic, norms, mandatory, status, organization_id)
    VALUES (?,?, 'SGSST', 1, 'REALIZADA', ?)`)
    .run(`CAP-AJENA-${++n}`, "Curso de otra empresa", otra.id).lastInsertRowid;

  const l = await call("GET", "/management/trainings", T());
  assert.ok(!l.body.trainings.some(t => t.id === ajena),
    "la asistencia lleva nombres y documentos de la gente de la otra empresa: " +
    JSON.stringify(l.body.trainings.map(t => t.training_code)));

  const r = await call("POST", `/management/trainings/${ajena}/attendance`,
    { ...T(), body: { person_name: "Alguien" } });
  assert.equal(r.body.error, "CAPACITACION_NO_EXISTE",
    "y registrarle asistencia sería meter a alguien en el acta de otra " +
    "empresa: " + JSON.stringify(r.body));
});

test("la lista trae cada capacitación con su cobertura, que es lo que la pantalla muestra", async () => {
  const c = await capacitacion({ held_at: "2026-12-05" });
  await call("POST", `/management/trainings/${c.id}/attendance`,
    { ...T(), body: { person_name: "Único", attended: true, signed: true } });

  const l = await call("GET", "/management/trainings", T());
  assert.equal(l.status, 200, JSON.stringify(l.body));
  const mia = l.body.trainings.find(t => t.id === c.id);
  assert.ok(mia, "la lista tiene que traerla");
  assert.equal(mia.cobertura.cobertura_pct, 100,
    "con su cobertura calculada en la misma consulta: sin eso la pantalla " +
    "tendría que pedir una por una para saber a cuáles les falta gente");
});

});
