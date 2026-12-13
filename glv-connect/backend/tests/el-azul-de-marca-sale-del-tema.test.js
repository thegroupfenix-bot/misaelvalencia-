"use strict";
// GOS-370 · El azul de marca, como TEXTO, sale del tema y no escrito a mano.
//
// EL DEFECTO, MEDIDO
//
// `theme.css` define `--accent: #1B2A4A` en claro y `#5b8def` en OSCURO. Los
// componentes escribían `color: "#1B2A4A"` a mano 54 veces, así que ese texto NO
// volteaba: quedaba marino sobre el fondo oscuro de la aplicación (`#161c25`),
// con un contraste de alrededor de 1,2 a 1 —prácticamente invisible—.
//
// Convertirlos al token los arregla solos: en oscuro pasan a azul claro sobre
// fondo oscuro, que sí se lee.
//
// LO QUE ESTE TRINQUETE NO EXIGE, Y ES LA MITAD DEL DISEÑO
//
// 1 · NO toca los FONDOS. `background: "#1B2A4A"` va con texto blanco encima, y
//     en oscuro el token pasa a `#5b8def`: blanco sobre ese azul da cerca de
//     3 a 1, por debajo del 4,5 a 1 que pide el texto normal. Convertir el fondo
//     sin más EMPEORARÍA la legibilidad. Falta un token para «lo que va encima
//     del acento» —el tema no lo tiene— y qué color es ése en modo oscuro es una
//     decisión de identidad visual del dueño, no una deducción técnica. Los 43
//     usos de fondo esperan esa respuesta, a propósito.
//
// 2 · NO toca los componentes de PDF. `GlvPDF.jsx` y los dos límites de error de
//     PDF usan el azul 27 veces y DEBEN seguir fijos: un PDF se imprime en papel
//     y no puede cambiar de color según el tema del sistema operativo de quien
//     lo mira. `@react-pdf/renderer` tampoco resuelve variables CSS, así que la
//     conversión lo rompería en silencio. Un barrido a ciegas habría hecho justo
//     eso, y por eso esta prueba los excluye por nombre y no por casualidad.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const FRONT = path.join(__dirname, "..", "..", "frontend", "src");

// Los que SÍ deben llevar el color fijo, con su motivo. No es una lista de
// excusas: es la frontera entre lo que se mira en pantalla y lo que se imprime.
const DE_IMPRESION = {
  "GlvPDF.jsx":
    "Genera el PDF con @react-pdf/renderer. Se imprime en papel: no puede " +
    "seguir el tema del sistema operativo, y la librería no resuelve variables " +
    "CSS.",
  "PdfErrorBoundary.jsx":
    "Límite de error del PDF; comparte su paleta de impresión.",
  "PdfRenderBoundary.jsx":
    "Límite de render del PDF; comparte su paleta de impresión.",
};

function jsx(dir, salida = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) jsx(p, salida);
    else if (/\.jsx$/.test(e.name)) salida.push(p);
  }
  return salida;
}

test("ningún componente de pantalla escribe el azul de marca como TEXTO", () => {
  // `(^|[^a-zA-Z])color:` y no `color:` a secas, porque `backgroundColor:`
  // CONTIENE `color:` y la búsqueda ingenua lo cuenta como texto. Lo comprobé
  // antes de convertir —de los 54 usos, cero eran fondos— y la precaución queda
  // escrita para que el detector no mida de más si mañana aparecen.
  const patron = /(^|[^a-zA-Z])color:\s*["']#1[Bb]2[Aa]4[Aa]["']/;
  const culpables = [];

  for (const archivo of jsx(FRONT)) {
    const nombre = path.basename(archivo);
    if (DE_IMPRESION[nombre]) continue;
    if (patron.test(fs.readFileSync(archivo, "utf8"))) culpables.push(nombre);
  }

  assert.deepEqual(culpables, [],
    "estos componentes escriben el azul de marca como color de TEXTO a mano. " +
    "En modo oscuro el tema cambia `--accent` a #5b8def, pero un valor escrito " +
    "a mano no cambia: queda marino sobre fondo casi negro, con un contraste " +
    "de ~1,2 a 1, invisible. Use `var(--accent)`.\n\nArchivos:\n  " +
    culpables.join("\n  "));
});

test("los componentes de PDF SÍ conservan el color fijo", () => {
  // El contrapeso, y no es simetría por simetría: si un día alguien «limpia»
  // también el PDF, el documento impreso empezaría a depender del tema del
  // lector y la librería ni siquiera resolvería la variable. Esta prueba exige
  // que ese color siga escrito a mano justamente ahí.
  const pdf = path.join(FRONT, "components", "GlvPDF.jsx");
  assert.ok(fs.existsSync(pdf), "GlvPDF.jsx tiene que existir");
  assert.match(fs.readFileSync(pdf, "utf8"), /#1[Bb]2[Aa]4[Aa]/,
    "el generador de PDF conserva el azul FIJO: se imprime en papel, no puede " +
    "seguir el tema de quien lo mira, y @react-pdf/renderer no resuelve " +
    "variables CSS");
});

test("el tema define el acento en los dos modos, que es lo que hace útil al token", () => {
  // Si `--accent` no volteara, convertir los textos no habría arreglado nada y
  // esta prueba sería decorativa. Se comprueba la premisa, no solo el efecto.
  const css = fs.readFileSync(path.join(FRONT, "theme.css"), "utf8");
  assert.match(css, /--accent:\s*#1[Bb]2[Aa]4[Aa]/,
    "el tema claro define el acento en el azul de marca");

  // DENTRO del bloque, no en el archivo entero. Mi primera versión solo exigía
  // que `#5b8def` apareciera alguna vez, y el tema lo define DOS veces —en la
  // consulta de medios y en el selector explícito—: saboteé una y la prueba
  // siguió verde porque la otra la sostenía. Contar apariciones sueltas no mide
  // que el modo oscuro voltee; medirlo dentro de cada bloque, sí.
  const bloques = [
    ["@media (prefers-color-scheme: dark)", /@media \(prefers-color-scheme: dark\)\s*\{([\s\S]*?)\n  \}/],
    [':root[data-theme="dark"]', /:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/],
  ];
  for (const [nombre, re] of bloques) {
    const m = re.exec(css);
    assert.ok(m, `no encontré el bloque ${nombre} en theme.css`);
    assert.match(m[1], /--accent:\s*#5b8def/i,
      `${nombre} tiene que redefinir --accent: sin eso el token no voltea y ` +
      `convertir los textos no arreglaría la legibilidad`);
  }
});
