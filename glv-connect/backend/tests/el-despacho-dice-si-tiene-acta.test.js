"use strict";
// GOS-329 · El despacho mostraba la mitad de su propio cierre.
//
// LA PAREJA DE GOS-327
//
// GOS-327 puso en el despacho si tiene REMISIÓN, que es lo que importa ANTES de
// que salga el camión: sin ella, el faltante se mide contra el plan y no se le
// puede cobrar al transportador.
//
// Falta la otra mitad: si tiene ACTA DE RECIBO, que es lo que importa DESPUÉS de
// que llegó. Sexta y última de las diez lecturas sin pantalla:
// `GET /receptions/despacho/:id`.
//
// Y la ruta devuelve más que «sí o no»: trae el acta CON SU DIFERENCIA ya
// calculada —cuánto faltó y contra qué se comparó—, así que el despacho puede
// mostrar su cierre completo sin que la pantalla calcule nada.
//
// EL AVISO SOLO CORRESPONDE DESPUÉS DE QUE LLEGÓ, Y ESO SALE DEL SERVIDOR
//
// El servicio considera «pendiente de acta» a un despacho que **no está anulado**
// y que **fue entregado o llegó**, y que no tiene acta. Un despacho que todavía
// va en camino no debe recibir ningún reproche: un aviso por algo que todavía no
// corresponde hacer es ruido, y el ruido se aprende a ignorar.
//
// Esa condición NO se copia a la pantalla: se lee del mismo dato que el servidor
// usa —las marcas de entrega y llegada del despacho—, en un solo sitio.
//
// LO QUE ESTA PRUEBA NO PIDE
//
// No pide bloquear nada. Un acta se levanta con el camión descargado delante; el
// sistema no puede obligar a que exista, solo puede dejar de callárselo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-acta-despacho";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ModulePanels.jsx");
const RUTA = path.join(__dirname, "..", "routes", "receptions.js");
const SERVICIO = path.join(__dirname, "..", "services", "receptions.js");

// GOS-334 · El filtro compartido, que NO se come el código.
// La copia local usaba `replace(/\/\*…\*\//g, "")`, y en los archivos
// con una cadena que contiene «/*» eso borra miles de caracteres de
// código real. Esta prueba lee uno de esos archivos.
const { sinComentarios: quitar } = require("./helpers/fuente");
function sinComentarios(archivo) {
  return quitar(require("node:fs").readFileSync(archivo, "utf8"));
}

// El bloque del detalle del despacho. `ModulePanels.jsx` pasa de las dos mil
// líneas y en GOS-325 dos pruebas mías tomaron la coincidencia equivocada en un
// archivo así, dos veces seguidas.
function bloqueDelDespacho() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function CtDespacho");
  assert.ok(i > 0, "no se encontró el detalle del despacho: esta prueba no mide nada");
  const resto = todo.slice(i + 1);
  const j = resto.search(/\nfunction |\nexport /);
  return todo.slice(i, j > 0 ? i + 1 + j : undefined);
}

test("la ruta contesta sin fingir que la falta de acta es un error", () => {
  // 200 con `encontrado: false` y no 404: que un despacho no tenga acta todavía
  // es una respuesta legítima a la pregunta, no un fallo. Con 404 la pantalla
  // mostraría un error donde lo que hay es trabajo por hacer.
  const ruta = sinComentarios(RUTA);
  assert.match(ruta, /router\.get\("\/despacho\/:dispatchId"/,
    "desapareció la ruta que contesta por despacho");
  assert.match(ruta, /encontrado:\s*!!/,
    "la ruta dejó de distinguir «no hay acta» de un fallo");
});

test("el servidor decide cuándo corresponde el acta, y la pantalla no lo recopia", () => {
  // La condición vive en el servicio: no anulado, y entregado o llegado. Dos
  // copias de esa regla se desincronizan.
  const servicio = sinComentarios(SERVICIO);
  assert.match(servicio, /delivered_at IS NOT NULL OR d\.arrived_at IS NOT NULL/,
    "el servicio cambió cuándo considera que falta el acta: esta prueba mediría " +
    "otra cosa");
});

test("el detalle del despacho PREGUNTA por su acta", () => {
  const b = bloqueDelDespacho();
  assert.match(b, /receptions\/despacho/,
    "el despacho no pregunta si tiene acta: muestra si tiene remisión —lo de " +
    "antes— y se calla sobre lo de después, así que enseña la mitad de su " +
    "propio cierre");
});

test("no reclama el acta antes de que el camión llegue", () => {
  // Un aviso por algo que todavía no corresponde hacer es ruido, y el ruido se
  // aprende a ignorar — y entonces se pierde también para cuando sí corresponde.
  // SE EXIGE LA CONDICIÓN DEL AVISO, no que los nombres aparezcan.
  //
  // `delivered_at` y `arrived_at` ya se usaban en este bloque para otras cosas,
  // así que esta prueba PASABA ANTES de que yo escribiera una sola línea del
  // aviso. Una prueba que pasa antes del arreglo no está midiendo el arreglo —
  // lo aprendí en GOS-314 y lo volví a cometer acá, y esta vez lo vi al correr
  // la prueba por primera vez en vez de al sabotear.
  const b = bloqueDelDespacho();
  assert.match(b, /act\.datos\s*&&\s*\(x\.delivered_at \|\| x\.arrived_at\)/,
    "el aviso del acta no cuelga de que el despacho ya haya llegado: " +
    "reclamaría un acta a un camión que va en camino, y un aviso que no " +
    "corresponde se aprende a ignorar");
  // LA TARJETA QUE RECLAMA, por separado. Un conteo de «cuántos bloques están
  // condicionados» no sirve: quité la guarda de esa tarjeta y el conteo seguía
  // dando dos, porque el chip y la tarjeta informativa la conservaban. Contar no
  // es comprobar.
  assert.match(b, /\{act\.datos && \(x\.delivered_at \|\| x\.arrived_at\) && !act\.datos\.encontrado/,
    "la tarjeta que RECLAMA el acta no mira si el camión llegó: le reprocharía " +
    "a un despacho en camino un acta que todavía no se puede levantar");
});

test("cuando hay acta, muestra lo que encontró", () => {
  // La ruta trae la diferencia ya calculada. Mostrar solo «tiene acta» tiraría
  // justo el dato por el que el acta existe.
  const b = bloqueDelDespacho();
  assert.match(b, /\.acta\b/, "la pantalla no lee el acta devuelta");
  // SE EXIGE LA CIFRA PINTADA. Mi primera versión aceptaba que apareciera
  // «hay_diferencia», que se usa para elegir el color de la tarjeta: borré el
  // texto que dice cuánto faltó y la prueba siguió verde.
  assert.match(b, /act\.datos\.acta\.diferencia_unidades/,
    "la pantalla no pinta la diferencia en unidades");
  assert.match(b, /act\.datos\.acta\.diferencia_kg/,
    "la pantalla no pinta la diferencia en kilos");
  assert.match(b, /Faltan|Sobran/,
    "la pantalla muestra un número sin decir si falta o sobra, que son cosas " +
    "opuestas");
  // Y contra qué se comparó, que es lo que decide si se puede reclamar — GOS-312.
  assert.match(b, /comparado_contra/,
    "la pantalla no dice contra qué se comparó el faltante: sin remisión se " +
    "compara contra el plan, y eso no se le puede cobrar a nadie");
});

test("no bloquea nada", () => {
  // Un acta se levanta con el camión descargado delante. El sistema no puede
  // obligar a que exista; solo puede dejar de callárselo.
  // EL ANCLA REAL. El avance de etapa no es un botón con `disabled`: es el
  // componente `AccionesDeEstado`, que recibe el estado y las transiciones. Mi
  // sabotaje contra un `disabled` inexistente NO SE APLICÓ, y el verde que vi
  // después no medía nada — eso no es «pasó», es «no se probó».
  const b = bloqueDelDespacho();
  const i = b.indexOf("<AccionesDeEstado");
  assert.ok(i > 0,
    "no se encontró el avance de etapa: esta prueba no mide nada");
  const avance = b.slice(i, b.indexOf("/>", i) + 2);
  assert.doesNotMatch(avance, /acta|act\.datos/i,
    `el avance de etapa quedó atado al acta: «${avance.slice(0, 120)}». Un acta ` +
    `se levanta con el camión descargado delante, y bloquear por eso trabaría el ` +
    `despacho`);
});
