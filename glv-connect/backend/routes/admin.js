const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db/database");
const { bitacora } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const { authenticate } = require("../middleware/auth");
const { requireAdmin, ADMINS, ALL_ROLES, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");

const router = express.Router();

// ─── GOS-53 · La función ADMIN_USUARIOS por fin abre algo ────────────────────
//
// EL DEFECTO
//
// `ADMIN_USUARIOS` —«Administración de usuarios: crear funcionarios y
// asignarles cargo»— concede `admin-users.VER`, `CREAR`, `EDITAR` y
// `usuarios.VER`. Y NINGUNA ruta del sistema exigía ninguno de los cuatro:
// este router estaba cerrado con `requireAdmin`, que mira el rol.
//
// O sea que el super usuario concedía la función, la pantalla decía
// «concedida», y no abría nada. Eran cuatro funciones así de 63; esta es la
// primera.
//
// POR QUÉ LA RAMA HEREDADA ES UNA LISTA DE ROLES Y NO UN NIVEL
//
// `requireAdmin` admite exactamente {SUPER_ADMIN, CORPORATE_ADMIN}. Traducirlo
// a un nivel admitiría a TODO rol de ese nivel o más, que es una ampliación
// silenciosa: el nivel de CORPORATE_ADMIN lo tienen otros roles que hoy no
// administran usuarios.
//
// `canByEither` ya acepta una lista de roles como rama heredada —está escrito y
// documentado en `services/permissionAccess.js`— así que se preserva EXACTAMENTE
// quién pasa hoy y se suma el eje de funciones. Nadie gana acceso por este
// cambio salvo quien tenga la función concedida a propósito.
//
// POR QUÉ LA PUERTA DEL ROUTER ES `VER` Y CADA ESCRITURA PIDE LO SUYO
//
// Si la puerta del router fuera la única, quien tenga solo `admin-users.VER`
// llegaría a `POST` y a `PATCH`. Eso es la escalada que GOS-48 cerró en quince
// verbos y no la voy a reintroducir acá. El router deja entrar, y cada escritura
// exige su propio verbo.
const verUsuarios    = requirePermOrLevel("admin-users", "VER", [...ADMINS]);
const crearUsuario   = requirePermOrLevel("admin-users", "CREAR", [...ADMINS]);
const editarUsuario  = requirePermOrLevel("admin-users", "EDITAR", [...ADMINS]);

router.use(authenticate, verUsuarios);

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
    bitacora(req, {
      action: `denied_role_grant:${role}:user_${targetId ?? "nuevo"}`,
      username: req.user?.username ?? null,
      ip: req.ip
    });
  } catch { /* la auditoría nunca bloquea la negación */ }
}

// GET /admin/users — list all users with profile data
router.get("/users", (req, res) => {
  // ─── GOS-165 · EL SEGUNDO DIRECTORIO, Y ES MÁS DIRECTORIO QUE EL PRIMERO ──
  //
  // GOS-164 cerró `GET /users`, que devolvía nombre, usuario, cargo y correo de
  // las tres empresas. Este devolvía lo mismo MÁS el área, el país y el
  // teléfono, y seguía abierto: el arreglo quedó en una de dos puertas.
  //
  // Lo encontré midiendo las ENUMERACIONES de `users` —las consultas que
  // devuelven más de una persona, no las que buscan a UNA por su id—. Son trece
  // en todo el sistema, y dos eran directorios completos.
  //
  // El alcance se resuelve ANTES de consultar, como en los routers que ya lo
  // hacen: el `1=1` de `filtroDeActor` es correcto para una llamada sin actor y
  // es un hueco cuando el actor existe y está mal configurado.
  const a = tenant.scope(req.user);
  if (!a.ok) return res.status(403).json({ ok: false, error: a.error, detail: a.detail });
  const f = tenant.filterFor(req.user, { alias: "u" });
  // La variable se llama  y no : las detectoras de alcance
  // reconocen un fragmento interpolado cuyo nombre contiene `sql`, y es la
  // convención del repositorio. Ajustar el nombre es ajustarse a la convención;
  // ensanchar la detectora para que acepte otro nombre la vuelve un sello.
  // Se llama `whereSql` y no `where`: las detectoras de alcance reconocen un
  // fragmento interpolado cuyo nombre contiene `sql`, y es la convención del
  // repositorio. Ajustar el nombre es ajustarse a la convención; ensanchar la
  // detectora para que acepte otro nombre la vuelve un sello de goma.
  const whereSql = f.sql || "1=1";
  const users = db.prepare(`
    SELECT u.id, u.username, u.role, u.name, u.email, u.department, u.position,
           u.country, u.preferred_lang, u.first_login, u.active, u.created_at,
           u.profile_completed,
           p.cargo, p.phone, p.completed as agent_profile_completed
    FROM users u
    LEFT JOIN agent_profiles p ON p.user_id = u.id
    WHERE ${whereSql}
    ORDER BY u.role, u.name
  `).all(...(f.args || []));
  res.json(users);
});

// POST /admin/users — create new user
router.post("/users", crearUsuario, (req, res) => {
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

  // ALCANCE GLOBAL A PROPOSITO: comprueba que el NOMBRE DE USUARIO no esté
  // tomado, y ese nombre es único en TODO el sistema. Acotarlo por empresa
  // dejaría que dos empresas registraran el mismo usuario, y entonces el inicio
  // de sesión no sabría a quién autenticar.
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

  bitacora(req, { action: `created_user:${username}`, username: req.user.username, ip: req.ip });

  const created = db.prepare("SELECT id, username, role, name, email, department, position, preferred_lang, first_login, active, created_at FROM users WHERE id = ?").get(result.lastInsertRowid);
  res.status(201).json(created);
});

// PATCH /admin/users/:id — update user (role, active, department, etc.)
router.patch("/users/:id", editarUsuario, (req, res) => {
  const { role, active, department, position, country, preferred_lang, name, email } = req.body;
  // GOS-166 · La guarda de empresa, y acá pesa más que en una lectura: esta
  // ruta EDITA la ficha de una persona —su nombre, su correo, su área, su
  // cargo—. Medí que una empresa editaba la ficha de alguien de otra.
  const puedeEditar = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
  if (!puedeEditar.ok) return res.status(404).json({ error: "Usuario no encontrado" });
  // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` comparó las dos empresas.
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

  bitacora(req, { action: `updated_user:${user.username}`, username: req.user.username, ip: req.ip });

  // ALCANCE COMPROBADO ARRIBA: es la respuesta del PATCH, y la guarda
  // `puedeSobreUsuario` corre al comienzo de este manejador. Está a más de
  // veinticinco líneas, que es la ventana de la detectora, así que lleva marca:
  // sin ella la detectora pediría una segunda comprobación del mismo id.
  const updated = db.prepare("SELECT id, username, role, name, email, department, position, preferred_lang, first_login, active FROM users WHERE id = ?").get(req.params.id);
  res.json(updated);
});

// POST /admin/users/:id/reset-password — reset to temp password
router.post("/users/:id/reset-password", requireAdmin, (req, res) => {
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

  bitacora(req, {
    action: `reset_password:${user.username}`,
    username: req.user.username,
    ip: req.ip
  });

  res.json({ ok: true, message: "Contraseña restablecida. El usuario deberá cambiarla en su próximo inicio de sesión." });
});

// GET /admin/roles — list all available roles
router.get("/roles", (req, res) => {
  res.json(ALL_ROLES);
});

// DELETE /admin/users/:id — permanently delete user
router.delete("/users/:id", requireAdmin, (req, res) => {
  // ─── GOS-167 · BORRAR es lo más irreversible de esta ruta ────────────────
  //
  // No miraba la empresa: medí que una empresa del grupo borraba
  // PERMANENTEMENTE a una persona de otra. Las guardas que había —no borrar un
  // SUPER_ADMIN ajeno, no borrarse a sí mismo— son de rango y de identidad, no
  // de empresa.
  const puedeBorrar = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
  if (!puedeBorrar.ok) return res.status(404).json({ error: "Usuario no encontrado" });
  // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` comparó las dos empresas.
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

  if (user.role === "SUPER_ADMIN" && req.user.id !== user.id) {
    return res.status(403).json({ error: "No puede eliminar un Super Admin" });
  }

  if (user.id === req.user.id) {
    return res.status(400).json({ error: "No puede eliminar su propia cuenta" });
  }

  // ALCANCE COMPROBADO ARRIBA: mismo id ya comprobado al comienzo del manejador.
  db.prepare("DELETE FROM users WHERE id = ?").run(req.params.id);
  bitacora(req, { action: `deleted_user:${user.username}`, username: req.user.username, ip: req.ip });

  res.json({ ok: true });
});

module.exports = router;
