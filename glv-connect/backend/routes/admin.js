const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db/database");
const { bitacora } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const { authenticate } = require("../middleware/auth");
const { requireAdmin, ADMINS, ALL_ROLES, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel, canByEither } = require("../services/permissionAccess");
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

  // GOS-349 · LA EMPRESA, que esta ruta no estampaba.
  //
  // El defecto: `INSERT INTO users` no incluía `organization_id`, así que TODA
  // persona dada de alta desde la pantalla nacía SIN EMPRESA. Lo destapó la
  // prueba de la función de seguridad de accesos al intentar desactivar a quien
  // acababa de crear: el servidor respondía «Usuario no encontrado», porque el
  // filtro de empresa no la encuentra.
  //
  // Lo que eso rompe, medido y no supuesto:
  //   · no se la puede desactivar ni editar —queda fuera del alcance de la
  //     pantalla que la creó—, así que el día que esa persona se vaya de la
  //     empresa su acceso no se puede cortar desde acá;
  //   · los consecutivos que emita salen SIN el segmento de la empresa
  //     (`DSP-2026-00001` en vez de `DSP-GLV-2026-00001`), que es el mismo
  //     defecto que nueve pruebas habían fijado como «el formato del sistema»;
  //   · y la nómina no la cuenta, porque el costo de personal es por empresa.
  //
  // Se toma la del creador. Si el creador no tiene, se RECHAZA en vez de crear
  // un huérfano: un alta que falla se ve y se arregla; un usuario sin empresa no
  // se ve hasta que alguien necesita darlo de baja.
  // Se resuelve con `empresaDeUsuario`, que LEE LA BASE, y no con
  // `req.user.organization_id`: el token no lleva ese campo. Mi primera versión
  // lo leía de `req.user` y la prueba la rechazó — habría bloqueado TODAS las
  // altas, un falso bloqueo peor que el defecto que vine a cerrar. Es también la
  // única función que resuelve esto en el repositorio: calcularlo acá otra vez
  // es cómo las dos copias de una regla se desincronizan.
  const orgDelCreador = tenant.empresaDeUsuario(req.user?.id);
  if (!orgDelCreador) {
    return res.status(409).json({
      error: "CREADOR_SIN_EMPRESA",
      detail: "Su propio usuario no tiene empresa asignada, así que la persona " +
        "que dé de alta nacería sin empresa: no se la podría desactivar ni " +
        "editar después, y sus documentos saldrían mal numerados. Pídale a un " +
        "administrador que le asigne la empresa a su usuario primero.",
    });
  }

  // GOS-349 · EL CARGO DEL CATÁLOGO, que la pantalla exige y la ruta tiraba.
  //
  // `position` es texto libre y `position_id` es el cargo costeado. El dueño
  // contestó que los cargos sí deben asignarse (P4), y la pantalla lo pide
  // obligatorio; sin esto la ruta descartaba el valor en silencio y la nómina
  // habría seguido en cero con el cargo "asignado" en la pantalla.
  //
  // No se exige acá, se VALIDA: exigirlo en la ruta con el catálogo vacío
  // bloquearía dar de alta a nadie, y eso convierte una respuesta del dueño en
  // una pantalla que no se puede usar.
  const position_id = req.body?.position_id ?? null;
  if (position_id != null) {
    // `positions` NO tiene columna de empresa: es un catálogo COMPARTIDO por
    // las tres, igual que `clients`. Lo comprobé en el esquema antes de filtrar
    // por una columna que no existe —la consulta habría reventado en producción
    // justo al dar de alta a alguien—. Se valida con lo que la tabla sí tiene.
    const cargo = db.prepare(
      "SELECT id, active FROM positions WHERE id = ?").get(position_id);
    if (!cargo) {
      return res.status(400).json({
        error: "CARGO_INVALIDO",
        detail: "Ese cargo no existe en el catálogo.",
      });
    }
    if (!cargo.active) {
      return res.status(400).json({
        error: "CARGO_INACTIVO",
        detail: "Ese cargo está dado de baja en el catálogo. Un cargo inactivo " +
          "no tiene costo vigente, así que la persona quedaría sin costear.",
      });
    }
  }

  const hash = bcrypt.hashSync(temporary_password, 10);

  const result = db.prepare(`
    INSERT INTO users (username, password, role, name, email, department, position, country, preferred_lang, first_login, created_by, organization_id, position_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    username.toLowerCase(), hash, role, name, email,
    department || null, position || null, country || null,
    preferred_lang || "es", req.user.id, orgDelCreador, position_id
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

  // ─── GOS-443 · ESTA RUTA YA NO TOCA `active` ──────────────────────────────
  //
  // El dueño pidió una persona de seguridad de accesos «que tenga la facultad
  // de agregar y eliminar usuarios», y el catálogo de funciones lo refleja:
  //
  //   ADMIN_USUARIOS        → CREAR, EDITAR, VER    (NO ANULAR)
  //   SEGURIDAD_DE_ACCESOS  → CREAR, VER, ANULAR    (NO EDITAR)
  //
  // Desactivar a alguien le corta el acceso al sistema entero: es un acto de
  // ANULAR, no de EDITAR. Esta ruta está guardada por EDITAR y escribía
  // `active` junto al nombre y el correo, así que la separación se saltaba
  // mandando un campo más en el cuerpo. Medido con un usuario que tenía CREAR,
  // EDITAR y VER pero no ANULAR: la ruta de activación le daba 403 nombrando el
  // permiso que le faltaba, y ÉSTA le daba 200 y dejaba la cuenta inactiva.
  //
  // SE RECHAZA EN VEZ DE IGNORARSE EN SILENCIO. Ignorar el campo dejaría a la
  // pantalla creyendo que desactivó a alguien que sigue entrando, que es peor
  // que no dejarla: un permiso que parece aplicado y no lo está.
  if (active !== undefined) {
    return res.status(403).json({ ok: false, error: "DESACTIVAR_EXIGE_ANULAR",
      detail: "Cambiar el estado de una cuenta le corta o le devuelve el acceso " +
              "al sistema, así que es una facultad aparte de editar la ficha. " +
              "Va por PATCH /users/:id/active, que exige el permiso ANULAR.",
      ruta: `PATCH /users/${req.params.id}/active` });
  }

  db.prepare(`
    UPDATE users SET
      role = COALESCE(?, role),
      department = COALESCE(?, department),
      position = COALESCE(?, position),
      country = COALESCE(?, country),
      preferred_lang = COALESCE(?, preferred_lang),
      name = COALESCE(?, name),
      email = COALESCE(?, email)
    WHERE id = ?
  `).run(role || null,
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
// ─── GOS-349 · QUÉ PUEDE HACER QUIEN PREGUNTA ───────────────────────────────
//
// La pantalla necesita saber si ofrecer «Dar de alta», «Desactivar» y
// «Eliminar». Deducirlo del ROL en el navegador sería adivinar: con el eje
// aditivo, una persona de nivel bajo puede tener `SEGURIDAD_DE_ACCESOS`
// concedida y entonces SÍ puede dar de alta, y el navegador no lo sabe.
//
// Y ofrecer un botón que el servidor va a rechazar es peor que no ofrecerlo:
// enseña que los botones mienten. Es la misma decisión que la pantalla de
// autoridad de GOS-169.
//
// Se calcula con `canByEither`, LA MISMA función que guarda las rutas, con los
// mismos argumentos. Dos cálculos distintos de lo mismo es cómo la pantalla y el
// servidor se desincronizan; acá no pueden.
router.get("/users/puedo", (req, res) => {
  const permisos = {
    crear:      canByEither(req.user, "admin-users", "CREAR",  [...ADMINS]).ok,
    editar:     canByEither(req.user, "admin-users", "EDITAR", [...ADMINS]).ok,
    desactivar: canByEither(req.user, "admin-users", "ANULAR", 75).ok,
    // GOS-368 · ELIMINAR YA NO EXISTE PARA NADIE, ni para el superusuario.
    //
    // El dueño lo cerró: «borrar no es viable, hay que bloquearlo». Si esto
    // siguiera en `true` para administración, la pantalla pintaría un botón que
    // el servidor rechaza siempre: botones que mienten, el defecto que este
    // endpoint existe para no tener.
    eliminar:   false,
  };

  // GOS-349 · QUÉ ROLES puede conceder, no solo si puede crear.
  //
  // Lo destapó la prueba de esta misma función: con la función concedida,
  // `crear` decía `true` y la creación se rechazaba igual, porque
  // `roleGrantDenied` —que cierra una escalada real: ascenderse con una sola
  // petición— no deja conceder un rol por encima del propio.
  //
  // Esa guarda está BIEN y no se toca. Lo que estaba mal es decir «sí puede
  // crear» sin decir hasta dónde: la pantalla ofrecía los veintidós roles y el
  // servidor rechazaba los de arriba. Son los botones que mienten, el defecto
  // que este endpoint existe para no tener.
  //
  // El techo se calcula con la MISMA función que guarda la ruta, no con una
  // copia de su regla: dos cálculos de lo mismo es como la pantalla y el
  // servidor se desincronizan.
  const rolesQuePuedeConceder = permisos.crear
    ? Object.keys(ROLE_LEVEL)
        .filter(r => !roleGrantDenied(req, r))
        .sort((a, b) => ROLE_LEVEL[b] - ROLE_LEVEL[a])
    : [];

  res.json({ ok: true, ...permisos,
    roles_que_puede_conceder: rolesQuePuedeConceder,
    aviso_roles: permisos.crear && rolesQuePuedeConceder.length === 0
      ? "Puede dar de alta, pero su cargo no alcanza para conceder ningún rol. " +
        "Pídale a un administrador que le suba el nivel al del personal que va " +
        "a dar de alta."
      : null,
    aviso_eliminar:
      "Eliminar usuarios no está disponible: el borrado es irreversible y deja " +
      "sin autor cada registro que la persona creó, aprobó o firmó —150 tablas " +
      "guardan ese dato—. DESACTIVAR es la salida: le quita el ingreso de " +
      "inmediato y conserva el historial." });
});

// GOS-349 · Cuánta historia dejó una persona, para no borrarla encima.
//
// Las tablas se descubren del ESQUEMA y no de una lista escrita acá: una lista a
// mano se desfasa con la primera tabla nueva, y entonces el borrado volvería a
// dejar huérfanos justo en lo más reciente. Se consultan solo las columnas que
// de verdad apuntan a `users`.
let _columnasDeAutor = null;
function columnasDeAutor() {
  if (_columnasDeAutor) return _columnasDeAutor;
  const tablas = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all().map(r => r.name);
  const out = [];
  for (const t of tablas) {
    if (t === "users") continue;
    let fks = [];
    try { fks = db.prepare(`PRAGMA foreign_key_list("${t}")`).all(); } catch { continue; }
    for (const fk of fks) if (fk.table === "users") out.push({ tabla: t, col: fk.from });
  }
  _columnasDeAutor = out;
  return out;
}

function contarHistoria(userId) {
  let total = 0; const donde = [];
  for (const { tabla, col } of columnasDeAutor()) {
    let n = 0;
    try {
      n = db.prepare(`SELECT COUNT(*) c FROM "${tabla}" WHERE "${col}" = ?`).get(userId).c;
    } catch { continue; }
    if (n > 0) { total += n; if (donde.length < 8) donde.push(`${tabla}.${col}: ${n}`); }
  }
  return { total, donde };
}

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

  // ─── GOS-349 · NO SE BORRA A QUIEN DEJÓ HISTORIA ──────────────────────────
  //
  // Esto es lo único donde mi técnica difiere de la instrucción del dueño, y la
  // diferencia se explica en vez de aplicarse en silencio.
  //
  // Él pidió que el superusuario pueda ELIMINAR. Medido: **150 tablas y 219
  // columnas** apuntan a `users` —`created_by`, `approved_by`, `requested_by`,
  // `uploaded_by`, `authorized_by`…—. Un `DELETE` deja esas 219 referencias
  // colgando de una fila que ya no existe, así que cada «quién lo creó» y
  // «quién lo aprobó» de esa persona se vuelve un número sin nombre. Es
  // exactamente lo que el dueño prohibió en su respuesta 16 para los
  // expedientes cerrados: que el rastro cambie.
  //
  // Y su propio mensaje ya trae la salida: «una persona que solo ACTIVE y
  // DESACTIVE». Desactivar le corta el acceso igual de rápido y conserva el
  // rastro.
  //
  // GOS-368 · EL DUEÑO CERRÓ EL BORRADO DEL TODO, Y CORRIGIÓ MI MEDIA MEDIDA.
  //
  // Su respuesta: «borrar no es viable, hay que bloquearlo; y desactivar es
  // diferente: desactivar es para perder su ingreso y conservar historial».
  //
  // Yo había dejado el borrado vivo con UNA condición —sin historia, se borra—
  // razonando que una cuenta tecleada mal el mismo día no le hace daño a nadie.
  // Su regla es más simple y más segura, y el motivo es el que yo no vi: «sin
  // historia» es una foto de HOY. Una cuenta recién creada puede no tener una
  // sola fila a su nombre y aparecer mañana en la bitácora de accesos, en un
  // correo enviado, en una sesión registrada. Mi condición no era falsa: era
  // una verdad con fecha de vencimiento, y el borrado es irreversible.
  //
  // Además, mi `contarHistoria` recorre las 150 tablas que apuntan a `users` y
  // nadie puede garantizar que las recorra TODAS para siempre: una tabla nueva
  // que nadie registre convierte «sin historia» en una respuesta equivocada que
  // borra de verdad. Una comprobación que tiene que estar completa para ser
  // segura es una comprobación que un día va a estar incompleta.
  //
  // DESACTIVAR ES LA SALIDA, y hace exactamente lo que él describe: le quita el
  // ingreso y conserva el rastro. La diferencia entre las dos cosas es la que
  // su mensaje señala y la que el sistema ahora respeta.
  //
  // La ruta se conserva en vez de borrarse para que quien la llame reciba el
  // MOTIVO: quitarla devolvería 404 «no existe», y un 404 se lee como «me
  // equivoqué de dirección», no como «esto no se hace».
  const historia = contarHistoria(user.id);
  return res.status(409).json({
    error: "BORRADO_NO_DISPONIBLE",
    referencias: historia.total,
    donde: historia.donde,
    detail: `Eliminar usuarios no está disponible: el borrado es irreversible y ` +
            `deja sin autor cada registro que la persona creó, aprobó o firmó` +
            (historia.total > 0
              ? ` —hoy son ${historia.total}—`
              : `, y una cuenta sin registros hoy puede tenerlos mañana`) +
            `. DESACTÍVELA: le corta el ingreso de inmediato y conserva el ` +
            `historial, que es lo que permite defender un documento ante quien ` +
            `pregunte quién lo firmó.`,
  });
});

module.exports = router;
