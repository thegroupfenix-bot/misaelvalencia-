const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");

const router = express.Router();
router.use(authenticate);

// GET /images — todos pueden leer
router.get("/", (req, res) => {
  const rows = db.prepare("SELECT key, file_id, updated_at FROM image_library ORDER BY key").all();
  res.json(rows);
});

// PUT /images/:key — solo DIRECTIVO puede editar
// ─── GOS-53 · La función de carga de imágenes por fin abre algo ─────────────
//
// `IMAGENES_CARGA` concede `admin-images.VER`, `CREAR` y `EDITAR`, y ninguna
// ruta exigía ninguno: esta puerta mira el rol DIRECTIVO.
//
// La rama heredada es la LISTA DE ROLES y no un nivel, a propósito:
// `requireRole("DIRECTIVO")` admite ESE rol y nadie más. Traducirlo a un nivel
// admitiría a todo rol de ese nivel o más, que es una ampliación silenciosa.
// `canByEither` acepta una lista de roles, así que pasa exactamente quien pasaba
// y además quien tenga la función.
//
// Este PUT crea la entrada si no existe y la reemplaza si existe, así que lleva
// los dos verbos de la función: `CREAR` para la primera vez y `EDITAR` para el
// reemplazo. Se exige EDITAR, que es el caso más fuerte de los dos: quien puede
// reemplazar una imagen de la marca puede ponerla por primera vez.
const editarImagen = requirePermOrLevel("admin-images", "EDITAR", ["DIRECTIVO"]);

router.put("/:key", editarImagen, (req, res) => {
  const { key } = req.params;
  const { fileId } = req.body;
  if (fileId === undefined) return res.status(400).json({ error: "fileId requerido" });

  const existing = db.prepare("SELECT key FROM image_library WHERE key = ?").get(key);
  if (existing) {
    db.prepare("UPDATE image_library SET file_id = ?, updated_at = datetime('now') WHERE key = ?").run(fileId, key);
  } else {
    db.prepare("INSERT INTO image_library (key, file_id) VALUES (?, ?)").run(key, fileId);
  }
  const row = db.prepare("SELECT key, file_id, updated_at FROM image_library WHERE key = ?").get(key);
  res.json(row);
});

module.exports = router;
