"use strict";
// Andamiaje común de la auditoría de FUNCIONALIDAD.
//
// Las pruebas de módulo que ya existen levantan un enrutador cada una. Aquí se
// monta la aplicación COMPLETA con los mismos caminos que `server.js`, porque
// lo que se audita es lo que pasa ENTRE módulos: un expediente que referencia
// un tiquete de báscula, una factura y un costeo no se puede recorrer con un
// solo enrutador montado.
//
// Quien use este andamiaje debe fijar `process.env.DB_PATH = ":memory:"` y
// `process.env.JWT_SECRET` ANTES de requerirlo: `db/database` se conecta al
// cargarse y después ya no se puede cambiar de base.

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");

const db = require("../../db/database");

// Los mismos caminos de montaje de server.js. Si uno cambia allí y no aquí,
// las pruebas de recorrido completo lo acusan con un 404.
const MOUNTS = {
  "/clients":              "clients",
  "/operations":           "operations",
  "/finance":              "finance",
  "/tasks":                "tasks",
  "/price-center":         "price-center",
  "/media":                "media",
  "/commercial":           "commercial",
  "/operations-logistics": "operations-logistics",
  "/vessel-charter":       "vessel-charter",
  "/cargo-intelligence":   "cargo-intelligence",
  "/visual-evidence":      "visual-evidence",
  "/governance":           "governance",
  "/procurement":          "procurement",
  "/reports":              "reports",
  "/customs":              "customs",
  "/access":               "access",
  "/port-ops":             "portOps",
  "/client-reports":       "clientReports",
  "/sst":                  "sst",
  "/tariffs":              "tariffs",
  "/operations-spine":     "operations-spine",
  "/meat-export":          "meat-export",
  "/einvoicing":           "einvoicing",
  "/control-tower":        "control-tower",
  "/doc-support":          "doc-support",
  "/management":           "management-core",
  "/agro":                 "agro",
  "/livestock":            "livestock",
  "/quotes":               "quotes",
  "/suppliers":            "suppliers",
  "/payroll":              "payroll",
  "/credentials":          "credentials",
  // ─── GOS-111 · Las diez rutas que el arnés compartido no montaba ─────────
  //
  // `GET /receptions` respondía 500 el 100 % de las veces y NINGUNA prueba lo
  // vio, porque este arnés —el que usan las pruebas de funcionalidad— no
  // montaba esa ruta. Una ruta que no está montada en ningún arnés es una ruta
  // que solo prueba el usuario.
  //
  // Se agregan las diez que estaban en `server.js` y no acá. No es trabajo
  // perdido aunque todavía no haya pruebas para cada una: desde ahora,
  // cualquier prueba nueva las alcanza sin tener que montar su propia
  // aplicación, que es como se escriben arneses que divergen del sistema.
  "/calendario":           "calendario",
  "/cash-documents":       "cash-documents",
  "/data-scope":           "data-scope",
  "/firmas":               "firmas",
  "/fx-declarations":      "fx-declarations",
  "/operation-terms":      "operation-terms",
  "/purchase-support":     "purchase-support",
  "/receptions":           "receptions",
  // GOS-123 · La remisión. Montada acá desde el primer día: una ruta que no
  // está en ningún arnés es una ruta que solo prueba el usuario.
  "/remissions":           "remissions",
  "/service-orders":       "service-orders",
  "/withholdings":         "withholdings",
};

function makeApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
// GOS-121 · Las dos convenciones del cuerpo, aceptadas las dos. Va JUSTO
// despues de `express.json` —antes no hay cuerpo que normalizar— y antes de
// cualquier router, para que ningun modulo quede fuera. El motivo completo,
// en middleware/cuerpoFlexible.js.
app.use(require("../../middleware/cuerpoFlexible").cuerpoFlexible);
  app.use(cookieParser());
  for (const [path, file] of Object.entries(MOUNTS)) {
    app.use(path, require(`../../routes/${file}`));
  }
  // El mismo manejador de error final de server.js: sin él, un fallo de
  // manejador devolvería la página de error de Express y la prueba no podría
  // distinguir un 500 de un 404.
  app.use((err, _req, res, _next) => {
    if (!res.headersSent) {
      res.status(500).json({ error: "Error interno del servidor",
                             _detail: String(err && err.message) });
    }
  });
  return app;
}

function start(app) {
  return new Promise(resolve => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

// ─── Organizaciones y usuarios ───────────────────────────────────────────────

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

function makeOrg(code, name = code) {
  const ex = db.prepare("SELECT id FROM organizations WHERE code = ?").get(code);
  if (ex) return ex.id;
  return db.prepare(`INSERT INTO organizations (code, name, status) VALUES (?,?,'ACTIVA')`)
           .run(code, name).lastInsertRowid;
}

// Los usuarios de prueba SIEMPRE llevan organización. Un usuario sin
// organización no ve nada —falla cerrado a propósito— y sin esto cada prueba
// mediría el alcance en lugar de lo que quiere medir.
function seedUser(username, role, { orgId = GLV, platformOperator = 0, positionCode = null } = {}) {
  const positionId = positionCode
    ? db.prepare("SELECT id FROM positions WHERE code = ?").get(positionCode)?.id ?? null
    : null;
  db.prepare(`INSERT OR IGNORE INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(username, role, username, `${username}@test.local`, orgId);
  db.prepare(`UPDATE users SET role = ?, organization_id = ?, platform_operator = ?,
              position_id = ?, active = 1 WHERE username = ?`)
    .run(role, orgId, platformOperator ? 1 : 0, positionId, username);
  const id = db.prepare("SELECT id FROM users WHERE username = ?").get(username).id;
  return { id, username, role, organization_id: orgId, position_id: positionId };
}

// El token lleva solo lo que `routes/auth.js` pone en él. En particular NO
// lleva `position_id`: reproducirlo importa, porque es justo lo que hace que
// el eje de funciones por cargo no se resuelva por HTTP.
function token(user) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role,
                    name: user.username, email: `${user.username}@test.local` },
                  process.env.JWT_SECRET, { expiresIn: "2h" });
}

function seed(username, role, opts) {
  const u = seedUser(username, role, opts);
  u.token = token(u);
  return u;
}

// ─── Eje de funciones ────────────────────────────────────────────────────────

const fnId = (code) => db.prepare("SELECT id FROM functions WHERE code = ?").get(code)?.id;

function grantFunction(userId, code, { granted = 1, validUntil = null } = {}) {
  const id = fnId(code);
  if (!id) throw new Error(`función desconocida: ${code}`);
  db.prepare(`INSERT INTO user_functions
    (user_id, function_id, granted, valid_from, valid_until, reason)
    VALUES (?,?,?,'2000-01-01',?, 'prueba de funcionalidad')
    ON CONFLICT(user_id, function_id) DO UPDATE SET granted = excluded.granted,
      valid_until = excluded.valid_until`).run(userId, id, granted ? 1 : 0, validUntil);
  return id;
}

function grantPositionFunction(positionId, code) {
  const id = fnId(code);
  if (!id) throw new Error(`función desconocida: ${code}`);
  db.prepare(`INSERT OR IGNORE INTO position_functions (position_id, function_id)
              VALUES (?,?)`).run(positionId, id);
  return id;
}

// Vuelve al modo de compatibilidad (sin ninguna fila de funciones), que es el
// modo en que arranca una base nueva.
function clearFunctionConfig() {
  db.prepare("DELETE FROM user_functions").run();
  db.prepare("DELETE FROM position_functions").run();
}

// ─── Cliente HTTP ────────────────────────────────────────────────────────────

// La autenticación es SOLO por cookie a propósito: el middleware rechaza
// `Authorization: Bearer` para no reabrir la superficie de XSS que las cookies
// httpOnly cerraron. Se respeta esa decisión en lugar de sortearla.
function client(base) {
  return async function call(method, path, { token: tk, body, raw } = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(tk ? { Cookie: `glv_token=${tk}` } : {}),
      },
      // GET y HEAD no llevan cuerpo: `fetch` lanza si se le pasa uno, y eso
      // convertiría una prueba de permisos en un error de la prueba.
      ...(body !== undefined && !["GET", "HEAD"].includes(method)
            ? { body: raw ? body : JSON.stringify(body) } : {}),
    });
    let json = null;
    try { json = await res.json(); } catch { /* algunas respuestas no traen cuerpo */ }
    return { status: res.status, body: json };
  };
}

// Todos los roles del sistema, con su nivel. Las matrices de rol recorren esta
// lista en lugar de nombrar tres roles y dar por supuesto el resto.
const { ROLE_LEVEL } = require("../../middleware/rbac");
const ALL_ROLES = Object.keys(ROLE_LEVEL);

module.exports = {
  MOUNTS, makeApp, start, GLV, makeOrg, seedUser, seed, token,
  grantFunction, grantPositionFunction, clearFunctionConfig, clearFunctions: clearFunctionConfig,
  client, db, ALL_ROLES, ROLE_LEVEL, fnId,
};
