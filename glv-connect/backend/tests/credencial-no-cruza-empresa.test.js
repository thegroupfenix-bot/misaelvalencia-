"use strict";
// GOS-202 · La credencial profesional, vista desde la otra empresa.
//
// POR QUÉ PESA ESTA TABLA
//
// `prof_credentials` es la segunda de la lista de 31 que midió GOS-200, y pesa
// porque no es un dato administrativo: una credencial VERIFICADA es lo que
// habilita a firmar un dictamen veterinario, y una vencida BLOQUEA al
// profesional. Quien pueda verificar la credencial de otra empresa está
// decidiendo quién firma allá; quien pueda darla de baja está bloqueando a un
// profesional ajeno en plena operación.
//
// Y una credencial verificada por quien no debía no vale ante la autoridad
// sanitaria del país de destino: el embarque PARECERÍA tener dictamen y no lo
// tendría, que es lo que se descubre en el puerto de llegada.
//
// LO QUE MIDE, Y POR QUÉ NO ME FÍO DE HABER LEÍDO EL CÓDIGO
//
// Leí las nueve consultas de `services/credentials.js` y seis filtran con el
// ayudante del sistema. Eso no es una medición: en GOS-201 leer el código me
// dio la respuesta equivocada en las DOS direcciones —una tabla parecía tener
// un hueco y no lo tenía, y mi prueba parecía medir y no medía—. Esto ejercita
// las dos escrituras que reciben un id de la petición.
//
// Y CADA RECHAZO VIENE CON SU PERMISO: se afirma también que la misma operación
// hecha por quien SÍ corresponde funciona. Sin eso, un rechazo por un campo que
// falta se leería como aislamiento, que es el defecto que acabo de cometer en
// la prueba del fondo de caja menor.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-credencial-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/credentials");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'CRDB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CRDB', 'Sanidad del Caribe', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org, rol = "SUPER_ADMIN") {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, org)
    .lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'management')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

// El veterinario de A, su jefe en A —que es quien puede verificarle la
// credencial, porque nadie verifica la propia— y el jefe de B, que es el que no
// debería poder.
const VET_A = usuario("cred_vet_a", ORG_A, "VETERINARIO");
const JEFE_A = usuario("cred_jefe_a", ORG_A);
const JEFE_B = usuario("cred_jefe_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/credenciales", router);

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

// Una credencial del veterinario de A, registrada por él mismo —la propia no
// exige la puerta alta— y por tanto SIN verificar todavía.
async function credencialDeA() {
  const r = await call("POST", "/credenciales", VET_A, {
    kind: "TARJETA_PROFESIONAL", title: "Médico Veterinario",
    number: `TP-${++seq}-${Date.now()}`, issued_by: "COMVEZCOL",
    valid_until: "2030-12-31" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id;
}

test("el jefe de B no verifica la credencial de un veterinario de A", async () => {
  const id = await credencialDeA();

  const ajeno = await call("POST", `/credenciales/${id}/verificar`, JEFE_B,
    { note: "Verificada desde otra empresa" });
  assert.notEqual(ajeno.status, 200,
    "el jefe de B verificó la credencial de un veterinario de A: verificar es " +
    "responder por ella, y desde ese momento habilita a FIRMAR un dictamen. " +
    "Respuesta: " + JSON.stringify(ajeno.body));

  // Y la misma operación, hecha por el jefe de A, SÍ funciona. Sin esto el
  // rechazo de arriba podría ser por cualquier otra cosa —un permiso, un campo—
  // y la prueba diría «aislado» sin haber medido el alcance.
  const propio = await call("POST", `/credenciales/${id}/verificar`, JEFE_A,
    { note: "Tarjeta cotejada contra el registro" });
  assert.equal(propio.status, 200,
    "el jefe de A tiene que poder verificarla, o esta prueba no mide el " +
    "alcance: " + JSON.stringify(propio.body));

  const fila = db.prepare(
    "SELECT verified_by FROM prof_credentials WHERE id = ?").get(id);
  assert.equal(fila.verified_by, JEFE_A.id,
    "y queda registrado quién respondió por ella, que es de su empresa");
});

test("el jefe de B no da de baja la credencial de un veterinario de A", async () => {
  const id = await credencialDeA();

  const ajeno = await call("POST", `/credenciales/${id}/baja`, JEFE_B,
    // `reason`, no `motivo`: cuarto nombre de campo que escribo de memoria hoy,
    // y el cuarto que atrapa la afirmación de que lo legítimo SÍ funciona.
    { reason: "Baja desde otra empresa" });
  assert.notEqual(ajeno.status, 200,
    "el jefe de B dio de baja la credencial de un veterinario de A: eso lo " +
    "BLOQUEA para firmar en plena operación, desde otra empresa del grupo. " +
    "Respuesta: " + JSON.stringify(ajeno.body));

  const sigue = db.prepare(
    "SELECT active FROM prof_credentials WHERE id = ?").get(id);
  assert.equal(sigue.active, 1,
    "y el rechazo tiene que ser ANTES de desactivarla");

  const propio = await call("POST", `/credenciales/${id}/baja`, JEFE_A,
    { reason: "Reemplazada por la tarjeta nueva" });
  assert.equal(propio.status, 200,
    "el jefe de A sí puede darla de baja, o esta prueba no mide el alcance: " +
    JSON.stringify(propio.body));
});

test("la credencial de A no aparece en la consulta de la persona desde B", async () => {
  const id = await credencialDeA();
  void id;

  // `GET /credenciales/de/:userId` —o su equivalente— no debe contestar con las
  // credenciales de alguien de otra empresa: traen número de tarjeta y entidad
  // que la expidió, que son datos de la persona.
  // EL JEFE DE A PRIMERO, y sin `if`. Mi primera versión envolvía las dos
  // comprobaciones en `if (status === 200)`, así que si la ruta hubiera
  // contestado 404 —o si hubiera cambiado de nombre— la prueba no habría
  // afirmado NADA y seguiría verde. Es la misma trampa del `?? 0` del saldo del
  // anticipo: un respaldo que convierte «no medí» en «medí y salió bien».
  const propio = await call("GET", `/credenciales/de/${VET_A.id}`, JEFE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
  const suyas = propio.body.credenciales ?? propio.body.credentials ?? [];
  assert.ok(suyas.length > 0,
    "el jefe de A tiene que ver las credenciales de su veterinario, o lo de " +
    "abajo no mide nada: " + JSON.stringify(propio.body));
  assert.ok(suyas.some(c => c.number),
    "y traen el número de la tarjeta, que es el dato de la persona que no " +
    "debe cruzar: " + JSON.stringify(suyas[0]));

  const ajeno = await call("GET", `/credenciales/de/${VET_A.id}`, JEFE_B);
  const vistas = ajeno.status === 200
    ? (ajeno.body.credenciales ?? ajeno.body.credentials ?? []) : [];
  assert.equal(vistas.length, 0,
    "desde B se vieron las credenciales de alguien de A, con número de " +
    "tarjeta y entidad que la expidió: " + JSON.stringify(ajeno.body));
});
