"use strict";
// GOS-222 · P1 · La baja de las tablas duplicadas, y la guarda que la frena.
//
// El dueño autorizó borrar cinco tablas en desuso. Lo que esta prueba defiende
// NO es el borrado —eso se ve con mirar el esquema— sino **la guarda**: una
// tabla con filas NO se da de baja, aunque esté en la lista.
//
// POR QUÉ IMPORTA: medí cero filas en la base de esta sesión, que es efímera y
// no es el servidor del grupo. Si allá alguna tiene filas, un DROP las borra
// sin preguntar y no hay vuelta atrás. El dueño autorizó dar de baja tablas en
// desuso, no borrar datos; son dos permisos distintos y el código tiene que
// distinguirlos.
//
// Una guarda sin prueba es una intención: por eso la función vive aparte y
// recibe la base y la lista.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const { DUPLICADAS, darDeBajaDuplicadas } = require("../db/bajaDeTablas");

const silencio = { log: () => {}, error: () => {} };

function existe(t) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
}

test("las cinco duplicadas ya no están en el esquema", () => {
  for (const t of DUPLICADAS) {
    assert.equal(existe(t), false,
      `'${t}' sigue en el esquema: el reemplazo ya está en producción y dos ` +
      `nociones de lo mismo es lo que confunde a quien llegue después`);
  }
});

test("una tabla de la lista QUE TIENE FILAS no se da de baja", () => {
  // Se rehace una de ellas con una fila adentro y se vuelve a correr la baja.
  db.exec("DROP TABLE IF EXISTS user_roles");
  db.exec(`CREATE TABLE user_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, role TEXT)`);
  db.prepare("INSERT INTO user_roles (user_id, role) VALUES (1,'ALGO')").run();

  const r = darDeBajaDuplicadas(db, ["user_roles"], silencio);

  assert.equal(existe("user_roles"), true,
    "se borró una tabla CON FILAS: eso es borrar datos, y lo autorizado fue " +
    "dar de baja tablas en desuso");
  assert.deepEqual(r.bajadas, []);
  assert.deepEqual(r.conservadas, [{ tabla: "user_roles", filas: 1 }],
    "la tabla conservada tiene que quedar NOMBRADA en el resultado: una baja " +
    "que no se hizo y no se reporta es una baja que nadie revisa");

  // Y vacía otra vez, sí se va: la guarda acota, no apaga.
  db.prepare("DELETE FROM user_roles").run();
  const r2 = darDeBajaDuplicadas(db, ["user_roles"], silencio);
  assert.equal(existe("user_roles"), false);
  assert.deepEqual(r2.bajadas, ["user_roles"]);
});

test("una tabla que ya no existe no es un error", () => {
  const r = darDeBajaDuplicadas(db, ["tabla_que_nunca_existio"], silencio);
  assert.deepEqual(r.ausentes, ["tabla_que_nunca_existio"]);
  assert.deepEqual(r.fallidas, [],
    "el arranque no puede caerse porque una tabla ya se haya dado de baja: " +
    "esto corre en cada arranque, no una sola vez");
});

test("la hija va antes de la madre en la lista", () => {
  // `workflow_steps` referencia `workflow_templates`. Al revés, la clave
  // foránea impide la baja de la madre y la lista dejaría basura a medias.
  assert.ok(DUPLICADAS.indexOf("workflow_steps") < DUPLICADAS.indexOf("workflow_templates"),
    "si la madre va primero, su baja falla por la clave foránea de la hija");
});
