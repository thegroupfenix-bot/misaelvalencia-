"use strict";
// GOS-268 · La caja menor al libro
//
// DOS COSAS QUE DECIDEN EL DISEÑO, Y SON LAS QUE ESTA PRUEBA DEFIENDE
//
// 1. EL IMPORTE ESTÁ EN COMA FLOTANTE. `cj_documents.amount` es REAL, y todo
//    el dinero de GOS va en unidades menores enteras justamente porque un
//    centavo en coma flotante se pierde al sumar mil filas. La conversión se
//    hace una vez, con el motor de dinero y el exponente de la moneda, y no
//    multiplicando por 100 a mano.
//
//    Y se pasa un NÚMERO, no una cadena: `fromDecimal("0.005", "COP")` lee el
//    punto como separador de miles y devuelve 5 —correcto para un campo que
//    teclea una persona, desastroso para un valor que ya es numérico—.
//
// 2. LA CAJA CAMBIA DE LADO SEGÚN LA DIRECCIÓN. En un gasto se ACREDITA; en
//    una reposición del fondo se DEBITA. El papel `CAJA` de la tabla de reglas
//    lleva un solo lado, así que una sola regla no puede decir las dos cosas y
//    la segunda saldría invertida. Por eso hay dos tipos de documento.
//
// Y los BORRADORES no van al libro: lo que compromete el gasto es la
// autorización. Es el mismo asunto que P38, un documento más abajo.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-caja-libro";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const jefe = H.seed("gos268_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);
for (const [code, name, parent] of [["110505", "Caja menor", "1"],
                                    ["111005", "Bancos", "1"],
                                    ["519530", "Gastos varios", "5"]]) {
  con.crearCuenta({ code, name, parent_code: parent, postable: true }, jefe.id);
}

let n = 0;
function doc({ amount = 150000, direction = "SALIDA", state = "AUTORIZADO",
               currency = "COP", fecha = "2026-06-10", org = H.GLV } = {}) {
  n += 1;
  return H.db.prepare(`INSERT INTO cj_documents
      (doc_number, doc_type, direction, organization_id, area, concept,
       counterparty_name, doc_date, currency, amount, state, created_by)
    VALUES (?, 'RECIBO_CAJA_MENOR', ?, ?, 'OPERACIONES', 'Papelería',
            'Proveedor menor', ?, ?, ?, ?, ?)`)
    .run(`CJ-${1000 + n}`, direction, org, fecha, currency, amount, state, jefe.id)
    .lastInsertRowid;
}

function reglas(origen, pares) {
  for (const [role, code, side, why] of pares) {
    const r = con.guardarRegla({ source_kind: origen, line_role: role,
      account_code: code, side, justification: why }, jefe.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

test("el importe decimal se convierte UNA VEZ a unidades menores enteras", () => {
  // 1234,56 son 123.456 centavos exactos. Multiplicar por 100 en coma
  // flotante da 123455.99999999999 en los casos que importan.
  assert.deepEqual(con.importesDeCajaMenor(
    { amount: 1234.56, currency: "COP", direction: "SALIDA" }),
    { GASTO: 123456, CAJA: 123456 });

  // Y un importe en cero no produce asiento: no hay nada que registrar.
  assert.deepEqual(con.importesDeCajaMenor(
    { amount: 0, currency: "COP", direction: "SALIDA" }), {});
});

test("la caja cambia de lado según la dirección", () => {
  assert.deepEqual(Object.keys(con.importesDeCajaMenor(
    { amount: 100, currency: "COP", direction: "SALIDA" })).sort(),
    ["CAJA", "GASTO"], "un gasto saca plata de la caja contra el gasto");
  assert.deepEqual(Object.keys(con.importesDeCajaMenor(
    { amount: 100, currency: "COP", direction: "ENTRADA" })).sort(),
    ["BANCO", "CAJA"], "una reposición mete plata a la caja desde el banco");

  assert.equal(con.origenDeCajaMenor({ direction: "SALIDA" }), "CAJA_MENOR_SALIDA");
  assert.equal(con.origenDeCajaMenor({ direction: "ENTRADA" }), "CAJA_MENOR_ENTRADA");
});

test("sin reglas, la lista dice qué falta antes de pulsar nada", () => {
  const id = doc();
  const d = con.cajaMenorSinAsentar(jefe.id).documentos.find(x => x.id === id);
  assert.ok(d, "un documento autorizado tiene que aparecer como pendiente");
  assert.equal(d.se_puede_asentar, false);
  assert.deepEqual(d.reglas_que_faltan.sort(), ["CAJA", "GASTO"]);
  assert.equal(d.source_kind, "CAJA_MENOR_SALIDA");

  assert.equal(con.asentarCajaMenor(id, {}, jefe.id).error, "FALTAN_REGLAS");
});

test("un gasto autorizado produce su asiento, con la caja al CRÉDITO", () => {
  reglas("CAJA_MENOR_SALIDA", [
    ["GASTO", "519530", "DEBITO",  "El gasto del área que presentó el recibo"],
    ["CAJA",  "110505", "CREDITO", "La plata que salió del fondo de caja menor"],
  ]);
  const id = doc({ amount: 87500.50, fecha: "2026-06-11" });

  const r = con.asentarCajaMenor(id, {}, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const v = con.comprobante(r.id, jefe.id);
  assert.equal(v.comprobante.source_kind, "CAJA_MENOR_SALIDA");
  assert.equal(v.comprobante.voucher_date, "2026-06-11",
    "la fecha del DOCUMENTO, no la de hoy");

  const porCuenta = Object.fromEntries(v.lineas.map(l =>
    [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  assert.deepEqual(porCuenta["519530"], { d: 8750050, c: 0 });
  assert.deepEqual(porCuenta["110505"], { d: 0, c: 8750050 },
    "en un gasto la caja se ACREDITA: sale plata");
});

test("una reposición del fondo pone la caja al DÉBITO", () => {
  reglas("CAJA_MENOR_ENTRADA", [
    ["CAJA",  "110505", "DEBITO",  "La plata que entró al fondo de caja menor"],
    ["BANCO", "111005", "CREDITO", "El banco de donde salió la reposición"],
  ]);
  const id = doc({ amount: 2000000, direction: "ENTRADA" });

  const r = con.asentarCajaMenor(id, {}, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const porCuenta = Object.fromEntries(con.comprobante(r.id, jefe.id).lineas
    .map(l => [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  assert.deepEqual(porCuenta["110505"], { d: 200000000, c: 0 },
    "ESTA es la mitad que un solo tipo de documento no podía expresar: con una " +
    "sola regla de CAJA, la reposición habría salido invertida");
  assert.deepEqual(porCuenta["111005"], { d: 0, c: 200000000 });
});

test("un borrador no va al libro, y lo dice con los estados válidos", () => {
  const id = doc({ state: "BORRADOR" });
  const r = con.asentarCajaMenor(id, {}, jefe.id);
  assert.equal(r.error, "ESTADO_NO_ASENTABLE");
  assert.deepEqual(r.valid, ["AUTORIZADO", "PAGADO"]);
  assert.equal(con.cajaMenorSinAsentar(jefe.id).documentos.some(d => d.id === id), false,
    "un borrador no compromete el gasto: no debe figurar como pendiente");
});

test("un anulado tampoco, porque nunca comprometió el gasto", () => {
  const id = doc({ state: "ANULADO" });
  assert.equal(con.asentarCajaMenor(id, {}, jefe.id).error, "ESTADO_NO_ASENTABLE");
});

test("la lista es DERIVADA: anular el asiento devuelve el documento", () => {
  const id = doc();
  const r = con.asentarCajaMenor(id, { post: false }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const enLista = () => con.cajaMenorSinAsentar(jefe.id)
    .documentos.some(d => d.id === id);
  assert.equal(enLista(), false);

  assert.equal(con.anularBorrador(r.id, { reason: "Cuenta equivocada" }, jefe.id).ok, true);
  assert.equal(enLista(), true,
    "con una tabla de pendientes habría quedado marcado como contabilizado " +
    "para siempre");
});

test("el mismo documento no se asienta dos veces", () => {
  const id = doc();
  assert.equal(con.asentarCajaMenor(id, {}, jefe.id).ok, true);
  assert.equal(con.asentarCajaMenor(id, {}, jefe.id).error, "DOCUMENTO_YA_CONTABILIZADO",
    "el gasto quedaría duplicado en el estado de resultados");
});

test("la caja menor de otra empresa no se ve ni se asienta", () => {
  const otra = H.makeOrg("GOS268-OTRA");
  const ajeno = H.seed("gos268_ajeno", "SUPER_ADMIN", { orgId: otra });
  const id = doc({ org: otra });

  assert.equal(con.cajaMenorSinAsentar(jefe.id).documentos.some(d => d.id === id), false);
  assert.equal(con.asentarCajaMenor(id, {}, jefe.id).error, "DOCUMENTO_NO_ENCONTRADO",
    "decir «no tiene permiso» ya revelaría que existe");

  const suyo = con.cajaMenorSinAsentar(ajeno.id).documentos.find(d => d.id === id);
  assert.ok(suyo, "la empresa dueña sí lo ve");
  assert.equal(suyo.se_puede_asentar, false,
    "y sin reglas propias no lo puede asentar: el plan de cuentas es por empresa");
});

test("la pantalla lee los nombres que el servicio devuelve", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "Contabilidad.jsx"), "utf8");

  const id = doc();
  const d = con.cajaMenorSinAsentar(jefe.id).documentos.find(x => x.id === id);
  assert.ok(d, "hace falta un pendiente para comparar");

  const i = pantalla.indexOf("function CajaSinAsentar()");
  const j = pantalla.indexOf("const PESTANAS = [");
  assert.ok(i >= 0 && j > i, "no se encontró el bloque de la pestaña");
  const leidos = [...new Set([...pantalla.slice(i, j)
    .matchAll(/\bc\.([a-z_][a-z0-9_]*)\b/g)].map(m => m[1]))];
  assert.ok(leidos.length >= 7,
    `la extracción encontró ${leidos.length} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esto no mide nada`);

  const faltantes = leidos.filter(x => !(x in d));
  assert.deepEqual(faltantes, [],
    `la pantalla lee campos que el servicio no devuelve: ${faltantes.join(", ")}. ` +
    `Saldrían como columnas vacías.`);
});
