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

const VIGENTE = `(valid_from IS NULL OR valid_from <= datetime('now'))
             AND (valid_until IS NULL OR valid_until >= datetime('now'))`;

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
};
