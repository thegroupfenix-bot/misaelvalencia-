"use strict";
// GOS-88 · La factura del proveedor: sus dos reglas con dientes.
//
// > «Toda factura debe tener una orden de compra o servicio emitida. Sin esta
// >  no se hacen pagos, despacho, soportes de la norma.»     (respuesta 3)
//
// > «Las facturas deben revisarse antes de pagar saldos, esto con facturas
// >  mayores a 200.000 pesos colombianos o equivalente en dólares. Para saldos
// >  menores deben cargarse y se manejan por caja menor.»    (respuesta 3)
//
// Y la respuesta 11 dice POR QUÉ la vigencia de la orden importa: «cuenta de
// cobro con orden de servicio vencida debe solicitar orden actualizada, así
// evitamos que nos envíen facturas dobles por el mismo servicio».

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-fact-prov";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const sp = require("../services/suppliers");
const si = require("../services/supplierInvoices");
const fechaLocal = require("../utils/fechaLocal");

let seq = 0;
const ORG_A = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const ORG_B = db.prepare("SELECT id FROM organizations WHERE code='GLVBR'").get().id;

function usuario(nombre, org) {
  const u = `fp_${nombre}_${++seq}`;
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`).run(u, nombre, `${u}@t.local`, org);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}
const ANA = usuario("ana", ORG_A);
const BETO = usuario("beto", ORG_B);

function proveedor(userId = ANA) {
  const r = sp.registrar({ legal_name: `Proveedor ${++seq}`,
    email: `p${seq}@t.local`, supplier_kind: "RECURRENTE" }, userId);
  assert.ok(r.ok, JSON.stringify(r));
  return r.id;
}

// Una orden de servicio, con su vigencia. Es la que el dueño nombró.
// `scope` es NOT NULL sin valor por omisión, y el esquema me corrigió: una
// orden de servicio sin alcance no dice QUÉ se contrató, y eso es justo lo que
// se discute el día de la factura. Es la onceava vez en esta sesión que un
// arnés resulta menos realista que el sistema, y la onceava que el sistema
// tiene razón.
function ordenServicio({ hasta = "2030-12-31", estado = "APROBADA" } = {}) {
  return db.prepare(`INSERT INTO svc_orders
    (order_code, supplier_name, service_category, scope, price_basis, quantity,
     unit_price_minor, currency, total_minor, service_from, service_to, status)
    VALUES (?,?,'CARGUE','Cargue de 1 viaje Barranquilla-Bogotá','VIAJE',1,
            100000,'COP',100000,'2026-01-01',?,?)`)
    .run(`SVC-${++seq}`, "Proveedor", hasta, estado).lastInsertRowid;
}

const base = (over = {}) => ({
  supplier_number: `F-${++seq}`, issue_date: "2026-12-08", currency: "COP",
  order_kind: "SERVICIO", subtotal: "100000", ...over });

// ─── REGLA 1 · SIN ORDEN NO HAY PAGO ───────────────────────────────────────

test("sin orden no se recibe la factura, y lo dice", () => {
  const p = proveedor();
  const r = si.recibir({ ...base(), supplier_id: p, order_id: undefined }, ANA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CAMPOS_REQUERIDOS");
  assert.ok(r.fields.includes("order_id"));
  assert.match(r.detail, /sin ella no se hacen pagos/i);
});

test("una orden que no existe se rechaza con el motivo del dueño", () => {
  const p = proveedor();
  const r = si.recibir({ ...base(), supplier_id: p, order_id: 999999 }, ANA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "ORDEN_NO_EXISTE");
  assert.match(r.detail, /Sin orden no se hacen pagos, despacho ni soportes/);
});

test("con su orden vigente, la factura entra", () => {
  const p = proveedor();
  const r = si.recibir({ ...base(), supplier_id: p, order_id: ordenServicio() }, ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.state ?? "RECIBIDA", "RECIBIDA");
});

// ─── REGLA 2 · LA ORDEN VENCIDA NO SE PROCESA ──────────────────────────────

test("una orden vencida no procesa, y dice que pida una actualizada", () => {
  // «Así evitamos que nos envíen facturas dobles por el mismo servicio.»
  const p = proveedor();
  const vencida = ordenServicio({ hasta: "2020-01-01" });
  const r = si.recibir({ ...base(), supplier_id: p, order_id: vencida }, ANA);

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "ORDEN_VENCIDA");
  assert.equal(r.valid_until, "2020-01-01");
  assert.match(r.detail, /orden actualizada/);
  // Y dice la consecuencia, que es lo que hace que la regla se respete.
  assert.match(r.detail, /dos veces el mismo servicio/);
});

test("la vigencia se compara contra el día de la OPERACIÓN, no contra UTC", () => {
  // El servidor corre en UTC y la operación en UTC−5. Entre las 19:00 y la
  // medianoche de Bogotá, una orden que vence HOY se apagaría cinco horas
  // antes si se comparara con `new Date()`. Es el defecto que este
  // repositorio cerró en diez sitios.
  const p = proveedor();
  const hoy = fechaLocal.hoy();
  const r = si.recibir({ ...base(), supplier_id: p,
                         order_id: ordenServicio({ hasta: hoy }) }, ANA);
  assert.ok(r.ok, `una orden que vence HOY tiene que servir hoy: ${JSON.stringify(r)}`);
});

test("la vigencia que tenía la orden queda copiada en la factura", () => {
  // No se consulta la orden después: si se renueva, esta factura siguió siendo
  // válida contra la vigencia que tenía cuando entró, y eso es lo que una
  // auditoría necesita saber.
  const p = proveedor();
  const r = si.recibir({ ...base(), supplier_id: p,
                         order_id: ordenServicio({ hasta: "2030-06-30" }) }, ANA);
  assert.ok(r.ok);
  assert.equal(db.prepare("SELECT order_valid_until FROM supplier_invoices WHERE id = ?")
    .get(r.id).order_valid_until, "2030-06-30");
});

// ─── EL UMBRAL DECIDE EL CAMINO ────────────────────────────────────────────

test("por encima de 200.000 va a revisión de contabilidad", () => {
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "250000" }), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.route, "REVISION_CONTABILIDAD");
  assert.match(r.aviso, /REVISIÓN DE CONTABILIDAD/);
});

test("por debajo va por caja menor, y dice qué soportes exige", () => {
  // «Quien pague debe cumplir los soportes y anexar autorización escrita o
  //  mail soporte del jefe de área, y siempre anexar el documento de
  //  autorización financiera.»
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "150000" }), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.route, "CAJA_MENOR");
  assert.match(r.aviso, /jefe de área/);
  assert.match(r.aviso, /autorización financiera/);
  assert.match(r.aviso, /director o el representante legal/);
});

test("exactamente 200.000 es caja menor: el umbral es MAYOR que", () => {
  // «Con facturas MAYORES a 200.000» — el límite mismo queda del lado de la
  // caja menor, y eso se fija porque la frontera exacta es donde se discute.
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "200000" }), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.route, "CAJA_MENOR");
});

test("el umbral sale de cj_expense_rules y NO de una copia en el código", () => {
  // Es la MISMA frontera de la caja menor, sembrada una vez con la fecha en
  // que el dueño la decidió. Dos verdades del mismo número es cómo una de las
  // dos se queda vieja.
  const techo = si.techoDeCajaMenor(ORG_A, "COP");
  assert.ok(techo, "sin regla sembrada, el umbral no se puede leer");
  assert.equal(techo.minor, 20000000, "200.000 COP en unidades menores");
  assert.match(techo.nota, /2026-12-08/, "la nota dice cuándo se decidió");
});

test("sin umbral configurado NO se adivina: se niega y se dice", () => {
  // Un techo inventado haría que el sistema rechace un pago citando una
  // política que nadie fijó. Es el motivo que `cashDocuments` ya tenía escrito
  // para dejar esa tabla vacía.
  const p = proveedor();
  const r = si.recibir({ ...base({ currency: "EUR" }), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "SIN_UMBRAL_CONFIGURADO");
  assert.match(r.detail, /adivinarlo/);
});

// ─── El cobro doble, que es lo que el dueño quiere evitar ──────────────────

test("el mismo número del mismo proveedor es la misma factura", () => {
  const p = proveedor();
  const orden = ordenServicio();
  const n = `F-DOBLE-${++seq}`;
  assert.ok(si.recibir({ ...base({ supplier_number: n }), supplier_id: p,
                         order_id: orden }, ANA).ok);
  const dos = si.recibir({ ...base({ supplier_number: n }), supplier_id: p,
                           order_id: orden }, ANA);
  assert.equal(dos.ok, false);
  assert.equal(dos.error, "FACTURA_YA_RECIBIDA");
  assert.match(dos.detail, /cobro doble/);
});

// ─── El dinero pasa por el motor ───────────────────────────────────────────

test("el total se CALCULA, y las deducciones restan", () => {
  // El total no se recibe del cliente: es el defecto 33 de la auditoría, donde
  // el navegador ponía el total de un documento comercial.
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "100000", taxes: "19000",
                                   deductions: "2500" }),
                         supplier_id: p, order_id: ordenServicio() }, ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.total, 116500);
});

test("«1.500» en pesos son mil quinientos, no uno y medio", () => {
  // La convención del peso, que `services/money.js` resuelve. Es el defecto 30
  // de la auditoría, que estaba en nueve altas.
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "1.500" }), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.total, 1500);
});

test("las deducciones no pueden superar al total: eso es una nota crédito", () => {
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "100000", deductions: "150000" }),
                         supplier_id: p, order_id: ordenServicio() }, ANA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "TOTAL_NEGATIVO");
});

// ─── El estado, y la frontera entre empresas ───────────────────────────────

test("una factura en REVISIÓN no salta directo a PAGADA", () => {
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "250000" }), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  const x = si.cambiarEstado({ invoiceId: r.id, hasta: "PAGADA", userId: ANA });
  assert.equal(x.ok, false);
  assert.equal(x.error, "TRANSICION_INVALIDA");
  assert.deepEqual(x.allowed, ["EN_REVISION", "RECHAZADA"]);
});

test("rechazar exige motivo: es lo que se le explica al proveedor", () => {
  const p = proveedor();
  const r = si.recibir({ ...base(), supplier_id: p, order_id: ordenServicio() }, ANA);
  assert.equal(si.cambiarEstado({ invoiceId: r.id, hasta: "RECHAZADA", userId: ANA }).error,
    "MOTIVO_REQUERIDO");
  assert.ok(si.cambiarEstado({ invoiceId: r.id, hasta: "RECHAZADA",
                               nota: "sin cumplido", userId: ANA }).ok);
});

test("no se recibe una factura contra el proveedor de otra empresa", () => {
  // Le crearía una cuenta por pagar que su gente nunca aceptó.
  const ajeno = proveedor(BETO);
  const r = si.recibir({ ...base(), supplier_id: ajeno,
                         order_id: ordenServicio() }, ANA);
  assert.equal(r.ok, false);
  assert.equal(r.error, "PROVEEDOR_NO_EXISTE");
});

test("ni se mueve el estado de la factura de otra empresa", () => {
  const ajeno = proveedor(BETO);
  const r = si.recibir({ ...base(), supplier_id: ajeno,
                         order_id: ordenServicio() }, BETO);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(si.cambiarEstado({ invoiceId: r.id, hasta: "EN_REVISION", userId: ANA }).error,
    "FACTURA_NO_EXISTE");
  assert.equal(db.prepare("SELECT state FROM supplier_invoices WHERE id = ?")
    .get(r.id).state, "RECIBIDA");
});
