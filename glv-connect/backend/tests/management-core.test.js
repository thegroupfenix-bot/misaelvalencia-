"use strict";
// Núcleo del sistema de gestión — documentos, auditorías, hallazgos e indicadores.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-management";

const db = require("../db/database");
const mg = require("../services/managementCore");

function mkUser(username, role) {
  db.prepare(`INSERT OR IGNORE INTO users (username,password,role,name,email,active, organization_id)
              VALUES (?,'x',?,?,?,1, (SELECT id FROM organizations WHERE code='GLV'))`).run(username, role, username, `${username}@t.local`);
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
// GOS-200 · La empresa se SIEMBRA. `mg_findings` y `mg_audits` entraron al
// registro de tablas acotadas, así que una fila sin empresa es invisible para
// cualquier consulta acotada —y ninguna alta del sistema produce una así—. Sin
// esto, el arnés y un defecto de alcance se taparían el uno al otro.
function mkFinding(createdBy = AUTOR, norms = "SGSST") {
  return db.prepare(`INSERT INTO mg_findings
      (finding_code,description,norms,created_by,organization_id)
    VALUES (?,?,?,?,(SELECT id FROM organizations WHERE code='GLV'))`)
    .run(uniq("H"), "Hallazgo de prueba", norms, createdBy).lastInsertRowid;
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
  return db.prepare(`INSERT INTO mg_audits (audit_code,norms,scope,organization_id)
    VALUES (?,?,?,(SELECT id FROM organizations WHERE code='GLV'))`)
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
  const a = db.prepare(`INSERT INTO mg_audits (audit_code,norms,organization_id)
    VALUES (?,'',(SELECT id FROM organizations WHERE code='GLV'))`).run(uniq("AUD")).lastInsertRowid;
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
  // GOS-216 · La empresa se SIEMBRA: `mg_trainings` entró al registro de tablas
  // acotadas al recibir su columna, así que una fila sin empresa es invisible
  // para cualquier consulta acotada —y ninguna alta del sistema produce una—.
  const t = db.prepare(`INSERT INTO mg_trainings
      (training_code,topic,norms,organization_id) VALUES (?,?,?,(SELECT id FROM organizations WHERE code='GLV'))`)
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
  const t = db.prepare(`INSERT INTO mg_trainings
      (training_code,topic,organization_id) VALUES (?,?,(SELECT id FROM organizations WHERE code='GLV'))`)
    .run(uniq("CAP"), "Sin asistentes").lastInsertRowid;
  assert.equal(mg.trainingCoverage(t).cobertura_pct, null);
});

test("no se repite una persona en la misma capacitación", () => {
  const t = db.prepare(`INSERT INTO mg_trainings
      (training_code,topic,organization_id) VALUES (?,?,(SELECT id FROM organizations WHERE code='GLV'))`)
    .run(uniq("CAP"), "Duplicados").lastInsertRowid;
  const ins = db.prepare(`INSERT OR IGNORE INTO mg_training_attendance
    (training_id, person_name, document_id) VALUES (?,?,?)`);
  ins.run(t, "Ana", "111");
  ins.run(t, "Ana otra vez", "111");
  assert.equal(mg.trainingCoverage(t).convocados, 1);
});

// ─── GOS-50 · Responder la lista de verificación ────────────────────────────
//
// EL DEFECTO
//
// `buildChecklist` generaba los ítems y `auditSummary` está escrito completo
// para reportar CONFORME, NO_CONFORME, OBSERVACION, NO_APLICA, los pendientes y
// un porcentaje de cumplimiento por norma. Pero NADIE escribía
// `mg_audit_items.result`: ni una ruta, ni un servicio, ni un UPDATE.
//
// Así que el módulo generaba la lista de verificación de una auditoría y NO
// HABÍA FORMA DE RESPONDERLA. Todo ítem quedaba `pendiente` para siempre y
// `cumplimiento_pct` era `null` invariablemente. Seis columnas sin escritor.
//
// Y la razón de ser de este módulo es demostrarle a un auditor externo que los
// requisitos se cumplen. El cumplimiento no se podía registrar.
//
// Es la clase que se repitió todo el proyecto —el lector completo y bien
// escrito, el escritor inexistente— y la que esta prueba cierra.

test("GOS-50: el porcentaje de cumplimiento deja de ser siempre nulo", () => {
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });

  // Antes de responder nada: todo pendiente y el porcentaje nulo. Ese era el
  // estado PERMANENTE del módulo.
  const antes = mg.auditSummary(a);
  assert.equal(antes.by_norm.BASC.cumplimiento_pct, null,
    "sin responder, el porcentaje tiene que ser nulo y no cero: no es que se " +
    "cumpla el 0%, es que no se ha medido");
  assert.ok(antes.by_norm.BASC.pendiente > 0);

  const items = db.prepare(
    "SELECT id FROM mg_audit_items WHERE audit_id = ? ORDER BY id").all(a);
  assert.ok(items.length >= 4, "el montaje necesita al menos cuatro ítems");

  // Se responden cuatro: tres conformes y uno no conforme.
  for (const it of items.slice(0, 3)) {
    const r = mg.evaluarItem({ itemId: it.id, result: "CONFORME" }, JEFE);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const nc = mg.evaluarItem({ itemId: items[3].id, result: "NO_CONFORME",
    evidenceFound: "No existe el registro de capacitación del último trimestre" }, JEFE);
  assert.equal(nc.ok, true, JSON.stringify(nc));

  const despues = mg.auditSummary(a);
  assert.equal(despues.by_norm.BASC.CONFORME, 3);
  assert.equal(despues.by_norm.BASC.NO_CONFORME, 1);
  assert.equal(despues.by_norm.BASC.cumplimiento_pct, 75,
    "tres de cuatro evaluados conformes es 75%");
  assert.equal(despues.by_norm.BASC.pendiente, items.length - 4);
});

test("una no conformidad avisa que hay que levantar el hallazgo, y no lo inventa", () => {
  // Una no conformidad de auditoría tiene que quedar como hallazgo con acción
  // correctiva: eso lo pide la norma. Pero crearlo automáticamente sería
  // decidir quién queda responsable y con qué plazo, y un hallazgo creado por
  // la máquina sin responsable es un hallazgo que nadie cierra.
  const a = mkAudit("ISO9001");
  mg.buildChecklist({ auditId: a });
  const it = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 1").get(a);

  const r = mg.evaluarItem({ itemId: it.id, result: "NO_CONFORME",
    note: "El procedimiento está vigente pero no se aplica en el patio" }, JEFE);
  assert.equal(r.ok, true);
  assert.match(r.aviso, /hallazgo/i, "tiene que avisar");
  assert.equal(r.levantar_hallazgo.audit_id, a,
    "y traer con qué prellenar la pantalla, para que la persona lo levante");

  // Y NO lo creó solo.
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM mg_findings WHERE audit_id = ?").get(a).c, 0,
    "el aviso obliga a decidir; no decide");
});

test("una no conformidad sin decir qué se encontró no se acepta", () => {
  const a = mkAudit("ISO9001");
  mg.buildChecklist({ auditId: a });
  const it = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 1").get(a);

  const r = mg.evaluarItem({ itemId: it.id, result: "NO_CONFORME" }, JEFE);
  assert.equal(r.ok, false);
  assert.equal(r.error, "EVIDENCIA_REQUERIDA",
    "una no conformidad sin evidencia no se puede corregir ni discutir con el auditado");

  // Y un CONFORME sí puede ir sin nota: no hay nada que sustentar.
  assert.equal(mg.evaluarItem({ itemId: it.id, result: "CONFORME" }, JEFE).ok, true);
});

test("un resultado que no está en la lista no entra", () => {
  // `RESULTS` estaba declarada, exportada y sin usar: `grep "RESULTS.includes("`
  // daba cero, y la columna no tiene CHECK en la base. El camino completo
  // aceptaba cualquier texto, y `auditSummary` agrupa por esta columna: un
  // resultado inventado no habría entrado en ningún conteo.
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });
  const it = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 1").get(a);

  const r = mg.evaluarItem({ itemId: it.id, result: "MAS_O_MENOS" }, JEFE);
  assert.equal(r.ok, false);
  assert.equal(r.error, "RESULT_NO_VALIDO");
  assert.deepEqual(r.valid, mg.RESULTS, "el error tiene que decir qué sí vale");

  // Sin resultado tampoco: responder sin responder no es responder.
  assert.equal(mg.evaluarItem({ itemId: it.id }, JEFE).error, "RESULT_REQUERIDO");

  // En minúsculas sí, y se guarda el valor canónico: quien llena el formulario
  // no tiene por qué saber que el sistema usa mayúsculas, y si se guardara tal
  // como llegó, `auditSummary` partiría el mismo resultado en dos conteos.
  const ok = mg.evaluarItem({ itemId: it.id, result: "conforme" }, JEFE);
  assert.equal(ok.ok, true);
  assert.equal(db.prepare("SELECT result FROM mg_audit_items WHERE id = ?")
                 .get(it.id).result, "CONFORME");
});

test("responder deja quién y cuándo, y sobrevive a regenerar la lista", () => {
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });
  const it = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 1").get(a);
  mg.evaluarItem({ itemId: it.id, result: "CONFORME", note: "Evidencia en acta 12" }, JEFE);

  const fila = db.prepare("SELECT * FROM mg_audit_items WHERE id = ?").get(it.id);
  assert.equal(fila.evaluated_by, JEFE, "tiene que quedar quién respondió");
  assert.ok(fila.evaluated_at, "y cuándo");
  assert.equal(fila.note, "Evidencia en acta 12");

  // `buildChecklist` borra los ítems sin responder y conserva los respondidos.
  // Eso ya estaba escrito en el servicio —el DELETE filtra por
  // `evaluated_at IS NULL`— y no se podía ejercitar, porque nada ponía esa
  // columna. Ahora sí.
  mg.buildChecklist({ auditId: a });
  assert.ok(db.prepare("SELECT 1 FROM mg_audit_items WHERE id = ?").get(it.id),
    "un ítem respondido no se puede perder al regenerar la lista: es trabajo " +
    "de auditoría ya hecho");
});

test("un ítem de una auditoría cerrada no se puede responder", () => {
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });
  const it = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 1").get(a);
  db.prepare("UPDATE mg_audits SET status = 'CERRADA' WHERE id = ?").run(a);

  const r = mg.evaluarItem({ itemId: it.id, result: "CONFORME" }, JEFE);
  assert.equal(r.ok, false);
  assert.equal(r.error, "AUDITORIA_CERRADA",
    "un resultado que cambia después del cierre deja el informe firmado " +
    "diciendo otra cosa que el sistema");
});

test("lo que falta por responder se puede consultar", () => {
  // Sin esto la pantalla no puede mostrar la lista de verificación, que es
  // justamente el instrumento de trabajo del auditor.
  const a = mkAudit("BASC");
  mg.buildChecklist({ auditId: a });
  const total = db.prepare("SELECT COUNT(*) c FROM mg_audit_items WHERE audit_id = ?").get(a).c;

  assert.equal(mg.itemsPendientes(a).length, total);
  const it = db.prepare("SELECT id FROM mg_audit_items WHERE audit_id = ? LIMIT 1").get(a);
  mg.evaluarItem({ itemId: it.id, result: "NO_APLICA" }, JEFE);
  assert.equal(mg.itemsPendientes(a).length, total - 1);

  // Y trae con qué identificarlo: la norma y el numeral, que es como el auditor
  // los nombra.
  const uno = mg.itemsPendientes(a)[0];
  assert.ok(uno.norm, "tiene que traer la norma");
  assert.ok("clause" in uno, "y el numeral");
});
