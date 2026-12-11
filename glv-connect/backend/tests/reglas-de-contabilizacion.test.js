"use strict";
// GOS-266 · El motor que aplica reglas que no autoriza
//
// EL HUECO, MEDIDO EN GOS-265
//
// Nada en la aplicación creaba un comprobante: las únicas llamadas a
// `crearComprobante` estaban en las pruebas y en la ruta. La factura que GOS
// emite no producía su asiento, ni la nómina, ni la caja menor. El libro
// cuadraba la partida doble y cerraba períodos — y había que teclearlo aparte,
// o sea dos trabajos de digitación que van a discrepar.
//
// LO QUE ESTA PRUEBA DEFIENDE, Y ES LA MITAD QUE IMPORTA
//
// Que el motor **se niegue** cuando falta una regla, y que diga cuál falta.
// El sistema no elige la cuenta: eso lo decide el contador —pregunta P29— y
// una cuenta equivocada produce un balance que PARECE correcto y está mal, que
// es el peor resultado posible porque nadie va a ir a revisarlo.
//
// Una «cuenta por defecto» habría hecho pasar todas las pruebas de este
// archivo menos la primera, y habría sido el defecto más caro de la sesión.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-reglas-conta";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");

const jefe = H.seed("gos266_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);

const CUENTAS = [
  ["130505", "Clientes nacionales",   "1", true],
  ["413505", "Ventas de servicios",   "4", true],
  ["240805", "IVA por pagar",         "2", true],
  ["135515", "Retención en la fuente", "1", true],
];
for (const [code, name, parent, postable] of CUENTAS) {
  con.crearCuenta({ code, name, parent_code: parent, postable }, jefe.id);
}

const DOC = {
  voucher_date: "2026-04-15", description: "Factura de flete Cartagena–Argel",
  currency: "COP", source_kind: "FACTURA_ELECTRONICA",
};

test("sin reglas configuradas NO contabiliza, y dice cuáles faltan", () => {
  const r = con.asentarDocumento({ ...DOC, source_id: 1001, post: true,
    importes: { SUBTOTAL: 10000000, IVA: 1900000, TOTAL_POR_COBRAR: 11900000 },
  }, jefe.id);

  assert.equal(r.ok, false,
    "ESTE es el punto: sin regla no se inventa la cuenta. Una cuenta por " +
    "defecto daría un balance que parece correcto y está mal");
  assert.equal(r.error, "FALTAN_REGLAS");
  assert.deepEqual(r.faltan.sort(), ["IVA", "SUBTOTAL", "TOTAL_POR_COBRAR"],
    "el rechazo tiene que nombrar EXACTAMENTE qué configurar, o quien lo lee " +
    "no sabe qué hacer: " + JSON.stringify(r));
  assert.match(r.detail, /no elige la cuenta/i);

  // Y no dejó nada a medias.
  const v = db().prepare(
    `SELECT COUNT(*) c FROM acc_vouchers WHERE source_kind = 'FACTURA_ELECTRONICA'
      AND source_id = 1001`).get().c;
  assert.equal(v, 0, "un asiento a medias es peor que ninguno");
});

function db() { return H.db; }

test("la regla exige motivo escrito, cuenta existente e imputable", () => {
  const sinMotivo = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "SUBTOTAL", account_code: "413505", side: "CREDITO" }, jefe.id);
  assert.equal(sinMotivo.error, "JUSTIFICACION_REQUERIDA",
    "una regla sin motivo escrito es una cuenta que nadie puede defender ante " +
    "un revisor seis meses después");

  const inventada = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "SUBTOTAL", account_code: "999999", side: "CREDITO",
    justification: "Ingreso por servicios de fletamento" }, jefe.id);
  assert.equal(inventada.error, "CUENTA_NO_EXISTE");

  // Una cuenta de agrupación no recibe movimientos: si se dejara, el error
  // saldría al contabilizar la primera factura del mes, no al configurar.
  const agrupacion = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "SUBTOTAL", account_code: "4", side: "CREDITO",
    justification: "Ingreso por servicios de fletamento" }, jefe.id);
  assert.equal(agrupacion.error, "CUENTA_NO_IMPUTABLE");

  const papelRaro = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "RETENCIN_FUENTE", account_code: "135515", side: "DEBITO",
    justification: "Retención practicada por el cliente" }, jefe.id);
  assert.equal(papelRaro.error, "PAPEL_INVALIDO",
    "con texto libre, un papel mal escrito reportaría que falta configurar " +
    "algo que sí está configurado");
  assert.ok(papelRaro.valid.includes("RETENCION_FUENTE"));
});

function configurarVenta() {
  const reglas = [
    ["SUBTOTAL",         "413505", "CREDITO", "Ingreso por servicios de fletamento"],
    ["IVA",              "240805", "CREDITO", "IVA generado, que se le debe a la DIAN"],
    ["TOTAL_POR_COBRAR", "130505", "DEBITO",  "Lo que el cliente queda debiendo"],
  ];
  for (const [role, code, side, why] of reglas) {
    const r = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
      line_role: role, account_code: code, side, justification: why }, jefe.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

test("con las reglas configuradas, el documento produce su asiento", () => {
  configurarVenta();

  const r = con.asentarDocumento({ ...DOC, source_id: 1002, post: true,
    importes: { SUBTOTAL: 10000000, IVA: 1900000, TOTAL_POR_COBRAR: 11900000 },
  }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const v = con.comprobante(r.id, jefe.id);
  assert.equal(v.comprobante.status, "CONTABILIZADO");
  assert.equal(v.comprobante.source_kind, "FACTURA_ELECTRONICA");
  assert.equal(v.comprobante.source_id, 1002);

  // Cada línea fue al lado que dice su regla. Es lo único que hace que el
  // asiento sea reproducible: la misma factura, el mismo asiento.
  const porCuenta = Object.fromEntries(v.lineas.map(l =>
    [l.account_code, { d: l.debit_minor, c: l.credit_minor }]));
  assert.deepEqual(porCuenta["413505"], { d: 0, c: 10000000 });
  assert.deepEqual(porCuenta["240805"], { d: 0, c: 1900000 });
  assert.deepEqual(porCuenta["130505"], { d: 11900000, c: 0 });
});

test("el mismo documento no se contabiliza dos veces por este camino tampoco", () => {
  // El motor delega en `crearComprobante`, que desde GOS-265 lo impide. Si
  // hubiera un segundo camino de escritura, esa regla viviría en dos sitios y
  // se desincronizaría.
  const otra = con.asentarDocumento({ ...DOC, source_id: 1002, post: true,
    importes: { SUBTOTAL: 10000000, IVA: 1900000, TOTAL_POR_COBRAR: 11900000 },
  }, jefe.id);
  assert.equal(otra.error, "DOCUMENTO_YA_CONTABILIZADO", JSON.stringify(otra));
});

test("un papel en CERO no exige regla: una factura sin IVA se contabiliza", () => {
  const r = con.asentarDocumento({ ...DOC, source_id: 1003, post: true,
    importes: { SUBTOTAL: 5000000, IVA: 0, TOTAL_POR_COBRAR: 5000000 },
  }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(con.comprobante(r.id, jefe.id).lineas.length, 2,
    "la línea de IVA en cero no se escribe: un asiento con líneas en cero no " +
    "se puede leer");
});

test("si las reglas no cuadran, lo dice COMO problema de configuración", () => {
  // La retención la practica el cliente y va al DÉBITO. Configurada al
  // crédito, el asiento no cuadra — y el documento está bien.
  const r = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "RETENCION_FUENTE", account_code: "135515", side: "CREDITO",
    justification: "Lado puesto al revés a propósito, para medir el aviso" }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));

  const a = con.asentarDocumento({ ...DOC, source_id: 1004, post: true,
    importes: { SUBTOTAL: 10000000, IVA: 1900000,
                RETENCION_FUENTE: 250000, TOTAL_POR_COBRAR: 11650000 },
  }, jefe.id);
  assert.equal(a.ok, false);
  assert.equal(a.error, "LAS_REGLAS_NO_CUADRAN",
    "no es un error del documento: decirlo así manda a revisar las reglas, no " +
    "la factura: " + JSON.stringify(a));
  // Débito: solo el total por cobrar, 11.650.000. Crédito: subtotal + IVA +
  // retención mal puesta = 12.150.000. La diferencia es de 500.000, que es lo
  // que vale la retención duplicada de lado.
  assert.equal(a.debito_minor, 11650000);
  assert.equal(a.credito_minor, 12150000);
  assert.equal(a.diferencia_minor, -500000,
    "la diferencia reportada tiene que ser la real: es por donde se encuentra " +
    "cuál regla está al revés");

  // Y al corregir el lado, el mismo documento entra.
  assert.equal(con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "RETENCION_FUENTE", account_code: "135515", side: "DEBITO",
    justification: "La retención la practica el cliente: es un anticipo de impuesto a favor" },
    jefe.id).ok, true);

  const b = con.asentarDocumento({ ...DOC, source_id: 1004, post: true,
    importes: { SUBTOTAL: 10000000, IVA: 1900000,
                RETENCION_FUENTE: 250000, TOTAL_POR_COBRAR: 11650000 },
  }, jefe.id);
  assert.equal(b.ok, true, JSON.stringify(b));
});

test("reemplazar una regla no crea una segunda para el mismo papel", () => {
  const antes = con.reglasDeContabilizacion(jefe.id,
    { sourceKind: "FACTURA_ELECTRONICA" }).rules.length;
  const r = con.guardarRegla({ source_kind: "FACTURA_ELECTRONICA",
    line_role: "SUBTOTAL", account_code: "413505", side: "CREDITO",
    justification: "Mismo papel, motivo reescrito" }, jefe.id);
  assert.equal(r.ok, true);
  assert.equal(r.reemplazada, true);
  assert.equal(con.reglasDeContabilizacion(jefe.id,
    { sourceKind: "FACTURA_ELECTRONICA" }).rules.length, antes,
    "dos reglas para el mismo papel harían que el mismo documento diera " +
    "asientos distintos según cuál se leyera primero");
});

test("las reglas de una empresa no gobiernan a la otra", () => {
  const otra = H.makeOrg("GOS266-OTRA");
  const ajeno = H.seed("gos266_ajeno", "SUPER_ADMIN", { orgId: otra });
  con.sembrarClases(otra, ajeno.id);

  // La otra empresa no configuró nada: su factura NO se contabiliza con las
  // reglas de GLV. Un plan de cuentas es por empresa, y además la empresa de
  // Miami no usa el PUC colombiano.
  const r = con.asentarDocumento({ ...DOC, source_id: 2001, post: true,
    importes: { SUBTOTAL: 1000000, TOTAL_POR_COBRAR: 1000000 },
  }, ajeno.id);
  assert.equal(r.error, "FALTAN_REGLAS",
    `las reglas de GLV se aplicaron a la otra empresa: ${JSON.stringify(r)}`);

  // Y no ve las de GLV.
  assert.equal(con.reglasDeContabilizacion(ajeno.id).rules.length, 0);
});

test("MANUAL no lleva reglas: es el asiento que alguien teclea", () => {
  const r = con.guardarRegla({ source_kind: "MANUAL", line_role: "GASTO",
    account_code: "413505", side: "DEBITO",
    justification: "No debería poder configurarse" }, jefe.id);
  assert.equal(r.error, "ORIGEN_INVALIDO");
  assert.ok(!r.valid.includes("MANUAL"));
});

test("la pantalla de reglas lee los nombres que el servicio devuelve", () => {
  // El detector de campos de pantalla solo extrae tablas escritas con
  // `<Lista filas cols>`, y la de reglas usa `<Table head>`: no la vigila.
  // Así que los nombres se afirman acá. Si uno cambiara, la columna saldría
  // vacía y quien la mira concluiría que la regla no tiene cuenta.
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "Contabilidad.jsx"), "utf8");

  const r = con.reglasDeContabilizacion(jefe.id,
    { sourceKind: "FACTURA_ELECTRONICA" }).rules;
  assert.ok(r.length > 0, "hace falta al menos una regla para comparar");

  // Los campos que la tabla de la pantalla pinta, leídos del archivo para que
  // esta lista no sea una copia a mano que se desfasa.
  const i = pantalla.indexOf("function Reglas()");
  const j = pantalla.indexOf("const PESTANAS");
  const leidos = [...new Set([...pantalla.slice(i, j)
    .matchAll(/\br\.([a-z_][a-z0-9_]*)\b/g)].map(m => m[1]))];
  assert.ok(leidos.length >= 5,
    `la extracción encontró ${leidos.length} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esto no mide nada`);

  const faltantes = leidos.filter(c => !(c in r[0]));
  assert.deepEqual(faltantes, [],
    `la pantalla de reglas lee campos que el servicio no devuelve: ` +
    `${faltantes.join(", ")}. Saldrían como columnas vacías.`);
});
