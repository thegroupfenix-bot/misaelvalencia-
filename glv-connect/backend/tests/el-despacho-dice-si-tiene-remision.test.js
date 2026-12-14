"use strict";
// GOS-327 · El despacho no decía si tenía remisión, que es cuando se puede emitir.
//
// DE DÓNDE SALIÓ
//
// Cuarta de las diez lecturas sin pantalla: `GET /remissions/despacho/:id`.
// Contesta si ESE despacho tiene remisión, y además cuál está `viva`. Ninguna
// pantalla la llama.
//
// POR QUÉ IMPORTA, Y SE CONECTA CON GOS-312
//
// GOS-312 arregló el acta de recibo para que diga contra qué comparó el
// faltante: sin remisión, lo recibido se compara contra el PLAN, y un faltante
// medido contra un plan **no se le puede cobrar al transportador** — nadie probó
// que se le haya entregado esa cantidad.
//
// Eso arregló la lectura del faltante. Pero el momento en que todavía se puede
// EVITAR es antes, en el despacho: el propio aviso del servicio lo dice —«emita
// la remisión antes de que salga el camión»—. Y la pantalla del despacho no
// menciona la remisión en ninguna parte.
//
// O sea: el sistema avisa cuando ya no tiene arreglo, y se calla cuando todavía
// lo tiene.
//
// LO QUE LA PANTALLA TIENE QUE DISTINGUIR
//
// «Sin remisión» y «con una remisión anulada» no son lo mismo que «con remisión
// viva». La ruta devuelve las dos cosas —la lista y la viva— a propósito: un
// despacho cuya única remisión fue anulada **está sin respaldo**, y si la
// pantalla solo contara cuántas hay, diría que tiene una.
//
// LO QUE ESTA PRUEBA NO PIDE
//
// NO pide bloquear el despacho. Emitir la remisión puede depender de cosas que
// el sistema no sabe, y bloquear por eso detendría un camión cargado. Avisa.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-remision-despacho";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ModulePanels.jsx");
const RUTA = path.join(__dirname, "..", "routes", "remissions.js");
const SERVICIO = path.join(__dirname, "..", "services", "remissions.js");

// GOS-334 · El filtro compartido, que NO se come el código.
// La copia local usaba `replace(/\/\*…\*\//g, "")`, y en los archivos
// con una cadena que contiene «/*» eso borra miles de caracteres de
// código real. Esta prueba lee uno de esos archivos.
const { sinComentarios: quitar } = require("./helpers/fuente");
function sinComentarios(archivo) {
  return quitar(require("node:fs").readFileSync(archivo, "utf8"));
}

// El bloque del detalle del despacho, no el archivo entero: `ModulePanels.jsx`
// pasa de las dos mil líneas. En GOS-325 dos pruebas mías tomaron la
// coincidencia equivocada en un archivo así, dos veces seguidas.
function bloqueDelDespacho() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function CtDespacho");
  assert.ok(i > 0,
    "no se encontró el detalle del despacho: esta prueba no mide nada");
  const resto = todo.slice(i + 1);
  const j = resto.search(/\nfunction |\nexport /);
  return todo.slice(i, j > 0 ? i + 1 + j : undefined);
}

test("la ruta distingue la lista de la remisión VIVA", () => {
  // Es la distinción que hace útil la respuesta: un despacho cuya única remisión
  // fue anulada está sin respaldo, y contar cuántas hay diría que tiene una.
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /router\.get\("\/despacho\/:dispatchId"/,
    "desapareció la ruta que contesta por despacho");
  // CON FRONTERA DE PALABRA. Saboteé la ruta cambiando `viva:` por `_viva:` y
  // la prueba siguió verde: «_viva:» CONTIENE «viva:». Es la trampa de
  // subcadena, y se arregla exigiendo que la clave empiece donde dice.
  assert.match(ruta, /(^|[^_\w])viva:/m,
    "la ruta dejó de decir cuál remisión está viva, así que una anulada se " +
    "contaría como respaldo");

  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /vivaDeDespacho/,
    "el servicio dejó de resolver la remisión viva de un despacho");
});

test("el detalle del despacho PREGUNTA por su remisión", () => {
  const b = bloqueDelDespacho();
  assert.match(b, /remissions\/despacho/,
    "la pantalla del despacho no pregunta si tiene remisión: el sistema avisa " +
    "del problema en el acta, cuando ya no tiene arreglo, y se calla en el " +
    "despacho, que es cuando todavía lo tiene");
});

test("avisa cuando NO hay remisión viva, y dice qué hacer", () => {
  // El aviso tiene que nombrar la acción, no solo el estado: «sin remisión» no
  // le dice a nadie que todavía está a tiempo.
  // SE EXIGE EN LA CONDICIÓN DEL AVISO, no en cualquier parte: `.viva` también
  // se lee para el chip del encabezado, así que cambiar la condición de la
  // tarjeta a «cuántas hay» dejaba la prueba verde — y con esa condición, un
  // despacho cuya única remisión fue ANULADA no recibiría aviso.
  const b = bloqueDelDespacho();
  assert.match(b, /rem\.datos\s*&&\s*!rem\.datos\.viva\s*&&/,
    "el aviso no cuelga de que NO haya remisión viva: si cuelga de cuántas hay, " +
    "un despacho con su única remisión anulada no recibe aviso");
  assert.match(b, /antes de que salga|antes de despachar|todavía está a tiempo/i,
    "el aviso no dice que todavía se puede emitir: sin eso es un reproche, no " +
    "una advertencia");
});

test("distingue «anulada» de «nunca hubo»", () => {
  // Son dos situaciones distintas y mandan a hacer cosas distintas: una pide
  // emitir, la otra pide averiguar por qué se anuló antes de emitir otra.
  const b = bloqueDelDespacho();
  assert.match(b, /anulad/i,
    "la pantalla no distingue un despacho cuya remisión fue anulada de uno que " +
    "nunca tuvo: la primera pide averiguar por qué antes de emitir otra");
});

test("no bloquea el despacho", () => {
  // Emitir la remisión puede depender de cosas que el sistema no sabe, y
  // bloquear por eso detendría un camión cargado. Esto AVISA.
  //
  // Se comprueba que el botón de avanzar de etapa no dependa de la remisión: si
  // alguien lo ata, un camión se queda parado por un aviso.
  const b = bloqueDelDespacho();
  const transiciones = [...b.matchAll(/transition[\s\S]{0,400}?disabled=\{([^}]*)\}/g)]
    .map(m => m[1]);
  for (const t of transiciones) {
    assert.doesNotMatch(t, /remis|viva/i,
      `el avance de etapa quedó atado a la remisión: «${t}». Emitirla puede ` +
      `depender de cosas que el sistema no sabe, y bloquear detendría un camión ` +
      `cargado`);
  }
});
