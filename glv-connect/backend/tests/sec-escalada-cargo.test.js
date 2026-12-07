"use strict";
// Segunda pasada de seguridad — ATAQUE AL SISTEMA CORRIENDO (2026-12-07).
//
// Escalada de privilegios por el eje de CARGOS.
//
// La primera auditoría cerró la vía `PATCH /admin/users/:id { role:"SUPER_ADMIN" }`
// en `routes/admin.js`. Pero la MISMA escalada seguía abierta por otro router,
// `routes/access.js`, que no replicaba la regla "nadie concede un rol por
// encima del propio":
//
//   1) POST  /access/positions          { default_role: "SUPER_ADMIN" }
//   2) PATCH /access/users/<yo>/position { position_id, apply_default_role:true }
//
// El paso 2 hace `UPDATE users SET role = pos.default_role`, y como
// `middleware/auth.js` relee el rol de la BD en cada petición, el CORPORATE_ADMIN
// (nivel 90) quedaba como SUPER_ADMIN (nivel 100) en la petición siguiente.
//
// Estas pruebas reproducen el ataque por sus tres puertas y fijan que la
// reparación no estorba la administración legítima.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "sec-escalada-cargo";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/func-harness");

let server, base, call;

before(async () => {
  const app = H.makeApp();
  const s = await H.start(app);
  server = s.server; base = s.base; call = H.client(base);
});
after(() => server && server.close());

function roleOf(id) {
  return H.db.prepare("SELECT role FROM users WHERE id = ?").get(id).role;
}

test("ATAQUE: CORPORATE_ADMIN NO se asciende a SUPER_ADMIN creando un cargo y aplicándoselo", async () => {
  const corp = H.seed("ec_corp_1", "CORPORATE_ADMIN");

  // Paso 1 — crear un cargo con default_role por encima del propio: debe ser 403.
  const mk = await call("POST", "/access/positions", {
    token: corp.token,
    body: { code: "EC_PWN_1", name: "trampa", default_role: "SUPER_ADMIN" },
  });
  assert.equal(mk.status, 403, "crear cargo con default_role SUPER_ADMIN debe negarse");

  // El cargo no se creó: no hay forma de aplicarlo después.
  const exists = H.db.prepare("SELECT id FROM positions WHERE code = 'EC_PWN_1'").get();
  assert.equal(exists, undefined, "el cargo trampa no debe existir");

  // Y el rol del atacante sigue intacto.
  assert.equal(roleOf(corp.id), "CORPORATE_ADMIN");
});

test("ATAQUE: no se puede sortear plantando el rol en un cargo preexistente y aplicándolo", async () => {
  const corp = H.seed("ec_corp_2", "CORPORATE_ADMIN");

  // Un cargo con default_role elevado creado por debajo de la API (simula un
  // cargo sembrado o creado antes de la guarda). La guarda de APLICACIÓN debe
  // cerrar igualmente la escalada.
  const posId = H.db.prepare(
    "INSERT INTO positions (code, name, default_role, active) VALUES ('EC_SEED','sembrado','SUPER_ADMIN',1)")
    .run().lastInsertRowid;

  const asg = await call("PATCH", `/access/users/${corp.id}/position`, {
    token: corp.token,
    body: { position_id: posId, apply_default_role: true },
  });
  assert.equal(asg.status, 403, "aplicar un cargo con default_role superior debe negarse");
  assert.equal(roleOf(corp.id), "CORPORATE_ADMIN", "el rol no debe haber cambiado");
});

test("ATAQUE: PATCH /access/positions/:id tampoco deja elevar el default_role por encima del propio", async () => {
  const corp = H.seed("ec_corp_3", "CORPORATE_ADMIN");
  const mk = await call("POST", "/access/positions", {
    token: corp.token, body: { code: "EC_OK_3", name: "normal", default_role: "AGENTE" },
  });
  assert.equal(mk.status, 200);
  const up = await call("PATCH", `/access/positions/${mk.body.id}`, {
    token: corp.token, body: { default_role: "SUPER_ADMIN" },
  });
  assert.equal(up.status, 403, "editar un cargo para elevar su default_role debe negarse");
});

test("LEGÍTIMO: un SUPER_ADMIN sí puede crear y aplicar un cargo con cualquier default_role", async () => {
  const su = H.seed("ec_super", "SUPER_ADMIN");
  const target = H.seed("ec_target", "AGENTE");

  const mk = await call("POST", "/access/positions", {
    token: su.token, body: { code: "EC_DIR", name: "director", default_role: "DIRECTOR" },
  });
  assert.equal(mk.status, 200);

  const asg = await call("PATCH", `/access/users/${target.id}/position`, {
    token: su.token, body: { position_id: mk.body.id, apply_default_role: true },
  });
  assert.equal(asg.status, 200);
  assert.equal(roleOf(target.id), "DIRECTOR", "el SUPER_ADMIN sí puede conceder roles por debajo del suyo");
});

test("LEGÍTIMO: un CORPORATE_ADMIN puede crear cargos con roles de su nivel o inferiores", async () => {
  const corp = H.seed("ec_corp_4", "CORPORATE_ADMIN");
  const mk = await call("POST", "/access/positions", {
    token: corp.token, body: { code: "EC_CFO", name: "cfo", default_role: "CFO" },
  });
  assert.equal(mk.status, 200, "CFO (80) está por debajo de CORPORATE_ADMIN (90): permitido");
});
