// GOS-496 · GOS NO PUEDE DEPENDER DE INTERNET PARA VERSE BIEN
//
// Por qué existe esta prueba:
//
// El dueño va a instalar GOS en un servidor de su propia oficina. Hasta
// hoy, el index.html pedía la tipografía a fonts.googleapis.com y los 129
// iconos a cdn.jsdelivr.net, con @latest. O sea: el navegador de cada
// usuario salía a internet dos veces para que la aplicación se viera
// completa, aunque el servidor estuviera a tres metros en la misma red.
//
// Eso significa tres cosas, y ninguna es teórica:
//
//   1. El día que se cae el enlace —justamente el día que el segundo
//      operador existe para cubrir— el servidor sigue sano y la
//      aplicación igual se ve rota. Los iconos desaparecen y quedan
//      recuadros vacíos. Yo lo vi así en una captura y al principio creí
//      que era defecto de mi banco de pruebas; no lo era, era lo que
//      vería un usuario sin internet.
//   2. Con @latest, la versión del icono podía cambiar sola, sin un
//      despliegue nuestro.
//   3. Un CDN comprometido mete hojas de estilo arbitrarias dentro de un
//      ERP que maneja contratos y plata.
//
// Qué NO vigila: las etiquetas og:image y twitter:image, que apuntan al
// sitio corporativo. Esas son metadatos para la vista previa de un enlace
// en WhatsApp o LinkedIn; no las carga el navegador del usuario al abrir
// la aplicación, y quitarlas rompería la vista previa sin ganar nada.
//
// Mide el RESULTADO COMPILADO, no el código fuente. Un import de más en
// una librería, o un <link> que alguien vuelva a meter, aparecen en el
// dist aunque el código fuente se vea limpio.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

// GOS-497 · ESTA PRUEBA SE CONSIGUE SU PROPIO `dist`.
//
// La primera versión exigía DIST por variable de entorno y se puso roja en
// la puerta: la puerta corre las pruebas SIN navegador en una etapa que no
// define DIST, y esta no lleva «browser» en el nombre porque no abre
// ninguno. Defecto de la prueba, no del código.
//
// Lo que NO hice: ponerle un `skip` cuando falta DIST. Eso la habría
// dejado verde sin medir nada, que es el modo de falla que este
// repositorio lleva veinticuatro lecciones documentando. Si no hay dist,
// lo compila: tarda unos segundos y mide de verdad.
function distDisponible() {
  if (process.env.DIST && existsSync(join(process.env.DIST, "index.html"))) {
    return process.env.DIST;
  }
  const destino = join(tmpdir(), "glv-dist-sin-internet");
  const r = spawnSync("npx", ["vite", "build", "--outDir", destino, "--emptyOutDir"], {
    cwd: "glv-connect/frontend",
    env: { ...process.env, VITE_API_URL: "" },
    encoding: "utf8",
  });
  assert.equal(
    r.status,
    0,
    "no pude compilar el frontend para medirlo:\n" + (r.stderr || r.stdout || "").slice(-800),
  );
  return destino;
}

const DIST = distDisponible();

function archivos(dir, acc = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) archivos(p, acc);
    else acc.push(p);
  }
  return acc;
}

// Un recurso que el navegador CARGA, no un enlace que solo se menciona.
const CARGAS = [
  { qué: "una hoja de estilo externa", re: /<link[^>]+rel=["']?stylesheet[^>]*href=["']https?:\/\/([^"'\s>]+)/gi },
  { qué: "una hoja de estilo externa", re: /<link[^>]+href=["']https?:\/\/([^"'\s>]+)["'][^>]*rel=["']?stylesheet/gi },
  { qué: "un script externo", re: /<script[^>]+src=["']https?:\/\/([^"'\s>]+)/gi },
  { qué: "una fuente o imagen pedida por CSS", re: /url\(\s*["']?(https?:\/\/[^"')\s]+)/gi },
  { qué: "un @import externo", re: /@import\s+(?:url\()?\s*["'](https?:\/\/[^"']+)/gi },
];

test("el dist no pide nada a internet para verse completo", () => {
  const culpables = [];
  for (const f of archivos(DIST)) {
    if (!/\.(html|css|js|mjs)$/.test(f)) continue;
    const txt = readFileSync(f, "utf8");
    for (const { qué, re } of CARGAS) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(txt))) {
        culpables.push(`${f.slice(DIST.length + 1)} carga ${qué} desde ${m[1].slice(0, 70)}`);
      }
    }
  }

  assert.deepEqual(
    culpables,
    [],
    "La aplicación compilada sale a internet para verse completa. En el " +
      "servidor de la oficina, el día que se caiga el enlace esto se ve " +
      "roto aunque el servidor esté sano. Instale el paquete con npm e " +
      "impórtelo desde src/main.jsx en vez de poner un <link> a un CDN.\n" +
      culpables.join("\n"),
  );
});

// La contraprueba. Sin ella, la de arriba podría estar en verde porque no
// encuentra archivos, porque las expresiones no casan con nada o porque
// DIST apunta a una carpeta vacía. Esto demuestra que SÍ sabe ver un CDN
// cuando lo hay.
test("la detectora sí reconoce un CDN cuando existe", () => {
  const falso = `<!doctype html><html><head>
    <meta property="og:image" content="https://www.glvservicesexp.com/imagenes/og.png" />
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@latest/tabler-icons.min.css" />
    </head><body></body></html>`;

  const vistos = [];
  for (const { re } of CARGAS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(falso))) vistos.push(m[1]);
  }

  assert.equal(vistos.length, 1, "Debe ver exactamente el CDN, ni más ni menos");
  assert.match(vistos[0], /cdn\.jsdelivr\.net/);
  assert.ok(
    !vistos.some((v) => v.includes("og.png")),
    "No debe acusar a og:image: es metadato de vista previa, no un recurso que el navegador cargue",
  );
});

// Los iconos tienen que estar DE VERDAD en el dist. Si alguien quita el
// import de main.jsx, la prueba de arriba sigue verde —no hay CDN— y la
// aplicación queda sin un solo icono. Verde por ausencia de todo.
test("la fuente de iconos y la tipografía viajan dentro del dist", () => {
  const nombres = archivos(DIST).map((f) => f.slice(DIST.length + 1));

  assert.ok(
    nombres.some((n) => /tabler-icons[^/]*\.(woff2?|ttf)$/.test(n)),
    "No hay fuente de iconos Tabler dentro del dist. Sin ella no se ve un " +
      "solo icono en toda la aplicación.\nArchivos: " + nombres.join(", "),
  );
  assert.ok(
    nombres.some((n) => /inter[^/]*\.(woff2?|ttf)$/i.test(n)),
    "No hay tipografía Inter dentro del dist; el navegador caería a una " +
      "tipografía del sistema y la aplicación se vería distinta en cada " +
      "computador.\nArchivos: " + nombres.join(", "),
  );
});
