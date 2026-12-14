"use strict";
// Escalada de privilegios en la administración de usuarios.
//
// Hallazgo de la auditoría de seguridad del 2026-12-07, severidad ALTA.
//
// La salvaguarda de `PATCH /admin/users/:id` impedía MODIFICAR a un
// SUPER_ADMIN existente, pero no impedía ASIGNAR ese rol. Un CORPORATE_ADMIN
// —que alcanza /admin porque está en el conjunto ADMINS— podía ascenderse a
// sí mismo a SUPER_ADMIN con una sola petición.
//
// Lo que eso rompía no es un permiso suelto: `resolveUserPermissions` concede
// TODOS los permisos a un SUPER_ADMIN, así que la escalada anula de golpe el
// eje de acciones completo y los veintiún riesgos de segregación de funciones.
// Todo el control de accesos del sistema dependía de que nadie probara esa
// petición.
//
// El principio que estas pruebas fijan: **nadie concede un privilegio que no
// tiene, y nadie se asciende a sí mismo.**

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-escalation";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const adminRouter = require("../routes/admin");

// GOS-166 · Los usuarios se siembran CON empresa.
//
// `tenant.puedeSobreUsuario` exige que el actor y el sujeto sean de la MISMA
// empresa, y dos usuarios con `organization_id` nulo NO lo son: son dos
// usuarios mal configurados, y la función lo dice a propósito desde GOS-84.
//
// Este arnés los sembraba sin empresa, así que al poner la guarda en las rutas
// de administración estas pruebas quedaron rojas por el ARNÉS y no por el
// sistema. Es la undécima vez en este proyecto, y el arreglo nunca es aflojar la
// guarda: ningún usuario real nace sin empresa.
//
// `tests/arnes-realista.test.js` tiene una detectora para esto, y no cubría
// `users` porque la tabla no está registrada en `ORG_SCOPED` —el proyecto que
// quedó medido y pendiente en docs/COLA_DE_TRABAJO.md—.
const ORG_PRUEBA = db.prepare(
  "SELECT id FROM organizations WHERE code = 'GLV'").get().id;

function seedUser(username, role) {
  db.prepare(`INSERT OR IGNORE INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(username, role, username, `${username}@test.local`, ORG_PRUEBA);
  return db.prepare("SELECT id, username, role FROM users WHERE username = ?").get(username);
}

const tok = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role },
                            process.env.JWT_SECRET, { expiresIn: "1h" });

let corp, superA, director, victima;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/admin", adminRouter);

let server, base;
before(() => new Promise(r => {
  corp     = seedUser("esc_corp",  "CORPORATE_ADMIN");
  superA   = seedUser("esc_super", "SUPER_ADMIN");
  director = seedUser("esc_dir",   "DIRECTOR");
  victima  = seedUser("esc_victima", "AGENTE");

  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

async function call(method, path, { user, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(user ? { Cookie: `glv_token=${tok(user)}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

const roleOf = (id) => db.prepare("SELECT role FROM users WHERE id = ?").get(id).role;

// ─── La escalada que había ───────────────────────────────────────────────────

test("un CORPORATE_ADMIN no puede ascenderse a SUPER_ADMIN", async () => {
  // Esta era la petición que rompía todo el control de accesos.
  const r = await call("PATCH", `/admin/users/${corp.id}`, {
    user: corp, body: { role: "SUPER_ADMIN" },
  });

  assert.equal(r.status, 403, `respondió ${r.status}: ${JSON.stringify(r.body)}`);
  assert.equal(roleOf(corp.id), "CORPORATE_ADMIN", "el rol no debió cambiar");
});

test("un CORPORATE_ADMIN no puede ascender a OTRO a SUPER_ADMIN", async () => {
  // El mismo agujero por una vía indirecta: asciendo a un cómplice y entro
  // con su sesión.
  const r = await call("PATCH", `/admin/users/${victima.id}`, {
    user: corp, body: { role: "SUPER_ADMIN" },
  });

  assert.equal(r.status, 403);
  assert.equal(roleOf(victima.id), "AGENTE");
});

test("un CORPORATE_ADMIN no puede CREAR un SUPER_ADMIN", async () => {
  // Y la tercera vía: si no puedo ascender a nadie, creo uno nuevo.
  const r = await call("POST", "/admin/users", {
    user: corp,
    body: { username: "esc_nuevo_super", name: "Nuevo", email: "n@test.local",
            role: "SUPER_ADMIN", temporary_password: "ClaveTemporal123" },
  });

  assert.equal(r.status, 403, `respondió ${r.status}: ${JSON.stringify(r.body)}`);
  assert.equal(db.prepare("SELECT id FROM users WHERE username = 'esc_nuevo_super'").get(),
               undefined, "no debió crearse el usuario");
});

test("nadie concede un rol por encima del propio", async () => {
  // El principio general, no solo el caso de SUPER_ADMIN. Un CORPORATE_ADMIN
  // (90) no concede CFO... bueno, CFO es 80, sí puede. Pero no SUPER_ADMIN.
  // Se verifica con cada rol de nivel superior al del actor.
  const { ROLE_LEVEL } = require("../middleware/rbac");
  const nivelCorp = ROLE_LEVEL.CORPORATE_ADMIN;
  const superiores = Object.entries(ROLE_LEVEL)
    .filter(([, lvl]) => lvl > nivelCorp)
    .map(([r]) => r);

  assert.ok(superiores.length >= 1, "debería haber al menos un rol superior");

  for (const rol of superiores) {
    const r = await call("PATCH", `/admin/users/${victima.id}`, {
      user: corp, body: { role: rol },
    });
    assert.equal(r.status, 403, `${rol} debió rechazarse`);
  }
  assert.equal(roleOf(victima.id), "AGENTE");
});

// ─── Lo que sí debe seguir funcionando ───────────────────────────────────────

test("un SUPER_ADMIN sí puede conceder SUPER_ADMIN", async () => {
  // La reparación no debe dejar al sistema sin forma de nombrar un
  // administrador.
  const r = await call("PATCH", `/admin/users/${victima.id}`, {
    user: superA, body: { role: "SUPER_ADMIN" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(roleOf(victima.id), "SUPER_ADMIN");

  // Y se deja como estaba para las pruebas siguientes.
  await call("PATCH", `/admin/users/${victima.id}`, {
    user: superA, body: { role: "AGENTE" } });
  assert.equal(roleOf(victima.id), "AGENTE");
});

test("un CORPORATE_ADMIN puede conceder roles de su nivel o menores", async () => {
  for (const rol of ["DIRECTOR", "LOGISTICS", "AGENTE", "CORPORATE_ADMIN"]) {
    const r = await call("PATCH", `/admin/users/${victima.id}`, {
      user: corp, body: { role: rol },
    });
    assert.equal(r.status, 200, `${rol} debió aceptarse: ${JSON.stringify(r.body)}`);
    assert.equal(roleOf(victima.id), rol);
  }
  await call("PATCH", `/admin/users/${victima.id}`, { user: corp, body: { role: "AGENTE" } });
});

test("los cambios que no son de rol siguen funcionando", async () => {
  // La reparación no debe estorbar la administración corriente.
  const r = await call("PATCH", `/admin/users/${victima.id}`, {
    user: corp, body: { department: "Logística", country: "CO" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const u = db.prepare("SELECT department, country FROM users WHERE id = ?").get(victima.id);
  assert.equal(u.department, "Logística");
  assert.equal(u.country, "CO");
});

test("un rol inválido sigue rechazándose con 400, no con 403", async () => {
  // Distinguirlos importa: 400 es un error de quien pide, 403 es un intento
  // de escalada. Confundirlos esconde el segundo entre los primeros.
  const r = await call("PATCH", `/admin/users/${victima.id}`, {
    user: corp, body: { role: "ROL_INVENTADO" },
  });
  assert.equal(r.status, 400);
});

test("sigue sin poder modificarse un SUPER_ADMIN ajeno", async () => {
  // La salvaguarda que ya existía no debe perderse al añadir la nueva.
  const r = await call("PATCH", `/admin/users/${superA.id}`, {
    user: corp, body: { active: 0 },
  });
  assert.equal(r.status, 403);
  assert.equal(db.prepare("SELECT active FROM users WHERE id = ?").get(superA.id).active, 1);
});

test("un rol sin acceso a /admin no llega siquiera", async () => {
  const r = await call("PATCH", `/admin/users/${victima.id}`, {
    user: director, body: { role: "SUPER_ADMIN" },
  });
  assert.equal(r.status, 403);
});

// ─── El intento queda registrado ─────────────────────────────────────────────

test("el intento de escalada queda en la auditoría", async () => {
  const antes = db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'denied_role_grant%'").get().n;

  await call("PATCH", `/admin/users/${corp.id}`, {
    user: corp, body: { role: "SUPER_ADMIN" } });

  const despues = db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'denied_role_grant%'").get().n;

  assert.ok(despues > antes,
    "un intento de escalada tiene que dejar rastro: es la señal de que alguien probó");
});
