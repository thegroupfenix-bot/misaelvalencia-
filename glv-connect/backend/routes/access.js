"use strict";
// Gestión de módulos, cargos y accesos.
//   GET    /access/my-modules              — módulos visibles del usuario en sesión
//   GET    /access/modules                 — catálogo de módulos
//   GET    /access/positions               — cargos
//   POST   /access/positions               — crear cargo
//   PATCH  /access/positions/:id           — editar cargo
//   DELETE /access/positions/:id           — desactivar cargo
//   PUT    /access/positions/:id/modules   — módulos del cargo
//   PUT    /access/roles/:role/modules     — módulos del rol
//   GET    /access/users/:id/effective     — resolución efectiva de un usuario
//   PUT    /access/users/:id/modules       — anulaciones por usuario
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL, ALL_ROLES } = require("../middleware/rbac");
const { listModules, resolveUserModules } = require("../services/moduleAccess");
const { listFunctions } = require("../services/permissionAccess");
const { evaluateFunctionSet, simulate, scanAll, openViolations, loadRisks } = require("../services/sodEngine");

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.
const { audit, ipDeLaPeticion } = require("./_helpers");
const fecha   = require("../utils/fechaLocal");

// Toda modificación de permisos deja rastro con motivo. Nunca bloquea la operación.
const permAudit = (req, targetType, targetId, objectType, objectRef, action, oldVal, newVal, reason, sodNote) => {
  try {
    db.prepare(`INSERT INTO permission_audit
      (actor_id, target_type, target_id, object_type, object_ref, action, old_value, new_value, reason, sod_note, ip)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      req.user?.id ?? null, targetType, String(targetId), objectType, objectRef ?? null,
      action, oldVal ?? null, newVal ?? null, reason ?? null, sodNote ?? null,
      ipDeLaPeticion(req));
  } catch { /* la auditoría nunca bloquea */ }
};

// ─── Nadie concede un rol por encima del propio ──────────────────────────────
//
// Segunda pasada de seguridad (ataque al sistema corriendo), 2026-12-07.
//
// `routes/admin.js` cerró la escalada CORPORATE_ADMIN → SUPER_ADMIN por
// `PATCH /admin/users/:id`, pero la MISMA escalada seguía abierta por este
// router: un CORPORATE_ADMIN (nivel 90, que alcanza `requireLevel(90)`) podía
//   1) `POST /access/positions { default_role: "SUPER_ADMIN" }`  — `default_role`
//      solo se validaba contra ALL_ROLES, que incluye SUPER_ADMIN, y
//   2) `PATCH /access/users/<él mismo>/position { apply_default_role: true }`,
// con lo que `UPDATE users SET role = pos.default_role` lo ascendía a nivel 100.
// `middleware/auth.js` relee el rol de la BD en cada petición, así que el
// ascenso surtía efecto en la petición siguiente.
//
// La regla es la misma que en admin.js: un administrador concede roles de su
// nivel o inferiores, nunca superiores. Se aplica tanto al PLANTAR el cargo
// (crear/editar un cargo con un default_role por encima del propio) como al
// APLICARLO (asignarse o asignar un cargo que arrastra ese rol).
function roleGrantDenied(req, role) {
  if (!role) return null;
  const actor  = ROLE_LEVEL[req.user?.role] || 0;
  const target = ROLE_LEVEL[role] || 0;
  if (target <= actor) return null;
  return `No puede conceder el rol ${role}: está por encima del suyo.`;
}

function auditDeniedGrant(req, role, detail) {
  try {
    db.prepare(`INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)`).run(
      req.user?.username ?? null,
      `denied_role_grant:${role}:${detail}`,
      ipDeLaPeticion(req));
  } catch { /* la auditoría nunca bloquea la negación */ }
}

router.use(authenticate);

// ─── Módulos del usuario en sesión ───────────────────────────────────────────
router.get("/my-modules", (req, res) => {
  try {
    return res.json({ ok: true, modules: resolveUserModules(req.user) });
  } catch (e) {
    console.error("[GET /access/my-modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Catálogo ────────────────────────────────────────────────────────────────
router.get("/modules", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, modules: listModules({ includeInactive: true }) });
  } catch (e) {
    console.error("[GET /access/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/roles", requireLevel(75), (_req, res) => {
  const roles = ALL_ROLES.map(r => ({
    role: r,
    level: ROLE_LEVEL[r],
    modules: db.prepare("SELECT module_code FROM role_modules WHERE role = ?").all(r).map(x => x.module_code),
  })).sort((a, b) => b.level - a.level);
  return res.json({ ok: true, roles });
});

// ─── Cargos ──────────────────────────────────────────────────────────────────
router.get("/positions", requireLevel(75), (_req, res) => {
  try {
    const positions = db.prepare(`SELECT id, code, name, description, default_role, area, active
                                  FROM positions ORDER BY area, name`).all();
    const mods = db.prepare("SELECT position_id, module_code FROM position_modules").all();
    const counts = db.prepare("SELECT position_id, COUNT(*) n FROM users WHERE position_id IS NOT NULL GROUP BY position_id").all();
    const byPos = new Map(), userCount = new Map(counts.map(c => [c.position_id, c.n]));
    mods.forEach(m => { if (!byPos.has(m.position_id)) byPos.set(m.position_id, []); byPos.get(m.position_id).push(m.module_code); });
    return res.json({ ok: true, positions: positions.map(p => ({
      ...p, modules: byPos.get(p.id) || [], user_count: userCount.get(p.id) || 0,
    })) });
  } catch (e) {
    console.error("[GET /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/positions", requireLevel(90), (req, res) => {
  try {
    const { code, name, description, default_role, area, modules } = req.body || {};
    if (!code || !name) return res.status(400).json({ ok: false, error: "CODE_AND_NAME_REQUIRED" });
    if (default_role && !ALL_ROLES.includes(default_role)) {
      return res.status(400).json({ ok: false, error: "INVALID_ROLE" });
    }
    const negado = roleGrantDenied(req, default_role);
    if (negado) {
      auditDeniedGrant(req, default_role, "position_create");
      return res.status(403).json({ ok: false, error: negado });
    }
    const normalized = String(code).trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    if (db.prepare("SELECT id FROM positions WHERE code = ?").get(normalized)) {
      return res.status(409).json({ ok: false, error: "CODE_EXISTS" });
    }
    const id = db.transaction(() => {
      const r = db.prepare(`INSERT INTO positions (code, name, description, default_role, area)
                            VALUES (?,?,?,?,?)`)
        .run(normalized, String(name).trim(), description || null, default_role || null, area || null);
      if (Array.isArray(modules) && modules.length) {
        const ins = db.prepare("INSERT OR IGNORE INTO position_modules (position_id, module_code) VALUES (?,?)");
        modules.forEach(m => ins.run(r.lastInsertRowid, m));
      }
      return r.lastInsertRowid;
    })();
    audit(req, "POSITION_CREATE", "position", id, { code: normalized, name });
    return res.json({ ok: true, id, code: normalized });
  } catch (e) {
    console.error("[POST /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/positions/:id", requireLevel(90), (req, res) => {
  try {
    const pos = db.prepare("SELECT id FROM positions WHERE id = ?").get(req.params.id);
    if (!pos) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { name, description, default_role, area, active } = req.body || {};
    if (default_role && !ALL_ROLES.includes(default_role)) {
      return res.status(400).json({ ok: false, error: "INVALID_ROLE" });
    }
    const negado = roleGrantDenied(req, default_role);
    if (negado) {
      auditDeniedGrant(req, default_role, `position_${req.params.id}`);
      return res.status(403).json({ ok: false, error: negado });
    }
    const sets = [], vals = [];
    if (name        !== undefined) { sets.push("name = ?");         vals.push(String(name).trim()); }
    if (description !== undefined) { sets.push("description = ?");  vals.push(description || null); }
    if (default_role!== undefined) { sets.push("default_role = ?"); vals.push(default_role || null); }
    if (area        !== undefined) { sets.push("area = ?");         vals.push(area || null); }
    if (active      !== undefined) { sets.push("active = ?");       vals.push(active ? 1 : 0); }
    if (!sets.length) return res.status(400).json({ ok: false, error: "NO_FIELDS" });
    vals.push(req.params.id);
    db.prepare(`UPDATE positions SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    audit(req, "POSITION_UPDATE", "position", req.params.id, req.body);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PATCH /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.delete("/positions/:id", requireLevel(90), (req, res) => {
  try {
    const inUse = db.prepare("SELECT COUNT(*) n FROM users WHERE position_id = ?").get(req.params.id).n;
    if (inUse > 0) {
      return res.status(409).json({ ok: false, error: "POSITION_IN_USE", users: inUse });
    }
    db.prepare("UPDATE positions SET active = 0 WHERE id = ?").run(req.params.id);
    audit(req, "POSITION_DEACTIVATE", "position", req.params.id);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[DELETE /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/positions/:id/modules", requireLevel(90), (req, res) => {
  try {
    const pos = db.prepare("SELECT id, code FROM positions WHERE id = ?").get(req.params.id);
    if (!pos) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { modules } = req.body || {};
    if (!Array.isArray(modules)) return res.status(400).json({ ok: false, error: "MODULES_ARRAY_REQUIRED" });
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = modules.filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM position_modules WHERE position_id = ?").run(pos.id);
      const ins = db.prepare("INSERT OR IGNORE INTO position_modules (position_id, module_code) VALUES (?,?)");
      modules.forEach(m => ins.run(pos.id, m));
    })();
    audit(req, "POSITION_MODULES_SET", "position", pos.id, { code: pos.code, count: modules.length });
    return res.json({ ok: true, modules });
  } catch (e) {
    console.error("[PUT /access/positions/:id/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Módulos por rol ─────────────────────────────────────────────────────────
router.put("/roles/:role/modules", requireLevel(90), (req, res) => {
  try {
    const role = req.params.role;
    if (!ALL_ROLES.includes(role)) return res.status(400).json({ ok: false, error: "INVALID_ROLE" });
    const { modules } = req.body || {};
    if (!Array.isArray(modules)) return res.status(400).json({ ok: false, error: "MODULES_ARRAY_REQUIRED" });
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = modules.filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM role_modules WHERE role = ?").run(role);
      const ins = db.prepare("INSERT OR IGNORE INTO role_modules (role, module_code) VALUES (?,?)");
      modules.forEach(m => ins.run(role, m));
    })();
    audit(req, "ROLE_MODULES_SET", "role", role, { count: modules.length });
    return res.json({ ok: true, modules });
  } catch (e) {
    console.error("[PUT /access/roles/:role/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Accesos por usuario ─────────────────────────────────────────────────────
router.get("/users/:id/effective", requireLevel(75), (req, res) => {
  try {
    const u = db.prepare(`SELECT id, username, name, role, position_id FROM users WHERE id = ?`).get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const overrides = db.prepare("SELECT module_code, granted FROM user_modules WHERE user_id = ?").all(u.id);
    const position = u.position_id
      ? db.prepare("SELECT id, code, name FROM positions WHERE id = ?").get(u.position_id) : null;
    return res.json({ ok: true, user: u, position, overrides,
      effective: resolveUserModules(u).map(m => m.code) });
  } catch (e) {
    console.error("[GET /access/users/:id/effective]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/users/:id/modules", requireLevel(90), (req, res) => {
  try {
    const u = db.prepare("SELECT id, username, role FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { grant = [], revoke = [] } = req.body || {};
    if (!Array.isArray(grant) || !Array.isArray(revoke)) {
      return res.status(400).json({ ok: false, error: "GRANT_AND_REVOKE_MUST_BE_ARRAYS" });
    }
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = [...grant, ...revoke].filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    const overlap = grant.filter(m => revoke.includes(m));
    if (overlap.length) return res.status(400).json({ ok: false, error: "MODULE_IN_BOTH_LISTS", modules: overlap });
    db.transaction(() => {
      db.prepare("DELETE FROM user_modules WHERE user_id = ?").run(u.id);
      const ins = db.prepare(`INSERT OR IGNORE INTO user_modules (user_id, module_code, granted, granted_by)
                              VALUES (?,?,?,?)`);
      grant.forEach(m  => ins.run(u.id, m, 1, req.user.id));
      revoke.forEach(m => ins.run(u.id, m, 0, req.user.id));
    })();
    audit(req, "USER_MODULES_SET", "user", u.id,
      { username: u.username, granted: grant.length, revoked: revoke.length });
    return res.json({ ok: true, effective: resolveUserModules(
      db.prepare("SELECT id, role, position_id FROM users WHERE id = ?").get(u.id)).map(m => m.code) });
  } catch (e) {
    console.error("[PUT /access/users/:id/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Asignar cargo a un usuario (opcionalmente alineando su rol RBAC al del cargo).
router.patch("/users/:id/position", requireLevel(90), (req, res) => {
  try {
    const u = db.prepare("SELECT id, username, role FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { position_id, apply_default_role } = req.body || {};
    let pos = null;
    if (position_id !== null && position_id !== undefined) {
      pos = db.prepare("SELECT id, code, default_role FROM positions WHERE id = ? AND active = 1").get(position_id);
      if (!pos) return res.status(404).json({ ok: false, error: "POSITION_NOT_FOUND" });
    }
    // Guarda de aplicación: aunque el cargo ya exista con un default_role alto
    // (sembrado, o creado antes de esta guarda), aplicarlo no puede ascender a
    // nadie por encima del nivel de quien lo aplica. Sin esto, la guarda de
    // creación se sorteaba asignando un cargo preexistente.
    if (pos && apply_default_role && pos.default_role) {
      const negado = roleGrantDenied(req, pos.default_role);
      if (negado) {
        auditDeniedGrant(req, pos.default_role, `apply_to_user_${u.id}`);
        return res.status(403).json({ ok: false, error: negado });
      }
    }
    db.transaction(() => {
      db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(pos ? pos.id : null, u.id);
      if (pos && apply_default_role && pos.default_role && ALL_ROLES.includes(pos.default_role)) {
        db.prepare("UPDATE users SET role = ? WHERE id = ?").run(pos.default_role, u.id);
      }
    })();
    audit(req, "USER_POSITION_SET", "user", u.id,
      { username: u.username, position: pos?.code ?? null, applied_role: !!apply_default_role });
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PATCH /access/users/:id/position]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Funciones (agrupadores de permisos) ─────────────────────────────────────
router.get("/functions", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, functions: listFunctions({ includeInactive: true }) });
  } catch (e) {
    console.error("[GET /access/functions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/permissions", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, permissions: db.prepare(
      "SELECT id, module_code, action, description FROM permissions ORDER BY module_code, action").all() });
  } catch (e) {
    console.error("[GET /access/permissions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/positions/:id/functions", requireLevel(90), (req, res) => {
  try {
    const pos = db.prepare("SELECT id, code FROM positions WHERE id = ?").get(req.params.id);
    if (!pos) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { functions, reason } = req.body || {};
    if (!Array.isArray(functions)) return res.status(400).json({ ok: false, error: "FUNCTIONS_ARRAY_REQUIRED" });

    const valid = new Set(db.prepare("SELECT id FROM functions").all().map(f => f.id));
    const bad = functions.filter(f => !valid.has(Number(f)));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_FUNCTIONS", functions: bad });

    // El cargo entero se evalúa contra la matriz de riesgos antes de guardar.
    const conflicts = evaluateFunctionSet(functions.map(Number));
    const blocking = conflicts.filter(c => c.level === "CRITICO");
    if (blocking.length && !req.body.accept_risk) {
      return res.status(409).json({ ok: false, error: "SOD_CONFLICT", conflicts, blocking,
        hint: "Envíe accept_risk con una justificación para registrar el riesgo aceptado." });
    }

    const before = db.prepare("SELECT function_id FROM position_functions WHERE position_id = ?")
      .all(pos.id).map(r => r.function_id);
    db.transaction(() => {
      db.prepare("DELETE FROM position_functions WHERE position_id = ?").run(pos.id);
      const ins = db.prepare("INSERT OR IGNORE INTO position_functions (position_id, function_id) VALUES (?,?)");
      functions.forEach(f => ins.run(pos.id, Number(f)));
    })();

    permAudit(req, "position", pos.id, "function", pos.code, "SET",
      JSON.stringify(before), JSON.stringify(functions), reason,
      conflicts.length ? conflicts.map(c => c.code).join(",") : null);
    return res.json({ ok: true, functions, conflicts });
  } catch (e) {
    console.error("[PUT /access/positions/:id/functions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/users/:id/functions", requireLevel(90), (req, res) => {
  try {
    const u = db.prepare("SELECT id, username, role, position_id FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { grant = [], revoke = [], valid_until, reason } = req.body || {};
    if (!Array.isArray(grant) || !Array.isArray(revoke)) {
      return res.status(400).json({ ok: false, error: "GRANT_AND_REVOKE_MUST_BE_ARRAYS" });
    }
    // Una excepción por usuario sin motivo y sin vencimiento no se acepta:
    // los permisos que no caducan solo se acumulan.
    if (grant.length && !reason) return res.status(400).json({ ok: false, error: "REASON_REQUIRED" });
    if (grant.length && !valid_until) return res.status(400).json({ ok: false, error: "EXPIRY_REQUIRED" });

    const sim = simulate({ userId: u.id, addFunctionIds: grant.map(Number) });
    if (sim.blocking?.length && !req.body.accept_risk) {
      return res.status(409).json({ ok: false, error: "SOD_CONFLICT",
        conflicts: sim.newConflicts, blocking: sim.blocking,
        hint: "Envíe accept_risk con justificación para registrar el riesgo aceptado." });
    }

    db.transaction(() => {
      db.prepare("DELETE FROM user_functions WHERE user_id = ?").run(u.id);
      // GOS-45 · `valid_from` se escribe acá y NO se deja al `DEFAULT` de la
      // tabla, que era `datetime('now')` y por lo tanto UTC. `valid_until` lo
      // escribe quien concede, como fecha del calendario de la operación, y
      // las dos columnas se comparan contra el mismo día: tienen que estar en
      // el mismo calendario. Con el reloj del servidor, toda concesión o
      // revocación hecha entre las 19:00 y la medianoche de Bogotá quedaba sin
      // efecto hasta el día siguiente.
      //
      // Es la misma lección del consecutivo de idempotencia: el valor va DENTRO
      // del INSERT, no en un arreglo posterior ni en un default que no conoce
      // la zona de la operación.
      const desde = fecha.hoy();
      const ins = db.prepare(`INSERT OR IGNORE INTO user_functions
        (user_id, function_id, granted, valid_from, valid_until, reason, granted_by)
        VALUES (?,?,?,?,?,?,?)`);
      grant.forEach(f  => ins.run(u.id, Number(f), 1, desde, valid_until, reason, req.user.id));
      revoke.forEach(f => ins.run(u.id, Number(f), 0, desde, valid_until || null, reason || null, req.user.id));
    })();

    permAudit(req, "user", u.id, "function", u.username, "SET",
      null, JSON.stringify({ grant, revoke, valid_until }), reason,
      sim.newConflicts?.length ? sim.newConflicts.map(c => c.code).join(",") : null);
    return res.json({ ok: true, conflicts: sim.newConflicts || [] });
  } catch (e) {
    console.error("[PUT /access/users/:id/functions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Segregación de funciones ────────────────────────────────────────────────
router.get("/sod/risks", requireLevel(75), (_req, res) => {
  return res.json({ ok: true, risks: loadRisks() });
});

router.get("/sod/violations", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, violations: openViolations() });
  } catch (e) {
    console.error("[GET /access/sod/violations]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/sod/scan", requireLevel(90), (req, res) => {
  try {
    const result = scanAll();
    audit(req, "SOD_SCAN", "sod", null, result);
    return res.json({ ok: true, ...result, violations: openViolations() });
  } catch (e) {
    console.error("[POST /access/sod/scan]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/sod/simulate", requireLevel(75), (req, res) => {
  try {
    const { user_id, position_id, functions = [] } = req.body || {};
    if (!user_id) return res.status(400).json({ ok: false, error: "USER_ID_REQUIRED" });
    return res.json(simulate({ userId: user_id, positionId: position_id,
      addFunctionIds: functions.map(Number) }));
  } catch (e) {
    console.error("[POST /access/sod/simulate]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/sod/violations/:id/mitigate", requireLevel(90), (req, res) => {
  try {
    const v = db.prepare("SELECT id FROM sod_violations WHERE id = ?").get(req.params.id);
    if (!v) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { control_desc, owner_id, periodicity, expires_at } = req.body || {};
    if (!control_desc) return res.status(400).json({ ok: false, error: "CONTROL_REQUIRED" });
    if (!owner_id)     return res.status(400).json({ ok: false, error: "OWNER_REQUIRED" });
    db.transaction(() => {
      db.prepare(`INSERT INTO sod_mitigations
        (violation_id, control_desc, owner_id, periodicity, expires_at, approved_by)
        VALUES (?,?,?,?,?,?)`).run(v.id, control_desc, owner_id, periodicity || null,
        expires_at || null, req.user.id);
      db.prepare("UPDATE sod_violations SET status = 'MITIGADA' WHERE id = ?").run(v.id);
    })();
    permAudit(req, "violation", v.id, "mitigation", null, "MITIGATE", null, control_desc, control_desc, null);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[POST /access/sod/violations/:id/mitigate]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Dimensiones organizacionales ────────────────────────────────────────────
router.get("/dimensions", requireLevel(75), (_req, res) => {
  return res.json({ ok: true, dimensions: db.prepare(
    "SELECT id, dim_type, code, name, parent_id, active FROM dimensions WHERE active = 1 ORDER BY dim_type, name").all() });
});

router.put("/users/:id/dimensions", requireLevel(90), (req, res) => {
  try {
    const u = db.prepare("SELECT id, username FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { dimensions } = req.body || {};
    if (!Array.isArray(dimensions)) return res.status(400).json({ ok: false, error: "DIMENSIONS_ARRAY_REQUIRED" });
    const valid = new Set(db.prepare("SELECT id FROM dimensions").all().map(d => d.id));
    const bad = dimensions.filter(d => !valid.has(Number(d)));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_DIMENSIONS", dimensions: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM user_dimensions WHERE user_id = ?").run(u.id);
      const ins = db.prepare("INSERT OR IGNORE INTO user_dimensions (user_id, dimension_id) VALUES (?,?)");
      dimensions.forEach(d => ins.run(u.id, Number(d)));
    })();
    permAudit(req, "user", u.id, "dimension", u.username, "SET", null, JSON.stringify(dimensions), null, null);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PUT /access/users/:id/dimensions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Auditoría de permisos ───────────────────────────────────────────────────
router.get("/audit", requireLevel(75), (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    return res.json({ ok: true, entries: db.prepare(`
      SELECT a.*, u.username AS actor_username
      FROM permission_audit a LEFT JOIN users u ON u.id = a.actor_id
      ORDER BY a.created_at DESC LIMIT ?`).all(limit) });
  } catch (e) {
    console.error("[GET /access/audit]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
