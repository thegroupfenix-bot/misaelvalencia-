const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireAdmin, ALL_ROLES, ROLE_LEVEL } = require("../middleware/rbac");

const router = express.Router();
router.use(authenticate, requireAdmin);

// ─── Nadie concede un privilegio que no tiene ────────────────────────────────
//
// Hallazgo de la auditoría de seguridad del 2026-12-07, severidad ALTA.
//
// La única salvaguarda que había impedía MODIFICAR a un SUPER_ADMIN existente,
// pero no impedía ASIGNAR ese rol. Un CORPORATE_ADMIN —que alcanza estas rutas
// porque está en el conjunto ADMINS— se ascendía a sí mismo con una sola
// petición:
//
//   PATCH /admin/users/<su propio id>   { "role": "SUPER_ADMIN" }
//
// Lo que eso rompía no es un permiso suelto. `resolveUserPermissions` concede
// TODOS los permisos a un SUPER_ADMIN, así que la escalada anulaba de golpe el
// eje de acciones completo y los veintiún riesgos de segregación de funciones.
// Y una vez dentro, el atacante ya podía desactivar a los administradores
// legítimos, porque la salvaguarda vieja se apoyaba en su rol.
//
// La regla ahora es general, no un parche para SUPER_ADMIN: un administrador
// concede roles de su nivel o inferiores, nunca superiores. Eso cubre de paso
// cualquier rol que se añada en el futuro por encima del suyo.
function roleGrantDenied(req, role) {
  if (!role) return null;
  const actor  = ROLE_LEVEL[req.user?.role] || 0;
  const target = ROLE_LEVEL[role] || 0;
  if (target <= actor) return null;
  return `No puede conceder el rol ${role}: está por encima del suyo.`;
}

// El intento deja rastro. Importa: una ráfaga de estas filas es la señal de
// que alguien está probando el control de accesos, y sin registro no hay señal.
function auditDeniedGrant(req, role, targetId) {
  try {
    db.prepare("INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)").run(
      req.user?.username ?? null,
      `denied_role_grant:${role}:user_${targetId ?? "nuevo"}`,
      req.ip);
  } catch { /* la auditoría nunca bloquea la negación */ }
}

// GET /admin/users — list all users with profile data
router.get("/users", (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.username, u.role, u.name, u.email, u.department, u.position,
           u.country, u.preferred_lang, u.first_login, u.active, u.created_at,
           u.profile_completed,
           p.cargo, p.phone, p.completed as agent_profile_completed
    FROM users u
    LEFT JOIN agent_profiles p ON p.user_id = u.id
    ORDER BY u.role, u.name
  `).all();
  res.json(users);
});

// POST /admin/users — create new user
router.post("/users", (req, res) => {
  const {
    username, name, email, role, department, position, country,
    preferred_lang, temporary_password,
  } = req.body;

  if (!username || !name || !email || !role || !temporary_password) {
    return res.status(400).json({ error: "Faltan campos obligatorios: username, name, email, role, temporary_password" });
  }

  if (!ALL_ROLES.includes(role)) {
    return res.status(400).json({ error: `Rol inválido. Roles válidos: ${ALL_ROLES.join(", ")}` });
  }

  // Crear un usuario con un rol superior al propio es la misma escalada por
  // otra puerta: si no puedo ascender a nadie, creo uno nuevo y entro con él.
  const negadoAlCrear = roleGrantDenied(req, role);
  if (negadoAlCrear) {
    auditDeniedGrant(req, role, null);
    return res.status(403).json({ error: negadoAlCrear });
  }

  const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(username.toLowerCase());
  if (existing) return res.status(409).json({ error: "El nombre de usuario ya existe" });

  const hash = bcrypt.hashSync(temporary_password, 10);

  const result = db.prepare(`
    INSERT INTO users (username, password, role, name, email, department, position, country, preferred_lang, first_login, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    username.toLowerCase(), hash, role, name, email,
    department || null, position || null, country || null,
    preferred_lang || "es", req.user.id
  );

  db.prepare("INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)").run(
    req.user.username, `created_user:${username}`, req.ip
  );

  const created = db.prepare("SELECT id, username, role, name, email, department, position, preferred_lang, first_login, active, created_at FROM users WHERE id = ?").get(result.lastInsertRowid);
  res.status(201).json(created);
});

// PATCH /admin/users/:id — update user (role, active, department, etc.)
router.patch("/users/:id", (req, res) => {
  const { role, active, department, position, country, preferred_lang, name, email } = req.body;
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

  // Super Admin cannot be demoted except by themselves
  if (user.role === "SUPER_ADMIN" && req.user.id !== user.id && req.user.role !== "SUPER_ADMIN") {
    return res.status(403).json({ error: "No puede modificar un Super Admin" });
  }

  if (role && !ALL_ROLES.includes(role)) {
    return res.status(400).json({ error: "Rol inválido" });
  }

  // Un rol inválido es un 400 —error de quien pide— y una escalada es un 403.
  // Distinguirlos importa: confundirlos esconde el segundo entre los primeros.
  const negado = roleGrantDenied(req, role);
  if (negado) {
    auditDeniedGrant(req, role, user.id);
    return res.status(403).json({ error: negado });
  }

  db.prepare(`
    UPDATE users SET
      role = COALESCE(?, role),
      active = COALESCE(?, active),
      department = COALESCE(?, department),
      position = COALESCE(?, position),
      country = COALESCE(?, country),
      preferred_lang = COALESCE(?, preferred_lang),
      name = COALESCE(?, name),
      email = COALESCE(?, email)
    WHERE id = ?
  `).run(role || null, active !== undefined ? (active ? 1 : 0) : null,
         department || null, position || null, country || null,
         preferred_lang || null, name || null, email || null, req.params.id);

  db.prepare("INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)").run(
    req.user.username, `updated_user:${user.username}`, req.ip
  );

  const updated = db.prepare("SELECT id, username, role, name, email, department, position, preferred_lang, first_login, active FROM users WHERE id = ?").get(req.params.id);
  res.json(updated);
});

// POST /admin/users/:id/reset-password — reset to temp password
router.post("/users/:id/reset-password", (req, res) => {
  const { temporary_password } = req.body;
  if (!temporary_password || temporary_password.length < 12) {
    return res.status(400).json({ error: "La contraseña temporal debe tener al menos 12 caracteres" });
  }

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

  const AGENT_ROLES = new Set(["AGENTE", "LOGISTICS", "CLIENT", "SUPPLIER"]);
  const hash = bcrypt.hashSync(temporary_password, 10);
  const resetProfile = AGENT_ROLES.has(user.role) ? 0 : user.profile_completed || 1;
  db.prepare("UPDATE users SET password = ?, first_login = 1, profile_completed = ? WHERE id = ?")
    .run(hash, resetProfile, req.params.id);

  db.prepare("INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)").run(
    req.user.username, `reset_password:${user.username}`, req.ip
  );

  res.json({ ok: true, message: "Contraseña restablecida. El usuario deberá cambiarla en su próximo inicio de sesión." });
});

// GET /admin/roles — list all available roles
router.get("/roles", (req, res) => {
  res.json(ALL_ROLES);
});

// DELETE /admin/users/:id — permanently delete user
router.delete("/users/:id", (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

  if (user.role === "SUPER_ADMIN" && req.user.id !== user.id) {
    return res.status(403).json({ error: "No puede eliminar un Super Admin" });
  }

  if (user.id === req.user.id) {
    return res.status(400).json({ error: "No puede eliminar su propia cuenta" });
  }

  db.prepare("DELETE FROM users WHERE id = ?").run(req.params.id);
  db.prepare("INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)").run(
    req.user.username, `deleted_user:${user.username}`, req.ip
  );

  res.json({ ok: true });
});

module.exports = router;
