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

test("con prorrateo los días se cobran proporcionales", () => {
  const brackets = [{ sequence: 1, label: "Primera", period_from_day: 16,
                      period_to_day: 25, rate_value: 1, rate_type: "PCT_CIF" }];
  const completo = pt.settleStorage({ storageDays: 20, freeDays: 15, periodDays: 10,
    brackets, cifValue: 1000000, prorate: "PERIODO_COMPLETO" });
  const prorrat = pt.settleStorage({ storageDays: 20, freeDays: 15, periodDays: 10,
    brackets, cifValue: 1000000, prorate: "PRORRATEADO" });
  assert.equal(completo.total, 10000);
  assert.ok(prorrat.total < completo.total);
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
