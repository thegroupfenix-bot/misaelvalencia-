"use strict";
// La matriz de precios autorizada, por el camino que no validaba.
//
// EL DEFECTO
//
// `POST /commercial/price-matrix` validaba con cuidado: `base_cost` número
// mayor o igual a cero, `target_margin` entre 0 y 0,99.
//
// `PATCH /commercial/price-matrix/:id` validaba SOLO `status`. Y recalculaba
// el precio de venta y el mínimo autorizado desde el estado fusionado.
//
// Con eso, el precio autorizado de una ruta se podía dejar así. Medido
// replicando la aritmética del PATCH, no supuesto:
//
//   target_margin = 1      ->  sale_price = Infinity, y SQLite lo guarda
//   target_margin = 1.5    ->  sale_price = -20, un precio negativo
//   base_cost = -1000      ->  todo negativo
//   base_cost = "abc"      ->  "abc" + 0 + 0 + 0 = "abc000", NaN, guarda NULL
//   target_margin = null   ->  1 - null = 1, vende al costo sin un solo error
//
// POR QUÉ IMPORTA MÁS DE LO QUE PARECE
//
// `calculate` dice, con razón, que "todos los valores de precio salen
// exclusivamente de la matriz autorizada". Eso es buen diseño: el agente no
// puede inventarse un precio. Pero convierte a la matriz en el único punto de
// verdad, y un único punto de verdad con un camino sin validar es un único
// punto de mentira.
//
// Un `sale_price` en NULL produce cotizaciones en cero. Uno en Infinity
// revienta el cálculo. Uno negativo cotiza pagándole al cliente.
//
// LA VALIDACIÓN NO FALTABA EN EL CÓDIGO: FALTABA EN UNO DE LOS DOS CAMINOS
//
// Por eso se extrajo a una función que usan los dos, en lugar de copiarla.
// Dos copias de la misma regla es exactamente cómo apareció esta diferencia,
// y copiarla de nuevo garantizaría que vuelva a aparecer.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

process.env.DB_PATH  = ":memory:";
process.env.NODE_ENV = "test";

const app = require("../server");
const db  = require("../db/database");

describe("Matriz de precios — validación en los dos caminos", () => {

let director;
let rutaSeq = 0;
const nuevaRuta = () => `V${++rutaSeq}`;

before(async () => {
  const bcrypt = require("bcryptjs");
  const hash = bcrypt.hashSync("Admin1234!", 10);
  db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES ('mp_director',?,'COMMERCIAL_DIRECTOR','MP Director','mpdir@test.glv',1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`).run(hash);
  const r = await request(app).post("/auth/login")
    .send({ username: "mp_director", password: "Admin1234!" });
  assert.equal(r.status, 200, `login: ${r.status} ${JSON.stringify(r.body)}`);
  director = r.headers["set-cookie"];
});

async function crear(extra = {}) {
  const r = await request(app).post("/commercial/price-matrix")
    .set("Cookie", director)
    .send({ origin_country: "CO", destination_country: nuevaRuta(), incoterm: "CIF",
            currency: "USD", unit: "kg", base_cost: 10, freight_cost: 0,
            insurance_cost: 0, operational_cost: 0, target_margin: 0.15,
            valid_from: "2020-01-01", ...extra });
  return r;
}

const parchar = (id, body) => request(app).patch(`/commercial/price-matrix/${id}`)
  .set("Cookie", director).send(body);

async function matrizBase() {
  const r = await crear();
  assert.ok([200, 201].includes(r.status), `crear: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id;
}

const guardado = (id) => db.prepare(
  "SELECT sale_price, min_authorized_price, base_cost, target_margin FROM commercial_price_matrix WHERE id = ?")
  .get(id);

// ─── Lo que ya funcionaba, para que siga funcionando ────────────────────────

test("crear una entrada válida sigue derivando el precio de venta", async () => {
  // No regresión: lo que el POST ya hacía bien no puede haberse roto al
  // extraer la validación. Costo 10 con margen 0,15 → 10 / 0,85 = 11,764706.
  const r = await crear({ base_cost: 10, target_margin: 0.15 });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(r.body.sale_price, 11.764706);
  // GOS-27 · El mínimo ya NO es "el costo más 1 %". Sale del margen mínimo del
  // tipo de operación: venta de producto exige el 12 %, y el despeje es sobre
  // el precio, así que el mínimo es 10 / 0,88 = 11,363636.
  //
  // El 1 % era de otra cosa. Se lo pregunté al dueño y la respuesta fue que el
  // mínimo es el MARGEN del negocio —del 8 al 12 % según qué se arme— no un
  // colchón sobre el costo. Un mínimo del 1 % dejaba autorizar cotizaciones
  // muy por debajo de lo que la empresa necesita para operar.
  assert.equal(r.body.min_authorized_price, 11.363636,
    "el mínimo sale del margen mínimo del tipo de operación");
});

test("el POST sigue rechazando lo que ya rechazaba", async () => {
  assert.equal((await crear({ target_margin: 1 })).status, 400);
  assert.equal((await crear({ target_margin: 1.5 })).status, 400);
  assert.equal((await crear({ base_cost: -1000 })).status, 400);
});

// ─── El camino que no validaba ──────────────────────────────────────────────

test("PATCH con margen 1 no deja el precio en Infinity", async () => {
  // El caso más grave: dividir por (1 - 1) = 0. SQLite guarda Infinity sin
  // queja, así que el precio autorizado de la ruta queda en infinito.
  const id = await matrizBase();
  const antes = guardado(id);

  const r = await parchar(id, { target_margin: 1 });
  assert.equal(r.status, 400, `respondió ${r.status}: ${JSON.stringify(r.body)}`);

  const despues = guardado(id);
  assert.equal(despues.sale_price, antes.sale_price,
    "un PATCH rechazado no puede haber cambiado nada");
  assert.ok(Number.isFinite(despues.sale_price));
});

test("PATCH con margen mayor que 1 no deja un precio negativo", async () => {
  // 10 / (1 - 1.5) = -20. Un precio de venta negativo es cotizarle al cliente
  // que le pagamos por llevárselo.
  const id = await matrizBase();
  const r = await parchar(id, { target_margin: 1.5 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok(guardado(id).sale_price > 0);
});

test("PATCH con costo negativo se rechaza", async () => {
  const id = await matrizBase();
  const r = await parchar(id, { base_cost: -1000 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok(guardado(id).base_cost >= 0);
});

test("PATCH con un costo que no es número no concatena texto", async () => {
  // `"abc" + 0 + 0 + 0` da la cadena "abc000", que dividida da NaN, y NaN se
  // guarda como NULL. El precio autorizado desaparece sin que nadie lo note.
  const id = await matrizBase();
  const r = await parchar(id, { base_cost: "abc" });
  assert.equal(r.status, 400, JSON.stringify(r.body));

  const g = guardado(id);
  assert.notEqual(g.sale_price, null, "el precio autorizado no puede quedar en NULL");
  assert.ok(Number.isFinite(g.sale_price));
});

test("PATCH con margen nulo no vende al costo en silencio", async () => {
  // `1 - null` es 1 en JavaScript, así que el precio quedaba igual al costo:
  // margen cero, sin un solo error, y nadie se enteraría hasta cerrar el mes.
  const id = await matrizBase();
  const antes = guardado(id);

  const r = await parchar(id, { target_margin: null });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(guardado(id).sale_price, antes.sale_price);
});

test("PATCH con margen de texto se rechaza", async () => {
  // Un formulario que manda "0.15" en lugar de 0.15 es el error humano más
  // común de todos, y `1 - "0.15"` sí funciona en JavaScript: da 0.85. El
  // precio saldría correcto por casualidad, y con otro valor no.
  const id = await matrizBase();
  const r = await parchar(id, { target_margin: "0.15" });
  assert.equal(r.status, 400,
    `un margen de texto debe rechazarse aunque la aritmética funcione: ${JSON.stringify(r.body)}`);
});

// ─── El PATCH legítimo sigue funcionando ────────────────────────────────────

test("un PATCH válido recalcula el precio desde el estado fusionado", async () => {
  // Es la razón de validar el estado fusionado y no el cuerpo: un PATCH que
  // solo manda el margen tiene que validarse contra los costos ya guardados,
  // porque el precio se deriva de los dos juntos.
  const id = await matrizBase();   // costo 10, margen 0,15
  const r = await parchar(id, { target_margin: 0.20 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sale_price, 12.5, "10 / 0,80 = 12,50");
  // El mínimo no depende del margen OBJETIVO —que es el que acaba de
  // cambiar— sino del margen MÍNIMO del tipo de operación, que no se tocó.
  assert.equal(r.body.min_authorized_price, 11.363636,
    "el mínimo depende del tipo de operación, no del margen objetivo");
});

test("un PATCH que solo cambia un costo recalcula bien", async () => {
  const id = await matrizBase();
  const r = await parchar(id, { freight_cost: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sale_price, 17.647059, "15 / 0,85 = 17,647059");
  assert.equal(r.body.min_authorized_price, 17.045455, "15 / 0,88 = 17,045455");
});

test("los cuatro costos se suman sin arrastrar el error de cada uno", async () => {
  // Las cuatro son columnas REAL: 0,07 cuatro veces sumado con `+` da
  // 0.27999999999999997, y de ahí sale el precio de venta.
  const r = await crear({ base_cost: 0.07, freight_cost: 0.07,
                          insurance_cost: 0.07, operational_cost: 0.07,
                          target_margin: 0 });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(r.body.sale_price, 0.28,
    `cuatro veces 0,07 con margen cero son 0,28 y quedó ${r.body.sale_price}`);
});

test("el precio unitario conserva más decimales que la moneda, a propósito", async () => {
  // Un precio por kilo puede valer legítimamente menos de un centavo, y
  // redondearlo al exponente del dólar lo volvería cero. Lo que tiene que
  // caer en el exponente es el TOTAL de la línea, no el precio unitario.
  const r = await crear({ base_cost: 0.0042, target_margin: 0 });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(r.body.sale_price, 0.0042,
    "redondear el precio unitario a centavos lo habría dejado en cero");
});

});
