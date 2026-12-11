"use strict";
// GOS-259 · Las siete cuentas que nadie puede usar, dichas en voz alta.
//
// EL HECHO, MEDIDO
//
// La siembra de una base vacía crea ocho usuarios. SIETE comparten una
// contraseña aleatoria de 16 bytes que no se imprime, no se guarda y no se
// devuelve a nadie —cinco agentes comerciales, el departamento jurídico y el
// financiero—, y las siete quedan `active = 1` con rol real.
//
// No es una fuga: nadie adivina 16 bytes al azar. Es otra cosa, y es peor de
// explicar: siete cuentas que EXISTEN, están ACTIVAS, aparecen en las listas,
// tienen rol… y nadie puede entrar a ellas. En una instalación nueva es trabajo
// del primer día que nadie sabe que tiene pendiente.
//
// POR QUÉ ESTA PRUEBA NO EXIGE QUE SE BORREN NI QUE SE DESACTIVEN
//
// Esa es decisión del dueño, y está preguntada. `juridico` y `contabilidad` son
// cuentas de ÁREA que la empresa probablemente quiere, y los cinco agentes son
// los usuarios que el sistema tiene hoy. Decidirlo yo sería decidir quién
// trabaja mañana.
//
// Lo que esta prueba fija es lo que sí es técnica: que el sistema LO DIGA, con
// la cuenta exacta, en el único momento en que es verdad y es accionable —la
// siembra de una base vacía—. Y que no imprima la contraseña, que sería peor
// que el problema: una clave compartida por siete cuentas en el registro de
// arranque la lee cualquiera que lea los logs.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

const RAIZ = path.join(__dirname, "..");

// Se arranca la siembra en un proceso aparte y con base NUEVA, porque el aviso
// solo sale cuando la siembra corre de verdad. Leer el texto de `database.js`
// afirmaría que el aviso está escrito, no que sale.
function sembrarEnBaseNueva() {
  const destino = path.join(os.tmpdir(), `glv-siembra-${process.pid}-${Math.random()}.sqlite`);
  try {
    const r = spawnSync(process.execPath, ["-e", "require('./db/database')"], {
      cwd: RAIZ, encoding: "utf8", timeout: 60_000,
      env: { ...process.env, DB_PATH: destino, NODE_ENV: "development" },
    });
    return { salida: `${r.stdout}${r.stderr}`, status: r.status, destino };
  } finally {
    for (const suf of ["", "-wal", "-shm"]) {
      try { fs.unlinkSync(destino + suf); } catch { /* puede no existir */ }
    }
  }
}

test("la siembra avisa cuántas cuentas quedan sin contraseña recuperable", () => {
  const { salida, status } = sembrarEnBaseNueva();
  assert.equal(status, 0, salida.slice(0, 400));

  assert.match(salida, /7 cuentas ACTIVAS/,
    "el aviso tiene que decir CUÁNTAS: «hay cuentas sin contraseña» no deja " +
    "saber si son dos o veinte");

  // Y tiene que nombrarlas, porque restablecerlas es una por una.
  for (const u of ["agent.rodriguez", "juridico", "contabilidad"]) {
    assert.ok(salida.includes(u), `el aviso no nombra ${u}`);
  }

  // Y decir qué hacer. Un aviso sin acción se lee una vez y se ignora.
  assert.match(salida, /restablecerle la contraseña|desactivar/,
    "el aviso no dice qué hacer");
});

test("y NO imprime la contraseña, que sería peor que el problema", () => {
  // Una clave compartida por siete cuentas en el registro de arranque la lee
  // cualquiera que lea los logs —y los logs se copian, se pegan en un ticket y
  // se mandan por correo—. La contraseña es de 16 bytes en hexadecimal o
  // base64 según el generador; se busca cualquier cadena larga que lo parezca
  // en las líneas del aviso.
  const { salida } = sembrarEnBaseNueva();
  const lineas = salida.split("\n").filter(l => l.includes("GOS-259"));
  assert.ok(lineas.length >= 2, "no salió el aviso, así que esta prueba no mide nada");
  for (const l of lineas) {
    assert.ok(!/[A-Za-z0-9+/=]{24,}/.test(l),
      `el aviso contiene una cadena larga que podría ser la contraseña: ${l}`);
  }
});

test("las siete quedan activas y con rol: el aviso describe la realidad", () => {
  // Si alguien decide desactivarlas, esta prueba se pone roja y hay que
  // actualizar el aviso. Es a propósito: un aviso que describe un estado que ya
  // no existe es peor que no tener aviso, porque se sigue leyendo.
  process.env.DB_PATH = process.env.DB_PATH || ":memory:";
  const db = require("../db/database");
  const filas = db.prepare(
    `SELECT username, role, active FROM users
      WHERE username IN ('agent.rodriguez','agent.silva','agent.park','agent.osei',
                         'agent.lima','juridico','contabilidad')`).all();
  assert.equal(filas.length, 7, `se sembraron ${filas.length} de las siete`);
  for (const f of filas) {
    assert.equal(f.active, 1,
      `${f.username} ya no está activa: si se decidió desactivarlas, actualice ` +
      `el aviso de GOS-259 en db/database.js, que sigue diciendo que lo están`);
    assert.ok(f.role, `${f.username} quedó sin rol`);
  }
});
