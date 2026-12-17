"use strict";
// GOS-163 · Cada campo que la pantalla de tarifas lee existe en la respuesta.
//
// POR QUÉ ESTA PRUEBA Y NO SOLO EL BUILD
//
// `vite build` compila una pantalla que lee `l.importe` cuando el servidor
// manda `amount`: para el empaquetador es una propiedad más. En ejecución
// aparece una columna vacía, no un error, y quien la mira concluye que el dato
// no existe. Acá eso es PLATA: una columna de importe en blanco en una
// liquidación de tarifas portuarias.
//
// Ya me pasó en esta sesión: escribí `progress.percent` cuando el campo se
// llama `avance_pct`, y el respaldo «—» que yo mismo había puesto escondía el
// error.
//
// LA REGLA VIVE EN `helpers/campos-de-pantalla.js`
//
// Esta es la TERCERA pantalla con esta clase de prueba. Las dos primeras tienen
// cada una su copia de la extracción y de la comparación, y al escribir la
// tercera iba a hacer la copia número tres. La regla se extrajo a un ayudante:
// acá quedan solo las fixtures, que son lo único que no se puede unificar
// —cada módulo crea sus datos por sus propias rutas—.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-tarifas";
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

const ADMIN = H.seed("tarp_admin", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Tarifas.jsx");

// Las variables con que la pantalla recorre sus listas. `l` son los renglones
// del cálculo, `s` una liquidación guardada, `c` un terminal comparado y `t` una
// tarifa del desplegable.
// GOS-456 · Entró `i`: los CONCEPTOS de una tarifa, que la pestaña del catálogo
// recorre. Hasta ahora no estaba, así que esa parte de la pantalla no la miraba
// nadie: lo comprobé poniéndole a propósito un campo inventado —
// `i.campo_que_no_existe_en_ninguna_parte`— y la detectora siguió VERDE.
//
// Y de paso un error mío que esto destapó: escribí el estado del formulario de
// conceptos con la variable `c`, que este archivo YA tenía reservada para «un
// terminal comparado». La detectora leyó mis campos de formulario como si
// fueran campos de una respuesta del servidor y acusó cinco que «nadie
// devuelve». Renombrado a `cpt`: un formulario no es una respuesta, y
// confundirlos hace que la detectora mida lo que no es.
const RECORRE = ["l", "s", "c", "t", "i"];

// Lo que la pantalla construye o recibe por otra vía.
const PROPIOS = [
  // `c.terminal` y `c.gaps`/`c.covered` son objetos anidados del comparador: sus
  // campos se miden aparte más abajo.
  "terminal", "gaps", "covered", "fully_covered", "warning", "offers",
  // Objetos anidados de la liquidación, medidos aparte.
  "totals_by_currency", "mixed_currency", "lines",
  // `t` es también la clave corta de las listas de opciones de la pantalla.
  "code", "name",
];

describe("La pantalla de tarifas lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta de tarifas",
     async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 12,
    `la extracción encontró ${leidos.size} campos. Si bajó tanto, la expresión ` +
    `dejó de reconocer la forma del archivo y esta prueba no mide nada.`);

  const t = { token: ADMIN.token };

  // ─── Una tarifa vigente, con su renglón ──────────────────────────────────
  //
  // Se crea por las rutas del módulo y se aprueba por la ruta de aprobación:
  // `settle` se niega a liquidar una tarifa que no esté VIGENTE, así que una
  // fixture que la dejara en borrador probaría el rechazo y no el cálculo.
  const tar = await call("POST", "/tariffs", { ...t, body: {
    code: `TAR-PRU-${Date.now()}`, name: "Tarifa de prueba",
    provider: "Terminal de prueba", currency: "USD",
    valid_from: "2026-01-01", valid_until: "2030-12-31" } });
  assert.equal(tar.status, 200, JSON.stringify(tar.body));

  const item = await call("POST", `/tariffs/${tar.body.id}/items`, { ...t, body: {
    service_code: "MANEJO", name: "Manejo en muelle", rate_type: "POR_TONELADA",
    rate_value: 1.5, currency: "USD" } });
  assert.equal(item.status, 200, JSON.stringify(item.body));

  const ap = await call("POST", `/tariffs/${tar.body.id}/approve`, t);
  assert.equal(ap.status, 200, JSON.stringify(ap.body));

  // ─── El cálculo y la liquidación ─────────────────────────────────────────
  const sim = await call("POST", "/tariffs/simulate", { ...t, body: {
    tariff_id: tar.body.id, quantity_t: 1000 } });
  assert.equal(sim.status, 200, JSON.stringify(sim.body));

  const liq = await call("POST", "/tariffs/settlements", { ...t, body: {
    tariff_id: tar.body.id, quantity_t: 1000, client_name: "Cliente de prueba",
    operation_ref: "OP-1", product: "Urea" } });
  assert.equal(liq.status, 200, JSON.stringify(liq.body));

  // ─── Las claves que de verdad llegan ─────────────────────────────────────
  const { anotar, vistas } = C.anotador();

  anotar(sim.body);
  (sim.body.lines || []).forEach(anotar);
  anotar(liq.body);
  (liq.body.lines || []).forEach(anotar);

  const lista = await call("GET", "/tariffs/settlements/list", t);
  (lista.body.settlements || []).forEach(x => {
    anotar(x); (x.lines || []).forEach(anotar);
  });

  const tarifas = await call("GET", "/tariffs?status=VIGENTE", t);
  (tarifas.body.tariffs || []).forEach(anotar);

  const terms = await call("GET", "/tariffs/terminals", t);
  (terms.body.terminals || []).forEach(anotar);

  // ─── GOS-456 · EL EXPEDIENTE DE UNA TARIFA, QUE FALTABA MUESTREAR ─────────
  //
  // Esta detectora acusó a la pantalla nueva del catálogo de leer cinco campos
  // que «ninguna respuesta devuelve»: basis, prorate, free_days, min_charge y
  // period_days. Y era FALSO: los cinco son columnas de `tariff_items` y
  // `GET /tariffs/:id` hace `SELECT *`, así que los devuelve.
  //
  // Lo que pasaba es que esa ruta no estaba entre las muestreadas. La detectora
  // medía «¿existe este campo?» contra un conjunto de rutas incompleto, así que
  // cualquier pantalla que leyera del expediente de una tarifa salía acusada.
  //
  // NO los metí en PROPIOS, que es la salida fácil: PROPIOS dice «este campo
  // viene por otra vía, créame», y usarlo acá habría tapado el agujero de la
  // detectora en vez de cerrarlo. Lo que faltaba era muestrear la ruta.
  //
  // Y se anotan los ESCALONES también: una tarifa escalonada los trae anidados,
  // y la pantalla los lee.
  const exp = await call("GET", `/tariffs/${tar.body.id}`, t);
  if (exp.body.tariff) anotar(exp.body.tariff);
  (exp.body.items || []).forEach(i => {
    anotar(i); (i.brackets || []).forEach(anotar);
  });

  assert.ok(vistas.size > 20,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron las filas creadas y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("tarifas", faltan, "tests/pantalla-tarifas-lee-campos-reales.test.js"));
});

test("los campos del terminal comparado existen", async () => {
  // `c.terminal.code` y compañía no los ve la extracción de arriba, y son los
  // que deciden qué muelle se elige.
  const t = { token: ADMIN.token };
  const term = await call("POST", "/tariffs/terminals", { ...t, body: {
    code: `TRM-${Date.now()}`, name: "Muelle de prueba", port_code: "SPRB",
    operator: "Operador de prueba", terminal_kind: "MULTIPROPOSITO",
    has_storage: true } });
  assert.equal(term.status, 200, JSON.stringify(term.body));

  const comp = await call("POST", "/tariffs/terminals/compare",
                          { ...t, body: { port_code: "SPRB" } });
  assert.equal(comp.status, 200, JSON.stringify(comp.body));
  const uno = (comp.body.comparison || [])[0];
  assert.ok(uno, `la comparación vino vacía: ${JSON.stringify(comp.body).slice(0, 200)}`);

  for (const campo of C.camposAnidados(
         path.join(__dirname, "..", "..", "frontend", "src", "components",
                   "Tarifas.jsx"), "terminal")) {
    assert.ok(campo in uno.terminal,
      `la pantalla lee terminal.${campo} y el servidor manda ` +
      `${Object.keys(uno.terminal).join(", ")}`);
  }
  // Y los tres que la pantalla usa para decidir el tono de la ficha.
  for (const campo of ["fully_covered", "gaps", "covered", "warning"]) {
    assert.ok(campo in uno,
      `falta ${campo} en la comparación: ${Object.keys(uno).join(", ")}`);
  }
});

test("el cálculo trae los totales por moneda, que es lo que la pantalla NO suma",
     async () => {
  // La afirmación que más vale de este archivo. La pantalla muestra un importe
  // por moneda y NO los suma, porque sumar sin tasa es inventarse una cifra.
  // Eso depende de que el servidor devuelva `totals_by_currency` y
  // `mixed_currency`, que es justo lo que la ruta DESCARTABA antes de GOS-98:
  // una liquidación en dólares con un renglón de porteo en pesos perdía el
  // renglón en pesos del registro.
  const t = { token: ADMIN.token };
  // `provider` es OBLIGATORIO y lo había omitido acá. El defecto propio no fue
  // la omisión: fue no afirmar el estado de esta creación, así que la prueba
  // falló tres líneas después con `TARIFF_REQUIRED` y el mensaje apuntaba al
  // sitio equivocado. Cada paso de una fixture se afirma donde ocurre.
  const tar = await call("POST", "/tariffs", { ...t, body: {
    code: `TAR-MIX-${Date.now()}`, name: "Tarifa mixta", provider: "Terminal mixto",
    currency: "USD", valid_from: "2026-01-01", valid_until: "2030-12-31" } });
  assert.equal(tar.status, 200, JSON.stringify(tar.body));

  const i1 = await call("POST", `/tariffs/${tar.body.id}/items`, { ...t, body: {
    service_code: "MANEJO", name: "Manejo", rate_type: "POR_TONELADA",
    rate_value: 2, currency: "USD" } });
  assert.equal(i1.status, 200, JSON.stringify(i1.body));
  // El renglón en OTRA moneda: es el caso que el total de cabecera no cubre.
  const i2 = await call("POST", `/tariffs/${tar.body.id}/items`, { ...t, body: {
    service_code: "PORTEO", name: "Porteo interno", rate_type: "POR_TONELADA",
    rate_value: 8000, currency: "COP" } });
  assert.equal(i2.status, 200, JSON.stringify(i2.body));
  const apr = await call("POST", `/tariffs/${tar.body.id}/approve`, t);
  assert.equal(apr.status, 200, JSON.stringify(apr.body));

  const r = await call("POST", "/tariffs/simulate",
                       { ...t, body: { tariff_id: tar.body.id, quantity_t: 100 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.ok(r.body.totals_by_currency,
    "sin totals_by_currency la pantalla no tiene qué mostrar por moneda");
  assert.deepEqual(Object.keys(r.body.totals_by_currency).sort(), ["COP", "USD"],
    `las dos monedas tienen que venir: ${JSON.stringify(r.body.totals_by_currency)}`);
  assert.deepEqual([...(r.body.mixed_currency || [])].sort(), ["COP", "USD"],
    "y la mezcla tiene que venir señalada, que es lo que la pantalla pinta en " +
    "grande antes de que alguien liquide");

  // El total de cabecera responde SOLO por la moneda de la tarifa. Si algún día
  // empezara a sumar las dos, esta prueba lo dice.
  assert.equal(r.body.currency, "USD");
  assert.equal(Number(r.body.total), Number(r.body.totals_by_currency.USD),
    "el total de cabecera es el de SU moneda, no la suma de las dos");
});

test("el ayudante se niega a usar `e` como variable de recorrido", () => {
  // La lección de GOS-160 fijada: `e` es el evento del navegador en todo el
  // repositorio, y pasarlo haría aparecer `target` como campo inexistente. El
  // ayudante no lo acepta, así que el falso positivo no puede volver por la
  // puerta de una pantalla nueva.
  assert.throws(() => C.camposQueLee(PANTALLA, ["s", "e"]),
    /no sirve como variable de recorrido/);
});

});
