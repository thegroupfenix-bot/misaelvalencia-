"use strict";
// ─── GOS-377 · EL PISO AUTORIZADO DE UNA EMPRESA NO GOBIERNA A OTRA ──────────
//
// Qué guarda `commercial_price_matrix`, para que se entienda qué se cerró:
// `base_cost`, `freight_cost`, `insurance_cost`, `operational_cost`,
// `target_margin`, `sale_price` y `min_authorized_price` --el piso por debajo
// del cual GLV no vende esa ruta--. No es un dato comercial cualquiera: es
// hasta dónde puede negociar cada empresa del grupo.
//
// Nueve consultas en tres rutas la tocaban sin columna de empresa. La peor NO
// era la pantalla --que al menos se ve-- sino el cálculo de la cotización:
// buscaba la entrada «más específica» de la ruta sin mirar de quién era, así
// que el piso de una empresa podía gobernar la cotización de otra, y el
// resultado salía COHERENTE CONSIGO MISMO. Un precio mal gobernado que cuadra
// es más difícil de ver que uno que revienta.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-matriz-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/commercial");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'MIA'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('MIA', 'GLV Global Food Services LLC', 'PROPIA')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  for (const m of ["commercial", "comercial"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(id, m);
  }
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("precio_de_a", ORG_A);
const DE_B = usuario("precio_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/commercial", router);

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

// Una entrada por empresa, sobre la MISMA ruta y el MISMO incoterm: así la
// consulta tiene de dónde elegir mal. Dos rutas distintas no probarían nada.
const RUTA = { origin_country: "CO", destination_country: "AE", incoterm: "CIF" };

let idDeA = null, idDeB = null;

test("cada empresa crea su entrada sobre la misma ruta", async () => {
  const a = await call("POST", "/commercial/price-matrix", DE_A,
    { ...RUTA, currency: "USD", unit: "kg", base_cost: 4.00, target_margin: 0.20 });
  assert.equal(a.status, 201, `A no pudo crear: ${JSON.stringify(a.body)}`);
  idDeA = a.body.id;
  assert.equal(a.body.organization_id, ORG_A,
    "la entrada nace SIN empresa: el filtro de lectura deja pasar las filas con " +
    "empresa nula, así que una escritura sin estampar abre el hueco por el otro lado");

  const b = await call("POST", "/commercial/price-matrix", DE_B,
    { ...RUTA, currency: "USD", unit: "kg", base_cost: 9.00, target_margin: 0.40 });
  assert.equal(b.status, 201, `B no pudo crear: ${JSON.stringify(b.body)}`);
  idDeB = b.body.id;
  assert.equal(b.body.organization_id, ORG_B);

  // El contrapeso: si las dos entradas fueran iguales, las comprobaciones de
  // abajo no distinguirían nada.
  assert.notEqual(Number(a.body.min_authorized_price), Number(b.body.min_authorized_price),
    "los dos pisos tienen que ser distintos para que esta prueba mida algo");
});

test("la lista de cada empresa no muestra la entrada de la otra", async () => {
  const a = await call("GET", "/commercial/price-matrix", DE_A);
  assert.equal(a.status, 200);
  const idsA = a.body.map(r => r.id);
  assert.ok(idsA.includes(idDeA), "A no ve su propia entrada");
  assert.ok(!idsA.includes(idDeB),
    `A ve la entrada de B: ${JSON.stringify(a.body.filter(r => r.id === idDeB))}`);

  const b = await call("GET", "/commercial/price-matrix", DE_B);
  const idsB = b.body.map(r => r.id);
  assert.ok(idsB.includes(idDeB) && !idsB.includes(idDeA), "B ve la entrada de A");
});

test("B no puede leer ni editar la entrada de A, y se le responde «no encontrada»", async () => {
  // «No encontrada» y no «no autorizado»: decir que existe pero es de otro ya
  // revela que esa ruta y ese producto tienen precio en otra empresa del grupo.
  const ed = await call("PATCH", `/commercial/price-matrix/${idDeA}`, DE_B,
    { base_cost: 0.01 });
  assert.equal(ed.status, 404, `B pudo tocar la entrada de A: ${JSON.stringify(ed.body)}`);

  // Y lo que importa: no la cambió.
  const fila = db.prepare("SELECT base_cost FROM commercial_price_matrix WHERE id = ?")
    .get(idDeA);
  assert.equal(Number(fila.base_cost), 4.00,
    "el 404 llegó pero la escritura pasó igual: el rechazo tiene que ser de la " +
    "consulta, no del mensaje");
});

test("el cálculo de una cotización usa el piso de SU empresa, no el más específico del grupo", async () => {
  // Esta es la que de verdad importa. Se crea la cotización como B --cuyo piso
  // es más alto-- y se comprueba que el cálculo no se gobierne por la entrada
  // de A, que es la que un ORDER BY id DESC sin filtro habría tomado por ser la
  // primera en coincidir con la ruta.
  // El calculo EXIGE una regla comercial vigente, y `commercial_rules` se cerro
  // en este mismo ciclo por el mismo motivo: guarda `max_discount_pct`, el
  // descuento maximo autorizado. Se siembra una por empresa sobre la MISMA ruta,
  // para que la busqueda tenga de donde elegir mal tambien aca.
  for (const [quien, piso] of [[DE_A, 1.0], [DE_B, 5.0]]) {
    const r = await call("POST", "/commercial/rules", quien,
      { ...RUTA, currency: "USD", min_price_floor: piso, max_discount_pct: 0.05,
        min_volume: 1 });
    assert.equal(r.status, 201, `no pude sembrar la regla: ${JSON.stringify(r.body)}`);
  }

  const q = await call("POST", "/commercial/quotes", DE_B,
    { ...RUTA, client_name: "Comprador Ficticio", quantity: 1000, unit: "kg" });
  assert.equal(q.status, 201, `B no pudo cotizar: ${JSON.stringify(q.body)}`);

  const calc = await call("POST", `/commercial/quotes/${q.body.id}/calculate`, DE_B);
  assert.equal(calc.status, 200, `el cálculo falló: ${JSON.stringify(calc.body)}`);

  const pisoDeB = Number(db.prepare(
    "SELECT min_authorized_price FROM commercial_price_matrix WHERE id = ?").get(idDeB)
    .min_authorized_price);
  const pisoDeA = Number(db.prepare(
    "SELECT min_authorized_price FROM commercial_price_matrix WHERE id = ?").get(idDeA)
    .min_authorized_price);

  const usado = Number(calc.body.min_authorized_price ?? calc.body.quote?.min_authorized_price);
  assert.ok(Number.isFinite(usado), `no encontré el piso en la respuesta: ${JSON.stringify(calc.body)}`);
  assert.equal(usado, pisoDeB,
    `la cotización de B quedó gobernada por un piso que no es el suyo ` +
    `(usado ${usado}, de B ${pisoDeB}, de A ${pisoDeA})`);
});

test("una regla de otra empresa NO autoriza la cotización: se niega a calcular", async () => {
  // La prueba más limpia del aislamiento de reglas, sobre una ruta nueva para
  // que no herede nada de las de arriba: A tiene matriz y regla, B tiene matriz
  // y NO tiene regla. Si la búsqueda de regla cruzara empresas, la cotización
  // de B se autorizaría con el descuento máximo de A y el cálculo saldría 200.
  //
  // Que la respuesta sea 422 es lo correcto: el sistema se NIEGA a poner precio
  // en vez de ponerlo con una autorización que no es suya.
  const OTRA = { origin_country: "CO", destination_country: "SA", incoterm: "CIF" };

  const mA = await call("POST", "/commercial/price-matrix", DE_A,
    { ...OTRA, currency: "USD", unit: "kg", base_cost: 3.00, target_margin: 0.10 });
  assert.equal(mA.status, 201);
  const rA = await call("POST", "/commercial/rules", DE_A,
    { ...OTRA, currency: "USD", min_price_floor: 1.0, max_discount_pct: 0.05, min_volume: 1 });
  assert.equal(rA.status, 201);

  const mB = await call("POST", "/commercial/price-matrix", DE_B,
    { ...OTRA, currency: "USD", unit: "kg", base_cost: 3.00, target_margin: 0.10 });
  assert.equal(mB.status, 201);

  const q = await call("POST", "/commercial/quotes", DE_B,
    { ...OTRA, client_name: "Comprador Ficticio Dos", quantity: 1000, unit: "kg" });
  assert.equal(q.status, 201, JSON.stringify(q.body));

  const calc = await call("POST", `/commercial/quotes/${q.body.id}/calculate`, DE_B);
  assert.equal(calc.status, 422,
    `la cotización de B se calculó con la regla de A: ${JSON.stringify(calc.body)}`);
  assert.equal(calc.body.code, "COMMERCIAL_RULE_NOT_APPLICABLE");

  // El contrapeso: A, que SÍ tiene regla propia, calcula sin problema sobre esa
  // misma ruta. Sin esto, la prueba de arriba pasaría también si el cálculo
  // estuviera roto para todo el mundo.
  const qA = await call("POST", "/commercial/quotes", DE_A,
    { ...OTRA, client_name: "Comprador Ficticio Tres", quantity: 1000, unit: "kg" });
  assert.equal(qA.status, 201, JSON.stringify(qA.body));
  const calcA = await call("POST", `/commercial/quotes/${qA.body.id}/calculate`, DE_A);
  // Se mide que A PASE LA ETAPA DE LA REGLA, no que su precio quede aprobado:
  // con estos importes el precio calculado queda por debajo del piso de su
  // propia matriz y el sistema lo bloquea, que es otra regla de negocio
  // funcionando bien. Exigir 200 acá ataría esta prueba a la aritmética del
  // margen, y entonces mediría dos cosas a la vez y fallaría por la equivocada.
  assert.notEqual(calcA.body?.code, "COMMERCIAL_RULE_NOT_APPLICABLE",
    `A tampoco encontró regla propia, así que el 422 de B no prueba aislamiento: ` +
    JSON.stringify(calcA.body));
});
