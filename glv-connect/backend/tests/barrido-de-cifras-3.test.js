"use strict";
// GOS-248 · El barrido de cifras, tercera tanda: costeo de agro, tarifa de
// retención, retención de la factura y líneas de carga.
//
// ESTA TANDA TIENE UNA DISTINCIÓN QUE LAS DOS ANTERIORES NO TENÍAN, y es la
// parte que vale la pena entender:
//
//   · donde la CONVENCIÓN SE CONOCE, se LEE. Un costo por tonelada en pesos
//     (`portCostCopT`) escrito «25.000» solo puede ser veinticinco mil, porque
//     en pesos el punto agrupa miles. Lo mismo la TRM, que se lee así desde el
//     defecto 45 y tiene pruebas que lo afirman.
//
//   · donde NO se conoce, se RECHAZA. Un FOB en dólares escrito «1.500» vale
//     uno con cinco por la convención del dólar… y quien lo teclea es
//     colombiano y probablemente quiso mil quinientos. Las dos lecturas son
//     plausibles, así que adivinar sería elegir en silencio entre un FOB de 1,5
//     y uno de 1.500 dólares por tonelada.
//
// Es la doctrina que ya estaba escrita en `utils/cifras.js` y que yo había
// aplicado mal: mi primera versión rechazaba TODO, incluida la TRM, y cuatro
// pruebas del defecto 45 se pusieron rojas con razón.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-barrido-3";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;
const ag = require("../services/agribusiness");
const fe = require("../services/einvoicing");

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("barrido3", "SUPER_ADMIN");
  for (const m of ["agro", "withholdings", "cargo-intelligence", "finance"]) {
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

const BASE = { fobUsdT: 380, freightUsdT: 45, insurancePct: 0.05, incoterm: "FOB", trm: 4150 };

// ─── El costeo de agro ──────────────────────────────────────────────────────

test("el FOB en dólares con separador de miles se RECHAZA, no se adivina", () => {
  // Es el precio al que GLV compra y del que sale el precio al que vende. La
  // guarda que había —`Number.isFinite(price) && price > 0`— la cumplía 1,5 de
  // sobra, así que el costeo entero salía mil veces menor y coherente consigo
  // mismo: quien lo revisara no vería nada raro.
  const r = ag.computeCosting({ ...BASE, fobUsdT: "1.500" });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "CIFRA_AMBIGUA");
  assert.equal(r.field, "fobUsdT");
  assert.match(r.detail, /1500/, "el mensaje tiene que decir cómo escribirlo");

  // Y el flete, que es el otro campo en dólares.
  const f = ag.computeCosting({ ...BASE, freightUsdT: "1.500" });
  assert.equal(f.error, "CIFRA_AMBIGUA");
  assert.equal(f.field, "freightUsdT");
});

test("el costo por tonelada en PESOS sí se lee, porque la convención lo decide", () => {
  // La otra mitad, y la que impide que el arreglo se convierta en «rechazar
  // todo»: en pesos el punto agrupa miles, así que «25.000» solo puede ser
  // veinticinco mil. Rechazarlo obligaría a teclear distinto que en el resto
  // del sistema.
  const conNumero = ag.computeCosting({ ...BASE, portCostCopT: 25000 });
  const conTexto  = ag.computeCosting({ ...BASE, portCostCopT: "25.000" });
  assert.equal(conNumero.ok, true, JSON.stringify(conNumero));
  assert.equal(conTexto.ok, true, JSON.stringify(conTexto));
  assert.equal(conTexto.sale_price_cop_t, conNumero.sale_price_cop_t,
    "el mismo costo escrito de las dos formas dio precios distintos");

  // Y el almacenaje, el empaque y los demás costos en pesos, igual.
  for (const campo of ["storageCopT", "packagingCopT", "inlandFreightCopT",
                       "financialCopT", "overheadCopT"]) {
    const a = ag.computeCosting({ ...BASE, [campo]: 25000 });
    const b = ag.computeCosting({ ...BASE, [campo]: "25.000" });
    assert.equal(b.ok, true, `${campo}: ${JSON.stringify(b)}`);
    assert.equal(b.sale_price_cop_t, a.sale_price_cop_t, `${campo} se leyó distinto`);
  }
});

test("la TRM sigue leyéndose como antes, y eso NO se tocó", () => {
  // Cuatro pruebas del defecto 45 se pusieron rojas con mi primera versión,
  // que rechazaba la TRM «3.900». Tenían razón: una TRM tiene convención
  // declarada Y rango de plausibilidad, así que «3.900» solo puede ser tres
  // mil novecientos. Esto queda acá para que el barrido no vuelva a romperlo.
  const r = ag.computeCosting({ ...BASE, trm: "3.900" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.trm, 3900);
});

test("lo ilegible sigue respondiendo con el error que ya tenía", () => {
  // Mi lector devolvía un código nuevo para un FOB «abc», y ya había una
  // prueba afirmando `FOB_REQUIRED`. Es el cuarto error con contrato que
  // renombré sin querer en dos ciclos, así que queda fijado.
  assert.equal(ag.toCif({ fobUsdT: "abc" }).error, "FOB_REQUIRED");
  assert.equal(ag.toCif({ fobUsdT: 0 }).error, "FOB_REQUIRED");
  const pct = ag.computeCosting({ ...BASE, marginPct: "quince" });
  assert.equal(pct.error, "PORCENTAJE_ILEGIBLE");
});

// ─── La tarifa del concepto de retención ────────────────────────────────────

test("la tarifa de retención no entra ambigua: gobierna todas las retenciones", async () => {
  // `rate_pct` no es la cifra de un documento: es la tarifa con la que se
  // calcula CADA retención que use el concepto. Una retención practicada por
  // menos de lo que manda la ley la responde GLV ante la DIAN.
  const mal = await call("POST", "/withholdings/concepts",
    { code: "RTA-AMB", name: "Concepto ambiguo", tax_kind: "RENTA", rate_pct: "2.500" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");
  assert.equal(mal.body.field, "rate_pct");

  const bien = await call("POST", "/withholdings/concepts",
    { code: "RTA-OK", name: "Servicios", tax_kind: "RENTA", rate_pct: "2.5",
      min_base_amount: "1000000" });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const c = db.prepare(
    "SELECT rate_pct r, min_base_amount m FROM rt_concepts WHERE code=?").get("RTA-OK");
  assert.equal(typeof c.r, "number");
  assert.equal(c.r, 2.5);
  assert.equal(c.m, 1_000_000);
});

// ─── La retención del documento de venta ────────────────────────────────────

test("la retención de la factura se lee con la moneda del documento", () => {
  // Era el único importe de `netoConRetencion` que no pasaba por el motor de
  // dinero. Es plata que se le descuenta al cliente de lo que paga, así que
  // una retención mil veces menor deja la factura cobrando de más.
  const lineas = [{ description: "Servicio", quantity: 1, unit_price: 1_000_000 }];
  const conNumero = fe.previsualizar({ lines: lineas, currency: "COP", withholdings: 25000 });
  const conTexto  = fe.previsualizar({ lines: lineas, currency: "COP", withholdings: "25.000" });
  assert.equal(conTexto.total, conNumero.total,
    `la retención escrita «25.000» dio un total distinto: ` +
    `${conTexto.total} contra ${conNumero.total}`);
  assert.equal(conTexto.withholdings, 25000);
});

// ─── Las líneas de carga ────────────────────────────────────────────────────

test("el peso de una pieza no entra ambiguo, y el error nombra la línea", async () => {
  // De estas cifras sale el plan de estiba: cuántas piezas caben y cómo se
  // reparte el peso. Un peso de 1.500 kg leído como 1,5 hace que el cálculo
  // diga que cabe mil veces más carga de la que cabe.
  const tipo = db.prepare(
    "SELECT id FROM cargo_types LIMIT 1").get()?.id ?? null;

  const r = await call("POST", "/cargo-intelligence/calculations", {
    reference: `CI-${Date.now()}`, mode: "container",
    lines: [
      { cargo_type_id: tipo, description: "Caja chica", quantity: 10,
        length_m: 1.2, width_m: 0.8, height_m: 1, weight_kg: 500 },
      { cargo_type_id: tipo, description: "Caja grande", quantity: 2,
        length_m: 2.4, width_m: 1.2, height_m: 1.5, weight_kg: "1.500" },
    ],
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
  assert.equal(r.body.field, "weight_kg");
  assert.equal(r.body.line, 2, `nombró la línea ${r.body.line}`);
  assert.match(r.body.detail, /Caja grande/);
});

test("la línea buena se guarda como número", async () => {
  const tipo = db.prepare("SELECT id FROM cargo_types LIMIT 1").get()?.id ?? null;
  const r = await call("POST", "/cargo-intelligence/calculations", {
    reference: `CI-OK-${Date.now()}`, mode: "container",
    lines: [{ cargo_type_id: tipo, description: "Caja", quantity: "10",
              length_m: "1.2", width_m: "0.8", height_m: "1", weight_kg: "500" }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const l = db.prepare(
    "SELECT quantity q, weight_kg w, length_m lm FROM cargo_lines WHERE calculation_id=?")
    .get(r.body.id);
  assert.equal(typeof l.q, "number");
  assert.equal(l.q, 10);
  assert.equal(l.w, 500);
  assert.equal(l.lm, 1.2);
});

test("la edición valida ANTES de borrar las líneas que ya estaban", async () => {
  // La edición borra las líneas y escribe las nuevas. Un rechazo a mitad de
  // camino dejaría el cálculo SIN líneas, que es peor que no haber editado.
  const tipo = db.prepare("SELECT id FROM cargo_types LIMIT 1").get()?.id ?? null;
  const creado = await call("POST", "/cargo-intelligence/calculations", {
    reference: `CI-ED-${Date.now()}`, mode: "container",
    lines: [{ cargo_type_id: tipo, description: "Caja", quantity: 5,
              length_m: 1, width_m: 1, height_m: 1, weight_kg: 100 }],
  });
  assert.equal(creado.status, 201, JSON.stringify(creado.body));
  const antes = db.prepare(
    "SELECT COUNT(*) n FROM cargo_lines WHERE calculation_id=?").get(creado.body.id).n;
  assert.equal(antes, 1);

  const mal = await call("PUT", `/cargo-intelligence/calculations/${creado.body.id}`, {
    lines: [{ cargo_type_id: tipo, description: "Caja mala", quantity: 5,
              length_m: 1, width_m: 1, height_m: 1, weight_kg: "1.500" }],
  });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM cargo_lines WHERE calculation_id=?").get(creado.body.id).n, antes,
    "el rechazo dejó el cálculo sin sus líneas");
});
