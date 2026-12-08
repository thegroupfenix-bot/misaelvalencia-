"use strict";
// Operación portuaria — maestros, órdenes de cargue, ciclo del camión,
// tiquetes de báscula, planillas, pases, bodega, equipos y cuadrillas.
//
// Usa el eje de acciones: cada ruta exige el permiso concreto que le toca.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const ops = require("../services/portOperations");
const { topeLimite, audit } = require("./_helpers");

const M = "port-ops";
const ok  = (res, data) => res.json({ ok: true, ...data });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.

router.use(authenticate);

// ─── Maestros ────────────────────────────────────────────────────────────────
const MASTERS = {
  carriers: { table: "port_carriers", fields: ["nit","name","habilitacion","phone","email"], required: ["nit","name"] },
  vehicles: { table: "port_vehicles", fields: ["plate","trailer_plate","vehicle_type","carrier_id","capacity_kg","ref_tare_kg"], required: ["plate"] },
  drivers:  { table: "port_drivers",  fields: ["document_id","name","license_number","license_expires","phone","carrier_id"], required: ["document_id","name"] },
  scales:   { table: "port_scales",   fields: ["code","name","location","capacity_kg","division_kg","last_verification","next_verification"], required: ["code","name"] },
  locations:{ table: "port_locations",fields: ["code","name","kind","regime","capacity_t"], required: ["code","name"] },
  equipment:{ table: "port_equipment",fields: ["code","name","equipment_type","serial","hourly_rate","rate_currency"], required: ["code","name","equipment_type"] },
};

// ─── GOS-47 · Dos defectos de este archivo, del auditor de seguridad ────────
//
// 1 · CONTAMINACIÓN DE PROTOTIPO
//
// Era `MASTERS[req.params.kind]`. Con `kind = "constructor"` eso devuelve el
// constructor de Object, que es un valor verdadero, así que la guarda
// `if (!m)` no disparaba y la línea siguiente armaba
// `SELECT * FROM undefined`: error de SQL y 500 con el rastro en los registros.
// Lo mismo con `__proto__` y `toString`.
//
// `Object.hasOwn` pregunta si la CLAVE es propia del objeto y no heredada, que
// es lo que de verdad se quiere saber acá.
//
// 2 · DATOS PERSONALES DEL CONDUCTOR EN LA BITÁCORA
//
// `audit(req, ..., req.body)` guardaba el cuerpo COMPLETO de la petición. Para
// el maestro de conductores eso es documento de identidad, nombre, número de
// licencia y teléfono, en claro, en una tabla que cualquier auditor consulta
// con buscador. Un maestro de conductores es dato personal de un tercero que
// no es cliente ni empleado de GLV, y la bitácora no es el sitio donde vive.
//
// Lo que la auditoría necesita saber es QUÉ CAMPOS se tocaron y sobre qué
// registro, no sus valores: el valor está en la tabla del maestro, que tiene
// su propia puerta. Así que se guardan los nombres de los campos.
function maestro(kind) {
  return Object.hasOwn(MASTERS, kind) ? MASTERS[kind] : null;
}

// Los nombres de los campos que venían en el cuerpo, sin sus valores.
//
// Se filtran contra los campos DECLARADOS del maestro: si alguien manda
// `{"password": "..."}` en el cuerpo, ni se guarda el valor ni se guarda que
// lo intentó con ese nombre, que también sería contar de más.
function camposTocados(m, body) {
  if (!body || typeof body !== "object") return [];
  return [...m.fields, "active"].filter(f => Object.hasOwn(body, f));
}

router.get("/masters/:kind", requirePerm(M, "VER"), (req, res) => {
  const m = maestro(req.params.kind);
  if (!m) return res.status(404).json({ ok: false, error: "UNKNOWN_MASTER" });
  const rows = db.prepare(`SELECT * FROM ${m.table} WHERE active = 1 ORDER BY id DESC`).all();
  return ok(res, { items: rows });
});

router.post("/masters/:kind", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const m = maestro(req.params.kind);
    if (!m) return res.status(404).json({ ok: false, error: "UNKNOWN_MASTER" });
    const missing = m.required.filter(f => !req.body?.[f]);
    if (missing.length) return bad(res, "REQUIRED_FIELDS", { fields: missing });
    const cols = m.fields.filter(f => req.body[f] !== undefined);
    const info = db.prepare(
      `INSERT INTO ${m.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .run(...cols.map(c => req.body[c]));
    audit(req, "PORT_MASTER_CREATE", req.params.kind, info.lastInsertRowid,
      { campos: camposTocados(m, req.body) });
    return ok(res, { id: info.lastInsertRowid });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE" });
    console.error("[POST /port-ops/masters]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/masters/:kind/:id", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const m = maestro(req.params.kind);
    if (!m) return res.status(404).json({ ok: false, error: "UNKNOWN_MASTER" });
    const cols = [...m.fields, "active"].filter(f => req.body?.[f] !== undefined);
    if (!cols.length) return bad(res, "NO_FIELDS");
    db.prepare(`UPDATE ${m.table} SET ${cols.map(c => `${c} = ?`).join(", ")} WHERE id = ?`)
      .run(...cols.map(c => req.body[c]), req.params.id);
    audit(req, "PORT_MASTER_UPDATE", req.params.kind, req.params.id,
      { campos: camposTocados(m, req.body) });
    return ok(res, {});
  } catch (e) {
    console.error("[PATCH /port-ops/masters]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Órdenes de cargue ───────────────────────────────────────────────────────
router.get("/loading-orders", requirePerm(M, "VER"), (req, res) => {
  const { status, limit = 100 } = req.query;
  let q = `SELECT lo.*, c.name AS carrier_name, v.plate, d.name AS driver_name, l.name AS location_name
           FROM loading_orders lo
           LEFT JOIN port_carriers c  ON c.id = lo.carrier_id
           LEFT JOIN port_vehicles v  ON v.id = lo.vehicle_id
           LEFT JOIN port_drivers d   ON d.id = lo.driver_id
           LEFT JOIN port_locations l ON l.id = lo.location_id WHERE 1=1`;
  const p = [];
  if (status) { q += " AND lo.status = ?"; p.push(status); }
  q += " ORDER BY lo.id DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { orders: db.prepare(q).all(...p) });
});

router.post("/loading-orders", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.product)           return bad(res, "PRODUCT_REQUIRED");
    if (!(b.authorized_kg > 0)) return bad(res, "AUTHORIZED_KG_REQUIRED");
    const num = ops.nextNumber("ORDEN_CARGUE", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO loading_orders
      (order_number, order_type, client_id, client_name, product, presentation, authorized_kg,
       location_id, lot_ref, destination, carrier_id, vehicle_id, driver_id, bl_reference,
       vessel_name, valid_from, valid_until, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      number, b.order_type || "CARGUE", b.client_id ?? null, b.client_name ?? null,
      b.product, b.presentation || "GRANEL", b.authorized_kg, b.location_id ?? null,
      b.lot_ref ?? null, b.destination ?? null, b.carrier_id ?? null, b.vehicle_id ?? null,
      b.driver_id ?? null, b.bl_reference ?? null, b.vessel_name ?? null,
      b.valid_from ?? null, b.valid_until ?? null, req.user.id);
    audit(req, "LOADING_ORDER_CREATE", "loading_order", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, order_number: number });
  } catch (e) {
    console.error("[POST /port-ops/loading-orders]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Autorizar es un permiso distinto de crear: ahí está la separación de funciones.
router.post("/loading-orders/:id/authorize", requirePerm(M, "APROBAR"), (req, res) => {
  try {
    const o = db.prepare("SELECT id, status, order_number, created_by FROM loading_orders WHERE id = ?").get(req.params.id);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (o.status !== "BORRADOR") return bad(res, "NOT_IN_DRAFT", { status: o.status });
    if (o.created_by === req.user.id && req.user.role !== "SUPER_ADMIN") {
      return res.status(403).json({ ok: false, error: "SELF_APPROVAL_FORBIDDEN",
        detail: "Quien crea la orden no puede autorizarla." });
    }
    db.prepare(`UPDATE loading_orders SET status = 'AUTORIZADA', authorized_by = ?,
      authorized_at = datetime('now') WHERE id = ?`).run(req.user.id, o.id);
    audit(req, "LOADING_ORDER_AUTHORIZE", "loading_order", o.id, { number: o.order_number });
    return ok(res, {});
  } catch (e) {
    console.error("[POST /port-ops/loading-orders/:id/authorize]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/loading-orders/:id/annul", requirePerm(M, "ANULAR"), (req, res) => {
  const { reason } = req.body || {};
  if (!reason) return bad(res, "REASON_REQUIRED");
  const o = db.prepare("SELECT id, status FROM loading_orders WHERE id = ?").get(req.params.id);
  if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  if (o.status === "CUMPLIDA") return bad(res, "ALREADY_FULFILLED");
  db.prepare(`UPDATE loading_orders SET status = 'ANULADA', annulled_reason = ?,
    annulled_by = ?, annulled_at = datetime('now') WHERE id = ?`).run(reason, req.user.id, o.id);
  audit(req, "LOADING_ORDER_ANNUL", "loading_order", o.id, { reason });
  return ok(res, {});
});

// ─── Ciclo del camión ────────────────────────────────────────────────────────
router.get("/visits", requirePerm(M, "VER"), (req, res) => {
  const { state, limit = 100 } = req.query;
  let q = `SELECT tv.*, v.plate, d.name AS driver_name, c.name AS carrier_name,
                  lo.order_number, lo.product, lo.authorized_kg
           FROM truck_visits tv
           LEFT JOIN port_vehicles v   ON v.id = tv.vehicle_id
           LEFT JOIN port_drivers d    ON d.id = tv.driver_id
           LEFT JOIN port_carriers c   ON c.id = tv.carrier_id
           LEFT JOIN loading_orders lo ON lo.id = tv.loading_order_id WHERE 1=1`;
  const p = [];
  if (state) { q += " AND tv.state = ?"; p.push(state); }
  q += " ORDER BY tv.id DESC LIMIT ?"; p.push(topeLimite(limit));
  const visits = db.prepare(q).all(...p).map(v => ({ ...v, timings: ops.visitTimings(v) }));
  return ok(res, { visits });
});

router.get("/visits/:id", requirePerm(M, "VER"), (req, res) => {
  const v = db.prepare("SELECT * FROM truck_visits WHERE id = ?").get(req.params.id);
  if (!v) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  return ok(res, {
    visit: { ...v, timings: ops.visitTimings(v), allowed_next: ops.TRANSITIONS[v.state] || [] },
    events: db.prepare(`SELECT e.*, u.username FROM truck_visit_events e
      LEFT JOIN users u ON u.id = e.user_id WHERE e.visit_id = ? ORDER BY e.id`).all(v.id),
    tickets: db.prepare("SELECT * FROM weight_tickets WHERE visit_id = ? ORDER BY id").all(v.id),
  });
});

router.post("/visits", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.vehicle_id) return bad(res, "VEHICLE_REQUIRED");
    if (b.loading_order_id) {
      const o = db.prepare("SELECT status FROM loading_orders WHERE id = ?").get(b.loading_order_id);
      if (!o) return res.status(404).json({ ok: false, error: "ORDER_NOT_FOUND" });
      if (o.status !== "AUTORIZADA") {
        return bad(res, "ORDER_NOT_AUTHORIZED", { status: o.status,
          detail: "El camión no puede entrar con una orden sin autorizar." });
      }
    }
    const num = ops.nextNumber("VISITA", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO truck_visits
      (visit_number, loading_order_id, vehicle_id, driver_id, carrier_id, appointment_at, created_by)
      VALUES (?,?,?,?,?,?,?)`).run(number, b.loading_order_id ?? null, b.vehicle_id,
      b.driver_id ?? null, b.carrier_id ?? null, b.appointment_at ?? null, req.user.id);
    db.prepare(`INSERT INTO truck_visit_events (visit_id, from_state, to_state, user_id, note)
                VALUES (?,NULL,'CITADO',?,?)`).run(info.lastInsertRowid, req.user.id, "Visita creada");
    audit(req, "TRUCK_VISIT_CREATE", "truck_visit", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, visit_number: number });
  } catch (e) {
    console.error("[POST /port-ops/visits]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/visits/:id/transition", requirePerm(M, "EDITAR"), (req, res) => {
  const { to_state, note } = req.body || {};
  if (!to_state) return bad(res, "TO_STATE_REQUIRED");
  const r = ops.transition(Number(req.params.id), to_state, req.user.id, note);
  if (!r.ok) return res.status(r.error === "VISIT_NOT_FOUND" ? 404 : 409).json({ ok: false, ...r });
  audit(req, "TRUCK_VISIT_TRANSITION", "truck_visit", req.params.id, r);
  return ok(res, r);
});

// ─── Tiquetes de báscula ─────────────────────────────────────────────────────
router.get("/tickets", requirePerm(M, "VER"), (req, res) => {
  const { status, limit = 100 } = req.query;
  let q = `SELECT t.*, s.name AS scale_name, v.plate
           FROM weight_tickets t
           LEFT JOIN port_scales s  ON s.id = t.scale_id
           LEFT JOIN truck_visits tv ON tv.id = t.visit_id
           LEFT JOIN port_vehicles v ON v.id = tv.vehicle_id WHERE 1=1`;
  const p = [];
  if (status) { q += " AND t.status = ?"; p.push(status); }
  q += " ORDER BY t.id DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { tickets: db.prepare(q).all(...p) });
});

router.post("/tickets", requirePerm(M, "CREAR"), (req, res) => {
  const b = req.body || {};
  const r = ops.openTicket({
    visitId: b.visit_id, scaleId: b.scale_id, operationKind: b.operation_kind,
    // El peso va SIN convertir. `Number(b.weight_kg)` acá convertía "2.500" en
    // 2,5 antes de que el servicio pudiera verlo, así que la guarda de cifra
    // ambigua nunca llegaba a mirar el texto: la ruta ya había adivinado por
    // ella. Quien lee la cifra es `utils/cifras.js`, una sola vez.
    weighType: b.weigh_type, weightKg: b.weight_kg, operatorId: req.user.id,
    product: b.product, lotRef: b.lot_ref, clientName: b.client_name,
    tolerancePct: b.tolerance_pct, siteCode: b.site_code,
  });
  // Se reenvía el detalle y la causa, no solo el código. Un INVALID_WEIGHT
  // pelado deja a quien capturó "2.500" sin saber cómo escribirlo, y vuelve a
  // escribir lo mismo.
  if (!r.ok) return res.status(400).json({ ...r, ok: false });
  audit(req, "WEIGHT_TICKET_OPEN", "weight_ticket", r.id, { number: r.ticket_number });
  return ok(res, r);
});

router.post("/tickets/:id/close", requirePerm(M, "EDITAR"), (req, res) => {
  const b = req.body || {};
  const r = ops.closeTicket({ ticketId: Number(req.params.id), weightKg: b.weight_kg,
    operatorId: req.user.id, driverSigned: b.driver_signed });
  if (!r.ok) return res.status(r.error === "TICKET_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });
  audit(req, "WEIGHT_TICKET_CLOSE", "weight_ticket", req.params.id, r);
  return ok(res, r);
});

router.post("/tickets/:id/annul", requirePerm(M, "ANULAR"), (req, res) => {
  const r = ops.annulTicket({ ticketId: Number(req.params.id),
    reason: req.body?.reason, userId: req.user.id });
  if (!r.ok) return res.status(r.error === "TICKET_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });
  audit(req, "WEIGHT_TICKET_ANNUL", "weight_ticket", req.params.id, { reason: req.body?.reason });
  return ok(res, r);
});

// ─── Planilla de despacho ────────────────────────────────────────────────────
router.post("/dispatch-sheets", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.visit_id) return bad(res, "VISIT_REQUIRED");
    const t = b.weight_ticket_id
      ? db.prepare("SELECT net_kg, status FROM weight_tickets WHERE id = ?").get(b.weight_ticket_id)
      : null;
    if (b.weight_ticket_id && (!t || t.status !== "CERRADO")) {
      return bad(res, "TICKET_NOT_CLOSED", { detail: "La planilla exige un tiquete cerrado." });
    }
    const num = ops.nextNumber("PLANILLA", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO dispatch_sheets
      (sheet_number, visit_id, loading_order_id, weight_ticket_id, net_kg, packages_count,
       seals, vessel_name, bl_reference, destination, dispatcher_id, driver_signed)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.visit_id, b.loading_order_id ?? null,
      b.weight_ticket_id ?? null, t?.net_kg ?? b.net_kg ?? null, b.packages_count ?? null,
      b.seals ?? null, b.vessel_name ?? null, b.bl_reference ?? null, b.destination ?? null,
      req.user.id, b.driver_signed ? 1 : 0);
    audit(req, "DISPATCH_SHEET_CREATE", "dispatch_sheet", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, sheet_number: number });
  } catch (e) {
    console.error("[POST /port-ops/dispatch-sheets]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/dispatch-sheets", requirePerm(M, "VER"), (req, res) => {
  return ok(res, { sheets: db.prepare(
    "SELECT * FROM dispatch_sheets ORDER BY id DESC LIMIT ?").all(Number(req.query.limit) || 100) });
});

// ─── Pase de salida ──────────────────────────────────────────────────────────
router.post("/exit-passes", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.visit_id) return bad(res, "VISIT_REQUIRED");
    const v = db.prepare("SELECT state FROM truck_visits WHERE id = ?").get(b.visit_id);
    if (!v) return res.status(404).json({ ok: false, error: "VISIT_NOT_FOUND" });
    if (v.state !== "DOCUMENTADO") {
      return bad(res, "VISIT_NOT_DOCUMENTED", { state: v.state,
        detail: "El pase se emite solo con los documentos listos." });
    }
    const num = ops.nextNumber("PASE", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO exit_passes
      (pass_number, visit_id, docs_verified, issued_by, guard_name) VALUES (?,?,?,?,?)`)
      .run(number, b.visit_id, JSON.stringify(b.docs_verified || []), req.user.id, b.guard_name ?? null);
    ops.transition(Number(b.visit_id), "PASE_EMITIDO", req.user.id, `Pase ${number}`);
    audit(req, "EXIT_PASS_ISSUE", "exit_pass", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, pass_number: number });
  } catch (e) {
    console.error("[POST /port-ops/exit-passes]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Movimientos de bodega ───────────────────────────────────────────────────
router.get("/warehouse-movements", requirePerm(M, "VER"), (req, res) => {
  const { location_id, lot_ref, limit = 200 } = req.query;
  let q = `SELECT m.*, l.name AS location_name FROM warehouse_movements m
           LEFT JOIN port_locations l ON l.id = m.location_id WHERE 1=1`;
  const p = [];
  if (location_id) { q += " AND m.location_id = ?"; p.push(location_id); }
  if (lot_ref)     { q += " AND m.lot_ref = ?";     p.push(lot_ref); }
  q += " ORDER BY m.id DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { movements: db.prepare(q).all(...p) });
});

router.post("/warehouse-movements", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!["INGRESO","SALIDA","TRASLADO","AJUSTE"].includes(b.movement_type)) {
      return bad(res, "INVALID_MOVEMENT_TYPE");
    }
    if (!(Math.abs(Number(b.qty_kg)) > 0)) return bad(res, "QTY_REQUIRED");
    const num = ops.nextNumber("MOVIMIENTO", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO warehouse_movements
      (movement_number, movement_type, location_id, lot_ref, product, qty_kg, packages_count,
       packaging_state, source_doc_type, source_doc_ref, visit_id, weight_ticket_id,
       keeper_id, inspector_id, notes, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.movement_type, b.location_id ?? null,
      b.lot_ref ?? null, b.product ?? null, Number(b.qty_kg), b.packages_count ?? null,
      b.packaging_state ?? null, b.source_doc_type ?? null, b.source_doc_ref ?? null,
      b.visit_id ?? null, b.weight_ticket_id ?? null, req.user.id, b.inspector_id ?? null,
      b.notes ?? null, req.user.id);
    audit(req, "WAREHOUSE_MOVEMENT", "warehouse_movement", info.lastInsertRowid,
      { number, type: b.movement_type, qty: b.qty_kg });
    return ok(res, { id: info.lastInsertRowid, movement_number: number });
  } catch (e) {
    console.error("[POST /port-ops/warehouse-movements]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Saldo por ubicación y lote, calculado desde los movimientos.
router.get("/stock", requirePerm(M, "VER"), (_req, res) => {
  return ok(res, { stock: db.prepare(`
    SELECT l.code AS location_code, l.name AS location_name, l.regime, m.product, m.lot_ref,
           SUM(CASE WHEN m.movement_type IN ('INGRESO','AJUSTE') THEN m.qty_kg
                    ELSE -m.qty_kg END) AS balance_kg
    FROM warehouse_movements m
    LEFT JOIN port_locations l ON l.id = m.location_id
    GROUP BY m.location_id, m.product, m.lot_ref
    HAVING balance_kg != 0
    ORDER BY l.code, m.product`).all() });
});

// ─── Equipos y cuadrillas ────────────────────────────────────────────────────
router.get("/equipment-orders", requirePerm(M, "VER"), (_req, res) => {
  const orders = db.prepare(`SELECT o.*, e.name AS equipment_name, e.equipment_type
    FROM equipment_service_orders o LEFT JOIN port_equipment e ON e.id = o.equipment_id
    ORDER BY o.id DESC LIMIT 100`).all();
  const dt = db.prepare("SELECT * FROM equipment_downtime").all();
  return ok(res, { orders: orders.map(o => ({
    ...o, downtime: dt.filter(d => d.service_order_id === o.id),
    downtime_minutes: dt.filter(d => d.service_order_id === o.id).reduce((s, d) => s + d.minutes, 0),
  })) });
});

router.post("/equipment-orders", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.equipment_id) return bad(res, "EQUIPMENT_REQUIRED");
    if (!b.shift_date)   return bad(res, "SHIFT_DATE_REQUIRED");
    const num = ops.nextNumber("ORDEN_EQUIPO", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO equipment_service_orders
      (order_number, equipment_id, client_name, vessel_name, shift_date, shift,
       hourmeter_start, operator_id, rate, rate_basis, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.equipment_id, b.client_name ?? null,
      b.vessel_name ?? null, b.shift_date, b.shift || "DIURNO", b.hourmeter_start ?? null,
      b.operator_id ?? null, b.rate ?? null, b.rate_basis || "HORA", req.user.id);
    audit(req, "EQUIPMENT_ORDER_CREATE", "equipment_order", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, order_number: number });
  } catch (e) {
    console.error("[POST /port-ops/equipment-orders]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/equipment-orders/:id/close", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const o = db.prepare("SELECT * FROM equipment_service_orders WHERE id = ?").get(req.params.id);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (o.status !== "ABIERTA") return bad(res, "NOT_OPEN", { status: o.status });
    const end = Number(req.body?.hourmeter_end);
    if (!(end >= 0)) return bad(res, "HOURMETER_END_REQUIRED");
    if (o.hourmeter_start != null && end < o.hourmeter_start) {
      return bad(res, "HOURMETER_BACKWARDS", { start: o.hourmeter_start, end });
    }
    const downtimeMin = db.prepare(
      "SELECT COALESCE(SUM(minutes),0) m FROM equipment_downtime WHERE service_order_id = ?").get(o.id).m;
    const gross = o.hourmeter_start != null ? end - o.hourmeter_start : null;
    const effective = gross != null ? Number((gross - downtimeMin / 60).toFixed(2)) : null;
    db.transaction(() => {
      db.prepare(`UPDATE equipment_service_orders SET hourmeter_end = ?, effective_hours = ?,
        status = 'CERRADA' WHERE id = ?`).run(end, effective, o.id);
      db.prepare("UPDATE port_equipment SET hourmeter = ? WHERE id = ?").run(end, o.equipment_id);
    })();
    audit(req, "EQUIPMENT_ORDER_CLOSE", "equipment_order", o.id, { effective, downtimeMin });
    return ok(res, { effective_hours: effective, downtime_minutes: downtimeMin });
  } catch (e) {
    console.error("[POST /port-ops/equipment-orders/:id/close]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/equipment-orders/:id/downtime", requirePerm(M, "CREAR"), (req, res) => {
  const b = req.body || {};
  if (!b.cause) return bad(res, "CAUSE_REQUIRED");
  if (!(Number(b.minutes) > 0)) return bad(res, "MINUTES_REQUIRED");
  const o = db.prepare("SELECT id FROM equipment_service_orders WHERE id = ?").get(req.params.id);
  if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const info = db.prepare(`INSERT INTO equipment_downtime
    (service_order_id, cause, minutes, responsible_party, started_at, ended_at, note)
    VALUES (?,?,?,?,?,?,?)`).run(o.id, b.cause, Number(b.minutes),
    b.responsible_party || "NEUTRO", b.started_at ?? null, b.ended_at ?? null, b.note ?? null);
  return ok(res, { id: info.lastInsertRowid });
});

router.get("/gang-controls", requirePerm(M, "VER"), (_req, res) => {
  return ok(res, { controls: db.prepare(
    "SELECT * FROM gang_controls ORDER BY id DESC LIMIT 100").all() });
});

router.post("/gang-controls", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.shift_date) return bad(res, "SHIFT_DATE_REQUIRED");
    const num = ops.nextNumber("CUADRILLA", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO gang_controls
      (control_number, vessel_name, hold_ref, shift_date, shift, foreman_name, workers_count,
       start_at, end_at, tons_moved, packages_moved, rate, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.vessel_name ?? null, b.hold_ref ?? null,
      b.shift_date, b.shift || "DIURNO", b.foreman_name ?? null, b.workers_count ?? null,
      b.start_at ?? null, b.end_at ?? null, b.tons_moved ?? null, b.packages_moved ?? null,
      b.rate ?? null, req.user.id);
    audit(req, "GANG_CONTROL_CREATE", "gang_control", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, control_number: number });
  } catch (e) {
    console.error("[POST /port-ops/gang-controls]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
