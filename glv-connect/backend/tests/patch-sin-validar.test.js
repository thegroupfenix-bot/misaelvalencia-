"use strict";
// El PATCH que permite un campo pero no lo valida.
//
// EL PATRÓN, QUE APARECIÓ TRES VECES EN UN DÍA
//
// En tres archivos distintos, siempre igual: el POST valida con cuidado y el
// PATCH del mismo recurso no valida nada. Quien escribió cada PATCH armó un
// bucle sobre una lista de campos permitidos —que es buena idea, evita que el
// cliente escriba columnas que no debe— y se le pasó que **permitir un campo
// no es validarlo**.
//
//   commercial.js   PATCH /price-matrix/:id   validaba solo `status`
//   commercial.js   PATCH /rules/:id          no validaba nada
//   price-center.js PATCH /products/:id       no validaba nada
//   vessel-charter  PATCH /fixtures/:id       no validaba nada
//
// LO QUE DEJABA HACER, MEDIDO EN ESTA BASE
//
//   un texto donde iba número   SQLite guarda el TEXTO en la columna REAL,
//                               por afinidad, sin una queja. money.js lanza
//                               al leerlo, así que el error sale en otra
//                               pantalla y otro día. Comprobado: un
//                               `min_price_floor = "abc"` hace que cotizar
//                               esa ruta devuelva 500, con la regla
//                               viéndose perfectamente normal en el listado.
//   Infinity                    SQLite lo guarda tal cual.
//   NaN                         SQLite lo guarda como NULL: el valor
//                               desaparece y nadie lo nota.
//   un negativo                 precios y costos que el POST rechaza.
//
// Y DOS CAMPOS QUE NO SE VALIDABAN EN NINGUNO DE LOS DOS CAMINOS
//
// `min_price_floor` de las reglas comerciales y los dos precios del catálogo.
// No era "el PATCH se quedó atrás": nunca se validaron. El piso de precio es
// el que decide si una cotización se bloquea por precio bajo, así que un texto
// ahí rompe el bloqueo que protege el margen.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

process.env.DB_PATH  = ":memory:";
process.env.NODE_ENV = "test";

const app = require("../server");
const db  = require("../db/database");
const { camposNumericos } = require("../routes/_helpers");

describe("PATCH que permite sin validar", () => {

let director, admin;
let seq = 0;
const nuevaRuta = () => `W${++seq}`;

before(async () => {
  const bcrypt = require("bcryptjs");
  const hash = bcrypt.hashSync("Admin1234!", 10);
  const ins = db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES (?,?,?,?,?,1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`);
  ins.run("pv_director", hash, "COMMERCIAL_DIRECTOR", "PV Dir", "pvdir@test.glv");
  ins.run("pv_admin", hash, "CORPORATE_ADMIN", "PV Adm", "pvadm@test.glv");
  const login = async (u) => {
    const r = await request(app).post("/auth/login").send({ username: u, password: "Admin1234!" });
    assert.equal(r.status, 200, `login ${u}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.headers["set-cookie"];
  };
  director = await login("pv_director");
  admin    = await login("pv_admin");
});

// ─── El ayudante compartido ─────────────────────────────────────────────────

test("el ayudante rechaza texto, no finitos y negativos", () => {
  assert.match(camposNumericos({ a: "abc" }, ["a"]), /número finito/);
  assert.match(camposNumericos({ a: Infinity }, ["a"]), /Infinity/);
  assert.match(camposNumericos({ a: NaN }, ["a"]), /NaN/);
  assert.match(camposNumericos({ a: -5 }, ["a"]), /negativo/);
});

test("ausente y nulo pasan: en un PATCH significan cosas distintas de inválido", () => {
  // Ausente es "no lo cambies". Nulo es "bórralo", cuando la columna lo
  // admite. Rechazarlos convertiría todo PATCH parcial en un error.
  assert.equal(camposNumericos({}, ["a"]), null);
  assert.equal(camposNumericos({ a: null }, ["a"]), null);
});

test("el mensaje de un no finito no dice 'null'", () => {
  // `JSON.stringify(Infinity)` devuelve "null", y null es un valor que esta
  // función SÍ acepta: el mensaje diría "llegó null" sobre algo permitido y
  // mandaría a buscar por el lado equivocado. Lo encontré probando el
  // ayudante, no leyéndolo.
  const m = camposNumericos({ a: Infinity }, ["a"]);
  assert.ok(!m.includes("null"), `el mensaje dice null para Infinity: ${m}`);
  assert.ok(m.includes("Infinity"));
});

test("un negativo se permite cuando el campo lo admite", () => {
  // El margen real de un viaje puede ser negativo: un fletamento puede dar
  // pérdida, y esconderlo sería peor que mostrarlo.
  assert.equal(camposNumericos({ a: -5 }, ["a"], { permitirNegativo: true }), null);
  // Pero un no finito sigue rechazado incluso así.
  assert.match(camposNumericos({ a: NaN }, ["a"], { permitirNegativo: true }), /NaN/);
});

test("el mensaje nombra el campo, no dice 'datos inválidos'", () => {
  // Estos PATCH permiten entre diez y veinte campos. Sin el nombre, quien lo
  // reciba tiene que adivinar cuál de todos.
  assert.match(camposNumericos({ x: 1, cif_price: "abc" }, ["x", "cif_price"]),
    /cif_price/);
});

// ─── Reglas comerciales ─────────────────────────────────────────────────────

async function crearRegla(extra = {}) {
  return request(app).post("/commercial/rules").set("Cookie", director)
    .send({ origin_country: "CO", destination_country: nuevaRuta(), incoterm: "CIF",
            currency: "USD", min_price_floor: 1, max_discount_pct: 0,
            valid_from: "2020-01-01", ...extra });
}
const parcharRegla = (id, body) => request(app).patch(`/commercial/rules/${id}`)
  .set("Cookie", director).send(body);

test("el piso de precio de texto se rechaza al crear", async () => {
  // No se validaba en NINGUNO de los dos caminos. Es el piso que bloquea
  // cotizaciones por debajo del margen.
  const r = await crearRegla({ min_price_floor: "abc" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /min_price_floor/);
});

test("el piso de precio de texto se rechaza al actualizar", async () => {
  const c = await crearRegla();
  assert.ok([200, 201].includes(c.status), JSON.stringify(c.body));
  const r = await parcharRegla(c.body.id, { min_price_floor: "abc" });
  assert.equal(r.status, 400, JSON.stringify(r.body));

  const g = db.prepare("SELECT min_price_floor FROM commercial_rules WHERE id=?").get(c.body.id);
  assert.equal(typeof g.min_price_floor, "number",
    "la columna no puede quedar con texto adentro");
});

test("un estado mal escrito no desactiva la regla en silencio", async () => {
  // `calculate` EXIGE una regla vigente y activa. Un estado mal escrito deja
  // la regla fuera del filtro `status='ACTIVE'`, así que esa ruta deja de
  // poder cotizarse con un 422 que dice "no existe regla comercial" mientras
  // la regla está ahí, a la vista, en el listado.
  const c = await crearRegla();
  const r = await parcharRegla(c.body.id, { status: "BANANA" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /status/);

  const g = db.prepare("SELECT status FROM commercial_rules WHERE id=?").get(c.body.id);
  assert.equal(g.status, "ACTIVE");
});

test("un descuento del 500% se rechaza también al actualizar", async () => {
  // El POST ya lo rechazaba; el PATCH no.
  const c = await crearRegla();
  const r = await parcharRegla(c.body.id, { max_discount_pct: 500 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test("un volumen mínimo de cero se rechaza", async () => {
  // La consulta es `min_volume <= cantidad`, así que un mínimo de cero hace
  // que la regla aplique a todo: es lo contrario de poner un mínimo.
  const c = await crearRegla();
  assert.equal((await parcharRegla(c.body.id, { min_volume: 0 })).status, 400);
  assert.equal((await parcharRegla(c.body.id, { min_volume: -5 })).status, 400);
});

test("un PATCH legítimo de regla sigue funcionando", async () => {
  const c = await crearRegla();
  const r = await parcharRegla(c.body.id, { min_price_floor: 2.5, status: "INACTIVE" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const g = db.prepare("SELECT min_price_floor,status FROM commercial_rules WHERE id=?")
              .get(c.body.id);
  assert.equal(g.min_price_floor, 2.5);
  assert.equal(g.status, "INACTIVE");
});

// ─── Centro de precios ──────────────────────────────────────────────────────

async function crearProducto(extra = {}) {
  return request(app).post("/price-center/products").set("Cookie", admin)
    .send({ category_slug: "live-animals", name_es: `Prod ${++seq}`, unit: "KG", ...extra });
}

test("un precio con coma decimal se rechaza al crear el producto", async () => {
  // "4,50" es como se escribe un precio en Colombia, y es el error humano más
  // probable de todos. Se guardaba como texto en una columna REAL.
  const r = await crearProducto({ fob_price: "4,50" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /fob_price/);
});

test("un precio de texto se rechaza al actualizar el producto", async () => {
  const c = await crearProducto({ fob_price: 4.5 });
  assert.ok([200, 201].includes(c.status), JSON.stringify(c.body));
  const r = await request(app).patch(`/price-center/products/${c.body.id}`)
    .set("Cookie", admin).send({ cif_price: "no es un número" });
  assert.equal(r.status, 400, JSON.stringify(r.body));

  const g = db.prepare("SELECT cif_price FROM pc_products WHERE id=?").get(c.body.id);
  assert.ok(g.cif_price === null || typeof g.cif_price === "number");
});

test("un precio negativo se rechaza", async () => {
  const r = await crearProducto({ fob_price: -10 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test("un PATCH legítimo de producto sigue funcionando y fecha el precio", async () => {
  // No regresión: `price_updated_at` es lo que alimenta el semáforo de
  // precios viejos, y no puede haberse roto al agregar la validación.
  const c = await crearProducto({ fob_price: 4.5 });
  const r = await request(app).patch(`/price-center/products/${c.body.id}`)
    .set("Cookie", admin).send({ fob_price: 5.25 });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const g = db.prepare("SELECT fob_price, price_updated_at FROM pc_products WHERE id=?")
              .get(c.body.id);
  assert.equal(g.fob_price, 5.25);
  assert.ok(g.price_updated_at, "cambiar el precio debe refrescar su fecha");
});

});
