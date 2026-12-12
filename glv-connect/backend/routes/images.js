const express = require("express");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireRole } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { esSuperusuario } = require("../services/superusuario");

const router = express.Router();
router.use(authenticate);

// ─── GOS-141 · LA GALERÍA LA VE QUIEN LA CARGA Y EL SUPERUSUARIO ────────────
//
// LA DECISIÓN ES DEL DUEÑO, respuesta 9: «esta galería solo algunos perfiles
// deben tener acceso. El resto solo recibir las imágenes en los documentos que
// emiten, pero la galería solo quien la carga y el super usuario».
//
// Acá decía «todos pueden leer» y era literal: cualquier usuario autenticado
// veía la biblioteca entera.
//
// LO QUE MEDÍ ANTES DE CERRARLA, Y DESMIENTE MI PROPIA ADVERTENCIA
//
// En la cola de trabajo yo había escrito que cerrarla «deja pantallas en blanco
// si algún panel la consulta para mostrar logos». Fui a comprobarlo en vez de
// creérmelo: `GET /images` tiene UN solo consumidor en todo el frontend, la
// pantalla de la propia galería. Ningún panel la usa para logos. Cerrarla no
// deja nada en blanco, y mi advertencia me habría frenado por nada.
//
// Lo que el resto de la gente sí necesita —las imágenes DENTRO de los
// documentos que emite— no pasa por acá: el membrete y el logo salen de la sede
// (`legal_entities`), que es otro camino y sigue abierto.
//
// SIN AUTOR CONOCIDO, SOLO EL SUPERUSUARIO
//
// Las filas cargadas antes de que existiera la columna no tienen autor. No se
// las atribuyo a nadie: inventarle un dueño a una imagen para que alguien la
// siga viendo es la clase de suposición que después nadie puede deshacer.
router.get("/", (req, res) => {
  const esSuper = esSuperusuario(req.user?.id);
  const rows = esSuper
    ? db.prepare(`SELECT key, file_id, updated_at, uploaded_by
                    FROM image_library ORDER BY key`).all()
    : db.prepare(`SELECT key, file_id, updated_at, uploaded_by
                    FROM image_library WHERE uploaded_by = ? ORDER BY key`)
        .all(req.user?.id ?? null);

  // La respuesta DICE por qué está vacía. Una galería en blanco sin explicación
  // es indistinguible de una galería rota, y es el defecto que este proyecto ya
  // pagó diez veces con las pantallas sin endpoint.
  res.json({ ok: true, images: rows, alcance: esSuper ? "TODAS" : "PROPIAS",
    ...(rows.length ? {} : { aviso: esSuper
      ? "La biblioteca está vacía: todavía no se ha cargado ninguna imagen."
      : "La galería muestra solo las imágenes que usted cargó. Las que cargó " +
        "otra persona no se listan acá, y las imágenes de los documentos que " +
        "usted emite no dependen de esta pantalla." }) });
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

  // GOS-141 · Se guarda QUIÉN la cargó, que es lo que la regla del dueño
  // necesita para decidir quién la ve. En el reemplazo se actualiza también: el
  // dueño de la imagen es quien puso la que está, no quien puso la primera.
  const existing = db.prepare("SELECT key FROM image_library WHERE key = ?").get(key);
  if (existing) {
    db.prepare(`UPDATE image_library
        SET file_id = ?, updated_at = datetime('now'), uploaded_by = ?
      WHERE key = ?`).run(fileId, req.user?.id ?? null, key);
  } else {
    db.prepare("INSERT INTO image_library (key, file_id, uploaded_by) VALUES (?, ?, ?)")
      .run(key, fileId, req.user?.id ?? null);
  }
  const row = db.prepare(
    "SELECT key, file_id, updated_at, uploaded_by FROM image_library WHERE key = ?").get(key);
  res.json(row);
});

module.exports = router;
