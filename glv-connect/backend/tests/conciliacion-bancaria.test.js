"use strict";
// GOS-224 · P3 · Conciliación bancaria.
//
// QUÉ ES CONCILIAR: explicar la diferencia entre lo que dice el banco y lo que
// dice el libro. No es «hacer que cuadre». Lo que no se puede nombrar es lo que
// hay que investigar, y es ahí donde aparece la plata que salió sin asiento.
//
// LO QUE ESTA PRUEBA DEFIENDE, en orden de lo que cuesta:
//
//   1. EL SIGNO. Un «crédito» del banco es plata que ENTRA, y en el libro eso
//      es un DÉBITO a bancos. Invertirlo es el error clásico y es silencioso:
//      los dos lados tienen números y el total puede cuadrar por casualidad.
//   2. UN MOVIMIENTO, UN EMPAREJAMIENTO.
//   3. SOLO LO QUE ESTÁ EN EL LIBRO: un borrador no es un asiento.
//   4. NO SE CIERRA CON DIFERENCIA SIN EXPLICAR.
//   5. Y el caso que separa un sistema útil de uno molesto: cuando el saldo NO
//      coincide pero la diferencia está explicada —un cheque sin cobrar—, la
//      conciliación está completa y se cierra.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const con = require("../services/accounting");
const banco = require("../services/bankReconciliation");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'BKB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('BKB', 'Otra del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(org) {
  const n = `banco_${++seq}`;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(n, n, `${n}@t.glv`, org).lastInsertRowid;
}
const A = usuario(ORG_A);
const B = usuario(ORG_B);

let CUENTA, GL = "111005";

before(() => {
  con.sembrarClases(ORG_A, A);
  con.sembrarClases(ORG_B, B);
  for (const c of [
    { code: "11", name: "Disponible" },
    { code: "1110", name: "Bancos" },
    { code: GL, name: "Banco de Bogotá cuenta corriente" },
    { code: "41", name: "Operacionales" },
    { code: "4135", name: "Servicio de transporte" },
    { code: "53", name: "No operacionales" },
    { code: "5305", name: "Gastos financieros" },
  ]) {
    const r = con.crearCuenta(c, A);
    assert.ok(r.ok, JSON.stringify(r));
  }
  const b = banco.crearCuentaBancaria({
    code: "BBOG-01", name: "Corriente operativa", bank_name: "Banco de Bogotá",
    account_last4: "123456789", gl_account_code: GL,
  }, A);
  assert.ok(b.ok, JSON.stringify(b));
  CUENTA = b.id;
});

// El saldo del libro en la cuenta de bancos a una fecha, en unidades menores.
// Las pruebas de arriba dejan movimientos en diciembre que nadie concilió, así
// que el saldo inicial de cada extracto se toma de acá: un saldo inicial
// inventado haría que la conciliación avise del arrastre —correctamente— en vez
// de medir lo que la prueba quiere medir.
function saldoLibroAl(ymd) {
  return db.prepare(`SELECT
      COALESCE(SUM(l.debit_minor),0) - COALESCE(SUM(l.credit_minor),0) AS s
    FROM acc_voucher_lines l JOIN acc_vouchers v ON v.id = l.voucher_id
    WHERE v.organization_id = ? AND v.status = 'CONTABILIZADO'
      AND l.account_code = ? AND v.voucher_date <= ?`)
    .get(ORG_A, GL, ymd).s;
}

// Un asiento contabilizado que mueve la cuenta de bancos.
function asiento({ fecha, desc, lado, importe, contra = "4135" }) {
  const lines = lado === "ENTRADA"
    ? [{ account_code: GL, debit: importe }, { account_code: contra, credit: importe }]
    : [{ account_code: contra, debit: importe }, { account_code: GL, credit: importe }];
  const r = con.crearComprobante({ voucher_date: fecha, description: desc, lines, post: true }, A);
  assert.ok(r.ok, JSON.stringify(r));
  const l = db.prepare(`SELECT id FROM acc_voucher_lines
    WHERE voucher_id = ? AND account_code = ?`).get(r.id, GL);
  return { voucher: r, lineaBanco: l.id };
}

// ─── Lo básico del alta ─────────────────────────────────────────────────────

test("del número de cuenta solo se guardan los últimos cuatro dígitos", () => {
  const c = db.prepare("SELECT account_last4 FROM acc_bank_accounts WHERE id = ?").get(CUENTA);
  assert.equal(c.account_last4, "6789",
    "el número completo no hace falta para conciliar y sí sirve para " +
    "defraudar: guardarlo porque «podría servir» es cómo se filtra");
});

test("dos cuentas bancarias no pueden conciliar contra la misma cuenta contable", () => {
  const r = banco.crearCuentaBancaria({
    code: "BBOG-02", name: "Otra", bank_name: "Banco de Bogotá", gl_account_code: GL,
  }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CUENTA_CONTABLE_YA_USADA",
    "con dos cuentas bancarias sobre la misma cuenta del libro, el saldo no se " +
    "puede atribuir a ninguna de las dos");
});

test("una cuenta bancaria no apunta a un total de grupo", () => {
  const r = banco.crearCuentaBancaria({
    code: "BBOG-03", name: "Mala", bank_name: "X", gl_account_code: "1110",
  }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CUENTA_CONTABLE_NO_IMPUTABLE",
    "apuntar a un grupo compararía el extracto contra la suma de varias cuentas");
});

test("el extracto exige su saldo inicial y final, no los calcula", () => {
  const r = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-11-01", period_to: "2026-11-30",
    lines: [],
  }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "SALDOS_REQUERIDOS",
    "calcular el saldo del extracto haría que la conciliación siempre cuadre, " +
    "que es justo lo contrario de conciliar");
});

test("una línea de extracto sin ENTRADA o SALIDA se rechaza", () => {
  const r = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-10-01", period_to: "2026-10-31",
    opening: "0", closing: "100000",
    lines: [{ value_date: "2026-10-05", description: "Algo", amount: "100000" }],
  }, A);
  assert.equal(r.ok, false);
  assert.ok(r.problemas.some(p => p.error === "DIRECCION_REQUERIDA"),
    "un importe con signo deja pasar el error de invertirlo, y ese error es " +
    "silencioso");
});

test("el mismo extracto no se carga dos veces", () => {
  const uno = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-09-01", period_to: "2026-09-30",
    opening: "0", closing: "0", lines: [],
  }, A);
  assert.ok(uno.ok);
  const dos = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-09-01", period_to: "2026-09-30",
    opening: "0", closing: "0", lines: [],
  }, A);
  assert.equal(dos.ok, false);
  assert.equal(dos.error, "EXTRACTO_DUPLICADO",
    "cargarlo dos veces duplicaría cada movimiento");
});

// ─── Regla 1 · EL SIGNO ─────────────────────────────────────────────────────

test("una ENTRADA del banco no se casa con un asiento que saca plata", () => {
  const { lineaBanco } = asiento({ fecha: "2026-12-02", desc: "Pago a proveedor",
    lado: "SALIDA", importe: "500000" });

  const e = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-12-01", period_to: "2026-12-05",
    opening: "0", closing: "50000000",
    lines: [{ value_date: "2026-12-02", description: "Consignación cliente",
              direction: "ENTRADA", amount: "500000" }],
  }, A);
  assert.ok(e.ok, JSON.stringify(e));
  const bl = db.prepare("SELECT id FROM acc_bank_lines WHERE statement_id = ?").get(e.id).id;

  const r = banco.emparejar({ bank_line_id: bl, voucher_line_id: lineaBanco }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "SENTIDO_INVERTIDO",
    "ESTE es el error clásico de la conciliación: los dos lados tienen el " +
    "mismo número y el sentido está al revés, así que el total puede cuadrar " +
    "por casualidad y la plata no está donde el libro dice");
  assert.ok(r.detail.includes("DÉBITO"),
    "y el mensaje tiene que decir cuál es el sentido correcto, no solo que está mal");
});

test("y con el asiento del sentido correcto, se casa", () => {
  const { lineaBanco, voucher } = asiento({ fecha: "2026-12-03",
    desc: "Consignación de cliente", lado: "ENTRADA", importe: "500000" });
  const bl = db.prepare(`SELECT l.id FROM acc_bank_lines l
    JOIN acc_bank_statements s ON s.id = l.statement_id
    WHERE s.period_from = '2026-12-01' AND l.direction = 'ENTRADA'`).get().id;

  const r = banco.emparejar({ bank_line_id: bl, voucher_line_id: lineaBanco }, A);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.voucher_code, voucher.voucher_code);
});

// ─── Regla 2 · un movimiento, un emparejamiento ─────────────────────────────

test("el mismo asiento no se casa con dos líneas del extracto", () => {
  const { lineaBanco } = asiento({ fecha: "2026-12-10", desc: "Consignación",
    lado: "ENTRADA", importe: "300000" });

  const e = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-12-10", period_to: "2026-12-11",
    opening: "0", closing: "60000000",
    lines: [
      { value_date: "2026-12-10", description: "Consignación A", direction: "ENTRADA", amount: "300000" },
      { value_date: "2026-12-10", description: "Consignación B", direction: "ENTRADA", amount: "300000" },
    ],
  }, A);
  assert.ok(e.ok, JSON.stringify(e));
  const ls = db.prepare(`SELECT id FROM acc_bank_lines
    WHERE statement_id = ? ORDER BY line_no`).all(e.id);

  assert.ok(banco.emparejar({ bank_line_id: ls[0].id, voucher_line_id: lineaBanco }, A).ok);
  const r = banco.emparejar({ bank_line_id: ls[1].id, voucher_line_id: lineaBanco }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "ASIENTO_YA_EMPAREJADO",
    "dos emparejamientos contra el mismo asiento cuentan el mismo movimiento " +
    "dos veces, que es lo que una conciliación existe para impedir");
  assert.ok(/línea \d+/.test(r.detail),
    "y tiene que decir CON QUIÉN está casado, o nadie puede resolverlo");
});

test("deshacer un emparejamiento exige motivo, y el motivo se guarda", () => {
  const bl = db.prepare(`SELECT l.id FROM acc_bank_lines l
    WHERE l.matched_line_id IS NOT NULL LIMIT 1`).get().id;
  const sin = banco.desemparejar(bl, { reason: "no" }, A);
  assert.equal(sin.ok, false);
  assert.equal(sin.error, "MOTIVO_REQUERIDO",
    "alguien ya dio ese movimiento por explicado: deshacerlo sin decir por qué " +
    "borra esa decisión");

  assert.ok(banco.desemparejar(bl, { reason: "Estaba casado con el asiento equivocado" }, A).ok);
  const l = db.prepare("SELECT * FROM acc_bank_lines WHERE id = ?").get(bl);
  assert.equal(l.matched_line_id, null);
  assert.ok(l.unmatch_reason?.includes("equivocado"), "el motivo se guarda, no solo se exige");
});

// ─── Regla 3 · solo lo que está en el libro ─────────────────────────────────

test("un borrador no se casa con el banco", () => {
  const borrador = con.crearComprobante({
    voucher_date: "2026-12-12", description: "Sin contabilizar",
    lines: [{ account_code: GL, debit: "900000" }, { account_code: "4135", credit: "900000" }],
  }, A);
  assert.ok(borrador.ok);
  assert.equal(borrador.status, "BORRADOR");
  const lb = db.prepare(`SELECT id FROM acc_voucher_lines
    WHERE voucher_id = ? AND account_code = ?`).get(borrador.id, GL).id;

  const e = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2026-12-12", period_to: "2026-12-13",
    opening: "0", closing: "90000000",
    lines: [{ value_date: "2026-12-12", description: "Consignación", direction: "ENTRADA", amount: "900000" }],
  }, A);
  const bl = db.prepare("SELECT id FROM acc_bank_lines WHERE statement_id = ?").get(e.id).id;

  const r = banco.emparejar({ bank_line_id: bl, voucher_line_id: lb }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "ASIENTO_NO_CONTABILIZADO",
    "casar un borrador diría que el libro registra algo que el libro no registra");
});

test("los candidatos que se ofrecen son solo los contabilizados y sin casar", () => {
  const e = db.prepare(`SELECT id FROM acc_bank_statements
    WHERE period_from = '2026-12-12'`).get().id;
  const c = banco.candidatos(e, A);
  assert.ok(c.ok);
  assert.equal(c.gl_account_code, GL);
  // El borrador de arriba no puede estar entre los candidatos: ofrecerlo sería
  // enseñar un botón que el servidor va a rechazar.
  const codigos = c.candidatos.map(x => x.voucher_code);
  const borradores = db.prepare(`SELECT voucher_code FROM acc_vouchers
    WHERE organization_id = ? AND status = 'BORRADOR'`).all(ORG_A).map(x => x.voucher_code);
  for (const b of borradores) {
    assert.ok(!codigos.includes(b),
      `el borrador ${b} se ofreció como candidato: un botón que el servidor va a ` +
      `rechazar enseña que el sistema falla`);
  }
});

// ─── Regla 4 y 5 · el cierre ────────────────────────────────────────────────

test("no se cierra con diferencia sin explicar, y el aviso dice DÓNDE mirar", () => {
  const { lineaBanco } = asiento({ fecha: "2027-01-05", desc: "Consignación",
    lado: "ENTRADA", importe: "1000000" });

  // El extracto trae además un cobro de comisión que nadie registró: eso es
  // plata que salió y el libro no lo sabe.
  const e = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2027-01-01", period_to: "2027-01-31",
    // El saldo inicial es el del LIBRO al arrancar enero, porque los extractos
    // de diciembre de esta prueba no se conciliaron: si no, el arrastre sale
    // distinto de cero y la conciliación avisa de eso —con razón— en vez de
    // medir lo que esta prueba quiere medir.
    opening: String(saldoLibroAl("2026-12-31") / 100),
    closing: String((saldoLibroAl("2026-12-31") + 100000000 - 1000000) / 100),
    lines: [
      { value_date: "2027-01-05", description: "Consignación cliente", direction: "ENTRADA", amount: "1000000" },
      { value_date: "2027-01-31", description: "Comisión manejo", direction: "SALIDA", amount: "10000" },
    ],
  }, A);
  assert.ok(e.ok, JSON.stringify(e));
  const ls = db.prepare("SELECT * FROM acc_bank_lines WHERE statement_id = ? ORDER BY line_no").all(e.id);
  assert.ok(banco.emparejar({ bank_line_id: ls[0].id, voucher_line_id: lineaBanco }, A).ok);

  const r = banco.cerrar(e.id, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "QUEDA_SIN_EXPLICAR");
  assert.ok(r.detail.includes("1 movimiento(s) del banco SIN ASIENTO"),
    "el aviso nombra el MONTÓN, no solo la cifra: «faltan 10.000» obliga a " +
    "buscar, «hay un movimiento del banco sin asiento» dice dónde mirar. " +
    "Vino: " + r.detail);
  assert.ok(r.detail.includes("se registra"),
    "y tiene que decir QUÉ HACER: un movimiento del banco sin asiento no se " +
    "explica, se asienta. Vino: " + r.detail);

  // Registrada la comisión y emparejada, la conciliación cierra.
  const com = asiento({ fecha: "2027-01-31", desc: "Comisión de manejo",
    lado: "SALIDA", importe: "10000", contra: "5305" });
  assert.ok(banco.emparejar({ bank_line_id: ls[1].id, voucher_line_id: com.lineaBanco }, A).ok);

  const r2 = banco.cerrar(e.id, A);
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(r2.status, "CONCILIADO");
});

test("un extracto conciliado no admite cambios de emparejamiento", () => {
  const e = db.prepare(`SELECT id FROM acc_bank_statements
    WHERE status = 'CONCILIADO' LIMIT 1`).get().id;
  const bl = db.prepare(`SELECT id FROM acc_bank_lines
    WHERE statement_id = ? AND matched_line_id IS NOT NULL LIMIT 1`).get(e).id;
  const r = banco.desemparejar(bl, { reason: "porque quiero cambiarlo" }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "EXTRACTO_CONCILIADO",
    "cambiar un emparejamiento después de cerrar cambia una conciliación que " +
    "ya se dio por buena");
});

test("un cheque sin cobrar hace que los saldos no coincidan Y la conciliación es correcta", () => {
  // ESTE es el caso que separa un sistema útil de uno molesto. El libro
  // registra el pago el 27, el banco lo paga en febrero: los saldos NO
  // coinciden y la conciliación está completa, porque la diferencia tiene
  // nombre.
  const pago = asiento({ fecha: "2027-02-27", desc: "Cheque a proveedor",
    lado: "SALIDA", importe: "2000000" });

  const e = banco.crearExtracto({
    bank_account_id: CUENTA, period_from: "2027-02-01", period_to: "2027-02-28",
    // Enero quedó conciliado, así que el saldo inicial de febrero es el del
    // libro al 31 de enero. El cheque del 27 de febrero es lo único que
    // separará los dos saldos.
    opening: String(saldoLibroAl("2027-01-31") / 100),
    closing: String(saldoLibroAl("2027-01-31") / 100), lines: [],
  }, A);
  assert.ok(e.ok, JSON.stringify(e));

  const st = banco.estado(e.id, A);
  assert.ok(st.ok);
  assert.notEqual(st.saldo_libro, st.saldo_extracto,
    "los saldos NO coinciden, y así es como se ve un cheque que no se cobró");
  assert.equal(st.del_libro_sin_extracto.length, 1,
    "el cheque aparece en el montón de «del libro sin extracto», que es lo que " +
    "explica la diferencia");
  assert.equal(st.sin_explicar, 0,
    "y queda CERO sin explicar: la diferencia tiene nombre, así que la " +
    "conciliación está completa");

  const r = banco.cerrar(e.id, A);
  assert.ok(r.ok, "una conciliación con los saldos distintos pero la diferencia " +
    "explicada SÍ se cierra, o el sistema obligaría a inventar un asiento para " +
    "cuadrar: " + JSON.stringify(r));
  void pago;
});

// ─── Aislamiento ────────────────────────────────────────────────────────────

test("la empresa B no ve ni toca los extractos de A", () => {
  const unoDeA = db.prepare(`SELECT id FROM acc_bank_statements
    WHERE organization_id = ? LIMIT 1`).get(ORG_A).id;

  const lista = banco.extractos(B);
  assert.ok(lista.ok);
  assert.equal(lista.extractos.length, 0,
    "el extracto bancario de una empresa del grupo apareció en la lista de otra");

  const st = banco.estado(unoDeA, B);
  assert.equal(st.ok, false);
  assert.equal(st.error, "NO_ENCONTRADO", "B abrió la conciliación de A por su número");

  const cuentas = banco.cuentasBancarias(B);
  assert.equal(cuentas.cuentas.length, 0, "ni sus cuentas bancarias");

  const bl = db.prepare(`SELECT l.id FROM acc_bank_lines l
    JOIN acc_bank_statements s ON s.id = l.statement_id
    WHERE s.organization_id = ? LIMIT 1`).get(ORG_A).id;
  const r = banco.emparejar({ bank_line_id: bl, voucher_line_id: 1 }, B);
  assert.equal(r.ok, false);
  assert.equal(r.error, "LINEA_NO_ENCONTRADA",
    "B emparejó una línea del extracto de A");
});
