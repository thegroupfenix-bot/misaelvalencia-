"use strict";
// GOS-88 · Trinquete: el esquema no se crea dentro de un archivo de ruta.
//
// EL DEFECTO, MEDIDO, Y ME COSTÓ DOS TROPIEZOS EN UN DÍA
//
// Diecinueve tablas de este sistema se crean con un `db.exec` DENTRO de un
// archivo de ruta, al requerirlo. Eso tiene tres consecuencias, y las tres
// aparecieron hoy:
//
//   1. El esquema solo existe si la ruta se monta. La forma de la base pasa a
//      depender del enrutamiento.
//
//   2. Ningún módulo de esquema puede tener una llave foránea a esas tablas:
//      al cargar el esquema todavía no existen. Con `foreign_keys` en 1, toda
//      alta que la lleve revienta con «no such table», que es un error que no
//      dice nada de su causa. Me pasó con `supplier_applications`, y la moví.
//
//   3. Y cuando NO se puede mover en el mismo commit —`purchase_orders`, que
//      es de otro módulo— la comprobación de integridad tiene que bajar al
//      servicio, donde es más débil: una carga de datos la salta.
//
// POR QUÉ ESTO ES UN TRINQUETE Y NO UNA MIGRACIÓN
//
// Mover diecinueve tablas de cuatro módulos ajenos dentro del commit de otra
// cosa es cómo se rompe lo que funciona. El trinquete impide que crezcan y
// deja la lista escrita para que la migración se haga por módulo, a propósito,
// con las pruebas de ese módulo delante.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RUTAS = path.join(__dirname, "..", "routes");

// Las líneas de comentario se blanquean, no se quitan: quitarlas desalinea los
// números de línea, y un `CREATE TABLE` citado en una nota no es un DDL.
const codigoDe = (src) => src.split("\n")
  .map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");

function tablasCreadasEnRutas() {
  const out = [];
  for (const f of fs.readdirSync(RUTAS).filter(x => x.endsWith(".js"))) {
    const codigo = codigoDe(fs.readFileSync(path.join(RUTAS, f), "utf8"));
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)/gi;
    let m;
    while ((m = re.exec(codigo))) {
      out.push({ archivo: `routes/${f}`, tabla: m[1],
                 linea: codigo.slice(0, m.index).split("\n").length });
    }
  }
  return out;
}

// ─── LA DEUDA, MEDIDA EL 2026-12-08 ────────────────────────────────────────
//
//   routes/procurement.js  13   compras: artículos, bodegas, solicitudes,
//                               órdenes y existencias
//   routes/governance.js    3
//   routes/customs.js       2
//   routes/quotes.js        1
//
// BAJARLO ES LO QUE PROTEGE LA BAJADA. Si no se baja, puede volver a crecer
// hasta el viejo tope sin que nada falle: es la misma disciplina del trinquete
// de alcance heredado y del de endpoints sin pantalla.
const DEUDA_DDL_EN_RUTAS = 19;

test("el detector reconoce un DDL en un archivo de ruta", () => {
  // Autocomprobación: la forma exacta que tenía `routes/suppliers.js` antes de
  // que GOS-86 moviera su tabla al esquema.
  const comoEstaba = `
db.exec(\`
  CREATE TABLE IF NOT EXISTS supplier_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT
  );
\`);`;
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)/i;
  assert.equal(re.exec(codigoDe(comoEstaba))?.[1], "supplier_applications");
});

test("un CREATE TABLE citado en un comentario no cuenta", () => {
  const enComentario = `
// Esta tabla se creaba acá con un CREATE TABLE IF NOT EXISTS supplier_applications
// y pasó al esquema.`;
  assert.equal(/CREATE\s+TABLE/i.test(codigoDe(enComentario)), false);
});

test("el esquema creado en rutas no crece", () => {
  const encontradas = tablasCreadasEnRutas();
  const detalle = encontradas
    .map(t => `  ${t.archivo}:${t.linea}  ${t.tabla}`).join("\n");

  assert.ok(encontradas.length <= DEUDA_DDL_EN_RUTAS,
    `El esquema creado dentro de archivos de ruta subió de ` +
    `${DEUDA_DDL_EN_RUTAS} a ${encontradas.length}.\n\n` +
    `Una tabla creada al requerir una ruta solo existe si la ruta se monta, y ` +
    `ningún módulo de esquema puede tener una llave foránea a ella: con ` +
    `foreign_keys en 1, toda alta que la lleve revienta con «no such table».\n\n` +
    `Cree la tabla en db/schema/ y cárguela desde db/database.js.\n\n` +
    `Tablas:\n${detalle}`);

  if (encontradas.length < DEUDA_DDL_EN_RUTAS) {
    console.error(`[ddl en rutas] la deuda bajó a ${encontradas.length}. ` +
      `Actualizar DEUDA_DDL_EN_RUTAS en este archivo, o la bajada deja de ` +
      `protegerse.`);
  }
});

test("el inventario nombra los módulos que faltan por migrar", () => {
  // Sirve para planificar: dice qué archivo tocar cuando le toque el turno a
  // cada módulo, sin tener que volver a buscarlos.
  const porArchivo = new Map();
  for (const t of tablasCreadasEnRutas()) {
    porArchivo.set(t.archivo, (porArchivo.get(t.archivo) || 0) + 1);
  }
  assert.ok(porArchivo.size > 0, "si llegó a cero, borre este archivo entero");
  console.error("[ddl en rutas] módulos por migrar:\n  " +
    [...porArchivo.entries()].sort((a, b) => b[1] - a[1])
      .map(([a, n]) => `${a} (${n})`).join("\n  "));
});
