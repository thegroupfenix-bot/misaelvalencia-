"use strict";
// GOS-291 · El anticipo del cliente, que es la respuesta C1 del dueño
//
// LO QUE SE MIDIÓ ANTES DE CONSTRUIR
//
// Ni `fe_documents`, ni `clients`, ni `commercial_quotes` tenían una sola
// columna de anticipo, abono o saldo, y no existía ninguna tabla de pagos ni de
// cobros. `ct_advances` son los anticipos que GLV le paga al TRANSPORTADOR
// —plata que sale—. El anticipo del cliente —plata que entra— no estaba en
// ninguna parte, así que el sistema no podía decir cuánto debe un cliente.
//
// LA REGLA ES DEL DUEÑO, NO MÍA (respuesta C1)
//
//   «Se factura completo, se abona saldo en factura o anticipo y se deja saldo
//    pendiente... pero LA FACTURA ES TOTAL. Siempre abonamos anticipo y se
//    emite nota adjunta con el saldo pendiente y soportes de anticipos.»
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// 1. Que la factura NO cambie de total al abonarle un anticipo.
// 2. Que el saldo se DERIVE y no se guarde: reversar un abono lo devuelve.
// 3. Que no se abone más de lo que hay ni más de lo que falta por cobrar.
// 4. Que el anticipo de un cliente no abone la factura de otro.
// 5. Que no se cruce moneda distinta: eso exige una tasa, que es P40.
// 6. Que el soporte sea obligatorio.
// 7. Que no cruce de empresa.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-anticipo-cliente";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ca = require("../services/clientAdvances");

const OTRA = H.makeOrg("GOS291-OTRA");
const JEFE = H.seed("gos291_jefe", "SUPER_ADMIN");
const AJENO = H.seed("gos291_ajeno", "SUPER_ADMIN", { orgId: OTRA });

// `clients` no tiene columna de empresa —es la Fase 5 del alcance, anotada— así
// que la cartera es del grupo y los clientes se siembran sin empresa. Lo que SÍ
// va acotado es el dinero.
const CLI = db.prepare(
  "INSERT INTO clients (name, tax_id) VALUES ('Importadora GOS-291', '900291291')")
  .run().lastInsertRowid;
const OTRO_CLI = db.prepare(
  "INSERT INTO clients (name, tax_id) VALUES ('Otra Importadora', '800800800')")
  .run().lastInsertRowid;

let nf = 0;
function factura({ totalPesos = 10000000, moneda = "COP", nitCliente = "900291291",
                   org = H.GLV, estado = "ACEPTADO", numerada = true } = {}) {
  nf += 1;
  return db.prepare(`INSERT INTO fe_documents
      (doc_type, prefix, consecutive, full_number, client_name, client_nit,
       issue_date, currency, subtotal, taxes, withholdings, total, status,
       organization_id)
    VALUES ('FACTURA_VENTA','FE',?,?,'Importadora GOS-291',?,
            '2026-11-10',?,?,0,0,?,?,?)`)
    .run(5000 + nf, numerada ? `FE-291-${nf}` : null, nitCliente, moneda,
         totalPesos, totalPesos, estado, org).lastInsertRowid;
}

const anticipo = (extra = {}, userId = JEFE.id) => ca.registrarAnticipo({
  client_id: CLI, amount: "5000000", currency: "COP",
  support_ref: "CONSIGNACION-291", ...extra }, userId);

describe("El anticipo del cliente", () => {

test("registrarlo exige soporte, y sin él no entra", () => {
  const sin = anticipo({ support_ref: "   " });
  assert.equal(sin.ok, false, JSON.stringify(sin));
  assert.equal(sin.error, "SOPORTE_REQUERIDO");

  const con = anticipo();
  assert.equal(con.ok, true, JSON.stringify(con));
  assert.match(con.advance_code, /^ANT-/, con.advance_code);
  // Cinco millones de pesos en unidades menores.
  assert.equal(con.amount_minor, 500000000, JSON.stringify(con));
});

test("abonarlo NO cambia el total de la factura", () => {
  const a = anticipo();
  const f = factura({ totalPesos: 10000000 });
  const antes = db.prepare("SELECT total FROM fe_documents WHERE id = ?").get(f).total;

  const r = ca.abonarAFactura({ advance_id: a.id, document_id: f }, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const despues = db.prepare("SELECT total FROM fe_documents WHERE id = ?").get(f).total;
  assert.equal(despues, antes,
    "la factura cambió de total: la respuesta C1 dice que la factura es TOTAL y " +
    "el anticipo se cruza como abono. " + JSON.stringify({ antes, despues }));

  const v = ca.porCobrarDeLaFactura(f, JEFE.id);
  assert.equal(v.total_minor, 1000000000, JSON.stringify(v));
  assert.equal(v.abonado_minor, 500000000, JSON.stringify(v));
  assert.equal(v.por_cobrar_minor, 500000000,
    "lo que falta por cobrar no bajó: " + JSON.stringify(v));
  assert.equal(v.cubierta, false);
});

test("el saldo se DERIVA: reversar el abono lo devuelve", () => {
  const a = anticipo();
  const f = factura({ totalPesos: 10000000 });
  const ab = ca.abonarAFactura({ advance_id: a.id, document_id: f }, JEFE.id);
  assert.equal(ab.ok, true, JSON.stringify(ab));
  assert.equal(ca.porCobrarDeLaFactura(f, JEFE.id).por_cobrar_minor, 500000000);

  // Revertir exige motivo escrito.
  const sinMotivo = ca.revertirAbono(ab.id, {}, JEFE.id);
  assert.equal(sinMotivo.ok, false, JSON.stringify(sinMotivo));
  assert.equal(sinMotivo.error, "MOTIVO_REQUERIDO");

  const rev = ca.revertirAbono(ab.id, { reason: "El cliente pidió aplicarlo a otra factura" },
    JEFE.id);
  assert.equal(rev.ok, true, JSON.stringify(rev));

  assert.equal(ca.porCobrarDeLaFactura(f, JEFE.id).por_cobrar_minor, 1000000000,
    "el saldo no volvió: está guardado en algún lado en vez de derivarse");
  assert.equal(rev.anticipo_status, "DISPONIBLE");

  // Y el abono NO se borró: queda con su motivo.
  const fila = db.prepare(
    "SELECT reversed_at, reverse_reason FROM client_advance_applications WHERE id = ?")
    .get(ab.id);
  assert.ok(fila.reversed_at, "el abono se borró en vez de marcarse");
  assert.match(fila.reverse_reason, /otra factura/);

  // Reversarlo dos veces devolvería el dinero dos veces.
  const otra = ca.revertirAbono(ab.id, { reason: "otra vez" }, JEFE.id);
  assert.equal(otra.error, "YA_REVERSADO", JSON.stringify(otra));
});

test("no se abona más de lo que queda del anticipo", () => {
  const a = anticipo({ amount: "1000000" });        // un millón
  const f = factura({ totalPesos: 10000000 });      // diez millones
  const r = ca.abonarAFactura(
    { advance_id: a.id, document_id: f, amount: "2000000" }, JEFE.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "EXCEDE_EL_ANTICIPO");
  assert.equal(r.disponible_minor, 100000000, JSON.stringify(r));
});

test("no se abona más de lo que falta por cobrar", () => {
  // Abonar de más dejaría la factura con saldo NEGATIVO, que no es un saldo:
  // es un anticipo nuevo que nadie registró.
  const a = anticipo({ amount: "9000000" });
  const f = factura({ totalPesos: 2000000 });
  const r = ca.abonarAFactura(
    { advance_id: a.id, document_id: f, amount: "5000000" }, JEFE.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "EXCEDE_LO_POR_COBRAR");

  // Y sin monto, abona lo que quepa: ni más ni menos.
  const auto = ca.abonarAFactura({ advance_id: a.id, document_id: f }, JEFE.id);
  assert.equal(auto.ok, true, JSON.stringify(auto));
  assert.equal(auto.amount_minor, 200000000, JSON.stringify(auto));
  assert.equal(ca.porCobrarDeLaFactura(f, JEFE.id).por_cobrar_minor, 0);
});

test("el anticipo de un cliente no abona la factura de otro", () => {
  const a = anticipo();
  const ajena = factura({ nitCliente: "800800800" });   // la del otro cliente
  const r = ca.abonarAFactura({ advance_id: a.id, document_id: ajena }, JEFE.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "CLIENTE_DISTINTO",
    "le abonó a un cliente lo que pagó otro: " + JSON.stringify(r));
});

test("no se cruza moneda distinta", () => {
  const a = anticipo();                                  // en pesos
  const enDolares = factura({ moneda: "USD", totalPesos: 5000 });
  const r = ca.abonarAFactura({ advance_id: a.id, document_id: enDolares }, JEFE.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "MONEDA_DISTINTA");
  assert.match(r.detail, /tasa/,
    "no dice que falta decidir la tasa, que es la pregunta abierta: " + r.detail);
});

test("una factura sin numerar o anulada no recibe abonos", () => {
  const a = anticipo();
  const borrador = factura({ numerada: false });
  assert.equal(ca.abonarAFactura({ advance_id: a.id, document_id: borrador }, JEFE.id).error,
    "FACTURA_SIN_NUMERAR");

  const anulada = factura({ estado: "ANULADO" });
  assert.equal(ca.abonarAFactura({ advance_id: a.id, document_id: anulada }, JEFE.id).error,
    "FACTURA_ANULADA");
});

test("el anticipo no cruza de empresa", () => {
  const a = anticipo();                                   // de GLV
  // La otra empresa no lo ve ni lo puede abonar.
  const suyos = ca.anticiposDelCliente(CLI, AJENO.id);
  assert.equal(suyos.ok, true, JSON.stringify(suyos));
  assert.ok(!suyos.anticipos.some(x => x.id === a.id),
    "la otra empresa ve el anticipo de GLV: es plata ajena. " + JSON.stringify(suyos));

  const f = factura({ org: OTRA });
  const r = ca.abonarAFactura({ advance_id: a.id, document_id: f }, AJENO.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "ANTICIPO_NO_ENCONTRADO");

  // La otra mitad: la dueña SÍ lo ve. Una consulta que no encontrara nada nunca
  // también pasaría lo de arriba.
  const mios = ca.anticiposDelCliente(CLI, JEFE.id);
  assert.ok(mios.anticipos.some(x => x.id === a.id), JSON.stringify(mios));
});

test("el total sin aplicar va POR MONEDA, nunca sumado", () => {
  // Sumar pesos con dólares da una cifra que no es de ninguna moneda, que es el
  // defecto de GOS-285.
  const cop = anticipo({ amount: "1000000", currency: "COP" });
  const usd = anticipo({ amount: "1000", currency: "USD" });
  assert.equal(cop.ok, true); assert.equal(usd.ok, true);

  const r = ca.anticiposDelCliente(CLI, JEFE.id);
  const monedas = Object.keys(r.sin_aplicar_por_moneda);
  assert.ok(monedas.includes("COP") && monedas.includes("USD"),
    "no separa por moneda: " + JSON.stringify(r.sin_aplicar_por_moneda));
  assert.ok(!("total" in r), "devolvió un total único sumando monedas distintas");
});

test("un anticipo con fecha futura no entra", () => {
  const fecha = require("../utils/fechaLocal");
  const [y, m, d] = fecha.hoy().split("-").map(Number);
  const manana = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const r = anticipo({ received_at: manana });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "FECHA_FUTURA",
    "un anticipo con fecha futura es dinero que todavía no entró: " + JSON.stringify(r));
});

});
