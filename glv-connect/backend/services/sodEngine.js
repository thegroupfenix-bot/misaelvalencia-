"use strict";
// Motor de segregación de funciones.
//
// Opera en dos modos:
//   Preventivo — antes de asignar un cargo o conceder una función, simula el
//     resultado y devuelve los conflictos que se producirían.
//   Detectivo — recorre toda la población y registra las violaciones vigentes.
//
// Un riesgo SOD se dispara cuando el usuario reúne funciones de los dos lados.
// Un riesgo ACCION_CRITICA se dispara con tener la función, sin combinación.

const db = require("../db/database");

const VIGENTE = `(valid_from IS NULL OR valid_from <= datetime('now'))
             AND (valid_until IS NULL OR valid_until >= datetime('now'))`;

function effectiveFunctionIds(user) {
  if (!user?.id) return [];
  const revoked = db.prepare(
    `SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 0 AND ${VIGENTE}`)
    .all(user.id).map(r => r.function_id);
  const granted = db.prepare(
    `SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 1 AND ${VIGENTE}`)
    .all(user.id).map(r => r.function_id);
  const fromPos = user.position_id
    ? db.prepare(`SELECT function_id FROM position_functions WHERE position_id = ? AND ${VIGENTE}`)
        .all(user.position_id).map(r => r.function_id)
    : [];
  return [...new Set([...fromPos, ...granted])].filter(id => !revoked.includes(id));
}

function loadRisks() {
  const risks = db.prepare(
    "SELECT id, code, name, description, level, risk_type FROM sod_risks WHERE active = 1").all();
  const links = db.prepare("SELECT risk_id, function_id, side FROM sod_risk_functions").all();
  return risks.map(r => ({
    ...r,
    sideA: links.filter(l => l.risk_id === r.id && l.side === "A").map(l => l.function_id),
    sideB: links.filter(l => l.risk_id === r.id && l.side === "B").map(l => l.function_id),
  }));
}

// Evalúa un conjunto de funciones contra el catálogo de riesgos.
function evaluateFunctionSet(functionIds) {
  const held = new Set(functionIds);
  return loadRisks().filter(r => {
    if (r.risk_type === "ACCION_CRITICA") return r.sideA.some(f => held.has(f));
    return r.sideA.some(f => held.has(f)) && r.sideB.some(f => held.has(f));
  });
}

function violationsForUser(user) {
  if (user?.role === "SUPER_ADMIN") {
    // El super usuario concentra todo por definición. Se reporta como riesgo
    // aceptado estructuralmente, no se oculta.
    return loadRisks().filter(r => r.risk_type === "ACCION_CRITICA")
      .map(r => ({ ...r, note: "Inherente al rol de super usuario" }));
  }
  return evaluateFunctionSet(effectiveFunctionIds(user));
}

// Preventivo: qué conflictos aparecerían si al usuario se le asignara este cargo
// o se le concedieran estas funciones. No modifica nada.
function simulate({ userId, positionId, addFunctionIds = [] }) {
  const user = db.prepare("SELECT id, role, position_id FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: "USER_NOT_FOUND" };

  const probe = { ...user, position_id: positionId !== undefined ? positionId : user.position_id };
  const resulting = [...new Set([...effectiveFunctionIds(probe), ...addFunctionIds])];
  const before = evaluateFunctionSet(effectiveFunctionIds(user)).map(r => r.code);
  const after  = evaluateFunctionSet(resulting);

  return {
    ok: true,
    conflicts: after,
    newConflicts: after.filter(r => !before.includes(r.code)),
    blocking: after.filter(r => r.level === "CRITICO" && !before.includes(r.code)),
  };
}

// Detectivo: registra el estado actual de toda la población.
function scanAll() {
  const users = db.prepare(
    "SELECT id, username, role, position_id FROM users WHERE active = 1").all();
  const insert = db.prepare(`INSERT OR IGNORE INTO sod_violations (user_id, risk_id, origin, status)
                             VALUES (?,?,?,'ABIERTA')`);
  const seen = [];
  db.transaction(() => {
    for (const u of users) {
      if (u.role === "SUPER_ADMIN") continue;
      for (const r of violationsForUser(u)) {
        insert.run(u.id, r.id, u.position_id ? "CARGO" : "CONCESION");
        seen.push(`${u.id}:${r.id}`);
      }
    }
    // Cierra las que ya no aplican.
    const open = db.prepare("SELECT id, user_id, risk_id FROM sod_violations WHERE status = 'ABIERTA'").all();
    const close = db.prepare("UPDATE sod_violations SET status = 'RESUELTA' WHERE id = ?");
    for (const v of open) if (!seen.includes(`${v.user_id}:${v.risk_id}`)) close.run(v.id);
  })();
  return { scanned: users.length, violations: seen.length };
}

function openViolations() {
  return db.prepare(`
    SELECT v.id, v.user_id, u.username, u.name AS user_name, u.role,
           r.code, r.name, r.level, r.risk_type, v.origin, v.status, v.detected_at,
           m.id AS mitigation_id, m.control_desc, m.expires_at
    FROM sod_violations v
    JOIN users u     ON u.id = v.user_id
    JOIN sod_risks r ON r.id = v.risk_id
    LEFT JOIN sod_mitigations m ON m.violation_id = v.id
    WHERE v.status != 'RESUELTA'
    ORDER BY CASE r.level WHEN 'CRITICO' THEN 1 WHEN 'ALTO' THEN 2 WHEN 'MEDIO' THEN 3 ELSE 4 END,
             u.username`).all();
}

module.exports = {
  effectiveFunctionIds, evaluateFunctionSet, violationsForUser,
  simulate, scanAll, openViolations, loadRisks,
};
