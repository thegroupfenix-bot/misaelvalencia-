"use strict";
// Torre de Control — estados del despacho, plazos legales y anticipos.
// Aquí se pierde plata por no reclamar a tiempo y por fletes mal liquidados:
// las pruebas van a esos bordes.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-ct";

const db = require("../db/database");
const ct = require("../services/controlTower");

let seq = 0;

// Una factura real para referenciar: el manifiesto la exige y hay llave foránea.
const FACTURA_ID = db.prepare(`INSERT INTO fe_documents
  (doc_type, client_name, issue_date, total, status)
  VALUES ('FACTURA_VENTA','Flete de prueba','2026-12-06',2800000,'ACEPTADA_DIAN')`)
  .run().lastInsertRowid;

function mkDispatch(over = {}) {
  const code = `DSP-TEST-${++seq}`;
  const info = db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, planned_kg, freight_value, security_cleared)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(code, over.state || "CREADO",
    over.carrier_name || "Transportes del Caribe", over.vehicle_plate || "WGY123",
    over.driver_name || "Pedro Ruiz", over.client_name || "Agro Caribe",
    over.product || "Urea granular", over.planned_kg ?? 34000,
    over.freight_value ?? 2800000, over.security_cleared ?? 0);
  return info.lastInsertRowid;
}

// Lleva un despacho hasta el estado pedido recorriendo el camino válido.
const CAMINO = ["ASIGNADO", "ENTURNADO", "SEGURIDAD_APROBADA", "LISTO_PARA_CARGUE",
                "TARADO", "EN_CARGUE", "CARGADO", "DESTARADO", "DOCUMENTOS_EMITIDOS",
                "EN_RUTA", "ARRIBO_DESTINO", "EN_DESCARGUE", "ENTREGADO",
                "CUMPLIDO_REMESA", "CUMPLIDO_MANIFIESTO", "LIQUIDADO", "CERRADO"];

function avanzarHasta(id, target) {
  for (const s of CAMINO) {
    if (s === "SEGURIDAD_APROBADA") {
      db.prepare("UPDATE ct_dispatches SET security_cleared = 1 WHERE id = ?").run(id);
    }
    if (s === "DOCUMENTOS_EMITIDOS") {
      db.prepare("UPDATE ct_dispatches SET net_kg = 34000 WHERE id = ?").run(id);
    }
    if (s === "CUMPLIDO_MANIFIESTO") {
      db.prepare("UPDATE ct_dispatches SET invoice_document_id = ? WHERE id = ?").run(FACTURA_ID, id);
    }
    const r = ct.transition(id, s);
    if (!r.ok) return { ok: false, stuck_at: s, ...r };
    if (s === target) return { ok: true };
  }
  return { ok: true };
}

// ─── Máquina de estados ──────────────────────────────────────────────────────

test("el despacho tiene los veintidós estados del recorrido", () => {
  assert.equal(Object.keys(ct.TRANSITIONS).length, 22);
});

test("el recorrido completo es transitable paso a paso", () => {
  const id = mkDispatch();
  const r = avanzarHasta(id, "CERRADO");
  assert.equal(r.ok, true, r.stuck_at ? `se atascó en ${r.stuck_at}: ${r.error}` : "");
  assert.equal(db.prepare("SELECT state FROM ct_dispatches WHERE id = ?").get(id).state, "CERRADO");
});

// Ningún estado puede saltarse dos pasos adelante.
for (let i = 0; i < CAMINO.length - 2; i++) {
  test(`no se salta de ${CAMINO[i]} a ${CAMINO[i + 2]}`, () => {
    assert.equal(ct.canTransition(CAMINO[i], CAMINO[i + 2]), false);
  });
}

test("los estados finales no admiten transiciones", () => {
  assert.deepEqual(ct.TRANSITIONS.CERRADO, []);
  assert.deepEqual(ct.TRANSITIONS.ANULADO, []);
});

test("un vehículo rechazado puede reasignarse", () => {
  assert.equal(ct.canTransition("RECHAZADO", "ASIGNADO"), true);
});

test("el repesaje vuelve a destarado", () => {
  assert.equal(ct.canTransition("DESTARADO", "REPESAJE"), true);
  assert.equal(ct.canTransition("REPESAJE", "DESTARADO"), true);
});

test("un accidente congela el despacho pero permite retomar", () => {
  assert.equal(ct.canTransition("EN_RUTA", "ACCIDENTE"), true);
  assert.equal(ct.canTransition("ACCIDENTE", "EN_RUTA"), true);
});

test("una transición inválida no cambia el estado", () => {
  const id = mkDispatch();
  const r = ct.transition(id, "EN_RUTA");
  assert.equal(r.ok, false);
  assert.equal(r.error, "INVALID_TRANSITION");
  assert.ok(Array.isArray(r.allowed));
  assert.equal(db.prepare("SELECT state FROM ct_dispatches WHERE id = ?").get(id).state, "CREADO");
});

test("cada transición deja evento con origen y actor", () => {
  const id = mkDispatch();
  ct.transition(id, "ASIGNADO", { source: "TRANSPORTADORA", actorName: "Coordinador" });
  const e = db.prepare("SELECT * FROM ct_events WHERE dispatch_id = ?").get(id);
  assert.equal(e.to_state, "ASIGNADO");
  assert.equal(e.source, "TRANSPORTADORA");
  assert.equal(e.actor_name, "Coordinador");
});

test("un despacho inexistente no transiciona", () => {
  assert.equal(ct.transition(999999, "ASIGNADO").error, "DISPATCH_NOT_FOUND");
});

// ─── Controles bloqueantes ───────────────────────────────────────────────────

test("sin estudio de seguridad aprobado el vehículo no carga", () => {
  const id = mkDispatch();
  ct.transition(id, "ASIGNADO");
  ct.transition(id, "ENTURNADO");
  const r = ct.transition(id, "SEGURIDAD_APROBADA");
  assert.equal(r.ok, false);
  assert.equal(r.error, "SECURITY_NOT_CLEARED");
});

test("con estudio aprobado sí avanza", () => {
  const id = mkDispatch({ security_cleared: 1 });
  ct.transition(id, "ASIGNADO");
  ct.transition(id, "ENTURNADO");
  assert.equal(ct.transition(id, "SEGURIDAD_APROBADA").ok, true);
});

test("no se emiten documentos sin peso neto", () => {
  const id = mkDispatch({ security_cleared: 1 });
  for (const s of ["ASIGNADO","ENTURNADO","SEGURIDAD_APROBADA","LISTO_PARA_CARGUE",
                   "TARADO","EN_CARGUE","CARGADO","DESTARADO"]) ct.transition(id, s);
  const r = ct.transition(id, "DOCUMENTOS_EMITIDOS");
  assert.equal(r.error, "NET_WEIGHT_REQUIRED");
  assert.match(r.detail, /tara y destara/);
});

test("el manifiesto no se cumple antes que la remesa", () => {
  const id = mkDispatch({ security_cleared: 1 });
  db.prepare("UPDATE ct_dispatches SET state = 'ENTREGADO', net_kg = 34000 WHERE id = ?").run(id);
  const r = ct.transition(id, "CUMPLIDO_MANIFIESTO");
  assert.equal(r.error, "INVALID_TRANSITION");
});

test("el manifiesto exige la factura del flete reportada", () => {
  const id = mkDispatch({ security_cleared: 1 });
  db.prepare(`UPDATE ct_dispatches SET state = 'CUMPLIDO_REMESA', net_kg = 34000,
    remesa_fulfilled_at = datetime('now') WHERE id = ?`).run(id);
  const r = ct.transition(id, "CUMPLIDO_MANIFIESTO");
  assert.equal(r.error, "FREIGHT_INVOICE_REQUIRED");
  assert.match(r.detail, /factura electrónica/);
});

test("con remesa cumplida y factura el manifiesto sí se cumple", () => {
  const id = mkDispatch({ security_cleared: 1 });
  db.prepare(`UPDATE ct_dispatches SET state = 'CUMPLIDO_REMESA', net_kg = 34000,
    remesa_fulfilled_at = datetime('now'), invoice_document_id = ? WHERE id = ?`).run(FACTURA_ID, id);
  assert.equal(ct.transition(id, "CUMPLIDO_MANIFIESTO").ok, true);
});

// ─── Pesos ───────────────────────────────────────────────────────────────────

test("el neto es bruto menos tara", () => {
  const id = mkDispatch();
  const r = ct.recordWeights({ dispatchId: id, tareKg: 14500, grossKg: 48500 });
  assert.equal(r.net_kg, 34000);
});

test("el bruto debe superar la tara", () => {
  const id = mkDispatch();
  const r = ct.recordWeights({ dispatchId: id, tareKg: 20000, grossKg: 15000 });
  assert.equal(r.error, "GROSS_BELOW_TARE");
});

test("tara o bruto en cero se rechazan", () => {
  const id = mkDispatch();
  assert.equal(ct.recordWeights({ dispatchId: id, tareKg: 0, grossKg: 40000 }).error, "TARE_REQUIRED");
  assert.equal(ct.recordWeights({ dispatchId: id, tareKg: 14000, grossKg: 0 }).error, "GROSS_REQUIRED");
});

test("el neto se compara contra lo planeado", () => {
  const id = mkDispatch({ planned_kg: 34000 });
  const r = ct.recordWeights({ dispatchId: id, tareKg: 14500, grossKg: 48160 });
  assert.equal(r.net_kg, 33660);
  assert.equal(r.deviation_pct, 1);
});

for (const tare of [8000, 14500, 18500]) {
  for (const carga of [10000, 25000, 34000]) {
    test(`el neto es exacto con tara ${tare} y carga ${carga}`, () => {
      const id = mkDispatch();
      assert.equal(ct.recordWeights({ dispatchId: id, tareKg: tare,
        grossKg: tare + carga }).net_kg, carga);
    });
  }
}

// ─── Plazo de protesta ───────────────────────────────────────────────────────

test("un faltante notorio se protesta el mismo día de la entrega", () => {
  assert.equal(ct.protestDeadline({ deliveredAt: "2026-12-06", notorious: true }), "2026-12-06");
});

test("un faltante no notorio tiene tres días", () => {
  assert.equal(ct.protestDeadline({ deliveredAt: "2026-12-06", notorious: false }), "2026-12-09");
});

test("el plazo cruza fin de mes correctamente", () => {
  assert.equal(ct.protestDeadline({ deliveredAt: "2026-12-30", notorious: false }), "2027-01-02");
});

test("el plazo cruza año bisiesto correctamente", () => {
  assert.equal(ct.protestDeadline({ deliveredAt: "2028-02-27", notorious: false }), "2028-03-01");
});

test("sin fecha de entrega no hay plazo", () => {
  assert.equal(ct.protestDeadline({ deliveredAt: null, notorious: false }), null);
});

test("detectar fuera de plazo advierte que se pierde el reclamo", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-08",
    notorious: false });
  assert.equal(r.within_deadline, false);
  assert.match(r.warning, /se pierde/);
  assert.equal(r.claimable, false);
});

test("detectar dentro de plazo deja el reclamo vivo", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-03",
    notorious: false });
  assert.equal(r.within_deadline, true);
  assert.equal(r.warning, null);
});

test("un faltante notorio detectado al día siguiente ya está fuera de plazo", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-02",
    notorious: true });
  assert.equal(r.within_deadline, false);
});

test("el último día del plazo todavía cuenta", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-04",
    notorious: false });
  assert.equal(r.within_deadline, true);
});

// Recorre los días posteriores a la entrega.
for (let d = 0; d <= 6; d++) {
  const fecha = new Date(Date.UTC(2026, 11, 1 + d)).toISOString().slice(0, 10);
  const esperado = d <= 3;
  test(`un faltante no notorio detectado ${d} día(s) después ${esperado ? "sí" : "no"} es reclamable`, () => {
    const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: fecha, notorious: false });
    assert.equal(r.within_deadline, esperado);
  });
}

// ─── Tolerancia de merma ─────────────────────────────────────────────────────

test("solo se reclama el exceso sobre la tolerancia pactada", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-02",
    notorious: false, quantityKg: 500, tolerancePct: 0.5, plannedKg: 34000 });
  assert.equal(r.tolerance_kg, 170);
  assert.equal(r.excess_kg, 330);
  assert.equal(r.claimable, true);
});

test("un faltante dentro de la tolerancia no es reclamable", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-02",
    notorious: false, quantityKg: 100, tolerancePct: 0.5, plannedKg: 34000 });
  assert.equal(r.excess_kg, 0);
  assert.equal(r.claimable, false);
});

test("sin tolerancia definida no se inventa una", () => {
  const r = ct.evaluateIssue({ deliveredAt: "2026-12-01", detectedAt: "2026-12-02",
    notorious: false, quantityKg: 500 });
  assert.equal(r.tolerance_kg, null);
  assert.equal(r.excess_kg, null);
});

// ─── Tiempos legales ─────────────────────────────────────────────────────────

test("un cargue dentro de ocho horas no excede el límite", () => {
  const t = ct.operationTimes({ loading_started_at: "2026-12-06 08:00:00",
    loading_ended_at: "2026-12-06 15:00:00" });
  assert.equal(t.loading_hours, 7);
  assert.equal(t.exceeds_legal_limit, false);
  assert.equal(t.loading_excess, 0);
});

test("un cargue de once horas excede el límite en tres", () => {
  const t = ct.operationTimes({ loading_started_at: "2026-12-06 08:00:00",
    loading_ended_at: "2026-12-06 19:00:00" });
  assert.equal(t.loading_excess, 3);
  assert.equal(t.exceeds_legal_limit, true);
});

test("el descargue también tiene límite de ocho horas", () => {
  const t = ct.operationTimes({ unloading_started_at: "2026-12-07 06:00:00",
    unloading_ended_at: "2026-12-07 17:00:00" });
  assert.equal(t.unloading_excess, 3);
  assert.equal(t.exceeds_legal_limit, true);
});

test("sin fechas no se inventan tiempos", () => {
  const t = ct.operationTimes({});
  assert.equal(t.loading_hours, null);
  assert.equal(t.exceeds_legal_limit, false);
});

test("exactamente ocho horas no excede", () => {
  const t = ct.operationTimes({ loading_started_at: "2026-12-06 08:00:00",
    loading_ended_at: "2026-12-06 16:00:00" });
  assert.equal(t.loading_hours, 8);
  assert.equal(t.exceeds_legal_limit, false);
});

// ─── Mínimo de flete ─────────────────────────────────────────────────────────

test("un flete por debajo del mínimo bloquea el manifiesto", () => {
  const r = ct.checkFreightFloor({ freightValue: 2500000, sicetacMinimum: 2800000 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "FREIGHT_BELOW_MINIMUM");
  assert.equal(r.shortfall, 300000);
});

test("un flete por encima del mínimo pasa con su margen", () => {
  const r = ct.checkFreightFloor({ freightValue: 3000000, sicetacMinimum: 2800000 });
  assert.equal(r.ok, true);
  assert.equal(r.margin, 200000);
});

test("un flete igual al mínimo pasa", () => {
  assert.equal(ct.checkFreightFloor({ freightValue: 2800000, sicetacMinimum: 2800000 }).ok, true);
});

test("sin referencia del mínimo se advierte en vez de bloquear", () => {
  const r = ct.checkFreightFloor({ freightValue: 2500000 });
  assert.equal(r.ok, true);
  assert.equal(r.checked, false);
  assert.match(r.note, /verificar/);
});

test("un flete en cero se rechaza", () => {
  assert.equal(ct.checkFreightFloor({ freightValue: 0, sicetacMinimum: 100 }).error,
    "FREIGHT_REQUIRED");
});

// ─── Anticipos ───────────────────────────────────────────────────────────────

function mkAdvance(value, settled = []) {
  const id = db.prepare(`INSERT INTO ct_advances
    (advance_code, carrier_name, freight_value, advance_value, status, disbursed_at)
    VALUES (?,?,?,?,'DESEMBOLSADO',datetime('now'))`)
    .run(`ANT-${++seq}`, "Transportes del Caribe", value * 2, value).lastInsertRowid;
  const ins = db.prepare(`INSERT INTO ct_advance_settlements (advance_id, evidence_ref, value)
    VALUES (?,?,?)`);
  settled.forEach((v, i) => ins.run(id, `soporte-${i}.pdf`, v));
  return id;
}

test("el saldo del anticipo resta lo legalizado", () => {
  const b = ct.advanceBalance(mkAdvance(1000000, [400000, 300000]));
  assert.equal(b.settled_value, 700000);
  assert.equal(b.pending, 300000);
  assert.equal(b.fully_settled, false);
});

test("un anticipo totalmente legalizado se marca como tal", () => {
  const b = ct.advanceBalance(mkAdvance(500000, [500000]));
  assert.equal(b.pending, 0);
  assert.equal(b.fully_settled, true);
});

test("un anticipo sin legalizar queda entero pendiente", () => {
  const b = ct.advanceBalance(mkAdvance(800000));
  assert.equal(b.settled_value, 0);
  assert.equal(b.pending, 800000);
});

test("un anticipo inexistente no tiene saldo", () => {
  assert.equal(ct.advanceBalance(999999), null);
});

test("el consolidado agrupa por transportadora", () => {
  mkAdvance(1000000, [200000]);
  const r = ct.advancesByCarrier();
  const c = r.find(x => x.carrier === "Transportes del Caribe");
  assert.ok(c);
  assert.ok(c.advances >= 1);
  assert.ok(c.pending > 0);
});

test("el consolidado ordena por saldo pendiente", () => {
  const r = ct.advancesByCarrier();
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].pending >= r[i].pending);
});

test("un anticipo viejo sin legalizar se reporta como vencido", () => {
  const id = mkAdvance(900000);
  db.prepare("UPDATE ct_advances SET disbursed_at = datetime('now','-70 days') WHERE id = ?").run(id);
  const c = ct.advancesByCarrier().find(x => x.carrier === "Transportes del Caribe");
  assert.ok(c.overdue_60 >= 900000);
});

// ─── Cola del registro nacional ──────────────────────────────────────────────

test("el mensaje se persiste antes de enviarse", () => {
  const id = mkDispatch();
  const r = ct.enqueueRndc({ dispatchId: id, processId: "3", processName: "Expedir remesa",
    payload: { placa: "WGY123" } });
  assert.equal(r.ok, true);
  assert.equal(db.prepare("SELECT status FROM ct_rndc_queue WHERE id = ?").get(r.id).status,
    "PENDIENTE");
});

test("encolar el mismo mensaje dos veces no lo duplica", () => {
  const id = mkDispatch();
  const payload = { placa: "ABC123", peso: 34000 };
  const a = ct.enqueueRndc({ dispatchId: id, processId: "3", payload });
  const b = ct.enqueueRndc({ dispatchId: id, processId: "3", payload });
  assert.equal(a.id, b.id);
  assert.equal(b.duplicate, true);
});

test("encolar exige el proceso", () => {
  assert.equal(ct.enqueueRndc({ dispatchId: 1, payload: {} }).error, "PROCESS_REQUIRED");
});

test("un error de red se reintenta", () => {
  const q = ct.enqueueRndc({ processId: "4", payload: { x: Math.random() } });
  const r = ct.markRndcResult({ queueId: q.id, success: false, errorCode: "TIMEOUT",
    errorMessage: "sin respuesta" });
  assert.equal(r.status, "PENDIENTE");
  assert.equal(r.error_kind, "TRANSITORIO");
  assert.match(r.detail, /reintenta/);
});

test("un error de validación necesita corrección humana", () => {
  const q = ct.enqueueRndc({ processId: "4", payload: { x: Math.random() } });
  const r = ct.markRndcResult({ queueId: q.id, success: false, errorCode: "CONDUCTOR_NO_EXISTE",
    errorMessage: "cédula no registrada" });
  assert.equal(r.status, "RECHAZADO");
  assert.equal(r.error_kind, "VALIDACION");
  assert.match(r.detail, /corrección manual/);
});

test("el éxito guarda el número de radicación", () => {
  const q = ct.enqueueRndc({ processId: "3", payload: { x: Math.random() } });
  const r = ct.markRndcResult({ queueId: q.id, success: true, radicationNo: "RAD-998877" });
  assert.equal(r.status, "ACEPTADO");
  assert.equal(db.prepare("SELECT radication_no FROM ct_rndc_queue WHERE id = ?").get(q.id).radication_no,
    "RAD-998877");
});

test("cada intento se cuenta", () => {
  const q = ct.enqueueRndc({ processId: "4", payload: { x: Math.random() } });
  ct.markRndcResult({ queueId: q.id, success: false, errorCode: "TIMEOUT" });
  ct.markRndcResult({ queueId: q.id, success: false, errorCode: "TIMEOUT" });
  assert.equal(db.prepare("SELECT attempts FROM ct_rndc_queue WHERE id = ?").get(q.id).attempts, 2);
});

test("todos los errores transitorios se reintentan", () => {
  for (const code of ct.TRANSIENT_ERRORS) {
    const q = ct.enqueueRndc({ processId: "5", payload: { c: code, r: Math.random() } });
    assert.equal(ct.markRndcResult({ queueId: q.id, success: false, errorCode: code }).error_kind,
      "TRANSITORIO", `${code} debe reintentarse`);
  }
});

test("marcar un mensaje inexistente devuelve error", () => {
  assert.equal(ct.markRndcResult({ queueId: 999999, success: true }).error, "QUEUE_ITEM_NOT_FOUND");
});

// ─── Semillas ────────────────────────────────────────────────────────────────

test("las rutas principales desde Barranquilla están sembradas", () => {
  const codes = db.prepare("SELECT code FROM ct_routes").all().map(r => r.code);
  assert.ok(codes.includes("BAQ-BOG"));
  assert.ok(codes.includes("BAQ-MDE"));
});

test("las rutas declaran su nivel de riesgo", () => {
  const r = db.prepare("SELECT risk_level FROM ct_routes WHERE code = 'BAQ-BOG'").get();
  assert.equal(r.risk_level, "ALTO");
});

test("hay geocercas de origen, parada y zona de riesgo", () => {
  const kinds = db.prepare("SELECT DISTINCT fence_kind FROM ct_geofences").all().map(g => g.fence_kind);
  assert.ok(kinds.includes("ORIGEN"));
  assert.ok(kinds.includes("PARADA_AUTORIZADA"));
  assert.ok(kinds.includes("ZONA_RIESGO"));
});
