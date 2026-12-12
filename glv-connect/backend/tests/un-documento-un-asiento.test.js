"use strict";
// GOS-265 · Un documento se contabiliza una vez
//
// EL DEFECTO, MEDIDO
//
// `acc_vouchers` guardaba `source_kind` y `source_id` —de qué documento salió
// el asiento— y **nada** impedía que el mismo documento produjera dos
// asientos: ni un índice, ni una comprobación en el servicio. Dos clics en
// «contabilizar» sobre la misma factura la cuentan dos veces en el estado de
// resultados, y el balance que se firma declara una venta que no existió.
//
// Es la misma clase que el doble clic de la factura electrónica (defecto 48),
// un piso más abajo: allá se gastaban dos consecutivos de la DIAN, acá se
// duplica la utilidad.
//
// Y `source_kind` era TEXTO LIBRE, así que dos asientos de la misma factura
// escritos «FACTURA» y «FACTURA_VENTA» no se reconocen como el mismo
// documento: el control que acabo de poner no los vería.
//
// LAS DOS MITADES, Y LA SEGUNDA ES LA QUE CASI ROMPÍ
//
// Un índice único simple sobre (empresa, tipo, id) **rompería los reversos**:
// `reversar` copia a propósito el enlace al documento, así que el asiento de
// reverso choca con el que reversa. Un arreglo que impide corregir un asiento
// mal contabilizado es peor que el defecto. Por eso el índice excluye los
// reversos y los anulados, y esta prueba mide las dos cosas:
//
//   · contabilizar dos veces el mismo documento se RECHAZA,
//   · y reversar, y volver a contabilizar tras anular, SIGUEN FUNCIONANDO.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-un-asiento";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const jefe = H.seed("gos265_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);

// Dos cuentas imputables mínimas para poder cuadrar un asiento.
function cuentas() {
  for (const [code, name, clase] of [["130505", "Clientes nacionales", "1"],
                                     ["413505", "Ventas de servicios", "4"]]) {
    const r = con.crearCuenta({ code, name, parent_code: clase,
                                postable: true }, jefe.id);
    // Ya existir no es un fallo de la prueba: el catálogo es por empresa y
    // otra prueba del mismo proceso pudo crearla.
    if (!r.ok && r.error !== "CUENTA_DUPLICADA" && r.error !== "CODIGO_DUPLICADO") {
      assert.fail(`no se pudo crear ${code}: ${JSON.stringify(r)}`);
    }
  }
}
cuentas();

const LINEAS = [
  { account_code: "130505", debit_minor: 1000000 },
  { account_code: "413505", credit_minor: 1000000 },
];

function asiento(extra = {}) {
  return con.crearComprobante({
    voucher_date: "2026-03-10", description: "Venta de servicio de fletamento",
    currency: "COP", lines: LINEAS, ...extra }, jefe.id);
}

test("el mismo documento no produce dos asientos", () => {
  const primero = asiento({ source_kind: "FACTURA_ELECTRONICA", source_id: 90265, post: true });
  assert.equal(primero.ok, true, JSON.stringify(primero));

  const segundo = asiento({ source_kind: "FACTURA_ELECTRONICA", source_id: 90265, post: true });
  assert.equal(segundo.ok, false,
    "la misma factura se contabilizó dos veces: la venta queda duplicada en el " +
    "estado de resultados y el balance declara algo que no pasó");
  assert.equal(segundo.error, "DOCUMENTO_YA_CONTABILIZADO");
  assert.equal(segundo.voucher_id, primero.id,
    "el rechazo tiene que decir CUÁL asiento ya existe, o nadie sabe qué mirar");
  assert.match(segundo.detail, /anúlelo o revérselo/i,
    "y qué hacer: un rechazo sin salida deja a la persona sin camino");
});

test("otro documento del mismo tipo SÍ entra", () => {
  // La mitad que impide que el arreglo sea «nada se contabiliza»: dos facturas
  // distintas son dos asientos, por idénticas que sean sus cifras.
  const otro = asiento({ source_kind: "FACTURA_ELECTRONICA", source_id: 90266, post: true });
  assert.equal(otro.ok, true, JSON.stringify(otro));
});

test("el mismo número en OTRO tipo de documento no choca", () => {
  const nota = asiento({ source_kind: "NOTA_CREDITO", source_id: 90265, post: true });
  assert.equal(nota.ok, true,
    "la nota crédito 90265 no es la factura 90265: el par (tipo, número) es " +
    "lo que identifica un documento, no el número solo");
});

test("los asientos tecleados a mano no se estorban entre sí", () => {
  // Sin documento de origen no hay nada que duplicar, y un índice que los
  // enfrentara dejaría escribir UN SOLO asiento manual por empresa.
  for (let i = 0; i < 3; i++) {
    const r = asiento({ source_kind: "MANUAL", post: true });
    assert.equal(r.ok, true, `el asiento manual ${i} se rechazó: ${JSON.stringify(r)}`);
  }
  const sinNada = asiento({ post: true });
  assert.equal(sinNada.ok, true, JSON.stringify(sinNada));
});

test("REVERSAR sigue funcionando — el arreglo no puede impedir corregir", () => {
  const v = asiento({ source_kind: "DOCUMENTO_SOPORTE", source_id: 777, post: true });
  assert.equal(v.ok, true, JSON.stringify(v));

  const rev = con.reversar(v.id, { reason: "Se cargó a la cuenta equivocada",
                                   voucher_date: "2026-03-11" }, jefe.id);
  assert.equal(rev.ok, true,
    `el reverso se rechazó: ${JSON.stringify(rev)} — el reverso COPIA el enlace ` +
    `al documento, así que un índice único ingenuo lo haría chocar con el ` +
    `asiento que reversa, y entonces un asiento mal contabilizado no se puede ` +
    `corregir nunca`);
});

test("anulado el asiento equivocado, el documento se puede volver a contabilizar", () => {
  const v = asiento({ source_kind: "CAJA_MENOR_SALIDA", source_id: 555 });
  assert.equal(v.ok, true, JSON.stringify(v));

  const bloqueado = asiento({ source_kind: "CAJA_MENOR_SALIDA", source_id: 555 });
  assert.equal(bloqueado.error, "DOCUMENTO_YA_CONTABILIZADO",
    "incluso en BORRADOR: dos borradores del mismo documento acaban " +
    "contabilizados los dos");

  const anul = con.anularBorrador(v.id, { reason: "Cuenta equivocada" }, jefe.id);
  assert.equal(anul.ok, true, JSON.stringify(anul));

  const otraVez = asiento({ source_kind: "CAJA_MENOR_SALIDA", source_id: 555, post: true });
  assert.equal(otraVez.ok, true,
    `tras anular, el documento tiene que poder contabilizarse de nuevo: ` +
    `${JSON.stringify(otraVez)}`);
});

test("el tipo de origen sale de la lista, no es texto libre", () => {
  const r = asiento({ source_kind: "FACTURA", source_id: 1, post: true });
  assert.equal(r.ok, false);
  assert.equal(r.error, "ORIGEN_INVALIDO");
  assert.ok(r.valid.includes("FACTURA_ELECTRONICA"),
    "el rechazo tiene que nombrar los válidos, o nadie sabe qué mandar");
  assert.deepEqual(r.valid, con.ORIGENES_DE_ASIENTO,
    "los válidos que devuelve el rechazo son LOS MISMOS que sirve el catálogo: " +
    "dos listas que dicen lo mismo se desincronizan");
});

test("medio enlace se rechaza en las dos direcciones", () => {
  const sinNumero = asiento({ source_kind: "NOMINA", post: true });
  assert.equal(sinNumero.error, "ORIGEN_SIN_DOCUMENTO",
    "«viene de una nómina» sin decir de cuál no se puede rastrear ni proteger");

  const sinTipo = asiento({ source_id: 42, post: true });
  assert.equal(sinTipo.error, "DOCUMENTO_SIN_ORIGEN");
});

test("una empresa no bloquea el documento de otra", () => {
  const otra = H.makeOrg("GOS265-OTRA");
  const ajeno = H.seed("gos265_ajeno", "SUPER_ADMIN", { orgId: otra });
  con.sembrarClases(otra, ajeno.id);
  for (const [code, name, clase] of [["130505", "Clientes", "1"],
                                     ["413505", "Ventas", "4"]]) {
    con.crearCuenta({ code, name, parent_code: clase, postable: true }, ajeno.id);
  }

  // El mismo tipo y el mismo número, en la otra empresa: son documentos
  // distintos y el índice lleva la empresa por eso.
  const r = con.crearComprobante({
    voucher_date: "2026-03-10", description: "Venta de la otra empresa",
    currency: "COP", lines: LINEAS,
    source_kind: "FACTURA_ELECTRONICA", source_id: 90265, post: true }, ajeno.id);
  assert.equal(r.ok, true,
    `el documento 90265 de la otra empresa se bloqueó por el de GLV: ${JSON.stringify(r)}`);
});
