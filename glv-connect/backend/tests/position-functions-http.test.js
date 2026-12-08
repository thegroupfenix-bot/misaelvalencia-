"use strict";
// El eje de acciones por cargo, sobre peticiones HTTP reales.
//
// Defecto encontrado por la auditoría de funcionalidad el 2026-12-07.
//
// `effectiveFunctionIds` resuelve las funciones leyendo `user.position_id`.
// Ese campo no llegaba a `req.user`: el token lleva id, usuario y rol, y
// `authenticate` releía de la base solo rol, nombre, correo y cliente
// vinculado. Así que sobre HTTP `position_id` siempre era undefined, las
// funciones del cargo salían vacías, y **el eje de acciones por cargo no
// tenía efecto sobre ninguna petición**.
//
// No era un fallo visible: el sistema caía al camino de compatibilidad por
// nivel de rol y respondía. Simplemente la pantalla de Cargos y Accesos
// configuraba algo que no se aplicaba a nada.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-posfn";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const meatRouter = require("../routes/meat-export");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

function cargoCon(codigo, nombre, funciones) {
  const pos = db.prepare("INSERT INTO positions (code,name,active) VALUES (?,?,1)")
                .run(codigo, nombre).lastInsertRowid;
  const ins = db.prepare("INSERT INTO position_functions (position_id,function_id) VALUES (?,?)");
  for (const f of funciones) {
    const id = db.prepare("SELECT id FROM functions WHERE code = ?").get(f)?.id;
    assert.ok(id, `la función ${f} no existe`);
    ins.run(pos, id);
  }
  return pos;
}

function usuario(username, role, positionId) {
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,position_id,organization_id)
              VALUES (?,'x',?,?,?,1,?,?)`)
    .run(username, role, username, `${username}@t.local`, positionId, ORG);
  return db.prepare("SELECT id, username, role FROM users WHERE username = ?").get(username);
}

const tok = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role },
                            process.env.JWT_SECRET, { expiresIn: "1h" });

let catalogador, liberador, server, base;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/meat-export", meatRouter);

before(() => new Promise(r => {
  // Dos cargos con funciones distintas del mismo módulo.
  const pCat = cargoCon("P_CATALOGO", "Catalogador", ["CARNE_CATALOGO"]);
  const pLib = cargoCon("P_LIBERA", "Liberador", ["CARNE_LIBERACION"]);

  // Ambos con rol AGENTE (nivel 40), que por el camino de compatibilidad
  // concede VER, CREAR y EDITAR pero nunca APROBAR. Así se distingue lo que
  // viene del cargo de lo que vendría del rol.
  catalogador = usuario("pf_cat", "AGENTE", pCat);
  liberador   = usuario("pf_lib", "AGENTE", pLib);

  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

async function call(method, path, { user, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json",
               ...(user ? { Cookie: `glv_token=${tok(user)}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

test("el sistema está en modo eje de acciones, no en compatibilidad", () => {
  // Si no hubiera filas en position_functions el sistema concedería por nivel
  // de rol y estas pruebas no probarían nada.
  assert.ok(db.prepare("SELECT 1 FROM position_functions LIMIT 1").get(),
    "hacen falta cargos con funciones para que el eje esté activo");
});

test("la función del cargo concede acceso por HTTP", () => {
  // Es la prueba que fallaba: position_id no llegaba a req.user.
  return call("GET", "/meat-export/catalog", { user: catalogador })
    .then(r => assert.equal(r.status, 200,
      `el cargo concede meat-export.VER y respondió ${r.status}: ${JSON.stringify(r.body)}`));
});

test("la función del cargo NO concede lo que no incluye", async () => {
  // CARNE_CATALOGO da VER, CREAR, EDITAR y EXPORTAR. No da APROBAR.
  const r = await call("POST", "/meat-export/release", { user: catalogador, body: {} });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /meat-export\.APROBAR/);
});

test("otro cargo con la función de liberación sí llega a APROBAR", async () => {
  // Mismo rol AGENTE, distinto cargo: la diferencia viene del cargo y no del
  // rol, que es justamente lo que el eje de acciones debe permitir.
  const r = await call("POST", "/meat-export/release", { user: liberador,
    body: { destination: "SA", species: "OVINO", lotCode: "PF-1" } });
  assert.notEqual(r.status, 403,
    "el cargo concede APROBAR, así que no puede ser un 403 de permiso");
});

test("el cargo SUMA a lo que el rol ya daba, no lo reemplaza", async () => {
  // El modelo es aditivo: el rol da los módulos iniciales del área y las
  // funciones del cargo se suman encima. Antes era al revés, y tener cargo
  // hacía PERDER lo que el rol daba.
  //
  // AGENTE es nivel 40, así que su base ya incluye CREAR. El cargo
  // CARNE_LIBERACION le suma APROBAR, que el nivel 40 no alcanza.
  const crear = await call("POST", "/meat-export/plants", { user: liberador,
    body: { plantCode: "PF-X", scheme: "GACC" } });
  assert.notEqual(crear.status, 403,
    "CREAR viene de la base del rol y el cargo no se lo puede quitar");

  const aprobar = await call("POST", "/meat-export/release", { user: liberador,
    body: { destination: "SA", species: "OVINO", lotCode: "PF-3" } });
  assert.notEqual(aprobar.status, 403,
    "APROBAR viene del cargo: el nivel 40 por sí solo no lo daría");
});

test("cambiar el cargo surte efecto de inmediato, sin esperar a la sesión", async () => {
  // position_id sale de la base y no del token a propósito: si viniera del
  // token habría que esperar a que expire la sesión, y una retirada de
  // accesos que tarda ocho horas no es una retirada de accesos.
  //
  // Se mide con APROBAR, que SOLO viene del cargo: el nivel 40 del rol AGENTE
  // no lo alcanza, así que quitar el cargo tiene que quitarlo.
  const conCargo = await call("POST", "/meat-export/release", { user: liberador,
    body: { destination: "SA", species: "OVINO", lotCode: "PF-4" } });
  assert.notEqual(conCargo.status, 403, "con el cargo, APROBAR existe");

  const vacio = db.prepare(
    "INSERT INTO positions (code,name,active) VALUES ('P_SIN_FN','Sin funciones',1)")
    .run().lastInsertRowid;
  const original = db.prepare("SELECT position_id FROM users WHERE id = ?")
                     .get(liberador.id).position_id;

  db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(vacio, liberador.id);
  try {
    const r = await call("POST", "/meat-export/release", { user: liberador, body: {} });
    assert.equal(r.status, 403,
      "sin ese cargo, APROBAR desaparece: el nivel 40 no lo da");
  } finally {
    db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(original, liberador.id);
  }
});

test("quitarle el CARGO devuelve al usuario al nivel de rol, no lo deja sin nada", async () => {
  // Distinción deliberada, y conviene conocerla antes de usar la pantalla de
  // accesos:
  //
  //   Sin cargo ni funciones  ->  "todavía sin configurar"  ->  nivel de rol
  //   Con cargo vacío         ->  "restringido a propósito" ->  sin accesos
  //
  // Si quitar el cargo dejara sin nada, no habría forma de distinguir a quien
  // falta por migrar de quien se restringió a propósito, y migrar al eje
  // volvería a tumbar a todo el que faltara.
  const original = db.prepare("SELECT position_id FROM users WHERE id = ?")
                     .get(catalogador.id).position_id;
  db.prepare("UPDATE users SET position_id = NULL WHERE id = ?").run(catalogador.id);
  try {
    const r = await call("GET", "/meat-export/catalog", { user: catalogador });
    assert.equal(r.status, 200, "sin cargo vuelve al nivel de rol: AGENTE ve el catálogo");
  } finally {
    db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(original, catalogador.id);
  }
});

test("una concesión directa al usuario se suma a la del cargo", async () => {
  const fn = db.prepare("SELECT id FROM functions WHERE code='CARNE_LIBERACION'").get().id;
  db.prepare("INSERT INTO user_functions (user_id, function_id, granted, valid_from) VALUES (?,?,1,'2000-01-01')")
    .run(catalogador.id, fn);
  try {
    const r = await call("POST", "/meat-export/release", { user: catalogador,
      body: { destination: "SA", species: "OVINO", lotCode: "PF-2" } });
    assert.notEqual(r.status, 403, "la concesión directa debería añadir APROBAR");
  } finally {
    db.prepare("DELETE FROM user_functions WHERE user_id = ?").run(catalogador.id);
  }
});

test("una revocación al usuario gana sobre la del cargo", async () => {
  // Es la regla de precedencia del eje: lo revocado manda sobre lo concedido.
  const fn = db.prepare("SELECT id FROM functions WHERE code='CARNE_CATALOGO'").get().id;
  db.prepare("INSERT INTO user_functions (user_id, function_id, granted, valid_from) VALUES (?,?,0,'2000-01-01')")
    .run(catalogador.id, fn);
  try {
    const r = await call("GET", "/meat-export/catalog", { user: catalogador });
    assert.equal(r.status, 403, "la revocación debe ganarle al cargo");
  } finally {
    db.prepare("DELETE FROM user_functions WHERE user_id = ?").run(catalogador.id);
  }
});

// ─── Migrar al eje no puede tumbar a quien todavía no está migrado ──────────
//
// Defecto bloqueante de la auditoría de funcionalidad.
//
// `systemHasFunctionConfig()` era una pregunta GLOBAL: bastaba una fila en
// position_functions o user_functions, de cualquier usuario, para que TODO el
// mundo pasara al eje nuevo. Quien todavía no tuviera funciones se quedaba sin
// nada.
//
// El efecto era catastrófico y silencioso: asignarle una función a un agente
// de prueba le quitaba el acceso a finanzas al CFO y al director en el mismo
// instante. No había forma de empezar a configurar el eje sin tumbar a la
// empresa entera, que es justo lo que se recomendó hacer antes de encontrarlo.

test("configurar a un usuario no le quita el acceso a los demás", () => {
  const pa = require("../services/permissionAccess");
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;

  const mk = (u, role) => {
    db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
      VALUES (?,'x',?,?,?,1,?)`).run(u, role, u, `${u}@t.local`, org);
    return db.prepare("SELECT id,username,role,position_id FROM users WHERE username=?").get(u);
  };

  const cfo = mk("mig_cfo", "CFO");
  const dir = mk("mig_dir", "DIRECTOR");

  // Ninguno tiene cargo ni funciones: se rigen por el nivel de rol.
  assert.equal(pa.userCan(cfo, "finance", "VER"), true);
  assert.equal(pa.userCan(dir, "finance", "VER"), true);

  // Se configura a un tercero. Antes, esto los tumbaba a los dos.
  const otro = mk("mig_otro", "AGENTE");
  const fn = db.prepare("SELECT id FROM functions WHERE code='CARNE_CATALOGO'").get().id;
  db.prepare("INSERT INTO user_functions (user_id,function_id,granted,valid_from) VALUES (?,?,1,'2000-01-01')")
    .run(otro.id, fn);

  assert.equal(pa.userCan(cfo, "finance", "VER"), true,
    "configurar a otro no puede quitarle el acceso al CFO");
  assert.equal(pa.userCan(dir, "finance", "VER"), true,
    "configurar a otro no puede quitarle el acceso al director");

  // Y el tercero sí queda bajo el eje: solo lo que su función concede.
  assert.equal(pa.userCan(otro, "meat-export", "VER"), true);
  assert.equal(pa.userCan(otro, "finance", "VER"), false,
    "quien está bajo el eje solo tiene lo que su función concede");
});

test("para quitarle un módulo a una persona se anula ese módulo para ella", () => {
  // En el modelo aditivo un cargo vacío NO restringe: la base del rol sigue
  // ahí, que es justamente lo que el propietario pidió. La forma de retirarle
  // algo a alguien es la anulación por usuario, que ya existe y tiene su
  // endpoint: PUT /access/users/:id/modules.
  const pa = require("../services/permissionAccess");
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;

  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
    VALUES ('mig_restringido','x','CFO','R','r@t.local',1,?)`).run(org);
  const u = db.prepare("SELECT id,username,role,position_id FROM users WHERE username='mig_restringido'").get();

  assert.equal(pa.userCan(u, "finance", "VER"), true, "su rol se lo da");

  db.prepare("INSERT INTO user_modules (user_id, module_code, granted) VALUES (?, 'finance', 0)")
    .run(u.id);
  assert.equal(pa.userCan(u, "finance", "VER"), false,
    "anular el módulo para esa persona sí se lo quita");
});
