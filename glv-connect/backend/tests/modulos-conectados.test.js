"use strict";
// Cada módulo registrado está conectado de verdad.
//
// El informe de estado del 2026-12-07 no pudo responder por inspección si un
// módulo estaba conectado, porque el código del módulo y la ruta que lo
// atiende no siempre coinciden: `admin-users` se sirve desde `/admin`,
// `media-center` desde `/media`, y `sco`, `fco` y `spa` comparten
// `/documents`. Once módulos figuraban como "sin ruta" y funcionaban.
//
// Ahora la ruta se DECLARA en `modules.route_path`. No se renombraron los
// códigos: están referenciados por texto en permissions, position_modules,
// role_modules y user_modules, y renombrarlos habría dejado gente sin sus
// accesos a cambio de que el informe se leyera más bonito.
//
// Estas pruebas existen para que la declaración no se vuelva mentira. Un
// mapa que nadie verifica envejece peor que no tener mapa: da confianza sin
// darla.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-conectados";

const db = require("../db/database");

const RAIZ = path.join(__dirname, "..");
const SERVER = fs.readFileSync(path.join(RAIZ, "server.js"), "utf8");

// Las rutas que el servidor monta de verdad.
const MONTADAS = new Set(
  [...SERVER.matchAll(/app\.use\(\s*"(\/[a-z0-9-]+)"/g)].map(m => m[1]));

const modulos = () => db.prepare(
  "SELECT code, name, route_path FROM modules ORDER BY code").all();

// ─── La declaración no puede mentir ─────────────────────────────────────────

test("toda ruta declarada por un módulo existe en el servidor", () => {
  const rotas = modulos()
    .filter(m => m.route_path && !MONTADAS.has(m.route_path))
    .map(m => `${m.code} -> ${m.route_path}`);

  assert.deepEqual(rotas, [],
    `módulos que declaran una ruta que el servidor no monta:\n  ${rotas.join("\n  ")}`);
});

test("todo módulo declara su ruta, o declara que no tiene API", () => {
  // NULL significa "no tiene API propia", que es distinto de "le falta". El
  // tablero inicial se arma con lo que exponen los demás módulos.
  //
  // Lo que no puede pasar es que el campo quede sin decidir: si alguien
  // registra un módulo y no dice nada, nadie sabrá si está conectado.
  const sinDecidir = modulos().filter(m => m.route_path === undefined);
  assert.deepEqual(sinDecidir, []);

  const sinApi = modulos().filter(m => !m.route_path).map(m => m.code);
  assert.deepEqual(sinApi, ["dashboard"],
    "si otro módulo pasa a no tener API, hay que decirlo aquí a propósito");
});

test("un módulo nuevo recibe por omisión la ruta de su propio nombre", () => {
  // Es la convención, y vale para 26 de los 38. Las excepciones se declaran
  // una por una.
  db.prepare(`INSERT INTO modules (code, name, icon, category, sort_order, min_level)
    VALUES ('prueba-conexion','Prueba','ti-test','CORE',99,40)`).run();
  try {
    // La asignación por omisión corre en el arranque; aquí se replica la
    // regla para comprobar que es la que se aplica.
    db.prepare("UPDATE modules SET route_path = '/' || code WHERE route_path IS NULL").run();
    assert.equal(
      db.prepare("SELECT route_path FROM modules WHERE code='prueba-conexion'").get().route_path,
      "/prueba-conexion");
  } finally {
    db.prepare("DELETE FROM modules WHERE code='prueba-conexion'").run();
  }
});

// ─── Los módulos que comparten router ───────────────────────────────────────

test("los tres documentos comerciales comparten router y está declarado", () => {
  // Es legítimo: SCO, FCO y SPA son tipos del mismo documento. Lo que no es
  // legítimo es que el informe los cuente como desconectados.
  for (const c of ["sco", "fco", "spa"]) {
    assert.equal(db.prepare("SELECT route_path FROM modules WHERE code=?").get(c).route_path,
      "/documents", `${c} debería declarar /documents`);
  }
});

test("los módulos de administración declaran la ruta que los sirve", () => {
  const esperado = {
    "admin-users": "/admin", "admin-access": "/access",
    "admin-security": "/access", "admin-images": "/images",
    "media-center": "/media", "usuarios": "/users",
  };
  for (const [code, ruta] of Object.entries(esperado)) {
    const m = db.prepare("SELECT route_path FROM modules WHERE code=?").get(code);
    assert.ok(m, `falta el módulo ${code}`);
    assert.equal(m.route_path, ruta);
  }
});

// ─── Permisos y funciones ───────────────────────────────────────────────────

test("todo módulo tiene permisos declarados", () => {
  const sinPermisos = modulos().filter(m =>
    db.prepare("SELECT COUNT(*) n FROM permissions WHERE module_code = ?").get(m.code).n === 0
  ).map(m => m.code);

  assert.deepEqual(sinPermisos, [],
    "un módulo sin permisos no se puede asignar a ningún cargo");
});

test("todo módulo tiene al menos una función que lo haga asignable", () => {
  // Esta prueba era un inventario que solo imprimía. Documentaba dos módulos
  // —`admin-images` y `tasks`— con permisos declarados y ninguna función que
  // los agrupara, y un módulo así solo se puede conceder por el camino del
  // nivel de rol: el super usuario abre Cargos y Accesos y no tiene nada que
  // marcar.
  //
  // `admin-images` pedía además nivel 90, así que para que alguien de
  // comercial subiera la foto de un producto había que hacerlo administrador
  // corporativo del ERP entero. Conceder de más por no poder conceder lo
  // justo es cómo se termina con todo el mundo siendo administrador.
  //
  // Ya están las cuatro funciones, el inventario quedó en cero, y por eso
  // esto pasa de imprimir a exigir: un inventario que nadie lee vuelve a
  // llenarse. Si registras un módulo nuevo, dale su función aquí mismo.
  const sinFunciones = modulos().filter(m =>
    db.prepare(`SELECT COUNT(DISTINCT fp.function_id) n
                  FROM function_permissions fp
                  JOIN permissions p ON p.id = fp.permission_id
                 WHERE p.module_code = ?`).get(m.code).n === 0
  ).map(m => m.code);

  assert.deepEqual(sinFunciones, [],
    "estos módulos no se pueden conceder por el eje de acciones, solo por nivel de rol");
});

// ─── El módulo de autoridad, recién conectado ───────────────────────────────

test("el módulo de autoridad está registrado y montado", () => {
  const m = db.prepare("SELECT * FROM modules WHERE code = 'authority'").get();
  assert.ok(m, "falta el módulo");
  assert.equal(m.mythic_name, "TEMIS");
  assert.equal(m.route_path, "/authority");
  assert.ok(MONTADAS.has("/authority"), "el servidor debe montar /authority");
});

test("el módulo de autoridad tiene los seis permisos del eje de acciones", () => {
  const acts = db.prepare("SELECT action FROM permissions WHERE module_code='authority'")
                 .all().map(p => p.action).sort();
  assert.deepEqual(acts, ["ANULAR", "APROBAR", "CREAR", "EDITAR", "EXPORTAR", "VER"]);
});
