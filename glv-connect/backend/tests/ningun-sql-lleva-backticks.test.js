"use strict";
// ─── GOS-494 · TODO MÓDULO DE ESQUEMA COMPILA ───────────────────────────────
//
// POR QUÉ EXISTE ESTA DETECTORA
//
// Cometí el mismo error TRES VECES EN UN DÍA: escribir un comentario dentro de
// una consulta SQL citando un nombre entre backticks —`created_at`,
// `agro_costings`, `habilitanteDe`— sin acordarme de que la consulta entera ya
// vive dentro de un literal de plantilla, delimitado por el MISMO carácter. El
// backtick del comentario cierra la cadena y el archivo deja de compilar.
//
// Una de las tres fue peor que las otras: lancé una corrida de cuarenta minutos
// sobre un archivo que no compilaba y salieron 434 fallas que eran una sola.
//
// Lo documenté después de la primera y volví a cometerlo dos veces más.
// DOCUMENTAR UN ERROR NO EVITA REPETIRLO; lo evita la prueba que lo atrapa.
//
// POR QUÉ SE COMPRUEBA QUE CARGUE Y NO SE BUSCAN BACKTICKS
//
// Mi primera versión buscaba backticks dentro de cada `db.exec`, y marcó
// `tenancyFase5.js` —que concatena dos literales, `db.exec(\u0060…\u0060 + \u0060…\u0060)`—.
// Eso es válido y mi patrón no lo distinguía: un FALSO POSITIVO sobre código
// correcto, que es como una detectora pierde la confianza de quien la lee.
//
// Comprobar que el módulo CARGUE es más simple y más amplio: un backtick mal
// puesto es un error de sintaxis, y esto lo atrapa sin interpretar nada —
// además de cualquier otro error de sintaxis que alguien deje en un esquema.
//
// Cargar un módulo de esquema es seguro: exporta una función y no toca la base
// hasta que alguien la llama con un `db`.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ESQUEMAS = path.join(__dirname, "..", "db", "schema");

test("todo módulo de esquema compila y exporta una función", () => {
  const archivos = fs.readdirSync(ESQUEMAS).filter(n => n.endsWith(".js"));

  // CONTROL POSITIVO: si el directorio estuviera vacío o mal resuelto, el
  // bucle de abajo no correría y la prueba pasaría sin mirar nada. Es el error
  // que esta sesión cometió cuatro veces: afirmar contra un camino que no
  // corre.
  assert.ok(archivos.length > 10,
    `solo se hallaron ${archivos.length} esquemas en ${ESQUEMAS}: el barrido ` +
    `no está mirando donde cree`);

  const rotos = [];
  for (const nombre of archivos) {
    try {
      const mod = require(path.join(ESQUEMAS, nombre));
      // Un esquema que no exporta función no lo va a llamar nadie: se crea la
      // tabla nunca y el defecto aparece cuando una consulta no la encuentra.
      const fn = typeof mod === "function" ? mod
               : Object.values(mod || {}).find(v => typeof v === "function");
      if (!fn) rotos.push(`${nombre}: carga pero no exporta ninguna función`);
    } catch (e) {
      rotos.push(`${nombre}: ${String(e.message).split("\n")[0]}`);
    }
  }

  assert.deepEqual(rotos, [],
    "Estos módulos de esquema no compilan o no exportan nada:\n  " +
    rotos.join("\n  ") +
    "\n\nLa causa más frecuente, y la de las tres veces que me pasó: un " +
    "backtick dentro del SQL. El literal de plantilla se delimita con el mismo " +
    "carácter, así que citar un nombre entre backticks DENTRO de la consulta " +
    "la cierra antes de tiempo. Fuera del `db.exec` puede llevarlos; dentro, no.");
});

test("y la detectora reconoce un esquema roto cuando lo hay", () => {
  // Sin esto, la de arriba pasaría con el `try` tragándose todo o con el
  // `require` resolviendo a otra cosa.
  const tmp = path.join(require("node:os").tmpdir(),
    `esquema-roto-${Date.now()}.js`);
  // Un backtick suelto dentro del SQL: exactamente el defecto de las tres veces.
  fs.writeFileSync(tmp,
    "module.exports = (db) => {\n  db.exec(`\n" +
    "    -- cita a `created_at` y cierra la cadena\n" +
    "    CREATE TABLE x (a TEXT);\n  `);\n};\n");
  let rompio = false;
  try { require(tmp); } catch { rompio = true; }
  fs.unlinkSync(tmp);
  assert.ok(rompio,
    "un archivo con un backtick dentro del SQL cargó sin quejarse: la " +
    "detectora no está midiendo lo que cree");
});
