/**
 * Document ID generator — atomic SQLite sequence, injectable date for tests.
 * Format: {type}-GLV-{YYYY}-{NNN}
 *
 * Uses doc_id_sequences table to guarantee uniqueness under concurrent writes.
 * COUNT(*)+N is not safe: concurrent transactions can read the same count.
 */

// ─── GOS-381 · EL AÑO DE LA SERIE, DEL DÍA DE LA OPERACIÓN ───────────────────
//
// El defecto que cierra: el año salía de `getUTCFullYear()`, o sea del reloj del
// proceso. El repositorio ya resolvió esto en `services/consecutivo.js`, con el
// motivo escrito encima: «del día de la operación, no del reloj del proceso; es
// la única línea que de verdad importa de todo este archivo, y es la que estaba
// mal en diez sitios». Eran ONCE: este quedó afuera.
//
// Qué pasaba, con fecha exacta: el 31 de diciembre después de las 19:00 de
// Bogotá, en UTC el reloj ya dice el año entrante. Un documento emitido esa
// noche salía numerado en la serie del año que viene, Y LA SERIE QUE CIERRA
// QUEDABA CON UN HUECO que nadie puede explicar después. Alcanza a cotizaciones,
// proveedores, documentos y operaciones.
//
// Y había una prueba que EXIGÍA el defecto: afirmaba que `2027-01-01T00:00:00Z`
// --que es el 31 de diciembre a las 19:00 en Bogotá-- debía numerar en 2027. Se
// dio vuelta con su motivo adentro, conservando lo que sí defendía: que el año no
// esté escrito fijo y que la fecha inyectada se respete.
//
// Por qué `diaLocalDe` y no `anioDeLaSerie()` directo: esa función lee el día de
// hoy e ignoraría la fecha inyectada, dejando la función imposible de probar en
// el límite --que es justo donde falla--. `diaLocalDe` convierte el instante
// recibido al día de la operación, así que la inyección sigue sirviendo.
const fecha = require("./fechaLocal");

function genId(type, db, now = new Date()) {
  const dia = fecha.diaLocalDe(now instanceof Date ? now.toISOString() : now);
  const year = Number(String(dia).slice(0, 4));
  if (!Number.isInteger(year)) {
    // Una fecha ilegible no se degrada en silencio a un año cualquiera: un
    // consecutivo con el año equivocado es peor que una alta que no ocurre.
    throw new Error(`Fecha ilegible para el año de la serie: ${now}`);
  }

  const result = db.transaction(() => {
    const row = db.prepare(
      "UPDATE doc_id_sequences SET last_seq = last_seq + 1 WHERE type = ? RETURNING last_seq"
    ).get(type);
    if (!row) throw new Error(`Unknown document type for sequence: ${type}. Expected SCO, FCO or SPA.`);
    return `${type}-GLV-${year}-${String(row.last_seq).padStart(3, "0")}`;
  })();

  return result;
}

module.exports = { genId };
