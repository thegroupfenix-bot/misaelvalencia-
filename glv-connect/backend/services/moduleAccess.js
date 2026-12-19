"use strict";
// Resolución de módulos visibles para un usuario.
//
// Cascada de precedencia (de mayor a menor):
//   1. SUPER_ADMIN ve todo.
//   2. user_modules.granted = 0  → revocación explícita, gana sobre todo lo demás.
//   3. user_modules.granted = 1  → concesión explícita al usuario.
//   4. position_modules           → módulos del cargo asignado.
//   5. role_modules               → módulos del rol RBAC.
//   6. modules.min_level          → fallback: comportamiento previo a GOS-07.
//
// El paso 6 garantiza que un sistema sin configurar se comporte igual que antes.

const db = require("../db/database");
const { ROLE_LEVEL } = require("../middleware/rbac");

function listModules({ includeInactive = false } = {}) {
  const where = includeInactive ? "" : "WHERE active = 1";
  return db.prepare(`SELECT code, name, icon, category, sort_order, min_level, description, active
                     FROM modules ${where} ORDER BY sort_order, name`).all();
}

function resolveUserModules(user) {
  if (!user?.id) return [];

  const all = listModules();
  if (user.role === "SUPER_ADMIN") return all;

  const level = ROLE_LEVEL[user.role] || 0;

  const overrides = new Map(
    db.prepare("SELECT module_code, granted FROM user_modules WHERE user_id = ?")
      .all(user.id).map(r => [r.module_code, r.granted])
  );

  const fromPosition = new Set(
    user.position_id
      ? db.prepare("SELECT module_code FROM position_modules WHERE position_id = ?")
          .all(user.position_id).map(r => r.module_code)
      : []
  );

  // Un cargo ACOTADO ignora los módulos del rol: ve solo los suyos. Es la
  // contrapartida del modo aditivo, y existe para los cargos que están para
  // limitar —un auxiliar que solo captura, un externo que solo consulta—.
  const cargo = user.position_id
    ? db.prepare("SELECT scope_mode, area FROM positions WHERE id = ?")
        .get(user.position_id)
    : null;

  // ─── GOS-504 · LOS MÓDULOS DEL ÁREA ──────────────────────────────────────
  //
  //   «Cada funcionario ve lo suyo nada más, cada área solo ve lo que se le
  //    asigna y corresponde a su área.»
  //
  // El área NO es una entidad nueva: `positions.area` ya agrupaba los
  // veintitrés cargos en nueve áreas. Lo que faltaba es que el área pudiera
  // llevar módulos, y eso es lo que se consulta acá.
  //
  // Un área SIN módulos no cambia nada: el conjunto sale vacío, no cuenta
  // como configuración explícita, y el usuario resuelve igual que antes. Eso
  // es deliberado: el día que esta tabla se creó, las nueve áreas entraron
  // sin asignaciones, y ningún acceso de nadie se movió.
  const areaDelCargo = cargo?.area || null;
  const fromArea = new Set(
    areaDelCargo
      ? db.prepare(`SELECT am.module_code FROM area_modules am
                      JOIN areas a ON a.code = am.area_code
                     WHERE am.area_code = ? AND a.active = 1`)
          .all(areaDelCargo).map(r => r.module_code)
      : []
  );

  // Un área ACOTADA hace lo mismo que un cargo acotado: impide que los
  // módulos del ROL se sumen encima. Es la única forma de que «solo ve lo que
  // se le asigna» sea cierto --sumando nunca lo sería-- y usa el mismo
  // vocabulario que los cargos en vez de inventarse un segundo nombre.
  //
  // Solo acota si el área TIENE módulos. Un área marcada ACOTADA y vacía
  // dejaría a su gente sin nada, que es una pantalla en blanco por
  // configuración: el bloqueo sin salida que este repositorio ya conoce.
  const areaAcota = fromArea.size > 0 && areaDelCargo
    ? db.prepare("SELECT scope_mode FROM areas WHERE code = ?")
        .get(areaDelCargo)?.scope_mode === "ACOTADO"
    : false;

  const acotado = cargo?.scope_mode === "ACOTADO" || areaAcota;

  const fromRole = new Set(
    acotado ? [] :
    db.prepare("SELECT module_code FROM role_modules WHERE role = ?")
      .all(user.role).map(r => r.module_code)
  );

  // Si no hay ninguna configuración explícita en el sistema para este usuario,
  // se usa el nivel mínimo — idéntico al comportamiento anterior.
  // GOS-504 · El área cuenta como configuración explícita. Sin esto, un
  // usuario cuya única configuración viniera del área seguiría cayendo al
  // respaldo por nivel y vería TODO: el área habría quedado de adorno.
  const hasExplicitConfig = overrides.size > 0 || fromPosition.size > 0
                            || fromArea.size > 0 || fromRole.size > 0;

  return all.filter(m => {
    const override = overrides.get(m.code);
    if (override === 0) return false;
    if (override === 1) return true;
    if (fromPosition.has(m.code)) return true;
    if (fromArea.has(m.code)) return true;
    if (fromRole.has(m.code)) return true;
    if (!hasExplicitConfig) return level >= m.min_level;
    // Con configuración explícita, los módulos de nivel 0 (base) siguen visibles.
    return m.min_level === 0 && level >= m.min_level;
  });
}

function userHasModule(user, moduleCode) {
  if (user?.role === "SUPER_ADMIN") return true;
  return resolveUserModules(user).some(m => m.code === moduleCode);
}

// Middleware: exige que el usuario tenga acceso al módulo indicado.
function requireModule(moduleCode) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "No autenticado" });
    if (userHasModule(req.user, moduleCode)) return next();
    return res.status(403).json({ error: `Sin acceso al módulo: ${moduleCode}` });
  };
}

module.exports = { listModules, resolveUserModules, userHasModule, requireModule };
