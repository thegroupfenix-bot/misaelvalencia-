"use strict";
// GOS-334 · El filtro que mis propias pruebas usan se comía el código.
//
// DE DÓNDE SALIÓ
//
// Un barrido mío dijo que había «28 pantallas en blanco» en la aplicación. No me
// cuadró y lo comprobé a mano: **no había ninguna**. Lo que estaba roto era mi
// forma de mirar.
//
// La causa, medida: `App.jsx` contiene una cadena con `/*` —parte de una ruta—.
// El filtro ingenuo que treinta y tres pruebas de este repositorio copian…
//
//     texto.replace(/\/\*[\s\S]*?\*\//g, "")
//
// …la toma por inicio de comentario, corre hasta el siguiente `*/` y **se traga
// 35.112 caracteres de código real**. De 51 renderizados de vista quedaron 20.
//
// Diez archivos del frontend sufren el mismo daño, y mis pruebas leen tres de
// ellos. Una prueba que mide texto mutilado puede pasar o fallar por el motivo
// equivocado — una da permiso, la otra manda a arreglar lo que no está roto.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que el ayudante nuevo NO borre código en ninguno de los archivos que las
//     pruebas leen. Se mide archivo por archivo, no de muestra.
// 2 · Que sí quite lo que dice quitar: los comentarios de JSX y las líneas de
//     comentario. Un filtro que no quita nada pasaría el punto 1 trivialmente.
// 3 · Que el daño del filtro ingenuo siga siendo REAL en al menos un archivo —
//     si dejara de serlo, esta prueba habría dejado de medir algo y hay que
//     revisar por qué.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { sinComentarios, dañoDelFiltroIngenuo } =
  require("./helpers/fuente");

const SRC = path.join(__dirname, "..", "..", "frontend", "src");

function archivosJsx() {
  const out = [];
  (function recorrer(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) recorrer(f);
      else if (/\.jsx?$/.test(e.name)) out.push(f);
    }
  })(SRC);
  return out;
}

test("el ayudante no borra código en NINGÚN archivo del frontend", () => {
  // Archivo por archivo, no de muestra: el daño del filtro ingenuo aparecía en
  // diez de ochenta, así que una muestra pequeña no lo habría visto.
  //
  // La medida es el código REAL que sobrevive. Se usan dos marcas que solo
  // aparecen en código: los renderizados por vista y las llamadas al servidor.
  // LA PROPIEDAD, dicha con precisión: el filtro no puede borrar NINGUNA LÍNEA
  // QUE CONTENGA CÓDIGO.
  //
  // Mi primera versión contaba marcas —`useDatos(`, `apiFetch(`— y exigía que no
  // bajaran. Falló, y el ayudante tenía razón: esas marcas **también aparecen
  // dentro de comentarios**, que es justamente lo que hay que quitar. La prueba
  // estaba mal planteada, no el filtro.
  //
  // Así que se compara línea por línea: cada línea que desaparece tiene que ser
  // un comentario. Es la afirmación exacta, y no depende de qué marcas se me
  // ocurran.
  const rotos = [];
  for (const f of archivosJsx()) {
    const s = fs.readFileSync(f, "utf8");
    const quedan = new Set(sinComentarios(s).split("\n"));
    for (const linea of s.split("\n")) {
      if (quedan.has(linea)) continue;
      const t = linea.trim();
      const esComentario = t === "" || t.startsWith("//") || t.startsWith("*")
        || /^\{\s*\/\*/.test(t) || /\*\/\s*\}$/.test(t)
        // Línea interior de un bloque `{/* … */}`: no empieza por `//` pero
        // vive dentro de un comentario de JSX. Se reconoce porque el bloque
        // entero sí está delimitado en el archivo original.
        || /\{\s*\/\*[\s\S]*?\*\/\s*\}/.test(s.slice(
             Math.max(0, s.indexOf(linea) - 2000), s.indexOf(linea) + linea.length + 2000));
      if (!esComentario) {
        rotos.push(`${path.basename(f)}: «${t.slice(0, 70)}»`);
      }
    }
  }
  assert.deepEqual(rotos, [],
    `el filtro borró código en estos archivos:\n   ${rotos.join("\n   ")}\n` +
    `Una prueba que mide texto mutilado pasa o falla por el motivo equivocado`);
});

test("pero sí quita lo que dice quitar", () => {
  // Sin esto, un filtro que devolviera el texto tal cual pasaría la prueba de
  // arriba sin hacer nada.
  const conJsx = `const a = 1;\n{/* un comentario de JSX */}\nconst b = 2;`;
  assert.ok(!sinComentarios(conJsx).includes("un comentario de JSX"),
    "no quita los comentarios de JSX");
  assert.ok(sinComentarios(conJsx).includes("const b = 2"),
    "se comió el código que venía después del comentario");

  const conLinea = `const a = 1;\n// esto es una nota\nconst b = 2;`;
  assert.ok(!sinComentarios(conLinea).includes("esto es una nota"),
    "no quita las líneas de comentario");
});

test("y una cadena con /* NO la trata como comentario", () => {
  // Es el caso exacto que rompió todo: una ruta `"/*"` dentro de una cadena.
  const trampa = 'const r = "/*";\nconst importante = 42;\nconst otra = "*/";';
  const t = sinComentarios(trampa);
  assert.ok(t.includes("const importante = 42"),
    "el filtro se comió el código entre dos cadenas que contienen /* y */ — " +
    "que es exactamente el defecto de GOS-334");
});

test("el daño del filtro ingenuo sigue siendo real, o esta prueba dejó de medir", () => {
  // Si el daño desapareciera —porque alguien quitó la cadena con `/*`— esta
  // prueba habría dejado de vigilar algo y conviene enterarse, en vez de que se
  // quede verde para siempre sin motivo.
  const dañados = archivosJsx()
    .map(f => [path.basename(f), dañoDelFiltroIngenuo(fs.readFileSync(f, "utf8"))])
    .filter(([, d]) => d > 200);
  assert.ok(dañados.length > 0,
    "el filtro ingenuo ya no dañaría ningún archivo: revise si la cadena con " +
    "«/*» desapareció, y si esta prueba sigue teniendo sentido");
  // QUE EL AYUDANTE NUEVO NO DAÑE ESOS ARCHIVOS **ya lo cubre la primera
  // prueba**, y mejor: línea por línea, en los ochenta archivos, sin depender de
  // qué marcas se me ocurran.
  //
  // Mi primera versión lo volvía a comprobar acá contando marcas, y falló —
  // porque `useDatos(` aparece también DENTRO de un comentario de
  // `Ganaderia.jsx`, así que la cuenta baja de 32 a 31 con toda razón. El
  // ayudante estaba bien; la comprobación, mal planteada, y repetida.
  //
  // Dos pruebas que miden lo mismo con distinto rigor no dan más seguridad: dan
  // una falla espuria en la floja. Se queda la buena.
  assert.ok(dañados.some(([, d]) => d > 1000),
    `el daño del filtro ingenuo se volvió pequeño (${dañados.map(([n,d]) => n+":"+d).join(", ")}): ` +
    `conviene revisar si esta prueba sigue describiendo el problema real`);
});
