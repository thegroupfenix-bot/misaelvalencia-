"use strict";
// GOS-269 · La factura de proveedor al libro
//
// LO QUE DISTINGUE A ESTE DOCUMENTO DE LOS DOS ANTERIORES
//
// Ya guarda el dinero en unidades menores ENTERAS, así que no hay conversión
// que hacer —al contrario de la caja menor, que estaba en coma flotante—. Lo
// que hay que respetar es qué significa cada cifra:
//
//   total_minor = subtotal + impuestos − deducciones
//
// calculado por el propio servicio (es el defecto 33 de la auditoría: el total
// no se recibe del navegador). De ahí que el asiento cuadre por construcción:
//
//   débito  = subtotal + impuestos
//   crédito = deducciones + total = subtotal + impuestos
//
// Esta prueba AFIRMA esa identidad, para que si alguien cambia la fórmula del
// total el asiento no empiece a descuadrar en silencio.
//
// Y `deductions_minor` NO se mapea a retenciones. El documento guarda un solo
// número y no dice si es una retención que GLV practica —un pasivo con la
// DIAN— o un descuento del proveedor, que baja el costo. Van a cuentas
// distintas, así que el papel se llama `DEDUCCIONES` y la cuenta la decide la
// regla. Es la misma pregunta P37, del lado de las compras.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-proveedor-libro";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const jefe = H.seed("gos269_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);
for (const [code, name, parent] of [["220505", "Proveedores nacionales", "2"],
                                    ["240810", "IVA descontable", "2"],
                                    ["236540", "Retención por pagar", "2"],
                                    ["613505", "Costo del servicio", "6"]]) {
  con.crearCuenta({ code, name, parent_code: parent, postable: true }, jefe.id);
}

let n = 0;
function proveedor(org = H.GLV) {
  n += 1;
  return H.db.prepare(`INSERT INTO suppliers
      (supplier_code, supplier_kind, legal_name, tax_id, organization_id)
    VALUES (?, 'RECURRENTE', ?, ?, ?)`)
    .run(`SUP-${900 + n}`, `Transportes GOS-269 ${n}`, `80000${n}`, org)
    .lastInsertRowid;
}

let m = 0;
function factura({ subtotal = 10000000, taxes = 1900000, deductions = 250000,
                   state = "APROBADA", fecha = "2026-07-15", currency = "COP",
                   org = H.GLV } = {}) {
  m += 1;
  const total = subtotal + taxes - deductions;
  // `order_kind`, `order_id` y `route` son NOT NULL: la factura de proveedor
  // siempre sale de una orden y siempre tiene una ruta de pago. La primera
  // versión de esta siembra los omitía y seis pruebas fallaron AL INSERTAR, no
  // al medir — que es la diferencia entre una siembra incompleta y un defecto
  // del sistema. Y los arreglé de a uno hasta que leí la lista completa de
  // columnas obligatorias de una sola vez, que era lo que correspondía hacer
  // primero.
  return H.db.prepare(`INSERT INTO supplier_invoices
      (supplier_id, supplier_number, issue_date, currency, subtotal_minor,
       taxes_minor, deductions_minor, total_minor, state, area_code,
       order_kind, order_id, route, organization_id, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,'OPERACIONES','SERVICIO',?,'REVISION_CONTABILIDAD',?,?)`)
    .run(proveedor(org), `FP-${2000 + m}`, fecha, currency, subtotal, taxes,
         deductions, total, state, 7000 + m, org, jefe.id).lastInsertRowid;
}

function reglas() {
  for (const [role, code, side, why] of [
    ["SUBTOTAL",        "613505", "DEBITO",  "El costo del servicio contratado"],
    ["IMPUESTOS",       "240810", "DEBITO",  "IVA descontable de la compra"],
    ["DEDUCCIONES",     "236540", "CREDITO", "Retención que GLV practica y le debe a la DIAN"],
    ["TOTAL_POR_PAGAR", "220505", "CREDITO", "Lo que queda debiéndose al proveedor"],
  ]) {
    const r = con.guardarRegla({ source_kind: "FACTURA_DE_PROVEEDOR",
      line_role: role, account_code: code, side, justification: why }, jefe.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

test("el mapeo usa las cifras del documento, y las de cero no entran", () => {
  assert.deepEqual(con.importesDeFacturaDeProveedor({
    subtotal_minor: 500, taxes_minor: 95, deductions_minor: 0, total_minor: 595 }),
    { SUBTOTAL: 500, IMPUESTOS: 95, TOTAL_POR_PAGAR: 595 },
    "una factura sin deducciones no exige regla de deducciones");
});

test("sin reglas no asienta, y dice cuáles faltan", () => {
  const id = factura();
  const d = con.proveedoresSinAsentar(jefe.id).documentos.find(x => x.id === id);
  assert.ok(d, "una factura aprobada tiene que aparecer como pendiente");
  assert.equal(d.se_puede_asentar, false);
  assert.deepEqual(d.reglas_que_faltan.sort(),
    ["DEDUCCIONES", "IMPUESTOS", "SUBTOTAL", "TOTAL_POR_PAGAR"]);
  assert.equal(con.asentarFacturaDeProveedor(id, {}, jefe.id).error, "FALTAN_REGLAS");
});

test("con las reglas puestas, el asiento cuadra POR CONSTRUCCIÓN", () => {
  reglas();
  const id = factura({ subtotal: 30000000, taxes: 5700000, deductions: 750000 });

  const r = con.asentarFacturaDeProveedor(id, {}, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const v = con.comprobante(r.id, jefe.id);
  const porCuenta = Object.fromEntries(v.lineas.map(l =>
    [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  assert.deepEqual(porCuenta["613505"], { d: 30000000, c: 0 });
  assert.deepEqual(porCuenta["240810"], { d: 5700000, c: 0 });
  assert.deepEqual(porCuenta["236540"], { d: 0, c: 750000 });
  assert.deepEqual(porCuenta["220505"], { d: 0, c: 34950000 },
    "lo que se le debe al proveedor es el total: subtotal + impuestos − deducciones");

  // La identidad del documento, afirmada: si alguien cambia la fórmula del
  // total, el asiento dejaría de cuadrar y esto se pone rojo antes.
  const debe = v.lineas.reduce((s, l) => s + (l.debit_minor || 0), 0);
  const haber = v.lineas.reduce((s, l) => s + (l.credit_minor || 0), 0);
  assert.equal(debe, haber);
  assert.equal(debe, 30000000 + 5700000,
    "el débito es subtotal + impuestos, y el crédito tiene que dar lo mismo");
});

test("la fecha del asiento es la del documento del PROVEEDOR", () => {
  const id = factura({ fecha: "2026-01-29" });
  const r = con.asentarFacturaDeProveedor(id, {}, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(con.comprobante(r.id, jefe.id).comprobante.voucher_date, "2026-01-29",
    "es la fecha que el proveedor declara y la que cruza con su propia " +
    "contabilidad: no la de recepción ni la de hoy");
});

test("una RECIBIDA o EN_REVISION no entra: todavía puede rechazarse", () => {
  for (const estado of ["RECIBIDA", "EN_REVISION", "RECHAZADA"]) {
    const id = factura({ state: estado });
    const r = con.asentarFacturaDeProveedor(id, {}, jefe.id);
    assert.equal(r.error, "ESTADO_NO_ASENTABLE", `${estado}: ${JSON.stringify(r)}`);
    assert.deepEqual(r.valid, ["APROBADA", "PAGADA"]);
    assert.equal(con.proveedoresSinAsentar(jefe.id).documentos.some(d => d.id === id),
      false, `una factura en ${estado} no debe figurar como pendiente`);
  }
});

test("una PAGADA sí entra", () => {
  const id = factura({ state: "PAGADA" });
  assert.equal(con.asentarFacturaDeProveedor(id, {}, jefe.id).ok, true);
});

test("la lista es DERIVADA: anular el asiento devuelve la factura", () => {
  const id = factura();
  const r = con.asentarFacturaDeProveedor(id, { post: false }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const enLista = () => con.proveedoresSinAsentar(jefe.id)
    .documentos.some(d => d.id === id);
  assert.equal(enLista(), false);
  assert.equal(con.anularBorrador(r.id, { reason: "Cuenta equivocada" }, jefe.id).ok, true);
  assert.equal(enLista(), true);
});

test("la misma factura no se asienta dos veces", () => {
  const id = factura();
  assert.equal(con.asentarFacturaDeProveedor(id, {}, jefe.id).ok, true);
  assert.equal(con.asentarFacturaDeProveedor(id, {}, jefe.id).error,
    "DOCUMENTO_YA_CONTABILIZADO",
    "el costo quedaría duplicado y el pasivo con el proveedor también");
});

test("la factura de otra empresa no se ve ni se asienta", () => {
  const otra = H.makeOrg("GOS269-OTRA");
  const ajeno = H.seed("gos269_ajeno", "SUPER_ADMIN", { orgId: otra });
  const id = factura({ org: otra });

  assert.equal(con.proveedoresSinAsentar(jefe.id).documentos.some(d => d.id === id), false);
  assert.equal(con.asentarFacturaDeProveedor(id, {}, jefe.id).error,
    "DOCUMENTO_NO_ENCONTRADO");

  const suya = con.proveedoresSinAsentar(ajeno.id).documentos.find(d => d.id === id);
  assert.ok(suya, "la empresa dueña sí la ve");
  assert.equal(suya.se_puede_asentar, false,
    "y sin reglas propias no la puede asentar");
});

test("la pantalla lee los nombres que el servicio devuelve", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "Contabilidad.jsx"), "utf8");

  const id = factura();
  const d = con.proveedoresSinAsentar(jefe.id).documentos.find(x => x.id === id);
  assert.ok(d, "hace falta un pendiente para comparar");

  const i = pantalla.indexOf("function ProveedoresSinAsentar()");
  const j = pantalla.indexOf("const PESTANAS = [");
  assert.ok(i >= 0 && j > i, "no se encontró el bloque de la pestaña");
  const leidos = [...new Set([...pantalla.slice(i, j)
    .matchAll(/\bf\.([a-z_][a-z0-9_]*)\b/g)].map(x => x[1]))];
  assert.ok(leidos.length >= 6,
    `la extracción encontró ${leidos.length} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esto no mide nada`);

  const faltantes = leidos.filter(c => !(c in d));
  assert.deepEqual(faltantes, [],
    `la pantalla lee campos que el servicio no devuelve: ${faltantes.join(", ")}`);
});
