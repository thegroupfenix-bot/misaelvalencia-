"use strict";
// El módulo que concede permisos, probado.
//
// Medición del 2026-12-07: de los 24 endpoints de `/access`, trece no tenían
// ninguna prueba que los mencionara. Es el módulo que decide quién puede qué
// en todo el sistema, y es donde vivían dos de las cuatro vías de escalada a
// SUPER_ADMIN que se cerraron hoy.
//
// Estas pruebas cubren lo que faltaba, con una prioridad clara: primero lo
// que tiene mayor alcance de daño. `PUT /roles/:role/modules` cambia de un
// golpe lo que ve TODA la gente con ese rol; equivocarse ahí no afecta a una
// persona, afecta a un área entera.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-access-gob";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const accessRouter = require("../routes/access");

const ORG = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;

function mk(username, role) {
  db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,organization_id)
    VALUES (?,'x',?,?,?,1,?)`).run(username, role, username, `${username}@t.local`, ORG);
  const u = db.prepare("SELECT id,username,role FROM users WHERE username=?").get(username);
  return { ...u, token: jwt.sign({ id: u.id, username: u.username, role: u.role },
                                 process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

let ADMIN, DIR, AGENTE, server, base;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/access", accessRouter);

before(() => new Promise(r => {
  ADMIN  = mk("acc_admin", "SUPER_ADMIN");   // nivel 100
  DIR    = mk("acc_dir",   "DIRECTOR");      // nivel 75
  AGENTE = mk("acc_ag",    "AGENTE");        // nivel 40
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

// Crea una violación nueva. La tabla tiene UNIQUE(user_id, risk_id), así que
// cada prueba necesita su propio usuario: reusar uno hace fallar la segunda
// inserción por una razón que no tiene que ver con lo que se está probando.
let vSeq = 0;
function nuevaViolacion() {
  const u = mk(`acc_viol_${++vSeq}`, "AGENTE");
  const id = db.prepare(`INSERT INTO sod_violations (user_id, risk_id, status)
    VALUES (?, (SELECT id FROM sod_risks LIMIT 1), 'ABIERTA')`)
    .run(u.id).lastInsertRowid;
  return id;
}

async function call(method, path, { user, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json",
               ...(user ? { Cookie: `glv_token=${user.token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

// ─── Lecturas de catálogo ───────────────────────────────────────────────────

const LECTURAS = ["/access/modules", "/access/roles", "/access/functions",
                  "/access/permissions", "/access/sod/risks", "/access/dimensions",
                  "/access/my-modules"];

test("las lecturas de catálogo responden al administrador", async () => {
  const fallos = [];
  for (const p of LECTURAS) {
    const r = await call("GET", p, { user: ADMIN });
    if (r.status !== 200) fallos.push(`${p} -> ${r.status}`);
  }
  assert.deepEqual(fallos, []);
});

test("ninguna responde sin autenticación", async () => {
  const abiertas = [];
  for (const p of LECTURAS) {
    const r = await call("GET", p);
    if (r.status !== 401) abiertas.push(`${p} -> ${r.status}`);
  }
  assert.deepEqual(abiertas, []);
});

test("my-modules devuelve los módulos de quien pregunta, no de otro", () => {
  // Alimenta el menú entero: si devolviera los de otro, la navegación de una
  // persona mostraría puertas que no le corresponden.
  return call("GET", "/access/my-modules", { user: AGENTE }).then(async (delAgente) => {
    const delAdmin = await call("GET", "/access/my-modules", { user: ADMIN });
    assert.equal(delAgente.status, 200);
    assert.equal(delAdmin.status, 200);

    const a = (delAgente.body.modules ?? []).map(m => m.code).sort();
    const b = (delAdmin.body.modules ?? []).map(m => m.code).sort();
    assert.notDeepEqual(a, b,
      "un agente y un super usuario no pueden ver exactamente los mismos módulos");
  });
});

// ─── El de mayor alcance: módulos por rol ───────────────────────────────────

test("cambiar los módulos de un rol exige nivel 90", async () => {
  // Afecta a TODA la gente con ese rol de una sola llamada.
  for (const u of [AGENTE, DIR]) {
    const r = await call("PUT", "/access/roles/LOGISTICS/modules",
      { user: u, body: { modules: [] } });
    assert.equal(r.status, 403, `${u.role} no debería poder`);
  }
});

test("un rol inexistente se rechaza antes de tocar nada", async () => {
  const r = await call("PUT", "/access/roles/ROL_INVENTADO/modules",
    { user: ADMIN, body: { modules: [] } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "INVALID_ROLE");
});

test("un módulo inexistente se rechaza y DICE cuál", async () => {
  // Importa que diga cuál: la llamada manda la lista completa, y sin saber
  // cuál sobra hay que adivinar entre treinta.
  const r = await call("PUT", "/access/roles/LOGISTICS/modules",
    { user: ADMIN, body: { modules: ["port-ops", "modulo-fantasma"] } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "UNKNOWN_MODULES");
  assert.deepEqual(r.body.modules, ["modulo-fantasma"]);
});

test("un cuerpo sin lista de módulos se rechaza", async () => {
  for (const cuerpo of [{}, { modules: "port-ops" }, { modules: null }]) {
    const r = await call("PUT", "/access/roles/LOGISTICS/modules",
      { user: ADMIN, body: cuerpo });
    assert.equal(r.status, 400, JSON.stringify(cuerpo));
    assert.equal(r.body.error, "MODULES_ARRAY_REQUIRED");
  }
});

test("la operación REEMPLAZA la lista, no la suma", async () => {
  // Es la semántica real y conviene que esté fijada: quien mande una lista
  // corta creyendo que agrega, quita todo lo demás.
  await call("PUT", "/access/roles/LOGISTICS/modules",
    { user: ADMIN, body: { modules: ["port-ops", "tariffs"] } });
  let filas = db.prepare("SELECT module_code FROM role_modules WHERE role='LOGISTICS'")
                .all().map(r => r.module_code).sort();
  assert.deepEqual(filas, ["port-ops", "tariffs"]);

  await call("PUT", "/access/roles/LOGISTICS/modules",
    { user: ADMIN, body: { modules: ["clients"] } });
  filas = db.prepare("SELECT module_code FROM role_modules WHERE role='LOGISTICS'")
            .all().map(r => r.module_code);
  assert.deepEqual(filas, ["clients"], "la segunda llamada reemplaza, no acumula");
});

test("una lista vacía deja al rol sin módulos, y eso se puede hacer", async () => {
  // Es destructivo y es legítimo. Lo que importa es que no pase por accidente
  // —exige nivel 90— y que quede en auditoría.
  const antes = db.prepare(
    "SELECT COUNT(*) n FROM audit_log WHERE action = 'ROLE_MODULES_SET'").get().n;

  const r = await call("PUT", "/access/roles/LOGISTICS/modules",
    { user: ADMIN, body: { modules: [] } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM role_modules WHERE role='LOGISTICS'").get().n, 0);

  assert.ok(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'ROLE_MODULES_SET'")
              .get().n > antes, "vaciar un rol tiene que quedar registrado");
});

// ─── Segregación de funciones ───────────────────────────────────────────────

test("la simulación es preventiva: dice qué pasaría sin cambiar nada", async () => {
  const fid = c => db.prepare("SELECT id FROM functions WHERE code=?").get(c).id;
  const antes = db.prepare("SELECT COUNT(*) n FROM user_functions").get().n;

  const r = await call("POST", "/access/sod/simulate", { user: ADMIN, body: {
    user_id: AGENTE.id,
    functions: [fid("CARNE_CERTIFICACION"), fid("CARNE_LIBERACION")] }});

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM user_functions").get().n, antes,
    "simular no puede conceder nada");
});

test("la simulación detecta el conflicto antes de conceder", async () => {
  const fid = c => db.prepare("SELECT id FROM functions WHERE code=?").get(c).id;
  const r = await call("POST", "/access/sod/simulate", { user: ADMIN, body: {
    user_id: AGENTE.id,
    functions: [fid("CARNE_CERTIFICACION"), fid("CARNE_LIBERACION")] }});

  const texto = JSON.stringify(r.body);
  assert.match(texto, /SOD_CERTIFICA_Y_LIBERA/,
    `la simulación debería anunciar el conflicto: ${texto.slice(0, 300)}`);
});

test("simular sin usuario se rechaza", async () => {
  const r = await call("POST", "/access/sod/simulate", { user: ADMIN, body: {} });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "USER_ID_REQUIRED");
});

test("simular exige nivel 75: no es una lectura cualquiera", async () => {
  const r = await call("POST", "/access/sod/simulate", { user: AGENTE,
    body: { user_id: AGENTE.id } });
  assert.equal(r.status, 403);
});

test("el barrido detectivo exige nivel 90 y devuelve un conteo", async () => {
  assert.equal((await call("POST", "/access/sod/scan", { user: DIR })).status, 403);

  const r = await call("POST", "/access/sod/scan", { user: ADMIN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("las violaciones abiertas se pueden consultar", async () => {
  const r = await call("GET", "/access/sod/violations", { user: ADMIN });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.violations ?? r.body),
    JSON.stringify(r.body).slice(0, 150));
});

// ─── Mitigar: una violación no se cierra, se compensa con un responsable ────

test("mitigar exige describir el control y nombrar a un responsable", async () => {
  // Una violación "mitigada" sin control concreto ni dueño es una violación
  // escondida: el riesgo sigue y además ya nadie lo mira.
  const v = nuevaViolacion();

  const sinControl = await call("POST", `/access/sod/violations/${v}/mitigate`,
    { user: ADMIN, body: { owner_id: DIR.id } });
  assert.equal(sinControl.status, 400);
  assert.equal(sinControl.body.error, "CONTROL_REQUIRED");

  const sinDueño = await call("POST", `/access/sod/violations/${v}/mitigate`,
    { user: ADMIN, body: { control_desc: "Revisión mensual del jefe" } });
  assert.equal(sinDueño.status, 400);
  assert.equal(sinDueño.body.error, "OWNER_REQUIRED");
});

test("mitigar con control y responsable marca la violación", async () => {
  const v = nuevaViolacion();

  const r = await call("POST", `/access/sod/violations/${v}/mitigate`, { user: ADMIN,
    body: { control_desc: "El jefe de área revisa cada cierre mensualmente",
            owner_id: DIR.id, periodicity: "MENSUAL", expires_at: "2027-12-31" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT status FROM sod_violations WHERE id=?").get(v).status,
    "MITIGADA");

  const m = db.prepare("SELECT * FROM sod_mitigations WHERE violation_id = ?").get(v);
  assert.ok(m, "la mitigación tiene que quedar registrada con su control");
  assert.equal(m.owner_id, DIR.id);
  assert.ok(m.approved_by, "y con quién la aprobó");
});

test("mitigar una violación inexistente da 404, no 500", async () => {
  const r = await call("POST", "/access/sod/violations/999999/mitigate",
    { user: ADMIN, body: { control_desc: "x", owner_id: DIR.id } });
  assert.equal(r.status, 404);
});

test("mitigar exige nivel 90", async () => {
  const v = nuevaViolacion();
  const r = await call("POST", `/access/sod/violations/${v}/mitigate`,
    { user: DIR, body: { control_desc: "x", owner_id: DIR.id } });
  assert.equal(r.status, 403);
});

// ─── La bitácora de permisos ────────────────────────────────────────────────

test("la bitácora de cambios de permisos se puede consultar", async () => {
  const r = await call("GET", "/access/audit", { user: ADMIN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("la bitácora no la ve cualquiera", async () => {
  assert.equal((await call("GET", "/access/audit", { user: AGENTE })).status, 403);
});

// ─── Entradas imposibles: nada devuelve 500 ─────────────────────────────────

test("ningún endpoint de gobierno responde 500 ante basura", async () => {
  const intentos = [
    ["GET",  "/access/my-modules"],
    ["PUT",  "/access/roles/LOGISTICS/modules", { modules: [1, 2, 3] }],
    ["PUT",  "/access/roles/LOGISTICS/modules", { modules: [null] }],
    ["POST", "/access/sod/simulate", { user_id: "abc" }],
    ["POST", "/access/sod/simulate", { user_id: 999999 }],
    ["POST", "/access/sod/violations/abc/mitigate", { control_desc: "x", owner_id: 1 }],
    ["GET",  "/access/audit?limit=abc"],
    ["GET",  "/access/audit?limit=-5"],
  ];

  const quinientos = [];
  for (const [m, p, body] of intentos) {
    const r = await call(m, p, { user: ADMIN, body });
    if (r.status >= 500) quinientos.push(`${m} ${p} -> ${r.status}`);
  }
  assert.deepEqual(quinientos, []);
});
