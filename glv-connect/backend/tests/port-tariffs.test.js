"use strict";
// Tarifario portuario — escalones por década y liquidación.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-tariffs";

const db = require("../db/database");
const pt = require("../services/portTariffs");

const BAQ   = db.prepare("SELECT id FROM tariffs WHERE code = 'SPRB-GRANEL-2027'").get().id;
const DELTA = db.prepare("SELECT id FROM tariffs WHERE code = 'DELTA-SPBQ-2026'").get().id;
const CIF   = 6378000;

// Fecha de salida tras N días desde el 1 de marzo de 2027.
const exitAfter = (days) => new Date(Date.UTC(2027, 2, 1 + days)).toISOString().slice(0, 10);
const storage = (days, opts = {}) => pt.settle({
  tariffId: BAQ, quantityT: 15000, cifValue: CIF,
  entryDate: "2027-03-01", exitDate: exitAfter(days),
  services: ["ALMACENAJE"], ...opts });

// ─── Tarifas sembradas ───────────────────────────────────────────────────────

test("las dos tarifas de las cotizaciones están cargadas", () => {
  assert.ok(BAQ);
  assert.ok(DELTA);
});

test("Barranquilla trae sus cuatro décadas", () => {
  const item = db.prepare(
    "SELECT id FROM tariff_items WHERE tariff_id = ? AND service_code = 'ALMACENAJE'").get(BAQ);
  const brackets = db.prepare(
    "SELECT * FROM tariff_brackets WHERE item_id = ? ORDER BY sequence").all(item.id);
  assert.equal(brackets.length, 4);
  assert.deepEqual(brackets.map(b => b.rate_value), [0.88, 0.99, 1.20, 1.80]);
});

test("Barranquilla declara quince días libres y décadas de diez días", () => {
  const item = db.prepare(
    "SELECT free_days, period_days FROM tariff_items WHERE tariff_id = ? AND service_code = 'ALMACENAJE'").get(BAQ);
  assert.equal(item.free_days, 15);
  assert.equal(item.period_days, 10);
});

test("las tarifas de descargue de Barranquilla son las cotizadas", () => {
  const d = db.prepare(
    "SELECT service_code, rate_value FROM tariff_items WHERE tariff_id = ? AND rate_type = 'POR_TONELADA'").all(BAQ);
  const map = Object.fromEntries(d.map(x => [x.service_code, x.rate_value]));
  assert.equal(map.DESCARGUE_DIRECTO, 8.20);
  assert.equal(map.DESCARGUE_INDIRECTO, 10.20);
});

test("Delta trae sus servicios en pesos por tonelada", () => {
  const map = Object.fromEntries(db.prepare(
    "SELECT service_code, rate_value FROM tariff_items WHERE tariff_id = ?").all(DELTA)
    .map(x => [x.service_code, x.rate_value]));
  assert.equal(map.EMPAQUE_BODEGA, 78400);
  assert.equal(map.ALMACENAJE_MES, 25460);
  assert.equal(map.ARMADO_BIGBAG, 70000);
});

test("Delta cobra los servicios de zona franca por evento", () => {
  const ev = db.prepare(
    "SELECT service_code FROM tariff_items WHERE tariff_id = ? AND rate_type = 'POR_EVENTO'").all(DELTA)
    .map(x => x.service_code);
  assert.ok(ev.includes("BASCULA"));
  assert.ok(ev.includes("FMM"));
  assert.ok(ev.includes("PASE_SALIDA"));
});

// ─── Días libres ─────────────────────────────────────────────────────────────

test("dentro de los días libres no se cobra almacenaje", () => {
  for (const d of [1, 5, 10, 15]) {
    assert.equal(storage(d).total, 0, `el día ${d} no debe cobrarse`);
  }
});

test("el día dieciséis entra a la primera década", () => {
  const r = storage(16);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0].concept, /Primera década/);
});

test("los días libres no reinician el conteo de décadas", () => {
  // El día 26 es la segunda década contando desde el ingreso, no desde el día 16.
  const r = storage(26);
  assert.equal(r.lines.length, 2);
});

// ─── La década iniciada se cobra completa ────────────────────────────────────

test("la primera década se cobra igual el día 16 que el día 25", () => {
  assert.equal(storage(16).total, storage(25).total);
});

test("el día 26 agrega la segunda década completa", () => {
  const a = storage(25), b = storage(26);
  assert.equal(a.lines.length, 1);
  assert.equal(b.lines.length, 2);
  assert.ok(b.total > a.total);
});

test("la segunda década se cobra igual del día 26 al 35", () => {
  const base = storage(26).total;
  for (const d of [27, 30, 33, 35]) {
    assert.equal(storage(d).total, base, `el día ${d} debe costar lo mismo que el 26`);
  }
});

test("el día 36 agrega la tercera década", () => {
  assert.equal(storage(36).lines.length, 3);
});

test("el día 46 agrega la cuarta década", () => {
  assert.equal(storage(46).lines.length, 4);
});

test("la cuarta década es abierta: no se agregan más escalones", () => {
  for (const d of [46, 60, 90, 180]) {
    assert.equal(storage(d).lines.length, 4, `el día ${d} no debe pasar de cuatro escalones`);
  }
});

// ─── Montos exactos ──────────────────────────────────────────────────────────

test("la primera década cobra 0,88 por ciento del valor en aduana", () => {
  assert.equal(storage(20).total, pt.round(CIF * 0.0088));
});

test("dos décadas suman sus porcentajes", () => {
  assert.equal(storage(30).total, pt.round(CIF * 0.0088) + pt.round(CIF * 0.0099));
});

test("las cuatro décadas suman 4,87 por ciento del valor en aduana", () => {
  const esperado = [0.88, 0.99, 1.20, 1.80].reduce((s, p) => s + pt.round(CIF * p / 100), 0);
  assert.equal(storage(50).total, pt.round(esperado));
});

// Recorre el primer trimestre día por día verificando el escalón correcto.
for (let d = 1; d <= 60; d += 1) {
  const esperado = d <= 15 ? 0 : d <= 25 ? 1 : d <= 35 ? 2 : d <= 45 ? 3 : 4;
  test(`el día ${d} de almacenaje cobra ${esperado} década(s)`, () => {
    assert.equal(storage(d).lines.length, esperado);
  });
}

// ─── Escalones sin valor en aduana ───────────────────────────────────────────

test("el almacenaje escalonado exige el valor en aduana", () => {
  const r = pt.settle({ tariffId: BAQ, quantityT: 15000, entryDate: "2027-03-01",
    exitDate: exitAfter(30), services: ["ALMACENAJE"] });
  assert.equal(r.ok, false);
  assert.equal(r.error, "CIF_VALUE_REQUIRED");
});

test("sin fechas no se liquida almacenaje pero sí el resto", () => {
  const r = pt.settle({ tariffId: BAQ, quantityT: 15000, cifValue: CIF,
    services: ["DESCARGUE_DIRECTO", "ALMACENAJE"] });
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].service_code, "DESCARGUE_DIRECTO");
});

// ─── Tarifas por tonelada ────────────────────────────────────────────────────

test("el descargue directo cobra por tonelada descargada", () => {
  const r = pt.settle({ tariffId: BAQ, quantityT: 15000, services: ["DESCARGUE_DIRECTO"] });
  assert.equal(r.total, pt.round(15000 * 8.20));
});

test("el descargue indirecto cuesta más que el directo", () => {
  const dir = pt.settle({ tariffId: BAQ, quantityT: 15000, services: ["DESCARGUE_DIRECTO"] });
  const ind = pt.settle({ tariffId: BAQ, quantityT: 15000, services: ["DESCARGUE_INDIRECTO"] });
  assert.ok(ind.total > dir.total);
});

test("el empaque de Delta cobra por tonelada en pesos", () => {
  const r = pt.settle({ tariffId: DELTA, quantityT: 15000, services: ["EMPAQUE_BODEGA"] });
  assert.equal(r.total, pt.round(15000 * 78400));
  assert.equal(r.currency, "COP");
});

for (const qty of [100, 1000, 5000, 15000, 30000]) {
  test(`el descargue de ${qty} toneladas se calcula proporcional`, () => {
    const r = pt.settle({ tariffId: BAQ, quantityT: qty, services: ["DESCARGUE_DIRECTO"] });
    assert.equal(r.total, pt.round(qty * 8.20));
  });
}

// ─── Servicios por evento ────────────────────────────────────────────────────

test("los servicios por evento cobran según la cantidad informada", () => {
  const r = pt.settle({ tariffId: DELTA, quantityT: 1000,
    services: ["BASCULA", "PASE_SALIDA"], events: { BASCULA: 40, PASE_SALIDA: 40 } });
  assert.equal(r.total, pt.round(40 * 22410 + 40 * 8964));
});

test("un servicio por evento sin eventos no se cobra", () => {
  const r = pt.settle({ tariffId: DELTA, quantityT: 1000, services: ["BASCULA"], events: {} });
  assert.equal(r.lines.length, 0);
  assert.equal(r.total, 0);
});

// ─── Liquidación completa ────────────────────────────────────────────────────

test("una operación completa suma todos los conceptos pedidos", () => {
  const r = pt.settle({ tariffId: BAQ, quantityT: 15000, cifValue: CIF,
    entryDate: "2027-03-01", exitDate: exitAfter(30) });
  const codigos = [...new Set(r.lines.map(l => l.service_code))];
  assert.ok(codigos.includes("DESCARGUE_DIRECTO"));
  assert.ok(codigos.includes("ALMACENAJE"));
  assert.equal(r.total, pt.round(r.lines.reduce((s, l) => s + l.amount, 0)));
});

test("la liquidación informa la tarifa y moneda usadas", () => {
  const r = pt.settle({ tariffId: BAQ, quantityT: 15000, services: ["DESCARGUE_DIRECTO"] });
  assert.equal(r.tariff.code, "SPRB-GRANEL-2027");
  assert.equal(r.tariff.provider, "Puerto de Barranquilla");
  assert.equal(r.currency, "USD");
});

// ─── Validaciones ────────────────────────────────────────────────────────────

test("una tarifa inexistente se rechaza", () => {
  assert.equal(pt.settle({ tariffId: 999999, quantityT: 100 }).error, "TARIFF_NOT_FOUND");
});

test("una cantidad en cero o negativa se rechaza", () => {
  assert.equal(pt.settle({ tariffId: BAQ, quantityT: 0 }).error, "QUANTITY_REQUIRED");
  assert.equal(pt.settle({ tariffId: BAQ, quantityT: -5 }).error, "QUANTITY_REQUIRED");
});

test("una tarifa en borrador no liquida", () => {
  const r = db.prepare(`INSERT INTO tariffs (code,name,provider,valid_from,status)
    VALUES ('BORRADOR-TEST','Prueba','Proveedor','2026-01-01','BORRADOR')`).run();
  assert.equal(pt.settle({ tariffId: r.lastInsertRowid, quantityT: 100 }).error, "TARIFF_NOT_CURRENT");
});

test("una tarifa vencida no liquida una operación posterior", () => {
  // La oferta de Delta vence el 27 de diciembre de 2026.
  const r = pt.settle({ tariffId: DELTA, quantityT: 1000,
    entryDate: "2027-06-01", exitDate: "2027-06-10", services: ["EMPAQUE_BODEGA"] });
  assert.equal(r.ok, false);
  assert.equal(r.error, "TARIFF_EXPIRED");
  assert.equal(r.valid_until, "2026-12-27");
});

test("la misma tarifa sí liquida dentro de su vigencia", () => {
  const r = pt.settle({ tariffId: DELTA, quantityT: 1000,
    entryDate: "2026-12-01", exitDate: "2026-12-10", services: ["EMPAQUE_BODEGA"] });
  assert.equal(r.ok, true);
});

// ─── Días entre fechas ───────────────────────────────────────────────────────

test("los días se cuentan entre fechas", () => {
  assert.equal(pt.daysBetween("2027-03-01", "2027-03-31"), 30);
  assert.equal(pt.daysBetween("2027-03-01", "2027-03-01"), 0);
});

test("una fecha ausente o inválida no inventa días", () => {
  assert.equal(pt.daysBetween(null, "2027-03-31"), null);
  assert.equal(pt.daysBetween("no-es-fecha", "2027-03-31"), null);
});

// ─── Prorrateo ───────────────────────────────────────────────────────────────

// ─── GOS-478 · EL FACTOR, NO SOLO LA DIRECCIÓN ──────────────────────────────
//
// Esta prueba decía `assert.ok(prorrat.total < completo.total)`, y eso pasa
// igual con 9.999 que con 1. O sea que afirmaba el SENTIDO del prorrateo y no
// su magnitud, que es justo lo único que importa acá: la diferencia entre las
// dos formas es de hasta DIEZ VECES.
//
// Medido sobre el mismo escalón, con quince días libres y períodos de diez:
//
//   días   cobrables   completo   prorrateado   factor
//    16        1         10.000       1.000       0,10   ← diez veces
//    20        5         10.000       5.000       0,50
//    25       10         10.000      10.000       1,00   ← convergen
//
// El caso de 16 días es el que decide plata de verdad: tocar UN día de un
// período de diez cuesta el período entero con una forma y una décima con la
// otra. Una prueba que solo dice «menos» no habría notado un prorrateo de 0,9
// en vez de 0,1, y ése es un error de nueve veces a favor o en contra del
// cliente según de qué lado esté la factura.
//
// El cálculo está BIEN —lo comprobé antes de tocar nada—. Lo flojo era la
// prueba.
test("el prorrateo cobra la fracción exacta del período, no solo «menos»", () => {
  const brackets = [{ sequence: 1, label: "Primera", period_from_day: 16,
                      period_to_day: 25, rate_value: 1, rate_type: "PCT_CIF" }];
  const liquidar = (storageDays, prorate) => pt.settleStorage({
    storageDays, freeDays: 15, periodDays: 10, brackets,
    cifValue: 1000000, prorate }).total;

  // Un día cobrable: el período entero contra una décima.
  assert.equal(liquidar(16, "PERIODO_COMPLETO"), 10000);
  assert.equal(liquidar(16, "PRORRATEADO"), 1000,
    "tocar UN día de un período de diez tiene que cobrar una décima, no el " +
    "período entero: es la diferencia de diez veces que distingue las dos formas");

  // La mitad del período.
  assert.equal(liquidar(20, "PERIODO_COMPLETO"), 10000);
  assert.equal(liquidar(20, "PRORRATEADO"), 5000,
    "cinco días de diez son medio período");

  // Y el período completo: ahí las dos formas tienen que COINCIDIR. Si el
  // prorrateo siguiera cobrando menos con el período lleno, estaría descontando
  // algo que nadie pactó.
  assert.equal(liquidar(25, "PERIODO_COMPLETO"), 10000);
  assert.equal(liquidar(25, "PRORRATEADO"), 10000,
    "con el período lleno las dos formas cobran lo mismo: si el prorrateo " +
    "cobrara menos, estaría descontando algo que nadie pactó");
});

// ─── Copia de la tarifa ──────────────────────────────────────────────────────

test("la copia guarda los escalones para el histórico", () => {
  const snap = JSON.parse(pt.snapshot(BAQ));
  assert.equal(snap.tariff.code, "SPRB-GRANEL-2027");
  const alm = snap.items.find(i => i.service_code === "ALMACENAJE");
  assert.equal(alm.brackets.length, 4);
  assert.ok(snap.taken_at);
});

test("la copia de una tarifa inexistente es nula", () => {
  assert.equal(pt.snapshot(999999), null);
});

test("renegociar la tarifa no cambia la copia ya tomada", () => {
  const antes = JSON.parse(pt.snapshot(BAQ));
  const item = db.prepare(
    "SELECT id FROM tariff_items WHERE tariff_id = ? AND service_code = 'DESCARGUE_DIRECTO'").get(BAQ);
  db.prepare("UPDATE tariff_items SET rate_value = 9.50 WHERE id = ?").run(item.id);
  const viejo = antes.items.find(i => i.service_code === "DESCARGUE_DIRECTO");
  assert.equal(viejo.rate_value, 8.20);
  db.prepare("UPDATE tariff_items SET rate_value = 8.20 WHERE id = ?").run(item.id);
});

// ─── Reparto de escalones ────────────────────────────────────────────────────

test("sin días de almacenaje no hay escalones", () => {
  assert.deepEqual(pt.splitBrackets({ storageDays: 0, brackets: [] }), []);
  assert.deepEqual(pt.splitBrackets({ storageDays: -5, brackets: [] }), []);
});

test("un escalón se marca completo solo si se superó su último día", () => {
  const brackets = db.prepare(`SELECT b.* FROM tariff_brackets b
    JOIN tariff_items i ON i.id = b.item_id
    WHERE i.tariff_id = ? AND i.service_code = 'ALMACENAJE' ORDER BY b.sequence`).all(BAQ);
  const parcial = pt.splitBrackets({ storageDays: 20, freeDays: 15, brackets });
  assert.equal(parcial[0].complete, false);
  const completo = pt.splitBrackets({ storageDays: 30, freeDays: 15, brackets });
  assert.equal(completo[0].complete, true);
});

// ─── Terminales: cada sociedad portuaria con su oferta ───────────────────────

test("el puerto de Barranquilla tiene varios terminales", () => {
  const n = db.prepare("SELECT COUNT(*) c FROM port_terminals WHERE port_code = 'BAQ'").get().c;
  assert.ok(n >= 5, "deben estar los terminales que operan en Barranquilla");
});

test("Monómeros solo presta descargue", () => {
  const t = db.prepare("SELECT * FROM port_terminals WHERE code = 'MONOMEROS'").get();
  assert.equal(t.has_storage, 0);
  assert.equal(t.has_bagging, 0);
  assert.equal(t.has_inland_transport, 0);
  assert.deepEqual(JSON.parse(t.services_json), ["DESCARGUE_DIRECTO"]);
});

test("ningún terminal presta ensacado salvo la zona franca", () => {
  const con = db.prepare(
    "SELECT code FROM port_terminals WHERE has_bagging = 1").all().map(t => t.code);
  assert.deepEqual(con, ["ZF-BAQ"]);
});

test("las tarifas quedan vinculadas al terminal que las emite", () => {
  const rows = db.prepare(`SELECT t.code, pt.code AS terminal
    FROM tariffs t JOIN port_terminals pt ON pt.id = t.terminal_id`).all();
  assert.ok(rows.length >= 2);
  assert.ok(rows.every(r => r.terminal));
});

// ─── Cobertura de servicios ──────────────────────────────────────────────────

const tid = (c) => db.prepare("SELECT id FROM port_terminals WHERE code = ?").get(c).id;
const CADENA = ["DESCARGUE", "ALMACENAJE", "EMPAQUE", "CARGUE_CAMION",
                "TRANSPORTE_INTERNO", "BASCULA"];

test("Monómeros deja cuatro servicios sin cubrir en una operación completa", () => {
  const r = pt.coverageGaps({ terminalId: tid("MONOMEROS"), needed: CADENA });
  assert.equal(r.fully_covered, false);
  const faltan = r.gaps.map(g => g.code);
  assert.ok(faltan.includes("ALMACENAJE"));
  assert.ok(faltan.includes("EMPAQUE"));
  assert.ok(faltan.includes("TRANSPORTE_INTERNO"));
});

test("Monómeros sí cubre el descargue", () => {
  const r = pt.coverageGaps({ terminalId: tid("MONOMEROS"), needed: CADENA });
  assert.ok(r.covered.map(c => c.code).includes("DESCARGUE"));
});

test("la zona franca cubre la cadena completa", () => {
  const r = pt.coverageGaps({ terminalId: tid("ZF-BAQ"), needed: CADENA });
  assert.equal(r.fully_covered, true);
  assert.equal(r.gaps.length, 0);
  assert.equal(r.warning, null);
});

test("el aviso nombra en español lo que hay que contratar aparte", () => {
  const r = pt.coverageGaps({ terminalId: tid("MONOMEROS"), needed: CADENA });
  assert.match(r.warning, /no presta/);
  assert.match(r.warning, /contratarlo aparte/);
  assert.match(r.warning, /almacenamiento/);
});

test("un terminal con bodega cubre el almacenaje", () => {
  const r = pt.coverageGaps({ terminalId: tid("SPRB"), needed: ["DESCARGUE", "ALMACENAJE"] });
  assert.equal(r.fully_covered, true);
});

test("pedir solo descargue lo cubre cualquier terminal", () => {
  for (const c of ["MONOMEROS", "SPRB", "BITCO", "RIOGRANDE"]) {
    const r = pt.coverageGaps({ terminalId: tid(c), needed: ["DESCARGUE"] });
    assert.equal(r.fully_covered, true, `${c} debe cubrir el descargue`);
  }
});

test("un terminal inexistente se rechaza", () => {
  assert.equal(pt.coverageGaps({ terminalId: 999999 }).error, "TERMINAL_NOT_FOUND");
});

test("la comparación lista todos los terminales del puerto", () => {
  const r = pt.compareTerminals({ portCode: "BAQ", needed: CADENA });
  assert.ok(r.length >= 5);
  assert.ok(r.some(x => x.terminal.code === "MONOMEROS" && !x.fully_covered));
  assert.ok(r.some(x => x.terminal.code === "ZF-BAQ" && x.fully_covered));
});

test("la comparación ayuda a elegir muelle por cobertura", () => {
  const r = pt.compareTerminals({ portCode: "BAQ", needed: CADENA });
  const completos = r.filter(x => x.fully_covered).map(x => x.terminal.code);
  const parciales = r.filter(x => !x.fully_covered).map(x => x.terminal.code);
  assert.ok(completos.length >= 1);
  assert.ok(parciales.includes("MONOMEROS"));
});

// Cada servicio de la cadena debe poder consultarse por separado.
for (const s of CADENA) {
  test(`la cobertura del servicio ${s} se evalúa por terminal`, () => {
    const r = pt.coverageGaps({ terminalId: tid("MONOMEROS"), needed: [s] });
    assert.equal(r.ok, true);
    assert.equal(r.covered.length + r.gaps.length, 1);
  });
}

test("la cadena de servicios declara cuáles son obligatorios", () => {
  const req = pt.SERVICE_CHAIN.filter(s => s.required).map(s => s.code);
  assert.ok(req.includes("DESCARGUE"));
  assert.ok(req.includes("CARGUE_CAMION"));
  assert.ok(req.includes("BASCULA"));
});

// ─── GOS-76 · El importe de la línea pasa por el motor de dinero ────────────
//
// EL DEFECTO, MEDIDO, Y ES LO QUE SE LE COBRA A UN CLIENTE
//
// Era `round(it.rate_value * qty)` con `round` fijo en DOS decimales y
// multiplicación en coma flotante. El tramo ESCALONADO ya usaba el motor y el
// total de la liquidación también: el motor estaba en los dos extremos y
// faltaba en el medio. Misma clase que el defecto 60 —«la retención era el
// único importe que no pasaba por el motor de dinero»—.

const M = require("../services/money");

// El código lleva un contador y no solo la moneda y la tarifa: mi primera
// versión lo armaba con `moneda-rate-tipo` y dos tarifas en dólares con la
// misma tasa chocaron contra el UNIQUE. Un arnés que depende de que sus datos
// no se parezcan es un arnés que falla cuando se le agrega un caso.
let nTarifas = 0;
function tarifaEn(moneda, { rate, tipo = "POR_TONELADA", min = null }) {
  const t = db.prepare(`INSERT INTO tariffs
    (code,name,provider,valid_from,status,currency)
    VALUES (?,?,'Proveedor','2026-01-01','VIGENTE',?)`)
    .run(`MON-${moneda}-${++nTarifas}`, `Tarifa ${moneda}`, moneda).lastInsertRowid;
  db.prepare(`INSERT INTO tariff_items
    (tariff_id, service_code, name, rate_type, rate_value, uom, currency, min_charge)
    VALUES (?,'MANEJO','Manejo',?,?,'TON',?,?)`)
    .run(t, tipo, rate, moneda, min);
  return t;
}

test("una moneda de TRES decimales no se redondea a dos", () => {
  // El dinar kuwaití tiene tres decimales y este sistema lo maneja: es un
  // destino de la expansión MENA. 1,375 × 3 son 4,125 dinares; redondear a dos
  // le quita un dígito al importe.
  const r = pt.settle({ tariffId: tarifaEn("KWD", { rate: 1.375 }), quantityT: 3 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 4.125,
    "redondeó a dos decimales una moneda que tiene tres");
  assert.equal(r.total, 4.125);
});

test("una moneda SIN decimales no recibe medio yen", () => {
  // 120,5 × 7 son 843,5, y medio yen no existe. El motor redondea al exponente
  // de la moneda: 844.
  const r = pt.settle({ tariffId: tarifaEn("JPY", { rate: 120.5 }), quantityT: 7 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 844,
    "dejó medio yen en una factura japonesa");
});

test("el doble inexacto no se lleva un centavo", () => {
  // 1,005 × 3 da 3.0149999999999997 en coma flotante, y `toFixed(2)` lo deja
  // en 3,01 cuando en dólares son 3,02. Es el mismo defecto que
  // `routes/commercial.js` ya tenía documentado para el total de una
  // cotización.
  const r = pt.settle({ tariffId: tarifaEn("USD", { rate: 1.005 }), quantityT: 3 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 3.02);
});

test("un importe EXACTAMENTE igual al mínimo no cobra el mínimo por un resto binario", () => {
  // Era `amount < it.min_charge` entre flotantes. Un importe que da justo el
  // mínimo puede quedar por debajo por un resto binario, y entonces se cobra
  // el mínimo donde correspondía el calculado. Se compara en unidades menores
  // enteras, igual que el piso de precio de `commercial.js`.
  //
  // 0,1 × 3 en coma flotante es 0.30000000000000004, que NO es 0,3.
  const t = tarifaEn("USD", { rate: 0.1, min: 0.3 });
  const r = pt.settle({ tariffId: t, quantityT: 3 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 0.3);
});

test("el mínimo sigue aplicando cuando el importe SÍ queda por debajo", () => {
  // Lo que protege a lo que ya funcionaba: el mínimo existe y tiene que ganar.
  const r = pt.settle({ tariffId: tarifaEn("USD", { rate: 0.1, min: 50 }), quantityT: 3 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 50);
});

test("la línea POR_EVENTO usa el mismo motor que la de tonelada", () => {
  // Las dos tenían el mismo `round` crudo, y arreglar una sola habría dejado
  // la otra con el defecto: es cómo una de dos copias se arregla sola.
  const t = tarifaEn("KWD", { rate: 1.375, tipo: "POR_EVENTO" });
  const r = pt.settle({ tariffId: t, quantityT: 1, events: { MANEJO: 3 } });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 4.125);
});

test("las liquidaciones que ya daban bien siguen dando igual", () => {
  // El cambio NO debe mover una liquidación en dólares con cifras normales,
  // que es la que el sistema hace todos los días.
  const r = pt.settle({ tariffId: tarifaEn("USD", { rate: 12.5 }), quantityT: 15000 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.lines[0].amount, 187500);
  assert.equal(r.total, 187500);
});
