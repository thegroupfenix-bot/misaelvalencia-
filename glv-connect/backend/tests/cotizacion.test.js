"use strict";
// Tests for POST /cotizacion/request, GET /cotizacion/leads, PATCH /cotizacion/leads/:id/estado
// Requires: node --test (Node 18+)

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

// Use in-memory SQLite to avoid touching prod DB
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-secret-cotizacion";
process.env.SMTP_USER = "";
process.env.SMTP_PASS = "";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const quotationRouter = require("../routes/quotation");

// Seed a test user so authenticate() can find them in the in-memory DB
db.prepare(`INSERT OR IGNORE INTO users (username, password, role, name, email, active, organization_id)
  VALUES ('testuser', 'x', 'COMPLIANCE', 'Test User', 'test@test.com', 1, (SELECT id FROM organizations WHERE code='GLV'))`).run();
const TEST_USER = db.prepare("SELECT id FROM users WHERE username='testuser'").get();
const TEST_TOKEN = jwt.sign({ id: TEST_USER.id, username: "testuser", role: "COMPLIANCE" },
  process.env.JWT_SECRET, { expiresIn: "1h" });

// ─── Minimal test app ─────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(cookieParser());
app.set("trust proxy", 1);

app.use("/cotizacion", quotationRouter);

let server;
let baseUrl;

before(() => {
  return new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(() => {
  server.close();
});

async function post(path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function get(path) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { "Cookie": `glv_token=${TEST_TOKEN}` },
  });
  return { status: res.status, body: await res.json() };
}

async function patch(path, body) {
  const headers = { "Content-Type": "application/json", "Cookie": `glv_token=${TEST_TOKEN}` };
  const res = await fetch(`${baseUrl}${path}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// ─── Tests A–H ────────────────────────────────────────────────────────────────

test("A: POST /cotizacion/request cotización válida → GLV-COT code", async () => {
  const { status, body } = await post("/cotizacion/request", {
    form_type: "quote",
    fields: {
      gn_n: "Juan Pérez",
      gn_e: "Empresa Test SA",
      gn_em: "test@empresa.com",
      gn_t: "+57 300 0000000",
      gn_pa: "Colombia",
    },
  });
  assert.equal(status, 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  assert.match(body.code, /^GLV-COT-\d{4}-\d{6}$/);
  assert.equal(body.mailStatus, "SENT");
});

test("B: POST /cotizacion/request proveedor → GLV-PRV code", async () => {
  const { status, body } = await post("/cotizacion/request", {
    form_type: "supplier",
    fields: {
      p_rep:     "María López",
      p_empresa: "Proveedor SA",
      p_email:   "proveedor@empresa.com",
      p_pais:    "México",
    },
  });
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.match(body.code, /^GLV-PRV-\d{4}-\d{6}$/);
});

test("C: POST /cotizacion/request email inválido → 400", async () => {
  const { status, body } = await post("/cotizacion/request", {
    form_type: "quote",
    fields: { gn_e: "Empresa", gn_em: "no-es-email" },
  });
  assert.equal(status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error, "INVALID_EMAIL");
});

test("D: POST /cotizacion/request form_type inválido → 400", async () => {
  const { status, body } = await post("/cotizacion/request", {
    form_type: "invalid_type",
    fields: { gn_em: "test@test.com", gn_e: "Test" },
  });
  assert.equal(status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error, "INVALID_FORM_TYPE");
});

test("E: POST /cotizacion/request sin empresa ni nombre → 400", async () => {
  const { status, body } = await post("/cotizacion/request", {
    form_type: "eggs",
    fields: { eg_email: "huevos@empresa.com" },
  });
  assert.equal(status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error, "REQUIRED_FIELDS");
});

test("F: GET /cotizacion/leads retorna leads (level 50+ inyectado)", async () => {
  const { status, body } = await get("/cotizacion/leads");
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.leads));
  assert.ok(body.leads.length >= 2, "Debe haber al menos 2 leads (tests A y B)");
});

test("G: GET /cotizacion/leads?form_type=supplier filtra por tipo", async () => {
  const { status, body } = await get("/cotizacion/leads?form_type=supplier");
  assert.equal(status, 200);
  assert.ok(body.leads.every(l => l.form_type === "supplier"));
});

test("H: PATCH /cotizacion/leads/:id/estado actualiza correctamente", async () => {
  // Get first lead
  const { body: listBody } = await get("/cotizacion/leads");
  const firstId = listBody.leads[0].id;

  const { status, body } = await patch(`/cotizacion/leads/${firstId}/estado`, { estado: "EN_REVISION" });
  assert.equal(status, 200);
  assert.equal(body.ok, true);

  // Verify updated
  const { body: updated } = await get(`/cotizacion/leads?limit=1`);
  const lead = updated.leads.find(l => l.id === firstId);
  assert.equal(lead?.estado, "EN_REVISION");
});

test("I: PATCH /cotizacion/leads/:id/estado con estado inválido → 400", async () => {
  const { body: listBody } = await get("/cotizacion/leads");
  const firstId = listBody.leads[0].id;

  const { status, body } = await patch(`/cotizacion/leads/${firstId}/estado`, { estado: "INVENTADO" });
  assert.equal(status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error, "INVALID_ESTADO");
});
