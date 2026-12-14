"use strict";
/**
 * Leads de cotización (quote/sheep/eggs/catalog/home) enviados por el puente Apps Script.
 *  - POST /quotes/intake                    (puente; X-GLV-Bridge-Key, fail-closed con QUOTE_BRIDGE_SECRET >= 32 caracteres)
 *  - GET  /quotes/leads?q=&status=&kind=    (COMPLIANCE 65+; sin correo ni teléfono)
 *  - GET  /quotes/agents                    (COMMERCIAL_DIRECTOR 70+; agentes activos para asignar)
 *  - GET  /quotes/leads/:id                 (COMMERCIAL_DIRECTOR 70+; datos de contacto descifrados)
 *  - PATCH /quotes/leads/:id/assign         (COMMERCIAL_DIRECTOR 70+; asignación MANUAL; notifica al agente)
 *  - POST /quotes/leads/:id/notify-agent    (COMMERCIAL_DIRECTOR 70+; reintenta un aviso PENDING/FAILED)
 * Un lead nace SIEMPRE sin agente (UNASSIGNED). Nunca se asigna automáticamente ni se exige al visitante elegir agente.
 * Idempotente por glv_code y retry_id: contenido idéntico → 200 duplicate; contenido distinto → 409.
 * El estado del aviso al agente dice "ACCEPTED" cuando el servidor SMTP aceptó el mensaje; no prueba entrega en el buzón.
 */
const express = require("express");
const { registrarSilencio } = require("../utils/silencios");
const crypto = require("crypto");
const db = require("../db/database");
const { ipDeLaPeticion, bitacora, organizacionPropia } = require("./_helpers");
const pii = require("../utils/piiCrypto");
const { authenticate } = require("../middleware/auth");
const tenant = require("../services/tenantScope");
const { requireLevel } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { rateLimit } = require("../middleware/rateLimiter");
const mailer = require("../utils/email");

const router = express.Router();
const limiter = rateLimit(15 * 60 * 1000, 120, "cotizaciones");
const IS_PROD = (process.env.NODE_ENV || "").toLowerCase() === "production";
const KINDS = ["quote", "sheep", "eggs", "catalog", "home"];
const AGENT_ROLES = ["AGENTE", "COMMERCIAL_AGENT"];
const MAX_BODY = 50 * 1024;

// GOS-271 · El DDL de este archivo se movió a `db/schema/quoteLeads.js`.
// Una tabla creada al requerir una ruta solo existe si la ruta se monta, y
// ningún módulo de esquema puede tener una llave foránea hacia ella.

const sha = (v) => crypto.createHash("sha256").update(String(v)).digest();
function bridgeAuth(req, res, next) {
  const secret = process.env.QUOTE_BRIDGE_SECRET || "";
  const provided = req.headers["x-glv-bridge-key"];
  const ok = secret.length >= 32 && typeof provided === "string" && crypto.timingSafeEqual(sha(secret), sha(provided));
  if (!ok) return res.status(401).json({ error: "No autorizado." });
  next();
}
// JSON canónico (claves ordenadas): el hash no depende del orden de las claves del emisor.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

router.post("/intake", limiter, bridgeAuth, (req, res) => {
  try {
    const b = req.body || {};
    const raw = JSON.stringify(b);
    if (raw.length > MAX_BODY) return res.status(413).json({ error: "Payload excede el tamaño máximo permitido." });
    // GOS-31 · La misma guarda, ahora en un solo sitio. Tres rutas la tenían
    // escrita a mano y otras tres no la tenían —entre ellas la del formulario
    // público y la de la cédula escaneada—: tres copias de la misma regla es
    // exactamente cómo apareció esa diferencia.
    if (pii.bloqueaSinCifrado(res, "la cotización entrante")) return;
    const { glv_code, retry_id, kind } = b;
    const empresa = text(b.empresa, 200), email = text(b.email, 254).toLowerCase();
    if (!/^GLV-COT-\d{4}-\d{6}$/.test(glv_code || "") || !/^[a-f0-9-]{36}$/.test(retry_id || "") || !KINDS.includes(kind)
      || !empresa || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !b.form || typeof b.form !== "object" || Array.isArray(b.form)) {
      return res.status(400).json({ error: "Solicitud inválida." });
    }
    const utm = {};
    if (b.utm && typeof b.utm === "object" && !Array.isArray(b.utm)) {
      for (const k of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) if (typeof b.utm[k] === "string" && b.utm[k]) utm[k] = b.utm[k].slice(0, 200);
    }
    const hash = crypto.createHash("sha256").update(canonical(b)).digest("hex");
    const ip = ipDeLaPeticion(req);
    let out;
    db.transaction(() => {
      const prior = db.prepare("SELECT id, payload_hash, glv_code, retry_id, lead_status FROM quote_leads WHERE glv_code = ? OR retry_id = ?").get(glv_code, retry_id);
      if (prior) {
        if (prior.payload_hash !== hash || prior.glv_code !== glv_code || prior.retry_id !== retry_id) {
          out = { status: 409, body: { error: "Conflicto: el GLV o el identificador ya existen con otro contenido." } };
          return;
        }
        db.prepare("UPDATE quote_leads SET last_seen_at = datetime('now'), receipts = receipts + 1 WHERE id = ?").run(prior.id);
        out = { status: 200, body: { ok: true, duplicate: true, id: prior.id, glv_code, lead_status: prior.lead_status } };
        return;
      }
      // ─── GOS-300 · LO QUE SE CIFRA Y LO QUE NO, DICHO SIN ADORNOS ────────
      //
      // `data` guarda el formulario entero CIFRADO, y arriba la ruta se niega a
      // recibir el lead si no hay clave —`bloqueaSinCifrado`—. O sea que el
      // sistema trata esto como dato personal y bloquea sin la llave.
      //
      // PERO `contact_name`, `email` y `phone` se guardan EN CLARO en sus
      // propias columnas, con los mismos valores que van dentro del blob. Para
      // esos tres campos el cifrado no protege nada: quien lea la tabla tiene
      // el nombre, el correo y el teléfono de cada prospecto.
      //
      // No es un descuido sin motivo: esas columnas son las que permiten
      // LISTAR y BUSCAR leads, y un blob cifrado no se puede buscar. Es el
      // intercambio clásico, y está tomado sin decirlo.
      //
      // NO LO RESUELVO ACÁ, y el motivo es que las dos salidas cambian cosas
      // distintas: cifrarlos rompe la búsqueda y la lista de leads; dejarlos
      // así exige aceptar que la guarda de arriba no protege estos tres
      // campos. Cuál se quiere es del dueño —queda como P47—. Lo que sí se
      // hace es que nadie vuelva a leer este código creyendo que el lead
      // entero está protegido.
      const data = pii.isConfigured() ? pii.encrypt(raw) : raw;
      const id = db.prepare(`INSERT INTO quote_leads
        (glv_code, retry_id, kind, company, contact_name, email, phone, destination, product, quantity, source, utm, payload_hash, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        glv_code, retry_id, kind, empresa, text(b.contacto, 200), email, text(b.tel, 80), text(b.destino, 200),
        text(b.producto, 300), text(b.cantidad, 120), text(b.source, 200), Object.keys(utm).length ? JSON.stringify(utm) : null, hash, data
      ).lastInsertRowid;
      bitacora(req, { action: 'QUOTE_LEAD_RECEIVED', username: 'WEB_PORTAL', docId: glv_code, ip: ip, organizationId: organizacionPropia() });
      // ALCANCE GLOBAL A PROPOSITO: mismo caso de la PREGUNTA 12 —a quién
      // avisarle por cargo—. Distinto de `GET /quotes/agents`, que SÍ se acotó
      // en GOS-165: esa lista es para ASIGNAR y si sale vacía la pantalla lo
      // muestra; esta es para AVISAR y si sale vacía el aviso desaparece en
      // silencio. Y este lead entra por el portal web, sin usuario: no hay de
      // quién deducir la empresa.
      const mgr = db.prepare("SELECT id FROM users WHERE role IN ('COMMERCIAL_MANAGER','COMMERCIAL_DIRECTOR') AND active = 1 ORDER BY id LIMIT 1").get();
      // GOS-287 · LA TAREA SE ESTAMPA CON LA EMPRESA DE QUIEN LA VA A ATENDER.
      //
      // `tasks` está registrada como tabla acotada, así que una tarea con
      // empresa NULA no la ve NINGUNA consulta acotada —medido: ni su propio
      // destinatario—. O sea que esta tarea de aviso caía en el vacío, que es
      // exactamente lo que el comentario de arriba teme, por otro motivo del que
      // describe.
      //
      // Se deduce del DESTINATARIO, no se inventa: la tarea es de la empresa de
      // quien tiene que hacerla. Eso no decide la PREGUNTA 12 —a quién avisarle
      // por cargo sigue abierto— ni cambia a quién se le asigna.
      //
      // Si no hay destinatario, la tarea queda sin empresa y por tanto invisible.
      // Eso no se puede resolver acá sin inventar una empresa, así que se CUENTA
      // en vez de perderse: `silencios` lo suma y la prueba del arranque exige
      // que la lista esté vacía tras operaciones reales.
      if (!mgr) registrarSilencio("tarea de aviso sin destinatario (routes/quotes.js)",
        "no hay el gerente comercial activo: la tarea queda sin empresa y no la ve ninguna consulta acotada");
      db.prepare(`INSERT INTO tasks
          (title, description, priority, assigned_to, created_by, status, organization_id)
        VALUES (?, ?, 'medium', ?, ?, 'pending',
                (SELECT organization_id FROM users WHERE id = ?))`)
        .run(`QUOTE LEAD — ASIGNAR AGENTE — ${glv_code}`, "Solicitud de cotización recibida sin agente. Asignación manual pendiente; sin datos personales en esta tarea.", mgr ? mgr.id : null, mgr ? mgr.id : null, mgr ? mgr.id : null);
      out = { status: 201, body: { ok: true, id, glv_code, lead_status: "UNASSIGNED" } };
    }).immediate();
    return res.status(out.status).json(out.body);
  } catch (e) {
    console.error("[POST /quotes/intake]", e.message);
    return res.status(500).json({ error: "Error interno." });
  }
});

router.use(authenticate);

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// POST /intake no se migra: entra por bridgeAuth, sin usuario del sistema.
// Es la puerta publica del formulario y no hay a quien preguntarle funciones.
const verLeads = requirePermOrLevel("quote-leads", "VER_LEADS", 65);
const verDetalle = requirePermOrLevel("quote-leads", "VER_DETALLE", 70);
const editarLead = requirePermOrLevel("quote-leads", "EDITAR_ASIGNACION", 70);
const notificar = requirePermOrLevel("quote-leads", "CREAR", 70);

router.get("/leads", verLeads, (req, res) => {
  try {
    const where = [], args = [];
    const q = text(req.query.q, 80), status = text(req.query.status, 20), kind = text(req.query.kind, 20);
    if (q) { where.push("(glv_code LIKE ? OR company LIKE ?)"); args.push(`%${q}%`, `%${q}%`); }
    if (["UNASSIGNED", "ASSIGNED", "CONTACTED", "QUALIFIED", "ARCHIVED"].includes(status)) { where.push("lead_status = ?"); args.push(status); }
    if (KINDS.includes(kind)) { where.push("kind = ?"); args.push(kind); }
    // Listado sin correo ni teléfono; la empresa se muestra para identificar la solicitud. El detalle (70+) trae contacto.
    res.json(db.prepare(`SELECT id, glv_code, kind, company, destination, product, quantity, source, lead_status, assigned_agent,
      agent_notify_state, agent_notify_attempts, received_at, last_seen_at, receipts FROM quote_leads
      ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY received_at DESC, id DESC LIMIT 500`).all(...args));
  } catch (e) {
    console.error("[GET /quotes/leads]", e.message);
    res.status(500).json({ error: "Error recuperando leads." });
  }
});

// Agentes comerciales activos para la asignación manual (solo id, nombre y si tienen correo corporativo).
router.get("/agents", verDetalle, (req, res) => {
  try {
    // ─── GOS-165 · Acotado por empresa ─────────────────────────────────────
    //
    // Esta lista es para ASIGNAR un lead a un agente comercial, y traía a los
    // agentes de las tres empresas: se podía asignar un lead de una empresa a
    // un comercial de otra.
    //
    // Es distinta de las seis consultas que buscan a quién AVISARLE por cargo
    // —esas son la pregunta 12 del dueño, porque acotarlas puede dejar un aviso
    // sin destinatario—. Acá, si la empresa no tiene agentes, la lista sale
    // vacía y la pantalla lo muestra: no hay nada que se pierda en silencio.
    const alc = tenant.scope(req.user);
    if (!alc.ok) {
      return res.status(403).json({ ok: false, error: alc.error, detail: alc.detail });
    }
    const fAg = tenant.filterFor(req.user);
    const marks = AGENT_ROLES.map(() => "?").join(",");
    res.json(db.prepare(`SELECT id, name, username, CASE WHEN email IS NULL OR email = '' THEN 0 ELSE 1 END AS has_email
      FROM users WHERE active = 1 AND role IN (${marks}) AND ${fAg.sql || "1=1"}
      ORDER BY name`).all(...AGENT_ROLES, ...(fAg.args || [])));
  } catch (e) {
    console.error("[GET /quotes/agents]", e.message);
    res.status(500).json({ error: "Error recuperando agentes." });
  }
});

router.get("/leads/:id", verDetalle, (req, res) => {
  try {
    const lead = db.prepare("SELECT * FROM quote_leads WHERE id = ?").get(req.params.id);
    if (!lead) return res.status(404).json({ error: "Lead no encontrado." });
    delete lead.data; delete lead.payload_hash;
    res.json(lead);
  } catch (e) {
    console.error("[GET /quotes/leads/:id]", e.message);
    res.status(500).json({ error: "Error recuperando el lead." });
  }
});

// Aviso al agente asignado. Reclamo atómico (PENDING/FAILED → SENDING): dos peticiones simultáneas nunca envían dos correos.
async function notifyAgent(leadId) {
  const claim = db.prepare(`UPDATE quote_leads SET agent_notify_state = 'SENDING', agent_notify_attempts = agent_notify_attempts + 1
    WHERE id = ? AND assigned_agent IS NOT NULL AND agent_notify_state IN ('PENDING','FAILED')`).run(leadId);
  if (!claim.changes) return { sent: false, state: db.prepare("SELECT agent_notify_state s FROM quote_leads WHERE id = ?").get(leadId)?.s };
  const lead = db.prepare("SELECT * FROM quote_leads WHERE id = ?").get(leadId);
  // ALCANCE COMPROBADO ARRIBA: `notifyAgent` lee el agente que YA está
  // asignado al lead, y la asignación pasó por la guarda de empresa en
  // `PATCH /leads/:id/assign` (GOS-166). Acá no hay id de la petición: hay un
  // id de la base, puesto por una ruta que sí comprobó.
  const agent = db.prepare("SELECT id, name, username, email FROM users WHERE id = ? AND active = 1").get(lead.assigned_agent);
  const fail = (code) => {
    db.prepare("UPDATE quote_leads SET agent_notify_state = 'FAILED', agent_notify_error = ? WHERE id = ? AND agent_notify_for IS ?").run(code, leadId, lead.agent_notify_for);
    return { sent: false, state: "FAILED", error: code };
  };
  if (!agent || !agent.email) return fail("AGENT_EMAIL_MISSING");
  try {
    await mailer.sendQuoteAssignmentEmail(lead, agent);
  } catch (e) {
    return fail(e && e.message === "SMTP_NOT_CONFIGURED" ? "SMTP_NOT_CONFIGURED" : "MAIL_TRANSPORT_ERROR");
  }
  // El servidor SMTP aceptó el mensaje (ACCEPTED). No se afirma entrega en el buzón.
  db.prepare("UPDATE quote_leads SET agent_notify_state = 'ACCEPTED', agent_notify_error = NULL, agent_notified_at = datetime('now') WHERE id = ? AND agent_notify_for IS ?")
    .run(leadId, lead.agent_notify_for);
  // GOS-47 · `null` y no `req`: esta función no recibe petición, la llama el
  // aviso al agente. Pasar `req` acá lanzaría ReferenceError al EVALUAR el
  // argumento, o sea antes de entrar al try/catch de la bitácora, y tumbaría
  // la asignación del lead por una línea de registro.
  //
  // Sin usuario no hay organización: la fila queda en NULL y la ve solo el
  // operador de plataforma. Es correcto, es una acción del sistema.
  bitacora(null, { action: 'QUOTE_AGENT_NOTICE_ACCEPTED', username: 'SYSTEM', docId: lead.glv_code, organizationId: organizacionPropia() });
  return { sent: true, state: "ACCEPTED" };
}

router.patch("/leads/:id/assign", editarLead, async (req, res) => {
  try {
    const agentId = Number(req.body && req.body.agent_id);
    if (!Number.isInteger(agentId) || agentId <= 0) return res.status(400).json({ error: "agent_id obligatorio." });
    // GOS-166 · El agente tiene que ser de la MISMA empresa. Asignar un lead es
    // mover trabajo comercial de una empresa a otra, y el agente ajeno queda
    // con un cliente que no es de su empresa. Medí que se podía.
    const puedeAsignar = tenant.puedeSobreUsuario(req.user?.id, agentId);
    if (!puedeAsignar.ok) {
      return res.status(400).json({ error: "El usuario no es un agente comercial activo." });
    }
    // ALCANCE COMPROBADO ARRIBA: las dos empresas ya se compararon.
    const agent = db.prepare("SELECT id, role, email FROM users WHERE id = ? AND active = 1").get(agentId);
    if (!agent || !AGENT_ROLES.includes(agent.role)) return res.status(400).json({ error: "El usuario no es un agente comercial activo." });
    if (!agent.email) return res.status(400).json({ error: "El agente no tiene correo corporativo registrado." });
    let found = true;
    db.transaction(() => {
      const lead = db.prepare("SELECT id, glv_code, assigned_agent, agent_notify_state FROM quote_leads WHERE id = ?").get(req.params.id);
      if (!lead) { found = false; return; }
      if (lead.assigned_agent === agentId && lead.agent_notify_state !== "NONE") return; // misma asignación: no reinicia el aviso
      db.prepare(`UPDATE quote_leads SET assigned_agent = ?, lead_status = 'ASSIGNED', assigned_at = datetime('now'),
        agent_notify_state = 'PENDING', agent_notify_for = ?, agent_notify_attempts = 0, agent_notify_error = NULL, agent_notified_at = NULL WHERE id = ?`)
        .run(agentId, agentId, lead.id);
      bitacora(req, {
        action: 'QUOTE_LEAD_ASSIGNED',
        username: req.user.username,
        docId: lead.glv_code,
        ip: req.ip
      });
    }).immediate();
    if (!found) return res.status(404).json({ error: "Lead no encontrado." });
    const notice = await notifyAgent(Number(req.params.id));
    const row = db.prepare("SELECT id, glv_code, lead_status, assigned_agent, agent_notify_state, agent_notify_error FROM quote_leads WHERE id = ?").get(req.params.id);
    res.json({ ok: true, ...row, notice_sent_now: notice.sent });
  } catch (e) {
    console.error("[PATCH /quotes/leads/:id/assign]", e.message);
    res.status(500).json({ error: "Error asignando el lead." });
  }
});

router.post("/leads/:id/notify-agent", notificar, async (req, res) => {
  try {
    const lead = db.prepare("SELECT id FROM quote_leads WHERE id = ?").get(req.params.id);
    if (!lead) return res.status(404).json({ error: "Lead no encontrado." });
    const notice = await notifyAgent(lead.id);
    const row = db.prepare("SELECT id, glv_code, assigned_agent, agent_notify_state, agent_notify_error, agent_notify_attempts FROM quote_leads WHERE id = ?").get(lead.id);
    res.json({ ok: true, ...row, notice_sent_now: notice.sent });
  } catch (e) {
    console.error("[POST /quotes/leads/:id/notify-agent]", e.message);
    res.status(500).json({ error: "Error reintentando el aviso." });
  }
});

module.exports = router;
module.exports.notifyAgent = notifyAgent;
