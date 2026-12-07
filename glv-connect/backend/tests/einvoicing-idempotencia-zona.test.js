"use strict";
// Dos defectos críticos de facturación electrónica, encontrados por el auditor
// divergente el 2026-12-07.
//
// El primero era MÍO, del mismo día en que construí la deduplicación.
//
// 1 · NUMERAR DESTRUÍA LA CLAVE DE IDEMPOTENCIA
//
// `numberDocument` hacía `idempotency_key = ${full_number}:${payload_hash}`,
// con lo cual sobrescribía la clave que había mandado el formulario, que es
// justo la que `createDocument` consulta para deduplicar.
//
//   1. El formulario manda "form-abc-123"  ->  documento 1
//   2. Se numera                            ->  SETP1, y "form-abc-123" deja
//                                               de existir en la tabla
//   3. El usuario reenvía el formulario     ->  documento 2, SETP2
//
// Dos facturas por una venta y DOS consecutivos de la DIAN quemados, que solo
// se devuelven con nota crédito. Es literalmente el daño que el mecanismo se
// construyó para evitar.
//
// POR QUÉ LAS 2239 PRUEBAS NO LO VEÍAN: la prueba que existía se llama "si el
// primero ya se numeró, quien reenvía necesita saberlo" y NUNCA NUMERA —
// afirma que el estado sigue en BORRADOR. Nadie había hecho
// crear → numerar → crear. La secuencia de tres pasos era el agujero.
//
// 2 · LA VIGENCIA DE LA RESOLUCIÓN SE EVALUABA EN UTC
//
// `new Date().toISOString().slice(0, 10)` da la fecha en UTC. El servidor
// corre en UTC y la operación está en Bogotá (UTC−5), así que entre las 19:00
// y la medianoche —cinco horas de cada día, que son horas de trabajo en un
// puerto— el servidor ya creía que era mañana.
//
// Las dos direcciones son caras, y la segunda es peor: la factura sale, el
// cliente la recibe, y el rechazo de la DIAN llega después.
//
// POR QUÉ LAS PRUEBAS NO LO VEÍAN: todas las resoluciones de prueba usan
// 2020-01-01 a 2099-12-31. Un rango de ochenta años no tiene bordes.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fe-idem";
process.env.GOS_TIMEZONE = "America/Bogota";

// GOS-35 · Este archivo ejercita la numeración PROPIA de GOS, que sigue siendo
// un modo válido —si una empresa del grupo tiene resolución propia— pero NO es
// el de producción. El dueño decidió que la numeración la asigna el proveedor
// tecnológico licenciado, así que el modo por omisión es PROVEEDOR y acá se
// pide PROPIA explícitamente.
//
// Se fija ANTES de requerir el servicio: el modo se lee al cargar el módulo.
process.env.FE_NUMERACION = "PROPIA";

const db    = require("../db/database");
const fe    = require("../services/einvoicing");
const fecha = require("../utils/fechaLocal");

describe("Facturación electrónica — idempotencia y zona horaria", () => {

let seq = 0;
function resolucion({ desde = "2020-01-01", hasta = "2099-12-31", hasta_num = 100 } = {}) {
  return db.prepare(`INSERT INTO fe_resolutions
    (resolution_no, doc_type, prefix, number_from, number_to, current_number,
     valid_from, valid_until, active)
    VALUES (?,'FACTURA_VENTA',?,1,?,0,?,?,1)`)
    .run(`RES-${++seq}`, `SETP${seq}`, hasta_num, desde, hasta).lastInsertRowid;
}
const venta = (resolutionId, clave) => ({
  resolutionId, clientName: "Frigorífico de prueba", clientNit: "900123456-7",
  issueDate: "2026-06-15", currency: "COP", idempotencyKey: clave,
  lines: [{ description: "Carne bovina congelada", quantity: 1,
            unit_price: 1000000, tax_rate: 19 }],
});

const consecutivoDe = (id) => db.prepare(
  "SELECT current_number FROM fe_resolutions WHERE id = ?").get(id).current_number;
const claveDe = (id) => db.prepare(
  "SELECT idempotency_key FROM fe_documents WHERE id = ?").get(id).idempotency_key;

// ─── 1 · Idempotencia que sobrevive a la numeración ─────────────────────────

test("numerar NO cambia la clave de idempotencia del documento", () => {
  // La causa raíz, aislada. Si esta prueba se pone roja, el defecto volvió.
  const res = resolucion();
  const uno = fe.createDocument(venta(res, "form-abc-123"));
  assert.equal(uno.ok, true, JSON.stringify(uno));
  assert.equal(claveDe(uno.id), "form-abc-123");

  const num = fe.numberDocument(uno.id);
  assert.equal(num.ok, true, JSON.stringify(num));
  assert.equal(claveDe(uno.id), "form-abc-123",
    "numerar sobrescribió la clave del formulario");
});

test("reenviar el formulario DESPUÉS de numerar no gasta otro consecutivo", () => {
  // El escenario completo de tres pasos que nadie probaba, y que es el que
  // pasa de verdad: el usuario no ve respuesta, le da otra vez a enviar.
  const res = resolucion();
  const uno = fe.createDocument(venta(res, "form-dos-clics"));
  const num = fe.numberDocument(uno.id);
  assert.equal(num.ok, true, JSON.stringify(num));
  assert.equal(consecutivoDe(res), 1);

  const dos = fe.createDocument(venta(res, "form-dos-clics"));
  assert.equal(dos.ok, true, JSON.stringify(dos));
  assert.equal(dos.deduplicated, true, "debió deduplicar en lugar de crear otro");
  assert.equal(dos.id, uno.id, "debe devolver el MISMO documento");
  assert.equal(consecutivoDe(res), 1,
    "se quemó un segundo consecutivo de la DIAN, que solo se devuelve con nota crédito");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fe_documents WHERE resolution_id = ?")
    .get(res).n, 1, "quedaron dos facturas por una sola venta");
});

test("la deduplicación devuelve el número que ya se había asignado", () => {
  // Quien reenvía tiene que recibir el número real, no un "ya existe" pelado:
  // si no, va a buscarlo a mano y en el camino va a crear otro.
  const res = resolucion();
  const uno = fe.createDocument(venta(res, "form-con-numero"));
  const num = fe.numberDocument(uno.id);
  const dos = fe.createDocument(venta(res, "form-con-numero"));
  assert.equal(dos.full_number, num.full_number);
  assert.equal(dos.status, "NUMERADO");
});

test("numerar devuelve la clave del documento, no una inventada", () => {
  // Quien numeró puede necesitarla para correlacionar, y tiene que ser la
  // misma con la que el formulario se identificó.
  const res = resolucion();
  const uno = fe.createDocument(venta(res, "form-correlacion"));
  const num = fe.numberDocument(uno.id);
  assert.equal(num.idempotency_key, "form-correlacion");
});

test("dos ventas distintas con claves distintas SÍ son dos facturas", () => {
  // El arreglo no puede haber convertido la deduplicación en un bloqueo: dos
  // ventas iguales el mismo día al mismo cliente son legítimas, y por eso la
  // deduplicación es por clave del formulario y no por contenido. Ese error
  // ya se cometió una vez en este sistema.
  const res = resolucion();
  const a = fe.createDocument(venta(res, "form-venta-1"));
  const b = fe.createDocument(venta(res, "form-venta-2"));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.notEqual(a.id, b.id);
  assert.ok(!b.deduplicated);

  fe.numberDocument(a.id);
  fe.numberDocument(b.id);
  assert.equal(consecutivoDe(res), 2, "dos ventas distintas usan dos consecutivos");
});

test("sin clave no se deduplica, y eso sigue siendo a propósito", () => {
  // Adivinar la identidad del envío sería volver al defecto anterior, que
  // deduplicaba por contenido y bloqueaba ventas legítimas.
  const res = resolucion();
  const a = fe.createDocument(venta(res, null));
  const b = fe.createDocument(venta(res, null));
  assert.notEqual(a.id, b.id);
});

// ─── 2 · La zona horaria de la operación ────────────────────────────────────

test("la fecha de hoy es la de la operación, no la del servidor", () => {
  // En UTC, cinco horas de cada día caen en el día siguiente respecto de
  // Bogotá, y son horas de trabajo en un puerto.
  assert.match(fecha.hoy(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(fecha.zonaDeOperacion(), "America/Bogota");
});

test("a las 19:30 del 31 de diciembre en Bogotá, la resolución sigue vigente", () => {
  // EL caso reproducido. A esa hora UTC ya es 1 de enero, y la resolución
  // vigente hasta el 31 de diciembre se daba por vencida: la empresa dejaba
  // de poder facturar cuatro horas y media antes de que venciera de verdad.
  const real = Date;
  const congelado = new real("2027-01-01T00:30:00Z").getTime();
  global.Date = class extends real {
    constructor(...a) { return a.length ? new real(...a) : new real(congelado); }
    static now() { return congelado; }
  };
  try {
    assert.equal(new real(congelado).toISOString().slice(0, 10), "2027-01-01",
      "en UTC ya es el año siguiente");
    assert.equal(fecha.hoy(), "2026-12-31", "en Bogotá todavía es el 31");

    const res = resolucion({ hasta: "2026-12-31" });
    const r = fe.reserveNumber(res);
    assert.equal(r.ok, true,
      `la resolución vence el 31 y en Bogotá es el 31: ${JSON.stringify(r)}`);
  } finally {
    global.Date = real;
  }
});

test("y a las 19:30 del día anterior a entrar en vigencia, NO numera", () => {
  // La otra dirección, que es peor: la factura sale, el cliente la recibe, y
  // el rechazo de la DIAN llega después. Antes del arreglo numeraba.
  const real = Date;
  const congelado = new real("2026-01-01T00:30:00Z").getTime();
  global.Date = class extends real {
    constructor(...a) { return a.length ? new real(...a) : new real(congelado); }
    static now() { return congelado; }
  };
  try {
    assert.equal(fecha.hoy(), "2025-12-31", "en Bogotá todavía es diciembre");
    const res = resolucion({ desde: "2026-01-01", hasta: "2026-12-31" });
    const r = fe.reserveNumber(res);
    assert.equal(r.ok, false);
    assert.equal(r.error, "RESOLUTION_NOT_YET_VALID");
  } finally {
    global.Date = real;
  }
});

test("una zona horaria mal escrita no tumba la facturación", () => {
  // Un dedo en la variable de entorno no puede dejar a la empresa sin
  // facturar. Avisa fuerte y sigue en Bogotá, que es peor que la zona
  // correcta y mucho mejor que UTC.
  assert.match(fecha.hoy("Marte/Olympus"), /^\d{4}-\d{2}-\d{2}$/);
});

test("los días entre dos fechas no se corren por la zona", () => {
  // Se usa para días de almacenaje y plazos de pago, donde un día de más o de
  // menos es dinero. Se cuenta sobre el mediodía a propósito: cualquier hora
  // cercana a la medianoche se desplazaría de día al cambiar de zona.
  assert.equal(fecha.diasEntre("2026-12-01", "2026-12-31"), 30);
  assert.equal(fecha.diasEntre("2026-02-27", "2026-03-02"), 3, "cruzando fin de mes");
  assert.equal(fecha.diasEntre("2024-02-28", "2024-03-01"), 2, "año bisiesto");
  assert.equal(fecha.diasEntre(null, "2026-01-01"), null);
});

});
