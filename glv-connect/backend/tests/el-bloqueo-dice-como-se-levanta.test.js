"use strict";
// GOS-330 · El bloqueo nombraba la salida y la pantalla la tiraba.
//
// DE DÓNDE SALIÓ
//
// Tercer barrido, y el primero que hubo que ESTRECHAR antes de servir de nada.
//
// Empecé midiendo «escrituras cuya respuesta la pantalla tira»: **93**. Un número
// así no es un hallazgo — la mayoría de las escrituras tira su respuesta con toda
// razón, porque un borrado exitoso no devuelve nada que mostrar. Un barrido que
// marca noventa y tres sitios no dice dónde mirar; dice que el barrido está mal
// planteado.
//
// Lo estreché al cruce que importa: **escrituras que devuelven una CONSECUENCIA**
// —una deuda, algo que quedó pendiente, un aviso, algo afectado— y de ésas,
// cuáles no las lee nadie. Dieciséis escrituras, y tres claves sin leer.
//
// De las tres, dos son correctas por diseño: `aviso_magnitud` va a la bitácora de
// auditoría a propósito, y `bloqueado` es interno del middleware. La tercera es
// ésta.
//
// EL HALLAZGO
//
// Cuando una credencial vencida bloquea a alguien, el middleware contesta 403 con
// tres cosas: el código, la frase que explica el motivo, y **`como_se_levanta`**
// — la salida. Y su comentario dice por qué existe:
//
//   «Un bloqueo que no dice cómo se levanta se resuelve llamando al
//    administrador, y el administrador acaba desactivando el control.»
//
// Ninguna pantalla lee ese campo. Así que el bloqueo que el dueño pidió en su
// respuesta 18 llega sin la única parte que lo vuelve manejable, y el final
// previsto por ese comentario es que alguien apague el control.
//
// Y EL SEGUNDO, QUE ES EL MISMO DEFECTO DE SIEMPRE
//
// `api.js` tiene dos funciones que leen el error del servidor:
//
//   request()           `err.detail || err.error`   ← la frase primero
//   descargarArchivo()  `err.error || err.detail`   ← el CÓDIGO primero
//
// GOS-283 arregló el orden en la primera y la segunda no lo heredó. Es la regla
// escrita dos veces y arreglada una sola, otra vez — y acá se nota en que una
// descarga fallida muestra «CREDENCIAL_VENCIDA» en lugar de la frase.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const API = path.join(__dirname, "..", "..", "frontend", "src", "api.js");
const MIDDLEWARE = path.join(__dirname, "..", "middleware", "credencialVigente.js");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("el middleware sigue nombrando la salida del bloqueo", () => {
  const m = sinComentarios(MIDDLEWARE);
  assert.match(m, /como_se_levanta:/,
    "el bloqueo dejó de decir cómo se levanta. Un bloqueo sin salida se resuelve " +
    "llamando al administrador, y el administrador acaba desactivando el control");
  assert.match(m, /detail:\s*b\.detalle/,
    "el bloqueo dejó de explicar el motivo");
});

test("la salida del bloqueo LLEGA a la pantalla", () => {
  // LAS DOS PUNTAS, por separado. Mi primera versión pedía que el nombre
  // apareciera en algún lado del frontend, y con `api.js` sola ya se cumplía:
  // el campo se recogería y no se mostraría. Octava vez que mido el nombre en
  // vez del camino completo, y esta vez lo vi antes de sabotear.
  //
  // Punta 1 · `api.js` lo recoge del error del servidor.
  const api = sinComentarios(API);
  assert.match(api, /err\.como_se_levanta/,
    "`api.js` no recoge la salida del bloqueo, así que ninguna pantalla puede " +
    "mostrarla");

  // Punta 2 · el enganche compartido la PINTA. Va ahí y no en cada pantalla
  // porque lo usan decenas: repetirlo garantiza que alguna se quede sin él.
  const hook = sinComentarios(path.join(__dirname, "..", "..", "frontend", "src",
                                        "components", "ui", "Acciones.jsx"));
  assert.match(hook, /comoSeLevanta/,
    "el enganche compartido no recibe la salida del bloqueo");
  assert.match(hook, /\{\s*aviso\.salida\s*\}/,
    "el enganche recibe la salida y no la pinta: quien queda bloqueado ve el " +
    "motivo y no cómo salir, que es exactamente el caso que el comentario del " +
    "middleware predice que termina con el control apagado");
});

test("las dos funciones de api.js leen el error en el MISMO orden", () => {
  // `error` es una constante en mayúsculas —CREDENCIAL_VENCIDA— y `detail` es la
  // frase. Leer el código primero muestra la constante a quien no puede hacer
  // nada con ella.
  //
  // Se derivan del archivo, no se escriben acá: una lista a mano se desfasa el
  // día que alguien agregue una tercera función.
  const api = sinComentarios(API);
  const ordenes = [...api.matchAll(/err\.(error|detail)\s*\|\|\s*err\.(error|detail)/g)]
    .map(m => `${m[1]}→${m[2]}`);
  assert.ok(ordenes.length >= 2,
    `se esperaban al menos dos lecturas del error, salieron ${ordenes.length}`);
  const distintos = [...new Set(ordenes)];
  assert.equal(distintos.length, 1,
    `las funciones de api.js leen el error en ÓRDENES DISTINTOS: ` +
    `${distintos.join(" y ")}. La que empieza por «error» muestra una constante ` +
    `en mayúsculas donde debería ir la frase que explica qué hacer`);
  assert.equal(distintos[0], "detail→error",
    "el orden quedó al revés: la frase tiene que ir antes que el código");
});
