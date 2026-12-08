"use strict";
// Cálculos y reglas de Seguridad y Salud en el Trabajo.
//
// Las fórmulas de los indicadores vienen del artículo 30 de la Resolución 0312
// de 2019. Se guardan numerador y denominador porque la auditoría pide poder
// rehacer el cálculo.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");
const pii = require("../utils/piiCrypto");

const PERMIT_TYPES = ["ALTURAS", "ESPACIO_CONFINADO", "TRABAJO_CALIENTE", "ENERGIA_PELIGROSA"];
const EXAM_TYPES   = ["INGRESO", "PERIODICO", "EGRESO", "POST_INCAPACIDAD", "CAMBIO_OCUPACION"];
const PHVA         = ["PLANEAR", "HACER", "VERIFICAR", "ACTUAR"];

// Niveles de riesgo según GTC 45. El nivel de riesgo es NP × NC.
function gtc45({ nd, ne, nc }) {
  const ND = Number(nd), NE = Number(ne), NC = Number(nc);
  if (![ND, NE, NC].every(Number.isFinite)) return null;
  const np = ND * NE;
  const nr = np * NC;
  let level, acceptability;
  if (nr >= 600)      { level = "I";   acceptability = "NO_ACEPTABLE"; }
  else if (nr >= 150) { level = "II";  acceptability = "NO_ACEPTABLE_O_ACEPTABLE_CON_CONTROL"; }
  else if (nr >= 40)  { level = "III"; acceptability = "MEJORABLE"; }
  else                { level = "IV";  acceptability = "ACEPTABLE"; }
  return { np, nr, risk_level: level, acceptability };
}

// Un permiso de trabajo vence el mismo turno. No se reabre: se emite otro.
function permitStatus(permit, now = new Date()) {
  if (permit.status === "ANULADO") return "ANULADO";
  if (permit.status === "CERRADO") return "CERRADO";
  const until = permit.valid_until ? new Date(permit.valid_until.replace(" ", "T") + "Z") : null;
  if (until && now > until) return "VENCIDO";
  return "ABIERTO";
}

// Una medición que no se puede leer como número NO es una medición.
//
// Las comparaciones de abajo son numéricas, y JavaScript convierte el texto
// antes de comparar. `"20,9" < 19.5` no es falso porque el oxígeno esté bien:
// es falso porque la conversión da NaN y toda comparación con NaN es falsa.
// Resultado: una medición de oxígeno tecleada con coma decimal —que es como
// se escribe aquí— pasaba las DOS comprobaciones de rango y el permiso de
// espacio confinado se firmaba. Lo mismo con "1,5": un 1,5 % de oxígeno mata
// en segundos y el permiso salía ABIERTO sin un solo error.
//
// Esto no admite matices de negocio: si la cifra no se puede leer, no hay
// medición, y sin medición no se entra.
function medicionIlegible(v) {
  if (v === null || v === undefined) return false; // ausencia: la trata quien llama
  const n = Number(v);
  return !Number.isFinite(n);
}

// Un permiso de espacio confinado exige medición de atmósfera antes de entrar.
function validatePermit(body) {
  const errors = [];
  if (!PERMIT_TYPES.includes(body.permit_type)) errors.push("INVALID_PERMIT_TYPE");
  if (!body.task) errors.push("TASK_REQUIRED");
  if (!body.valid_from || !body.valid_until) errors.push("VALIDITY_REQUIRED");
  if (body.valid_from && body.valid_until && body.valid_until <= body.valid_from) {
    errors.push("INVALID_VALIDITY_RANGE");
  }
  if (body.permit_type === "ESPACIO_CONFINADO") {
    if (body.atmosphere_o2 == null) errors.push("OXYGEN_MEASUREMENT_REQUIRED");
    else if (medicionIlegible(body.atmosphere_o2)) errors.push("OXYGEN_MEASUREMENT_UNREADABLE");
    else if (body.atmosphere_o2 < 19.5 || body.atmosphere_o2 > 23.5) errors.push("OXYGEN_OUT_OF_RANGE");
    if (body.atmosphere_lel != null && medicionIlegible(body.atmosphere_lel)) {
      errors.push("LEL_MEASUREMENT_UNREADABLE");
    } else if (body.atmosphere_lel != null && body.atmosphere_lel >= 10) errors.push("LEL_TOO_HIGH");
    if (!body.rescue_plan) errors.push("RESCUE_PLAN_REQUIRED");
  }
  if (body.permit_type === "ALTURAS") {
    if (body.height_meters == null) errors.push("HEIGHT_REQUIRED");
    else if (medicionIlegible(body.height_meters)) errors.push("HEIGHT_UNREADABLE");
    else if (body.height_meters < 1.5) errors.push("HEIGHT_BELOW_THRESHOLD");
    if (!body.rescue_plan) errors.push("RESCUE_PLAN_REQUIRED");
  }
  if (body.permit_type === "TRABAJO_CALIENTE" && !body.hot_work_guard) {
    errors.push("FIRE_GUARD_REQUIRED");
  }
  return errors;
}

// ─── Indicadores obligatorios (Resolución 0312, artículo 30) ─────────────────

function monthRange(period) {
  return { from: `${period}-01`, to: `${period}-31` };
}

function computeIndicators({ period, workers }) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ""))) return { ok: false, error: "INVALID_PERIOD" };
  const n = Number(workers);
  if (!(n > 0)) return { ok: false, error: "WORKERS_REQUIRED" };

  const { from, to } = monthRange(period);
  const rows = db.prepare(`SELECT incident_type, lost_days, charged_days FROM sst_incidents
    WHERE date(occurred_at) BETWEEN ? AND ?`).all(from, to);

  const accidents = rows.filter(r => r.incident_type === "ACCIDENTE");
  const lostDays = accidents.reduce((s, r) => s + (r.lost_days || 0), 0);
  const chargedDays = accidents.reduce((s, r) => s + (r.charged_days || 0), 0);

  const frecuencia = Number((accidents.length / n * 100).toFixed(4));
  const severidad  = Number(((lostDays + chargedDays) / n * 100).toFixed(4));

  return {
    ok: true, period, workers: n,
    frecuencia:  { numerator: accidents.length, denominator: n, result: frecuencia },
    severidad:   { numerator: lostDays + chargedDays, denominator: n, result: severidad },
    accidentes:  accidents.length,
    dias_perdidos: lostDays,
    dias_cargados: chargedDays,
  };
}

// ─── Plan anual ──────────────────────────────────────────────────────────────

// El avance pondera por peso y solo cuenta lo ejecutado con evidencia.
// Sin evidencia, la actividad no suma: es lo que revisa la inspección.
function planProgress(planId, asOf = new Date().toISOString().slice(0, 10)) {
  const acts = db.prepare("SELECT * FROM sst_plan_activities WHERE plan_id = ?").all(planId);
  if (!acts.length) return { total: 0, programadas: 0, ejecutadas: 0, avance_pct: null, sin_evidencia: 0 };

  const due = acts.filter(a => !a.planned_date || a.planned_date <= asOf);
  const done = due.filter(a => a.status === "EJECUTADA" && a.evidence_ref);
  const sinEvidencia = due.filter(a => a.status === "EJECUTADA" && !a.evidence_ref).length;

  const pesoDue  = due.reduce((s, a) => s + (a.weight || 1), 0);
  const pesoDone = done.reduce((s, a) => s + (a.weight || 1), 0);

  const byPhva = {};
  for (const f of PHVA) {
    const sub = acts.filter(a => a.phva === f);
    byPhva[f] = { total: sub.length, ejecutadas: sub.filter(a => a.status === "EJECUTADA").length };
  }

  return {
    total: acts.length,
    programadas: due.length,
    ejecutadas: done.length,
    sin_evidencia: sinEvidencia,
    avance_pct: pesoDue > 0 ? Number((pesoDone / pesoDue * 100).toFixed(1)) : null,
    por_fase: byPhva,
    vencidas: due.filter(a => a.status !== "EJECUTADA" && a.planned_date && a.planned_date < asOf).length,
  };
}

// ─── Autoevaluación de estándares mínimos ────────────────────────────────────

// La calificación es la suma de lo obtenido sobre 100. Igual o menor a 85
// obliga plan de mejoramiento; menor a 60 es calificación crítica.
function assessmentScore(assessmentId) {
  const items = db.prepare(
    "SELECT max_score, obtained, complies FROM sst_self_assessment_items WHERE assessment_id = ?")
    .all(assessmentId);
  if (!items.length) return { total: null, rating: null, items: 0 };

  const max = items.reduce((s, i) => s + i.max_score, 0);
  const got = items.reduce((s, i) => s + i.obtained, 0);
  const total = Number(got.toFixed(2));

  let rating;
  if (total >= 86)      rating = "ACEPTABLE";
  else if (total >= 61) rating = "MODERADAMENTE_ACEPTABLE";
  else                  rating = "CRITICO";

  return {
    total, max_possible: Number(max.toFixed(2)), rating, items: items.length,
    requires_improvement_plan: total <= 85,
    no_cumple: items.filter(i => i.complies === "NO").length,
  };
}

// ─── Vencimientos ────────────────────────────────────────────────────────────

// Lo que vence y hay que avisar: exámenes médicos y permisos abiertos.
function upcomingExpirations(days = 30) {
  // GOS-45 · Los tres valores de este tablero salían del reloj del servidor,
  // que es UTC, y la operación está en Bogotá (UTC−5) y en Brasil (UTC−3).
  //
  // Lo que eso hacía, de 19:00 a medianoche de Bogotá:
  //
  //   - un examen médico que vencía hoy aparecía como VENCIDO un día antes;
  //   - un permiso de trabajo en altura que vencía a las 14:00 seguía saliendo
  //     como VIGENTE hasta las 19:00, y de ese dato depende que alguien suba;
  //   - la ventana de «qué vence en 30 días» se corría un día.
  //
  // Los permisos se comparan contra el INSTANTE y los exámenes contra el DÍA,
  // porque un permiso de altura se da por horas y un examen médico vence el
  // día que dice: «vence el 7» quiere decir que el 7 todavía vale. Esa
  // distinción la hace `fecha.vencido`, no cada llamador.
  const limite = new Date(Date.now() + days * 86400000);
  const limit = fecha.diaLocalDe(limite.toISOString());

  return {
    // GOS-49 · `person_name` viene cifrado de la tabla y se descifra acá.
    //
    // `pii.decrypt` devuelve el valor tal cual si no tiene forma de texto
    // cifrado, así que las filas que ya estaban en claro siguen leyéndose.
    // Es lo que permite poner el cifrado sin migrar la base.
    examenes: db.prepare(`SELECT exam_code, person_name, exam_type, valid_until
      FROM sst_medical_exams WHERE valid_until IS NOT NULL AND valid_until <= ?
      ORDER BY valid_until`).all(limit)
      .map(e => ({ ...e, person_name: pii.decrypt(e.person_name),
                   vencido: fecha.vencido(e.valid_until) })),
    permisos_abiertos: db.prepare(`SELECT permit_number, permit_type, task, valid_until
      FROM sst_work_permits WHERE status = 'ABIERTO' ORDER BY valid_until`).all()
      .map(p => ({ ...p, vencido: fecha.vencido(p.valid_until) })),
  };
}

function nextCode(prefix, table, column) {
  const year = new Date().getFullYear();
  const last = db.prepare(
    `SELECT ${column} AS code FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`)
    .get(`${prefix}-${year}-%`);
  const n = last ? Number(String(last.code).split("-").pop()) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(4, "0")}`;
}

// ─── Firma electrónica ───────────────────────────────────────────────────────

function signDocument({ entityType, entityId, signerRole, signerName, signerDocument,
                        signerPosition, userId, method, strokeRef, documentHash,
                        templateVersion, latitude, longitude, gpsAccuracy, deviceInfo, ip }) {
  if (!entityType || !entityId) return { ok: false, error: "ENTITY_REQUIRED" };
  if (!signerName)     return { ok: false, error: "SIGNER_NAME_REQUIRED" };
  if (!signerRole)     return { ok: false, error: "SIGNER_ROLE_REQUIRED" };
  if (!documentHash)   return { ok: false, error: "DOCUMENT_HASH_REQUIRED",
                                detail: "Sin resumen del documento la firma no detecta alteración." };

  const info = db.prepare(`INSERT INTO sig_signatures
    (entity_type, entity_id, signer_role, signer_name, signer_document, signer_position,
     user_id, method, stroke_ref, document_hash, template_version,
     latitude, longitude, gps_accuracy, device_info, ip)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    entityType, entityId, signerRole, signerName, signerDocument ?? null,
    signerPosition ?? null, userId ?? null, method || "TRAZO_TABLET", strokeRef ?? null,
    documentHash, templateVersion ?? null, latitude ?? null, longitude ?? null,
    gpsAccuracy ?? null, deviceInfo ?? null, ip ?? null);
  return { ok: true, id: info.lastInsertRowid };
}

function signaturesOf(entityType, entityId) {
  return db.prepare(`SELECT id, signer_role, signer_name, signer_document, signer_position,
    method, signed_at, latitude, longitude FROM sig_signatures
    WHERE entity_type = ? AND entity_id = ? ORDER BY id`).all(entityType, entityId);
}

module.exports = {
  PERMIT_TYPES, EXAM_TYPES, PHVA,
  gtc45, permitStatus, validatePermit,
  computeIndicators, planProgress, assessmentScore, upcomingExpirations,
  nextCode, signDocument, signaturesOf,
};
