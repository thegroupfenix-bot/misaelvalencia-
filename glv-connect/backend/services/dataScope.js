"use strict";
// GOS-34 · Alcance de datos: de quién son los registros que alguien ve.
//
// El porqué está en db/schema/dataScope.js. Acá va la resolución.
//
// LA UNIÓN, OTRA VEZ, Y POR LA MISMA RAZÓN
//
// Sin concesión explícita el alcance sale del nivel del rol, igual que antes de
// que esta tabla existiera: nivel 70 o más ve todo, por debajo ve lo propio.
//
// Es la tercera vez hoy que uso esa forma —el eje de acciones, las condiciones
// comerciales, y ahora el alcance— y es deliberado: una capacidad nueva que
// quita algo a alguien no es una mejora, es una regresión con nombre bonito. La
// concesión explícita SUMA; el nivel sigue valiendo hasta que el dueño decida
// cerrarlo con datos delante.

const db = require("../db/database");
const { ROLE_LEVEL } = require("../middleware/rbac");
const fecha = require("../utils/fechaLocal");

const ALCANCES = ["PROPIAS", "AREA", "TODAS"];

// ─── El umbral heredado es PROPIO DE CADA MÓDULO ────────────────────────────
//
// Casi me cuesta una regresión. Empecé con una constante global en 70, porque
// `operations.js` usaba 70 y supuse que `finance.js` también. Usaba 60.
//
// Con el 70 global, ACCOUNTING y TREASURY —que son nivel 60— habrían dejado de
// ver los documentos comerciales de los demás, que es justamente su trabajo. La
// capacidad nueva le habría quitado acceso a contabilidad el día que se
// desplegara, y nadie lo habría relacionado con esto.
//
// El número heredado es una propiedad del módulo y no del sistema: dos módulos
// con el mismo umbral pueden tenerlo por razones distintas, y unificarlos a
// ciegas es decidir por los dos.
//
// Un módulo que no esté acá cae en 70, que es el más restrictivo de los dos que
// existían: si alguien agrega un módulo y olvida su umbral, el efecto es que
// algunos ven menos de lo que podrían, no que algunos ven lo que no deben.
const UMBRAL_POR_MODULO = {
  finance: 60,       // era `financeManager`: nivel >= 60
  operations: 70,    // era `ROLE_LEVEL[...] < 70` en tres sitios de operations.js
};
const UMBRAL_POR_OMISION = 70;

const umbralDe = (moduleCode) =>
  UMBRAL_POR_MODULO[moduleCode] ?? UMBRAL_POR_OMISION;

function alcancePorNivel(user, moduleCode) {
  return (ROLE_LEVEL[user?.role] || 0) >= umbralDe(moduleCode) ? "TODAS" : "PROPIAS";
}

// El alcance efectivo de una persona en un módulo.
//
// Devuelve también DE DÓNDE sale, porque la pantalla necesita poder explicarlo
// —«ve todo porque es director» no es lo mismo que «ve todo porque se le
// concedió hasta el 31 de enero»— y porque el día que se cierre la puerta del
// nivel hay que saber a quién afecta.
function alcanceDe(user, moduleCode) {
  if (!user?.id) return { scope: "PROPIAS", origen: "SIN_USUARIO" };
  if (user.role === "SUPER_ADMIN") return { scope: "TODAS", origen: "SUPER_ADMIN" };

  const hoy = fecha.hoy();
  const fila = db.prepare(`
    SELECT scope, valid_from, valid_until, reason FROM user_data_scopes
     WHERE user_id = ? AND module_code = ?`).get(user.id, moduleCode);

  if (fila) {
    // La vigencia se compara día contra día y con la fecha de la OPERACIÓN, no
    // con el instante de UTC. Es el mismo defecto que se acabó de cerrar en las
    // vigencias de funciones: comparar '2026-12-07' contra
    // '2026-12-07 14:03:36' como texto perdía el último día.
    const empezo  = !fila.valid_from  || String(fila.valid_from).slice(0, 10)  <= hoy;
    const noVenció = !fila.valid_until || String(fila.valid_until).slice(0, 10) >= hoy;
    if (empezo && noVenció) {
      return { scope: fila.scope, origen: "CONCEDIDO",
               hasta: fila.valid_until || null, motivo: fila.reason || null };
    }
    // Una concesión vencida no baja el alcance por debajo de lo que el nivel
    // da: cae al nivel, no a PROPIAS. Si no, ampliar temporalmente a alguien y
    // dejar que venza lo dejaría con MENOS de lo que tenía antes de la
    // concesión, que es lo contrario de lo que se quiso.
    return { scope: alcancePorNivel(user, moduleCode), origen: "NIVEL_TRAS_VENCER",
             vencio: fila.valid_until };
  }

  return { scope: alcancePorNivel(user, moduleCode), origen: "NIVEL" };
}

const veTodo = (user, moduleCode) => alcanceDe(user, moduleCode).scope === "TODAS";

// ─── El filtro para las consultas ───────────────────────────────────────────
//
// Devuelve el fragmento de SQL y sus parámetros, en lugar de que cada consulta
// arme su propio `WHERE`. Es lo que evita que una pantalla nueva se olvide del
// alcance: pedirlo acá es una línea, y escribirlo a mano son tres y una
// posibilidad de equivocarse.
//
// `columnas` son las que identifican al dueño del registro. Son varias a
// propósito: una operación es «mía» si la creé O si me la asignaron, y las dos
// cuentan.
function filtroSql(user, moduleCode, columnas) {
  const { scope } = alcanceDe(user, moduleCode);
  if (scope === "TODAS") return { sql: "", params: [] };

  const cols = Array.isArray(columnas) ? columnas : [columnas];
  if (!cols.length) {
    // Sin columnas de dueño no se puede acotar, y devolver "" dejaría pasar
    // todo en silencio. Falla en voz alta: es un error de programación, no de
    // datos.
    throw new Error(
      `filtroSql(${moduleCode}) necesita al menos una columna de dueño; ` +
      `sin ella el alcance ${scope} no se puede aplicar y devolvería todo`);
  }

  // AREA todavía no tiene cómo resolverse —haría falta saber el área de cada
  // registro, y eso es por módulo— así que hoy se comporta como PROPIAS. Es
  // deliberado y conservador: tratar AREA como TODAS abriría datos que nadie
  // concedió. Queda dicho acá y en la cola de trabajo.
  const condiciones = cols.map(c => `${c} = ?`).join(" OR ");
  return { sql: `(${condiciones})`, params: cols.map(() => user.id) };
}

// ─── Concesión ──────────────────────────────────────────────────────────────

function conceder({ userId, moduleCode, scope, validFrom = null, validUntil = null,
                    reason = null }, grantedBy = null) {
  if (!userId || !moduleCode) return { ok: false, error: "FALTAN_DATOS" };
  if (!ALCANCES.includes(scope)) {
    return { ok: false, error: "ALCANCE_INVALIDO", valid: ALCANCES };
  }
  if (validFrom && validUntil && String(validUntil) < String(validFrom)) {
    return { ok: false, error: "FECHAS_INVERTIDAS",
             detail: "La vigencia no puede terminar antes de empezar." };
  }
  // Ampliar el alcance de alguien sin decir por qué es lo que después nadie
  // puede explicar en una auditoría. El motivo es obligatorio justamente
  // porque es el campo que todo el mundo quiere omitir.
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Diga por qué se amplía o reduce el alcance: es lo que " +
                     "hay que poder responder después." };
  }

  const previo = db.prepare(
    "SELECT scope FROM user_data_scopes WHERE user_id = ? AND module_code = ?")
    .get(userId, moduleCode);

  db.transaction(() => {
    db.prepare(`INSERT INTO user_data_scopes
        (user_id, module_code, scope, valid_from, valid_until, reason, granted_by)
      VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(user_id, module_code) DO UPDATE SET
        scope = excluded.scope, valid_from = excluded.valid_from,
        valid_until = excluded.valid_until, reason = excluded.reason,
        granted_by = excluded.granted_by, created_at = datetime('now')`)
      .run(userId, moduleCode, scope, validFrom, validUntil, String(reason).trim(), grantedBy);

    db.prepare(`INSERT INTO user_data_scope_history
        (user_id, module_code, old_scope, new_scope, reason, changed_by)
      VALUES (?,?,?,?,?,?)`)
      .run(userId, moduleCode, previo?.scope || null, scope,
           String(reason).trim(), grantedBy);
  })();

  return { ok: true, userId, moduleCode, scope, anterior: previo?.scope || null };
}

function revocar({ userId, moduleCode, reason = null }, changedBy = null) {
  const previo = db.prepare(
    "SELECT scope FROM user_data_scopes WHERE user_id = ? AND module_code = ?")
    .get(userId, moduleCode);
  if (!previo) return { ok: false, error: "NO_TENIA_CONCESION" };

  db.transaction(() => {
    db.prepare("DELETE FROM user_data_scopes WHERE user_id = ? AND module_code = ?")
      .run(userId, moduleCode);
    db.prepare(`INSERT INTO user_data_scope_history
        (user_id, module_code, old_scope, new_scope, reason, changed_by)
      VALUES (?,?,?,NULL,?,?)`)
      .run(userId, moduleCode, previo.scope, reason, changedBy);
  })();

  // Revocar devuelve al nivel del rol, no a PROPIAS. Quitar una concesión no
  // puede dejar a alguien con menos de lo que su cargo le da.
  return { ok: true, vuelve_a: "NIVEL" };
}

const historial = (userId) => db.prepare(`
  SELECT h.*, u.name AS changed_by_name
    FROM user_data_scope_history h
    LEFT JOIN users u ON u.id = h.changed_by
   WHERE h.user_id = ? ORDER BY h.changed_at DESC, h.id DESC`).all(userId);

// Quién tiene alcance ampliado, para que el dueño lo pueda ver de un vistazo.
// Un permiso que nadie revisa es un permiso que se queda para siempre.
const ampliados = () => db.prepare(`
  SELECT s.*, u.name AS user_name, u.role, g.name AS granted_by_name
    FROM user_data_scopes s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN users g ON g.id = s.granted_by
   WHERE s.scope != 'PROPIAS'
   ORDER BY s.module_code, u.name`).all();

module.exports = {
  ALCANCES, UMBRAL_POR_MODULO, umbralDe,
  alcanceDe, veTodo, filtroSql, conceder, revocar, historial, ampliados,
};
