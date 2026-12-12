"use strict";
const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");

const router = express.Router();
router.use(authenticate);

const VALID_STATUSES   = new Set(["pending", "in_progress", "completed", "approved", "rejected"]);
const VALID_PRIORITIES = new Set(["low", "medium", "high", "critical"]);
const VALID_MODULES = new Set(["commercial", "operations", "logistics", "customs", "vessel_charter", "cargo_intelligence", "finance", "compliance", "audit", "media"]);

// ─── GET /tasks ───────────────────────────────────────────────────────────────
router.get("/", (req, res) => {
  try {
    const { status, priority, assigned_to, operation_id, module } = req.query;
    // El filtro de empresa va DENTRO de este literal y no concatenado después:
    // la detectora de fugas lee el texto de la consulta tal como está escrito, y
    // un `sql +=` posterior le resulta invisible. Marcó esta ruta dos veces
    // —primero por el arreglo de condiciones, después por la concatenación— y
    // las dos veces tenía razón: la guarda tiene que verse donde está la
    // consulta.
    let sql = `
      SELECT t.*,
             u.name AS assigned_name, u.username AS assigned_username,
             c.name AS creator_name
      FROM tasks t
      LEFT JOIN users u ON u.id = t.assigned_to
      LEFT JOIN users c ON c.id = t.created_by
      WHERE (? = 1 OR t.organization_id = ? OR t.organization_id IS NULL)
    `;
    // La empresa PRIMERO: es una frontera, no una concesión. El nivel decide
    // después cuánto ve DENTRO de ella.
    const emp = filtroDeEmpresa(req, "t");
    if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
    // El filtro va ESCRITO en la consulta base y no armado en el arreglo: la
    // detectora de fugas lee el TEXTO de la consulta, y un filtro interpolado
    // le resulta invisible. Marcó esta ruta y tiene razón en exigir que se vea.
    const conditions = [];
    const params = [...emp.params];

    // Users below COMPLIANCE level (65) only see tasks assigned to or created by them
    if ((ROLE_LEVEL[req.user.role] || 0) < 65) {
      conditions.push("(t.assigned_to = ? OR t.created_by = ?)");
      params.push(req.user.id, req.user.id);
    }

    if (status)       { conditions.push("t.status = ?");       params.push(status); }
    if (priority)     { conditions.push("t.priority = ?");     params.push(priority); }
    if (assigned_to)  { conditions.push("t.assigned_to = ?");  params.push(assigned_to); }
    if (operation_id) { conditions.push("t.operation_id = ?"); params.push(operation_id); }
    if (module) { conditions.push("t.module = ?"); params.push(module); }

    if (conditions.length) sql += " AND " + conditions.join(" AND ");
    sql += " ORDER BY t.created_at DESC LIMIT 200";

    // GOS-234 · Lo no atribuido se VE marcado. Esconderlo haría que una tarea
    // que existe no la haga nadie; no marcarlo haría que el hueco deje de
    // verse y nunca se cierre.
    res.json(db.prepare(sql).all(...params)
      .map(t => ({ ...t, sin_empresa: t.organization_id == null })));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ─── POST /tasks ──────────────────────────────────────────────────────────────
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// Las cuatro funciones de este modulo se crearon hoy: antes no se podia
// conceder por el eje de acciones porque no habia nada que marcar.
const crearTarea = requirePermOrLevel("tasks", "CREAR", 40);
const editarTarea = requirePermOrLevel("tasks", "EDITAR", 40);
const anularTarea = requirePermOrLevel("tasks", "ANULAR", 65);

// ─── GOS-234 · EL ALCANCE DE EMPRESA DE LA TAREA ────────────────────────────
//
// Último eslabón de la cadena `operations` → `documents` → `tasks`, y abierto
// por el mismo motivo de fondo: **el rango hacía de frontera**. Acá era el
// nivel 65 —cumplimiento— el que veía TODAS las tareas del grupo, y una tarea
// ajena dice qué está cerrando la otra empresa, con qué urgencia y quién lo
// lleva.
//
// Las filas sin empresa NO se esconden: se ven y se marcan. Una tarea que
// desaparece de la lista es una tarea que nadie hace.
//
// Falla cerrado: un usuario cuya empresa no se resuelve está mal configurado.
function filtroDeEmpresa(req, alias = "") {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  const col = alias ? `${alias}.organization_id` : "organization_id";
  return { ok: true, idEmpresa: cruza ? null : f.args[0],
    // El nombre de la columna va A LA VISTA en el texto de la consulta, que es
    // lo que la detectora de fugas puede leer.
    sql: `(? = 1 OR ${col} = ? OR ${col} IS NULL)`,
    params: [cruza, cruza ? null : f.args[0]] };
}

// La empresa de una tarea nueva: la de quien la crea.
function empresaDelActor(req) {
  const s = tenant.scope(req.user);
  if (!s.ok) return null;
  if (s.crossOrg) {
    const pedida = Number(req.body?.organization_id);
    return Number.isInteger(pedida) && pedida > 0 ? pedida : (s.organizationId ?? null);
  }
  return s.organizationId ?? null;
}

router.post("/", crearTarea, (req, res) => {
  try {
    const { title, description, priority = "medium", assigned_to, supervisor_id, deadline, operation_id, doc_id, module = "operations", department = null } = req.body;
    if (!title || typeof title !== "string" || !title.trim()) {
      return res.status(400).json({ error: "El título es obligatorio." });
    }
    if (!VALID_MODULES.has(module)) {
      // GOS-231 · Un rechazo NOMBRA lo válido. «Módulo inválido» obliga a
      // adivinar diez nombres, y es lo que me hizo adivinar al escribir la
      // prueba del camino feliz: el enrutador sabe la lista y no la decía.
      return res.status(400).json({ error: "Módulo inválido.",
                                    valid: [...VALID_MODULES] });
    }
    if (priority && !VALID_PRIORITIES.has(priority)) {
      return res.status(400).json({ error: `Prioridad inválida: ${priority}`,
                                    valid: [...VALID_PRIORITIES] });
    }

    const result = db.prepare(`
      INSERT INTO tasks (title, description, priority, assigned_to, supervisor_id, deadline, operation_id, doc_id, created_by, module, department, organization_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      title.trim(), description || null, priority,
      assigned_to || null, supervisor_id || null, deadline || null,
      operation_id || null, doc_id || null, req.user.id, module, department,
      // La empresa se ESTAMPA al crear: una tarea que nace sin dueño no se
      // puede acotar después, y es lo que dejó la tabla entera abierta.
      empresaDelActor(req)
    );

    const empN = filtroDeEmpresa(req);
    res.status(201).json(db.prepare(`SELECT * FROM tasks
      WHERE id = ? AND ${empN.ok ? empN.sql : "organization_id IS NULL"}`)
      .get(result.lastInsertRowid, ...(empN.ok ? empN.params : [])));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ─── PATCH /tasks/:id ─────────────────────────────────────────────────────────
router.patch("/:id", editarTarea, (req, res) => {
  try {
    // GOS-234 · Acá la fuga era de ESCRITURA: sin filtro de empresa, una
    // empresa del grupo le cambiaba el estado y el título a la tarea de otra.
    const empE = filtroDeEmpresa(req);
    if (!empE.ok) return res.status(403).json({ error: empE.error, detail: empE.detail });
    const task = db.prepare(`SELECT * FROM tasks
      WHERE id = ? AND ${empE.sql}`).get(req.params.id, ...empE.params);
    // 404 y no 403 para lo ajeno: la diferencia ya diría que esa tarea existe.
    if (!task) return res.status(404).json({ error: "Tarea no encontrada." });

    // Ownership: users below COMPLIANCE (65) can only modify tasks they own
    const userLevel = ROLE_LEVEL[req.user.role] || 0;
    if (userLevel < 65) {
      const isAssigned  = task.assigned_to === req.user.id;
      const isCreatedBy = task.created_by  === req.user.id;
      if (!isAssigned && !isCreatedBy) {
        return res.status(403).json({ error: "Acceso denegado — solo puedes modificar tus propias tareas" });
      }
    }

    const { status, priority, evidence, assigned_to, supervisor_id, deadline, module, department } = req.body;

    if (status !== undefined && !VALID_STATUSES.has(status)) {
      return res.status(400).json({ error: `Estado inválido: ${status}`,
                                    valid: [...VALID_STATUSES] });
    }
    if (module !== undefined && !VALID_MODULES.has(module)) {
      // GOS-231 · Un rechazo NOMBRA lo válido. «Módulo inválido» obliga a
      // adivinar diez nombres, y es lo que me hizo adivinar al escribir la
      // prueba del camino feliz: el enrutador sabe la lista y no la decía.
      return res.status(400).json({ error: "Módulo inválido.",
                                    valid: [...VALID_MODULES] });
    }
    if (priority !== undefined && !VALID_PRIORITIES.has(priority)) {
      return res.status(400).json({ error: `Prioridad inválida: ${priority}`,
                                    valid: [...VALID_PRIORITIES] });
    }
    // Only COMPLIANCE+ can reassign tasks to another user
    if (assigned_to !== undefined && userLevel < 65 && assigned_to !== req.user.id) {
      return res.status(403).json({ error: "No tienes permiso para reasignar esta tarea" });
    }

    const updates = [];
    const vals = [];

    if (status !== undefined)      { updates.push("status = ?");      vals.push(status); }
    if (priority !== undefined)    { updates.push("priority = ?");    vals.push(priority); }
    if (evidence !== undefined)    { updates.push("evidence = ?");    vals.push(evidence); }
    if (assigned_to !== undefined) { updates.push("assigned_to = ?"); vals.push(assigned_to); }
    if (deadline !== undefined)    { updates.push("deadline = ?");    vals.push(deadline); }
    if (supervisor_id !== undefined) { updates.push("supervisor_id = ?"); vals.push(supervisor_id); }
    if (module !== undefined)      { updates.push("module = ?");      vals.push(module); }
    if (department !== undefined)  { updates.push("department = ?");  vals.push(department); }
    updates.push("updated_at = datetime('now')");

    if (status === "approved") {
      if (userLevel < 65) {
        return res.status(403).json({ error: "Solo COMPLIANCE+ puede aprobar tareas" });
      }
      if (task.created_by === req.user.id || task.assigned_to === req.user.id) {
        return res.status(403).json({ error: "Quien crea o ejecuta una tarea no puede aprobarla" });
      }
      updates.push("approved_by = ?");
      vals.push(req.user.id);
    }

    if (updates.length === 1) { // only updated_at — nothing to change
      return res.json(task);
    }

    // La escritura deriva su propio filtro y no se apoya en la lectura de
    // arriba: la guarda vecina se borra en un refactor.
    const cambio = db.prepare(`UPDATE tasks SET ${updates.join(", ")}
      WHERE id = ? AND ${empE.sql}`).run(...vals, req.params.id, ...empE.params);
    if (!cambio.changes) return res.status(404).json({ error: "Tarea no encontrada." });
    res.json(db.prepare(`SELECT * FROM tasks WHERE id = ? AND ${empE.sql}`)
      .get(req.params.id, ...empE.params));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

// ─── DELETE /tasks/:id ────────────────────────────────────────────────────────
router.delete("/:id", anularTarea, (req, res) => {
  try {
    const empD = filtroDeEmpresa(req);
    if (!empD.ok) return res.status(403).json({ error: empD.error, detail: empD.detail });
    const task = db.prepare(`SELECT id, created_by FROM tasks
      WHERE id = ? AND ${empD.sql}`).get(req.params.id, ...empD.params);
    if (!task) return res.status(404).json({ error: "Tarea no encontrada." });
    const borrado = db.prepare(`DELETE FROM tasks
      WHERE id = ? AND ${empD.sql}`).run(req.params.id, ...empD.params);
    if (!borrado.changes) return res.status(404).json({ error: "Tarea no encontrada." });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
