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

module.exports = { generateGlvCode };
