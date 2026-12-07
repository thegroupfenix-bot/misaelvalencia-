const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel } = require("../middleware/rbac");

const router = express.Router();
// GOS-24 · Este router se queda en el eje de nivel, a proposito.
//
// `PATCH /:id/active` desactiva a una persona: le corta el acceso al sistema
// completo. El modulo `usuarios` declara VER y EXPORTAR, y nada mas, asi que
// no hay accion de funcion que corresponda a desactivar.
//
// Agregarle EDITAR seria facil y seria una decision que no me toca: hace
// falta saber si desactivar a un companero es una funcion que se concede
// —"coordinador de area puede dar de baja a su gente"— o un acto reservado a
// administracion. Las dos respuestas son defendibles y tienen consecuencias
// distintas el dia que alguien se vaya de la empresa.
//
// Queda como pregunta en docs/COLA_DE_TRABAJO.md.
router.use(authenticate, requireLevel(75));

router.get("/", (req, res) => {
  const rows = db
    .prepare("SELECT id, username, role, name, email, active, created_at FROM users ORDER BY role, username")
    .all();
  res.json(rows);
});

router.patch("/:id/active", (req, res) => {
  const { active } = req.body;
  if (active === undefined) return res.status(400).json({ error: "active requerido" });

  const target = db.prepare("SELECT id, username FROM users WHERE id = ?").get(req.params.id);
  if (!target) return res.status(404).json({ error: "Usuario no encontrado" });

  db.prepare("UPDATE users SET active = ? WHERE id = ?").run(active ? 1 : 0, req.params.id);

  const action = active ? `user_activated:${target.username}` : `user_deactivated:${target.username}`;
  db.prepare("INSERT INTO audit_log (username, action, ip) VALUES (?, ?, ?)").run(req.user.username, action, req.ip);

  res.json({ ok: true });
});

module.exports = router;
