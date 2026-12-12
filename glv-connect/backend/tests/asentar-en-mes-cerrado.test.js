"use strict";
// GOS-284 · Un documento de un mes cerrado se puede asentar, y la pantalla lo dice
//
// LO QUE ESTABA ROTO
//
// GOS-283 cerró el camino de ida: no se cierra un mes con documentos sin
// asentar. Queda el de vuelta — un documento que LLEGA fechado en un mes ya
// cerrado, que es lo normal con una factura de proveedor que aparece tarde.
//
// Medido antes de tocar nada:
//
//   factura del 2026-05-20, mayo cerrado
//   asentarla con su fecha          →  PERIODO_CERRADO
//   asentarla con fecha de noviembre →  ok
//
// O sea: el sistema YA tenía la salida correcta —asentar en el mes abierto— y
// las cuatro pantallas no la ofrecían: mandaban `body: {}`, la lista decía
// «listo para asentar», y el botón volvía con el error.
//
// POR QUÉ ESTO NO ES UNA REGLA DE NEGOCIO INVENTADA
//
// No se elige ninguna fecha: `periodo_cerrado` avisa y la persona teclea la
// fecha. Poner hoy por omisión movería un ingreso de mes sin que nadie lo
// decidiera, y en qué mes cae un ingreso no es un detalle de presentación.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que `periodo_cerrado` sea verdadero solo para el mes cerrado.
// 2. Que NO apague `se_puede_asentar`: el documento sí se puede asentar.
// 3. Que la marca no cruce de empresa: el mes cerrado de una no marca a la otra.
// 4. Que asentar con otra fecha funcione y con la propia se niegue.
// 5. Que las cuatro pantallas manden la fecha y no habiliten el botón sin ella.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-mes-cerrado";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const otra = H.makeOrg("GOS284-OTRA");
const jefe = H.seed("gos284_conta", "SUPER_ADMIN");
const ajeno = H.seed("gos284_ajeno", "SUPER_ADMIN", { orgId: otra });

for (const [u, org] of [[jefe, H.GLV], [ajeno, otra]]) {
  con.sembrarClases(org, u.id);
  for (const [code, name, parent] of [["130505", "Clientes nacionales", "1"],
                                      ["413505", "Ventas de servicios", "4"],
                                      ["240805", "IVA por pagar", "2"]]) {
    con.crearCuenta({ code, name, parent_code: parent, postable: true }, u.id);
  }
  for (const [role, code, side] of [["SUBTOTAL", "413505", "CREDITO"],
                                    ["IMPUESTOS", "240805", "CREDITO"],
                                    ["TOTAL_POR_COBRAR", "130505", "DEBITO"]]) {
    const r = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA", line_role: role,
      account_code: code, side,
      justification: "Regla de la prueba del mes cerrado" }, u.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

let nDoc = 0;
function factura({ issue, org = H.GLV } = {}) {
  nDoc += 1;
  return H.db.prepare(`INSERT INTO fe_documents
      (doc_type, prefix, consecutive, full_number, client_name, client_nit,
       issue_date, currency, subtotal, taxes, withholdings, total, status,
       organization_id)
    VALUES ('FACTURA_VENTA','FE',?,?,'Cliente GOS-284','900284284',
            ?,'COP',10000000,1900000,0,11900000,'ACEPTADO',?)`)
    .run(9100 + nDoc, `FE${9100 + nDoc}`, issue, org).lastInsertRowid;
}

// Mayo se cierra ANTES de que llegue la factura de mayo, que es el caso real.
test("preparación: mayo 2026 queda cerrado en GLV, con el mes vacío", () => {
  const r = con.cerrarPeriodo({ year: 2026, month: 5 }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("la lista marca el mes cerrado SIN decir que no se puede asentar", () => {
  const tarde = factura({ issue: "2026-05-20" });   // llegó tarde
  const normal = factura({ issue: "2026-11-20" });  // mes abierto

  const l = con.documentosSinAsentar(jefe.id).documentos;
  const a = l.find(x => x.id === tarde);
  const b = l.find(x => x.id === normal);
  assert.ok(a && b, "faltan documentos en la lista: " + JSON.stringify(l));

  assert.equal(a.periodo_cerrado, true, "no marcó el mes cerrado: " + JSON.stringify(a));
  assert.equal(b.periodo_cerrado, false, "marcó un mes abierto como cerrado: " + JSON.stringify(b));

  // La mitad que importa: NO se apaga. Apagarlo diría que el documento no se
  // puede asentar, y sí se puede — con otra fecha de comprobante.
  assert.equal(a.se_puede_asentar, true,
    "el aviso apagó el botón: eso miente al revés. " + JSON.stringify(a));
});

test("asentarla con su propia fecha se niega; con la del mes abierto, entra", () => {
  const tarde = factura({ issue: "2026-05-20" });

  const conSuFecha = con.asentarFactura(tarde, {}, jefe.id);
  assert.equal(conSuFecha.ok, false, JSON.stringify(conSuFecha));
  assert.equal(conSuFecha.error, "PERIODO_CERRADO");

  const enElAbierto = con.asentarFactura(tarde, { voucherDate: "2026-11-30" }, jefe.id);
  assert.equal(enElAbierto.ok, true, JSON.stringify(enElAbierto));

  // Y el asiento queda en el mes que se eligió, no en el del documento: si
  // entrara en mayo, el mes cerrado habría cambiado después de declararse.
  const v = con.comprobante(enElAbierto.id, jefe.id).comprobante;
  assert.equal(String(v.voucher_date).slice(0, 7), "2026-11",
    "el asiento no quedó en el mes elegido: " + JSON.stringify(v));
});

test("el mes cerrado de una empresa no marca los documentos de la otra", () => {
  const suyo = factura({ issue: "2026-05-20", org: otra });   // otra empresa, mayo
  const l = con.documentosSinAsentar(ajeno.id).documentos;
  const d = l.find(x => x.id === suyo);
  assert.ok(d, "la otra empresa no ve su propio documento: " + JSON.stringify(l));
  assert.equal(d.periodo_cerrado, false,
    "el cierre de GLV marcó un documento de otra empresa: la consulta de meses " +
    "cerrados está cruzando de empresa. " + JSON.stringify(d));

  // Y la otra mitad: cerrado el mes en SU empresa, sí se marca. Sin esto, una
  // consulta que no encontrara nunca nada también pasaría la mitad de arriba.
  assert.equal(con.cerrarPeriodo({ year: 2026, month: 4 }, ajeno.id).ok, true);
  const abril = factura({ issue: "2026-04-15", org: otra });
  const m = con.documentosSinAsentar(ajeno.id).documentos.find(x => x.id === abril);
  assert.equal(m.periodo_cerrado, true, JSON.stringify(m));
});

test("las cuatro pantallas mandan la fecha y no habilitan el botón sin ella", () => {
  // De FORMA, como las demás pruebas de pantalla de este repositorio: el suite
  // no ejecuta React. Mide que la pieza compartida esté usada en los cuatro
  // paneles, que es lo que se desincroniza cuando la regla se copia.
  const src = fs.readFileSync(
    path.join(__dirname, "..", "..", "frontend", "src", "components", "Contabilidad.jsx"),
    "utf8");

  assert.ok(/function useFechaDeAsiento\(\)/.test(src),
    "desapareció la pieza compartida de la fecha de asiento");

  const usos = (src.match(/const fechaAsiento = useFechaDeAsiento\(\);/g) || []).length;
  assert.equal(usos, 4,
    `la pieza se usa en ${usos} paneles y son cuatro: ventas, caja menor, ` +
    `proveedores y extracto bancario. Un panel que no la use vuelve a mandar ` +
    `la fecha del documento y el botón volverá con PERIODO_CERRADO.`);

  const cuerpos = (src.match(/fechaAsiento\.cuerpo\(/g) || []).length;
  assert.equal(cuerpos, 4, `${cuerpos} paneles mandan la fecha elegida, y son cuatro`);

  const frenos = (src.match(/fechaAsiento\.falta\(/g) || []).length;
  assert.equal(frenos, 4,
    `${frenos} paneles frenan el botón sin fecha, y son cuatro: sin el freno se ` +
    `manda una fecha vacía, que es peor que no ofrecerla`);

  const celdas = (src.match(/<fechaAsiento\.Celda fila=\{/g) || []).length;
  assert.equal(celdas, 4, `${celdas} paneles muestran el aviso, y son cuatro`);

  // Y lo que la pieza NO debe hacer: elegir la fecha por su cuenta.
  const i = src.indexOf("function useFechaDeAsiento()");
  const pieza = src.slice(i, src.indexOf("\n}\n", i));
  assert.ok(!/hoy\(\)|new Date\(/.test(pieza),
    "la pieza empezó a poner una fecha por omisión: eso mueve un ingreso de mes " +
    "sin que nadie lo decida");
});
