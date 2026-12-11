"use strict";
// GOS-221 · La historia de ciclo de vida de un cliente, vista desde la otra
// empresa.
//
// POR QUÉ ESTA PRUEBA EXISTE
//
// Siguiendo el repaso de las tablas con columna de empresa fuera del registro,
// la siguiente por lo que pesa era `audit_log`: la bitácora. Las rutas de
// `routes/audit.js` la acotan bien desde GOS-47 —con el alcance derivado del
// actor y las filas viejas excluidas a propósito—, pero `audit_log` se consulta
// desde otro sitio: `GET /clients/:id/lifecycle-history`.
//
// Esa consulta filtraba **solo por cliente**, y entregaba `ts`, `username`,
// `action`, la **IP** y el nombre del actor. O sea: la empresa B leía quién de
// la empresa A archivó, reactivó o marcó como duplicado a un cliente, cuándo y
// desde qué dirección. No es un dato comercial, es **vigilancia del personal
// de otra empresa**, y sale de la tabla que justamente existe para que nadie
// pueda negar lo que hizo.
//
// Lo que hace que valga la pena: la columna de empresa YA estaba en la fila. La
// bitácora se escribe acotada. Esta lectura, que vive en otro archivo, no
// heredó el filtro — el mismo defecto de «la regla escrita dos veces» de
// GOS-220, ahora entre dos archivos en vez de entre dos funciones vecinas.
//
// La prueba mide CONDUCTA: ejerce la ruta con el token de cada empresa.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-historia-cliente";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/clients");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'HCB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('HCB', 'Portuaria del Sinú', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'clients')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("hist_de_a", ORG_A);
const DE_B = usuario("hist_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/clients", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// El maestro de clientes NO tiene columna de empresa: un cliente del grupo es
// de las tres. Eso no está en discusión acá —queda como pregunta abierta—; lo
// que se mide es la BITÁCORA del cliente, que sí tiene la columna y la llena.
let CLIENTE;
before(() => {
  // LOS NOMBRES REALES, leídos del esquema: `type` y `name` son NOT NULL, la
  // razón social va en `company` y el NIT en `tax_id`. Mi primera versión usaba
  // `company_name`, `nit` y `email`, y el gancho `before` murió con un error de
  // SQL — que es la forma barata de enterarse, pero es la cuarta vez hoy que
  // escribo un nombre de columna de memoria.
  CLIENTE = db.prepare(`INSERT INTO clients
    (type, name, company, tax_id, email, glv_code, active, created_at)
    VALUES ('EMPRESA',?,?,?,?,?,1,datetime('now'))`)
    .run("Importadora del Caribe", "Importadora del Caribe SAS",
         `900${Date.now() % 1e6}`, "hist@t.glv", `CLI-HIST-${Date.now()}`)
    .lastInsertRowid;
});

function bitacoraDe(org, accion, ip) {
  db.prepare(`INSERT INTO audit_log
    (ts, username, action, client_id, ip, organization_id)
    VALUES (datetime('now'), ?, ?, ?, ?, ?)`)
    .run(org === ORG_A ? DE_A.username : DE_B.username, accion, CLIENTE, ip, org);
}

test("la empresa B no ve quién de A archivó al cliente, ni desde qué IP", async () => {
  bitacoraDe(ORG_A, "LIFECYCLE_ARCHIVED", "10.0.0.7");

  const propia = await call("GET", `/clients/${CLIENTE}/lifecycle-history`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.history.some(h => h.username === DE_A.username),
    "la dueña de la bitácora la ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", `/clients/${CLIENTE}/lifecycle-history`, DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.history.some(h => h.username === DE_A.username),
    "la empresa B leyó quién de la empresa A tocó al cliente: eso es vigilancia " +
    "del personal ajeno, y sale de la tabla que existe para que nadie pueda " +
    "negar lo que hizo");
  assert.ok(!JSON.stringify(ajena.body.history).includes("10.0.0.7"),
    "vino la IP desde la que trabajó alguien de otra empresa");
});

test("acotar no es apagar: cada empresa sigue viendo su propia historia", async () => {
  // Lo más fácil para pasar la prueba de arriba es devolver la historia vacía
  // siempre. Esto vuelve medición a la otra.
  bitacoraDe(ORG_B, "LIFECYCLE_REACTIVATED", "10.0.0.9");

  const deB = await call("GET", `/clients/${CLIENTE}/lifecycle-history`, DE_B);
  assert.equal(deB.status, 200, JSON.stringify(deB.body));
  assert.ok(deB.body.history.some(h => h.username === DE_B.username
      && h.action === "LIFECYCLE_REACTIVATED"),
    "la empresa B perdió su propia historia: el filtro acota, no apaga");

  const deA = await call("GET", `/clients/${CLIENTE}/lifecycle-history`, DE_A);
  assert.ok(deA.body.history.some(h => h.username === DE_A.username),
    "la empresa A perdió su propia historia");
  assert.ok(!deA.body.history.some(h => h.username === DE_B.username),
    "y tampoco debe ver la de B: el cruce es en las dos direcciones");
});

test("la pantalla de KYC tampoco entrega la bitácora ajena", async () => {
  // EL NOMBRE REAL del campo, leído del enrutador: `audit_trail`, no
  // `auditEvents` como se llama la variable adentro. Mi primera versión leía el
  // nombre de la variable y la prueba murió con «undefined.some» — quinta vez
  // hoy que escribo un nombre de memoria, y quinta vez que lo atrapa el
  // contrato en vez de yo.
  //
  // La MISMA fuga vivía en `GET /:id/kyc-data`: 50 eventos con usuario, acción
  // e IP. Si la prueba hubiera cubierto solo la historia de ciclo de vida, la
  // segunda copia habría seguido abierta — que es exactamente el defecto que
  // este ciclo encontró.
  bitacoraDe(ORG_A, "LIFECYCLE_DUPLICATE", "10.0.0.11");

  const propia = await call("GET", `/clients/${CLIENTE}/kyc-data`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.audit_trail.some(e => e.username === DE_A.username),
    "la dueña ve su bitácora en KYC, o esta prueba no mide el cruce");

  const ajena = await call("GET", `/clients/${CLIENTE}/kyc-data`, DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.audit_trail.some(e => e.username === DE_A.username),
    "la pantalla de KYC entregó la bitácora de otra empresa");
  assert.ok(!JSON.stringify(ajena.body.audit_trail).includes("10.0.0.11"),
    "vino la IP de alguien de otra empresa por la pantalla de KYC");
});

test("el cliente se entrega igual, porque el maestro es del grupo", async () => {
  // Deliberado y escrito: si mañana se decide que el maestro de clientes se
  // separa por empresa, esta afirmación es la que hay que cambiar, y entonces
  // se verá que la decisión existió.
  const ajena = await call("GET", `/clients/${CLIENTE}/lifecycle-history`, DE_B);
  assert.equal(ajena.status, 200);
  assert.equal(ajena.body.client.id, CLIENTE,
    "el maestro de clientes no tiene columna de empresa: hoy es del grupo");
});
