"use strict";
// GOS-292 · El anticipo del cliente llega al libro
//
// EL HUECO QUE CIERRA
//
// GOS-291 construyó el anticipo con la respuesta C1 del dueño y lo dejó FUERA
// del libro: la plata entraba al sistema y la contabilidad no se enteraba. Es
// la misma clase de hueco que tuvieron las cuatro fuentes anteriores antes de
// GOS-267 a GOS-270.
//
// SON DOS HECHOS Y POR ESO DOS FUENTES
//
//   RECIBIR el anticipo    ->  entra plata y nace un PASIVO con el cliente
//   ABONARLO a la factura  ->  ese pasivo se cruza contra la cuenta por cobrar
//
// Con una sola fuente la segunda saldría con los lados de la primera, que es el
// mismo motivo por el que la caja menor se partió por dirección. Y sin la
// segunda, el pasivo con el cliente quedaría abierto en el libro para siempre
// aunque la factura ya estuviera cobrada.
//
// POR QUÉ `ANTICIPO_RECIBIDO` ES UN PAPEL NUEVO Y NO SE REUSÓ `ANTICIPO_APLICADO`
//
// Recibir CREA el pasivo y abonar lo CANCELA: archivar el primero bajo el
// nombre del segundo es el mal etiquetado que la lista cerrada de papeles
// existe para evitar, igual que `INGRESO` existe aparte de `SUBTOTAL`.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// 1. Que sin reglas la lista diga QUÉ FALTA antes de pulsar nada.
// 2. Que con reglas el asiento cuadre y salga con las cifras del anticipo.
// 3. Que la fecha sea la de ENTRADA de la plata, no la de hoy.
// 4. Que no se contabilice dos veces.
// 5. Que un abono reversado no se contabilice.
// 6. Que CERRAR EL MES no deje un anticipo fuera del libro — el defecto de
//    GOS-283, que una fuente nueva reabre si no se agrega a esa lista.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-anticipo-al-libro";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const con = require("../services/accounting");
const ca = require("../services/clientAdvances");

const JEFE = H.seed("gos292_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, JEFE.id);
for (const [code, name, parent] of [["111005", "Bancos", "1"],
                                    ["280505", "Anticipos de clientes", "2"],
                                    ["130505", "Clientes nacionales", "1"]]) {
  const r = con.crearCuenta({ code, name, parent_code: parent, postable: true }, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));
}

const CLI = db.prepare(
  "INSERT INTO clients (name, tax_id) VALUES ('Cliente GOS-292', '900292292')")
  .run().lastInsertRowid;

let nf = 0;
function factura() {
  nf += 1;
  return db.prepare(`INSERT INTO fe_documents
      (doc_type, prefix, consecutive, full_number, client_name, client_nit,
       issue_date, currency, subtotal, taxes, withholdings, total, status, organization_id)
    VALUES ('FACTURA_VENTA','FE',?,?,'Cliente GOS-292','900292292',
            '2026-11-10','COP',10000000,0,0,10000000,'ACEPTADO',?)`)
    .run(7700 + nf, `FE-292-${nf}`, H.GLV).lastInsertRowid;
}

const anticipo = (extra = {}) => ca.registrarAnticipo({
  client_id: CLI, amount: "3000000", currency: "COP",
  support_ref: "CONSIGNACION-292", ...extra }, JEFE.id);

function reglasDelAnticipo() {
  for (const [role, code, side] of [["BANCO", "111005", "DEBITO"],
                                    ["ANTICIPO_RECIBIDO", "280505", "CREDITO"]]) {
    const r = con.guardarRegla({ source_kind: "ANTICIPO_DE_CLIENTE", line_role: role,
      account_code: code, side,
      justification: "Al recibir el anticipo entra plata y nace el pasivo" }, JEFE.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

function reglasDelAbono() {
  for (const [role, code, side] of [["ANTICIPO_APLICADO", "280505", "DEBITO"],
                                    ["TOTAL_POR_COBRAR", "130505", "CREDITO"]]) {
    const r = con.guardarRegla({ source_kind: "ABONO_DE_ANTICIPO", line_role: role,
      account_code: code, side,
      justification: "Abonar cancela el pasivo contra la cuenta por cobrar" }, JEFE.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

describe("El anticipo del cliente llega al libro", () => {

test("sin reglas, la lista dice QUÉ FALTA antes de pulsar nada", () => {
  const a = anticipo();
  const l = con.anticiposSinAsentar(JEFE.id);
  const d = l.documentos.find(x => x.id === a.id);
  assert.ok(d, "el anticipo no aparece como pendiente: " + JSON.stringify(l));
  assert.equal(d.se_puede_asentar, false);
  assert.deepEqual(d.reglas_que_faltan.sort(), ["ANTICIPO_RECIBIDO", "BANCO"],
    "el aviso llega antes de intentar, no después: " + JSON.stringify(d));

  const r = con.asentarAnticipo(a.id, {}, JEFE.id);
  assert.equal(r.error, "FALTAN_REGLAS", JSON.stringify(r));
});

test("con reglas, el anticipo produce su asiento y cuadra", () => {
  reglasDelAnticipo();
  const a = anticipo({ amount: "3000000", received_at: "2026-11-05" });

  const r = con.asentarAnticipo(a.id, {}, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.cuadra, true, JSON.stringify(r));
  assert.equal(String(r.debe), "300000000", "las cifras no son las del anticipo: " +
    JSON.stringify(r));

  const v = con.comprobante(r.id, JEFE.id).comprobante;
  assert.equal(v.source_kind, "ANTICIPO_DE_CLIENTE");
  assert.equal(v.source_id, a.id);
  // La fecha es la de ENTRADA de la plata, no la de hoy.
  assert.equal(String(v.voucher_date).slice(0, 10), "2026-11-05",
    "el asiento quedó con la fecha de hoy en vez de la del anticipo: " +
    JSON.stringify(v));

  // Y sale de la lista de pendientes, por construcción.
  assert.ok(!con.anticiposSinAsentar(JEFE.id).documentos.some(x => x.id === a.id));
});

test("no se contabiliza dos veces", () => {
  reglasDelAnticipo();
  const a = anticipo();
  assert.equal(con.asentarAnticipo(a.id, {}, JEFE.id).ok, true);
  const otra = con.asentarAnticipo(a.id, {}, JEFE.id);
  assert.equal(otra.ok, false, JSON.stringify(otra));
});

test("el abono a la factura produce SU propio asiento, sin tocar banco", () => {
  reglasDelAnticipo(); reglasDelAbono();
  const a = anticipo({ amount: "3000000" });
  const f = factura();
  const ab = ca.abonarAFactura({ advance_id: a.id, document_id: f }, JEFE.id);
  assert.equal(ab.ok, true, JSON.stringify(ab));

  const pend = con.abonosSinAsentar(JEFE.id).documentos.find(x => x.id === ab.id);
  assert.ok(pend, "el abono no aparece como pendiente de asiento");
  assert.equal(pend.se_puede_asentar, true, JSON.stringify(pend));

  const r = con.asentarAbono(ab.id, {}, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.cuadra, true, JSON.stringify(r));

  // Cruzar el anticipo NO mueve plata: ninguna línea toca la cuenta de bancos.
  const lineas = con.comprobante(r.id, JEFE.id).lineas;
  assert.ok(!lineas.some(l => l.account_code === "111005"),
    "el abono tocó la cuenta de bancos: es una reclasificación, no un pago. " +
    JSON.stringify(lineas));
});

test("un abono reversado no se contabiliza", () => {
  reglasDelAnticipo(); reglasDelAbono();
  const a = anticipo({ amount: "1000000" });
  const f = factura();
  const ab = ca.abonarAFactura({ advance_id: a.id, document_id: f }, JEFE.id);
  assert.equal(ab.ok, true, JSON.stringify(ab));
  assert.equal(ca.revertirAbono(ab.id, { reason: "se aplicó a otra factura" }, JEFE.id).ok, true);

  const r = con.asentarAbono(ab.id, {}, JEFE.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "ESTADO_NO_ASENTABLE");

  // Y desaparece de la lista de pendientes: abonarlo al libro abonaría algo
  // que se deshizo.
  assert.ok(!con.abonosSinAsentar(JEFE.id).documentos.some(x => x.id === ab.id));
});

test("CERRAR EL MES no deja un anticipo fuera del libro", () => {
  // El defecto de GOS-283, que una fuente nueva reabre si no se agrega a la
  // lista del cierre. Sin esto, el anticipo quedaría sin poder entrar nunca.
  const a = anticipo({ amount: "500000", received_at: "2026-10-15" });
  assert.equal(a.ok, true, JSON.stringify(a));

  const cierre = con.cerrarPeriodo({ year: 2026, month: 10 }, JEFE.id);
  assert.equal(cierre.ok, false,
    "cerró octubre con un anticipo sin asentar: ese anticipo no podría entrar " +
    "al libro nunca. " + JSON.stringify(cierre));
  assert.equal(cierre.error, "DOCUMENTOS_SIN_ASENTAR");
  assert.match(cierre.detail, /anticipo/i,
    "el aviso no nombra el anticipo: " + cierre.detail);
});

});
