const express = require("express");
const bcrypt  = require("bcryptjs");
const jwt     = require("jsonwebtoken");
const crypto  = require("crypto");
const db      = require("../db/database");
const { bitacora, guard } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const { authenticate, COOKIE_NAME } = require("../middleware/auth");
const { authLimiter, resetLimiter } = require("../middleware/rateLimiter");

const router = express.Router();

// ─── GOS-36 · Demora creciente, sin bloqueo ─────────────────────────────────
//
// LO QUE HABÍA Y POR QUÉ NO SERVÍA
//
// Cinco intentos y bloqueo de quince minutos, con identificador `IP:usuario`.
// Dos problemas, y se los planteé al dueño:
//
//   1. SE ELUDE ROTANDO LA IP. El contador cuelga de la IP, así que un
//      atacante cambia de salida y vuelve a cero. Contra fuerza bruta real
//      —que viene de muchas IP— el bloqueo no estorba.
//   2. UN BLOQUEO POR CUENTA ES UN ARMA. Si el contador colgara solo del
//      usuario, cualquiera podría dejar a un empleado afuera fallándole la
//      contraseña cinco veces a propósito, justo cuando necesita entrar.
//
// Respondió que sí a la demora creciente sin bloqueo.
//
// CÓMO QUEDA
//
// El contador cuelga del USUARIO, no de la IP: rotar de salida ya no lo
// reinicia. Y en lugar de bloquear, la respuesta FALLIDA se demora, y la
// demora crece con los fallos recientes.
//
// LA DEMORA SOLO SE APLICA AL FALLO, Y ESO ES LO QUE DESARMA EL ABUSO
//
// Una contraseña correcta responde de inmediato aunque haya veinte fallos
// encima, y además limpia el contador. Así que alguien que le falle la
// contraseña a un compañero a propósito no le quita el acceso: la persona
// escribe bien su contraseña y entra sin esperar un segundo. Lo único que el
// atacante consigue es hacer más lento su propio ataque, que es exactamente el
// objetivo.
//
// POR QUÉ LA ESCALA ES ASÍ
//
// Los dos primeros fallos no esperan: equivocarse dos veces es humano y
// castigarlo molesta a la gente sin frenar a nadie. Del tercero en adelante
// duplica, y se detiene en ocho segundos.
//
// El tope existe porque la demora la paga el servidor manteniendo la petición
// abierta: sin tope, un atacante podría abrir miles de conexiones lentas y la
// defensa se volvería el ataque. Ocho segundos por intento bajan un ataque de
// miles de pruebas por minuto a siete, y eso ya lo hace inviable.
const DEMORAS_MS = [0, 0, 1000, 2000, 4000, 8000];
const DEMORA_MAXIMA_MS = 8000;

// A partir de cuántos fallos seguidos se deja constancia en auditoría. No
// bloquea: avisa. El dueño pidió que seguridad reciba alertas, y un ataque
// contra una cuenta concreta es justo lo que hay que poder ver después.
const FALLOS_PARA_ALERTA = 10;

// Los fallos viejos no cuentan. Sin ventana, alguien que se equivocó tres
// veces hace seis meses arrastraría la demora para siempre.
const VENTANA_FALLOS_MIN = 30;
// Hash señuelo para igualar el tiempo de respuesta cuando el usuario NO existe.
// Sin él, bcrypt solo se ejecuta cuando la cuenta existe, de modo que un
// usuario inexistente responde en ~2 ms y uno existente con contraseña errónea
// en ~45 ms: esa diferencia es un oráculo de enumeración de usuarios
// (verificado en vivo en la segunda pasada de seguridad, 2026-12-07).
const DUMMY_HASH = bcrypt.hashSync("tiempo-constante-no-usar", 10);
const RESET_TTL_MS  = 60 * 60 * 1000;
const MIN_PW_LENGTH = 12;
const IS_PROD       = (process.env.NODE_ENV || "").toLowerCase() === "production";

// GOS-30 · La séptima copia de la tabla de niveles, y la encontró el trinquete
// de la prueba, no una auditoría.
//
// Esta omitía CINCO roles —JEFE_OPERACION_TIERRA, VETERINARIO, ZOOTECNISTA,
// COMMERCIAL_MANAGER y COMMERCIAL_AGENT—, dos más que las otras seis.
//
// Hoy no tenía efecto, y vale decirlo con precisión: su único uso es un umbral
// de 90 en `/auth/migration-status`, y los cinco roles omitidos están todos por
// debajo de 90, así que la respuesta era la correcta por casualidad.
//
// Se borra igual porque era un arma cargada: el próximo que usara este
// ayudante con un umbral de 50 habría dejado afuera al veterinario sin que
// nada lo señalara, y el defecto habría aparecido en una pantalla que no tiene
// nada que ver con autenticación.
const { ROLE_LEVEL } = require("../middleware/rbac");

function roleLevel(role) { return ROLE_LEVEL[role] || 0; }

function buildPayload(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    name: user.name,
    email: user.email,
    department: user.department || null,
    position: user.position || null,
    preferred_lang: user.preferred_lang || "es",
    first_login: user.first_login || 0,
    profile_completed: user.profile_completed || 0,
    linked_client_id: user.linked_client_id || null,
  };
}

function setCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure:   IS_PROD,
    sameSite: IS_PROD ? "strict" : "lax",
    maxAge:   8 * 60 * 60 * 1000,
    path:     "/",
  });
}

// ── Rate-limiting helpers ────────────────────────────────────────────────────

// Cuántos fallos seguidos lleva esta cuenta dentro de la ventana, y qué demora
// le corresponde al PRÓXIMO fallo.
//
// No devuelve `blocked` porque ya no se bloquea: devolver un campo que nadie
// usa invita a que alguien lo vuelva a usar.
function demoraPorFallos(identifier) {
  const row = db.prepare(
    "SELECT attempt_count, last_attempt FROM login_attempts WHERE identifier = ?"
  ).get(identifier);
  if (!row) return { fallos: 0, demoraMs: 0 };

  // Fuera de la ventana el contador se ignora. No se borra acá —borrar en una
  // lectura esconde el rastro de un ataque que terminó hace una hora— se
  // ignora para la demora y se reinicia al siguiente fallo.
  const ultimo = row.last_attempt ? Date.parse(`${row.last_attempt.replace(" ", "T")}Z`) : 0;
  if (!ultimo || Date.now() - ultimo > VENTANA_FALLOS_MIN * 60 * 1000) {
    return { fallos: 0, demoraMs: 0, vencido: true };
  }

  const n = row.attempt_count || 0;
  const demoraMs = n < DEMORAS_MS.length ? DEMORAS_MS[n] : DEMORA_MAXIMA_MS;
  return { fallos: n, demoraMs };
}

const esperar = (ms) => ms > 0
  ? new Promise(r => setTimeout(r, ms))
  : Promise.resolve();

function recordFailedAttempt(identifier) {
  // `last_attempt` va en el SELECT, y la primera versión lo olvidó.
  //
  // Sin esa columna, `existing.last_attempt` era `undefined`, la ventana salía
  // siempre falsa y el contador se quedaba clavado en 1: la demora NUNCA se
  // habría aplicado y nada habría dado error. Es el mismo modo de fallo que
  // este sistema produce una y otra vez —no se cae, acepta y se comporta mal—
  // y lo encontró una prueba que medía los milisegundos, no leer el código.
  const existing = db.prepare(
    "SELECT id, attempt_count, last_attempt FROM login_attempts WHERE identifier = ?")
    .get(identifier);
  const now = new Date();
  if (!existing) {
    db.prepare(
      "INSERT INTO login_attempts (identifier, attempt_count, last_attempt) VALUES (?, 1, ?)"
    ).run(identifier, now.toISOString().slice(0, 19).replace("T", " "));
    return 1;
  }
  // Si el último fallo quedó fuera de la ventana, el contador arranca de nuevo.
  const ultimo = existing.last_attempt
    ? Date.parse(`${existing.last_attempt.replace(" ", "T")}Z`) : 0;
  const dentroDeVentana = ultimo && (now.getTime() - ultimo) <= VENTANA_FALLOS_MIN * 60 * 1000;
  const newCount = dentroDeVentana ? existing.attempt_count + 1 : 1;

  // `locked_until` se deja SIEMPRE en nulo: ya no se bloquea. La columna se
  // conserva en la tabla porque borrarla exige migrar, y un nulo constante no
  // hace daño; lo que sí haría daño es que alguien vuelva a escribirla sin
  // darse cuenta de que el bloqueo se quitó a propósito.
  db.prepare(
    "UPDATE login_attempts SET attempt_count = ?, locked_until = NULL, last_attempt = ? WHERE identifier = ?"
  ).run(newCount, now.toISOString().slice(0, 19).replace("T", " "), identifier);

  return newCount;
}

function clearAttempts(identifier) {
  db.prepare("DELETE FROM login_attempts WHERE identifier = ?").run(identifier);
}

// ── POST /auth/login ─────────────────────────────────────────────────────────

router.post("/login", guard(async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "Usuario y contraseña requeridos" });
  }

  // GOS-36 · El contador cuelga del USUARIO, no de la IP.
  //
  // Antes era `IP:usuario`, y eso se elude rotando de salida: el atacante
  // cambia de IP y el contador vuelve a cero. Contra fuerza bruta real —que
  // viene de muchas IP— el bloqueo no estorbaba.
  //
  // El usuario se normaliza igual que en la consulta de abajo, porque si el
  // contador distinguiera mayúsculas se reiniciaría alternando "Pedro" y
  // "pedro".
  const identifier = username.toLowerCase().slice(0, 64);
  const estado = demoraPorFallos(identifier);

  const user = db.prepare("SELECT * FROM users WHERE username = ? AND active = 1").get(username.toLowerCase());

  // Se compara SIEMPRE, exista o no el usuario: contra su hash real si existe,
  // contra el hash señuelo si no, para que el tiempo de respuesta no delate
  // qué cuentas existen. No cortocircuitar con `!user ||` es la parte que
  // cierra el oráculo de temporización.
  const passwordOk = user
    ? bcrypt.compareSync(password, user.password)
    : (bcrypt.compareSync(password, DUMMY_HASH), false);

  if (!passwordOk) {
    const fallos = recordFailedAttempt(identifier);

    // ─── La demora va ACÁ, solo en el fallo ─────────────────────────────────
    //
    // Una contraseña correcta responde de inmediato aunque haya veinte fallos
    // encima. Eso es lo que desarma el abuso: alguien que le falle la
    // contraseña a un compañero a propósito no le quita el acceso, porque la
    // persona escribe bien su contraseña y entra sin esperar. Lo único que el
    // atacante logra es hacer más lento su propio ataque.
    //
    // La demora se calcula con el conteo de ANTES de este fallo, que es el que
    // ya estaba anunciado en el intento anterior. Usar el de después
    // adelantaría un escalón sin ganar nada.
    //
    // Y se aplica exista o no la cuenta: si solo se demoraran las cuentas
    // existentes, la demora misma sería un oráculo de enumeración, que es el
    // defecto que el hash señuelo de arriba vino a cerrar. Sería absurdo
    // cerrarlo por un lado y abrirlo por otro.
    await esperar(estado.demoraMs);

    if (fallos === FALLOS_PARA_ALERTA) {
      // Una sola vez al cruzar el umbral, no en cada intento: un ataque de mil
      // intentos llenaría la auditoría de mil líneas iguales y taparía todo lo
      // demás. No bloquea, avisa.
      try {
        bitacora(req, {
          action: `LOGIN_FALLOS_REPETIDOS:${fallos}`,
          username: identifier,
          ip: req.ip || ""
        });
      } catch (_) { /* la auditoría nunca bloquea el login */ }
    }

    return res.status(401).json({ error: "Credenciales incorrectas" });
  }

  clearAttempts(identifier);

  const payload = buildPayload(user);
  const token = jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "8h",
  });

  setCookie(res, token);
  // GOS-47 · `organizationId` explícito: el middleware de autenticación no ha
  // corrido todavía, así que `req.user` es undefined y la fila quedaría sin
  // dueño. Un inicio de sesión es justo lo que el auditor tiene que ver.
  bitacora(req, { action: "login", username: user.username, ip: req.ip,
                  organizationId: user.organization_id ?? null });

  // Return user payload only — token is in httpOnly cookie, never in response body
  res.json({ user: payload });
}));

// ── POST /auth/logout ────────────────────────────────────────────────────────

router.post("/logout", authenticate, (req, res) => {
  res.clearCookie(COOKIE_NAME, { path: "/" });
  bitacora(req, { action: "logout", username: req.user.username, ip: req.ip });
  res.json({ ok: true });
});

// ── GET /auth/me ─────────────────────────────────────────────────────────────

router.get("/me", authenticate, (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado" });
  res.json(buildPayload(user));
});

// ── POST /auth/change-password ───────────────────────────────────────────────

router.post("/change-password", authenticate, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!newPassword || newPassword.length < MIN_PW_LENGTH) {
    return res.status(400).json({ error: `La nueva contraseña debe tener al menos ${MIN_PW_LENGTH} caracteres` });
  }

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

  if (!user.first_login) {
    if (!currentPassword || !bcrypt.compareSync(currentPassword, user.password)) {
      return res.status(401).json({ error: "Contraseña actual incorrecta" });
    }
  }

  const hash = bcrypt.hashSync(newPassword, 10);
  const AGENT_ROLES = new Set(["AGENTE", "LOGISTICS", "CLIENT", "SUPPLIER"]);
  const needsProfile = AGENT_ROLES.has(user.role) ? 0 : 1;
  db.prepare(
    "UPDATE users SET password = ?, first_login = 0, password_changed = 1, profile_completed = ? WHERE id = ?"
  ).run(hash, needsProfile, user.id);
  bitacora(req, { action: "password_changed", username: user.username, ip: req.ip,
                  organizationId: user.organization_id ?? null });

  // Refresh cookie with new token
  const newPayload = buildPayload({ ...user, first_login: 0, profile_completed: needsProfile });
  const token = jwt.sign(newPayload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "8h",
  });
  setCookie(res, token);

  res.json({ ok: true, message: "Contraseña actualizada" });
});

// ── POST /auth/forgot-password ───────────────────────────────────────────────

router.post("/forgot-password", authLimiter, (req, res) => {
  const { email } = req.body;
  // Always respond success to avoid user enumeration
  res.json({ ok: true, message: "Si el correo existe, recibirás instrucciones." });

  if (!email) return;
  try {
    const user = db.prepare("SELECT id, email, username, active, organization_id FROM users WHERE email = ? AND active = 1").get(email);
    if (!user) return;

    const rawToken   = crypto.randomBytes(32).toString("hex");
    const tokenHash  = crypto.createHash("sha256").update(rawToken).digest("hex");
    const now        = new Date();
    const expiresAt  = new Date(now.getTime() + RESET_TTL_MS).toISOString().slice(0, 19).replace("T", " ");
    const createdAt  = now.toISOString().slice(0, 19).replace("T", " ");

    db.prepare(
      "INSERT INTO password_reset_tokens (token_hash, user_id, created_at, expires_at, created_from_ip) VALUES (?, ?, ?, ?, ?)"
    ).run(tokenHash, user.id, createdAt, expiresAt, (req.ip || "").slice(0, 45));

    const resetUrl = `${process.env.CLIENT_ORIGIN || ""}/reset-password?token=${rawToken}`;
    try {
      const { sendPasswordResetEmail } = require("../utils/email");
      sendPasswordResetEmail(user, resetUrl).catch(() => {});
    } catch (_) {}

    bitacora(req, { action: "forgot_password_requested", username: user.username,
                    ip: req.ip, organizationId: user.organization_id ?? null });
  } catch (e) {
    console.error("[forgot-password] error:", e.message);
  }
});

// ── POST /auth/reset-password ────────────────────────────────────────────────

// ─── GOS-260 · EL LÍMITE QUE LE FALTABA AL RESTABLECIMIENTO ─────────────────
//
// `forgot-password` lleva `authLimiter` —5 intentos cada 15 minutos— y
// `reset-password` no llevaba ninguno propio: solo el límite global de la API,
// que es mucho más amplio porque tiene que dejar trabajar al sistema entero.
//
// LO QUE ESO DEJABA ABIERTO
//
// El token del enlace es la única credencial de esta ruta. Sin límite propio,
// se puede probar token tras token hasta acertar, y el único costo por intento
// es un `sha256`: ni bcrypt, ni una consulta costosa. Un token válido
// cambia la contraseña de un usuario y lo deja con `first_login = 0`, o sea
// listo para entrar.
//
// El token es de 32 bytes al azar, así que adivinarlo no es realista; lo que el
// límite cierra es el intento MASIVO, que es gratis hoy. Y el asimétrico es lo
// que delata el olvido: pedir el enlace está limitado y usarlo no.
//
// EL LÍMITE SE DIMENSIONA POR LA AMENAZA, NO POR SIMETRÍA.
//
// Mi primera versión le puso el mismo límite que a `forgot-password` —5 cada 15
// minutos— «porque son del mismo flujo». La suite me lo tumbó: una prueba que
// hace siete intentos seguidos empezó a recibir 429 en el sexto.
//
// Y tenía razón sobre algo real: varias personas comparten una IP detrás del
// enrutador de una oficina. Con 5 por IP, tres personas restableciendo su
// contraseña en la misma media hora, cada una equivocándose una vez, bloquean a
// la cuarta. El motivo del límite está en `middleware/rateLimiter.js`.
router.post("/reset-password", resetLimiter, (req, res) => {
  const { token, newPassword } = req.body;
  if (!token || !newPassword) {
    return res.status(400).json({ error: "Token y nueva contraseña requeridos" });
  }
  if (newPassword.length < MIN_PW_LENGTH) {
    return res.status(400).json({ error: `La contraseña debe tener al menos ${MIN_PW_LENGTH} caracteres` });
  }

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const row = db.prepare(
    `SELECT id, user_id, used_at,
            COALESCE(unixepoch(expires_at) <= unixepoch('now'), 1) AS expired
       FROM password_reset_tokens WHERE token_hash = ?`
  ).get(tokenHash);

  if (!row) return res.status(400).json({ error: "Token inválido o expirado" });
  if (row.used_at) return res.status(400).json({ error: "Token ya utilizado" });
  if (row.expired) return res.status(400).json({ error: "Token expirado" });

  const user = db.prepare("SELECT * FROM users WHERE id = ? AND active = 1").get(row.user_id);
  if (!user) return res.status(400).json({ error: "Usuario no encontrado" });

  const hash = bcrypt.hashSync(newPassword, 10);
  const now  = new Date().toISOString().slice(0, 19).replace("T", " ");

  db.transaction(() => {
    db.prepare("UPDATE users SET password = ?, first_login = 0, password_changed = 1 WHERE id = ?").run(hash, user.id);
    db.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE id = ?").run(now, row.id);
  })();

  bitacora(req, { action: "password_reset", username: user.username, ip: req.ip,
                  organizationId: user.organization_id ?? null });
  res.json({ ok: true, message: "Contraseña restablecida exitosamente" });
});

// ── GET /auth/migration-status (level 90+) ───────────────────────────────────

router.get("/migration-status", authenticate, (req, res) => {
  if (roleLevel(req.user.role) < 90) {
    return res.status(403).json({ error: "Acceso denegado" });
  }
  try {
    res.json(db.getMigrationStatus());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
