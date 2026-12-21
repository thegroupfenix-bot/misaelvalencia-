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

  // ─── GOS-273 · EL INVENTARIO PASA A SER UN TRINQUETE POR NOMBRE ─────────
  //
  // Antes afirmaba `Array.isArray(enRiesgo)` —o sea, nada— y escribía la lista
  // por consola. Eso está honestamente etiquetado como «documenta, no falla»,
  // y es mejor que fingir protección. Pero una clave nueva en riesgo entraba
  // sin que nada avisara, y nadie lee una línea de consola entre más de cuatro
  // mil pruebas: es lo que dejó la deuda de DDL en rutas desactualizada seis
  // ciclos (GOS-271) y la de alcance heredado otros tantos (GOS-272).
  //
  // Ahora es una LISTA DE NOMBRES. Una clave nueva en riesgo pone la prueba
  // roja y hay que decidir: cerrarla con un índice parcial —como las cinco
  // contables de este ciclo— o agregarla a la lista con su motivo.
  //
  // Por qué lista y no número: con un número, cerrar una y abrir otra deja el
  // total igual y el cambio pasa inadvertido. Es la disciplina del resto de
  // los trinquetes de este repositorio.
  const CONOCIDAS = [
    // Cerradas con índice parcial en GOS-273: la empresa nunca es nula en la
    // práctica, pero «nunca debería» no es una garantía. El índice cierra el
    // caso de empresa nula sin reconstruir la tabla.
    // GOS-291 · Cerrada con los dos índices parciales de `clientAdvances`:
    // el anticipo del cliente es plata que entra y su código es su identidad.
    "client_advances: organization_id",
    "acc_accounts: organization_id",
    "acc_periods: organization_id",
    "acc_bank_accounts: organization_id",
    "acc_bank_statements: organization_id",
    // Un borrador de factura electrónica no tiene prefijo ni consecutivo
    // todavía: esa es la razón de que sean nulables, y la unicidad que importa
    // —dos documentos NUMERADOS con el mismo consecutivo— sí queda protegida
    // porque al numerar se llenan los dos.
    "fe_documents: prefix, consecutive",
    // Las demás son catálogos y enlaces donde el nulo significa «no aplica» y
    // no hay una segunda fila legítima que pueda chocar. Quedan nombradas para
    // que se revisen cuando le toque el turno a su módulo.
    "client_op_profiles: client_id",
    "mg_training_attendance: document_id",
    "agro_price_index: product_id",
    "vet_authorities: acronym",
    "destination_cert_requirements: species",
    "plant_registrations: destination_country",
    "prof_credentials: number",
    "pr_operation_dedications: user_id",
  ];

  const nuevas = enRiesgo.filter(x => !CONOCIDAS.includes(x));
  assert.deepEqual(nuevas, [],
    `hay clave(s) UNIQUE con una columna nullable que no estaban inventariadas:\n  ` +
    `${nuevas.join("\n  ")}\n\n` +
    `En SQLite dos NULL no chocan dentro de un UNIQUE, así que esa clave deja ` +
    `de proteger en cuanto una fila llegue sin ese dato. Ciérrela con un ` +
    `índice parcial (WHERE <col> IS NULL) o agréguela a CONOCIDAS con su ` +
    `motivo escrito.`);

  // Y la otra dirección: si una se cierra, hay que quitarla de la lista, o la
  // lista deja de decir la verdad.
  const yaNoAplican = CONOCIDAS.filter(x => !enRiesgo.includes(x));
  assert.deepEqual(yaNoAplican, [],
    `estas claves ya no tienen columnas nullable y siguen en CONOCIDAS: ` +
    `quítelas.\n  ${yaNoAplican.join("\n  ")}`);
});

test("la empresa nula no abre la puerta en las claves contables", () => {
  // EL AGUJERO, MEDIDO Y REPRODUCIBLE antes de cerrarlo: en SQLite dos NULL no
  // chocan dentro de un UNIQUE, así que metí dos cuentas bancarias con la
  // MISMA cuenta contable y empresa nula, y entraron las dos.
  //
  // Eso rompe en silencio la garantía en la que me apoyé en GOS-270: «una
  // cuenta contable pertenece a UNA sola cuenta bancaria» es de donde sale el
  // lado del banco en el asiento del extracto. Con dos, el asiento iría contra
  // una cuenta elegida al azar.
  // El `catch` DEVUELVE EL MOTIVO, no solo falso. La primera versión de esta
  // prueba se lo tragaba y la aserción decía «esperaba true, obtuvo false» sin
  // decir por qué: es el mismo silencio que esta sesión viene cerrando en el
  // código, cometido acá mismo.
  const entra = (sql, args) => {
    try { db.prepare(sql).run(...args); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  };

  // SIEMBRA SIN EMPRESA A PROPOSITO: esta prueba existe justamente para
  // demostrar que una fila sin empresa no abre la puerta. La primera tiene que
  // ENTRAR —cerrar la puerta no es cerrarla para todos— así que no puede ir
  // dentro de un `assert.throws`, que era la única exención que la detectora
  // de arneses tenía antes de GOS-273.
  const primera = entra(
    "INSERT INTO acc_bank_accounts (code,name,bank_name,currency,gl_account_code,active) VALUES (?,?,?,?,?,1)",
    ["GOS273-A", "A", "A", "COP", "GOS273-GL"]);
  assert.equal(primera.ok, true,
    `la primera cuenta sin empresa tiene que entrar —cerrar la puerta no es ` +
    `cerrarla para todos— y no entró: ${primera.error}`);

  // SIEMBRA SIN EMPRESA A PROPOSITO: la SEGUNDA cuenta sin empresa es el
  // intento que tiene que ser RECHAZADO. Lleva su propia marca y no la de doce
  // líneas arriba porque la ventana del detector es corta a propósito: una
  // exención que alcanza a lo que no nombró deja de ser revisable.
  assert.equal(entra(
    "INSERT INTO acc_bank_accounts (code,name,bank_name,currency,gl_account_code,active) VALUES (?,?,?,?,?,1)",
    ["GOS273-B", "B", "B", "COP", "GOS273-GL"]).ok, false,
    "dos cuentas bancarias sin empresa con la MISMA cuenta contable: eso es " +
    "lo que rompe el asiento del extracto");

  // SIEMBRA SIN EMPRESA A PROPOSITO: mismo motivo que arriba, para el catálogo
  // de cuentas.
  const cuenta = entra(
    "INSERT INTO acc_accounts (code,name,account_class,nature,level,postable) VALUES (?,?,?,?,?,1)",
    ["GOS273C", "Cuenta de prueba", "1", "DEBITO", 6]);
  assert.equal(cuenta.ok, true, `no entró la primera cuenta: ${cuenta.error}`);
  assert.equal(entra(
    "INSERT INTO acc_accounts (code,name,account_class,nature,level,postable) VALUES (?,?,?,?,?,1)",
    ["GOS273C", "Otra con el mismo código", "1", "DEBITO", 6]).ok, false,
    "dos cuentas con el mismo código y empresa nula partirían el libro mayor");
});

// ─── El caso concreto que estaba roto ───────────────────────────────────────

test("destination_cert_requirements tiene exactamente las filas sembradas", () => {
  const n = db.prepare("SELECT COUNT(*) n FROM destination_cert_requirements").get().n;
  // DIECISIETE destinos de mayoría musulmana × 2 esquemas, más China × 2, más
  // Israel × 2. Eran dieciséis hasta GOS-528, que agregó Argelia porque el
  // dueño la nombró por su nombre al contestar P2.
  //
  // El número va literal a propósito y NO se deriva de la lista sembrada:
  // derivarlo haría que la prueba pasara con cualquier contenido, y lo que
  // vigila es que la siembra no DUPLIQUE en cada arranque —tuvo 2.160 filas
  // donde debían haber 36—. El precio es que una fila agregada a propósito
  // obliga a subir este número en el mismo cambio, igual que el registro de
  // la puerta de calidad. Es el precio correcto.
  assert.equal(n, 38, `${n} filas: la siembra volvió a duplicar`);
});

test("species usa el centinela '*' y nunca NULL", () => {
  const nulos = db.prepare(
    "SELECT COUNT(*) n FROM destination_cert_requirements WHERE species IS NULL").get().n;
  assert.equal(nulos, 0,
    "un NULL aquí reactiva el defecto: la restricción UNIQUE deja de proteger");

  const todas = db.prepare(
    "SELECT COUNT(*) n FROM destination_cert_requirements WHERE species = '*'").get().n;
  assert.equal(todas, 38);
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
