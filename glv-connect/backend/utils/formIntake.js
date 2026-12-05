"use strict";
/**
 * Entrega de los formularios públicos (cotización y proveedor) a GOS por la ruta directa y reconciliación de PR 181.
 *
 * Causa raíz (PR 181): /cotizacion/request guardaba en una tabla quote_leads con otro esquema que la de GOS
 * (routes/quotes.js). El primero en crearla ganaba: en producción la tabla ya quedó con el esquema de PR 181, por lo
 * que /quotes/intake y la vista de leads fallaban ("no such column: lead_status") y los proveedores nunca llegaron
 * a supplier_applications. Aquí la ruta directa escribe en las MISMAS tablas y con el MISMO receptor idempotente que
 * el puente de Apps Script, y los registros ya guardados con el esquema de PR 181 se reconcilian sin duplicar
 * y sin reenviar correos.
 */
const crypto = require("crypto");
const quotes = require("../routes/quotes");
const suppliers = require("../routes/suppliers");

const { LEGACY_TABLE, quarantineLegacyQuoteLeads } = require("../db/legacyPr181");
// Las altas por la ruta directa usan la franja >= 100000; el respaldo Apps Script numera desde 000001 (hoja de cálculo),
// así que nunca chocan con los códigos que Apps Script emite en operación normal.
const DIRECT_SEQ_FLOOR = 100000;

const QUOTE_MAP = {
  quote:   { contact: ["gn_n"], product: ["agri_product", "poultry_product", "gn_division"], quantity: ["agri_volume", "poultry_volume", "gn_i"], destination: ["poultry_destination", "agri_city", "gn_pa"], summary: ["gn_d"] },
  sheep:   { contact: ["ov_nombre"], product: ["ov_r"], quantity: ["ov_a"], destination: ["ov_d"], summary: ["_summary"], fixed: "Ovinos (animales vivos)" },
  eggs:    { contact: ["eg_nombre"], product: ["eg_tipo"], quantity: ["eg_fcl"], destination: [], summary: ["_summary"], fixed: "Huevos", destFromSummary: /^Mercado:\s*(.+)$/m, unit: " FCL" },
  catalog: { contact: ["m_n"], product: ["_product"], quantity: [], destination: ["m_d"], summary: ["m_o"] },
  home:    { contact: ["nombre"], product: ["division"], quantity: [], destination: ["destino"], summary: ["mensaje"] },
};
const KEYS = {
  quote:    { name: ["gn_n"], company: ["gn_e"], email: ["gn_em"], phone: ["gn_t"], country: ["gn_pa"] },
  sheep:    { name: ["ov_nombre"], company: ["ov_empresa"], email: ["ov_email"], phone: ["ov_tel"], country: ["ov_pais"] },
  eggs:     { name: ["eg_nombre"], company: ["eg_empresa"], email: ["eg_email"], phone: ["eg_tel"], country: ["eg_pais"] },
  catalog:  { name: ["m_n"], company: ["m_e"], email: ["m_em"], phone: ["m_t"], country: ["m_d"] },
  home:     { name: ["nombre"], company: ["empresa"], email: ["email"], phone: ["telefono"], country: ["pais"] },
  supplier: { name: ["p_rep"], company: ["p_empresa"], email: ["p_email"], phone: ["p_tel"], country: ["p_pais"] },
  service:  { name: ["sv_rep"], company: ["sv_empresa"], email: ["sv_email"], phone: ["sv_tel"], country: ["sv_pais"] },
  other:    { name: ["ot_rep"], company: ["ot_empresa"], email: ["ot_email"], phone: ["ot_tel"], country: ["ot_pais"] },
};
const SUPPLIER_KINDS = ["supplier", "service", "other"];

function pick(f, keys, max = 300) {
  for (const k of keys) if (f[k] != null && String(f[k]).trim()) return String(f[k]).trim().slice(0, max);
  return "";
}
function uuidFrom(seed) {
  const h = crypto.createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
const isSupplier = (kind) => SUPPLIER_KINDS.includes(kind);

/** Cuerpo equivalente al que arma Code.gs para el puente (mismos campos y mismo receptor). Sin datos adicionales. */
function buildBody(kind, rawFields, code, retryId, source) {
  const f = {};
  for (const [k, v] of Object.entries(rawFields || {})) {
    if (k === "glv_website" || !/^[a-zA-Z0-9_-]{1,80}$/.test(k)) continue;
    f[k] = String(v == null ? "" : v).trim().slice(0, 8000);
  }
  const keys = KEYS[kind];
  const name = pick(f, keys.name, 200), company = pick(f, keys.company, 200);
  const email = pick(f, keys.email, 254).toLowerCase();
  const empresa = company || name;
  const phone = pick(f, keys.phone, 80), country = pick(f, keys.country, 100);
  if (isSupplier(kind)) return { glv_code: code, retry_id: retryId, kind, empresa, email, pais: country, form: f };
  const m = QUOTE_MAP[kind], utm = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) if (f[k]) utm[k] = f[k];
  let dest = pick(f, m.destination), prod = pick(f, m.product), qty = pick(f, m.quantity);
  if (!dest && m.destFromSummary) { const mm = String(f._summary || "").match(m.destFromSummary); if (mm) dest = mm[1].trim().slice(0, 300); }
  if (qty && m.unit) qty += m.unit;
  if (m.fixed) prod = prod ? `${m.fixed} — ${prod}` : m.fixed;
  return { glv_code: code, retry_id: retryId, kind, source: source || "", empresa, email, contacto: pick(f, m.contact), tel: phone, pais: country,
    destino: dest, producto: prod, cantidad: qty, resumen: pick(f, m.summary), utm, form: f };
}

function nextDirectCode(db, kind) {
  const [prefix, table] = isSupplier(kind) ? ["PRV", "supplier_applications"] : ["COT", "quote_leads"];
  const base = `GLV-${prefix}-${new Date().getFullYear()}-`;
  const last = db.prepare(`SELECT glv_code FROM ${table} WHERE glv_code LIKE ? ORDER BY glv_code DESC LIMIT 1`).get(base + "%");
  let seq = DIRECT_SEQ_FLOOR;
  if (last) { const n = parseInt(String(last.glv_code).split("-").pop(), 10); if (!isNaN(n)) seq = Math.max(seq, n + 1); }
  return base + String(seq).padStart(6, "0");
}

/**
 * Recibe un envío público por la ruta directa. Idempotente por retry_id: repetir el mismo envío devuelve el mismo código sin duplicar;
 * reutilizar el retry_id con otro contenido es un conflicto (409). Devuelve {status, body, created}.
 */
function receivePublic(db, formType, fields, retryId, ip, source) {
  const supplier = isSupplier(formType);
  const table = supplier ? "supplier_applications" : "quote_leads";
  const receive = supplier ? suppliers.receiveSupplier : quotes.receiveQuote;
  const prior = db.prepare(`SELECT glv_code FROM ${table} WHERE retry_id = ?`).get(retryId);
  const code = prior ? prior.glv_code : nextDirectCode(db, formType);
  const body = buildBody(formType, fields, code, retryId, source);
  const out = receive(body, ip);
  return { status: out.status, body: out.body, created: out.status === 201, code, supplier, empresa: body.empresa, email: body.email };
}

/**
 * Reconcilia, de forma idempotente, los originales guardados con el esquema de PR 181. Conserva el código original y la hora de recepción;
 * NO envía correos. Devuelve solo contadores y códigos (sin datos personales).
 */
function reconcileLegacy(db) {
  const res = { found: 0, created: 0, duplicate: 0, conflict: [], invalid: [], codes: [] };
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(LEGACY_TABLE)) return res;
  const rows = db.prepare(`SELECT * FROM ${LEGACY_TABLE} ORDER BY id`).all();
  res.found = rows.length;
  for (const r of rows) {
    let fields = {};
    try { fields = JSON.parse(r.campos_json || "{}") || {}; } catch (_) { /* campos ilegibles: se completa con las columnas */ }
    const kind = r.form_type;
    if (!KEYS[kind]) { res.invalid.push(r.glv_code); continue; }
    const k = KEYS[kind];
    const fill = (key, v) => { if (key && !fields[key] && v) fields[key] = v; };
    fill(k.company[0], r.empresa); fill(k.name[0], r.nombre); fill(k.email[0], r.email); fill(k.phone[0], r.telefono); fill(k.country[0], r.pais);
    const body = buildBody(kind, fields, r.glv_code, uuidFrom(`pr181-legacy:${r.glv_code}`), "PR181_LEGACY_RECONCILE");
    const out = (isSupplier(kind) ? suppliers.receiveSupplier : quotes.receiveQuote)(body, "pr181-reconcile", r.created_at);
    if (out.status === 201) { res.created++; res.codes.push(r.glv_code); }
    else if (out.status === 200) res.duplicate++;
    else if (out.status === 409) res.conflict.push(r.glv_code);
    else res.invalid.push(r.glv_code);
  }
  return res;
}

module.exports = { buildBody, receivePublic, quarantineLegacyQuoteLeads, reconcileLegacy, nextDirectCode, LEGACY_TABLE, DIRECT_SEQ_FLOOR };
