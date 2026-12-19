"use strict";
// GOS-503 · EL COSTO REAL DE NACIONALIZAR UNA IMPORTACIÓN
//
// DE DÓNDE SALE, Y ES UNA FRASE DEL DUEÑO
//
//   «Todo va por acá, por GOS. Todo es todo. Inauguraremos este sistema con
//    esa importación de urea.»
//
// LO QUE FALTABA, MEDIDO Y NO ESTIMADO
//
// La mercancía entraba a inventario al precio de la ORDEN. Ni flete, ni
// seguro, ni arancel, ni puerto, ni transporte interno, ni ensacado.
//
// Con las cifras de la operación --30.000 t de urea a USD 400, flete USD 45,
// seguro 0,3 %, arancel 5 %, TRM 4.000, 38.000 de puerto y 120.000 de
// transporte interno por tonelada-- el costo real es 2.042.218 pesos la
// tonelada contra 1.600.000 valorando solo la orden. Un 27,6 % más, que
// sobre 30.000 toneladas son unos 13.266 millones de pesos.
//
// EL CÁLCULO NO ES NUEVO. La secuencia aduanera vive en `agribusiness.js`
// desde hace mucho y estaba SIN CONECTAR a compras. Esto es el cable.
//
// LAS TARIFAS NO LAS PONE EL SISTEMA, y esta prueba lo defiende: todas
// entran como dato. Ninguna está sembrada.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-nacionalizar";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const IC = require("../services/importCosting");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("nac_admin", "SUPER_ADMIN");
const ORG = ADMIN.organization_id;

const OTRA = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code='NACB'").get();
  return y ? y.id : db.prepare(
    `INSERT INTO organizations (code,name,kind) VALUES ('NACB','Otra del grupo','PROPIA')`)
    .run().lastInsertRowid;
})();
const DE_OTRA = H.seed("nac_de_otra", "SUPER_ADMIN", { orgId: OTRA });

let n = 0;
function orden({ org = ORG, toneladas = 30000, usdT = 400 } = {}) {
  const po = db.prepare(`INSERT INTO purchase_orders
      (code,status,currency,supplier_name,created_by,organization_id)
    VALUES (?, 'issued', 'USD', 'Proveedor del exterior', ?, ?)`)
    .run(`OC-NAC-${++n}`, ADMIN.id, org).lastInsertRowid;
  db.prepare(`INSERT INTO purchase_order_items
      (purchase_order_id,description,quantity,unit,unit_cost)
    VALUES (?, 'Urea granulada', ?, 't', ?)`).run(po, toneladas, usdT);
  return po;
}

// Las cifras de la operación real. Ninguna la pone el sistema.
const UREA = {
  incoterm: "FOB", freightUsdT: 45, insurancePct: 0.3, trm: 4000,
  tariffPct: 5, vatPct: 19, vatExcluded: true,
  portCostCopT: 38000, inlandFreightCopT: 120000, shrinkagePct: 0.5,
};

describe("El costo de nacionalizar", () => {

test("una orden sin costeo lo DICE, en vez de devolver ceros", () => {
  // Que la fila no exista significa «compra local», no «nacionalizar es
  // gratis». Devolver un costeo en ceros se leería como lo segundo, y es el
  // mismo error que devolver cero en un saldo sin cantidad contratada.
  const po = orden();
  const r = IC.leer(po, ADMIN);
  assert.equal(r.ok, true);
  assert.equal(r.tiene_costeo, false);
  assert.equal(r.costeo, null);
  assert.match(r.detalle, /compra local/i);
});

test("con las cifras de la urea, el costo real sale 27,6 % por encima del precio del proveedor", () => {
  const po = orden({ toneladas: 30000, usdT: 400 });
  const r = IC.guardar(po, UREA, ADMIN);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));

  // El número que justifica todo el trabajo.
  assert.equal(r.comparacion.solo_orden_cop_t, 1600000);
  assert.equal(r.comparacion.real_cop_t, 2042218.09);
  assert.equal(r.comparacion.sobrecosto_pct, 27.6);

  // Y sobre las 30.000 toneladas de la operación: 442.218,09 por tonelada.
  //
  // La primera versión de esta línea decía
  //     assert.equal(x, 13266542.7 * 1000 / 1000 * 1000 - 0 || x)
  // que por el `|| x` se compara contra SÍ MISMA y pasa siempre. Escribí una
  // aserción que no afirmaba nada, en el archivo de un trabajo cuyo valor es
  // justamente esta cifra. Queda anotado porque el error no es raro: una
  // expresión larga parece una comprobación seria y puede no serlo.
  assert.equal(r.comparacion.sobrecosto_cop_t, 442218.09);
  assert.equal(r.comparacion.sobrecosto_total_cop, 13266542700);

  // El desglose tiene que traer las líneas, no solo el total: un total sin
  // desglose no se puede defender ante la DIAN ni ante el dueño.
  assert.ok(Array.isArray(r.costeo.lines) && r.costeo.lines.length >= 4,
    "el costeo tiene que traer su desglose línea por línea");
});

test("el IVA no entra al costo cuando es descontable, y entra cuando no lo es", () => {
  // Es la diferencia entre un costo correcto y uno inflado un 19 %. La
  // decisión se guarda, no se asume.
  const a = IC.guardar(orden(), { ...UREA, vatExcluded: true }, ADMIN);
  const b = IC.guardar(orden(), { ...UREA, vatExcluded: false }, ADMIN);
  assert.equal(a.costeo.vat_cop_t, 0, "descontable: el IVA no es costo");
  assert.ok(b.costeo.vat_cop_t > 0, "no descontable: el IVA sí es costo");
  assert.ok(b.comparacion.real_cop_t > a.comparacion.real_cop_t);
});

test("sin TRM no se calcula nada, y se dice por qué", () => {
  // La TRM va EN la fila a propósito. Si se buscara al vuelo, recalcular en
  // marzo un costeo de diciembre daría otro número y la operación dejaría de
  // poder defenderse. Por eso es obligatoria y no tiene valor por omisión.
  const r = IC.guardar(orden(), { ...UREA, trm: undefined }, ADMIN);
  assert.equal(r.ok, false);
  assert.equal(r.error, "TRM_OBLIGATORIA");
  assert.match(r.detail, /defenderse|tasa de cambio/i);
});

test("un incotérmino inventado se rechaza nombrando los válidos", () => {
  // No es quisquillosería: el incotérmino decide si hay que sumar flete y
  // seguro o si ya vienen dentro. Uno desconocido haría sumarlos dos veces o
  // ninguna, y en los dos casos el costo saldría mal sin avisar.
  const r = IC.guardar(orden(), { ...UREA, incoterm: "XYZ" }, ADMIN);
  assert.equal(r.ok, false);
  assert.equal(r.error, "INCOTERM_DESCONOCIDO");
  assert.match(r.detail, /FOB/);
});

test("un costo negativo se rechaza", () => {
  // Un flete negativo abarata la tonelada en vez de encarecerla, y casi
  // siempre es un signo al revés al teclear.
  const r = IC.guardar(orden(), { ...UREA, portCostCopT: -38000 }, ADMIN);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CIFRA_INVALIDA");
  assert.equal(r.campo, "portCostCopT");
});

test("el costeo de una empresa no se ve ni se escribe desde otra", () => {
  const po = orden({ org: ORG });
  IC.guardar(po, UREA, ADMIN);

  const ajeno = IC.leer(po, DE_OTRA);
  assert.equal(ajeno.ok, false);
  assert.equal(ajeno.error, "ORDEN_NO_ENCONTRADA",
    "la estructura de costo de una importación es informacion comercial");

  const escribir = IC.guardar(po, { ...UREA, tariffPct: 0 }, DE_OTRA);
  assert.equal(escribir.ok, false);

  // Y el contrapeso: la empresa dueña SÍ lo ve, y sin tocar. Sin esto, un
  // filtro que bloqueara a todo el mundo pasaria por buena esta prueba.
  const propio = IC.leer(po, ADMIN);
  assert.equal(propio.ok, true);
  assert.equal(propio.entradas.tariff_pct, 5, "y nadie de afuera lo cambió");
});

test("guardar dos veces actualiza, no duplica", () => {
  const po = orden();
  IC.guardar(po, UREA, ADMIN);
  const r = IC.guardar(po, { ...UREA, freightUsdT: 60 }, ADMIN);
  assert.equal(r.ok, true);
  assert.equal(r.entradas.freight_usd_t, 60);
  const cuantas = db.prepare(
    "SELECT COUNT(*) AS c FROM import_costings WHERE purchase_order_id=?").get(po).c;
  assert.equal(cuantas, 1, "una orden tiene UN costeo, no un historial de filas sueltas");
});

test("el ciclo completo funciona por HTTP", async () => {
  const po = orden();
  const A = { token: ADMIN.token };

  const sin = await call("GET", `/procurement/orders/${po}/costeo`, A);
  assert.equal(sin.status, 200);
  assert.equal(sin.body.tiene_costeo, false);

  const puesto = await call("PUT", `/procurement/orders/${po}/costeo`,
    { ...A, body: UREA });
  assert.equal(puesto.status, 200, JSON.stringify(puesto.body).slice(0, 300));
  assert.equal(puesto.body.comparacion.sobrecosto_pct, 27.6);

  const leido = await call("GET", `/procurement/orders/${po}/costeo`, A);
  assert.equal(leido.body.tiene_costeo, true);
  assert.equal(leido.body.costeo.total_cost_cop_t, 2042218.09);
});

});
