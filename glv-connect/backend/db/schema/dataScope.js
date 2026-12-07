"use strict";
// GOS-34 · Alcance de datos: de quién son los registros que alguien ve.
//
// LAS TRES PREGUNTAS QUE ESTO RESPONDE
//
// Se las hice al dueño porque las tres estaban decididas por el nivel 70 y las
// tres son preguntas distintas. Respondió que sí a separarlas:
//
//   «¿Existe "ve todas las facturas" aparte de "trabaja en finanzas"?»
//   «¿Quién ve las operaciones de otros?»
//   «¿Quién puede saltarse la máquina de estados?»
//
// POR QUÉ NO CABÍAN EN EL EJE DE ACCIONES
//
// El eje aditivo tiene seis verbos por módulo: VER, CREAR, EDITAR, APROBAR,
// ANULAR, EXPORTAR. Ninguno es «ve los registros de los demás».
//
// Y conflictuarlo con VER sería un error con consecuencia: conceder
// `finance.VER` para que alguien abra la pantalla de finanzas le daría de paso
// las facturas de toda la empresa. Son dos cosas distintas —«puede trabajar en
// finanzas» y «puede ver lo de los demás»— y el dueño confirmó que lo son.
//
// POR QUÉ UN EJE APARTE Y NO LA COLUMNA `resource`
//
// La tabla `permissions` tiene una columna `resource` que vale '*' en todas las
// filas, y usarla resolvería esto y además la limitación de granularidad de
// `clients` y `vessel-charter`. Es el arreglo de fondo y está estimado en 36
// horas (GOS-26) porque toca el resolvedor, la pantalla de Cargos y Accesos y
// todas las pruebas de permisos.
//
// Esto son tres horas y cierra las tres preguntas hoy. Cuando `resource` se
// implemente, este eje se absorbe ahí: el alcance pasa a ser un recurso y la
// tabla se migra. Queda dicho para que nadie lo tome por la solución final.
//
// LOS TRES ALCANCES, Y POR QUÉ TRES Y NO DOS
//
//   PROPIAS  lo que la persona creó o tiene asignado
//   AREA     lo de su área o cargo
//   TODAS    todo
//
// AREA existe porque es el caso que el dueño describió al pedir la autoridad:
// «cuando un área termina una tarea envía reporte de cierre y el jefe o persona
// responsable de turno cierra». Un jefe de área necesita ver lo de su área y no
// lo de las otras, y sin ese nivel intermedio hay que elegir entre darle de
// menos o darle todo.
//
// NADIE PIERDE LO QUE TENÍA
//
// Sin concesión explícita, el alcance sale del nivel del rol igual que antes:
// 70 o más ve todo, por debajo ve lo propio. Es la misma unión que GOS-24, por
// la misma razón: migrar quitando acceso no es mejorar.

module.exports = function dataScopeSchema(db, _safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_data_scopes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      module_code TEXT    NOT NULL,
      scope       TEXT    NOT NULL CHECK(scope IN ('PROPIAS','AREA','TODAS')),

      -- Vigencia, para que un alcance ampliado por una incapacidad o unas
      -- vacaciones se devuelva solo. Un alcance temporal que hay que acordarse
      -- de quitar no se quita.
      valid_from  TEXT,
      valid_until TEXT,

      reason      TEXT,
      granted_by  INTEGER REFERENCES users(id),
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),

      -- Una fila por usuario y módulo. Dos alcances a la vez para el mismo
      -- módulo no significan nada, y resolver cuál gana sería inventar una
      -- regla que nadie pidió.
      UNIQUE(user_id, module_code)
    );

    -- Ampliar o reducir el alcance de alguien cambia qué datos ve de la
    -- empresa. Tiene que quedar con su valor anterior y su motivo.
    CREATE TABLE IF NOT EXISTS user_data_scope_history (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      module_code TEXT    NOT NULL,
      old_scope   TEXT,
      new_scope   TEXT,
      reason      TEXT,
      changed_by  INTEGER REFERENCES users(id),
      changed_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_scope_usuario ON user_data_scopes(user_id);
    CREATE INDEX IF NOT EXISTS idx_scope_hist    ON user_data_scope_history(user_id, changed_at);
  `);

  // La función que concede administrar alcances, para que el dueño pueda darla
  // sin ascender a nadie a dirección.
  db.prepare(`INSERT OR IGNORE INTO functions (code,name,description,area)
    VALUES ('ALCANCE_DE_DATOS','Administrar alcance de datos',
            'Conceder o reducir de quién son los registros que cada persona ve',
            'DIRECCION')`).run();
  {
    const f = db.prepare("SELECT id FROM functions WHERE code='ALCANCE_DE_DATOS'").get()?.id;
    const insFp = db.prepare(
      "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
    if (f) {
      for (const accion of ["VER", "EDITAR"]) {
        const pid = db.prepare(
          "SELECT id FROM permissions WHERE module_code='admin-access' AND action=?")
          .get(accion)?.id;
        if (pid) insFp.run(f, pid);
      }
    }
  }

  // ─── La autoridad para deshacer un estado terminal YA EXISTE ──────────────
  //
  // La tercera pregunta —quién puede saltarse la máquina de estados— NO es
  // alcance de datos: es autoridad. Ver una operación ajena y reabrir una
  // operación cerrada son cosas de distinta naturaleza, y meterlas en la misma
  // tabla las habría confundido para siempre.
  //
  // Iba a crear una autoridad nueva, `REABRE_ESTADO_TERMINAL`, y al mirar el
  // catálogo de TEMIS resultó que ya está: `AUTORIZA_EXCEPCION`, rango 60,
  // descrita como «autoriza apartarse de un procedimiento; es la autoridad que
  // más rastro debe dejar, porque es la que justifica lo que normalmente no se
  // permite». Eso es exactamente saltarse la máquina de estados.
  //
  // No se agrega nada. Dos autoridades para lo mismo habrían hecho que
  // conceder una no sirviera porque el código pregunta por la otra, y ese
  // defecto es invisible hasta que alguien no puede trabajar.
  //
  // El alcance de la concesión nombra el módulo —`needs_scope` está en 1— así
  // que «autoriza excepciones en operaciones» y «autoriza excepciones en
  // facturación» son concesiones distintas, que es justo lo que hacía falta.
};
