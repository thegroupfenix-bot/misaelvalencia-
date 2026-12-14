"use strict";
// GOS-27 · Condiciones comerciales por tipo de operación, por HTTP.
//
// El dueño pidió "dejar un espacio para agregar operaciones y agregar
// condiciones de ésta; cada operación es única, por lo que debemos agregarla
// al sistema desde un usuario autorizado; así se fijan porcentajes, anticipos,
// forma de pago, adicional tiempos de pago, en qué momento".
//
// Esto es ese espacio. El motivo largo está en db/schema/operationTerms.js.
//
// QUIÉN PUEDE QUÉ, Y POR QUÉ ASÍ
//
// Leer: nivel 40. Un agente comercial tiene que poder ver cuál es el margen
// mínimo antes de cotizar, o va a cotizar a ciegas y a enterarse del bloqueo
// después de mandarle el precio al cliente.
//
// Escribir: nivel 75 —dirección— o la función `CONDICIONES_COMERCIALES`.
// Bajar un margen mínimo cambia qué cotizaciones se autorizan solas en toda la
// empresa; es una decisión de dirección, no de operación. Y queda la función
// para que el dueño pueda concederla a quien corresponda sin tener que
// ascender a nadie, que es justo para lo que existe el eje aditivo.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { guard, audit } = require("./_helpers");
const OT = require("../services/operationTerms");

router.use(authenticate);

const M = "commercial";
const ver      = requirePermOrLevel(M, "VER",    40);
const escribir = requirePermOrLevel(M, "APROBAR", 75);

// ─── Lectura ────────────────────────────────────────────────────────────────

router.get("/", ver, guard((req, res) => {
  res.json({ ok: true,
    terms: OT.listar({ includeInactive: req.query.all === "1" }) });
}));

router.get("/:code", ver, guard((req, res) => {
  const t = OT.porCodigo(req.params.code);
  if (!t) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  res.json({ ok: true, terms: t, history: OT.historial(t.id) });
}));

// Lo que el agente necesita ANTES de cotizar: si el margen que piensa poner
// alcanza el mínimo, cuánto le falta si no, y si está dentro del objetivo.
//
// Existe como consulta aparte para que la pantalla pueda avisar mientras se
// escribe el precio, en lugar de dejar que la persona termine la cotización y
// se entere al guardar.
router.get("/:code/evaluar-margen", ver, guard((req, res) => {
  const r = OT.evaluarMargen(req.params.code, Number(req.query.margen));
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
}));

// El anticipo, la reserva y los tiempos de pago que corresponden. `bl=1`
// cambia las condiciones: el dueño lo dijo como "el 40 % aplicando el 10 % de
// reserva cuando hay BL".
router.get("/:code/condiciones-de-anticipo", ver, guard((req, res) => {
  const r = OT.condicionesDeAnticipo(req.params.code, { conBl: req.query.bl === "1" });
  if (!r.ok) return res.status(404).json(r);
  res.json(r);
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/", escribir, guard((req, res) => {
  const r = OT.crear(req.body || {}, req.user?.id);
  if (!r.ok) return res.status(r.error === "CODIGO_EN_USO" ? 409 : 400).json(r);
  audit(req, "CONDICIONES_COMERCIALES_CREADAS", "operation_terms", r.id,
        { code: r.code, margen_minimo: req.body?.margin_min_pct });
  res.status(201).json(r);
}));

router.patch("/:id", escribir, guard((req, res) => {
  const { reason, ...cambios } = req.body || {};
  const r = OT.actualizar(Number(req.params.id), cambios, req.user?.id, reason || null);
  if (!r.ok) {
    const estado = r.error === "NO_ENCONTRADO" ? 404
                 : r.error === "NADA_QUE_CAMBIAR" ? 400 : 400;
    return res.status(estado).json(r);
  }
  // La auditoría nombra los campos cambiados, no el cuerpo entero: lo que hay
  // que poder responder después es "quién bajó el margen mínimo y cuándo", y
  // para eso sirve saber qué campos se tocaron.
  audit(req, "CONDICIONES_COMERCIALES_CAMBIADAS", "operation_terms", req.params.id,
        { campos: r.cambiados, motivo: reason || null });
  res.json(r);
}));

module.exports = router;
