"use strict";
// GOS-175 · La vista previa del soporte de compra y el documento emitido tienen
// que dar el MISMO total.
//
// EL DEFECTO QUE ESTE ARCHIVO FIJA
//
// `calcularTotales` devuelve el total ANTES de retención. `emitir` le resta la
// retención después. Mientras nadie más calculara eso estaba bien, pero
// `POST /purchase-support/preview` devolvía `calcularTotales()` tal cual, así
// que con retención la previa mostraba un número MAYOR que el del documento que
// se iba a emitir: se revisaba un total y se firmaba otro.
//
// La resta ahora vive en UNA función —`netoConRetencion`— y los dos caminos la
// llaman. Esta prueba es la que impide que vuelvan a separarse: emite de verdad
// un documento con retención, previsualiza la misma entrada, y exige que los
// totales sean iguales. Si alguien cambia uno de los dos caminos, se pone roja.
//
// La diferencia con la sugerencia obvia: lo fácil era restar la retención en la
// pantalla. Eso habría sido la octava regla duplicada de este sistema, y en las
// siete anteriores siempre quedó una copia sin el arreglo.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-previa-soporte";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ps = require("../services/purchaseSupport");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const JEFE = H.seed("previa_jefe", "SUPER_ADMIN");

// Una compra con dos líneas, impuesto y descuento, para que el camino pase por
// toda la aritmética y no solo por una multiplicación.
const LINEAS = [
  { description: "Novillos en pie", quantity: 40, uom: "CABEZA",
    unit_price: 2_350_000, tax_rate: 0 },
  { description: "Flete de acarreo", quantity: 1, uom: "TM",
    unit_price: 1_200_000, discount: 100_000, tax_rate: 19 },
];
const RETENCION = 1_880_000;

describe("La previa y el documento emitido dan el mismo total", () => {

test("con retención, previa y documento coinciden al centavo", async () => {
  const t = { token: JEFE.token };

  const previa = await call("POST", "/purchase-support/preview", { ...t, body: {
    lines: LINEAS, currency: "COP", withholdings: RETENCION } });
  assert.equal(previa.status, 200, JSON.stringify(previa.body));

  const emitido = await call("POST", "/purchase-support", { ...t, body: {
    jurisdiction: "CO", supplier_name: "Hacienda La Esperanza",
    supplier_id_type: "CC", supplier_id: "71234567",
    exemption_reason: "Productor no obligado a facturar (art. 616-2 ET)",
    issue_date: "2026-11-30", currency: "COP",
    withholdings: RETENCION, lines: LINEAS,
    idempotency_key: "previa-coincide-1" } });
  assert.equal(emitido.status, 200, JSON.stringify(emitido.body));

  assert.equal(previa.body.total, emitido.body.total,
    `la previa mostró ${previa.body.total} y el documento quedó en ` +
    `${emitido.body.total}. Quien revisa el total antes de emitir tiene que ` +
    `ver el número que se va a emitir, no otro`);
  assert.equal(previa.body.subtotal, emitido.body.subtotal);
  assert.equal(previa.body.taxes, emitido.body.taxes);
  assert.equal(previa.body.withholdings, RETENCION,
    "la previa devuelve la retención que se le pasó, para que la pantalla la " +
    "pueda mostrar como una resta y no como un total que salió de la nada");

  // Y el total ANTES de retención sigue estando, porque es lo que hay que ver
  // al lado de la resta: sin él, la retención es un descuento sin referencia.
  assert.equal(
    previa.body.total_antes_de_retencion - previa.body.withholdings,
    previa.body.total,
    `los tres números tienen que cerrar entre ellos: ${JSON.stringify(previa.body)}`);
  assert.ok(previa.body.total_antes_de_retencion > previa.body.total,
    "con retención, el total del documento es MENOR que el total antes de " +
    "retención: si fueran iguales la retención no se estaría aplicando");
});

test("sin retención, el total de la previa es el total bruto", async () => {
  const t = { token: JEFE.token };

  const previa = await call("POST", "/purchase-support/preview", { ...t, body: {
    lines: LINEAS, currency: "COP" } });
  assert.equal(previa.status, 200, JSON.stringify(previa.body));
  assert.equal(previa.body.withholdings, 0);
  assert.equal(previa.body.total, previa.body.total_antes_de_retencion,
    "sin retención los dos totales son el mismo número, y la pantalla puede " +
    "mostrar la resta en cero sin que parezca un error");

  // La compatibilidad hacia atrás importa: quien ya llamaba a `/preview` sin
  // retención tiene que seguir recibiendo el mismo `total` que antes.
  const directo = ps.calcularTotales(LINEAS, "COP");
  assert.equal(previa.body.total, directo.total,
    "sin retención la previa no puede haber cambiado de valor: lo que se " +
    "agregó es la resta, no una aritmética nueva");
});

test("una retención negativa se rechaza en los DOS caminos", async () => {
  const t = { token: JEFE.token };

  const previa = await call("POST", "/purchase-support/preview", { ...t, body: {
    lines: LINEAS, currency: "COP", withholdings: -500 } });
  assert.equal(previa.status, 400, JSON.stringify(previa.body));
  assert.equal(previa.body.error, "RETENCION_NEGATIVA");

  const emitido = await call("POST", "/purchase-support", { ...t, body: {
    jurisdiction: "CO", supplier_name: "Hacienda La Esperanza",
    supplier_id_type: "CC", supplier_id: "71234567",
    exemption_reason: "Productor no obligado a facturar (art. 616-2 ET)",
    issue_date: "2026-11-30", currency: "COP",
    withholdings: -500, lines: LINEAS,
    idempotency_key: "previa-negativa-1" } });
  assert.equal(emitido.status, 400, JSON.stringify(emitido.body));
  assert.equal(emitido.body.error, "RETENCION_NEGATIVA",
    "la validación tiene que seguir en el camino de emitir: si solo quedara " +
    "en la previa, bastaría con no previsualizar para colar una retención " +
    "que SUMA al total");
});

test("la previa NO gasta consecutivo", async () => {
  const t = { token: JEFE.token };

  const antes = db.prepare(
    "SELECT COUNT(*) c FROM dsc_documents WHERE organization_id = ?").get(GLV).c;

  for (let i = 0; i < 3; i++) {
    const r = await call("POST", "/purchase-support/preview", { ...t, body: {
      lines: LINEAS, currency: "COP", withholdings: RETENCION } });
    assert.equal(r.status, 200);
    assert.equal(r.body.doc_number, undefined,
      "una previa que devolviera número de documento ya habría gastado uno");
  }

  const despues = db.prepare(
    "SELECT COUNT(*) c FROM dsc_documents WHERE organization_id = ?").get(GLV).c;
  assert.equal(despues, antes,
    "tres previas no pueden haber creado ningún documento: la razón de que " +
    "este endpoint exista es poder revisar el total sin comprometer un número");
});

});
