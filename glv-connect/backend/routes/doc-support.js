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
const tenant = require("../services/tenantScope");

const M = "doc-support";

router.use(authenticate);

// GOS-135 · Las plantillas se listan POR ENTIDAD: la pantalla tiene que
// mostrar la que de verdad se va a usar. Un listado que muestra una cosa y
// emite otra es peor que no tener listado.
function empresaDe(req) {
  const s = tenant.scope(req.user);
  return s.ok ? (s.organizationId ?? null) : null;
}

router.get("/templates", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, templates: ds.listTemplates(empresaDe(req)) });
}));

// Registrar la plantilla de una entidad: solo lo que CAMBIA respecto de la
// general. La entidad es la de quien lo registra, no la del cuerpo de la
// petición: así nadie le cambia la plantilla a otra empresa del grupo.
//
// Un operador de plataforma SÍ puede decirla, porque cruza empresas por una
// marca explícita en su usuario, y entonces tiene que decir en cuál.
router.post("/templates/:docKind/entity", requirePerm(M, "CREAR"), guard((req, res) => {
  const alc = tenant.scope(req.user);
  if (!alc.ok) return res.status(403).json({ ok: false, ...alc });

  let org = alc.organizationId ?? null;
  if (alc.crossOrg) {
    const pedida = Number(req.body?.organization_id);
    if (!Number.isInteger(pedida) || pedida <= 0) {
      return res.status(400).json({ ok: false, error: "ORGANIZACION_DESTINO_REQUERIDA",
        detail: "Un operador de plataforma cruza empresas, así que tiene que " +
                "decir para cuál es esta plantilla: mande organization_id." });
    }
    org = pedida;
  }

  const r = ds.registrarPlantillaDeEntidad({ docKind: req.params.docKind,
    organizationId: org, cambios: req.body || {}, userId: req.user?.id });
  if (r.ok) audit(req, "DOC_PLANTILLA_DE_ENTIDAD", "doc_template_overrides", r.id,
                  { doc_kind: req.params.docKind, organization_id: org });
  send(res, r);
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
  // GOS-205 · `userId` en TODAS las llamadas de este archivo: el servicio
  // acota por él, y una llamada que lo olvide devuelve los soportes de las tres
  // empresas sin que nada avise.
  const filas = ds.listIssuances({ docKind: doc_kind, status,
    sinFirma: sin_firma === "1", limit, offset, userId: req.user?.id });
  res.json({ ok: true, issuances: filas,
    // Cuántos les falta la firma que su plantilla exige. Es el número que hay
    // que mirar: catorce plantillas la exigen y hasta hoy ninguna se podía
    // firmar, así que lo normal es que falten.
    sin_firma: ds.listIssuances({ sinFirma: true, limit: 500,
                                  userId: req.user?.id }).length });
}));

router.get("/issuances/:id", requirePerm(M, "VER"), guard((req, res) => {
  const i = ds.getIssuance(Number(req.params.id), req.user?.id);
  if (!i) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, ...i });
}));

// Qué soportes existen para una entidad: los tiquetes de un despacho, las
// actas de un descargue.
router.get("/of/:entity/:id", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, issuances: ds.issuancesOf(req.params.entity,
    Number(req.params.id), req.user?.id) });
}));

// Lo que un área tiene pendiente de acusar recibo.
router.get("/pending/:area", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, pending: ds.pendingForArea(req.params.area,
                                                  req.user?.id) });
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
  res.json({ ok: true, suspicious: ds.suspiciousReprints(
    Number(req.query.threshold) || 3, req.user?.id) });
}));

module.exports = router;
