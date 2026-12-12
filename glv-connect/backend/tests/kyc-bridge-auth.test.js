/**
 * Autenticación fail-closed de POST /clients/kyc (X-GLV-Bridge-Key vs KYC_BRIDGE_SECRET).
 * SQLite :memory:, datos ficticios, credenciales aleatorias por ejecución.
 * Run: node --test tests/kyc-bridge-auth.test.js
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "kyc-auth-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const SECRET = crypto.randomBytes(24).toString("hex");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");

let n = 0;
const body = (glv) => ({ glv_code: glv, empresa: "Empresa Ficticia SA", email: "ficticio@example.invalid", pais: "Colombia", submission_type: "CLIENT" });
const post = (b, headers = {}) => request(app).post("/clients/kyc").set("X-Forwarded-For", `198.51.100.${++n}`).set(headers).send(b);
const rows = (glv) => ({
  clients: db.prepare("SELECT COUNT(*) n FROM clients WHERE glv_code = ?").get(glv).n,
  submissions: db.prepare("SELECT COUNT(*) n FROM kyc_submissions WHERE glv_code = ?").get(glv).n,
  tasks: db.prepare("SELECT COUNT(*) n FROM tasks WHERE title = ?").get(`KYC REVIEW REQUIRED — ${glv}`).n,
  events: db.prepare("SELECT COUNT(*) n FROM audit_log WHERE doc_id = ?").get(glv).n,
});
const none = { clients: 0, submissions: 0, tasks: 0, events: 0 };

test("sin KYC_BRIDGE_SECRET: todo es 401 y no escribe, con o sin encabezado, sin bypass público", async () => {
  delete process.env.KYC_BRIDGE_SECRET;
  process.env.KYC_PUBLIC_INTAKE = "ENABLED"; // un flag heredado no debe abrir nada
  for (const [i, h] of [{}, { "X-GLV-Bridge-Key": SECRET }, { "X-GLV-Bridge-Key": "" }].entries()) {
    const glv = `GLV-CL-AUTH-A${i}`;
    assert.equal((await post(body(glv), h)).status, 401);
    assert.deepEqual(rows(glv), none);
  }
  delete process.env.KYC_PUBLIC_INTAKE;
});

test("secreto corto (<32) se trata como no configurado", async () => {
  process.env.KYC_BRIDGE_SECRET = "corto";
  assert.equal((await post(body("GLV-CL-AUTH-B0"), { "X-GLV-Bridge-Key": "corto" })).status, 401);
  assert.deepEqual(rows("GLV-CL-AUTH-B0"), none);
});

test("con secreto: ausente, inválida, vacía, otra longitud o mayúsculas → 401 sin escrituras", async () => {
  process.env.KYC_BRIDGE_SECRET = SECRET;
  const bad = [undefined, "x", "", SECRET + "x", SECRET.toUpperCase(), SECRET.slice(1)];
  for (const [i, v] of bad.entries()) {
    const glv = `GLV-CL-AUTH-C${i}`;
    const r = await post(body(glv), v === undefined ? {} : { "X-GLV-Bridge-Key": v });
    assert.equal(r.status, 401, String(v));
    assert.ok(!JSON.stringify(r.body).includes(SECRET));
    assert.deepEqual(rows(glv), none);
  }
});

test("clave válida: alta única; reintentos 200 duplicate, mismo client_id, 1/1/1/1", async () => {
  process.env.KYC_BRIDGE_SECRET = SECRET;
  const glv = "GLV-CL-AUTH-D0", h = { "X-GLV-Bridge-Key": SECRET };
  const first = await post(body(glv), h);
  assert.equal(first.status, 201);
  for (let i = 0; i < 3; i++) {
    const r = await post(body(glv), h);
    assert.equal(r.status, 200);
    assert.equal(r.body.duplicate, true);
    assert.equal(r.body.client_id, first.body.client_id);
  }
  assert.deepEqual(rows(glv), { clients: 1, submissions: 1, tasks: 1, events: 1 });
});

test("permisos: una sesión de usuario (cookie) sin clave no sirve para /clients/kyc", async () => {
  process.env.KYC_BRIDGE_SECRET = SECRET;
  const jwt = require("jsonwebtoken");
  const id = db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES ('adm_auth','x','SUPER_ADMIN','a','a@example.invalid',1, (SELECT id FROM organizations WHERE code='GLV'))").run().lastInsertRowid;
  const cookie = `glv_token=${jwt.sign({ id, username: "adm_auth", role: "SUPER_ADMIN" }, process.env.JWT_SECRET)}`;
  assert.equal((await post(body("GLV-CL-AUTH-E0"), { Cookie: cookie })).status, 401);
  assert.deepEqual(rows("GLV-CL-AUTH-E0"), none);
});
