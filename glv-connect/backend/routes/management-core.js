"use strict";
// ATENEA — Núcleo de gestión: ISO 9001, auditoría interna e indicadores.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const mc = require("../services/managementCore");

const M = "management";

router.use(authenticate);

// ─── Documentos del sistema de gestión ───────────────────────────────────────
router.get("/documents", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, documents: db.prepare(
    "SELECT * FROM mg_documents ORDER BY code").all() });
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

router.get("/audits/:id/summary", requirePerm(M, "VER"), guard((req, res) => {
  send(res, mc.auditSummary(Number(req.params.id)));
}));

router.post("/audits/:id/checklist", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = mc.buildChecklist({ ...req.body, auditId: Number(req.params.id) });
  if (r.ok) audit(req, "MG_LISTA_GENERADA", "mg_audits", req.params.id, null);
  send(res, r);
}));

// ─── Hallazgos ───────────────────────────────────────────────────────────────
router.get("/findings/overview", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, ...mc.findingsOverview() });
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
