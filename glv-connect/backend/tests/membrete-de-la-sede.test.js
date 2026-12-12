"use strict";
// ─── GOS-127 · EL MEMBRETE DE LA EMPRESA QUE EMITE ──────────────────────────
//
// Dos viñetas del diseño corporativo que pidió el dueño:
//
// > «Entidad emisora con razón social, NIT, dirección, teléfono, régimen
// >  tributario y resolución de la DIAN propia.»
//
// > «Lo emitido no cambia cuando cambia la plantilla. Es la misma regla que ya
// >  rige en el tarifario portuario: toda liquidación guarda copia de la tarifa
// >  con que se calculó. Si se rediseña el membrete, los documentos de hace un
// >  año tienen que seguir viéndose como salieron.»
//
// EL DEFECTO QUE CIERRA LA SEGUNDA, Y NO ES COSMÉTICO
//
// El documento guardaba solo `legal_entity_id` y el membrete se leía de la sede
// al imprimir. Así que corregir la dirección o el teléfono de una sede
// reescribía el membrete de TODAS las facturas que esa sede emitió, incluidas
// las que el cliente ya tiene en PDF con otros datos.
//
// Y la dirección y la resolución de facturación del emisor son parte del
// documento ante la DIAN: si lo guardado no coincide con lo que se transmitió,
// el soporte de esa factura dice algo distinto de la factura.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-membrete";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("memb_admin", "SUPER_ADMIN");
const OTRO  = H.seed("memb_otro", "SUPER_ADMIN");

const SEDE = () => db.prepare(`SELECT e.id FROM legal_entities e
  JOIN organizations o ON o.id = e.organization_id WHERE o.code = 'GLV'`).get().id;

const CLIENTE = () => {
  const c = db.prepare("SELECT id FROM clients WHERE active = 1 LIMIT 1").get();
  return c ? c.id
    : db.prepare("INSERT INTO clients (type, name, created_by) VALUES ('buyer','Membrete SA',?)")
        .run(ADMIN.id).lastInsertRowid;
};

const crear = () => call("POST", "/finance/commercial-documents",
  { token: ADMIN.token, body: {
      document_type: "COMMERCIAL_INVOICE", legal_entity_id: SEDE(),
      client_id: CLIENTE(), currency_code: "USD", language: "es",
      issue_date: "2026-12-09",
      lines: [{ description: "Carne bovina", quantity: "10", unit: "TM",
                unit_price_minor: 480000 }] } });

describe("El membrete de la sede", () => {

// ─── 1 · LA IDENTIDAD QUE EL SISTEMA SABE, Y LA QUE NO ──────────────────────

test("las tres sedes nacen con zona y moneda de trabajo", () => {
  // Se derivan de la empresa del grupo —`base_currency` y `country`— porque ya
  // están dichas ahí: duplicar el dato es cómo se consigue que las dos copias
  // se desfasen.
  const sedes = db.prepare(
    "SELECT legal_name, zone_code, working_currency FROM legal_entities WHERE seeded = 1").all();
  assert.equal(sedes.length, 3);
  for (const s of sedes) {
    assert.ok(s.zone_code, `${s.legal_name} sin zona`);
    assert.ok(s.working_currency, `${s.legal_name} sin moneda de trabajo`);
  }
  const porZona = Object.fromEntries(sedes.map(s => [s.zone_code, s.working_currency]));
  assert.equal(porZona.CO, "COP");
  assert.equal(porZona.US, "USD");
  assert.equal(porZona.BR, "BRL");
});

test("el teléfono, el régimen y la resolución nacen en NULO, a propósito", () => {
  // No los sé. Un membrete con un teléfono inventado o un régimen equivocado
  // es peor que uno incompleto: el incompleto se nota y se corrige, el
  // inventado se imprime y se manda al cliente.
  const s = db.prepare(`SELECT phone, tax_regime, billing_authorization
    FROM legal_entities WHERE id = ?`).get(SEDE());
  assert.equal(s.phone, null);
  assert.equal(s.tax_regime, null);
  assert.equal(s.billing_authorization, null);
});

test("el documento DICE qué le falta al membrete, en vez de rellenarlo", async () => {
  const r = await crear();
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.membrete_incompleto));
  assert.ok(r.body.membrete_incompleto.includes("el teléfono"));
  assert.ok(r.body.membrete_incompleto.includes("la resolución o autorización de facturación"));
  assert.match(r.body.aviso_membrete, /no se rellena con datos inventados/i);
});

// ─── 2 · COMPLETAR LA SEDE ──────────────────────────────────────────────────

test("la sede se completa sin crearla de nuevo", async () => {
  // Sin esta ruta, la única forma de completar los tres campos sería crear la
  // sede otra vez, y eso duplicaría la sembrada: el defecto de las dos
  // nociones de «la empresa» que ya costó un ciclo.
  const r = await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: {
        phone: "+57 5 6931000", tax_regime: "Responsable de IVA",
        billing_authorization: "Resolución DIAN 18764000012345",
        city: "Cartagena" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.entity.phone, "+57 5 6931000");
  assert.match(r.body.aviso, /YA EMITIDOS conservan el membrete/);
});

test("un texto vacío BORRA el campo en vez de guardar una cadena vacía", async () => {
  // Una cadena vacía imprime una línea en blanco donde debería ir el teléfono,
  // y nadie nota que falta.
  await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { email: "ventas@ejemplo.test" } });
  const r = await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { email: "   " } });
  assert.equal(r.status, 200);
  assert.equal(r.body.entity.email, null);
});

test("una moneda que el sistema no conoce se rechaza", async () => {
  const r = await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { working_currency: "XYZ" } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test("la razón social y el NIT NO se cambian por acá", async () => {
  // Vienen de `organizations`, que es donde el grupo define quién es cada
  // empresa. Cambiarlos en la sede dejaría dos verdades del mismo hecho.
  const antes = db.prepare("SELECT legal_name, tax_id FROM legal_entities WHERE id = ?")
    .get(SEDE());
  const r = await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { legal_name: "Otra Razón SAS", tax_id: "000" } });
  // Ningún campo admitido llegó, así que la petición no hace nada y lo dice.
  assert.equal(r.status, 400, JSON.stringify(r.body));
  const despues = db.prepare("SELECT legal_name, tax_id FROM legal_entities WHERE id = ?")
    .get(SEDE());
  assert.deepEqual(despues, antes);
});

// ─── 3 · LA REGLA QUE MÁS IMPORTA: LO EMITIDO NO CAMBIA ─────────────────────

test("al emitir, el membrete queda GUARDADO en el documento", async () => {
  await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { phone: "+57 5 6931000", city: "Cartagena",
      address: "Bodega 7, Zona Franca", tax_regime: "Responsable de IVA",
      billing_authorization: "Resolución DIAN 18764000012345" } });

  const doc = await crear();
  const emitido = await call("POST", `/finance/commercial-documents/${doc.body.id}/issue`,
    { token: OTRO.token });
  assert.equal(emitido.status, 200, JSON.stringify(emitido.body));
  assert.equal(emitido.body.membrete.origen, "EMISION");
  assert.equal(emitido.body.membrete.phone, "+57 5 6931000");
  assert.equal(emitido.body.membrete.address, "Bodega 7, Zona Franca");
});

test("cambiar la sede NO reescribe el membrete de lo ya emitido", async () => {
  // El defecto, medido de punta a punta.
  await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { address: "Dirección de antes",
      phone: "+57 5 1111111", tax_regime: "Responsable de IVA",
      billing_authorization: "Resolución vieja" } });

  const doc = await crear();
  const emitido = await call("POST", `/finance/commercial-documents/${doc.body.id}/issue`,
    { token: OTRO.token });
  assert.equal(emitido.status, 200, JSON.stringify(emitido.body));

  // Se muda la sede y cambia el teléfono.
  await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { address: "Dirección nueva",
      phone: "+57 5 2222222" } });

  const leido = await call("GET", `/finance/commercial-documents/${doc.body.id}`,
    { token: ADMIN.token });
  assert.equal(leido.body.membrete.address, "Dirección de antes",
    "la factura que el cliente tiene en PDF no puede cambiar de dirección");
  assert.equal(leido.body.membrete.phone, "+57 5 1111111");
  assert.equal(leido.body.membrete.origen, "EMISION");
});

test("el BORRADOR sí toma el membrete de hoy, porque todavía no salió", async () => {
  await call("PATCH", `/finance/legal-entities/${SEDE()}`,
    { token: ADMIN.token, body: { address: "Dirección del día" } });
  const doc = await crear();
  const leido = await call("GET", `/finance/commercial-documents/${doc.body.id}`,
    { token: ADMIN.token });
  assert.equal(leido.body.membrete.origen, "SEDE_HOY");
  assert.equal(leido.body.membrete.address, "Dirección del día");
});

});
