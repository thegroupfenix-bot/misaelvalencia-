"use strict";

// ─── GOS-419 · UN AVISO QUE SONABA UNA SOLA VEZ, CUANDO NADIE MIRABA ────────
//
// EL DEFECTO, y es de los avisos, no del código que avisan: la advertencia de
// GOS-259 —siete cuentas ACTIVAS con una contraseña de siembra que nadie puede
// recuperar— se imprimía DENTRO de la siembra, o sea una sola vez, en el primer
// arranque de una base vacía. En una instalación nueva nadie está mirando el
// registro en ese minuto. La advertencia se perdía y las cuentas seguían ahí:
// activas, con rol, y sin que nadie pueda entrar a ellas.
//
// Un aviso que suena una sola vez, en el momento en que nadie mira, es casi lo
// mismo que no tenerlo.
//
// LO QUE ESTA PRUEBA DEFIENDE, y las dos mitades hacen falta:
//   · que el aviso SUENE en un arranque posterior, no solo en la siembra;
//   · y que SE CALLE SOLO cuando ya no queda ninguna cuenta pendiente. Sin esta
//     segunda mitad, un aviso que se imprimiera siempre pasaría la primera, y
//     un aviso que no se puede apagar haciendo lo correcto se ignora en una
//     semana —que es el mismo defecto por otro camino—.
//
// Se corre en procesos de verdad porque el aviso ocurre al CARGAR el módulo de
// base de datos: medirlo en el mismo proceso mediría la caché de módulos de
// Node y no el arranque.

const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const DB_MODULO = path.join(__dirname, "..", "db", "database.js");

function arrancar(dbPath, antes) {
  const guion = path.join(os.tmpdir(), `gos-aviso-${process.pid}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(guion, `
    const db = require(${JSON.stringify(DB_MODULO)});
    ${antes || ""}
  `);
  try {
    const r = spawnSync(process.execPath, [guion], {
      encoding: "utf8",
      env: { ...process.env, DB_PATH: dbPath, NODE_ENV: "test" },
    });
    assert.equal(r.status, 0, `el arranque falló:\n${r.stderr?.slice(0, 1500)}`);
    return `${r.stdout}\n${r.stderr}`;
  } finally {
    try { fs.unlinkSync(guion); } catch { /* puede no existir */ }
  }
}

function baseNueva(etiqueta) {
  return path.join(os.tmpdir(), `gos-aviso-${etiqueta}-${process.pid}-${Date.now()}.sqlite`);
}

function limpiar(dbPath) {
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try { fs.unlinkSync(f); } catch { /* puede no existir */ }
  }
}

test("el aviso suena en un arranque POSTERIOR, no solo en la siembra", () => {
  const dbPath = baseNueva("suena");
  try {
    // Primer arranque: siembra. Aquí el aviso viejo también sonaba.
    arrancar(dbPath);
    // Segundo arranque, con la base ya sembrada: aquí el viejo CALLABA.
    const salida = arrancar(dbPath);
    assert.match(salida, /GOS-259 · ATENCIÓN: 7 cuenta\(s\) ACTIVAS/,
      "en el segundo arranque no se avisó de las cuentas sin dueño. Eso es lo " +
      "que pasaba antes: la advertencia solo existía en el minuto de la siembra, " +
      "cuando en una instalación nueva nadie mira el registro.");
    assert.match(salida, /juridico|contabilidad/,
      "el aviso no nombra las cuentas; sin los nombres no se puede actuar");
  } finally { limpiar(dbPath); }
});

test("y SE CALLA SOLO cuando ya no queda ninguna pendiente", () => {
  const dbPath = baseNueva("calla");
  try {
    arrancar(dbPath);
    // Se hace lo que el propio aviso pide: a unas se les cambia la contraseña y
    // las demás se desactivan. Ninguna de las dos acciones es inventada: son
    // las dos que el texto del aviso nombra.
    const salida = arrancar(dbPath, `
      db.prepare("UPDATE users SET password_changed = 1 WHERE username IN ('juridico','contabilidad')").run();
      db.prepare("UPDATE users SET active = 0 WHERE username LIKE 'agent.%'").run();
      const quedan = db.prepare(\`
        SELECT COUNT(*) c FROM users
         WHERE username IN ('agent.rodriguez','agent.silva','agent.park','agent.osei','agent.lima','juridico','contabilidad')
           AND active = 1 AND COALESCE(password_changed,0) = 0 AND last_login IS NULL\`).get().c;
      console.log("QUEDAN=" + quedan);
    `);
    assert.match(salida, /QUEDAN=0/, "la preparación de la prueba no dejó la base como dice");

    // Y ahora, el arranque siguiente no debe decir nada.
    const limpia = arrancar(dbPath);
    assert.doesNotMatch(limpia, /GOS-259 · ATENCIÓN/,
      "el aviso siguió sonando después de que un administrador hiciera " +
      "exactamente lo que el aviso pide. Un aviso que no se puede apagar " +
      "haciendo lo correcto se ignora, y entonces deja de avisar de nada.");
  } finally { limpiar(dbPath); }
});
