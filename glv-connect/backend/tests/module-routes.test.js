"use strict";
// Las ocho rutas que faltaban — alcance, autenticación y eje de acciones.
//
// La auditoría del 2026-12-07 encontró ocho módulos con esquema, lógica y
// pruebas que pasaban, y ninguna ruta HTTP: no se podían usar desde la
// aplicación. Estas pruebas verifican lo que esa auditoría no podía dar por
// supuesto: que cada endpoint existe, que no responde a quien no está
// autenticado, y que exige el permiso correcto del eje de acciones.
//
// No repiten la lógica de negocio, que ya está probada en los módulos. Prueban
// el cableado, que es lo que estaba roto.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-module-routes";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");

const ROUTERS = {
  "/operations-spine": require("../routes/operations-spine"),
  "/meat-export":      require("../routes/meat-export"),
  "/einvoicing":       require("../routes/einvoicing"),
  "/control-tower":    require("../routes/control-tower"),
  "/doc-support":      require("../routes/doc-support"),
  "/management":       require("../routes/management-core"),
  "/agro":             require("../routes/agro"),
  "/livestock":        require("../routes/livestock"),
};

// Los usuarios de prueba llevan organización. Desde que las tablas con
// alcance la exigen, un usuario sin organización no ve nada —falla cerrado a
// propósito—, así que sin esto la prueba de cableado estaría midiendo el
// alcance en lugar de las rutas.
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

function seedUser(username, role, orgId = ORG) {
  db.prepare(`INSERT OR IGNORE INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(username, role, username, `${username}@test.local`, orgId);
  db.prepare("UPDATE users SET organization_id = ? WHERE username = ?").run(orgId, username);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(username).id;
}
const tok = (id, username, role) =>
  jwt.sign({ id, username, role }, process.env.JWT_SECRET, { expiresIn: "1h" });

const ADMIN = tok(seedUser("r_admin", "SUPER_ADMIN"), "r_admin", "SUPER_ADMIN");
// Un usuario sin cargo ni funciones: no debería poder ver nada de estos
// módulos nuevos, porque el eje de acciones concede, no hereda.
const NADIE = tok(seedUser("r_nadie", "AGENTE"), "r_nadie", "AGENTE");

const app = express();
app.use(express.json());
app.use(cookieParser());
for (const [path, router] of Object.entries(ROUTERS)) app.use(path, router);

let server, base;
before(() => new Promise(r => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      // La autenticación es solo por cookie a propósito: el middleware
      // rechaza Bearer para no reabrir la superficie de XSS que las cookies
      // httpOnly cerraron. La prueba respeta esa decisión en lugar de
      // sortearla.
      ...(token ? { Cookie: `glv_token=${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* algunas respuestas no traen cuerpo */ }
  return { status: res.status, body: json };
}

// Un endpoint de lectura por módulo, que es lo que el gerente abre primero.
const LECTURAS = [
  ["/operations-spine/overview",     "operations-spine"],
  ["/operations-spine/stages",       "operations-spine"],
  ["/operations-spine/",             "operations-spine"],
  ["/meat-export/catalog",           "meat-export"],
  ["/meat-export/catalog/summary",   "meat-export"],
  ["/meat-export/schemes",           "meat-export"],
  ["/meat-export/plants",            "meat-export"],
  ["/einvoicing/",                   "einvoicing"],
  ["/einvoicing/resolutions",        "einvoicing"],
  ["/einvoicing/monitor/stuck",      "einvoicing"],
  ["/control-tower/dispatches",      "control-tower"],
  ["/control-tower/advances",        "control-tower"],
  ["/control-tower/issues",          "control-tower"],
  ["/control-tower/rndc/queue",      "control-tower"],
  ["/doc-support/templates",         "doc-support"],
  ["/doc-support/monitor/reprints",  "doc-support"],
  ["/management/documents",          "management"],
  ["/management/audits",             "management"],
  ["/management/findings/overview",  "management"],
  ["/management/indicators",         "management"],
  ["/agro/products",                 "agro"],
  ["/agro/presentations",            "agro"],
  ["/agro/costings",                 "agro"],
  ["/agro/price-index",              "agro"],
  ["/livestock/species",             "livestock"],
  ["/livestock/authorities",         "livestock"],
  ["/livestock/lots",                "livestock"],
];

// ─── Alcance: el defecto que estas rutas corrigen ────────────────────────────

test("los ocho módulos responden; ninguno queda sin ruta", async () => {
  const sinRuta = [];
  for (const [path] of LECTURAS) {
    const r = await call("GET", path, { token: ADMIN });
    if (r.status === 404 && !r.body?.error) sinRuta.push(path);
  }
  assert.deepEqual(sinRuta, [], "estos endpoints no existen");
});

test("cada lectura devuelve ok con un super usuario", async () => {
  const fallos = [];
  for (const [path] of LECTURAS) {
    const r = await call("GET", path, { token: ADMIN });
    if (r.status !== 200 || r.body?.ok !== true) {
      fallos.push(`${path} -> ${r.status} ${JSON.stringify(r.body)?.slice(0, 120)}`);
    }
  }
  assert.deepEqual(fallos, []);
});

// ─── Autenticación ───────────────────────────────────────────────────────────

test("sin token ninguna ruta responde con datos", async () => {
  const abiertas = [];
  for (const [path] of LECTURAS) {
    const r = await call("GET", path);
    if (r.status !== 401) abiertas.push(`${path} -> ${r.status}`);
  }
  assert.deepEqual(abiertas, [], "estas rutas responden sin autenticación");
});

test("un token inválido no pasa", async () => {
  for (const path of ["/operations-spine/overview", "/meat-export/catalog", "/einvoicing/"]) {
    const r = await call("GET", path, { token: "no-es-un-token" });
    assert.equal(r.status, 401, path);
  }
});

test("un token en la cabecera Authorization no sirve, y eso es deliberado", async () => {
  // Aceptar Bearer desde JavaScript reabriría el XSS que la cookie httpOnly
  // cierra. Si alguien cambia el middleware para aceptarlo, esta prueba lo
  // delata.
  const res = await fetch(`${base}/meat-export/catalog`, {
    headers: { Authorization: `Bearer ${ADMIN}` },
  });
  assert.equal(res.status, 401);
});

test("las escrituras también exigen token", async () => {
  const ESCRITURAS = [
    ["POST", "/operations-spine/"],
    ["POST", "/meat-export/certificates"],
    ["POST", "/meat-export/plants"],
    ["POST", "/einvoicing/"],
    ["POST", "/control-tower/rndc/enqueue"],
    ["POST", "/doc-support/issue"],
    ["POST", "/management/indicators/1/record"],
    ["POST", "/agro/costing"],
    ["POST", "/livestock/capacity"],
  ];
  for (const [m, path] of ESCRITURAS) {
    const r = await call(m, path, { body: {} });
    assert.equal(r.status, 401, `${m} ${path}`);
  }
});

// ─── Eje de acciones ─────────────────────────────────────────────────────────

test("sin configuración de funciones el sistema cae al nivel del rol, a propósito", async () => {
  // Es compatibilidad hacia atrás deliberada: mientras ningún cargo tenga
  // funciones asignadas, el sistema concede por nivel de rol como antes. Si
  // no fuera así, activar el eje de acciones dejaría a todo el mundo fuera de
  // golpe. Conviene que esté escrito, porque es la diferencia entre "no tiene
  // permiso" y "el sistema todavía no está configurado".
  const sinConfig = db.prepare("SELECT 1 FROM position_functions LIMIT 1").get();
  assert.equal(sinConfig, undefined, "la base de prueba no debería traer cargos configurados");

  const r = await call("GET", "/meat-export/catalog", { token: NADIE });
  assert.equal(r.status, 200, "en modo compatibilidad un AGENTE ve el catálogo");
});

test("con el eje de acciones activo, quien no tiene la función recibe 403", async () => {
  // El usuario tiene que estar BAJO el eje para que el eje lo gobierne. Se le
  // asigna un cargo sin la función que se pide.
  //
  // No basta con que exista una fila de funciones en otro usuario: esa era
  // justamente la conducta defectuosa, donde configurar a uno dejaba sin
  // accesos a todos los demás.
  const pos = db.prepare(
    "INSERT INTO positions (code, name, active) VALUES ('P_PRUEBA','Cargo de prueba',1)").run();
  const fn = db.prepare("SELECT id FROM functions WHERE code = 'CARNE_CATALOGO'").get().id;
  db.prepare("INSERT INTO position_functions (position_id, function_id) VALUES (?,?)")
    .run(pos.lastInsertRowid, fn);

  const otroCargo = db.prepare(
    "INSERT INTO positions (code, name, active) VALUES ('P_OTRO','Otro cargo',1)")
    .run().lastInsertRowid;
  const antes = db.prepare("SELECT position_id FROM users WHERE id = ?").get(
    db.prepare("SELECT id FROM users WHERE username='r_nadie'").get().id).position_id;
  const nadieId = db.prepare("SELECT id FROM users WHERE username='r_nadie'").get().id;
  db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(otroCargo, nadieId);

  try {
    const r = await call("GET", "/meat-export/catalog", { token: NADIE });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /meat-export\.VER/);

    const l = await call("POST", "/meat-export/release", { token: NADIE, body: {} });
    assert.equal(l.status, 403);
    assert.match(l.body.error, /meat-export\.APROBAR/);
  } finally {
    db.prepare("UPDATE users SET position_id = ? WHERE id = ?").run(antes, nadieId);
    db.prepare("DELETE FROM position_functions WHERE position_id = ?").run(pos.lastInsertRowid);
    db.prepare("DELETE FROM positions WHERE id IN (?,?)").run(pos.lastInsertRowid, otroCargo);
  }
});

test("liberar un embarque exige APROBAR, que el nivel 40 no alcanza", async () => {
  // En modo compatibilidad el nivel 40 concede VER, CREAR y EDITAR, pero
  // APROBAR y ANULAR empiezan en 70. Un agente no libera embarques.
  const r = await call("POST", "/meat-export/release", { token: NADIE, body: {} });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /meat-export\.APROBAR/);
});

test("cerrar una operación exige APROBAR", async () => {
  const r = await call("POST", "/operations-spine/1/close", { token: NADIE });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /operations-spine\.APROBAR/);
});

test("anular un soporte exige ANULAR", async () => {
  const r = await call("POST", "/doc-support/issuances/1/void", { token: NADIE, body: {} });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /doc-support\.ANULAR/);
});

// ─── Las reglas de negocio llegan intactas por HTTP ──────────────────────────

test("el catálogo de carnes llega completo por HTTP", async () => {
  const r = await call("GET", "/meat-export/catalog", { token: ADMIN });
  assert.equal(r.status, 200);
  assert.ok(r.body.products.length >= 60, `llegaron ${r.body.products.length}`);

  const especies = new Set(r.body.products.map(p => p.species));
  assert.deepEqual([...especies].sort(),
    ["BOVINO", "BUFALINO", "OVINO", "POLLO", "PORCINO"]);
});

test("la precotización de wagyu exige el grado de marmoleo por HTTP", async () => {
  const sin = await call("GET",
    "/meat-export/precheck?destination=AE&species=BOVINO&productCode=WAG_LOMO_ANCHO",
    { token: ADMIN });
  assert.equal(sin.body.ok, false);
  assert.ok(sin.body.blocking.some(b => b.code === "MARMOLEO_SIN_DECLARAR"));

  const con = await call("GET",
    "/meat-export/precheck?destination=AE&species=BOVINO&productCode=WAG_LOMO_ANCHO&marbling=8",
    { token: ADMIN });
  assert.ok(!con.body.blocking.some(b => b.code.startsWith("MARMOLEO")));
});

test("las especies en pie que llegan son las del alcance", async () => {
  const r = await call("GET", "/livestock/species", { token: ADMIN });
  const familias = new Set(r.body.species.map(s => s.code.slice(0, 3)));
  assert.deepEqual([...familias].sort(), ["BOV", "BUF", "CAP", "OVI"]);
});

test("un embarque bloqueado devuelve 409 al liberarlo, no 200", async () => {
  // Arabia exige halal y el lote no tiene ninguno: el bloqueo tiene que
  // llegar como conflicto, porque la petición estaba bien formada y lo que
  // no se puede es ejecutarla.
  const r = await call("POST", "/meat-export/release", { token: ADMIN,
    body: { destination: "SA", species: "OVINO", productCode: "OVI_CARCASA",
            lotCode: "RUTA-L1" } });

  assert.equal(r.status, 409);
  assert.equal(r.body.error, "EMBARQUE_BLOQUEADO");
  assert.ok(r.body.blocking.some(b => b.code === "CERTIFICADO_FALTANTE"));
});

test("evaluar es consulta: devuelve 200 con la lista de bloqueos", async () => {
  // A diferencia de liberar, evaluar no es una acción. Quien pregunta
  // necesita ver todos los bloqueos a la vez, no el primero.
  const r = await call("POST", "/meat-export/evaluate", { token: ADMIN,
    body: { destination: "SA", species: "OVINO", lotCode: "RUTA-L2" } });

  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.ok(Array.isArray(r.body.blocking));
  assert.ok(r.body.blocking.length >= 1);
});

test("el precheck de China bloquea por planta sin registro", async () => {
  const r = await call("GET",
    "/meat-export/precheck?destination=CN&species=POLLO&plantCode=NO_REGISTRADA",
    { token: ADMIN });

  assert.equal(r.status, 400);
  assert.equal(r.body.ok, false);
  assert.ok(r.body.blocking.some(b => b.code === "PLANTA_SIN_REGISTRO"));
});

test("el seguro no se cuenta dos veces en un precio CIF", async () => {
  // Es el defecto que se corrigió en el costeo: sumar el seguro a un precio
  // que ya lo incluye. La ruta no debe reintroducirlo.
  const cif = await call("POST", "/agro/cif", { token: ADMIN,
    body: { fobUsdT: 450, freightUsdT: 40, insurancePct: 0.5, incoterm: "CIF" } });
  assert.equal(cif.status, 200);
  assert.equal(cif.body.insurance, 0, "en CIF el seguro ya viene incluido");
  assert.equal(cif.body.freight, 0, "en CIF el flete ya viene incluido");

  const fob = await call("POST", "/agro/cif", { token: ADMIN,
    body: { fobUsdT: 450, freightUsdT: 40, insurancePct: 0.5, incoterm: "FOB" } });
  assert.ok(fob.body.insurance > 0, "en FOB falta sumar el seguro");
  assert.equal(fob.body.freight, 40);
});

test("el perfil sanitario de un país sin norma propia avisa", async () => {
  const r = await call("GET", "/livestock/profile/ZZ", { token: ADMIN });
  assert.equal(r.status, 200);
  // Cae al reglamento base europeo y lo dice en lugar de callarlo: un perfil
  // prestado presentado como propio es peor que un hueco declarado.
  assert.equal(r.body.scope, "BASE");
  assert.match(r.body.fallback_reason, /Sin perfil propio para ZZ/);
  assert.equal(r.body.country_code, "EU");
});

test("los totales de una factura se pueden previsualizar sin numerar", async () => {
  const r = await call("POST", "/einvoicing/preview", { token: ADMIN,
    body: { lines: [{ quantity: 10, unit_price: 100, tax_rate: 19 }] } });

  assert.equal(r.status, 200);
  assert.equal(r.body.subtotal, 1000);
  assert.equal(r.body.taxes, 190);
  assert.equal(r.body.total, 1190);
});

// ─── Un fallo en un módulo no tumba al servidor ──────────────────────────────

test("un identificador no numérico no revienta la ruta", async () => {
  for (const path of ["/operations-spine/abc/dossier", "/einvoicing/abc",
                      "/control-tower/dispatches/abc", "/livestock/lots/abc/mortality"]) {
    const r = await call("GET", path, { token: ADMIN });
    assert.ok(r.status < 500, `${path} devolvió ${r.status}`);
  }
});

test("un cuerpo vacío no revienta las escrituras", async () => {
  const ESCRITURAS = [
    ["/meat-export/evaluate"], ["/agro/cif"], ["/agro/costing"],
    ["/agro/check-specs"], ["/livestock/capacity"], ["/livestock/stocking"],
    ["/livestock/journey"], ["/control-tower/freight/check-floor"],
    ["/control-tower/issues/evaluate"], ["/einvoicing/preview"],
  ];
  for (const [path] of ESCRITURAS) {
    const r = await call("POST", path, { token: ADMIN, body: {} });
    assert.ok(r.status < 500, `${path} devolvió ${r.status} ${JSON.stringify(r.body)?.slice(0,100)}`);
  }
});

test("el servidor sigue respondiendo después de los errores anteriores", async () => {
  const r = await call("GET", "/meat-export/catalog/summary", { token: ADMIN });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});
