const jwt = require("jsonwebtoken");
const db  = require("../db/database");

const COOKIE_NAME = "glv_token";

function authenticate(req, res, next) {
  // Cookie-only authentication — Bearer/Authorization header is intentionally NOT accepted.
  // The portal migrated to httpOnly session cookies; accepting Bearer tokens from JS
  // would re-open the XSS attack surface that cookie auth was meant to close.
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return res.status(401).json({ error: "No autenticado" });

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (_) {
    return res.status(401).json({ error: "Token inválido o expirado" });
  }

  // Verify user is still active in DB
  try {
    const user = db.prepare(
      `SELECT id, username, role, active, name, email, linked_client_id, position_id
         FROM users WHERE id = ?`
    ).get(payload.id);
    if (!user || !user.active) {
      return res.status(401).json({ error: "Usuario inactivo o no encontrado" });
    }
    // linked_client_id se toma de la BD (no del JWT): un vínculo creado, cambiado o retirado tras el login se refleja de inmediato.
    //
    // position_id, por la misma razón y por una más grave.
    //
    // `effectiveFunctionIds` resuelve las funciones del usuario leyendo
    // `user.position_id`. Como este campo NO estaba aquí, sobre una petición
    // HTTP siempre valía undefined, las funciones del cargo salían vacías y
    // **todo el eje de acciones por cargo no tenía ningún efecto**. La
    // pantalla de Cargos y Accesos permitía configurarlo y la configuración
    // no se aplicaba a nada: el sistema resolvía siempre por el camino de
    // compatibilidad por nivel de rol.
    //
    // Sale de la base y no del token a propósito: quitarle el cargo a alguien
    // debe surtir efecto de inmediato, no cuando expire su sesión.
    req.user = { ...payload, role: user.role, name: user.name, email: user.email,
                 linked_client_id: user.linked_client_id || null,
                 position_id: user.position_id ?? null };
  } catch (err) {
    // Fail-closed: si la BD no responde no se confía en el rol ni el vínculo del JWT.
    console.error("[authenticate] fallo de consulta de usuario:", err && err.message);
    return res.status(503).json({ error: "Servicio no disponible. Intente de nuevo." });
  }
  next();
}

module.exports = { authenticate, COOKIE_NAME };
