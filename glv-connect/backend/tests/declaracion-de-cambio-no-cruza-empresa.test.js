"use strict";
// GOS-203 · La declaración de cambio de una empresa, desde la otra.
//
// POR QUÉ PESA ESTA TABLA
//
// Tercera de la lista de 31 que midió GOS-200, y la primera que no es un dato
// interno: una declaración de cambio es lo que se le responde al Banco de la
// República por las divisas de una exportación. Declarar la de otra empresa es
// afirmar ante el regulador que esa empresa reintegró lo que no reintegró, con
// el nombre de un intermediario del mercado cambiario y una referencia bancaria
// que no son suyos. Y REABRIR una ya declarada le deshace a la otra empresa un
// trámite cerrado.
//
// EL MÉTODO, QUE ES LO QUE ESTOS TRES CICLOS ENSEÑARON
//
// Leer el código no alcanza: en GOS-201 me dio la respuesta equivocada en las
// dos direcciones —una tabla parecía tener un hueco y no lo tenía, y mi prueba
// parecía medir y no medía—. Así que esto ejercita las tres escrituras que
// reciben un id por la petición, cada rechazo viene con la prueba de que la
// misma operación hecha por la DUEÑA sí funciona, y el resultado se mide después
// quitando el filtro a propósito.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-fx-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/fx-declarations");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'FXB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('FXB', 'Exportadora del Caribe', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  for (const m of ["finance", "management"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(id, m);
  }
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("fx_de_a", ORG_A);
const DE_B = usuario("fx_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/fx", router);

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

// Una declaración abierta de A. El numeral se lee del catálogo del sistema y no
// se escribe de memoria: la lista es cerrada y el servicio la valida.
async function declaracionDeA() {
  const numeral = db.prepare(
    "SELECT code FROM fx_numerals WHERE active = 1 ORDER BY code LIMIT 1").get().code;
  const r = await call("POST", "/fx", DE_A, {
    currency: "USD", amount: 125_000, numeral,
    export_declaration: `DEX-${++seq}-${Date.now()}`,
    export_declaration_date: "2026-12-01" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}

test("la empresa B no declara el reintegro de una exportación de A", async () => {
  const id = await declaracionDeA();

  const ajena = await call("POST", `/fx/${id}/declarar`, DE_B, {
    reintegro_at: "2026-12-05", imc_name: "Banco de otra empresa",
    bank_reference: "REF-AJENA", exchange_rate: 4100 });
  assert.notEqual(ajena.status, 200,
    "la empresa B declaró el reintegro de una exportación de A: eso afirma " +
    "ante el Banco de la República que A reintegró divisas, con un " +
    "intermediario y una referencia bancaria que no son suyos. Respuesta: " +
    JSON.stringify(ajena.body));

  const sigue = db.prepare(
    "SELECT status FROM fx_declarations WHERE id = ?").get(id).status;
  assert.equal(sigue, "PENDIENTE",
    "y el rechazo tiene que ser ANTES de cambiar el estado: quedó en " + sigue);

  // La misma operación, hecha por A, SÍ funciona. Sin esto el rechazo de arriba
  // podría venir de un campo que falta y la prueba diría «aislado» sin haber
  // medido el alcance ni una vez: me pasó en la prueba del fondo de caja menor.
  const propia = await call("POST", `/fx/${id}/declarar`, DE_A, {
    reintegro_at: "2026-12-05", imc_name: "Bancolombia",
    bank_reference: "REF-PROPIA", exchange_rate: 4100 });
  assert.equal(propia.status, 200,
    "la dueña tiene que poder declararla, o esta prueba no mide el alcance: " +
    JSON.stringify(propia.body));
});

test("la empresa B no marca «no aplica» ni reabre una declaración de A", async () => {
  const id = await declaracionDeA();

  const noAplica = await call("POST", `/fx/${id}/no-aplica`, DE_B,
    { reason: "No aplica, dice la otra empresa" });
  assert.notEqual(noAplica.status, 200,
    "B marcó como «no aplica» una declaración de A: así desaparece del " +
    "pendiente de reintegro de A sin que A lo sepa. Respuesta: " +
    JSON.stringify(noAplica.body));

  // A la cierra de verdad, y después B intenta reabrirla.
  const propia = await call("POST", `/fx/${id}/no-aplica`, DE_A,
    { reason: "Operación sin reintegro de divisas" });
  assert.equal(propia.status, 200,
    "la dueña sí la cierra, o lo de arriba no mide el alcance: " +
    JSON.stringify(propia.body));

  const reabre = await call("POST", `/fx/${id}/reabrir`, DE_B,
    { reason: "Reabierta desde otra empresa" });
  assert.notEqual(reabre.status, 200,
    "B reabrió un trámite cambiario que A ya había cerrado. Respuesta: " +
    JSON.stringify(reabre.body));

  const estado = db.prepare(
    "SELECT status FROM fx_declarations WHERE id = ?").get(id).status;
  assert.notEqual(estado, "PENDIENTE",
    "y el rechazo es antes de tocar el estado: A la había cerrado y quedó en " +
    estado);
});

test("la declaración de A no aparece en la lista ni en el pendiente de B", async () => {
  const id = await declaracionDeA();

  const propia = await call("GET", "/fx", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const suyas = propia.body.declaraciones ?? propia.body.declarations ?? [];
  assert.ok(suyas.some(d => d.id === id),
    "la dueña la ve en su lista, o lo de abajo no mide nada: " +
    JSON.stringify(propia.body));

  const ajena = await call("GET", "/fx", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const vistas = ajena.body.declaraciones ?? ajena.body.declarations ?? [];
  assert.ok(!vistas.some(d => d.id === id),
    "desde B se vio una declaración de cambio de A, con su número de DEX y su " +
    "monto en divisas: " + JSON.stringify(vistas));

  const pend = await call("GET", "/fx/pendientes", DE_B);
  assert.equal(pend.status, 200, JSON.stringify(pend.body));
  const pendientes = pend.body.pendientes ?? pend.body.declaraciones ?? [];
  assert.ok(!pendientes.some(d => d.id === id),
    "y tampoco en el pendiente de reintegro, que es el que avisa de un plazo " +
    "por vencer ante el regulador: " + JSON.stringify(pendientes));
});
