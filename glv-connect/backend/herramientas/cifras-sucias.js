"use strict";
// GOS-274 · Buscar cifras guardadas COMO TEXTO en columnas numéricas
//
// POR QUÉ ESTA HERRAMIENTA EXISTE
//
// SQLite tiene *afinidad* de tipos, no tipos. Una columna `REAL` acepta la
// cadena `'no-es-un-numero'` y la guarda **como texto**, sin error:
//
//   INSERT INTO t(x) VALUES ('no-es-un-numero')   →  typeof(x) = 'text'
//   INSERT INTO t(x) VALUES ('12.5')              →  typeof(x) = 'real'
//
// Por eso el defecto es intermitente: funciona con «12.5» y guarda basura con
// «12,5», que es lo que teclea una persona en Colombia. Es el mismo defecto que
// hizo que una TRM de 3.900 se leyera como 3,9 y el costeo entero saliera mil
// veces menor.
//
// El expediente de migración (4.9) midió **266 columnas con afinidad numérica
// en 86 tablas** —las de dinero, peso, flete y tarifa— y cero valores de texto
// en la base recién sembrada. Pero esa medición es de UNA sola vez: nada la
// mantiene, y no dice nada de la base de producción.
//
// Y ES OBLIGATORIO ANTES DE MIGRAR A POSTGRESQL: allí una columna
// `double precision` que reciba `'no-es-un-numero'` **aborta la transacción**.
// Una sola fila sucia entre 266 columnas hace que la importación falle a
// medias, con parte de los datos dentro.
//
// CÓMO SE USA
//
//   node herramientas/cifras-sucias.js                  # la base de esta sesión
//   DB_PATH=/ruta/produccion.sqlite node herramientas/cifras-sucias.js
//   node herramientas/cifras-sucias.js --ejemplos 5     # muestra filas sucias
//
// SOLO LEE. No corrige nada: corregir exige saber qué quiso decir cada valor
// —«12,5» puede ser doce con cinco o ciento veinticinco— y eso lo decide una
// persona mirando el documento, no un script adivinando.
//
// Devuelve 0 si está limpia y 1 si encontró algo, para poder usarla en un
// paso de despliegue.

const path = require("node:path");

// Las afinidades que CONVIERTEN una cadena numérica y guardan texto cuando no
// lo es. `TEXT` y `BLOB` quedan fuera: ahí el texto es lo correcto.
const AFINIDAD_NUMERICA = /^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|REAL|DOUBLE|FLOAT|NUMERIC|DECIMAL)/i;

function columnasNumericas(db, tabla) {
  return db.prepare(`PRAGMA table_info("${tabla}")`).all()
    .filter(c => AFINIDAD_NUMERICA.test(String(c.type || "")))
    .map(c => c.name);
}

function tablasReales(db) {
  return db.prepare(`SELECT name FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
     ORDER BY name`).all().map(r => r.name);
}

/**
 * Recorre toda la base buscando valores de tipo texto en columnas numéricas.
 * Devuelve `{ sucias, columnas, tablas }`: `sucias` es una fila por columna
 * con al menos un valor de texto.
 */
function buscarCifrasSucias(db, { ejemplos = 0 } = {}) {
  const sucias = [];
  let columnas = 0;
  const tablas = tablasReales(db);

  for (const t of tablas) {
    for (const c of columnasNumericas(db, t)) {
      columnas += 1;
      // `typeof()` es de SQLite y dice cómo está guardado el valor, no cómo se
      // declaró la columna. Es justamente la diferencia que importa.
      const n = db.prepare(
        `SELECT COUNT(*) n FROM "${t}" WHERE typeof("${c}") = 'text'`).get().n;
      if (!n) continue;

      const fila = { tabla: t, columna: c, filas: n };
      if (ejemplos > 0) {
        fila.ejemplos = db.prepare(
          `SELECT rowid AS fila, "${c}" AS valor FROM "${t}"
            WHERE typeof("${c}") = 'text' LIMIT ?`).all(ejemplos);
      }
      sucias.push(fila);
    }
  }
  return { sucias, columnas, tablas: tablas.length };
}

module.exports = { buscarCifrasSucias, columnasNumericas, AFINIDAD_NUMERICA };

// ─── Como programa ──────────────────────────────────────────────────────────
if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--ejemplos");
  const ejemplos = i >= 0 ? Math.max(1, Number(args[i + 1]) || 3) : 0;

  // Se abre la base DIRECTAMENTE y en solo lectura, sin cargar `db/database`:
  // cargar el módulo del sistema crearía tablas y correría migraciones sobre
  // la base de producción, que es lo último que debe hacer una herramienta de
  // diagnóstico.
  const Database = require("better-sqlite3");
  const ruta = process.env.DB_PATH || path.join(__dirname, "..", "db", "glvconnect.sqlite");
  let db;
  try {
    db = new Database(ruta, { readonly: true, fileMustExist: true });
  } catch (e) {
    console.error(`[cifras sucias] no se pudo abrir ${ruta} en solo lectura: ${e.message}`);
    process.exit(2);
  }

  const { sucias, columnas, tablas } = buscarCifrasSucias(db, { ejemplos });
  console.log(`[cifras sucias] base: ${ruta}`);
  console.log(`[cifras sucias] revisadas ${columnas} columnas numéricas en ${tablas} tablas`);

  if (!sucias.length) {
    console.log("[cifras sucias] limpia: ninguna cifra guardada como texto.");
    process.exit(0);
  }

  const total = sucias.reduce((s, x) => s + x.filas, 0);
  console.error(`[cifras sucias] ${sucias.length} columna(s) con ${total} valor(es) ` +
                `guardado(s) como TEXTO:`);
  for (const s of sucias) {
    console.error(`  ${s.tabla}.${s.columna}: ${s.filas} fila(s)`);
    for (const e of s.ejemplos || []) {
      console.error(`      fila ${e.fila}: ${JSON.stringify(e.valor)}`);
    }
  }
  console.error("");
  console.error("No se corrige automáticamente: «12,5» puede ser doce con cinco o");
  console.error("ciento veinticinco, y eso lo decide quien mire el documento.");
  console.error("En PostgreSQL cada uno de estos valores aborta la importación.");
  process.exit(1);
}
