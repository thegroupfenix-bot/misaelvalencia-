"use strict";
// ─── GOS-137 · LA GENERALIZACIÓN QUE GOS-96 DEJÓ ANOTADA ────────────────────
//
// POR QUÉ EXISTE: LA TERCERA VEZ DEL MISMO DEFECTO
//
// GOS-96 encontró una pantalla que leía `status` donde la API devuelve
// `lifecycle_status`: el botón de emitir no aparecía NUNCA. Dejó una prueba
// para UNA pantalla y escribió que la versión general «es lo que de verdad hace
// falta y es un trabajo aparte».
//
// Hoy apareció la tercera: la tabla «Anticipos por transportadora» de
// `ModulePanels.jsx` leía `carrier_nit`, `carrier_name`, `advance_total`,
// `settled_total` y `balance`, y la API devolvía `carrier`, `total`, `settled`
// y `pending`. CINCO columnas en blanco, entre ellas el saldo —la cifra con la
// que alguien le cobra a un transportador— y la tabla parecía funcionar porque
// la columna del conteo sí coincidía de nombre.
//
// Un nombre de campo equivocado no produce error, ni excepción, ni registro:
// en JavaScript da `undefined`, y una columna vacía se parece lo bastante a
// «todavía no hay datos» como para que nadie sospeche.
//
// CÓMO FUNCIONA, Y QUÉ NO PRETENDE
//
// Las tablas de `ModulePanels.jsx` tienen una forma legible por máquina:
//
//   <Lista filas={<ident>.datos?.<clave>} cols={[["campo", "Título"], ...]} />
//
// y el identificador viene de un `const <ident> = useDatos("<ruta>")`. Con eso
// se resuelve qué ruta alimenta cada tabla, se llama de verdad y se comprueba
// que cada campo exista en la respuesta.
//
// LO QUE NO CUBRE, DICHO EN VOZ ALTA PARA QUE NO PAREZCA MÁS DE LO QUE ES:
//
//   · solo `ModulePanels.jsx`, que es donde vivió el defecto de hoy;
//   · solo las tablas cuya ruta es literal: las que la arman con `${...}`
//     quedan fuera y se CUENTAN, para que el hueco se vea;
//   · una colección vacía no puede demostrar que un campo exista, así que esas
//     tablas se saltan y también se cuentan. Saltarlas en silencio sería la
//     clase de prueba que aprueba todo.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tablas-campos";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("tablas_admin", "SUPER_ADMIN");

const PANEL = path.join(__dirname, "..", "..", "frontend", "src",
                        "components", "ModulePanels.jsx");

// Los comentarios se BLANQUEAN y no se borran: este repositorio ya pagó seis
// veces el corrimiento de líneas, y además el panel CITA nombres de campo en
// los comentarios que explican defectos viejos.
function sinComentarios(fuente) {
  return fuente.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function tablasDelPanel() {
  const fuente = sinComentarios(fs.readFileSync(PANEL, "utf8"));
  const rutaDe = new Map();
  for (const m of fuente.matchAll(/const\s+(\w+)\s*=\s*useDatos\(\s*[`"']([^`"'),]+)/g)) {
    rutaDe.set(m[1], m[2]);
  }

  const tablas = [];
  for (const m of fuente.matchAll(/<Lista\s+filas=\{([^}]+)\}\s*cols=\{\[([\s\S]*?)\]\}/g)) {
    const fuenteDatos = /(\w+)\.datos\?\.(\w+)/.exec(m[1]);
    if (!fuenteDatos) continue;
    const [, ident, clave] = fuenteDatos;
    if (!rutaDe.has(ident)) continue;
    const campos = [...m[2].matchAll(/\[\s*"([a-z_][a-z0-9_]*)"\s*,/g)].map(x => x[1]);
    if (!campos.length) continue;
    tablas.push({ ruta: rutaDe.get(ident), clave, campos: [...new Set(campos)] });
  }
  return tablas;
}

describe("Las tablas del panel leen campos que la API devuelve", () => {

test("la extracción reconoce la forma del archivo", () => {
  // El piso de todo lo demás. Si el panel cambia de forma y la extracción deja
  // de encontrar tablas, la comprobación de abajo pasaría vacía y aprobaría
  // todo: es la tercera prueba vacua que este proyecto habría tenido.
  const tablas = tablasDelPanel();
  assert.ok(tablas.length >= 10,
    `solo se resolvieron ${tablas.length} tablas del panel. Si la forma del ` +
    `archivo cambió, hay que arreglar la extracción antes de creerle a esta prueba.`);
});

test("cada campo que una tabla lee existe en la respuesta de SU ruta", async () => {
  const tablas = tablasDelPanel();
  const faltantes = [];
  const saltadas = [];
  let comprobadas = 0;

  for (const t of tablas) {
    if (t.ruta.includes("${")) { saltadas.push(`${t.ruta} (ruta armada)`); continue; }
    const r = await call("GET", t.ruta, { token: ADMIN.token });
    if (r.status !== 200) { saltadas.push(`${t.ruta} (HTTP ${r.status})`); continue; }
    const filas = r.body?.[t.clave];
    if (!Array.isArray(filas) || !filas.length) {
      saltadas.push(`${t.ruta} -> ${t.clave} (sin filas)`);
      continue;
    }
    comprobadas++;
    for (const campo of t.campos) {
      // `in` y no una comparación de valor: un campo presente con valor nulo SÍ
      // existe, y exigirle valor convertiría «este dato no aplica» en defecto.
      if (!filas.some(f => f && Object.prototype.hasOwnProperty.call(f, campo))) {
        faltantes.push(`${t.ruta} -> ${t.clave}: la tabla lee «${campo}» y la ` +
                       `respuesta no lo trae`);
      }
    }
  }

  assert.ok(comprobadas >= 5,
    `solo se comprobaron ${comprobadas} tablas de ${tablas.length}; el resto se ` +
    `saltó:\n  ${saltadas.join("\n  ")}\n\nCon tan pocas, esta prueba no está ` +
    `midiendo lo que dice medir.`);

  assert.deepEqual(faltantes, [],
    "Estas tablas del panel leen campos que su API no devuelve, así que esas " +
    "columnas salen EN BLANCO sin error ni registro:\n  " + faltantes.join("\n  ") +
    "\n\nEs el defecto de GOS-96 y el de los anticipos por transportadora: " +
    "una columna vacía se parece a «todavía no hay datos» y nadie sospecha." +
    `\n\n(Se saltaron ${saltadas.length}: ${saltadas.join("; ")})`);
});

});
