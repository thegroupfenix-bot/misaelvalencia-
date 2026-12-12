"use strict";
// GOS-214 · Qué presta un muelle, y qué hay que contratar aparte.
//
// EL HUECO
//
// `POST /tariffs/terminals/:id/coverage` compara lo que el terminal presta
// contra la cadena de servicios de una operación —descargue, porteo, almacenaje,
// ensacado, cargue a camión, transporte interno, báscula— y dice **qué falta**.
// Estaba sin pantalla, así que la pregunta que se hace ANTES de elegir dónde
// atracar no se podía hacer: lo que el muelle no presta hay que contratarlo
// aparte, y descubrirlo con el buque ya atracado cuesta tiempo de muelle.
//
// Y faltaba la otra mitad: la **cadena de servicios** vivía solo en el servicio,
// así que una pantalla que ofreciera los servicios a elegir tendría que
// copiarla. Una copia se separa de la que compara, y un eslabón nuevo no se
// vería como faltante. Se expone en este ciclo.
//
// LO QUE SE MIDE
//
// Que la cadena venga del servidor con su marca de obligatorio; que sin pedir
// nada se comparen los obligatorios —que es la respuesta útil: un terminal que
// no descarga no sirve para ninguna operación—; y que un servicio que el
// terminal no presta salga como FALTANTE con el aviso de qué contratar.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-cobertura-muelle";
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

const JEFE = H.seed("cob_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;
// Un terminal con los servicios que se digan. Por SQL a propósito: lo que se
// mide es la comparación, no el alta.
function terminal({ servicios = [], storage = 0, bagging = 0, inland = 0 } = {}) {
  return db.prepare(`INSERT INTO port_terminals
      (code, name, port_code, operator, services_json, has_storage,
       has_bagging, has_inland_transport, active)
    VALUES (?,?,?,?,?,?,?,?,1)`)
    .run(`TRM-${++n}`, `Terminal ${n}`, "COBAQ", "Operador de prueba",
         JSON.stringify(servicios), storage, bagging, inland)
    .lastInsertRowid;
}

describe("La cobertura de un muelle", () => {

test("la cadena de servicios la SIRVE el servidor, con su marca de obligatorio", async () => {
  const r = await call("GET", "/tariffs/service-chain", T());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const cadena = r.body.chain ?? [];
  assert.ok(cadena.length >= 5,
    "la lista contra la que el servidor COMPARA tiene que venir de él: " +
    "copiada en la pantalla se separa de ella, y un eslabón nuevo no se vería " +
    "como faltante: " + JSON.stringify(cadena));

  const codigos = cadena.map(s => s.code);
  for (const esperado of ["DESCARGUE", "CARGUE_CAMION", "BASCULA"]) {
    assert.ok(codigos.includes(esperado), `falta ${esperado}`);
  }
  assert.ok(cadena.some(s => s.required) && cadena.some(s => !s.required),
    "y la marca de obligatorio es la que distingue «no presta algo que SIEMPRE " +
    "hace falta» de «no presta algo que esta operación no necesita»");
  assert.ok(cadena.every(s => s.name),
    "con el nombre en español, porque un código no se le muestra a nadie");
});

test("sin pedir nada se comparan los obligatorios, que es la respuesta útil", async () => {
  // Un terminal que presta TODO lo obligatorio.
  const completo = terminal({
    servicios: ["DESCARGUE", "CARGUE_CAMION", "BASCULA"] });
  const r = await call("POST", `/tariffs/terminals/${completo}/coverage`,
    { ...T(), body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fully_covered, true,
    "presta los tres obligatorios: " + JSON.stringify(r.body.gaps));
  assert.equal(r.body.warning, null);
});

test("lo que el terminal NO presta sale como faltante, con qué contratar", async () => {
  // Sin báscula ni cargue a camión: dos obligatorios que faltan.
  const parcial = terminal({ servicios: ["DESCARGUE"] });
  const r = await call("POST", `/tariffs/terminals/${parcial}/coverage`,
    { ...T(), body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fully_covered, false);

  const faltan = (r.body.gaps ?? []).map(g => g.code).sort();
  assert.deepEqual(faltan, ["BASCULA", "CARGUE_CAMION"],
    "los dos obligatorios que no presta: " + JSON.stringify(r.body.gaps));
  assert.match(String(r.body.warning), /contratarlo aparte/i,
    "y el aviso dice qué hacer: «no lo presta» no es «no se puede», lo que " +
    "falta se contrata aparte: " + JSON.stringify(r.body.warning));

  assert.ok((r.body.covered ?? []).some(c => c.code === "DESCARGUE"),
    "y lo que SÍ presta también se dice, o no se sabría qué se está comparando");
});

test("pedir servicios concretos compara ESOS y no los obligatorios", async () => {
  // Presta lo obligatorio, pero no ensaca.
  const sinEnsacado = terminal({
    servicios: ["DESCARGUE", "CARGUE_CAMION", "BASCULA"] });

  // Con los obligatorios, está completo.
  const base = await call("POST", `/tariffs/terminals/${sinEnsacado}/coverage`,
    { ...T(), body: {} });
  assert.equal(base.body.fully_covered, true);

  // Pero una operación que necesita ensacado SÍ tiene un faltante.
  const conEnsacado = await call("POST",
    `/tariffs/terminals/${sinEnsacado}/coverage`,
    { ...T(), body: { needed: ["DESCARGUE", "EMPAQUE"] } });
  assert.equal(conEnsacado.body.fully_covered, false,
    "la misma pregunta sobre el mismo muelle cambia de respuesta según lo que " +
    "la operación necesite, que es para lo que existe el cuerpo de la consulta");
  assert.deepEqual((conEnsacado.body.gaps ?? []).map(g => g.code), ["EMPAQUE"]);
});

test("la capacidad declarada en una columna cuenta como que lo presta", async () => {
  // El terminal no lista ALMACENAJE entre sus servicios, pero tiene la bandera
  // de bodega: el servicio lo da por prestado, y la pantalla no debe
  // contradecirlo.
  const conBodega = terminal({ servicios: ["DESCARGUE"], storage: 1 });
  const r = await call("POST", `/tariffs/terminals/${conBodega}/coverage`,
    { ...T(), body: { needed: ["ALMACENAJE"] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fully_covered, true,
    "la bandera `has_storage` cuenta: si la pantalla comparara solo la lista " +
    "de servicios diría que falta el almacenaje de un terminal que tiene " +
    "bodega, y por eso la comparación la hace el SERVIDOR");
});

test("un terminal que no existe responde 404", async () => {
  const r = await call("POST", "/tariffs/terminals/999999/coverage",
    { ...T(), body: {} });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(r.body.error, "TERMINAL_NOT_FOUND");
});

});
