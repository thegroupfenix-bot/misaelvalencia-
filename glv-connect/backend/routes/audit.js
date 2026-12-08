"use strict";
const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");

const router = express.Router();
// Minimum level: AUDIT (55). Covers AUDIT, COMPLIANCE, ACCOUNTING, TREASURY, CFO, directors, admins.
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// La guarda es de router, no de endpoint: vale para todo lo que cuelgue de
// /audit. Conceder la funcion de auditoria ahora abre el registro sin tener
// que subirle el nivel de rol a un auditor, que es lo que habia que hacer
// antes y arrastraba consigo todo lo demas que el nivel 55 concede.
const verAuditoria = requirePermOrLevel("audit", "VER", 55);

router.use(authenticate, verAuditoria);

const MAX_LIMIT = 500;

router.get("/", (req, res) => {
  try {
    const rawLimit  = parseInt(req.query.limit,  10);
    const rawOffset = parseInt(req.query.offset, 10);
    const limit  = (!rawLimit  || rawLimit  < 1) ? 100 : Math.min(rawLimit,  MAX_LIMIT);
    const offset = (!rawOffset || rawOffset < 0) ? 0   : rawOffset;

    // ─── GOS-47 · La bitácora también tiene dueño ───────────────────────────
    //
    // EL DEFECTO
    //
    // Esto era `SELECT * FROM audit_log` sin ninguna condición de
    // organización, y la puerta de este router es nivel 55. Cualquier auditor
    // de una empresa del grupo leía y FILTRABA el rastro de las otras: quién
    // creó qué cliente, a quién se le concedió qué permiso, qué documento se
    // anuló y cuándo. Es el inventario de la operación ajena, con buscador.
    //
    // La detectora de aislamiento no podía verlo: su regla es «las tablas con
    // alcance llevan organization_id en el SQL», y `audit_log` no tenía la
    // columna, así que nunca entró a la lista. El punto ciego era la ausencia
    // de la columna, no la consulta.
    //
    // FALLA CERRADO
    //
    // `scope` devuelve `ok: false` cuando no puede determinar la organización,
    // y eso quiere decir «no se devuelve nada», nunca «se devuelve todo». Es
    // la misma disciplina del resto del sistema.
    const alcance = tenant.scope(req.user);
    if (!alcance.ok) {
      return res.status(403).json({ error: alcance.error, detail: alcance.detail });
    }

    const conditions = [];
    const params     = [];

    // `crossOrg` y no `platformOperator`: es la clave que `scope` devuelve de
    // verdad. Lo escribí mal en GOS-47 y el efecto era silencioso y al revés de
    // lo que se ve a simple vista: el operador de plataforma —el único que SÍ
    // puede cruzar la frontera— quedaba acotado a su propia empresa, y por
    // tanto era el único que no podía auditar el grupo completo.
    //
    // No lo cazó ninguna de mis pruebas de GOS-47 porque todas ejercitaban el
    // filtro por empresa, que es el defecto que estaba cerrando, y ninguna
    // ejercitaba el camino del operador. Lo encontró una prueba de las rutas de
    // organizaciones, donde el mismo error hizo que el operador no pudiera
    // crear una empresa.
    if (!alcance.crossOrg) {
      // LAS FILAS VIEJAS QUEDAN FUERA, Y ES A PROPÓSITO
      //
      // Lo escrito antes de que existiera la columna tiene `organization_id`
      // en NULL, y no se puede atribuir hacia atrás sin inventar: el
      // `username` no dice de qué empresa era la operación, y un usuario pudo
      // haber cambiado de organización. Rellenarlas adivinando sería falsear
      // una bitácora, que es justo lo que una bitácora no puede permitirse.
      //
      // Así que las ve solo quien está marcado como operador de plataforma,
      // que es el único que ya podía cruzar la frontera. No se pierden, no se
      // falsean y no se filtran. Lo mismo vale para las acciones del portal
      // público y del sistema, que no tienen usuario y por tanto no tienen
      // organización a la que pertenecer.
      conditions.push("organization_id IS ?");
      params.push(alcance.organizationId ?? null);
    }

    // Optional filters — only COMPLIANCE+ (65) may filter by user/action to prevent
    // lower-level auditors from fishing through other users' activity.
    if ((ROLE_LEVEL[req.user.role] || 0) >= 65) {
      if (req.query.username) { conditions.push("username = ?");       params.push(req.query.username); }
      if (req.query.action)   { conditions.push("action LIKE ?");      params.push(`%${req.query.action}%`); }
      if (req.query.doc_id)   { conditions.push("doc_id = ?");         params.push(req.query.doc_id); }
      if (req.query.from)     { conditions.push("ts >= ?");            params.push(req.query.from); }
      if (req.query.to)       { conditions.push("ts <= ?");            params.push(req.query.to); }
    }

    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
    const rows  = db.prepare(
      `SELECT * FROM audit_log ${where} ORDER BY ts DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);

    const total = db.prepare(
      `SELECT COUNT(*) AS c FROM audit_log ${where}`
    ).get(...params).c;

    res.json({ rows, total, limit, offset });
  } catch (e) {
    console.error("[audit] error:", e.message);
    res.status(500).json({ error: "Error interno" });
  }
});

module.exports = router;
