"use strict";
// GOS-230 · Ningún manejador asíncrono sin red.
//
// DE DÓNDE SALE ESTA DETECTORA
//
// GOS-229 encontró que los tres documentos comerciales no se podían emitir, y
// lo que mantuvo ese defecto invisible no fue ninguno de sus dos errores de
// datos: fue que el manejador era `async` y **no tenía envoltura de error**.
//
// LO QUE PASA SIN RED, MEDIDO Y NO SUPUESTO
//
// En Express, un throw dentro de un manejador `async` no llega a `next`, así
// que el manejador final de `server.js` nunca lo ve. Y `server.js` tiene
// instalado `process.on("unhandledRejection")` que solo registra en el log, así
// que el proceso NO se cae: **la petición se queda esperando para siempre**.
//
// Esa combinación es la peor posible para encontrar un defecto:
//
//   · el cliente gira y no recibe ni el dato ni un error;
//   · el servidor sigue en pie, así que nada se reinicia ni alerta;
//   · queda una línea en el log que nadie está mirando.
//
// La red del proceso convierte una caída en un silencio. Es bienintencionada
// —no tumbar el servidor por una petición— pero significa que la red tiene que
// ser POR PETICIÓN, no por proceso: `guard` responde 500 y deja el rastro, y el
// resto del sistema sigue trabajando.
//
// LO QUE ESTA PRUEBA EXIGE
//
// Todo manejador `async` de una ruta está envuelto en `guard(...)`, o su cuerpo
// ABRE con un `try` que lo cubre entero. Las dos formas sirven; lo que no sirve
// es ninguna.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const RUTAS = path.join(RAIZ, "routes");

// Encuentra la llave que cierra el bloque que abre en `desde`.
function cierreDe(src, desde) {
  let prof = 0;
  for (let k = desde; k < src.length; k++) {
    if (src[k] === "{") prof++;
    else if (src[k] === "}") { prof--; if (prof === 0) return k; }
  }
  return -1;
}

function manejadoresAsincronos() {
  const todos = [];
  for (const f of fs.readdirSync(RUTAS).filter(x => x.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(RUTAS, f), "utf8");
    const re = /router\.(get|post|patch|put|delete)\(\s*("[^"]+"|`[^`]+`)([^\n]*?)async\s*\(req/g;
    let m;
    while ((m = re.exec(src))) {
      const i = src.indexOf("{", re.lastIndex);
      const fin = cierreDe(src, i);
      const cuerpo = fin > i ? src.slice(i + 1, fin) : "";
      todos.push({
        archivo: f,
        ruta: `${m[1].toUpperCase()} ${m[2].replace(/["`]/g, "")}`,
        conGuard: /guard\(/.test(m[0]),
        // El `try` tiene que ser la PRIMERA sentencia: uno que empieza después
        // de diez líneas de validación deja esas diez líneas sin red.
        abreConTry: /^\s*try\s*\{/.test(cuerpo),
      });
    }
  }
  return todos;
}

test("la extracción encuentra manejadores asíncronos de verdad", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo dos de esos. Antes de creerle el cero de abajo, hay que
  // ver que esto encuentre algo.
  const todos = manejadoresAsincronos();
  assert.ok(todos.length >= 10,
    `la extracción encontró ${todos.length} manejadores asíncronos. Eran 14 ` +
    `cuando esto se escribió: si el número se derrumbó, o el sistema cambió de ` +
    `forma o este barrido dejó de reconocerla, y en los dos casos hay que ` +
    `mirar antes de confiar en el cero de la prueba siguiente.`);
  assert.ok(todos.some(h => h.conGuard),
    "ninguno aparece envuelto en `guard`: el barrido dejó de reconocer la " +
    "envoltura y entonces mediría al revés");
});

test("ningún manejador asíncrono se queda sin red", () => {
  const sinRed = manejadoresAsincronos()
    .filter(h => !h.conGuard && !h.abreConTry)
    .map(h => `  ${h.archivo}  ${h.ruta}`);

  assert.deepEqual(sinRed, [],
    "Estos manejadores son asíncronos y no tienen envoltura de error:\n" +
    sinRed.join("\n") +
    "\n\nSin red, un throw adentro NO produce un 500: no llega a `next`, el " +
    "manejador final de server.js no lo ve, y como server.js registra los " +
    "rechazos sin caerse, la petición SE QUEDA ESPERANDO PARA SIEMPRE. El " +
    "cliente gira, nada se reinicia y solo queda una línea en un log que nadie " +
    "mira. Así sobrevivió el defecto que impedía emitir los tres documentos " +
    "comerciales (GOS-229).\n\nEnvuélvalo en `guard(...)` —de `routes/_helpers`— " +
    "o abra el cuerpo con un `try` que lo cubra entero.");
});

test("la red del proceso no reemplaza la red por petición", () => {
  // Esto fija por qué la detectora existe aunque `server.js` ya atienda los
  // rechazos: ese manejador SOLO REGISTRA. Si algún día empezara a responder
  // —cosa que no puede, porque no tiene la petición— esta prueba habría que
  // revisarla; mientras diga solo `console.error`, la red por petición hace
  // falta.
  const srv = fs.readFileSync(path.join(RAIZ, "server.js"), "utf8");
  const i = srv.indexOf('process.on("unhandledRejection"');
  assert.ok(i > 0,
    "server.js ya no atiende los rechazos no manejados: entonces el proceso " +
    "SE CAE con cada uno, y esta detectora pasa de evitar un silencio a evitar " +
    "una caída. Siga exigiendo la red, y actualice el motivo escrito acá.");
  const bloque = srv.slice(i, srv.indexOf("});", i));
  assert.ok(/console\.error/.test(bloque) && !/res\./.test(bloque),
    "el manejador de rechazos de server.js dejó de ser solo un registro: " +
    "revise si todavía hace falta la red por petición, y por qué");
});
