"use strict";
// GOS-311 · El tablero rotulaba «USD» a mano una cifra que puede no serlo.
//
// DE DÓNDE SALIÓ
//
// Siguiendo los seis avisos que ninguna pantalla lee, miré `aviso_mezcla` en
// existencias. La tabla por renglón está BIEN —GOS-103 la arregló: muestra un
// valor por moneda y nunca los suma—. Pero el PANEL DE RESUMEN del mismo
// archivo seguía con el defecto que ese ciclo cerró:
//
//   ["Valor inventario", Number(k.inventory_value||0).toLocaleString()+" USD"]
//   {label:"Valor", render:r=>Number(r.value||0).toLocaleString()+" USD"}
//
// Dos sitios con «USD» escrito a mano.
//
// LO QUE PESA, Y POR QUÉ ES PEOR QUE UN AVISO SIN MOSTRAR
//
// La ruta hace su trabajo completo y devuelve tres campos:
//
//   inventory_currency          la moneda, cuando hay UNA sola
//   inventory_mixed_currencies  si el número suma monedas distintas
//   inventory_currencies_found  cuáles encontró
//
// Su propio comentario dice: «quien lea el tablero tiene derecho a saber que el
// número suma monedas distintas». La pantalla **ignora los tres** y escribe USD.
//
// Así que con dos monedas el tablero muestra una cifra que suma pesos y dólares
// **rotulada en dólares**. Y el rótulo es doblemente falso: cuando hay más de
// una moneda el servidor cae a la moneda por omisión, así que ni siquiera la
// moneda del rótulo salió de los datos.
//
// Un aviso que no se muestra deja a alguien sin enterarse. Un rótulo equivocado
// en una cifra de plata hace que se entere **de algo que no es cierto** — y en
// un tablero, que es lo primero que se mira, sin nada que invite a dudar.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que la ruta siga devolviendo los tres campos.
// 2 · Que la pantalla NO escriba una moneda a mano en ninguna cifra de valor.
// 3 · Que lea las tres, y que distinga el caso mezclado del de una moneda: si
//     las dos ramas dijeran lo mismo, no distinguirían nada.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ProcurementInventory.jsx");
const RUTA = path.join(__dirname, "..", "routes", "reports.js");

// Los comentarios se quitan antes de buscar: en GOS-309 y GOS-310 un comentario
// mío satisfizo a un detector mío, dos ciclos seguidos.
function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

test("la ruta sigue diciendo en qué moneda está el valor del inventario", () => {
  const ruta = sinComentarios(RUTA);
  for (const campo of ["inventory_currency", "inventory_mixed_currencies",
                       "inventory_currencies_found"]) {
    assert.ok(ruta.includes(campo),
      `la ruta dejó de devolver «${campo}»: sin él la pantalla no tiene de ` +
      `dónde sacar la moneda y volvería a escribirla a mano`);
  }
});

test("ninguna cifra de valor lleva una moneda escrita a mano", () => {
  // Éste es el trinquete que impide que el defecto vuelva. No cuenta sitios:
  // exige que NO haya ninguno, que es una afirmación que no se desactualiza.
  const pantalla = sinComentarios(PANTALLA);
  const aMano = [...pantalla.matchAll(/\+\s*"\s*(USD|COP|BRL|EUR)\s*"/g)]
    .map(m => m[0]);
  assert.deepEqual(aMano, [],
    `hay ${aMano.length} cifra(s) con la moneda escrita a mano: ${aMano.join(", ")}. ` +
    `Cuando hay más de una moneda el servidor cae a la moneda por omisión, así ` +
    `que el rótulo no sale de los datos: la cifra suma pesos y dólares y dice ` +
    `que son dólares`);
});

test("el tablero lee la moneda y avisa cuando el número mezcla", () => {
  const pantalla = sinComentarios(PANTALLA);
  for (const campo of ["inventory_currency", "inventory_mixed_currencies",
                       "inventory_currencies_found"]) {
    assert.ok(pantalla.includes(campo),
      `el tablero no lee «${campo}», así que no puede decir en qué moneda está ` +
      `la cifra ni avisar cuando mezcla`);
  }
});

test("las dos ramas del aviso de mezcla dicen cosas distintas", () => {
  // Una condición cuyas dos salidas son el mismo texto no distingue nada, y es
  // lo que queda cuando alguien «arregla» el detector en vez del defecto. Me
  // pasó en GOS-310 y por eso esta prueba existe acá desde el principio.
  // SE SIGUE LA VARIABLE, no se exige que el ternario cuelgue del nombre del
  // campo. La pantalla lee el campo una vez —`const mezcla = … === true`— y
  // decide con esa variable, que es la forma correcta; exigir el campo dentro
  // del ternario obligaría a leerlo dos veces solo para contentar a la prueba.
  //
  // Y la premisa está escrita para FALLAR si no encuentra la forma, en vez de
  // dar la prueba por buena: ésa es la diferencia entre una prueba que no
  // aplica y una que pasa sin medir.
  const pantalla = sinComentarios(PANTALLA);
  const nombre = pantalla.match(
    /const\s+(\w+)\s*=\s*k\.inventory_mixed_currencies\s*===\s*true/);
  assert.ok(nombre,
    "el tablero ya no lee `inventory_mixed_currencies` en una variable: esta " +
    "prueba no está midiendo nada");
  // EL TERNARIO SE ANCLA EN LA ASIGNACIÓN DEL RÓTULO, no en «el primero que
  // use esa variable». Mi primera versión buscaba `mezcla ? "…" : …` suelto y
  // casaba el ternario de los COLORES de la ficha —`mezcla?"#d97706":"#059669"`,
  // dos textos distintos— así que pasaba aunque las dos ramas del rótulo
  // dijeran lo mismo. Lo vi porque ese sabotaje no se ponía rojo.
  const asignacion = pantalla.match(
    /const\s+rotulo\s*=\s*([\s\S]*?);/);
  assert.ok(asignacion,
    "el tablero ya no arma un rótulo para la cifra: esta prueba no está " +
    "midiendo nada");
  const ternario = asignacion[1].match(
    new RegExp(`${nombre[1]}\\s*\\n?\\s*\\?\\s*([\\s\\S]+?)\\s*\\n?\\s*:\\s*([\\s\\S]+)`));
  assert.ok(ternario,
    `el rótulo ya no decide según «${nombre[1]}»: esta prueba no está midiendo nada`);
  const norm = t => t.replace(/\s+/g, " ").trim();
  assert.notEqual(norm(ternario[1]), norm(ternario[2]),
    `las dos ramas del rótulo dicen lo mismo («${norm(ternario[1])}»), así que ` +
    `el tablero no distingue una cifra mezclada de una de una sola moneda`);
  // Y que la rama de mezcla NO rotule con un código de moneda: ése es el
  // defecto entero, escrito con otro nombre.
  assert.doesNotMatch(ternario[1], /\b(USD|COP|BRL|EUR)\b/,
    "la rama de mezcla rotula con un código de moneda: una cifra que suma " +
    "pesos y dólares no está en ninguna de las dos");

  // Y que la cifra NO se esconda cuando mezcla: esconderla dejaría el tablero
  // sin su única cifra de valor, y el problema no es la cifra sino creer que
  // está en una moneda.
  assert.match(pantalla, /Valor inventario["']\s*,\s*valorInv/,
    "el tablero dejó de mostrar el valor del inventario");
});
