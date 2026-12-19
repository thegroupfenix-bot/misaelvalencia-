"use strict";
// Gestión de módulos, cargos y accesos.
//   GET    /access/my-modules              — módulos visibles del usuario en sesión
//   GET    /access/modules                 — catálogo de módulos
//   GET    /access/positions               — cargos
//   POST   /access/positions               — crear cargo
//   PATCH  /access/positions/:id           — editar cargo
//   DELETE /access/positions/:id           — desactivar cargo
//   PUT    /access/positions/:id/modules   — módulos del cargo
//   PUT    /access/roles/:role/modules     — módulos del rol
//   GET    /access/users/:id/effective     — resolución efectiva de un usuario
//   PUT    /access/users/:id/modules       — anulaciones por usuario
const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL, ALL_ROLES } = require("../middleware/rbac");
const { listModules, resolveUserModules } = require("../services/moduleAccess");
const { listFunctions, permissionAxisReport } = require("../services/permissionAccess");
const { evaluateFunctionSet, simulate, scanAll, openViolations, loadRisks } = require("../services/sodEngine");

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.
const { audit, ipDeLaPeticion, bitacora } = require("./_helpers");
const fecha   = require("../utils/fechaLocal");
const tenant  = require("../services/tenantScope");
const asignacion = require("../services/positionAssignment");

// ─── GOS-281 · LOS IDS DE UNA CONCESIÓN SE LEEN, NO SE CONVIERTEN A CIEGAS ──
//
// EL DEFECTO, REPRODUCIDO ANTES DE TOCAR NADA
//
//   PUT /access/users/7/functions   { grant: ["no-es-un-numero"], … }
//   →  200  { ok: true }            y CERO filas en `user_functions`
//
// `Number("no-es-un-numero")` es `NaN`, que se enlaza como NULL; la columna es
// NOT NULL; y el `INSERT OR IGNORE` **se traga la violación** y devuelve
// `changes: 0`. Nadie miraba `changes`, así que la ruta respondía que concedió.
//
// En el módulo de permisos eso es lo peor que puede pasar: quien administra
// queda convencido de que le dio acceso a alguien, y esa persona no lo tiene.
// Nadie va a volver a mirar una pantalla que dijo que sí.
//
// Y lo medí: `OR IGNORE` **no** se traga una llave foránea —ahí lanza— pero sí
// un NOT NULL y un CHECK. Así que un id inexistente reventaba con un 500 y un
// mensaje crudo, y un id ilegible pasaba en silencio. Las dos cosas se
// arreglan acá: leer los ids antes del bucle y comprobar que existen.
//
// POR QUÉ NO BASTA CON MIRAR `changes`
//
// Porque `changes: 0` también es lo que devuelve una concesión REPETIDA, que
// es legítima y por eso el `OR IGNORE` está bien puesto. Distinguir «ya
// estaba» de «no se pudo» mirando solo el contador es imposible: hay que
// validar antes.
function leerIds(valores, campo) {
  const lista = Array.isArray(valores) ? valores : [];
  const malos = [];
  const ids = [];
  for (const v of lista) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) { malos.push(v); continue; }
    ids.push(n);
  }
  if (malos.length) {
    return { ok: false, error: "ID_INVALIDO", campo, valores: malos,
             detail: `${campo} tiene que traer identificadores enteros ` +
                     `positivos. Llegó: ${malos.map(x => JSON.stringify(x)).join(", ")}. ` +
                     `Sin esto la concesión se descartaba en silencio y la ` +
                     `respuesta decía que sí.` };
  }
  return { ok: true, ids: [...new Set(ids)] };
}

// Y que los ids EXISTAN, para que un id desconocido sea un 400 que lo nombra y
// no un 500 con «FOREIGN KEY constraint failed», que no le dice nada a quien
// administra.
//
// CATÁLOGOS GLOBALES, Y LA LISTA NO ES ADORNO
//
// Este ayudante interpola el nombre de la tabla, y la detectora de alcance lo
// marcó con razón: una consulta con el nombre interpolado puede acabar leyendo
// cualquier cosa según lo que le pase el llamador.
//
// `functions` y `dimensions` son catálogos del sistema, no datos de una
// empresa: ninguna de las dos está en `ORG_SCOPED`, y lo comprobé en vez de
// suponerlo. Leerlas sin filtro de empresa es correcto.
//
// Pero una MARCA sola sería una promesa sobre lo que hagan los llamadores
// futuros. La lista lo vuelve una garantía: si alguien le pasa una tabla
// acotada, no se lee —falla con un motivo— en vez de convertirse en la fuga
// que la marca decía que no era.
const CATALOGOS_GLOBALES = new Set(["functions", "dimensions"]);

function existen(tabla, ids, campo) {
  if (!ids.length) return { ok: true };
  if (!CATALOGOS_GLOBALES.has(tabla)) {
    throw new Error(
      `existen() solo lee catálogos globales y recibió "${tabla}". Si esa ` +
      `tabla pertenece a una empresa, la comprobación tiene que llevar su ` +
      `filtro de alcance.`);
  }
  const marcas = ids.map(() => "?").join(",");
  // ALCANCE GLOBAL A PROPOSITO: `functions` y `dimensions` son catálogos del
  // sistema y no tienen columna de empresa; la lista de arriba impide que esto
  // se use sobre una tabla que sí la tenga.
  const hay = new Set(db.prepare(
    `SELECT id FROM ${tabla} WHERE id IN (${marcas})`).all(...ids).map(r => r.id));
  const faltan = ids.filter(i => !hay.has(i));
  if (faltan.length) {
    return { ok: false, error: "ID_DESCONOCIDO", campo, valores: faltan,
             detail: `${campo} nombra identificadores que no están en ` +
                     `${tabla}: ${faltan.join(", ")}.` };
  }
  return { ok: true };
}

// Toda modificación de permisos deja rastro con motivo. Nunca bloquea la operación.
const permAudit = (req, targetType, targetId, objectType, objectRef, action, oldVal, newVal, reason, sodNote) => {
  try {
    db.prepare(`INSERT INTO permission_audit
      (actor_id, target_type, target_id, object_type, object_ref, action, old_value, new_value, reason, sod_note, ip)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      req.user?.id ?? null, targetType, String(targetId), objectType, objectRef ?? null,
      action, oldVal ?? null, newVal ?? null, reason ?? null, sodNote ?? null,
      ipDeLaPeticion(req));
  } catch { /* la auditoría nunca bloquea */ }
};

// ─── Nadie concede un rol por encima del propio ──────────────────────────────
//
// Segunda pasada de seguridad (ataque al sistema corriendo), 2026-12-07.
//
// `routes/admin.js` cerró la escalada CORPORATE_ADMIN → SUPER_ADMIN por
// `PATCH /admin/users/:id`, pero la MISMA escalada seguía abierta por este
// router: un CORPORATE_ADMIN (nivel 90, que alcanza `requireLevel(90)`) podía
//   1) `POST /access/positions { default_role: "SUPER_ADMIN" }`  — `default_role`
//      solo se validaba contra ALL_ROLES, que incluye SUPER_ADMIN, y
//   2) `PATCH /access/users/<él mismo>/position { apply_default_role: true }`,
// con lo que `UPDATE users SET role = pos.default_role` lo ascendía a nivel 100.
// `middleware/auth.js` relee el rol de la BD en cada petición, así que el
// ascenso surtía efecto en la petición siguiente.
//
// La regla es la misma que en admin.js: un administrador concede roles de su
// nivel o inferiores, nunca superiores. Se aplica tanto al PLANTAR el cargo
// (crear/editar un cargo con un default_role por encima del propio) como al
// APLICARLO (asignarse o asignar un cargo que arrastra ese rol).
function roleGrantDenied(req, role) {
  if (!role) return null;
  const actor  = ROLE_LEVEL[req.user?.role] || 0;
  const target = ROLE_LEVEL[role] || 0;
  if (target <= actor) return null;
  return `No puede conceder el rol ${role}: está por encima del suyo.`;
}

function auditDeniedGrant(req, role, detail) {
  try {
    bitacora(req, {
      action: `denied_role_grant:${role}:${detail}`,
      username: req.user?.username ?? null,
      ip: ipDeLaPeticion(req)
    });
  } catch { /* la auditoría nunca bloquea la negación */ }
}

router.use(authenticate);

// ─── Módulos del usuario en sesión ───────────────────────────────────────────
router.get("/my-modules", (req, res) => {
  try {
    return res.json({ ok: true, modules: resolveUserModules(req.user) });
  } catch (e) {
    console.error("[GET /access/my-modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Catálogo ────────────────────────────────────────────────────────────────
router.get("/modules", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, modules: listModules({ includeInactive: true }) });
  } catch (e) {
    console.error("[GET /access/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/roles", requireLevel(75), (_req, res) => {
  const roles = ALL_ROLES.map(r => ({
    role: r,
    level: ROLE_LEVEL[r],
    modules: db.prepare("SELECT module_code FROM role_modules WHERE role = ?").all(r).map(x => x.module_code),
  })).sort((a, b) => b.level - a.level);
  return res.json({ ok: true, roles });
});

// ─── Cargos ──────────────────────────────────────────────────────────────────
router.get("/positions", requireLevel(75), (_req, res) => {
  try {
    const positions = db.prepare(`SELECT id, code, name, description, default_role, area, active
                                  FROM positions ORDER BY area, name`).all();
    const mods = db.prepare("SELECT position_id, module_code FROM position_modules").all();
    // ALCANCE GLOBAL A PROPOSITO: el catálogo de CARGOS es del grupo —no tiene
    // columna de empresa— y este conteo es una propiedad del catálogo: cuánta
    // gente tiene puesto cada cargo. Tiene que coincidir con el conteo de la
    // guarda de borrado de más abajo, que SÍ debe ser global; si acá dijera
    // «0 personas» y el borrado se negara, la pantalla se contradiría consigo
    // misma y nadie entendería por qué.
    const counts = db.prepare("SELECT position_id, COUNT(*) n FROM users WHERE position_id IS NOT NULL GROUP BY position_id").all();
    const byPos = new Map(), userCount = new Map(counts.map(c => [c.position_id, c.n]));
    mods.forEach(m => { if (!byPos.has(m.position_id)) byPos.set(m.position_id, []); byPos.get(m.position_id).push(m.module_code); });
    return res.json({ ok: true, positions: positions.map(p => ({
      ...p, modules: byPos.get(p.id) || [], user_count: userCount.get(p.id) || 0,
    })) });
  } catch (e) {
    console.error("[GET /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/positions", requireLevel(90), (req, res) => {
  try {
    const { code, name, description, default_role, area, modules } = req.body || {};
    if (!code || !name) return res.status(400).json({ ok: false, error: "CODE_AND_NAME_REQUIRED" });
    if (default_role && !ALL_ROLES.includes(default_role)) {
      return res.status(400).json({ ok: false, error: "INVALID_ROLE" });
    }
    const negado = roleGrantDenied(req, default_role);
    if (negado) {
      auditDeniedGrant(req, default_role, "position_create");
      return res.status(403).json({ ok: false, error: negado });
    }
    const normalized = String(code).trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");
    if (db.prepare("SELECT id FROM positions WHERE code = ?").get(normalized)) {
      return res.status(409).json({ ok: false, error: "CODE_EXISTS" });
    }
    const id = db.transaction(() => {
      const r = db.prepare(`INSERT INTO positions (code, name, description, default_role, area)
                            VALUES (?,?,?,?,?)`)
        .run(normalized, String(name).trim(), description || null, default_role || null, area || null);
      if (Array.isArray(modules) && modules.length) {
        const ins = db.prepare("INSERT OR IGNORE INTO position_modules (position_id, module_code) VALUES (?,?)");
        modules.forEach(m => ins.run(r.lastInsertRowid, m));
      }
      return r.lastInsertRowid;
    })();
    audit(req, "POSITION_CREATE", "position", id, { code: normalized, name });
    return res.json({ ok: true, id, code: normalized });
  } catch (e) {
    console.error("[POST /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/positions/:id", requireLevel(90), (req, res) => {
  try {
    const pos = db.prepare("SELECT id FROM positions WHERE id = ?").get(req.params.id);
    if (!pos) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { name, description, default_role, area, active } = req.body || {};
    if (default_role && !ALL_ROLES.includes(default_role)) {
      return res.status(400).json({ ok: false, error: "INVALID_ROLE" });
    }
    const negado = roleGrantDenied(req, default_role);
    if (negado) {
      auditDeniedGrant(req, default_role, `position_${req.params.id}`);
      return res.status(403).json({ ok: false, error: negado });
    }
    const sets = [], vals = [];
    if (name        !== undefined) { sets.push("name = ?");         vals.push(String(name).trim()); }
    if (description !== undefined) { sets.push("description = ?");  vals.push(description || null); }
    if (default_role!== undefined) { sets.push("default_role = ?"); vals.push(default_role || null); }
    if (area        !== undefined) { sets.push("area = ?");         vals.push(area || null); }
    if (active      !== undefined) { sets.push("active = ?");       vals.push(active ? 1 : 0); }
    if (!sets.length) return res.status(400).json({ ok: false, error: "NO_FIELDS" });
    vals.push(req.params.id);
    db.prepare(`UPDATE positions SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    audit(req, "POSITION_UPDATE", "position", req.params.id, req.body);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PATCH /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.delete("/positions/:id", requireLevel(90), (req, res) => {
  try {
    // ALCANCE GLOBAL A PROPOSITO: acotarlo sería un DEFECTO NUEVO. Esta es la
    // guarda que impide borrar un cargo que alguien tiene puesto. Si contara
    // solo la gente de la empresa de quien borra, una empresa borraría un cargo
    // que la gente de OTRA tiene asignado, y esas personas quedarían con un
    // cargo que ya no existe. El catálogo es del grupo, así que su guarda
    // también.
    //
    // (Y una nota de forma: escribí este marcador como «ALCANCE GLOBAL A
    // PROPOSITO, Y ACOTARLO SERÍA UN DEFECTO NUEVO:» y dejó de ser un
    // marcador. Las detectoras buscan la cadena seguida de dos puntos, así
    // que decorarla la rompe. Un marcador es una cadena de protocolo, no
    // prosa: el énfasis va DESPUÉS de los dos puntos.)
    const inUse = db.prepare("SELECT COUNT(*) n FROM users WHERE position_id = ?").get(req.params.id).n;
    if (inUse > 0) {
      return res.status(409).json({ ok: false, error: "POSITION_IN_USE", users: inUse });
    }
    db.prepare("UPDATE positions SET active = 0 WHERE id = ?").run(req.params.id);
    audit(req, "POSITION_DEACTIVATE", "position", req.params.id);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[DELETE /access/positions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GOS-504 · LAS ÁREAS Y SUS MÓDULOS ──────────────────────────────────────
//
//   «Cada funcionario ve lo suyo nada más, cada área solo ve lo que se le
//    asigna y corresponde a su área.»
//
// Mismo molde que los cargos y los roles, a propósito: una tercera forma de
// decir «asignar módulos» obligaria a mantener tres caminos que hacen lo
// mismo. El área no es una entidad nueva --`positions.area` ya agrupaba los
// cargos-- sino un catálogo con nombre legible y sus módulos.
router.get("/areas", requireLevel(75), (req, res) => {
  try {
    // ─── EL CONTEO DE PERSONAS VA ACOTADO A LA EMPRESA ─────────────────────
    //
    // La primera versión contaba `users` SIN filtro, y la detectora de fugas
    // la atrapó antes de llegar a `main`. No era un detalle: las áreas son
    // del grupo --las tres empresas comparten el catálogo de cargos-- pero
    // CUÁNTA GENTE tiene cada área no lo es. Un administrador de una empresa
    // habría visto la plantilla de las otras dos sumada en el número, sin
    // que nada se lo dijera.
    //
    // Los CARGOS sí se cuentan sin filtro, y a propósito: `positions` es un
    // catálogo del grupo y no tiene columna de empresa. Contarlos completos
    // es lo correcto, no un descuido.
    const alcance = tenant.scope(req.user);
    if (!alcance.ok) {
      return res.status(403).json({ ok: false, error: alcance.error, detail: alcance.detail });
    }
    const cruza = alcance.crossOrg ? 1 : 0;

    const areas = db.prepare(`SELECT a.code, a.name, a.scope_mode, a.active,
        (SELECT COUNT(*) FROM positions p WHERE p.area = a.code) AS cargos,
        (SELECT COUNT(*) FROM users u JOIN positions p2 ON p2.id = u.position_id
          WHERE p2.area = a.code AND u.active = 1
            AND (? = 1 OR u.organization_id IS ?))                AS personas
      FROM areas a ORDER BY a.name`).all(cruza, alcance.organizationId);
    const mods = db.prepare("SELECT area_code, module_code FROM area_modules").all();
    for (const a of areas) {
      a.modules = mods.filter(m => m.area_code === a.code).map(m => m.module_code);
    }
    return res.json({ ok: true, areas });
  } catch (e) {
    console.error("[GET /access/areas]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/areas/:code/modules", requireLevel(90), (req, res) => {
  try {
    const area = db.prepare("SELECT code FROM areas WHERE code = ?").get(req.params.code);
    if (!area) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { modules } = req.body || {};
    if (!Array.isArray(modules)) {
      return res.status(400).json({ ok: false, error: "MODULES_ARRAY_REQUIRED" });
    }
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = modules.filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM area_modules WHERE area_code = ?").run(area.code);
      const ins = db.prepare(
        "INSERT OR IGNORE INTO area_modules (area_code, module_code, granted_by) VALUES (?,?,?)");
      modules.forEach(m => ins.run(area.code, m, req.user?.id ?? null));
    })();
    audit(req, "AREA_MODULES_SET", "area", area.code, { count: modules.length });
    return res.json({ ok: true, modules });
  } catch (e) {
    console.error("[PUT /access/areas/:code/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/areas/:code/scope", requireLevel(90), (req, res) => {
  try {
    const area = db.prepare("SELECT code FROM areas WHERE code = ?").get(req.params.code);
    if (!area) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const modo = String(req.body?.scope_mode || "").toUpperCase();
    if (!["ADITIVO", "ACOTADO"].includes(modo)) {
      return res.status(400).json({ ok: false, error: "SCOPE_MODE_INVALIDO",
        detail: "ADITIVO suma los módulos del área a los del rol. ACOTADO " +
                "hace que el área vea SOLO los suyos, que es lo que significa " +
                "«cada área ve lo suyo»." });
    }
    db.prepare("UPDATE areas SET scope_mode = ? WHERE code = ?").run(modo, area.code);
    audit(req, "AREA_SCOPE_SET", "area", area.code, { scope_mode: modo });
    return res.json({ ok: true, code: area.code, scope_mode: modo });
  } catch (e) {
    console.error("[PUT /access/areas/:code/scope]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/positions/:id/modules", requireLevel(90), (req, res) => {
  try {
    const pos = db.prepare("SELECT id, code FROM positions WHERE id = ?").get(req.params.id);
    if (!pos) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { modules } = req.body || {};
    if (!Array.isArray(modules)) return res.status(400).json({ ok: false, error: "MODULES_ARRAY_REQUIRED" });
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = modules.filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM position_modules WHERE position_id = ?").run(pos.id);
      const ins = db.prepare("INSERT OR IGNORE INTO position_modules (position_id, module_code) VALUES (?,?)");
      modules.forEach(m => ins.run(pos.id, m));
    })();
    audit(req, "POSITION_MODULES_SET", "position", pos.id, { code: pos.code, count: modules.length });
    return res.json({ ok: true, modules });
  } catch (e) {
    console.error("[PUT /access/positions/:id/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Módulos por rol ─────────────────────────────────────────────────────────
router.put("/roles/:role/modules", requireLevel(90), (req, res) => {
  try {
    const role = req.params.role;
    if (!ALL_ROLES.includes(role)) return res.status(400).json({ ok: false, error: "INVALID_ROLE" });
    const { modules } = req.body || {};
    if (!Array.isArray(modules)) return res.status(400).json({ ok: false, error: "MODULES_ARRAY_REQUIRED" });
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = modules.filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM role_modules WHERE role = ?").run(role);
      const ins = db.prepare("INSERT OR IGNORE INTO role_modules (role, module_code) VALUES (?,?)");
      modules.forEach(m => ins.run(role, m));
    })();
    audit(req, "ROLE_MODULES_SET", "role", role, { count: modules.length });
    return res.json({ ok: true, modules });
  } catch (e) {
    console.error("[PUT /access/roles/:role/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Accesos por usuario ─────────────────────────────────────────────────────
router.get("/users/:id/effective", requireLevel(75), (req, res) => {
  try {
    // GOS-166 · La guarda de empresa: ver el permiso efectivo de alguien es
    // parte de administrarlo, y administrar a la gente de otra empresa es lo
    // que GOS-84 cerró para la autoridad.
    const puedeVer = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
    if (!puedeVer.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
    // ALCANCE COMPROBADO ARRIBA: las dos empresas ya se compararon.
    const u = db.prepare(`SELECT id, username, name, role, position_id FROM users WHERE id = ?`).get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const overrides = db.prepare("SELECT module_code, granted FROM user_modules WHERE user_id = ?").all(u.id);
    const position = u.position_id
      ? db.prepare("SELECT id, code, name FROM positions WHERE id = ?").get(u.position_id) : null;
    return res.json({ ok: true, user: u, position, overrides,
      effective: resolveUserModules(u).map(m => m.code) });
  } catch (e) {
    console.error("[GET /access/users/:id/effective]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/users/:id/modules", requireLevel(90), (req, res) => {
  try {
    // GOS-166 · La guarda de empresa. Esta ruta ESCRIBE lo que esa persona
    // puede hacer, así que administrar a alguien de otra empresa acá es
    // cambiarle sus permisos. El nivel 90 no acota la empresa: acota el rango.
    const puedeAdm = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
    if (!puedeAdm.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
    // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` comparó las dos empresas.
    const u = db.prepare("SELECT id, username, role FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { grant = [], revoke = [] } = req.body || {};
    if (!Array.isArray(grant) || !Array.isArray(revoke)) {
      return res.status(400).json({ ok: false, error: "GRANT_AND_REVOKE_MUST_BE_ARRAYS" });
    }
    const valid = new Set(listModules({ includeInactive: true }).map(m => m.code));
    const bad = [...grant, ...revoke].filter(m => !valid.has(m));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_MODULES", modules: bad });
    const overlap = grant.filter(m => revoke.includes(m));
    if (overlap.length) return res.status(400).json({ ok: false, error: "MODULE_IN_BOTH_LISTS", modules: overlap });
    db.transaction(() => {
      db.prepare("DELETE FROM user_modules WHERE user_id = ?").run(u.id);
      const ins = db.prepare(`INSERT OR IGNORE INTO user_modules (user_id, module_code, granted, granted_by)
                              VALUES (?,?,?,?)`);
      grant.forEach(m  => ins.run(u.id, m, 1, req.user.id));
      revoke.forEach(m => ins.run(u.id, m, 0, req.user.id));
    })();
    audit(req, "USER_MODULES_SET", "user", u.id,
      { username: u.username, granted: grant.length, revoked: revoke.length });
    return res.json({ ok: true, effective: resolveUserModules(
      db.prepare("SELECT id, role, position_id FROM users WHERE id = ?").get(u.id)).map(m => m.code) });
  } catch (e) {
    console.error("[PUT /access/users/:id/modules]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Asignar cargo a un usuario (opcionalmente alineando su rol RBAC al del cargo).
// ─── GOS-227 · P4 · El panel para asignar cargos ────────────────────────────
//
// El dueño contestó P4: hay que asignar a cada persona su cargo del catálogo.
// Esta ruta devuelve todo lo que hace falta para hacerlo de una sentada: cada
// persona con su texto libre, el cargo que tiene si lo tiene, la SUGERENCIA
// cuando el texto libre es el mismo escrito distinto —y el motivo cuando no la
// hay—, y qué cargos tienen salario costeado.
//
// La escritura sigue siendo `PATCH /users/:id/position`, un clic por persona.
// El sistema no asigna nada solo: el motivo está en
// `services/positionAssignment.js`.
router.get("/position-assignment", requireLevel(90), (req, res) => {
  try {
    const r = asignacion.panel(req.user?.id);
    return res.status(r.ok ? 200 : 403).json(r);
  } catch (e) {
    console.error("[GET /access/position-assignment]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/users/:id/position", requireLevel(90), (req, res) => {
  try {
    // GOS-166 · La guarda de empresa. Esta ruta ESCRIBE lo que esa persona
    // puede hacer, así que administrar a alguien de otra empresa acá es
    // cambiarle sus permisos. El nivel 90 no acota la empresa: acota el rango.
    const puedeAdm = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
    if (!puedeAdm.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
    // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` comparó las dos empresas.
    const u = db.prepare("SELECT id, username, role FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { position_id, apply_default_role } = req.body || {};
    let pos = null;
    if (position_id !== null && position_id !== undefined) {
      pos = db.prepare("SELECT id, code, default_role FROM positions WHERE id = ? AND active = 1").get(position_id);
      if (!pos) return res.status(404).json({ ok: false, error: "POSITION_NOT_FOUND" });
    }
    // Guarda de aplicación: aunque el cargo ya exista con un default_role alto
    // (sembrado, o creado antes de esta guarda), aplicarlo no puede ascender a
    // nadie por encima del nivel de quien lo aplica. Sin esto, la guarda de
    // creación se sorteaba asignando un cargo preexistente.
    if (pos && apply_default_role && pos.default_role) {
      const negado = roleGrantDenied(req, pos.default_role);
      if (negado) {
        auditDeniedGrant(req, pos.default_role, `apply_to_user_${u.id}`);
        return res.status(403).json({ ok: false, error: negado });
      }
    }
    db.transaction(() => {
      db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(pos ? pos.id : null, u.id);
      if (pos && apply_default_role && pos.default_role && ALL_ROLES.includes(pos.default_role)) {
        db.prepare("UPDATE users SET role = ? WHERE id = ?").run(pos.default_role, u.id);
      }
    })();
    audit(req, "USER_POSITION_SET", "user", u.id,
      { username: u.username, position: pos?.code ?? null, applied_role: !!apply_default_role });
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PATCH /access/users/:id/position]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Funciones (agrupadores de permisos) ─────────────────────────────────────
router.get("/functions", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, functions: listFunctions({ includeInactive: true }) });
  } catch (e) {
    console.error("[GET /access/functions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/permissions", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, permissions: db.prepare(
      "SELECT id, module_code, action, description FROM permissions ORDER BY module_code, action").all() });
  } catch (e) {
    console.error("[GET /access/permissions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/positions/:id/functions", requireLevel(90), (req, res) => {
  try {
    const pos = db.prepare("SELECT id, code FROM positions WHERE id = ?").get(req.params.id);
    if (!pos) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { functions: functionsBruto, reason } = req.body || {};
    // GOS-281 · Mismo lector: un id ilegible dejaba el cargo sin la función y
    // la respuesta decía que sí.
    const fIds = leerIds(functionsBruto, "functions");
    if (!fIds.ok) return res.status(400).json(fIds);
    const hayF = existen("functions", fIds.ids, "functions");
    if (!hayF.ok) return res.status(400).json(hayF);
    const functions = fIds.ids;
    if (!Array.isArray(functions)) return res.status(400).json({ ok: false, error: "FUNCTIONS_ARRAY_REQUIRED" });

    const valid = new Set(db.prepare("SELECT id FROM functions").all().map(f => f.id));
    const bad = functions.filter(f => !valid.has(Number(f)));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_FUNCTIONS", functions: bad });

    // El cargo entero se evalúa contra la matriz de riesgos antes de guardar.
    const conflicts = evaluateFunctionSet(functions.map(Number));
    const blocking = conflicts.filter(c => c.level === "CRITICO");
    if (blocking.length && !req.body.accept_risk) {
      return res.status(409).json({ ok: false, error: "SOD_CONFLICT", conflicts, blocking,
        hint: "Envíe accept_risk con una justificación para registrar el riesgo aceptado." });
    }

    const before = db.prepare("SELECT function_id FROM position_functions WHERE position_id = ?")
      .all(pos.id).map(r => r.function_id);
    db.transaction(() => {
      db.prepare("DELETE FROM position_functions WHERE position_id = ?").run(pos.id);
      const ins = db.prepare("INSERT OR IGNORE INTO position_functions (position_id, function_id) VALUES (?,?)");
      functions.forEach(f => ins.run(pos.id, f));
    })();

    permAudit(req, "position", pos.id, "function", pos.code, "SET",
      JSON.stringify(before), JSON.stringify(functions), reason,
      conflicts.length ? conflicts.map(c => c.code).join(",") : null);
    return res.json({ ok: true, functions, conflicts });
  } catch (e) {
    console.error("[PUT /access/positions/:id/functions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.put("/users/:id/functions", requireLevel(90), (req, res) => {
  try {
    // GOS-166 · La guarda de empresa. Esta ruta ESCRIBE lo que esa persona
    // puede hacer, así que administrar a alguien de otra empresa acá es
    // cambiarle sus permisos. El nivel 90 no acota la empresa: acota el rango.
    const puedeAdm = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
    if (!puedeAdm.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
    // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` comparó las dos empresas.
    const u = db.prepare("SELECT id, username, role, position_id FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { grant: grantBruto = [], revoke: revokeBruto = [], valid_until, reason } = req.body || {};
    // GOS-281 · Los ids se leen ANTES de entrar al bucle de inserción.
    const gIds = leerIds(grantBruto, "grant");
    if (!gIds.ok) return res.status(400).json(gIds);
    const rIds = leerIds(revokeBruto, "revoke");
    if (!rIds.ok) return res.status(400).json(rIds);
    const grant = gIds.ids, revoke = rIds.ids;
    const hay = existen("functions", [...grant, ...revoke], "grant/revoke");
    if (!hay.ok) return res.status(400).json(hay);
    if (!Array.isArray(grant) || !Array.isArray(revoke)) {
      return res.status(400).json({ ok: false, error: "GRANT_AND_REVOKE_MUST_BE_ARRAYS" });
    }
    // Una excepción por usuario sin motivo y sin vencimiento no se acepta:
    // los permisos que no caducan solo se acumulan.
    if (grant.length && !reason) return res.status(400).json({ ok: false, error: "REASON_REQUIRED" });
    if (grant.length && !valid_until) return res.status(400).json({ ok: false, error: "EXPIRY_REQUIRED" });

    // GOS-117 · Este endpoint REEMPLAZA el conjunto de concesiones del usuario
    // —borra `user_functions` y escribe lo que llega— así que la simulación
    // tiene que evaluar el conjunto RESULTANTE y no la suma con el anterior.
    // Simular la suma rechazaba cambios legítimos citando un conflicto que el
    // estado final no tiene, y la única salida que ofrecía era registrar un
    // riesgo aceptado inexistente: el control enseñaba a saltárselo.
    const sim = simulate({ userId: u.id, replaceFunctionIds: grant.map(Number),
                           revokeFunctionIds: revoke.map(Number) });
    if (sim.blocking?.length && !req.body.accept_risk) {
      return res.status(409).json({ ok: false, error: "SOD_CONFLICT",
        conflicts: sim.newConflicts, blocking: sim.blocking,
        hint: "Envíe accept_risk con justificación para registrar el riesgo aceptado." });
    }

    db.transaction(() => {
      db.prepare("DELETE FROM user_functions WHERE user_id = ?").run(u.id);
      // GOS-45 · `valid_from` se escribe acá y NO se deja al `DEFAULT` de la
      // tabla, que era `datetime('now')` y por lo tanto UTC. `valid_until` lo
      // escribe quien concede, como fecha del calendario de la operación, y
      // las dos columnas se comparan contra el mismo día: tienen que estar en
      // el mismo calendario. Con el reloj del servidor, toda concesión o
      // revocación hecha entre las 19:00 y la medianoche de Bogotá quedaba sin
      // efecto hasta el día siguiente.
      //
      // Es la misma lección del consecutivo de idempotencia: el valor va DENTRO
      // del INSERT, no en un arreglo posterior ni en un default que no conoce
      // la zona de la operación.
      const desde = fecha.hoy();
      const ins = db.prepare(`INSERT OR IGNORE INTO user_functions
        (user_id, function_id, granted, valid_from, valid_until, reason, granted_by)
        VALUES (?,?,?,?,?,?,?)`);
      grant.forEach(f  => ins.run(u.id, Number(f), 1, desde, valid_until, reason, req.user.id));
      revoke.forEach(f => ins.run(u.id, Number(f), 0, desde, valid_until || null, reason || null, req.user.id));
    })();

    permAudit(req, "user", u.id, "function", u.username, "SET",
      null, JSON.stringify({ grant, revoke, valid_until }), reason,
      sim.newConflicts?.length ? sim.newConflicts.map(c => c.code).join(",") : null);
    return res.json({ ok: true, conflicts: sim.newConflicts || [] });
  } catch (e) {
    console.error("[PUT /access/users/:id/functions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Segregación de funciones ────────────────────────────────────────────────
router.get("/sod/risks", requireLevel(75), (_req, res) => {
  return res.json({ ok: true, risks: loadRisks() });
});

router.get("/sod/violations", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, violations: openViolations() });
  } catch (e) {
    console.error("[GET /access/sod/violations]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/sod/scan", requireLevel(90), (req, res) => {
  try {
    const result = scanAll();
    audit(req, "SOD_SCAN", "sod", null, result);
    return res.json({ ok: true, ...result, violations: openViolations() });
  } catch (e) {
    console.error("[POST /access/sod/scan]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/sod/simulate", requireLevel(75), (req, res) => {
  try {
    const { user_id, position_id, functions = [] } = req.body || {};
    if (!user_id) return res.status(400).json({ ok: false, error: "USER_ID_REQUIRED" });
    return res.json(simulate({ userId: user_id, positionId: position_id,
      addFunctionIds: functions.map(Number) }));
  } catch (e) {
    console.error("[POST /access/sod/simulate]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/sod/violations/:id/mitigate", requireLevel(90), (req, res) => {
  try {
    const v = db.prepare("SELECT id FROM sod_violations WHERE id = ?").get(req.params.id);
    if (!v) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { control_desc, owner_id, periodicity, expires_at } = req.body || {};
    if (!control_desc) return res.status(400).json({ ok: false, error: "CONTROL_REQUIRED" });
    if (!owner_id)     return res.status(400).json({ ok: false, error: "OWNER_REQUIRED" });
    db.transaction(() => {
      db.prepare(`INSERT INTO sod_mitigations
        (violation_id, control_desc, owner_id, periodicity, expires_at, approved_by)
        VALUES (?,?,?,?,?,?)`).run(v.id, control_desc, owner_id, periodicity || null,
        expires_at || null, req.user.id);
      db.prepare("UPDATE sod_violations SET status = 'MITIGADA' WHERE id = ?").run(v.id);
    })();
    permAudit(req, "violation", v.id, "mitigation", null, "MITIGATE", null, control_desc, control_desc, null);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[POST /access/sod/violations/:id/mitigate]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Dimensiones organizacionales ────────────────────────────────────────────
router.get("/dimensions", requireLevel(75), (_req, res) => {
  return res.json({ ok: true, dimensions: db.prepare(
    "SELECT id, dim_type, code, name, parent_id, active FROM dimensions WHERE active = 1 ORDER BY dim_type, name").all() });
});

router.put("/users/:id/dimensions", requireLevel(90), (req, res) => {
  try {
    // GOS-166 · La guarda de empresa. Esta ruta ESCRIBE lo que esa persona
    // puede hacer, así que administrar a alguien de otra empresa acá es
    // cambiarle sus permisos. El nivel 90 no acota la empresa: acota el rango.
    const puedeAdm = tenant.puedeSobreUsuario(req.user?.id, Number(req.params.id));
    if (!puedeAdm.ok) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
    // ALCANCE COMPROBADO ARRIBA: `puedeSobreUsuario` comparó las dos empresas.
    const u = db.prepare("SELECT id, username FROM users WHERE id = ?").get(req.params.id);
    if (!u) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    const { dimensions: dimensionsBruto } = req.body || {};
    // GOS-281 · Mismo lector.
    const dIds = leerIds(dimensionsBruto, "dimensions");
    if (!dIds.ok) return res.status(400).json(dIds);
    const hayD = existen("dimensions", dIds.ids, "dimensions");
    if (!hayD.ok) return res.status(400).json(hayD);
    const dimensions = dIds.ids;
    if (!Array.isArray(dimensions)) return res.status(400).json({ ok: false, error: "DIMENSIONS_ARRAY_REQUIRED" });
    const valid = new Set(db.prepare("SELECT id FROM dimensions").all().map(d => d.id));
    const bad = dimensions.filter(d => !valid.has(Number(d)));
    if (bad.length) return res.status(400).json({ ok: false, error: "UNKNOWN_DIMENSIONS", dimensions: bad });
    db.transaction(() => {
      db.prepare("DELETE FROM user_dimensions WHERE user_id = ?").run(u.id);
      const ins = db.prepare("INSERT OR IGNORE INTO user_dimensions (user_id, dimension_id) VALUES (?,?)");
      dimensions.forEach(d => ins.run(u.id, d));
    })();
    permAudit(req, "user", u.id, "dimension", u.username, "SET", null, JSON.stringify(dimensions), null, null);
    return res.json({ ok: true });
  } catch (e) {
    console.error("[PUT /access/users/:id/dimensions]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Auditoría de permisos ───────────────────────────────────────────────────
router.get("/audit", requireLevel(75), (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    return res.json({ ok: true, entries: db.prepare(`
      SELECT a.*, u.username AS actor_username
      FROM permission_audit a LEFT JOIN users u ON u.id = a.actor_id
      ORDER BY a.created_at DESC LIMIT ?`).all(limit) });
  } catch (e) {
    console.error("[GET /access/audit]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GOS-51 · Administrar el modelo multiempresa ────────────────────────────
//
// EL HALLAZGO, QUE NO ESTABA EN NINGÚN INFORME
//
// `createOrganization`, `grantModule`, `modulesOf` y `recentDenials` estaban
// escritas, exportadas y probadas —veintiún usos entre las pruebas— y NINGUNA
// ruta las llamaba. O sea:
//
//   UNA SEGUNDA EMPRESA DEL GRUPO NO SE PODÍA CREAR DESDE LA APLICACIÓN.
//
// La organización propia se siembra en código (`db/schema/tenancy.js`), y
// cualquier otra solo se podía crear con SQL directo sobre la base. Lo mismo
// con darle módulos: `organization_modules` decide qué puede usar cada empresa,
// y no había forma de escribirla.
//
// Y eso le quita el sentido a tres commits de trabajo: GOS-45 arregló la
// vigencia de los permisos por empresa, GOS-47 le puso dueño a la bitácora y
// GOS-48 cerró la escalada de verbos. Las tres protegen una frontera entre
// empresas que no se podía crear.
//
// Lo encontró `tests/servicio-sin-camino.test.js`, el detector de funciones
// probadas e inalcanzables. No lo vio ninguna de las dos auditorías.
//
// POR QUÉ `platform_operator` Y NO NIVEL 75
//
// No lo decidí yo: lo dice el esquema. `db/schema/tenancy.js` explica que
// `platform_operator` es otra columna, distinta del rol, que empieza apagada
// para todos, y que «un SUPER_ADMIN de una portuaria que alquila módulos es
// administrador DE SU organización, y no tiene por qué ver la carga de otra».
//
// Crear una empresa está FUERA de toda frontera existente, así que es
// exactamente el acto que esa marca gobierna. Un nivel de rol no sirve: el
// nivel más alto de una empresa sigue siendo de esa empresa.
//
// LO QUE NO DECIDO Y QUEDA PARA EL DUEÑO
//
// Qué módulos recibe una empresa nueva por omisión: ninguno. `grantModule` es
// explícito, uno por uno, y así queda. Decidir un paquete por omisión es una
// decisión comercial —qué se vende junto y a qué precio— y no me la dieron.
function exigeOperadorDePlataforma(req, res, next) {
  const alcance = tenant.scope(req.user);
  if (!alcance.ok) {
    return res.status(403).json({ ok: false, error: alcance.error, detail: alcance.detail });
  }
  // `crossOrg` es la clave que `scope` devuelve; `platformOperator` la devuelve
  // `organizationOf`, que es otra función. Lo confundí y el guardián rechazaba
  // justo a quien debía dejar pasar.
  if (!alcance.crossOrg) {
    return res.status(403).json({ ok: false, error: "SOLO_OPERADOR_DE_PLATAFORMA",
      detail: "Crear empresas y asignarles módulos cruza la frontera entre " +
              "organizaciones. Lo habilita la marca de operador de plataforma " +
              "en el usuario, que es otra cosa que el nivel del rol: el nivel " +
              "más alto de una empresa sigue siendo de esa empresa." });
  }
  return next();
}

router.get("/organizaciones", exigeOperadorDePlataforma, (_req, res) => {
  try {
    const filas = db.prepare(`SELECT id, code, name, legal_name, tax_id, country,
      kind, timezone, base_currency FROM organizations ORDER BY id`).all();
    return res.json({ ok: true, organizaciones: filas.map(o => ({
      ...o, modulos: tenant.modulesOf(o.id).length })) });
  } catch (e) {
    console.error("[GET /access/organizaciones]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/organizaciones", exigeOperadorDePlataforma, (req, res) => {
  try {
    const b = req.body || {};
    const r = tenant.createOrganization({
      code: b.code, name: b.name, legalName: b.legal_name ?? b.legalName ?? null,
      taxId: b.tax_id ?? b.taxId ?? null, country: b.country ?? null,
      kind: b.kind ?? "CLIENTE", timezone: b.timezone ?? null,
      baseCurrency: b.base_currency ?? b.baseCurrency ?? "COP",
    });
    if (!r.ok) return res.status(r.error === "CODIGO_EN_USO" ? 409 : 400).json(r);

    permAudit(req, "organization", r.id, "organization", b.code, "CREATE",
      null, JSON.stringify({ code: b.code, name: b.name, kind: b.kind ?? "CLIENTE" }),
      b.reason ?? null, null);
    return res.status(201).json({ ...r,
      aviso: "La empresa queda creada SIN módulos. Asígneselos uno por uno: " +
             "un paquete por omisión sería decidir qué se vende junto." });
  } catch (e) {
    console.error("[POST /access/organizaciones]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/organizaciones/:id/modulos", exigeOperadorDePlataforma, (req, res) => {
  try {
    return res.json({ ok: true, modulos: tenant.modulesOf(Number(req.params.id)) });
  } catch (e) {
    console.error("[GET /access/organizaciones/:id/modulos]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/organizaciones/:id/modulos", exigeOperadorDePlataforma, (req, res) => {
  try {
    const b = req.body || {};
    const r = tenant.grantModule({
      organizationId: Number(req.params.id),
      moduleCode: b.module_code ?? b.moduleCode,
      // Las vigencias salen del calendario de la operación cuando no las
      // manda quien concede. GOS-45: el reloj del servidor es UTC y la
      // operación está en Bogotá o en Brasil.
      validFrom: b.valid_from ?? b.validFrom ?? fecha.hoy(),
      validUntil: b.valid_until ?? b.validUntil ?? null,
      seats: b.seats ?? null, notes: b.notes ?? null,
    });
    if (!r.ok) return res.status(400).json(r);

    permAudit(req, "organization", Number(req.params.id), "module",
      b.module_code ?? b.moduleCode, "GRANT", null,
      JSON.stringify({ module: b.module_code ?? b.moduleCode, seats: b.seats ?? null }),
      b.reason ?? null, null);
    return res.json(r);
  } catch (e) {
    console.error("[POST /access/organizaciones/:id/modulos]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Los intentos de cruzar la frontera entre empresas. `recentDenials` también
// estaba escrita y sin ruta: el registro de quién intentó leer datos de otra
// organización se acumulaba y no se podía consultar, que es lo mismo que no
// tenerlo.
router.get("/negaciones-de-alcance", exigeOperadorDePlataforma, (req, res) => {
  try {
    return res.json({ ok: true,
      negaciones: tenant.recentDenials({ limit: Number(req.query.limit) || 100 }) });
  } catch (e) {
    console.error("[GET /access/negaciones-de-alcance]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── GOS-51 · El informe del eje de permisos ────────────────────────────────
//
// `permissionAxisReport` estaba escrita, probada y sin ruta. `registrarEje`
// escribe en `permission_axis_usage` en CADA decisión de `requirePermOrLevel`,
// en veinticuatro archivos de ruta, y el esquema dice de esa tabla: «es la
// única forma de saber qué se rompe al cerrar la puerta del nivel» y «esta
// tabla es el insumo para tomar la decisión».
//
// El insumo se acumulaba y no se podía leer sin abrir la base a mano. Que es
// lo mismo que no recogerlo.
//
// Nivel 75 y no operador de plataforma: esto es del eje de permisos de ESTA
// instalación, no de la frontera entre empresas.
router.get("/eje-permisos", requireLevel(75), (_req, res) => {
  try {
    return res.json({ ok: true, ...permissionAxisReport() });
  } catch (e) {
    console.error("[GET /access/eje-permisos]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
