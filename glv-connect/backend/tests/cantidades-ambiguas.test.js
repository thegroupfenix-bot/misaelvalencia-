"use strict";
// GOS-193 · «1.500» toneladas se cobraban como 1,5.
//
// EL DEFECTO
//
// `Number("1.500")` es **1,5**. En un sistema donde se escribe «1.500
// toneladas» queriendo decir mil quinientas, leer la cantidad con `Number`
// liquida la MILÉSIMA PARTE del movimiento — y la cuenta cuadra consigo misma:
// el total es coherente con 1,5 toneladas, así que nada se ve raro hasta que el
// cliente compara con su propia báscula.
//
// Es el defecto 44-45-47 de la auditoría —números ambiguos— que el sistema ya
// resolvió en nueve módulos con la misma utilidad compartida. Faltaba
// justamente en el que produce el cobro al cliente.
//
// CÓMO LO ENCONTRÉ, Y QUÉ ENCONTRÉ DE PASO
//
// Contando: catorce módulos reciben cantidades del cuerpo de la petición y
// nueve usan la guarda. De los cinco que no, el de las tarifas portuarias era
// el que cobra.
//
// Y uno de los cinco era MÍO, de GOS-187: escribí `Number(mortality) || 0` en
// la bitácora de bienestar, así que una parada con mil doscientos animales
// caídos quedaba registrada como 1,2 —y la mortalidad del lote con ella—.
//
// LO QUE NO SE RECHAZA
//
// Los decimales de verdad. `1250.5` toneladas es legítimo y pasa; lo que se
// rechaza es la FORMA con separador de miles, que es la que se puede leer de
// dos maneras. Rechazar los decimales dejaría sin poder liquidar media
// tonelada, y hay prueba de eso — sin ella estaría afirmando que la guarda es
// estrecha sin haberlo medido.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-cantidades-ambiguas";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ah = require("../services/animalHealth");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("amb_jefe", "SUPER_ADMIN");
const TARIFA = db.prepare(
  "SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();

const operacion = (quantity_t, over = {}) => ({
  tariff_id: TARIFA.id, quantity_t, cif_value: 480_000,
  entry_date: "2027-03-01", exit_date: "2027-03-28",
  client_name: "Comercializadora del Caribe SAS", ...over,
});

describe("Cantidades ambiguas", () => {

test("el hecho que lo hace peligroso, medido", () => {
  // Esto no es una prueba del sistema: es el hecho del lenguaje que hace que el
  // defecto exista, afirmado para que nadie tenga que confiar en mi palabra.
  assert.equal(Number("1.500"), 1.5,
    "mil quinientas toneladas escritas como se escriben en Colombia valen 1,5 " +
    "para el motor: mil veces menos");
  assert.equal(Number("1500"), 1500);
});

test("simular con «1.500» toneladas se RECHAZA", async () => {
  assert.ok(TARIFA, "hace falta una tarifa vigente sembrada");
  const t = { token: JEFE.token };

  const r = await call("POST", "/tariffs/simulate",
    { ...t, body: operacion("1.500") });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "CANTIDAD_AMBIGUA");
  assert.ok(/mil veces/i.test(r.body.detail),
    `el rechazo dice el TAMAÑO del error, no solo que el formato está mal: ` +
    `"${r.body.detail}"`);
  assert.ok(/1500/.test(r.body.detail),
    `y cómo escribirlo: "${r.body.detail}"`);
});

test("liquidar con «1.500» toneladas se RECHAZA, y no deja nada escrito", async () => {
  const t = { token: JEFE.token };
  const antes = db.prepare("SELECT COUNT(*) c FROM tariff_settlements").get().c;

  const r = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion("1.500", { operation_ref: "OP-AMB" }) });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "CANTIDAD_AMBIGUA");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM tariff_settlements").get().c, antes,
    "y no se creó ninguna liquidación: un cobro de la milésima parte guardado " +
    "es peor que el rechazo, porque cuadra consigo mismo y nadie lo mira");
});

test("los decimales de verdad SÍ pasan", async () => {
  const t = { token: JEFE.token };

  // 1250.5 toneladas es una cantidad legítima. Si la guarda rechazara los
  // decimales, no se podría liquidar media tonelada — y la guarda sería peor
  // que el defecto.
  const r = await call("POST", "/tariffs/simulate",
    { ...t, body: operacion(1250.5) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(Number(r.body.total) > 0);

  // Y escrita como texto con punto decimal, también.
  const texto = await call("POST", "/tariffs/simulate",
    { ...t, body: operacion("1250.5") });
  assert.equal(texto.status, 200, JSON.stringify(texto.body));
  assert.equal(Number(texto.body.total), Number(r.body.total),
    "la misma cantidad escrita como número y como texto da el mismo total");
});

test("una cantidad en cero o negativa sigue rechazándose COMO ANTES", async () => {
  const t = { token: JEFE.token };

  // El código de error NO cambió. Mi primera versión de la guarda devolvía uno
  // nuevo e interceptaba antes del servicio, así que sin querer le renombré un
  // error que ya tenía contrato: hay una prueba vieja —`func-limites`— que
  // afirma `QUANTITY_REQUIRED`, y la suite completa me lo marcó.
  //
  // Ensanchar una guarda no es excusa para renombrar lo que ya funcionaba. Esta
  // prueba lo fija desde el otro lado.
  for (const v of [0, -5, "abc"]) {
    const r = await call("POST", "/tariffs/simulate", { ...t, body: operacion(v) });
    assert.equal(r.status, 400, `cantidad ${v}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "QUANTITY_REQUIRED",
      `el código de siempre, no uno nuevo: ${JSON.stringify(r.body)}`);
  }
});

test("MI defecto de GOS-187: las cabezas de la bitácora", () => {
  // `Number("1.200")` es 1,2. Una parada con mil doscientos animales caídos
  // quedaba registrada como 1,2, y la mortalidad del lote con ella.
  const lote = db.prepare(`INSERT INTO animal_lots
      (lot_code, species_code, head_count, operation_kind, organization_id)
    VALUES ('LOT-AMB', 'BOV_NOVILLO', 1500, 'EXPORTACION',
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(JEFE.id).lastInsertRowid;

  const r = ah.registrarParada({ lotId: lote, stopKind: "DESCANSO",
    waterGiven: 1, mortality: "1.200", userId: JEFE.id });

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "CANTIDAD_AMBIGUA");
  assert.equal(r.field, "mortality");
  assert.ok(/cabezas de ganado/i.test(r.detail),
    `el rechazo dice que son cabezas y que no hay moneda que lo resuelva: ` +
    `"${r.detail}"`);

  // Y los animales caídos, igual.
  const caidos = ah.registrarParada({ lotId: lote, stopKind: "DESCANSO",
    waterGiven: 1, animalsDown: "1.200", userId: JEFE.id });
  assert.equal(caidos.ok, false, JSON.stringify(caidos));
  assert.equal(caidos.field, "animals_down");

  // Un número entero normal sigue pasando.
  const bueno = ah.registrarParada({ lotId: lote, stopKind: "DESCANSO",
    waterGiven: 1, mortality: 3, userId: JEFE.id });
  assert.equal(bueno.ok, true, JSON.stringify(bueno));
});

test("la columna vertebral de la operación: mil quinientas no es una y media", async () => {
  // GOS-194 · El defecto 38 cerró la cantidad NEGATIVA y la de CERO en el alta
  // de la operación. Faltaba la que es peor de las tres porque no se ve: pasa
  // las dos validaciones que ya estaban —es finita y es mayor que cero— y de
  // esa cantidad cuelga toda la columna vertebral: etapas, documentos, costeo y
  // tableros, todos coherentes con la milésima parte de la carga.
  const t = { token: JEFE.token };

  const r = await call("POST", "/operations-spine", { ...t, body: {
    client_name: "Comercializadora del Caribe SAS", operation_kind: "IMPORTACION",
    product: "Urea granulada", quantity: "1.500", unit: "TM" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "QUANTITY_AMBIGUOUS");
  assert.ok(/cuelga/i.test(r.body.detail),
    `el rechazo dice que de esa cantidad cuelga la operación entera: ` +
    `"${r.body.detail}"`);

  // Y las dos validaciones viejas siguen con SUS códigos: ensanchar la guarda
  // no renombra lo que ya funcionaba. Es la lección de GOS-193, aplicada antes
  // de que la suite tuviera que marcármela.
  const cero = await call("POST", "/operations-spine", { ...t, body: {
    client_name: "Cliente", operation_kind: "IMPORTACION", product: "Urea",
    quantity: 0, unit: "TM" } });
  assert.equal(cero.body.error, "QUANTITY_NOT_POSITIVE", JSON.stringify(cero.body));

  const texto = await call("POST", "/operations-spine", { ...t, body: {
    client_name: "Cliente", operation_kind: "IMPORTACION", product: "Urea",
    quantity: "abc", unit: "TM" } });
  assert.equal(texto.body.error, "QUANTITY_NOT_A_NUMBER", JSON.stringify(texto.body));

  // Y una cantidad legítima con decimales entra.
  const buena = await call("POST", "/operations-spine", { ...t, body: {
    client_name: "Comercializadora del Caribe SAS", operation_kind: "IMPORTACION",
    product: "Urea granulada", quantity: "1500.5", unit: "TM" } });
  assert.equal(buena.status, 200, JSON.stringify(buena.body));
});

test("lo que revisé y NO era defecto", () => {
  // Esto no prueba un arreglo: prueba que dos candidatos del conteo eran
  // falsos, y queda escrito para que el próximo no los vuelva a abrir.
  //
  // `remissions` lee `Number(d.net_kg)` donde `d` es una FILA DE LA BASE, no el
  // cuerpo de la petición. Una columna REAL de SQLite ya es un número: no pasa
  // por la forma «1.500» nunca. El conteo por archivo no distingue de dónde
  // viene el dato.
  const fs = require("node:fs");
  const path = require("node:path");
  const rem = fs.readFileSync(path.join(__dirname, "..", "services",
    "remissions.js"), "utf8");
  assert.ok(/function cantidadQueViaja\(d\)/.test(rem),
    "la cantidad de la remisión sale del despacho guardado, no del cuerpo");

  // `meatExport` no recibe cantidades del cuerpo: su cálculo es de requisitos
  // y certificados, no de tonelaje.
  const meat = fs.readFileSync(path.join(__dirname, "..", "services",
    "meatExport.js"), "utf8");
  assert.ok(!/Number\(b\.(quantity|qty|weight)/.test(meat),
    "exportación de carne no lee cantidades del cuerpo");
});

test("el costeo de agro ya estaba cubierto, y se afirma", async () => {
  // Esto NO se arregló en este ciclo: ya estaba. Se afirma porque el conteo
  // decía que `entityCreate` usa la guarda y había que comprobar que la usa
  // DONDE importa, no en otro campo. Un conteo por archivo no dice en qué
  // campo.
  const t = { token: JEFE.token };
  const r = await call("POST", "/agro/costings", { ...t, body: {
    product_id: 1, quantity_t: "1.500", incoterm: "FOB", fob_usd_t: 400,
    // La TRM se exige ANTES que la cantidad, así que sin ella el rechazo que
    // llega es otro. No es un defecto —las dos son obligatorias— pero es la
    // razón por la que esta prueba la manda: para llegar a la guarda que viene
    // a comprobar.
    trm: 4100 } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok(["NUMERO_AMBIGUO", "CANTIDAD_AMBIGUA"].includes(r.body.error),
    `el costeo ya rechazaba la cantidad ambigua: ${JSON.stringify(r.body)}`);
});

});
