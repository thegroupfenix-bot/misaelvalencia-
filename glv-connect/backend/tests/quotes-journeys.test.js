/**
 * Validación del recorrido comercial completo: 300 recorridos aislados por variante (quote, sheep, eggs, catalog, home) = 1500.
 * Cada recorrido: campos REALES de cotizacion.html / index.html → Code.gs REAL (Google/MailApp simulados) → hoja Cotizaciones
 * → aviso interno → puente → Leads GOS REAL (POST /quotes/intake) → un único lead visible → asignación manual → aviso al agente.
 * Fallas inducidas por recorrido (i % 6): GOS 503, error de red, recibo perdido, cuota de correo, clave ausente, fallo del correo interno.
 * Solo datos ficticios (example.invalid). Ningún correo real: MailApp y el transporte SMTP son simulados.
 * Run: node --test tests/quotes-journeys.test.js
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "quotes-journeys-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const SECRET = crypto.randomBytes(24).toString("hex");
process.env.QUOTE_BRIDGE_SECRET = SECRET;

// El registro de peticiones del servidor generaría decenas de miles de líneas y satura el canal del ejecutor de pruebas.
const log = console.log.bind(console);
console.log = (...a) => { if (typeof a[0] === "string" && a[0].startsWith("→")) return; log(...a); };
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");
const mailer = require("../utils/email");

const PER_VARIANT = Number(process.env.JOURNEYS_PER_VARIANT || 300);
const ROOT = path.join(__dirname, "../../..");
const OWNER = "serviciosglvsas@gmail.com";
const MODES = ["limpio", "gos-503", "gos-red", "recibo-perdido", "cuota-correo", "clave-ausente", "correo-interno-falla"];

// Claves reales de los formularios: id/name de input|select|textarea en el HTML publicado.
function realKeys(file) {
  const html = fs.readFileSync(path.join(ROOT, file), "utf8"), keys = new Set();
  for (const m of html.matchAll(/<(?:input|select|textarea)\b[^>]*>/gi)) for (const a of m[0].matchAll(/\b(?:id|name)="([^"]+)"/g)) keys.add(a[1]);
  return keys;
}
const COT_KEYS = realKeys("cotizacion.html"), HOME_KEYS = realKeys("index.html");
const EXTRA = new Set(["_summary", "_product", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]);
const UTM = (i) => (i % 3 === 0 ? { utm_source: "prueba", utm_medium: "email", utm_campaign: `camp-${i}` } : {});

const VARIANTS = {
  quote: { keys: COT_KEYS, fields: (i) => {
    const t = i % 3;
    return { gn_n: `Persona Ficticia ${i}`, gn_ca: "Compras", gn_e: `Empresa Ficticia q${i} SA`, gn_pa: "Colombia", gn_em: `q${i}@example.invalid`, gn_t: "+570000000", gn_division: ["granos", "pollo", "otro"][t],
      ...(t === 0 ? { agri_service: "international", agri_product: "Urea ficticia", agri_volume: String(100 + i), agri_city: "Ciudad Ficticia", agri_port: "Cartagena" } : {}),
      ...(t === 1 ? { poultry_role: "buy", poultry_product: "Pierna pernil", poultry_volume: String(20 + i), poultry_destination: "Puerto Ficticio" } : {}),
      gn_d: `Solicitud ficticia ${i}`, gn_i: "CFR", gn_pm: "T/T", gn_agent: i % 2 ? "sin-preferencia" : "agente-x", ...UTM(i) };
  }, expect: (i, l) => { const t = i % 3; assert.ok(l.product, "producto"); if (t < 2) { assert.ok(l.quantity, "cantidad"); assert.ok(l.destination, "destino"); } else assert.equal(l.destination, "Colombia"); } },
  sheep: { keys: COT_KEYS, fields: (i) => ({ ov_a: String(25000 + i * 500), ov_p: "45", ov_d: `Jeddah ${i}`, ov_r: i % 2 ? "Dorper" : "", ov_nombre: `Persona Ficticia ${i}`, ov_empresa: `Empresa Ficticia s${i} SA`, ov_email: `s${i}@example.invalid`, ov_tel: "+570000001", ov_agent: "agente-x",
      _summary: `GLV - Cotizacion Ovinos Vivos\nAnimales: ${25000 + i * 500}\nDestino: Jeddah ${i}`, ...UTM(i) }),
    expect: (i, l) => { assert.equal(l.quantity, String(25000 + i * 500)); assert.equal(l.destination, `Jeddah ${i}`); assert.match(l.product, /^Ovinos/); } },
  eggs: { keys: COT_KEYS, fields: (i) => ({ eg_fcl: String(1 + (i % 20)), eg_tipo: "Tipo A", eg_pack: "Cubeta", eg_cert: "HACCP", eg_nombre: `Persona Ficticia ${i}`, eg_empresa: `Empresa Ficticia e${i} SA`, eg_email: `e${i}@example.invalid`, eg_tel: "+570000002", eg_agent: "agente-x",
      _summary: `GLV - Cotizacion Huevo Fresco Division III\nFCL: ${1 + (i % 20)} contenedores 40 HC\nMercado: Dubai / MENA ${i}\nPrecio/cubeta: USD 4.45`, ...UTM(i) }),
    expect: (i, l) => { assert.equal(l.quantity, `${1 + (i % 20)} FCL`); assert.equal(l.destination, `Dubai / MENA ${i}`); assert.match(l.product, /^Huevos/); } },
  catalog: { keys: COT_KEYS, fields: (i) => ({ m_n: `Persona Ficticia ${i}`, m_e: `Empresa Ficticia c${i} SA`, m_em: `c${i}@example.invalid`, m_t: "+570000003", m_d: `País Ficticio · ${i} FCL`, m_o: `Especificación ${i}`, _product: `Producto de catálogo ${i}`, ...UTM(i) }),
    expect: (i, l) => { assert.equal(l.product, `Producto de catálogo ${i}`); assert.equal(l.destination, `País Ficticio · ${i} FCL`); } },
  home: { keys: HOME_KEYS, fields: (i) => ({ nombre: `Persona Ficticia ${i}`, empresa: `Empresa Ficticia h${i} SA`, email: `h${i}@example.invalid`, telefono: "+570000004", division: "Granos", destino: "Middle East / الشرق الأوسط", mensaje: `Producto, cantidad ${i} t, Incoterm CFR`, ...UTM(i) }),
    expect: (i, l) => { assert.equal(l.product, "Granos"); assert.equal(l.destination, "Middle East / الشرق الأوسط"); } },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ipn = 0;
const ip = () => { ipn++; return `10.${(ipn >> 16) & 255}.${(ipn >> 8) & 255}.${ipn & 255}`; };
const post = (b, key = SECRET) => request(app).post("/quotes/intake").set("X-Forwarded-For", ip()).set("X-GLV-Bridge-Key", key).send(b);

// GOS-166 · Los cuatro van CON empresa, y la MISMA.
//
// Asignar un lead exige que quien asigna y el agente sean de la misma empresa
// —`tenant.puedeSobreUsuario`—, y dos usuarios con `organization_id` nulo no son
// la misma empresa: son dos mal configurados. Sin esto, los 300 recorridos de
// abajo quedan rojos por el arnés y no por el sistema.
const ORG_J = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const nuevo = (username, role, name, email) => db.prepare(
  `INSERT INTO users (username, password, role, name, email, active, organization_id)
   VALUES (?,'x',?,?,?,1,?)`).run(username, role, name, email, ORG_J).lastInsertRowid;

const dir = nuevo("dir_j", "COMMERCIAL_DIRECTOR", "Dir", "dir.j@example.invalid");
const comp = nuevo("comp_j", "COMPLIANCE", "Comp", "comp.j@example.invalid");
const agentA = nuevo("agt_j", "AGENTE", "Agente J", "agente.j@example.invalid");
const agentNoMail = nuevo("agt_nm", "AGENTE", "Sin Correo", "");
const cookie = (id, username, role) => `glv_token=${jwt.sign({ id, username, role }, process.env.JWT_SECRET)}`;
const DIR = cookie(dir, "dir_j", "COMMERCIAL_DIRECTOR"), COMP = cookie(comp, "comp_j", "COMPLIANCE");

const notices = new Map(), failOnce = new Set();
const original = mailer.sendQuoteAssignmentEmail;
mailer.sendQuoteAssignmentEmail = async (l, a) => {
  if (failOnce.has(l.glv_code)) { failOnce.delete(l.glv_code); throw new Error("smtp down"); }
  (notices.get(l.glv_code) || notices.set(l.glv_code, []).get(l.glv_code)).push(a.email);
};

const tally = {};
async function journey(backend, kind, i) {
  const V = VARIANTS[kind], mode = MODES[i % MODES.length], fields = V.fields(i);
  for (const k of Object.keys(fields)) assert.ok(V.keys.has(k) || EXTRA.has(k), `${kind}: el formulario real no tiene el campo ${k}`);
  const props = { GLV_GOS_BRIDGE: "ENABLED", GLV_GOS_LIVE_APPROVED: "YES", GLV_GOS_URL: "https://gos-test.example.invalid", GLV_GOS_ALLOWED_HOST: "gos-test.example.invalid",
    SEQ_COT_2026: String(100000 + tally.seq++ ) };
  if (mode !== "clave-ausente") props.GLV_GOS_BRIDGE_SECRET = SECRET;
  let call = 0; const reached = [];
  const b = backend({
    props, failMail: mode === "correo-interno-falla" ? ((m) => m.to === OWNER && !b_.failed && (b_.failed = true)) : undefined,
    fetchImpl: (u, o) => {
      call++;
      if (o.headers["X-GLV-Bridge-Key"] !== SECRET) throw new Error("clave incorrecta");
      const code = JSON.parse(o.payload).glv_code, ok = () => ({ getResponseCode: () => 201, getContentText: () => JSON.stringify({ ok: true, glv_code: code, id: 1 }) });
      if (mode === "gos-503" && call === 1) return { getResponseCode: () => 503, getContentText: () => "{}" };
      if (mode === "gos-red" && call === 1) throw new Error("ECONNRESET");
      reached.push(o.payload);
      if (mode === "recibo-perdido" && call === 1) return { getResponseCode: () => 500, getContentText: () => "{}" };
      return ok();
    },
  });
  const b_ = {};
  if (mode === "cuota-correo") b.ctx.MailApp.getRemainingDailyQuota = () => 0;
  const done = b.submit(b.request(kind, fields));
  const sheet = b.sheets.Cotizaciones, rows = () => sheet.rows.slice(1).filter((r) => r[0]);
  if (mode === "cuota-correo") {
    assert.equal(done.ok, false); assert.equal(done.error, "MAIL_QUOTA");
    assert.equal(b.mails.length, 0);
    b.ctx.MailApp.getRemainingDailyQuota = () => 100;
    assert.equal(b.ctx.retryPendingNotices_().completed, 1);
    assert.equal(b.ctx.retryPendingNotices_().processed, 0, "no reenvía avisos entregados");
  } else if (mode === "correo-interno-falla") {
    assert.equal(done.ok, false, "falla del correo interno reportada, no silenciada");
  } else assert.equal(done.ok, true, `${kind}/${mode}`);
  const code = rows()[0][0];
  assert.match(code, /^GLV-COT-\d{4}-\d{6}$/); assert.equal(rows().length, 1, "persistencia: una fila");
  assert.equal(rows()[0][1], kind);
  // aviso interno exactamente una vez, nunca duplicado
  const internal = b.mails.filter((m) => m.to === OWNER);
  if (mode === "correo-interno-falla") assert.equal(internal.length, 0); else assert.equal(internal.length, 1, "un solo aviso interno");
  assert.equal(b.mails.filter((m) => m.to === OWNER && m.subject.includes(code)).length, internal.length);
  // puente: recuperación según el modo
  if (mode === "clave-ausente") {
    assert.equal(b.fetches.length, 0, "sin credencial no se envía"); assert.equal(rows()[0][24], "CONFIG_MISSING");
    assert.equal(b.ctx.retryPendingGOS_().configMissing, true); assert.equal(b.fetches.length, 0);
    b.props.set("GLV_GOS_BRIDGE_SECRET", SECRET);
  }
  if (rows()[0][24] !== "SENT") assert.equal(b.ctx.retryPendingGOS_().processed, 1, `${mode}: reintento`);
  assert.equal(rows()[0][24], "SENT", `${kind}/${mode}: estado GOS`);
  assert.equal(b.ctx.retryPendingGOS_().processed, 0, "SENT no se reenvía");
  assert.ok(reached.length >= 1);
  // Entrega al receptor real: cada solicitud que llegó a GOS (incluido el recibo perdido) + repetición concurrente
  const payload = JSON.parse(reached[0]);
  assert.equal(payload.retry_id, rows()[0][9]); assert.equal(payload.glv_code, code);
  const rs = await Promise.all([...reached.map((p) => post(JSON.parse(p))), post(payload)]);
  assert.equal(rs.filter((r) => r.status === 201).length, 1, `${kind}/${mode}: una sola creación`);
  for (const r of rs) assert.ok([200, 201].includes(r.status), r.text);
  assert.equal((await post({ ...payload, empresa: "Otro" })).status, 409);
  assert.equal((await post(payload, "x".repeat(40))).status, 401);
  // Un único lead visible en GOS (lista filtrada, consulta autorizada)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = ?").get(code).n, 1);
  const list = await request(app).get(`/quotes/leads?q=${code}`).set("Cookie", COMP).set("X-Forwarded-For", ip());
  assert.equal(list.status, 200); assert.equal(list.body.length, 1); assert.equal(list.body[0].lead_status, "UNASSIGNED"); assert.equal(list.body[0].assigned_agent, null);
  assert.equal(list.body[0].email, undefined, "el listado no expone correo");
  const id = list.body[0].id;
  assert.equal((await request(app).get(`/quotes/leads/${id}`).set("Cookie", COMP).set("X-Forwarded-For", ip())).status, 403, "COMPLIANCE no ve contacto");
  const det = await request(app).get(`/quotes/leads/${id}`).set("Cookie", DIR).set("X-Forwarded-For", ip());
  assert.equal(det.status, 200); assert.equal(det.body.kind, kind); assert.ok(det.body.company.startsWith("Empresa Ficticia")); assert.ok(det.body.email.endsWith("@example.invalid"));
  assert.ok(det.body.contact_name.startsWith("Persona Ficticia"), "contacto"); assert.ok(det.body.source.endsWith(kind === "home" ? "glvservicesexp.com/" : "/cotizacion"), det.body.source);
  V.expect(i, det.body);
  assert.equal(det.body.utm ? Object.keys(JSON.parse(det.body.utm)).length : 0, Object.keys(UTM(i)).length, "UTM");
  assert.equal(notices.has(code), false, "sin agente no se avisa a nadie");
  // Asignación manual
  assert.equal((await request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", COMP).set("X-Forwarded-For", ip()).send({ agent_id: agentA })).status, 403);
  assert.equal((await request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", DIR).set("X-Forwarded-For", ip()).send({ agent_id: agentNoMail })).status, 400);
  const smtpFail = i % 7 === 0; if (smtpFail) failOnce.add(code);
  const calls = [request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", DIR).set("X-Forwarded-For", ip()).send({ agent_id: agentA })];
  if (i % 4 === 0) calls.push(request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", DIR).set("X-Forwarded-For", ip()).send({ agent_id: agentA }), request(app).post(`/quotes/leads/${id}/notify-agent`).set("Cookie", DIR).set("X-Forwarded-For", ip()));
  for (const r of await Promise.all(calls)) assert.ok([200].includes(r.status), r.text);
  let st = db.prepare("SELECT agent_notify_state s, lead_status l, assigned_agent a FROM quote_leads WHERE id = ?").get(id);
  if (st.s !== "ACCEPTED") { assert.ok(["FAILED", "PENDING"].includes(st.s), st.s); const r = await request(app).post(`/quotes/leads/${id}/notify-agent`).set("Cookie", DIR).set("X-Forwarded-For", ip()); assert.equal(r.status, 200); }
  st = db.prepare("SELECT agent_notify_state s, lead_status l, assigned_agent a FROM quote_leads WHERE id = ?").get(id);
  assert.deepEqual([st.s, st.l, st.a], ["ACCEPTED", "ASSIGNED", agentA]);
  assert.deepEqual(notices.get(code), ["agente.j@example.invalid"], "un único aviso al agente");
  await request(app).post(`/quotes/leads/${id}/notify-agent`).set("Cookie", DIR).set("X-Forwarded-For", ip());
  assert.equal(notices.get(code).length, 1, "reintento posterior no duplica");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = ?").get(code).n, 1);
  return mode;
}

tally.seq = 0;
for (const kind of Object.keys(VARIANTS)) {
  test(`${PER_VARIANT} recorridos aislados: ${kind}`, { timeout: 900000 }, async () => {
    const { backend } = await import(pathToFileURL(path.join(ROOT, "tests/helpers/glv-forms-backend.mjs")).href);
    const byMode = Object.fromEntries(MODES.map((m) => [m, 0]));
    for (let i = 0; i < PER_VARIANT; i++) byMode[await journey(backend, kind, i)]++;
    tally[kind] = { recorridos: PER_VARIANT, ...byMode };
    assert.equal(db.prepare("SELECT COUNT(*) n FROM quote_leads WHERE kind = ?").get(kind).n, PER_VARIANT, "leads únicos por variante");
  });
}
test("total", () => {
  const total = db.prepare("SELECT COUNT(*) n FROM quote_leads").get().n;
  console.log("CONTEOS_REALES", JSON.stringify({ total, ...Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, tally[k]])), avisosAgente: [...notices.values()].flat().length }));
  assert.equal(total, PER_VARIANT * 5);
  assert.equal([...notices.values()].flat().length, total, "un aviso a agente por lead");
  mailer.sendQuoteAssignmentEmail = original; void sleep;
});
