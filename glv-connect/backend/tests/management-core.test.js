"use strict";
// Núcleo del sistema de gestión — documentos, auditorías, hallazgos e indicadores.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-management";

const db = require("../db/database");
const mg = require("../services/managementCore");

function mkUser(username, role) {
  db.prepare(`INSERT OR IGNORE INTO users (username,password,role,name,email,active)
              VALUES (?,'x',?,?,?,1)`).run(username, role, username, `${username}@t.local`);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(username).id;
}
const AUTOR = mkUser("mg_autor", "COMPLIANCE");
const JEFE  = mkUser("mg_jefe",  "DIRECTOR");

let seq = 0;
const uniq = (p) => `${p}-${Date.now()}-${++seq}`;

function mkDoc(norms = "SGSST") {
  const code = uniq("DOC");
  const d = db.prepare("INSERT INTO mg_documents (code,title,norms) VALUES (?,?,?)")
    .run(code, `Documento ${code}`, norms);
  return d.lastInsertRowid;
}
function mkVersion(docId, version, preparedBy = AUTOR) {
  return db.prepare("INSERT INTO mg_document_versions (document_id,version,prepared_by) VALUES (?,?,?)")
    .run(docId, version, preparedBy).lastInsertRowid;
}
function mkFinding(createdBy = AUTOR, norms = "SGSST") {
  return db.prepare(`INSERT INTO mg_findings (finding_code,description,norms,created_by)
    VALUES (?,?,?,?)`).run(uniq("H"), "Hallazgo de prueba", norms, createdBy).lastInsertRowid;
}

// ─── Normas ──────────────────────────────────────────────────────────────────

test("se reconocen las tres normas", () => {
  assert.deepEqual(mg.NORMS, ["SGSST", "ISO9001", "BASC"]);
});

test("una lista de normas se separa en sus partes", () => {
  assert.deepEqual(mg.parseNorms("SGSST,ISO9001"), ["SGSST", "ISO9001"]);
  assert.deepEqual(mg.parseNorms("SGSST, BASC "), ["SGSST", "BASC"]);
  assert.deepEqual(mg.parseNorms(""), []);
  assert.deepEqual(mg.parseNorms(null), []);
});

test("una norma inventada se rechaza", () => {
  const r = mg.validNorms("SGSST,INVENTADA");
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad, ["INVENTADA"]);
});

test("las tres normas juntas son válidas", () => {
  assert.equal(mg.validNorms("SGSST,ISO9001,BASC").ok, true);
});

// ─── Requisitos sembrados ────────────────────────────────────────────────────

test("hay requisitos sembrados de las tres normas", () => {
  for (const norm of mg.NORMS) {
    const c = db.prepare("SELECT COUNT(*) c FROM mg_requirements WHERE norm = ?").get(norm).c;
    assert.ok(c > 0, `faltan requisitos de ${norm}`);
  }
});

test("el requisito de conservación de veinte años está sembrado", () => {
  const r = db.prepare("SELECT * FROM mg_requirements WHERE norm='SGSST' AND clause='2.2.4.6.13'").get();
  assert.ok(r);
  assert.match(r.description, /[Vv]einte años/);
});

test("están los estándares mínimos y los indicadores de SG-SST", () => {
  assert.ok(db.prepare("SELECT 1 FROM mg_requirements WHERE clause='R0312-16'").get());
  assert.ok(db.prepare("SELECT 1 FROM mg_requirements WHERE clause='R0312-30'").get());
});

test("está el control de sellos de BASC", () => {
  const r = db.prepare("SELECT * FROM mg_requirements WHERE norm='BASC' AND clause='8.4'").get();
  assert.ok(r);
  assert.match(r.description, /17712/);
});

test("no se repite el par norma y numeral", () => {
  const dup = db.prepare(`SELECT norm, clause, COUNT(*) c FROM mg_requirements
                          GROUP BY norm, clause HAVING c > 1`).all();
  assert.equal(dup.length, 0);
});

// ─── Procesos ────────────────────────────────────────────────────────────────

test("los procesos de la operación están sembrados", () => {
  for (const code of ["OPP", "CAL", "SST", "SEG", "FIN"]) {
    assert.ok(db.prepare("SELECT 1 FROM mg_processes WHERE code = ?").get(code), `falta ${code}`);
  }
});

// ─── Documentos ──────────────────────────────────────────────────────────────

test("quien prepara un documento no puede aprobarlo", () => {
  const v = mkVersion(mkDoc(), "1.0", AUTOR);
  const r = mg.approveVersion({ versionId: v, userId: AUTOR, userRole: "COMPLIANCE" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "SELF_APPROVAL_FORBIDDEN");
});

test("otra persona sí aprueba la versión", () => {
  const d = mkDoc();
  const v = mkVersion(d, "1.0", AUTOR);
  const r = mg.approveVersion({ versionId: v, userId: JEFE, userRole: "DIRECTOR" });
  assert.equal(r.ok, true);
  assert.equal(mg.currentVersion(d).version, "1.0");
});

test("aprobar una versión nueva retira la anterior", () => {
  const d = mkDoc();
  mg.approveVersion({ versionId: mkVersion(d, "1.0"), userId: JEFE, userRole: "DIRECTOR" });
  mg.approveVersion({ versionId: mkVersion(d, "2.0"), userId: JEFE, userRole: "DIRECTOR" });
  assert.equal(mg.currentVersion(d).version, "2.0");
  const vigentes = db.prepare(
    "SELECT COUNT(*) c FROM mg_document_versions WHERE document_id = ? AND status='VIGENTE'").get(d).c;
  assert.equal(vigentes, 1);
});

test("la versión retirada queda obsoleta con fecha de fin", () => {
  const d = mkDoc();
  const v1 = mkVersion(d, "1.0");
  mg.approveVersion({ versionId: v1, userId: JEFE, userRole: "DIRECTOR" });
  mg.approveVersion({ versionId: mkVersion(d, "2.0"), userId: JEFE, userRole: "DIRECTOR" });
  const vieja = db.prepare("SELECT status, valid_until FROM mg_document_versions WHERE id = ?").get(v1);
  assert.equal(vieja.status, "OBSOLETA");
  assert.ok(vieja.valid_until);
});

test("una versión ya vigente no se aprueba de nuevo", () => {
  const v = mkVersion(mkDoc(), "1.0");
  mg.approveVersion({ versionId: v, userId: JEFE, userRole: "DIRECTOR" });
  const again = mg.approveVersion({ versionId: v, userId: JEFE, userRole: "DIRECTOR" });
  assert.equal(again.error, "ALREADY_CURRENT");
});

test("una versión obsoleta no vuelve a aprobarse", () => {
  const d = mkDoc();
  const v1 = mkVersion(d, "1.0");
  mg.approveVersion({ versionId: v1, userId: JEFE, userRole: "DIRECTOR" });
  mg.approveVersion({ versionId: mkVersion(d, "2.0"), userId: JEFE, userRole: "DIRECTOR" });
  assert.equal(mg.approveVersion({ versionId: v1, userId: JEFE, userRole: "DIRECTOR" }).error,
    "VERSION_OBSOLETE");
});

test("aprobar una versión inexistente devuelve error", () => {
  assert.equal(mg.approveVersion({ versionId: 999999, userId: JEFE }).error, "VERSION_NOT_FOUND");
});

test("un documento sin versión aprobada no tiene vigente", () => {
  const d = mkDoc();
  mkVersion(d, "1.0");
  assert.equal(mg.currentVersion(d), undefined);
});

// ─── Auditoría integrada ─────────────────────────────────────────────────────

function mkAudit(norms) {
  return db.prepare("INSERT INTO mg_audits (audit_code,norms,scope) VALUES (?,?,?)")
    .run(uniq("AUD"), norms, "Alcance de prueba").lastInsertRowid;
}

test("la lista de verificación cubre los requisitos de las normas del alcance", () => {
  const a = mkAudit("SGSST,ISO9001,BASC");
  const r = mg.buildChecklist({ auditId: a });
  assert.equal(r.ok, true);
  const total = db.prepare("SELECT COUNT(*) c FROM mg_requirements WHERE active = 1").get().c;
  assert.equal(r.created, total);
});

test("una auditoría de una sola norma no trae requisitos de las otras", () => {
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });
  const normas = db.prepare(`SELECT DISTINCT r.norm FROM mg_audit_items i
    JOIN mg_requirements r ON r.id = i.requirement_id WHERE i.audit_id = ?`).all(a).map(x => x.norm);
  assert.deepEqual(normas, ["BASC"]);
});

test("una auditoría sin normas no arma lista", () => {
  const a = db.prepare("INSERT INTO mg_audits (audit_code,norms) VALUES (?,'')").run(uniq("AUD")).lastInsertRowid;
  assert.equal(mg.buildChecklist({ auditId: a }).error, "AUDIT_HAS_NO_NORMS");
});

test("armar la lista dos veces no duplica ítems", () => {
  const a = mkAudit("ISO9001");
  const uno = mg.buildChecklist({ auditId: a }).created;
  mg.buildChecklist({ auditId: a });
  const total = db.prepare("SELECT COUNT(*) c FROM mg_audit_items WHERE audit_id = ?").get(a).c;
  assert.equal(total, uno);
});

test("la lista se puede abrir por proceso", () => {
  const a = mkAudit("ISO9001");
  const procesos = db.prepare("SELECT id FROM mg_processes LIMIT 2").all().map(p => p.id);
  const r = mg.buildChecklist({ auditId: a, processIds: procesos });
  assert.equal(r.processes, 2);
  const reqs = db.prepare("SELECT COUNT(*) c FROM mg_requirements WHERE norm='ISO9001' AND active=1").get().c;
  assert.equal(r.created, reqs * 2);
});

test("el resumen reporta cada norma por separado", () => {
  const a = mkAudit("SGSST,BASC");
  mg.buildChecklist({ auditId: a });
  const s = mg.auditSummary(a);
  assert.ok(s.by_norm.SGSST);
  assert.ok(s.by_norm.BASC);
  assert.equal(s.by_norm.ISO9001, undefined);
  assert.equal(s.by_norm.SGSST.label, "Seguridad y Salud en el Trabajo");
});

test("sin evaluar nada el cumplimiento es desconocido, no cero", () => {
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });
  assert.equal(mg.auditSummary(a).by_norm.BASC.cumplimiento_pct, null);
});

test("el cumplimiento se calcula sobre lo evaluado, excluyendo lo no aplicable", () => {
  const a = mkAudit("ISO9001");
  mg.buildChecklist({ auditId: a });
  const items = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 4").all(a);
  const upd = db.prepare("UPDATE mg_audit_items SET result = ?, evaluated_at = datetime('now') WHERE id = ?");
  upd.run("CONFORME", items[0].id);
  upd.run("CONFORME", items[1].id);
  upd.run("NO_CONFORME", items[2].id);
  upd.run("NO_APLICA", items[3].id);
  // 2 conformes sobre 3 evaluados reales = 66,7 %
  assert.equal(mg.auditSummary(a).by_norm.ISO9001.cumplimiento_pct, 66.7);
});

test("el resumen de una auditoría inexistente es nulo", () => {
  assert.equal(mg.auditSummary(999999), null);
});

// ─── Hallazgos ───────────────────────────────────────────────────────────────

test("un hallazgo sin causa raíz no se cierra", () => {
  const r = mg.closeFinding({ findingId: mkFinding(), userId: JEFE, userRole: "DIRECTOR",
    effectivenessCheck: "revisado" });
  assert.equal(r.ok, false);
  assert.ok(r.missing.includes("root_cause"));
});

test("un hallazgo sin verificación de eficacia no se cierra", () => {
  const f = mkFinding();
  db.prepare("UPDATE mg_findings SET root_cause='x', corrective_action='y' WHERE id = ?").run(f);
  const r = mg.closeFinding({ findingId: f, userId: JEFE, userRole: "DIRECTOR" });
  assert.ok(r.missing.includes("effectiveness_check"));
});

test("quien levanta un hallazgo no verifica su cierre", () => {
  const f = mkFinding(AUTOR);
  db.prepare("UPDATE mg_findings SET root_cause='x', corrective_action='y' WHERE id = ?").run(f);
  const r = mg.closeFinding({ findingId: f, userId: AUTOR, userRole: "COMPLIANCE",
    effectivenessCheck: "revisado" });
  assert.equal(r.error, "SELF_VERIFICATION_FORBIDDEN");
});

test("un hallazgo completo lo cierra otra persona", () => {
  const f = mkFinding(AUTOR);
  db.prepare("UPDATE mg_findings SET root_cause='x', corrective_action='y' WHERE id = ?").run(f);
  const r = mg.closeFinding({ findingId: f, userId: JEFE, userRole: "DIRECTOR",
    effectivenessCheck: "Verificado en tres entregas" });
  assert.equal(r.ok, true);
  const row = db.prepare("SELECT status, verified_by, closed_at FROM mg_findings WHERE id = ?").get(f);
  assert.equal(row.status, "CERRADO");
  assert.equal(row.verified_by, JEFE);
  assert.ok(row.closed_at);
});

test("un hallazgo cerrado no se cierra dos veces", () => {
  const f = mkFinding(AUTOR);
  db.prepare("UPDATE mg_findings SET root_cause='x', corrective_action='y' WHERE id = ?").run(f);
  mg.closeFinding({ findingId: f, userId: JEFE, userRole: "DIRECTOR", effectivenessCheck: "ok" });
  assert.equal(mg.closeFinding({ findingId: f, userId: JEFE, userRole: "DIRECTOR",
    effectivenessCheck: "ok" }).error, "ALREADY_CLOSED");
});

test("cerrar un hallazgo inexistente devuelve error", () => {
  assert.equal(mg.closeFinding({ findingId: 999999, userId: JEFE }).error, "FINDING_NOT_FOUND");
});

test("el panorama cuenta abiertos, cerrados y vencidos", () => {
  const antes = mg.findingsOverview();
  const f = mkFinding(AUTOR, "BASC");
  db.prepare("UPDATE mg_findings SET due_date = '2020-01-01' WHERE id = ?").run(f);
  const despues = mg.findingsOverview();
  assert.equal(despues.total, antes.total + 1);
  assert.ok(despues.vencidos > antes.vencidos);
  assert.ok(despues.por_norma.BASC >= 1);
});

test("un hallazgo de varias normas cuenta en cada una", () => {
  mkFinding(AUTOR, "SGSST,ISO9001,BASC");
  const o = mg.findingsOverview();
  assert.ok(o.por_norma.SGSST >= 1);
  assert.ok(o.por_norma.ISO9001 >= 1);
  assert.ok(o.por_norma.BASC >= 1);
});

// ─── Indicadores ─────────────────────────────────────────────────────────────

const indId = (code) => db.prepare("SELECT id FROM mg_indicators WHERE code = ?").get(code).id;

test("los seis indicadores obligatorios de SG-SST están sembrados", () => {
  for (const c of ["SST_FREC", "SST_SEV", "SST_MORT", "SST_PREV", "SST_INC", "SST_AUS"]) {
    assert.ok(db.prepare("SELECT 1 FROM mg_indicators WHERE code = ?").get(c), `falta ${c}`);
  }
});

test("hay indicadores compartidos entre normas", () => {
  const c = db.prepare("SELECT COUNT(*) c FROM mg_indicators WHERE norms LIKE '%,%'").get().c;
  assert.ok(c >= 2);
});

test("el indicador guarda numerador y denominador", () => {
  const id = indId("SST_FREC");
  const r = mg.recordIndicator({ indicatorId: id, period: "2026-11", numerator: 2, denominator: 85 });
  assert.equal(r.ok, true);
  const row = db.prepare(
    "SELECT numerator, denominator, result FROM mg_indicator_values WHERE indicator_id=? AND period='2026-11'")
    .get(id);
  assert.equal(row.numerator, 2);
  assert.equal(row.denominator, 85);
  assert.ok(Math.abs(row.result - 2.3529) < 0.001);
});

test("registrar el mismo período lo reemplaza, no lo duplica", () => {
  const id = indId("SST_AUS");
  mg.recordIndicator({ indicatorId: id, period: "2026-10", numerator: 10, denominator: 100 });
  mg.recordIndicator({ indicatorId: id, period: "2026-10", numerator: 20, denominator: 100 });
  const rows = db.prepare(
    "SELECT result FROM mg_indicator_values WHERE indicator_id=? AND period='2026-10'").all(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 20);
});

test("el período se valida", () => {
  const id = indId("SST_SEV");
  assert.equal(mg.recordIndicator({ indicatorId: id, period: "nov", numerator: 1 }).error, "INVALID_PERIOD");
  assert.equal(mg.recordIndicator({ indicatorId: id, period: "2026-13-01", numerator: 1 }).error, "INVALID_PERIOD");
  assert.equal(mg.recordIndicator({ indicatorId: id, period: "2026", numerator: 1 }).ok, true);
});

test("un denominador en cero se rechaza", () => {
  assert.equal(mg.recordIndicator({ indicatorId: indId("SST_FREC"), period: "2026-09",
    numerator: 1, denominator: 0 }).error, "DENOMINATOR_ZERO");
});

test("sin numerador no se registra", () => {
  assert.equal(mg.recordIndicator({ indicatorId: indId("SST_FREC"), period: "2026-08",
    numerator: "x" }).error, "NUMERATOR_REQUIRED");
});

test("sin denominador el resultado es el numerador", () => {
  const r = mg.recordIndicator({ indicatorId: indId("BASC_INC"), period: "2026-11", numerator: 3 });
  assert.equal(r.result, 3);
});

test("un indicador inexistente devuelve error", () => {
  assert.equal(mg.recordIndicator({ indicatorId: 999999, period: "2026-11", numerator: 1 }).error,
    "INDICATOR_NOT_FOUND");
});

// ─── Capacitación ────────────────────────────────────────────────────────────

test("la cobertura de capacitación se calcula sobre los convocados", () => {
  const t = db.prepare("INSERT INTO mg_trainings (training_code,topic,norms) VALUES (?,?,?)")
    .run(uniq("CAP"), "Inducción en seguridad", "SGSST,BASC").lastInsertRowid;
  const ins = db.prepare(`INSERT INTO mg_training_attendance
    (training_id, person_name, document_id, attended, signed) VALUES (?,?,?,?,?)`);
  ins.run(t, "Ana",   "1", 1, 1);
  ins.run(t, "Luis",  "2", 1, 1);
  ins.run(t, "Pedro", "3", 0, 0);
  ins.run(t, "Rosa",  "4", 1, 0);
  const c = mg.trainingCoverage(t);
  assert.equal(c.convocados, 4);
  assert.equal(c.asistieron, 3);
  assert.equal(c.cobertura_pct, 75);
  assert.equal(c.firmados, 2);
});

test("una capacitación sin asistentes no inventa cobertura", () => {
  const t = db.prepare("INSERT INTO mg_trainings (training_code,topic) VALUES (?,?)")
    .run(uniq("CAP"), "Sin asistentes").lastInsertRowid;
  assert.equal(mg.trainingCoverage(t).cobertura_pct, null);
});

test("no se repite una persona en la misma capacitación", () => {
  const t = db.prepare("INSERT INTO mg_trainings (training_code,topic) VALUES (?,?)")
    .run(uniq("CAP"), "Duplicados").lastInsertRowid;
  const ins = db.prepare(`INSERT OR IGNORE INTO mg_training_attendance
    (training_id, person_name, document_id) VALUES (?,?,?)`);
  ins.run(t, "Ana", "111");
  ins.run(t, "Ana otra vez", "111");
  assert.equal(mg.trainingCoverage(t).convocados, 1);
});

// ─── Consecutivos ────────────────────────────────────────────────────────────

test("los consecutivos de gestión avanzan por año", () => {
  const a = mg.nextCode("TST", "mg_findings", "finding_code");
  assert.match(a, /^TST-\d{4}-\d{4}$/);
});
