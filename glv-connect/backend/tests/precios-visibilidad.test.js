"use strict";
// Quién ve precios en el centro de precios, y de qué productos.
//
// LA PREGUNTA Y LA RESPUESTA DEL DUEÑO
//
// `GET /price-center/products` solo exigía estar autenticado, y la consulta es
// `SELECT *` sobre una tabla que tiene `fob_price` y `cif_price`. Los roles
// CLIENT y SUPPLIER son nivel 20 y pasaban.
//
// Le pregunté si el proveedor debe ver esos precios. Respondió que no, y que
// el cliente solo lo que se le cotiza.
//
// POR QUÉ NO ERA UN DETALLE
//
// Que un CLIENTE vea la lista de precios es lo que se quiere: para eso existe
// una lista de precios. Que un PROVEEDOR vea el FOB y el CIF de lo que él
// mismo nos vende es otra cosa: con el precio al que le compramos —que él
// conoce— tiene nuestro margen exacto. Información de negociación en manos de
// la contraparte, entrando por una pantalla de consulta que nadie pensó como
// pública.
//
// Y el historial de precios era peor que la lista: no dice el precio, dice
// CÓMO SE MOVIÓ. Un cliente que ve que bajó un 20 % el mes pasado tiene con
// qué pedir el mismo descuento.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

process.env.DB_PATH  = ":memory:";
process.env.NODE_ENV = "test";

const app = require("../server");
const db  = require("../db/database");

describe("Visibilidad de precios", () => {

let admin, proveedor, clienteA, clienteB, agente;
let prodCotizado, prodNoCotizado, idClienteA, idClienteB;

before(async () => {
  const bcrypt = require("bcryptjs");
  const hash = bcrypt.hashSync("Admin1234!", 10);

  // Dos clientes distintos, para que el acotamiento se pueda medir: si solo
  // hubiera uno, "ve lo suyo" y "ve todo" darían el mismo resultado.
  const insCli = db.prepare(`INSERT INTO clients (name, tax_id, email, active)
                             VALUES (?,?,?,1)`);
  idClienteA = insCli.run("Cliente Alfa", "900111222-1", "alfa@test.glv").lastInsertRowid;
  idClienteB = insCli.run("Cliente Beta", "900333444-2", "beta@test.glv").lastInsertRowid;

  const insU = db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed,linked_client_id, organization_id)
    VALUES (?,?,?,?,?,1,0,1,?, (SELECT id FROM organizations WHERE code='GLV'))`);
  insU.run("pv_adm2", hash, "CORPORATE_ADMIN", "Adm", "adm2@test.glv", null);
  insU.run("pv_prov", hash, "SUPPLIER", "Proveedor", "prov@test.glv", null);
  insU.run("pv_clia", hash, "CLIENT", "Cliente Alfa", "cliA@test.glv", idClienteA);
  insU.run("pv_clib", hash, "CLIENT", "Cliente Beta", "cliB@test.glv", idClienteB);
  insU.run("pv_ag2", hash, "AGENTE", "Agente", "ag2@test.glv", null);

  // Los nombres de usuario van en MINÚSCULA. `POST /auth/login` busca por
  // `username.toLowerCase()` y `POST /admin/users` inserta en minúscula, así
  // que el sistema es consistente; lo que no es consistente es sembrar
  // directo en la tabla con mayúsculas, saltándose la ruta. Me costó un rato
  // y por un momento pareció un defecto del login.
  const login = async (u) => {
    const r = await request(app).post("/auth/login").send({ username: u, password: "Admin1234!" });
    assert.equal(r.status, 200, `login ${u}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.headers["set-cookie"];
  };
  admin     = await login("pv_adm2");
  proveedor = await login("pv_prov");
  clienteA  = await login("pv_clia");
  clienteB  = await login("pv_clib");
  agente    = await login("pv_ag2");

  // Dos productos: uno cotizado al cliente Alfa, otro a nadie.
  // `pc_products` NO tiene columna `unit`, aunque `POST /price-center/products`
  // acepta `unit` en el cuerpo y lo descarta sin decir nada. Quien lo mande
  // cree que fijó la unidad. Es menor y queda anotado acá; no se arregla en
  // esta prueba porque no es lo que ésta mide.
  const insP = db.prepare(`INSERT INTO pc_products
    (category_slug, name_es, packaging, fob_price, cif_price, active)
    VALUES (?,?,?,?,?,1)`);
  prodCotizado   = insP.run("live-animals", "Novillo cotizado", "KG", 4.5, 5.2).lastInsertRowid;
  prodNoCotizado = insP.run("live-animals", "Novillo sin cotizar", "KG", 4.8, 5.5).lastInsertRowid;

  db.prepare(`INSERT INTO commercial_quotes (quote_number, client_id, product_id, quantity, unit, origin_country,
     destination_country, incoterm, currency, status, created_by, organization_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run("COT-VIS-1", idClienteA, prodCotizado, 1000, "KG", "CO", "AE", "CIF",
         "USD", "DRAFT", "pv_ag2");
});

const listar = (cookie) => request(app).get("/price-center/products").set("Cookie", cookie);

// ─── El proveedor ───────────────────────────────────────────────────────────

test("el proveedor NO ve los precios", async () => {
  const r = await listar(proveedor);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.length, "debe seguir viendo el catálogo");
  for (const p of r.body) {
    assert.equal(p.fob_price, undefined, `${p.name_es} trae fob_price`);
    assert.equal(p.cif_price, undefined, `${p.name_es} trae cif_price`);
  }
});

test("el proveedor SÍ ve el catálogo, que es lo que necesita para ofrecer", async () => {
  // Se le quitan los precios, no el catálogo: tiene que poder ver qué
  // productos se manejan y sus especificaciones. Cerrarle la pantalla entera
  // habría sido más fácil y le habría quitado algo que sí necesita.
  const r = await listar(proveedor);
  assert.ok(r.body.some(p => p.name_es === "Novillo cotizado"));
  assert.ok(r.body.every(p => p.category_slug), "las especificaciones siguen ahí");
});

test("al proveedor se le DICE que los precios están ocultos", async () => {
  // Si la pantalla no los encuentra y no sabe por qué, muestra "undefined" o
  // un cero. Un cero en un precio es peor que la ausencia: parece un dato.
  const r = await listar(proveedor);
  assert.equal(r.body[0].prices_hidden, true);
  assert.ok(r.body[0].prices_hidden_reason);
});

test("el proveedor tampoco ve un precio pidiendo el producto de uno en uno", async () => {
  // Si el filtro solo se aplicara al listado, bastaría recorrer los id.
  const r = await request(app).get(`/price-center/products/${prodCotizado}`)
    .set("Cookie", proveedor);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fob_price, undefined);
});

// ─── El cliente ─────────────────────────────────────────────────────────────

test("el cliente ve los precios de lo que se le cotiza", async () => {
  const r = await listar(clienteA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.length, 1, `debería ver un producto y vio ${r.body.length}`);
  assert.equal(r.body[0].id, prodCotizado);
  assert.equal(r.body[0].fob_price, 4.5, "al cliente sí se le muestran los precios");
});

test("el cliente NO ve lo que no se le ha cotizado", async () => {
  const r = await listar(clienteA);
  assert.ok(!r.body.some(p => p.id === prodNoCotizado),
    "el catálogo completo no es la lista de precios del cliente");
});

test("un cliente no ve los productos cotizados a OTRO cliente", async () => {
  // Es la prueba que distingue "acota" de "muestra todo": Beta no tiene
  // cotizaciones, así que no debe ver el producto de Alfa.
  const r = await listar(clienteB);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.length, 0, `Beta no tiene cotizaciones y vio ${r.body.length}`);
});

test("el cliente no alcanza un producto ajeno por su id", async () => {
  const r = await request(app).get(`/price-center/products/${prodNoCotizado}`)
    .set("Cookie", clienteA);
  assert.equal(r.status, 404,
    "pedir por id no puede saltarse el acotamiento del listado");
});

// ─── Quien trabaja adentro ──────────────────────────────────────────────────

test("el agente sigue viendo todo el catálogo con precios", async () => {
  // El acotamiento es para los externos. Si hubiera tocado a los internos,
  // habría roto la operación por proteger de quien no hay que protegerse.
  const r = await listar(agente);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.length >= 2, `el agente vio ${r.body.length} productos`);
  assert.equal(r.body.find(p => p.id === prodNoCotizado)?.fob_price, 4.8);
});

test("el administrador también", async () => {
  const r = await listar(admin);
  assert.ok(r.body.length >= 2);
  assert.ok(r.body.every(p => !p.prices_hidden));
});

// ─── El historial de precios ────────────────────────────────────────────────

test("el historial de precios no lo ve el cliente ni el proveedor", async () => {
  // No dice el precio: dice CÓMO SE MOVIÓ. Un cliente que ve que bajó un 20 %
  // el mes pasado tiene con qué pedir el mismo descuento, y un proveedor que
  // ve que subió sabe cuánto puede subirnos.
  for (const [quien, cookie] of [["cliente", clienteA], ["proveedor", proveedor]]) {
    const r = await request(app).get(`/price-center/products/${prodCotizado}/price-history`)
      .set("Cookie", cookie);
    assert.equal(r.status, 403, `${quien} alcanzó el historial de precios`);
  }
});

test("el historial sí lo ve quien trabaja adentro", async () => {
  // Verificado antes de cerrarlo: la única pantalla que lo consume es
  // PriceCenterView, que es interna. Si lo hubiera cerrado a nivel 90 habría
  // roto esa pantalla para los agentes sin que ninguna prueba lo dijera.
  const r = await request(app).get(`/price-center/products/${prodCotizado}/price-history`)
    .set("Cookie", agente);
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

});
