"use strict";
// ATENEA — Núcleo de gestión: ISO 9001, auditoría interna e indicadores.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard, topeLimite } = require("./_helpers");
const fecha = require("../utils/fechaLocal");
const mc = require("../services/managementCore");
const ec = require("../services/entityCreate");

const M = "management";

router.use(authenticate);

// ─── Documentos del sistema de gestión ───────────────────────────────────────
router.get("/documents", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, documents: db.prepare(
    "SELECT * FROM mg_documents ORDER BY code").all() });
}));

router.post("/documents", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createMgDocument(req.body, req.user?.id);
  if (r.ok) audit(req, "MG_DOCUMENTO_CREADO", "mg_documents", r.id, { code: req.body?.code });
  send(res, r);
}));

router.get("/documents/:id/current", requirePerm(M, "VER"), guard((req, res) => {
  const v = mc.currentVersion(Number(req.params.id));
  if (!v) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, version: v });
}));

// Quien redacta no aprueba: el rol sale del token, no del cuerpo.
router.post("/versions/:id/approve", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = mc.approveVersion({ ...req.body, versionId: Number(req.params.id),
                                userId: req.user?.id, userRole: req.user?.role });
  if (r.ok) audit(req, "MG_VERSION_APROBADA", "mg_document_versions", req.params.id, null);
  send(res, r);
}));

// ─── Auditoría interna ───────────────────────────────────────────────────────
router.get("/audits", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, audits: db.prepare("SELECT * FROM mg_audits ORDER BY id DESC").all() });
}));

router.post("/audits", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createAudit(req.body, req.user?.id);
  if (r.ok) audit(req, "MG_AUDITORIA_CREADA", "mg_audits", r.id, { code: r.audit_code });
  send(res, r);
}));

router.get("/audits/:id/summary", requirePerm(M, "VER"), guard((req, res) => {
  send(res, mc.auditSummary(Number(req.params.id)));
}));

router.post("/audits/:id/checklist", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = mc.buildChecklist({ ...req.body, auditId: Number(req.params.id) });
  if (r.ok) audit(req, "MG_LISTA_GENERADA", "mg_audits", req.params.id, null);
  send(res, r);
}));

// ─── Hallazgos ───────────────────────────────────────────────────────────────
// GOS-43 · El LISTADO de hallazgos no existía: solo el resumen con los conteos.
//
// O sea que se veía «3 hallazgos vencidos» y no se podía abrir ninguno. Cerrar
// un hallazgo exige causa raíz, acción correctiva y verificación de eficacia, y
// nada de eso se podía ni leer ni escribir desde la pantalla.
//
// Trae lo que FALTA para poder cerrarlo. Es la pregunta que hace quien va a
// cerrarlo, y calcularla acá evita que la pantalla la adivine o que la persona
// lo intente y reciba un error que ya se sabía.
router.get("/findings", requirePerm(M, "VER"), guard((req, res) => {
  const { status, limit = 100 } = req.query;
  const extra = status ? " WHERE f.status = ?" : "";
  const args = status ? [status] : [];
  const filas = db.prepare(`SELECT f.*, u.name AS responsible_name
      FROM mg_findings f LEFT JOIN users u ON u.id = f.responsible_id${extra}
     ORDER BY f.status, f.due_date IS NULL, f.due_date, f.id DESC
     LIMIT ?`).all(...args, topeLimite(limit));

  const hoy = fecha.hoy();
  res.json({ ok: true, findings: filas.map(f => ({
    ...f,
    vencido: f.status !== "CERRADO" && f.due_date &&
             String(f.due_date).slice(0, 10) < hoy,
    falta_para_cerrar: f.status === "CERRADO" ? [] : [
      !f.root_cause && "causa raíz",
      !f.corrective_action && "acción correctiva",
      "verificación de eficacia",
    ].filter(Boolean),
  })) });
}));

router.get("/findings/overview", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, ...mc.findingsOverview() });
}));

router.post("/findings", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createFinding(req.body, req.user?.id);
  if (r.ok) audit(req, "MG_HALLAZGO_ABIERTO", "mg_findings", r.id,
                  { code: r.finding_code, tipo: req.body?.finding_type });
  send(res, r);
}));

// Un hallazgo no se cierra sin verificación de eficacia: cerrarlo con la
// acción ejecutada pero sin comprobar que sirvió es como no cerrarlo.
router.post("/findings/:id/close", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = mc.closeFinding({ ...req.body, findingId: Number(req.params.id),
                              userId: req.user?.id, userRole: req.user?.role });
  if (r.ok) audit(req, "MG_HALLAZGO_CERRADO", "mg_findings", req.params.id, null);
  send(res, r);
}));

// ─── Indicadores ─────────────────────────────────────────────────────────────
router.get("/indicators", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, indicators: db.prepare(
    "SELECT * FROM mg_indicators ORDER BY code").all() });
}));

router.post("/indicators/:id/record", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = mc.recordIndicator({ ...req.body, indicatorId: Number(req.params.id),
                                 userId: req.user?.id });
  if (r.ok) audit(req, "MG_INDICADOR_REGISTRADO", "mg_indicator_results", r.id,
                  { period: req.body?.period });
  send(res, r);
}));

router.get("/trainings/:id/coverage", requirePerm(M, "VER"), guard((req, res) => {
  send(res, mc.trainingCoverage(Number(req.params.id)));
}));

module.exports = router;
