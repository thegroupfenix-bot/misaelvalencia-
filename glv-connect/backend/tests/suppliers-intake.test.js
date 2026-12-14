/**
 * Recepción de proveedores en GOS (POST /suppliers/intake, GET /suppliers/applications) — SQLite :memory:, datos ficticios.
 * Incluye el recorrido Code.gs REAL (vm, Google simulado) → receptor REAL, con 100 iteraciones por paso.
 * Run (Node 20): node tests/suppliers-intake.test.js     (o: node --test tests/suppliers-intake.test.js)
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const path = require("path");
const { pathToFileURL } = require("url");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "suppliers-intake-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const SECRET = crypto.randomBytes(24).toString("hex"); // 48 caracteres, aleatorio por ejecución

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");

let n = 0;
const ip = () => `198.51.${(++n) >> 8 & 255}.${n & 255}`;
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
const totals = () => ({
  apps: count("SELECT COUNT(*) n FROM supplier_applications"),
  audit: count("SELECT COUNT(*) n FROM audit_log WHERE action = 'SUPPLIER_APPLICATION_RECEIVED'"),
  tasks: count("SELECT COUNT(*) n FROM tasks WHERE title LIKE 'SUPPLIER REVIEW REQUIRED%'"),
  clients: count("SELECT COUNT(*) n FROM clients"),
  users: count("SELECT COUNT(*) n FROM users"),
});
const glv = (i) => `GLV-PRV-2026-${String(900000 + i).padStart(6, "0")}`;
const body = (i, extra = {}) => ({
  glv_code: glv(i), retry_id: crypto.randomUUID(), kind: ["supplier", "service", "other"][i % 3],
  empresa: `Proveedor Ficticio ${i} SA`, email: `prov${i}@example.invalid`, pais: "Colombia", form: { p_empresa: `Proveedor Ficticio ${i} SA`, p_productos: "x" }, ...extra,
});
const post = (b, key) => { const r = request(app).post("/suppliers/intake").set("X-Forwarded-For", ip()); if (key !== undefined) r.set("X-GLV-Bridge-Key", key); return r.send(b); };

function cookieFor(role, username) {
  const id = db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES (?, 'x', ?, ?, ?, 1, (SELECT id FROM organizations WHERE code='GLV'))")
    .run(username, role, `${username} ficticio`, `${username}@example.invalid`).lastInsertRowid;
  return `glv_token=${jwt.sign({ id, username, role }, process.env.JWT_SECRET)}`;
}

test("1. fail-closed: sin secreto configurado, sin encabezado o con credencial inválida → 401 y cero escrituras (100 iteraciones)", async () => {
  const before = totals();
  const variants = [undefined, "", "x", SECRET.toUpperCase(), SECRET + "x", SECRET.slice(1)];
  delete process.env.SUPPLIER_BRIDGE_SECRET;
  for (let i = 0; i < 50; i++) assert.equal((await post(body(i), i % 2 ? SECRET : undefined)).status, 401, "sin secreto configurado");
  process.env.SUPPLIER_BRIDGE_SECRET = "corto";
  assert.equal((await post(body(0), "corto")).status, 401, "secreto de menos de 32 caracteres");
  process.env.SUPPLIER_BRIDGE_SECRET = SECRET;
  for (let i = 0; i < 49; i++) assert.equal((await post(body(i), variants[i % variants.length])).status, 401);
  assert.deepEqual(totals(), before);
});

test("2. alta válida: 1 solicitud, 1 evento, 1 tarea; 100 reintentos no duplican; sin aprobación ni cliente/usuario creado", async () => {
  process.env.SUPPLIER_BRIDGE_SECRET = SECRET;
  const before = totals(), b = body(1);
  const first = await post(b, SECRET);
  assert.equal(first.status, 201); assert.equal(first.body.status, "PENDING_REVIEW");
  for (let i = 0; i < 100; i++) {
    const r = await post(b, SECRET);
    assert.equal(r.status, 200); assert.equal(r.body.duplicate, true); assert.equal(r.body.id, first.body.id);
  }
  const t = totals();
  assert.deepEqual(t, { ...before, apps: before.apps + 1, audit: before.audit + 1, tasks: before.tasks + 1 });
  const row = db.prepare("SELECT status, receipts, data FROM supplier_applications WHERE glv_code = ?").get(b.glv_code);
  assert.equal(row.status, "PENDING_REVIEW"); assert.equal(row.receipts, 101);
  assert.ok(!row.data.includes("example.invalid"), "datos cifrados en reposo");
});

test("3. mismo GLV o retry_id con contenido distinto → 409 sin cambios; entrada inválida → 400", async () => {
  const b = body(2); assert.equal((await post(b, SECRET)).status, 201);
  const before = totals();
  assert.equal((await post({ ...b, empresa: "Otra SA" }, SECRET)).status, 409);
  assert.equal((await post({ ...body(3), retry_id: b.retry_id }, SECRET)).status, 409);
  for (const bad of [{ glv_code: "GLV-CL-2026-000001" }, { kind: "client" }, { email: "no-es-correo" }, { retry_id: "x" }, { empresa: " " }, { form: undefined }])
    assert.equal((await post({ ...body(4), ...bad }, SECRET)).status, 400);
  assert.deepEqual(totals(), before);
});

test("4. 100 solicitudes distintas → 100 filas PENDING_REVIEW, una por GLV", async () => {
  const before = totals();
  for (let i = 100; i < 200; i++) assert.equal((await post(body(i), SECRET)).status, 201);
  assert.equal(totals().apps, before.apps + 100);
  assert.equal(count("SELECT COUNT(*) n FROM supplier_applications WHERE status != 'PENDING_REVIEW'"), 0);
});

test("5. permisos: bandeja solo para COMPLIANCE 65+, sin datos personales", async () => {
  const get = (c) => { const r = request(app).get("/suppliers/applications").set("X-Forwarded-For", ip()); return c ? r.set("Cookie", c) : r; };
  assert.equal((await get()).status, 401);
  for (const [role, u] of [["AGENTE", "ag_s"], ["CLIENT", "cl_s"], ["SUPPLIER", "su_s"]]) assert.equal((await get(cookieFor(role, u))).status, 403, role);
  const ok = await get(cookieFor("COMPLIANCE", "comp_s"));
  assert.equal(ok.status, 200); assert.ok(ok.body.length >= 100);
  assert.ok(!JSON.stringify(ok.body).includes("example.invalid"), "sin correos ni datos del formulario");
  assert.ok(ok.body.every((a) => a.status === "PENDING_REVIEW"));
});

test("6. Code.gs REAL → receptor REAL: 100 recorridos con fallo 503 inicial y reintento; 1 solicitud por GLV", async () => {
  process.env.SUPPLIER_BRIDGE_SECRET = SECRET;
  const { backend, FIELDS } = await import(pathToFileURL(path.join(__dirname, "../../../tests/helpers/glv-forms-backend.mjs")).href);
  const props = { GLV_GOS_BRIDGE: "ENABLED", GLV_GOS_LIVE_APPROVED: "YES", GLV_GOS_URL: "https://gos-test.example.invalid", GLV_GOS_ALLOWED_HOST: "gos-test.example.invalid", GLV_GOS_BRIDGE_SECRET: SECRET };
  const before = totals();
  for (let i = 0; i < 100; i++) {
    const kind = ["supplier", "service", "other"][i % 3];
    const b = backend({ props: { ...props, [`SEQ_PRV_${new Date().getUTCFullYear()}`]: String(5000 + i) }, fetchImpl: (u, o, k) => ({ getResponseCode: () => (k === 1 ? 503 : 201), getContentText: () => JSON.stringify({ ok: true, glv_code: JSON.parse(o.payload).glv_code, id: 1 }) }) });
    const p = b.request(kind, FIELDS[kind](i)); b.submit(p);
    const code = [...b.mails].reverse().find((m) => /verificación/.test(m.subject)).body.match(/es: (\d{6})/)[1];
    const done = b.submit({ ...p, action: "verify", verificationCode: code, attemptId: crypto.randomUUID() });
    assert.equal(done.ok, true);
    assert.equal(b.ctx.retryPendingGOS_().processed, 1);
    assert.equal(b.fetches.length, 2);
    // Reproduce contra el receptor real lo que el puente envió (la primera llamada se perdió por el 503; la segunda se repite).
    const sent = b.fetches[1];
    assert.equal(sent.url, "https://gos-test.example.invalid/suppliers/intake");
    const payload = JSON.parse(sent.options.payload);
    const key = sent.options.headers["X-GLV-Bridge-Key"];
    const r1 = await post(payload, key), r2 = await post(JSON.parse(b.fetches[0].options.payload), key);
    assert.equal(r1.status, 201); assert.equal(r2.status, 200); assert.equal(r2.body.duplicate, true);
    assert.equal(payload.glv_code, done.code);
  }
  const t = totals();
  assert.deepEqual(t, { ...before, apps: before.apps + 100, audit: before.audit + 100, tasks: before.tasks + 100 });
  assert.equal(count("SELECT COUNT(DISTINCT glv_code) n FROM supplier_applications WHERE glv_code LIKE 'GLV-PRV-%'") >= 100, true);
});
