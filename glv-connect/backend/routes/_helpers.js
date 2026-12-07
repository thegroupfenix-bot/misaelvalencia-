"use strict";
// Andamiaje común de las rutas de módulo.
//
// Existe porque ocho rutas repetían las mismas doce líneas: envolver la
// respuesta, registrar en auditoría, y traducir el `{ ok: false, error }` que
// devuelven los servicios a un código HTTP. Repetirlo ocho veces no solo es
// ruido: hace que una de las ocho acabe respondiendo distinto a las demás.

const db = require("../db/database");

const ok  = (res, d = {}) => res.json({ ok: true, ...d });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La auditoría nunca bloquea una operación: va en try/catch silencioso.
function audit(req, action, entity, id, details) {
  try {
    db.prepare(`INSERT INTO audit_log (action, entity, entity_id, user_id, details, ip)
                VALUES (?,?,?,?,?,?)`)
      .run(action, entity, String(id ?? ""), req.user?.id ?? null,
           details ? JSON.stringify(details) : null,
           (req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim());
  } catch { /* la auditoría nunca bloquea */ }
}

// Los servicios devuelven `{ ok: false, error, detail }` cuando una regla de
// negocio bloquea. Eso es un 409, no un 400: la petición estaba bien formada,
// lo que no se puede es ejecutarla en el estado actual. Distinguirlo importa
// porque el cliente reintenta un 400 corrigiendo datos y un 409 no.
const CONFLICT = new Set([
  "EVIDENCIA_FALTANTE", "ETAPA_NO_COMPLETA", "SELF_CLOSE_FORBIDDEN",
  "HALAL_KOSHER_EXCLUYENTES", "PLANTA_SIN_REGISTRO", "REGISTRO_VENCIDO",
  "REGISTRO_NO_VIGENTE", "ESPECIE_NO_AUTORIZADA", "CERTIFICADO_VENCIDO",
  "CERTIFICADORA_NO_ACEPTADA", "ACEPTACION_NO_CARGADA", "ACEPTACION_VENCIDA",
  "INVALID_TRANSITION", "TRANSICION_INVALIDA", "ALREADY_NUMBERED",
  "RESOLUTION_EXHAUSTED", "OPERACION_CERRADA", "NOT_FOUND",
]);

// Envuelve un resultado de servicio en una respuesta HTTP.
function send(res, result) {
  if (!result || typeof result !== "object") return ok(res, { result });
  if (result.ok === false) {
    const status = result.error === "NOT_FOUND" ? 404
                 : CONFLICT.has(result.error) ? 409
                 : 400;
    return res.status(status).json(result);
  }
  return res.json(result.ok === true ? result : { ok: true, ...result });
}

// Atrapa el error de un manejador en lugar de dejar caer el proceso. Un fallo
// en un módulo no debe tumbar el servidor con los otros siete dentro.
function guard(fn) {
  return (req, res, next) => {
    try {
      const r = fn(req, res, next);
      if (r && typeof r.catch === "function") r.catch(next);
    } catch (e) {
      next(e);
    }
  };
}

module.exports = { ok, bad, audit, send, guard, CONFLICT };
