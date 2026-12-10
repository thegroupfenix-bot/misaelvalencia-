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

// GOS-45 · Esto era una copia a mano del fragmento de vigencia, con los DOS
// defectos que `permissionAccess` ya había cerrado todavía vivos: comparaba la
// fecha '2026-12-07' contra el instante '2026-12-07 14:03' (así que toda
// vigencia duraba un día menos) y usaba el reloj de UTC (así que de 19:00 a
// medianoche en Bogotá ya era mañana).
//
// Pesa más acá que en otras copias: este motor decide la SEGREGACIÓN DE
// FUNCIONES. Una revocación que no se ve deja a alguien con dos funciones
// incompatibles —quien aprueba y quien paga— y el conflicto no se reporta.
//
// Ahora es el fragmento único. Es una función y no una constante porque el día
// cambia mientras el proceso vive: una constante calculada al cargar el módulo
// deja el servidor pensando que sigue siendo el día en que arrancó.
const fecha = require("../utils/fechaLocal");
const VIGENTE = { toString: () => fecha.vigenteSql() };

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

// Las funciones que concede el CARGO, sin las concesiones por usuario. Hace
// falta aparte porque el reemplazo borra las concesiones y conserva el cargo.
function funcionesDelCargo(user) {
  if (!user?.position_id) return [];
  // La condición de vigencia va puesta, igual que en `effectiveFunctionIds`:
  // sin ella una función del cargo ya vencida contaría en el conjunto final y
  // el conflicto se reportaría sobre algo que no está concedido. Es el
  // fragmento único de vigencia, no una copia.
  return db.prepare(
    `SELECT function_id FROM position_functions WHERE position_id = ? AND ${VIGENTE}`)
    .all(user.position_id).map(r => r.function_id);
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
//
// ─── GOS-117 · SUMAR O REEMPLAZAR NO ES LO MISMO, Y HABÍA UNO SOLO ──────────
//
// Defecto 5 del informe. `simulate` solo sabía SUMAR: el conjunto resultante
// era «lo que el usuario ya tiene» ∪ «lo que se le concede». Para la pregunta
// «¿qué pasa si además le doy esto?» es correcto, y es lo que pide el endpoint
// de simulación.
//
// Pero `PUT /access/users/:id/functions` NO suma: BORRA las concesiones del
// usuario y escribe las nuevas. Así que la simulación evaluaba un estado que
// nunca iba a existir, y el efecto era concreto:
//
//   un contador que REGISTRA y pasa a APROBAR —deja de registrar— se rechazaba
//   por «registra y aprueba», un conflicto que el conjunto final no tiene.
//
// Y lo que esto cuesta de verdad no es la molestia: es que la única salida que
// el error ofrece es `accept_risk`, o sea, REGISTRAR UN RIESGO ACEPTADO que no
// existe. El control enseñaba a saltárselo, que es como un control deja de
// servir.
//
// Ahora el llamador dice cuál de las dos cosas va a hacer. `addFunctionIds`
// suma —el endpoint de simulación— y `replaceFunctionIds` reemplaza —el PUT—.
// No es un parámetro «por si acaso»: son las dos operaciones que el sistema
// tiene, y tenerlas separadas es lo que impide que la simulación y el guardado
// hablen de estados distintos.
//
// Las funciones del CARGO no se tocan en ninguno de los dos casos: el PUT solo
// borra `user_functions`, así que lo que el cargo concede sigue ahí y tiene que
// entrar en el conjunto final.
function simulate({ userId, positionId, addFunctionIds = [], replaceFunctionIds = null,
                    revokeFunctionIds = [] }) {
  const user = db.prepare("SELECT id, role, position_id FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: "USER_NOT_FOUND" };

  const probe = { ...user, position_id: positionId !== undefined ? positionId : user.position_id };
  const resulting = replaceFunctionIds
    ? [...new Set([...funcionesDelCargo(probe), ...replaceFunctionIds])]
        .filter(id => !revokeFunctionIds.includes(id))
    : [...new Set([...effectiveFunctionIds(probe), ...addFunctionIds])];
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
  // ALCANCE GLOBAL A PROPOSITO: el motor de segregación de funciones revisa si
  // ALGUIEN acumula funciones incompatibles, y eso es una propiedad del sistema
  // entero y no de una empresa. Acotarlo dejaría sin revisar a las demás, que es
  // justo lo contrario de para qué existe. Es una tarea del sistema, no la
  // consulta de una persona.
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
  effectiveFunctionIds, funcionesDelCargo, evaluateFunctionSet, violationsForUser,
  simulate, scanAll, openViolations, loadRisks,
};
