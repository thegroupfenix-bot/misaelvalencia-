"use strict";
// GOS-334 · Quitar comentarios SIN comerse el código.
//
// POR QUÉ EXISTE ESTE AYUDANTE
//
// Treinta y tres pruebas de este repositorio leen código fuente y le quitan los
// comentarios antes de medir, cada una con su copia de la misma línea:
//
//     texto.replace(/\/\*[\s\S]*?\*\//g, "")
//
// Esa línea está MAL para JSX, y lo descubrí midiendo: en `App.jsx` hay una
// cadena que contiene `/*` —parte de una ruta—, el patrón la toma por inicio de
// comentario, corre hasta el siguiente `*/` y **se traga 35.112 caracteres de
// código real**. De 51 renderizados de vista quedaron 20.
//
// Lo encontré porque un barrido mío dijo que había «28 pantallas en blanco» y no
// me cuadró. No había ninguna: lo que estaba roto era mi forma de mirar.
//
// DÓNDE DUELE
//
// Diez archivos del frontend sufren el daño, y mis pruebas leen tres de ellos
// —`ModulePanels.jsx`, `Ganaderia.jsx`, `App.jsx`—. Una prueba que mide texto
// mutilado puede pasar o fallar por el motivo equivocado, y las dos cosas son
// malas: una da permiso, la otra manda a arreglar lo que no está roto.
//
// QUÉ HACE ESTE AYUDANTE, Y QUÉ NO
//
// Reconoce las DOS formas de comentario que este repositorio usa de verdad:
//
//   · `{/* … */}` — la forma de JSX, que siempre va entre llaves;
//   · `// …` a principio de línea — la que usan todos los archivos.
//
// Y NO intenta quitar `/* … */` suelto, que es justamente donde está la trampa:
// distinguir un comentario de una cadena que contiene `/*` exige entender el
// lenguaje, y una expresión regular no lo hace. Preferir quitar de menos es la
// equivocación barata: un comentario que se queda puede hacer pasar una prueba
// —y para eso están los sabotajes—, mientras que código que se borra la hace
// medir otra cosa sin que nadie se entere.
//
// LOS COMENTARIOS DE BLOQUE DE LOS ARCHIVOS .js NO SE TOCAN tampoco, por el mismo
// motivo. Si alguna prueba los necesita fuera, que lo pida explícitamente y con
// su razón.

/**
 * Quita los comentarios de un archivo fuente sin comerse el código.
 * @param {string} texto contenido del archivo
 * @returns {string} el mismo contenido sin comentarios reconocibles
 */
function sinComentarios(texto) {
  const sinJsx = String(texto).replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "");
  return sinJsx
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");
}

/**
 * Cuánto código perdería el filtro INGENUO en este texto. Sirve para que una
 * prueba pueda afirmar que no se está midiendo texto mutilado.
 * @returns {number} caracteres que el filtro ingenuo borra de más
 */
function dañoDelFiltroIngenuo(texto) {
  const s = String(texto);
  const ingenuo = s.replace(/\/\*[\s\S]*?\*\//g, "");
  const legitimos = [...s.matchAll(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g)]
    .reduce((n, m) => n + m[0].length, 0);
  return Math.max(0, (s.length - ingenuo.length) - legitimos);
}

module.exports = { sinComentarios, dañoDelFiltroIngenuo };
