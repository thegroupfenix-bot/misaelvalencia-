"use strict";
// GOS-223 · P3 · El libro propio: las cinco reglas que lo hacen firmable.
//
// El dueño contestó que no hay programa contable —trabajan en Excel— y que
// quiere programa propio para el grupo. Hasta hoy GOS decía por escrito que no
// llevaba libro: era verdad y era correcto mientras la contabilidad viviera
// afuera.
//
// Lo que esta prueba defiende no es «que guarde asientos». Es lo que distingue
// un libro de una lista de movimientos:
//
//   1. la partida doble se exige al CONTABILIZAR, no al teclear;
//   2. no se imputa a un total de grupo;
//   3. un período cerrado no recibe nada;
//   4. lo contabilizado no se edita: se reversa, y las dos puntas quedan;
//   5. cada empresa tiene su libro.
//
// Cada una de las cinco tiene su caso, y cada caso afirma también lo contrario
// —que lo permitido sigue permitido—, porque una regla que bloquea todo pasa
// cualquier prueba de bloqueo.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const con = require("../services/accounting");
const fecha = require("../utils/fechaLocal");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'CTB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CTB', 'GLV Food Services Brasil', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(org) {
  const n = `cont_${++seq}`;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(n, n, `${n}@t.glv`, org).lastInsertRowid;
}

const A = usuario(ORG_A);
const B = usuario(ORG_B);

// Un mes pasado, para poder cerrarlo: no se cierra un mes en curso.
const HOY = fecha.hoy();
const [HY, HM] = HOY.split("-").map(Number);
// Las claves son `year` y `month` porque es lo que el motor recibe. Mi primera
// versión usaba `y` y `m`, y el motor respondió PERIODO_INVALIDO: la prueba
// habría quedado verde si hubiera afirmado solo «no se cierra», sin mirar POR
// QUÉ. Afirmar el código del rechazo es lo que la salvó.
const MES_PASADO = HM === 1
  ? { year: HY - 1, month: 12 }
  : { year: HY, month: HM - 1 };
const DIA_PASADO = `${MES_PASADO.year}-${String(MES_PASADO.month).padStart(2, "0")}-15`;

before(() => {
  con.sembrarClases(ORG_A, A);
  con.sembrarClases(ORG_B, B);
  // Un catálogo mínimo de trabajo para la empresa A: caja y un ingreso.
  for (const c of [
    { code: "11", name: "Disponible" },
    { code: "1105", name: "Caja" },
    { code: "41", name: "Operacionales" },
    { code: "4135", name: "Servicio de transporte" },
  ]) {
    const r = con.crearCuenta(c, A);
    assert.ok(r.ok, JSON.stringify(r));
  }
});

// ─── Regla 0 · el catálogo ──────────────────────────────────────────────────

test("las nueve clases del PUC se siembran, y con su fuente citada", () => {
  const r = con.cuentas(A);
  assert.ok(r.ok);
  const clases = r.cuentas.filter(c => c.level === 1);
  assert.equal(clases.length, 9, "el PUC tiene nueve clases");
  assert.equal(clases.find(c => c.code === "2").nature, "CREDITO",
    "el pasivo es de naturaleza crédito, y de eso depende de qué lado se " +
    "presenta su saldo en el balance");
  assert.ok(clases.every(c => c.legal_basis && c.legal_basis.includes("2650")),
    "una cuenta sembrada por el sistema tiene que decir de dónde salió: un " +
    "catálogo sin fuente es un catálogo inventado");
});

test("crear una subcuenta quita la imputabilidad de su madre", () => {
  // Si la madre siguiera recibiendo imputación, el total del grupo quedaría
  // contado dos veces: sus hijas MÁS lo que le cargaron directo.
  const madre = db.prepare(
    "SELECT postable FROM acc_accounts WHERE organization_id = ? AND code = '11'")
    .get(ORG_A);
  assert.equal(madre.postable, 0,
    "'11' tiene una hija ('1105') y siguió siendo imputable");
  const hija = db.prepare(
    "SELECT postable FROM acc_accounts WHERE organization_id = ? AND code = '1105'")
    .get(ORG_A);
  assert.equal(hija.postable, 1, "la hoja sí recibe imputación");
});

test("una subcuenta sin cuenta madre se rechaza nombrando lo que falta", () => {
  const r = con.crearCuenta({ code: "9999", name: "Suelta" }, A);
  // '9' existe como clase, así que '9999' sí tiene madre: cuelga de la clase.
  assert.ok(r.ok, "cuelga de la clase 9, que existe");
  const r2 = con.crearCuenta({ code: "0105", name: "Imposible" }, A);
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "CLASE_DESCONOCIDA",
    "el primer dígito tiene que ser una clase del 1 al 9");
});

// ─── Regla 1 · partida doble ────────────────────────────────────────────────

test("un comprobante descuadrado NO se contabiliza, y dice la diferencia", () => {
  const r = con.crearComprobante({
    voucher_date: HOY, description: "Cobro de flete",
    lines: [
      { account_code: "1105", debit: "1000000" },
      { account_code: "4135", credit: "900000" },
    ],
    post: true,
  }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "NO_SE_PUEDE_CONTABILIZAR");
  const nc = r.problemas.find(p => p.error === "NO_CUADRA");
  assert.ok(nc, "tiene que decir que no cuadra");
  assert.ok(nc.detalle.includes("10000000"),
    "y tiene que decir CUÁNTO falta, en unidades menores: «no cuadra» sin la " +
    "diferencia obliga a buscarla a mano");
});

test("pero el mismo descuadre SÍ se guarda como borrador", () => {
  // La diferencia que importa: se está escribiendo. Prohibirlo obligaría a
  // teclear un asiento de veinte líneas de una sola vez o perderlo.
  const r = con.crearComprobante({
    voucher_date: HOY, description: "A medio teclear",
    lines: [
      { account_code: "1105", debit: "1000000" },
      { account_code: "4135", credit: "900000" },
    ],
  }, A);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.status, "BORRADOR");
  assert.equal(r.cuadra, false);
  assert.ok(r.avisos?.some(x => x.error === "NO_CUADRA"),
    "el borrador se guarda Y avisa: guardarlo callando sería peor que " +
    "bloquearlo, porque nadie sabría que falta cuadrarlo");

  // Y no entra al libro mientras sea borrador.
  const bal = con.balanceDePrueba(A);
  assert.ok(bal.ok);
  assert.equal(bal.filas.length, 0,
    "un borrador movió el balance: un balance con borradores no es un balance, " +
    "es una intención");
});

test("cuadrado y bien imputado, se contabiliza y aparece en el balance", () => {
  const r = con.crearComprobante({
    voucher_date: HOY, description: "Cobro de flete Barranquilla",
    lines: [
      { account_code: "1105", debit: "1000000" },
      { account_code: "4135", credit: "1000000" },
    ],
    post: true,
  }, A);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.status, "CONTABILIZADO");
  assert.ok(/^CD-/.test(r.voucher_code), "el comprobante lleva número de serie");

  const bal = con.balanceDePrueba(A);
  assert.equal(bal.cuadra, true, bal.aviso || "");
  const caja = bal.filas.find(f => f.code === "1105");
  assert.equal(caja.debe, 100000000, "un millón de pesos son cien millones de centavos");
  assert.equal(caja.saldo, 100000000, "el activo se presenta del lado del débito");
  const ingreso = bal.filas.find(f => f.code === "4135");
  assert.equal(ingreso.saldo, 100000000,
    "y el ingreso, que es de naturaleza crédito, también sale positivo: el " +
    "saldo se presenta del lado de la naturaleza de la cuenta");
});

test("débito y crédito en la misma línea no pasa ni como borrador", () => {
  const r = con.crearComprobante({
    voucher_date: HOY, description: "Las dos columnas",
    lines: [
      { account_code: "1105", debit: "500000", credit: "500000" },
      { account_code: "4135", credit: "500000", debit: "500000" },
    ],
  }, A);
  assert.equal(r.ok, false);
  assert.ok(r.problemas.some(p => p.error === "DEBITO_Y_CREDITO"),
    "así se cuadra un asiento que está mal: la suma coincide y no significa nada");
});

// ─── Regla 2 · no se imputa a un total de grupo ─────────────────────────────

test("imputar a un total de grupo se rechaza", () => {
  const r = con.crearComprobante({
    voucher_date: HOY, description: "Contra el grupo",
    lines: [
      { account_code: "11", debit: "100000" },
      { account_code: "4135", credit: "100000" },
    ],
    post: true,
  }, A);
  assert.equal(r.ok, false);
  assert.ok(r.problemas.some(p => p.error === "CUENTA_NO_IMPUTABLE" && p.linea === 1),
    "y tiene que decir QUÉ LÍNEA: en un asiento de veinte, «hay una mal » no " +
    "sirve de nada");
});

// ─── Regla 3 · el período cerrado ───────────────────────────────────────────

test("no se cierra un mes que todavía no terminó", () => {
  const r = con.cerrarPeriodo({ year: HY, month: HM }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "PERIODO_EN_CURSO",
    "cerrar el mes en curso dejaría asientos legítimos sin dónde entrar");
});

test("un mes con borradores adentro no se cierra, y dice cuántos", () => {
  const b = con.crearComprobante({
    voucher_date: DIA_PASADO, description: "Borrador del mes pasado",
    lines: [{ account_code: "1105", debit: "1" }, { account_code: "4135", credit: "1" }],
  }, A);
  assert.ok(b.ok);

  const r = con.cerrarPeriodo(MES_PASADO, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "BORRADORES_SIN_CONTABILIZAR");
  assert.ok(/\b1\b/.test(r.detail), "tiene que decir cuántos quedan");

  // Contabilizado el borrador, el mes se cierra.
  assert.ok(con.contabilizar(b.id, A).ok);
  const r2 = con.cerrarPeriodo(MES_PASADO, A);
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(r2.status, "CERRADO");
});

test("un período cerrado no recibe un asiento nuevo", () => {
  const r = con.crearComprobante({
    voucher_date: DIA_PASADO, description: "Tarde",
    lines: [{ account_code: "1105", debit: "5000" }, { account_code: "4135", credit: "5000" }],
    post: true,
  }, A);
  assert.equal(r.ok, false);
  assert.equal(r.error, "PERIODO_CERRADO",
    "un mes cerrado pudo haberse declarado ya: tocarlo cambia un impuesto " +
    "que se pagó");
});

test("reabrir exige motivo escrito, y queda con autor", () => {
  const sin = con.reabrirPeriodo({ ...MES_PASADO, reason: "x" }, A);
  assert.equal(sin.ok, false);
  assert.equal(sin.error, "MOTIVO_REQUERIDO");

  const con_ = con.reabrirPeriodo({ ...MES_PASADO,
    reason: "La DIAN pidió corregir la retención de ese mes" }, A);
  assert.ok(con_.ok, JSON.stringify(con_));
  const p = db.prepare(`SELECT * FROM acc_periods
    WHERE organization_id = ? AND year = ? AND month = ?`)
    .get(ORG_A, MES_PASADO.year, MES_PASADO.month);
  assert.equal(p.status, "ABIERTO");
  assert.ok(p.reopen_reason?.includes("DIAN"), "el motivo se guarda, no solo se exige");
  assert.ok(p.reopened_by, "y con autor: alguien tendrá que explicarlo");
});

// ─── GOS-255 · LA REVERSIÓN TAMPOCO ENTRA A UN MES CERRADO ──────────────────
//
// ESTA PRUEBA EXISTE PORQUE UN BARRIDO LA ENCONTRÓ FALTANDO, no porque el
// código estuviera mal.
//
// El método: sabotear cada guarda ya cerrada y mirar si la suite se pone roja.
// Lo que no se pone rojo está sostenido solo por el código. De las trece
// guardas que medí, doce estaban defendidas. Dos no: el visor de la bitácora
// (GOS-254) y ésta.
//
// Lo que la guarda impide: poner la REVERSIÓN de un comprobante en un mes
// cerrado. El cierre de período existe para que un mes ya declarado no se
// toque, y una reversión es una escritura: si entra en el mes cerrado, cambia
// cifras que se declararon y el libro deja de cuadrar con lo que se pagó.
//
// El asiento nuevo en mes cerrado SÍ tenía prueba —la de arriba—. La reversión
// no, y es el mismo período con otra puerta.

test("la reversión no se puede fechar en un mes CERRADO", () => {
  // Se cierra el mes pasado, se crea y contabiliza algo en el mes abierto, y se
  // intenta reversarlo CON FECHA del mes cerrado.
  const cerrado = con.cerrarPeriodo(MES_PASADO, A);
  // Puede venir ya cerrado por otra prueba del archivo: lo que importa es el
  // estado, no quién lo cerró.
  const p = db.prepare(`SELECT status FROM acc_periods
    WHERE organization_id = ? AND year = ? AND month = ?`)
    .get(ORG_A, MES_PASADO.year, MES_PASADO.month);
  assert.ok(cerrado.ok || p?.status === "CERRADO",
    `el mes pasado no quedó cerrado: ${JSON.stringify(cerrado)}`);

  const v = con.crearComprobante({
    voucher_date: HOY, description: "Asiento del mes abierto",
    lines: [{ account_code: "1105", debit: "90000" }, { account_code: "4135", credit: "90000" }],
    post: true,
  }, A);
  assert.ok(v.ok, JSON.stringify(v));

  const r = con.reversar(v.id,
    { reason: "Corrección que alguien quiere meter en el mes ya declarado",
      voucher_date: DIA_PASADO }, A);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "PERIODO_CERRADO");

  // Y el original NO quedó marcado como reversado: un rechazo que igual deja
  // la marca haría creer que la reversión existe y ya no se podría volver a
  // intentar en el mes correcto.
  const orig = con.comprobante(v.id, A);
  assert.equal(orig.comprobante.status, "CONTABILIZADO");
  assert.equal(orig.comprobante.reversed_by ?? null, null,
    "el rechazo marcó el original como reversado: la reversión no existe y el " +
    "comprobante ya no se puede corregir en el mes abierto");
});

// ─── Regla 4 · lo contabilizado se reversa ──────────────────────────────────

test("un comprobante contabilizado no se anula: se reversa, y las dos puntas quedan", () => {
  const v = con.crearComprobante({
    voucher_date: HOY, description: "Asiento con error",
    lines: [{ account_code: "1105", debit: "700000" }, { account_code: "4135", credit: "700000" }],
    post: true,
  }, A);
  assert.ok(v.ok);

  const anular = con.anularBorrador(v.id, { reason: "me equivoqué" }, A);
  assert.equal(anular.ok, false);
  assert.equal(anular.error, "ESTA_CONTABILIZADO");

  const sinMotivo = con.reversar(v.id, { reason: "no" }, A);
  assert.equal(sinMotivo.ok, false);
  assert.equal(sinMotivo.error, "MOTIVO_REQUERIDO");

  const rev = con.reversar(v.id,
    { reason: "La cuenta de ingreso estaba equivocada" }, A);
  assert.ok(rev.ok, JSON.stringify(rev));

  // El original SIGUE contabilizado: el libro conserva lo que decía.
  const orig = con.comprobante(v.id, A);
  assert.equal(orig.comprobante.status, "CONTABILIZADO",
    "el original se tocó: editar un asiento contabilizado borra el rastro de " +
    "lo que decía el libro cuando se declaró");
  assert.equal(orig.reversion.voucher_code, rev.voucher_code,
    "y el original tiene que apuntar a su reversión, o nadie las relaciona");

  // Las columnas invertidas, no los importes negados.
  const r = con.comprobante(rev.id, A);
  const l1 = r.lineas.find(l => l.account_code === "1105");
  assert.equal(l1.debit_minor, 0);
  assert.equal(l1.credit_minor, 70000000,
    "la reversión invierte las columnas; un débito negativo no existe en un libro");

  // Y el efecto neto en el balance es cero.
  const bal = con.balanceDePrueba(A, { from: HOY, to: HOY });
  assert.equal(bal.cuadra, true, bal.aviso || "");

  // Reversar dos veces duplicaría el movimiento al revés.
  const dos = con.reversar(v.id, { reason: "otra vez por si acaso" }, A);
  assert.equal(dos.ok, false);
  assert.equal(dos.error, "YA_REVERSADO");
});

// ─── Regla 5 · cada empresa, su libro ──────────────────────────────────────

test("el catálogo y el libro de una empresa no se ven desde la otra", () => {
  const deB = con.cuentas(B);
  assert.ok(deB.ok);
  assert.equal(deB.cuentas.some(c => c.code === "1105"), false,
    "la cuenta que creó la empresa A apareció en el catálogo de B: tres países " +
    "con tres marcos contables no comparten plan de cuentas");

  // B no puede imputar a una cuenta de A, aunque sepa el código.
  const r = con.crearComprobante({
    voucher_date: HOY, description: "Contra la cuenta de la otra",
    lines: [{ account_code: "1105", debit: "1000" }, { account_code: "4135", credit: "1000" }],
    post: true,
  }, B);
  assert.equal(r.ok, false);
  assert.ok(r.problemas.some(p => p.error === "CUENTA_INEXISTENTE"),
    "para B esa cuenta no existe, y es lo correcto");

  const balB = con.balanceDePrueba(B);
  assert.equal(balB.filas.length, 0, "y el libro de B está vacío, no mezclado");

  const unoDeA = db.prepare(`SELECT id FROM acc_vouchers
    WHERE organization_id = ? AND status = 'CONTABILIZADO' LIMIT 1`).get(ORG_A).id;
  const ajeno = con.comprobante(unoDeA, B);
  assert.equal(ajeno.ok, false);
  assert.equal(ajeno.error, "NO_ENCONTRADO",
    "B abrió un comprobante de A por su número");
});

test("la serie de comprobantes es por empresa", () => {
  const r = con.crearCuenta({ code: "1105", name: "Caixa" }, B);
  assert.ok(r.ok, "B crea su propia 1105, con otro nombre y en su catálogo");
  const r2 = con.crearCuenta({ code: "4135", name: "Receita de transporte" }, B);
  assert.ok(r2.ok);

  const v = con.crearComprobante({
    voucher_date: HOY, description: "Primeiro lançamento", currency: "BRL",
    lines: [{ account_code: "1105", debit: "1000" }, { account_code: "4135", credit: "1000" }],
    post: true,
  }, B);
  assert.ok(v.ok, JSON.stringify(v));
  const deA = db.prepare(`SELECT voucher_code FROM acc_vouchers
    WHERE organization_id = ? ORDER BY id LIMIT 1`).get(ORG_A).voucher_code;
  assert.notEqual(v.voucher_code, deA,
    "dos empresas no comparten numeración de comprobantes: el número de un " +
    "asiento es su identidad ante la autoridad");
});

// ─── Un usuario sin empresa no escribe en ningún libro ─────────────────────

test("sin empresa resuelta no se lee ni se escribe", () => {
  // La empresa va en NULO DECLARADO y no omitida: la fila es la misma, pero
  // una lo dice y la otra parece un olvido. Es la convención que pide la
  // detectora de arneses, y acá el usuario sin empresa ES el sujeto de la
  // prueba —se mide que el sistema falle cerrado ante un usuario mal
  // configurado—.
  const huerfano = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('cont_sin_org','x','SUPER_ADMIN','Sin empresa','so@t.glv',1,NULL)`)
    .run().lastInsertRowid;
  const r = con.crearComprobante({
    voucher_date: HOY, description: "De nadie",
    lines: [{ account_code: "1105", debit: "1" }, { account_code: "4135", credit: "1" }],
  }, huerfano);
  assert.equal(r.ok, false,
    "un asiento sin empresa no pertenece a ninguna contabilidad");
  const l = con.cuentas(huerfano);
  assert.equal(l.ok, false, "y tampoco se le entrega un catálogo");
});
