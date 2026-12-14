"use strict";
// GOS-51 · Una segunda empresa del grupo se puede crear desde la aplicación.
//
// EL HALLAZGO, QUE NO ESTABA EN NINGÚN INFORME
//
// `createOrganization`, `grantModule`, `modulesOf` y `recentDenials` estaban
// escritas, exportadas y probadas —veintiún usos entre las pruebas— y NINGUNA
// ruta las llamaba. O sea:
//
//   UNA SEGUNDA EMPRESA DEL GRUPO NO SE PODÍA CREAR DESDE LA APLICACIÓN.
//
// La organización propia se siembra en código, y cualquier otra solo se podía
// crear con SQL directo sobre la base. Lo mismo con darle módulos:
// `organization_modules` decide qué puede usar cada empresa y no había forma de
// escribirla.
//
// Eso le quitaba el sentido a tres commits seguidos: GOS-45 arregló la vigencia
// de los permisos por empresa, GOS-47 le puso dueño a la bitácora y GOS-48
// cerró la escalada de verbos. Las tres protegen una frontera entre empresas
// que no se podía crear.
//
// Lo encontró `tests/servicio-sin-camino.test.js`, el detector de funciones
// probadas e inalcanzables. No lo vio ninguna de las dos auditorías, y yo
// tampoco en seis commits de trabajo sobre multiempresa.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-organizaciones";

const db = require("../db/database");
const router = require("../routes/access");

let seq = 0;
function usuario(nombre, rol, { operador = 0, org = null } = {}) {
  const glv = org ?? db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id, platform_operator)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, glv, operador)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

// Nivel 75, que es la puerta del router de accesos, pero SIN la marca de
// operador de plataforma. Es el caso que importa: el administrador más alto de
// una empresa sigue siendo de esa empresa.
const ADMIN_DE_EMPRESA = usuario("org_admin", "SUPER_ADMIN");
const OPERADOR         = usuario("org_oper", "SUPER_ADMIN", { operador: 1 });
const AGENTE           = usuario("org_agente", "AGENTE");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/access", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("el operador de plataforma crea una empresa, y queda sin módulos", async () => {
  const r = await call("POST", "/access/organizaciones", OPERADOR, {
    code: "SPRC", name: "Sociedad Portuaria Regional de Cartagena",
    legal_name: "SPRC S.A.", tax_id: "890480181-1", country: "CO",
    kind: "OPERADOR_PORTUARIO", base_currency: "COP",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.id);

  // Sin módulos a propósito: decidir un paquete por omisión sería decidir qué
  // se vende junto y a qué precio, y eso no es una decisión técnica.
  assert.match(r.body.aviso, /SIN módulos/);
  const mods = await call("GET", `/access/organizaciones/${r.body.id}/modulos`, OPERADOR);
  assert.deepEqual(mods.body.modulos, []);

  const guardada = db.prepare("SELECT * FROM organizations WHERE code = 'SPRC'").get();
  assert.equal(guardada.name, "Sociedad Portuaria Regional de Cartagena");
  assert.equal(guardada.kind, "OPERADOR_PORTUARIO");
});

test("el administrador MÁS ALTO de una empresa no puede crear otra", async () => {
  // La prueba que de verdad importa. `ADMIN_DE_EMPRESA` es SUPER_ADMIN, o sea
  // nivel 75+, y pasa la puerta del router de accesos. Lo que NO tiene es la
  // marca de operador de plataforma.
  //
  // Lo dice el esquema, no yo: «un SUPER_ADMIN de una portuaria que alquila
  // módulos es administrador DE SU organización, y no tiene por qué ver la
  // carga de otra». Un nivel de rol no sirve para esta frontera, porque el
  // nivel más alto de una empresa sigue siendo de esa empresa.
  const r = await call("POST", "/access/organizaciones", ADMIN_DE_EMPRESA, {
    code: "AJENA", name: "Empresa que no debería poder crear",
  });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error, "SOLO_OPERADOR_DE_PLATAFORMA");
  assert.equal(db.prepare("SELECT COUNT(*) c FROM organizations WHERE code='AJENA'").get().c, 0);

  // Ni listarlas, que es el inventario de la competencia dentro del grupo.
  assert.equal((await call("GET", "/access/organizaciones", ADMIN_DE_EMPRESA)).status, 403);
  assert.equal((await call("GET", "/access/negaciones-de-alcance", ADMIN_DE_EMPRESA)).status, 403);
});

test("un agente no llega ni a la puerta del router", async () => {
  // La guarda de nivel del router sigue en pie; la de operador se suma, no
  // reemplaza.
  const r = await call("GET", "/access/organizaciones", AGENTE);
  assert.equal(r.status, 403);
});

test("un código de empresa repetido no crea una segunda", async () => {
  await call("POST", "/access/organizaciones", OPERADOR,
    { code: "SMARTA", name: "Puerto de Santa Marta" });
  const otra = await call("POST", "/access/organizaciones", OPERADOR,
    { code: "smarta", name: "Otra con el mismo código" });
  assert.equal(otra.status, 409);
  assert.equal(otra.body.error, "CODIGO_EN_USO");
  assert.equal(
    db.prepare("SELECT COUNT(*) c FROM organizations WHERE code='SMARTA'").get().c, 1,
    "el código se normaliza a mayúsculas, así que 'smarta' es el mismo");
});

test("asignar un módulo a una empresa queda con vigencia del día de la operación", async () => {
  const org = await call("POST", "/access/organizaciones", OPERADOR,
    { code: "BVTURA", name: "Sociedad Portuaria de Buenaventura" });
  assert.equal(org.status, 201);

  const algun = db.prepare("SELECT code FROM modules LIMIT 1").get();
  assert.ok(algun, "el montaje necesita al menos un módulo sembrado");

  const r = await call("POST", `/access/organizaciones/${org.body.id}/modulos`, OPERADOR,
    { module_code: algun.code, seats: 5, notes: "Piloto" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare(`SELECT * FROM organization_modules
    WHERE organization_id = ? AND module_code = ?`).get(org.body.id, algun.code);
  assert.equal(fila.status, "ACTIVO");
  assert.equal(fila.seats, 5);

  // GOS-45 · La vigencia sale del calendario de la OPERACIÓN y no del reloj del
  // servidor, que es UTC. Si no, un módulo asignado después de las 19:00 de
  // Bogotá quedaría vigente «desde mañana» y la empresa no podría usarlo.
  const fecha = require("../utils/fechaLocal");
  assert.equal(fila.valid_from, fecha.hoy(),
    "un módulo asignado hoy tiene que estar vigente hoy");
});

test("un módulo que no existe no se asigna", async () => {
  const org = db.prepare("SELECT id FROM organizations WHERE code='BVTURA'").get();
  const r = await call("POST", `/access/organizaciones/${org.id}/modulos`, OPERADOR,
    { module_code: "MODULO_INVENTADO" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "MODULO_DESCONOCIDO");
});

test("asignar a una empresa que no existe no deja la fila colgada", async () => {
  const r = await call("POST", "/access/organizaciones/999999/modulos", OPERADOR,
    { module_code: db.prepare("SELECT code FROM modules LIMIT 1").get().code });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "ORGANIZACION_INEXISTENTE");
  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM organization_modules WHERE organization_id = 999999").get().c, 0);
});

test("crear una empresa y asignarle un módulo quedan en la bitácora de permisos", async () => {
  // Es el cambio más grande que alguien puede hacer en este sistema: crea una
  // frontera de datos nueva. Tiene que quedar rastro.
  const r = await call("POST", "/access/organizaciones", OPERADOR,
    { code: "AUDITADA", name: "Empresa con rastro", reason: "Alta contractual" });
  assert.equal(r.status, 201);

  const fila = db.prepare(`SELECT * FROM permission_audit
    WHERE target_type = 'organization' AND action = 'CREATE'
    ORDER BY id DESC LIMIT 1`).get();
  assert.ok(fila, "el alta de una empresa tiene que dejar rastro");
  assert.match(String(fila.new_value || ""), /AUDITADA/);
});

test("el informe del eje de permisos se puede leer", async () => {
  // `permissionAxisReport` estaba escrita, probada y sin ruta. `registrarEje`
  // escribe en `permission_axis_usage` en CADA decisión de
  // `requirePermOrLevel`, en veinticuatro archivos de ruta, y el esquema dice
  // de esa tabla que «es el insumo para tomar la decisión» de cerrar la puerta
  // del nivel. El insumo se acumulaba y no se podía leer sin abrir la base a
  // mano, que es lo mismo que no recogerlo.
  //
  // Nivel 75 y no operador de plataforma: esto es del eje de permisos de ESTA
  // instalación, no de la frontera entre empresas. Por eso el administrador de
  // empresa SÍ lo ve.
  const r = await call("GET", "/access/eje-permisos", ADMIN_DE_EMPRESA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  for (const clave of ["soloLegado", "soloFuncion", "migrables"]) {
    assert.ok(clave in r.body,
      `el informe tiene que traer ${clave}: es la clasificación con la que se ` +
      `decide qué se rompe al cerrar la puerta del nivel`);
  }

  // Y un agente no.
  assert.equal((await call("GET", "/access/eje-permisos", AGENTE)).status, 403);
});
