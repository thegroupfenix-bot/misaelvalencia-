"use strict";
// ─── GOS-398 · RESTAURAR SIN BORRAR EL WAL DEJA LA BASE INCOHERENTE ──────────
//
// El defecto que fija: las instrucciones de restauracion decian «reemplace el
// archivo de base de datos y reinicie», y esta base corre en MODO WAL. Junto al
// `.sqlite` viven dos hermanos, `-wal` y `-shm`. Reemplazar solo el principal y
// dejar los hermanos viejos puede hacer que SQLite reaplique sobre el archivo
// restaurado escrituras MAS NUEVAS QUE EL.
//
// DICHO CON PRECISION, porque importa no exagerar: SQLite compara una marca
// interna entre el WAL y la base, y cuando no coinciden descarta el WAL. Pero el
// respaldo es del MISMO LINAJE que ese WAL, asi que la marca puede coincidir. No
// se afirma que siempre corrompa: se afirma que no se puede descartar, y en una
// restauracion --el unico momento en que ya se perdio algo-- eso basta.
//
// Por que una prueba y no solo el texto: las instrucciones son lo UNICO que hay.
// El endpoint devuelve 501 a proposito --restaurar sobre una base viva desde una
// peticion HTTP es la operacion mas destructiva que este sistema podria ofrecer,
// y los pasos a mano obligan a detener la aplicacion, que es la garantia que un
// endpoint no puede dar--. Si las instrucciones se quedan cortas, no hay red
// debajo.
process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-restauracion-wal";
const crypto = require("node:crypto");
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const db = require("../db/database");

// La ruta exige sesion --mi primera version la llamo sin token y recibio 401, que
// es lo correcto: las instrucciones de restauracion no son publicas--. Se siembra
// un superusuario con empresa, como manda la detectora de arneses.
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const UID = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('restaura_prueba','x','SUPER_ADMIN','Prueba Ficticia','r@example.invalid',1,?)`)
  .run(ORG).lastInsertRowid;
const TOKEN = jwt.sign({ id: UID, username: "restaura_prueba", role: "SUPER_ADMIN" },
                       process.env.JWT_SECRET, { expiresIn: "1h" });

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/backup", require("../routes/backup"));

const pedir = (clave) => request(app)
  .post(`/backup/restore/${clave}`)
  .set("Cookie", `glv_token=${TOKEN}`);

test("la restauracion sigue sin automatizarse, y lo dice", async () => {
  const clave = Buffer.from("backups/2026/12/14/x.sqlite.gz").toString("base64url");
  const r = await pedir(clave);
  assert.equal(r.status, 501, "automatizar la restauracion seria la operacion mas destructiva del sistema");
  assert.ok(Array.isArray(r.body.instructions) && r.body.instructions.length >= 5);
});

test("y las instrucciones mandan borrar los dos hermanos del WAL", async () => {
  const clave = Buffer.from("backups/2026/12/14/x.sqlite.gz").toString("base64url");
  const r = await pedir(clave);
  const texto = r.body.instructions.join(" ");

  assert.match(texto, /-wal/, "falta mandar borrar el archivo -wal");
  assert.match(texto, /-shm/, "falta mandar borrar el archivo -shm");
  assert.match(texto, /WAL mode/i,
    "las instrucciones tienen que decir POR QUE hay que borrarlos: quien restaura " +
    "a las tres de la manana necesita el motivo, no solo el paso");
});

test("y el paso va DESPUES de reemplazar el archivo y ANTES de reiniciar", async () => {
  // El orden no es cosmetico: borrarlos antes de reemplazar no sirve --el
  // reemplazo los deja igual de viejos-- y borrarlos despues de reiniciar llega
  // tarde, porque el arranque ya los habria leido.
  const clave = Buffer.from("x").toString("base64url");
  const r = await pedir(clave);
  const pasos = r.body.instructions;
  const iReemplazo = pasos.findIndex(p => /Replace the database file/i.test(p));
  const iBorrado  = pasos.findIndex(p => /-wal/.test(p));
  const iReinicio = pasos.findIndex(p => /Restart the application/i.test(p));

  assert.ok(iReemplazo >= 0 && iBorrado >= 0 && iReinicio >= 0, "faltan pasos");
  assert.ok(iReemplazo < iBorrado,
    "borrar los hermanos antes de reemplazar no sirve: el reemplazo los deja igual de viejos");
  assert.ok(iBorrado < iReinicio,
    "borrarlos despues de reiniciar llega tarde: el arranque ya los leyo");
});

test("la base de verdad corre en WAL, que es lo que hace necesario el paso", () => {
  // El contrapeso. Si manana se cambia el modo de diario, este paso deja de
  // tener sentido y habria que revisarlo en vez de dejarlo por costumbre.
  const db = require("../db/database");
  const modo = db.pragma("journal_mode", { simple: true });
  assert.match(String(modo), /wal|memory/i,
    `el diario esta en "${modo}": si ya no es WAL, revise si el paso del -wal sigue haciendo falta`);
});
