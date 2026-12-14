"use strict";
// GOS-73 · Detector de CLASE: ninguna prueba escribe en la base de desarrollo.
//
// EL DEFECTO, QUE ESTABA VIVO Y PUSO EN ROJO UNA PRUEBA AJENA
//
// La suite se puso en rojo en `tests/anio-de-la-serie.test.js`, una prueba que
// yo no había tocado:
//
//   UNIQUE constraint failed: visual_evidence.evidence_number
//
// La causa no estaba ahí. `tests/visual-evidence.test.js` no fijaba
// `DB_PATH`, así que `require("../db/database")` abría la base del DISCO —la
// de desarrollo, compartida y persistente— y sembraba evidencias en ella.
// Cuando lo encontré había 216 filas `EVD-%` acumuladas de corridas pasadas.
//
// `anio-de-la-serie` tampoco lo fijaba, sembraba `EVD-<año>-0007` en esa misma
// base, y chocaba contra lo que la otra había dejado.
//
// POR QUÉ ESTO ES PEOR QUE UNA PRUEBA EN ROJO
//
// Una prueba que pasa o falla según lo que dejaron las corridas anteriores no
// es una prueba: es un sorteo. En un clon limpio pasa, así que el defecto
// aparece solo en la máquina de quien lleva días trabajando —y aparece
// señalando al archivo equivocado, que es lo que más tiempo cuesta—.
//
// Y tiene un segundo filo: una prueba que escribe en la base de desarrollo
// puede BORRAR datos de verdad. `anio-de-la-serie` termina con un
// `DELETE FROM visual_evidence WHERE evidence_number LIKE 'EVD-%'`.
//
// LA REGLA
//
// Un archivo de prueba que cargue la base —directo o a través de `server`, un
// servicio o una ruta— tiene que fijar `DB_PATH` ANTES del primer `require`.
// Los detectores estáticos puros no la cargan y no les hace falta.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PRUEBAS = __dirname;

// Lo que hace que un archivo CARGUE la base: `db/database` directo, el
// servidor entero, o cualquier ruta o servicio (que la requieren en cascada).
// `services/money` y compañía son puros: no abren la base. Se nombran uno por
// uno en lugar de adivinar, porque adivinar es lo que haría que este detector
// perdonara al archivo número doce.
const PUROS = new Set(["../services/money"]);

// La regla «este require carga la base» se escribe UNA vez. Estaba escrita
// tres —una constante, y dos copias dentro de sendas funciones— y es
// exactamente el defecto que esta suite persigue en el código de producción.
const abreLaBase = ruta =>
  !PUROS.has(ruta) &&
  (ruta === "../db/database" || ruta === "../server" ||
   ruta.startsWith("../routes/") || ruta.startsWith("../services/"));

// Lo que de verdad ejecuta el archivo: sin comentarios y sin el cuerpo de las
// plantillas.
//
// Las dos exclusiones salieron de defectos. Los comentarios porque este
// repositorio ya pagó seis veces la trampa del `require` comentado. Las
// plantillas porque ESTE archivo se acusó a sí mismo en su primera corrida: sus
// ejemplos llevan un `require` de la base dentro de comillas invertidas.
//
// Excluirme por nombre habría sido lo cómodo y lo peor: un detector con una
// excepción para sí mismo deja de comprobarse.
function codigoDe(fuente) {
  return fuente
    .replace(/`[\s\S]*?`/g, "``")
    .split("\n").filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
}

const requiresDe = codigo =>
  [...codigo.matchAll(/require\(\s*["'](\.\.\/[^"']+)["']/g)];

function cargaLaBase(fuente) {
  return requiresDe(codigoDe(fuente)).some(m => abreLaBase(m[1]));
}

function fijaLaBase(fuente) {
  // Las DOS posiciones se miden sobre el MISMO texto recortado: medirlas sobre
  // textos distintos daría un orden inventado.
  const codigo = codigoDe(fuente);
  const carga = requiresDe(codigo).find(m => abreLaBase(m[1]));
  const posDbPath = codigo.search(/process\.env\.DB_PATH\s*=/);
  if (posDbPath === -1) return false;
  if (!carga) return true;

  // No vale exigirla antes del primer require a secas: casi todos los archivos
  // piden `node:test`, `express` y `jsonwebtoken` antes, y la primera versión
  // de esto los acusó —130 archivos sanos—. Lo que importa es que `DB_PATH`
  // esté puesta cuando `db/database` se cargue. Después no sirve de nada: ya
  // leyó la variable y ya eligió el archivo del disco.
  return posDbPath < carga.index;
}

// ─── El detector se comprueba contra los dos defectos reales ────────────────

test("el detector reconoce el archivo que causó el rojo", () => {
  const comoEstaba = `"use strict";
const { test } = require("node:test");
const db = require("../db/database");
`;
  assert.equal(cargaLaBase(comoEstaba), true);
  assert.equal(fijaLaBase(comoEstaba), false);
});

test("el detector reconoce el archivo corregido", () => {
  const corregido = `"use strict";
process.env.DB_PATH = ":memory:";
const { test } = require("node:test");
const db = require("../db/database");
`;
  assert.equal(fijaLaBase(corregido), true);
});

test("fijar la base DESPUÉS del require no cuenta", () => {
  // Es el error que parece correcto: la variable está, pero `db/database` ya
  // se cargó y ya eligió el archivo del disco.
  const tarde = `"use strict";
const db = require("../db/database");
process.env.DB_PATH = ":memory:";
`;
  assert.equal(fijaLaBase(tarde), false);
});

test("los requires que NO cargan la base pueden ir antes de la variable", () => {
  // Es la forma real de casi toda la suite, y la primera versión de este
  // detector la acusaba: señaló a 130 archivos sanos por pedir `node:test`
  // antes de poner la variable. Lo que importa es el orden contra la carga de
  // la base, no contra cualquier require.
  const normal = `"use strict";
const { test } = require("node:test");
const express = require("express");
process.env.DB_PATH = process.env.DB_PATH || ":memory:";
const db = require("../db/database");
`;
  assert.equal(cargaLaBase(normal), true);
  assert.equal(fijaLaBase(normal), true);
});

test("un detector estático puro no necesita fijar la base", () => {
  const puro = `"use strict";
const fs = require("node:fs");
const M = require("../services/money");
`;
  assert.equal(cargaLaBase(puro), false);
});

test("un require en un comentario no cuenta como carga", () => {
  // La trampa del comentario, que este repositorio ya pagó seis veces.
  const conComentario = `"use strict";
// const db = require("../db/database");
const fs = require("node:fs");
`;
  assert.equal(cargaLaBase(conComentario), false);
});

// ─── Y contra el sistema entero ─────────────────────────────────────────────

test("ninguna prueba que cargue la base escribe en la de desarrollo", () => {
  const malas = [];
  for (const f of fs.readdirSync(PRUEBAS).filter(x => x.endsWith(".test.js"))) {
    const fuente = fs.readFileSync(path.join(PRUEBAS, f), "utf8");
    if (!cargaLaBase(fuente)) continue;
    if (fijaLaBase(fuente)) continue;
    malas.push(f);
  }

  assert.deepEqual(malas, [],
    "Estos archivos cargan la base de datos sin fijar DB_PATH antes del primer " +
    "require, así que escriben en la base de DESARROLLO: compartida, " +
    "persistente, y la misma que lee el resto de la suite.\n\n" +
    "Las filas que siembren se quedan ahí y ponen en rojo a pruebas ajenas en " +
    "la corrida siguiente, señalando al archivo equivocado. Y un DELETE de " +
    "limpieza puede borrar datos de verdad.\n\n" +
    "Agregue `process.env.DB_PATH = \":memory:\";` como primera línea " +
    "ejecutable, antes de todo require.\n\nArchivos:\n  " + malas.join("\n  "));
});
