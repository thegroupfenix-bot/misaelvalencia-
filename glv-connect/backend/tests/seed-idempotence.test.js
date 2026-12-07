"use strict";
// Idempotencia de la siembra, y la trampa de NULL en una restricción UNIQUE.
//
// Defecto encontrado el 2026-12-07 en `destination_cert_requirements`: la tabla
// tenía 2.160 filas donde debían haber 36, y crecía 36 más en cada arranque.
// Cada despliegue, cada reinicio del contenedor, cada corrida de pruebas.
//
// La causa no estaba en el código de siembra, que usaba `INSERT OR IGNORE`
// como corresponde. Estaba en el esquema:
//
//   UNIQUE(destination_country, species, scheme_code)   -- species nullable
//
// **En SQL, NULL no es igual a NULL.** Dos filas con `species IS NULL` no
// violan esa restricción, así que `INSERT OR IGNORE` nunca ve conflicto y
// siempre inserta. La restricción existe, se lee como si protegiera, y no
// protege nada.
//
// Estas pruebas no comprueban ese caso suelto: comprueban la CLASE. Siete
// tablas del sistema tienen una columna nullable dentro de una clave UNIQUE, y
// seis estaban vacías —el mismo defecto, solo que todavía sin datos—. La
// prueba las cubre todas y cubrirá las que se añadan.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-seed";

const db = require("../db/database");

// Extrae las claves UNIQUE declaradas en el CREATE TABLE.
function clavesUnique(sql) {
  const out = [];
  const re = /UNIQUE\s*\(([^)]*)\)/gi;
  let m;
  while ((m = re.exec(sql)) !== null) {
    out.push(m[1].split(",").map(c => c.trim()).filter(Boolean));
  }
  return out;
}

function tablasConUnique() {
  return db.prepare(`SELECT name, sql FROM sqlite_master
    WHERE type = 'table' AND sql LIKE '%UNIQUE(%' AND name NOT LIKE 'sqlite_%'`).all();
}

// ─── La prueba que cubre la clase ────────────────────────────────────────────

test("ninguna clave UNIQUE tiene duplicados, tratando NULL como igual a NULL", () => {
  // Es la comprobación que la restricción del esquema NO hace. Si una tabla
  // aparece aquí, su UNIQUE no está protegiendo lo que parece proteger.
  const problemas = [];

  for (const t of tablasConUnique()) {
    const cols = db.prepare(`PRAGMA table_info(${t.name})`).all();

    for (const claves of clavesUnique(t.sql)) {
      // Solo las claves cuyas columnas existen de verdad en la tabla: el
      // análisis del CREATE TABLE es textual y puede recoger otra cosa.
      if (!claves.every(k => cols.some(c => c.name === k))) continue;

      // COALESCE hace que NULL se compare igual a NULL, que es lo que la
      // restricción debería haber hecho.
      const expr = claves.map(k => `COALESCE(CAST(${k} AS TEXT), '\\u0000NULL')`).join(" || '|' || ");
      const dup = db.prepare(`
        SELECT COUNT(*) AS n FROM (
          SELECT ${expr} AS k, COUNT(*) AS c FROM ${t.name} GROUP BY k HAVING c > 1
        )`).get().n;

      if (dup > 0) {
        const total = db.prepare(`SELECT COUNT(*) n FROM ${t.name}`).get().n;
        problemas.push(`${t.name} [${claves.join(", ")}]: ` +
          `${dup} clave(s) repetida(s) sobre ${total} filas`);
      }
    }
  }

  assert.deepEqual(problemas, [],
    `claves UNIQUE con duplicados:\n  ${problemas.join("\n  ")}`);
});

test("las columnas nullable dentro de una clave UNIQUE quedan inventariadas", () => {
  // No es un fallo tenerlas: es un riesgo que conviene conocer. Mientras esa
  // columna no reciba NULL la restricción funciona; en cuanto lo reciba, deja
  // de proteger. Esta prueba no falla, documenta.
  //
  // La forma de quitar el riesgo es un centinela explícito, como el '*' de
  // destination_cert_requirements.species, en lugar de NULL.
  const enRiesgo = [];

  for (const t of tablasConUnique()) {
    const cols = db.prepare(`PRAGMA table_info(${t.name})`).all();
    for (const claves of clavesUnique(t.sql)) {
      if (!claves.every(k => cols.some(c => c.name === k))) continue;
      const nulas = claves.filter(k => {
        const c = cols.find(c => c.name === k);
        return c && !c.notnull && !c.pk;
      });
      if (nulas.length) enRiesgo.push(`${t.name}: ${nulas.join(", ")}`);
    }
  }

  // Se afirma que el inventario se puede construir, no que esté vacío.
  assert.ok(Array.isArray(enRiesgo));
  if (enRiesgo.length) {
    console.error(`[riesgo NULL-en-UNIQUE] ${enRiesgo.length} clave(s):\n  ` +
                  enRiesgo.join("\n  "));
  }
});

// ─── El caso concreto que estaba roto ───────────────────────────────────────

test("destination_cert_requirements tiene exactamente las filas sembradas", () => {
  const n = db.prepare("SELECT COUNT(*) n FROM destination_cert_requirements").get().n;
  // Dieciséis destinos de mayoría musulmana × 2 esquemas, más China × 2, más
  // Israel × 2.
  assert.equal(n, 36, `${n} filas: la siembra volvió a duplicar`);
});

test("species usa el centinela '*' y nunca NULL", () => {
  const nulos = db.prepare(
    "SELECT COUNT(*) n FROM destination_cert_requirements WHERE species IS NULL").get().n;
  assert.equal(nulos, 0,
    "un NULL aquí reactiva el defecto: la restricción UNIQUE deja de proteger");

  const todas = db.prepare(
    "SELECT COUNT(*) n FROM destination_cert_requirements WHERE species = '*'").get().n;
  assert.equal(todas, 36);
});

test("sembrar de nuevo la misma fila no la duplica", () => {
  // La comprobación directa de que la restricción ahora sí protege.
  const antes = db.prepare("SELECT COUNT(*) n FROM destination_cert_requirements").get().n;

  const ins = db.prepare(`INSERT OR IGNORE INTO destination_cert_requirements
    (destination_country, species, scheme_code, mandatory, verified, source, notes)
    VALUES (?,?,?,?,?,?,?)`);
  for (let i = 0; i < 5; i++) {
    ins.run("SA", "*", "HALAL", 1, 0, "repetido", null);
  }

  assert.equal(db.prepare("SELECT COUNT(*) n FROM destination_cert_requirements").get().n,
               antes, "cinco inserciones repetidas no deben añadir filas");
});

test("con NULL en lugar del centinela el defecto reaparece, y así se demuestra", () => {
  // Se reproduce en una tabla temporal para dejar constancia de por qué el
  // centinela es necesario. Si alguna vez alguien cambia '*' por NULL "porque
  // es más limpio", esta prueba explica qué se rompe.
  db.exec(`CREATE TEMP TABLE demo_null (a TEXT NOT NULL, b TEXT, c TEXT NOT NULL,
                                        UNIQUE(a, b, c))`);
  const ins = db.prepare("INSERT OR IGNORE INTO demo_null (a,b,c) VALUES (?,?,?)");

  for (let i = 0; i < 4; i++) ins.run("SA", null, "HALAL");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM demo_null").get().n, 4,
    "con NULL en la clave, INSERT OR IGNORE inserta cuatro veces");

  for (let i = 0; i < 4; i++) ins.run("SA", "*", "HALAL");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM demo_null WHERE b = '*'").get().n, 1,
    "con el centinela, inserta una sola vez");

  db.exec("DROP TABLE demo_null");
});

// ─── Catálogos: la siembra no debe duplicar nada ────────────────────────────

test("los catálogos sembrados no tienen códigos repetidos", () => {
  const catalogos = [
    ["meat_products", "code"],
    ["animal_species", "code"],
    ["product_catalog", "code"],
    ["country_catalog", "code"],
    ["modules", "code"],
    ["functions", "code"],
    ["sod_risks", "code"],
    ["export_cert_schemes", "scheme_code"],
    ["organizations", "code"],
    ["operation_stage_catalog", "stage_code"],
  ];

  for (const [tabla, col] of catalogos) {
    const existe = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(tabla);
    if (!existe) continue;

    const dup = db.prepare(`SELECT ${col} AS k, COUNT(*) c FROM ${tabla}
      GROUP BY ${col} HAVING c > 1`).all();
    assert.deepEqual(dup, [], `${tabla}.${col} tiene repetidos: ${JSON.stringify(dup)}`);
  }
});

test("el catálogo de carnes tiene las cinco especies con sus productos", () => {
  const porEspecie = db.prepare(`SELECT species, COUNT(*) n FROM meat_products
    WHERE active = 1 GROUP BY species ORDER BY species`).all();

  const esperado = { BOVINO: 30, BUFALINO: 17, OVINO: 14, POLLO: 18, PORCINO: 12 };
  for (const { species, n } of porEspecie) {
    assert.equal(n, esperado[species], `${species} tiene ${n} productos, se esperaban ${esperado[species]}`);
  }
  assert.equal(porEspecie.length, 5);
});
