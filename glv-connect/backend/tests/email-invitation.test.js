"use strict";
// sendPasswordResetEmail falla explícito sin SMTP / con transporte caído; la invitación de portal queda
// PENDIENTE (sent:false, pending:true, auditoría, sin token vivo); recuperación pública sigue antienumeración;
// código con espacios internos en registration/verify-code. SQLite :memory:, datos ficticios.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "email-invitation-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
process.env.CLIENT_ORIGIN = "https://portal.example.invalid";
process.env.SMTP_USER = ""; process.env.SMTP_PASS = "";
const nodemailer = require("nodemailer");
const sentMail = []; let transportFails = false;
nodemailer.createTransport = () => ({ sendMail: async (m) => { if (transportFails) throw new Error("transport down"); sentMail.push(m); } });
const jwt = require("jsonwebtoken");
const request = require("supertest");
const email = require("../utils/email");
const app = require("../server");
const db = require("../db/database");

let n = 0;
const ip = () => `198.51.100.${(++n % 250) + 1}`;
const user = { name: "Cliente Ficticio", username: "x", email: "c@example.invalid" };
const setSmtp = (on) => { process.env.SMTP_USER = on ? "u" : ""; process.env.SMTP_PASS = on ? "p" : ""; };

test("SMTP ausente: sendPasswordResetEmail lanza SMTP_NOT_CONFIGURED", async () => {
  setSmtp(false);
  await assert.rejects(email.sendPasswordResetEmail(user, "https://x.invalid/r?token=t"), /SMTP_NOT_CONFIGURED/);
  assert.equal(sentMail.length, 0);
});
test("fallo de transporte: lanza; envío correcto: entrega al destinatario", async () => {
  setSmtp(true); transportFails = true;
  await assert.rejects(email.sendPasswordResetEmail(user, "https://x.invalid/r?token=t"), /transport down/);
  transportFails = false;
  await email.sendPasswordResetEmail(user, "https://x.invalid/r?token=t");
  assert.equal(sentMail.length, 1);
  assert.equal(sentMail[0].to, user.email);
  setSmtp(false);
});

function activate() {
  const cid = db.prepare("INSERT INTO clients (name, company, glv_code, email, active, kyc_status) VALUES (?,?,?,?,0,'COMPLIANCE_APPROVED')")
    .run("Cliente Inv", "Cliente Inv", `GLV-CL-2026-8${String(++n).padStart(5, "0")}`, `inv${n}@example.invalid`).lastInsertRowid;
  const uid = db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES (?, 'x', 'COMPLIANCE', ?, ?, 1, (SELECT id FROM organizations WHERE code='GLV'))")
    .run(`comp_inv${n}`, "comp", `comp${n}@example.invalid`).lastInsertRowid;
  const c = `glv_token=${jwt.sign({ id: uid, username: `comp_inv${n}`, role: "COMPLIANCE" }, process.env.JWT_SECRET, { expiresIn: "1h" })}`;
  const go = () => request(app).patch(`/clients/${cid}/kyc-status`).set("X-Forwarded-For", ip()).set("Cookie", c).send({ kyc_status: "ACTIVE_CLIENT" });
  return { cid, go };
}
const tokens = () => db.prepare("SELECT COUNT(*) n FROM password_reset_tokens").get().n;
const audits = (a, cid) => db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action=? AND client_id=?").get(a, cid).n;

test("activación sin SMTP: invitación pendiente, auditada, sin token vivo, cliente activado", async () => {
  setSmtp(false);
  const { cid, go } = activate(); const before = tokens();
  const r = await go();
  assert.equal(r.status, 200);
  assert.equal(r.body.portal_invitation.sent, false);
  assert.equal(r.body.portal_invitation.pending, true);
  assert.equal(audits("CLIENT_PORTAL_INVITATION_PENDING", cid), 1);
  assert.equal(audits("CLIENT_PORTAL_INVITATION_SENT", cid), 0);
  assert.equal(tokens(), before);
  assert.equal(db.prepare("SELECT active FROM clients WHERE id=?").get(cid).active, 1);
});
test("activación con transporte caído: pendiente; con SMTP correcto: sent:true sin contraseña", async () => {
  setSmtp(true); transportFails = true;
  let t = activate(); let r = await t.go();
  assert.equal(r.body.portal_invitation.sent, false);
  assert.equal(r.body.portal_invitation.pending, true);
  assert.equal(audits("CLIENT_PORTAL_INVITATION_PENDING", t.cid), 1);
  transportFails = false; sentMail.length = 0;
  t = activate(); r = await t.go();
  assert.equal(r.body.portal_invitation.sent, true);
  assert.equal(sentMail.length, 1);
  assert.match(sentMail[0].html, /reset-password\?token=/);
  assert.equal(audits("CLIENT_PORTAL_INVITATION_SENT", t.cid), 1);
  setSmtp(false);
});
test("forgot-password sigue antienumeración sin SMTP: misma respuesta para correo existente e inexistente", async () => {
  setSmtp(false);
  db.prepare("INSERT INTO users (username, password, role, name, email, active, organization_id) VALUES ('rec_u','x','AGENTE','rec','rec@example.invalid',1, (SELECT id FROM organizations WHERE code='GLV'))").run();
  const a = await request(app).post("/auth/forgot-password").set("X-Forwarded-For", ip()).send({ email: "rec@example.invalid" });
  const b = await request(app).post("/auth/forgot-password").set("X-Forwarded-For", ip()).send({ email: "nadie@example.invalid" });
  assert.equal(a.status, b.status);
  assert.deepEqual(a.body, b.body);
});
