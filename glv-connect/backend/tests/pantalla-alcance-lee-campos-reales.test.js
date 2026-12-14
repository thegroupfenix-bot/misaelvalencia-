"use strict";
// GOS-173 · La pantalla del alcance de datos lee campos reales.
//
// LO QUE MÁS IMPORTA DE ESTE ARCHIVO
//
// `origen` tiene CINCO valores —CONCEDIDO, NIVEL, NIVEL_TRAS_VENCER,
// SIN_USUARIO, SUPER_ADMIN— y la pantalla decide con uno de ellos si muestra el
// botón de revocar: solo se revoca lo CONCEDIDO, porque un alcance que sale del
// rol o del superusuario no se quita por ahí.
//
// Escribí «CONCESION» y el botón NUNCA habría aparecido. La pantalla mostraría
// la tabla y no habría forma de quitar nada: el endpoint de revocar seguiría sin
// camino, que es justo lo que esta pantalla viene a resolver. Un campo mal leído
// deja una columna en blanco; un VALOR mal leído deja un botón que no existe.
//
// Por eso acá se afirman los valores, no solo los nombres.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-alcance";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const H = require("./helpers/func-harness");
const C = require("./helpers/campos-de-pantalla");
const db = H.db;
const ds = require("../services/dataScope");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const JEFE = H.seed("alc_jefe", "SUPER_ADMIN");
// Un DIRECTOR y no un superusuario: a un superusuario el servicio le da TODAS
// por su rol, con origen SUPER_ADMIN, así que una concesión no se vería. La
// prueba necesita a alguien cuyo alcance SÍ dependa de lo que se le conceda.
const SUBALTERNO = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('alc_sub','x','DIRECTOR','Subalterno','as@t.glv',1,?)`)
  .run(GLV).lastInsertRowid;

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "AlcanceDeDatos.jsx");

// `s` es un módulo con su alcance, `h` una fila del historial, `v` una
// concesión vigente, `u` una persona, `a` un alcance del desplegable.
const RECORRE = ["s", "h", "v", "u", "a"];

const PROPIOS = [
  "datos", "error", "scopes", "history", "granted", "users", "ok",
  // Claves de la lista de opciones que la pantalla arma.
  "t",
];

describe("La pantalla del alcance lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 10,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: JEFE.token };
  const { anotar, vistas } = C.anotador();

  // Una concesión por la ruta real, con su motivo —el servidor lo exige—.
  const dado = await call("POST", "/data-scope/grant", { ...t, body: {
    userId: SUBALTERNO, moduleCode: "finance", scope: "AREA",
    validUntil: "2030-12-31", reason: "Cubre el área mientras el jefe viaja" } });
  assert.equal(dado.status, 200, JSON.stringify(dado.body));

  const suyo = await call("GET", `/data-scope/of/${SUBALTERNO}`, t);
  assert.equal(suyo.status, 200, JSON.stringify(suyo.body));
  (suyo.body.scopes || []).forEach(anotar);
  (suyo.body.history || []).forEach(anotar);
  assert.ok((suyo.body.history || []).length > 0,
    "el historial no puede venir vacío después de conceder: es el rastro de " +
    "quién concedió qué");

  const vigentes = await call("GET", "/data-scope/granted", t);
  assert.equal(vigentes.status, 200, JSON.stringify(vigentes.body));
  const filas = vigentes.body.granted || [];
  assert.ok(filas.length > 0,
    `las concesiones vigentes no pueden venir vacías: ` +
    JSON.stringify(vigentes.body).slice(0, 200));
  filas.forEach(anotar);

  const gente = await call("GET", "/users", t);
  (Array.isArray(gente.body) ? gente.body : []).forEach(anotar);

  assert.ok(vistas.size > 15,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron lo creado y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("el alcance de datos", faltan,
              "tests/pantalla-alcance-lee-campos-reales.test.js"));
});

test("el VALOR de `origen` es el que la pantalla compara", async () => {
  // La afirmación que justifica el archivo. La pantalla muestra el botón de
  // revocar solo cuando `origen === "CONCEDIDO"`, así que ese valor exacto es
  // la diferencia entre un botón que existe y uno que no.
  const t = { token: JEFE.token };

  await call("POST", "/data-scope/grant", { ...t, body: {
    userId: SUBALTERNO, moduleCode: "operations", scope: "TODAS",
    reason: "Reemplazo del jefe de operaciones" } });

  const suyo = await call("GET", `/data-scope/of/${SUBALTERNO}`, t);
  const operaciones = (suyo.body.scopes || [])
    .find(s => s.module_code === "operations");
  assert.ok(operaciones, JSON.stringify(suyo.body).slice(0, 250));
  assert.equal(operaciones.origen, "CONCEDIDO",
    `el origen de una concesión es «CONCEDIDO». Escribí «CONCESION» en la ` +
    `pantalla y el botón de revocar nunca habría aparecido: ` +
    JSON.stringify(operaciones));

  // Y los otros valores existen, así que la comparación de la pantalla tiene
  // que ser por el exacto y no por «algo que empiece por CONCE».
  const propio = ds.alcanceDe({ id: SUBALTERNO, role: "DIRECTOR" }, "clientes");
  assert.ok(["NIVEL", "NIVEL_TRAS_VENCER"].includes(propio.origen),
    `un módulo sin concesión sale del NIVEL del rol: ${JSON.stringify(propio)}`);

  const superusuario = ds.alcanceDe({ id: JEFE.id, role: "SUPER_ADMIN" }, "finance");
  assert.equal(superusuario.origen, "SUPER_ADMIN");
  assert.equal(superusuario.scope, "TODAS",
    "un superusuario ve TODAS por su rol, y eso NO se revoca por esta " +
    "pantalla: por eso el botón depende del origen y no del alcance");
});

test("sin motivo no se concede, y lo exige el SERVIDOR", async () => {
  // La pantalla lo exige antes de intentar, pero la guarda de verdad está en el
  // servidor: si solo estuviera en la pantalla, una llamada directa pasaría y
  // quedaría una concesión de acceso a datos que nadie puede explicar.
  const r = await call("POST", "/data-scope/grant", { token: JEFE.token, body: {
    userId: SUBALTERNO, moduleCode: "finance", scope: "TODAS" } });

  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.error, "MOTIVO_REQUERIDO", JSON.stringify(r.body));
});

test("un alcance inválido se rechaza con la lista de los válidos", async () => {
  // La pantalla ofrece los tres en un desplegable, así que este camino solo se
  // alcanza por API. Se afirma porque la lista de válidos es lo que la pantalla
  // mostraría si alguna vez cambia y el desplegable se queda atrás.
  const r = await call("POST", "/data-scope/grant", { token: JEFE.token, body: {
    userId: SUBALTERNO, moduleCode: "finance", scope: "LO_QUE_SEA",
    reason: "x" } });

  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.error, "ALCANCE_INVALIDO");
  assert.deepEqual(r.body.valid, ["PROPIAS", "AREA", "TODAS"],
    "los tres alcances del servicio, en su orden: la pantalla los ofrece en " +
    "este mismo orden porque es de menos a más");
});

test("revocar quita la concesión y el alcance vuelve al del rol", async () => {
  // Que el botón exista no sirve si no cambia nada. Esta prueba ata lo que la
  // pantalla ofrece a la consecuencia: al revocar, el origen deja de ser
  // CONCEDIDO y el alcance vuelve a salir del nivel.
  // `operations` y no `clientes`: los módulos CON alcance de datos son solo
  // `finance` y `operations` —los de `UMBRAL_POR_MODULO`—, y la respuesta de
  // `/of/:userId` solo mapea esos. Usé `clientes` y la concesión se guardó
  // quedando INVISIBLE en la respuesta, así que la prueba comparaba contra
  // `undefined`.
  //
  // La pantalla ya lo evita: su desplegable de módulos sale de esa misma
  // respuesta, así que solo ofrece los dos que el motor consulta. Lo que la API
  // sí permite es conceder alcance para un módulo que nadie consulta, o sea una
  // escritura sin efecto. Queda anotado en docs/COLA_DE_TRABAJO.md.
  const t = { token: JEFE.token };
  await call("POST", "/data-scope/grant", { ...t, body: {
    userId: SUBALTERNO, moduleCode: "operations", scope: "TODAS",
    reason: "Prueba de revocación" } });

  const antes = await call("GET", `/data-scope/of/${SUBALTERNO}`, t);
  const conConcesion = (antes.body.scopes || [])
    .find(s => s.module_code === "operations");
  assert.equal(conConcesion?.origen, "CONCEDIDO", JSON.stringify(conConcesion));

  const quita = await call("POST", "/data-scope/revoke", { ...t, body: {
    userId: SUBALTERNO, moduleCode: "operations" } });
  assert.equal(quita.status, 200, JSON.stringify(quita.body));

  const despues = await call("GET", `/data-scope/of/${SUBALTERNO}`, t);
  const sinConcesion = (despues.body.scopes || [])
    .find(s => s.module_code === "operations");
  assert.notEqual(sinConcesion?.origen, "CONCEDIDO",
    `revocar tiene que quitar la concesión: ${JSON.stringify(sinConcesion)}`);
});

});
