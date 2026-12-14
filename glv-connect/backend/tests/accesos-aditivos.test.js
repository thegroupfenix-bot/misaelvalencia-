"use strict";
// El modelo de accesos, tal como lo describió el propietario.
//
//   "Asignamos un funcionario. Le asignamos un rol de acuerdo al área a la
//    que estará vinculado, y ése le asigna los módulos iniciales del área.
//    Pero también deseo que un super usuario pueda asignarle a un
//    funcionario funciones adicionales."
//
// Es ADITIVO, y antes era lo contrario: conceder una función adicional hacía
// que la persona PERDIERA los módulos de su rol y se quedara solo con la
// función nueva. Un veterinario con cuatro módulos pasaba a tener uno.
// Conceder quitaba.
//
// Las tres capas: BASE por rol y cargo, EXTRAS que se suman, REVOCACIONES
// que se restan al final.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-aditivo";

const db = require("../db/database");
const pa = require("../services/permissionAccess");
const fecha = require("../utils/fechaLocal");

const ORG = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;

function mk(username, role, positionId = null) {
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id,position_id)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(username, role, username, `${username}@t.local`, ORG, positionId);
  return db.prepare("SELECT id,username,role,position_id FROM users WHERE username=?").get(username);
}

const fnId = (code) => db.prepare("SELECT id FROM functions WHERE code=?").get(code).id;

function conceder(userId, code, granted = 1) {
  // GOS-45 · `valid_from` se escribe acá, como lo hace la ruta real. Antes se
  // omitía y gobernaba el `DEFAULT (datetime('now'))` de la tabla, que es UTC:
  // por eso este archivo se ponía rojo todos los días a las 19:00 de Bogotá.
  db.prepare(`INSERT INTO user_functions (user_id, function_id, granted, valid_from)
    VALUES (?,?,?,?)
    ON CONFLICT(user_id, function_id) DO UPDATE SET granted = excluded.granted`)
    .run(userId, fnId(code), granted, fecha.hoy());
}

// ─── 1. BASE: el rol da los módulos iniciales del área ──────────────────────

test("un funcionario recién creado ve los módulos de su área, sin configurar nada", () => {
  const vet = mk("ad_vet", "VETERINARIO");
  const mods = require("../services/moduleAccess").resolveUserModules(vet).map(m => m.code);
  assert.ok(mods.length > 0, "un rol tiene que dar un punto de partida");
  assert.ok(pa.userCan(vet, "livestock", "VER"),
    "el veterinario debe ver animales vivos el día que entra");
});

test("roles de áreas distintas ven cosas distintas", () => {
  const vet = db.prepare("SELECT id,username,role,position_id FROM users WHERE username='ad_vet'").get();
  const cont = mk("ad_cont", "ACCOUNTING");

  const deVet  = new Set(require("../services/moduleAccess").resolveUserModules(vet).map(m => m.code));
  const deCont = new Set(require("../services/moduleAccess").resolveUserModules(cont).map(m => m.code));
  assert.notDeepEqual([...deVet].sort(), [...deCont].sort(),
    "dos áreas distintas no pueden recibir exactamente lo mismo");
});

// ─── 2. EXTRAS: el super usuario suma, no reemplaza ─────────────────────────

test("conceder una función adicional NO le quita lo que ya tenía", () => {
  // Es el defecto que invertía el modelo entero.
  const u = mk("ad_suma", "LOGISTICS");
  const antes = [...pa.resolveUserPermissions(u)].sort();
  assert.ok(antes.length > 0);

  conceder(u.id, "CARNE_CATALOGO");
  const despues = new Set(pa.resolveUserPermissions(u));

  for (const p of antes) {
    assert.ok(despues.has(p), `conceder le quitó ${p}, y debía sumarle`);
  }
});

test("y sí le suma lo que la función concede", () => {
  const u = db.prepare("SELECT id,username,role,position_id FROM users WHERE username='ad_suma'").get();
  assert.ok(pa.userCan(u, "meat-export", "VER"),
    "CARNE_CATALOGO concede meat-export.VER");
});

test("varias funciones se acumulan", () => {
  const u = mk("ad_varias", "AGENTE");
  conceder(u.id, "CARNE_CATALOGO");
  conceder(u.id, "OPERACION_CIERRE");
  assert.ok(pa.userCan(u, "meat-export", "VER"));
  assert.ok(pa.userCan(u, "operations-spine", "APROBAR"));
});

// ─── El caso que el auditor marcó como defecto ──────────────────────────────

test("un veterinario puede certificar si el super usuario le da la función", () => {
  // El umbral de APROBAR es el nivel 70 para todos los módulos por igual.
  // VETERINARIO es nivel 50, así que por su rol NO aprueba nada, aunque
  // certificar ganado sea precisamente su oficio.
  //
  // Con el modelo aditivo eso se resuelve sin tocar el umbral: el super
  // usuario le concede la función que incluye livestock.APROBAR, y la función
  // se SUMA a lo que su rol ya le daba.
  const vet = mk("ad_vet2", "VETERINARIO");
  assert.equal(pa.userCan(vet, "livestock", "APROBAR"), false,
    "por nivel de rol no aprueba: nivel 50 contra umbral 70");

  const conApro = db.prepare(`SELECT f.code FROM functions f
    JOIN function_permissions fp ON fp.function_id = f.id
    JOIN permissions p ON p.id = fp.permission_id
    WHERE p.module_code = 'livestock' AND p.action = 'APROBAR' LIMIT 1`).get();
  assert.ok(conApro, "debe existir una función que conceda livestock.APROBAR");

  conceder(vet.id, conApro.code);
  assert.equal(pa.userCan(vet, "livestock", "APROBAR"), true,
    "con la función concedida, el veterinario certifica");

  // Y conserva lo suyo.
  assert.ok(pa.userCan(vet, "livestock", "VER"));
});

// ─── 3. REVOCACIONES: la forma de quitar ────────────────────────────────────

test("una revocación quita incluso lo que el rol concedía", () => {
  // Si la revocación solo restara contra los extras, no habría manera de
  // retirarle a alguien un permiso que su rol sí le da.
  const u = mk("ad_quita", "DIRECTOR");

  const fnConVer = db.prepare(`SELECT f.code FROM functions f
    JOIN function_permissions fp ON fp.function_id = f.id
    JOIN permissions p ON p.id = fp.permission_id
    WHERE p.module_code = 'meat-export' AND p.action = 'VER' LIMIT 1`).get();

  assert.equal(pa.userCan(u, "meat-export", "VER"), true, "el rol se lo daba");
  conceder(u.id, fnConVer.code, 0);
  assert.equal(pa.userCan(u, "meat-export", "VER"), false,
    "la revocación debe poder quitar lo que el rol concedía");
});

test("lo que otra función concedida siga otorgando no se quita", () => {
  const u = mk("ad_conflicto", "AGENTE");
  conceder(u.id, "CARNE_CATALOGO");      // concede meat-export.VER
  conceder(u.id, "CARNE_LIBERACION");    // también concede meat-export.VER
  conceder(u.id, "CARNE_CATALOGO", 0);   // y se revoca la primera

  assert.equal(pa.userCan(u, "meat-export", "VER"), true,
    "CARNE_LIBERACION sigue concediendo VER, así que no debe perderse");
  assert.equal(pa.userCan(u, "meat-export", "CREAR"), false,
    "lo que solo daba la función revocada sí se pierde");
});

// ─── Lo que ya no puede volver a pasar ──────────────────────────────────────

test("configurar a un usuario no toca a ningún otro", () => {
  const cfo = mk("ad_cfo", "CFO");
  const antes = [...pa.resolveUserPermissions(cfo)].sort();

  conceder(mk("ad_tercero", "AGENTE").id, "CARNE_CATALOGO");

  assert.deepEqual([...pa.resolveUserPermissions(cfo)].sort(), antes,
    "configurar a otro no puede cambiar nada de los demás");
});

test("una función vencida deja de sumar pero no quita la base", () => {
  // El riesgo era el contrario: en una versión intermedia, al vencer la
  // función el usuario volvía a su nivel de rol, que podía ser MÁS de lo que
  // la función le daba. Con la base siempre presente no hay escalada posible
  // por el paso del tiempo: vencer solo deja de sumar.
  const u = mk("ad_vence", "AGENTE");
  const base = [...pa.resolveUserPermissions(u)].sort();

  db.prepare(`INSERT INTO user_functions
    (user_id, function_id, granted, valid_from, valid_until)
    VALUES (?,?,1,'2019-01-01','2020-01-01')`).run(u.id, fnId("OPERACION_CIERRE"));

  assert.deepEqual([...pa.resolveUserPermissions(u)].sort(), base,
    "una función vencida no suma");
  assert.equal(pa.userCan(u, "operations-spine", "APROBAR"), false);
});

test("el super usuario lo tiene todo, por definición del rol", () => {
  const su = mk("ad_super", "SUPER_ADMIN");
  const total = db.prepare("SELECT COUNT(*) n FROM permissions").get().n;
  assert.equal(pa.resolveUserPermissions(su).size, total);
});

test("sin usuario no hay permisos", () => {
  for (const u of [null, undefined, {}, { id: null }]) {
    assert.equal(pa.resolveUserPermissions(u).size, 0);
  }
});
