"use strict";
// GOS-262 · `requirePermission` falla CERRADO (expediente de migración 7.7)
//
// EL EXPEDIENTE SE EQUIVOCÓ ACÁ, Y LE CREYÓ A UN COMENTARIO
//
// `middleware/rbac.js` tenía:
//
//   } catch { /* table not ready yet — fall through to level check */ }
//   return res.status(403).json(...);
//
// El expediente leyó el comentario y reportó «si la consulta de permisos falla
// por cualquier motivo, la decisión de acceso cae al eje de nivel de rol… un
// camino de degradación en el control de acceso». NO ES ASÍ: debajo del
// `catch` no hay eje de nivel, hay un 403. Si la consulta falla, se niega.
//
// La conducta estaba bien; lo que mentía era el comentario, y el expediente
// repitió la mentira. Es la tercera vez en esta sesión que un documento está
// desactualizado en la dirección contraria —reportando como abierto algo que
// está cerrado— y por eso cada punto se mide contra el código antes de tocarlo.
//
// LO QUE ESTA PRUEBA AFIRMA
//
// Que falla cerrado, porque NADIE lo estaba afirmando: `requirePermission` no
// tenía una sola prueba. Un control de acceso sin prueba es un control que se
// puede invertir en un refactor sin que nada se ponga rojo.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-permiso";

const db = require("../db/database");
const { requirePermission } = require("../middleware/rbac");

// Un `res` de mentira que recuerda lo que se le pidió.
function respuestaFalsa() {
  const r = { code: null, payload: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (p) => { r.payload = p; return r; };
  return r;
}

function pedir(user, modulo = "media-center", accion = "EDITAR") {
  const res = respuestaFalsa();
  let paso = false;
  requirePermission(modulo, accion)({ user }, res, () => { paso = true; });
  return { paso, code: res.code, payload: res.payload };
}

test("sin usuario: 401, y no pasa", () => {
  const r = pedir(undefined);
  assert.equal(r.paso, false);
  assert.equal(r.code, 401);
});

test("SUPER_ADMIN pasa sin consultar la tabla", () => {
  assert.equal(pedir({ id: 1, role: "SUPER_ADMIN" }).paso, true);
});

test("un rol con el permiso concedido pasa", () => {
  db.prepare(`INSERT OR IGNORE INTO role_permissions (role, module, action)
              VALUES ('COMPLIANCE','gos262-prueba','EDITAR')`).run();
  assert.equal(pedir({ id: 2, role: "COMPLIANCE" }, "gos262-prueba", "EDITAR").paso, true,
    "si esto falla, el modelo de permisos dejó de conceder y la mitad de abajo no probaría nada");
});

test("un rol sin el permiso NO pasa: 403", () => {
  const r = pedir({ id: 3, role: "ACCOUNTING" }, "gos262-prueba", "EDITAR");
  assert.equal(r.paso, false);
  assert.equal(r.code, 403);
  assert.match(r.payload.error, /gos262-prueba\.EDITAR/,
    "el mensaje tiene que decir QUÉ permiso falta, o nadie sabe qué pedir");
});

test("si la consulta de permisos FALLA, se NIEGA — no se degrada al nivel de rol", () => {
  // Se provoca el fallo real: la tabla deja de estar donde el middleware la
  // busca. Es exactamente lo que el comentario llamaba «table not ready yet».
  db.exec("ALTER TABLE role_permissions RENAME TO role_permissions_gos262");
  try {
    // DIRECTOR tiene nivel alto. Si existiera la degradación que el expediente
    // describía, este pasaría. Tiene que recibir 403.
    const r = pedir({ id: 4, role: "DIRECTOR" }, "gos262-prueba", "EDITAR");
    assert.equal(r.paso, false,
      "la consulta de permisos falló y se CONCEDIÓ el acceso: eso sí sería el defecto del expediente");
    assert.equal(r.code, 403);

    // Y el SUPER_ADMIN sigue entrando, porque no consulta la tabla. Sin esto,
    // una tabla de permisos caída dejaría a todo el mundo afuera, incluido a
    // quien tiene que arreglarla.
    assert.equal(pedir({ id: 5, role: "SUPER_ADMIN" }, "gos262-prueba", "EDITAR").paso, true);
  } finally {
    db.exec("ALTER TABLE role_permissions_gos262 RENAME TO role_permissions");
  }

  // Y la otra mitad: con la tabla de vuelta, el permiso vuelve a conceder.
  assert.equal(pedir({ id: 2, role: "COMPLIANCE" }, "gos262-prueba", "EDITAR").paso, true,
    "si no vuelve a conceder, la prueba de arriba estaría pasando porque TODO niega");
});
