// ─── GOS-374 · UN FLUJO QUE NO SE PUEDE LEER NO VIGILA NADA ──────────────────
//
// El defecto que cierra: `validate-pr.yml` --1.429 lineas, 9 trabajos, 78 pasos
// y 95 puntos de bloqueo-- tenia DOS nombres de paso con dos puntos sin comillas
// («V8 — Regression guard: existing SCO categories unmodified»). Eso rompe el
// YAML en la linea 854, GitHub no puede leer el archivo y NO ARRANCA NINGUN
// TRABAJO. Medido antes de tocarlo: 100 de 100 ejecuciones fallidas, ninguna
// verde jamas, desde el dia que se escribio.
//
// Lo grave no es el error de sintaxis: es que durante meses el repositorio
// parecio tener esas 95 guardas puestas. Un instrumento roto es peor que uno
// ausente, porque nadie va a buscar lo que cree que ya esta vigilado. Y yo
// mismo vengo reportando «cuatro verificaciones verdes» sin notar que la quinta
// estaba roja: le crei al tablero sin preguntarle cuantos flujos deberia haber.
//
// Esta prueba no comprueba el contenido de las guardas --eso lo hace cada
// guarda-- sino que TODOS los flujos se puedan leer. Es la condicion previa a
// que cualquiera de ellas signifique algo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

const DIR = ".github/workflows";

// Un analizador de YAML de verdad no esta disponible sin dependencias nuevas,
// asi que se comprueba el error CONCRETO que rompio el archivo: un valor de
// clave sin comillas que contiene «: ». No pretende ser un analizador completo,
// y lo dice: cubre la forma que ya nos costo cien ejecuciones.
const CLAVES = ["name", "if", "run"];

test("ningun flujo de GitHub tiene un valor sin comillas con dos puntos adentro", async () => {
  const archivos = (await readdir(DIR)).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
  assert.ok(archivos.length > 0, "no encontre flujos que revisar");

  const malos = [];
  for (const f of archivos) {
    const lineas = (await readFile(`${DIR}/${f}`, "utf8")).split("\n");
    lineas.forEach((l, i) => {
      for (const k of CLAVES) {
        // Solo valores en una sola linea: los bloques `run: |` son texto libre.
        const m = new RegExp(`^\\s*-?\\s*${k}:\\s+([^|>\\s].*)$`).exec(l);
        if (!m) continue;
        const v = m[1].trim();
        if (/^["']/.test(v)) continue;           // ya esta entrecomillado
        if (/\$\{\{/.test(v)) continue;          // expresion de GitHub, otra gramatica
        if (/:\s/.test(v)) malos.push(`${f}:${i + 1}  ${k}: ${v}`);
      }
    });
  }

  assert.deepEqual(malos, [],
    "estos valores rompen el YAML y dejan el flujo sin arrancar:\n  " + malos.join("\n  "));
});

test("y el flujo de validacion del PR sigue declarando sus trabajos", async () => {
  // El contrapeso. La prueba de arriba defiende que el archivo se LEA; esta
  // mide que lo que se lee siga siendo el flujo con guardas, para que nadie lo
  // deje sintacticamente perfecto y vacio.
  const t = await readFile(`${DIR}/validate-pr.yml`, "utf8");
  for (const j of ["critical-file-check", "formula-isolation-check",
                   "regression-protection", "v9-architecture-validation",
                   "branch-policy"]) {
    assert.match(t, new RegExp(`^  ${j}:`, "m"), `falta el trabajo ${j}`);
  }
});

test("la guarda de aceites busca el rotulo que el componente de verdad escribe", async () => {
  // Segundo defecto, y este no era de sintaxis: la guarda exigia el texto
  // «Export Oils», que NO EXISTE en GlvPDF.jsx. El componente rotula la seccion
  // «OILS EXPORT» / «EXPORTACIÓN ACEITES». O sea que ese paso tampoco habria
  // pasado el dia que se escribio, aunque el flujo hubiera arrancado.
  //
  // Se exigen los DOS idiomas: un encabezado que solo exista en ingles deja el
  // PDF en espaniol sin titulo de seccion, que es un defecto de verdad y no una
  // formalidad.
  const pdf = await readFile("glv-connect/frontend/src/components/GlvPDF.jsx", "utf8");
  for (const sym of ["OILS EXPORT", "EXPORTACIÓN ACEITES"]) {
    assert.ok(pdf.includes(sym), `GlvPDF.jsx ya no rotula «${sym}»: la guarda del flujo lo exige`);
  }
  // Se mira la LINEA DE LA GUARDA, no el archivo entero: mi primera version
  // buscaba el rotulo invertido en todo el texto y se marco a si misma, porque
  // el comentario que explica el arreglo lo nombra. Un comentario no es la
  // guarda --la misma leccion que GOS-180--, asi que la comprobacion tiene que
  // mirar la linea que se ejecuta.
  const flujo = await readFile(`${DIR}/validate-pr.yml`, "utf8");
  // Y se localiza POR SU CONTENIDO, no por ser el primer bucle del archivo: mi
  // segunda version tomo el primero de los dieciseis `for sym in` que hay y
  // reporto que la guarda de aceites no exigia el rotulo, cuando lo que estaba
  // mirando era otra guarda.
  const linea = flujo.split("\n").find((l) => /^\s*for sym in .*isOilsRow/.test(l));
  assert.ok(linea, "no encontre la linea de simbolos de la guarda de aceites");
  assert.ok(linea.includes("OILS EXPORT"),
    `la guarda no exige el rotulo real: ${linea.trim()}`);
  assert.ok(!/Export Oils/.test(linea),
    "la guarda volvio al rotulo invertido, que nunca existio en el componente");
});
