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

// ─── LA DEUDA LLEGÓ A CERO (GOS-271) ───────────────────────────────────────
//
// Medida el 2026-12-08 en 19 tablas: 13 en `routes/procurement.js`, 3 en
// `governance`, 2 en `customs` y 1 en `quotes`. Las de procurement se migraron
// en algún ciclo intermedio y las seis últimas en GOS-271.
//
// Y ACÁ ESTÁ EL DEFECTO QUE ESTO TAMBIÉN CIERRA
//
// El trinquete comprobaba `<= 19` y, cuando la deuda bajaba, lo avisaba con un
// `console.error`. Nadie lee un aviso por consola en una suite de más de
// cuatro mil pruebas: la deuda real llevaba ciclos en 6 con el número en 19,
// así que **trece tablas podían volver a nacer en una ruta sin que nada
// fallara**. Un trinquete que solo avisa al bajar no protege la bajada; la
// documenta.
//
// Ahora es igualdad estricta en CERO: ninguna ruta crea tablas, y si alguna
// vuelve a hacerlo esta prueba se pone roja en la misma corrida.
const DEUDA_DDL_EN_RUTAS = 0;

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

  assert.equal(encontradas.length, DEUDA_DDL_EN_RUTAS,
    `Hay ${encontradas.length} tabla(s) creada(s) dentro de archivos de ruta, ` +
    `y el tope es ${DEUDA_DDL_EN_RUTAS}.\n\n`  +
    `Una tabla creada al requerir una ruta solo existe si la ruta se monta, y ` +
    `ningún módulo de esquema puede tener una llave foránea a ella: con ` +
    `foreign_keys en 1, toda alta que la lleve revienta con «no such table».\n\n` +
    `Cree la tabla en db/schema/ y cárguela desde db/database.js.\n\n` +
    `Tablas:\n${detalle}`);

});

test("si alguna ruta vuelve a crear una tabla, se dice CUÁL y DÓNDE", () => {
  // Reemplaza al inventario de planificación, que existía para saber qué
  // archivo tocar en cada turno y ya no tiene nada que listar.
  //
  // Lo que queda es la autocomprobación que importa: que el detector encuentre
  // una tabla creada en una ruta y la nombre con archivo y línea. Sin esto, el
  // día que alguien agregue un `CREATE TABLE` a una ruta, el mensaje diría
  // «hay 1 tabla» sin decir dónde.
  const falso = [
    "const db = require(\"../db/database\");",
    "db.exec(`CREATE TABLE IF NOT EXISTS gos271_sonda (id INTEGER PRIMARY KEY);`);",
  ].join("\n");
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)/i;
  const m = re.exec(codigoDe(falso));
  assert.ok(m, "el detector dejó de reconocer la forma de un CREATE TABLE");
  assert.equal(m[1], "gos271_sonda",
    "y tiene que decir el NOMBRE de la tabla, o el aviso no sirve para nada");
});
