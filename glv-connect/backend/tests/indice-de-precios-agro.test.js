"use strict";
// GOS-196 · El índice de precios se leía y nadie lo escribía.
//
// EL DEFECTO
//
// `agro_price_index` tenía tabla, tenía `GET /agro/price-index` que la LEE con
// su límite de doscientas filas, y nada que la escribiera nunca. Esa consulta
// devolvía una lista vacía **para siempre**, y la pantalla de agro mostraba un
// índice de precios sin un solo precio.
//
// Lo encontró el barrido de tablas que nadie escribe (GOS-186). Es la más chica
// de las que quedaban y la única que no necesitaba ninguna decisión del dueño:
// la tabla se describe sola.
//
// LAS DOS COSAS QUE SÍ DECIDÍ, Y ESTÁN AFIRMADAS ABAJO
//
// 1 · UNA COTIZACIÓN REPETIDA DEL MISMO DÍA NO SE SOBRESCRIBE. La clave única
//     ya lo impide en la base, y sobrescribir sería peor que rechazar: un
//     precio de hoy puede estar YA USADO en un costeo, y cambiarlo por debajo
//     dejaría el costeo apoyado en un número que ya no existe. Corregir una
//     cotización mal tomada es una decisión —pregunta 19— no un valor por
//     omisión mío.
//
// 2 · LA FUENTE NO ES OBLIGATORIA PERO SE AVISA. Un precio de mercado sin
//     fuente escrita es un número que nadie puede defender cuando pregunten de
//     dónde salió el CIF. La columna admite nulo y exigirlo es del dueño.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-indice-precios";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const fechaLocal = require("../utils/fechaLocal");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("idx_jefe", "SUPER_ADMIN");
const PRODUCTO = db.prepare("SELECT id, code FROM agro_products LIMIT 1").get();

describe("El índice de precios de agro", () => {

test("antes la consulta devolvía vacío para siempre, y ahora no", async () => {
  const t = { token: JEFE.token };

  const antes = await call("GET", "/agro/price-index", t);
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  assert.deepEqual(antes.body.index, [],
    "era el estado PERMANENTE de esta consulta: la tabla se leía y nadie la " +
    "escribía");

  const r = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "FOB Golfo", product_id: PRODUCTO.id, incoterm: "fob",
    port: "NOLA", value: 420.5, currency: "usd", unit: "tm",
    quoted_at: "2026-12-07", source: "Profercy semana 49" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.value, 420.5);
  assert.equal(r.body.aviso, undefined, "con fuente escrita no hay nada que avisar");

  const despues = await call("GET", "/agro/price-index", t);
  assert.equal(despues.body.index.length, 1);
  const fila = despues.body.index[0];
  assert.equal(fila.index_name, "FOB Golfo");
  assert.equal(fila.incoterm, "FOB", "el incoterm se normaliza en mayúsculas");
  assert.equal(fila.currency, "USD");
  assert.equal(fila.unit, "TM",
    "«tm» y «TM» no pueden ser dos unidades distintas en un informe de precios");
  assert.equal(fila.product_code, PRODUCTO.code,
    "la consulta trae el producto por su código, no solo su número: una " +
    "columna «Producto» con un 7 adentro no le dice nada a nadie");
});

test("la misma cotización del mismo día NO se sobrescribe", async () => {
  const t = { token: JEFE.token };

  const uno = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "CFR Barranquilla", product_id: PRODUCTO.id,
    value: 500, quoted_at: "2026-12-08", source: "Proveedor" } });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));

  const dos = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "CFR Barranquilla", product_id: PRODUCTO.id,
    value: 999, quoted_at: "2026-12-08", source: "Otro" } });

  assert.equal(dos.status, 400, JSON.stringify(dos.body));
  assert.equal(dos.body.error, "COTIZACION_YA_REGISTRADA");
  assert.equal(dos.body.valor_actual, 500,
    "el rechazo dice el valor que YA está: «ya existe» sin más deja a la " +
    "persona sin saber si el suyo era el correcto");
  assert.ok(/costeo/i.test(dos.body.detail),
    `y dice por qué no se sobrescribe: ese precio puede estar ya usado en un ` +
    `costeo. "${dos.body.detail}"`);

  // Y el valor viejo sigue ahí: un rechazo que deja el estado a medias es peor
  // que el rechazo.
  const v = db.prepare(
    "SELECT value FROM agro_price_index WHERE id = ?").get(uno.body.id).value;
  assert.equal(v, 500);
});

test("el MISMO día en OTRO índice sí entra", async () => {
  const t = { token: JEFE.token };

  // La clave es (índice, producto, día): dos índices distintos cotizan el mismo
  // día, y eso es lo normal. Si la guarda fuera solo por día, no se podría
  // registrar el FOB y el CFR del mismo lunes.
  const a = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "FOB Golfo", product_id: PRODUCTO.id,
    value: 410, quoted_at: "2026-12-09", source: "Profercy" } });
  const b = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "CFR Barranquilla", product_id: PRODUCTO.id,
    value: 460, quoted_at: "2026-12-09", source: "Profercy" } });

  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.notEqual(a.body.id, b.body.id);
});

test("sin fuente se registra, y el servidor avisa", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "FOB Golfo", product_id: PRODUCTO.id,
    value: 415, quoted_at: "2026-12-10" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.aviso,
    "la columna admite nulo, así que NO lo bloqueo. Pero un precio de mercado " +
    "sin fuente es un número que nadie puede defender");
  assert.ok(/de dónde salió/i.test(r.body.aviso),
    `el aviso dice qué pregunta queda sin respuesta: "${r.body.aviso}"`);
});

test("sin fecha se usa el día de la OPERACIÓN, no el del proceso", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/agro/price-index", { ...t, body: {
    index_name: "Índice sin fecha", value: 300, source: "Prueba" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.quoted_at, fechaLocal.hoy(),
    "el día sale del servicio de fechas y no de `new Date()`: una cotización " +
    "registrada a las 20:00 de Bogotá llevaba la fecha de mañana, y un precio " +
    "con la fecha del día siguiente se compara contra el costeo equivocado");

  // Y la primera versión de esto reventaba acá: escribí `fechaLocal.hoy()` sin
  // importar el módulo. `node --check` pasa, el módulo carga, y falla solo
  // cuando esta rama se ejecuta. Tercera vez en dos ciclos.
});

test("lo que se rechaza, con su propio código cada uno", async () => {
  const t = { token: JEFE.token };

  const sinIndice = await call("POST", "/agro/price-index",
    { ...t, body: { value: 400 } });
  assert.equal(sinIndice.body.error, "INDICE_REQUERIDO",
    "sin el nombre del índice, dos precios distintos del mismo día no se " +
    "distinguen");

  for (const v of [0, -10, "abc"]) {
    const r = await call("POST", "/agro/price-index",
      { ...t, body: { index_name: "X", value: v } });
    assert.equal(r.body.error, "VALOR_INVALIDO", `valor ${v}`);
  }

  const fecha = await call("POST", "/agro/price-index",
    { ...t, body: { index_name: "X", value: 400, quoted_at: "07/12/2026" } });
  assert.equal(fecha.body.error, "FECHA_INVALIDA",
    "una fecha en otro formato se rechaza diciendo cómo escribirla");

  const prod = await call("POST", "/agro/price-index",
    { ...t, body: { index_name: "X", value: 400, product_id: 999999 } });
  assert.equal(prod.body.error, "PRODUCTO_NO_EXISTE",
    "un precio colgado de un producto que no existe es un precio que nadie " +
    "va a encontrar");
});

});
