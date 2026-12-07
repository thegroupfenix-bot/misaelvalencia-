"use strict";
// Ninguna ruta literal queda tapada por una paramétrica declarada antes.
//
// EL DEFECTO QUE ESTO IMPIDE, Y ERA MÍO
//
// Al escribir el módulo de caja puse `GET /expense-rules` DESPUÉS de
// `GET /:id`. Express compara en el orden en que se declaran, así que `/:id`
// capturaba `/expense-rules` primero, `Number("expense-rules")` daba NaN, y la
// respuesta era 404: la consulta de topes de gasto no existía para nadie.
//
// POR QUÉ MERECE UNA PRUEBA Y NO SOLO EL ARREGLO
//
// Es una clase de defecto, no un caso. No se ve leyendo el archivo —las dos
// rutas están bien escritas por separado— y no revienta: devuelve 404, que es
// una respuesta plausible. En producción habría sido una pantalla que no carga
// sin motivo visible, porque un 404 no distingue «no hay esa ruta» de «no existe
// ese documento».
//
// Y el orden se rompe solo: la forma natural de agregar un endpoint es
// escribirlo al final del archivo.
//
// LO QUE ESTA PRUEBA NO HACE
//
// No monta los routers ni hace peticiones: lee el texto de los archivos. Un
// análisis de verdad seguiría los `router.use` anidados y los parámetros con
// expresión regular. Esto cubre la forma que este código usa —rutas planas
// declaradas en el mismo archivo— y eso es lo que falló.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const DIR = path.join(__dirname, "..", "routes");
const RE = /router\.(get|post|patch|put|delete)\(\s*"(\/[^"]*)"/g;

// ¿`candidata` queda tapada por `previa`, declarada antes?
//
// Tapada significa: mismo método, mismo número de segmentos, y en cada segmento
// la previa acepta lo que la candidata exige — o porque es el mismo texto, o
// porque la previa es un parámetro y la candidata una palabra concreta.
function tapaA(previa, candidata) {
  if (previa.length !== candidata.length) return false;
  let hayParametroQueTapa = false;
  for (let i = 0; i < previa.length; i++) {
    const p = previa[i], c = candidata[i];
    if (p.startsWith(":")) {
      // Un parámetro acepta cualquier segmento. Si la candidata tiene una
      // palabra concreta ahí, nunca va a llegar.
      if (!c.startsWith(":")) hayParametroQueTapa = true;
    } else if (p !== c) {
      return false;   // textos distintos: no se tapan
    }
  }
  return hayParametroQueTapa;
}

function rutasDe(fuente) {
  const out = [];
  let m;
  RE.lastIndex = 0;
  while ((m = RE.exec(fuente)) !== null) {
    out.push({
      metodo: m[1].toUpperCase(),
      ruta: m[2],
      segmentos: m[2].split("/").filter(Boolean),
      linea: fuente.slice(0, m.index).split("\n").length,
    });
  }
  return out;
}

test("ninguna ruta literal queda tapada por una paramétrica anterior", () => {
  const tapadas = [];

  for (const archivo of fs.readdirSync(DIR).filter(f => f.endsWith(".js"))) {
    const fuente = fs.readFileSync(path.join(DIR, archivo), "utf8");
    const rutas = rutasDe(fuente);

    for (let i = 0; i < rutas.length; i++) {
      for (let j = 0; j < i; j++) {
        if (rutas[j].metodo !== rutas[i].metodo) continue;
        if (tapaA(rutas[j].segmentos, rutas[i].segmentos)) {
          tapadas.push(`${archivo}:${rutas[i].linea}  ${rutas[i].metodo} ` +
                       `${rutas[i].ruta}  nunca se alcanza: la tapa ` +
                       `${rutas[j].ruta} (línea ${rutas[j].linea})`);
        }
      }
    }
  }

  assert.deepEqual(tapadas, [],
    `${tapadas.length} ruta(s) inalcanzable(s). Express compara en el orden en ` +
    `que se declaran, así que la paramétrica captura la petición primero y la ` +
    `literal nunca corre. Mueva la literal ANTES de la paramétrica:\n  ` +
    tapadas.join("\n  "));
});

test("el detector reconoce el caso que lo originó", () => {
  // Sin esto, la prueba de arriba podría pasar porque el detector no detecta
  // nada. Es el caso exacto del módulo de caja: `/expense-rules` escrita después
  // de `/:id`.
  assert.equal(tapaA([":id"], ["expense-rules"]), true);
  assert.equal(tapaA(["funds", ":id"], ["funds", "verify"]), true);

  // Y no marca lo que sí es alcanzable.
  assert.equal(tapaA([":id"], [":id", "annul"]), false, "distinto número de segmentos");
  assert.equal(tapaA(["funds"], ["types"]), false, "dos literales distintas");
  assert.equal(tapaA(["funds", ":id"], ["types", "x"]), false, "prefijo distinto");
  assert.equal(tapaA([":id", "annul"], [":id", "annul"]), false,
    "la misma ruta dos veces es otro problema, no éste");
});
