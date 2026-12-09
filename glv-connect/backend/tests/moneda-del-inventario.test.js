"use strict";
// ─── GOS-103 · LA MONEDA DEL INVENTARIO · respuesta 12 del dueño ────────────
//
// > «Colombia: fletes en pesos para transporte terrestre, marítimos en dólares,
// >  inventarios en dólares. En Colombia debemos tener una sección de
// >  inventario en pesos.»
//
// EL DEFECTO QUE ESTO CIERRA, Y LO HABÍA ESCRITO YO MISMO
//
// `inventory_movements.unit_cost` era una columna de DINERO SIN COLUMNA DE
// MONEDA, en un sistema que maneja COP, USD y BRL. La valorización sumaba
// costos de monedas desconocidas en un solo número y devolvía
// `inventory_value_sin_moneda: true` para avisar de que la cifra no significaba
// nada. Estaba anotado en la cola de trabajo como defecto de integridad
// financiera.
//
// Lo que faltaba era la respuesta 12, y dice las DOS cosas sobre Colombia:
// inventarios en dólares, y una sección en pesos. Eso no es una contradicción:
// es que la moneda es DE LA BODEGA.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN DE VERDAD
//
// Que no se sumen pesos con dólares, que los movimientos viejos NO reciban una
// moneda inventada, y que declarar la moneda de una bodega no reescriba
// valorizaciones que ya se reportaron.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-moneda-inventario";
process.env.NODE_ENV = "test";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const db = require("../db/database");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/procurement", require("../routes/procurement"));

describe("La moneda del inventario", () => {

let server, base, TOKEN, UID, ITEM, EMPRESA;

before(() => new Promise(r => {
  // GOS-108 · El autor tiene empresa, y la bodega y el artículo se siembran
  // con la misma: desde que el inventario tiene alcance, una fila sin empresa
  // no la ve ninguna consulta acotada.
  EMPRESA = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get().id;
  UID = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed,organization_id)
    VALUES ('mon_inv',?,'SUPER_ADMIN','Moneda','mon_inv@t.glv',1,0,1,?)`)
    .run(bcrypt.hashSync("x", 10), EMPRESA).lastInsertRowid;
  TOKEN = jwt.sign({ id: UID, username: "mon_inv", role: "SUPER_ADMIN" },
                   process.env.JWT_SECRET, { expiresIn: "1h" });
  // Las columnas se leyeron del esquema y no de memoria: `inventory_items` usa
  // `unit`, no `uom`, y `warehouses` no tiene `created_by`. Ya me costó una
  // corrida hoy escribirlo al revés.
  ITEM = db.prepare(`INSERT INTO inventory_items (sku, name, unit, created_by, organization_id)
    VALUES ('SKU-MON','Sacos','UN',?,?)`).run(UID, EMPRESA).lastInsertRowid;
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function api(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Cookie: `glv_token=${TOKEN}` },
    body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

const bodega = (code, pais, moneda = null) =>
  db.prepare("INSERT INTO warehouses (code,name,country,currency,organization_id) VALUES (?,?,?,?,?)")
    .run(code, `Bodega ${code}`, pais, moneda, EMPRESA).lastInsertRowid;

const entrada = (wid, cantidad, costo) =>
  api("POST", "/procurement/movements", { item_id: ITEM, warehouse_id: wid,
    movement_type: "receipt", quantity: cantidad, unit_cost: costo });

// La fila de existencias de UNA bodega.
//
// Se filtra por `warehouse_id` ACÁ y no en la URL, y es una corrección a mi
// primera versión: `GET /procurement/stock` recibe `_req` —no acepta
// parámetros— así que `?warehouse_id=` no filtraba nada y el ayudante devolvía
// la primera bodega que tuviera este artículo, que casi nunca era la de la
// prueba. Todas las pruebas comparten el mismo artículo, así que el filtro por
// bodega es obligatorio para que cada una mida la suya.
const stockDe = async (wid) => {
  const r = await api("GET", "/procurement/stock");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = r.body.find(x => x.item_id === ITEM && x.warehouse_id === wid);
  assert.ok(fila, `no hay existencias del artículo en la bodega ${wid}`);
  return fila;
};

// ─── EL MOVIMIENTO HEREDA LA MONEDA DE SU BODEGA ───────────────────────────

test("el movimiento toma la moneda de la bodega, no la del cliente", async () => {
  // La moneda la pone la BODEGA. Dejar que la mande quien captura permitiría
  // meter pesos y dólares en la misma bodega, que es el defecto que esto cierra.
  const w = bodega("BOD-USD", "US", "USD");
  const r = await entrada(w, 100, 12);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT currency FROM inventory_movements WHERE id = ?")
    .get(r.body.id).currency, "USD");
});

test("LA SECCIÓN EN PESOS: una bodega colombiana valora en COP", async () => {
  // Es literalmente lo que la respuesta 12 pidió. Y lo importante es que
  // convive con la de dólares sin que nadie sume las dos.
  const w = bodega("BOD-COP", "CO", "COP");
  await entrada(w, 10, 50000);
  const s = await stockDe(w);
  assert.equal(s.warehouse_currency, "COP");
  assert.equal(s.inventory_value_currency, "COP");
  assert.equal(s.inventory_value, 500000);
  assert.equal(s.inventory_value_by_currency.COP, 500000);
});

test("NO SE SUMAN pesos con dólares en la misma bodega", async () => {
  // El caso que el defecto permitía. Si una bodega llegó a tener movimientos en
  // dos monedas —porque se declaró una y después otra—, la valorización NO
  // devuelve un número suelto: devuelve uno por moneda y lo dice.
  const w = bodega("BOD-MIX", "CO", "COP");
  await entrada(w, 10, 50000);          // 500.000 COP
  db.prepare("UPDATE warehouses SET currency = 'USD' WHERE id = ?").run(w);
  await entrada(w, 10, 12);             // 120 USD

  const s = await stockDe(w);
  assert.equal(s.inventory_value, null,
    "un número suelto que mezcle pesos y dólares es justo el defecto");
  assert.equal(s.inventory_value_currency, null);
  assert.equal(s.inventory_value_by_currency.COP, 500000);
  assert.equal(s.inventory_value_by_currency.USD, 120);
  assert.match(s.aviso_mezcla, /no es un total/);
});

// ─── LOS MOVIMIENTOS VIEJOS NO RECIBEN UNA MONEDA INVENTADA ────────────────

test("un movimiento de una bodega SIN moneda queda sin moneda, y entra igual", async () => {
  // Exigir la moneda habría roto el registro de movimientos en una instalación
  // donde ninguna bodega la tiene declarada. Mejorar no es dañar lo que
  // funciona: se registra y la valorización lo dice aparte.
  const w = bodega("BOD-SIN", "CO", null);
  const r = await entrada(w, 10, 1000);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT currency FROM inventory_movements WHERE id = ?")
    .get(r.body.id).currency, null);

  const s = await stockDe(w);
  assert.equal(s.valor_sin_moneda, 10000);
  assert.equal(s.inventory_value, null, "sin moneda no hay cifra cualificada");
  // [Nn] y no "no": el aviso empieza la frase, así que va en mayúscula. Es la
  // SEGUNDA vez hoy que escribo una expresión regular con la minúscula de una
  // palabra que encabeza oración —la primera fue el aviso de transmisión de la
  // factura— y las dos veces la prueba me lo dijo al instante.
  assert.match(s.aviso, /[Nn]o se les asigna una/);
});

test("declarar la moneda NO reescribe los movimientos ya registrados", async () => {
  // LA DECISIÓN QUE MÁS CONVIENE EXPLICAR.
  //
  // Era tentador: al declarar que la bodega es colombiana, rellenar COP en sus
  // movimientos viejos. Y sería inventar: un costo capturado en dólares no se
  // vuelve pesos porque alguien declare después la moneda de la bodega, y
  // reescribirlo cambiaría una valorización que ya se reportó.
  const w = bodega("BOD-DESPUES", "CO", null);
  await entrada(w, 10, 1000);

  const d = await api("PATCH", `/procurement/warehouses/${w}/currency`,
                      { currency: "COP" });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.movimientos_sin_moneda, 1);
  assert.match(d.body.aviso, /[Nn]O se les asigna COP|no se les asigna COP/);

  // El viejo sigue sin moneda…
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM inventory_movements
    WHERE warehouse_id = ? AND currency IS NULL`).get(w).n, 1);
  // …y el nuevo sí la hereda.
  await entrada(w, 5, 2000);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM inventory_movements
    WHERE warehouse_id = ? AND currency = 'COP'`).get(w).n, 1);

  // Y la valorización separa las dos cosas en vez de sumarlas.
  const s = await stockDe(w);
  assert.equal(s.valor_sin_moneda, 10000);
  assert.equal(s.inventory_value_by_currency.COP, 10000);
});

test("una moneda que el sistema no conoce se rechaza", async () => {
  // Se valida contra el motor de dinero y no contra una lista propia: una
  // segunda lista de monedas es cómo se separa de la que calcula.
  const w = bodega("BOD-RARA", "CO", null);
  const r = await api("PATCH", `/procurement/warehouses/${w}/currency`,
                      { currency: "XYZ" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /no está registrada/);
});

test("la bodega se crea ya con su moneda", async () => {
  const r = await api("POST", "/procurement/warehouses",
    { code: "BOD-NUEVA", name: "Bodega nueva", country: "CO", currency: "cop" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.currency, "COP", "la moneda se normaliza a mayúsculas");
});

test("la moneda NO se deduce del país de la bodega, y es a propósito", async () => {
  // Era tentador: la bodega tiene país, así que CO daría COP. Pero la respuesta
  // 12 dice las DOS cosas sobre Colombia —inventarios en dólares, y una sección
  // en pesos— así que una bodega colombiana puede ser de las dos clases.
  // Deducirlo elegiría una de las dos lecturas y la escribiría en la base como
  // si el dueño la hubiera dicho.
  const r = await api("POST", "/procurement/warehouses",
    { code: "BOD-CO-SIN", name: "Colombiana sin moneda", country: "CO" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.currency, null,
    "si esto empieza a traer COP, alguien decidió por el dueño");
});

});
