/**
 * Leads de cotización en GOS (POST /quotes/intake, asignación manual y aviso al agente) — SQLite :memory:, datos ficticios.
 * Run: node --test tests/quotes-intake.test.js
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "quotes-intake-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const SECRET = crypto.randomBytes(24).toString("hex");

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");
const mailer = require("../utils/email");

let n = 0;
const ip = () => `203.0.${(++n) >> 8 & 255}.${n & 255}`;
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const code = (i) => `GLV-COT-2026-${String(800000 + i).padStart(6, "0")}`;
const body = (i, extra = {}) => ({
  glv_code: code(i), retry_id: crypto.randomUUID(), kind: ["quote", "sheep", "eggs", "catalog", "home"][i % 5], source: "https://glvservicesexp.com/cotizacion",
  empresa: `Empresa Ficticia ${i} SA`, email: `cot${i}@example.invalid`, contacto: "Persona Ficticia", tel: "0000000", pais: "Colombia",
  destino: "Puerto Ficticio", producto: "Producto ficticio", cantidad: "10 t", resumen: "Prueba", utm: { utm_source: "prueba" }, form: { k: "v" }, ...extra,
});
const post = (b, key) => { const r = request(app).post("/quotes/intake").set("X-Forwarded-For", ip()); if (key !== undefined) r.set("X-GLV-Bridge-Key", key); return r.send(b); };
const lead = (i) => db.prepare("SELECT * FROM quote_leads WHERE glv_code = ?").get(code(i));
function user(role, username, email = `${username}@example.invalid`) {
  // GOS-166 · CON empresa: `puedeSobreUsuario` exige que quien asigna y el
  // agente asignado sean de la misma, y dos nulos no son la misma empresa sino
  // dos usuarios mal configurados. Sin esto, la asignación manual de un lead
  // queda roja por el arnés y no por el sistema.
  const org = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  const id = db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES (?, 'x', ?, ?, ?, 1, ?)").run(username, role, `${username} ficticio`, email, org).lastInsertRowid;
  return { id, cookie: `glv_token=${jwt.sign({ id, username, role }, process.env.JWT_SECRET)}` };
}

test("fail-closed: sin secreto, secreto corto, sin encabezado o inválido → 401 y cero escrituras", async () => {
  delete process.env.QUOTE_BRIDGE_SECRET;
  assert.equal((await post(body(1), SECRET)).status, 401);
  process.env.QUOTE_BRIDGE_SECRET = "corto";
  assert.equal((await post(body(1), "corto")).status, 401);
  process.env.QUOTE_BRIDGE_SECRET = SECRET;
  for (const k of [undefined, "", "x", SECRET + "x", SECRET.toUpperCase()]) assert.equal((await post(body(1), k)).status, 401);
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads"), 0);
  // las claves de otros puentes no abren esta ruta
  process.env.KYC_BRIDGE_SECRET = crypto.randomBytes(24).toString("hex");
  assert.equal((await post(body(1), process.env.KYC_BRIDGE_SECRET)).status, 401);
});

test("alta de cada variante: 201, UNASSIGNED, sin agente, con contacto/producto/cantidad/destino/origen/UTM; una tarea y un evento", async () => {
  process.env.QUOTE_BRIDGE_SECRET = SECRET;
  for (let i = 10; i < 15; i++) {
    const b = body(i), r = await post(b, SECRET);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.lead_status, "UNASSIGNED");
    const l = lead(i);
    assert.equal(l.assigned_agent, null);
    assert.equal(l.agent_notify_state, "NONE");
    assert.deepEqual([l.contact_name, l.email, l.phone, l.destination, l.product, l.quantity, l.source], ["Persona Ficticia", `cot${i}@example.invalid`, "0000000", "Puerto Ficticio", "Producto ficticio", "10 t", b.source]);
    assert.deepEqual(JSON.parse(l.utm), { utm_source: "prueba" });
    assert.ok(!l.data.includes("Persona Ficticia"), "cuerpo completo cifrado en reposo");
    assert.equal(count("SELECT COUNT(*) n FROM tasks WHERE title = ?", `QUOTE LEAD — ASIGNAR AGENTE — ${code(i)}`), 1);
    assert.equal(count("SELECT COUNT(*) n FROM audit_log WHERE action='QUOTE_LEAD_RECEIVED' AND doc_id = ?", code(i)), 1);
  }
});

test("validación: GLV/retry/kind/correo/form inválidos → 400 sin escrituras", async () => {
  const before = count("SELECT COUNT(*) n FROM quote_leads");
  for (const bad of [{ glv_code: "GLV-PRV-2026-000001" }, { retry_id: "x" }, { kind: "client" }, { email: "no" }, { empresa: " " }, { form: null }, { form: [] }]) {
    assert.equal((await post(body(20, bad), SECRET)).status, 400, JSON.stringify(bad));
  }
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads"), before);
});

test("idempotencia: reintento idéntico (incluso con otro orden de claves) → 200 duplicate sin duplicar lead/tarea/evento; contenido distinto → 409", async () => {
  const b = body(30), first = await post(b, SECRET);
  assert.equal(first.status, 201);
  const reordered = Object.fromEntries(Object.entries(b).reverse());
  for (const payload of [b, reordered, b]) {
    const r = await post(payload, SECRET);
    assert.equal(r.status, 200); assert.equal(r.body.duplicate, true); assert.equal(r.body.id, first.body.id);
  }
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = ?", code(30)), 1);
  assert.equal(count("SELECT COUNT(*) n FROM tasks WHERE title LIKE ?", `%${code(30)}`), 1);
  assert.equal(count("SELECT COUNT(*) n FROM audit_log WHERE action='QUOTE_LEAD_RECEIVED' AND doc_id = ?", code(30)), 1);
  assert.equal(lead(30).receipts, 4);
  assert.equal((await post({ ...b, cantidad: "99 t" }, SECRET)).status, 409);
  assert.equal((await post({ ...b, retry_id: crypto.randomUUID() }, SECRET)).status, 409);
});

test("concurrencia: 25 envíos simultáneos del mismo GLV crean un único lead", async () => {
  const b = body(40);
  const rs = await Promise.all(Array.from({ length: 25 }, () => post(b, SECRET)));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  assert.equal(rs.filter((r) => r.status === 200).length, 24);
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = ?", code(40)), 1);
  assert.equal(count("SELECT COUNT(*) n FROM tasks WHERE title LIKE ?", `%${code(40)}`), 1);
});

test("listado y detalle: permisos por nivel; el listado no expone datos personales", async () => {
  const compliance = user("COMPLIANCE", "cmp_q"), agente = user("AGENTE", "agt_q"), director = user("COMMERCIAL_DIRECTOR", "dir_q");
  assert.equal((await request(app).get("/quotes/leads")).status, 401);
  assert.equal((await request(app).get("/quotes/leads").set("Cookie", agente.cookie)).status, 403);
  const list = await request(app).get("/quotes/leads").set("Cookie", compliance.cookie);
  assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.body).includes("example.invalid") && !JSON.stringify(list.body).includes("Persona Ficticia"));
  assert.equal((await request(app).get(`/quotes/leads/${lead(10).id}`).set("Cookie", compliance.cookie)).status, 403);
  const det = await request(app).get(`/quotes/leads/${lead(10).id}`).set("Cookie", director.cookie);
  assert.equal(det.status, 200); assert.equal(det.body.email, "cot10@example.invalid"); assert.equal(det.body.data, undefined);
});

function stubMail(impl) {
  const original = mailer.sendQuoteAssignmentEmail, sent = [];
  mailer.sendQuoteAssignmentEmail = async (l, a) => { sent.push({ code: l.glv_code, to: a.email, lead: l }); if (impl) await impl(l, a, sent); };
  return { sent, restore: () => { mailer.sendQuoteAssignmentEmail = original; } };
}

test("asignación manual: solo nivel 70+, agente activo con correo; notifica una vez con los datos; reasignar notifica al nuevo", async () => {
  const director = user("COMMERCIAL_DIRECTOR", "dir_a"), agente = user("AGENTE", "agt_a", "agente.a@example.invalid"), agente2 = user("COMMERCIAL_AGENT", "agt_b", "agente.b@example.invalid");
  const sinCorreo = user("AGENTE", "agt_nomail", ""), otro = user("LOGISTICS", "log_a"), compliance = user("COMPLIANCE", "cmp_a");
  const m = stubMail();
  try {
    const id = lead(11).id, patch = (cookie, agent_id) => request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", cookie).send({ agent_id });
    assert.equal(lead(11).assigned_agent, null, "nace sin agente");
    assert.equal((await patch(compliance.cookie, agente.id)).status, 403);
    assert.equal((await patch(director.cookie, otro.id)).status, 400, "no es agente");
    assert.equal((await patch(director.cookie, sinCorreo.id)).status, 400, "sin correo corporativo");
    assert.equal((await patch(director.cookie, "x")).status, 400);
    assert.equal(m.sent.length, 0); assert.equal(lead(11).assigned_agent, null);
    const r = await patch(director.cookie, agente.id);
    assert.equal(r.status, 200); assert.equal(r.body.agent_notify_state, "ACCEPTED"); assert.equal(r.body.lead_status, "ASSIGNED");
    assert.equal(m.sent.length, 1); assert.equal(m.sent[0].to, "agente.a@example.invalid"); assert.equal(m.sent[0].lead.destination, "Puerto Ficticio");
    assert.equal((await patch(director.cookie, agente.id)).status, 200);
    assert.equal(m.sent.length, 1, "misma asignación: sin reenvío");
    assert.equal((await request(app).post(`/quotes/leads/${id}/notify-agent`).set("Cookie", director.cookie)).body.notice_sent_now, false);
    assert.equal(m.sent.length, 1, "ACCEPTED no se reenvía");
    const r2 = await patch(director.cookie, agente2.id);
    assert.equal(r2.body.agent_notify_state, "ACCEPTED"); assert.equal(m.sent.length, 2); assert.equal(m.sent[1].to, "agente.b@example.invalid");
    assert.equal(count("SELECT COUNT(*) n FROM audit_log WHERE action='QUOTE_AGENT_NOTICE_ACCEPTED' AND doc_id = ?", code(11)), 2);
  } finally { m.restore(); }
});

test("fallo de correo: queda FAILED con la asignación intacta; reintento envía una vez; reintentos concurrentes no duplican", async () => {
  const director = user("COMMERCIAL_DIRECTOR", "dir_f"), agente = user("AGENTE", "agt_f", "agente.f@example.invalid");
  let fail = true;
  const m = stubMail(async () => { await new Promise((r) => setTimeout(r, 20)); if (fail) throw new Error("SMTP_NOT_CONFIGURED"); });
  try {
    const id = lead(12).id;
    const r = await request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", director.cookie).send({ agent_id: agente.id });
    assert.equal(r.status, 200); assert.equal(r.body.agent_notify_state, "FAILED"); assert.equal(r.body.agent_notify_error, "SMTP_NOT_CONFIGURED");
    assert.equal(lead(12).assigned_agent, agente.id, "la asignación no se pierde");
    fail = false;
    const rs = await Promise.all(Array.from({ length: 6 }, () => request(app).post(`/quotes/leads/${id}/notify-agent`).set("Cookie", director.cookie)));
    assert.ok(rs.every((x) => x.status === 200));
    assert.equal(m.sent.length, 2, "1 intento fallido + exactamente 1 envío exitoso");
    assert.equal(lead(12).agent_notify_state, "ACCEPTED"); assert.equal(lead(12).agent_notify_error, null);
    assert.equal((await request(app).post("/quotes/leads/999999/notify-agent").set("Cookie", director.cookie)).status, 404);
  } finally { m.restore(); }
});

test("sin SMTP configurado el aviso falla de forma explícita (nunca se finge envío)", async () => {
  const director = user("COMMERCIAL_DIRECTOR", "dir_s"), agente = user("AGENTE", "agt_s", "agente.s@example.invalid");
  delete process.env.SMTP_USER; delete process.env.SMTP_PASS;
  const r = await request(app).patch(`/quotes/leads/${lead(13).id}/assign`).set("Cookie", director.cookie).send({ agent_id: agente.id });
  assert.equal(r.body.agent_notify_state, "FAILED"); assert.equal(r.body.agent_notify_error, "SMTP_NOT_CONFIGURED");
});
