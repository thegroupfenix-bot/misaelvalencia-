"use strict";
// GOS-364 · Fijar un salario con vigencia hacia atrás.
//
// CÓMO APARECIÓ
//
// Con la misma pregunta que produjo los dos hallazgos anteriores: ¿cómo
// cambiaría alguien lo que ya costó un mes cerrado?
//
// LA PRIMERA RESPUESTA ES TRANQUILIZADORA Y QUEDA FIJADA
//
// No se puede sobrescribir: una restricción UNIQUE sobre (empresa, cargo,
// valid_from) impide dos salarios con la misma fecha de inicio, y la transacción
// deshace el cierre de la vigencia anterior cuando el INSERT falla, así que la
// historia no queda a medias. Eso ya estaba bien, y se prueba para que siga.
//
// LO QUE ESTABA MAL, DOS COSAS
//
// 1 · La restricción salía como SqliteError SIN ATRAPAR, así que la ruta
//     respondía 500 «Error interno» y la persona no sabía qué corregir. Un 500
//     por un dato repetido es un defecto: el sistema SÍ sabía qué pasaba.
//
// 2 · Una vigencia con fecha PASADA pero distinta se aceptaba EN SILENCIO.
//     Medido: con un salario vigente desde enero, fijar otro desde febrero subía
//     el costo de marzo de 3.330.125 a 7.592.600 —más del doble— sin un aviso.
//
// AVISA Y NO BLOQUEA, con el criterio que este mismo archivo ya aplica al
// salario mínimo: un aumento retroactivo es legítimo y frecuente —se acuerda en
// marzo y se aplica desde enero—, así que bloquearlo impediría registrar algo
// correcto. Lo que no puede es pasar callado.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-salario-atras";

const H = require("./helpers/func-harness");
const pr = require("../services/payroll");

const u = H.seed("gos364_cfo", "CFO");
const cargo = H.db.prepare("SELECT id FROM positions WHERE active = 1 LIMIT 1").get();

const fijar = (monto, desde) => pr.fijarSalario({
  organizationId: H.GLV, positionId: cargo.id, monthlyMinor: monto,
  currency: "COP", riskClass: "I", riskJustification: "trabajo de oficina",
  validFrom: desde,
}, u.id);

test("dos salarios con la MISMA fecha de vigencia se rechazan con su motivo", () => {
  assert.equal(fijar(200000000, "2026-01-01").ok, true);

  const r = fijar(500000000, "2026-01-01");
  assert.equal(r.ok, false);
  assert.equal(r.error, "VIGENCIA_DUPLICADA",
    "antes esto reventaba con un SqliteError sin atrapar, así que la ruta " +
    "respondía 500 y la persona no sabía qué corregir. El sistema SÍ sabía qué " +
    `pasaba. ${JSON.stringify(r)}`);
  assert.match(String(r.detail), /otra fecha de inicio/,
    "y tiene que nombrar la salida, no solo el problema");

  // LA INTEGRIDAD, que es lo que de verdad se defiende: el rechazo no puede
  // dejar la vigencia anterior cerrada a medias.
  const filas = H.db.prepare(
    `SELECT valid_from, valid_until, monthly_minor FROM pr_position_salaries
      WHERE position_id = ? ORDER BY valid_from`).all(cargo.id);
  assert.equal(filas.length, 1, "no se creó una segunda fila");
  assert.equal(filas[0].valid_until, null,
    "y la vigencia que ya existía sigue ABIERTA: si el rechazo la hubiera " +
    "dejado cerrada, el cargo se quedaría sin salario vigente y su costo " +
    "pasaría a cero sin que nadie lo pidiera");
  assert.equal(filas[0].monthly_minor, 200000000, "con su monto intacto");
});

test("una vigencia hacia atrás AVISA cuántos meses cambia, y no bloquea", () => {
  const r = fijar(500000000, "2026-02-01");
  assert.equal(r.ok, true,
    "NO se bloquea: un aumento retroactivo es legítimo —se acuerda en marzo y " +
    `se aplica desde enero— y bloquearlo impediría registrar algo correcto. ${JSON.stringify(r)}`);

  const aviso = (r.avisos || []).find(a => /ya pasó/.test(a));
  assert.ok(aviso,
    "pero tiene que avisar: el costo de los meses ya calculados CAMBIA, y esas " +
    "cifras pueden estar en un informe ya entregado");
  assert.match(aviso, /mes\(es\) ya calculado/,
    "nombrando cuántos meses, que es lo que dimensiona el problema");
  assert.match(aviso, /informe/,
    "y por qué importa, no solo que pasó");
});

test("una vigencia que empieza HOY no avisa nada", () => {
  // El contrapeso. Si avisara siempre, el aviso dejaría de leerse y entonces el
  // de la vigencia retroactiva tampoco se leería.
  const fechaLocal = require("../utils/fechaLocal");
  const r = fijar(600000000, fechaLocal.hoy());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(!(r.avisos || []).some(a => /ya pasó/.test(a)),
    "una vigencia que empieza hoy no cambia ningún mes ya calculado");
});

test("la historia anterior NO se toca al fijar un salario nuevo", () => {
  // Es lo que permite defender la nómina de un mes pasado: recalcular marzo
  // tiene que dar lo mismo hoy que dentro de tres años.
  const filas = H.db.prepare(
    `SELECT valid_from, valid_until FROM pr_position_salaries
      WHERE position_id = ? ORDER BY valid_from`).all(cargo.id);
  assert.ok(filas.length >= 2, "tiene que haber historia, no una sola fila pisada");
  for (let i = 0; i < filas.length - 1; i++) {
    assert.ok(filas[i].valid_until,
      "cada vigencia anterior queda CERRADA, no borrada");
    assert.ok(filas[i].valid_until < filas[i + 1].valid_from,
      `las vigencias no se solapan: ${filas[i].valid_until} tiene que ser ` +
      `anterior a ${filas[i + 1].valid_from}, o el costo de un día dependería ` +
      `de cuál fila se lea primero`);
  }
});
