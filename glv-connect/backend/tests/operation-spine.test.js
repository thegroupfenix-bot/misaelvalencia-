"use strict";
// Centro de Operación — el hilo que une los módulos y bloquea sin evidencia.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-spine";

const db = require("../db/database");
const sp = require("../services/operationSpine");

function mkUser(u, r) {
  db.prepare(`INSERT OR IGNORE INTO users (username,password,role,name,email,active)
              VALUES (?,'x',?,?,?,1)`).run(u, r, u, `${u}@t.local`);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}
const ANA  = mkUser("sp_ana",  "LOGISTICS");
const JEFE = mkUser("sp_jefe", "CFO");

const abrir = (over = {}) => sp.open({ clientName: "Agro Caribe SAS",
  product: "Urea granular", quantity: 15000, userId: ANA, ...over });

// Completa toda la evidencia obligatoria de una etapa.
function completarEtapa(opId, stage) {
  const ev = db.prepare(`SELECT evidence_kind FROM operation_evidence
    WHERE operation_id = ? AND stage_code = ? AND mandatory = 1`).all(opId, stage);
  ev.forEach(e => sp.provideEvidence({ operationId: opId, stageCode: stage,
    evidenceKind: e.evidence_kind, userId: ANA }));
}

// ─── Apertura ────────────────────────────────────────────────────────────────

test("la cadena tiene las ocho etapas del plan maestro", () => {
  assert.equal(sp.STAGES.length, 8);
  assert.equal(sp.STAGES[0], "CLIENTE_KYC");
  assert.equal(sp.STAGES[7], "CIERRE");
});

test("abrir exige cliente", () => {
  assert.equal(sp.open({ product: "x" }).error, "CLIENT_NAME_REQUIRED");
});

test("un tipo de operación inventado se rechaza", () => {
  assert.equal(abrir({ operationKind: "INVENTADO" }).error, "INVALID_OPERATION_KIND");
});

test("abrir crea las ocho etapas con su evidencia", () => {
  const o = abrir();
  const d = sp.dossier(o.id);
  assert.equal(d.stages.length, 8);
  assert.ok(d.mandatory_total >= 15);
  assert.equal(d.progress_pct, 0);
});

test("el consecutivo lleva prefijo según el tipo", () => {
  assert.match(abrir({ operationKind: "IMPORTACION" }).operation_code, /^IMP-\d{4}-\d{5}$/);
  assert.match(abrir({ operationKind: "EXPORTACION" }).operation_code, /^EXP-\d{4}-\d{5}$/);
  assert.match(abrir({ operationKind: "GANADO_EN_PIE" }).operation_code, /^GAN-\d{4}-\d{5}$/);
});

test("la operación nace en la primera etapa y abierta", () => {
  const o = abrir();
  const row = db.prepare("SELECT stage, status FROM operations_spine WHERE id = ?").get(o.id);
  assert.equal(row.stage, "CLIENTE_KYC");
  assert.equal(row.status, "ABIERTA");
});

// ─── El bloqueo por evidencia ────────────────────────────────────────────────

test("no se avanza sin la evidencia obligatoria", () => {
  const o = abrir();
  const r = sp.advance({ operationId: o.id, userId: ANA });
  assert.equal(r.ok, false);
  assert.equal(r.error, "EVIDENCE_MISSING");
  assert.ok(r.missing.length >= 1);
});

test("con la evidencia completa sí avanza", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  const r = sp.advance({ operationId: o.id, userId: ANA });
  assert.equal(r.ok, true);
  assert.equal(r.to, "COTIZACION");
});

test("la evidencia opcional no bloquea", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  const pendiente = db.prepare(`SELECT COUNT(*) c FROM operation_evidence
    WHERE operation_id = ? AND stage_code = 'CLIENTE_KYC' AND provided = 0`).get(o.id).c;
  assert.ok(pendiente >= 1, "debe quedar evidencia opcional sin proveer");
  assert.equal(sp.advance({ operationId: o.id, userId: ANA }).ok, true);
});

test("la etapa completada queda marcada y la siguiente en curso", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  sp.advance({ operationId: o.id, userId: ANA });
  const s = db.prepare(`SELECT stage_code, status FROM operation_stages
    WHERE operation_id = ? AND stage_code IN ('CLIENTE_KYC','COTIZACION')`).all(o.id);
  assert.equal(s.find(x => x.stage_code === "CLIENTE_KYC").status, "COMPLETADA");
  assert.equal(s.find(x => x.stage_code === "COTIZACION").status, "EN_CURSO");
});

// Recorre la cadena completa etapa por etapa.
test("la cadena completa es recorrible", () => {
  const o = abrir();
  for (let i = 0; i < sp.STAGES.length - 1; i++) {
    completarEtapa(o.id, sp.STAGES[i]);
    const r = sp.advance({ operationId: o.id, userId: ANA });
    assert.equal(r.ok, true, `se atascó en ${sp.STAGES[i]}: ${r.error}`);
  }
  assert.equal(db.prepare("SELECT stage FROM operations_spine WHERE id = ?").get(o.id).stage, "CIERRE");
});

test("en la última etapa no se avanza más", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  assert.equal(sp.advance({ operationId: o.id, userId: ANA }).error, "LAST_STAGE");
});

// ─── Evidencia ───────────────────────────────────────────────────────────────

test("una evidencia que la etapa no espera se rechaza", () => {
  const o = abrir();
  const r = sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC",
    evidenceKind: "INVENTADA", userId: ANA });
  assert.equal(r.error, "EVIDENCE_NOT_EXPECTED");
});

test("una evidencia no se provee dos veces", () => {
  const o = abrir();
  sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC", evidenceKind: "KYC", userId: ANA });
  assert.equal(sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC",
    evidenceKind: "KYC", userId: ANA }).error, "ALREADY_PROVIDED");
});

test("proveer evidencia informa qué falta todavía", () => {
  const o = abrir();
  const r = sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC",
    evidenceKind: "KYC", userId: ANA });
  assert.equal(r.can_advance, false);
  assert.ok(r.still_missing.length >= 1);
});

test("la evidencia guarda de qué módulo vino", () => {
  const o = abrir();
  sp.provideEvidence({ operationId: o.id, stageCode: "LOGISTICA", evidenceKind: "TIQUETE_BASCULA",
    sourceModule: "port-ops", sourceEntity: "weight_ticket", sourceId: 42, userId: ANA });
  const e = db.prepare(`SELECT source_module, source_id FROM operation_evidence
    WHERE operation_id = ? AND evidence_kind = 'TIQUETE_BASCULA'`).get(o.id);
  assert.equal(e.source_module, "port-ops");
  assert.equal(e.source_id, 42);
});

// ─── Vínculo entre módulos ───────────────────────────────────────────────────

test("los módulos se vinculan a la operación", () => {
  const o = abrir();
  sp.link({ operationId: o.id, moduleCode: "port-ops", entity: "weight_ticket",
    entityId: 1, reference: "TQ-1", userId: ANA });
  sp.link({ operationId: o.id, moduleCode: "control-tower", entity: "dispatch",
    entityId: 1, reference: "DSP-1", userId: ANA });
  assert.equal(sp.dossier(o.id).links.length, 2);
});

test("vincular dos veces la misma pieza no duplica", () => {
  const o = abrir();
  sp.link({ operationId: o.id, moduleCode: "port-ops", entity: "ticket", entityId: 9, userId: ANA });
  const r = sp.link({ operationId: o.id, moduleCode: "port-ops", entity: "ticket", entityId: 9, userId: ANA });
  assert.equal(r.already_linked, true);
  assert.equal(sp.dossier(o.id).links.length, 1);
});

test("vincular a una operación inexistente se rechaza", () => {
  assert.equal(sp.link({ operationId: 999999, moduleCode: "x", entity: "y", entityId: 1 }).error,
    "OPERATION_NOT_FOUND");
});

test("todos los módulos operativos pueden vincularse", () => {
  const o = abrir();
  const modulos = ["port-ops", "control-tower", "tariffs", "livestock",
                   "einvoicing", "client-reports", "doc-support"];
  modulos.forEach((m, i) => sp.link({ operationId: o.id, moduleCode: m,
    entity: `e_${m}`, entityId: i + 1, userId: ANA }));
  assert.equal(sp.dossier(o.id).links.length, modulos.length);
});

// ─── Cierre ──────────────────────────────────────────────────────────────────

test("no se cierra fuera de la última etapa", () => {
  const o = abrir();
  assert.equal(sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" }).error,
    "NOT_IN_FINAL_STAGE");
});

test("no se cierra con evidencia obligatoria pendiente", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  const r = sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" });
  assert.equal(r.error, "EVIDENCE_MISSING");
  assert.ok(r.missing.length >= 10);
  assert.match(r.detail, /no se cierra incompleto/);
});

test("quien abre la operación no la cierra", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  db.prepare("UPDATE operation_evidence SET provided = 1 WHERE operation_id = ?").run(o.id);
  const r = sp.close({ operationId: o.id, userId: ANA, userRole: "LOGISTICS" });
  assert.equal(r.error, "SELF_CLOSE_FORBIDDEN");
  assert.match(r.detail, /revisión independiente/);
});

test("otra persona cierra el expediente completo", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  db.prepare("UPDATE operation_evidence SET provided = 1 WHERE operation_id = ?").run(o.id);
  const r = sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" });
  assert.equal(r.ok, true);
  assert.equal(db.prepare("SELECT status FROM operations_spine WHERE id = ?").get(o.id).status, "CERRADA");
});

test("una operación cerrada no se cierra dos veces", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  db.prepare("UPDATE operation_evidence SET provided = 1 WHERE operation_id = ?").run(o.id);
  sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" });
  assert.equal(sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" }).error, "ALREADY_CLOSED");
});

test("una operación cerrada no avanza", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET status = 'CERRADA' WHERE id = ?").run(o.id);
  assert.equal(sp.advance({ operationId: o.id, userId: ANA }).error, "OPERATION_NOT_OPEN");
});

// ─── Expediente y panorama ───────────────────────────────────────────────────

test("el expediente calcula el avance sobre lo obligatorio", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  const d = sp.dossier(o.id);
  assert.ok(d.progress_pct > 0 && d.progress_pct < 100);
  assert.equal(d.mandatory_provided, 2);
});

test("el expediente dice si la etapa actual puede avanzar", () => {
  const o = abrir();
  assert.equal(sp.dossier(o.id).current_stage_ready, false);
  completarEtapa(o.id, "CLIENTE_KYC");
  assert.equal(sp.dossier(o.id).current_stage_ready, true);
});

test("el expediente de una operación inexistente es nulo", () => {
  assert.equal(sp.dossier(999999), null);
});

test("el panorama muestra qué operación está bloqueada y por qué", () => {
  const o = abrir({ clientName: "Bloqueada SA" });
  const v = sp.overview().find(x => x.id === o.id);
  assert.equal(v.blocked, true);
  assert.ok(v.missing.length >= 1);
});

test("el panorama cuenta los días abiertos", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET opened_at = datetime('now','-20 days') WHERE id = ?").run(o.id);
  const v = sp.overview().find(x => x.id === o.id);
  assert.ok(v.days_open >= 19);
});

test("una operación cerrada no aparece en el panorama", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET status = 'CERRADA' WHERE id = ?").run(o.id);
  assert.ok(!sp.overview().some(x => x.id === o.id));
});

// ─── Vínculo de los módulos en la base ───────────────────────────────────────

test("los módulos que eran islas ahora tienen columna de operación", () => {
  for (const t of ["ct_dispatches", "loading_orders", "truck_visits", "animal_lots",
                   "weight_tickets", "tariff_settlements", "fe_documents",
                   "warehouse_movements", "client_operations"]) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    assert.ok(cols.includes("operation_id"), `${t} sin vínculo a operación`);
  }
});

test("las ocho etapas del catálogo declaran responsable y evidencia", () => {
  const cat = db.prepare("SELECT * FROM operation_stage_catalog ORDER BY sequence").all();
  assert.equal(cat.length, 8);
  for (const s of cat) {
    assert.ok(s.owner_role, `${s.stage_code} sin responsable`);
    const ev = JSON.parse(s.evidence_json || "[]");
    assert.ok(ev.length >= 1, `${s.stage_code} sin evidencia definida`);
    assert.ok(ev.some(e => e.mandatory), `${s.stage_code} sin evidencia obligatoria`);
  }
});
