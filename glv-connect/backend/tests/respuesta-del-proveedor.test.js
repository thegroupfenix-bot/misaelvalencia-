"use strict";
// GOS-210 · Un soporte de compra que se podía enviar y nunca aceptar.
//
// EL HUECO
//
// `POST /purchase-support/:id/provider-response` existía sin pantalla. El
// documento se podía emitir y enviar, y NO había dónde registrar lo que el
// proveedor contestó, así que **todo soporte enviado se quedaba ENVIADO para
// siempre**. Un documento soporte que nunca llega a ACEPTADO no sustenta la
// deducción que existe para sustentar.
//
// ESTA VEZ LA LECTURA SÍ ESTABA, y lo comprobé ANTES de empezar. Es la regla de
// búsqueda que dejé escrita en GOS-209 después de tres ciclos seguidos en los
// que faltaba: `GET /purchase-support/:id` ya traía el documento con su estado,
// así que este hueco se cierra con un bloque y no con un ciclo entero.
//
// LO QUE SE MIDE
//
// Que el identificador fiscal que exige la jurisdicción se EXIJA de verdad
// —CUDS en Colombia, chave de acesso en Brasil—, porque un documento ACEPTADO
// sin él dice estar aceptado y no lo puede probar; que el rechazo exija motivo;
// y que la regla se lea de la tabla y no de una lista en el código, que es de
// donde la pantalla saca qué campo pedir.
//
// UNA FALSA ALARMA MÍA, ANOTADA: antes de escribir esto creí que la tabla de
// reglas estaba VACÍA y que el identificador no se exigía nunca. Mi sondeo
// consultaba `rule_kind` y la columna se llama `rule_code`, y filtraba sobre una
// tabla que no era. Las reglas están ahí, las dos. Lo comprobé antes de
// reportarlo como defecto.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-respuesta-proveedor";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("resp_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });

let n = 0;

// Un soporte emitido y enviado, de la jurisdicción que se diga.
async function enviado(jurisdiction = "CO") {
  const emitir = await call("POST", "/purchase-support", { ...T(), body: {
    jurisdiction,
    supplier_name: `Proveedor ${++n}`, supplier_id: `CC-${n}`,
    issue_date: "2026-12-01", currency: jurisdiction === "BR" ? "BRL" : "COP",
    exemption_reason: "No obligado a facturar",
    // Brasil exige además `br_uf` y `br_cfop`, y lo leí del rechazo del
    // servidor. La regla sale de la tabla, así que el sistema sabe pedirlos sin
    // que yo los sepa — y eso es justo lo que la pantalla aprovecha.
    ...(jurisdiction === "BR" ? { br_uf: "SP", br_cfop: "1556" } : {}),
    lines: [{ description: "Servicio de descargue", quantity: 1,
              unit_price: 500000 }] } });
  assert.equal(emitir.status, 200, JSON.stringify(emitir.body));
  const id = emitir.body.id;
  const env = await call("POST", `/purchase-support/${id}/send`,
    { ...T(), body: {} });
  assert.equal(env.status, 200, JSON.stringify(env.body));
  return id;
}

describe("La respuesta del proveedor al soporte de compra", () => {

test("la regla del identificador existe para las dos jurisdicciones, y es la " +
     "que la pantalla usa para saber qué pedir", async () => {
  for (const [j, esperado] of [["CO", "cuds"], ["BR", "br_access_key"]]) {
    const r = await call("GET", `/purchase-support/rules?jurisdiction=${j}`, T());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const regla = (r.body.reglas ?? [])
      .find(x => x.rule_code === "IDENTIFICADOR_FISCAL");
    assert.ok(regla,
      `${j} tiene que traer su regla de identificador fiscal, o la pantalla no ` +
      `sabe qué campo pedir y lo tendría que escribir a mano: ` +
      JSON.stringify(r.body.reglas));
    assert.equal(regla.requires_field, esperado);
    assert.ok(regla.rule_value,
      "y el nombre con el que se le dice a la persona —CUDS, chave de acesso—, " +
      "porque un campo que pide «identificador» no se sabe dónde buscarlo");
  }
});

test("aceptar SIN el identificador de la jurisdicción no entra", async () => {
  const id = await enviado("CO");

  const sin = await call("POST", `/purchase-support/${id}/provider-response`,
    { ...T(), body: { accepted: true, provider_code: "PROV-X" } });
  assert.equal(sin.body.error, "IDENTIFICADOR_FISCAL_REQUERIDO",
    "un documento ACEPTADO sin su CUDS dice estar aceptado y no lo puede " +
    "probar: " + JSON.stringify(sin.body));

  const d = await call("GET", `/purchase-support/${id}`, T());
  assert.equal(d.body.document.state, "ENVIADO",
    "y el rechazo es antes de cambiar el estado");
});

test("con el CUDS, el documento queda ACEPTADO y el identificador guardado", async () => {
  const id = await enviado("CO");

  const r = await call("POST", `/purchase-support/${id}/provider-response`,
    { ...T(), body: { accepted: true, provider_code: "PROV-X",
                      provider_doc_id: "DS-990001",
                      cuds: "a1b2c3d4e5f6", xml_ref: "s3://ds/990001.xml" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, "ACEPTADO");

  const d = await call("GET", `/purchase-support/${id}`, T());
  assert.equal(d.body.document.state, "ACEPTADO");
  assert.equal(d.body.document.cuds, "a1b2c3d4e5f6",
    "el identificador se GUARDA: es con lo que se demuestra la deducción");
  assert.equal(d.body.document.provider_xml_ref, "s3://ds/990001.xml");
  assert.ok(d.body.document.accepted_at, "y cuándo quedó aceptado");
});

test("Brasil exige su propia llave, y el CUDS no la reemplaza", async () => {
  const id = await enviado("BR");

  const conCuds = await call("POST", `/purchase-support/${id}/provider-response`,
    { ...T(), body: { accepted: true, cuds: "esto-es-de-colombia" } });
  assert.equal(conCuds.body.error, "IDENTIFICADOR_FISCAL_REQUERIDO",
    "mandar el campo de otra jurisdicción no cumple: cada país exige el suyo " +
    "y el sistema lo sabe por la regla, no por el nombre del campo: " +
    JSON.stringify(conCuds.body));
  assert.equal(conCuds.body.campo, "br_access_key",
    "y el rechazo DICE qué campo falta, para que la pantalla lo pueda pedir");

  const ok = await call("POST", `/purchase-support/${id}/provider-response`,
    { ...T(), body: { accepted: true, br_access_key: "3526" + "0".repeat(40),
                      br_nfe_number: "123456" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.state, "ACEPTADO");
});

test("un rechazo sin motivo no entra, y con motivo deja el documento RECHAZADO", async () => {
  const id = await enviado("CO");

  const sinMotivo = await call("POST", `/purchase-support/${id}/provider-response`,
    { ...T(), body: { accepted: false } });
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO",
    "un rechazo sin motivo deja a quien lo emitió sin saber qué corregir, y " +
    "vuelve a enviar lo mismo: " + JSON.stringify(sinMotivo.body));

  const con = await call("POST", `/purchase-support/${id}/provider-response`,
    { ...T(), body: { accepted: false,
                      rejection_reason: "El NIT del proveedor no existe en el RUT" } });
  assert.equal(con.status, 200, JSON.stringify(con.body));
  assert.equal(con.body.state, "RECHAZADO");

  const d = await call("GET", `/purchase-support/${id}`, T());
  assert.match(String(d.body.document.rejection_reason), /RUT/,
    "y el motivo queda en el documento, que es lo que se corrige");
});

test("un documento que no está ENVIADO no recibe respuesta", async () => {
  // Recién emitido: está en BORRADOR.
  const emitir = await call("POST", "/purchase-support", { ...T(), body: {
    jurisdiction: "CO", supplier_name: `Proveedor ${++n}`, supplier_id: `CC-${n}`,
    issue_date: "2026-12-01", currency: "COP",
    exemption_reason: "No obligado a facturar",
    lines: [{ description: "Servicio", quantity: 1, unit_price: 100000 }] } });
  assert.equal(emitir.status, 200, JSON.stringify(emitir.body));

  const r = await call("POST",
    `/purchase-support/${emitir.body.id}/provider-response`,
    { ...T(), body: { accepted: true, cuds: "x" } });
  assert.equal(r.body.error, "NO_ESTA_ENVIADO",
    "aceptar lo que nunca salió sería registrar la respuesta de alguien que no " +
    "lo recibió: " + JSON.stringify(r.body));
  assert.equal(r.body.state, "BORRADOR",
    "y el rechazo dice en qué estado está, que es lo que la pantalla usa para " +
    "no ofrecer el bloque");
});

});
