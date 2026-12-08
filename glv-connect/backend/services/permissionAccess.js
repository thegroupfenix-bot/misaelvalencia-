"use strict";
// Resolución de permisos efectivos (módulo × acción) para un usuario.
//
// Un permiso se nombra "<modulo>.<ACCION>", por ejemplo "finance.APROBAR".
//
// Cascada:
//   1. SUPER_ADMIN tiene todo.
//   2. user_functions con granted=0 y vigencia activa — revocación, gana sobre el resto.
//   3. user_functions con granted=1 y vigencia activa — concesión excepcional.
//   4. position_functions del cargo, con vigencia activa.
//   5. Sin ninguna función configurada en el sistema, se derivan del acceso a
//      módulos y del nivel del rol — así el comportamiento previo a GOS-08 se
//      mantiene mientras nadie haya configurado funciones.
//
// Las vigencias se evalúan contra la fecha actual: valid_from <= hoy y
// (valid_until es NULL o >= hoy).

const db = require("../db/database");
const { ROLE_LEVEL } = require("../middleware/rbac");
const { resolveUserModules } = require("./moduleAccess");

// ─── GOS-32 · El último día de la vigencia se perdía ────────────────────────
//
// EL DEFECTO
//
// Esto comparaba `valid_until >= datetime('now')`. El campo llega como
// `'2026-12-07'` —el input es `type="date"`— y `datetime('now')` devuelve
// `'2026-12-07 14:03:36'`. Son dos textos, y la cadena corta es prefijo de la
// larga, por tanto MENOR. Resultado: falso.
//
// Medido: una concesión con `valid_until` = hoy daba `false`; con mañana,
// `true`. Y `routes/access.js` EXIGE `valid_until` en toda concesión, así que
// toda excepción duraba un día menos de lo que decía.
//
// La dirección de riesgo es la revocación temporal: dejaba de aplicarse a la
// medianoche del día anterior y el permiso volvía antes de lo previsto.
//
// LA CORRECCIÓN, Y POR QUÉ ASÍ
//
// Se compara DÍA contra DÍA, no día contra instante, que es lo que el campo
// significa: "vence el 7 de diciembre" quiere decir que el 7 todavía vale.
//
// Y el día de hoy se calcula en la zona de la OPERACIÓN y no con el `now` de
// SQLite, que es UTC: con UTC, un permiso que vence hoy se apagaría a las
// 19:00 de Bogotá, cinco horas antes, y eso es el mismo defecto de la
// resolución DIAN con otra cara.
//
// La fecha se interpola en el SQL en lugar de ir como parámetro porque este
// fragmento se incrusta en siete consultas que ya tienen sus propios
// parámetros, y agregarlo cambiaría el orden de los argumentos en todas. Es
// seguro porque el valor lo produce `Intl` y NO viene de nadie de afuera, y
// se comprueba el formato antes de usarlo: si algún día dejara de ser una
// fecha, falla acá y no con una consulta rara.
const fecha = require("../utils/fechaLocal");

// GOS-45 · El fragmento se mudó a `fechaLocal.vigenteSql`, que es el único del
// sistema. Estaba escrito a mano acá y en seis sitios más, y los dos defectos
// que esta función cerró —la fecha contra el instante y el reloj de UTC—
// seguían vivos en los otros seis. El porqué de las dos ramas y el historial
// completo están en `utils/fechaLocal.js`.
const vigenteSql = () => fecha.vigenteSql();

// Se conserva el nombre `VIGENTE` para no tocar las siete consultas, pero
// ahora es una función: el día cambia mientras el proceso vive, y una
// constante calculada al cargar el módulo habría dejado el servidor pensando
// que sigue siendo el día en que arrancó. Un servidor que no se reinicia en
// una semana habría vencido los permisos con una semana de atraso.
const VIGENTE = { toString: vigenteSql };

function permsOfFunctions(functionIds) {
  if (!functionIds.length) return [];
  const marks = functionIds.map(() => "?").join(",");
  return db.prepare(`
    SELECT DISTINCT p.module_code || '.' || p.action AS perm
    FROM function_permissions fp
    JOIN permissions p ON p.id = fp.permission_id
    WHERE fp.function_id IN (${marks})`).all(...functionIds).map(r => r.perm);
}

// Si nadie ha configurado funciones todavía, se derivan del nivel del rol.
// Replica lo que el sistema permitía antes de existir el eje de acciones.
function fallbackPermissions(user) {
  const level = ROLE_LEVEL[user.role] || 0;
  const out = new Set();
  for (const m of resolveUserModules(user)) {
    out.add(`${m.code}.VER`);
    if (level >= 40) { out.add(`${m.code}.CREAR`); out.add(`${m.code}.EDITAR`); }
    if (level >= 50) out.add(`${m.code}.EXPORTAR`);
    if (level >= 70) { out.add(`${m.code}.APROBAR`); out.add(`${m.code}.ANULAR`); }
  }
  return out;
}

// ─── Resolución de permisos: BASE + EXTRAS − REVOCACIONES ───────────────────
//
// El modelo que el propietario describió, y que conviene leer antes de tocar
// nada aquí:
//
//   "Asignamos un funcionario. Le asignamos un rol de acuerdo al área a la
//    que estará vinculado, y ése le asigna los módulos iniciales del área.
//    Pero también deseo que un super usuario pueda asignarle a un funcionario
//    funciones adicionales."
//
// Es ADITIVO. El rol da un punto de partida según el área; las funciones que
// el super usuario conceda se SUMAN encima.
//
// Antes era lo contrario, y el efecto era desconcertante: en cuanto se le
// concedía UNA función adicional a alguien, esa persona dejaba de recibir los
// módulos de su rol y se quedaba SOLO con la función nueva. Un veterinario
// con cuatro módulos pasaba a tener uno. Conceder quitaba.
//
// Las tres capas, en orden:
//
//   1. BASE      — los módulos que le tocan por su rol y su cargo, con las
//                  acciones que su nivel permite. Es lo que ve el día que
//                  entra, sin que nadie configure nada.
//   2. EXTRAS    — las funciones del cargo y las que el super usuario le haya
//                  concedido. Se suman.
//   3. QUITADO   — las funciones revocadas explícitamente. Se restan al final,
//                  para que sirvan también contra la base: es la única forma
//                  de quitarle a alguien algo que su rol sí le daría.

function systemHasFunctionConfig() {
  const a = db.prepare(`SELECT 1 FROM position_functions LIMIT 1`).get();
  if (a) return true;
  return !!db.prepare(`SELECT 1 FROM user_functions LIMIT 1`).get();
}

function resolveUserPermissions(user) {
  if (!user?.id) return new Set();
  if (user.role === "SUPER_ADMIN") {
    return new Set(db.prepare(
      "SELECT module_code || '.' || action AS perm FROM permissions").all().map(r => r.perm));
  }

  // 1. BASE
  //
  // Un cargo puede ACOTAR en lugar de solo sumar.
  //
  // Por omisión el cargo suma: el rol da los módulos del área y el cargo
  // agrega funciones encima. Pero hay cargos que existen precisamente para
  // limitar —un auxiliar que solo captura, un externo que solo consulta— y
  // con el modelo puramente aditivo no había forma de expresarlo salvo
  // anulando módulos persona por persona.
  //
  // `positions.scope_mode = 'ACOTADO'` invierte eso para quien tenga ese
  // cargo: la base deja de venir del rol y pasa a ser SOLO lo que el cargo
  // concede. Es explícito y por cargo, no una conducta por omisión, porque
  // acotar sin querer le quita accesos a la gente sin que nadie lo note.
  const acotado = user.position_id
    ? db.prepare("SELECT scope_mode FROM positions WHERE id = ?")
        .get(user.position_id)?.scope_mode === "ACOTADO"
    : false;

  const perms = acotado ? new Set() : fallbackPermissions(user);

  // 2. EXTRAS
  const revokedFns = db.prepare(
    `SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 0 AND ${VIGENTE}`)
    .all(user.id).map(r => r.function_id);
  const grantedFns = db.prepare(
    `SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 1 AND ${VIGENTE}`)
    .all(user.id).map(r => r.function_id);
  const positionFns = user.position_id
    ? db.prepare(`SELECT function_id FROM position_functions WHERE position_id = ? AND ${VIGENTE}`)
        .all(user.position_id).map(r => r.function_id)
    : [];

  const sumadas = [...new Set([...positionFns, ...grantedFns])]
    .filter(id => !revokedFns.includes(id));
  const permsSumados = permsOfFunctions(sumadas);
  for (const p of permsSumados) perms.add(p);

  // 3. QUITADO
  //
  // Se resta al final y también contra la base, porque si solo restara contra
  // los extras no habría manera de retirarle a alguien un permiso que su rol
  // le concede. Lo que otra función concedida siga otorgando no se quita.
  for (const p of permsOfFunctions(revokedFns)) {
    if (!permsSumados.includes(p)) perms.delete(p);
  }

  return perms;
}

function userCan(user, moduleCode, action) {
  if (user?.role === "SUPER_ADMIN") return true;
  return resolveUserPermissions(user).has(`${moduleCode}.${String(action).toUpperCase()}`);
}

// Middleware: exige un permiso concreto. Úsalo en rutas nuevas.
// Las rutas existentes siguen con requireLevel y no cambian.
function requirePerm(moduleCode, action) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "No autenticado" });
    if (userCan(req.user, moduleCode, action)) return next();
    return res.status(403).json({ error: `Permiso requerido: ${moduleCode}.${action}` });
  };
}

// ─── Transición entre los dos ejes ──────────────────────────────────────────
//
// Concede si CUALQUIERA de los dos ejes concede: el de funciones, que es el
// modelo aditivo que pidió el dueño, o la regla heredada que la ruta usaba.
//
// El motivo está largo en db/schema/permissionAxis.js. En corto: los dos ejes
// no coinciden y la diferencia va en ambas direcciones, así que migrar a
// ciegas quita acceso a unos roles y lo abre a otros en la misma línea. La
// unión hace que conceder una función SURTA EFECTO donde antes no surtía
// —que es lo que no funcionaba— sin quitarle a nadie lo que ya tenía.
//
// `legacy` es la regla que la ruta usaba: un número (nivel mínimo) o una
// lista de roles (el caso `requireAdmin`).
//
// No es el estado final. Es el estado que permite medir cuál debe ser.
// Solo los EXTRAS: lo que el cargo y el super usuario concedieron de forma
// explícita, menos lo revocado. Sin la base derivada del nivel del rol.
//
// Es la capa 2 de `resolveUserPermissions` aislada. Se necesita aparte porque
// la pregunta "¿esta persona tiene esto porque alguien se lo concedió?" no es
// la misma que "¿esta persona puede hacer esto?", y confundirlas fue
// exactamente el defecto que trajo este bloque de comentario a existir.
//
// Nota sobre revocaciones: una función revocada no cuenta aquí, pero si el
// nivel del rol abre la puerta heredada la persona sigue entrando. Revocar no
// alcanza para cerrar un endpoint todavía sin migrar. Hoy revocar ahí no hace
// absolutamente nada, así que esto no empeora nada; pero es una limitación
// real mientras la puerta del nivel siga abierta, y conviene que esté dicha
// en el código y no solo en la cabeza de quien lo escribió.
function grantedFunctionPermissions(user) {
  if (!user?.id) return new Set();

  const revoked = db.prepare(
    `SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 0 AND ${VIGENTE}`)
    .all(user.id).map(r => r.function_id);
  const granted = db.prepare(
    `SELECT function_id FROM user_functions WHERE user_id = ? AND granted = 1 AND ${VIGENTE}`)
    .all(user.id).map(r => r.function_id);
  const porCargo = user.position_id
    ? db.prepare(`SELECT function_id FROM position_functions WHERE position_id = ? AND ${VIGENTE}`)
        .all(user.position_id).map(r => r.function_id)
    : [];

  const vigentes = [...new Set([...porCargo, ...granted])]
    .filter(id => !revoked.includes(id));
  return new Set(permsOfFunctions(vigentes));
}

// El predicado. Se expone aparte del middleware porque varias rutas hacen la
// comprobación DENTRO del handler, cuando depende del cuerpo de la petición:
// en aduanas, aprobar un requisito exige más que editarlo, y eso no se sabe
// hasta leer `body.status`. Esos casos quedaban fuera del eje de funciones
// solo por estar escritos en otro sitio.
function canByEither(user, moduleCode, action, legacy) {
  const porRoles = Array.isArray(legacy) || legacy instanceof Set;
  const roles = porRoles ? new Set(legacy) : null;
  const regla = porRoles ? `roles:${[...roles].sort().join(",")}` : `nivel>=${legacy}`;
  const rol = user?.role || "(sin rol)";

  // Aquí va `grantedFunctionPermissions` y NO `userCan`, y la diferencia es
  // la que hace que esto sea una unión y no una apertura.
  //
  // `userCan` incluye la base derivada del nivel del rol: concede CREAR y
  // EDITAR a cualquiera de nivel 40 sobre todo módulo que tenga asignado. Si
  // la unión usara eso, metería el nivel por la segunda puerta y AMPLIARÍA
  // todo endpoint cuya regla heredada fuera más estricta que esa base.
  //
  // Lo descubrió una prueba del centro de precios: escribir ahí era cosa de
  // dos roles administradores, y con `userCan` pasaba a poder cualquier
  // AGENTE que tuviera el módulo. Una línea que yo mismo escribí para no
  // ampliar nada, ampliando nueve endpoints de precios.
  //
  // Así que el eje de funciones cuenta aquí solo con lo CONCEDIDO
  // EXPLÍCITAMENTE: funciones del cargo y del usuario, menos las revocadas.
  const porFuncion = !!user && (user.role === "SUPER_ADMIN" ||
    grantedFunctionPermissions(user).has(`${moduleCode}.${String(action).toUpperCase()}`));
  const porLegado = porRoles ? roles.has(rol) : (ROLE_LEVEL[rol] || 0) >= Number(legacy);

  registrarEje(moduleCode, action, regla, rol,
    porFuncion && porLegado ? "AMBOS"
    : porFuncion            ? "SOLO_FUNCION"
    : porLegado             ? "SOLO_LEGADO"
    :                         "NINGUNO");

  return { ok: porFuncion || porLegado, porFuncion, porLegado, regla };
}

function requirePermOrLevel(moduleCode, action, legacy) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "No autenticado" });
    const r = canByEither(req.user, moduleCode, action, legacy);
    if (r.ok) return next();

    // El mensaje nombra las dos puertas: quien lo lea en un registro tiene
    // que poder decidir si falta la función o falta el nivel, sin adivinar.
    return res.status(403).json({
      error: `Permiso requerido: ${moduleCode}.${action} (o ${r.regla})`,
    });
  };
}

// La escritura de medición nunca puede tumbar la petición, pero tampoco puede
// callarse: un try/catch silencioso ya hizo que once módulos no escribieran
// una sola línea de auditoría durante meses y nadie se enterara. Así que
// falla en voz alta UNA vez y después se calla, que es lo que distingue un
// aviso de una inundación.
let avisoEjeEmitido = false;
function registrarEje(moduleCode, action, regla, role, decidido) {
  try {
    db.prepare(`
      INSERT INTO permission_axis_usage
             (module_code, action, legacy_rule, role, decided_by, hits)
      VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(module_code, action, legacy_rule, role, decided_by)
        DO UPDATE SET hits = hits + 1, last_seen = datetime('now')
    `).run(moduleCode, action, regla, role, decidido);
  } catch (e) {
    if (!avisoEjeEmitido) {
      avisoEjeEmitido = true;
      console.error("[ejes] no se puede medir la transición de permisos; " +
        "las decisiones siguen tomándose, pero dejan de quedar registradas: " +
        e.message);
    }
  }
}

// Lo medido, para que el informe no se haga a mano. `soloLegado` es la lista
// de lo que se rompería al cerrar la puerta del nivel, con nombre de rol.
function permissionAxisReport() {
  const filas = db.prepare(`SELECT * FROM permission_axis_usage
                            ORDER BY module_code, action, role`).all();
  return {
    filas,
    soloLegado:  filas.filter(f => f.decided_by === "SOLO_LEGADO"),
    soloFuncion: filas.filter(f => f.decided_by === "SOLO_FUNCION"),
    migrables: [...new Set(filas
      .filter(f => f.decided_by === "AMBOS")
      .map(f => `${f.module_code}.${f.action}`))]
      .filter(k => !filas.some(f =>
        `${f.module_code}.${f.action}` === k &&
        (f.decided_by === "SOLO_LEGADO" || f.decided_by === "SOLO_FUNCION"))),
  };
}

function listFunctions({ includeInactive = false } = {}) {
  const where = includeInactive ? "" : "WHERE f.active = 1";
  const fns = db.prepare(`SELECT f.id, f.code, f.name, f.description, f.area, f.active
                          FROM functions f ${where} ORDER BY f.area, f.name`).all();
  const perms = db.prepare(`
    SELECT fp.function_id, p.module_code || '.' || p.action AS perm
    FROM function_permissions fp JOIN permissions p ON p.id = fp.permission_id`).all();
  const byFn = new Map();
  perms.forEach(p => {
    if (!byFn.has(p.function_id)) byFn.set(p.function_id, []);
    byFn.get(p.function_id).push(p.perm);
  });
  return fns.map(f => ({ ...f, permissions: byFn.get(f.id) || [] }));
}

module.exports = {
  resolveUserPermissions, userCan, requirePerm, listFunctions,
  fallbackPermissions, systemHasFunctionConfig,
  requirePermOrLevel, canByEither, grantedFunctionPermissions, permissionAxisReport,
};
