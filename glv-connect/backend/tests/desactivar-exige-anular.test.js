"use strict";
// ─── GOS-443 · DESACTIVAR EXIGE ANULAR POR LOS DOS CAMINOS ──────────────────
//
// LO QUE EL DUEÑO DECIDIÓ, Y QUE EL CÓDIGO NO HONRABA
//
// El dueño pidió una persona de seguridad de accesos «que tenga la facultad de
// agregar y eliminar usuarios, sin quitarle poderes al superusuario». El
// catálogo de funciones lo refleja exactamente:
//
//   ADMIN_USUARIOS        → CREAR, EDITAR, VER      (NO ANULAR)
//   SEGURIDAD_DE_ACCESOS  → CREAR, VER, ANULAR      (NO EDITAR)
//
// Desactivar a alguien le corta el acceso al sistema entero, así que es un acto
// de ANULAR y no de EDITAR. Esa separación es el centro de lo que él pidió.
//
// EL DEFECTO, MEDIDO POR LAS DOS RUTAS CON EL MISMO USUARIO
//
// Había DOS caminos para desactivar:
//
//   PATCH /users/:id/active    exige admin-users.ANULAR (o nivel 75)
//   PATCH /admin/users/:id     exige admin-users.EDITAR, y aceptaba `active`
//                              en el cuerpo junto al nombre y el correo
//
// Con un usuario que tiene CREAR, EDITAR y VER pero NO ANULAR:
//   vía 1 → 403, nombrando el permiso que falta. Correcto.
//   vía 2 → 200, y la persona quedó inactiva.
//
// O sea: la facultad que el dueño mandó separar se saltaba mandando un campo
// más en el cuerpo de una petición de edición. Es la forma de defecto más
// repetida de este proyecto —la regla escrita dos veces y aplicada en una—,
// esta vez sobre un permiso de acceso.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-anular";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const fecha = require("../utils/fechaLocal");
const db = H.db;

let server, base, EDITOR, SEGURIDAD, VICTIMA;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  EDITOR = H.seed("anu_editor", "LOGISTICS");
  SEGURIDAD = H.seed("anu_seguridad", "LOGISTICS");
  VICTIMA = H.seed("anu_victima", "AGENTE");
  for (const u of [EDITOR, SEGURIDAD]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "admin-users");
  }
  conceder(EDITOR, "ADMIN_USUARIOS");
  conceder(SEGURIDAD, "SEGURIDAD_DE_ACCESOS");
});
after(() => server && server.close());

// `valid_from` es NOT NULL SIN valor por omisión, a propósito: el esquema dice
// «para que omitirla falle fuerte y de una». Mi primer intento usó
// `INSERT OR IGNORE`, que se tragó ese fallo —0 filas, sin una palabra— y el
// sondeo midió a un usuario sin permisos creyendo que los tenía. Acá va sin
// `OR IGNORE` para que un fallo de siembra rompa la prueba en vez de esconderse.
function conceder(quien, codigo) {
  const f = db.prepare("SELECT id FROM functions WHERE code = ?").get(codigo);
  assert.ok(f, `la función ${codigo} no está sembrada: la prueba no mide nada`);
  // La fecha sale de `fecha.hoy()` —la LOCAL de la operación— y no de
  // `date('now')`, que es el reloj UTC de SQLite. Lo marcó la detectora de
  // vigencias: con el reloj de SQLite esta prueba cambiaría de resultado al
  // cruzar la medianoche UTC, que en Bogotá son las 7 de la noche. Es el mismo
  // defecto de GOS-267, cometido por mí en la siembra.
  db.prepare(`INSERT INTO user_functions
    (user_id, function_id, granted, valid_from, granted_at)
    VALUES (?,?,1,?,datetime('now'))`).run(quien.id, f.id, fecha.hoy());
}

const acciones = (quien) => db.prepare(`SELECT p.action FROM user_functions uf
  JOIN function_permissions fp ON fp.function_id = uf.function_id
  JOIN permissions p ON p.id = fp.permission_id
  WHERE uf.user_id = ? AND p.module_code = 'admin-users'`).all(quien.id).map(r => r.action);

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const estaActiva = () =>
  db.prepare("SELECT active FROM users WHERE id = ?").get(VICTIMA.id).active;

// El contrapeso de la siembra: si estas dos afirmaciones fallan, las de abajo
// no prueban nada sobre permisos, sólo que un usuario sin nada no puede nada.
test("la separación de funciones es la que el dueño pidió", () => {
  const delEditor = acciones(EDITOR);
  assert.ok(delEditor.includes("EDITAR"), `el editor no tiene EDITAR: ${delEditor}`);
  assert.ok(!delEditor.includes("ANULAR"),
    "el editor TIENE ANULAR: entonces no hay separación que probar");

  const deSeguridad = acciones(SEGURIDAD);
  assert.ok(deSeguridad.includes("ANULAR"),
    `la persona de seguridad no tiene ANULAR: ${deSeguridad}`);
});

test("quien sólo puede EDITAR no desactiva por la ruta de activación", async () => {
  const r = await call("PATCH", `/users/${VICTIMA.id}/active`, EDITOR, { active: false });
  assert.equal(r.status, 403,
    `la ruta de activación dejó pasar a quien no tiene ANULAR: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.equal(estaActiva(), 1, "la persona quedó inactiva pese al rechazo");
});

// LA MITAD QUE ESTABA ABIERTA.
test("quien sólo puede EDITAR tampoco desactiva por la ruta de edición", async () => {
  const r = await call("PATCH", `/admin/users/${VICTIMA.id}`, EDITOR, { active: false });
  assert.notEqual(r.status, 200,
    "la ruta de edición aceptó desactivar a alguien sin el permiso ANULAR: " +
    "la facultad que el dueño mandó separar se salta mandando un campo más");
  assert.equal(estaActiva(), 1,
    "la persona quedó INACTIVA por la ruta de edición, sin que nadie tuviera ANULAR");
});

// ACOTAR NO ES APAGAR, dos veces.
test("la edición de los demás campos sigue funcionando", async () => {
  // El estado se compara contra el de ANTES de la llamada, no contra un 1
  // quemado: con el defecto vivo la prueba anterior deja la cuenta inactiva, y
  // afirmar `active === 1` acá haría que ésta fallara por consecuencia de otra
  // y no por lo suyo. Una prueba que depende del orden en que corren las demás
  // señala el sitio equivocado.
  const antes = estaActiva();
  const r = await call("PATCH", `/admin/users/${VICTIMA.id}`, EDITOR,
    { department: "Operaciones", name: "Nombre Corregido" });
  assert.equal(r.status, 200,
    `el editor dejó de poder editar lo que sí le corresponde: ${JSON.stringify(r.body).slice(0, 200)}`);
  const fila = db.prepare("SELECT department, active FROM users WHERE id = ?").get(VICTIMA.id);
  assert.equal(fila.department, "Operaciones", "el cambio de área no quedó");
  assert.equal(fila.active, antes,
    "editar el área cambió el estado de la cuenta, que es otra facultad");
});

test("quien tiene ANULAR sí desactiva, y por su ruta", async () => {
  const r = await call("PATCH", `/users/${VICTIMA.id}/active`, SEGURIDAD, { active: false });
  assert.equal(r.status, 200,
    `la persona de seguridad no pudo desactivar: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.equal(estaActiva(), 0, "la cuenta siguió activa pese al 200");
});
