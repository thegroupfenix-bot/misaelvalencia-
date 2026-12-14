"use strict";
// GOS-307 · La bitácora de compras, vista desde la otra empresa.
//
// DE DÓNDE SALIÓ
//
// Barrido de las 83 tablas con columna de empresa: siete no aparecen por nombre
// en ninguna prueba. Al mirarlas una por una, `goods_receipts` no tiene ruta de
// lectura —se crea y nunca se lista, que es otro asunto, anotado aparte— y al
// recorrer los GET de compras apareció esto:
//
//   GET /procurement/events/:type/:id
//     SELECT e.*, u.name actor_name FROM entity_events e
//     LEFT JOIN users u ON u.id = e.actor_id
//      WHERE e.entity_type = ? AND e.entity_id = ?
//
// Sin una sola condición de empresa. Y no es un olvido que se arregle agregando
// un `AND organization_id IS ?`: **`entity_events` no tiene columna de
// empresa**. La tabla es global por construcción, así que el filtro no puede
// ir en ella.
//
// LO QUE PESA
//
// Los ids de entidad son enteros corridos, así que `?type=purchase_order&id=7`
// no hay que adivinarlo: se recorre. Lo que devuelve es
//
//   · `actor_name` por el JOIN con usuarios — QUIÉN de la otra empresa hizo cada
//     cosa y cuándo;
//   · `details_json` — lo que cada llamador guardó ahí. En compras eso incluye
//     el costo unitario con su moneda y de dónde salió, y los renglones de una
//     recepción contra una orden.
//
// Es el mismo defecto que GOS-221 cerró en la bitácora del cliente, en otra
// tabla: no es un dato comercial, es el rastro de quién hizo qué, que existe
// justamente para que nadie pueda negar lo que hizo.
//
// POR QUÉ ASÍ Y NO ACOTANDO LA CONSULTA
//
// Como la tabla no tiene empresa, el alcance se resuelve **por el padre**: se
// averigua de quién es la entidad que se está consultando y, si no es de quien
// pregunta, se responde 404 —no 403—, que es la convención de este repositorio
// para el id ajeno: un 403 confirma que ese número existe.
//
// Seis de los siete tipos que se registran cuelgan de una tabla con empresa.
// `inventory_reservation` NO la tiene: cuelga de su bodega, y por ahí se acota.
// Un tipo que no esté en ese mapa se rechaza en vez de pasar de largo: dejar
// pasar lo desconocido es lo que convierte el mapa en decoración el día que
// alguien registre un tipo nuevo. Hay una prueba abajo que lo exige.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-bitacora-compras";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const router = require("../routes/procurement");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'BCO'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('BCO', 'Bitácora del Caribe', 'OPERADOR_PORTUARIO')`)
    .run().lastInsertRowid;
})();

let seq = 0;
function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org).lastInsertRowid;
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'procurement')")
    .run(id);
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const DE_A = usuario("bitac_de_a", ORG_A);
const DE_B = usuario("bitac_de_b", ORG_B);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/procurement", router);

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    headers: { Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// La siembra NO pasa por la ruta a propósito: lo que se mide es la lectura de
// la bitácora, y crear una orden de compra por HTTP arrastra proveedor,
// renglones y aprobaciones que no tienen nada que ver con lo que se defiende.
// Las columnas obligatorias se leen del esquema para no escribir nombres de
// memoria —el error que más veces he cometido en esta sesión—.
function sembrar(tabla, org, extra = {}) {
  const cols = db.prepare(`PRAGMA table_info(${tabla})`).all();
  // La empresa solo se escribe si la tabla la tiene: `inventory_reservations`
  // no, y pasarla igual rompe con error de SQL en vez de medir algo.
  const fila = { ...(org === undefined ? {} : { organization_id: org }), ...extra };
  for (const c of cols) {
    if (c.name === "id" || c.dflt_value !== null || !c.notnull) continue;
    if (fila[c.name] !== undefined) continue;
    // El texto lleva un contador: varias tablas tienen columnas únicas (el SKU
    // del artículo, entre otras) y un literal fijo choca en la segunda fila.
    fila[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : `x${++seq}`;
  }
  const nombres = Object.keys(fila);
  const id = db.prepare(
    `INSERT INTO ${tabla} (${nombres.join(",")})
     VALUES (${nombres.map(() => "?").join(",")})`)
    .run(...nombres.map(n => fila[n])).lastInsertRowid;
  return id;
}

function anotar(tipo, id, actor, detalles) {
  db.prepare(`INSERT INTO entity_events
    (entity_type, entity_id, action, actor_id, details_json)
    VALUES (?,?,?,?,?)`)
    .run(tipo, String(id), "created", actor.id, JSON.stringify(detalles));
}

test("la bitácora de una orden de compra de A no se abre desde B", async () => {
  const orden = sembrar("purchase_orders", ORG_A);
  anotar("purchase_order", orden, DE_A,
    { costo_unitario: 1234567, moneda: "COP", proveedor: "el de A" });

  // Primero la dueña, o esto no estaría midiendo el cruce: una ruta que
  // responda 404 a todo el mundo pasaría la mitad de abajo sin defender nada.
  const propia = await call(`/procurement/events/purchase_order/${orden}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(Array.isArray(propia.body) && propia.body.length >= 1,
    "la dueña no ve su propia bitácora: " + JSON.stringify(propia.body).slice(0, 200));

  const ajena = await call(`/procurement/events/purchase_order/${orden}`, DE_B);
  assert.equal(ajena.status, 404, JSON.stringify(ajena.body));
  assert.ok(!Array.isArray(ajena.body) || ajena.body.length === 0,
    "la empresa B leyó la bitácora de una orden de A: ahí está quién hizo qué, " +
    "cuándo, y el costo unitario con su moneda");
});

test("tampoco por la bitácora de un artículo, una bodega ni una recepción", async () => {
  const casos = [
    { tipo: "inventory_item",  tabla: "inventory_items",
      porque: "el artículo dice qué compra la otra empresa y a qué costo" },
    { tipo: "warehouse",       tabla: "warehouses",
      porque: "la bodega dice dónde opera la otra empresa" },
    { tipo: "goods_receipt",   tabla: "goods_receipts",
      porque: "la recepción dice qué le llegó y de qué orden" },
    { tipo: "purchase_request", tabla: "purchase_requests",
      porque: "la solicitud dice qué está por comprar" },
  ];
  for (const c of casos) {
    const id = sembrar(c.tabla, ORG_A);
    anotar(c.tipo, id, DE_A, { nota: "de A" });

    const propia = await call(`/procurement/events/${c.tipo}/${id}`, DE_A);
    assert.equal(propia.status, 200,
      `la dueña perdió su propia bitácora de ${c.tipo}: ` +
      JSON.stringify(propia.body).slice(0, 200));
    assert.ok(propia.body.length >= 1, `${c.tipo}: la dueña no ve su anotación`);

    const ajena = await call(`/procurement/events/${c.tipo}/${id}`, DE_B);
    assert.equal(ajena.status, 404,
      `B abrió la bitácora de ${c.tipo} de A. ${c.porque}`);
  }
});

test("la reserva se acota por su bodega, que es de donde cuelga", async () => {
  // `inventory_reservations` NO tiene columna de empresa: cuelga de item y
  // bodega. Si el mapa la resolviera por una columna que no existe, la consulta
  // fallaría con error de SQL —500— y no con 404, así que esto distingue
  // «acotado» de «roto».
  const bodegaA = sembrar("warehouses", ORG_A);
  const itemA = sembrar("inventory_items", ORG_A);
  const reserva = sembrar("inventory_reservations", undefined,
    { warehouse_id: bodegaA, item_id: itemA, quantity: 1, status: "active",
      created_by: DE_A.id });
  anotar("inventory_reservation", reserva, DE_A, { nota: "de A" });

  const propia = await call(`/procurement/events/inventory_reservation/${reserva}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.length >= 1, "la dueña no ve la bitácora de su reserva");

  const ajena = await call(`/procurement/events/inventory_reservation/${reserva}`, DE_B);
  assert.equal(ajena.status, 404, JSON.stringify(ajena.body));
});

test("un tipo de entidad desconocido se rechaza, no pasa de largo", async () => {
  // Si lo desconocido pasara, el mapa dejaría de valer el día que alguien
  // registre un tipo nuevo —y ese día nada avisaría—.
  const r = await call("/procurement/events/tipo_que_no_existe/1", DE_A);
  assert.equal(r.status, 400, JSON.stringify(r.body));

  // Y el mapa tiene que cubrir TODO lo que la ruta de compras anota hoy. Esto
  // se deriva del código, no de una lista escrita a mano: una copia a mano se
  // desfasa, y entonces mide lo desactualizada que está la copia.
  const fuente = require("node:fs")
    .readFileSync(require("node:path").join(__dirname, "..", "routes", "procurement.js"), "utf8")
    .split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  const tipos = [...new Set(
    [...fuente.matchAll(/\bevent\("([a-z_]+)"/g)].map(m => m[1]))].sort();
  assert.ok(tipos.length >= 7, `se esperaban los tipos anotados, salieron ${tipos.length}`);
  for (const t of tipos) {
    const r = await call(`/procurement/events/${t}/999999`, DE_A);
    assert.notEqual(r.status, 400,
      `el tipo «${t}» se anota en la bitácora y el mapa de alcance no lo ` +
      `conoce, así que su bitácora queda inalcanzable para su propia dueña`);
  }
});
