"use strict";
// Coherencia entre módulos: dónde se pierde o se transforma un dato.
//
// Cada módulo cuadra consigo mismo —de eso ya hay pruebas— y el problema
// aparece en las costuras: un importe que pasa de la cotización a la factura y
// al costeo, un peso neto que sale de la báscula y tiene que ser el mismo en
// la liquidación, un despacho que debería aparecer en el expediente.
//
// Lo que se busca no es un cálculo mal hecho: es un dato correcto que al
// cruzar la frontera entre dos módulos se queda por el camino.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-func-coherencia";
process.env.NODE_ENV = "test";

// GOS-35 · Estas pruebas ejercitan la numeración PROPIA de GOS. El dueño decidió
// que en producción la asigna el proveedor tecnológico licenciado —«no vamos a
// registrar un programa de facturación»— así que el modo por omisión es
// PROVEEDOR y acá se pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

const H = require("./helpers/func-harness");
const db = H.db;
const M = require("../services/money");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ADMIN = H.seed("coh_admin", "SUPER_ADMIN");
const DIR   = H.seed("coh_dir",   "DIRECTOR");
const CFO   = H.seed("coh_cfo",   "CFO");

// GOS-80 · El despacho nace con su EMPRESA, como el del sistema.
//
// Cuatro pruebas de este archivo sembraban despachos con SQL crudo sin
// `organization_id`. Pasaban porque la ruta del pesaje no pasaba el usuario al
// servicio, así que el filtro de empresa quedaba inerte: el arnés y el defecto
// se tapaban el uno al otro. Al alimentar el filtro, estas pruebas mostraron
// que sembraban filas que el sistema no puede crear.
function sembrarDespacho(columnas, valores = []) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(ADMIN.id)?.organization_id ?? null;
  const cols = `${columnas}, organization_id`;
  const marcas = [...valores, org].map(() => "?").join(",");
  return db.prepare(`INSERT INTO ct_dispatches (${cols}) VALUES (${marcas})`)
    .run(...valores, org).lastInsertRowid;
}

function resolucion() {
  const ex = db.prepare("SELECT id FROM fe_resolutions WHERE prefix = 'COH'").get();
  if (ex) return ex.id;
  return db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, prefix, number_from, number_to, current_number, valid_from, valid_until, active)
    VALUES ('COH-1','COH', 1, 100000, 0, '2020-01-01', '2099-12-31', 1)`)
    .run().lastInsertRowid;
}

// ─── El importe de punta a punta ─────────────────────────────────────────────

describe("el importe que pasa de costeo a factura cuadra", () => {
  test("el precio de venta del costeo por las toneladas es el subtotal de la factura", async () => {
    const costeo = await call("POST", "/agro/costing", { token: CFO.token, body: {
      fobUsdT: 455, freightUsdT: 62, insurancePct: 0.4, incoterm: "FOB",
      trm: 4215.73, tariffPct: 5, vatPct: 19, portCostCopT: 51300,
      storageCopT: 28700, shrinkagePct: 1.2, inlandFreightCopT: 102400, marginPct: 14 }});
    assert.equal(costeo.status, 200, JSON.stringify(costeo.body));

    const toneladas = 27.455;
    const factura = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Coherencia SAS", issueDate: "2026-02-10",
      currency: "COP",
      lines: [{ description: "Urea", quantity: toneladas, uom: "TM",
                unit_price: costeo.body.sale_price_cop_t, tax_rate: 0 }] }});
    assert.equal(factura.status, 200, JSON.stringify(factura.body));

    // El cruce se hace con la misma aritmética entera que usa el módulo de
    // dinero: multiplicar en flotante y comparar con el resultado entero daría
    // una diferencia de centavos que no significa nada.
    const esperado = M.toDecimal(M.lineTotal({
      unitPrice: costeo.body.sale_price_cop_t, quantity: toneladas, currency: "COP" }));
    assert.equal(factura.body.subtotal, esperado);
  });

  test("lo guardado en la base es lo que respondió la emisión", async () => {
    const factura = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Guardado SAS", issueDate: "2026-02-11",
      lines: [{ description: "Fosfato", quantity: 12.345, uom: "TM",
                unit_price: 1_872_450.37, tax_rate: 19 }] }});
    assert.equal(factura.status, 200, JSON.stringify(factura.body));

    const fila = db.prepare("SELECT subtotal, taxes, total FROM fe_documents WHERE id = ?")
                   .get(factura.body.id);
    assert.equal(fila.subtotal, factura.body.subtotal);
    assert.equal(fila.taxes, factura.body.taxes);
    assert.equal(fila.total, factura.body.total);
    // Y el total es exactamente subtotal más impuestos, sin arrastre.
    assert.equal(M.toDecimal(M.add(M.fromDecimal(fila.subtotal, "COP"),
                                   M.fromDecimal(fila.taxes, "COP"))), fila.total);
  });

  test("la suma de las líneas guardadas es el subtotal del documento", async () => {
    const lines = Array.from({ length: 37 }, (_, i) => ({
      description: `Renglón ${i}`, quantity: 1 + i / 7, uom: "TM",
      unit_price: 333_333.33 + i, tax_rate: i % 2 ? 19 : 5 }));
    const factura = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Muchas líneas SAS",
      issueDate: "2026-02-12", lines }});
    assert.equal(factura.status, 200, JSON.stringify(factura.body));

    const guardadas = db.prepare(
      "SELECT line_total, tax_amount FROM fe_document_lines WHERE document_id = ?")
      .all(factura.body.id);
    assert.equal(guardadas.length, 37);
    const sumaLineas = M.sum(guardadas.map(l => M.fromDecimal(l.line_total, "COP")), "COP");
    assert.equal(M.toDecimal(sumaLineas), factura.body.total);
    const sumaIva = M.sum(guardadas.map(l => M.fromDecimal(l.tax_amount, "COP")), "COP");
    assert.equal(M.toDecimal(sumaIva), factura.body.taxes);
  });

  test("una nota crédito no puede corregir por más de lo facturado sin que nadie lo note",
       async () => {
    const base = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Nota SAS", issueDate: "2026-02-13",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 1_000_000, tax_rate: 19 }] }});
    await call("POST", `/einvoicing/${base.body.id}/number`, { token: ADMIN.token });
    for (const to of ["ENVIANDO", "ACEPTADA_DIAN"]) {
      await call("POST", `/einvoicing/${base.body.id}/transition`, { token: ADMIN.token,
        body: { toStatus: to } });
    }
    const nota = await call("POST", "/einvoicing", { token: CFO.token, body: {
      docType: "NOTA_CREDITO", referencesId: base.body.id,
      referenceReason: "anulación total", resolutionId: resolucion(),
      clientName: "Nota SAS", issueDate: "2026-02-14",
      lines: [{ description: "Servicio", quantity: 1, unit_price: 50_000_000, tax_rate: 19 }] }});
    assert.equal(nota.status, 400, "una nota por cincuenta veces lo facturado no debería pasar");
  });
});

// ─── El peso neto de punta a punta ───────────────────────────────────────────

describe("el peso neto de la báscula es el mismo en todas partes", () => {
  test("el neto del tiquete es bruto menos tara en los dos órdenes de pesaje", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();

    // Camión que entra vacío: primero tara, después bruto.
    const cargue = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, operation_kind: "CARGUE", weigh_type: "TARA",
              weight_kg: 14_820.5 } });
    const cerradoCargue = await call("POST", `/port-ops/tickets/${cargue.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 47_630.25 } });
    assert.equal(cerradoCargue.body.net_kg, 32_809.75);

    // Camión que entra cargado: primero bruto, después tara.
    const descargue = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, operation_kind: "DESCARGUE", weigh_type: "BRUTO",
              weight_kg: 47_630.25 } });
    const cerradoDesc = await call("POST", `/port-ops/tickets/${descargue.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 14_820.5 } });
    assert.equal(cerradoDesc.body.net_kg, 32_809.75, "el orden del pesaje no cambia el neto");
  });

  test("el neto fuera de la tolerancia de la orden de cargue queda marcado", async () => {
    const vehiculo = db.prepare(`INSERT INTO port_vehicles (plate) VALUES ('COH001')`)
                       .run().lastInsertRowid;
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();

    const orden = await call("POST", "/port-ops/loading-orders", { token: ADMIN.token,
      body: { client_name: "Tolerancia SAS", product: "Urea", authorized_kg: 32_000,
              tolerance_pct: 0.5 } });
    assert.equal(orden.status, 200, JSON.stringify(orden.body));
    await call("POST", `/port-ops/loading-orders/${orden.body.id}/authorize`,
               { token: ADMIN.token, body: {} });

    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: vehiculo, loading_order_id: orden.body.id } });
    assert.equal(visita.status, 200, JSON.stringify(visita.body));

    const tq = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { visit_id: visita.body.id, scale_id: scale.id, weigh_type: "TARA",
              weight_kg: 15_000, tolerance_pct: 0.5 } });
    const cerrado = await call("POST", `/port-ops/tickets/${tq.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 50_000 } });   // neto 35 000: 9,4 % de más
    assert.equal(cerrado.body.net_kg, 35_000);
    assert.equal(cerrado.body.within_tolerance, 0,
      "un neto 9 % por encima de lo autorizado tiene que quedar marcado");
  });

  test("el neto dentro de la tolerancia queda marcado como conforme", async () => {
    const vehiculo = db.prepare(`INSERT INTO port_vehicles (plate) VALUES ('COH002')`)
                       .run().lastInsertRowid;
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const orden = await call("POST", "/port-ops/loading-orders", { token: ADMIN.token,
      body: { client_name: "Tolerancia SAS", product: "Urea", authorized_kg: 32_000,
              tolerance_pct: 0.5 } });
    await call("POST", `/port-ops/loading-orders/${orden.body.id}/authorize`,
               { token: ADMIN.token, body: {} });
    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: vehiculo, loading_order_id: orden.body.id } });
    const tq = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { visit_id: visita.body.id, scale_id: scale.id, weigh_type: "TARA",
              weight_kg: 15_000, tolerance_pct: 0.5 } });
    const cerrado = await call("POST", `/port-ops/tickets/${tq.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 47_100 } });   // neto 32 100: 0,31 %
    assert.equal(cerrado.body.within_tolerance, 1);
  });

  // ─── GOS-114 · ESTA OMISIÓN SE LEVANTA A MEDIAS, Y LA MITAD QUE FALTA ES
  //     UNA DECISIÓN DEL DUEÑO ───────────────────────────────────────────────
  //
  // El salto decía «defecto 15 del informe» y la comprobación exigía que los
  // dos netos CHOCARAN —`notEqual(status, 200)`—. Bloquear exige decidir cuál
  // de los dos pesajes manda, y eso es una regla de la operación: si manda la
  // báscula, el despacho no se puede registrar con otro número; si manda el
  // despacho, el tiquete deja de ser la medición de referencia. No la invento.
  //
  // Lo que SÍ era un defecto técnico, y es lo que esta prueba fija ahora: los
  // dos netos convivían sin que NADA los comparara. Cuatro toneladas de
  // diferencia es el faltante que se le reclama al transportador, y en la
  // liquidación se usaba el número que alguien copiara a mano.
  //
  // El vínculo ya existía —los dos cuelgan de la misma visita del camión— así
  // que no hizo falta una columna nueva.
  test("GOS-114: los dos netos del mismo camión se cruzan y la diferencia se DICE", async () => {
    const vehiculo = db.prepare(`INSERT INTO port_vehicles (plate) VALUES ('COH015')`)
                       .run().lastInsertRowid;
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const orden = await call("POST", "/port-ops/loading-orders", { token: ADMIN.token,
      body: { client_name: "Cruce SAS", product: "Urea", authorized_kg: 32_000,
              tolerance_pct: 0.5 } });
    await call("POST", `/port-ops/loading-orders/${orden.body.id}/authorize`,
               { token: ADMIN.token, body: {} });
    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: vehiculo, loading_order_id: orden.body.id } });
    const tq = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { visit_id: visita.body.id, scale_id: scale.id, weigh_type: "TARA",
              weight_kg: 15_000 } });
    const cerrado = await call("POST", `/port-ops/tickets/${tq.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 47_000 } });   // neto 32 000
    assert.equal(cerrado.body.net_kg, 32_000);

    // El despacho de ESA MISMA visita, pesado con otro número: neto 36 000.
    const despacho = sembrarDespacho("dispatch_code, planned_kg, visit_id",
                                     ["DSP-COH-15", 32000, visita.body.id]);
    const pesos = await call("POST", `/control-tower/dispatches/${despacho}/weights`,
      { token: ADMIN.token, body: { tareKg: 15_000, grossKg: 51_000 } });
    assert.equal(pesos.status, 200,
      "no se bloquea: cuál de los dos pesajes manda es decisión del dueño");
    assert.equal(pesos.body.net_kg, 36_000);

    // Lo que ya NO pasa: que nadie lo diga.
    assert.equal(pesos.body.cruce_bascula.estado, "DISCREPANCIA");
    assert.equal(pesos.body.cruce_bascula.bascula_kg, 32_000);
    assert.equal(pesos.body.cruce_bascula.despacho_kg, 36_000);
    assert.equal(pesos.body.cruce_bascula.diferencia_kg, 4_000);
    assert.match(pesos.body.cruce_bascula.detail, /faltante/);

    // Y queda en la bitácora DEL DESPACHO, que es donde alguien mira antes de
    // liquidar, no solo en la respuesta de una petición que ya pasó.
    const ev = db.prepare(`SELECT event_type, payload_json FROM ct_events
      WHERE dispatch_id = ? AND event_type = 'DISCREPANCIA_BASCULA'`).get(despacho);
    assert.ok(ev, "la discrepancia queda registrada en el despacho");
    assert.equal(JSON.parse(ev.payload_json).diferencia_kg, 4_000);

    // Y el detalle del despacho la trae, para la liquidación.
    const det = await call("GET", `/control-tower/dispatches/${despacho}`,
      { token: ADMIN.token });
    assert.equal(det.body.cruce_bascula.estado, "DISCREPANCIA");
  });

  test("GOS-114: cuando los dos netos coinciden, el cruce dice CUADRA", async () => {
    // La mitad que impide que el aviso se vuelva ruido: si saltara también
    // cuando los números coinciden, nadie lo leería.
    const vehiculo = db.prepare(`INSERT INTO port_vehicles (plate) VALUES ('COH016')`)
                       .run().lastInsertRowid;
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const orden = await call("POST", "/port-ops/loading-orders", { token: ADMIN.token,
      body: { client_name: "Cuadra SAS", product: "Urea", authorized_kg: 32_000 } });
    await call("POST", `/port-ops/loading-orders/${orden.body.id}/authorize`,
               { token: ADMIN.token, body: {} });
    const visita = await call("POST", "/port-ops/visits", { token: ADMIN.token,
      body: { vehicle_id: vehiculo, loading_order_id: orden.body.id } });
    const tq = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { visit_id: visita.body.id, scale_id: scale.id, weigh_type: "TARA",
              weight_kg: 15_000 } });
    await call("POST", `/port-ops/tickets/${tq.body.id}/close`,
      { token: ADMIN.token, body: { weight_kg: 47_000 } });   // neto 32 000

    const despacho = sembrarDespacho("dispatch_code, planned_kg, visit_id",
                                     ["DSP-COH-16", 32000, visita.body.id]);
    const pesos = await call("POST", `/control-tower/dispatches/${despacho}/weights`,
      { token: ADMIN.token, body: { tareKg: 15_000, grossKg: 47_000 } });  // neto 32 000
    assert.equal(pesos.body.cruce_bascula.estado, "CUADRA");
    assert.equal(pesos.body.cruce_bascula.diferencia_kg, 0);
    const ev = db.prepare(`SELECT COUNT(*) n FROM ct_events
      WHERE dispatch_id = ? AND event_type = 'DISCREPANCIA_BASCULA'`).get(despacho).n;
    assert.equal(ev, 0, "sin discrepancia no se escribe evento de discrepancia");
  });

  test("GOS-114: un despacho sin báscula no inventa un cruce", async () => {
    // `null` no es «cuadra»: es que no hay con qué comparar. Confundir las dos
    // cosas es el defecto que ya corregí en el dictamen de integridad.
    const despacho = sembrarDespacho("dispatch_code, planned_kg", ["DSP-COH-17", 32000]);
    const pesos = await call("POST", `/control-tower/dispatches/${despacho}/weights`,
      { token: ADMIN.token, body: { tareKg: 15_000, grossKg: 51_000 } });
    assert.equal(pesos.status, 200);
    assert.equal(pesos.body.cruce_bascula, undefined);
  });

  test("hoy los dos netos conviven sin que nada los compare", async () => {
    const despacho = sembrarDespacho("dispatch_code, planned_kg", ["DSP-COH-2", 32000]);
    const pesos = await call("POST", `/control-tower/dispatches/${despacho}/weights`,
      { token: ADMIN.token, body: { tareKg: 15_000, grossKg: 51_000 } });
    assert.equal(pesos.status, 200);
    assert.equal(pesos.body.net_kg, 36_000);
    // La desviación contra lo planeado sí se calcula: es lo único que avisa.
    assert.equal(pesos.body.deviation_pct, 12.5);
  });
});

// ─── La liquidación portuaria ────────────────────────────────────────────────

describe("la liquidación portuaria guarda lo que calculó", () => {
  test("el total guardado es la suma de los renglones guardados", async () => {
    const t = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const r = await call("POST", "/tariffs/settlements", { token: CFO.token, body: {
      tariff_id: t.id, quantity_t: 48.735, cif_value: 1_250_000,
      entry_date: "2026-02-01", exit_date: "2026-02-26", client_name: "Liquidación SAS" }});
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const cab = db.prepare("SELECT total_amount, currency, storage_days FROM tariff_settlements WHERE id = ?")
                  .get(r.body.id);
    const ren = db.prepare("SELECT amount, currency FROM tariff_settlement_lines WHERE settlement_id = ?")
                  .all(r.body.id);
    assert.ok(ren.length > 0);
    const suma = M.sum(ren.filter(l => (l.currency || cab.currency) === cab.currency)
                          .map(l => M.fromDecimal(l.amount, cab.currency)), cab.currency);
    assert.equal(M.toDecimal(suma), cab.total_amount);
    assert.equal(cab.storage_days, 25);
  });

  test("la copia de la tarifa congela lo facturado aunque después se renegocie", async () => {
    const t = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const item = db.prepare(
      "SELECT id, rate_value FROM tariff_items WHERE tariff_id = ? AND rate_type = 'POR_TONELADA' LIMIT 1")
      .get(t.id);

    const antes = await call("POST", "/tariffs/settlements", { token: CFO.token, body: {
      tariff_id: t.id, quantity_t: 100, cif_value: 500_000,
      entry_date: "2026-03-01", exit_date: "2026-03-05" }});
    const totalAntes = antes.body.total;

    db.prepare("UPDATE tariff_items SET rate_value = rate_value * 2 WHERE id = ?").run(item.id);
    try {
      const guardado = db.prepare("SELECT total_amount, rate_snapshot FROM tariff_settlements WHERE id = ?")
                         .get(antes.body.id);
      assert.equal(guardado.total_amount, totalAntes,
        "renegociar la tarifa no puede cambiar lo ya liquidado");
      const snap = JSON.parse(guardado.rate_snapshot);
      const enCopia = snap.items.find(i => i.rate_value === item.rate_value);
      assert.ok(enCopia, "la copia debe guardar la tarifa que se usó, no la nueva");
    } finally {
      db.prepare("UPDATE tariff_items SET rate_value = ? WHERE id = ?")
        .run(item.rate_value, item.id);
    }
  });

  // GOS-98 · ESTA PRUEBA DEJA DE ESTAR SALTADA.
  //
  // Estaba marcada `skip: "defecto 16 del informe"` y describía el
  // comportamiento deseado. El defecto está cerrado, así que la prueba corre.
  test("una liquidación con renglones en dos monedas guarda LOS DOS totales", async () => {
    const t = db.prepare("SELECT id, currency FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    db.prepare(`INSERT INTO tariff_items
      (tariff_id, service_code, name, rate_type, rate_value, uom, currency)
      VALUES (?, 'PORTEO_MIXTO', 'Porteo en pesos', 'POR_TONELADA', 12000, 'TON', 'COP')`)
      .run(t.id);
    try {
      const r = await call("POST", "/tariffs/settlements", { token: CFO.token, body: {
        tariff_id: t.id, quantity_t: 100, cif_value: 500_000,
        entry_date: "2026-04-01", exit_date: "2026-04-03" }});
      assert.equal(r.status, 200, JSON.stringify(r.body));

      // Los totales quedan en una tabla hija y no en una columna JSON: un total
      // por moneda es un dato que se consulta y se suma, y en JSON habría que
      // parsearlo en SQL.
      const totales = db.prepare(`SELECT currency, amount, is_base
        FROM tariff_settlement_totals WHERE settlement_id = ?
        ORDER BY currency`).all(r.body.id);
      assert.equal(totales.length, 2,
        `la liquidación tiene renglones en dos monedas y guardó ${totales.length} total(es): ` +
        JSON.stringify(totales));

      const cop = totales.find(x => x.currency === "COP");
      assert.ok(cop, "el total en pesos tiene que estar guardado");
      // 100 t × 12.000 = 1.200.000. Es la cifra exacta que antes desaparecía.
      assert.equal(cop.amount, 1_200_000);
      assert.equal(cop.is_base, 0, "el peso no es la moneda de esta tarifa");

      const base = totales.find(x => x.is_base === 1);
      assert.ok(base, "la moneda de la tarifa también se guarda, y marcada");
      assert.equal(base.currency, t.currency);

      // La cabecera no cambió: `total_amount` sigue siendo el total de la
      // moneda de la tarifa, que es lo que ya usan la pantalla y los informes.
      // Lo que cambió es que ya no es lo ÚNICO que se guarda.
      const fila = db.prepare("SELECT total_amount, currency FROM tariff_settlements WHERE id = ?")
                     .get(r.body.id);
      assert.equal(fila.currency, t.currency);
      assert.equal(fila.total_amount, base.amount);

      // Y quien liquida se entera EN EL MOMENTO, no al revisar el informe.
      assert.deepEqual([...(r.body.mixed_currency || [])].sort(), ["COP", t.currency].sort());
      assert.match(r.body.aviso, /responde SOLO por/);

      // El listado tampoco lo esconde ya.
      const lista = await call("GET", "/tariffs/settlements/list", { token: CFO.token });
      const vista = lista.body.settlements.find(x => x.id === r.body.id);
      assert.equal(vista.totals_by_currency.COP, 1_200_000);
      assert.ok(vista.mixed_currency.includes("COP"));
    } finally {
      db.prepare("DELETE FROM tariff_items WHERE service_code = 'PORTEO_MIXTO'").run();
    }
  });

  test("GOS-98: el total de cabecera sigue siendo el de la tarifa, pero ya no en silencio", async () => {
    // Esta prueba fijaba el comportamiento de ENTONCES: «hoy el total guardado
    // ignora en silencio los renglones de la otra moneda». La mitad del
    // enunciado que sigue viva es que el total de cabecera responde solo por la
    // moneda de la tarifa —eso no cambió y no debía cambiar—. La que murió es
    // «en silencio».
    const t = db.prepare("SELECT id, currency FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    db.prepare(`INSERT INTO tariff_items
      (tariff_id, service_code, name, rate_type, rate_value, uom, currency)
      VALUES (?, 'PORTEO_MIXTO2', 'Porteo en pesos', 'POR_TONELADA', 12000, 'TON', 'COP')`)
      .run(t.id);
    try {
      const r = await call("POST", "/tariffs/settlements", { token: CFO.token, body: {
        tariff_id: t.id, quantity_t: 100, cif_value: 500_000,
        entry_date: "2026-04-10", exit_date: "2026-04-12" }});
      assert.equal(r.status, 200, JSON.stringify(r.body));

      const enPesos = r.body.lines.filter(l => l.currency === "COP");
      assert.equal(enPesos.length, 1, "hay un renglón en pesos");
      assert.equal(enPesos[0].amount, 1_200_000);

      const fila = db.prepare("SELECT total_amount, currency FROM tariff_settlements WHERE id = ?")
                     .get(r.body.id);
      assert.equal(fila.currency, t.currency);
      // El renglón de 1 200 000 pesos no está en ninguna parte del encabezado.
      assert.ok(fila.total_amount < 1_200_000,
        `el total guardado (${fila.total_amount} ${fila.currency}) no incluye el renglón en pesos`);
      // Y el listado tampoco lo dice.
      const lista = await call("GET", "/tariffs/settlements/list", { token: CFO.token });
      const s = lista.body.settlements.find(x => x.id === r.body.id);
      assert.equal(s.total_amount, fila.total_amount);
      // ANTES: `assert.equal(s.totals_by_currency, undefined)` — la pérdida
      // fijada como comportamiento. Ahora el listado SÍ trae los dos totales,
      // y el renglón de pesos que desaparecía está ahí.
      assert.equal(s.totals_by_currency.COP, 1_200_000);
      assert.ok(s.mixed_currency.includes("COP"));
    } finally {
      db.prepare("DELETE FROM tariff_items WHERE service_code = 'PORTEO_MIXTO2'").run();
    }
  });
});

// ─── El vínculo con el expediente ────────────────────────────────────────────

describe("lo que produce cada módulo aparece en el expediente", () => {
  let opId, opCode;
  before(async () => {
    const r = await call("POST", "/operations-spine", { token: DIR.token, body: {
      operationKind: "IMPORTACION", clientName: "Expediente SAS", product: "Urea",
      quantity: 30_000 }});
    opId = r.body.id; opCode = r.body.operation_code;
  });

  test("un tiquete, una factura y una liquidación vinculados salen en el expediente", async () => {
    const scale = db.prepare("SELECT id FROM port_scales LIMIT 1").get();
    const tq = await call("POST", "/port-ops/tickets", { token: ADMIN.token,
      body: { scale_id: scale.id, weigh_type: "TARA", weight_kg: 15_000 } });
    const fa = await call("POST", "/einvoicing", { token: CFO.token, body: {
      resolutionId: resolucion(), clientName: "Expediente SAS", issueDate: "2026-05-01",
      lines: [{ description: "Urea", quantity: 1, unit_price: 1000, tax_rate: 0 }] }});
    const t = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const li = await call("POST", "/tariffs/settlements", { token: CFO.token, body: {
      tariff_id: t.id, quantity_t: 30, operation_ref: opCode }});

    for (const [moduleCode, entity, entityId] of [
      ["port-ops", "weight_tickets", tq.body.id],
      ["einvoicing", "fe_documents", fa.body.id],
      ["tariffs", "tariff_settlements", li.body.id],
    ]) {
      const r = await call("POST", `/operations-spine/${opId}/link`, { token: DIR.token,
        body: { moduleCode, entity, entityId, reference: opCode } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }

    const d = await call("GET", `/operations-spine/${opId}/dossier`, { token: DIR.token });
    assert.equal(d.body.links.length, 3);
    assert.deepEqual(d.body.links.map(l => l.module_code).sort(),
                     ["einvoicing", "port-ops", "tariffs"]);
  });

  // ─── GOS-120 · DEFECTO 17 · VINCULAR ESCRIBE LA COLUMNA DE LA OPERACIÓN ──
  //
  // Es el defecto que convertía ocho módulos en ocho islas. El esquema le
  // agregó `operation_id` a las tablas de cada módulo para esto, y los listados
  // la FILTRAN, pero ningún endpoint la escribía: el vínculo quedaba solo en
  // `operation_links` y el filtro del módulo no devolvía nunca nada.
  //
  // El expediente encontraba la pieza y la pieza no encontraba el expediente:
  // media relación.
  test("GOS-120: un despacho vinculado se encuentra por su operación", async () => {
    const despacho = sembrarDespacho("dispatch_code, client_name",
                                     ["DSP-COH-EXP", "Expediente SAS"]);
    const v = await call("POST", `/operations-spine/${opId}/link`, { token: DIR.token,
      body: { moduleCode: "control-tower", entity: "ct_dispatches", entityId: despacho } });
    assert.equal(v.status, 200, JSON.stringify(v.body));

    const r = await call("GET", `/control-tower/dispatches?operation_id=${opId}`,
                         { token: ADMIN.token });
    assert.equal(r.body.total, 1,
      "vincular el despacho tiene que dejarlo encontrable por la operación");
    assert.equal(r.body.dispatches[0].id, despacho);
  });

  test("GOS-120: la columna queda escrita en la pieza, no solo el vínculo", () => {
    const d = db.prepare(
      "SELECT operation_id FROM ct_dispatches WHERE dispatch_code = 'DSP-COH-EXP'").get();
    assert.equal(Number(d.operation_id), Number(opId));
  });

  test("GOS-120: una pieza que ya es de OTRA operación no se mueve en silencio", async () => {
    // Una pieza pertenece a UNA operación. Repuntarla sin decir nada la movería
    // de expediente, y el anterior se quedaría citando algo que ya no es suyo.
    const otra = await call("POST", "/operations-spine", { token: DIR.token, body: {
      clientName: "Otro Expediente SAS", product: "Urea" }});
    assert.equal(otra.status, 200, JSON.stringify(otra.body));
    const despacho = sembrarDespacho("dispatch_code, client_name",
                                     ["DSP-COH-DOS", "Dos Expedientes SAS"]);
    const primero = await call("POST", `/operations-spine/${opId}/link`, { token: DIR.token,
      body: { moduleCode: "control-tower", entity: "ct_dispatches", entityId: despacho } });
    assert.equal(primero.status, 200, JSON.stringify(primero.body));

    const segundo = await call("POST", `/operations-spine/${otra.body.id}/link`,
      { token: DIR.token,
        body: { moduleCode: "control-tower", entity: "ct_dispatches", entityId: despacho } });
    assert.equal(segundo.body.error, "PIEZA_DE_OTRA_OPERACION", JSON.stringify(segundo.body));

    // Y la pieza siguió donde estaba: el rechazo deshizo la transacción entera.
    const d = db.prepare(
      "SELECT operation_id FROM ct_dispatches WHERE dispatch_code = 'DSP-COH-DOS'").get();
    assert.equal(Number(d.operation_id), Number(opId));
  });

  test("GOS-120: vincular una pieza que no existe se rechaza", async () => {
    // Antes `link` no comprobaba que la pieza existiera: quedaba un vínculo a
    // un identificador inventado y el expediente lo listaba.
    const r = await call("POST", `/operations-spine/${opId}/link`, { token: DIR.token,
      body: { moduleCode: "control-tower", entity: "ct_dispatches", entityId: 999999 } });
    assert.equal(r.body.error, "PIEZA_INEXISTENTE", JSON.stringify(r.body));
  });

  test("GOS-120: una entidad que NO tiene la columna se vincula igual", async () => {
    // La mitad que impide que el arreglo rompa lo que funcionaba: no todas las
    // tablas vinculables tienen `operation_id`, y para esas el vínculo en
    // `operation_links` sigue siendo toda la relación.
    const r = await call("POST", `/operations-spine/${opId}/link`, { token: DIR.token,
      body: { moduleCode: "clients", entity: "clients", entityId: 1,
              reference: "sin columna de operación" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test("el expediente cuenta la evidencia obligatoria y no la opcional", async () => {
    const r = await call("POST", "/operations-spine", { token: DIR.token, body: {
      clientName: "Conteo SAS", product: "DAP" }});
    // Se aporta solo la opcional de la primera etapa.
    await call("POST", `/operations-spine/${r.body.id}/evidence`, { token: DIR.token,
      body: { stageCode: "CLIENTE_KYC", evidenceKind: "CUPO" } });
    const d = await call("GET", `/operations-spine/${r.body.id}/dossier`, { token: DIR.token });
    assert.equal(d.body.mandatory_provided, 0, "lo opcional no cuenta para el progreso");
    assert.equal(d.body.progress_pct, 0);
    const kyc = d.body.stages.find(s => s.stage_code === "CLIENTE_KYC");
    assert.equal(kyc.complete, false);
    assert.equal(kyc.missing_mandatory, 2);
  });

  test("la suma de la evidencia obligatoria por etapa es la del expediente", async () => {
    const r = await call("POST", "/operations-spine", { token: DIR.token, body: {
      clientName: "Suma SAS", product: "KCl" }});
    const d = await call("GET", `/operations-spine/${r.body.id}/dossier`, { token: DIR.token });
    const porEtapa = d.body.stages.reduce(
      (a, s) => a + s.evidence.filter(e => e.mandatory).length, 0);
    assert.equal(porEtapa, d.body.mandatory_total);
  });

  // ─── GOS-121 · DEFECTO 18 YA ESTABA CERRADO, Y EL NOMBRE LO ESCONDÍA ─────
  //
  // La omisión decía «el costeo de agro no se puede referenciar porque no se
  // guarda», y medía `POST /agro/costing` —SINGULAR—, que es la VISTA PREVIA:
  // calcula y no guarda, igual que `/einvoicing/preview`.
  //
  // El que guarda es `POST /agro/costings` —PLURAL—, y existe: devuelve un
  // identificador y un consecutivo `COST-AAAA-NNNNN`, y `GET /agro/costings` lo
  // lista. Lo verifiqué en GOS-115 al escribir las nueve pruebas de creación por
  // HTTP, y por eso vine a mirar esta omisión.
  //
  // Así que el defecto era una LETRA de diferencia en el nombre de la ruta. Las
  // dos pruebas afirman ahora las dos conductas, nombrando cuál es cuál, que es
  // lo que impide que la próxima persona mida la previa creyendo que mide el
  // guardado.
  test("GOS-121: la vista previa del costeo calcula y NO guarda", async () => {
    const antes = db.prepare("SELECT COUNT(*) n FROM agro_costings").get().n;
    const r = await call("POST", "/agro/costing", { token: CFO.token,
      body: { fobUsdT: 420, trm: 4100, marginPct: 10 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.cif_usd_t > 0, "la previa devuelve el cálculo");
    assert.equal(r.body.id, undefined, "y NO un identificador: no guardó nada");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM agro_costings").get().n, antes);
  });

  test("GOS-121: el costeo guardado SÍ se puede referenciar", async () => {
    const r = await call("POST", "/agro/costings", { token: CFO.token,
      body: { quantity_t: 15, fobUsdT: 420, trm: "4100", marginPct: 10,
              incoterm: "CIF" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.id, "el guardado devuelve identificador");
    // GOS-130 · El código lleva ahora la EMPRESA —`COST-GLV-2026-00001`—. Lo
    // que esta prueba defiende no cambia: que el costeo guardado se pueda
    // CITAR en otro documento, y para eso el consecutivo tiene que existir.
    assert.match(r.body.costing_code, /^COST-[A-Z]+-\d{4}-\d{5}$/,
      "y un consecutivo, que es con lo que se lo cita en otro documento");

    const lista = await call("GET", "/agro/costings", { token: CFO.token });
    assert.ok(lista.body.costings.some(c => c.id === r.body.id),
      "y aparece en la lista, que es lo que la omisión decía que no pasaba");
  });
});

// ─── Módulos sin forma de crear su entidad principal ─────────────────────────

// El conteo se toma ACÁ, al cargar el archivo: `db/database` ya sembró todo lo
// que siembra y ninguna prueba ha corrido todavía. Solo quedan las tablas que
// traen filas, para que el mensaje de la prueba diga cuáles y cuántas.
const CONTEO_AL_ARRANQUE = Object.fromEntries(
  ["ct_advances", "ct_delivery_issues", "fe_resolutions", "animal_lots",
   "mg_documents", "mg_audits", "mg_findings"]
    .map(t => [t, db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n])
    .filter(([, n]) => n > 0));

describe("cada módulo con ruta HTTP puede crear su entidad principal", () => {
  // Un módulo cuyo registro principal no se puede crear por HTTP está inerte:
  // se puede listar lo que no existe y cambiar el estado de lo que nunca nació.
  const INERTES = [
    ["control-tower", "ct_dispatches",   "no hay POST /control-tower/dispatches"],
    ["control-tower", "ct_advances",     "no hay POST /control-tower/advances"],
    ["control-tower", "ct_delivery_issues", "no hay POST /control-tower/issues"],
    ["einvoicing",    "fe_resolutions",  "no hay POST /einvoicing/resolutions"],
    ["livestock",     "animal_lots",     "no hay POST /livestock/lots"],
    ["management",    "mg_documents",    "no hay POST /management/documents"],
    ["management",    "mg_audits",       "no hay POST /management/audits"],
    ["management",    "mg_findings",     "no hay POST /management/findings"],
    ["agro",          "agro_costings",   "no hay forma de guardar un costeo"],
  ];

  // ─── GOS-115 · LA OMISIÓN DEL DEFECTO 3 NO PODÍA LEVANTARSE NUNCA ────────
  //
  // Las nueve pruebas omitidas buscaban la cadena literal `INSERT INTO <tabla>`
  // en `routes/`, y el código NO la contiene jamás: las nueve tablas se
  // escriben con `insertar("<tabla>", …)` de `services/entityCreate.js`, que
  // interpola el nombre. Así que la comprobación no podía dar positivo pase lo
  // que pase, y la omisión estaba condenada a quedarse puesta para siempre.
  //
  // Es la misma trampa que GOS-54 ya documentó justo debajo para su gemela
  // —una prueba que pasaba afirmando una falsedad— y quedó la mitad sin
  // arreglar: la que pasaba se invirtió, y estas nueve se dejaron omitidas.
  //
  // LO QUE MIDEN AHORA: el camino de verdad, por HTTP
  //
  // La pregunta del defecto 3 era si el registro principal de cada módulo se
  // puede CREAR por la API, no si existe una cadena en un archivo. Así que se
  // crea, con el cuerpo mínimo que cada ruta exige, y se comprueba que la fila
  // quedó. Una prueba de cadenas no habría visto un 403 por permisos, ni un
  // 400 por un campo obligatorio nuevo, ni una ruta tapada por otra —que es un
  // defecto que este proyecto ya pagó dos veces—.
  const CUERPOS = {
    ct_dispatches: ["POST", "/control-tower/dispatches",
      { carrier_name: "Transportes Coherencia", vehicle_plate: "COH100",
        origin: "Cartagena", destination: "Bogotá", driver_name: "Luis Díaz",
        client_name: "Cliente Coherencia", product: "Urea", planned_kg: 32000 }],
    ct_advances: ["POST", "/control-tower/advances",
      { carrier_name: "Transportes Coherencia", freight_value: 2800000,
        advance_value: 1000000, concept: "COMBUSTIBLE" }],
    // Los nombres de campo se leyeron del validador de cada ruta, no de
    // memoria: `number_from`/`number_to` y no `range_*`, y la especie es un
    // CÓDIGO del catálogo —`BOV_ENGORDE`— y no la palabra «BOVINO». Las tres
    // correcciones salieron de correr la prueba, que es lo que esta prueba
    // hace y la de cadenas no podía hacer.
    fe_resolutions: ["POST", "/einvoicing/resolutions",
      { resolution_no: "18764000055555", prefix: "COH2", number_from: 1,
        number_to: 1000, valid_from: "2026-01-01", valid_until: "2027-12-31",
        technical_key: "clave-tecnica-de-prueba" }],
    animal_lots: ["POST", "/livestock/lots",
      // La especie se lee del catálogo Y tiene que estar ACTIVA: `BOV_ENGORDE`
      // existe y está inactiva, así que el alta la rechaza con razón.
      { species_code: "BOV_NOVILLO", head_count: 120 }],
    mg_documents: ["POST", "/management/documents",
      { code: "MG-COH-1", title: "Procedimiento de prueba" }],
    mg_audits: ["POST", "/management/audits",
      { scope: "Alcance de la auditoría de prueba" }],
    mg_findings: ["POST", "/management/findings",
      { description: "Hallazgo de prueba de coherencia" }],
    agro_costings: ["POST", "/agro/costings",
      { quantity_t: 15, fobUsdT: 400, freightUsdT: 30, insurancePct: 0.5,
        incoterm: "CIF", trm: "4215,73", tariffPct: 5, vatPct: 19,
        marginPct: 12 }],
  };

  for (const [modulo, tabla] of INERTES) {
    // `ct_delivery_issues` necesita un despacho que exista, así que se crea
    // dentro de su propia prueba y no en la tabla de cuerpos.
    if (tabla === "ct_delivery_issues") continue;
    test(`GOS-115: ${modulo} crea ${tabla} por HTTP`, async () => {
      const [metodo, ruta, cuerpo] = CUERPOS[tabla];
      const antes = db.prepare(`SELECT COUNT(*) n FROM ${tabla}`).get().n;
      const r = await call(metodo, ruta, { token: ADMIN.token, body: cuerpo });
      assert.ok(r.status >= 200 && r.status < 300,
        `${ruta} respondió ${r.status}: ${JSON.stringify(r.body)}`);
      const despues = db.prepare(`SELECT COUNT(*) n FROM ${tabla}`).get().n;
      assert.equal(despues, antes + 1,
        `la respuesta fue ${r.status} y la fila no quedó en ${tabla}`);
    });
  }

  test("GOS-115: control-tower crea ct_delivery_issues por HTTP", async () => {
    // La novedad cuelga de un despacho, así que primero el despacho. Es la
    // única de las nueve que necesita un padre, y por eso va aparte.
    const d = await call("POST", "/control-tower/dispatches", { token: ADMIN.token,
      body: { carrier_name: "Transportes Novedad", vehicle_plate: "COH101",
              origin: "Cartagena", destination: "Medellín",
              driver_name: "Ana Ruiz", client_name: "Cliente Novedad",
              product: "Urea", planned_kg: 32000 } });
    assert.ok(d.status >= 200 && d.status < 300, JSON.stringify(d.body));

    const antes = db.prepare("SELECT COUNT(*) n FROM ct_delivery_issues").get().n;
    const r = await call("POST", "/control-tower/issues", { token: ADMIN.token,
      body: { dispatch_id: d.body.id, issue_type: "FALTANTE",
              detected_at: "2026-12-09", description: "Faltan 40 sacos" } });
    assert.ok(r.status >= 200 && r.status < 300,
      `/control-tower/issues respondió ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ct_delivery_issues").get().n,
                 antes + 1);
  });

  // ─── GOS-54 · Esta prueba pasaba afirmando una falsedad ──────────────────
  //
  // Decía «hoy nueve tablas principales no las escribe ninguna ruta» y lo
  // comprobaba buscando la cadena literal `INSERT INTO <tabla>` en `routes/` y
  // `services/`.
  //
  // El código NO contiene esa cadena nunca, porque `services/entityCreate.js`
  // arma la sentencia interpolando el nombre de la tabla:
  //
  //   function insertar(tabla, datos) { ... `INSERT INTO ${tabla} (...)` ... }
  //
  // Así que la búsqueda no podía encontrar nada JAMÁS. La prueba pasaba con
  // nueve tablas que sí tienen escritor desde GOS-43 —las nueve, por
  // `insertar("<tabla>", ...)`— y habría seguido pasando pase lo que pase: ni
  // detectaba una regresión ni celebraba la reparación.
  //
  // Es la segunda prueba vacua que aparece en este proyecto. La primera hacía
  // `grep` de la palabra «fechaLocal» en un archivo y pasaba con el defecto de
  // zona horaria presente, mientras dos pruebas de conducta veinte líneas más
  // arriba fallaban todas las tardes.
  //
  // LO QUE MIDE AHORA
  //
  // La afirmación se INVIERTE: las nueve tienen escritor y tienen que seguir
  // teniéndolo. Y se mide como el código escribe de verdad, contando las dos
  // formas: el INSERT literal y el ayudante que interpola.
  //
  // Los títulos de los `INERTES` de arriba quedaron mintiendo por lo mismo
  // —«no hay POST /control-tower/dispatches» cuando `routes/control-tower.js`
  // lo monta— y por eso sus pruebas siguen omitidas: la omisión es lo que hay
  // que levantar, y eso va en el lote de omisiones, no acá.
  test("GOS-54: las nueve tablas principales SÍ tienen escritor, y lo conservan", () => {
    const fs = require("node:fs");
    const fuentes = ["routes", "services"].flatMap(d =>
      fs.readdirSync(`${__dirname}/../${d}`).filter(f => f.endsWith(".js"))
        .map(f => fs.readFileSync(`${__dirname}/../${d}/${f}`, "utf8")))
      .join("\n");

    // Las dos formas en que este sistema escribe una fila.
    const tieneEscritor = (t) =>
      fuentes.includes(`INSERT INTO ${t}`) ||
      fuentes.includes(`INSERT OR IGNORE INTO ${t}`) ||
      // El ayudante de `entityCreate`, que es como escriben las nueve.
      new RegExp(`insertar\\(\\s*["'\`]${t}["'\`]`).test(fuentes);

    const sinEscritor = INERTES.map(([, tabla]) => tabla).filter(t => !tieneEscritor(t));

    assert.deepEqual(sinEscritor, [],
      "Estas tablas volvieron a quedarse sin forma de escribirlas. Eran nueve " +
      "tablas principales sin escritor hasta GOS-43, y perder uno significa que " +
      "el módulo deja de poder registrar su entidad principal:\n  " +
      sinEscritor.join("\n  "));
  });

  test("el detector de escritores reconoce las dos formas de escribir", () => {
    // Una lista vacía es también lo que devuelve un detector roto, y la versión
    // anterior de la prueba de arriba era precisamente eso. Así que se le dan
    // las dos formas y una tabla inventada.
    const forma = (fuentes, t) =>
      fuentes.includes(`INSERT INTO ${t}`) ||
      new RegExp(`insertar\\(\\s*["'\`]${t}["'\`]`).test(fuentes);

    assert.equal(forma('db.prepare("INSERT INTO ct_dispatches (a) VALUES (?)")',
                       "ct_dispatches"), true, "la forma literal");
    assert.equal(forma('const info = insertar("ct_dispatches", { x: 1 });',
                       "ct_dispatches"), true,
      "la forma con el ayudante, que es la que la versión vieja no veía");
    assert.equal(forma("nada que ver", "ct_dispatches"), false,
      "y no puede dar positivo sin motivo");
  });

  // ─── GOS-115 · ESTA PRUEBA MEDÍA EL ESTADO, NO LO QUE AFIRMA ─────────────
  //
  // Dice «llegan vacías a un despliegue nuevo» y contaba las filas EN EL
  // MOMENTO DE CORRER, así que cualquier prueba anterior que creara una fila
  // la ponía en rojo. Pasó en cuanto las nueve pruebas de arriba empezaron a
  // crear de verdad: `ct_advances tiene 1 filas: alguien empezó a sembrarla`,
  // y el culpable era el arnés, no una siembra.
  //
  // Lo que afirma es sobre el ARRANQUE, así que se mide en el arranque: el
  // conteo se toma al cargar el archivo —después de que `db/database` sembró
  // todo lo que siembra y antes de que corra cualquier prueba— y es ese el que
  // se comprueba. Inmune al orden de las pruebas, que es como tenía que haber
  // estado escrita.
  test("y además esas tablas llegan vacías a un despliegue nuevo", () => {
    assert.deepEqual(CONTEO_AL_ARRANQUE, {},
      "Estas tablas traen filas recién arrancado el sistema, así que alguien " +
      "las siembra: un módulo que nace con datos de ejemplo es un módulo cuyo " +
      "primer informe miente.");
  });
});

// ─── Convenciones de la frontera HTTP ────────────────────────────────────────

describe("la convención del cuerpo de la petición es la misma en todos los módulos",
         () => {
  // ─── GOS-121 · DEFECTO 19 · LAS DOS CONVENCIONES, ACEPTADAS LAS DOS ──────
  //
  // Conviven dos formas de nombrar los campos del cuerpo: camelCase en
  // /operations-spine, /control-tower, /agro y /livestock; minúscula_con_guión
  // en /port-ops, /tariffs, /sst y /client-reports.
  //
  // Medido: el MISMO concepto, con el mismo valor, se aceptaba en un módulo y
  // se rechazaba en el otro. Y el error que llegaba no decía que el problema
  // fuera el NOMBRE: decía que faltaba el campo, así que quien integra buscaba
  // en el sitio equivocado.
  //
  // POR QUÉ SE ACEPTAN LAS DOS Y NO SE ELIGIÓ UNA
  //
  // Elegir una y migrar la otra mitad es la decisión «limpia», y es la que daña
  // lo que funciona: rompería a todo cliente que ya llama a los ocho módulos de
  // la convención abandonada, la aplicación de GLV incluida, que llama a los dos
  // grupos.
  test("GOS-121: camelCase funciona donde la convención es con guión", async () => {
    const t = db.prepare("SELECT id FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();
    const r = await call("POST", "/tariffs/settlements", { token: CFO.token,
      body: { tariffId: t.id, quantityT: 100 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  test("GOS-121: y con guión funciona donde la convención es camelCase", async () => {
    // La otra dirección, que es la que importa para no haber roto nada: la
    // torre de control lee camelCase y tiene que seguir aceptando el suyo Y el
    // otro.
    const despacho = sembrarDespacho("dispatch_code", ["DSP-COH-CONV"]);
    const conGuion = await call("POST", `/control-tower/dispatches/${despacho}/weights`,
      { token: ADMIN.token, body: { tare_kg: 15_000, gross_kg: 47_000 } });
    assert.equal(conGuion.status, 200, JSON.stringify(conGuion.body));
    assert.equal(conGuion.body.net_kg, 32_000);

    const otro = sembrarDespacho("dispatch_code", ["DSP-COH-CONV2"]);
    const camel = await call("POST", `/control-tower/dispatches/${otro}/weights`,
      { token: ADMIN.token, body: { tareKg: 15_000, grossKg: 47_000 } });
    assert.equal(camel.status, 200, JSON.stringify(camel.body));
    assert.equal(camel.body.net_kg, 32_000);
  });

  test("GOS-121: si llegan las dos formas, ninguna se sobreescribe", () => {
    // Decidir yo cuál gana sería elegir en silencio. El manejador lee la que su
    // código nombra, que es exactamente lo que habría pasado sin el middleware.
    const { cuerpoFlexible } = require("../middleware/cuerpoFlexible");
    const body = { tariff_id: 1, tariffId: 2 };
    cuerpoFlexible({ body }, null, () => {});
    assert.equal(body.tariff_id, 1);
    assert.equal(body.tariffId, 2);
  });

  test("GOS-121: el sufijo de unidad de una letra se convierte bien", () => {
    // `quantityT` tiene que dar `quantity_t`, que es como este sistema nombra
    // las cantidades y los pesos. Una conversión ingenua da `quantity_t_` o
    // `quantityT` sin cambio, y entonces el alias no sirve para nada.
    const { aGuion, aCamel } = require("../middleware/cuerpoFlexible");
    assert.equal(aGuion("quantityT"), "quantity_t");
    assert.equal(aCamel("quantity_t"), "quantityT");
    assert.equal(aGuion("grossKg"), "gross_kg");
    assert.equal(aCamel("cif_value"), "cifValue");
  });

  test("GOS-121: no se toca lo que no es un objeto de campos", () => {
    // Un arreglo en la raíz, un texto o nulo no son un cuerpo con campos
    // nombrados, y varios módulos guardan un campo TAL CUAL como JSON: meter
    // alias dentro ensuciaría lo guardado con claves que nadie mandó.
    for (const body of [null, undefined, "texto", [1, 2, 3]]) {
      const req = { body };
      cuerpoFlexibleSinRomper(req);
      assert.deepEqual(req.body, body);
    }
    // Y el primer nivel se normaliza sin bajar al objeto anidado.
    const req = { body: { payload: { lot_ref: "L-1" }, lot_ref: "L-2" } };
    cuerpoFlexibleSinRomper(req);
    assert.equal(req.body.lotRef, "L-2", "el primer nivel sí");
    assert.deepEqual(Object.keys(req.body.payload), ["lot_ref"],
      "y el objeto anidado queda como llegó");
  });
});

function cuerpoFlexibleSinRomper(req) {
  require("../middleware/cuerpoFlexible").cuerpoFlexible(req, null, () => {});
}

