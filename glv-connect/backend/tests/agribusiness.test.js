"use strict";
// Agronegocios — catálogo, costeo de importación y especificaciones.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-agro";

const db = require("../db/database");
const ag = require("../services/agribusiness");

const pid = (code) => db.prepare("SELECT id FROM agro_products WHERE code = ?").get(code)?.id;

// ─── Catálogo ────────────────────────────────────────────────────────────────

test("el catálogo trae los fertilizantes de las ocho familias", () => {
  for (const t of ag.PRODUCT_TYPES) {
    const c = db.prepare("SELECT COUNT(*) c FROM agro_products WHERE product_type = ?").get(t).c;
    assert.ok(c > 0, `falta producto de tipo ${t}`);
  }
});

test("la urea granular trae su grado y densidad", () => {
  const u = db.prepare("SELECT * FROM agro_products WHERE code = 'UREA-GR'").get();
  assert.equal(u.n_pct, 46);
  assert.equal(u.p2o5_pct, 0);
  assert.ok(u.density_min >= 700 && u.density_max <= 800);
  assert.equal(u.tariff_code, "3102.10");
});

test("las mezclas más usadas en Colombia están en el catálogo", () => {
  for (const c of ["NPK-151515", "NPK-161616", "NPK-181818", "NPK-103010", "NPK-102030"]) {
    assert.ok(pid(c), `falta la mezcla ${c}`);
  }
});

test("los compuestos suman sus tres grados", () => {
  const t15 = db.prepare("SELECT * FROM agro_products WHERE code = 'NPK-151515'").get();
  assert.equal(t15.n_pct + t15.p2o5_pct + t15.k2o_pct, 45);
});

test("los nutrientes secundarios se guardan como datos, no en el nombre", () => {
  const sam = db.prepare("SELECT secondary_json FROM agro_products WHERE code = 'SAM-21'").get();
  assert.equal(JSON.parse(sam.secondary_json).S, 24);
});

test("todo fertilizante exige registro del ICA por defecto", () => {
  const sin = db.prepare("SELECT COUNT(*) c FROM agro_products WHERE requires_ica = 0").get().c;
  assert.equal(sin, 0);
});

// ─── Unidades ────────────────────────────────────────────────────────────────

test("el bulto queda con su equivalencia explícita y su advertencia", () => {
  const b = db.prepare("SELECT * FROM agro_units WHERE code = 'BULTO'").get();
  assert.equal(b.kg, 50);
  assert.match(b.note, /ambiguo/i);
});

test("las conversiones básicas son correctas", () => {
  const u = (c) => db.prepare("SELECT kg FROM agro_units WHERE code = ?").get(c).kg;
  assert.equal(u("TM"), 1000);
  assert.equal(u("SACO50"), 50);
  assert.equal(u("BIGBAG"), 1000);
  assert.equal(u("ARROBA"), 12.5);
  assert.equal(u("SHORTTON"), 907.18);
});

// ─── Incoterms: lo que ya trae el precio ─────────────────────────────────────

test("en FOB se suman flete y seguro", () => {
  const r = ag.toCif({ fobUsdT: 380, freightUsdT: 45, insurancePct: 0.05, incoterm: "FOB" });
  assert.equal(r.freight, 45);
  assert.ok(r.insurance > 0);
  assert.equal(r.cif, 425.2125);
});

test("en CFR el flete va incluido y no se suma otra vez", () => {
  const r = ag.toCif({ fobUsdT: 425, freightUsdT: 45, insurancePct: 0.05, incoterm: "CFR" });
  assert.equal(r.freight, 0);
  assert.ok(r.insurance > 0);
});

test("en CIF no se suma seguro: ya está en el precio", () => {
  const r = ag.toCif({ fobUsdT: 425.21, freightUsdT: 45, insurancePct: 0.05, incoterm: "CIF" });
  assert.equal(r.freight, 0);
  assert.equal(r.insurance, 0);
  assert.equal(r.cif, 425.21);
});

test("el mismo negocio da el mismo valor en aduana en las tres condiciones", () => {
  const fob = ag.toCif({ fobUsdT: 380, freightUsdT: 45, insurancePct: 0.05, incoterm: "FOB" });
  const cfr = ag.toCif({ fobUsdT: 425, freightUsdT: 45, insurancePct: 0.05, incoterm: "CFR" });
  const cif = ag.toCif({ fobUsdT: fob.cif, incoterm: "CIF" });
  assert.equal(fob.cif, cfr.cif);
  assert.equal(cif.cif, fob.cif);
});

test("las condiciones que incluyen seguro no lo vuelven a sumar", () => {
  for (const inc of ["CIF", "CIP", "DDP"]) {
    const r = ag.toCif({ fobUsdT: 400, freightUsdT: 50, insurancePct: 1, incoterm: inc });
    assert.equal(r.insurance, 0, `${inc} no debe sumar seguro`);
    assert.equal(r.insurance_included, true);
  }
});

test("un precio en cero o negativo se rechaza", () => {
  assert.equal(ag.toCif({ fobUsdT: 0 }).error, "FOB_REQUIRED");
  assert.equal(ag.toCif({ fobUsdT: -10 }).error, "FOB_REQUIRED");
  assert.equal(ag.toCif({ fobUsdT: "abc" }).error, "FOB_REQUIRED");
});

// ─── Costeo de importación ───────────────────────────────────────────────────

const BASE = { fobUsdT: 380, freightUsdT: 45, insurancePct: 0.05, incoterm: "FOB", trm: 4150 };

test("la tasa de cambio es obligatoria y se advierte cuál usar", () => {
  const r = ag.computeCosting({ ...BASE, trm: null });
  assert.equal(r.error, "TRM_REQUIRED");
  assert.match(r.detail, /semana anterior/);
});

test("la base del IVA es valor en aduana más arancel, no la factura", () => {
  const r = ag.computeCosting({ ...BASE, tariffPct: 5, vatPct: 19 });
  assert.equal(r.vat_base_cop_t, ag.round(r.cif_cop_t + r.tariff_cop_t));
  assert.equal(r.vat_cop_t, ag.round(r.vat_base_cop_t * 0.19));
});

test("el arancel se calcula sobre el valor en aduana", () => {
  const r = ag.computeCosting({ ...BASE, tariffPct: 10 });
  assert.equal(r.tariff_cop_t, ag.round(r.cif_cop_t * 0.10));
});

test("un producto excluido de IVA no liquida IVA y lo advierte", () => {
  const r = ag.computeCosting({ ...BASE, vatPct: 19, vatExcluded: true });
  assert.equal(r.vat_cop_t, 0);
  assert.equal(r.vat_excluded, true);
  assert.match(r.note, /no es descontable/);
});

test("sin arancel ni IVA el costo arranca en el valor en aduana", () => {
  const r = ag.computeCosting({ ...BASE, tariffPct: 0, vatExcluded: true });
  assert.equal(r.tariff_cop_t, 0);
  assert.equal(r.vat_cop_t, 0);
  assert.equal(r.total_cost_cop_t, r.cif_cop_t);
});

test("la merma se reparte sobre la tonelada que sí se vende", () => {
  const sin = ag.computeCosting({ ...BASE, vatExcluded: true, shrinkagePct: 0 });
  const con = ag.computeCosting({ ...BASE, vatExcluded: true, shrinkagePct: 1 });
  assert.equal(sin.shrinkage_cop_t, 0);
  // Perder 1 % obliga a repartir el costo entre el 99 % restante.
  assert.equal(con.shrinkage_cop_t, ag.round(sin.total_cost_cop_t * (1 / 99)));
});

test("una merma del cien por ciento se rechaza sin romper el cálculo", () => {
  // Esta prueba afirmaba que una merma del 100 % costaba CERO y no rompía
  // nada. La segunda mitad sigue siendo cierta y es lo que importaba; la
  // primera era el defecto 41: la fórmula divide por (100 - merma), así que
  // en 100 no hay resultado posible, y devolver cero convertía la división
  // imposible en un costo de merma inexistente.
  //
  // Ahora rechaza, que es la otra forma de no romper nada: ninguna de las dos
  // revienta, pero solo una dice la verdad.
  const r = ag.computeCosting({ ...BASE, vatExcluded: true, shrinkagePct: 100 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "PORCENTAJE_FUERA_DE_RANGO");
  assert.equal(r.field, "shrinkagePct");
});

test("una merma del 99.99 % sigue siendo calculable", () => {
  // El límite es 100, no 99: justo por debajo la fórmula tiene resultado, y
  // el rechazo no puede haberse comido el borde legítimo.
  const r = ag.computeCosting({ ...BASE, vatExcluded: true, shrinkagePct: 99.99 });
  assert.notEqual(r.ok, false, JSON.stringify(r));
  assert.ok(Number.isFinite(r.total_cost_cop_t));
  assert.ok(r.shrinkage_cop_t > 0);
});

test("el margen se aplica como porcentaje del precio de venta", () => {
  const r = ag.computeCosting({ ...BASE, vatExcluded: true, marginPct: 20 });
  // Con 20 % de margen, el costo es el 80 % del precio.
  assert.equal(ag.round(r.sale_price_cop_t * 0.8), r.total_cost_cop_t);
});

test("sin margen el precio es el costo", () => {
  const r = ag.computeCosting({ ...BASE, vatExcluded: true, marginPct: 0 });
  assert.equal(r.sale_price_cop_t, r.total_cost_cop_t);
});

test("el costeo deja el desglose línea por línea", () => {
  const r = ag.computeCosting({ ...BASE, vatExcluded: true, tariffPct: 5,
    portCostCopT: 34000, storageCopT: 25460, inlandFreightCopT: 85000 });
  const conceptos = r.lines.map(l => l.concept);
  assert.ok(conceptos.includes("Valor FOB"));
  assert.ok(conceptos.includes("Flete marítimo"));
  assert.ok(conceptos.includes("Arancel"));
  assert.ok(conceptos.includes("Servicios portuarios"));
  assert.ok(conceptos.includes("Transporte interno"));
});

test("las líneas suman exactamente el costo total", () => {
  const r = ag.computeCosting({ ...BASE, vatExcluded: true, tariffPct: 5,
    portCostCopT: 34000, storageCopT: 25460, packagingCopT: 78400,
    shrinkagePct: 0.8, inlandFreightCopT: 85000, financialCopT: 12000, overheadCopT: 8000 });
  const suma = ag.round(r.lines.reduce((s, l) => s + l.amount_cop_t, 0));
  assert.equal(suma, r.total_cost_cop_t);
});

test("los tributos quedan marcados como tales en el desglose", () => {
  const r = ag.computeCosting({ ...BASE, tariffPct: 5, vatPct: 19 });
  const tributos = r.lines.filter(l => l.is_tax === 1).map(l => l.concept);
  assert.ok(tributos.includes("Arancel"));
  assert.ok(tributos.includes("IVA en importación"));
});

// Recorre escenarios reales de precio y tasa de cambio.
for (const fob of [280, 380, 480, 580]) {
  for (const trm of [3900, 4150, 4400]) {
    test(`costeo coherente con FOB ${fob} y tasa ${trm}`, () => {
      const r = ag.computeCosting({ fobUsdT: fob, freightUsdT: 45, insurancePct: 0.05,
        incoterm: "FOB", trm, vatExcluded: true, marginPct: 12 });
      assert.ok(r.ok);
      assert.ok(r.cif_cop_t > 0);
      assert.ok(r.sale_price_cop_t > r.total_cost_cop_t);
      assert.equal(r.trm, trm);
    });
  }
}

// ─── Presentaciones ──────────────────────────────────────────────────────────

test("el precio por saco es la vigésima parte del precio por tonelada", () => {
  const saco = db.prepare("SELECT * FROM agro_presentations WHERE code = 'SACO50'").get();
  const p = ag.priceByPresentation({ pricePerTonne: 2000000, presentation: saco });
  assert.equal(p.price_per_unit, 100000);
  assert.equal(p.units_per_tonne, 20);
});

test("el big bag de una tonelada vale lo mismo que la tonelada", () => {
  const bb = db.prepare("SELECT * FROM agro_presentations WHERE code = 'BIGBAG'").get();
  const p = ag.priceByPresentation({ pricePerTonne: 2000000, presentation: bb });
  assert.equal(p.price_per_unit, 2000000);
  assert.equal(p.units_per_tonne, 1);
});

test("el saco de 25 kg da el doble de unidades por tonelada", () => {
  const s25 = db.prepare("SELECT * FROM agro_presentations WHERE code = 'SACO25'").get();
  const p = ag.priceByPresentation({ pricePerTonne: 2000000, presentation: s25 });
  assert.equal(p.units_per_tonne, 40);
  assert.equal(p.price_per_unit, 50000);
});

// GOS-336 · Antes exigía `null`, que el ayudante `send` convertía en un 200 con
// el cuerpo vacío: la pantalla tenía que deducir el fallo de que faltara un
// campo. Ahora exige el rechazo CON MOTIVO, que es más de lo que exigía.
test("una presentación sin kilos por unidad se rechaza con el motivo", () => {
  for (const p of [{ kg_per_unit: 0 }, {}, { kg_per_unit: "mucho" }]) {
    const r = ag.priceByPresentation({ pricePerTonne: 100, presentation: p });
    assert.equal(r.ok, false, `debía rechazarse: ${JSON.stringify(p)}`);
    assert.equal(r.error, "PRESENTACION_INSERVIBLE");
    assert.match(String(r.detail), /kilos por unidad|cuántos kilos/,
      "el motivo tiene que nombrar el dato que falta");
    assert.equal(r.price_per_unit, undefined, "y no inventa un precio");
  }
});

test("cada presentación declara su merma de proceso y su tara", () => {
  const rows = db.prepare("SELECT * FROM agro_presentations WHERE active = 1").all();
  for (const p of rows) {
    assert.ok(p.process_loss_pct >= 0, `${p.code} sin merma declarada`);
    assert.ok(p.tare_kg >= 0, `${p.code} sin tara declarada`);
  }
});

test("ensacar pierde más que mover a granel", () => {
  const granel = db.prepare("SELECT process_loss_pct p FROM agro_presentations WHERE code='GRANEL'").get().p;
  const saco   = db.prepare("SELECT process_loss_pct p FROM agro_presentations WHERE code='SACO50'").get().p;
  assert.ok(saco > granel);
});

// ─── Especificaciones de calidad ─────────────────────────────────────────────

test("la urea trae sus parámetros de control", () => {
  const specs = db.prepare("SELECT parameter FROM agro_specs WHERE product_id = ?")
    .all(pid("UREA-GR")).map(s => s.parameter);
  assert.ok(specs.includes("Nitrógeno total"));
  assert.ok(specs.includes("Humedad"));
  assert.ok(specs.includes("Biuret"));
});

test("un análisis dentro de especificación es conforme", () => {
  const r = ag.checkSpecs({ productId: pid("UREA-GR"), analysis: {
    "Nitrógeno total": 46.1, "Humedad": 0.3, "Biuret": 0.8,
    "Granulometría 2 a 4 mm": 94, "Dureza": 3.1 } });
  assert.equal(r.conforms, true);
  assert.equal(r.out_of_spec.length, 0);
});

test("la humedad alta sale fuera de especificación", () => {
  const r = ag.checkSpecs({ productId: pid("UREA-GR"), analysis: { "Humedad": 0.9 } });
  assert.equal(r.conforms, false);
  assert.ok(r.out_of_spec.includes("Humedad"));
});

test("el nitrógeno bajo sale fuera de especificación con su desviación", () => {
  const r = ag.checkSpecs({ productId: pid("UREA-GR"), analysis: { "Nitrógeno total": 45.0 } });
  assert.equal(r.conforms, false);
  const n = r.results.find(x => x.parameter === "Nitrógeno total");
  assert.equal(n.deviation, 0.7);
});

test("el biuret alto se detecta", () => {
  const r = ag.checkSpecs({ productId: pid("UREA-GR"), analysis: { "Biuret": 1.5 } });
  assert.ok(r.out_of_spec.includes("Biuret"));
});

test("un parámetro sin dato no se marca como incumplido", () => {
  const r = ag.checkSpecs({ productId: pid("UREA-GR"), analysis: {} });
  assert.equal(r.conforms, true);
  assert.equal(r.checked, 0);
  assert.ok(r.results.every(x => x.status === "SIN_DATO"));
});

test("el cadmio del fosfatado queda con su advertencia de verificación", () => {
  const cd = db.prepare(
    "SELECT * FROM agro_specs WHERE product_id = ? AND parameter = 'Cadmio'").get(pid("DAP"));
  assert.ok(cd);
  assert.match(cd.note, /ICA/);
});

test("un producto sin especificación no bloquea el lote", () => {
  const r = ag.checkSpecs({ productId: pid("MO-ORG"), analysis: { "Humedad": 50 } });
  assert.equal(r.conforms, true);
  assert.equal(r.checked, 0);
});

// ─── La TRM: el error de captura que no se nota ─────────────────────────────
//
// Defecto de la auditoría de errores humanos. `Number("3.900")` es 3,9 y
// pasaba la validación de "mayor que cero". Con esa tasa el valor en aduana,
// el arancel, la base del IVA, el costo por tonelada y el precio de venta
// salen TODOS divididos por mil, y el resultado es coherente consigo mismo:
// quien lo revise no verá nada raro.
//
// Lo que lo volvía peor: `Number("4.215,73")` es NaN y sí daba error. El
// fallo se detectaba o no según cuántos separadores llevara la cifra, lo cual
// le enseña a quien captura que el sistema avisa.

const BASE_TRM = { fobUsdT: 450, freightUsdT: 40, incoterm: "FOB",
                   quantityT: 1000, tariffPct: 5, vatPct: 19 };

test("el punto de los miles se lee como miles, no como decimal", () => {
  assert.equal(Number("3.900"), 3.9, "así lo leía antes");
  const r = ag.computeCosting({ ...BASE_TRM, trm: "3.900" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.trm, 3900);
});

test("la coma decimal también se lee bien, y antes daba NaN", () => {
  assert.ok(Number.isNaN(Number("4.215,73")), "así lo leía antes");
  const r = ag.computeCosting({ ...BASE_TRM, trm: "4.215,73" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.trm, 4215.73);
});

test("las tres formas de escribir la misma tasa dan el mismo costeo", () => {
  // Es lo que hace invisible el defecto: el resultado es coherente consigo
  // mismo. La única defensa es que las tres formas coincidan.
  const a = ag.computeCosting({ ...BASE_TRM, trm: "3900" });
  const b = ag.computeCosting({ ...BASE_TRM, trm: "3.900" });
  const c = ag.computeCosting({ ...BASE_TRM, trm: 3900 });
  assert.equal(b.total_cost_cop_t, a.total_cost_cop_t);
  assert.equal(c.total_cost_cop_t, a.total_cost_cop_t);
});

test("una tasa fuera de lo verosímil se bloquea, no se advierte", () => {
  // Se bloquea porque el resultado erróneo NO se nota: no hay nada en el
  // costeo que delate que está mil veces fuera de escala.
  const r = ag.computeCosting({ ...BASE_TRM, trm: 3.9 });
  assert.equal(r.ok, false);
  assert.equal(r.error, "TRM_FUERA_DE_RANGO");
  // Y sugiere lo que probablemente quiso escribir.
  assert.match(r.detail, /3900/);
  assert.match(r.detail, /separador de miles/);
});

test("una tasa absurdamente alta también se bloquea", () => {
  const r = ag.computeCosting({ ...BASE_TRM, trm: 3900000 });
  assert.equal(r.error, "TRM_FUERA_DE_RANGO");
  assert.match(r.detail, /3900/);
});

test("una tasa ilegible se rechaza diciendo que no se puede leer", () => {
  const r = ag.computeCosting({ ...BASE_TRM, trm: "cuatro mil" });
  assert.equal(r.error, "TRM_ILEGIBLE");
  assert.match(r.detail, /No se puede leer/);
});

test("cero y vacío siguen pidiendo la tasa", () => {
  for (const t of [0, "", null, undefined]) {
    const r = ag.computeCosting({ ...BASE_TRM, trm: t });
    assert.equal(r.error, "TRM_REQUIRED", `falló con ${JSON.stringify(t)}`);
  }
});

test("las tasas reales del rango colombiano pasan", () => {
  for (const t of [1800, 2500, 3200, "4.215,73", 4800, 5500]) {
    assert.equal(ag.computeCosting({ ...BASE_TRM, trm: t }).ok, true,
      `${t} debería aceptarse`);
  }
});
