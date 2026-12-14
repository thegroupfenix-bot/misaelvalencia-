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

// GOS-330 · LOS COMENTARIOS SE QUITAN ANTES DE MEDIR.
//
// Esta prueba corta una ventana de caracteres desde el inicio de la rama de
// error. Un comentario nuevo dentro de esa rama EMPUJA el código hacia afuera:
// agregué una explicación de doce líneas y `e.error` quedó a 2.667 caracteres,
// pasados los 2.600 que la ventana mira. El código estaba intacto y la prueba
// decía que había desaparecido.
//
// La salida NO es ensanchar la ventana —eso sería aflojar un detector para que
// mi propio cambio pase—: es dejar de contar comentarios, que es lo que hacen
// todas las detectoras nuevas de este repositorio desde GOS-309.
function sinComentarios(texto) {
  const t = texto.replace(/\/\*[\s\S]*?\*\//g, "");
  return t.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

const api = sinComentarios(fs.readFileSync(
  path.join(__dirname, "..", "..", "frontend", "src", "api.js"), "utf8"));

test("la excepción prefiere `detail` sobre el código del error", () => {
  // LA VENTANA SE CIERRA DONDE TERMINA `request()`, y no a tantos caracteres.
  //
  // GOS-330 arregló el mismo orden en `descargarArchivo()`, la función de
  // abajo. Con eso, la ventana de 2.600 caracteres pasó a alcanzarla y el patrón
  // bueno apareció DOS veces: saboteé el orden en `request()` y esta prueba
  // siguió verde, porque casaba con el acierto de la otra función.
  //
  // O sea que al arreglar la segunda función desarmé sin querer la prueba que
  // cuida la primera. Una ventana medida en caracteres no sabe dónde termina lo
  // que está mirando; el cierre de la función, sí.
  const i = api.indexOf("if (!res.ok) {");
  assert.ok(i > 0, "no encontré la rama de error de request()");
  const finDeLaFuncion = api.indexOf("export async function descargarArchivo", i);
  assert.ok(finDeLaFuncion > i,
    "no se pudo delimitar `request()`: esta prueba no está midiendo nada");
  const rama = api.slice(i, finDeLaFuncion);
  assert.ok(!/No se pudo descargar/.test(rama),
    "la ventana se metió en la otra función: volvería a medir su acierto en vez " +
    "del de ésta");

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
  const hook = sinComentarios(fs.readFileSync(
    path.join(__dirname, "..", "..", "frontend", "src", "components", "ui", "Acciones.jsx"),
    "utf8"));
  const i = hook.indexOf("export function useAccion");
  assert.ok(i > 0, "useAccion se movió de archivo: esta prueba dejó de medir nada");
  // SE EXIGE QUE MUESTRE `e.message`, no que el objeto del aviso no tenga más
  // campos. GOS-330 le agregó `salida` —la salida del bloqueo por credencial
  // vencida— y el patrón cerrado con `\}` dejó de casar aunque `m: e.message`
  // siguiera exactamente igual. Una prueba que se rompe porque al lado creció
  // algo mide la forma del vecindario, no la propiedad.
  assert.ok(/setAviso\(\{\s*t:\s*"danger",\s*m:\s*e\.message\b/.test(hook.slice(i, i + 900)),
    "useAccion ya no muestra e.message: revise que la frase del servidor siga llegando");
});
