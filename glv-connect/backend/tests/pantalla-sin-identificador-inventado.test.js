"use strict";
// GOS-266 · Que un identificador inventado no llegue a una pantalla
//
// EL DEFECTO QUE ESTA PRUEBA CIERRA, Y ES MÍO DOS VECES
//
// `vite build` compila una pantalla que referencia una variable que no existe
// **sin decir una palabra**: el JSX es sintácticamente válido y el fallo
// aparece al RENDERIZAR, como una pantalla en blanco. Lo cometí dos veces en
// dos ciclos seguidos:
//
//   · GOS-265: `style={fila}` copiando la convención de otra pantalla, y
//     `fila` no estaba definido en ese archivo. Un estilo inexistente no
//     revienta en React, así que el bloque habría salido mal maquetado sin un
//     solo error.
//   · GOS-266: `aMenoresRef(...)`, una función que me inventé. Esa SÍ revienta
//     al renderizar: pantalla en blanco.
//
// El dueño pidió dos veces que no hubiera pantallas en blanco, y el build no
// las ve. Esta prueba es ese detector: una sola regla, `no-undef`.
//
// Y AL PONERLO APARECIERON DOS QUE NO ERAN MÍOS
//
//   · El bloque de NIT duplicado —la respuesta C5 del dueño— estaba pegado en
//     `ClientDetailModal` **sin el estado que necesita**: `yaExiste`,
//     `avisoNit`, `buscandoNit` y `buscarPorNit` se declaran en
//     `CreateClientModal`, no ahí. Ese modal no se podía pintar. Está sin
//     montar, así que hoy no se nota: era una trampa para quien lo conectara.
//     Y tampoco corresponde ahí, porque en el expediente de un cliente que ya
//     existe la búsqueda lo encontraría a él mismo.
//   · `SystemHealthMonitor` tenía dos «chequeos» con `require ? {} : {}` —las
//     dos ramas idénticas— y `require` no existe en un módulo de navegador:
//     la referencia lanzaba, el `try/catch` la atrapaba, y el monitor
//     devolvía para siempre un aviso cuyo texto era «require is not defined».
//     Dos avisos permanentes que mandan a buscar un defecto que no existe, en
//     el panel que existe para decir si el sistema está sano.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const FRONT = path.join(__dirname, "..", "..", "frontend");

// ESLint es dependencia de desarrollo del BACKEND (donde corre esta prueba en
// CI con `npm ci`), no del frontend: así un checkout limpio lo tiene sin un
// segundo `npm ci`. Se ejecuta con la configuración del frontend y su `cwd`.
function correrEslint() {
  const bin = path.join(__dirname, "..", "node_modules", "eslint", "bin", "eslint.js");
  return spawnSync(process.execPath,
    [bin, "--config", path.join(FRONT, "eslint.config.mjs"), "src", "-f", "json"],
    { cwd: FRONT, encoding: "utf8", timeout: 240000 });
}

function problemas(r) {
  // La salida JSON puede venir con avisos de npx delante, así que se busca el
  // arreglo. Si no se puede leer, se dice: una prueba que interpreta «no pude
  // leer la salida» como «no hay errores» es un sello de goma.
  const texto = String(r.stdout || "");
  const i = texto.indexOf("[");
  assert.ok(i >= 0,
    `no se pudo leer la salida de eslint.\nstdout:\n${texto}\nstderr:\n${r.stderr}`);
  const informe = JSON.parse(texto.slice(i));
  return informe.flatMap(f => (f.messages || [])
    .filter(m => m.severity === 2)
    .map(m => `${path.relative(FRONT, f.filePath)}:${m.line} ${m.message}`));
}

test("la configuración del detector existe y declara solo no-undef", () => {
  const cfg = path.join(FRONT, "eslint.config.mjs");
  assert.ok(fs.existsSync(cfg),
    "sin la configuración, eslint no corre y esta prueba no mide nada");
  const texto = fs.readFileSync(cfg, "utf8");
  assert.match(texto, /"no-undef":\s*"error"/,
    "la regla que atrapa la pantalla en blanco es `no-undef`");
});

test("ninguna pantalla referencia un identificador que no existe", () => {
  const r = correrEslint();
  const errores = problemas(r);
  assert.deepEqual(errores, [],
    `hay ${errores.length} referencia(s) a identificadores no declarados. Cada ` +
    `una es una pantalla que puede salir en blanco al renderizar, y el build ` +
    `no las ve:\n  ${errores.join("\n  ")}`);
});

test("el detector SÍ muerde: un identificador inventado se marca", () => {
  // Medir en la otra dirección. Un detector que nunca se probó contra el caso
  // que viene a buscar es una prueba de estar escrito, no de estar vigilando.
  const archivo = path.join(FRONT, "src", "components", "ui", "Kit.jsx");
  const original = fs.readFileSync(archivo, "utf8");
  try {
    fs.writeFileSync(archivo,
      original + "\nexport const GOS266_SONDA = () => identificadorQueNoExisteGos266;\n");
    const errores = problemas(correrEslint());
    assert.ok(errores.some(e => /identificadorQueNoExisteGos266/.test(e)),
      `el detector no vio el identificador inventado: ${JSON.stringify(errores)}`);
  } finally {
    fs.writeFileSync(archivo, original);
  }

  // Y queda como estaba: un detector que deja el repositorio sucio se
  // desactiva en una semana.
  assert.equal(fs.readFileSync(archivo, "utf8"), original);
});

test("los dos chequeos de salud que mentían ya no mienten", () => {
  // Sin las líneas de comentario. El comentario que explica por qué se quitó
  // cita el código quitado, y la primera versión de esta prueba se marcó a sí
  // misma. Es la TERCERA vez en la sesión que escribo un detector que lee
  // comentarios: obliga a borrar la explicación para que pase, y la
  // explicación es justamente lo que impide que el defecto vuelva.
  const mon = fs.readFileSync(
    path.join(FRONT, "src", "core", "system", "SystemHealthMonitor.js"), "utf8")
    .split("\n")
    .filter(l => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");
  assert.ok(!/require\s*\?/.test(mon),
    "volvió el `require ? {} : {}` que lanzaba y producía un aviso permanente " +
    "cuyo texto era un error de JavaScript");
  // Y dicen lo que son. Un chequeo que miente es peor que uno que falta,
  // porque el que falta no se cree.
  assert.match(mon, /PDF_GENERATION, status: HEALTH_STATUS\.UNKNOWN/);
  assert.match(mon, /ENTITY_REGISTRY, status: HEALTH_STATUS\.UNKNOWN/);
});
