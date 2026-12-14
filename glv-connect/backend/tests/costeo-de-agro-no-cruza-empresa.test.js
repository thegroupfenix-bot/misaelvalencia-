"use strict";
// GOS-220 · El costeo de agronegocios, visto desde la otra empresa.
//
// POR QUÉ ESTA PRUEBA EXISTE
//
// Quedan 22 tablas con columna de organización FUERA del registro que vigila el
// detector de fugas. Medí cuántas marcas levanta cada una al registrarla, y
// `agro_costings` fue la más pequeña de las que pesan: nueve marcas, un solo
// archivo de rutas.
//
// LO QUE PESA: un costeo de agro es la estructura de costo de un negocio —FOB,
// flete, seguro, tributos, puerto, almacenaje, merma, margen y precio de venta
// por tonelada—. Que otra empresa del grupo lo lea es que conozca su margen.
// No es un dato operativo: es con lo que se compite.
//
// La ESCRITURA ya estampaba la empresa desde GOS-130. Las dos LECTURAS —la
// lista y el detalle por número— no la filtraban, así que la columna estaba
// llena y no decidía nada. Una columna que se escribe y no se consulta es la
// peor de las dos formas de este defecto: parece resuelto.
//
// Y ESTA PRUEBA MIDE LA CONDUCTA, no la forma del código: dice que B no ve el
// margen de A. El detector dice que la consulta menciona el alcance. Las dos
// hacen falta —ya hubo pruebas en este repositorio que pasaban afirmando lo
// contrario de la realidad porque leían el archivo en vez de ejercer la ruta—.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-costeo-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/agro");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'AGB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('AGB', 'Agro del Caribe', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'agro')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("agro_de_a", ORG_A);
const DE_B = usuario("agro_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/agro", router);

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

// El costeo se GUARDA recalculado por el motor —el enrutador no confía en las
// cifras del cliente—, así que el cuerpo tiene que traer lo que el motor pide.
async function costeoDe(quien) {
  const r = await call("POST", "/agro/costings", quien, {
    incoterm: "CIF", quantity_t: 1_000,
    fobUsdT: 400, freightUsdT: 60, insurancePct: 0.5,
    trm: 4_200, tariffPct: 5, vatPct: 19, marginPct: 12,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.id, "sin número no hay qué pedirle desde la otra empresa");
  return { id: r.body.id, code: r.body.costing_code };
}

test("el costeo de una empresa no aparece en la lista de la otra", async () => {
  const mio = await costeoDe(DE_A);

  const propia = await call("GET", "/agro/costings", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.costings.some(c => c.id === mio.id),
    "la dueña lo ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/agro/costings", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.costings.some(c => c.id === mio.id),
    "el costeo de una empresa del grupo apareció en la lista de otra: ahí está " +
    "su margen y su estructura de costo, que es con lo que compite");
});

test("la empresa B no puede abrir el costeo de A por su número", async () => {
  const mio = await costeoDe(DE_A);

  const propia = await call("GET", `/agro/costings/${mio.id}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.costing, "la dueña lo abre, o no hay cruce que medir");

  const ajena = await call("GET", `/agro/costings/${mio.id}`, DE_B);
  assert.equal(ajena.status, 404, "el costeo ajeno se abrió con su número: " +
    JSON.stringify(ajena.body));
});

test("las líneas del costeo ajeno tampoco se entregan", async () => {
  const mio = await costeoDe(DE_A);

  // Las líneas son el desglose: cuánto de puerto, cuánto de merma, cuánto de
  // financiero. Negar la cabecera y entregar el desglose sería negar el nombre
  // del secreto y dar el secreto.
  const ajena = await call("GET", `/agro/costings/${mio.id}`, DE_B);
  assert.equal(ajena.status, 404, JSON.stringify(ajena.body));
  assert.equal(ajena.body?.lines, undefined,
    "vino el desglose del costeo ajeno dentro de una respuesta de rechazo");
});

test("negar lo ajeno no es negar todo: el propio sigue abriéndose", async () => {
  // La forma más fácil de pasar las tres pruebas de arriba es devolver 404
  // siempre. Esta las vuelve una medición: el filtro acota, no apaga.
  const deA = await costeoDe(DE_A);
  const deB = await costeoDe(DE_B);

  const a = await call("GET", `/agro/costings/${deA.id}`, DE_A);
  const b = await call("GET", `/agro/costings/${deB.id}`, DE_B);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(a.body.costing.id, deA.id);
  assert.equal(b.body.costing.id, deB.id);
});
