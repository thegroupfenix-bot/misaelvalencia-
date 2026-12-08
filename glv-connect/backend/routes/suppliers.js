"use strict";
/**
 * Recepción de solicitudes de proveedor (supplier/service/other) enviadas por el puente Apps Script.
 *  - POST /suppliers/intake        (puente; X-GLV-Bridge-Key, fail-closed con SUPPLIER_BRIDGE_SECRET >= 32 caracteres)
 *  - GET  /suppliers/applications  (COMPLIANCE 65+; sin datos personales del formulario)
 * Registrar una solicitud NO aprueba, activa ni crea un usuario/proveedor: queda en PENDING_REVIEW.
 * Idempotente por glv_code y retry_id: contenido idéntico → 200 duplicate; contenido distinto → 409.
 */
const express = require("express");
const crypto = require("crypto");
const db = require("../db/database");
const { ipDeLaPeticion, bitacora, organizacionPropia } = require("./_helpers");
const pii = require("../utils/piiCrypto");
const { authenticate } = require("../middleware/auth");
const { requireLevel } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { rateLimit } = require("../middleware/rateLimiter");

const router = express.Router();
const limiter = rateLimit(15 * 60 * 1000, 60);
const IS_PROD = (process.env.NODE_ENV || "").toLowerCase() === "production";
const KINDS = ["supplier", "service", "other"];
const MAX_BODY = 50 * 1024;

db.exec(`
  CREATE TABLE IF NOT EXISTS supplier_applications (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    glv_code     TEXT NOT NULL UNIQUE,
    retry_id     TEXT NOT NULL UNIQUE,
    kind         TEXT NOT NULL,
    company      TEXT NOT NULL,
    email        TEXT NOT NULL,
    country      TEXT,
    payload_hash TEXT NOT NULL,
    data         TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    received_at  TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    receipts     INTEGER NOT NULL DEFAULT 1
  );
`);

const sha = (v) => crypto.createHash("sha256").update(String(v)).digest();
function bridgeAuth(req, res, next) {
  const secret = process.env.SUPPLIER_BRIDGE_SECRET || "";
  const provided = req.headers["x-glv-bridge-key"];
  const ok = secret.length >= 32 && typeof provided === "string" && crypto.timingSafeEqual(sha(secret), sha(provided));
  if (!ok) return res.status(401).json({ error: "No autorizado." });
  next();
}

router.post("/intake", limiter, bridgeAuth, (req, res) => {
  try {
    const b = req.body || {};
    const raw = JSON.stringify(b);
    if (raw.length > MAX_BODY) return res.status(413).json({ error: "Payload excede el tamaño máximo permitido." });
    // GOS-31 · La misma guarda, ahora en un solo sitio. Tres rutas la tenían
    // escrita a mano y otras tres no la tenían —entre ellas la del formulario
    // público y la de la cédula escaneada—: tres copias de la misma regla es
    // exactamente cómo apareció esa diferencia.
    if (pii.bloqueaSinCifrado(res, "la postulación de proveedor")) return;
    const { glv_code, retry_id, kind, empresa, email } = b;
    const pais = typeof b.pais === "string" ? b.pais : "";
    if (!/^GLV-PRV-\d{4}-\d{6}$/.test(glv_code || "") || !/^[a-f0-9-]{36}$/.test(retry_id || "") || !KINDS.includes(kind)
      || typeof empresa !== "string" || !empresa.trim() || typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !b.form || typeof b.form !== "object") {
      return res.status(400).json({ error: "Solicitud inválida." });
    }
    const hash = crypto.createHash("sha256").update(raw).digest("hex");
    const ip = ipDeLaPeticion(req);
    let out;
    db.transaction(() => {
      const prior = db.prepare("SELECT id, payload_hash, retry_id FROM supplier_applications WHERE glv_code = ? OR retry_id = ?").get(glv_code, retry_id);
      if (prior) {
        if (prior.payload_hash !== hash) { out = { status: 409, body: { error: "Conflicto: el GLV o el identificador ya existen con otro contenido." } }; return; }
        db.prepare("UPDATE supplier_applications SET last_seen_at = datetime('now'), receipts = receipts + 1 WHERE id = ?").run(prior.id);
        out = { status: 200, body: { ok: true, duplicate: true, id: prior.id, glv_code, status: "PENDING_REVIEW" } };
        return;
      }
      const data = pii.isConfigured() ? pii.encrypt(raw) : raw;
      const id = db.prepare(`INSERT INTO supplier_applications (glv_code, retry_id, kind, company, email, country, payload_hash, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(glv_code, retry_id, kind, empresa.trim().slice(0, 200), email.toLowerCase(), pais.slice(0, 100), hash, data).lastInsertRowid;
      bitacora(req, {
        action: 'SUPPLIER_APPLICATION_RECEIVED',
        username: 'WEB_PORTAL',
        docId: glv_code,
        ip: ip,
        // GOS-47 · Entró por el sitio público de GLV, así que es de GLV.
        organizationId: organizacionPropia()
      });
      const user = db.prepare("SELECT id FROM users WHERE role = 'COMPLIANCE' AND active = 1 ORDER BY id LIMIT 1").get();
      db.prepare("INSERT INTO tasks (title, description, priority, assigned_to, created_by, status) VALUES (?, ?, 'medium', ?, ?, 'pending')")
        .run(`SUPPLIER REVIEW REQUIRED — ${glv_code}`, `Solicitud de proveedor recibida (${kind}). Pendiente de revisión; no implica aprobación.`, user ? user.id : null, user ? user.id : null);
      out = { status: 201, body: { ok: true, id, glv_code, status: "PENDING_REVIEW" } };
    }).immediate();
    return res.status(out.status).json(out.body);
  } catch (e) {
    console.error("[POST /suppliers/intake]", e.message);
    return res.status(500).json({ error: "Error interno." });
  }
});

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// Las postulaciones de proveedor viven bajo el modulo de clientes, que es
// donde esta su permiso declarado. No se renombro nada.
const verPostul = requirePermOrLevel("clients", "VER", 65);

router.get("/applications", authenticate, verPostul, (req, res) => {
  try {
    res.json(db.prepare(`SELECT id, glv_code, kind, company, country, status, received_at, last_seen_at, receipts
      FROM supplier_applications ORDER BY received_at DESC LIMIT 500`).all());
  } catch (e) {
    console.error("[GET /suppliers/applications]", e.message);
    res.status(500).json({ error: "Error recuperando solicitudes." });
  }
});

module.exports = router;
