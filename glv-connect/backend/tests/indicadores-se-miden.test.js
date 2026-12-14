"use strict";
// GOS-209 · Doce indicadores sembrados y ninguno medible.
//
// EL HUECO, CON SUS DOS MITADES
//
// `POST /management/indicators/:id/record` existía sin pantalla. Y la pantalla
// no se podía construir: la consulta del catálogo devolvía código, nombre, meta
// y periodicidad, y NINGUNA devolvía los valores. Un indicador con su meta y
// sin un valor con el que compararse no indica nada, y desde la pantalla no
// había forma de saber a cuáles les falta.
//
// Tercer ciclo seguido con el mismo patrón —GOS-207 la factura sin su XML,
// GOS-208 la orden sin lo pendiente—: un endpoint de escritura sin la lectura
// que lo acompaña.
//
// LO QUE SE MIDE ACÁ
//
// Que «sin medir» se distinga de «en cero», porque es la diferencia que hace
// que alguien lo mida; que el cumplimiento de la meta lo decida el SERVIDOR con
// la dirección del indicador —en unos «mejor» es más alto y en otros más bajo—;
// que se guarden numerador y denominador para poder rehacer el cálculo; y que
// medir el mismo período REEMPLACE en vez de duplicar.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-indicadores";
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

const JEFE = H.seed("indic_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

// Un indicador propio por prueba, con su dirección y su meta: los sembrados se
// comparten entre pruebas y una medición que una deje puesta cambiaría lo que
// otra mide.
let n = 0;
function indicador({ target = 95, direction = "MAYOR_MEJOR" } = {}) {
  return db.prepare(`INSERT INTO mg_indicators
      (code, name, norms, formula, unit, periodicity, target, direction, active)
    VALUES (?,?,?,?,?,?,?,?,1)`)
    .run(`IND-${++n}`, `Indicador de prueba ${n}`, "ISO9001",
         "conformes / total * 100", "%", "MENSUAL", target, direction)
    .lastInsertRowid;
}

describe("Los indicadores se pueden medir", () => {

test("un indicador sin medir lo DICE, y no se presenta como un cero", async () => {
  const id = indicador();

  const cat = await call("GET", "/management/indicators", T());
  assert.equal(cat.status, 200, JSON.stringify(cat.body));
  const mio = cat.body.indicators.find(i => i.id === id);
  assert.ok(mio, "el catálogo tiene que traerlo: " +
    JSON.stringify(cat.body.indicators?.length));
  assert.equal(mio.sin_medir, true,
    "«sin medir» NO es «en cero»: la diferencia es la que hace que alguien lo " +
    "mida, y es lo primero que pregunta una auditoría de certificación");
  assert.equal(mio.ultima, null);
  assert.equal(mio.cumple, null,
    "y no se puede decir que cumple ni que no cumple una meta contra nada");

  const hist = await call("GET", `/management/indicators/${id}/values`, T());
  assert.equal(hist.status, 200, JSON.stringify(hist.body));
  assert.deepEqual(hist.body.values, []);
  assert.equal(hist.body.sin_medir, true);
});

test("medir deja el numerador y el denominador, no solo el resultado", async () => {
  const id = indicador();

  const r = await call("POST", `/management/indicators/${id}/record`,
    { ...T(), body: { period: "2026-11", numerator: 97, denominator: 100,
                      note: "Cierre de noviembre" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result, 97);
  assert.equal(r.body.meets_target, true, "97 contra una meta de 95 cumple");

  const hist = await call("GET", `/management/indicators/${id}/values`, T());
  const v = hist.body.values[0];
  assert.equal(v.numerator, 97);
  assert.equal(v.denominator, 100,
    "el denominador se guarda aparte porque una auditoría pide REHACER el " +
    "cálculo: con solo el resultado no se puede");
  assert.equal(v.result, 97);
  // MI PROPIA TRAMPA, CAZADA AL RELEER: la primera versión decía
  // `JEFE.name ?? v.recorded_name`, y si `JEFE.name` fuera indefinido eso
  // compara el campo CONTRA SÍ MISMO —verde para siempre, midiendo nada—. Es
  // el mismo defecto del `?? 0` del saldo del anticipo, cometido otra vez por
  // mí y esta vez atrapado antes de empujar.
  const quien = db.prepare("SELECT name FROM users WHERE id = ?").get(JEFE.id).name;
  assert.ok(quien, "el arnés tiene que sembrar el nombre, o lo de abajo no mide");
  assert.equal(v.recorded_name, quien,
    "queda quién lo midió: un indicador es una afirmación, y una afirmación " +
    "sin autor no se le puede preguntar a nadie");

  const cat = await call("GET", "/management/indicators", T());
  const mio = cat.body.indicators.find(i => i.id === id);
  assert.equal(mio.sin_medir, false);
  assert.equal(mio.ultima.period, "2026-11");
  assert.equal(mio.cumple, true);
});

test("la dirección del indicador decide si cumple, y la decide el servidor", async () => {
  // Uno donde MENOS es mejor: una tasa de reclamos, por ejemplo. Con meta 5 y
  // resultado 2, cumple — y una pantalla que comparara «mayor o igual» diría
  // lo contrario.
  const menos = indicador({ target: 5, direction: "MENOR_MEJOR" });
  const r = await call("POST", `/management/indicators/${menos}/record`,
    { ...T(), body: { period: "2026-11", numerator: 2, denominator: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result, 2);
  assert.equal(r.body.meets_target, true,
    "con MENOR_MEJOR, 2 contra una meta de 5 CUMPLE: en unos indicadores " +
    "«mejor» es más alto y en otros más bajo, y decidirlo en la pantalla se " +
    "equivoca en la mitad de los casos");

  const cat = await call("GET", "/management/indicators", T());
  assert.equal(cat.body.indicators.find(i => i.id === menos).cumple, true);

  // El mismo número contra un indicador donde MÁS es mejor NO cumple.
  const mas = indicador({ target: 5, direction: "MAYOR_MEJOR" });
  const r2 = await call("POST", `/management/indicators/${mas}/record`,
    { ...T(), body: { period: "2026-11", numerator: 2, denominator: 100 } });
  assert.equal(r2.body.meets_target, false);
});

test("medir el mismo período REEMPLAZA en vez de duplicar", async () => {
  const id = indicador();

  await call("POST", `/management/indicators/${id}/record`,
    { ...T(), body: { period: "2026-10", numerator: 80, denominator: 100 } });
  const segunda = await call("POST", `/management/indicators/${id}/record`,
    { ...T(), body: { period: "2026-10", numerator: 92, denominator: 100,
                      note: "Corregido: faltaban dos conformes" } });
  assert.equal(segunda.status, 200, JSON.stringify(segunda.body));

  const hist = await call("GET", `/management/indicators/${id}/values`, T());
  assert.equal(hist.body.values.length, 1,
    "un período medido dos veces no deja dos filas: el mismo período no puede " +
    "tener dos resultados distintos, y la pantalla lo advierte antes de guardar");
  assert.equal(hist.body.values[0].result, 92, "queda el último");
});

test("un período con otra forma no entra, y un denominador en cero tampoco", async () => {
  const id = indicador();

  const mal = await call("POST", `/management/indicators/${id}/record`,
    { ...T(), body: { period: "noviembre", numerator: 10 } });
  assert.equal(mal.body.error, "INVALID_PERIOD",
    "«noviembre» no ordena ni se compara: el período se guarda AAAA-MM o AAAA " +
    "justamente para que la historia se pueda ordenar por texto");

  const cero = await call("POST", `/management/indicators/${id}/record`,
    { ...T(), body: { period: "2026-09", numerator: 10, denominator: 0 } });
  assert.equal(cero.body.error, "DENOMINATOR_ZERO",
    "dividir por cero daría infinito y se guardaría como un resultado");

  const hist = await call("GET", `/management/indicators/${id}/values`, T());
  assert.deepEqual(hist.body.values, [],
    "y ninguno de los dos rechazos dejó fila");
});

test("la última medición es la del período más reciente, no la que se escribió de último", async () => {
  const id = indicador();

  // Se escriben DESORDENADOS a propósito: nada obliga a medir en orden, y un
  // cierre atrasado se registra después del siguiente.
  for (const [p, num] of [["2026-11", 91], ["2026-09", 70], ["2026-10", 85]]) {
    const r = await call("POST", `/management/indicators/${id}/record`,
      { ...T(), body: { period: p, numerator: num, denominator: 100 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  const cat = await call("GET", "/management/indicators", T());
  const mio = cat.body.indicators.find(i => i.id === id);
  assert.equal(mio.ultima.period, "2026-11",
    "la última es la del período más reciente, no la que llegó de último: si " +
    "ordenara por id, un cierre atrasado se mostraría como el estado actual");
  assert.equal(mio.ultima.result, 91);

  const hist = await call("GET", `/management/indicators/${id}/values`, T());
  assert.deepEqual(hist.body.values.map(v => v.period),
    ["2026-11", "2026-10", "2026-09"],
    "y la historia baja del más reciente al más viejo, que es como se lee una " +
    "tendencia");
});

});
