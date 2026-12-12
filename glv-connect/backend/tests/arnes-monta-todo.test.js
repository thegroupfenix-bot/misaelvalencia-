"use strict";
// ─── GOS-138 · EL ARNÉS MONTA LO QUE EL SISTEMA MONTA ───────────────────────
//
// POR QUÉ ESTO ES UN TRINQUETE Y NO UNA REVISIÓN MÁS
//
// GOS-111 encontró DIEZ rutas que `server.js` montaba y el arnés compartido no,
// y lo dejó escrito así: «una ruta que no está montada en ningún arnés es una
// ruta que solo prueba el usuario». Así es como `GET /receptions` respondió 500
// el 100 % de las veces sin que ninguna prueba lo viera.
//
// Hoy quedaban DOCE más. O sea que arreglarlo una vez no sirvió: lo que faltaba
// era algo que AVISE.
//
// Y se notó el mismo día que las monté, sin tocar ninguna prueba:
//
//   · la barrida de límites pasó de 272 a 295 lecturas y encontró que
//     `GET /cotizacion/leads?limit=abc` devolvía 500 —el defecto 20, cerrado
//     en nueve endpoints, abierto en este porque nadie lo alcanzaba—;
//   · la detectora de campos de tabla dejó de saltar `/authority/mine` y
//     `/authority/catalog` por «HTTP 404», que no era un 404 del producto sino
//     del arnés.
//
// LO QUE NO EXIGE, A PROPÓSITO
//
// No exige que exista una prueba por ruta: eso sería un trinquete sobre trabajo
// que no se ha hecho. Exige que la ruta esté ALCANZABLE, que es lo que permite
// que las barridas genéricas la encuentren sin que nadie se acuerde de ella.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-arnes-monta";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");

describe("El arnés compartido alcanza lo mismo que el sistema", () => {

test("toda ruta montada en server.js está montada en el arnés", () => {
  const delServer = H.rutasDeServer();

  // El piso: si la lectura de `server.js` deja de reconocer los `app.use`, la
  // comparación pasaría vacía y aprobaría todo. Es la cuarta prueba que este
  // proyecto habría tenido midiendo nada.
  // El piso es 53, que es lo que hay hoy. Mi primera versión lo puso en 40 con
  // una lectura que encontraba 39: la tentación era bajar el piso a 35 y seguir.
  // Fui a ver cuáles faltaban y eran CATORCE montadas con otra forma —el
  // `require` en la misma línea—, justo las que GOS-111 había agregado.
  assert.ok(delServer.size >= 53,
    `solo se leyeron ${delServer.size} rutas de server.js, y hay 53. Si cambió la forma ` +
    `de los montajes, hay que arreglar la lectura antes de creerle a esto.`);

  const faltan = [...delServer.keys()].filter(r => !(r in H.MOUNTS)).sort();

  assert.deepEqual(faltan, [],
    "Estas rutas las monta `server.js` y NO el arnés compartido, así que " +
    "ninguna prueba las alcanza y solo las prueba el usuario:\n  " +
    faltan.join("\n  ") +
    "\n\nAgréguelas a MOUNTS en tests/helpers/func-harness.js. El archivo sale " +
    "del `require` de la variable, no del nombre de la ruta: `/cotizacion` lo " +
    "sirve `routes/quotation.js`.");
});

test("el arnés no monta una ruta con el archivo equivocado", () => {
  // El error que cometí al armar la lista: dar por igual el nombre de la ruta y
  // el del archivo. El arnés no arrancó —MODULE_NOT_FOUND— y las dos pruebas
  // del archivo quedaron canceladas, no falladas, que es más difícil de leer.
  const delServer = H.rutasDeServer();
  const distintos = [];
  for (const [ruta, archivo] of delServer) {
    if (ruta in H.MOUNTS && H.MOUNTS[ruta] !== archivo) {
      distintos.push(`${ruta}: el arnés monta «${H.MOUNTS[ruta]}» y server.js monta «${archivo}»`);
    }
  }
  assert.deepEqual(distintos, [],
    "El arnés monta otro archivo que el sistema en estas rutas, así que las " +
    "pruebas ejercitan un módulo distinto del que corre en producción:\n  " +
    distintos.join("\n  "));
});

test("la lectura de server.js resuelve el archivo por el require", () => {
  // La regla que hace que esto no sea adivinanza, fijada con el caso real.
  const delServer = H.rutasDeServer();
  assert.equal(delServer.get("/cotizacion"), "quotation",
    "`/cotizacion` lo sirve `routes/quotation.js`: si esto devuelve " +
    "«cotizacion», la lectura volvió a derivar el archivo del nombre de la ruta");
  // Y una con middleware antes del router, que es la otra forma que hay.
  assert.equal(delServer.get("/admin"), "admin",
    "`app.use(\"/admin\", adminLimiter, adminRouter)`: el router es el ÚLTIMO " +
    "argumento, no el primero");
});

});
