"use strict";
// HÉRCULES — Exportación de carnes y certificación por destino.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const me = require("../services/meatExport");

const M = "meat-export";

router.use(authenticate);

// ─── Catálogo ────────────────────────────────────────────────────────────────
router.get("/catalog", requirePerm(M, "VER"), guard((req, res) => {
  const { species, presentation, thermal, all } = req.query;
  res.json({ ok: true,
    products: me.catalog({ species, presentation, thermal, includeInactive: all === "1" }) });
}));

router.get("/catalog/summary", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, summary: me.catalogSummary() });
}));

router.get("/catalog/:code", requirePerm(M, "VER"), guard((req, res) => {
  const p = me.product(req.params.code);
  if (!p) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, product: p });
}));

// ─── Requisitos del destino ──────────────────────────────────────────────────
router.get("/requirements", requirePerm(M, "VER"), guard((req, res) => {
  send(res, me.requirementsFor({ destination: req.query.destination,
                                 species: req.query.species || null }));
}));

router.get("/schemes", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true,
    schemes: db.prepare("SELECT * FROM export_cert_schemes WHERE active = 1 ORDER BY binds_at, scheme_code").all() });
}));

router.get("/bodies", requirePerm(M, "VER"), guard((req, res) => {
  const { scheme, destination } = req.query;
  if (scheme && destination) {
    return res.json({ ok: true, bodies: me.acceptedBodies({ scheme, destination }) });
  }
  res.json({ ok: true,
    bodies: db.prepare("SELECT * FROM cert_bodies WHERE active = 1 ORDER BY scheme_code, name").all() });
}));

// ─── Plantas ─────────────────────────────────────────────────────────────────
router.get("/plants", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, plants: db.prepare(
    "SELECT * FROM plant_registrations ORDER BY plant_code, scheme_code").all() });
}));

router.get("/plants/status", requirePerm(M, "VER"), guard((req, res) => {
  const { plantCode, scheme, destination, species } = req.query;
  send(res, me.plantStatus({ plantCode, scheme, destination, species }));
}));

router.post("/plants", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = me.registerPlant(req.body || {});
  if (r.ok) audit(req, "PLANTA_REGISTRADA", "plant_registrations", req.body?.plantCode,
                  { scheme: req.body?.scheme, destination: req.body?.destination });
  send(res, r);
}));

// ─── Certificados de lote ────────────────────────────────────────────────────
router.get("/lots/:lot/certificates", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, certificates: me.certificatesFor(req.params.lot) });
}));

router.post("/certificates", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = me.recordCertificate({ ...req.body, userId: req.user?.id });
  if (r.ok) audit(req, "CERTIFICADO_CARGADO", "lot_certificates", r.id,
                  { lot: req.body?.lotCode, scheme: req.body?.scheme, body: req.body?.bodyCode });
  send(res, r);
}));

// ─── Verificación previa a cotizar ───────────────────────────────────────────
// GACC se verifica aquí: el registro de una planta tarda meses y no se
// consigue mientras el barco espera.
router.get("/precheck", requirePerm(M, "VER"), guard((req, res) => {
  const { destination, species, plantCode, productCode, marbling } = req.query;
  send(res, me.quotePrecheck({
    destination, species,
    plantCode: plantCode || null,
    productCode: productCode || null,
    // El grado de marmoleo se verifica ya en la cotización: cotizar wagyu sin
    // grado es cotizar un precio que no corresponde a ningún producto.
    marbling: marbling == null || marbling === "" ? null : Number(marbling),
  }));
}));

// ─── Verificación del embarque ───────────────────────────────────────────────
// Devuelve 200 con `ok: false` y la lista de bloqueos a propósito: es una
// consulta, no una acción, y quien pregunta necesita ver todos los bloqueos
// a la vez, no el primero que aparezca.
router.post("/evaluate", requirePerm(M, "VER"), guard((req, res) => {
  const r = me.evaluateShipment(req.body || {});
  if (r.error) return res.status(400).json(r);
  res.json(r);
}));

// ─── Liberación del embarque ─────────────────────────────────────────────────
// Esta sí es una acción, y requiere APROBAR. Quien cargó el certificado no
// debería ser quien libera: el riesgo SOD_CERTIFICA_Y_LIBERA lo vigila.
router.post("/release", requirePerm(M, "APROBAR"), guard((req, res) => {
  // Primero la segregación: no tiene sentido evaluar el embarque de alguien
  // que no puede liberarlo. Y se comprueba aquí, en la ruta, porque el
  // usuario sale del token y no del cuerpo de la petición.
  const sod = me.selfReleaseCheck({
    lotCode: req.body?.lotCode, userId: req.user?.id, userRole: req.user?.role });

  if (!sod.ok) {
    audit(req, "LIBERACION_SEGREGACION", "lot_certificates", req.body?.lotCode,
          { schemes: sod.schemes });
    return res.status(409).json({ ok: false, ...sod });
  }

  const r = me.evaluateShipment(req.body || {});
  if (r.error) return res.status(400).json(r);

  if (!r.ok) {
    audit(req, "LIBERACION_RECHAZADA", "lot_certificates", req.body?.lotCode,
          { destination: r.destination, blocking: r.blocking.map(b => b.code) });
    return res.status(409).json({ ...r, error: "EMBARQUE_BLOQUEADO" });
  }

  audit(req, "EMBARQUE_LIBERADO", "lot_certificates", req.body?.lotCode,
        { destination: r.destination, species: r.species,
          warnings: r.warnings.map(w => w.code),
          // Si un super usuario liberó su propio certificado, queda dicho.
          sod_override: sod.override ?? null });
  res.json({ ok: true, released: true, ...r,
             sod_override: sod.override ?? null });
}));

module.exports = router;
