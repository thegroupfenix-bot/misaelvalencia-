"use strict";
// ─── GOS-246 · EL BUQUE GANADERO ENTRA AL CATÁLOGO DE TIPOS ─────────────────
//
// Respuesta del dueño a P31: «agrega los buques ganaderos, es indispensable
// como la mayoría de las empresas que prestan este servicio».
//
// El catálogo tenía diez tipos —granelero, portacontenedores, tanquero, carga
// general, refrigerado, RORO, LPG, LNG, offshore y «otro»— y ninguno es un
// buque ganadero. GLV embarca ganado en pie, así que hasta hoy había que
// registrar su propio buque como «refrigerado» o como «otro»:
//
//   · «refrigerado» es FALSO en el papel: un reefer transporta carne fría, no
//     animales vivos, y el tipo de buque es un dato que va al expediente que
//     se le muestra a la autoridad sanitaria del país de destino; y
//   · «otro» no se puede consultar: un listado por tipo no puede separar los
//     buques ganaderos de cualquier otra cosa que alguien haya metido ahí.
//
// POR QUÉ ESTO ES UNA RECONSTRUCCIÓN DE TABLA Y NO UN `ALTER`
//
// El tipo lo restringe un CHECK dentro del CREATE TABLE, y SQLite NO permite
// alterar un CHECK: no hay `ALTER TABLE ... DROP CONSTRAINT`. La única forma es
// el procedimiento que documenta SQLite: crear la tabla nueva, copiar los
// datos, borrar la vieja, renombrar y rehacer los índices.
//
// Y ES DELICADO, así que va con red:
//
//   · `vessels` tiene CUATRO tablas hijas —`vessel_documents`,
//     `charter_fixtures`, `vessel_voyages` y `charter_alerts`— y las claves
//     externas están ACTIVAS. Borrar la tabla con las llaves encendidas
//     rompería o arrastraría esas filas, así que se apagan durante la
//     reconstrucción, como manda el procedimiento;
//   · después se corre `PRAGMA foreign_key_check`, y si quedó UNA sola
//     referencia huérfana se deshace todo y la tabla vieja queda intacta. Más
//     vale quedarse sin el tipo nuevo que perder el registro de un buque; y
//   · es IDEMPOTENTE: si el CHECK ya tiene los tipos nuevos, no hace nada. Una
//     migración que se ejecuta en cada arranque tiene que poder correr mil
//     veces.
//
// POR QUÉ NO SE INVENTAN SUBTIPOS
//
// El comercio distingue el ganadero de cubierta abierta del de cubierta
// cerrada, y para algunos destinos no es un detalle. Pero cuál usa GLV, y si
// quiere separarlos en el catálogo, es dato suyo: acá se agrega el tipo que
// pidió y nada más. Partir el tipo en dos por mi cuenta obligaría a elegir por
// cada buque entre dos opciones que el dueño no pidió.

// Los tipos que se agregan. La lista está acá y en ningún otro sitio: el
// enrutador DERIVA los valores válidos del CHECK desde GOS-245, así que agregar
// uno acá lo hace aceptable en la API sin tocar ninguna ruta.
const TIPOS_NUEVOS = ["LIVESTOCK_CARRIER"];

function agregarTiposDeBuque(db, log = console.log) {
  const fila = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='vessels'").get();
  if (!fila || !fila.sql) return { hecho: false, motivo: "no existe la tabla vessels" };

  const faltan = TIPOS_NUEVOS.filter(t => !fila.sql.includes(`'${t}'`));
  if (!faltan.length) return { hecho: false, motivo: "el CHECK ya los tiene" };

  // El DDL nuevo sale del VIEJO, con la lista extendida. Escribir el CREATE
  // TABLE a mano acá sería una segunda copia del esquema, y una copia del
  // esquema se desfasa: la columna que alguien agregue mañana a `vessels`
  // desaparecería en la próxima reconstrucción, sin que nada avise.
  const re = /CHECK\(vessel_type IN \(([^)]*)\)\)/;
  const m = fila.sql.match(re);
  if (!m) return { hecho: false, motivo: "no se encontró el CHECK de vessel_type" };

  const listaNueva = `${m[1]},${faltan.map(t => `'${t}'`).join(",")}`;
  const ddlNuevo = fila.sql
    .replace(re, `CHECK(vessel_type IN (${listaNueva}))`)
    .replace(/CREATE TABLE\s+(?:"vessels"|vessels)/i, "CREATE TABLE vessels_nuevo");

  // Las columnas se copian POR NOMBRE y derivadas del esquema, no escritas a
  // mano, por el mismo motivo que el DDL.
  const cols = db.prepare("PRAGMA table_info(vessels)").all().map(c => c.name);
  const lista = cols.map(c => `"${c}"`).join(",");

  // Los índices propios de la tabla, para rehacerlos. Los automáticos
  // (`sqlite_autoindex_...`, que vienen del UNIQUE) los recrea el CREATE TABLE
  // solo, y tienen `sql` nulo: por eso se filtran.
  const indices = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='vessels' AND sql IS NOT NULL"
  ).all().map(r => r.sql);

  // `foreign_keys` se apaga FUERA de la transacción: dentro, SQLite ignora el
  // pragma en silencio, y entonces el DROP se haría con las llaves encendidas
  // —que es justo lo que esto evita—.
  const llavesAntes = db.pragma("foreign_keys", { simple: true });
  db.pragma("foreign_keys = OFF");
  try {
    db.exec("BEGIN");
    db.exec(ddlNuevo);
    db.exec(`INSERT INTO vessels_nuevo (${lista}) SELECT ${lista} FROM vessels`);
    db.exec("DROP TABLE vessels");
    db.exec("ALTER TABLE vessels_nuevo RENAME TO vessels");
    for (const ddl of indices) db.exec(ddl);

    // La red. Si la copia dejó una sola referencia huérfana, no se confirma.
    const huerfanas = db.pragma("foreign_key_check");
    if (huerfanas.length) {
      db.exec("ROLLBACK");
      log(`⚠ tipos de buque: la reconstrucción dejó ${huerfanas.length} ` +
          `referencia(s) huérfana(s); se deshizo y la tabla sigue como estaba`);
      return { hecho: false, motivo: "foreign_key_check falló" };
    }
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* ya estaba deshecha */ }
    // Un fallo acá NO puede impedir el arranque: sin el tipo nuevo el sistema
    // funciona igual que ayer. Se avisa fuerte y se sigue.
    log(`⚠ tipos de buque: no se pudo agregar ${faltan.join(", ")}: ${e.message}`);
    return { hecho: false, motivo: e.message };
  } finally {
    db.pragma(`foreign_keys = ${llavesAntes ? "ON" : "OFF"}`);
  }

  log(`✓ tipos de buque: agregado(s) ${faltan.join(", ")} al catálogo`);
  return { hecho: true, agregados: faltan };
}

module.exports = { agregarTiposDeBuque, TIPOS_NUEVOS };
