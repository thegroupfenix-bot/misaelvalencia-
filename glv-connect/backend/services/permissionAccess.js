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

// ¿Está ESTE usuario bajo el eje de acciones?
//
// Antes la pregunta era global: bastaba UNA fila en position_functions o
// user_functions, de cualquier usuario, para que todo el mundo pasara al eje
// nuevo. El efecto era catastrófico y silencioso: asignarle una función a un
// agente de prueba le quitaba el acceso a finanzas al CFO y al director, y a
// cualquiera que todavía no tuviera funciones.
//
// Dicho de otro modo, no había forma de empezar a configurar el eje sin
// tumbar a toda la empresa en el mismo instante.
//
// Ahora la pregunta es por usuario, y eso permite migrar de a uno: quien ya
// tiene cargo o funciones propias se rige por el eje; quien no, sigue por el
// nivel de rol hasta que se le configure.
//
// Tener CARGO cuenta aunque el cargo no tenga funciones. Así existe una forma
// explícita de dejar a alguien sin accesos —asignarle un cargo vacío— que no
// se confunde con "todavía no configurado".
function userUnderFunctionAxis(user) {
  if (user?.position_id) return true;

  // Cualquier fila cuenta, VENCIDA O NO, y eso es deliberado.
  //
  // Si solo contaran las vigentes, al vencer una concesión temporal el
  // usuario volvería a su nivel de rol, que puede ser MÁS de lo que la
  // función le daba. A un CFO con una función estrecha y temporal, el
  // vencimiento le devolvería el acceso completo a finanzas: una escalada
  // de privilegios producida por el paso del tiempo, sin que nadie actúe.
  //
  // Una vez configurado, el usuario se queda bajo el eje. Vencer significa
  // "sin ese permiso", no "de vuelta al nivel de rol".
  return !!db.prepare(
    "SELECT 1 FROM user_functions WHERE user_id = ? LIMIT 1").get(user.id);
}

// Se conserva para la pantalla de accesos, que necesita saber si la
// organización ya empezó a usar el eje. No decide permisos de nadie.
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

  if (!userUnderFunctionAxis(user)) return fallbackPermissions(user);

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

  const effectiveFns = [...new Set([...positionFns, ...grantedFns])]
    .filter(id => !revokedFns.includes(id));

  const perms = new Set(permsOfFunctions(effectiveFns));
  // Los permisos revocados explícitamente se retiran aunque otra función los otorgue.
  for (const p of permsOfFunctions(revokedFns)) {
    if (!permsOfFunctions(grantedFns).includes(p)) perms.delete(p);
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
  userUnderFunctionAxis,
  resolveUserPermissions, userCan, requirePerm, listFunctions,
  fallbackPermissions, systemHasFunctionConfig,
};
