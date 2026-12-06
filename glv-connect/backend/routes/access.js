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

const audit = (req, action, entity, entityId, details) => {
  try {
    db.prepare(`INSERT INTO audit_log (action, entity, entity_id, user_id, details, ip)
                VALUES (?,?,?,?,?,?)`).run(action, entity, String(entityId ?? ""),
      req.user?.id ?? null, details ? JSON.stringify(details) : null,
      (req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim());
  } catch { /* la auditoría nunca bloquea la operación */ }
};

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

module.exports = router;
