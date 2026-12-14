"use strict";
// GOS-201 · El fondo de caja menor de una empresa, visto desde la otra.
//
// POR QUÉ ESTA PRUEBA EXISTE
//
// GOS-200 midió que hay 31 tablas con columna de organización FUERA del registro
// que el detector de fugas vigila, y dije que no afirmaría que las 31 fueran
// huecos: muchos servicios filtran a mano. `cj_funds` —el saldo de caja menor,
// la primera de la lista por lo que pesa— era una de ésas.
//
// LO QUE MEDIR DE VERDAD CAMBIÓ
//
// No era un hueco: todas sus consultas filtraban menos una, la lectura del
// saldo para el aviso de reactivación, que **se salvaba por el vecindario** —el
// fondo llegaba de un documento ya acotado—. Es el defecto que este repositorio
// cerró siete veces, y la última vez fue un comentario de más el que alejó la
// guarda.
//
// Así que lo que se hizo fue poner la convención bajo vigilancia: `cj_funds`
// entra al registro, y esa consulta deriva su filtro al lado.
//
// Y ESTA PRUEBA MIDE LA CONDUCTA, no la forma del código. El detector dice que
// la consulta menciona el alcance; esto dice que la empresa B no ve ni toca el
// dinero de A. Las dos hacen falta: ya hubo dos pruebas en este repositorio que
// pasaban afirmando lo contrario de la realidad porque leían el archivo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-fondo-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/cash-documents");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'CJB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CJB', 'Operadora del Magdalena', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'cash')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("cj_de_a", ORG_A);
const DE_B = usuario("cj_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/cash-documents", router);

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

async function fondoDe(quien, codigo) {
  const r = await call("POST", "/cash-documents/funds", quien, {
    fund_code: codigo, name: `Fondo ${codigo}`, currency: "COP",
    // EL CONTRATO REAL, leído del enrutador: `assigned_amount`, no
    // `opening_balance`. Un nombre inventado deja el fondo en cero y la prueba
    // mediría un saldo que no existe.
    assigned_amount: 2_000_000, holder_id: quien.id, area: "OPERACIONES" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.id ?? r.body.fund_id;
}

test("el fondo de una empresa no aparece en la lista de la otra", async () => {
  const codigo = `CJ-A-${Date.now()}`;
  await fondoDe(DE_A, codigo);

  const propia = await call("GET", "/cash-documents/funds", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.funds.some(f => f.fund_code === codigo),
    "la dueña lo ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/cash-documents/funds", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.funds.some(f => f.fund_code === codigo),
    "el saldo de caja menor de una empresa del grupo apareció en la lista de " +
    "otra: es plata de ella, y quien lo ve puede pedir su reposición");
});

test("la empresa B no puede cargar un gasto contra el fondo de A", async () => {
  const codigo = `CJ-A2-${Date.now()}`;
  const fondo = await fondoDe(DE_A, codigo);

  const antes = db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance;

  const gasto = {
    // EL TIPO REAL, leído del rechazo del servidor: `RECIBO_CAJA_MENOR`. Mi
    // primera versión mandaba «GASTO», que no existe, así que el rechazo de B
    // era TIPO_INVALIDO y la prueba habría dicho «aislado» sin haber medido el
    // alcance ni una vez. Lo atrapó la afirmación de que la dueña SÍ puede.
    doc_type: "RECIBO_CAJA_MENOR", fund_id: fondo, amount: 500_000, currency: "COP",
    concept: "Gasto de prueba",
    // `counterparty_name`, no `third_party_name`: sin saber a quién se le pagó,
    // el documento no soporta nada y el servicio lo rechaza. Segundo nombre que
    // escribí de memoria en esta misma prueba; los dos los leí del servidor.
    counterparty_name: "Proveedor cualquiera" };

  // LA MISMA PETICIÓN, HECHA POR LA DUEÑA, tiene que funcionar. Sin esto la
  // prueba se contentaría con cualquier rechazo —un campo que falta, un tipo
  // mal escrito— y diría «aislado» cuando lo que pasa es que la petición está
  // mal armada. Es el defecto que ya cometí en la nómina: afirmar que algo es
  // mayor que cero sin que nadie tuviera un cargo costeado.
  const propio = await call("POST", "/cash-documents", DE_A, gasto);
  assert.equal(propio.status, 200,
    "la dueña tiene que poder cargar este gasto, o esta prueba no está " +
    "midiendo el alcance sino un error de forma: " + JSON.stringify(propio.body));

  const ajeno = await call("POST", "/cash-documents", DE_B, gasto);
  assert.notEqual(ajeno.status, 200,
    "la empresa B cargó un gasto contra el fondo de A: eso le baja el saldo a " +
    "otra empresa y le obliga a reponer plata que no gastó. Respuesta: " +
    JSON.stringify(ajeno.body));

  // El saldo bajó por el gasto de la DUEÑA y por nada más.
  const despues = db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fondo).balance;
  assert.equal(despues, antes - 500_000,
    "el rechazo de B tiene que ser ANTES de mover el saldo: con un solo gasto " +
    "de la dueña el fondo tenía que quedar en " + (antes - 500_000) +
    " y quedó en " + despues);
});
