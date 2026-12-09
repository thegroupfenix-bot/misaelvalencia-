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
// GOS-52 · Las novedades de entrega las crea `entityCreate`, que es donde se
// guarda la evaluación del plazo de reclamo del artículo 1028.
const ec = require("../services/entityCreate");

let seq = 0;

// Una factura real para referenciar: el manifiesto la exige y hay llave foránea.
//
// GOS-85 · Con su EMPRESA. `fe_documents` entró en ORG_SCOPED al contestar el
// dueño que las facturas existentes son de GLV Services SAS, y el detector de
// arneses de GOS-82 señaló esta siembra al minuto. Se usa la empresa PROPIA
// porque esta fila se siembra antes de que exista el usuario de prueba, que es
// exactamente lo que hace el sistema cuando una factura se emite sin emisor
// conocido.
const FACTURA_ID = db.prepare(`INSERT INTO fe_documents
  (doc_type, client_name, issue_date, total, status, organization_id)
  VALUES ('FACTURA_VENTA','Flete de prueba','2026-12-06',2800000,'ACEPTADA_DIAN',
          (SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1))`)
  .run().lastInsertRowid;

// GOS-51 · Un usuario de GLV, y los despachos quedan a su nombre.
//
// POR QUÉ HIZO FALTA
//
// `ct_dispatches` no tiene columna de organización —deuda de la Fase 5 del
// alcance— así que la empresa de un despacho se deduce de QUIÉN LO CREÓ, y las
// escrituras acotadas lo exigen.
//
// Este ayudante no ponía `created_by`, o sea que creaba despachos sin dueño,
// que es algo que el camino real nunca produce: `entityCreate.createDispatch`
// siempre lo sella. El montaje era menos realista que el código, y por eso mis
// pruebas del RNDC fallaron al acotar el UPDATE: pedían escribir en un despacho
// que no pertenecía a nadie.
const USUARIO_PRUEBA = (() => {
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const existente = db.prepare("SELECT id FROM users WHERE username='ct_prueba'").get();
  if (existente) return existente.id;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('ct_prueba','x','LOGISTICS','ct_prueba','ct_prueba@t.glv',1,?)`)
    .run(org).lastInsertRowid;
})();

function mkDispatch(over = {}) {
  const code = `DSP-TEST-${++seq}`;
  // GOS-59 · El ayudante lleva la medida de la carga, como la ruta real.
  // GOS-72 · Y la EMPRESA, como la ruta real.
  //
  // `ct_dispatches` tiene columna de organización desde GOS-72 y sus consultas
  // la exigen. Un arnés que siembra despachos sin empresa crea filas que el
  // código no puede ver, y las pruebas salen rojas por una razón que no es el
  // defecto que miden. Es la octava vez en esta sesión que un arnés resulta
  // menos realista que el sistema.
  const orgDelCreador = db.prepare(
    "SELECT organization_id FROM users WHERE id = ?")
    .get(over.created_by ?? USUARIO_PRUEBA)?.organization_id ?? null;
  const info = db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, planned_kg, freight_value, security_cleared, created_by,
     cargo_measure, planned_units, cargo_unit_name, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, over.state || "CREADO",
    over.carrier_name || "Transportes del Caribe", over.vehicle_plate || "WGY123",
    over.driver_name || "Pedro Ruiz", over.client_name || "Agro Caribe",
    over.product || "Urea granular", over.planned_kg ?? 34000,
    over.freight_value ?? 2800000, over.security_cleared ?? 0,
    over.created_by ?? USUARIO_PRUEBA,
    over.cargo_measure ?? "PESO", over.planned_units ?? null,
    over.cargo_unit_name ?? null, orgDelCreador);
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

// ─── GOS-110 · El peso no se reescribe después de entregado ─────────────────
//
// Lo midió el auditor adversario: reescribió el peso neto de un despacho ya
// ENTREGADO —de 32.000 a 25.000— y de uno CERRADO —de 32.000 a 45.000—, las
// dos veces aceptado. El peso neto es la base de la remesa, del flete y del
// faltante que se le reclama al transportador.

const SUPERUSUARIO = (() => {
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const existente = db.prepare("SELECT id FROM users WHERE username='ct_super'").get();
  if (existente) return existente.id;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('ct_super','x','SUPER_ADMIN','ct_super','ct_super@t.glv',1,?)`)
    .run(org).lastInsertRowid;
})();

const netoDe = (id) => db.prepare("SELECT net_kg FROM ct_dispatches WHERE id = ?").get(id).net_kg;

for (const estado of ["ENTREGADO", "LIQUIDADO", "CERRADO"]) {
  test(`GOS-110: el peso de un despacho ${estado} no se reescribe`, () => {
    const id = mkDispatch();
    const camino = avanzarHasta(id, estado);
    assert.equal(camino.ok, true, JSON.stringify(camino));
    // El neto con el que el despacho llegó a su estado terminal: es el que ya
    // se usó para la remesa y el flete.
    const antes = netoDe(id);
    assert.ok(antes > 0, "el despacho entregado tiene un neto registrado");

    const r = ct.recordWeights({ dispatchId: id, tareKg: 14000, grossKg: 39000,
                                 userId: USUARIO_PRUEBA });
    assert.equal(r.ok, false);
    assert.equal(r.error, "DESPACHO_EN_ESTADO_TERMINAL");
    assert.equal(r.state, estado);
    assert.equal(netoDe(id), antes, "el neto que ya se facturó no se movió");
  });
}

test("GOS-110: un superusuario SÍ puede repesar, y queda marcado", () => {
  // La excepción de la respuesta 16 del dueño: cerrado no se modifica SALVO
  // superusuario. Sin ella, un peso mal capturado quedaría mal para siempre.
  const id = mkDispatch();
  assert.equal(avanzarHasta(id, "CERRADO").ok, true);
  const antes = netoDe(id);

  const r = ct.recordWeights({ dispatchId: id, tareKg: 14000, grossKg: 48500,
                               userId: SUPERUSUARIO });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.net_kg, 34500);

  const ev = db.prepare(`SELECT event_type, user_id, payload_json, note FROM ct_events
    WHERE dispatch_id = ? AND event_type = 'REPESAJE' ORDER BY id DESC LIMIT 1`).get(id);
  assert.ok(ev, "el repesaje deja evento en la bitácora DEL DESPACHO, no solo en auditoría");
  assert.equal(ev.user_id, SUPERUSUARIO);
  const p = JSON.parse(ev.payload_json);
  assert.equal(p.antes.net_kg, antes, "el evento dice de cuánto a cuánto");
  assert.equal(p.ahora.net_kg, 34500);
  assert.match(ev.note, /superusuario/);
});

test("GOS-110: el primer pesaje deja evento PESAJE, no REPESAJE", () => {
  const id = mkDispatch();
  ct.recordWeights({ dispatchId: id, tareKg: 14000, grossKg: 46000, userId: USUARIO_PRUEBA });
  const ev = db.prepare(`SELECT event_type FROM ct_events
    WHERE dispatch_id = ? ORDER BY id DESC LIMIT 1`).get(id);
  assert.equal(ev.event_type, "PESAJE");
});

test("GOS-110: antes de entregar el peso se corrige sin pedir permiso", () => {
  // La mitad que impide que el candado estorbe: un error de báscula se corrige
  // en el momento, y es el caso frecuente.
  const id = mkDispatch();
  ct.recordWeights({ dispatchId: id, tareKg: 14000, grossKg: 46000, userId: USUARIO_PRUEBA });
  assert.equal(avanzarHasta(id, "EN_RUTA").ok, true);
  const r = ct.recordWeights({ dispatchId: id, tareKg: 14500, grossKg: 46000,
                               userId: USUARIO_PRUEBA });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.net_kg, 31500);
});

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

// GOS-82 · El anticipo nace con su EMPRESA, y las pruebas lo consultan CON
// usuario, que es como lo hace la ruta.
//
// Sembraba sin `organization_id` y las pruebas llamaban
// `ct.advanceBalance(id)` sin usuario, así que el filtro quedaba en `1=1`.
// Pasaban, y medían la aritmética correctamente, pero por un camino que
// producción no recorre: desde GOS-73 la ruta pasa `req.user.id`.
//
// Una prueba que ejercita un camino que el sistema no usa no protege ese
// camino. Es la misma lección que los cuatro arneses de GOS-80 y GOS-81, y la
// diferencia es que acá no había un defecto detrás: solo una prueba midiendo
// menos de lo que creía.
function mkAdvance(value, settled = []) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(USUARIO_PRUEBA)?.organization_id ?? null;
  const id = db.prepare(`INSERT INTO ct_advances
    (advance_code, carrier_name, freight_value, advance_value, status, disbursed_at,
     created_by, organization_id)
    VALUES (?,?,?,?,'DESEMBOLSADO',datetime('now'),?,?)`)
    .run(`ANT-${++seq}`, "Transportes del Caribe", value * 2, value,
         USUARIO_PRUEBA, org).lastInsertRowid;
  const ins = db.prepare(`INSERT INTO ct_advance_settlements (advance_id, evidence_ref, value)
    VALUES (?,?,?)`);
  settled.forEach((v, i) => ins.run(id, `soporte-${i}.pdf`, v));
  return id;
}

test("el saldo del anticipo resta lo legalizado", () => {
  const b = ct.advanceBalance(mkAdvance(1000000, [400000, 300000]), USUARIO_PRUEBA);
  assert.equal(b.settled_value, 700000);
  assert.equal(b.pending, 300000);
  assert.equal(b.fully_settled, false);
});

test("un anticipo totalmente legalizado se marca como tal", () => {
  const b = ct.advanceBalance(mkAdvance(500000, [500000]), USUARIO_PRUEBA);
  assert.equal(b.pending, 0);
  assert.equal(b.fully_settled, true);
});

test("un anticipo sin legalizar queda entero pendiente", () => {
  const b = ct.advanceBalance(mkAdvance(800000), USUARIO_PRUEBA);
  assert.equal(b.settled_value, 0);
  assert.equal(b.pending, 800000);
});

test("un anticipo inexistente no tiene saldo", () => {
  assert.equal(ct.advanceBalance(999999, USUARIO_PRUEBA), null);
});

test("el consolidado agrupa por transportadora", () => {
  mkAdvance(1000000, [200000]);
  const r = ct.advancesByCarrier(USUARIO_PRUEBA);
  const c = r.find(x => x.carrier === "Transportes del Caribe");
  assert.ok(c);
  assert.ok(c.advances >= 1);
  // GOS-137 · Los campos se llaman como los lee la PANTALLA —`advance_total`,
  // `settled_total`, `balance`— porque antes devolvía `total`, `settled` y
  // `pending` y la tabla «Anticipos por transportadora» mostraba esas
  // columnas EN BLANCO.
  assert.ok(c.balance > 0);
});

test("el consolidado ordena por saldo pendiente", () => {
  const r = ct.advancesByCarrier(USUARIO_PRUEBA);
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].balance >= r[i].balance);
});

test("un anticipo viejo sin legalizar se reporta como vencido", () => {
  const id = mkAdvance(900000);
  db.prepare("UPDATE ct_advances SET disbursed_at = datetime('now','-70 days') WHERE id = ?").run(id);
  const c = ct.advancesByCarrier(USUARIO_PRUEBA).find(x => x.carrier === "Transportes del Caribe");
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

// ─── GOS-51 · La cola del RNDC dejó de ser de solo escritura ────────────────
//
// EL DEFECTO
//
// `markRndcResult` estaba definida y exportada, con la lógica completa: separa
// un error TRANSITORIO —que se reintenta— de uno de VALIDACIÓN —que necesita
// que alguien corrija—, sube los intentos y guarda el radicado.
//
// Y NINGUNA RUTA LA LLAMABA. Siete referencias en estas pruebas, cero en
// `routes/`. O sea que la lógica estaba probada y era inalcanzable desde la
// aplicación:
//
//   - todo ítem quedaba PENDIENTE para siempre;
//   - `attempts` nunca subía ni `error_kind` se llenaba, así que la distinción
//     transitorio/validación —el corazón del diseño— no se podía alcanzar;
//   - `ct_dispatches.rndc_remesa` y `rndc_manifiesto` no las escribía NADIE, y
//     la pantalla SÍ las muestra en la ficha del despacho.
//
// Y eso último no es cosmético: el número de la remesa y el del manifiesto son
// con lo que el conductor responde en un puesto de control. Si el sistema no
// los tiene, nadie se los puede leer cuando llama desde la carretera.

test("GOS-51: el radicado llega al despacho, que es donde se consulta", () => {
  const id = mkDispatch();
  const q = ct.enqueueRndc({ dispatchId: id, processId: "3",
    processName: "Expedir remesa", documentKind: "REMESA",
    payload: { placa: "RND001" } });
  assert.equal(q.ok, true, JSON.stringify(q));

  // Antes: siempre null, para siempre.
  assert.equal(db.prepare("SELECT rndc_remesa FROM ct_dispatches WHERE id = ?")
                 .get(id).rndc_remesa, null);

  const r = ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-2026-77001", userId: USUARIO_PRUEBA });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.en_el_despacho, true);

  assert.equal(db.prepare("SELECT rndc_remesa FROM ct_dispatches WHERE id = ?")
                 .get(id).rndc_remesa, "RAD-2026-77001",
    "el radicado tiene que quedar en el despacho: es lo que el conductor " +
    "necesita que alguien le lea en un puesto de control");

  const fila = db.prepare("SELECT * FROM ct_rndc_queue WHERE id = ?").get(q.id);
  assert.equal(fila.status, "ACEPTADO");
  assert.equal(fila.attempts, 1, "los intentos tienen que subir");
  assert.ok(fila.last_attempt_at);
});

test("un manifiesto radicado va a su propia columna, no a la de la remesa", () => {
  const id = mkDispatch();
  const q = ct.enqueueRndc({ dispatchId: id, processId: "4",
    processName: "Expedir manifiesto", documentKind: "MANIFIESTO",
    payload: { placa: "RND002" } });
  ct.markRndcResult({ queueId: q.id, success: true, radicationNo: "MAN-2026-88002",
    userId: USUARIO_PRUEBA });

  const d = db.prepare("SELECT rndc_remesa, rndc_manifiesto FROM ct_dispatches WHERE id = ?")
    .get(id);
  assert.equal(d.rndc_manifiesto, "MAN-2026-88002");
  assert.equal(d.rndc_remesa, null,
    "un manifiesto anotado como remesa es peor que no anotarlo: el conductor " +
    "daría el número equivocado");
});

test("un error de transporte se reintenta; uno de validación no", () => {
  // El corazón del diseño, que era inalcanzable porque nada llamaba a la
  // función que lo decide.
  const id = mkDispatch();

  const t = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESA", payload: { placa: "RND003" } });
  const rt = ct.markRndcResult({ queueId: t.id, success: false,
    errorCode: "TIMEOUT", errorMessage: "sin respuesta del RNDC" });
  assert.equal(rt.status, "PENDIENTE", "un timeout vuelve a la cola");
  assert.equal(rt.error_kind, "TRANSITORIO");

  const v = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESA", payload: { placa: "RND004" } });
  const rv = ct.markRndcResult({ queueId: v.id, success: false,
    errorCode: "PLACA_NO_REGISTRADA", errorMessage: "el vehículo no está habilitado" });
  assert.equal(rv.status, "RECHAZADO",
    "un error de validación no se reintenta solo: alguien tiene que corregir");
  assert.equal(rv.error_kind, "VALIDACION");

  // Y los dos quedan separados para quien tiene que ponerse al día.
  const fila = db.prepare("SELECT error_kind, error_code, attempts FROM ct_rndc_queue WHERE id = ?")
    .get(v.id);
  assert.equal(fila.error_kind, "VALIDACION");
  assert.equal(fila.error_code, "PLACA_NO_REGISTRADA");
  assert.equal(fila.attempts, 1);
});

test("un envío ya radicado no se vuelve a radicar con otro número", () => {
  // Un reintento del operador o un conector que no vio la primera respuesta
  // sobreescribía el radicado. El radicado del RNDC es el número con el que el
  // transportador responde ante una autoridad: el primero que llegó es el bueno.
  const id = mkDispatch();
  const q = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESA", payload: { placa: "RND005" } });
  assert.equal(ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-PRIMERO", userId: USUARIO_PRUEBA }).ok, true);

  const otra = ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-SEGUNDO", userId: USUARIO_PRUEBA });
  assert.equal(otra.ok, false);
  assert.equal(otra.error, "YA_RADICADO");
  assert.equal(otra.radication_no, "RAD-PRIMERO");

  assert.equal(db.prepare("SELECT rndc_remesa FROM ct_dispatches WHERE id = ?")
                 .get(id).rndc_remesa, "RAD-PRIMERO",
    "el despacho conserva el primero");
  assert.equal(db.prepare("SELECT attempts FROM ct_rndc_queue WHERE id = ?")
                 .get(q.id).attempts, 1, "y el segundo intento no cuenta");
});

test("una radicación aceptada sin número avisa, porque no está confirmada", () => {
  const id = mkDispatch();
  const q = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESA", payload: { placa: "RND006" } });
  const r = ct.markRndcResult({ queueId: q.id, success: true });
  assert.equal(r.ok, true);
  assert.equal(r.en_el_despacho, false);
  assert.match(r.aviso, /SIN número/,
    "el RNDC siempre devuelve uno; si no llegó, la radicación no está confirmada");
});

test("un envío sin documento declarado avisa al encolar, no al radicar", () => {
  // Avisar al radicar sería tarde: ya no se puede corregir sin rehacer el envío.
  const id = mkDispatch();
  const q = ct.enqueueRndc({ dispatchId: id, processId: "9",
    payload: { placa: "RND007" } });
  assert.equal(q.ok, true);
  assert.match(q.aviso, /document_kind/,
    "tiene que avisar cuando todavía se puede corregir");

  // Y si se radica así, el número queda en la cola y se dice por qué.
  const r = ct.markRndcResult({ queueId: q.id, success: true, radicationNo: "RAD-X" });
  assert.equal(r.en_el_despacho, false);
  assert.match(r.aviso, /cola/);
});

test("un documento que no está en la lista no entra", () => {
  const id = mkDispatch();
  const r = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESITA", payload: { placa: "RND008" } });
  assert.equal(r.ok, false);
  assert.equal(r.error, "DOCUMENT_KIND_NO_VALIDO");
  assert.deepEqual(r.valid, ct.RNDC_DOCUMENTS);
});

test("un ítem de cola que no existe no revienta", () => {
  const r = ct.markRndcResult({ queueId: 999999, success: true, radicationNo: "X" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "QUEUE_ITEM_NOT_FOUND");
});

test("el radicado no se escribe en el despacho de otra empresa", () => {
  // ─── LO QUE GOS-73 CAMBIÓ EN ESTA PRUEBA, Y POR QUÉ ──────────────────────
  //
  // Cuando se escribió, `ct_rndc_queue` no tenía dueño: cualquiera podía
  // marcar el resultado de cualquier envío y lo único acotado era la ESCRITURA
  // en el despacho. Esta prueba fijaba eso —«la cola sí se marca: el resultado
  // del RNDC es un hecho»— y era lo correcto con lo que había.
  //
  // Desde GOS-73 la cola tiene su propia empresa, y el envío hereda la del
  // despacho contra el que se encola. Así que un usuario de GLV ya no llega a
  // marcar el envío de otra empresa: se detiene ANTES, al leer el envío, en
  // lugar de detenerse después, al escribir en el despacho.
  //
  // La protección no se relajó, se adelantó. Lo que se pierde es la respuesta
  // `en_el_despacho: false`, que solo tenía sentido cuando el envío ajeno se
  // podía marcar. Lo que NO cambia es el caso del conector automático: sin
  // usuario no hay filtro, y las tareas del sistema siguen marcando.
  //
  // `ct_dispatches` ya tiene columna de organización desde GOS-72, así que el
  // UPDATE usa el filtro genérico y no la deducción por `created_by`.
  //
  // Sin el acote, un `dispatch_id` en la cola apuntando al despacho de otra
  // empresa —un dato mal copiado, una fila heredada— escribiría el radicado
  // ahí. Y un radicado del RNDC en el despacho equivocado es PEOR que ninguno:
  // el conductor daría un número que no corresponde a su carga en un puesto de
  // control.
  const otraOrg = db.prepare(
    "INSERT OR IGNORE INTO organizations (code, name) VALUES ('CTOTRA','Otra empresa CT')")
    .run().lastInsertRowid
    || db.prepare("SELECT id FROM organizations WHERE code='CTOTRA'").get().id;

  const ajeno = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('ct_ajeno','x','LOGISTICS','ct_ajeno','ct_ajeno@t.glv',1,?)`)
    .run(otraOrg).lastInsertRowid;

  // El despacho es de la OTRA empresa.
  const id = mkDispatch({ created_by: ajeno });
  const q = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESA", payload: { placa: "AJENO1" } });

  // El envío quedó con la empresa de SU despacho, no con la de quien encoló.
  assert.equal(db.prepare("SELECT organization_id FROM ct_rndc_queue WHERE id = ?")
                 .get(q.id).organization_id, otraOrg);

  // Y quien registra el resultado es de GLV.
  const r = ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-NO-DEBE-ENTRAR", userId: USUARIO_PRUEBA });

  assert.equal(r.ok, false, "un envío de otra empresa no se marca");
  assert.equal(r.error, "QUEUE_ITEM_NOT_FOUND");
  // Lo que esta prueba defiende desde el primer día: el despacho ajeno sigue
  // sin radicado. Un número del RNDC en el despacho equivocado es PEOR que
  // ninguno —el conductor daría en un puesto de control un número que no
  // corresponde a su carga—.
  assert.equal(db.prepare("SELECT rndc_remesa FROM ct_dispatches WHERE id = ?")
                 .get(id).rndc_remesa, null);

  // Y el usuario de la otra empresa, que es la dueña, sí lo escribe en el suyo.
  const propio = ct.markRndcResult({ queueId: q.id, success: true,
    radicationNo: "RAD-SI-ENTRA", userId: ajeno });
  assert.equal(propio.ok, true, JSON.stringify(propio));
  assert.equal(propio.en_el_despacho, true);
  assert.equal(db.prepare("SELECT rndc_remesa FROM ct_dispatches WHERE id = ?")
                 .get(id).rndc_remesa, "RAD-SI-ENTRA");
});

test("sin saber quién registra el resultado, no se escribe en el despacho", () => {
  // Una tarea del sistema o un conector sin usuario: no se escribe sin
  // comprobar de qué empresa es el despacho, y se dice por qué en vez de
  // quedarse callado.
  const id = mkDispatch();
  const q = ct.enqueueRndc({ dispatchId: id, processId: "3",
    documentKind: "REMESA", payload: { placa: "SINUSER" } });
  const r = ct.markRndcResult({ queueId: q.id, success: true, radicationNo: "RAD-SU" });
  assert.equal(r.en_el_despacho, false);
  assert.match(r.aviso, /quién registra/);
});

// ─── GOS-52 · El plazo del reclamo queda en el expediente ───────────────────
//
// EL DEFECTO
//
// `ct_delivery_issues` tiene `protest_deadline`, `within_deadline`,
// `tolerance_kg` y `excess_kg`: los cuatro campos exactos que `evaluateIssue`
// calcula. Y `createIssue` insertaba doce columnas, sin ninguna de esas cuatro.
//
// `GET /control-tower/issues` devolvía siempre plazo y «en plazo» en `null`, y
// la única puerta al cálculo —`POST /issues/evaluate`— no la llamaba ningún
// panel. El arreglo del defecto 34 calculaba la respuesta correcta y la
// respuesta no se guardaba nunca en el expediente al que pertenece.
//
// POR QUÉ IMPORTA
//
// El plazo del artículo 1028 del Código de Comercio son tres días desde la
// entrega, el mismo día si la avería es notoria. Pasado eso el reclamo al
// transportador se pierde. Sin el plazo escrito en la novedad, nadie puede
// ordenar la lista por «lo que se vence primero», que es exactamente la
// pregunta que hace quien tiene que reclamar.

test("GOS-52: la novedad guarda el plazo de protesta que se calculó", () => {
  const id = mkDispatch({ state: "ENTREGADO" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_kg: 500 }, USUARIO_PRUEBA);
  assert.equal(r.ok, true, JSON.stringify(r));

  const fila = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.id);
  assert.equal(fila.protest_deadline, "2026-06-04",
    "tres días desde la entrega, artículo 1028");
  assert.equal(fila.within_deadline, 1, "detectada el 2, el plazo vence el 4");
});

test("una avería notoria vence el MISMO día de la entrega, y queda escrito", () => {
  const id = mkDispatch({ state: "ENTREGADO" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "AVERIA",
    detected_at: "2026-06-02", notorious: true, quantity_kg: 100 }, USUARIO_PRUEBA);
  const fila = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.id);
  assert.equal(fila.protest_deadline, "2026-06-01",
    "una avería notoria se protesta el mismo día: el plazo no son tres días");
  assert.equal(fila.within_deadline, 0,
    "detectada el 2 con plazo el 1: fuera de plazo, y así tiene que quedar");
  assert.equal(r.claimable, false);
});

test("con fechas incoherentes el «en plazo» queda en NULO, no en falso", () => {
  // La diferencia entre «no sé» y «no». Guardar 0 diría «fuera de plazo», que
  // es otra afirmación: haría perder un reclamo que podía estar en plazo.
  //
  // Es la misma disciplina del defecto 34, que se cerró para que el sistema
  // dejara de decir que un reclamo estaba en plazo cuando no lo sabía.
  const id = mkDispatch({ state: "ENTREGADO" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-10' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-05", quantity_kg: 500 }, USUARIO_PRUEBA);
  assert.equal(r.ok, true);

  const fila = db.prepare("SELECT within_deadline FROM ct_delivery_issues WHERE id = ?")
    .get(r.id);
  assert.equal(fila.within_deadline, null,
    "detectada ANTES de la entrega: no se puede evaluar, y el nulo lo dice");
  assert.equal(r.claimable, false, "y no sale reclamable");
  assert.match(r.aviso, /1028/);
});

test("la tolerancia se guarda cuando se aporta, y queda nula cuando no", () => {
  // `tolerance_kg` y `excess_kg` necesitan el porcentaje pactado, que NO está
  // guardado en el despacho: vive en el tiquete de báscula y en el contrato.
  // Inventar una tolerancia sería inventar una cláusula contractual.
  const id = mkDispatch({ state: "ENTREGADO", planned_kg: 34000 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const con = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_kg: 500, tolerance_pct: 1 }, USUARIO_PRUEBA);
  const fc = db.prepare("SELECT tolerance_kg, excess_kg FROM ct_delivery_issues WHERE id = ?")
    .get(con.id);
  assert.equal(fc.tolerance_kg, 340, "1% de 34.000 kg es la merma aceptada");
  assert.equal(fc.excess_kg, 160, "y solo los 160 kg de exceso se reclaman");

  const sin = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-03", quantity_kg: 500 }, USUARIO_PRUEBA);
  const fs_ = db.prepare("SELECT tolerance_kg, excess_kg FROM ct_delivery_issues WHERE id = ?")
    .get(sin.id);
  assert.equal(fs_.tolerance_kg, null);
  assert.equal(fs_.excess_kg, null);
  assert.equal(sin.tolerancia_pactada, null,
    "se dice en la respuesta, no con un aviso que saldría en toda novedad");
});

test("la merma dentro de la tolerancia NO es reclamable", () => {
  // Reclamarle al transportador la merma pactada es reclamar algo que el
  // contrato ya concedió: el reclamo se cae y se pierde el tiempo.
  const id = mkDispatch({ state: "ENTREGADO", planned_kg: 34000 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_kg: 300, tolerance_pct: 1 }, USUARIO_PRUEBA);
  const fila = db.prepare("SELECT excess_kg FROM ct_delivery_issues WHERE id = ?").get(r.id);
  assert.equal(fila.excess_kg, 0, "300 kg está por debajo de los 340 de tolerancia");
  assert.equal(r.claimable, false);
});

test("las novedades se pueden ordenar por lo que se vence primero", () => {
  // La pregunta real de quien tiene que reclamar, y que antes no se podía
  // hacer: con el plazo en `null` para todas, no había por qué ordenar.
  const id = mkDispatch({ state: "ENTREGADO" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-07-20' WHERE id = ?").run(id);
  const tarde = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-07-21", quantity_kg: 10 }, USUARIO_PRUEBA);

  const id2 = mkDispatch({ state: "ENTREGADO" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-07-10' WHERE id = ?").run(id2);
  const pronto = ec.createIssue({ dispatch_id: id2, issue_type: "FALTANTE",
    detected_at: "2026-07-11", quantity_kg: 10 }, USUARIO_PRUEBA);

  const orden = db.prepare(`SELECT id FROM ct_delivery_issues
     WHERE id IN (?,?) AND protest_deadline IS NOT NULL
     ORDER BY protest_deadline`).all(tarde.id, pronto.id).map(r => r.id);
  assert.deepEqual(orden, [pronto.id, tarde.id],
    "el que vence primero va primero, que es el que hay que reclamar ya");
});

// ─── GOS-59 · La carga contada por unidades no tiene tolerancia ─────────────
//
// EL DEFECTO, CON EL CASO QUE DIO EL DUEÑO
//
// «Hay despachos que son 680 sacos y deben llegar 680, si no llegan este
// faltante responde la transportadora.»
//
// `evaluateIssue` aplicaba una tolerancia PORCENTUAL a toda carga. Con 680
// sacos y un 1% pactado, calculaba una tolerancia de 6,8 unidades y declaraba
// NO RECLAMABLE un faltante de seis sacos. En cada despacho. El reclamo se
// perdía por el cálculo del propio sistema.
//
// POR QUÉ NO ES UN AJUSTE DE FÓRMULA SINO DOS FÍSICAS
//
// La merma por peso existe y es la razón por la que la tolerancia se pactó: el
// granel se humedece, se asienta, se derrama, y nadie entrega exactamente los
// kilos que cargó. Un saco no se evapora. Aplicarle un porcentaje a una cuenta
// es confundir una pérdida inevitable con una unidad que o está o no está.

test("GOS-59: seis sacos faltantes de 680 son reclamables, con 1% pactado", () => {
  // El caso textual del dueño, y el que el sistema declaraba no reclamable.
  const id = mkDispatch({ state: "ENTREGADO", cargo_measure: "UNIDADES",
                          planned_units: 680, cargo_unit_name: "sacos" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_units: 6, tolerance_pct: 1,
    detected_place: "TRANSPORTE" }, USUARIO_PRUEBA);
  assert.equal(r.ok, true, JSON.stringify(r));

  assert.equal(r.cargo_measure, "UNIDADES");
  assert.equal(r.excess_units, 6, "los seis sacos faltan completos");
  assert.equal(r.claimable, true,
    "con la tolerancia del 1% el sistema declaraba esto NO reclamable: " +
    "6,8 de tolerancia sobre 680 sacos");

  const fila = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.id);
  assert.equal(fila.quantity_units, 6);
  assert.equal(fila.tolerance_kg, null, "no se calcula tolerancia de peso");
  assert.equal(fila.excess_kg, null);
});

test("y se AVISA de que la tolerancia tecleada no se aplicó", () => {
  // Quien registra la novedad probablemente tecleó el porcentaje del contrato.
  // Tiene que saber que acá no aplica, o va a creer que el sistema se lo comió.
  const id = mkDispatch({ state: "ENTREGADO", cargo_measure: "UNIDADES",
                          planned_units: 400, cargo_unit_name: "bultos" });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_units: 3, tolerance_pct: 2 }, USUARIO_PRUEBA);
  assert.match(r.aviso, /NO se aplicó/);
  assert.match(r.aviso, /no se evapora/);

  // Y sin tolerancia tecleada no avisa de nada: un aviso que sale siempre se
  // aprende a ignorar.
  const id2 = mkDispatch({ state: "ENTREGADO", cargo_measure: "UNIDADES",
                           planned_units: 400 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id2);
  const r2 = ec.createIssue({ dispatch_id: id2, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_units: 3 }, USUARIO_PRUEBA);
  assert.ok(!r2.aviso || !/NO se aplicó/.test(r2.aviso));
});

test("la carga a granel SÍ conserva su tolerancia de merma", () => {
  // La mitad que importa: el granel se humedece, se asienta y se derrama, y la
  // tolerancia existe por eso. Quitarla habría cambiado un defecto por otro.
  const id = mkDispatch({ state: "ENTREGADO", planned_kg: 34000 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_kg: 500, tolerance_pct: 1 }, USUARIO_PRUEBA);
  assert.equal(r.cargo_measure, "PESO");

  const fila = db.prepare("SELECT * FROM ct_delivery_issues WHERE id = ?").get(r.id);
  assert.equal(fila.tolerance_kg, 340, "1% de 34.000 kg");
  assert.equal(fila.excess_kg, 160, "y solo el exceso se reclama");

  // Y la merma DENTRO de la tolerancia sigue sin ser reclamable.
  const r2 = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-03", quantity_kg: 300, tolerance_pct: 1 }, USUARIO_PRUEBA);
  assert.equal(r2.claimable, false,
    "reclamarle al transportador la merma pactada es reclamar lo que el " +
    "contrato ya concedió");
});

test("la medida la manda el DESPACHO, no el formulario de la novedad", () => {
  // Si la medida viniera del formulario, una novedad podría declarar «peso»
  // sobre un despacho de sacos y recuperar la tolerancia que no le toca.
  //
  // Es la misma disciplina del defecto 34, donde la fecha de entrega dejó de
  // teclearse porque el sistema ya la tenía.
  const id = mkDispatch({ state: "ENTREGADO", cargo_measure: "UNIDADES",
                          planned_units: 680, planned_kg: 34000 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_units: 6, quantity_kg: 300,
    tolerance_pct: 1,
    cargo_measure: "PESO" }, USUARIO_PRUEBA);   // ← se intenta mentir
  assert.equal(r.cargo_measure, "UNIDADES",
    "el despacho dijo que va en sacos: el formulario no lo cambia");
  assert.equal(r.claimable, true);
});

test("quién responde se deduce de DÓNDE se detectó", () => {
  // El dueño: «si es en bodega cliente, si es transporte transportadora, para
  // reclamos e informes». La regla de fondo es la custodia: una vez la carga
  // entró a la bodega del cliente, el riesgo pasó.
  const id = mkDispatch({ state: "ENTREGADO", cargo_measure: "UNIDADES",
                          planned_units: 500 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const enTransporte = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_units: 4,
    detected_place: "TRANSPORTE" }, USUARIO_PRUEBA);
  assert.equal(enTransporte.responsable_sugerido, "TRANSPORTADORA");
  assert.equal(db.prepare("SELECT responsible, detected_place FROM ct_delivery_issues WHERE id = ?")
                 .get(enTransporte.id).responsible, "TRANSPORTADORA");

  const enBodega = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-03", quantity_units: 2,
    detected_place: "BODEGA_CLIENTE" }, USUARIO_PRUEBA);
  assert.equal(enBodega.responsable_sugerido, "CLIENTE");
});

test("el responsable que escribe una persona gana sobre el deducido", () => {
  // El sistema deduce y propone; no decide a quién se le cobra. Si alguien
  // sabe algo que el lugar no dice —un tercero que manipuló la carga— manda
  // lo que escribió.
  const id = mkDispatch({ state: "ENTREGADO", planned_kg: 1000 });
  db.prepare("UPDATE ct_dispatches SET delivered_at = '2026-06-01' WHERE id = ?").run(id);

  const r = ec.createIssue({ dispatch_id: id, issue_type: "FALTANTE",
    detected_at: "2026-06-02", quantity_kg: 50,
    detected_place: "TRANSPORTE",
    responsible: "OPERADOR PORTUARIO" }, USUARIO_PRUEBA);
  assert.equal(db.prepare("SELECT responsible FROM ct_delivery_issues WHERE id = ?")
                 .get(r.id).responsible, "OPERADOR PORTUARIO");
});

test("una carga contada sin decir cuántas unidades no se despacha", () => {
  // Es la única razón por la que se cuenta: tener contra qué comparar lo que
  // llegó. Sin el número, la carga «contada» no se puede verificar.
  const r = ec.createDispatch({ carrier_name: "Transportes X", vehicle_plate: "CNT001",
    origin: "Barranquilla", destination: "Bogotá",
    client_name: "Cliente", product: "Urea en sacos",
    cargo_measure: "UNIDADES" }, USUARIO_PRUEBA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "UNIDADES_REQUERIDAS");
});

test("una medida que no está en la lista no entra", () => {
  const r = ec.createDispatch({ carrier_name: "Transportes X", vehicle_plate: "CNT002",
    origin: "Barranquilla", destination: "Bogotá",
    client_name: "Cliente", product: "Algo",
    cargo_measure: "A_OJO" }, USUARIO_PRUEBA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CARGO_MEASURE_NO_VALIDO");
  assert.deepEqual(r.valid, ct.CARGO_MEASURES);
});

test("por omisión es PESO, así que nada de lo que ya existe cambia", () => {
  // La mitad que importa de cualquier campo nuevo: lo que ya funcionaba sigue
  // igual. Un despacho creado sin decir la medida se comporta como antes.
  const r = ec.createDispatch({ carrier_name: "Transportes X", vehicle_plate: "CNT003",
    origin: "Barranquilla", destination: "Bogotá",
    client_name: "Cliente", product: "Urea granel", planned_kg: 34000 }, USUARIO_PRUEBA);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT cargo_measure FROM ct_dispatches WHERE id = ?")
                 .get(r.id).cargo_measure, "PESO");
});

// ─── GOS-137 · LA MONEDA DEL ANTICIPO DE FLETE ──────────────────────────────

test("GOS-137: la moneda del anticipo sale del despacho", () => {
  // `docs/COLA_DE_TRABAJO.md` lo tenía como defecto de integridad financiera:
  // tres columnas de dinero sin columna de moneda. No era una regla nueva
  // —`ct_dispatches.freight_currency` ya se escribía— era una que se PERDÍA al
  // pasar al anticipo.
  const d = db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, cargo_measure, planned_kg, net_kg, freight_currency, organization_id)
    VALUES ('DSP-MON-1','CREADO','Transportes USD','USD100','Luis','Cliente',
            'Urea','PESO',32000,31400,'USD',
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(USUARIO_PRUEBA).lastInsertRowid;

  const a = ec.createAdvance({ dispatch_id: d, carrier_name: "Transportes USD",
    freight_value: 2000, advance_value: 800, concept: "COMBUSTIBLE" }, USUARIO_PRUEBA);
  assert.equal(a.ok, true, JSON.stringify(a));

  const saldo = ct.advanceBalance(a.id, USUARIO_PRUEBA);
  assert.equal(saldo.currency, "USD",
    "el anticipo es contra ESE flete, así que su moneda es la del flete");
  assert.equal(saldo.moneda_supuesta, null, "y no hay nada que suponer");
});

test("GOS-137: un anticipo sin moneda lo DICE en vez de callarlo", () => {
  // Un anticipo de combustible se pide antes de que exista el despacho, así que
  // la columna queda nula a propósito. Nulo dice «no se sabe», que es la
  // verdad; ponerle COP diría que alguien lo decidió.
  const a = ec.createAdvance({ carrier_name: "Sin Despacho SA",
    freight_value: 1000000, advance_value: 400000, concept: "COMBUSTIBLE" },
    USUARIO_PRUEBA);
  assert.equal(a.ok, true, JSON.stringify(a));

  const saldo = ct.advanceBalance(a.id, USUARIO_PRUEBA);
  assert.equal(saldo.currency, null);
  assert.match(saldo.moneda_supuesta, /no tiene moneda registrada/);
  assert.match(saldo.moneda_supuesta, /COP/, "y dice con qué se calculó");
});

test("GOS-137: el consolidado NO suma pesos con dólares", () => {
  // EL DEFECTO: agrupaba solo por transportadora, así que mil dólares y mil
  // pesos daban «dos mil» de algo que no existe. Y con esa cifra alguien cobra.
  //
  // Es la misma clase que GOS-98 cerró en la liquidación portuaria, y antes de
  // este commit no se podía ni detectar: el anticipo no tenía moneda.
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
                .get(USUARIO_PRUEBA).organization_id;
  const despacho = (codigo, moneda) => db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, cargo_measure, planned_kg, net_kg, freight_currency, organization_id)
    VALUES (?,'CREADO','Mixta SA','MIX100','Luis','Cliente','Urea','PESO',
            32000,31400,?,?)`).run(codigo, moneda, org).lastInsertRowid;

  ec.createAdvance({ dispatch_id: despacho("DSP-MIX-COP", "COP"),
    carrier_name: "Mixta SA", freight_value: 1000, advance_value: 1000 },
    USUARIO_PRUEBA);
  ec.createAdvance({ dispatch_id: despacho("DSP-MIX-USD", "USD"),
    carrier_name: "Mixta SA", freight_value: 1000, advance_value: 1000 },
    USUARIO_PRUEBA);

  const filas = ct.advancesByCarrier(USUARIO_PRUEBA).filter(c => c.carrier === "Mixta SA");
  assert.equal(filas.length, 2,
    `una fila por moneda: ${JSON.stringify(filas)}`);
  assert.deepEqual(filas.map(f => f.currency).sort(), ["COP", "USD"]);
  for (const f of filas) {
    assert.equal(f.advance_total, 1000,
      "cada moneda lleva SU total, y ninguna suma la otra");
  }
});
