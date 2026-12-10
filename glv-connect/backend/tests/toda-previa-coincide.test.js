"use strict";
// GOS-177 · Toda ruta de VISTA PREVIA tiene que coincidir con la que compromete.
//
// POR QUÉ ESTE ARCHIVO EXISTE
//
// En dos ciclos seguidos encontré el mismo defecto en dos módulos distintos:
//
//   GOS-175  la previa del documento soporte devolvía el total ANTES de
//            retención. Previa 95.309.000, documento 93.429.000.
//   GOS-176  lo mismo en la factura electrónica, y además sin pasar la moneda.
//            Previa 9.639.000, factura 9.526.500.
//
// Las dos veces lo arreglé en su módulo y las dos veces quedó la misma pregunta
// sin responder: ¿en cuántos sitios más está? La respondí mirando: hay TRES
// rutas que calculan sin comprometer, y la tercera —la simulación de tarifa
// portuaria— ya estaba bien, porque llama a `settle` con los mismos argumentos
// que la liquidación de verdad.
//
// «Ya estaba bien» hoy no es garantía de mañana. Este archivo convierte el
// hallazgo en una regla:
//
//   1 · La lista de rutas de previa es por NOMBRE. Una nueva que nadie haya
//       emparejado con su prueba pone esto rojo, en vez de nacer sin cubrir.
//   2 · Para la tarifa, se afirma contra las RUTAS que simular y liquidar dan
//       el mismo número. No contra la función: el defecto de GOS-176 vivía
//       justamente en la ruta, y una prueba que llama al servicio se quedó
//       verde con el defecto puesto.
//
// LA DIFERENCIA CON LA REGLA FÁCIL
//
// Lo fácil era exigir «la previa y la emisión llaman a la misma función». Eso
// se puede cumplir llamando a la misma función con argumentos distintos, que es
// exactamente lo que pasaba en los dos defectos: los dos caminos llamaban a
// `computeTotals`, uno con moneda y el otro sin ella. Lo que se afirma acá es
// el NÚMERO, que es lo que el usuario compara.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-toda-previa";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("previa_todas", "SUPER_ADMIN");

// Cada ruta que calcula sin comprometer, con el archivo que prueba que su
// número coincide con el de la ruta que SÍ compromete. El motivo no es
// decorativo: dice contra QUÉ se compara, que es la parte que se olvida.
const PREVIAS = {
  "POST /purchase-support/preview":
    "tests/previa-y-documento-coinciden.test.js · contra POST /purchase-support",
  "POST /einvoicing/preview":
    "tests/previa-de-factura-coincide.test.js · contra POST /einvoicing",
  "POST /tariffs/simulate":
    "este archivo · contra POST /tariffs/settlements",
};

// Las que calculan algo que NO se compromete después, así que no hay con qué
// compararlas. Van aparte y con motivo, no mezcladas con las de arriba.
const SIN_CONTRAPARTE = {
  "POST /access/sod/simulate":
    "simula si una combinación de funciones viola la segregación. No produce " +
    "un número que después se emita: produce un sí o un no sobre una " +
    "asignación hipotética.",
  "GET /media/bind-preview":
    "muestra a qué entidades se ataría una imagen. No hay importe ni " +
    "consecutivo: lo que compromete es el atado, y se ve en la misma pantalla.",
};

describe("Toda ruta de previa coincide con la que compromete", () => {

test("no hay ruta de previa sin emparejar", () => {
  const dir = path.join(__dirname, "..", "routes");
  const halladas = [];

  for (const archivo of fs.readdirSync(dir).filter(f => f.endsWith(".js"))) {
    const texto = fs.readFileSync(path.join(dir, archivo), "utf8");
    const base = "/" + archivo.replace(/\.js$/, "");

    // `router.post("/preview"` y `router.get("/bind-preview"`, con el verbo y
    // la ruta tal como están escritos. Se busca por el nombre del camino y no
    // por el de la función, porque es el nombre que el usuario ve.
    //
    // LA EXPRESIÓN ADMITE VARIOS SEGMENTOS, y eso no es un detalle. Mi primera
    // versión era `"(\/[a-z-]*(?:preview|simulate)[a-z-]*)"`, sin barra en el
    // medio, así que NO veía `/sod/simulate` —dos segmentos—. El archivo pasaba
    // en verde con una de las cuatro rutas invisible, y lo peor: esa ruta estaba
    // en mi lista de exentas, así que la lista parecía cubrirla cuando lo que
    // pasaba era que nunca se buscó.
    //
    // Es el mismo punto ciego de dos segmentos que ya me costó una ruta
    // completa: `GET /contingencies` devolvía 404 porque `GET /:id`, declarado
    // más arriba, la atrapaba, y la ruta vecina no lo sufría por tener dos
    // segmentos. Lo descubrí imprimiendo lo que el detector encontraba en vez
    // de creerle al verde.
    const re = /router\.(get|post)\(\s*"(\/[a-z-]+(?:\/[a-z-]+)*)"/g;
    for (const m of texto.matchAll(re)) {
      const sufijo = m[2];
      if (!/preview|simulate/.test(sufijo)) continue;
      halladas.push(`${m[1].toUpperCase()} ${base}${sufijo}`);
    }
  }

  // CINCO y no cuatro: la cuenta subió al arreglar el punto ciego de los dos
  // segmentos, porque apareció `/access/sod/simulate`, que antes era invisible.
  // Si vuelve a bajar, el detector dejó de ver algo.
  assert.ok(halladas.length >= 5,
    `la búsqueda encontró ${halladas.length} rutas de previa: si bajó tanto, ` +
    `dejó de reconocer la forma de los enrutadores y esta prueba no mide nada`);

  const cubiertas = new Set([...Object.keys(PREVIAS), ...Object.keys(SIN_CONTRAPARTE)]);
  const huerfanas = halladas.filter(r => !cubiertas.has(r));

  assert.deepEqual(huerfanas, [],
    `estas rutas calculan sin comprometer y nadie probó que su número ` +
    `coincida con el de la ruta que SÍ compromete:\n\n` +
    huerfanas.map(r => `  ${r}`).join("\n") +
    `\n\nDos veces seguidas —GOS-175 y GOS-176— una previa mostró un total y se ` +
    `emitió otro. Agregue la ruta a PREVIAS con el archivo que prueba la ` +
    `coincidencia, o a SIN_CONTRAPARTE con el motivo por el que no hay nada ` +
    `con qué compararla, en ${path.basename(__filename)}.`);
});

test("ninguna ruta está en las dos listas", () => {
  const dobles = Object.keys(PREVIAS).filter(r => r in SIN_CONTRAPARTE);
  assert.deepEqual(dobles, [],
    `una ruta o tiene contraparte o no la tiene: ${dobles.join(", ")}`);

  for (const [ruta, motivo] of Object.entries(SIN_CONTRAPARTE)) {
    assert.ok(motivo.length > 60,
      `el motivo de ${ruta} tiene ${motivo.length} caracteres: tiene que ` +
      `explicar por qué no hay con qué comparar, no afirmarlo`);
  }
  for (const [ruta, prueba] of Object.entries(PREVIAS)) {
    assert.ok(prueba.includes("contra "),
      `${ruta} tiene que decir contra QUÉ ruta se compara: "${prueba}"`);
  }
});

test("simular una tarifa da el mismo total que liquidarla", async () => {
  const t = { token: JEFE.token };

  const tarifa = db.prepare(
    "SELECT id, code, currency FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
  assert.ok(tarifa,
    "sin una tarifa vigente no hay nada que simular y esta prueba no mide nada");

  // Una operación con fechas, para que el almacenaje por décadas entre en el
  // cálculo y no solo la tarifa plana: el camino tiene que pasar por toda la
  // aritmética, no por una multiplicación.
  const entrada = {
    tariff_id: tarifa.id, quantity_t: 1250.5, cif_value: 480_000,
    entry_date: "2027-03-01", exit_date: "2027-03-28",
    events: {}, services: null,
  };

  const simulado = await call("POST", "/tariffs/simulate", { ...t, body: entrada });
  assert.equal(simulado.status, 200, JSON.stringify(simulado.body));

  const liquidado = await call("POST", "/tariffs/settlements", { ...t, body: {
    ...entrada, client_name: "Comercializadora del Caribe SAS",
    operation_ref: "OP-PREVIA-1", product: "Urea granulada" } });
  assert.equal(liquidado.status, 200, JSON.stringify(liquidado.body));

  assert.equal(simulado.body.total, liquidado.body.total,
    `simular dio ${simulado.body.total} y liquidar dejó ${liquidado.body.total}. ` +
    `Simular existe para cotizar antes de comprometerse: si da otro número, ` +
    `se cotiza uno y se cobra otro`);
  assert.equal(simulado.body.currency, liquidado.body.currency,
    "y en la misma moneda: un total igual en otra moneda no es el mismo total");

  // Los dos números tienen que ser algo, no cero: una igualdad entre dos ceros
  // se cumple sola y no prueba nada. Es el defecto que ya cometí en la prueba
  // de la nómina —afirmé que lo no asignado era mayor que cero sin poner a
  // nadie en un cargo costeado—.
  assert.ok(Number(simulado.body.total) > 0,
    `el total simulado es ${simulado.body.total}: con cero, la igualdad de ` +
    `arriba se cumple sola`);
});

test("simular NO guarda nada", async () => {
  const t = { token: JEFE.token };

  const tarifa = db.prepare(
    "SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
  const antes = db.prepare("SELECT COUNT(*) c FROM tariff_settlements").get().c;

  for (let i = 0; i < 3; i++) {
    const r = await call("POST", "/tariffs/simulate", { ...t, body: {
      tariff_id: tarifa.id, quantity_t: 100, cif_value: 1000,
      entry_date: "2027-03-01", exit_date: "2027-03-10" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.settlement_code, undefined,
      "una simulación que devolviera código de liquidación ya habría guardado");
  }

  assert.equal(db.prepare("SELECT COUNT(*) c FROM tariff_settlements").get().c, antes,
    "tres simulaciones no pueden haber dejado ninguna liquidación: la razón " +
    "de que simular exista es cotizar sin comprometerse");
});

});
