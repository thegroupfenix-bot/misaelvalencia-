"use strict";
// GOS-176 · La vista previa de la factura electrónica y el documento creado
// tienen que dar el MISMO total.
//
// EL DEFECTO QUE ESTE ARCHIVO FIJA
//
// Es el mismo que GOS-175 cerró en el documento soporte, en el otro módulo de
// facturación, y estaba sin cerrar acá: `computeTotals` devuelve el total ANTES
// de retención y `createDocument` le resta la retención después, pero
// `POST /einvoicing/preview` devolvía `computeTotals` tal cual.
//
// Y acá era MÁS ancho, porque la ruta tampoco pasaba la moneda: llamaba a
// `computeTotals(lines)` y el parámetro cae en su valor por omisión, que es COP.
// Para una moneda de tres decimales eso redondea el total que se está revisando
// con la convención del peso.
//
// POR QUÉ IMPORTA QUE ESTA RUTA SEA EXACTA Y NO SOLO ÚTIL
//
// Emitir gasta un consecutivo de la resolución de la DIAN, y no se devuelve: un
// documento creado por error se corrige con una nota crédito que lo referencia,
// nunca se borra. Una previa que no coincide con lo que se va a emitir da
// confianza para comprometer un número, así que es peor que no tener previa.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-previa-factura";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const fe = require("../services/einvoicing");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("previa_fe_jefe", "SUPER_ADMIN");

// Dos líneas con IVA, para que el camino pase por la suma de impuestos y no
// solo por una multiplicación.
const LINEAS = [
  { description: "Agenciamiento aduanero", quantity: 1, unit_price: 4_500_000,
    tax_rate: 19 },
  { description: "Transporte interno", quantity: 2, unit_price: 1_800_000,
    tax_rate: 19 },
];
const RETENCION = 112_500;

describe("La previa de la factura y el documento creado coinciden", () => {

test("con retención, previa y documento dan el mismo total", async () => {
  const t = { token: JEFE.token };

  const previa = await call("POST", "/einvoicing/preview", { ...t, body: {
    lines: LINEAS, currency: "COP", withholdings: RETENCION } });
  assert.equal(previa.status, 200, JSON.stringify(previa.body));

  const creado = await call("POST", "/einvoicing", { ...t, body: {
    docType: "FACTURA_VENTA", clientName: "Comercializadora del Caribe SAS",
    clientNit: "900123456", issueDate: "2026-11-30", currency: "COP",
    withholdings: RETENCION, lines: LINEAS } });
  assert.equal(creado.status, 200, JSON.stringify(creado.body));

  assert.equal(previa.body.total, creado.body.total,
    `la previa mostró ${previa.body.total} y el documento quedó en ` +
    `${creado.body.total}. Emitir gasta un consecutivo que no se devuelve: ` +
    `quien revisa el total antes tiene que ver el que se va a emitir`);

  assert.equal(previa.body.withholdings, RETENCION,
    "la previa devuelve la retención que se le pasó, para que la pantalla la " +
    "muestre como una resta y no como un total que salió de la nada");
  assert.equal(
    previa.body.total_antes_de_retencion - previa.body.withholdings,
    previa.body.total,
    `los tres números tienen que cerrar entre ellos: ${JSON.stringify(previa.body)}`);
  assert.ok(previa.body.total_antes_de_retencion > previa.body.total,
    "con retención el total del documento es MENOR que el facturado: si " +
    "fueran iguales la retención no se estaría aplicando");
});

test("sin retención la previa no cambió de valor", async () => {
  const t = { token: JEFE.token };

  const previa = await call("POST", "/einvoicing/preview", { ...t, body: {
    lines: LINEAS, currency: "COP" } });
  assert.equal(previa.status, 200, JSON.stringify(previa.body));
  assert.equal(previa.body.withholdings, 0);
  assert.equal(previa.body.total, previa.body.total_antes_de_retencion);

  // Compatibilidad hacia atrás: lo que se agregó es la resta, no una
  // aritmética nueva. Quien ya llamaba a `/preview` sin retención recibe el
  // mismo número que antes.
  const directo = fe.computeTotals(LINEAS, "COP");
  assert.equal(previa.body.total, directo.total,
    "sin retención el total de la previa es el de siempre");
});

test("la moneda cambia el redondeo, y la previa ahora la usa", () => {
  // Esto es lo que la ruta se estaba comiendo al no pasar la moneda. Tres
  // decimales y cero decimales dan números distintos para la misma línea, y la
  // previa redondeaba todo con la convención del peso.
  //
  // Hoy GLV factura en pesos y en dólares, los dos de dos decimales, así que
  // este defecto todavía no muerde. Se fija igual porque la expansión MENA está
  // en la cola y porque un total que depende de un valor por omisión escondido
  // no es reproducible.
  const UNA = [{ description: "Servicio", quantity: 3, unit_price: 1.375,
                 tax_rate: 0 }];

  const peso = fe.computeTotals(UNA, "COP");
  const dinar = fe.computeTotals(UNA, "KWD");
  const yen = fe.computeTotals(UNA, "JPY");

  assert.equal(peso.total, 4.13);
  assert.equal(dinar.total, 4.125,
    "el dinar kuwaití tiene TRES decimales: con la convención del peso este " +
    "total pierde un dígito");
  assert.equal(yen.total, 4,
    "el yen no tiene decimales");
  assert.notEqual(peso.total, dinar.total,
    "si los dos dieran lo mismo, pasar la moneda no serviría de nada y esta " +
    "prueba no mediría nada");

  // Y la previa la usa: el mismo cálculo por la función de previa.
  const previo = fe.previsualizar({ lines: UNA, currency: "KWD" });
  assert.equal(previo.total, 4.125);
  assert.equal(previo.currency, "KWD",
    "la previa devuelve la moneda con la que calculó, para que la pantalla " +
    "pueda decir en qué convención está el número que muestra");
});

test("la RUTA pasa la moneda, no solo la función", async () => {
  // Esta prueba existe porque la de arriba no alcanzaba: llama al servicio
  // directamente, así que seguía verde con la ruta vieja —la que llamaba a
  // `computeTotals(lines)` sin moneda—. Un detector que no pasa por donde
  // estaba el defecto no lo detecta.
  const t = { token: JEFE.token };
  const r = await call("POST", "/einvoicing/preview", { ...t, body: {
    lines: [{ description: "Servicio", quantity: 3, unit_price: 1.375,
              tax_rate: 0 }],
    currency: "KWD" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 4.125,
    `la ruta tiene que pasar la moneda: con la convención del peso este total ` +
    `sale 4,13 y pierde un dígito. ${JSON.stringify(r.body)}`);
  assert.equal(r.body.currency, "KWD");
});

test("una retención mayor que el total se rechaza en los DOS caminos", async () => {
  const t = { token: JEFE.token };

  const previa = await call("POST", "/einvoicing/preview", { ...t, body: {
    lines: LINEAS, currency: "COP", withholdings: 99_999_999 } });
  assert.equal(previa.status, 400, JSON.stringify(previa.body));
  assert.equal(previa.body.error, "RETENCION_MAYOR_QUE_EL_TOTAL",
    "antes la previa mostraba alegremente un total NEGATIVO y el rechazo " +
    "llegaba al emitir: la previa tiene que fallar donde va a fallar el " +
    "documento, o no sirve para revisar");

  const creado = await call("POST", "/einvoicing", { ...t, body: {
    docType: "FACTURA_VENTA", clientName: "Comercializadora del Caribe SAS",
    clientNit: "900123456", issueDate: "2026-11-30", currency: "COP",
    withholdings: 99_999_999, lines: LINEAS } });
  assert.equal(creado.status, 400, JSON.stringify(creado.body));
  assert.equal(creado.body.error, "RETENCION_MAYOR_QUE_EL_TOTAL",
    "y la guarda sigue en el camino de crear: si solo quedara en la previa, " +
    "bastaría con no previsualizar para dejar una factura en negativo");
});

test("una cantidad ambigua se rechaza y dice CUÁL línea", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/einvoicing/preview", { ...t, body: {
    currency: "COP",
    lines: [
      { description: "Primera", quantity: 2, unit_price: 100, tax_rate: 0 },
      { description: "Toneladas", quantity: "1.500", unit_price: 100, tax_rate: 0 },
    ] } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "QUANTITY_AMBIGUOUS");
  assert.equal(r.body.line, 2,
    `el rechazo tiene que decir cuál línea, no «hay un error»: ` +
    `${JSON.stringify(r.body)}`);
});

test("la previa NO gasta consecutivo de la resolución", async () => {
  const t = { token: JEFE.token };

  const antes = (await call("GET", "/einvoicing/?limit=200", t)).body.documents.length;

  for (let i = 0; i < 3; i++) {
    const r = await call("POST", "/einvoicing/preview", { ...t, body: {
      lines: LINEAS, currency: "COP", withholdings: RETENCION } });
    assert.equal(r.status, 200);
    assert.equal(r.body.id, undefined,
      "una previa que devolviera id ya habría creado el documento");
  }

  const despues = (await call("GET", "/einvoicing/?limit=200", t)).body.documents.length;
  assert.equal(despues, antes,
    "tres previas no pueden haber creado ningún documento: la razón de que " +
    "esta ruta exista es revisar sin comprometer un consecutivo que no se " +
    "devuelve");
});

});
