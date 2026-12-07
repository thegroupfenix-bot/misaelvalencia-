"use strict";
// CLÍO — Soportes documentales.
//
// La musa de la historia: cada momento de la operación deja un soporte con
// consecutivo, en PDF imprimible con aviso de original y copias 1, 2 y 3 en
// el mismo documento, archivo y guía en el sistema, y reporte a las áreas.
//
// Un soporte emitido no se borra: se anula con motivo. Y una reimpresión
// siempre exige razón, porque reimprimir un tiquete de báscula es
// precisamente cómo se mueve carga dos veces con un solo soporte.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard, ipDeLaPeticion } = require("./_helpers");
const ds = require("../services/documentSupport");

const M = "doc-support";

router.use(authenticate);

router.get("/templates", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, templates: ds.listTemplates() });
}));

// GOS-43 · El listado NO EXISTÍA. Se podía abrir un soporte si ya se sabía su
// número, así que la pregunta «¿qué se ha emitido?» no tenía respuesta y el
// panel mostraba las plantillas y ningún documento.
//
// Va ANTES de `/issuances/:id` porque Express compara en orden: al revés,
// `/issuances` no llegaría. Hay una prueba que barre los 46 archivos de rutas
// buscando justo eso, y hoy me atrapó en otro módulo.
router.get("/issuances", requirePerm(M, "VER"), guard((req, res) => {
  const { doc_kind, status, sin_firma, limit, offset } = req.query;
  const filas = ds.listIssuances({ docKind: doc_kind, status,
    sinFirma: sin_firma === "1", limit, offset });
  res.json({ ok: true, issuances: filas,
    // Cuántos les falta la firma que su plantilla exige. Es el número que hay
    // que mirar: catorce plantillas la exigen y hasta hoy ninguna se podía
    // firmar, así que lo normal es que falten.
    sin_firma: ds.listIssuances({ sinFirma: true, limit: 500 }).length });
}));

router.get("/issuances/:id", requirePerm(M, "VER"), guard((req, res) => {
  const i = ds.getIssuance(Number(req.params.id));
  if (!i) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, ...i });
}));

// Qué soportes existen para una entidad: los tiquetes de un despacho, las
// actas de un descargue.
router.get("/of/:entity/:id", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, issuances: ds.issuancesOf(req.params.entity, Number(req.params.id)) });
}));

// Lo que un área tiene pendiente de acusar recibo.
router.get("/pending/:area", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, pending: ds.pendingForArea(req.params.area) });
}));

router.post("/issue", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ds.issue({ ...req.body, userId: req.user?.id });
  if (r.ok) audit(req, "SOPORTE_EMITIDO", "doc_issuances", r.id,
                  { kind: req.body?.docKind, number: r.doc_number });
  send(res, r);
}));

// La reimpresión exige motivo. Sin motivo no se reimprime.
router.post("/issuances/:id/reprint", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = ds.reprint({ ...req.body, issuanceId: Number(req.params.id),
                         userId: req.user?.id,
                         ip: ipDeLaPeticion(req) });
  if (r.ok) audit(req, "SOPORTE_REIMPRESO", "doc_issuances", req.params.id,
                  { reason: req.body?.reason, copies: req.body?.copies });
  send(res, r);
}));

router.post("/issuances/:id/void", requirePerm(M, "ANULAR"), guard((req, res) => {
  const r = ds.voidIssuance({ ...req.body, issuanceId: Number(req.params.id),
                              userId: req.user?.id });
  if (r.ok) audit(req, "SOPORTE_ANULADO", "doc_issuances", req.params.id,
                  { reason: req.body?.reason });
  send(res, r);
}));

router.post("/issuances/:id/acknowledge", requirePerm(M, "EDITAR"), guard((req, res) => {
  send(res, ds.acknowledge({ ...req.body, issuanceId: Number(req.params.id),
                             userId: req.user?.id }));
}));

// Detective: quién reimprime más de lo normal. No bloquea, señala.
router.get("/monitor/reprints", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, suspicious: ds.suspiciousReprints(Number(req.query.threshold) || 3) });
}));

module.exports = router;
