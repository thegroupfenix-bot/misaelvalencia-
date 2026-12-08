"use strict";
// Reglas del sistema de gestión.
//
// Lo que estas reglas protegen es la defensa ante un auditor: un documento
// aprobado por quien lo escribió, o un hallazgo cerrado sin verificar que la
// acción sirvió, son observaciones seguras en cualquiera de las tres normas.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");

const NORMS = ["SGSST", "ISO9001", "BASC"];
const NORM_LABEL = {
  SGSST:   "Seguridad y Salud en el Trabajo",
  ISO9001: "Calidad ISO 9001",
  BASC:    "Seguridad BASC",
};
const FINDING_TYPES = ["NC_MAYOR", "NC_MENOR", "OBSERVACION", "OPORTUNIDAD", "FORTALEZA"];
const RESULTS = ["CONFORME", "NO_CONFORME", "OBSERVACION", "NO_APLICA"];

function parseNorms(value) {
  return String(value || "").split(",").map(s => s.trim()).filter(Boolean);
}

function validNorms(value) {
  const list = parseNorms(value);
  const bad = list.filter(n => !NORMS.includes(n));
  return { ok: bad.length === 0, bad, list };
}

function nextCode(prefix, table, column) {
  const year = new Date().getFullYear();
  const last = db.prepare(
    `SELECT ${column} AS code FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`)
    .get(`${prefix}-${year}-%`);
  const n = last ? Number(String(last.code).split("-").pop()) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(4, "0")}`;
}

// ─── Documentos ──────────────────────────────────────────────────────────────

// Aprobar una versión la deja vigente y retira la anterior. Quien la preparó
// no puede aprobarla: es el control que piden las tres normas.
function approveVersion({ versionId, userId, userRole, validFrom, validUntil }) {
  const v = db.prepare(`SELECT dv.*, d.code AS doc_code FROM mg_document_versions dv
                        JOIN mg_documents d ON d.id = dv.document_id WHERE dv.id = ?`).get(versionId);
  if (!v) return { ok: false, error: "VERSION_NOT_FOUND" };
  if (v.status === "VIGENTE") return { ok: false, error: "ALREADY_CURRENT" };
  if (v.status === "OBSOLETA") return { ok: false, error: "VERSION_OBSOLETE" };
  if (v.prepared_by && v.prepared_by === userId && userRole !== "SUPER_ADMIN") {
    return { ok: false, error: "SELF_APPROVAL_FORBIDDEN",
             detail: "Quien prepara un documento no puede aprobarlo." };
  }

  db.transaction(() => {
    // GOS-45 · Las dos fechas de vigencia salen del día de la OPERACIÓN y no
    // del reloj del servidor, que es UTC. Entre las 19:00 y la medianoche de
    // Bogotá la versión nueva de un procedimiento quedaba vigente «desde
    // mañana» y por lo tanto no regía, y la anterior quedaba obsoleta con
    // fecha de mañana: cinco horas con dos versiones del mismo documento sin
    // ninguna en pie. En un sistema de gestión documental eso es un hallazgo
    // de auditoría.
    //
    // `approved_at` sí se queda con el reloj en UTC: es un sello de auditoría,
    // como todos los `*_at` del sistema, y lo que importa de él es el orden.
    const dia = fecha.hoy();
    db.prepare(`UPDATE mg_document_versions SET status = 'OBSOLETA', valid_until = ?
                WHERE document_id = ? AND status = 'VIGENTE'`).run(dia, v.document_id);
    db.prepare(`UPDATE mg_document_versions SET status = 'VIGENTE', approved_by = ?,
                approved_at = datetime('now'), valid_from = ?, valid_until = ?
                WHERE id = ?`).run(userId, validFrom || dia, validUntil || null, versionId);
  })();
  return { ok: true, document_code: v.doc_code, version: v.version };
}

function currentVersion(documentId) {
  return db.prepare(
    "SELECT * FROM mg_document_versions WHERE document_id = ? AND status = 'VIGENTE'").get(documentId);
}

// ─── Auditorías ──────────────────────────────────────────────────────────────

// Arma la lista de verificación con los requisitos de las normas del alcance.
// Un recorrido por proceso califica requisitos de varias normas a la vez.
function buildChecklist({ auditId, processIds = [] }) {
  const a = db.prepare("SELECT id, norms FROM mg_audits WHERE id = ?").get(auditId);
  if (!a) return { ok: false, error: "AUDIT_NOT_FOUND" };

  const norms = parseNorms(a.norms);
  if (!norms.length) return { ok: false, error: "AUDIT_HAS_NO_NORMS" };

  const marks = norms.map(() => "?").join(",");
  const reqs = db.prepare(
    `SELECT id, norm, clause, title FROM mg_requirements
     WHERE active = 1 AND norm IN (${marks}) ORDER BY norm, clause`).all(...norms);

  const targets = processIds.length ? processIds : [null];
  const ins = db.prepare(`INSERT INTO mg_audit_items
    (audit_id, requirement_id, process_id, question) VALUES (?,?,?,?)`);

  let created = 0;
  db.transaction(() => {
    db.prepare("DELETE FROM mg_audit_items WHERE audit_id = ? AND evaluated_at IS NULL").run(auditId);
    for (const pid of targets) {
      for (const r of reqs) {
        const exists = db.prepare(`SELECT 1 FROM mg_audit_items
          WHERE audit_id = ? AND requirement_id = ? AND (process_id IS ? OR process_id = ?)`)
          .get(auditId, r.id, pid, pid);
        if (exists) continue;
        ins.run(auditId, r.id, pid, `${r.norm} ${r.clause} — ${r.title}`);
        created++;
      }
    }
  })();
  return { ok: true, created, requirements: reqs.length, processes: targets.length };
}

// Resumen de la auditoría por norma: así se ve de un vistazo cómo quedó cada una.
function auditSummary(auditId) {
  const a = db.prepare("SELECT * FROM mg_audits WHERE id = ?").get(auditId);
  if (!a) return null;

  const rows = db.prepare(`SELECT r.norm, i.result, COUNT(*) n
    FROM mg_audit_items i LEFT JOIN mg_requirements r ON r.id = i.requirement_id
    WHERE i.audit_id = ? GROUP BY r.norm, i.result`).all(auditId);

  const byNorm = {};
  for (const n of parseNorms(a.norms)) {
    byNorm[n] = { label: NORM_LABEL[n] || n, total: 0, CONFORME: 0, NO_CONFORME: 0,
                  OBSERVACION: 0, NO_APLICA: 0, pendiente: 0 };
  }
  for (const r of rows) {
    const slot = byNorm[r.norm];
    if (!slot) continue;
    slot.total += r.n;
    if (r.result) slot[r.result] = (slot[r.result] || 0) + r.n;
    else slot.pendiente += r.n;
  }
  for (const n of Object.values(byNorm)) {
    const evaluados = n.total - n.pendiente - n.NO_APLICA;
    n.cumplimiento_pct = evaluados > 0 ? Number((n.CONFORME / evaluados * 100).toFixed(1)) : null;
  }

  return {
    ...a,
    norms_list: parseNorms(a.norms),
    by_norm: byNorm,
    findings: db.prepare("SELECT COUNT(*) c FROM mg_findings WHERE audit_id = ?").get(auditId).c,
    open_findings: db.prepare(
      "SELECT COUNT(*) c FROM mg_findings WHERE audit_id = ? AND status != 'CERRADO'").get(auditId).c,
  };
}

// ─── Hallazgos ───────────────────────────────────────────────────────────────

// Un hallazgo no se cierra sin causa raíz, acción y verificación de eficacia.
// Y quien lo levantó no lo verifica: eso lo pide ISO 9001 y lo revisa BASC.
function closeFinding({ findingId, userId, userRole, effectivenessCheck }) {
  const f = db.prepare("SELECT * FROM mg_findings WHERE id = ?").get(findingId);
  if (!f) return { ok: false, error: "FINDING_NOT_FOUND" };
  if (f.status === "CERRADO") return { ok: false, error: "ALREADY_CLOSED" };

  const missing = [];
  if (!f.root_cause)        missing.push("root_cause");
  if (!f.corrective_action) missing.push("corrective_action");
  if (!effectivenessCheck)  missing.push("effectiveness_check");
  if (missing.length) {
    return { ok: false, error: "INCOMPLETE_FINDING", missing,
             detail: "Falta causa raíz, acción correctiva o verificación de eficacia." };
  }
  if (f.created_by && f.created_by === userId && userRole !== "SUPER_ADMIN") {
    return { ok: false, error: "SELF_VERIFICATION_FORBIDDEN",
             detail: "Quien levanta un hallazgo no verifica su propio cierre." };
  }

  db.prepare(`UPDATE mg_findings SET status = 'CERRADO', effectiveness_check = ?,
    verified_by = ?, verified_at = datetime('now'), closed_at = datetime('now')
    WHERE id = ?`).run(effectivenessCheck, userId, findingId);
  return { ok: true, finding_code: f.finding_code };
}

function findingsOverview() {
  const rows = db.prepare(`SELECT norms, finding_type, status, due_date, closed_at
                           FROM mg_findings`).all();
  const today = new Date().toISOString().slice(0, 10);
  const out = { total: rows.length, abiertos: 0, cerrados: 0, vencidos: 0,
                por_tipo: {}, por_norma: {} };
  for (const r of rows) {
    if (r.status === "CERRADO") out.cerrados++;
    else {
      out.abiertos++;
      if (r.due_date && r.due_date < today) out.vencidos++;
    }
    out.por_tipo[r.finding_type] = (out.por_tipo[r.finding_type] || 0) + 1;
    for (const n of parseNorms(r.norms)) {
      out.por_norma[n] = (out.por_norma[n] || 0) + 1;
    }
  }
  return out;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────

// Se guarda numerador y denominador porque la auditoría pide rehacer el cálculo.
function recordIndicator({ indicatorId, period, numerator, denominator, note, userId }) {
  const ind = db.prepare("SELECT * FROM mg_indicators WHERE id = ?").get(indicatorId);
  if (!ind) return { ok: false, error: "INDICATOR_NOT_FOUND" };
  if (!/^\d{4}(-\d{2})?$/.test(String(period || ""))) {
    return { ok: false, error: "INVALID_PERIOD", detail: "Use AAAA-MM o AAAA." };
  }
  const num = Number(numerator);
  const den = denominator === undefined || denominator === null ? null : Number(denominator);
  if (!Number.isFinite(num)) return { ok: false, error: "NUMERATOR_REQUIRED" };
  if (den !== null && den === 0) return { ok: false, error: "DENOMINATOR_ZERO" };

  const result = den === null ? num : Number((num / den * 100).toFixed(4));

  db.prepare(`INSERT INTO mg_indicator_values (indicator_id, period, numerator, denominator, result, note, recorded_by)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(indicator_id, period) DO UPDATE SET
      numerator = excluded.numerator, denominator = excluded.denominator,
      result = excluded.result, note = excluded.note,
      recorded_by = excluded.recorded_by, recorded_at = datetime('now')`)
    .run(indicatorId, period, num, den, result, note ?? null, userId ?? null);

  const meets = ind.target == null ? null
    : (ind.direction === "MAYOR_MEJOR" ? result >= ind.target : result <= ind.target);
  return { ok: true, result, target: ind.target, meets_target: meets };
}

// ─── Capacitación ────────────────────────────────────────────────────────────

function trainingCoverage(trainingId) {
  const rows = db.prepare(
    "SELECT attended, passed, signed FROM mg_training_attendance WHERE training_id = ?").all(trainingId);
  if (!rows.length) return { convocados: 0, asistieron: 0, cobertura_pct: null, firmados: 0 };
  const asistieron = rows.filter(r => r.attended).length;
  return {
    convocados: rows.length,
    asistieron,
    cobertura_pct: Number((asistieron / rows.length * 100).toFixed(1)),
    firmados: rows.filter(r => r.signed).length,
    aprobados: rows.filter(r => r.passed).length,
  };
}

module.exports = {
  NORMS, NORM_LABEL, FINDING_TYPES, RESULTS,
  parseNorms, validNorms, nextCode,
  approveVersion, currentVersion,
  buildChecklist, auditSummary,
  closeFinding, findingsOverview,
  recordIndicator, trainingCoverage,
};
