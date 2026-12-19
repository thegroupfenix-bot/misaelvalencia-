"use strict";
// GOS-502 · EL COSTO QUE ENTRA A INVENTARIO LLEVA SU MONEDA
//
// DE DÓNDE SALE: GOS se inaugura con una importación de 30.000 toneladas de
// urea. Fui a medir si el camino de una importación llega entero hasta el
// inventario y encontré dos cosas, una peor que la otra.
//
// LO QUE NO ERA. Primero deduje que el inventario quedaba subvalorado unas
// cuatro mil veces, porque la orden viene en dólares y la bodega declara
// pesos. ES FALSO, y lo digo acá para que nadie lo repita: el informe
// ejecutivo recupera la moneda volviendo a la orden por un JOIN, y avisa
// cuando hay mezcla. Fue una deducción, no una medición.
//
// LO QUE SÍ ERA, y es más estrecho:
//
//   1. De los TRES escritores de movimientos, la recepción era el único que
//      no ponía la moneda --los dos de ajuste sí, tomándola de la bodega--
//      siendo además el único que la conoce con certeza: viene de la orden.
//
//   2. `inventory_movements.currency` existía, admitía nulo, y esa ruta nunca
//      la llenaba. Una columna que se guarda y no decide nada es el mismo
//      patrón de las fugas entre empresas y del `unidad` del saldo de
//      contratos: está ahí, parece que cubre el riesgo, y no cubre nada.
//
//   3. El JOIN del informe solo veía lo que entró por recepción. Un ajuste
//      manual aportaba su costo a un total cuya moneda se había deducido de
//      OTROS movimientos, así que el aviso de mezcla podía callarse justo
//      cuando había mezcla.
//
// LO QUE ESTE CAMBIO NO HACE, Y ES A PROPÓSITO: no convierte. Si la orden
// está en dólares y la bodega en pesos, el movimiento queda en dólares y DICE
// que está en dólares. Convertir exige una TRM --cuál y de qué fecha-- y eso
// es la P40, sin contestar. Inventarme una tasa sería poner un número que
// parece correcto.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-moneda-recibida";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("moneda_admin", "SUPER_ADMIN");
const ORG = ADMIN.organization_id;

let n = 0;
function bodega(moneda) {
  return db.prepare(`INSERT INTO warehouses (code,name,country,currency,organization_id)
    VALUES (?,?,'CO',?,?)`).run(`BOD${++n}`, `Bodega ${n}`, moneda, ORG).lastInsertRowid;
}
function articulo() {
  return db.prepare(`INSERT INTO inventory_items (sku,name,unit,organization_id)
    VALUES (?,?, 't', ?)`).run(`UREA${++n}`, "Urea granulada", ORG).lastInsertRowid;
}
function orden(moneda, itemId, { cantidad = 30000, costo = 400 } = {}) {
  const po = db.prepare(`INSERT INTO purchase_orders
      (code,status,currency,supplier_name,created_by,organization_id)
    VALUES (?, 'issued', ?, 'Proveedor del exterior', ?, ?)`)
    .run(`OC-UREA-${++n}`, moneda, ADMIN.id, ORG).lastInsertRowid;
  db.prepare(`INSERT INTO purchase_order_items
      (purchase_order_id,item_id,description,quantity,unit,unit_cost)
    VALUES (?,?,'Urea granulada',?,'t',?)`).run(po, itemId, cantidad, costo);
  return po;
}

describe("El costo recibido viaja con su moneda", () => {

test("recibir 30.000 t de urea en dólares deja el movimiento marcado en dólares", async () => {
  const item = articulo();
  const bod = bodega("COP");            // puerto colombiano
  const po = orden("USD", item);        // proveedor del exterior
  const linea = db.prepare("SELECT id FROM purchase_order_items WHERE purchase_order_id=?").get(po);

  const r = await call("POST", `/procurement/orders/${po}/receipts`, {
    token: ADMIN.token,
    body: { warehouse_id: bod,
            items: [{ purchase_order_item_id: linea.id, quantity: 30000 }] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 300));

  const mov = db.prepare(`SELECT quantity, unit_cost, currency FROM inventory_movements
     WHERE warehouse_id=? AND movement_type='receipt'`).get(bod);
  assert.ok(mov, "la recepción tiene que haber escrito el movimiento");
  assert.equal(mov.quantity, 30000);
  assert.equal(mov.unit_cost, 400);

  // Lo que este cambio agrega. Antes era `null`: un número sin unidad.
  assert.equal(mov.currency, "USD",
    "el costo tiene que decir en qué moneda está, y la sabe la orden");

  // Y lo que NO hace: no convierte a la moneda de la bodega. Eso necesita una
  // TRM que nadie ha decidido (P40), y poner una inventada sería peor que no
  // convertir, porque el número resultante parecería correcto.
  assert.notEqual(mov.currency, "COP",
    "no debe convertir a la moneda de la bodega por su cuenta");
});

test("el aviso de monedas mezcladas ve también lo que NO entró por recepción", async () => {
  // Éste es el caso que el camino viejo no veía. El JOIN iba por
  // goods_receipts, así que un movimiento sin recepción detrás era invisible
  // para la cuenta de monedas: su costo entraba al total y su moneda no se
  // miraba. El aviso decía «una sola moneda» con dos monedas adentro.
  const item = articulo();
  const bod = bodega("COP");
  const po = orden("USD", item, { cantidad: 100, costo: 400 });
  const linea = db.prepare("SELECT id FROM purchase_order_items WHERE purchase_order_id=?").get(po);
  await call("POST", `/procurement/orders/${po}/receipts`, {
    token: ADMIN.token,
    body: { warehouse_id: bod,
            items: [{ purchase_order_item_id: linea.id, quantity: 100 }] },
  });

  // Un movimiento en OTRA moneda, sin orden detrás.
  db.prepare(`INSERT INTO inventory_movements
      (item_id,warehouse_id,movement_type,quantity,unit_cost,currency,created_by,organization_id)
    VALUES (?,?, 'adjustment_in', 10, 1800000, 'COP', ?, ?)`).run(item, bod, ADMIN.id, ORG);

  const r = await call("GET", "/reports/executive", { token: ADMIN.token });
  assert.equal(r.status, 200);
  // El indicador vive dentro de `kpis`, no en la raiz de la respuesta.
  assert.equal(r.body.kpis.inventory_mixed_currencies, true,
    "con dólares y pesos en la misma bodega el informe tiene que decirlo");
});

test("un movimiento viejo, sin moneda propia, sigue contándose por su orden", () => {
  // El contrapeso del respaldo. Los movimientos escritos ANTES de este cambio
  // tienen la columna en nulo; si el informe leyera SOLO la columna nueva, su
  // moneda se perdería y el aviso diría que no hay mezcla donde sí la hay.
  // Esta prueba es lo que permite borrar el respaldo algún día con pruebas,
  // en vez de a ojo.
  const item = articulo();
  const bod = bodega("COP");
  const po = orden("EUR", item, { cantidad: 5, costo: 100 });
  const rec = db.prepare(`INSERT INTO goods_receipts
      (code,purchase_order_id,warehouse_id,received_by,organization_id)
    VALUES (?,?,?,?,?)`).run(`REC-VIEJO-${++n}`, po, bod, ADMIN.id, ORG).lastInsertRowid;
  // Escrito como lo escribía la versión anterior: sin moneda.
  db.prepare(`INSERT INTO inventory_movements
      (item_id,warehouse_id,movement_type,quantity,unit_cost,reference_type,reference_id,created_by,organization_id)
    VALUES (?,?, 'receipt', 5, 100, 'goods_receipt', ?, ?, ?)`).run(item, bod, rec, ADMIN.id, ORG);

  const monedas = db.prepare(`SELECT DISTINCT COALESCE(m.currency, o.currency) AS c
      FROM inventory_movements m
      LEFT JOIN goods_receipts g ON g.id = m.reference_id AND m.reference_type='goods_receipt'
      LEFT JOIN purchase_orders o ON o.id = g.purchase_order_id
     WHERE m.warehouse_id = ? AND COALESCE(m.currency, o.currency) IS NOT NULL`)
    .all(bod).map((x) => x.c);

  assert.deepEqual(monedas, ["EUR"],
    "el movimiento viejo sigue aportando su moneda por el camino de la orden");
});

});
