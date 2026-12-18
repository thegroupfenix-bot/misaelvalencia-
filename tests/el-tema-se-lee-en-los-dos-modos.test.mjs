// GOS-497 · TODO PAR TEXTO/FONDO SE LEE EN LOS DOS TEMAS
//
// El defecto que cierra, medido y no supuesto:
//
// El tema tiene tres tokens pensados para escribir ENCIMA de un tinte de
// estado: --ok-on-tint, --warn-on-tint y --danger-on-tint. Los tintes
// (--ok-bg, --warn-bg, --danger-bg) sí tienen versión oscura. Los tres
// textos NO. Así que en modo oscuro el fondo se volvía casi negro y la
// letra seguía siendo la verde, ámbar o roja oscura del tema claro:
//
//     verde  sobre tinte oscuro: 2,15:1   (mínimo legible: 4,5:1)
//     ámbar  sobre tinte oscuro: 2,22:1
//     rojo   sobre tinte oscuro: 2,07:1
//
// Lo vi renderizando la aplicación en modo oscuro y mirando la captura:
// el distintivo «Revisión legal conforme» —que es el que dice si un
// contrato puede activarse— quedaba casi invisible. Ninguna prueba lo
// miraba, y el usuario no puede escaparse: GOS no tiene interruptor de
// tema, lo decide el sistema operativo de cada empleado.
//
// GOS-384 ya vigila el par del acento. Esta prueba generaliza aquello a
// TODOS los pares declarados, en los DOS temas, y por eso no lo repite:
// aquella mide un par concreto en el navegador; esta mide el tema entero
// leyendo el CSS, sin navegador y en milisegundos.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CSS = "glv-connect/frontend/src/theme.css";

// WCAG 2.1, relación de contraste. 4,5:1 para texto normal.
const MINIMO = 4.5;
const lin = (c) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
function luminancia(hex) {
  const h = hex.replace("#", "");
  const n = h.length === 3 ? h.split("").map((x) => x + x).join("") : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contraste(a, b) {
  const [x, y] = [luminancia(a), luminancia(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// Los pares que la aplicación realmente dibuja: texto sobre su tinte.
const PARES = [
  ["--ok-on-tint", "--ok-bg", "el distintivo de conforme / aprobado"],
  ["--warn-on-tint", "--warn-bg", "el distintivo de pendiente / con observaciones"],
  ["--danger-on-tint", "--danger-bg", "el distintivo de vencido / rechazado"],
  ["--ok-fg", "--ok-bg", "el texto verde sobre tinte verde"],
  ["--warn-fg", "--warn-bg", "el texto ámbar sobre tinte ámbar"],
  ["--danger-fg", "--danger-bg", "el texto rojo sobre tinte rojo"],
  ["--info-fg", "--info-bg", "el texto azul sobre tinte azul"],
  ["--chip-fg", "--chip-bg", "la etiqueta neutra"],
  ["--accent-fg", "--accent", "el botón de acción"],
  ["--fg", "--surface", "el texto normal sobre una tarjeta"],
  ["--muted", "--surface", "el texto secundario sobre una tarjeta"],
  ["--fg", "--bg", "el texto normal sobre el fondo de la página"],
];

// Resuelve el valor de un token en un tema, siguiendo los var(--otro).
function valor(bloque, token, visto = new Set()) {
  if (visto.has(token)) return null;
  visto.add(token);
  const m = new RegExp(`${token}\\s*:\\s*([^;]+);`).exec(bloque);
  if (!m) return null;
  const v = m[1].trim();
  if (v.startsWith("#")) return v;
  const alias = /var\((--[a-z0-9-]+)\)/.exec(v);
  return alias ? valor(bloque, alias[1], visto) : null;
}

// Los TRES ámbitos que el tema declara. El oscuro está escrito dos veces
// —uno para la preferencia del sistema, otro para data-theme="dark"— y
// hay que medir los dos: arreglar solo uno deja el defecto vivo en la
// mitad de los casos. Ese error exacto ya pasó en este repositorio con
// la normalización del incotérmino.
function ambitos() {
  const css = readFileSync(CSS, "utf8");
  const iMedia = css.indexOf("@media (prefers-color-scheme: dark)");
  const iForzado = css.indexOf(':root[data-theme="dark"]');
  assert.ok(iMedia > 0, "el tema tiene que declarar un bloque oscuro por preferencia del sistema");
  assert.ok(iForzado > iMedia, 'el tema tiene que declarar tambien :root[data-theme="dark"]');
  const claro = css.slice(0, iMedia);
  return {
    claro,
    // Un token sin valor propio en un bloque oscuro hereda el del claro.
    // Esa herencia es justamente lo que produjo el defecto, así que el
    // respaldo al claro se hace a propósito y no por descuido.
    "OSCURO · del sistema": css.slice(iMedia, iForzado),
    "OSCURO · forzado": css.slice(iForzado),
  };
}

test("todo par texto/fondo del tema se lee en claro Y en oscuro", () => {
  const a = ambitos();
  const malos = [];

  for (const [fg, bg, para] of PARES) {
    for (const nombre of Object.keys(a)) {
      const f = valor(a[nombre], fg) || valor(a.claro, fg);
      const b = valor(a[nombre], bg) || valor(a.claro, bg);
      assert.ok(f, `no encontre ${fg} en ${nombre}`);
      assert.ok(b, `no encontre ${bg} en ${nombre}`);
      const r = contraste(f, b);
      if (r < MINIMO) {
        malos.push(`${nombre}: ${fg} (${f}) sobre ${bg} (${b}) da ${r.toFixed(2)}:1 — ${para}`);
      }
    }
  }

  assert.deepEqual(
    malos,
    [],
    "Hay texto que no se lee sobre su propio fondo. Pasa cuando el fondo " +
      "tiene versión oscura y el texto no: el fondo voltea, la letra se " +
      "queda, y el par deja de leerse. El usuario no puede escaparse, " +
      "porque GOS no tiene interruptor de tema: lo decide su sistema " +
      `operativo. Mínimo ${MINIMO}:1.\n` + malos.join("\n"),
  );
});

// Contraprueba. Sin esto, la de arriba estaría verde el día que `valor()`
// dejara de resolver un token —devolvería null, el assert.ok de adentro
// fallaría… o peor, si alguien lo cambia por un `continue`, pasaría sobre
// la nada. Demuestro que la cuenta sabe distinguir legible de ilegible.
test("la cuenta de contraste sí distingue", () => {
  assert.ok(contraste("#000000", "#ffffff") > 20, "negro sobre blanco es el máximo");
  assert.ok(contraste("#ffffff", "#ffffff") < 1.1, "blanco sobre blanco es el mínimo");
  // El caso exacto que estaba roto, con los valores que tenía.
  const roto = contraste("#166534", "#112a1c");
  assert.ok(roto < MINIMO, `el caso roto daba ${roto.toFixed(2)}:1 y debe quedar por debajo del mínimo`);
});

// Y que los pares no se evaporen. Si alguien borra la lista, la primera
// prueba queda verde sobre cero pares: verde por ausencia, el modo de
// falla más repetido de este repositorio.
test("hay pares que vigilar", () => {
  assert.ok(PARES.length >= 10, `se esperaban al menos diez pares y hay ${PARES.length}`);
});
