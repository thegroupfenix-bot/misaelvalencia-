/**
 * Recorrido completo con datos ficticios: formulario (Code.gs REAL, Google simulado) → hoja → aviso interno → puente → Leads GOS REAL
 * → asignación manual → aviso al agente. Run: node --test tests/quotes-e2e.test.js
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const path = require("path");
const { pathToFileURL } = require("url");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "quotes-e2e-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const SECRET = crypto.randomBytes(24).toString("hex");
process.env.QUOTE_BRIDGE_SECRET = SECRET;

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");
const mailer = require("../utils/email");

let n = 0;
const send = (b, key) => request(app).post("/quotes/intake").set("X-Forwarded-For", `192.0.2.${++n % 250}`).set("X-GLV-Bridge-Key", key).send(b);
const FIELDS = {
  quote: (i) => ({ gn_n: "Persona Ficticia", gn_e: `Empresa Ficticia ${i} SA`, gn_pa: "Colombia", gn_em: `q${i}@example.invalid`, gn_d: "Prueba", gn_agent: "sin-preferencia", gn_t: "1", gn_division: "granos", utm_source: "prueba" }),
  sheep: (i) => ({ ov_nombre: "Persona Ficticia", ov_empresa: `Empresa Ficticia ${i} SA`, ov_email: `s${i}@example.invalid`, ov_tel: "1", ov_pais: "Colombia", ov_agent: "x", _summary: "10 000 ovinos, destino ficticio" }),
  eggs: (i) => ({ eg_nombre: "Persona Ficticia", eg_empresa: `Empresa Ficticia ${i} SA`, eg_email: `e${i}@example.invalid`, eg_tel: "1", eg_pais: "Colombia", eg_agent: "x", _summary: "1 FCL de huevo" }),
  catalog: (i) => ({ m_n: "Persona Ficticia", m_e: `Empresa Ficticia ${i} SA`, m_em: `c${i}@example.invalid`, m_t: "1", m_d: "Puerto Ficticio", _product: "Producto ficticio" }),
  home: (i) => ({ nombre: "Persona Ficticia", empresa: `Empresa Ficticia ${i} SA`, email: `h${i}@example.invalid`, telefono: "1", destino: "Puerto Ficticio", division: "Granos", mensaje: "Prueba" }),
};

test("5 variantes: aviso interno primero, puente con fallo 503 y reintento, lead único sin agente, asignación manual y aviso al agente", async () => {
  const { backend } = await import(pathToFileURL(path.join(__dirname, "../../../tests/helpers/glv-forms-backend.mjs")).href);
  const props = { GLV_GOS_BRIDGE: "ENABLED", GLV_GOS_LIVE_APPROVED: "YES", GLV_GOS_URL: "https://gos-test.example.invalid", GLV_GOS_ALLOWED_HOST: "gos-test.example.invalid", GLV_GOS_BRIDGE_SECRET: SECRET };
  // GOS-166 · Los dos van CON empresa, y la MISMA: asignar un lead exige que
  // quien asigna y el agente lo sean, y dos `organization_id` nulos no son la
  // misma empresa sino dos usuarios mal configurados.
  const orgE2E = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  const dir = db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES ('dir_e2e','x','COMMERCIAL_DIRECTOR','Dir','dir@example.invalid',1,?)").run(orgE2E).lastInsertRowid;
  const agent = db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES ('agt_e2e','x','AGENTE','Agente','agente.e2e@example.invalid',1,?)").run(orgE2E).lastInsertRowid;
  const cookie = `glv_token=${jwt.sign({ id: dir, username: "dir_e2e", role: "COMMERCIAL_DIRECTOR" }, process.env.JWT_SECRET)}`;
  const notices = [], original = mailer.sendQuoteAssignmentEmail;
  mailer.sendQuoteAssignmentEmail = async (l, a) => { notices.push({ to: a.email, l }); };
  try {
    for (const [i, kind] of ["quote", "sheep", "eggs", "catalog", "home"].entries()) {
      const b = backend({ props: { ...props, [`SEQ_COT_${new Date().getUTCFullYear()}`]: String(7000 + i) }, fetchImpl: (u, o, k) => ({ getResponseCode: () => (k === 1 ? 503 : 201), getContentText: () => JSON.stringify({ ok: true, glv_code: JSON.parse(o.payload).glv_code, id: 1 }) }) });
      const done = b.submit(b.request(kind, FIELDS[kind](i)));
      assert.equal(done.ok, true, kind);
      assert.equal(b.mails[0].to, "serviciosglvsas@gmail.com", "aviso interno primero");
      assert.equal(b.mails.length, 3);
      assert.equal(b.ctx.retryPendingGOS_().processed, 1);
      assert.equal(b.fetches.length, 2);
      assert.equal(b.fetches[1].url, "https://gos-test.example.invalid/quotes/intake");
      assert.equal(b.fetches[0].options.payload, b.fetches[1].options.payload);
      const key = b.fetches[1].options.headers["X-GLV-Bridge-Key"];
      assert.equal((await send({ ...JSON.parse(b.fetches[0].options.payload), tampered: undefined }, "x".repeat(40))).status, 401);
      const r1 = await send(JSON.parse(b.fetches[1].options.payload), key), r2 = await send(JSON.parse(b.fetches[0].options.payload), key);
      assert.equal(r1.status, 201, r1.text); assert.equal(r2.status, 200); assert.equal(r2.body.duplicate, true);
      const lead = db.prepare("SELECT * FROM quote_leads WHERE glv_code = ?").get(done.code);
      assert.equal(lead.assigned_agent, null); assert.equal(lead.lead_status, "UNASSIGNED"); assert.equal(lead.kind, kind);
      assert.equal(lead.company, `Empresa Ficticia ${i} SA`); assert.ok(lead.product, "producto"); assert.equal(lead.email.endsWith("@example.invalid"), true);
      assert.equal(notices.length, i, "sin agente no se notifica a nadie");
      const a = await request(app).patch(`/quotes/leads/${lead.id}/assign`).set("Cookie", cookie).send({ agent_id: agent });
      assert.equal(a.body.agent_notify_state, "ACCEPTED");
      assert.equal(notices.length, i + 1); assert.equal(notices[i].to, "agente.e2e@example.invalid"); assert.equal(notices[i].l.glv_code, done.code);
    }
    assert.equal(db.prepare("SELECT COUNT(*) n FROM quote_leads").get().n, 5);
  } finally { mailer.sendQuoteAssignmentEmail = original; }
});
