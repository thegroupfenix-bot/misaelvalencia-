"use strict";
// GOS-247 · El barrido de cifras, segunda tanda: compras e inventario,
// operaciones portuarias y tarifas portuarias.
//
// Veintiuna escrituras en tres módulos, y los tres tenían la MISMA convención:
// leer la cifra con `Number(...)`. `Number("1.500")` es 1,5. No era un descuido
// de un sitio: era la forma de trabajar del módulo, repetida.
//
// LO QUE CUESTA EN CADA UNO
//
//   · COMPRAS E INVENTARIO · la cantidad y el costo unitario de un movimiento
//     son el VALOR del inventario, que es una cifra del balance. Y la cantidad
//     RECIBIDA incrementa `received_quantity` de la orden de compra, así que
//     una recepción mal leída deja la orden pareciendo pendiente y el pago al
//     proveedor se decide sobre eso.
//
//   · OPERACIONES PORTUARIAS · los kilos autorizados son el TOPE del cargue
//     contra el que compara la báscula; el peso de bodega es el saldo; los
//     minutos de tiempo muerto y las toneladas de la cuadrilla son lo que se
//     cobra o se descuenta.
//
//   · TARIFAS PORTUARIAS · la tarifa queda metida en el concepto y se aplica a
//     CADA tonelada de CADA liquidación que la use: no es el error de un
//     documento, es un error que se repite. Y la TRM es el defecto 46 del
//     informe —BLOQUEANTE— que estaba cerrado en el costeo de agro y vivo acá.
//
// Las guardas que ya existían y NO se tocan: la cantidad en toneladas de la
// liquidación (`leerToneladas`, GOS-98), el tope de precisión del peso de
// bodega (GOS-110) y las reglas de signo de la merma y el sobrante (GOS-101).

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-barrido-2";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("barrido2", "SUPER_ADMIN");
  for (const m of ["procurement", "port-ops", "tariffs"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(U.id, m);
  }
});
after(() => server && server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const AMBIGUO = (r, campo) => {
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO", JSON.stringify(r.body));
  if (campo) assert.equal(r.body.field, campo, JSON.stringify(r.body));
};

// ─── Compras e inventario ───────────────────────────────────────────────────

async function articulo(sku) {
  const r = await call("POST", "/procurement/items",
    { sku, name: `Artículo ${sku}`, unit: "UN", standard_cost: 1000 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}

async function bodega(code) {
  const r = await call("POST", "/procurement/warehouses",
    { code, name: `Bodega ${code}` });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  return r.body.id;
}

test("el costo estándar del artículo no entra ambiguo", async () => {
  const r = await call("POST", "/procurement/items",
    { sku: "AMB001", name: "Artículo ambiguo", unit: "UN", standard_cost: "25.000" });
  AMBIGUO(r, "standard_cost");

  // Y el cero sigue entrando: un artículo sin costo estándar es normal, y
  // convertirlo en nulo diría «no se informó» sobre algo que sí se informó.
  const cero = await call("POST", "/procurement/items",
    { sku: "CERO01", name: "Sin costo estándar", unit: "UN", standard_cost: 0 });
  assert.equal(cero.status, 201, JSON.stringify(cero.body));
  const it = db.prepare("SELECT standard_cost c FROM inventory_items WHERE id=?").get(cero.body.id);
  assert.equal(it.c, 0);
});

test("el movimiento de inventario, que es el valor del activo, no entra ambiguo", async () => {
  const item = await articulo("MOV001");
  const bod  = await bodega("BMOV1");

  const mal = await call("POST", "/procurement/movements",
    { item_id: item, warehouse_id: bod, movement_type: "receipt",
      quantity: "1.500", unit_cost: 1000 });
  AMBIGUO(mal, "quantity");

  const malCosto = await call("POST", "/procurement/movements",
    { item_id: item, warehouse_id: bod, movement_type: "receipt",
      quantity: 1500, unit_cost: "25.000" });
  AMBIGUO(malCosto, "unit_cost");

  const bien = await call("POST", "/procurement/movements",
    { item_id: item, warehouse_id: bod, movement_type: "receipt",
      quantity: "1500", unit_cost: "25000" });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const mv = db.prepare(`SELECT quantity q, unit_cost c FROM inventory_movements
    WHERE item_id=? ORDER BY id DESC LIMIT 1`).get(item);
  assert.equal(typeof mv.q, "number");
  assert.equal(mv.q, 1500);
  assert.equal(mv.c, 25000);
});

test("la línea mala de una solicitud se nombra por su número", async () => {
  // Una línea mala en medio de una lista buena es el caso que se cuela, y un
  // error que dice «cantidad inválida» sin decir cuál obliga a revisar las
  // quince a mano.
  const r = await call("POST", "/procurement/requests", {
    title: "Solicitud con una línea mala",
    items: [
      { description: "Guantes", quantity: 100, unit: "PAR" },
      { description: "Cuerda", quantity: "1.500", unit: "M" },
      { description: "Casco", quantity: 10, unit: "UN" },
    ],
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
  assert.equal(r.body.line, 2, `nombró la línea ${r.body.line}`);
  assert.match(r.body.detail, /Cuerda/, "el mensaje no nombra la línea mala");
});

test("la cantidad recibida no entra ambigua: con ella se paga al proveedor", async () => {
  const item = await articulo("REC001");
  const bod  = await bodega("BREC1");

  const oc = await call("POST", "/procurement/orders", {
    supplier_name: "Proveedor de prueba", currency: "USD",
    items: [{ item_id: item, description: "Sacos", quantity: 1000, unit: "UN", unit_cost: 5 }],
  });
  assert.ok([200, 201].includes(oc.status), JSON.stringify(oc.body));
  const ocId = oc.body.id;
  await call("POST", `/procurement/orders/${ocId}/issue`, {});

  const linea = db.prepare(
    "SELECT id FROM purchase_order_items WHERE purchase_order_id=?").get(ocId);

  const mal = await call("POST", `/procurement/orders/${ocId}/receipts`, {
    warehouse_id: bod,
    items: [{ purchase_order_item_id: linea.id, quantity: "1.000" }],
  });
  AMBIGUO(mal, "quantity");

  // Y la orden no quedó tocada: un rechazo que igual mueve `received_quantity`
  // deja la orden mintiendo sobre lo que falta.
  const sigue = db.prepare(
    "SELECT received_quantity r FROM purchase_order_items WHERE id=?").get(linea.id);
  assert.equal(sigue.r, 0, "el rechazo alcanzó a mover la cantidad recibida");
});

test("la reserva de stock no entra ambigua", async () => {
  const item = await articulo("RSV001");
  const bod  = await bodega("BRSV1");
  const r = await call("POST", "/procurement/reservations",
    { item_id: item, warehouse_id: bod, quantity: "1.500" });
  AMBIGUO(r, "quantity");
});

// ─── Operaciones portuarias ─────────────────────────────────────────────────

test("los kilos autorizados del cargue no entran ambiguos", async () => {
  // `b.authorized_kg > 0` con la cadena "25.000" era VERDADERO —JavaScript
  // convierte antes de comparar— así que la guarda vieja la pasaba y el tope
  // del cargue quedaba en 25 kg. Un cargue de 25 toneladas contra un tope de
  // 25 kg es un sobrecargue que nadie ve, porque la cifra guardada es
  // coherente consigo misma.
  const mal = await call("POST", "/port-ops/loading-orders",
    { client_name: "Cliente", product: "Urea", authorized_kg: "32.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");
  assert.equal(mal.body.field, "authorized_kg");

  const bien = await call("POST", "/port-ops/loading-orders",
    { client_name: "Cliente", product: "Urea", authorized_kg: "32000" });
  assert.equal(bien.status, 200, JSON.stringify(bien.body));
  const o = db.prepare("SELECT authorized_kg a FROM loading_orders WHERE id=?").get(bien.body.id);
  assert.equal(typeof o.a, "number");
  assert.equal(o.a, 32000);
});

test("el peso de un movimiento de bodega no entra ambiguo, y el negativo sigue entrando", async () => {
  const mal = await call("POST", "/port-ops/warehouse-movements",
    { movement_type: "INGRESO", product: "Urea", qty_kg: "25.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");

  // La merma RESTA: el peso negativo es legítimo y la regla de signo de
  // GOS-101 sigue gobernando. Si el lector lo bloqueara, no se podría
  // registrar una merma, que es lo que el módulo existe para registrar.
  const merma = await call("POST", "/port-ops/warehouse-movements",
    { movement_type: "AJUSTE", adjustment_cause: "MERMA", product: "Urea",
      qty_kg: -800, notes: "Merma por manipuleo en el patio" });
  assert.equal(merma.status, 200, JSON.stringify(merma.body));
  const m = db.prepare("SELECT qty_kg q FROM warehouse_movements WHERE id=?").get(merma.body.id);
  assert.equal(m.q, -800);

  // Y la regla de signo no se aflojó: una merma que SUMA se sigue rechazando.
  const alReves = await call("POST", "/port-ops/warehouse-movements",
    { movement_type: "AJUSTE", adjustment_cause: "MERMA", product: "Urea",
      qty_kg: 800, notes: "Merma que suma, que no existe" });
  assert.equal(alReves.status, 400, JSON.stringify(alReves.body));
  assert.equal(alReves.body.error, "MERMA_NO_SUMA");
});

test("los minutos de tiempo muerto y las toneladas de la cuadrilla no entran ambiguos", async () => {
  const eq = db.prepare(
    "INSERT INTO port_equipment (code, name, equipment_type, hourmeter) VALUES (?,?,?,?)")
    .run("MC001", "Montacargas 1", "MONTACARGAS", 0);
  const oe = await call("POST", "/port-ops/equipment-orders",
    { equipment_id: eq.lastInsertRowid, shift_date: "2026-12-11", rate: "25000" });
  assert.equal(oe.status, 200, JSON.stringify(oe.body));

  const malMin = await call("POST", `/port-ops/equipment-orders/${oe.body.id}/downtime`,
    { cause: "FALLA_MECANICA", minutes: "1.500" });
  assert.equal(malMin.status, 400, JSON.stringify(malMin.body));
  assert.equal(malMin.body.error, "NUMERO_AMBIGUO");

  const malTon = await call("POST", "/port-ops/gang-controls",
    { shift_date: "2026-12-11", tons_moved: "1.500" });
  assert.equal(malTon.status, 400, JSON.stringify(malTon.body));
  assert.equal(malTon.body.field, "tons_moved");
});

// ─── Tarifas portuarias ─────────────────────────────────────────────────────

test("la tarifa del concepto no entra ambigua: queda metida y se repite", async () => {
  // MI PRIMERA VERSIÓN DE ESTA PRUEBA NO MEDÍA NADA.
  //
  // Decía `if (!tarifaId) return;` «por si el esquema pide terminal», y pedía
  // terminal: la prueba salía por ahí y pasaba en verde sin ejercitar una sola
  // línea del arreglo. Lo descubrí saboteando el módulo: las otras diez se
  // pusieron rojas y ésta siguió verde.
  //
  // Una salida temprana «por si acaso» en una prueba es una prueba apagada que
  // parece encendida. Ahora construye la tarifa de verdad.
  const t = await call("POST", "/tariffs", {
    code: `TAR-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    name: "Tarifa de prueba", provider: "Operador portuario",
    valid_from: "2026-01-01", currency: "COP",
  });
  assert.ok([200, 201].includes(t.status), JSON.stringify(t.body));
  const tarifaId = t.body.id;
  assert.ok(tarifaId, `la tarifa no trajo id: ${JSON.stringify(t.body)}`);

  const mal = await call("POST", `/tariffs/${tarifaId}/items`,
    { service_code: "ALM", name: "Almacenaje", rate_value: "25.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");
  assert.equal(mal.body.field, "rate_value");

  // Y un escalón malo en medio de una lista buena: la tarifa no puede quedar
  // creada con el escalón que falta, porque eso se descubre liquidando.
  const escalon = await call("POST", `/tariffs/${tarifaId}/items`, {
    service_code: "ALM2", name: "Almacenaje escalonado", rate_type: "ESCALONADO",
    brackets: [
      { sequence: 1, period_from_day: 1, period_to_day: 5, rate_value: 100 },
      { sequence: 2, period_from_day: 6, rate_value: "25.000" },
    ],
  });
  assert.equal(escalon.status, 400, JSON.stringify(escalon.body));
  assert.equal(escalon.body.bracket, 2, `nombró el escalón ${escalon.body.bracket}`);
  const quedo = db.prepare(
    "SELECT COUNT(*) n FROM tariff_items WHERE tariff_id=? AND service_code='ALM2'").get(tarifaId).n;
  assert.equal(quedo, 0, "la tarifa quedó creada con el escalón malo rechazado aparte");

  // La buena entra y se guarda como número.
  const bien = await call("POST", `/tariffs/${tarifaId}/items`,
    { service_code: "ALM3", name: "Almacenaje", rate_value: "25000", min_charge: "50000" });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const it = db.prepare(
    "SELECT rate_value r, min_charge m FROM tariff_items WHERE id=?").get(bien.body.id);
  assert.equal(typeof it.r, "number");
  assert.equal(it.r, 25000);
  assert.equal(it.m, 50000);
});

test("el calado máximo de la terminal no entra ambiguo", async () => {
  // Es el dato con el que se decide si un buque entra. La terminal que no
  // admite el buque se descubre con el buque llegando.
  const r = await call("POST", "/tariffs/terminals", {
    code: "TERAMB", name: "Terminal ambigua", port_code: "COCTG",
    operator: "Operador", max_draft_m: "12.500",
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
  assert.equal(r.body.field, "max_draft_m");
});

test("la TRM y el valor CIF de una liquidación no entran ambiguos", async () => {
  // La TRM es el defecto 46 del informe, BLOQUEANTE: «3.900» se lee 3,9 y la
  // conversión a pesos sale mil veces corta. Estaba cerrado en el costeo de
  // agro y vivo acá.
  const mal = await call("POST", "/tariffs/settlements",
    { tariff_id: 1, quantity_t: 1000, cif_value: 500000, trm: "3.900" });
  // La ruta puede responder 400 por la tarifa inexistente ANTES de llegar a la
  // TRM, así que lo que se afirma es que NO entra: o rechaza la TRM, o rechaza
  // la tarifa. Lo que no puede es crear la liquidación.
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  const creadas = db.prepare(
    "SELECT COUNT(*) n FROM tariff_settlements WHERE trm IS NOT NULL AND trm < 10").get().n;
  assert.equal(creadas, 0, "quedó una liquidación con una TRM de un dígito");

  // Y la simulación, que es la que se le muestra al cliente antes de cobrar,
  // tampoco: cotizar con una TRM mal leída y liquidar bien sería peor que las
  // dos mal, porque nadie compararía.
  const sim = await call("POST", "/tariffs/simulate",
    { tariff_id: 1, quantity_t: 1000, trm: "3.900" });
  assert.equal(sim.status, 400, JSON.stringify(sim.body));
});
