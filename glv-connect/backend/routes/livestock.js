"use strict";
// PALES — Animales vivos: sanidad, bienestar y alistamiento multipaís.
//
// La deidad protectora de los rebaños. El modelo de espacio es alométrico
// (Área = k × Peso^0,66), no una tabla de cifras fijas, porque la norma
// cambia por país y una tabla quemada en el código envejece mal. El perfil
// base es el europeo y cada país tiene el suyo; cuando no hay perfil propio
// el servicio lo dice en lugar de callarlo.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const ah = require("../services/animalHealth");
const ec = require("../services/entityCreate");

const M = "livestock";

router.use(authenticate);

// ─── Catálogos ───────────────────────────────────────────────────────────────
router.get("/species", requirePerm(M, "VER"), guard((req, res) => {
  const all = req.query.all === "1";
  res.json({ ok: true, species: db.prepare(
    `SELECT * FROM animal_species${all ? "" : " WHERE active = 1"} ORDER BY family, code`).all() });
}));

router.get("/authorities", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, authorities: db.prepare(
    "SELECT * FROM vet_authorities ORDER BY country_code").all() });
}));

// El perfil normativo del país. Si cae al base europeo, lo advierte.
router.get("/profile/:country", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, ...ah.profileFor(req.params.country, req.query.on_date) });
}));

// ─── Capacidad y densidad ────────────────────────────────────────────────────
// El factor climático importa: la misma área lleva menos cabezas en travesía
// cálida, y la ruta a los países árabes lo es.
router.post("/capacity", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.vehicleCapacity(req.body || {}));
}));

router.post("/stocking", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.checkStocking(req.body || {}));
}));

// ─── Plan de viaje ───────────────────────────────────────────────────────────
// Parte el trayecto en tramos con sus descansos. Un animal sin destetar
// tiene límites más estrictos.
router.post("/journey", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.planJourney(req.body || {}));
}));

// ─── Requisitos de la ruta ───────────────────────────────────────────────────
// Qué exige la pareja origen-destino para esta especie.
router.get("/route-requirements", requirePerm(M, "VER"), guard((req, res) => {
  const { origin, destination, species } = req.query;
  send(res, ah.routeRequirements({ originCountry: origin, destinationCountry: destination,
                                   speciesCode: species }));
}));

// ─── Aptitud y alistamiento ──────────────────────────────────────────────────
// Trece puntos de alistamiento, siete de ellos bloqueantes. No embarca el
// lote al que le falte uno de esos siete.
router.post("/fitness", requirePerm(M, "VER"), guard((req, res) => {
  const r = ah.assessFitness({ ...req.body, userId: req.user?.id });
  if (r.ok) audit(req, "LOTE_APTITUD", "animal_lots", req.body?.lotId, null);
  send(res, r);
}));

router.post("/readiness", requirePerm(M, "VER"), guard((req, res) => {
  // Un `items` que no es lista pasaba el `|| []` —un texto no vacío es
  // verdadero— y reventaba en `.map`. Se responde 400, no 500.
  const items = req.body?.items ?? [];
  if (!Array.isArray(items)) {
    return res.status(400).json({ ok: false, error: "ITEMS_MUST_BE_ARRAY",
      detail: "Los puntos de alistamiento deben venir como una lista." });
  }
  res.json({ ok: true, ...ah.evaluateReadiness(items) });
}));

// ─── Lotes ───────────────────────────────────────────────────────────────────
router.get("/lots", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, lots: db.prepare(
    "SELECT * FROM animal_lots ORDER BY id DESC LIMIT 100").all() });
}));

// Alta de lote. Faltaba: se podía consultar la mortalidad de un lote que no
// había forma de crear.
router.post("/lots", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createLot(req.body, req.user?.id);
  if (r.ok) audit(req, "LOTE_CREADO", "animal_lots", r.id,
                  { code: r.lot_code, especie: req.body?.species_code,
                    cabezas: req.body?.head_count });
  send(res, r);
}));

router.get("/lots/:id/mortality", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ah.mortalityRate(Number(req.params.id)));
}));

module.exports = router;
