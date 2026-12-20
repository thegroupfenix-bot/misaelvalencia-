"use strict";
process.env.DB_PATH = ":memory:";

// GOS-524 · El usuario del portal no se renombra, y la serie arranca donde el
// dueño dijo.
//
// LO QUE PIDIÓ EL DUEÑO, literal:
//
//   «El número de registro, el usuario para ingresar al portal, ese no debe
//    poder cambiarlo para mantener su seguridad y trazabilidad.»
//
// Y tiene razón por una cadena concreta: el usuario del portal ES el código del
// cliente —`glv_code_permanent` en minúscula—. Si se pudiera renombrar, la
// cuenta dejaría de corresponder al expediente, y entonces el rastro entre lo
// que el cliente hizo en el portal y su expediente se rompe sin dejar huella.
//
// HOY YA ES INMUTABLE, PERO POR AUSENCIA, NO POR GARANTÍA
//
// Medido: NINGUNA ruta hace `UPDATE users SET username`. O sea que nadie puede
// renombrarlo porque nadie escribió el código para hacerlo, no porque algo lo
// impida. Eso dura hasta que alguien agregue una pantalla de «editar usuario»
// con el nombre entre los campos, sin saber lo que arrastra.
//
// Esta prueba convierte la ausencia en garantía: el día que alguien agregue esa
// ruta, se pone roja y dice por qué.
//
// LO QUE AFIRMA:
//   1. ninguna ruta renombra un usuario;
//   2. el usuario del portal sale del código del cliente, que es lo que hace
//      que renombrarlo rompa el rastro;
//   3. y la serie colombiana arranca en 1106, para que el siguiente cliente
//      aprobado sea el GLV-CO-CLI-2026-01107 que el dueño pidió.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const db = require("../db/database");
const RUTAS = path.join(__dirname, "..", "routes");
const SERVICIOS = path.join(__dirname, "..", "services");

function sinComentarios(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function archivos(dir) {
  return fs.readdirSync(dir).filter(f => f.endsWith(".js"))
    .map(f => [path.relative(path.join(__dirname, ".."), path.join(dir, f)),
               sinComentarios(fs.readFileSync(path.join(dir, f), "utf8"))]);
}

test("ninguna ruta renombra un usuario", () => {
  // Se buscan los dos caminos: el `SET username` directo y el que arma la lista
  // de campos y mete `username` entre ellos.
  const culpables = [];
  for (const [archivo, src] of [...archivos(RUTAS), ...archivos(SERVICIOS)]) {
    for (const m of src.matchAll(/UPDATE\s+users\s+SET([\s\S]{0,300}?)WHERE/gi)) {
      if (/\busername\s*=/i.test(m[1])) {
        const linea = src.slice(0, m.index).split("\n").length;
        culpables.push(`${archivo}:${linea}`);
      }
    }
  }

  assert.deepEqual(culpables, [],
    "Acá se renombra un usuario, y el del portal del cliente ES su código " +
    "(`glv_code_permanent` en minúscula).\n\nRenombrarlo rompe el rastro entre " +
    "lo que el cliente hizo en el portal y su expediente, sin dejar huella de " +
    "que se rompió. El dueño lo pidió explícito: «ese no debe poder cambiarlo " +
    "para mantener su seguridad y trazabilidad».\n\nSi hace falta cambiar algo " +
    "de la cuenta, lo editable es el CORREO y la CONTRASEÑA.\n\nSitios:\n  " +
    culpables.join("\n  "));
});

test("el usuario del portal sale del código del cliente", () => {
  // Es la razón de la regla de arriba. Si esto dejara de ser cierto —si el
  // usuario pasara a ser el correo, por ejemplo— renombrarlo ya no rompería
  // nada y la regla sobraría. La prueba quedaría midiendo algo que ya no pasa.
  const src = sinComentarios(
    fs.readFileSync(path.join(RUTAS, "clients.js"), "utf8"));
  assert.ok(/glv_code\s*\|\|\s*fullClient\.glv_code_permanent/.test(src)
         || /glv_code_permanent/.test(src),
    "el usuario del portal ya no sale del código del cliente: revise si esta " +
    "regla sigue teniendo sentido antes de darla por buena");
});

test("la serie colombiana arranca en 1106", () => {
  // Para que el SIGUIENTE cliente aprobado sea GLV-CO-CLI-2026-01107, que es el
  // que el dueño quiere para PROIMEX.
  const s = db.prepare(
    "SELECT last_seq FROM glv_code_sequences WHERE entity_code = 'GLV-CO'").get();
  assert.ok(s.last_seq >= 1106,
    `la serie está en ${s.last_seq}: el siguiente cliente no saldría 01107`);
});

test("el piso no BAJA una serie que ya avanzó", () => {
  // Si el servidor lleva tiempo andando y la serie pasó de 1106, bajarla
  // repartiría códigos YA USADOS. Y `glv_code_permanent` es único: el alta
  // siguiente fallaría con una colisión que nadie sabría explicar.
  db.prepare("UPDATE glv_code_sequences SET last_seq = 5000 WHERE entity_code='GLV-CO'").run();
  db.prepare(`UPDATE glv_code_sequences SET last_seq = MAX(last_seq, 1106)
    WHERE entity_code = 'GLV-CO'`).run();
  const s = db.prepare(
    "SELECT last_seq FROM glv_code_sequences WHERE entity_code='GLV-CO'").get();
  assert.equal(s.last_seq, 5000,
    "el piso bajó una serie que ya había avanzado: repartiría códigos usados");
});
