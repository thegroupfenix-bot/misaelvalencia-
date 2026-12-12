"use strict";
// GOS-267 · La factura emitida llega al libro
//
// EL HUECO QUE CIERRA, Y EL QUE DEJA ABIERTO A PROPÓSITO
//
// GOS-265 midió que nada en la aplicación creaba un comprobante; GOS-266
// construyó el motor que convierte un documento en asiento aplicando reglas
// que el contador configura. Faltaba llamarlo desde la facturación.
//
// Lo que NO se hace acá es contabilizar automáticamente, y el motivo es que
// exigiría decidir **cuándo se reconoce contablemente una factura**: al
// numerarla, al enviarla, o cuando la DIAN la acepta. Son momentos distintos
// y la diferencia cae entre dos meses cuando la factura se numera el 31 y se
// acepta el 1. Un mes ya declarado no se corrige a la ligera, así que ese
// momento lo elige el contador (P38).
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que la lista de pendientes sea DERIVADA: anular el asiento devuelve el
//    documento a la lista por construcción. Una tabla de pendientes sería una
//    segunda verdad que se desincroniza.
// 2. Que las cifras del asiento salgan DEL DOCUMENTO, no del cuerpo de la
//    petición: si se teclearan aparte, el asiento y la factura podrían decir
//    cosas distintas.
// 3. Que la fecha del asiento sea la de EMISIÓN, no la de hoy: un asiento
//    fechado el día que alguien se acordó de contabilizarlo pone la venta en
//    el mes equivocado.
// 4. Que un borrador sin consecutivo no entre al libro.
// 5. Que, sin reglas, la lista diga QUÉ FALTA antes de que alguien pulse nada.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-factura-libro";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const jefe = H.seed("gos267_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);
for (const [code, name, parent] of [["130505", "Clientes nacionales", "1"],
                                    ["413505", "Ventas de servicios", "4"],
                                    ["240805", "IVA por pagar", "2"],
                                    ["135515", "Retenciones a favor", "1"]]) {
  con.crearCuenta({ code, name, parent_code: parent, postable: true }, jefe.id);
}

// GOS-277 · LAS CIFRAS DE ESTA SIEMBRA SON PESOS, Y SE DICE EN EL NOMBRE.
//
// `fe_documents.subtotal/taxes/total` son columnas REAL y `computeTotals` las
// calcula con `money.toDecimal`: están en PESOS, no en unidades menores.
//
// La primera versión de esta prueba sembraba `subtotal: 10000000` *pensando en
// centavos* y afirmaba `10000000` centavos en el asiento. La siembra y la
// aserción compartían el mismo malentendido, así que la prueba medía mi
// suposición en vez del sistema — y dejó pasar un defecto de CIEN VECES: toda
// factura contabilizada entraba al libro cien veces menor.
//
// Ahora los nombres dicen la unidad y las aserciones pasan por el motor de
// dinero, que es la única forma de que un error de unidad no se pueda esconder
// dos veces en el mismo archivo.
const M = require("../services/money");
const aMenor = (pesos, moneda = "COP") =>
  pesos === 0 ? 0 : M.toMinor(M.fromDecimal(pesos, moneda));

let nDoc = 0;
function factura({ numerada = true, subtotalPesos = 10000000, taxesPesos = 1900000,
                   withholdingsPesos = 0, total = null, issue = "2026-05-20",
                   org = H.GLV, status = "ACEPTADO" } = {}) {
  const subtotal = subtotalPesos, taxes = taxesPesos, withholdings = withholdingsPesos;
  nDoc += 1;
  const t = total == null ? subtotal + taxes - withholdings : total;
  return H.db.prepare(`INSERT INTO fe_documents
      (doc_type, prefix, consecutive, full_number, client_name, client_nit,
       issue_date, currency, subtotal, taxes, withholdings, total, status,
       organization_id)
    VALUES ('FACTURA_VENTA', 'FE', ?, ?, 'Cliente GOS-267', '900267267',
            ?, 'COP', ?, ?, ?, ?, ?, ?)`)
    .run(1000 + nDoc, numerada ? `FE${1000 + nDoc}` : null,
         issue, subtotal, taxes, withholdings, t, status, org).lastInsertRowid;
}

function configurarReglas() {
  for (const [role, code, side, why] of [
    ["SUBTOTAL",         "413505", "CREDITO", "Ingreso por servicios de fletamento"],
    ["IMPUESTOS",        "240805", "CREDITO", "Impuesto generado, que se le debe a la DIAN"],
    ["TOTAL_POR_COBRAR", "130505", "DEBITO",  "Lo que el cliente queda debiendo"],
    ["RETENCIONES",      "135515", "DEBITO",  "Retenciones que el cliente practica, a favor"],
  ]) {
    const r = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
      line_role: role, account_code: code, side, justification: why }, jefe.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

test("sin reglas, la lista dice QUÉ FALTA antes de pulsar nada", () => {
  const id = factura();
  const l = con.documentosSinAsentar(jefe.id);
  const d = l.documentos.find(x => x.id === id);
  assert.ok(d, "la factura emitida tiene que aparecer como pendiente");
  assert.equal(d.se_puede_asentar, false);
  assert.deepEqual(d.reglas_que_faltan.sort(), ["IMPUESTOS", "SUBTOTAL", "TOTAL_POR_COBRAR"],
    "el aviso llega antes de intentar, no después: " + JSON.stringify(d));

  // Y el intento se niega, con la misma lista.
  const r = con.asentarFactura(id, {}, jefe.id);
  assert.equal(r.error, "FALTAN_REGLAS");
});

test("con las reglas puestas, la factura produce su asiento con SUS cifras", () => {
  configurarReglas();
  const id = factura({ subtotalPesos: 20000000, taxesPesos: 3800000, withholdingsPesos: 500000 });

  const r = con.asentarFactura(id, {}, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const v = con.comprobante(r.id, jefe.id);
  assert.equal(v.comprobante.source_kind, "FACTURA_ELECTRONICA");
  assert.equal(v.comprobante.source_id, id);

  // Las cifras del asiento son LAS DEL DOCUMENTO. Si se teclearan aparte,
  // el asiento y la factura podrían decir cosas distintas.
  const porCuenta = Object.fromEntries(v.lineas.map(l =>
    [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  // En CENTAVOS, derivados de los pesos sembrados por el motor de dinero: si
  // alguien vuelve a confundir la unidad, estas cuatro líneas no coinciden.
  assert.deepEqual(porCuenta["413505"], { d: 0, c: aMenor(20000000) });
  assert.deepEqual(porCuenta["240805"], { d: 0, c: aMenor(3800000) });
  assert.deepEqual(porCuenta["135515"], { d: aMenor(500000), c: 0 });
  assert.deepEqual(porCuenta["130505"], { d: aMenor(23300000), c: 0 });
  assert.equal(porCuenta["413505"].c, 20000000 * 100,
    "veinte millones de PESOS son dos mil millones de centavos: el defecto de " +
    "GOS-267 ponía veinte millones de centavos, o sea doscientos mil pesos");

  // Y cuadra: 20.000.000 + 3.800.000 al crédito contra 500.000 + 23.300.000
  // al débito. Es la factura con retención, que es el caso real.
  const debe = v.lineas.reduce((s, l) => s + (l.debit_minor || 0), 0);
  const haber = v.lineas.reduce((s, l) => s + (l.credit_minor || 0), 0);
  assert.equal(debe, haber);
});

test("la fecha del asiento es la de EMISIÓN, no la de hoy", () => {
  const id = factura({ issue: "2026-02-27" });
  const r = con.asentarFactura(id, {}, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(con.comprobante(r.id, jefe.id).comprobante.voucher_date, "2026-02-27",
    "un asiento fechado el día que alguien se acordó de contabilizarlo pone la " +
    "venta en el mes equivocado, y un mes ya declarado no se corrige a la ligera");
});

test("la lista es DERIVADA: anular el asiento devuelve el documento a la lista", () => {
  const id = factura();
  const r = con.asentarFactura(id, { post: false }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const enLista = () => con.documentosSinAsentar(jefe.id)
    .documentos.some(d => d.id === id);
  assert.equal(enLista(), false, "ya tiene asiento: sale de la lista");

  const anul = con.anularBorrador(r.id, { reason: "Cuenta equivocada" }, jefe.id);
  assert.equal(anul.ok, true, JSON.stringify(anul));
  assert.equal(enLista(), true,
    "anulado el asiento, el documento vuelve a estar pendiente POR " +
    "CONSTRUCCIÓN. Con una tabla de pendientes habría quedado marcado como " +
    "contabilizado para siempre");
});

test("un borrador sin consecutivo no entra al libro", () => {
  const id = factura({ numerada: false });
  const r = con.asentarFactura(id, {}, jefe.id);
  assert.equal(r.error, "DOCUMENTO_SIN_NUMERAR");
  assert.equal(con.documentosSinAsentar(jefe.id).documentos.some(d => d.id === id), false,
    "un borrador no es un documento emitido: no debe figurar como pendiente");
});

test("un documento anulado no se asienta, y lo dice con la salida", () => {
  const id = factura({ status: "ANULADO" });
  const r = con.asentarFactura(id, {}, jefe.id);
  assert.equal(r.error, "DOCUMENTO_ANULADO");
  assert.match(r.detail, /nota crédito|reversar/i,
    "un rechazo sin salida deja a la persona sin camino");
});

test("la misma factura no se asienta dos veces", () => {
  const id = factura();
  assert.equal(con.asentarFactura(id, {}, jefe.id).ok, true);
  const otra = con.asentarFactura(id, {}, jefe.id);
  assert.equal(otra.error, "DOCUMENTO_YA_CONTABILIZADO",
    "la venta quedaría duplicada en el estado de resultados");
});

test("la factura de otra empresa no se ve ni se asienta", () => {
  const otra = H.makeOrg("GOS267-OTRA");
  const ajeno = H.seed("gos267_ajeno", "SUPER_ADMIN", { orgId: otra });
  const id = factura({ org: otra });

  assert.equal(con.documentosSinAsentar(jefe.id).documentos.some(d => d.id === id), false,
    "la factura de otra empresa no figura entre los pendientes de GLV");
  assert.equal(con.asentarFactura(id, {}, jefe.id).error, "DOCUMENTO_NO_ENCONTRADO",
    "y decir «no tiene permiso» ya revelaría que existe");

  // Y al revés: su dueña la ve, aunque no tenga reglas todavía.
  const suya = con.documentosSinAsentar(ajeno.id).documentos.find(d => d.id === id);
  assert.ok(suya, "la empresa dueña sí la ve");
  assert.equal(suya.se_puede_asentar, false,
    "no configuró reglas: el plan de cuentas es por empresa");
});

test("el importe lo mapea el servidor, y los papeles en cero no se incluyen", () => {
  // Sin retenciones no se exige regla de retenciones: una línea en cero no se
  // puede leer en un asiento.
  // Cien PESOS son diez mil centavos. Las cifras del documento están en pesos
  // y el asiento va en unidades menores: el mapeo CONVIERTE, no copia.
  const i = con.importesDeFactura({ subtotal: 100, taxes: 0, withholdings: 0,
                                    total: 100, currency: "COP" });
  assert.deepEqual(i, { SUBTOTAL: aMenor(100), TOTAL_POR_COBRAR: aMenor(100) });
  assert.equal(i.SUBTOTAL, 10000, "cien pesos son diez mil centavos");

  // Y los impuestos van a un papel AGREGADO a propósito: `fe_documents`
  // guarda un solo número y mapearlo a IVA afirmaría que todo el impuesto del
  // documento es IVA, cuando puede traer impuesto al consumo.
  const j = con.importesDeFactura({ subtotal: 100, taxes: 19, withholdings: 2,
                                    total: 117, currency: "COP" });
  assert.deepEqual(j, { SUBTOTAL: aMenor(100), IMPUESTOS: aMenor(19),
                        RETENCIONES: aMenor(2), TOTAL_POR_COBRAR: aMenor(117) });
});

test("el total de la lista va en unidades menores, que es lo que la pantalla formatea", () => {
  // GOS-277 · La lista devolvía `total` crudo —en PESOS— y la pantalla lo pasa
  // por un formateador de unidades menores, así que la factura se mostraba cien
  // veces más pequeña. El campo se llama `total_minor` para que la unidad esté
  // en el nombre y no se pueda volver a confundir.
  //
  // Este caso se me escapó en la primera corrección: saboteé el campo y ninguna
  // prueba se puso roja. Lo que la pantalla MUESTRA necesita su propia
  // afirmación, no basta con que el asiento esté bien.
  const id = factura({ subtotalPesos: 7000000, taxesPesos: 1330000 });
  const d = con.documentosSinAsentar(jefe.id).documentos.find(x => x.id === id);
  assert.ok(d, "hace falta un pendiente para comparar");
  assert.equal(d.total_minor, aMenor(7000000 + 1330000),
    "el total de la lista tiene que venir en centavos");
  assert.equal(d.total_minor, 833000000,
    "ocho millones trescientos treinta mil PESOS son 833.000.000 de centavos");
  assert.equal("total" in d, false,
    "y no puede venir además el campo en pesos con un nombre que no dice la " +
    "unidad: dos campos parecidos es como vuelve el error");
});

test("la pantalla de pendientes lee los nombres que el servicio devuelve", () => {
  // El detector de campos de pantalla solo extrae tablas escritas con
  // `<Lista filas cols>`, y esta usa `<Table head>`: no la vigila. Así que los
  // nombres se afirman acá. Si uno cambiara, la columna saldría vacía y quien
  // la mira concluiría que la factura no tiene número o no tiene cliente.
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "Contabilidad.jsx"), "utf8");

  const id = factura();
  const d = con.documentosSinAsentar(jefe.id).documentos.find(x => x.id === id);
  assert.ok(d, "hace falta un pendiente para comparar");

  // `Pendientes` se declara DESPUÉS de `Reglas` en el archivo, así que el
  // límite de abajo no puede ser ese componente. La primera versión usaba
  // `Reglas` como límite y el rango salía vacío: una extracción que no
  // encuentra nada tiene que fallar, no pasar.
  //
  // GOS-292 · Y TAMPOCO PUEDE SER LA LISTA DE PESTAÑAS. Lo era, y al agregar
  // los paneles del anticipo del cliente —que se declaran entre medias— la
  // ventana se tragó componentes que leen OTRA respuesta: la prueba acusó a
  // `Pendientes` de leer `advance_code`, que es de otro servicio.
  //
  // El límite es la siguiente declaración de función: eso es el componente, que
  // es lo que esta prueba dice medir. Una ventana que crece con el archivo mide
  // cada vez otra cosa.
  const i = pantalla.indexOf("function Pendientes()");
  assert.ok(i >= 0, "no se encontró el componente de la pestaña");
  const sig = pantalla.indexOf("\nfunction ", i + 10);
  const tabs = pantalla.indexOf("const PESTANAS = [");
  const j = sig > i ? Math.min(sig, tabs > i ? tabs : sig) : tabs;
  assert.ok(j > i, "no se encontró el final del componente");
  const leidos = [...new Set([...pantalla.slice(i, j)
    .matchAll(/\bd\.([a-z_][a-z0-9_]*)\b/g)].map(m => m[1]))];
  assert.ok(leidos.length >= 6,
    `la extracción encontró ${leidos.length} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esto no mide nada`);

  const faltantes = leidos.filter(c => !(c in d));
  assert.deepEqual(faltantes, [],
    `la pantalla lee campos que el servicio no devuelve: ${faltantes.join(", ")}. ` +
    `Saldrían como columnas vacías.`);
});
