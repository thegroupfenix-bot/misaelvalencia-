"use strict";
// GOS-279 · Ningún módulo entero queda sin pantalla
//
// EL HUECO QUE ESTE DETECTOR CIERRA, Y NO ES EL QUE PARECE
//
// `tests/endpoints-sin-pantalla.test.js` mide **escrituras** sin pantalla:
// POST, PATCH y DELETE. Su nombre promete más de lo que mide, y el caso que se
// le escapa es peor que una escritura suelta: **un módulo de solo lectura cuyo
// visor no existe**. Un listado al que nadie puede llegar no es una función
// incompleta, es una función que no está.
//
// CÓMO APARECIÓ
//
// Buscando los tres puntos del defecto 9 de la auditoría encontré que
// `GET /audit` —el visor de la bitácora, el módulo que existe para que nadie
// pueda negar lo que hizo— **no lo llamaba ninguna pantalla**. Tiene su
// filtro por empresa (GOS-47), su exportación a CSV con aviso de truncamiento
// (GOS-153) y su permiso propio… y ningún camino desde la aplicación.
//
// Y MI PRIMERA COMPROBACIÓN NO LO VIO, POR DOS MOTIVOS QUE VALEN ESCRITOS
//
//   1. Comparaba SUBCADENAS: `/audit` aparece dentro de `/audits/` y de
//      `/audit-items`, que son otro módulo. Un prefijo corto queda enmascarado
//      por cualquier prefijo más largo que lo contenga.
//   2. Leía los COMENTARIOS: la única aparición de `/audit` en el frontend
//      estaba dentro de un comentario que hablaba de otro módulo.
//
// Las dos juntas convertían «inalcanzable» en «mencionado». Acá se compara con
// límite de palabra y sobre el código sin comentarios.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const FRONT = path.join(RAIZ, "..", "frontend", "src");

// Los prefijos salen de `server.js`, no de una lista a mano: una lista a mano
// se desincroniza, y este sistema ya pagó eso con siete copias de otra
// condición.
function prefijos() {
  const s = fs.readFileSync(path.join(RAIZ, "server.js"), "utf8");
  const deVar = {};
  for (const m of s.matchAll(/const\s+(\w+)\s*=\s*require\("\.\/routes\/([\w-]+)"\)/g)) {
    deVar[m[1]] = m[2];
  }
  const base = {};
  for (const m of s.matchAll(/app\.use\(\s*"(\/[^"]*)"\s*,\s*(?:[\w]+\s*,\s*)?([\w]+)\s*\)/g)) {
    if (deVar[m[2]]) base[deVar[m[2]]] = m[1];
  }
  for (const m of s.matchAll(
    /app\.use\(\s*"(\/[^"]*)"\s*,\s*require\("\.\/routes\/([\w-]+)"\)\s*\)/g)) {
    base[m[2]] = m[1];
  }
  return base;
}

// El frontend SIN comentarios. Una mención dentro de un comentario no es un
// camino: fue justamente lo que escondió el visor de la bitácora.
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
    // ─── GOS-279 · UNA RUTA DE ARCHIVO NO ES UNA RUTA HTTP ─────────────────
    //
    // Tercer caso de la misma familia, y lo encontré preguntándole al propio
    // detector dónde coincidía en vez de seguir adivinando: `/audit` se daba
    // por mencionado por `import { getAuditQueue } from "../audit/…"`, que es
    // un archivo del frontend y no el módulo HTTP del servidor.
    //
    // Se descartan las líneas de `import` y los `require` de ruta relativa.
    // Lo que queda son las cadenas que viajan a la API, que es lo único que
    // cuenta como camino.
    .filter(l => !/^\s*import\b/.test(l) && !/require\(\s*["'`]\.\.?\//.test(l))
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

// Con LÍMITE al final del prefijo: `/audit` no se da por mencionado porque
// exista `/audits/`. Lo que cuenta es que el prefijo termine ahí o siga con
// algo que no sea una letra, un dígito, un guion o un guion bajo.
function mencionado(prefijo, codigo) {
  const esc = prefijo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // ─── GOS-279 · EL LÍMITE VA EN LOS DOS EXTREMOS ──────────────────────────
  //
  // La primera versión solo ponía límite al FINAL, y con eso `/audit` se daba
  // por mencionado por `/access/audit?limit=…`, que es otro módulo. Lo
  // descubrí al sabotear: quité las dos llamadas de verdad a `/audit` y el
  // detector siguió verde.
  //
  // Es el mismo defecto en espejo del que acabo de cerrar —`/audits/` por el
  // final— y la lección es la misma: un prefijo corto se esconde dentro de
  // cualquier ruta más larga que lo contenga, por delante o por detrás.
  //
  // Delante se exige que no venga pegado a una letra, un dígito, un guion o un
  // guion bajo; detrás, lo mismo. Las barras SÍ valen como límite: llamar
  // `/audit/export.csv` es llegar al módulo `/audit`.
  return new RegExp(`(?<![A-Za-z0-9_-])${esc}(?![A-Za-z0-9_-])`).test(codigo);
}

// Módulos que NO tienen pantalla en esta aplicación a propósito, con su motivo.
// Una exención sin explicación es la que nadie revisa.
const SIN_PANTALLA_A_PROPOSITO = {
  "/registration": "Es el registro PÚBLICO —pedir código, verificarlo, " +
    "reenviarlo— y lo llama el sitio web de GLV, no esta aplicación interna. " +
    "Una pantalla acá no tendría a quién servir: quien se registra todavía no " +
    "tiene usuario.",
};

test("ningún módulo montado queda sin una sola pantalla que lo llame", () => {
  const base = prefijos();
  assert.ok(Object.keys(base).length > 40,
    `solo se derivaron ${Object.keys(base).length} prefijos de server.js: si ` +
    `bajó tanto, la extracción dejó de reconocer la forma del archivo y este ` +
    `detector no mide nada`);

  const codigo = codigoDelFrontend();
  assert.ok(codigo.length > 100000,
    "no se leyó el frontend: sin él, todo saldría como inalcanzable");

  const huerfanos = [];
  for (const [archivo, prefijo] of Object.entries(base).sort()) {
    if (SIN_PANTALLA_A_PROPOSITO[prefijo]) continue;
    if (!mencionado(prefijo, codigo)) huerfanos.push(`${prefijo}  (routes/${archivo}.js)`);
  }

  assert.deepEqual(huerfanos, [],
    `hay módulo(s) montado(s) que NINGUNA pantalla llama. No es una función ` +
    `incompleta: es una función que no está, y su permiso concede algo a lo que ` +
    `nadie puede llegar.\n\nConstruya la pantalla, o nómbrelo en ` +
    `SIN_PANTALLA_A_PROPOSITO con su motivo:\n  ${huerfanos.join("\n  ")}`);
});

test("la exención exige motivo con sustancia", () => {
  for (const [prefijo, motivo] of Object.entries(SIN_PANTALLA_A_PROPOSITO)) {
    assert.ok(motivo && motivo.length > 40,
      `la exención de ${prefijo} no explica nada: «${motivo}»`);
  }
});

test("el detector no se deja engañar por un prefijo más largo ni por un comentario", () => {
  // Las dos formas que lo cegaron la primera vez, medidas en vez de prometidas.
  assert.equal(mencionado("/audit", 'apiFetch("/audits/3/items")'), false,
    "`/audits/` es otro módulo: no puede dar por mencionado a `/audit`");
  assert.equal(mencionado("/audit", 'apiFetch("/audit-items/9/evaluate")'), false);
  assert.equal(mencionado("/audit", 'request("GET", "/access/audit?limit=200")'), false,
    "`/access/audit` es otro módulo: el límite va también POR DELANTE, y sin " +
    "eso el detector seguía verde con las dos llamadas de verdad quitadas");
  assert.equal(mencionado("/audit", 'descargarArchivo("/audit/export.csv")'), true,
    "y llamar un subcamino SÍ es llegar al módulo");

  // Y una ruta de ARCHIVO no cuenta, aunque pase los dos límites.
  const conImport = sinComentarios(
    'import { getAuditQueue } from "../audit/AuditTrailEngine.js";\nconst x = 1;');
  assert.equal(mencionado("/audit", conImport), false,
    "un import de un archivo del frontend no es un camino al módulo HTTP");
  assert.equal(mencionado("/audit", 'apiFetch("/audit?limit=50")'), true,
    "y la mención de verdad sí cuenta");
  assert.equal(mencionado("/audit", 'useDatos("/audit")'), true);

  // Y los comentarios no cuentan: el filtro los quita antes.
  const conComentario = ["// GOS-50 construyó `GET /audit` y lo dejé sin pantalla",
                         "const x = 1;"].join("\n");
  const limpio = conComentario.split("\n")
    .filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  assert.equal(mencionado("/audit", limpio), false,
    "una mención en un comentario no es un camino");
});
