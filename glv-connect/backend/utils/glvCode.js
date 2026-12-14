const db = require("../db/database");
const consecutivo = require("../services/consecutivo");

function generateGlvCode(entityCode = "GLV-CO") {
  // GOS-64 · El año de la serie, del día de la OPERACIÓN y no del reloj del
  // proceso. En UTC, el 31 de diciembre después de las 19:00 de Bogotá el
  // reloj ya dice el año entrante: el consecutivo saldría en la serie del año
  // que viene y la que cierra quedaría con un hueco que nadie puede explicar.
  const year = consecutivo.anioDeLaSerie();
  const now  = new Date().toISOString().slice(0, 19).replace("T", " ");

  const result = db.transaction(() => {
    const row = db.prepare(
      "UPDATE glv_code_sequences SET last_seq = last_seq + 1, updated_at = ? WHERE entity_code = ? RETURNING last_seq"
    ).get(now, entityCode);
    if (!row) throw new Error(`Unknown entity_code: ${entityCode}`);
    return `${entityCode}-CLI-${year}-${String(row.last_seq).padStart(5, "0")}`;
  })();

  return result;
}

// ─── GOS-382 · LA SERIE PUBLICA, AQUI Y NO DENTRO DEL ENRUTADOR ──────────────
//
// Vive en este archivo y no en `routes/registration.js` por dos motivos, y el
// segundo me lo enseño un sabotaje propio en este mismo ciclo:
//
// 1 · Ya habia una funcion de codigo de cliente aca, con contador y exportada.
//     Tener otra adentro del enrutador es la redundancia que el dueno prohibio:
//     dos sitios donde manana alguien arregla uno solo.
//
// 2 · Mi primera version la dejo dentro del enrutador y escribi una prueba que
//     REPLICABA el consumo del contador en vez de llamar a la funcion. Saboteé
//     el codigo en las dos direcciones --volver a contar filas, y sembrar el
//     contador en cada alta-- y la prueba SIGUIO VERDE las dos veces, porque
//     estaba midiendo su propia copia. Es el pecado que este repositorio ya
//     tiene nombrado: una prueba que compara el codigo contra una copia del
//     codigo mide lo desactualizada que esta la copia.
//
//     Y mi diagnostico de ESE error tambien estaba mal: crei que la funcion no
//     se podia probar por vivir en el enrutador, y si se podia --estaba
//     exportada, y `tests/registration.test.js` ya la llamaba--. El problema no
//     era el sitio: era que yo no la importe. El sitio se cambia por el motivo
//     1, que es real.
//
// Que hace distinto a la serie publica: su clave es LA SERIE COMPLETA
// --`GLV-CL-2026`-- y no la entidad, porque la serie es por anio. Con una clave
// por entidad el contador seguiria subiendo en enero en vez de reiniciar, y el
// primer cliente del anio entrante saldria con el numero del anterior.
//
// Y el contador se SIEMBRA desde el maximo que ya existe la primera vez que se
// usa. Sin eso arrancaria en cero y los primeros codigos chocarian con clientes
// que ya estan. Es el paso que distingue una migracion de un reemplazo.
const INICIO_SERIE_PUBLICA = 2356;

function codigoDeClientePublico() {
  const year = consecutivo.anioDeLaSerie();
  const prefijo = `GLV-CL-${year}-`;
  const serie = `GLV-CL-${year}`;

  return db.transaction(() => {
    // Siembra idempotente: solo escribe si la fila no existe.
    if (!db.prepare("SELECT 1 FROM glv_code_sequences WHERE entity_code = ?").get(serie)) {
      const ultimo = db.prepare(
        "SELECT glv_code FROM clients WHERE glv_code LIKE ? ORDER BY glv_code DESC LIMIT 1"
      ).get(prefijo + "%");
      let desde = INICIO_SERIE_PUBLICA - 1;
      if (ultimo) {
        const n = parseInt(String(ultimo.glv_code || "").split("-").pop(), 10);
        if (!Number.isNaN(n)) desde = Math.max(desde, n);
      }
      db.prepare("INSERT OR IGNORE INTO glv_code_sequences (entity_code, last_seq) VALUES (?,?)")
        .run(serie, desde);
    }

    // El numero, atomico. `RETURNING` sobre el propio UPDATE es lo que impide
    // que dos altas simultaneas lean el mismo valor, que es la razon escrita en
    // `utils/docId.js`: «COUNT(*)+N no es seguro».
    const row = db.prepare(
      "UPDATE glv_code_sequences SET last_seq = last_seq + 1, updated_at = datetime('now') " +
      "WHERE entity_code = ? RETURNING last_seq").get(serie);
    if (!row) throw new Error(`No hay contador para la serie ${serie}`);
    return prefijo + String(row.last_seq).padStart(6, "0");
  })();
}

module.exports = { generateGlvCode, codigoDeClientePublico, INICIO_SERIE_PUBLICA };
