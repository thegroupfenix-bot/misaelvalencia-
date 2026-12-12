"use strict";
// GOS-283 · El error que ve la persona es la frase, no el código
//
// CÓMO APARECIÓ
//
// Cerrando GOS-283 escribí un aviso que nombra cuántos documentos quedarían
// fuera del libro para siempre si se cierra el mes. Después fui a ver cómo lo
// mostraba la pantalla, y no lo mostraba: `request()` construía la excepción
// con `err.error`, que en la mayoría de los endpoints es un CÓDIGO.
//
// La persona que cierra el mes veía «DOCUMENTOS_SIN_ASENTAR» y la frase que
// dice qué hacer se perdía. Alcanza a las 44 pantallas que usan `useAccion`,
// porque el aviso de ese enganche muestra `e.message`.
//
// POR QUÉ ESTA PRUEBA ES DE FORMA Y NO DE CONDUCTA
//
// `src/api.js` habla con `fetch` y vive en el navegador: el suite de este
// repositorio no lo ejecuta. Las pruebas de pantalla de este repositorio leen
// el texto del archivo, y ésta hace lo mismo. Mide poco, y por eso dice qué
// mide: que la preferencia esté escrita, y en ese orden.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const api = fs.readFileSync(
  path.join(__dirname, "..", "..", "frontend", "src", "api.js"), "utf8");

test("la excepción prefiere `detail` sobre el código del error", () => {
  const i = api.indexOf("if (!res.ok) {");
  assert.ok(i > 0, "no encontré la rama de error de request()");
  const rama = api.slice(i, i + 2600);

  assert.ok(/new Error\(\s*err\.detail\s*\|\|\s*err\.error/.test(rama),
    "la excepción volvió a llevar el código como mensaje: la pantalla mostrará " +
    "DOCUMENTOS_SIN_ASENTAR en vez de la frase que dice qué hacer");

  // Y lo que NO se puede perder al arreglar lo de arriba: el código y el cuerpo
  // siguen viajando aparte, que es de lo que dependen las pantallas que deciden
  // por código en vez de mostrar texto.
  assert.ok(/e\.error\s*=\s*err\.error/.test(rama),
    "el código del error dejó de viajar en e.error");
  assert.ok(/e\.body\s*=\s*err/.test(rama),
    "el cuerpo del error dejó de viajar en e.body (GOS-171)");
});

test("el aviso de useAccion sigue mostrando el mensaje de la excepción", () => {
  // Si este enganche dejara de mostrar `e.message`, el arreglo de arriba no
  // llegaría a ninguna de las 44 pantallas y nadie se enteraría.
  const hook = fs.readFileSync(
    path.join(__dirname, "..", "..", "frontend", "src", "components", "ui", "Acciones.jsx"),
    "utf8");
  const i = hook.indexOf("export function useAccion");
  assert.ok(i > 0, "useAccion se movió de archivo: esta prueba dejó de medir nada");
  assert.ok(/setAviso\(\{\s*t:\s*"danger",\s*m:\s*e\.message\s*\}\)/.test(hook.slice(i, i + 900)),
    "useAccion ya no muestra e.message: revise que la frase del servidor siga llegando");
});
