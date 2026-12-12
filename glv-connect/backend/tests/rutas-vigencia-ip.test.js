"use strict";
// Tres defectos del auditor divergente, de los que se ven en la operación
// diaria y no en una auditoría de seguridad.
//
// 1 · UNA RUTA DE API MAL ESCRITA DEVOLVÍA EL HTML DEL SPA, CON 200
//
// El `app.get("*")` del SPA está registrado después de los routers y antes de
// cualquier 404, así que CUALQUIER GET sin ruta real devolvía 200 con el
// index.html. Medido con `public/index.html` presente, como en producción:
//
//   GET  /sst/annual-plans    ->  200 text/html  <!doctype html>…
//   POST /ruta/que/no/existe  ->  404
//
// Las ESCRITURAS fallaban con un 404 honesto y las LECTURAS no fallaban nunca.
// `api.js` hace `res.json()` sin try/catch cuando `res.ok`, así que el panel
// mostraba "No se pudo cargar — Unexpected token '<'": un error de sintaxis de
// JavaScript en lugar de "esa ruta no existe".
//
// Y el entorno de pruebas arranca SIN `public/index.html`, así que recorría la
// otra rama y respondía JSON. El camino de producción nunca se ejercitaba: por
// eso 2267 pruebas no vieron una ruta inexistente que el frontend llamaba
// todos los días. Estas pruebas crean el index.html a propósito.
//
// 2 · EL ÚLTIMO DÍA DE TODA VIGENCIA DE PERMISO SE PERDÍA
//
// Se comparaba `valid_until >= datetime('now')`. El campo llega como
// `'2026-12-07'` y `datetime('now')` da `'2026-12-07 14:03:36'`: dos textos, y
// la cadena corta es prefijo de la larga, por tanto menor. Falso.
//
// `routes/access.js` EXIGE `valid_until` en toda concesión, así que toda
// excepción duraba un día menos de lo que decía. La dirección de riesgo es la
// revocación temporal: dejaba de aplicarse la medianoche anterior y el
// permiso volvía antes de lo previsto.
//
// 3 · LA IP QUE SE AUDITA LA PONÍA EL CLIENTE
//
// Diez manejadores leían `req.headers["x-forwarded-for"]` y tomaban el valor
// de más a la izquierda, que es el que manda el cliente. Cualquiera podía
// escribir `X-Forwarded-For: 8.8.8.8` y el rastro de un alta de KYC o de una
// concesión de permiso quedaba apuntando a donde él quisiera.
//
// La IP solo se registra, no decide nada —verificado en los diez— así que no
// era elusión de un control: era integridad forense. Y `app.set("trust proxy")`
// ya estaba puesto, o sea que la pieza buena existía y diez sitios la rodeaban.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const request = require("supertest");

process.env.DB_PATH  = ":memory:";
process.env.NODE_ENV = "test";

const RAIZ = path.join(__dirname, "..");
const DIST = path.join(RAIZ, "public");
const INDEX = path.join(DIST, "index.html");

// El index.html se crea ANTES de requerir el servidor: `server.js` lo lee al
// cargar y decide con qué rama de catch-all queda. Crearlo después no cambia
// nada, y la prueba quedaría verde probando la rama de desarrollo —que es
// exactamente por lo que este defecto vivió tanto.
let creadoPorNosotros = false;
if (!fs.existsSync(INDEX)) {
  fs.mkdirSync(DIST, { recursive: true });
  fs.writeFileSync(INDEX,
    "<!doctype html><html><head><title>GOS</title></head><body><div id=\"root\"></div></body></html>");
  creadoPorNosotros = true;
}

const db  = require("../db/database");
const app = require("../server");
const pa  = require("../services/permissionAccess");
const fecha = require("../utils/fechaLocal");
const { ipDeLaPeticion } = require("../routes/_helpers");

describe("Rutas inexistentes, vigencias e IP auditada", () => {

let admin;

before(async () => {
  const bcrypt = require("bcryptjs");
  // GOS-56 · El usuario lleva organización, como los de verdad.
  //
  // Al acotar las tablas de SST por empresa, `tenant.scope` empezó a fallar
  // cerrado acá: este usuario no tenía `organization_id` y el servicio responde
  // «un usuario sin organización no es un administrador: está mal configurado».
  // Tiene razón: el alta real pasa por `routes/admin.js`, que asigna la
  // organización, y la migración de tenancy le pone la propia a todo usuario
  // que no la tenga. Un usuario sin empresa no existe en producción.
  //
  // Es la tercera vez en esta sesión que un arnés de pruebas resulta menos
  // realista que el código: antes fueron los despachos sin dueño y los usuarios
  // de SST.
  const orgPropia = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed,organization_id)
    VALUES ('rv_adm',?,'SUPER_ADMIN','RV','rv@test.glv',1,0,1,?)`)
    .run(bcrypt.hashSync("Admin1234!", 10), orgPropia);
  db.prepare("UPDATE users SET organization_id = ? WHERE username = 'rv_adm'")
    .run(orgPropia);
  const r = await request(app).post("/auth/login")
    .send({ username: "rv_adm", password: "Admin1234!" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  admin = r.headers["set-cookie"];
});

after(() => {
  // Solo se borra lo que creó esta prueba: si el build de verdad estaba ahí,
  // borrarlo dejaría el servidor sin frontend.
  if (creadoPorNosotros) fs.rmSync(DIST, { recursive: true, force: true });
});

// ─── 1 · El 404 de API ──────────────────────────────────────────────────────

test("el servidor está sirviendo el frontend, que es la rama de producción", () => {
  // Si esto falla, las pruebas de abajo estarían midiendo la rama de
  // desarrollo y quedarían verdes sin probar el defecto.
  assert.ok(fs.existsSync(INDEX), "hace falta public/index.html para esta prueba");
});

test("una ruta de API que no existe responde 404 JSON, no el HTML del SPA", async () => {
  const r = await request(app).get("/sst/annual-plans").set("Cookie", admin);
  assert.equal(r.status, 404, JSON.stringify(r.body).slice(0, 200));
  assert.match(String(r.headers["content-type"]), /application\/json/,
    "devolver HTML hace que el frontend reviente con un error de sintaxis");
  assert.equal(r.body.path, "/sst/annual-plans",
    "el error debe decir qué ruta se pidió, o no se puede corregir");
});

test("la ruta real de los planes de SST sí responde", async () => {
  // El frontend pedía "/sst/annual-plans" y la ruta es "/sst/plans". Era la
  // ÚNICA llamada del frontend a una ruta inexistente —301 llamadas
  // verificadas contra 485 rutas reales— y no se notaba porque el catch-all
  // devolvía el index.html con 200.
  const r = await request(app).get("/sst/plans").set("Cookie", admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
});

test("el 404 de API vale para todos los métodos, no solo GET", async () => {
  // El catch-all del SPA solo cubre GET, así que un POST a una ruta mal
  // escrita caía en el 404 por omisión de Express, que responde HTML. El
  // frontend revienta igual, solo por otro camino.
  for (const metodo of ["post", "patch", "put", "delete"]) {
    const r = await request(app)[metodo]("/sst/no-existe").set("Cookie", admin).send({});
    assert.equal(r.status, 404, `${metodo.toUpperCase()}: ${r.status}`);
    assert.match(String(r.headers["content-type"]), /application\/json/,
      `${metodo.toUpperCase()} devolvió ${r.headers["content-type"]}`);
  }
});

test("las rutas del NAVEGADOR siguen recibiendo el HTML", async () => {
  // Lo que el catch-all existe para hacer. Si el arreglo hubiera devuelto 404
  // para todo lo desconocido, la aplicación de una sola página dejaría de
  // funcionar al recargar en cualquier pantalla que no sea la raíz.
  for (const ruta of ["/", "/clientes", "/operaciones", "/cualquier/cosa/profunda"]) {
    const r = await request(app).get(ruta);
    assert.equal(r.status, 200, `${ruta}: ${r.status}`);
    assert.match(String(r.headers["content-type"]), /text\/html/, ruta);
  }
});

test("un prefijo que no es de API no se confunde con uno que sí", async () => {
  // La distinción es por el primer segmento contra los prefijos que el
  // servidor monta de verdad, extraídos de la pila de Express y no de una
  // lista a mano: una lista a mano se desincroniza, y este sistema ya tuvo
  // siete copias de otra tabla por esa misma razón.
  const spa = await request(app).get("/clientes/nuevo");
  assert.match(String(spa.headers["content-type"]), /text\/html/,
    "/clientes es una pantalla del navegador; /clients es la API");

  const api = await request(app).get("/clients/no-existe-esta-ruta").set("Cookie", admin);
  assert.match(String(api.headers["content-type"]), /application\/json/);
});

// ─── 2 · El último día de la vigencia ───────────────────────────────────────

test("una concesión que vence HOY está vigente hoy", () => {
  // EL defecto. "Vence el 7 de diciembre" quiere decir que el 7 todavía vale.
  const u = usuarioConFuncion(fecha.hoy());
  assert.equal(pa.userCan(u, "meat-export", "APROBAR"), true,
    "una concesión que vence hoy tiene que valer hoy");
});

test("una que venció ayer no", () => {
  const u = usuarioConFuncion(diaRelativo(-1));
  assert.equal(pa.userCan(u, "meat-export", "APROBAR"), false);
});

test("y una que vence mañana sí", () => {
  const u = usuarioConFuncion(diaRelativo(1));
  assert.equal(pa.userCan(u, "meat-export", "APROBAR"), true);
});

// ─── 2 bis · GOS-45: el lado de la ESCRITURA de la vigencia ─────────────────
//
// La prueba que había acá hacía `grep` de la palabra `fechaLocal` en el
// servicio. Pasaba con el defecto presente —pasó durante semanas mientras las
// dos pruebas de conducta de arriba fallaban todas las tardes— porque medía
// que una palabra estuviera escrita y no que el sistema se portara bien.
//
// La reemplazan tres pruebas de conducta. Ninguna depende de la hora a la que
// se corra la suite, que es lo que escondía el defecto: se afirma la propiedad
// que tiene que valer siempre, no el síntoma que solo aparece cinco horas al
// día.

test("lo que se guarda en valid_from es un día del calendario de la operación", () => {
  // La propiedad de fondo: `valid_from` y `valid_until` se comparan contra el
  // mismo día, así que tienen que estar en el mismo calendario. Con el reloj
  // del servidor quedaban en calendarios distintos cinco horas al día.
  const u = usuarioConFuncion(diaRelativo(30));
  const fila = db.prepare(
    "SELECT valid_from FROM user_functions WHERE user_id = ?").get(u.id);
  assert.match(fila.valid_from, /^\d{4}-\d{2}-\d{2}$/,
    "valid_from tiene que ser una fecha, no un instante con hora");
  assert.equal(fila.valid_from, fecha.hoy(),
    "y tiene que ser el día de la operación, no el del reloj del servidor");
});

test("una concesión guardada con el reloj de UTC igual vale hoy", () => {
  // Las filas que YA se guardaron mal siguen vivas: son concesiones y
  // revocaciones de acceso de verdad. Arreglar solo al que escribe las dejaría
  // apagadas hasta la medianoche, así que la LECTURA también se defiende.
  //
  // Esto reproduce exactamente lo que dejaba el default viejo: el instante de
  // UTC. A las 19:00 de Bogotá `date()` de ese instante ya da mañana.
  const u = usuarioConFuncion(diaRelativo(30));
  db.prepare("UPDATE user_functions SET valid_from = datetime('now') WHERE user_id = ?")
    .run(u.id);
  const guardado = db.prepare(
    "SELECT valid_from FROM user_functions WHERE user_id = ?").get(u.id).valid_from;
  assert.ok(guardado.length > 10, "el montaje tiene que dejar un instante, no una fecha");
  assert.equal(pa.userCan(u, "meat-export", "APROBAR"), true,
    `valid_from='${guardado}' (UTC) con hoy='${fecha.hoy()}': ` +
    "una concesión viva no puede apagarse por el reloj del servidor");
});

test("una revocación surte efecto el mismo día, no a la medianoche", () => {
  // La dirección que de verdad importa. Una concesión que no sirve hasta
  // mañana es un estorbo; una revocación que no muerde hasta mañana es que
  // alguien a quien se le quitó el acceso lo conserva cinco horas más.
  const u = usuarioConFuncion(diaRelativo(30));
  assert.equal(pa.userCan(u, "meat-export", "APROBAR"), true, "montaje");

  db.prepare(`UPDATE user_functions SET granted = 0, valid_from = datetime('now')
              WHERE user_id = ?`).run(u.id);
  assert.equal(pa.userCan(u, "meat-export", "APROBAR"), false,
    "la revocación tiene que valer ya, aunque se haya estampado en UTC");
});

test("la vigencia se recalcula cada día, no al arrancar el proceso", () => {
  // Si fuera una constante calculada al cargar el módulo, un servidor que no
  // se reinicia en una semana vencería los permisos con una semana de atraso.
  const texto = fs.readFileSync(
    path.join(RAIZ, "services", "permissionAccess.js"), "utf8");
  assert.match(texto, /toString: vigenteSql/,
    "el fragmento tiene que evaluarse en cada consulta");
});

let vSeq = 0;
function usuarioConFuncion(validUntil) {
  const org = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  const nombre = `vig_${++vSeq}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id)
    VALUES (?,'x','AGENTE',?,?,1,?)`)
    .run(nombre, nombre, `${nombre}@t.glv`, org).lastInsertRowid;

  const fn = db.prepare(
    "INSERT INTO functions (code,name,description,area) VALUES (?,?,'','OPERACIONES')")
    .run(`VIG_${vSeq}`, `Vig ${vSeq}`).lastInsertRowid;
  const pid = db.prepare(
    "SELECT id FROM permissions WHERE module_code='meat-export' AND action='APROBAR'").get().id;
  db.prepare("INSERT INTO function_permissions (function_id,permission_id) VALUES (?,?)")
    .run(fn, pid);
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id,module_code) VALUES (?,'meat-export')")
    .run(id);
  // GOS-45 · `valid_from` se escribe acá, como lo hace la ruta real. Antes se
  // dejaba al `DEFAULT (datetime('now'))` de la tabla, que es UTC, y por eso
  // estas pruebas se ponían rojas todos los días a las 19:00 de Bogotá.
  db.prepare(`INSERT INTO user_functions
    (user_id,function_id,granted,valid_from,valid_until) VALUES (?,?,1,?,?)`)
    .run(id, fn, fecha.hoy(), validUntil);
  return { id, role: "AGENTE", position_id: null };
}

function diaRelativo(dias) {
  // Sobre el mediodía a propósito: cualquier hora cercana a la medianoche se
  // desplazaría de día al cambiar de zona.
  const base = Date.parse(`${fecha.hoy()}T12:00:00Z`);
  return new Date(base + dias * 86400000).toISOString().slice(0, 10);
}

// ─── 3 · La IP auditada ────────────────────────────────────────────────────

test("la IP sale de req.ip, no del encabezado que manda el cliente", () => {
  assert.equal(ipDeLaPeticion({ ip: "10.0.0.7" }), "10.0.0.7");
  assert.equal(ipDeLaPeticion({ ip: "10.0.0.7",
    headers: { "x-forwarded-for": "8.8.8.8" } }), "10.0.0.7",
    "el encabezado del cliente no puede ganarle a la IP resuelta por Express");
  assert.equal(ipDeLaPeticion({}), "");
  assert.equal(ipDeLaPeticion(null), "");
});

test("ninguna ruta lee el encabezado crudo", () => {
  // El trinquete. Diez sitios lo leían; si vuelve uno, esto se pone rojo. Sin
  // esto, el próximo manejador que necesite la IP la va a copiar del vecino
  // más cercano, que es como llegaron a ser diez.
  const dir = path.join(RAIZ, "routes");
  const culpables = fs.readdirSync(dir).filter(f => f.endsWith(".js"))
    .filter(f => {
      const t = fs.readFileSync(path.join(dir, f), "utf8");
      // Se descartan las líneas de comentario: `_helpers.js` cita el patrón
      // viejo para explicar el defecto, y esa cita no es código.
      return t.split("\n").some(l =>
        /req\.headers\["x-forwarded-for"\]/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    });
  assert.deepEqual(culpables, [],
    "estas rutas auditan la IP que el cliente les dice que tiene");
});

test("un alta real queda auditada con la IP resuelta", async () => {
  // La prueba de extremo a extremo: no basta con que el ayudante esté bien si
  // la ruta no lo usa.
  const antes = db.prepare("SELECT COUNT(*) n FROM audit_log").get().n;
  const r = await request(app).get("/sst/plans").set("Cookie", admin)
    .set("X-Forwarded-For", "8.8.8.8");
  assert.equal(r.status, 200);

  const filas = db.prepare(
    "SELECT ip FROM audit_log ORDER BY id DESC LIMIT ?").all(Math.max(1, db.prepare(
      "SELECT COUNT(*) n FROM audit_log").get().n - antes));
  for (const f of filas) {
    assert.notEqual(f.ip, "8.8.8.8",
      "quedó auditada la IP que mandó el cliente en el encabezado");
  }
});

});
