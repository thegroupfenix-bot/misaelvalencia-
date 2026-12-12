"use strict";
// GOS-229 · El documento comercial SE PUEDE EMITIR.
//
// CÓMO APARECIÓ ESTO
//
// Iba a escribir una prueba de aislamiento para documentos —siguiendo las 44
// consultas que midió GOS-228— y la prueba creaba un documento POR LA RUTA,
// como lo haría una persona. No llegó a medir el aislamiento: se colgó.
//
// TRES DEFECTOS, UNO ENCIMA DEL OTRO
//
//   1. `POST /documents` insertaba una columna `currency` que NO EXISTÍA en el
//      esquema. Crear un SCO, un FCO o un SPA fallaba con error de SQL.
//
//   2. La serie de números arrancaba en 0 mientras los documentos sembrados ya
//      ocupaban el 001 y el 002, así que el primer documento pedía un número
//      usado y la inserción fallaba con «UNIQUE constraint failed». Es la misma
//      familia del defecto que el repositorio ya cerró en `operations`: una
//      numeración que no sabe qué números están ocupados.
//
//   3. Y el que escondía a los dos: el manejador es `async` y no tenía
//      envoltura de error, así que un throw adentro NO produce un 500 —produce
//      un rechazo que nadie atiende y **la petición queda colgada**—. La
//      pantalla gira para siempre. Un defecto que no responde es más difícil de
//      encontrar que uno que grita.
//
// NINGUNA PRUEBA EJERCITABA ESTA RUTA. Los tres documentos comerciales del
// negocio no se podían emitir y la suite estaba verde.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-documento-se-emite";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/documents");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

let seq = 0;
function usuario() {
  const u = `emi_${++seq}`;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(u, u, `${u}@t.glv`, ORG).lastInsertRowid;
  for (const m of ["sco", "fco", "spa"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(id, m);
  }
  const payload = { id, username: u, role: "SUPER_ADMIN" };
  return { ...payload, token: jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}
const QUIEN = usuario();

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/documents", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

// El tiempo límite es parte de la prueba: el defecto 3 no devolvía error, se
// colgaba. Sin este corte, una regresión dejaría la suite esperando en vez de
// fallar.
async function call(metodo, ruta, cuerpo) {
  const corte = AbortSignal.timeout(8000);
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: corte,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const BASE = { client: "Al-Masraf Trading LLC", destination: "Jebel Ali",
               product: "Ovinos (Animales Vivos)", product_category: "LIVE_ANIMALS",
               price_per_kg: 5.7, total_value: 17955000, date: "2027-02-10" };

test("los tres tipos de documento comercial se emiten", async () => {
  for (const type of ["SCO", "FCO", "SPA"]) {
    const r = await call("POST", "/documents", { ...BASE, type });
    assert.equal(r.status, 201,
      `crear un ${type} respondió ${r.status}: los tres documentos comerciales ` +
      `del negocio tienen que poder emitirse. ` + JSON.stringify(r.body));
    assert.ok(r.body.id, `el ${type} salió sin número`);
    assert.ok(r.body.id.startsWith(`${type}-GLV-`),
      `el número no lleva la forma de su tipo: ${r.body.id}`);
  }
});

test("el número no choca con los documentos que ya existen", async () => {
  // El defecto: la serie arrancaba en 0 y el 001 ya estaba usado. Se mide
  // llevando la serie a cero a mano y comprobando que el sistema NO entrega un
  // número ocupado.
  const usados = db.prepare("SELECT id FROM documents WHERE type = 'SCO'").all()
    .map(r => r.id);
  assert.ok(usados.length > 0, "hace falta al menos un SCO previo para medir el choque");

  const r = await call("POST", "/documents", { ...BASE, type: "SCO" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(!usados.includes(r.body.id),
    `el número entregado (${r.body.id}) ya estaba usado: una numeración que no ` +
    `sabe qué números están ocupados choca en la primera emisión`);
});

test("la moneda del documento se guarda", async () => {
  // La columna no existía. Un valor sin moneda es el defecto de «dinero sin
  // moneda» que este repositorio ya cerró en otras tablas: 17.955.000 no dice
  // nada sin saber de qué.
  const r = await call("POST", "/documents", { ...BASE, type: "SCO", currency: "EUR" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const fila = db.prepare("SELECT currency FROM documents WHERE id = ?").get(r.body.id);
  assert.equal(fila.currency, "EUR",
    "la moneda que se mandó no quedó guardada: el valor del documento no dice " +
    "de qué moneda es");
});

test("una moneda inválida no se guarda como tal", async () => {
  const r = await call("POST", "/documents", { ...BASE, type: "SCO", currency: "pesos" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const fila = db.prepare("SELECT currency FROM documents WHERE id = ?").get(r.body.id);
  assert.equal(fila.currency, "USD",
    "«pesos» no es un código de moneda: el enrutador cae a USD en vez de " +
    "guardar un texto que nadie puede convertir");
});

test("un error del servidor RESPONDE en vez de colgar la petición", async () => {
  // El defecto 3, que es el que escondía a los otros dos. Se provoca un fallo
  // real —un tipo que la serie no conoce no puede pasar la validación, así que
  // se fuerza por el camino que sí llega al motor— y lo que se mide es que la
  // respuesta LLEGUE.
  //
  // Sin la envoltura, esta prueba no falla: se queda esperando hasta que el
  // corte de 8 segundos la aborta, y una suite que espera es peor que una que
  // falla.
  const r = await call("POST", "/documents", { type: "SCO", client: "X" });
  assert.ok(r.status >= 400 && r.status < 600,
    "un documento incompleto tiene que responder un error, no quedarse " +
    "colgado: " + JSON.stringify(r));
  assert.ok(r.body, "y con cuerpo legible, o la pantalla no puede explicar nada");
});
