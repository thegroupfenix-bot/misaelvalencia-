/**
 * Entrega a GOS de los tres formularios públicos por la ruta directa (PR 181) + reconciliación de originales guardados con el esquema
 * antiguo. SQLite :memory:, datos ficticios. Run: node --test tests/form-delivery-pr181.test.js
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "form-delivery-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
process.env.SMTP_USER = ""; process.env.SMTP_PASS = "";

const jwt = require("jsonwebtoken");
const request = require("supertest");
const db = require("../db/database");

// Estado previo de producción: tabla quote_leads con el esquema de PR 181, con filas de origen (códigos reales de referencia).
db.exec(`CREATE TABLE quote_leads (id INTEGER PRIMARY KEY AUTOINCREMENT, glv_code TEXT NOT NULL UNIQUE, form_type TEXT NOT NULL, nombre TEXT, empresa TEXT,
  email TEXT NOT NULL, telefono TEXT, pais TEXT, division TEXT, agente TEXT, campos_json TEXT NOT NULL DEFAULT '{}', estado TEXT NOT NULL DEFAULT 'NUEVO',
  ip TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`);
db.prepare("INSERT INTO quote_leads (glv_code, form_type, nombre, empresa, email, telefono, pais, campos_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
  .run("GLV-COT-2026-000006", "quote", "Persona Ficticia", "Empresa Ficticia Legacy SA", "legacy-cot@example.invalid", "0000000", "Colombia",
    JSON.stringify({ gn_n: "Persona Ficticia", gn_e: "Empresa Ficticia Legacy SA", gn_em: "legacy-cot@example.invalid", gn_pa: "Colombia", gn_d: "Prueba legacy", gn_division: "pollo" }), "2026-12-05 03:00:00");
db.prepare("INSERT INTO quote_leads (glv_code, form_type, nombre, empresa, email, telefono, pais, campos_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
  .run("GLV-PRV-2026-000002", "supplier", "Rep Ficticio", "Proveedor Ficticio Legacy SA", "legacy-prv@example.invalid", "0000000", "Brasil",
    JSON.stringify({ p_rep: "Rep Ficticio", p_empresa: "Proveedor Ficticio Legacy SA", p_email: "legacy-prv@example.invalid", p_pais: "Brasil" }), "2026-12-05 03:05:00");

// Arranque real: el esquema antiguo ya existía cuando se carga el servidor. Sin la corrección, esto lanzaba "no such column: lead_status".
const quarantined = require("../db/legacyPr181").quarantineLegacyQuoteLeads(db);
const app = require("../server");
const { reconcileLegacy } = require("../utils/formIntake");
const mailer = require("../utils/email");

let n = 0;
const ip = () => `198.51.${(++n) >> 8 & 255}.${n & 255}`;
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const pub = (form_type, fields, retry_id) => request(app).post("/cotizacion/request").set("X-Forwarded-For", ip()).send({ form_type, fields, retry_id });
function user(role, username) {
  const id = db.prepare("INSERT INTO users (username, password, role, name, email, active) VALUES (?, 'x', ?, ?, ?, 1)").run(username, role, `${username} ficticio`, `${username}@example.invalid`).lastInsertRowid;
  return { id, cookie: `glv_token=${jwt.sign({ id, username, role }, process.env.JWT_SECRET)}` };
}

test("arranque: el esquema antiguo se aparta y quote_leads tiene el esquema de GOS", () => {
  assert.equal(quarantined, true);
  const cols = db.prepare("PRAGMA table_info(quote_leads)").all().map((c) => c.name);
  for (const c of ["retry_id", "lead_status", "assigned_agent", "agent_notify_state"]) assert.ok(cols.includes(c), c);
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads_pr181_legacy"), 2, "los originales se conservan");
});

test("reconciliación: originales con su código y hora; idempotente; sin duplicados ni correos", async () => {
  const sent = []; const orig = mailer.sendQuoteNotification; mailer.sendQuoteNotification = async (...a) => { sent.push(a); };
  try {
    // Al cargar el servidor la reconciliación ya se ejecutó (log "[PR181 reconcile] creados=2"); repetirla no cambia nada.
    assert.equal(count("SELECT COUNT(*) n FROM quote_leads"), 1); assert.equal(count("SELECT COUNT(*) n FROM supplier_applications"), 1);
    const r1 = reconcileLegacy(db);
    assert.deepEqual([r1.found, r1.created, r1.duplicate, r1.conflict.length, r1.invalid.length], [2, 0, 2, 0, 0]);
    const r2 = reconcileLegacy(db), r3 = reconcileLegacy(db);
    assert.deepEqual([r2.created, r2.duplicate, r3.created, r3.duplicate], [0, 2, 0, 2]);
    assert.equal(count("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = 'GLV-COT-2026-000006'"), 1);
    assert.equal(count("SELECT COUNT(*) n FROM supplier_applications WHERE glv_code = 'GLV-PRV-2026-000002'"), 1);
    assert.equal(db.prepare("SELECT received_at r FROM quote_leads WHERE glv_code = 'GLV-COT-2026-000006'").get().r, "2026-12-05 03:00:00");
    assert.equal(db.prepare("SELECT lead_status s FROM quote_leads WHERE glv_code = 'GLV-COT-2026-000006'").get().s, "UNASSIGNED");
    assert.equal(count("SELECT COUNT(*) n FROM tasks WHERE title LIKE '%GLV-COT-2026-000006'"), 1);
    assert.equal(sent.length, 0, "la reconciliación no envía correos");
  } finally { mailer.sendQuoteNotification = orig; }
});

test("cotización por la ruta directa: un lead único, visible en /quotes/leads, reintento sin duplicar", async () => {
  const fields = { gn_n: "Persona Ficticia", gn_e: "Empresa Cotiza SA", gn_em: "cot@example.invalid", gn_t: "0000000", gn_pa: "Colombia", gn_d: "Mensaje ficticio", gn_division: "granos" };
  const rid = crypto.randomUUID();
  const r1 = await pub("quote", fields, rid);
  assert.equal(r1.status, 200, r1.text); assert.match(r1.body.code, /^GLV-COT-\d{4}-1\d{5}$/); assert.equal(r1.body.mailStatus, "NOT_CONFIGURED");
  const r2 = await pub("quote", fields, rid);
  assert.equal(r2.body.code, r1.body.code); assert.equal(r2.body.duplicate, true);
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = ?", r1.body.code), 1);
  assert.equal((await pub("quote", { ...fields, gn_d: "otro" }, rid)).status, 409, "mismo retry_id con otro contenido");
  const compliance = user("COMPLIANCE", "comp1");
  const list = await request(app).get("/quotes/leads").set("Cookie", compliance.cookie);
  assert.equal(list.status, 200);
  assert.ok(list.body.some((l) => l.glv_code === r1.body.code && l.lead_status === "UNASSIGNED"));
  assert.ok(list.body.some((l) => l.glv_code === "GLV-COT-2026-000006"), "el original de PR 181 es visible");
  assert.equal((await request(app).get("/cotizacion/leads").set("Cookie", compliance.cookie)).body.leads, undefined, "no existe otra vista paralela");
});

test("asignación manual → aviso al agente (una vez); correo de entrega simulado", async () => {
  const director = user("COMMERCIAL_DIRECTOR", "dir1"), agente = user("COMMERCIAL_AGENT", "agt1");
  const r = await pub("sheep", { ov_nombre: "Persona", ov_empresa: "Ovinos SA", ov_email: "ov@example.invalid", ov_tel: "1", ov_pais: "Colombia", ov_r: "Raza", ov_a: "100", ov_d: "Puerto", _summary: "x" });
  const id = db.prepare("SELECT id FROM quote_leads WHERE glv_code = ?").get(r.body.code).id;
  const sent = []; const orig = mailer.sendQuoteAssignmentEmail; mailer.sendQuoteAssignmentEmail = async (l, a) => { sent.push([l.glv_code, a.email]); };
  try {
    const a = await request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", director.cookie).send({ agent_id: agente.id });
    assert.equal(a.status, 200); assert.equal(a.body.agent_notify_state, "ACCEPTED");
    await request(app).patch(`/quotes/leads/${id}/assign`).set("Cookie", director.cookie).send({ agent_id: agente.id });
    assert.deepEqual(sent, [[r.body.code, "agt1@example.invalid"]]);
  } finally { mailer.sendQuoteAssignmentEmail = orig; }
});

test("proveedor por la ruta directa: solicitud única en el módulo de proveedores, PENDING_REVIEW, reintento sin duplicar", async () => {
  const fields = { p_rep: "Rep Ficticio", p_empresa: "Proveedor SA", p_email: "prv@example.invalid", p_pais: "Brasil", p_productos: "x" };
  const rid = crypto.randomUUID();
  const r1 = await pub("supplier", fields, rid), r2 = await pub("supplier", fields, rid);
  assert.match(r1.body.code, /^GLV-PRV-\d{4}-1\d{5}$/); assert.equal(r2.body.code, r1.body.code);
  assert.equal(count("SELECT COUNT(*) n FROM supplier_applications WHERE glv_code = ?", r1.body.code), 1);
  for (const [k, f] of [["service", { sv_rep: "R", sv_empresa: "Serv SA", sv_email: "sv@example.invalid", sv_pais: "CO" }], ["other", { ot_rep: "R", ot_empresa: "Otro SA", ot_email: "ot@example.invalid", ot_pais: "CO" }]]) {
    assert.match((await pub(k, f)).body.code, /^GLV-PRV-/);
  }
  const apps = await request(app).get("/suppliers/applications").set("Cookie", user("COMPLIANCE", "comp2").cookie);
  assert.equal(apps.status, 200);
  const mine = apps.body.filter((a) => a.glv_code === r1.body.code);
  assert.equal(mine.length, 1); assert.equal(mine[0].status, "PENDING_REVIEW");
  assert.ok(apps.body.some((a) => a.glv_code === "GLV-PRV-2026-000002"), "el proveedor original de PR 181 es visible");
  assert.equal(count("SELECT COUNT(*) n FROM quote_leads WHERE glv_code LIKE 'GLV-PRV-%'"), 0, "los proveedores no caen en cotizaciones");
});

test("alta de cliente: código recibido → verificación → un cliente en Leads KYC", async () => {
  const sentCodes = []; const orig = mailer.sendVerificationCode; mailer.sendVerificationCode = async (to, code) => { sentCodes.push(code); };
  try {
    const email = "alta@example.invalid";
    const base = { empresa: "Cliente Ficticio SA", rep: "Persona Ficticia", email, tel: "0000000", pais: "Colombia", nit: "900000001", submission_type: "CLIENT", source: "REGISTRO_CLIENTES_WEB" };
    const rq = await request(app).post("/registration/request-code").set("X-Forwarded-For", ip()).send(base);
    assert.ok(rq.status < 300, rq.text);
    const code = sentCodes[0] || rq.body.devCode;
    assert.ok(code, "código de verificación emitido");
    const v = await request(app).post("/registration/verify-code").set("X-Forwarded-For", ip()).send({ email, code });
    assert.equal(v.status, 201, v.text);
    const again = await request(app).post("/registration/verify-code").set("X-Forwarded-For", ip()).send({ email, code });
    assert.ok(again.status >= 400, "el código no se reutiliza");
    assert.equal(count("SELECT COUNT(*) n FROM clients WHERE glv_code = ?", v.body.glv_code), 1);
    const leads = await request(app).get("/clients/leads").set("Cookie", user("COMPLIANCE", "comp3").cookie);
    assert.equal(leads.body.filter((l) => l.glv_code === v.body.glv_code).length, 1);
  } finally { mailer.sendVerificationCode = orig; }
});
