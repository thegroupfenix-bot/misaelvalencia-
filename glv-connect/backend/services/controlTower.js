"use strict";
// Torre de Control — reglas del despacho terrestre.

const crypto = require("node:crypto");
const db = require("../db/database");
const cifras = require("../utils/cifras");

// Recorrido del despacho. Los estados bloqueantes impiden avanzar sin cumplir
// su condición: sin estudio de seguridad aprobado no se carga, y sin remesas
// cumplidas no se cumple el manifiesto.
const TRANSITIONS = {
  CREADO:            ["ASIGNADO", "ANULADO"],
  ASIGNADO:          ["ENTURNADO", "RECHAZADO", "ANULADO"],
  ENTURNADO:         ["SEGURIDAD_APROBADA", "RECHAZADO", "ANULADO"],
  SEGURIDAD_APROBADA:["LISTO_PARA_CARGUE", "RECHAZADO"],
  LISTO_PARA_CARGUE: ["TARADO", "RECHAZADO"],
  TARADO:            ["EN_CARGUE"],
  EN_CARGUE:         ["CARGADO"],
  CARGADO:           ["DESTARADO"],
  DESTARADO:         ["DOCUMENTOS_EMITIDOS", "REPESAJE"],
  REPESAJE:          ["DESTARADO"],
  DOCUMENTOS_EMITIDOS:["EN_RUTA"],
  EN_RUTA:           ["ARRIBO_DESTINO", "ACCIDENTE"],
  ACCIDENTE:         ["EN_RUTA", "ANULADO"],
  ARRIBO_DESTINO:    ["EN_DESCARGUE"],
  EN_DESCARGUE:      ["ENTREGADO"],
  ENTREGADO:         ["CUMPLIDO_REMESA"],
  CUMPLIDO_REMESA:   ["CUMPLIDO_MANIFIESTO"],
  CUMPLIDO_MANIFIESTO:["LIQUIDADO"],
  LIQUIDADO:         ["CERRADO"],
  CERRADO:           [],
  RECHAZADO:         ["ASIGNADO"],
  ANULADO:           [],
};

// Estados de los que no se sale: el despacho terminó.
//
// Se DERIVA de la máquina de estados en lugar de escribirse a mano. Escribí la
// lista a mano primero y puse ENTREGADO, que está mal: ENTREGADO tiene
// transición a CUMPLIDO_REMESA, así que un despacho entregado cuya remesa nunca
// se cumplió SÍ está trabado — y es justo el caso que hay que ver, porque sin
// remesa cumplida no se le paga al transportador.
//
// Derivarlo hace imposible esa clase de error: si mañana alguien le agrega una
// transición a CERRADO, deja de contarse como terminado solo.
const ESTADOS_TERMINALES = new Set(
  Object.entries(TRANSITIONS).filter(([, salidas]) => salidas.length === 0).map(([e]) => e));

// Sello de tiempo que corresponde a cada estado.
const STATE_STAMP = {
  EN_CARGUE: "loading_started_at", CARGADO: "loading_ended_at",
  EN_RUTA: "departed_at", ARRIBO_DESTINO: "arrived_at",
  EN_DESCARGUE: "unloading_started_at", ENTREGADO: "delivered_at",
  CUMPLIDO_REMESA: "remesa_fulfilled_at", CUMPLIDO_MANIFIESTO: "manifiesto_fulfilled_at",
  CERRADO: "closed_at",
};

const ISSUE_TYPES  = ["FALTANTE", "SOBRANTE", "AVERIA", "RECHAZO_CLIENTE", "DEMORA", "SAQUEO"];
const ALERT_TYPES  = ["DESVIACION_RUTA", "PARADA_NO_AUTORIZADA", "PANICO", "JAMMING",
                      "APERTURA_SELLO", "EXCESO_VELOCIDAD", "SIN_SENAL"];
const EVENT_SOURCES = ["GLV", "TRANSPORTADORA", "CONDUCTOR", "GPS", "RNDC", "CLIENTE"];
const ADVANCE_CONCEPTS = ["COMBUSTIBLE", "PEAJES", "VIATICOS", "OTROS"];

// El cargue y el descargue tienen ocho horas de límite legal.
const MAX_LOADING_HOURS = 8;
const round = (n, d = 2) => Number(Number(n).toFixed(d));

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function hoursBetween(a, b) {
  if (!a || !b) return null;
  const from = new Date(String(a).replace(" ", "T") + (String(a).endsWith("Z") ? "" : "Z"));
  const to   = new Date(String(b).replace(" ", "T") + (String(b).endsWith("Z") ? "" : "Z"));
  if (isNaN(from) || isNaN(to)) return null;
  return round((to - from) / 3600000, 2);
}

// ─── Avance del despacho ─────────────────────────────────────────────────────

function transition(dispatchId, toState, { userId, source = "GLV", actorName,
                                            lat, lon, payload, note, occurredAt } = {}) {
  const d = db.prepare("SELECT * FROM ct_dispatches WHERE id = ?").get(dispatchId);
  if (!d) return { ok: false, error: "DISPATCH_NOT_FOUND" };
  if (!canTransition(d.state, toState)) {
    return { ok: false, error: "INVALID_TRANSITION", from: d.state, to: toState,
             allowed: TRANSITIONS[d.state] || [] };
  }

  // Sin estudio de seguridad aprobado no se carga. Es control BASC.
  if (toState === "SEGURIDAD_APROBADA" && !d.security_cleared) {
    return { ok: false, error: "SECURITY_NOT_CLEARED",
             detail: "Registre el estudio de seguridad aprobado antes de avanzar." };
  }
  if (toState === "LISTO_PARA_CARGUE" && !d.security_cleared) {
    return { ok: false, error: "SECURITY_NOT_CLEARED",
             detail: "Sin estudio de seguridad aprobado el vehículo no carga." };
  }

  // No se emiten documentos sin peso neto: la remesa lo exige.
  if (toState === "DOCUMENTOS_EMITIDOS" && !(d.net_kg > 0)) {
    return { ok: false, error: "NET_WEIGHT_REQUIRED",
             detail: "La remesa necesita el peso neto, que sale de tara y destara." };
  }

  // El manifiesto no se cumple antes que las remesas ni sin reportar el flete.
  if (toState === "CUMPLIDO_MANIFIESTO") {
    if (!d.remesa_fulfilled_at) {
      return { ok: false, error: "REMESA_NOT_FULFILLED",
               detail: "Primero se cumple la remesa, después el manifiesto." };
    }
    if (!d.invoice_document_id) {
      return { ok: false, error: "FREIGHT_INVOICE_REQUIRED",
               detail: "El flete se reporta con la factura electrónica antes de cumplir el manifiesto." };
    }
  }

  db.transaction(() => {
    const stamp = STATE_STAMP[toState];
    const sets = ["state = ?", "updated_at = datetime('now')"];
    const vals = [toState];
    if (stamp) { sets.push(`${stamp} = ?`); vals.push(occurredAt || new Date().toISOString().slice(0, 19).replace("T", " ")); }
    vals.push(dispatchId);
    db.prepare(`UPDATE ct_dispatches SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    db.prepare(`INSERT INTO ct_events
      (dispatch_id, event_type, from_state, to_state, source, actor_name, user_id,
       occurred_at, latitude, longitude, payload_json, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(dispatchId, toState, d.state, toState,
      source, actorName ?? null, userId ?? null,
      occurredAt || new Date().toISOString().slice(0, 19).replace("T", " "),
      lat ?? null, lon ?? null, payload ? JSON.stringify(payload) : null, note ?? null);
  })();

  return { ok: true, from: d.state, to: toState };
}

// Registra el peso y calcula el neto. Es lo que alimenta la remesa.
// Mínimo creíble de un pesaje de vehículo de carga, en kilos.
//
// Defecto 47 · «Mayor que cero» no alcanza para un peso. Una tara de 2,5 kg
// para una tractomula no es creíble, y era lo único que se comprobaba: el bruto
// superaba la tara de sobra, el neto salía 33.997,5 kg en lugar de 32.000, y el
// tiquete quedaba firmado. Dos toneladas de más facturadas, con papel.
//
// Quinientos kilos es el piso de lo defendible: ningún vehículo de carga pesa
// menos vacío, y una cifra por debajo de eso es el separador de miles leído
// como decimal. Si alguna vez hay que pesar algo más liviano en esta misma
// báscula, el número se sube acá y queda dicho por qué.
const MINIMO_PESAJE_KG = 500;

function recordWeights({ dispatchId, tareKg, grossKg }) {
  const d = db.prepare("SELECT id, planned_kg FROM ct_dispatches WHERE id = ?").get(dispatchId);
  if (!d) return { ok: false, error: "DISPATCH_NOT_FOUND" };

  // Se lee con `cifras.leerCifra` y no con `Number()`. Quien teclea en Colombia
  // escribe «2.500» para dos mil quinientos y `Number("2.500")` es 2,5. Acá no
  // hay moneda con la que resolver la ambigüedad —son kilos—, así que la salida
  // correcta es negarse, no adivinar.
  // Los códigos TARE_REQUIRED y GROSS_REQUIRED se conservan: son los que ya
  // consumen la ruta y sus pruebas, y cambiarlos rompería a quien los lee sin
  // arreglar nada.
  const leer = (valor, nombre, faltante, columna) => {
    const r = cifras.leerCifra(valor, nombre,
      { requerido: true, minimo: MINIMO_PESAJE_KG });
    if (r.ok) return r;
    return { ok: false, campo: columna, detail: r.detail,
             error: r.error === "CAMPO_REQUERIDO" || r.error === "DEBE_SER_POSITIVO"
               ? faltante : r.error };
  };

  const t = leer(tareKg,  "tara",  "TARE_REQUIRED",  "tare_kg");
  if (!t.ok) return t;
  const g = leer(grossKg, "bruto", "GROSS_REQUIRED", "gross_kg");
  if (!g.ok) return g;

  const tare = t.value, gross = g.value;
  if (gross <= tare) {
    return { ok: false, error: "GROSS_BELOW_TARE",
             detail: "El peso bruto debe superar la tara." };
  }
  const net = round(gross - tare);
  db.prepare("UPDATE ct_dispatches SET tare_kg = ?, gross_kg = ?, net_kg = ?, updated_at = datetime('now') WHERE id = ?")
    .run(tare, gross, net, dispatchId);

  const diff = d.planned_kg ? round(Math.abs(net - d.planned_kg) / d.planned_kg * 100, 3) : null;
  return { ok: true, net_kg: net, planned_kg: d.planned_kg, deviation_pct: diff };
}

// ─── Plazo de protesta ───────────────────────────────────────────────────────

// El artículo 1028 del Código de Comercio: si el faltante o la avería es
// notoria, la protesta se formula en el acto de la entrega. En los demás
// casos, dentro de los tres días siguientes. Vencido el plazo se pierde el
// derecho a reclamar, así que esto no se deja a criterio de nadie.
function protestDeadline({ deliveredAt, notorious }) {
  if (!deliveredAt) return null;
  const base = String(deliveredAt).slice(0, 10);
  if (notorious) return base;                       // mismo día de la entrega
  const d = new Date(`${base}T00:00:00Z`);
  // Una fecha que no se puede leer no es un plazo de cero: es la ausencia de
  // plazo. Antes `toISOString` lanzaba "Invalid time value" y la consulta de
  // una novedad con la fecha mal escrita salía como 500.
  if (isNaN(d)) return null;
  d.setUTCDate(d.getUTCDate() + 3);
  return d.toISOString().slice(0, 10);
}

function evaluateIssue({ deliveredAt, detectedAt, notorious, quantityKg,
                         tolerancePct, plannedKg }) {
  const deadline = protestDeadline({ deliveredAt, notorious });
  const detected = detectedAt ? String(detectedAt).slice(0, 10) : null;
  const delivered = deliveredAt ? String(deliveredAt).slice(0, 10) : null;

  // Defecto 34 · Con las fechas al revés, el reclamo salía SIEMPRE en plazo.
  //
  // Las dos fechas —cuándo se entregó y cuándo se detectó el faltante— están
  // juntas en el formulario y se intercambian. El plazo del artículo 1028 se
  // cuenta desde la entrega, así que con `detected_at` anterior a
  // `delivered_at` la comparación `detected <= deadline` se cumple de sobra y
  // `within_deadline` sale verdadero pase lo que pase.
  //
  // Un reclamo presentado fuera de plazo con un papel que dice que estaba en
  // plazo es peor que no presentarlo: se pierde el derecho Y se pierde el
  // tiempo de quien lo tramitó creyendo lo que decía el sistema.
  //
  // LO QUE NO DECIDO
  //
  // La auditoría recomienda bloquear para los tipos de novedad que solo se
  // detectan en la entrega y avisar en el resto —un robo en tránsito sí se
  // detecta antes de entregar—, y dice que «quién va en cada grupo es decisión
  // de la operación». No invento esa lista.
  //
  // Lo que sí hago es dejar de MENTIR. Con las fechas incoherentes no se puede
  // decir que esté en plazo ni que esté fuera: `within_deadline` queda en
  // `null` —no sé— y no en `true`. Confundir «no sé» con «sí» es lo que hacía
  // que el reclamo saliera reclamable.
  const fechasIncoherentes = !!(detected && delivered && detected < delivered);

  const within = fechasIncoherentes ? null
               : (deadline && detected) ? detected <= deadline
               : null;

  // La merma pactada no se reclama: solo el exceso sobre la tolerancia.
  let toleranceKg = null, excessKg = null;
  if (tolerancePct != null && plannedKg) {
    toleranceKg = round(Number(plannedKg) * Number(tolerancePct) / 100);
    excessKg = quantityKg != null ? round(Math.max(0, Number(quantityKg) - toleranceKg)) : null;
  }

  return {
    protest_deadline: deadline,
    within_deadline: within,
    tolerance_kg: toleranceKg,
    excess_kg: excessKg,
    // `within === true` y no `within` a secas: con `null` —fechas incoherentes
    // o faltantes— la novedad NO sale reclamable. Es la diferencia entre decir
    // «no se puede evaluar» y decir «sí, reclame».
    claimable: within === true && (excessKg == null || excessKg > 0),
    fechas_incoherentes: fechasIncoherentes || undefined,
    warning: fechasIncoherentes
      ? `La novedad se detectó el ${detected}, ANTES de la entrega del ` +
        `${delivered}. El plazo del artículo 1028 se cuenta desde la entrega, ` +
        `así que con estas fechas no se puede evaluar si el reclamo está en ` +
        `plazo. Revise si se intercambiaron: están juntas en el formulario. ` +
        `Si de verdad se detectó antes —un robo en tránsito—, la fecha de ` +
        `entrega es la que hay que corregir.`
      : within === false
      ? "Fuera del plazo de protesta: el reclamo al transportador se pierde."
      : null,
  };
}

// ─── Tiempos legales ─────────────────────────────────────────────────────────

// El Decreto 1017 limita a ocho horas el cargue y el descargue. Lo que pase
// de ahí se cobra como tiempo de espera al generador de la carga.
function operationTimes(dispatch) {
  const loading   = hoursBetween(dispatch.loading_started_at, dispatch.loading_ended_at);
  const unloading = hoursBetween(dispatch.unloading_started_at, dispatch.unloading_ended_at);
  const transit   = hoursBetween(dispatch.departed_at, dispatch.arrived_at);
  return {
    loading_hours: loading,
    unloading_hours: unloading,
    transit_hours: transit,
    loading_excess: loading != null ? round(Math.max(0, loading - MAX_LOADING_HOURS)) : null,
    unloading_excess: unloading != null ? round(Math.max(0, unloading - MAX_LOADING_HOURS)) : null,
    exceeds_legal_limit: (loading != null && loading > MAX_LOADING_HOURS)
                      || (unloading != null && unloading > MAX_LOADING_HOURS),
  };
}

// El RNDC no expide manifiesto si el flete está por debajo del mínimo oficial.
function checkFreightFloor({ freightValue, sicetacMinimum }) {
  if (sicetacMinimum == null) {
    return { ok: true, checked: false,
             note: "Sin referencia del mínimo oficial: verificar antes de expedir el manifiesto." };
  }
  const value = Number(freightValue), floor = Number(sicetacMinimum);
  if (!(value > 0)) return { ok: false, error: "FREIGHT_REQUIRED" };
  if (value < floor) {
    return { ok: false, error: "FREIGHT_BELOW_MINIMUM", freight: value, minimum: floor,
             shortfall: round(floor - value),
             detail: "El registro nacional no expide manifiesto por debajo del mínimo oficial." };
  }
  return { ok: true, checked: true, margin: round(value - floor) };
}

// ─── Anticipos ───────────────────────────────────────────────────────────────

function advanceBalance(advanceId) {
  const a = db.prepare("SELECT * FROM ct_advances WHERE id = ?").get(advanceId);
  if (!a) return null;
  const settled = db.prepare(
    "SELECT COALESCE(SUM(value),0) v FROM ct_advance_settlements WHERE advance_id = ?").get(advanceId).v;
  return {
    advance_value: a.advance_value,
    settled_value: round(settled),
    pending: round(a.advance_value - settled),
    fully_settled: round(settled) >= a.advance_value,
  };
}

// Consolidado por transportadora con la antigüedad de lo no legalizado.
function advancesByCarrier() {
  const rows = db.prepare(`SELECT a.carrier_name, a.id, a.advance_value, a.status, a.disbursed_at,
      COALESCE((SELECT SUM(value) FROM ct_advance_settlements s WHERE s.advance_id = a.id),0) AS settled
    FROM ct_advances a WHERE a.status != 'ANULADO'`).all();

  const today = new Date();
  const byCarrier = new Map();
  for (const r of rows) {
    const key = r.carrier_name || "Sin transportadora";
    if (!byCarrier.has(key)) {
      byCarrier.set(key, { carrier: key, advances: 0, total: 0, settled: 0,
                           pending: 0, overdue_30: 0, overdue_60: 0 });
    }
    const slot = byCarrier.get(key);
    const pending = round(r.advance_value - r.settled);
    slot.advances++;
    slot.total = round(slot.total + r.advance_value);
    slot.settled = round(slot.settled + r.settled);
    slot.pending = round(slot.pending + pending);
    if (pending > 0 && r.disbursed_at) {
      const days = Math.floor((today - new Date(`${String(r.disbursed_at).slice(0, 10)}T00:00:00Z`)) / 86400000);
      if (days > 60)      slot.overdue_60 = round(slot.overdue_60 + pending);
      else if (days > 30) slot.overdue_30 = round(slot.overdue_30 + pending);
    }
  }
  return [...byCarrier.values()].sort((a, b) => b.pending - a.pending);
}

// ─── Cola del registro nacional ──────────────────────────────────────────────

// Se persiste antes de enviar y se reintenta. Un error de red se reintenta;
// uno de validación necesita que alguien corrija.
function enqueueRndc({ dispatchId, processId, processName, payload }) {
  if (!processId) return { ok: false, error: "PROCESS_REQUIRED" };
  const body = typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
  const key = crypto.createHash("sha256")
    .update(`${dispatchId ?? "s"}:${processId}:${body}`).digest("hex");
  const existing = db.prepare("SELECT id, status FROM ct_rndc_queue WHERE idempotency_key = ?").get(key);
  if (existing) return { ok: true, id: existing.id, duplicate: true, status: existing.status };

  const info = db.prepare(`INSERT INTO ct_rndc_queue
    (dispatch_id, process_id, process_name, payload, idempotency_key)
    VALUES (?,?,?,?,?)`).run(dispatchId ?? null, processId, processName ?? null, body, key);
  return { ok: true, id: info.lastInsertRowid, duplicate: false };
}

const TRANSIENT_ERRORS = ["TIMEOUT", "CONEXION", "SERVICIO_NO_DISPONIBLE", "HTTP_5XX"];

function markRndcResult({ queueId, success, radicationNo, errorCode, errorMessage }) {
  const q = db.prepare("SELECT * FROM ct_rndc_queue WHERE id = ?").get(queueId);
  if (!q) return { ok: false, error: "QUEUE_ITEM_NOT_FOUND" };

  if (success) {
    db.prepare(`UPDATE ct_rndc_queue SET status = 'ACEPTADO', radication_no = ?,
      attempts = attempts + 1, last_attempt_at = datetime('now') WHERE id = ?`)
      .run(radicationNo ?? null, queueId);
    return { ok: true, status: "ACEPTADO", radication_no: radicationNo };
  }

  const kind = TRANSIENT_ERRORS.includes(String(errorCode || "").toUpperCase())
    ? "TRANSITORIO" : "VALIDACION";
  const status = kind === "TRANSITORIO" ? "PENDIENTE" : "RECHAZADO";
  db.prepare(`UPDATE ct_rndc_queue SET status = ?, error_code = ?, error_message = ?,
    error_kind = ?, attempts = attempts + 1, last_attempt_at = datetime('now')
    WHERE id = ?`).run(status, errorCode ?? null, errorMessage ?? null, kind, queueId);

  return { ok: true, status, error_kind: kind,
    detail: kind === "TRANSITORIO"
      ? "Error de transporte: se reintenta."
      : "Error de validación: requiere corrección manual." };
}

function nextCode(prefix, table, column) {
  const year = new Date().getFullYear();
  const last = db.prepare(
    `SELECT ${column} AS code FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`)
    .get(`${prefix}-${year}-%`);
  const n = last ? Number(String(last.code).split("-").pop()) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(5, "0")}`;
}

module.exports = {
  ESTADOS_TERMINALES,
  TRANSITIONS, STATE_STAMP, ISSUE_TYPES, ALERT_TYPES, EVENT_SOURCES,
  ADVANCE_CONCEPTS, MAX_LOADING_HOURS, TRANSIENT_ERRORS,
  canTransition, transition, recordWeights, hoursBetween,
  protestDeadline, evaluateIssue, operationTimes, checkFreightFloor,
  advanceBalance, advancesByCarrier, enqueueRndc, markRndcResult,
  nextCode, round,
};
