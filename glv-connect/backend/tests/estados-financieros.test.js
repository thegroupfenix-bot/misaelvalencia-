"use strict";
// GOS-225 · P3 · Estados financieros.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
//   1. LA ECUACIÓN CONTABLE se comprueba, no se asume: activo igual a pasivo
//      más patrimonio más resultado acumulado. Un balance que no balancea es
//      un defecto del sistema, y el estado lo tiene que decir en voz alta en
//      vez de presentarlo como si cuadrara.
//
//   2. EL BALANCE ES A UNA FECHA Y EL DE RESULTADOS ES DE UN RANGO. No son dos
//      vistas del mismo cálculo: «cuánto tengo» arrastra todo lo anterior y
//      «cuánto gané» no. Pedirle un rango al balance daría un activo que solo
//      incluye lo que se movió en ese rango, que no es el activo de nadie.
//
//   3. LAS CUENTAS DE ORDEN NO ENTRAN. Las clases 8 y 9 registran lo que hay
//      que recordar —una garantía otorgada—, no lo que es de la empresa.
//      Meterlas infla el activo y rompe la ecuación.
//
//   4. LOS BORRADORES SE CUENTAN Y SE AVISAN. No entran en las cifras, y quien
//      lea el estado tiene que saber que hay trabajo sin contabilizar: sin
//      eso, un estado financiero se lee como completo.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const db = require("../db/database");
const con = require("../services/accounting");
const ef = require("../services/financialStatements");

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'EFB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('EFB', 'Otra del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

let seq = 0;
function usuario(org) {
  const n = `ef_${++seq}`;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(n, n, `${n}@t.glv`, org).lastInsertRowid;
}
const A = usuario(ORG_A);
const B = usuario(ORG_B);

function asiento(fecha, desc, lineas, post = true) {
  const r = con.crearComprobante({ voucher_date: fecha, description: desc,
    lines: lineas, post }, A);
  assert.ok(r.ok, JSON.stringify(r));
  return r;
}

before(() => {
  con.sembrarClases(ORG_A, A);
  con.sembrarClases(ORG_B, B);
  for (const c of [
    { code: "11", name: "Disponible" }, { code: "1105", name: "Caja" },
    { code: "13", name: "Deudores" }, { code: "1305", name: "Clientes" },
    { code: "22", name: "Proveedores" }, { code: "2205", name: "Nacionales" },
    { code: "31", name: "Capital social" }, { code: "3105", name: "Capital suscrito" },
    { code: "41", name: "Operacionales" }, { code: "4135", name: "Servicio de transporte" },
    { code: "51", name: "Administración" }, { code: "5105", name: "Gastos de personal" },
    { code: "61", name: "Costo de ventas" }, { code: "6135", name: "Costo del servicio" },
    { code: "81", name: "Derechos contingentes" }, { code: "8105", name: "Bienes en comodato" },
    { code: "91", name: "Responsabilidades contingentes" },
    { code: "9105", name: "Garantías otorgadas" },
  ]) {
    const r = con.crearCuenta(c, A);
    assert.ok(r.ok, `${c.code}: ${JSON.stringify(r)}`);
  }

  // El aporte de capital: caja contra patrimonio.
  asiento("2027-03-01", "Aporte de capital",
    [{ account_code: "1105", debit: "50000000" }, { account_code: "3105", credit: "50000000" }]);
  // Una venta a crédito.
  asiento("2027-03-10", "Flete a crédito",
    [{ account_code: "1305", debit: "20000000" }, { account_code: "4135", credit: "20000000" }]);
  // Su costo, contra proveedores.
  asiento("2027-03-11", "Costo del flete",
    [{ account_code: "6135", debit: "12000000" }, { account_code: "2205", credit: "12000000" }]);
  // Un gasto de personal pagado de caja.
  asiento("2027-03-20", "Nómina de marzo",
    [{ account_code: "5105", debit: "3000000" }, { account_code: "1105", credit: "3000000" }]);
});

// ─── Regla 1 · la ecuación ──────────────────────────────────────────────────

test("el balance cuadra, y la ecuación se comprueba con cifras", () => {
  const b = ef.balance(A, { hasta: "2027-03-31" });
  assert.ok(b.ok, JSON.stringify(b));

  // Caja: 50.000.000 − 3.000.000 = 47.000.000. Clientes: 20.000.000.
  assert.equal(b.activo, 6700000000, "activo en unidades menores (67 millones)");
  assert.equal(b.pasivo, 1200000000, "proveedores, 12 millones");
  assert.equal(b.patrimonio, 5000000000, "capital suscrito, 50 millones");
  // Resultado: 20 de ingreso − 12 de costo − 3 de gasto = 5 millones.
  assert.equal(b.resultado_acumulado, 500000000);
  assert.equal(b.patrimonio_total, 5500000000,
    "el patrimonio que se presenta incluye el resultado acumulado, o el " +
    "balance no balancearía a la vista de quien lo lee");

  assert.equal(b.cuadra, true, b.aviso || "");
  assert.equal(b.descuadre, 0);
  assert.equal(b.aviso, null);
});

test("si la ecuación no cerrara, el estado lo diría en voz alta", () => {
  // Se mete a mano una línea de un comprobante CONTABILIZADO que rompe la
  // partida doble: es lo que pasaría si un defecto del sistema dejara entrar
  // un asiento descuadrado. El estado no puede presentarlo como si cuadrara.
  const v = asiento("2027-03-25", "Para romper la ecuación",
    [{ account_code: "1105", debit: "100" }, { account_code: "4135", credit: "100" }]);
  db.prepare(`UPDATE acc_voucher_lines SET credit_minor = 1
    WHERE voucher_id = ? AND account_code = '4135'`).run(v.id);

  const b = ef.balance(A, { hasta: "2027-03-31" });
  assert.equal(b.cuadra, false, "el balance no balancea y dijo que sí");
  assert.ok(b.aviso?.includes("NO BALANCEA"));
  assert.ok(b.aviso?.includes("defecto del sistema"),
    "y tiene que decir que es un defecto del sistema, no del contador: cada " +
    "asiento se validó al contabilizarse, así que corregirlo a mano taparía " +
    "el defecto");

  // Se deshace para no contaminar las pruebas siguientes.
  db.prepare("DELETE FROM acc_voucher_lines WHERE voucher_id = ?").run(v.id);
  db.prepare("DELETE FROM acc_vouchers WHERE id = ?").run(v.id);
  assert.equal(ef.balance(A, { hasta: "2027-03-31" }).cuadra, true);
});

// ─── Regla 2 · fecha contra rango ───────────────────────────────────────────

test("el balance exige UNA fecha y el de resultados DOS", () => {
  const b = ef.balance(A, {});
  assert.equal(b.ok, false);
  assert.equal(b.error, "FECHA_REQUERIDA");

  const r = ef.resultados(A, { hasta: "2027-03-31" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "RANGO_REQUERIDO",
    "«cuánto gané» no se puede preguntar sin decir desde cuándo");

  const r2 = ef.resultados(A, { desde: "2027-03-31", hasta: "2027-03-01" });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "RANGO_INVERTIDO");
});

test("el balance arrastra lo anterior y el de resultados no", () => {
  // Marzo entero: el resultado del período es 5 millones.
  const marzo = ef.resultados(A, { desde: "2027-03-01", hasta: "2027-03-31" });
  assert.ok(marzo.ok, JSON.stringify(marzo));
  assert.equal(marzo.ingresos, 2000000000);
  assert.equal(marzo.costo_de_ventas, 1200000000);
  assert.equal(marzo.gastos, 300000000);
  assert.equal(marzo.utilidad_bruta, 800000000,
    "la utilidad bruta es ingresos menos COSTO, no menos gastos: meter la " +
    "administración en el costo esconde el margen del negocio");
  assert.equal(marzo.resultado, 500000000);

  // Abril, donde no pasó nada: el resultado del período es cero…
  const abril = ef.resultados(A, { desde: "2027-04-01", hasta: "2027-04-30" });
  assert.equal(abril.resultado, 0);
  assert.equal(abril.sin_movimiento, true,
    "y lo dice, para que nadie lo lea como «perdimos cero» creyendo que hubo " +
    "operación");

  // …pero el balance al 30 de abril sigue mostrando todo lo de marzo.
  const bAbril = ef.balance(A, { hasta: "2027-04-30" });
  assert.equal(bAbril.activo, 6700000000,
    "el balance de abril perdió lo de marzo: un balance que solo incluye el " +
    "movimiento del período no es el activo de nadie");
  assert.equal(bAbril.resultado_acumulado, 500000000,
    "el resultado ACUMULADO sí arrastra marzo, aunque el del período de abril " +
    "sea cero: es el que entra en la ecuación contable");
});

// ─── Regla 3 · las cuentas de orden ─────────────────────────────────────────

test("una garantía otorgada no infla el activo ni rompe la ecuación", () => {
  // Una cuenta de orden se registra por partida doble entre las clases 8 y 9.
  asiento("2027-03-15", "Garantía bancaria otorgada a un cliente",
    [{ account_code: "8105", debit: "80000000" },
     { account_code: "9105", credit: "80000000" }]);

  const b = ef.balance(A, { hasta: "2027-03-31" });
  assert.equal(b.activo, 6700000000,
    "la garantía entró al activo: 80 millones que no son de la empresa");
  assert.equal(b.cuadra, true, b.aviso || "");
  assert.equal(b.cuentas_de_orden.length, 2,
    "y se listan APARTE: excluirlas sin decirlo haría pensar que se olvidaron");
  assert.ok(b.nota_cuentas_de_orden?.includes("garantía"),
    "con la nota que explica por qué no van en el balance");

  const r = ef.resultados(A, { desde: "2027-03-01", hasta: "2027-03-31" });
  assert.equal(r.resultado, 500000000,
    "y tampoco entraron al resultado: una garantía otorgada no es un ingreso");
});

// ─── Regla 4 · los borradores ───────────────────────────────────────────────

test("los borradores no entran en las cifras y se cuentan aparte", () => {
  const antes = ef.resultados(A, { desde: "2027-03-01", hasta: "2027-03-31" }).resultado;

  asiento("2027-03-28", "Factura sin contabilizar",
    [{ account_code: "1305", debit: "9000000" }, { account_code: "4135", credit: "9000000" }],
    false);

  const r = ef.resultados(A, { desde: "2027-03-01", hasta: "2027-03-31" });
  assert.equal(r.resultado, antes,
    "un borrador movió el resultado: un borrador no es un asiento");
  assert.equal(r.borradores_sin_contabilizar, 1,
    "pero tiene que CONTARSE: un estado financiero leído sin saber que hay " +
    "trabajo sin contabilizar se interpreta como completo");

  const b = ef.balance(A, { hasta: "2027-03-31" });
  assert.equal(b.borradores_sin_contabilizar, 1);
  assert.equal(b.cuadra, true, "y el balance sigue cuadrando sin él");
});

// ─── El agrupamiento ────────────────────────────────────────────────────────

test("las cifras se agrupan por clase y por grupo, no cuenta por cuenta", () => {
  const b = ef.balance(A, { hasta: "2027-03-31" });
  const activo = b.clases.find(c => c.code === "1");
  assert.ok(activo, "tiene que haber una clase 1");
  assert.equal(activo.nombre, "Activo");
  const grupos = activo.grupos.map(g => g.code).sort();
  assert.deepEqual(grupos, ["11", "13"],
    "el activo se presenta por grupos —disponible y deudores—: nadie lee " +
    "cuatrocientas subcuentas");
  const disponible = activo.grupos.find(g => g.code === "11");
  assert.equal(disponible.total, 4700000000, "caja: 50 millones menos 3 de nómina");
  assert.ok(disponible.cuentas.some(c => c.code === "1105"),
    "y el detalle de cada grupo queda disponible, o no se puede auditar la cifra");
});

// ─── Aislamiento ────────────────────────────────────────────────────────────

test("el estado de otra empresa está vacío, no mezclado", () => {
  const b = ef.balance(B, { hasta: "2027-03-31" });
  assert.ok(b.ok);
  assert.equal(b.activo, 0,
    "el activo de una empresa del grupo apareció en el balance de otra");
  assert.equal(b.clases.length, 0);
  assert.equal(b.cuadra, true, "y un libro vacío cuadra: cero igual a cero");

  const r = ef.resultados(B, { desde: "2027-03-01", hasta: "2027-03-31" });
  assert.equal(r.resultado, 0);
});

test("sin empresa resuelta no se entrega ningún estado", () => {
  // La empresa va en NULO DECLARADO, no omitida: la fila es la misma, pero una
  // lo dice y la otra parece un olvido.
  const huerfano = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('ef_sin_org','x','SUPER_ADMIN','Sin empresa','efso@t.glv',1,NULL)`)
    .run().lastInsertRowid;
  const b = ef.balance(huerfano, { hasta: "2027-03-31" });
  assert.equal(b.ok, false,
    "un balance sin empresa no es de nadie, y sumar las tres daría un estado " +
    "que no corresponde a ninguna");
});
