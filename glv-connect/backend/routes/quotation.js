"use strict";
/**
 * Ruta pública directa de los formularios (cotización y proveedor): POST /cotizacion/request.
 * Escribe en las MISMAS tablas que el puente de Apps Script y que lee GOS (quote_leads → /quotes/leads,
 * supplier_applications → /suppliers/applications), con el mismo receptor idempotente. No existe otra tabla ni otra vista:
 * la consulta y la asignación de agente se hacen únicamente en /quotes/* y /suppliers/*.
 * Idempotente por retry_id (el navegador lo genera una vez por envío): repetir devuelve el mismo código sin duplicar ni reenviar correos.
 */
const crypto  = require("crypto");
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { sendQuoteNotification } = require("../utils/email");
const { rateLimit } = require("../middleware/rateLimiter");
const { receivePublic } = require("../utils/formIntake");

const quoteLimiter = rateLimit(15 * 60 * 1000, 30);
const FORM_TYPES = ["quote", "sheep", "eggs", "catalog", "home", "supplier", "service", "other"];
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

router.post("/request", quoteLimiter, (req, res) => {
  try {
    const { form_type, fields, retry_id } = req.body || {};
    if (!FORM_TYPES.includes(form_type)) return res.status(400).json({ ok: false, error: "INVALID_FORM_TYPE" });
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return res.status(400).json({ ok: false, error: "INVALID_FIELDS" });
    if (retry_id !== undefined && !/^[a-f0-9-]{36}$/.test(String(retry_id))) return res.status(400).json({ ok: false, error: "INVALID_RETRY_ID" });
    const ip = (req.headers["x-forwarded-for"] || req.ip || "").toString().split(",")[0].trim();
    const source = String(req.headers.origin || "").slice(0, 200);

    const r = receivePublic(db, form_type, fields, retry_id || crypto.randomUUID(), ip, source);
    if (r.status === 400) return res.status(400).json({ ok: false, error: !EMAIL_RE.test(r.email || "") ? "INVALID_EMAIL" : "REQUIRED_FIELDS" });
    if (r.status === 409) return res.status(409).json({ ok: false, error: "RETRY_CONFLICT" });
    if (r.status !== 200 && r.status !== 201) return res.status(r.status === 503 ? 503 : 500).json({ ok: false, error: "SERVICE_ERROR" });

    // Aviso por correo: solo en la primera recepción, sin bloquear ni invalidar el guardado.
    const smtp = !!(process.env.SMTP_USER && process.env.SMTP_PASS);
    if (r.created && smtp) {
      sendQuoteNotification(r.email, r.code, r.empresa, form_type, fields).catch((e) => console.error("[cotizacion/request] correo:", e.message));
    }
    return res.json({ ok: true, code: r.code, duplicate: r.status === 200 || undefined, mailStatus: r.created ? (smtp ? "QUEUED" : "NOT_CONFIGURED") : "ALREADY_SENT", state: "RECIBIDO" });
  } catch (e) {
    console.error("[POST /cotizacion/request]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
