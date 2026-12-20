"use strict";
// GOS-522c · La siembra sobrevive al SEGUNDO arranque, no solo al primero.
//
// EL DEFECTO QUE ESTA PRUEBA IMPIDE, Y LO COMETÍ DOS VECES
//
// Corregí el código del puerto de Santos con un `UPDATE … WHERE locode='BRSST'`
// a secas. Funcionó. En el SEGUNDO arranque tumbó el servidor:
//
//     SqliteError: UNIQUE constraint failed: op_ports.locode
//
// Porque la siembra de arriba volvía a insertar BRSST —ya no existía, así que
// `INSERT OR IGNORE` lo creaba de nuevo— y el `UPDATE` chocaba contra el único
// de BRSSZ.
//
// Antes, en GOS-504, puse una columna dentro de un `CREATE TABLE` en vez de una
// migración: también habría tumbado el servidor en el arranque siguiente.
//
// POR QUÉ `seed-idempotence` NO LO ATRAPA, Y NO ES SU CULPA
//
// Esa prueba hace `require("../db/database")` UNA VEZ. Un segundo `require`
// devuelve el módulo de la caché: la siembra no se vuelve a ejecutar. Mide que
// la siembra no duplique DENTRO de un arranque, que es otra cosa.
//
// Para ver el defecto hay que arrancar DOS PROCESOS contra el MISMO ARCHIVO de
// base, que es exactamente lo que hace el servidor al reiniciarse. Eso es lo
// que esta prueba hace.
//
// LO QUE AFIRMA:
//   1. el segundo arranque no revienta —el defecto exacto—;
//   2. ni el tercero, porque un error puede necesitar dos vueltas para salir;
//   3. y la tabla no CRECE entre arranques, que es la otra forma de romperse:
//      no reventar pero duplicar en cada reinicio hasta llenar el disco.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");

// Un archivo de verdad, no `:memory:`: en memoria cada proceso nace vacío y el
// defecto —que vive en el estado que QUEDA entre arranques— no puede aparecer.
const BASE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "siembra-")), "gos.db");

function arrancar() {
  // Un proceso nuevo cada vez: es lo que hace el servidor al reiniciarse, y lo
  // único que ejecuta la siembra de nuevo.
  const salida = execFileSync(process.execPath, ["-e", `
    const db = require(${JSON.stringify(path.join(RAIZ, "db", "database.js"))});
    const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    let filas = 0;
    for (const x of t) {
      try { filas += db.prepare("SELECT COUNT(*) n FROM " + x.name).get().n; } catch {}
    }
    console.log(JSON.stringify({ tablas: t.length, filas }));
  `], { env: { ...process.env, DB_PATH: BASE }, encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"], timeout: 120000 });

  const ultima = salida.trim().split("\n").filter(Boolean).pop();
  return JSON.parse(ultima);
}

test("el segundo arranque no revienta, y el tercero tampoco", () => {
  const uno = arrancar();
  assert.ok(uno.tablas > 50, `el primer arranque creó ${uno.tablas} tablas`);

  // ESTE es el defecto: el primero siempre pasa.
  const dos = arrancar();
  assert.equal(dos.tablas, uno.tablas, "el segundo arranque cambió las tablas");

  // Y el tercero, porque un defecto de estado puede necesitar dos vueltas para
  // salir: la primera deja la base en el estado que rompe a la siguiente.
  const tres = arrancar();
  assert.equal(tres.tablas, uno.tablas, "el tercer arranque cambió las tablas");
});

test("la siembra no CRECE entre arranques", () => {
  // La otra forma de romperse: no reventar, pero duplicar en cada reinicio
  // hasta llenar el disco. Un servidor que se reinicia a diario lo haría 365
  // veces al año sin que nadie lo note hasta que no hay espacio.
  const uno = arrancar();
  const dos = arrancar();
  const tres = arrancar();

  assert.equal(dos.filas, uno.filas,
    `la base creció de ${uno.filas} a ${dos.filas} filas en el segundo arranque`);
  assert.equal(tres.filas, uno.filas,
    `la base creció de ${uno.filas} a ${tres.filas} filas en el tercero`);
});
