"use strict";
// GOS-504 · CADA ÁREA VE LO SUYO
//
// DE DÓNDE SALE, Y SON PALABRAS DEL DUEÑO
//
//   «Cada funcionario ve lo suyo nada más, cada área solo ve lo que se le
//    asigna y corresponde a su área.»
//
// LO QUE HABÍA, MEDIDO ANTES DE AGREGAR NADA
//
// El resolutor ya tenía cuatro caminos --anulación por usuario, módulos del
// cargo, módulos del rol, y el nivel del rol como respaldo-- y
// `positions.area` YA agrupaba los veintitrés cargos en nueve áreas. No hacía
// falta una entidad nueva, y por eso no la hay: una tabla paralela de
// «departamentos» cuando `positions.area` ya agrupa sería crear dos verdades
// sobre lo mismo.
//
// Lo que faltaba es que el área pudiera LLEVAR módulos.
//
// POR QUÉ LOS DOCE USUARIOS VEÍAN TODO: no por falta de mecanismo, por falta
// de datos. El resolutor cae al nivel del rol cuando el usuario no tiene
// NINGUNA configuración explícita, y nadie la tenía.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-areas";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const { resolveUserModules } = require("../services/moduleAccess");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());

// Un cargo de logística y uno de contabilidad, cada uno en su área.
function cargo(code, area, rol = "LOGISTICS") {
  const y = db.prepare("SELECT id FROM positions WHERE code = ?").get(code);
  if (y) return y.id;
  return db.prepare(`INSERT INTO positions (code,name,default_role,area,scope_mode)
    VALUES (?,?,?,?, 'ADITIVO')`).run(code, code, rol, area).lastInsertRowid;
}

function modulos(user) {
  return resolveUserModules(user).map((m) => m.code).sort();
}

describe("Cada área ve lo suyo", () => {

// ─── 1 · LO PRIMERO ES NO HABER ROTO NADA ──────────────────────────────────

test("con las áreas recién creadas y VACÍAS, nadie pierde ni gana un módulo", () => {
  // Ésta es la prueba que más importa de todas, y va primera a propósito.
  // Agregar un quinto camino al resolutor es justo el cambio que puede dejar
  // a alguien sin entrar, y «el sistema no deja entrar a nadie» es una
  // pantalla en blanco por configuración.
  //
  // Las nueve áreas entran al catálogo sin asignaciones, así que el conjunto
  // sale vacío, no cuenta como configuración explícita, y todo resuelve
  // igual que antes.
  const u = H.seed("area_intacto", "LOGISTICS");
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?")
    .run(cargo("COORD_LOG_P1", "OPERACIONES"), u.id);

  const antes = modulos({ ...u, position_id: null });
  const con = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(u.id));
  assert.deepEqual(con, antes,
    "un área sin módulos no puede cambiarle los accesos a nadie");
  assert.ok(con.length > 0, "y el usuario sigue viendo algo: no quedó encerrado");
});

test("las nueve áreas que los cargos ya declaraban están en el catálogo", () => {
  const enCargos = db.prepare(
    "SELECT DISTINCT area FROM positions WHERE area IS NOT NULL AND area <> ''")
    .all().map((r) => r.area).sort();
  const enCatalogo = db.prepare("SELECT code FROM areas").all()
    .map((r) => r.code).sort();
  for (const a of enCargos) {
    assert.ok(enCatalogo.includes(a),
      `el área ${a} la declaran los cargos y no está en el catálogo, así que ` +
      `no se le pueden asignar módulos y su gente cae al respaldo por nivel`);
  }
  assert.ok(enCatalogo.length >= 9);
});

// ─── 2 · EL ÁREA SUMA ──────────────────────────────────────────────────────

test("un módulo asignado al área lo ve quien tiene un cargo de esa área", () => {
  const u = H.seed("area_suma", "LOGISTICS");
  const pos = cargo("COORD_LOG_P2", "OPERACIONES");
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(pos, u.id);

  const antes = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(u.id));
  const nuevo = db.prepare(
    "SELECT code FROM modules WHERE code NOT IN (SELECT value FROM json_each(?))")
    .get(JSON.stringify(antes))?.code;
  assert.ok(nuevo, "hace falta un módulo que el usuario todavía no vea");

  db.prepare("INSERT INTO area_modules (area_code, module_code) VALUES ('OPERACIONES', ?)")
    .run(nuevo);
  const despues = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(u.id));
  assert.ok(despues.includes(nuevo), "el módulo del área tiene que verse");

  db.prepare("DELETE FROM area_modules WHERE area_code='OPERACIONES'").run();
});

test("y NO lo ve quien tiene un cargo de otra área", () => {
  // El contrapeso. Sin esto, una implementación que le diera el módulo a
  // todo el mundo pasaría la prueba de arriba sin problema.
  const log = H.seed("area_log", "LOGISTICS");
  const fin = H.seed("area_fin", "LOGISTICS");
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?")
    .run(cargo("COORD_LOG_P3", "OPERACIONES"), log.id);
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?")
    .run(cargo("AUX_FIN_P3", "FINANZAS"), fin.id);

  const antesFin = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(fin.id));
  const candidato = db.prepare(
    "SELECT code FROM modules WHERE code NOT IN (SELECT value FROM json_each(?))")
    .get(JSON.stringify(antesFin))?.code;
  assert.ok(candidato);

  db.prepare("INSERT INTO area_modules (area_code, module_code) VALUES ('OPERACIONES', ?)")
    .run(candidato);

  const deFinanzas = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(fin.id));
  assert.ok(!deFinanzas.includes(candidato),
    "un módulo de OPERACIONES no puede aparecerle a alguien de FINANZAS");

  db.prepare("DELETE FROM area_modules WHERE area_code='OPERACIONES'").run();
});

// ─── 3 · EL ÁREA ACOTADA, QUE ES LO QUE PIDIÓ EL DUEÑO ─────────────────────

test("un área ACOTADA ve SOLO lo suyo: los módulos del rol no se suman encima", () => {
  // «Solo ve lo que se le asigna» no se logra sumando. Sin el modo acotado,
  // los módulos del rol se agregarían y el área no acotaría nada: sería una
  // función que parece hacer algo y no lo hace.
  const u = H.seed("area_acotada", "LOGISTICS");
  const pos = cargo("OPERARIO_P4", "SEGURIDAD");
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(pos, u.id);

  const uno = db.prepare("SELECT code FROM modules WHERE min_level > 0 LIMIT 1").get().code;
  db.prepare("INSERT INTO area_modules (area_code, module_code) VALUES ('SEGURIDAD', ?)")
    .run(uno);
  db.prepare("UPDATE areas SET scope_mode='ACOTADO' WHERE code='SEGURIDAD'").run();

  const ve = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(u.id));
  assert.ok(ve.includes(uno), "tiene que ver el suyo");

  // Los de nivel cero son la base de la aplicación --perfil, avisos-- y
  // siguen visibles a propósito: quitarlos dejaría a la persona sin poder ni
  // cambiar su contraseña.
  const base = db.prepare("SELECT code FROM modules WHERE min_level = 0").all()
    .map((r) => r.code);
  for (const c of ve) {
    assert.ok(c === uno || base.includes(c),
      `un área acotada no debería mostrar ${c}, que no es suyo ni es de base`);
  }

  db.prepare("DELETE FROM area_modules WHERE area_code='SEGURIDAD'").run();
  db.prepare("UPDATE areas SET scope_mode='ADITIVO' WHERE code='SEGURIDAD'").run();
});

test("un área marcada ACOTADA pero SIN módulos no deja a su gente sin nada", () => {
  // El bloqueo sin salida. Si acotar con la tabla vacía dejara el conjunto en
  // cero, marcar un área antes de configurarla encerraría a todo el
  // departamento, y la pantalla quedaría en blanco por configuración.
  const u = H.seed("area_vacia", "LOGISTICS");
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?")
    .run(cargo("ANALISTA_P5", "RECURSOS_HUMANOS"), u.id);
  db.prepare("UPDATE areas SET scope_mode='ACOTADO' WHERE code='RECURSOS_HUMANOS'").run();

  const ve = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(u.id));
  assert.ok(ve.length > 0,
    "marcar un área como acotada ANTES de asignarle módulos no puede dejar " +
    "a su gente sin ver nada");

  db.prepare("UPDATE areas SET scope_mode='ADITIVO' WHERE code='RECURSOS_HUMANOS'").run();
});

// ─── 4 · EL SUPERUSUARIO ───────────────────────────────────────────────────

test("el superusuario sigue viéndolo todo", () => {
  // No es un olvido: es quien configura las áreas. Si el área lo acotara,
  // podría encerrarse a sí mismo fuera de la pantalla de configuración y no
  // habría forma de volver atrás desde dentro del sistema.
  const su = H.seed("area_super", "SUPER_ADMIN");
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?")
    .run(cargo("JEFE_SEG_P6", "SEGURIDAD"), su.id);
  db.prepare("INSERT OR IGNORE INTO area_modules (area_code, module_code) VALUES ('SEGURIDAD','agro')").run();
  db.prepare("UPDATE areas SET scope_mode='ACOTADO' WHERE code='SEGURIDAD'").run();

  const total = db.prepare("SELECT COUNT(*) n FROM modules WHERE active = 1").get().n;
  const ve = modulos(db.prepare("SELECT * FROM users WHERE id=?").get(su.id));
  assert.equal(ve.length, total, "el superusuario no se puede encerrar a sí mismo");

  db.prepare("DELETE FROM area_modules WHERE area_code='SEGURIDAD'").run();
  db.prepare("UPDATE areas SET scope_mode='ADITIVO' WHERE code='SEGURIDAD'").run();
});


// ─── 5 · POR HTTP, QUE ES COMO SE VA A CONFIGURAR ──────────────────────────

test("el ciclo de configuracion funciona por HTTP", async () => {
  const SU = H.seed("area_http", "SUPER_ADMIN");
  const A = { token: SU.token };

  const lista = await call("GET", "/access/areas", A);
  assert.equal(lista.status, 200, JSON.stringify(lista.body).slice(0, 200));
  assert.ok(lista.body.areas.length >= 9);
  // Cada area dice cuantos cargos y cuantas personas tiene. Sin eso, quien
  // configure no sabe a cuanta gente le esta cambiando los accesos.
  const ops = lista.body.areas.find((a) => a.code === "OPERACIONES");
  assert.ok(ops, "OPERACIONES tiene que estar en el catalogo");
  assert.ok(typeof ops.cargos === "number" && typeof ops.personas === "number");

  const puesto = await call("PUT", "/access/areas/OPERACIONES/modules",
    { ...A, body: { modules: ["agro"] } });
  assert.equal(puesto.status, 200, JSON.stringify(puesto.body).slice(0, 200));

  const modo = await call("PUT", "/access/areas/OPERACIONES/scope",
    { ...A, body: { scope_mode: "ACOTADO" } });
  assert.equal(modo.status, 200);
  assert.equal(modo.body.scope_mode, "ACOTADO");

  const otra = await call("GET", "/access/areas", A);
  const ops2 = otra.body.areas.find((a) => a.code === "OPERACIONES");
  assert.deepEqual(ops2.modules, ["agro"]);
  assert.equal(ops2.scope_mode, "ACOTADO");

  // Un modulo que no existe se rechaza nombrandolo: asignar uno inventado
  // dejaria el area con un acceso que nunca se puede usar y nadie sabria.
  const malo = await call("PUT", "/access/areas/OPERACIONES/modules",
    { ...A, body: { modules: ["modulo_que_no_existe"] } });
  assert.equal(malo.status, 400);
  assert.equal(malo.body.error, "UNKNOWN_MODULES");

  db.prepare("DELETE FROM area_modules WHERE area_code='OPERACIONES'").run();
  db.prepare("UPDATE areas SET scope_mode='ADITIVO' WHERE code='OPERACIONES'").run();
});

});
