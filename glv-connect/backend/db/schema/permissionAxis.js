"use strict";
// GOS-24 · Medición de los dos ejes de permiso durante la transición.
//
// EL PROBLEMA QUE MIDE
//
// El sistema tiene dos formas de decidir si alguien puede hacer algo:
//
//   EJE DE FUNCIONES  `requirePerm(modulo, accion)` — el modelo aditivo:
//                     el rol da los módulos del área, y el super usuario
//                     suma funciones encima. Es el que el dueño pidió.
//   EJE DE NIVEL      `requireLevel(n)` / `requireAdmin` — el original:
//                     cada rol tiene un número y pasa quien lo alcanza.
//
// Hoy catorce archivos de ruta usan el primero y veinticuatro el segundo.
// En esos veinticuatro —doscientos cuarenta y ocho endpoints— conceder una
// función adicional NO HACE NADA. El super usuario la concede, la pantalla
// la muestra concedida, y la ruta sigue preguntando el nivel del rol.
//
// POR QUÉ NO SE MIGRA Y SE ACABA
//
// Los dos ejes no coinciden, y la diferencia va en ambas direcciones:
//
//   `requireLevel(65)` → `requirePerm(m,"APROBAR")` QUITA acceso. APROBAR
//   se deriva del nivel 70, así que COMPLIANCE (65) aprueba solicitudes de
//   compra hoy y dejaría de poder. Eso es una regresión, no una mejora.
//
//   `requireLevel(45)` → `requirePerm(m,"CREAR")` ABRE acceso. CREAR se
//   deriva del nivel 40, así que entrarían AGENTE (40) y COMMERCIAL_AGENT
//   (42), que hoy no entran.
//
//   Y el eje de funciones solo concede sobre los módulos que la persona
//   tiene asignados, mientras que el nivel no mira el módulo: hoy cualquiera
//   con nivel suficiente entra a un módulo que nunca se le asignó.
//
// Migrar a ciegas rompe y abre a la vez, en la misma línea de código.
//
// LO QUE SE HACE EN SU LUGAR
//
// `requirePermOrLevel` concede si CUALQUIERA de los dos ejes concede. El eje
// de funciones empieza a surtir efecto —conceder una función ya abre puertas
// donde antes no abría— y nadie pierde lo que tenía.
//
// Esta tabla cuenta, por módulo, acción, regla heredada y ROL, cuál de los
// dos ejes decidió. No es estadística de adorno: es la única forma de saber
// qué se rompe al cerrar la puerta del nivel.
//
//   SOLO_LEGADO   entró por nivel; el eje de funciones lo habría negado.
//                 Cerrar la puerta le quita el acceso a ese rol. Cada fila
//                 es una persona que se queda afuera, con nombre de rol.
//   SOLO_FUNCION  entró por una función concedida; el nivel lo habría
//                 negado. Es la capacidad nueva, funcionando.
//   AMBOS         los dos coinciden. Este endpoint se puede migrar sin que
//                 nadie lo note.
//   NINGUNO       negado por los dos. Queda registrado para distinguir un
//                 permiso mal configurado de un intento de acceso.
//
// Cuando un endpoint solo tenga filas AMBOS durante un ciclo completo de
// operación, migrarlo es seguro y se puede demostrar. Cerrar la puerta es
// una decisión del dueño y esta tabla es el insumo para tomarla, no el
// permiso para tomarla por él.

module.exports = function permissionAxisSchema(db, _safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS permission_axis_usage (
      module_code TEXT NOT NULL,
      action      TEXT NOT NULL,
      legacy_rule TEXT NOT NULL,
      role        TEXT NOT NULL,
      decided_by  TEXT NOT NULL
                  CHECK(decided_by IN ('AMBOS','SOLO_FUNCION','SOLO_LEGADO','NINGUNO')),
      hits        INTEGER NOT NULL DEFAULT 0,
      first_seen  TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen   TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (module_code, action, legacy_rule, role, decided_by)
    );
    CREATE INDEX IF NOT EXISTS idx_axis_divergencia
      ON permission_axis_usage(decided_by, module_code);
  `);
};
