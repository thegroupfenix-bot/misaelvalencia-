"use strict";
// GOS-228 · La operación comercial, vista desde la otra empresa.
//
// POR QUÉ ESTA ES LA MÁS GRAVE DE LA LISTA
//
// `operations` es la tabla del negocio: cliente, producto, cantidad, precio
// unitario, valor del embarque, valor mensual y **valor del contrato**. Es lo
// que una empresa no le muestra a otra ni dentro del mismo grupo, porque con
// eso se sabe a quién le vende, qué le vende y a cómo.
//
// LO QUE HABÍA
//
// La escritura estampa la empresa desde que existe la columna. Las lecturas NO
// la filtraban:
//
//   · la lista filtra por ALCANCE DE DATOS —si uno ve las operaciones de otros
//     agentes—, que es una pregunta distinta y no dice nada de la empresa;
//   · el detalle decide con `canViewOperation`, que devuelve «sí» a cualquier
//     director y a cualquier rol de nivel 70 o más. Sin mirar la empresa.
//
// O sea: un director de una empresa del grupo leía el valor de contrato de las
// operaciones de otra con solo pedir el número. Es la fuga más cara de las que
// quedaban, y la columna estaba llena todo el tiempo.
//
// LAS DOS COSAS SON ORTOGONALES Y SE CONSERVAN LAS DOS
//
// «De qué empresa es» y «de qué agente es» son filtros distintos: el de empresa
// es una frontera y el de agente es una concesión. El arreglo pone el de
// empresa PRIMERO y deja el otro intacto, así que nadie pierde lo que ya tenía
// dentro de su empresa.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-operaciones-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/operations");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'OPB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('OPB', 'Otra del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org, rol = "SUPER_ADMIN") {
  const u = `${nombre}_${++seq}`;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(u, rol, nombre, `${u}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'operations')")
    .run(id);
  const payload = { id, username: u, role: rol };
  return { ...payload, token: jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("op_de_a", ORG_A);
const DE_B = usuario("op_de_b", ORG_B);
// Un director de B: `canViewOperation` le decía «sí» a cualquier operación.
const DIR_B = usuario("dir_de_b", ORG_B, "CORPORATE_ADMIN");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/operations", router);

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

let cliente;
before(() => {
  cliente = db.prepare(`INSERT INTO clients
    (type, name, company, tax_id, email, glv_code, active, created_at)
    VALUES ('EMPRESA',?,?,?,?,?,1,datetime('now'))`)
    .run("Comprador del Golfo", "Comprador del Golfo LLC",
         `900${Date.now() % 1e6}`, "op@t.glv", `CLI-OP-${Date.now()}`)
    .lastInsertRowid;
});

// Una operación con VALOR DE CONTRATO, que es el dato que no se comparte.
async function operacionDe(quien) {
  const r = await call("POST", "/operations", quien, {
    product_category: "AGRO", product_detail: "Urea granulada",
    origin_country: "CO", destination_country: "DZ", incoterm: "CIF",
    currency: "USD", shipment_qty: 25000, unit_type: "TM", unit_price: 410,
    shipment_value: 10250000, monthly_value: 10250000,
    contract_value: 123000000, num_shipments: 12,
    client_id: cliente,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.id, "sin número no hay qué pedirle desde la otra empresa");
  return r.body;
}

test("la operación de una empresa no aparece en la lista de la otra", async () => {
  const mia = await operacionDe(DE_A);

  const propia = await call("GET", "/operations", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.some(o => o.id === mia.id),
    "la dueña la ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/operations", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.some(o => o.id === mia.id),
    "la operación de una empresa del grupo apareció en la lista de otra: ahí " +
    "está a quién le vende, qué le vende y a cómo");
});

test("un DIRECTOR de la otra empresa tampoco la abre por su número", async () => {
  const mia = await operacionDe(DE_A);

  const propia = await call("GET", `/operations/${mia.id}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.equal(propia.body.contract_value, 123000000,
    "la dueña ve su valor de contrato, o no hay cruce que medir");

  // ESTE es el caso que el defecto dejaba pasar: `canViewOperation` devolvía
  // «sí» a cualquier director y a cualquier nivel 70 o más, sin mirar la
  // empresa. El rango no es la frontera.
  const ajena = await call("GET", `/operations/${mia.id}`, DIR_B);
  assert.equal(ajena.status, 404,
    "un director de otra empresa del grupo leyó el valor de contrato ajeno: " +
    JSON.stringify(ajena.body));
  assert.equal(ajena.body?.contract_value, undefined,
    "y no puede venir el valor dentro de una respuesta de rechazo");
});

test("404 y no 403: el número ajeno no se distingue del inexistente", async () => {
  const mia = await operacionDe(DE_A);
  const ajena = await call("GET", `/operations/${mia.id}`, DE_B);
  const inexistente = await call("GET", "/operations/999999999", DE_B);
  assert.equal(ajena.status, inexistente.status,
    "si el ajeno respondiera 403 y el inexistente 404, la diferencia ya diría " +
    "que esa operación existe — y con el número en la mano, de quién es");
});

test("acotar no es apagar: cada empresa sigue viendo lo suyo", async () => {
  // La forma más fácil de pasar las pruebas de arriba es devolver vacío o 404
  // siempre. Esto las vuelve una medición.
  const deA = await operacionDe(DE_A);
  const deB = await operacionDe(DE_B);

  const a = await call("GET", `/operations/${deA.id}`, DE_A);
  const b = await call("GET", `/operations/${deB.id}`, DE_B);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(a.body.id, deA.id);
  assert.equal(b.body.id, deB.id);

  const listaB = await call("GET", "/operations", DE_B);
  assert.ok(listaB.body.some(o => o.id === deB.id),
    "la empresa B perdió sus propias operaciones: el filtro acota, no apaga");
});

test("el filtro de agente sigue funcionando DENTRO de la empresa", async () => {
  // «De qué empresa es» y «de qué agente es» son filtros distintos: el primero
  // es una frontera, el segundo una concesión. Arreglar el primero no puede
  // haber borrado el segundo.
  const otroDeA = usuario("op_otro_a", ORG_A, "OPERADOR");
  const mia = await operacionDe(DE_A);

  const lista = await call("GET", `/operations?agent=${DE_A.id}`, DE_A);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.ok(lista.body.every(o => o.assigned_agent === DE_A.id
                                 || o.created_by === DE_A.id),
    "el filtro por agente dejó de filtrar");
  assert.ok(lista.body.some(o => o.id === mia.id));
  void otroDeA;
});

test("la empresa B no puede CAMBIARLE EL ESTADO a la operación de A", async () => {
  // Acá la fuga era peor que leer: sin filtro de empresa, B podía pasar a
  // CANCELLED —o a SHIPPED— un embarque que no es suyo.
  const mia = await operacionDe(DE_A);
  const antes = db.prepare("SELECT status FROM operations WHERE id = ?").get(mia.id).status;

  const r = await call("PATCH", `/operations/${mia.id}/status`, DIR_B,
    { status: "CANCELLED" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare("SELECT status FROM operations WHERE id = ?").get(mia.id).status;
  assert.equal(despues, antes,
    "el estado de la operación ajena CAMBIÓ: no alcanza con responder error, " +
    "la escritura no puede haber ocurrido");

  // Y la dueña sí puede, o el arreglo apagó la función en vez de acotarla.
  const propia = await call("PATCH", `/operations/${mia.id}/status`, DE_A,
    { status: "NEGOTIATING" });
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
});

test("un usuario sin empresa no recibe operaciones de nadie", async () => {
  // La empresa va en NULO DECLARADO, no omitida.
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('op_sin_org','x','SUPER_ADMIN','Sin empresa','opso@t.glv',1,NULL)`)
    .run().lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'operations')")
    .run(id);
  const payload = { id, username: "op_sin_org", role: "SUPER_ADMIN" };
  const huerfano = { ...payload,
    token: jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" }) };

  const r = await call("GET", "/operations", huerfano);
  assert.equal(r.status, 403,
    "un usuario cuya empresa no se resuelve está mal configurado, no es un " +
    "administrador del grupo: falla cerrado, como el resto del sistema. " +
    JSON.stringify(r.body));
});
