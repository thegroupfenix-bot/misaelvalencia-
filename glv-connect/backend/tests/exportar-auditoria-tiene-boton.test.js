"use strict";
// GOS-279 · La exportación de la bitácora tiene por fin un botón
//
// EL HUECO, Y POR QUÉ NINGÚN TRINQUETE LO VEÍA
//
// `audit.EXPORTAR` concede la exportación desde que existe el catálogo de
// funciones, y `GET /audit/export.csv` está construido desde GOS-153: mismo
// alcance y mismos filtros que el listado, tope de 50.000 filas y un AVISO en
// la última fila cuando se alcanza, porque una exportación truncada que no
// avisa es un registro falseado.
//
// **No lo llamaba nada.** El permiso concedía algo a lo que nadie podía llegar,
// y es uno de los tres puntos que el defecto 9 de la auditoría dejó nombrados.
//
// El trinquete de endpoints sin pantalla no lo vio porque mide **escrituras**
// —POST, PATCH, DELETE— y esto es un GET. Su nombre promete más de lo que mide.
//
// Y DE PASO, UNA PREMISA MÍA QUE ERA FALSA
//
// Al buscarlo creí que el visor de la bitácora entero no tenía pantalla, porque
// `grep` en `src/components` no encontró nada. Sí la tiene: la llamada está en
// `App.jsx` a través de `api.getAudit`. Casi reporté un defecto que no existe —
// y la diferencia fue ir a comprobarlo en vez de concluirlo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FRONT = path.join(__dirname, "..", "..", "frontend", "src");

// El frontend sin comentarios: una mención en un comentario no es un camino, y
// este archivo mismo tiene varios que nombran la ruta.
// ─── GOS-279 · EL FILTRO DE COMENTARIOS TIENE QUE QUITAR LOS DE JSX ─────────
//
// La primera versión descartaba las líneas que EMPIEZAN con `//`, `*` o `/*`, y
// con eso no alcanza: un comentario de JSX se escribe `{/* … */}`, así que su
// primera línea empieza con `{` y las siguientes con texto corriente. Lo
// descubrí usando el detector: la primera aparición de la ruta que buscaba
// estaba dentro de un comentario que yo mismo acababa de escribir, y el
// detector la contó como un camino.
//
// Ahora se quitan los bloques `/* … */` completos —que incluye los de JSX— y
// después las líneas de `//`. Las de `//` solo cuando ABREN la línea: una URL
// lleva `//` en el medio, y cortar ahí borraría código de verdad.
function sinComentarios(fuente) {
  return fuente
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter(l => !/^\s*\/\//.test(l))
    .join("\n");
}

function codigoDelFrontend() {
  let texto = "";
  (function recorrer(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { recorrer(p); continue; }
      if (!/\.(js|jsx)$/.test(e.name)) continue;
      texto += sinComentarios(fs.readFileSync(p, "utf8")) + "\n";
    }
  })(FRONT);
  return texto;
}

test("alguna pantalla llama la exportación de la bitácora", () => {
  const codigo = codigoDelFrontend();
  assert.match(codigo, /\/audit\/export\.csv/,
    "el permiso `audit.EXPORTAR` concede una capacidad a la que nadie puede " +
    "llegar: hay ruta y no hay botón");
});

test("se descarga como ARCHIVO, no se intenta leer como JSON", () => {
  const codigo = codigoDelFrontend();
  const i = codigo.indexOf("/audit/export.csv");
  const ventana = codigo.slice(Math.max(0, i - 600), i + 200);
  assert.match(ventana, /descargarArchivo/,
    "un CSV leído con `apiFetch` revienta al parsear, y el ayudante además " +
    "libera el blob: un archivo de cincuenta mil filas no es pequeño");
});

test("se exporta CON el filtro que la pantalla tiene aplicado", () => {
  // Exportar algo distinto de lo que está en la lista es como un informe deja
  // de ser comprobable: quien lo recibe no puede reproducir lo que ve.
  const codigo = codigoDelFrontend();
  const i = codigo.indexOf("/audit/export.csv");
  const ventana = codigo.slice(Math.max(0, i - 400), i + 200);
  assert.match(ventana, /q\.set\("action"/,
    "el filtro de acción tiene que viajar con la exportación");
});

test("el resultado se DICE, en los dos casos", () => {
  const codigo = codigoDelFrontend();
  const i = codigo.indexOf("/audit/export.csv");
  const ventana = codigo.slice(Math.max(0, i - 500), i + 900);
  assert.match(ventana, /tono: "ok"/, "el éxito se dice, con el nombre del archivo");
  assert.match(ventana, /tono: "danger"/,
    "y el rechazo también: sin eso, un «no tiene permiso» deja el botón como " +
    "si no hubiera pasado nada y quien exporta cree tener el archivo");
});

test("la ruta del servidor sigue existiendo y pidiendo su permiso", () => {
  // La otra mitad: el botón no sirve de nada si la ruta se fue, y la ruta sin
  // su permiso sería peor que no tenerla.
  const rutas = fs.readFileSync(
    path.join(__dirname, "..", "routes", "audit.js"), "utf8");
  assert.match(rutas, /router\.get\("\/export\.csv", exportarAuditoria/,
    "la exportación va detrás de su propia guarda, no de la de ver");
  assert.match(rutas, /requirePermOrLevel\("audit", "EXPORTAR"/);
  assert.match(rutas, /AVISO: la exportación se detuvo/,
    "y el aviso de truncamiento sigue en el archivo: una exportación truncada " +
    "que no avisa es un registro falseado");
});
