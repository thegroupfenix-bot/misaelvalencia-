"use strict";
// GOS-174 · La pantalla de agro lee campos reales, y afirma las dos trampas.
//
// LO QUE MÁS IMPORTA DE ESTE ARCHIVO
//
// No son los nombres de los campos. Son dos respuestas que dicen «bien» sin
// que nada haya salido bien, y que la pantalla tiene que desarmar:
//
// 1 · `check-specs` de un producto SIN especificación declarada devuelve
//     `{ ok: true, conforms: true, checked: 0 }`. Leído de corrido, eso es un
//     lote aprobado. Lo que pasó es que no había contra qué compararlo.
//
//     La prueba lo afirma con los dos productos: uno con especificación y otro
//     sin ninguna, y exige que el SEGUNDO venga con `checked: 0` y
//     `results` vacío — que es la única señal que distingue «pasó» de «no se
//     revisó». Si algún día el servicio empezara a devolver `conforms: false`
//     para un producto sin especificación, esta prueba se pone roja y la
//     pantalla tiene que dejar de pintar su aviso.
//
// 2 · `price-by-presentation` con una presentación inservible responde
//     HTTP 200. El servicio devuelve `null`, y el ayudante de respuesta lo
//     convierte en `{ ok: true, result: null }`. La pantalla no puede confiar
//     en el código de estado: tiene que mirar si vino el precio.
//
// Y una tercera cosa, que no es un defecto sino una omisión que vale plata: el
// precio por presentación NO suma el costo de empaque, ni la merma, ni la tara.
// La prueba lo FIJA con aritmética —precio × kg ÷ 1000, exacto— para que el día
// que alguien decida sumar el empaque, se entere de que lo está cambiando.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-agro";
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

const JEFE = H.seed("agro_jefe", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Agro.jsx");

// `p` es una presentación o un producto, `r` un parámetro del resultado,
// `l` una línea del análisis que el usuario teclea, `e` NO va —el ayudante lo
// rechaza— y `elegida` es la fila del catálogo ya escogida.
// GOS-196 · `x` y `f` se AGREGARON, y por el mismo motivo que en GOS-187: la
// pantalla creció con el bloque del índice de precios y esta lista no lo
// miraba. Inyecté un campo inventado ahí y la prueba siguió VERDE.
//
// Van dos veces que una detectora mía crece menos que la pantalla que vigila.
// La diferencia esta vez es que lo busqué: medir en la otra dirección después
// de agregar un bloque ya no es un paso opcional del ciclo.
const RECORRE = ["p", "r", "l", "res", "elegida", "x", "f"];

const PROPIOS = [
  "datos", "error", "presentations", "products", "ok",
  // Claves de las líneas que la pantalla arma en memoria, nunca del servidor.
  "parameter", "value",
  // Las dos columnas del mapa de estados de la pantalla.
  "tono", "texto",
  // GOS-196 · Las claves del formulario del índice, que la pantalla arma.
  "index", "index_name", "product_id", "incoterm", "port", "currency",
  "unit", "quoted_at", "source",
];

describe("La pantalla de agro lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 10,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: JEFE.token };
  const { anotar, vistas } = C.anotador();

  const presentaciones = await call("GET", "/agro/presentations", t);
  assert.equal(presentaciones.status, 200, JSON.stringify(presentaciones.body));
  const pres = presentaciones.body.presentations || [];
  assert.ok(pres.length > 0, "el catálogo de presentaciones no puede venir vacío");
  pres.forEach(anotar);

  const productos = await call("GET", "/agro/products", t);
  assert.equal(productos.status, 200, JSON.stringify(productos.body));
  const prods = productos.body.products || [];
  assert.ok(prods.length > 0, "el catálogo de productos no puede venir vacío");
  prods.forEach(anotar);

  // El precio de una presentación de verdad del catálogo.
  const saco = pres.find(p => Number(p.kg_per_unit) > 0 && Number(p.kg_per_unit) < 1000)
            || pres[0];
  const precio = await call("POST", "/agro/price-by-presentation", { ...t, body: {
    pricePerTonne: 1_800_000, presentation: saco } });
  assert.equal(precio.status, 200, JSON.stringify(precio.body));
  anotar(precio.body);

  // Y una comparación de verdad contra un producto que SÍ tenga especificación.
  const conSpecs = db.prepare(
    "SELECT product_id FROM agro_specs GROUP BY product_id LIMIT 1").get();
  assert.ok(conSpecs,
    "sin ninguna especificación en el catálogo esta prueba no mide nada: la " +
    "comparación hay que hacerla contra un producto que tenga especificación");
  const parametros = db.prepare(
    "SELECT parameter, min_value, max_value FROM agro_specs WHERE product_id = ?")
    .all(conSpecs.product_id);

  const analysis = {};
  for (const s of parametros) {
    // Un valor DENTRO del rango, para que el resultado sea CONFORME y los
    // campos de desvío y de estado vengan poblados.
    analysis[s.parameter] = s.min_value != null && s.max_value != null
      ? (Number(s.min_value) + Number(s.max_value)) / 2
      : s.min_value != null ? Number(s.min_value) + 1
      : Number(s.max_value) - 1;
  }

  const specs = await call("POST", "/agro/check-specs", { ...t, body: {
    productId: conSpecs.product_id, analysis } });
  assert.equal(specs.status, 200, JSON.stringify(specs.body));
  anotar(specs.body);
  const filas = specs.body.results || [];
  assert.ok(filas.length > 0,
    `la comparación no devolvió parámetros: ${JSON.stringify(specs.body).slice(0, 200)}`);
  filas.forEach(anotar);

  assert.ok(vistas.size > 20,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron lo pedido y la comparación no significa nada`);

  // GOS-196 · El índice de precios, con una cotización de verdad: sin fila, los
  // seis campos que la tabla muestra no se comparan contra nada.
  const cot = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "FOB Golfo", product_id: prods[0].id, incoterm: "FOB",
    port: "NOLA", value: 420, quoted_at: "2026-12-07",
    source: "Profercy semana 49" } });
  assert.equal(cot.status, 200, JSON.stringify(cot.body));

  const indice = await call("GET", "/agro/price-index", t);
  assert.equal(indice.status, 200, JSON.stringify(indice.body));
  const cotizaciones = indice.body.index || [];
  assert.ok(cotizaciones.length > 0,
    `el índice no puede venir vacío después de registrar: ` +
    `${JSON.stringify(indice.body).slice(0, 200)}`);
  cotizaciones.forEach(anotar);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("agro", faltan, "tests/pantalla-agro-lee-campos-reales.test.js"));
});

test("«conforme» con cero parámetros comparados NO es una aprobación", async () => {
  const t = { token: JEFE.token };

  // Un producto sin NINGUNA especificación declarada. Hay que elegirlo así a
  // propósito: es el caso de la mayoría del catálogo.
  const sinSpecs = db.prepare(`SELECT id FROM agro_products
    WHERE id NOT IN (SELECT product_id FROM agro_specs) LIMIT 1`).get();
  assert.ok(sinSpecs,
    "si todos los productos tuvieran especificación este caso no existiría, y " +
    "el aviso de la pantalla sobraría");

  const r = await call("POST", "/agro/check-specs", { ...t, body: {
    productId: sinSpecs.id, analysis: { nitrogeno: 46 } } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.conforms, true,
    "el servicio responde «conforme» para un producto sin especificación: es " +
    "exactamente la trampa que la pantalla desarma");
  assert.equal(r.body.checked, 0,
    "y comparó CERO parámetros. Esas dos cosas juntas —conforme y cero— son " +
    "la única señal de que no se revisó nada, y es la que la pantalla usa " +
    "para no pintar verde");
  assert.deepEqual(r.body.results, [],
    "sin especificación no hay parámetros que mostrar, así que la tabla no " +
    "distingue este caso: lo tiene que distinguir el aviso");

  // Cuántos productos del catálogo están así. No es una afirmación de negocio,
  // es la medida de qué tan grande es el silencio.
  const total = db.prepare("SELECT COUNT(*) c FROM agro_products").get().c;
  const con = db.prepare(
    "SELECT COUNT(DISTINCT product_id) c FROM agro_specs").get().c;
  assert.ok(con < total,
    `hay ${con} de ${total} productos con especificación: el resto responde ` +
    `«conforme» sin comparar nada`);
});

test("un parámetro SIN_DATO no cuenta para el veredicto", async () => {
  const t = { token: JEFE.token };

  const conSpecs = db.prepare(
    "SELECT product_id, COUNT(*) c FROM agro_specs GROUP BY product_id " +
    "HAVING c > 1 LIMIT 1").get();
  assert.ok(conSpecs,
    "este caso necesita un producto con AL MENOS DOS parámetros: con uno " +
    "solo no se puede mandar un análisis parcial");

  const parametros = db.prepare(
    "SELECT parameter, min_value, max_value FROM agro_specs WHERE product_id = ?")
    .all(conSpecs.product_id);

  // Se manda UN SOLO parámetro de los varios que exige la especificación.
  const uno = parametros[0];
  const dentro = uno.min_value != null && uno.max_value != null
    ? (Number(uno.min_value) + Number(uno.max_value)) / 2
    : uno.min_value != null ? Number(uno.min_value) + 1
    : Number(uno.max_value) - 1;

  const r = await call("POST", "/agro/check-specs", { ...t, body: {
    productId: conSpecs.product_id, analysis: { [uno.parameter]: dentro } } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.conforms, true,
    "un análisis incompleto vuelve «conforme»: los parámetros que el análisis " +
    "no trae salen SIN_DATO y no cuentan");

  const sinDato = (r.body.results || []).filter(x => x.status === "SIN_DATO");
  assert.ok(sinDato.length > 0,
    `con ${parametros.length} parámetros en la especificación y uno solo en el ` +
    `análisis tiene que haber SIN_DATO: ${JSON.stringify(r.body.results)}`);
  assert.equal(r.body.checked, 1,
    "y `checked` cuenta solo los que sí trajeron dato. Ese número al lado de " +
    "«conforme» es lo que impide cerrar un lote con un análisis a medias");
});

// GOS-336 · Esta prueba se dio vuelta, con el motivo escrito.
//
// Antes afirmaba que una presentación inservible «responde 200 y sin precio», y
// su propio mensaje decía por qué eso estaba mal: «la pantalla NO puede
// guiarse por el código de estado». Era una queja fijada como si fuera la
// regla — el servicio devolvía `null` y el ayudante `send` lo envolvía como
// éxito con el cuerpo vacío.
//
// Ahora el servicio dice QUÉ está mal y con qué dato, y el código de estado se
// puede creer. No aflojé la prueba para que pasara: le exijo más de lo que le
// exigía, porque un 200 vacío obliga a la pantalla a adivinar.
test("una presentación inservible se rechaza con el motivo, no con un 200 vacío", async () => {
  const t = { token: JEFE.token };

  for (const mala of [{ name: "cero", kg_per_unit: 0 },
                      { name: "nula", kg_per_unit: null },
                      { name: "texto", kg_per_unit: "mucho" }]) {
    const r = await call("POST", "/agro/price-by-presentation", { ...t, body: {
      pricePerTonne: 1_000_000, presentation: mala } });

    assert.equal(r.status, 400,
      `la presentación «${mala.name}» tiene que rechazarse: 0 kg por unidad no ` +
      `es «no encontrado», es un dato con el que no se puede dividir. ` +
      JSON.stringify(r.body));
    assert.equal(r.body.error, "PRESENTACION_INSERVIBLE");
    assert.match(String(r.body.detail), /kilos por unidad|cuántos kilos/,
      `el motivo tiene que nombrar el dato que falta, no decir «no se pudo»: ` +
      JSON.stringify(r.body));
    assert.equal(r.body.price_per_unit, undefined,
      "y sigue sin traer precio: lo que cambió es que ahora lo dice");
  }
});

test("el precio por presentación no incluye empaque, merma ni tara", async () => {
  const t = { token: JEFE.token };

  const saco = (await call("GET", "/agro/presentations", t))
    .body.presentations.find(p => Number(p.kg_per_unit) === 50);
  assert.ok(saco, "el catálogo tiene que traer el saco de 50 kg");

  const porTonelada = 1_800_000;
  const r = await call("POST", "/agro/price-by-presentation", { ...t, body: {
    pricePerTonne: porTonelada, presentation: saco } });

  // Aritmética exacta y a propósito. Si alguien suma el costo de empaque, esta
  // igualdad se rompe y se entera de que cambió un precio que ya se cotiza.
  assert.equal(r.body.price_per_unit, porTonelada * 50 / 1000,
    `el precio del saco es el precio por tonelada repartido entre sus kilos, y ` +
    `nada más: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.units_per_tonne, 20);

  // Y los tres campos que el cálculo ignora existen en el catálogo, que es por
  // lo que la pantalla los muestra al lado del resultado: están configurados (o
  // sin configurar) y no entran en el precio.
  assert.ok("packaging_cost" in saco && "process_loss_pct" in saco
            && "tare_kg" in saco,
    `el catálogo guarda empaque, merma y tara: ${JSON.stringify(saco)}`);
});

});
