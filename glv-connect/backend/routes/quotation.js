"use strict";
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const consecutivo = require("../services/consecutivo");
const { ipDeLaPeticion, topeLimite, corrimiento } = require("./_helpers");
const { sendQuoteNotification } = require("../utils/email");
const { authenticate }  = require("../middleware/auth");
const { requireLevel }  = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { rateLimit }     = require("../middleware/rateLimiter");

const quoteLimiter = rateLimit(15 * 60 * 1000, 10, "cotizacion-publica");

const COT_TYPES = ["quote", "sheep", "eggs", "catalog", "home"];
const PRV_TYPES = ["supplier", "service", "other"];
const ALL_TYPES = [...COT_TYPES, ...PRV_TYPES];

function pick(fields, ...keys) {
  for (const k of keys) {
    const v = fields[k];
    if (v && String(v).trim()) return String(v).trim().slice(0, 500);
  }
  return "";
}

function generateCode(prefix) {
  // GOS-64 · El año de la serie, del día de la OPERACIÓN y no del reloj del
  // proceso. En UTC, el 31 de diciembre después de las 19:00 de Bogotá el
  // reloj ya dice el año entrante: el consecutivo saldría en la serie del año
  // que viene y la que cierra quedaría con un hueco que nadie puede explicar.
  const year = consecutivo.anioDeLaSerie();
  const base = `GLV-${prefix}-${year}-`;
  const last = db.prepare(
    "SELECT glv_code FROM cotizacion_leads WHERE glv_code LIKE ? ORDER BY glv_code DESC LIMIT 1"
  ).get(base + "%");
  let seq = 1;
  if (last) {
    const n = parseInt((last.glv_code || "").split("-").pop(), 10);
    if (!isNaN(n)) seq = n + 1;
  }
  let code, tries = 0;
  do {
    code = base + String(seq).padStart(6, "0");
    if (!db.prepare("SELECT id FROM cotizacion_leads WHERE glv_code=?").get(code)) break;
    seq++;
  } while (++tries < 100);
  return code;
}

// ─── POST /cotizacion/request  — public, no auth ──────────────────────────────
router.post("/request", quoteLimiter, (req, res) => {
  try {
    const { form_type, fields = {} } = req.body || {};

    if (!ALL_TYPES.includes(form_type)) {
      return res.status(400).json({ ok: false, error: "INVALID_FORM_TYPE" });
    }
    if (typeof fields !== "object" || Array.isArray(fields)) {
      return res.status(400).json({ ok: false, error: "INVALID_FIELDS" });
    }

    const ip = ipDeLaPeticion(req);

    const nombre  = pick(fields, "gn_n","ov_nombre","eg_nombre","m_n","nombre","p_rep","sv_rep","ot_rep");
    const empresa = pick(fields, "gn_e","ov_empresa","eg_empresa","m_e","empresa","p_empresa","sv_empresa","ot_empresa");
    const email   = pick(fields, "gn_em","ov_email","eg_email","m_em","email","p_email","sv_email","ot_email");
    const telefono = pick(fields, "gn_t","ov_tel","eg_tel","m_t","telefono","p_tel","sv_tel","ot_tel");
    const pais    = pick(fields, "gn_pa","ov_pais","eg_pais","m_d","destino","p_pais","sv_pais","ot_pais");
    const division = pick(fields, "gn_d","gn_division","_summary","_product","mensaje","p_productos","sv_desc","ot_descripcion").slice(0, 2000);
    const agente  = pick(fields, "gn_agent","ov_agent","eg_agent");

    if (!email || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) {
      return res.status(400).json({ ok: false, error: "INVALID_EMAIL" });
    }
    if (!empresa && !nombre) {
      return res.status(400).json({ ok: false, error: "REQUIRED_FIELDS" });
    }

    const prefix = PRV_TYPES.includes(form_type) ? "PRV" : "COT";

    const glvCode = db.transaction(() => {
      const code = generateCode(prefix);
      db.prepare(`
        INSERT INTO cotizacion_leads
          (glv_code, form_type, nombre, empresa, email, telefono, pais, division, agente, campos_json, ip)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(code, form_type, nombre, empresa, email, telefono, pais, division, agente, JSON.stringify(fields), ip);

      // ─── GOS-235 · ESTA TAREA NACE SIN EMPRESA, Y ES A PROPÓSITO ─────────
      //
      // Es un formulario PÚBLICO: no hay usuario autenticado, así que no hay
      // de quién derivar la empresa. Las otras tareas del sistema la heredan
      // de su autor o de su operación; ésta no tiene ni una ni otra.
      //
      // ALCANCE GLOBAL A PROPOSITO: lead-publico-sin-dueno
      //
      // Escribirle una empresa sería INVENTAR a quién le corresponde el
      // negocio, y de eso depende quién lo atiende y quién lo cobra. La tarea
      // queda sin empresa, se ve en las tres listas MARCADA como no atribuida
      // —GOS-234— y la toma quien corresponda. Eso es lo que hace un lead
      // público: llega al grupo, no a una empresa.
      //
      // A quién debería asignarse por omisión es una decisión del dueño, no
      // mía: está en la cola de preguntas abiertas.
      db.prepare(`
        INSERT INTO tasks (title, description, priority, status, assigned_to, created_by, organization_id)
        VALUES (?, ?, 'high', 'pending', NULL, NULL, NULL)
      `).run(
        `${code} — ${empresa || nombre}`,
        `${prefix === "PRV" ? "Registro proveedor" : "Solicitud de cotización"} recibida por formulario ${form_type}.\nEmail: ${email}\nPaís: ${pais}${division ? "\n" + division.slice(0, 300) : ""}`
      );

      return code;
    })();

    // Email notifications — non-blocking, failure doesn't reject the response
    sendQuoteNotification(email, glvCode, empresa || nombre, form_type, fields).catch(() => {});

    return res.json({ ok: true, code: glvCode, mailStatus: "SENT", state: "RECIBIDO" });
  } catch (e) {
    console.error("[POST /cotizacion/request]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GET /cotizacion/leads  — requires auth level 50 (comercial / compliance) ─
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
const verCotiz = requirePermOrLevel("quote-leads", "VER", 50);
const editarCotiz = requirePermOrLevel("quote-leads", "EDITAR", 50);

router.get("/leads", authenticate, verCotiz, (req, res) => {
  try {
    const { estado, form_type, limit = 50, offset = 0 } = req.query;
    let q = "SELECT * FROM cotizacion_leads WHERE 1=1";
    const params = [];
    if (estado)    { q += " AND estado = ?";    params.push(estado); }
    if (form_type) { q += " AND form_type = ?"; params.push(form_type); }
    q += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    // ─── GOS-138 · `?limit=abc` devolvía 500 ───────────────────────────────
    //
    // `Number("abc")` da NaN, y better-sqlite3 rechaza NaN como parámetro, así
    // que la consulta reventaba y el try/catch lo devolvía como «error interno»
    // de algo que es un dato mal escrito: eso es 400, no 500.
    //
    // Es el defecto 20 de la auditoría —cerrado en nueve endpoints— y este
    // quedó fuera porque el arnés compartido NO MONTABA esta ruta. Lo encontró
    // la prueba de límites el primer día que la montó, sin tocar la prueba.
    //
    // `topeLimite` y `corrimiento` ya existían en `routes/_helpers.js`: no hay
    // regla nueva, había una ruta que no las usaba.
    params.push(topeLimite(limit), corrimiento(offset));
    return res.json({ ok: true, leads: db.prepare(q).all(...params) });
  } catch (e) {
    console.error("[GET /cotizacion/leads]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── PATCH /cotizacion/leads/:id/estado  — update lead estado ─────────────────
router.patch("/leads/:id/estado", authenticate, editarCotiz, (req, res) => {
  try {
    const VALID = ["NUEVO", "EN_REVISION", "RESPONDIDO", "DESCARTADO"];
    const { estado } = req.body || {};
    if (!VALID.includes(estado)) {
      return res.status(400).json({ ok: false, error: "INVALID_ESTADO", valid: VALID });
    }
    const lead = db.prepare("SELECT id FROM cotizacion_leads WHERE id = ?").get(req.params.id);
    if (!lead) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    db.prepare("UPDATE cotizacion_leads SET estado = ?, updated_at = datetime('now') WHERE id = ?")
      .run(estado, req.params.id);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PATCH /cotizacion/leads]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
