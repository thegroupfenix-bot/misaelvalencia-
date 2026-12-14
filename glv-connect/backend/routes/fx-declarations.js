"use strict";
// GOS-68 · Declaración de cambio por exportación, por HTTP.
//
// QUIÉN PUEDE QUÉ, Y LAS PUERTAS SON LAS DE FINANZAS
//
// Son los mismos verbos y los mismos niveles que `routes/finance.js` ya usa:
// `VER`/42, `CREAR`/42 y `APROBAR`/60. No se inventa ninguno, porque el mismo
// verbo con dos niveles distintos es la escalada que cerró GOS-48 y que me ha
// corregido tres veces en esta sesión.
//
// Abrir la obligación y declararla: nivel 42. Lo hace quien lleva la operación.
//
// Fijar el PLAZO de reintegro y CONFIRMAR un numeral: nivel 60. Las dos cosas
// afirman algo sobre la norma, no sobre una operación: un plazo mal cargado
// mueve todos los vencimientos y un numeral confirmado por nadie es peor que
// uno sin confirmar, porque se cree.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { guard, audit, bad } = require("./_helpers");
const fx = require("../services/fxDeclarations");

router.use(authenticate);

const M = "finance";
const ver    = requirePermOrLevel(M, "VER",     42);
const operar = requirePermOrLevel(M, "CREAR",   42);
const normar = requirePermOrLevel(M, "APROBAR", 60);

// ─── Lectura ────────────────────────────────────────────────────────────────
//
// Literales antes de las de parámetro: GOS-63.

router.get("/catalogs", guard((req, res) => {
  res.json({ ok: true, ...fx.catalogos(req.user) });
}));

// LA LISTA QUE JUSTIFICA EL MÓDULO
//
// El documento contable dice que la declaración de cambio «es obligatoria y se
// olvida». Esto es lo que hace que no se olvide: las exportaciones cuyo
// reintegro nadie declaró, ordenadas por la fecha de la declaración de
// exportación, que es desde donde corre el plazo.
router.get("/pendientes", ver, guard((req, res) => {
  const r = fx.pendientes(req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  res.json(r);
}));

router.get("/", ver, guard((req, res) => {
  res.json({ ok: true, declaraciones: fx.listar({
    status: req.query.estado, limit: req.query.limit }, req.user) });
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/", operar, guard((req, res) => {
  const r = fx.abrir(req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, valid: r.valid });
  audit(req, "DECLARACION_CAMBIO_ABIERTA", "fx_declaration", r.id,
    { code: r.declaration_code, currency: r.currency, numeral: r.numeral });
  res.status(201).json(r);
}));

router.post("/:id/declarar", operar, guard((req, res) => {
  const r = fx.declarar(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "TRANSICION_INVALIDA" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "DECLARACION_CAMBIO_DECLARADA", "fx_declaration",
    Number(req.params.id),
    { reintegro_at: r.reintegro_at, imc: (req.body || {}).imc_name });
  res.json(r);
}));

router.post("/:id/no-aplica", operar, guard((req, res) => {
  const r = fx.noAplica(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "TRANSICION_INVALIDA" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "DECLARACION_CAMBIO_NO_APLICA", "fx_declaration",
    Number(req.params.id), { reason: (req.body || {}).reason });
  res.json(r);
}));

router.post("/:id/reabrir", operar, guard((req, res) => {
  const r = fx.reabrir(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "TRANSICION_INVALIDA" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "DECLARACION_CAMBIO_REABIERTA", "fx_declaration",
    Number(req.params.id), { reason: (req.body || {}).reason });
  res.json(r);
}));

// ─── La norma ───────────────────────────────────────────────────────────────

router.post("/plazo", normar, guard((req, res) => {
  const r = fx.fijarPlazo(req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  audit(req, "DECLARACION_CAMBIO_PLAZO", "fx_settings", null,
    { days: r.reintegro_days, source: r.source });
  res.json(r);
}));

router.post("/numerales/:code/confirmar", normar, guard((req, res) => {
  const r = fx.confirmarNumeral(req.params.code, req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_EXISTE" ? 404
               : r.error === "YA_CONFIRMADO" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "DECLARACION_CAMBIO_NUMERAL_CONFIRMADO", "fx_numerals", null,
    { code: r.code, source: r.source });
  res.json(r);
}));

module.exports = router;
