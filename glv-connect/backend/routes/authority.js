"use strict";
// TEMIS — Autoridad y cadena de autorización.
//
// Dos ejes ortogonales. `requirePerm("authority", ...)` decide quién puede
// usar ESTA pantalla; la autoridad decide qué puede aprobar esa persona. Son
// cosas distintas y el servicio las mantiene separadas: alguien puede
// consultar el módulo sin poder decidir nada.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard, topeLimite, corrimiento } = require("./_helpers");
const au = require("../services/authority");
const tenant = require("../services/tenantScope");

// GOS-83 · El alcance por empresa. Misma forma `{ sql, params }` que el resto
// de las rutas, para que una tercera forma no sea por donde los filtros se
// desincronizan.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

const M = "authority";

router.use(authenticate);

// ─── Catálogo ────────────────────────────────────────────────────────────────

router.get("/catalog", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, authorities: db.prepare(
    "SELECT * FROM authorities WHERE active = 1 ORDER BY rank, code").all() });
}));

// Lo que puede autorizar quien pregunta. Sale del token, no de la URL: nadie
// consulta la autoridad de otro por esta vía.
router.get("/mine", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, authorities: au.authoritiesOf(req.user?.id) });
}));

router.get("/of/:userId", requirePerm(M, "CREAR"), guard((req, res) => {
  // Ver la autoridad ajena es parte de administrarla, así que exige CREAR.
  res.json({ ok: true, authorities: au.authoritiesOf(Number(req.params.userId),
    { requesterId: req.user?.id }) });
}));

// ─── Asignación ──────────────────────────────────────────────────────────────

// ─── GOS-106 · CONCEDER AUTORIDAD EXIGE APROBAR, NO CREAR ───────────────────
//
// Lo encontró el auditor de seguridad y lo verifiqué en vivo: con `CREAR`, el
// respaldo por nivel de `permissionAccess` concede la acción a TODO nivel ≥ 40,
// y el módulo `authority` está en nivel mínimo 40. Resultado medido: un AGENTE
// se concedía a sí mismo la autoridad de DIRECCIÓN —rango 90— con techo de
// 99.999 millones de pesos, y la fila quedaba con `granted_by` apuntándole a él
// mismo.
//
// Eso volvía DECORATIVO todo el sistema de topes: cada control de monto de GOS
// pregunta por la autoridad de quien aprueba, y si la autoridad se auto-concede
// el techo lo elige quien lo va a usar.
//
// `APROBAR` sube el respaldo por nivel a 70. No alcanza solo —por eso el
// servicio prohíbe además la auto-concesión y exige rango mayor— pero es la
// primera de las tres puertas y la más barata.
router.post("/grant", requirePerm(M, "APROBAR"), guard((req, res) => {
  // `grantedBy` va DESPUÉS del cuerpo: la identidad sale de la sesión y no se
  // puede sobrescribir desde el cuerpo, que es lo que `userId` sí hace a
  // propósito —se concede autoridad A alguien— y por eso el servicio comprueba
  // que ese alguien sea de la misma empresa.
  const r = au.grantAuthority({ ...req.body, grantedBy: req.user?.id });
  if (r.ok) audit(req, "AUTORIDAD_CONCEDIDA", "user_authorities", req.body?.userId,
                  { autoridad: req.body?.authorityCode, alcance: req.body?.scope,
                    techo: req.body?.limitMinor });
  send(res, r);
}));

router.post("/revoke", requirePerm(M, "ANULAR"), guard((req, res) => {
  // GOS-84 · Quién revoca, para que el servicio compruebe la empresa del
  // destinatario. Va después del cuerpo por la misma razón que en `grant`.
  const r = au.revokeAuthority({ ...(req.body || {}), revokedBy: req.user?.id });
  if (r.ok) audit(req, "AUTORIDAD_REVOCADA", "user_authorities", req.body?.userId,
                  { autoridad: req.body?.authorityCode, alcance: req.body?.scope });
  send(res, r);
}));

// ─── Delegación por turno ────────────────────────────────────────────────────

router.get("/delegations", requirePerm(M, "VER"), guard((req, res) => {
  // ─── GOS-84 · Acotado por empresa ──────────────────────────────────────
  //
  // Devolvía TODAS las delegaciones vivas del sistema, con los nombres de
  // quién cubre a quién y hasta cuándo. Eso es el organigrama de las otras
  // empresas del grupo y quién está de turno en cada una.
  //
  // La frontera se deduce del usuario que delega —`authority_delegations` no
  // tiene columna de empresa y no debe tenerla: la verdad vive en `users`—,
  // así que el filtro va sobre el JOIN con `f`, que es quien cede la
  // autoridad. El INNER JOIN sustituye al LEFT a propósito: una delegación
  // cuyo autor ya no existe no se puede atribuir a ninguna empresa, y
  // mostrarla sería mostrarla a todas.
  const f = filtro(req, "f");
  res.json({ ok: true, delegations: db.prepare(`
    SELECT d.*, f.name AS from_name, t.name AS to_name
      FROM authority_delegations d
      JOIN users f ON f.id = d.from_user_id
      LEFT JOIN users t ON t.id = d.to_user_id
     WHERE d.revoked_at IS NULL AND ${f.sql}
     ORDER BY d.valid_until DESC LIMIT ?`)
     .all(...f.params, topeLimite(req.query.limit)) });
}));

// Delegar lo PROPIO no necesita administrar autoridades: es el jefe que se va
// de turno. Delegar lo de otro sí, y el servicio lo impide igual porque nadie
// delega lo que no tiene.
router.post("/delegate", requirePerm(M, "CREAR"), guard((req, res) => {
  // ─── GOS-106 · SE DELEGA LO PROPIO, Y LO DICE EL SERVIDOR ─────────────────
  //
  // Esto leía `fromUserId` DEL CUERPO con el usuario de la sesión solo como
  // respaldo. El auditor de seguridad lo marcó: quien tenga la puerta puede
  // escribir el id de otra persona y delegarse a sí mismo la autoridad de ésa.
  // La fila queda marcada `delegated: 1`, igual que un turno legítimo, así que
  // es más sigilosa que la auto-concesión.
  //
  // Delegar es prestar LO PROPIO, así que quien delega es siempre el de la
  // sesión. Y si el cuerpo trae otro id, se RECHAZA en vez de ignorarlo: un
  // intento de mover privilegio que el sistema atiende en silencio es un
  // intento que nadie va a revisar.
  //
  // Delegar en nombre de otro —el jefe de vacaciones que deja a alguien al
  // frente— es una operación distinta, con su propia autorización, y no la
  // invento acá.
  if (req.body?.fromUserId !== undefined
      && Number(req.body.fromUserId) !== Number(req.user?.id)) {
    return res.status(403).json({ ok: false, error: "SOLO_SE_DELEGA_LO_PROPIO",
      detail: "Una delegación la hace quien tiene la autoridad, sobre su propia " +
              "autoridad. Para delegar en nombre de otra persona hace falta una " +
              "operación distinta, con su propia autorización." });
  }
  const fromUserId = req.user?.id;
  const r = au.delegate({ ...req.body, fromUserId, createdBy: req.user?.id });
  if (r.ok) audit(req, "AUTORIDAD_DELEGADA", "authority_delegations", r.id,
                  { de: fromUserId, a: req.body?.toUserId,
                    autoridad: req.body?.authorityCode, motivo: req.body?.reason });
  send(res, r);
}));

// ─── Solicitudes ─────────────────────────────────────────────────────────────

router.get("/requests", requirePerm(M, "VER"), guard((req, res) => {
  const { status, kind } = req.query;
  // GOS-83 · El listado va acotado por empresa. Antes devolvía las solicitudes
  // de autorización de todas: asunto, importe y estado de cada una.
  const f = filtro(req);
  const where = [f.sql];
  const args = [...f.params];
  if (status) { where.push("status = ?"); args.push(status); }
  if (kind)   { where.push("request_kind = ?"); args.push(kind); }
  // Se llama `whereSql` y no `w`: la detectora estricta exige que el SQL
  // interpole un fragmento cuyo nombre diga que ES el filtro. Un `${w}`
  // cualquiera podría ser cualquier cosa, y este repositorio ya pagó esa
  // lección con variables llamadas `w`, `propia` y `donde`.
  const whereSql = ` WHERE ${where.join(" AND ")}`;

  res.json({ ok: true,
    requests: db.prepare(`SELECT * FROM authorization_requests${whereSql}
      ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, topeLimite(req.query.limit), corrimiento(req.query.offset)),
    total: db.prepare(`SELECT COUNT(*) n FROM authorization_requests${whereSql}`).get(...args).n });
}));

// Lo que a quien pregunta le toca decidir. Es el "reporte obligado" que llega
// a quien tiene autoridad, y sale del token: nadie ve la bandeja de otro.
router.get("/pending", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, pending: au.pendingFor(req.user?.id) });
}));

router.get("/requests/:id", requirePerm(M, "VER"), guard((req, res) => {
  const d = au.dossier(Number(req.params.id), req.user?.id);
  if (!d) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, ...d });
}));

router.post("/requests", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = au.createRequest({ ...req.body, requestedBy: req.user?.id });
  if (r.ok) audit(req, "AUTORIZACION_SOLICITADA", "authorization_requests", r.id,
                  { code: r.request_code, tipo: req.body?.requestKind });
  send(res, r);
}));

router.post("/requests/:id/evidence", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = au.addEvidence({ ...req.body, requestId: Number(req.params.id),
                             userId: req.user?.id });
  if (r.ok) audit(req, "AUTORIZACION_SOPORTE", "authorization_evidence", r.id,
                  { solicitud: req.params.id, tipo: req.body?.kind });
  send(res, r);
}));

// Enviar es del solicitante, no de quien aprueba: por eso CREAR y no APROBAR.
router.post("/requests/:id/submit", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = au.submit({ requestId: Number(req.params.id), userId: req.user?.id });
  if (r.ok) audit(req, "AUTORIZACION_ENVIADA", "authorization_requests", req.params.id, null);
  send(res, r);
}));

// ─── Decidir ─────────────────────────────────────────────────────────────────
//
// Pide APROBAR del módulo Y la autoridad del paso. Lo primero dice que esta
// persona participa del flujo; lo segundo, que puede decidir ESTE caso. El
// servicio comprueba lo segundo y además que no sea su propia solicitud.
router.post("/requests/:id/decide", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = au.decide({ requestId: Number(req.params.id), userId: req.user?.id,
                        approve: req.body?.approve === true, note: req.body?.note });
  if (r.ok) audit(req, r.decision === "APROBADO" ? "AUTORIZACION_APROBADA"
                                                 : "AUTORIZACION_RECHAZADA",
                  "authorization_requests", req.params.id,
                  { estado: r.request_status, nota: req.body?.note });
  send(res, r);
}));

// ─── Vencimiento ─────────────────────────────────────────────────────────────
//
// El silencio no aprueba: escala o caduca. Se expone para poder dispararlo
// desde una tarea programada y para poder probarlo.
router.post("/sweep", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = au.sweepOverdue({ asOf: req.body?.asOf });
  if (r.escalados || r.caducados) {
    audit(req, "AUTORIZACION_BARRIDO", "authorization_steps", null,
          { escalados: r.escalados, caducados: r.caducados });
  }
  send(res, r);
}));

// ─── Lo autorizado contra lo ejecutado ───────────────────────────────────────

router.post("/requests/:id/verify", requirePerm(M, "VER"), guard((req, res) => {
  send(res, au.verifyPayload({ requestId: Number(req.params.id),
                               payload: req.body?.payload,
                               userId: req.user?.id }));
}));

module.exports = router;
