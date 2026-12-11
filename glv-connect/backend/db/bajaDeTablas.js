"use strict";
// ─── GOS-222 · P1 · La baja de tablas duplicadas en desuso ───────────────────
//
// El dueño autorizó borrar cinco tablas que quedaron de un diseño anterior y
// cuyo reemplazo ya está en producción:
//
//   delegations        → authority_delegations (vence por fecha, con pantalla)
//   user_roles         → el acceso es por módulo concedido a la persona
//   role_group_members → idem
//   workflow_templates → authorization_steps
//   workflow_steps     → authorization_steps
//   ct_connectors      → la cola de documentos_rndc
//
// LA GUARDA, Y POR QUÉ NO ES EXCESO DE CELO
//
// Medí cero filas en la base de ESTA sesión, que es efímera y no es el servidor
// del grupo. Si allá alguna tiene filas, un DROP las borra sin preguntar y no
// hay vuelta atrás. Así que se da de baja SOLO la que está vacía, y la que
// tenga filas sobrevive y lo dice en el arranque.
//
// Es la diferencia entre «autorizado a borrar lo que no se usa» y «autorizado a
// borrar datos»: el dueño dijo lo primero.
//
// Está en su propio archivo y exportada para que la guarda tenga prueba. Una
// guarda sin prueba es una intención.

// El orden importa: la hija ANTES de la madre, o la clave foránea impide la
// baja de `workflow_templates`.
const DUPLICADAS = [
  "delegations",
  "user_roles",
  "role_group_members",
  "workflow_steps",
  "workflow_templates",
  "ct_connectors",
];

function darDeBajaDuplicadas(db, tablas = DUPLICADAS, log = console) {
  const resultado = { bajadas: [], conservadas: [], ausentes: [], fallidas: [] };

  for (const t of tablas) {
    try {
      const existe = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
      if (!existe) { resultado.ausentes.push(t); continue; }

      // ALCANCE GLOBAL A PROPOSITO: cuenta-si-hay-algo-de-cualquiera
      //
      // Acá no va filtro de empresa, y el detector de tabla interpolada tiene
      // razón en exigir el motivo: lo que se pregunta es «¿esta tabla que voy a
      // dar de baja tiene ALGUNA fila, de cualquier empresa?». Acotarlo por
      // empresa sería peor que no preguntar: daría de baja una tabla con datos
      // de otra empresa porque la mía la tiene vacía.
      const n = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
      if (n > 0) {
        resultado.conservadas.push({ tabla: t, filas: n });
        log.error?.(`[DB] NO se dio de baja '${t}': tiene ${n} fila(s). Se ` +
          `autorizó dar de baja tablas EN DESUSO, no borrar datos. Revísela.`);
        continue;
      }

      db.exec(`DROP TABLE IF EXISTS ${t}`);
      resultado.bajadas.push(t);
      log.log?.(`[DB] GOS-222 · tabla duplicada en desuso dada de baja: ${t}`);
    } catch (e) {
      resultado.fallidas.push({ tabla: t, error: e.message });
      log.error?.(`[DB] no se pudo dar de baja '${t}': ${e.message}`);
    }
  }

  return resultado;
}

module.exports = { DUPLICADAS, darDeBajaDuplicadas };
