/**
 * Ensayo aislado de ambas rutas con transporte HTTP real:
 * Code.gs REAL (Google simulado, correo simulado) → solicitud capturada → gateway limitado → GOS REAL escuchando en un puerto local.
 * Cotización: lead único, aviso interno, asignación manual, aviso al agente. Alta: código, verificación, GLV único, Leads/KYC.
 * Reintentos sin duplicados; el panel/API interna no es alcanzable por el gateway. Datos ficticios (.invalid), claves aleatorias por ejecución.
 * Run: node tests/gos-gateway-e2e.test.js
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const path = require("path");
const { pathToFileURL } = require("url");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = crypto.randomBytes(24).toString("hex");
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const KEY = crypto.randomBytes(24).toString("hex"); // >= 32 caracteres, solo de esta ejecución
process.env.QUOTE_BRIDGE_SECRET = KEY;
process.env.KYC_BRIDGE_SECRET = KEY;

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");
const mailer = require("../utils/email");
const { createGateway } = require("../../../services/gos-bridge-gateway/server.js");

const YEAR = new Date().getUTCFullYear();
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
let ipn = 0;
// Reproduce por HTTP real lo que Apps Script enviaría con UrlFetchApp (misma URL de ruta, encabezado y cuerpo).
const replay = (port, call, key) => fetch(`http://127.0.0.1:${port}${new URL(call.url).pathname}`, {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ipn % 250}`, "x-glv-bridge-key": key ?? call.options.headers["X-GLV-Bridge-Key"] }, body: call.options.payload,
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

test("ensayo: cotización y alta por gateway limitado hacia GOS real, con reintentos sin duplicados", async () => {
  const { backend } = await import(pathToFileURL(path.join(__dirname, "../../../tests/helpers/glv-forms-backend.mjs")).href);
  const gos = require("http").createServer(app); const gosPort = await listen(gos);
  const gw = createGateway({ upstream: `http://127.0.0.1:${gosPort}` }); const gwPort = await listen(gw);
  const dir = db.prepare("INSERT INTO users (username, password, role, name, email, active) VALUES ('dir_gw','x','COMMERCIAL_DIRECTOR','Dir','dir@example.invalid',1)").run().lastInsertRowid;
  const agent = db.prepare("INSERT INTO users (username, password, role, name, email, active) VALUES ('agt_gw','x','AGENTE','Agente','agente.gw@example.invalid',1)").run().lastInsertRowid;
  const cookie = `glv_token=${jwt.sign({ id: dir, username: "dir_gw", role: "COMMERCIAL_DIRECTOR" }, process.env.JWT_SECRET)}`;
  const notices = [], original = mailer.sendQuoteAssignmentEmail;
  mailer.sendQuoteAssignmentEmail = async (l, a) => { notices.push({ to: a.email, l }); };
  const props = { GLV_GOS_BRIDGE: "ENABLED", GLV_GOS_LIVE_APPROVED: "YES", GLV_GOS_URL: "https://gos-test.example.invalid", GLV_GOS_ALLOWED_HOST: "gos-test.example.invalid", GLV_GOS_BRIDGE_SECRET: KEY };
  const evidence = {};
  try {
    // El panel y la API interna no son alcanzables a través del gateway.
    for (const p of ["/clients/leads", "/quotes/leads", "/auth/login", "/"]) assert.equal((await fetch(`http://127.0.0.1:${gwPort}${p}`, { headers: { cookie } })).status, 404, p);

    // ── Cotización ──
    const q = backend({ props: { ...props, [`SEQ_COT_${YEAR}`]: "8100" }, fetchImpl: (u, o, k) => ({ getResponseCode: () => (k === 1 ? 503 : 201), getContentText: () => JSON.stringify({ ok: true, glv_code: JSON.parse(o.payload).glv_code, id: 1, client_id: 1 }) }) });
    const done = q.submit(q.request("quote", { gn_n: "Persona Ficticia", gn_e: "Empresa Ficticia GW SA", gn_pa: "Colombia", gn_em: "q-gw@example.invalid", gn_d: "Prueba", gn_agent: "sin-preferencia", gn_t: "1", gn_division: "granos" }));
    assert.equal(done.ok, true); assert.equal(q.mails[0].to, "serviciosglvsas@gmail.com", "aviso interno primero");
    assert.equal(q.ctx.retryPendingGOS_().processed, 1); assert.equal(q.fetches.length, 2, "503 y reintento idéntico");
    assert.equal(q.fetches[0].options.payload, q.fetches[1].options.payload);
    assert.equal((await replay(gwPort, q.fetches[1], "x".repeat(40))).status, 401, "clave incorrecta rechazada por GOS");
    const r1 = await replay(gwPort, q.fetches[1]), r2 = await replay(gwPort, q.fetches[0]);
    assert.equal(r1.status, 201, JSON.stringify(r1.body)); assert.equal(r2.status, 200); assert.equal(r2.body.duplicate, true);
    assert.equal(count("SELECT COUNT(*) n FROM quote_leads WHERE glv_code = ?", done.code), 1);
    const lead = db.prepare("SELECT * FROM quote_leads WHERE glv_code = ?").get(done.code);
    assert.equal(lead.assigned_agent, null); assert.equal(lead.lead_status, "UNASSIGNED");
    assert.equal(notices.length, 0, "sin agente no hay aviso");
    const a = await request(app).patch(`/quotes/leads/${lead.id}/assign`).set("Cookie", cookie).send({ agent_id: agent });
    assert.equal(a.body.agent_notify_state, "ACCEPTED"); assert.equal(notices.length, 1); assert.equal(notices[0].to, "agente.gw@example.invalid");
    evidence.cotizacion = { glv: done.code, leads: 1, duplicado_200: true, aviso_agente: 1 };

    // ── Alta de cliente ──
    const c = backend({ props: { ...props, [`SEQ_CL_${YEAR}`]: "8200" }, fetchImpl: (u, o, k) => ({ getResponseCode: () => (k === 1 ? 503 : 201), getContentText: () => JSON.stringify({ ok: true, glv_code: JSON.parse(o.payload).glv_code, id: 1, client_id: 1 }) }) });
    const f = { k_empresa: "Empresa Ficticia GW SA", k_nit: "900123456", k_pais: "Colombia", k_direccion: "Calle Ficticia 1", k_actividad: "Importación", k_rep: "Persona Ficticia", k_cargo: "Gerente", k_email: "cliente-gw@example.invalid", k_tel: "+570000000", k_tipo_comprador: "Importador", k_productos: "Granos", k_ciudad: "Bogotá", k_volumen: "100 t", k_web: "https://example.invalid", k_check1: "true", k_check2: "true", k_check3: "true" };
    const p = c.request("client", f);
    assert.equal(c.submit(p).state, "PENDIENTE"); assert.equal(c.fetches.length, 0, "sin verificar no hay llamada a GOS");
    const code = c.mails.find((m) => /Código de verificación/.test(m.subject)).body.match(/es: (\d{6})/)[1];
    const v = c.submit({ ...p, action: "verify", verificationCode: code, attemptId: crypto.randomUUID() });
    assert.equal(v.state, "VERIFICADO"); assert.equal(v.code, `GLV-CL-${YEAR}-008201`);
    assert.equal(c.mails.filter((m) => !/Código de verificación/.test(m.subject)).length, 3, "correos interno, contabilidad y solicitante");
    assert.equal(c.ctx.retryPendingGOS_().processed, 1);
    const k1 = await replay(gwPort, c.fetches[1]), k0 = await replay(gwPort, c.fetches[0]), k2 = await replay(gwPort, c.fetches[1]);
    assert.ok([200, 201].includes(k1.status), JSON.stringify(k1.body)); assert.ok([200, 201].includes(k0.status)); assert.ok([200, 201].includes(k2.status));
    const cnt = { clients: count("SELECT COUNT(*) n FROM clients WHERE glv_code = ?", v.code), submissions: count("SELECT COUNT(*) n FROM kyc_submissions WHERE glv_code = ?", v.code), tasks: count("SELECT COUNT(*) n FROM tasks WHERE title = ?", `KYC REVIEW REQUIRED — ${v.code}`) };
    assert.deepEqual(cnt, { clients: 1, submissions: 1, tasks: 1 });
    assert.equal(c.ctx.retryPendingGOS_().processed, 0, "lo entregado no se reenvía");
    evidence.alta = { glv: v.code, ...cnt };
    console.log("EVIDENCIA " + JSON.stringify(evidence));
  } finally { mailer.sendQuoteAssignmentEmail = original; gw.close(); gos.close(); }
});
