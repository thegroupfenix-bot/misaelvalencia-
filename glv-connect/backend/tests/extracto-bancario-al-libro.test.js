"use strict";
// GOS-270 · Las líneas del extracto que nadie registró
//
// POR QUÉ ESTE DOCUMENTO NO SE PARECE A LOS OTROS TRES
//
// Una línea del extracto **ya emparejada** con un asiento YA ESTÁ en el libro:
// eso es lo que hace la conciliación bancaria. Asentarla otra vez duplicaría el
// movimiento, que es exactamente el defecto que esta serie de ciclos viene
// cerrando. Así que solo entran las líneas SIN EMPAREJAR: comisiones, el
// 4x1000, intereses, una transferencia que no pasó por ningún documento.
//
// Y LA CUENTA DEL BANCO NO LA DECIDE UNA REGLA
//
// `acc_bank_accounts.gl_account_code` ya dice a qué cuenta contable
// corresponde cada cuenta bancaria. Un papel `BANCO` con una sola regla
// mandaría TODOS los bancos a la misma cuenta, y con tres empresas y varias
// cuentas eso es un saldo bancario que no se puede conciliar con nada.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que una línea conciliada se RECHACE, nombrando con qué está emparejada.
// 2. Que la cuenta del banco salga de la cuenta bancaria, no de una regla:
//    dos cuentas distintas producen asientos contra cuentas distintas.
// 3. Que el lado del banco lo decida la DIRECCIÓN —sale plata, se acredita—
//    y que una regla puesta del lado equivocado se diga como problema de
//    configuración, no del extracto.
// 4. Que sin papel el sistema se niegue: una línea del extracto no dice a qué
//    cuenta va, y adivinarla produce un balance que parece correcto.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-extracto-libro";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const jefe = H.seed("gos270_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);
for (const [code, name, parent, postable] of [
  ["111005", "Banco A cuenta corriente", "1", true],
  ["111010", "Banco B cuenta corriente", "1", true],
  ["530535", "Comisiones bancarias",     "5", true],
  ["530595", "Gravamen a los movimientos financieros", "5", true],
  ["421005", "Intereses recibidos",      "4", true],
  ["1105",   "Caja (agrupación)",         "1", false],
]) {
  con.crearCuenta({ code, name, parent_code: parent, postable }, jefe.id);
}

// `acc_bank_accounts` lleva UNIQUE(organization_id, gl_account_code): una
// cuenta contable pertenece a UNA sola cuenta bancaria. Eso refuerza el diseño
// —el lado del banco sale de la cuenta bancaria, uno a uno— y obliga a que la
// siembra reutilice la cuenta en vez de crear una por prueba, que es como la
// escribí primero y por lo que ocho pruebas fallaron al insertar.
const cuentasPorGl = new Map();
let nb = 0;
function cuentaBanco({ gl = "111005", org = H.GLV, nombre = "Banco A" } = {}) {
  const clave = `${org}:${gl}`;
  if (cuentasPorGl.has(clave)) return cuentasPorGl.get(clave);
  nb += 1;
  const id = H.db.prepare(`INSERT INTO acc_bank_accounts
      (organization_id, code, name, bank_name, account_last4, currency,
       gl_account_code, active)
    VALUES (?,?,?,?,?,'COP',?,1)`)
    .run(org, `BK-${100 + nb}`, nombre, nombre, String(1000 + nb), gl)
    .lastInsertRowid;
  cuentasPorGl.set(clave, id);
  return id;
}

// Y `acc_bank_statements` lleva UNIQUE(empresa, cuenta, desde, hasta): un
// extracto por cuenta y por período, que es la verdad del negocio —el banco
// emite uno— y obliga a reutilizarlo igual que la cuenta.
//
// Las restricciones de las TRES tablas se leyeron de una sola vez antes de
// corregir, que es lo que no hice en GOS-269 y me costó tres corridas de
// suite.
const extractosPorCuenta = new Map();
function extracto(bankAccountId, org = H.GLV) {
  if (extractosPorCuenta.has(bankAccountId)) return extractosPorCuenta.get(bankAccountId);
  const id = H.db.prepare(`INSERT INTO acc_bank_statements
      (organization_id, bank_account_id, period_from, period_to,
       opening_minor, closing_minor, currency, status)
    VALUES (?,?, '2026-08-01','2026-08-31', 0, 0, 'COP', 'ABIERTO')`)
    .run(org, bankAccountId).lastInsertRowid;
  extractosPorCuenta.set(bankAccountId, id);
  return id;
}

let nl = 0;
function linea(statementId, { direction = "SALIDA", monto = 4500000,
                              fecha = "2026-08-12", desc = "COMISION MANEJO",
                              matched = null } = {}) {
  nl += 1;
  return H.db.prepare(`INSERT INTO acc_bank_lines
      (statement_id, line_no, value_date, description, reference, direction,
       amount_minor, matched_line_id)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(statementId, nl, fecha, desc, `REF-${nl}`, direction, monto, matched)
    .lastInsertRowid;
}

function regla(origen, papel, cuenta, lado, motivo) {
  const r = con.guardarRegla({ source_kind: origen, line_role: papel,
    account_code: cuenta, side: lado, justification: motivo }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
}

test("una línea YA CONCILIADA se rechaza: ya está en el libro", () => {
  const b = cuentaBanco();
  const e = extracto(b);

  // `matched_line_id` tiene llave foránea a `acc_voucher_lines`, así que hace
  // falta un asiento DE VERDAD. Poner un id inventado hacía fallar la
  // inserción, no la medición — y un emparejamiento contra una línea que no
  // existe tampoco probaría nada.
  const v = con.crearComprobante({
    voucher_date: "2026-08-05", description: "Pago de comisión ya registrado",
    currency: "COP", source_kind: "MANUAL",
    lines: [{ account_code: "530535", debit_minor: 4500000 },
            { account_code: "111005", credit_minor: 4500000 }] }, jefe.id);
  assert.equal(v.ok, true, JSON.stringify(v));
  const lineaDelAsiento = H.db.prepare(
    "SELECT id FROM acc_voucher_lines WHERE voucher_id = ? ORDER BY line_no LIMIT 1")
    .get(v.id).id;

  const id = linea(e, { matched: lineaDelAsiento });

  const r = con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id);
  assert.equal(r.ok, false);
  assert.equal(r.error, "LINEA_YA_CONCILIADA");
  assert.equal(r.matched_line_id, lineaDelAsiento,
    "el rechazo tiene que decir CON QUÉ está emparejada, o nadie sabe qué revisar");
  assert.match(r.detail, /duplicar/i);

  assert.equal(con.lineasBancariasSinAsentar(jefe.id).lineas.some(l => l.id === id),
    false, "una línea conciliada no debe figurar como pendiente");
});

test("sin papel se niega: una línea del extracto no dice a qué cuenta va", () => {
  const id = linea(extracto(cuentaBanco()));
  const r = con.asentarLineaBancaria(id, {}, jefe.id);
  assert.equal(r.error, "PAPEL_REQUERIDO");
  assert.match(r.detail, /no lo adivina/i);
});

test("sin regla para ese papel, se niega nombrándolo", () => {
  const id = linea(extracto(cuentaBanco()));
  const r = con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id);
  assert.equal(r.error, "FALTAN_REGLAS");
  assert.deepEqual(r.faltan, ["GASTO"]);
  assert.equal(r.source_kind, "EXTRACTO_BANCARIO_SALIDA");
});

test("una SALIDA acredita el banco y debita la contrapartida", () => {
  regla("EXTRACTO_BANCARIO_SALIDA", "GASTO", "530535", "DEBITO",
        "Comisión que cobra el banco por el manejo de la cuenta");
  const b = cuentaBanco({ gl: "111005" });
  const id = linea(extracto(b), { monto: 4500000, fecha: "2026-08-12" });

  const r = con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const v = con.comprobante(r.id, jefe.id);
  assert.equal(v.comprobante.source_kind, "EXTRACTO_BANCARIO_SALIDA");
  assert.equal(v.comprobante.voucher_date, "2026-08-12",
    "la fecha de VALOR de la línea, que es cuando el banco movió la plata");

  const porCuenta = Object.fromEntries(v.lineas.map(l =>
    [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  assert.deepEqual(porCuenta["530535"], { d: 4500000, c: 0 });
  assert.deepEqual(porCuenta["111005"], { d: 0, c: 4500000 },
    "sale plata del banco, así que el banco se ACREDITA");
});

test("la cuenta del banco sale de la CUENTA BANCARIA, no de una regla", () => {
  // Esta es la mitad que un papel `BANCO` con una sola regla no puede: dos
  // cuentas bancarias contra dos cuentas contables distintas.
  const b2 = cuentaBanco({ gl: "111010", nombre: "Banco B" });
  const id = linea(extracto(b2), { monto: 1200000 });

  const r = con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const cuentas = con.comprobante(r.id, jefe.id).lineas.map(l => l.account_code).sort();
  assert.deepEqual(cuentas, ["111010", "530535"],
    "con una sola regla de BANCO, esta línea habría ido a 111005 y el saldo " +
    "del Banco B no se podría conciliar con nada");
});

test("una ENTRADA debita el banco y acredita la contrapartida", () => {
  regla("EXTRACTO_BANCARIO_ENTRADA", "INGRESO", "421005", "CREDITO",
        "Intereses que el banco abona a la cuenta de la empresa");
  const b = cuentaBanco({ gl: "111005" });
  const id = linea(extracto(b), { direction: "ENTRADA", monto: 300000,
                                  desc: "ABONO INTERESES" });

  const r = con.asentarLineaBancaria(id, { lineRole: "INGRESO" }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const porCuenta = Object.fromEntries(con.comprobante(r.id, jefe.id).lineas
    .map(l => [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  assert.deepEqual(porCuenta["111005"], { d: 300000, c: 0 },
    "entra plata al banco, así que el banco se DEBITA");
  assert.deepEqual(porCuenta["421005"], { d: 0, c: 300000 });
});

test("una regla del lado equivocado se dice como problema de CONFIGURACIÓN", () => {
  // El 4x1000 es una SALIDA, así que su contrapartida va al débito. Puesta al
  // crédito, el asiento no cuadra — y el extracto está bien.
  regla("EXTRACTO_BANCARIO_SALIDA", "IMPUESTOS", "530595", "CREDITO",
        "Lado puesto al revés a propósito, para medir el aviso");
  const id = linea(extracto(cuentaBanco()), { desc: "GMF 4X1000", monto: 18000 });

  const r = con.asentarLineaBancaria(id, { lineRole: "IMPUESTOS" }, jefe.id);
  assert.equal(r.ok, false);
  assert.equal(r.error, "LA_REGLA_ESTA_DEL_LADO_EQUIVOCADO");
  assert.equal(r.regla_side, "CREDITO");
  assert.match(r.detail, /revise el lado/i,
    "manda a revisar la regla, no el extracto");

  // Corregido el lado, la misma línea entra.
  regla("EXTRACTO_BANCARIO_SALIDA", "IMPUESTOS", "530595", "DEBITO",
        "El gravamen a los movimientos financieros es un gasto del período");
  assert.equal(con.asentarLineaBancaria(id, { lineRole: "IMPUESTOS" }, jefe.id).ok, true);
});

test("una cuenta bancaria apuntada a una cuenta de AGRUPACIÓN se rechaza", () => {
  const b = cuentaBanco({ gl: "1105" });   // 1105 no es imputable
  const id = linea(extracto(b));
  const r = con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id);
  assert.equal(r.error, "CUENTA_DEL_BANCO_NO_IMPUTABLE",
    "una cuenta de agrupación no recibe movimientos, y el error tiene que " +
    "salir acá y no al presentar el libro mayor");
});

test("la lista es DERIVADA: anular el asiento devuelve la línea", () => {
  const id = linea(extracto(cuentaBanco()), { monto: 7000 });
  const r = con.asentarLineaBancaria(id, { lineRole: "GASTO", post: false }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const enLista = () => con.lineasBancariasSinAsentar(jefe.id).lineas.some(l => l.id === id);
  assert.equal(enLista(), false);
  assert.equal(con.anularBorrador(r.id, { reason: "Papel equivocado" }, jefe.id).ok, true);
  assert.equal(enLista(), true);
});

test("la misma línea no se asienta dos veces", () => {
  const id = linea(extracto(cuentaBanco()), { monto: 9000 });
  assert.equal(con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id).ok, true);
  assert.equal(con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id).error,
    "DOCUMENTO_YA_CONTABILIZADO");
});

test("el extracto de otra empresa no se ve ni se asienta", () => {
  const otra = H.makeOrg("GOS270-OTRA");
  const ajeno = H.seed("gos270_ajeno", "SUPER_ADMIN", { orgId: otra });
  const b = cuentaBanco({ org: otra, gl: "111005" });
  const id = linea(extracto(b, otra));

  assert.equal(con.lineasBancariasSinAsentar(jefe.id).lineas.some(l => l.id === id), false);
  assert.equal(con.asentarLineaBancaria(id, { lineRole: "GASTO" }, jefe.id).error,
    "LINEA_NO_ENCONTRADA", "decir «no tiene permiso» ya revelaría que existe");

  const suya = con.lineasBancariasSinAsentar(ajeno.id).lineas.find(l => l.id === id);
  assert.ok(suya, "la empresa dueña sí la ve");
  assert.equal(suya.se_puede_asentar, false,
    "y sin reglas propias no tiene ningún papel que ofrecer");
});

test("la lista ofrece los papeles que YA tienen regla, para no ofrecer lo que será rechazado", () => {
  const id = linea(extracto(cuentaBanco()), { monto: 11000 });
  const l = con.lineasBancariasSinAsentar(jefe.id).lineas.find(x => x.id === id);
  assert.ok(l, "la línea sin emparejar tiene que aparecer");
  assert.equal(l.se_puede_asentar, true);
  const papeles = l.papeles_disponibles.map(p => p.line_role).sort();
  assert.deepEqual(papeles, ["GASTO", "IMPUESTOS"],
    "ofrecer un papel sin regla enseña que los botones mienten: " +
    JSON.stringify(l.papeles_disponibles));
});

test("la pantalla lee los nombres que el servicio devuelve", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "Contabilidad.jsx"), "utf8");

  const id = linea(extracto(cuentaBanco()), { monto: 13000 });
  const d = con.lineasBancariasSinAsentar(jefe.id).lineas.find(x => x.id === id);
  assert.ok(d, "hace falta una línea pendiente para comparar");

  const i = pantalla.indexOf("function LineasBancarias()");
  const j = pantalla.indexOf("const PESTANAS = [");
  assert.ok(i >= 0 && j > i, "no se encontró el bloque de la pestaña");
  const leidos = [...new Set([...pantalla.slice(i, j)
    .matchAll(/\bl\.([a-z_][a-z0-9_]*)\b/g)].map(m => m[1]))];
  assert.ok(leidos.length >= 8,
    `la extracción encontró ${leidos.length} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esto no mide nada`);

  const faltantes = leidos.filter(c => !(c in d));
  assert.deepEqual(faltantes, [],
    `la pantalla lee campos que el servicio no devuelve: ${faltantes.join(", ")}`);
});
