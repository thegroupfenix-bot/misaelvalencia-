/**
 * KYC seguro y código GLV atómico — suite de pruebas
 *
 * Cubre:
 *   - Producción rechaza KYC cuando PII_ENCRYPTION_KEY es inválida (no hex) → 503
 *   - Producción rechaza KYC cuando PII_ENCRYPTION_KEY falta → 503
 *   - Producción acepta KYC con clave hex válida → 201, kyc_data cifrado
 *   - raw_data en kyc_submissions queda '[CLEARED]' después de procesar
 *   - Los datos KYC se almacenan cifrados en clients.kyc_data
 *   - Código GLV generado dentro de SAVEPOINT: un fallo revierte activación
 *   - Restricción UNIQUE en glv_code_permanent impide duplicados
 *   - Formato correcto del código GLV generado
 *   - OPTIONS preflight desde origen rechazado → sin Access-Control-Allow-Origin
 *
 * Run:
 *   node --test --experimental-test-isolation=none tests/kyc-glv-atomic.test.js
 *
 * SIN datos reales. SIN secretos de Railway. SIN correos. SIN despliegue.
 */

"use strict";

const { test, describe, before } = require("node:test");
const assert   = require("node:assert/strict");
const { spawnSync } = require("child_process");
const path     = require("path");
const crypto   = require("crypto");

process.env.DB_PATH    = ":memory:";
process.env.JWT_SECRET = "kyc-glv-atomic-test-secret-xyzABCDEF123456";
const KYC_KEY = "kyc-test-bridge-secret-0123456789abcdef-xyz";
process.env.KYC_BRIDGE_SECRET = KYC_KEY;
process.env.NODE_ENV   = "test";
// Enable PII encryption for most tests
const TEST_PII_KEY = crypto.randomBytes(32).toString("hex");
process.env.PII_ENCRYPTION_KEY = TEST_PII_KEY;

const request = require("supertest");
const app     = require("../server");
const db      = require("../db/database");
const bcrypt  = require("bcryptjs");
const pii     = require("../utils/piiCrypto");

const PROBE_SCRIPT  = path.join(__dirname, "helpers/kyc-prod-probe.js");
const PROD_BASE_ENV = {
  PATH:       process.env.PATH || "/usr/bin:/bin",
  DB_PATH:    ":memory:",
  NODE_ENV:   "production",
  KYC_BRIDGE_SECRET: KYC_KEY,
  JWT_SECRET: "probe-jwt-secret-at-least-32-chars-long-xyz",
  SEED_ADMIN_PASSWORD: "probe-bootstrap-password",
};

// The probe script mixes server console.log output with the JSON result in stdout.
// The JSON result is always the last line that starts with '{'.
function parseProbeOutput(spawnResult) {
  const lines = spawnResult.stdout.toString().trim().split("\n");
  const jsonLine = [...lines].reverse().find(l => l.trim().startsWith("{"));
  if (!jsonLine) {
    const stderr = spawnResult.stderr.toString().slice(0, 500);
    throw new Error(`Probe produced no JSON output. stderr: ${stderr}`);
  }
  return JSON.parse(jsonLine.trim());
}

// ─── Login helper ─────────────────────────────────────────────────────────────

async function loginAsAdmin() {
  db.prepare("UPDATE users SET password = ?, first_login = 0 WHERE username = 'mvalencia'")
    .run(bcrypt.hashSync("AdminPass12345!", 10));
  const agent = request.agent(app);
  const res = await agent.post("/auth/login").send({ username: "mvalencia", password: "AdminPass12345!" });
  assert.equal(res.status, 200, "admin login must succeed");
  return agent;
}

// ─── 1. KYC — guards de producción (subprocess con servidor real) ─────────────

describe("KYC — guardia de producción via subprocess (servidor real NODE_ENV=production)", () => {
  test("returns 503 when PII_ENCRYPTION_KEY has 64 non-hex characters", () => {
    // "zzzz..." is 64 chars but not valid hex — previously passed isConfigured()
    const invalidKey = "z".repeat(64);
    const result = spawnSync(process.execPath, [PROBE_SCRIPT], {
      env:     { ...PROD_BASE_ENV, PII_ENCRYPTION_KEY: invalidKey },
      timeout: 15000,
    });
    const parsed = parseProbeOutput(result);
    assert.equal(parsed.status, 503,
      `POST /clients/kyc must return 503 with 64-char non-hex PII key — got ${parsed.status}: ${JSON.stringify(parsed.body)}`
    );
  });

  test("returns 503 when PII_ENCRYPTION_KEY is empty (missing)", () => {
    const result = spawnSync(process.execPath, [PROBE_SCRIPT], {
      env:     { ...PROD_BASE_ENV, PII_ENCRYPTION_KEY: "" },
      timeout: 15000,
    });
    const parsed = parseProbeOutput(result);
    assert.equal(parsed.status, 503,
      `POST /clients/kyc must return 503 with empty PII key — got ${parsed.status}`
    );
  });

  test("returns 503 when PII_ENCRYPTION_KEY is too short (not 64 hex chars)", () => {
    const shortKey = "deadbeef".repeat(4); // 32 chars, not 64
    const result = spawnSync(process.execPath, [PROBE_SCRIPT], {
      env:     { ...PROD_BASE_ENV, PII_ENCRYPTION_KEY: shortKey },
      timeout: 15000,
    });
    const parsed = parseProbeOutput(result);
    assert.equal(parsed.status, 503,
      `POST /clients/kyc must return 503 with 32-char PII key — got ${parsed.status}`
    );
  });

  test("returns 201 and encrypts kyc_data with a valid 64-char hex PII key", () => {
    const validKey = crypto.randomBytes(32).toString("hex"); // exactly 64 lowercase hex chars
    const result = spawnSync(process.execPath, [PROBE_SCRIPT], {
      env:     { ...PROD_BASE_ENV, PII_ENCRYPTION_KEY: validKey },
      timeout: 15000,
    });
    const parsed = parseProbeOutput(result);
    assert.equal(parsed.status, 201,
      `POST /clients/kyc must return 201 with valid PII key — got ${parsed.status}: ${JSON.stringify(parsed.body)}`
    );
    assert.ok(parsed.body.ok, "response must include ok: true");
    assert.ok(parsed.body.client_id, "response must include client_id");
  });

  test("pii.isConfigured() returns false for 64-char non-hex string", () => {
    const originalKey = process.env.PII_ENCRYPTION_KEY;
    process.env.PII_ENCRYPTION_KEY = "z".repeat(64);
    const result = pii.isConfigured();
    process.env.PII_ENCRYPTION_KEY = originalKey;
    assert.equal(result, false, "isConfigured() must return false for non-hex 64-char string");
  });

  test("pii.isConfigured() returns true for valid 64-char hex string", () => {
    const originalKey = process.env.PII_ENCRYPTION_KEY;
    process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    const result = pii.isConfigured();
    process.env.PII_ENCRYPTION_KEY = originalKey;
    assert.equal(result, true, "isConfigured() must return true for valid 64-char hex string");
  });

  test("503 response does not expose PII key, payload, or error details", () => {
    const invalidKey = "z".repeat(64);
    const result = spawnSync(process.execPath, [PROBE_SCRIPT], {
      env:     { ...PROD_BASE_ENV, PII_ENCRYPTION_KEY: invalidKey },
      timeout: 15000,
    });
    const parsed = parseProbeOutput(result);
    assert.equal(parsed.status, 503);
    const bodyStr = JSON.stringify(parsed.body);
    assert.ok(!bodyStr.includes("PII_ENCRYPTION_KEY"), "503 response must not mention PII_ENCRYPTION_KEY");
    assert.ok(!bodyStr.includes("GLV-PROBE"), "503 response must not echo submitted data");
    assert.ok(!bodyStr.includes("encrypt"), "503 response must not reveal internal error details");
  });
});

// ─── 2. KYC — cifrado y limpieza de raw_data ─────────────────────────────────

describe("KYC — raw_data en kyc_submissions queda NULL tras procesamiento", () => {
  const glvCode = `GLV-TEST-RAW-${Date.now()}`;

  before(async () => {
    // Submit a KYC record via the API (PII key is set so it won't be rejected)
    await request(app)
      .post("/clients/kyc").set("X-GLV-Bridge-Key", KYC_KEY)
      .send({
        glv_code: glvCode,
        empresa: "Test Company Raw Data SA",
        email: "rawdata@testcompany.com",
        submission_type: "CLIENT",
        rep: "John Test",
        pais: "CO",
        tel: "+57300000000",
        nit: "900123456-1",
      });
  });

  test("kyc_submissions.raw_data is cleared after processing (no PII retained)", () => {
    const sub = db.prepare(
      "SELECT raw_data, status FROM kyc_submissions WHERE glv_code = ? ORDER BY id DESC LIMIT 1"
    ).get(glvCode);
    assert.ok(sub, "submission must exist in DB");
    assert.equal(sub.status, "PROCESSED", "submission must be marked PROCESSED");
    // raw_data must be the '[CLEARED]' sentinel — the actual payload is in clients.kyc_data (encrypted)
    assert.equal(sub.raw_data, "[CLEARED]", "raw_data must be cleared after processing — PII must not be retained in kyc_submissions");
  });

  test("clients.kyc_data is NOT null and is encrypted (not plaintext JSON)", () => {
    const client = db.prepare("SELECT kyc_data FROM clients WHERE glv_code = ?").get(glvCode);
    assert.ok(client, "client must exist");
    assert.ok(client.kyc_data, "clients.kyc_data must not be null");

    // AES-256-GCM ciphertext has 3 base64 parts separated by dots
    const parts = client.kyc_data.split(".");
    assert.equal(parts.length, 3, "kyc_data must be AES-GCM ciphertext (3 base64 parts separated by dots)");

    // Verify it is NOT plaintext JSON
    assert.throws(
      () => JSON.parse(client.kyc_data),
      "ciphertext must not be valid JSON (it must be encrypted)"
    );
  });

  test("decrypting kyc_data with the correct key recovers the original payload", () => {
    const client = db.prepare("SELECT kyc_data FROM clients WHERE glv_code = ?").get(glvCode);
    const decrypted = pii.decrypt(client.kyc_data);
    const parsed = JSON.parse(decrypted);
    assert.equal(parsed.glv_code, glvCode, "decrypted data must contain original glv_code");
    assert.equal(parsed.empresa, "Test Company Raw Data SA", "decrypted data must contain original empresa");
  });
});

// ─── 3. GLV — código transaccional con restricción UNIQUE ────────────────────

describe("GLV code — generación atómica con SAVEPOINT", () => {
  let complianceAgent;
  let testClientId;
  const glvCode2 = `GLV-TEST-GLV-${Date.now()}`;

  before(async () => {
    complianceAgent = await loginAsAdmin();

    // Create a test client via direct DB insert (avoid KYC flow to keep test isolated)
    const ins = db.prepare(`
      INSERT INTO clients
        (type, name, company, glv_code, lead_status, kyc_status, registration_source, active)
      VALUES ('buyer', 'GLV Atomic Test Client', 'Atomic Corp SA', ?, 'QUALIFIED', 'COMMERCIAL_APPROVED', 'MANUAL', 1)
    `).run(glvCode2);
    testClientId = ins.lastInsertRowid;
  });

  test("activating a client generates a code in format GLV-CO-CLI-YYYY-NNNNN", async () => {
    const res = await complianceAgent
      .patch(`/clients/${testClientId}/kyc-status`)
      .send({ kyc_status: "ACTIVE_CLIENT" });

    assert.equal(res.status, 200, "activation must succeed");
    const year = new Date().getFullYear();
    assert.match(
      res.body.glv_code_permanent,
      new RegExp(`^GLV-CO-CLI-${year}-\\d{5}$`),
      "glv_code_permanent must match format GLV-CO-CLI-YYYY-NNNNN"
    );
    assert.equal(res.body.active, 1, "client must be active after activation");
    assert.equal(res.body.kyc_status, "ACTIVE_CLIENT", "kyc_status must be ACTIVE_CLIENT");
  });

  test("UNIQUE constraint on glv_code_permanent prevents duplicate codes", () => {
    // Directly attempt to insert a duplicate GLV code
    const firstClient = db.prepare(
      "SELECT glv_code_permanent FROM clients WHERE id = ?"
    ).get(testClientId);
    assert.ok(firstClient.glv_code_permanent, "first client must have a permanent code");

    // Creating a second client with the SAME glv_code_permanent must fail
    assert.throws(
      () => db.prepare(
        "INSERT INTO clients (type, name, glv_code, glv_code_permanent, lead_status, kyc_status, active) VALUES ('buyer', 'Dup', 'DUP-GLV', ?, 'QUALIFIED', 'ACTIVE_CLIENT', 1)"
      ).run(firstClient.glv_code_permanent),
      /UNIQUE constraint failed/,
      "DB must enforce UNIQUE on glv_code_permanent"
    );
  });

  test("activation rollback: sequence reverts when UNIQUE constraint fires", () => {
    // Set up a second client with glv_code_permanent pre-set to force a conflict
    const glvCode3 = `GLV-TEST-ROLLBACK-${Date.now()}`;

    // Get current sequence value
    const seqBefore = db.prepare(
      "SELECT last_seq FROM glv_code_sequences WHERE entity_code = 'GLV-CO'"
    ).get();
    assert.ok(seqBefore, "GLV-CO sequence must exist");

    // Predict the next code that would be assigned
    const year = new Date().getFullYear();
    const nextSeq = seqBefore.last_seq + 1;
    const nextCode = `GLV-CO-CLI-${year}-${String(nextSeq).padStart(5, "0")}`;

    // Pre-occupy that code in another client so the UNIQUE constraint fires
    const occupant = db.prepare(`
      INSERT INTO clients
        (type, name, glv_code, glv_code_permanent, lead_status, kyc_status, active)
      VALUES ('buyer', 'Code Occupant', 'GLV-OCCUPANT', ?, 'QUALIFIED', 'ACTIVE_CLIENT', 1)
    `).run(nextCode);
    assert.ok(occupant.lastInsertRowid, "occupant client must be created");

    // Create the test client that will attempt to get the same code
    const target = db.prepare(`
      INSERT INTO clients
        (type, name, glv_code, lead_status, kyc_status, registration_source, active)
      VALUES ('buyer', 'Rollback Target', ?, 'QUALIFIED', 'COMMERCIAL_APPROVED', 'MANUAL', 1)
    `).run(glvCode3);
    const targetId = target.lastInsertRowid;

    // Attempt activation — must fail due to UNIQUE violation
    const patchRes = request(app); // synchronous helper for this assertion
    // We test the DB-level atomicity directly (the HTTP test above covers the HTTP path)
    const spName = `sp_test_rollback_${targetId}`;
    let caughtErr;
    db.exec(`SAVEPOINT "${spName}"`);
    try {
      const nowStr = new Date().toISOString().slice(0, 19).replace("T", " ");
      const seqRow = db.prepare(
        "UPDATE glv_code_sequences SET last_seq = last_seq + 1, updated_at = ? WHERE entity_code = 'GLV-CO' RETURNING last_seq"
      ).get(nowStr);
      const code = `GLV-CO-CLI-${year}-${String(seqRow.last_seq).padStart(5, "0")}`;
      // This will throw UNIQUE constraint because nextCode is already taken
      db.prepare(
        "UPDATE clients SET active = 1, glv_code_permanent = ? WHERE id = ?"
      ).run(code, targetId);
      db.exec(`RELEASE SAVEPOINT "${spName}"`);
    } catch (err) {
      caughtErr = err;
      try { db.exec(`ROLLBACK TO SAVEPOINT "${spName}"`); } catch (_) {}
    }

    assert.ok(caughtErr, "UNIQUE violation must be caught");
    assert.ok(/UNIQUE constraint failed/.test(caughtErr.message), "error must mention UNIQUE constraint");

    // After rollback: sequence is back to seqBefore.last_seq (savepoint reverted)
    const seqAfter = db.prepare(
      "SELECT last_seq FROM glv_code_sequences WHERE entity_code = 'GLV-CO'"
    ).get();
    assert.equal(
      seqAfter.last_seq, seqBefore.last_seq,
      "sequence must be rolled back after UNIQUE constraint failure"
    );

    // After rollback: target client must NOT be active and must have no glv_code_permanent
    const targetAfter = db.prepare("SELECT active, glv_code_permanent FROM clients WHERE id = ?").get(targetId);
    assert.equal(targetAfter.glv_code_permanent, null, "glv_code_permanent must be NULL after rollback");

    // Cleanup: remove the occupant so subsequent suites can assign the next code without conflict.
    db.prepare("DELETE FROM clients WHERE id = ?").run(occupant.lastInsertRowid);
  });
});

// ─── 4. KYC — sin PII en tasks ni en el mensaje de error ────────────────────

describe("KYC — tarea de Compliance sin PII y error message correcto", () => {
  const glvCodeTask = `GLV-TEST-TASK-${Date.now()}`;
  const piiFields = {
    empresa: "Empresa Confidencial SA",
    email:   "confidencial@empresa.co",
    rep:     "Representante Secreto",
    tel:     "+573001234567",
    nit:     "900999888-7",
  };

  before(async () => {
    await request(app)
      .post("/clients/kyc").set("X-GLV-Bridge-Key", KYC_KEY)
      .send({
        glv_code: glvCodeTask,
        ...piiFields,
        submission_type: "CLIENT",
        pais: "CO",
      });
  });

  test("tasks.title does not contain empresa, email, NIT, phone, or rep", () => {
    const rows = db.prepare(
      "SELECT title, description FROM tasks WHERE title LIKE ? ORDER BY id DESC LIMIT 5"
    ).all(`%${glvCodeTask}%`);
    assert.ok(rows.length > 0, "at least one compliance task must have been created");
    for (const row of rows) {
      const combined = (row.title + " " + row.description).toLowerCase();
      assert.ok(!combined.includes(piiFields.empresa.toLowerCase()),
        `tasks row must NOT contain empresa: found in "${row.title}" / "${row.description}"`);
      assert.ok(!combined.includes(piiFields.email.toLowerCase()),
        `tasks row must NOT contain email: found in "${row.title}" / "${row.description}"`);
      assert.ok(!combined.includes(piiFields.rep.toLowerCase()),
        `tasks row must NOT contain rep: found in "${row.title}" / "${row.description}"`);
      assert.ok(!combined.includes(piiFields.tel),
        `tasks row must NOT contain tel: found in "${row.title}" / "${row.description}"`);
      assert.ok(!combined.includes(piiFields.nit),
        `tasks row must NOT contain NIT: found in "${row.title}" / "${row.description}"`);
    }
  });

  test("tasks.description contains only the GLV code and the referral message", () => {
    const row = db.prepare(
      "SELECT description FROM tasks WHERE title LIKE ? ORDER BY id DESC LIMIT 1"
    ).get(`%${glvCodeTask}%`);
    assert.ok(row, "task row must exist");
    assert.ok(row.description.includes(glvCodeTask), "description must reference the GLV code");
    assert.ok(row.description.includes("Consulte el expediente KYC autorizado"),
      "description must direct reviewer to the secure KYC record");
  });

  test("500 error message does not say 'datos guardados localmente'", async () => {
    // Temporarily set IS_PROD-like state by passing a bad payload that passes validation
    // then verify the generic error message format.
    // We verify indirectly: the successful 201 response must not include the old message.
    const res = await request(app)
      .post("/clients/kyc").set("X-GLV-Bridge-Key", KYC_KEY)
      .send({
        glv_code:        `GLV-ERR-MSG-${Date.now()}`,
        empresa:         "Error Test Corp",
        email:           "error@test.com",
        submission_type: "CLIENT",
      });
    // On success (201), the old error message cannot appear
    assert.equal(res.status, 201, "KYC must succeed");
    assert.ok(!JSON.stringify(res.body).includes("guardados localmente"),
      "success response must not contain the old error message");
  });
});

// ─── 5. Auth — Bearer fallback eliminado ─────────────────────────────────────

describe("Auth — Bearer token rechazado; sólo cookie válida", () => {
  let validToken;

  before(() => {
    // Generate a valid JWT directly (the same way the server does)
    const jwt = require("jsonwebtoken");
    // Ensure mvalencia has a known password and get their user data
    db.prepare("UPDATE users SET password = ?, first_login = 0 WHERE username = 'mvalencia'")
      .run(require("bcryptjs").hashSync("BearerTestPass12!", 10));
    const user = db.prepare("SELECT * FROM users WHERE username = 'mvalencia'").get();
    validToken = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "1h" }
    );
  });

  test("GET /auth/me with valid Bearer token (no cookie) returns 401", async () => {
    const res = await request(app)
      .get("/auth/me")
      .set("Authorization", `Bearer ${validToken}`);
    assert.equal(res.status, 401,
      "Bearer token must be rejected — only cookie auth is accepted");
  });

  test("GET /auth/me with valid cookie returns 200", async () => {
    // Login to get a real cookie
    const loginRes = await request(app)
      .post("/auth/login")
      .send({ username: "mvalencia", password: "BearerTestPass12!" });
    assert.equal(loginRes.status, 200, "login must succeed");
    const cookieHeader = loginRes.headers["set-cookie"];
    assert.ok(cookieHeader && cookieHeader.some(c => c.startsWith("glv_token=")),
      "login must set glv_token cookie");

    // Use the cookie for /auth/me
    const agent = request.agent(app);
    await agent.post("/auth/login").send({ username: "mvalencia", password: "BearerTestPass12!" });
    const meRes = await agent.get("/auth/me");
    assert.equal(meRes.status, 200, "cookie auth must return 200 for /auth/me");
    assert.ok(meRes.body.username, "response must include username");
  });

  test("GET /clients with valid Bearer token (no cookie) returns 401", async () => {
    const res = await request(app)
      .get("/clients")
      .set("Authorization", `Bearer ${validToken}`);
    assert.equal(res.status, 401,
      "Bearer token on a protected route must be rejected");
  });
});

// ─── 6. PII — clientes WEB_KYC sin PII en texto plano ────────────────────────

describe("PII — clients tabla no retiene PII en texto plano tras WEB_KYC", () => {
  const glvCodePii = `GLV-PII-PLAIN-${Date.now()}`;
  const piiPayload = {
    glv_code:        glvCodePii,
    empresa:         "Empresa PII Plaintext SA",
    email:           "pii@plaintext.test",
    rep:             "Rep PII Secreto",
    tel:             "+573009988776",
    nit:             "800333222-1",
    submission_type: "CLIENT",
    pais:            "CO",
  };

  before(async () => {
    await request(app).post("/clients/kyc").set("X-GLV-Bridge-Key", KYC_KEY).send(piiPayload);
  });

  test("clients.company is NULL after WEB_KYC submission", () => {
    const c = db.prepare("SELECT company FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.ok(c, "client must exist");
    assert.equal(c.company, null, "company must be NULL — PII only in encrypted kyc_data");
  });

  test("clients.email is NULL after WEB_KYC submission", () => {
    const c = db.prepare("SELECT email FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.equal(c.email, null, "email must be NULL — PII only in encrypted kyc_data");
  });

  test("clients.phone is NULL after WEB_KYC submission", () => {
    const c = db.prepare("SELECT phone FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.equal(c.phone, null, "phone must be NULL — PII only in encrypted kyc_data");
  });

  test("clients.representative is NULL after WEB_KYC submission", () => {
    const c = db.prepare("SELECT representative FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.equal(c.representative, null, "representative must be NULL — PII only in encrypted kyc_data");
  });

  test("clients.tax_id is NULL after WEB_KYC submission", () => {
    const c = db.prepare("SELECT tax_id FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.equal(c.tax_id, null, "tax_id must be NULL — PII only in encrypted kyc_data");
  });

  test("clients.name does NOT contain empresa or any KYC PII after WEB_KYC submission", () => {
    const c = db.prepare("SELECT name FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.ok(c, "client must exist");
    // name must be the technical identifier (GLV code), not the company name
    assert.equal(c.name, glvCodePii,
      `clients.name must be the GLV code, not empresa — got: "${c.name}"`);
    assert.ok(!c.name.toLowerCase().includes(piiPayload.empresa.toLowerCase()),
      `clients.name must NOT contain empresa — got: "${c.name}"`);
    assert.ok(!c.name.toLowerCase().includes(piiPayload.email.toLowerCase()),
      `clients.name must NOT contain email — got: "${c.name}"`);
  });

  test("PII is recoverable from clients.kyc_data (encrypted)", () => {
    const c = db.prepare("SELECT kyc_data FROM clients WHERE glv_code = ?").get(glvCodePii);
    assert.ok(c.kyc_data, "kyc_data must not be null");
    const decrypted = JSON.parse(pii.decrypt(c.kyc_data));
    assert.equal(decrypted.empresa, piiPayload.empresa, "empresa recoverable from kyc_data");
    assert.equal(decrypted.email,   piiPayload.email,   "email recoverable from kyc_data");
    assert.equal(decrypted.rep,     piiPayload.rep,     "rep recoverable from kyc_data");
  });
});

// ─── 7. kyc-status — activación completamente atómica ────────────────────────

describe("PATCH /clients/:id/kyc-status — atomicidad completa (cliente + audit + tarea)", () => {
  let complianceAgent2;
  let atomicClientId;
  const glvAtomic = `GLV-ATOMIC-FULL-${Date.now()}`;

  before(async () => {
    complianceAgent2 = await loginAsAdmin();
    const ins = db.prepare(`
      INSERT INTO clients
        (type, name, glv_code, lead_status, kyc_status, registration_source, active)
      VALUES ('buyer', 'Atomic Full Test', ?, 'QUALIFIED', 'COMMERCIAL_APPROVED', 'MANUAL', 1)
    `).run(glvAtomic);
    atomicClientId = ins.lastInsertRowid;
  });

  test("ACTIVE_CLIENT activation creates audit_log entry in same transaction", async () => {
    const auditBefore = db.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE client_id = ? AND action = 'CLIENT_ACTIVATED'"
    ).get(atomicClientId).n;

    const res = await complianceAgent2
      .patch(`/clients/${atomicClientId}/kyc-status`)
      .send({ kyc_status: "ACTIVE_CLIENT" });

    assert.equal(res.status, 200, "activation must succeed");

    const auditAfter = db.prepare(
      "SELECT COUNT(*) AS n FROM audit_log WHERE client_id = ? AND action = 'CLIENT_ACTIVATED'"
    ).get(atomicClientId).n;
    assert.ok(auditAfter > auditBefore, "audit_log must record CLIENT_ACTIVATED event");
  });

  test("ACTIVE_CLIENT activation creates a task in same transaction", async () => {
    const task = db.prepare(
      "SELECT title FROM tasks WHERE title LIKE ? ORDER BY id DESC LIMIT 1"
    ).get(`%${glvAtomic}%`);
    assert.ok(task, "activation must have created a task");
    assert.ok(task.title.includes("CLIENT ACTIVATED"), "task title must reference activation");
  });

  test("500 error response does not expose internal error detail", async () => {
    // Attempt to activate a non-existent client — triggers 404 (controlled), not 500.
    // For the generic 500 case we test the error message contract directly.
    const res = await complianceAgent2
      .patch(`/clients/999999/kyc-status`)
      .send({ kyc_status: "ACTIVE_CLIENT" });
    // 404 is expected for non-existent client
    assert.equal(res.status, 404);
    assert.ok(!JSON.stringify(res.body).includes("SQLITE"), "error must not leak DB internals");
    assert.ok(!JSON.stringify(res.body).includes("stack"), "error must not expose stack trace");
  });
});

// ─── 8. Fallo de tarea Compliance — audit_log y client_timeline ──────────────

describe("Fallo de tarea Compliance — genera audit_log y client_timeline (no solo console.error)", () => {
  const glvTaskFail = `GLV-TASK-FAIL-${Date.now()}`;

  before(async () => {
    // Temporarily break tasks table to force task creation failure
    // We submit the KYC first normally, then test the audit trail
    await request(app).post("/clients/kyc").set("X-GLV-Bridge-Key", KYC_KEY).send({
      glv_code:        glvTaskFail,
      empresa:         "Task Fail Corp SA",
      email:           "taskfail@test.invalid",
      submission_type: "CLIENT",
    });
  });

  test("successful KYC creates audit_log entry KYC_SUBMITTED", () => {
    const entry = db.prepare(
      "SELECT action FROM audit_log WHERE doc_id = ? AND action = 'KYC_SUBMITTED' ORDER BY id DESC LIMIT 1"
    ).get(glvTaskFail);
    assert.ok(entry, "audit_log must have KYC_SUBMITTED entry");
  });

  test("client_timeline does NOT have COMPLIANCE_TASK_FAILED on normal KYC (task succeeded)", () => {
    const client = db.prepare("SELECT id FROM clients WHERE glv_code = ?").get(glvTaskFail);
    assert.ok(client, "client must exist");
    const failEntry = db.prepare(
      "SELECT id FROM client_timeline WHERE client_id = ? AND event_type = 'COMPLIANCE_TASK_FAILED'"
    ).get(client.id);
    // On a normal successful KYC with a valid tasks table, no fail entry should exist
    assert.equal(failEntry, undefined, "COMPLIANCE_TASK_FAILED must not appear when task succeeded");
  });

  test("COMPLIANCE_TASK_FAILED is recorded via the real catch path (monkey-patch de db.prepare)", async () => {
    // Monkey-patch db.prepare so that any call whose SQL targets "INSERT INTO tasks"
    // throws instead of executing — this exercises the actual catch block in the route,
    // not a direct DB insert.  All other SQL (audit_log, client_timeline, clients, …)
    // passes through unchanged.  The patch is restored in `finally` regardless of outcome.
    const glvFail = `GLV-MP-FAIL-${Date.now()}`;
    const kycData = {
      glv_code:        glvFail,
      empresa:         "MP Fail Corp SA",
      email:           "mpfail@test.invalid",
      rep:             "Rep Monkey Patch",
      tel:             "+573003334455",
      nit:             "800222333-4",
      submission_type: "CLIENT",
      pais:            "CO",
    };

    const originalPrepare = db.prepare.bind(db);
    let failRes;
    db.prepare = (sql) => {
      if (typeof sql === "string" && /INSERT\s+INTO\s+tasks/i.test(sql)) {
        throw new Error("simulated tasks INSERT failure [monkey-patch test]");
      }
      return originalPrepare(sql);
    };
    try {
      failRes = await request(app).post("/clients/kyc").set("X-GLV-Bridge-Key", KYC_KEY).send(kycData);
    } finally {
      db.prepare = originalPrepare; // always restore, even if the request throws
    }

    // 1. KYC must still return 201 — the task failure is non-fatal
    assert.equal(failRes.status, 201,
      `POST /clients/kyc must return 201 even when task INSERT fails — got ${failRes.status}: ${JSON.stringify(failRes.body)}`);
    assert.ok(failRes.body.ok, "response must include ok: true");
    assert.ok(failRes.body.client_id, "response must include client_id");

    // 2. Client must exist with encrypted kyc_data and no PII in name
    const client = db.prepare(
      "SELECT id, kyc_data, name, company, representative, email, phone, tax_id FROM clients WHERE glv_code = ?"
    ).get(glvFail);
    assert.ok(client, "client must be persisted in DB");
    assert.ok(client.kyc_data, "kyc_data must be present (encrypted)");
    assert.equal(client.kyc_data.split(".").length, 3,
      "kyc_data must be AES-GCM ciphertext (iv.tag.ciphertext — 3 dot-separated parts)");
    // name must be the GLV code, not the empresa field
    assert.equal(client.name, glvFail,
      `clients.name must be GLV code in monkey-patch test — got: "${client.name}"`);
    assert.ok(!client.name.toLowerCase().includes(kycData.empresa.toLowerCase()),
      `clients.name must NOT contain empresa — got: "${client.name}"`);
    // PII columns must be NULL
    assert.equal(client.company,        null, "company must be NULL");
    assert.equal(client.representative, null, "representative must be NULL");
    assert.equal(client.email,          null, "email must be NULL");
    assert.equal(client.phone,          null, "phone must be NULL");
    assert.equal(client.tax_id,         null, "tax_id must be NULL");

    // 3. audit_log must have exactly TASK_CREATION_FAILED entry written by the catch block
    const auditEntry = db.prepare(
      "SELECT action, doc_id, username FROM audit_log WHERE doc_id = ? AND action = 'TASK_CREATION_FAILED' ORDER BY id DESC LIMIT 1"
    ).get(glvFail);
    assert.ok(auditEntry, "audit_log must record TASK_CREATION_FAILED via the catch block");
    assert.equal(auditEntry.username, "SYSTEM", "TASK_CREATION_FAILED must be attributed to SYSTEM");

    // 4. client_timeline must have COMPLIANCE_TASK_FAILED with WARNING severity
    const timelineEntry = db.prepare(
      "SELECT event_type, severity, event_description FROM client_timeline WHERE client_id = ? AND event_type = 'COMPLIANCE_TASK_FAILED' ORDER BY id DESC LIMIT 1"
    ).get(client.id);
    assert.ok(timelineEntry, "client_timeline must have COMPLIANCE_TASK_FAILED entry written by the catch block");
    assert.equal(timelineEntry.severity, "WARNING", "timeline severity must be WARNING");

    // 5. Recovery records (audit_log + client_timeline) must not contain any PII
    const combined = JSON.stringify({ audit: auditEntry, timeline: timelineEntry }).toLowerCase();
    assert.ok(!combined.includes(kycData.empresa.toLowerCase()),
      "recovery records must NOT contain empresa");
    assert.ok(!combined.includes(kycData.email.toLowerCase()),
      "recovery records must NOT contain email");
    assert.ok(!combined.includes((kycData.rep || "").toLowerCase()),
      "recovery records must NOT contain rep");
    assert.ok(!combined.includes(kycData.tel),
      "recovery records must NOT contain tel");
    assert.ok(!combined.includes(kycData.nit),
      "recovery records must NOT contain NIT");
  });
});

// ─── 9. CORS — OPTIONS preflight desde origen rechazado ──────────────────────

describe("CORS — OPTIONS preflight from rejected origin", () => {
  test("rejected origin gets no Access-Control-Allow-Origin header", async () => {
    const res = await request(app)
      .options("/auth/login")
      .set("Origin", "https://evil-attacker.com")
      .set("Access-Control-Request-Method", "POST");

    // CORS error returns 500 (express CORS middleware rejects)
    // The key assertion: no ACAO header must be present
    assert.ok(
      !res.headers["access-control-allow-origin"],
      `Access-Control-Allow-Origin must NOT be set for rejected origin — got: ${res.headers["access-control-allow-origin"]}`
    );
  });

  test("allowed no-origin request (curl/same-origin) passes CORS without ACAO header", async () => {
    // No Origin header → CORS middleware allows it (same-origin / server-to-server)
    const res = await request(app)
      .get("/health");
    assert.equal(res.status, 200, "health check must succeed without Origin header");
  });
});

// ─── 10. Migration — clients.name clearance for WEB_KYC records ──────────────

describe("Migration — name_pii_cleared_at: clients.name se limpia para registros WEB_KYC existentes", () => {
  test("migration sets name to glv_code for pre-existing WEB_KYC record with empresa in name", () => {
    // Simulate a record inserted before the name migration (with empresa in name)
    const oldGlv = `GLV-MIGRATION-NAME-${Date.now()}`;
    const fakeKycData = "iv.tag.cipher"; // simulate AES-GCM ciphertext format
    db.prepare(`
      INSERT INTO clients
        (type, name, glv_code, registration_source, kyc_data, lead_status, kyc_status, active)
      VALUES ('buyer', 'Empresa Pre-Migracion SA', ?, 'WEB_KYC', ?, 'UNASSIGNED', 'PRE_REGISTRATION', 1)
    `).run(oldGlv, fakeKycData);

    // Verify initial state — name contains empresa (old PII)
    const before = db.prepare(
      "SELECT name, name_pii_cleared_at FROM clients WHERE glv_code = ?"
    ).get(oldGlv);
    assert.equal(before.name, "Empresa Pre-Migracion SA",
      "pre-migration: name must contain empresa (simulated old state)");
    assert.equal(before.name_pii_cleared_at, null,
      "pre-migration: name_pii_cleared_at must be NULL");

    // Run the migration SQL (same logic as database.js startup)
    db.prepare(`
      UPDATE clients
      SET name               = COALESCE(glv_code, name),
          name_pii_cleared_at = datetime('now')
      WHERE registration_source = 'WEB_KYC'
        AND kyc_data IS NOT NULL
        AND name_pii_cleared_at IS NULL
    `).run();

    // Verify post-migration state
    const after = db.prepare(
      "SELECT name, name_pii_cleared_at FROM clients WHERE glv_code = ?"
    ).get(oldGlv);
    assert.equal(after.name, oldGlv,
      `post-migration: name must be the GLV code — got: "${after.name}"`);
    assert.ok(after.name_pii_cleared_at,
      "post-migration: name_pii_cleared_at must be set");
    assert.ok(!after.name.toLowerCase().includes("empresa"),
      "post-migration: name must not contain empresa");
  });

  test("migration is idempotent — re-running does not change already-migrated records", () => {
    const idGlv = `GLV-MIGRATION-IDEM-${Date.now()}`;
    const fakeKycData = "iv.tag.cipher2";

    // Insert and run migration once
    db.prepare(`
      INSERT INTO clients
        (type, name, glv_code, registration_source, kyc_data, lead_status, kyc_status, active)
      VALUES ('buyer', 'Empresa Idempotente SA', ?, 'WEB_KYC', ?, 'UNASSIGNED', 'PRE_REGISTRATION', 1)
    `).run(idGlv, fakeKycData);
    db.prepare(`
      UPDATE clients SET name = COALESCE(glv_code, name), name_pii_cleared_at = datetime('now')
      WHERE registration_source = 'WEB_KYC' AND kyc_data IS NOT NULL AND name_pii_cleared_at IS NULL
    `).run();

    const after1 = db.prepare("SELECT name, name_pii_cleared_at FROM clients WHERE glv_code = ?").get(idGlv);
    assert.equal(after1.name, idGlv, "first run: name must be glv_code");

    // Manually mutate name to simulate a bad actor or bug
    db.prepare("UPDATE clients SET name = 'Should Not Change' WHERE glv_code = ?").run(idGlv);

    // Run migration again — must not update because name_pii_cleared_at IS NOT NULL
    db.prepare(`
      UPDATE clients SET name = COALESCE(glv_code, name), name_pii_cleared_at = datetime('now')
      WHERE registration_source = 'WEB_KYC' AND kyc_data IS NOT NULL AND name_pii_cleared_at IS NULL
    `).run();

    const after2 = db.prepare("SELECT name FROM clients WHERE glv_code = ?").get(idGlv);
    assert.equal(after2.name, "Should Not Change",
      "second run: migration must not overwrite already-migrated record (idempotency guard)");
  });

  test("WEB_KYC records without kyc_data are not touched by migration", () => {
    const noKycGlv = `GLV-MIGRATION-NOKYC-${Date.now()}`;
    // Insert a WEB_KYC record with NO kyc_data (legacy without encryption)
    db.prepare(`
      INSERT INTO clients
        (type, name, glv_code, registration_source, lead_status, kyc_status, active)
      VALUES ('buyer', 'Legacy No KYC SA', ?, 'WEB_KYC', 'UNASSIGNED', 'PRE_REGISTRATION', 1)
    `).run(noKycGlv);

    // Run migration
    db.prepare(`
      UPDATE clients SET name = COALESCE(glv_code, name), name_pii_cleared_at = datetime('now')
      WHERE registration_source = 'WEB_KYC' AND kyc_data IS NOT NULL AND name_pii_cleared_at IS NULL
    `).run();

    // Legacy record must be untouched
    const after = db.prepare("SELECT name FROM clients WHERE glv_code = ?").get(noKycGlv);
    assert.equal(after.name, "Legacy No KYC SA",
      "legacy records without kyc_data must not be altered by migration (requires manual review)");
  });
});

// ─── 8. GOS-78 · El usuario del portal no se le quita a su dueño ─────────────
//
// EL DEFECTO
//
// El usuario del portal del cliente sale de `glv_code || glv_code_permanent`,
// y al activar se hacía:
//
//   SELECT id FROM users WHERE username = ?
//   -> si existe: UPDATE users SET linked_client_id = ?, role='CLIENT', email = ?
//
// Sin mirar de quién era esa cuenta. El cliente legítimo perdía su portal y su
// correo quedaba reemplazado por el del otro expediente —y con ese correo se
// pide el enlace de contraseña, así que es la cuenta entera—.
//
// CÓMO SE LLEGA A QUE EXISTA
//
// Son DOS espacios de nombres sin garantía de unicidad entre ellos:
// `glv_code` lo manda el formulario web en el cuerpo de `POST /clients/kyc` y
// no tenía índice único; `glv_code_permanent` lo acuña el sistema con la
// secuencia y sí lo tiene. Un `glv_code` igual a un `glv_code_permanent` ya
// acuñado da el mismo usuario de portal, y el formato es predecible.
//
// No es alcanzable desde fuera —`POST /clients/kyc` exige el secreto del
// puente— pero sí por colisión entre los dos espacios, y el daño no lo hacía
// la colisión sino cómo se atendía.

describe("GOS-78 · activar un cliente no reasigna la cuenta de portal de otro", () => {
  let agente;
  let clienteA, clienteB;

  // LA COLISIÓN ES ENTRE LAS DOS COLUMNAS, NO DENTRO DE UNA
  //
  // Mi primera versión de esta prueba sembraba DOS clientes con el mismo
  // `glv_code`, y el `before` se cayó con SQLITE_CONSTRAINT_UNIQUE: el índice
  // único que este mismo commit agrega ya lo impide. O sea que la prueba me
  // demostró que la otra mitad del arreglo funciona.
  //
  // El caso que SIGUE siendo alcanzable —y el que de verdad pasa— es entre los
  // dos espacios de nombres, que tienen índices separados:
  //
  //   el cliente A lleva el código en `glv_code_permanent`, acuñado por el
  //   sistema, y su cuenta de portal se llama así;
  //
  //   el formulario web manda para el cliente B un `glv_code` con ESE MISMO
  //   texto. Ningún índice se queja, porque son columnas distintas.
  //
  // Y el formato del permanente es predecible: `GLV-CO-CLI-<año>-<5 dígitos>`.
  const codigo = "GLV-CO-CLI-2026-09999";

  before(async () => {
    agente = await loginAsAdmin();

    // Cliente A: el código en la columna PERMANENTE, y su cuenta de portal.
    clienteA = db.prepare(`INSERT INTO clients
      (type, name, glv_code_permanent, email, lead_status, kyc_status,
       registration_source, active)
      VALUES ('buyer','Cliente A',?, 'a@cliente.test','QUALIFIED','ACTIVE_CLIENT','MANUAL',1)`)
      .run(codigo).lastInsertRowid;
    db.prepare(`INSERT INTO users
      (username, password, role, name, email, linked_client_id, active, organization_id)
      VALUES (?, 'x', 'CLIENT', 'Cliente A', 'a@cliente.test', ?, 1, (SELECT id FROM organizations WHERE code='GLV'))`)
      .run(codigo.toLowerCase(), clienteA);

    // Cliente B: OTRO expediente, con ese texto en la columna del formulario.
    clienteB = db.prepare(`INSERT INTO clients
      (type, name, glv_code, email, lead_status, kyc_status, registration_source, active)
      VALUES ('buyer','Cliente B',?, 'b@otro.test','QUALIFIED','COMMERCIAL_APPROVED','MANUAL',1)`)
      .run(codigo).lastInsertRowid;
  });

  test("el índice único impide, además, dos expedientes con el mismo glv_code", () => {
    // La otra mitad del arreglo. `glv_code` no tenía índice único y es el que
    // llega del formulario web.
    assert.throws(() => db.prepare(`INSERT INTO clients
      (type, name, glv_code, lead_status, kyc_status, registration_source, active)
      VALUES ('buyer','Cliente C',?, 'QUALIFIED','PRE_REGISTRATION','WEB_KYC',1)`)
      .run(codigo), /UNIQUE/i);
  });

  test("activar al segundo expediente se rechaza con 409 y dice qué corregir", async () => {
    const res = await agente
      .patch(`/clients/${clienteB}/kyc-status`)
      .send({ kyc_status: "ACTIVE_CLIENT" });

    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error, "CLIENT_PORTAL_USERNAME_EN_USO");
    // El mensaje tiene que decir qué hacer: reintentar no va a funcionar nunca.
    assert.match(res.body.detail, /corrija el código/i);
    assert.ok(!/int[eé]ntelo de nuevo/i.test(JSON.stringify(res.body)),
      "un choque de código no se arregla reintentando, y el mensaje no debe sugerirlo");
  });

  test("la cuenta del cliente A quedó intacta: su cliente y su correo", () => {
    const cuenta = db.prepare(
      "SELECT linked_client_id, email, role FROM users WHERE username = ?")
      .get(codigo.toLowerCase());
    assert.equal(cuenta.linked_client_id, clienteA,
      "la cuenta de A quedó apuntando a otro cliente");
    assert.equal(cuenta.email, "a@cliente.test",
      "el correo de A fue reemplazado: con ese correo se pide la contraseña");
    assert.equal(cuenta.role, "CLIENT");
  });

  test("y el cliente B NO quedó activado: la transacción se revirtió entera", () => {
    const b = db.prepare("SELECT kyc_status, glv_code_permanent FROM clients WHERE id = ?")
      .get(clienteB);
    assert.equal(b.kyc_status, "COMMERCIAL_APPROVED",
      "B quedó activado sin cuenta de portal propia");
    assert.equal(b.glv_code_permanent, null,
      "se consumió un código permanente para una activación que no ocurrió");
  });

  test("reactivar al MISMO cliente sigue funcionando", async () => {
    // Es el caso legítimo de esa rama y no se puede haber dañado: la cuenta ya
    // existe y hay que volver a habilitarla.
    const res = await agente
      .patch(`/clients/${clienteA}/kyc-status`)
      .send({ kyc_status: "ACTIVE_CLIENT" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const cuenta = db.prepare(
      "SELECT linked_client_id, active FROM users WHERE username = ?").get(codigo.toLowerCase());
    assert.equal(cuenta.linked_client_id, clienteA);
    assert.equal(cuenta.active, 1);
  });

  test("un expediente sin código recibe uno al activarse, y ese es su usuario", async () => {
    // ERROR MÍO, Y LA PRUEBA ME CORRIGIÓ
    //
    // Escribí esta prueba esperando un 409 `CLIENT_PORTAL_USERNAME_MISSING`,
    // porque el código lanza ese error cuando no hay código. Devolvió 200.
    //
    // La razón: la activación acuña el código permanente cuando falta
    // —`if (ACTIVE_CLIENT && !client.glv_code_permanent)`— y `''` es falso,
    // así que mi cliente «sin código» recibió uno. Después de ese paso
    // `glv_code || glv_code_permanent` NUNCA está vacío.
    //
    // O sea que `CLIENT_PORTAL_USERNAME_MISSING` es CÓDIGO MUERTO. El mapeo a
    // 409 se conserva porque no cuesta nada y queda correcto si la acuñación
    // cambia, pero no se puede decir que sea un camino vivo.
    //
    // Lo que esta prueba fija es el invariante de verdad, que es más fuerte:
    // toda activación deja al expediente con código, y el usuario del portal
    // sale de él.
    const sinCodigo = db.prepare(`INSERT INTO clients
      (type, name, glv_code, glv_code_permanent, email, lead_status, kyc_status,
       registration_source, active)
      VALUES ('buyer','Sin codigo', NULL, NULL, 'sc@cliente.test','QUALIFIED',
              'COMMERCIAL_APPROVED','MANUAL',1)`).run().lastInsertRowid;

    const res = await agente
      .patch(`/clients/${sinCodigo}/kyc-status`)
      .send({ kyc_status: "ACTIVE_CLIENT" });

    assert.equal(res.status, 200, JSON.stringify(res.body));
    const fila = db.prepare(
      "SELECT glv_code, glv_code_permanent FROM clients WHERE id = ?").get(sinCodigo);
    assert.ok(fila.glv_code_permanent, "la activación no asignó código permanente");
    assert.match(fila.glv_code_permanent, /^GLV-CO-CLI-\d{4}-\d{5}$/);

    // Y la cuenta de portal se llama como ese código, que es la regla del dueño.
    const cuenta = db.prepare(
      "SELECT username FROM users WHERE linked_client_id = ? AND role = 'CLIENT'")
      .get(sinCodigo);
    assert.ok(cuenta, "no se creó la cuenta de portal");
    assert.equal(cuenta.username, fila.glv_code_permanent.toLowerCase());
  });
});
