"use strict";
// Liquidación de tarifas portuarias.
//
// Dos reglas gobiernan el almacenaje escalonado:
//
//   Los días libres no se cobran, pero sí cuentan para ubicar la década. Con
//   15 días libres, el día 16 cae en la primera década, no reinicia el conteo.
//
//   Una década iniciada se cobra completa. Quien saca el producto el día 27
//   paga la segunda década entera, no siete décimas partes.
//
// Toda liquidación guarda copia de la tarifa usada. Renegociar una tarifa no
// debe cambiar lo ya facturado.

const db = require("../db/database");

const RATE_TYPES  = ["POR_TONELADA", "POR_EVENTO", "ESCALONADO", "PCT_CIF", "POR_DIA", "FIJO"];
const BASIS_TYPES = ["PESO_DESCARGADO", "VALOR_CIF", "SALDO_MAYOR", "EVENTO"];
const PRORATE     = ["PERIODO_COMPLETO", "PRORRATEADO"];

const round = (n, d = 2) => Number(Number(n).toFixed(d));

function daysBetween(from, to) {
  if (!from || !to) return null;
  const a = new Date(`${String(from).slice(0, 10)}T00:00:00Z`);
  const b = new Date(`${String(to).slice(0, 10)}T00:00:00Z`);
  if (isNaN(a) || isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

// Reparte los días de almacenaje en los escalones que correspondan.
// Devuelve una línea por escalón tocado, con la regla de período completo.
function splitBrackets({ storageDays, freeDays = 0, periodDays = 10, brackets, prorate = "PERIODO_COMPLETO" }) {
  const total = Number(storageDays);
  if (!Number.isFinite(total) || total <= 0) return [];
  const free = Number(freeDays) || 0;
  const billable = total - free;
  if (billable <= 0) return [];

  const sorted = [...brackets].sort((a, b) => a.sequence - b.sequence);
  const out = [];

  for (const b of sorted) {
    const from = b.period_from_day;
    const to   = b.period_to_day;          // nulo = escalón abierto al final
    if (total < from) break;               // no se alcanzó este escalón

    const lastDay = to == null ? total : Math.min(total, to);
    const daysInBracket = lastDay - from + 1;
    if (daysInBracket <= 0) continue;

    // Con período completo, tocar un día del escalón lo cobra entero.
    const periods = prorate === "PRORRATEADO"
      ? round(daysInBracket / periodDays, 4)
      : 1;

    out.push({
      sequence: b.sequence,
      label: b.label || `Escalón ${b.sequence}`,
      from_day: from,
      to_day: to,
      days_used: daysInBracket,
      periods,
      rate_value: b.rate_value,
      rate_type: b.rate_type,
      complete: to != null && total >= to,
    });

    if (to != null && total <= to) break;
  }
  return out;
}

// Liquida un concepto escalonado sobre el valor en aduana.
function settleStorage({ storageDays, freeDays, periodDays, brackets, cifValue, prorate }) {
  const value = Number(cifValue);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, error: "CIF_VALUE_REQUIRED",
             detail: "El almacenaje por décadas se calcula sobre el valor en aduana." };
  }
  const slices = splitBrackets({ storageDays, freeDays, periodDays, brackets, prorate });
  const lines = slices.map(s => {
    const amount = s.rate_type === "PCT_CIF"
      ? round(value * s.rate_value / 100 * s.periods)
      : round(s.rate_value * s.periods);
    return { ...s, base_value: value, amount };
  });
  return {
    ok: true,
    storage_days: Number(storageDays),
    free_days: Number(freeDays) || 0,
    billable_days: Math.max(0, Number(storageDays) - (Number(freeDays) || 0)),
    lines,
    total: round(lines.reduce((s, l) => s + l.amount, 0)),
  };
}

// Liquida una operación completa contra una tarifa.
function settle({ tariffId, quantityT, cifValue, entryDate, exitDate, events = {}, services = null }) {
  const tariff = db.prepare("SELECT * FROM tariffs WHERE id = ?").get(tariffId);
  if (!tariff) return { ok: false, error: "TARIFF_NOT_FOUND" };
  if (tariff.status !== "VIGENTE") {
    return { ok: false, error: "TARIFF_NOT_CURRENT", status: tariff.status };
  }

  const qty = Number(quantityT);
  if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: "QUANTITY_REQUIRED" };

  // Una tarifa vencida no debe usarse para una operación posterior a su vigencia.
  const refDate = (exitDate || entryDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  if (tariff.valid_until && refDate > tariff.valid_until) {
    return { ok: false, error: "TARIFF_EXPIRED",
             valid_until: tariff.valid_until, operation_date: refDate };
  }

  const items = db.prepare(
    "SELECT * FROM tariff_items WHERE tariff_id = ? ORDER BY sort_order, id").all(tariffId);
  const wanted = services ? new Set(services) : null;

  const storageDays = daysBetween(entryDate, exitDate);
  const lines = [];
  let seq = 0;

  for (const it of items) {
    if (wanted && !wanted.has(it.service_code)) continue;

    if (it.rate_type === "POR_TONELADA") {
      const amount = round(it.rate_value * qty);
      const final = it.min_charge && amount < it.min_charge ? round(it.min_charge) : amount;
      lines.push({ sequence: ++seq, service_code: it.service_code, concept: it.name,
        detail: `${qty} t × ${it.rate_value}`, quantity: qty, uom: it.uom,
        rate_value: it.rate_value, rate_type: it.rate_type, amount: final,
        currency: it.currency || tariff.currency });
      continue;
    }

    if (it.rate_type === "POR_EVENTO") {
      const count = Number(events[it.service_code]) || 0;
      if (count <= 0) continue;
      lines.push({ sequence: ++seq, service_code: it.service_code, concept: it.name,
        detail: `${count} evento(s) × ${it.rate_value}`, quantity: count, uom: it.uom,
        rate_value: it.rate_value, rate_type: it.rate_type,
        amount: round(it.rate_value * count), currency: it.currency || tariff.currency });
      continue;
    }

    if (it.rate_type === "ESCALONADO") {
      if (storageDays == null) continue;
      const brackets = db.prepare(
        "SELECT * FROM tariff_brackets WHERE item_id = ? ORDER BY sequence").all(it.id);
      if (!brackets.length) continue;
      const r = settleStorage({ storageDays, freeDays: it.free_days,
        periodDays: it.period_days || 10, brackets, cifValue, prorate: it.prorate });
      if (!r.ok) return r;
      for (const l of r.lines) {
        lines.push({ sequence: ++seq, service_code: it.service_code,
          concept: `${it.name} — ${l.label}`,
          detail: `días ${l.from_day} a ${l.to_day ?? storageDays} · ${l.rate_value} % del valor en aduana`,
          quantity: l.days_used, uom: "DIA", rate_value: l.rate_value,
          rate_type: l.rate_type, amount: l.amount, currency: it.currency || tariff.currency });
      }
    }
  }

  return {
    ok: true,
    tariff: { id: tariff.id, code: tariff.code, name: tariff.name,
              provider: tariff.provider, currency: tariff.currency },
    quantity_t: qty,
    cif_value: cifValue ?? null,
    storage_days: storageDays,
    lines,
    total: round(lines.reduce((s, l) => s + l.amount, 0)),
    currency: tariff.currency,
  };
}

// Copia de la tarifa en el momento de liquidar, para el histórico.
function snapshot(tariffId) {
  const t = db.prepare("SELECT * FROM tariffs WHERE id = ?").get(tariffId);
  if (!t) return null;
  const items = db.prepare("SELECT * FROM tariff_items WHERE tariff_id = ?").all(tariffId);
  return JSON.stringify({
    taken_at: new Date().toISOString(),
    tariff: { code: t.code, name: t.name, provider: t.provider,
              currency: t.currency, valid_from: t.valid_from, valid_until: t.valid_until },
    items: items.map(i => ({
      service_code: i.service_code, name: i.name, rate_type: i.rate_type,
      rate_value: i.rate_value, free_days: i.free_days, period_days: i.period_days,
      brackets: db.prepare("SELECT sequence, label, period_from_day, period_to_day, rate_value, rate_type FROM tariff_brackets WHERE item_id = ? ORDER BY sequence").all(i.id),
    })),
  });
}

function nextCode(prefix, table, column) {
  const year = new Date().getFullYear();
  const last = db.prepare(
    `SELECT ${column} AS code FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`)
    .get(`${prefix}-${year}-%`);
  const n = last ? Number(String(last.code).split("-").pop()) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(4, "0")}`;
}

module.exports = {
  RATE_TYPES, BASIS_TYPES, PRORATE,
  daysBetween, splitBrackets, settleStorage, settle, snapshot, nextCode, round,
};
