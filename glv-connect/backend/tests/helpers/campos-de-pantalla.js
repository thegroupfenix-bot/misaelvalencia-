"use strict";
// GOS-163 · La regla de «la pantalla lee campos que la API devuelve», en UN sitio.
//
// POR QUÉ ESTE AYUDANTE
//
// `tests/pantalla-lee-campos-reales.test.js` mide una pantalla y
// `tests/pantalla-sst-lee-campos-reales.test.js` mide otra, cada una con su
// propia copia de la extracción y de la comparación. Al ir a escribir la
// tercera, para tarifas, iba a hacer la copia número tres.
//
// Eso es exactamente lo que este proyecto ha pagado más veces: una regla
// repetida se arregla en una copia. Y acá la regla tiene un detalle que ya me
// costó un falso positivo —que `e` es el EVENTO del navegador y no una fila—,
// así que el día que alguien lo ajuste en un archivo, los otros dos se quedan
// atrás.
//
// LO QUE NO SE PUEDE UNIFICAR, Y POR QUÉ
//
// Las FIXTURES no: cada módulo necesita crear sus propios datos por sus propias
// rutas, y eso es trabajo específico que no se deriva de nada. Lo que se unifica
// es la REGLA: cómo se sacan los campos del archivo de la pantalla y cómo se
// comparan con lo que el servidor devolvió.

const fs = require("node:fs");

// Lo que la pantalla construye o recibe por otra vía, no de una respuesta.
// Están acá y no en cada prueba porque son de JavaScript y de React, no del
// módulo: repetirlas por archivo es la misma copia con otro nombre.
const COMUNES = new Set([
  "id",
  // Métodos, no campos.
  "map", "filter", "length", "trim", "slice", "join", "replace", "split",
  "some", "every", "forEach", "reduce", "find", "includes", "toFixed",
  "toLocaleString", "sort", "flatMap", "concat", "indexOf", "push",
  // Claves de las listas de opciones que las pantallas arman.
  "k", "t", "v", "c",
]);

// Quita comentarios y cadenas: un campo nombrado DENTRO del comentario que
// explica un defecto no es un uso real, y contarlo volvería la prueba inútil
// justo donde está la explicación. Es la misma lección que ya costó un informe
// con todas las líneas corridas.
function sinTextoMuerto(t) {
  return t
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
}

// Los campos que la pantalla lee, por las variables con que recorre sus listas.
//
// `recorre` se declara por pantalla y NO se adivina con una expresión genérica:
// `f.activity` o `cab.location` son el FORMULARIO —lo que la pantalla manda— y
// medirlos junto con lo que lee confundiría las dos direcciones.
//
// Y NUNCA se pasa `e`: en todo este repositorio `e` es el evento del navegador,
// así que incluirlo hace aparecer `target` como «campo que el servidor no
// devuelve». Lo correcto es nombrar la fila de otra forma en la pantalla, y hay
// una comprobación de eso más abajo.
function camposQueLee(archivo, recorre) {
  if (recorre.includes("e")) {
    throw new Error(
      "campos-de-pantalla: `e` no sirve como variable de recorrido, porque es " +
      "el evento del navegador. Renombre la fila en la pantalla (ent, ex, fila).");
  }
  const fuente = sinTextoMuerto(fs.readFileSync(archivo, "utf8"));
  const leidos = new Set();
  const re = new RegExp(`\\b(?:${recorre.join("|")})\\.([a-z_][a-z0-9_]*)`, "g");
  for (const m of fuente.matchAll(re)) leidos.add(m[1]);
  return leidos;
}

// Los campos anidados que la pantalla lee de un objeto: `progress.avance_pct`,
// `score.total`. La extracción de arriba no los ve, y son los que más importan
// —el avance de un plan y la calificación de una autoevaluación son cifras que
// se reportan—.
function camposAnidados(archivo, objeto) {
  const fuente = sinTextoMuerto(fs.readFileSync(archivo, "utf8"));
  const leidos = new Set();
  for (const m of fuente.matchAll(
    new RegExp(`\\b${objeto}\\.([a-z_][a-z0-9_]*)`, "g"))) leidos.add(m[1]);
  return leidos;
}

// Un anotador de claves: se le pasan filas de respuesta y acumula sus nombres.
function anotador() {
  const vistas = new Set();
  const anotar = (fila) => {
    if (!fila || typeof fila !== "object") return;
    for (const k of Object.keys(fila)) vistas.add(k);
  };
  return { anotar, vistas };
}

// Los campos que la pantalla lee y ninguna respuesta trae.
function faltantes(leidos, devueltos, propios = []) {
  const excusados = new Set([...COMUNES, ...propios]);
  return [...leidos].filter(c => !devueltos.has(c) && !excusados.has(c)).sort();
}

// El mensaje, en un solo sitio para que las tres pantallas digan lo mismo.
function mensaje(modulo, faltan, archivoDeExcusas) {
  return `la pantalla de ${modulo} lee ${faltan.length} campo(s) que NINGUNA ` +
    `respuesta devuelve. No falla: muestra un guion o una columna en blanco, y ` +
    `quien la mira concluye que el dato no existe.\n\n` +
    `Campos: ${faltan.join(", ")}\n\n` +
    `Si el campo es legítimo y viene por otra vía, agréguelo a PROPIOS en ` +
    `${archivoDeExcusas} con su motivo. Si es un nombre escrito de memoria, ` +
    `léalo del servidor.`;
}

module.exports = { camposQueLee, camposAnidados, anotador, faltantes, mensaje,
                   COMUNES, sinTextoMuerto };
