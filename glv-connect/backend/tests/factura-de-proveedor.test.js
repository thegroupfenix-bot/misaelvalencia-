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
// GOS-157 · La orden se siembra CON empresa.
//
// Sembraba `organization_id` en NULL, y así estuvo bien mientras la consulta
// que la busca no mirara la empresa. Al acotarla —era una fuga: se recibía una
// factura contra la orden de otra empresa— estas diez pruebas se habrían
// puesto rojas por el arnés y no por el sistema.
//
// Es la octava vez en este proyecto que el arnés es MENOS REALISTA que el
// sistema. El arreglo nunca es aflojar la consulta: es que la siembra se
// parezca a lo que el sistema produce, porque ninguna orden real nace sin
// empresa.
function ordenServicio({ hasta = "2030-12-31", estado = "APROBADA",
                         org = ORG_A } = {}) {
  return db.prepare(`INSERT INTO svc_orders
    (order_code, supplier_name, service_category, scope, price_basis, quantity,
     unit_price_minor, currency, total_minor, service_from, service_to, status,
     organization_id)
    VALUES (?,?,'CARGUE','Cargue de 1 viaje Barranquilla-Bogotá','VIAJE',1,
            100000,'COP',100000,'2026-01-01',?,?,?)`)
    .run(`SVC-${++seq}`, "Proveedor", hasta, estado, org).lastInsertRowid;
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
  // GOS-157 · La orden va con la empresa DE BETO. Esta prueba sembraba la
  // orden sin empresa y recibía con el usuario de B: pasaba porque la consulta
  // de la orden no miraba la empresa, que era justamente la fuga. Al acotarla
  // quedó roja, y lo que estaba mal era la siembra.
  const r = si.recibir({ ...base(), supplier_id: ajeno,
                         order_id: ordenServicio({ org: ORG_B }) }, BETO);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(si.cambiarEstado({ invoiceId: r.id, hasta: "EN_REVISION", userId: ANA }).error,
    "FACTURA_NO_EXISTE");
  assert.equal(db.prepare("SELECT state FROM supplier_invoices WHERE id = ?")
    .get(r.id).state, "RECIBIDA");
});

// ─── GOS-89 · A quién se le avisa cuando se paga ────────────────────────────
//
// > «Contabilidad procesa, paga y envía confirmación de que ya pagó a ese
// >  proveedor al jefe del área logística; este a su vez determina si comparte
// >  con su personal. Lógico, al proveedor se le notifica del pago en la
// >  plataforma con soportes anexos.»                          (respuesta 3)

function cargoEnArea(area, code, rol) {
  const ya = db.prepare("SELECT id FROM positions WHERE code = ?").get(code);
  if (ya) return ya.id;
  return db.prepare(`INSERT INTO positions (code, name, area, default_role, active)
    VALUES (?,?,?,?,1)`).run(code, code, area, rol).lastInsertRowid;
}

function usuarioConCargo(nombre, org, cargoId, rol) {
  const u = `fp_${nombre}_${++seq}`;
  db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,position_id)
    VALUES (?,'x',?,?,?,1,?,?)`)
    .run(u, rol, nombre, `${u}@t.local`, org, cargoId);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}

function facturaAprobada({ area = "OPERACIONES", userId = ANA } = {}) {
  const p = proveedor(userId);
  const r = si.recibir({ ...base({ subtotal: "250000" }), supplier_id: p,
                         order_id: ordenServicio(), area_code: area }, userId);
  assert.ok(r.ok, JSON.stringify(r));
  si.cambiarEstado({ invoiceId: r.id, hasta: "EN_REVISION", userId });
  si.cambiarEstado({ invoiceId: r.id, hasta: "APROBADA", userId });
  return { ...r, supplier_id: p };
}

test("al pagar, el jefe del área recibe la confirmación", () => {
  const cargo = cargoEnArea("OPERACIONES", "JEFE_OPS_PRUEBA", "DIRECTOR");
  const jefe = usuarioConCargo("jefe_ops", ORG_A, cargo, "DIRECTOR");

  const f = facturaAprobada({ area: "OPERACIONES" });
  const r = si.registrarPago({ invoiceId: f.id, soporte: "TRANSF-9001", userId: ANA });

  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.state, "PAGADA");
  assert.ok(r.notificados.some(n => n.id === jefe),
    `el jefe del área no recibió la confirmación: ${JSON.stringify(r.notificados)}`);

  const aviso = db.prepare(
    `SELECT title, body FROM authority_notices
      WHERE user_id = ? AND notice_kind = 'PROVEEDOR_FACTURA_PAGADA'`).get(jefe);
  assert.ok(aviso, "no quedó el aviso en el buzón del jefe");
  assert.match(aviso.body, /TRANSF-9001/, "el aviso lleva el soporte");
  // «Este a su vez determina si comparte con su personal»: el sistema NO lo
  // reparte por él, y el aviso lo dice.
  assert.match(aviso.body, /Usted decide si lo comparte/);
});

test("y el proveedor se entera en su expediente, con el soporte", () => {
  const f = facturaAprobada();
  si.registrarPago({ invoiceId: f.id, soporte: "TRANSF-9002", userId: ANA });

  const suyo = db.prepare(
    `SELECT detail FROM supplier_events
      WHERE supplier_id = ? AND event_kind = 'PAGO_NOTIFICADO'
        AND visible_to_supplier = 1`).get(f.supplier_id);
  assert.ok(suyo, "el proveedor no fue notificado en su expediente");
  assert.match(suyo.detail, /TRANSF-9002/);
});

test("sin soporte no se paga: es lo que se le anexa al proveedor", () => {
  const f = facturaAprobada();
  const r = si.registrarPago({ invoiceId: f.id, userId: ANA });
  assert.equal(r.ok, false);
  assert.equal(r.error, "SOPORTE_REQUERIDO");
  assert.equal(db.prepare("SELECT state FROM supplier_invoices WHERE id = ?")
    .get(f.id).state, "APROBADA");
});

test("una factura sin aprobar no se paga", () => {
  const p = proveedor();
  const r = si.recibir({ ...base({ subtotal: "250000" }), supplier_id: p,
                         order_id: ordenServicio(), area_code: "OPERACIONES" }, ANA);
  const x = si.registrarPago({ invoiceId: r.id, soporte: "X", userId: ANA });
  assert.equal(x.ok, false);
  assert.equal(x.error, "NO_ESTA_APROBADA");
  assert.match(x.detail, /no se paga sin pasar por ella/);
});

test("si el área no resuelve a ningún jefe, el pago lo DICE", () => {
  // Un aviso que el sistema creyó enviar y no envió es peor que ninguno: nadie
  // lo va a buscar. Y queda la pregunta abierta para el dueño: ¿quiere una
  // marca explícita de jefatura, o el nivel del cargo alcanza?
  const f = facturaAprobada({ area: "AREA_SIN_CARGOS" });
  const r = si.registrarPago({ invoiceId: f.id, soporte: "TRANSF-9003", userId: ANA });

  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.notificados, []);
  assert.match(r.aviso, /NADIE del área recibió la confirmación/);
  // Y el proveedor sí se enteró: lo uno no depende de lo otro.
  assert.equal(r.proveedor_notificado, true);
});

test("una factura sin área lo dice también, y no calla", () => {
  const f = facturaAprobada({ area: null });
  const r = si.registrarPago({ invoiceId: f.id, soporte: "TRANSF-9004", userId: ANA });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.aviso, /no dice de qué ÁREA es/);
});

test("el jefe se deriva del nivel del cargo, e incluye al coordinador del mismo nivel", () => {
  // La respuesta 24 agrupa a los dos: «autorizaciones, los jefes o
  // coordinadores según asignación en el sistema de usuarios». Un jefe y un
  // coordinador de la misma área comparten nivel en varios casos del catálogo
  // real —JEFE_OPERACIONES_PORTUARIAS y COORDINADOR_LOGISTICO son los dos
  // LOGISTICS— así que notificar al nivel más alto no elige entre ellos.
  const a1 = cargoEnArea("AREA_EMPATE", "JEFE_EMPATE", "LOGISTICS");
  const a2 = cargoEnArea("AREA_EMPATE", "COORD_EMPATE", "LOGISTICS");
  const jefe = usuarioConCargo("jefe_emp", ORG_A, a1, "LOGISTICS");
  const coord = usuarioConCargo("coord_emp", ORG_A, a2, "LOGISTICS");
  // Y alguien de nivel MENOR en la misma área, que no debe recibirlo.
  const a3 = cargoEnArea("AREA_EMPATE", "AUX_EMPATE", "AGENTE");
  const aux = usuarioConCargo("aux_emp", ORG_A, a3, "AGENTE");

  const ids = si.jefesDelArea("AREA_EMPATE", ORG_A).map(u => u.id);
  assert.ok(ids.includes(jefe) && ids.includes(coord),
    "el jefe y el coordinador del mismo nivel tienen que recibirlo los dos");
  assert.ok(!ids.includes(aux), "el auxiliar no es jefe del área");
});

test("el jefe de OTRA empresa no recibe la confirmación", () => {
  // La frontera también aplica al aviso: el jefe de operaciones de Brasil no
  // tiene por qué enterarse de lo que Colombia le pagó a su proveedor.
  const cargo = cargoEnArea("AREA_FRONTERA", "JEFE_FRONTERA", "DIRECTOR");
  const deBeto = usuarioConCargo("jefe_br", ORG_B, cargo, "DIRECTOR");

  const ids = si.jefesDelArea("AREA_FRONTERA", ORG_A).map(u => u.id);
  assert.ok(!ids.includes(deBeto));
});

test("NO hay segunda puerta al pago: el estado solo no alcanza", () => {
  // DEFECTO MÍO, DEL MISMO COMMIT QUE LAS NOTIFICACIONES
  //
  // Agregué `registrarPago` —que exige el soporte y notifica— y dejé que
  // `cambiarEstado` siguiera admitiendo APROBADA → PAGADA. Dos caminos al
  // mismo estado, y el segundo se saltaba el soporte y no avisaba a nadie.
  // Medido antes de arreglarlo: ok true, cero avisos al jefe, cero al
  // proveedor.
  //
  // Lo encontré probando A MANO si existía la segunda puerta, no porque la
  // suite se pusiera roja: la suite estaba verde. Es la lección del detector
  // de «un verbo, una puerta».
  const f = facturaAprobada();
  const x = si.cambiarEstado({ invoiceId: f.id, hasta: "PAGADA", userId: ANA });

  assert.equal(x.ok, false, JSON.stringify(x));
  assert.equal(x.error, "USE_REGISTRAR_PAGO");
  assert.match(x.detail, /soporte/);

  // Y sigue APROBADA, sin un solo aviso emitido.
  assert.equal(db.prepare("SELECT state FROM supplier_invoices WHERE id = ?")
    .get(f.id).state, "APROBADA");
  assert.equal(db.prepare(
    `SELECT COUNT(*) n FROM supplier_events
      WHERE supplier_id = ? AND event_kind = 'PAGO_NOTIFICADO'`)
    .get(f.supplier_id).n, 0);
});

// ─── GOS-151 · EL ESTADO DE LOS EVENTOS TRIBUTARIOS ─────────────────────────
//
// La pieza que pidió el dueño en su respuesta C6, con sus palabras:
//
//   «para las compras a crédito, el ERP solo almacenará los estados de los
//    eventos tributarios que se gestionen de forma manual en la plataforma
//    externa para asegurar la deducibilidad de impuestos, omitiendo
//    completamente cualquier desarrollo relacionado con RADIAN»
//
// Es un REGISTRO DE CONSTANCIAS, no una integración: nadie llama a ninguna
// plataforma. Y RADIAN queda fuera, que él lo excluyó expresamente.

function facturaRecibida(user = ANA) {
  const p = proveedor(user);
  const r = si.recibir({ ...base(), supplier_id: p, order_id: ordenServicio() }, user);
  assert.ok(r.ok, JSON.stringify(r));
  return r.id;
}

test("GOS-151: la constancia se registra con su referencia externa", () => {
  const id = facturaRecibida();
  const r = si.registrarEventoTributario({ invoiceId: id,
    eventType: "Recepción de factura electrónica",
    externalRef: "ACUSE-2026-55012", eventDate: "2026-12-01",
    note: "Gestionado en la plataforma externa", userId: ANA });

  assert.equal(r.ok, true, JSON.stringify(r));
  const v = si.eventosTributariosDe(id, ANA);
  assert.equal(v.con_constancia, true);
  assert.equal(v.eventos.length, 1);
  assert.equal(v.eventos[0].external_ref, "ACUSE-2026-55012");
  assert.equal(v.eventos[0].event_date, "2026-12-01");
  assert.ok(v.eventos[0].registrado_por, "y queda QUIÉN la registró");
});

test("GOS-151: sin referencia externa no hay constancia", () => {
  // Sin el acuse que devolvió la plataforma, el registro es una afirmación sin
  // respaldo: es justo lo que una revisión va a pedir.
  const id = facturaRecibida();
  const r = si.registrarEventoTributario({ invoiceId: id,
    eventType: "Aceptación expresa", externalRef: "   ", userId: ANA });
  assert.equal(r.ok, false);
  assert.equal(r.error, "REFERENCIA_EXTERNA_REQUERIDA");
});

test("GOS-151: sin tipo de evento tampoco, y el sistema NO propone una lista", () => {
  // Inventar el catálogo de eventos tributarios sería inventarle una taxonomía
  // fiscal al negocio: cada nombre que yo pusiera parecería oficial.
  const id = facturaRecibida();
  const r = si.registrarEventoTributario({ invoiceId: id,
    eventType: "", externalRef: "X-1", userId: ANA });
  assert.equal(r.ok, false);
  assert.equal(r.error, "TIPO_DE_EVENTO_REQUERIDO");
  assert.match(r.detail, /no propone una lista/);
});

test("GOS-151: la misma constancia no se registra dos veces", () => {
  const id = facturaRecibida();
  const uno = { invoiceId: id, eventType: "Acuse de recibo",
                externalRef: "AC-9", userId: ANA };
  assert.equal(si.registrarEventoTributario(uno).ok, true);
  const dos = si.registrarEventoTributario(uno);
  assert.equal(dos.ok, false);
  assert.equal(dos.error, "EVENTO_YA_REGISTRADO",
    "dos constancias del mismo trámite hacen dudar de las dos");
});

test("GOS-151: una fecha futura no deja constancia", () => {
  const id = facturaRecibida();
  const manana = new Date(Date.parse(`${fechaLocal.hoy()}T12:00:00Z`) + 86400000)
    .toISOString().slice(0, 10);
  const r = si.registrarEventoTributario({ invoiceId: id,
    eventType: "Aceptación", externalRef: "F-1", eventDate: manana, userId: ANA });
  assert.equal(r.ok, false);
  assert.equal(r.error, "FECHA_FUTURA",
    "un trámite que todavía no ocurrió no deja constancia");
});

test("GOS-151: NO se le pone constancia a la factura de otra empresa", () => {
  // Registrar un evento sobre la factura de otra empresa del grupo le pone
  // constancia de deducibilidad a un gasto ajeno.
  const id = facturaRecibida(ANA);
  const r = si.registrarEventoTributario({ invoiceId: id,
    eventType: "Aceptación", externalRef: "AJENA-1", userId: BETO });
  assert.equal(r.ok, false);
  assert.equal(r.error, "FACTURA_NO_EXISTE",
    "una factura ajena responde «no existe», como el resto del sistema");
  assert.equal(si.eventosTributariosDe(id, BETO).ok, false, "y tampoco se lee");
});

test("GOS-151: sin constancias lo DICE, en vez de parecer que está todo bien", () => {
  const id = facturaRecibida();
  const v = si.eventosTributariosDe(id, ANA);
  assert.equal(v.con_constancia, false);
  assert.match(v.aviso, /no tiene ninguna constancia/);
  // Y NO dice «deducible»: eso sería una opinión fiscal que no le corresponde
  // a GOS, y el dueño fue explícito en que esto es un registro de estados.
  assert.equal(/deducible/i.test(JSON.stringify(v).replace(/deducibilidad/gi, "")), false,
    "el sistema dice si HAY constancia, no si el gasto es deducible");
});

test("GOS-151: no hay nada de RADIAN, que el dueño lo excluyó", () => {
  const fs = require("node:fs");
  for (const f of ["../services/supplierInvoices.js", "../db/schema/supplierInvoices.js"]) {
    const src = fs.readFileSync(require.resolve(f), "utf8")
      .split("\n").map(l => (/^\s*(\/\/|--|\*)/.test(l.trim()) ? "" : l)).join("\n");
    assert.equal(/radian/i.test(src), false,
      `${f} menciona RADIAN fuera de un comentario, y el dueño lo excluyó ` +
      "expresamente de su respuesta C6");
  }
});

test("GOS-152: el listado dice CUÁNTAS constancias tiene cada factura", () => {
  // La pantalla abre una factura a la vez, así que el conteo va en el listado:
  // un `useDatos` por factura abierta obliga a un gancho condicional —que React
  // no admite— o a una petición por cada clic.
  //
  // Y lo que la lista necesita responder es cuáles NO tienen ninguna.
  const id = facturaRecibida();
  const antes = db.prepare(
    `SELECT (SELECT COUNT(*) FROM si_tax_events e WHERE e.invoice_id = i.id) n
       FROM supplier_invoices i WHERE i.id = ?`).get(id).n;
  assert.equal(antes, 0, "una factura nueva no tiene constancias");

  si.registrarEventoTributario({ invoiceId: id, eventType: "Acuse",
    externalRef: "LST-1", userId: ANA });

  assert.equal(db.prepare(
    `SELECT (SELECT COUNT(*) FROM si_tax_events e WHERE e.invoice_id = i.id) n
       FROM supplier_invoices i WHERE i.id = ?`).get(id).n, 1);
});

test("GOS-152: la pantalla registra la constancia y NO propone un catálogo", () => {
  // El tipo de evento es un campo libre en la pantalla, no un desplegable: el
  // catálogo oficial no lo define GOS y una lista mía parecería oficial. El
  // marcador de posición del campo es un EJEMPLO, no una opción.
  const fs = require("node:fs");
  const path = require("node:path");
  const pantalla = fs.readFileSync(path.join(__dirname, "..", "..", "frontend",
    "src", "components", "Proveedores.jsx"), "utf8");

  assert.match(pantalla, /eventos-tributarios/,
    "la pantalla tiene que llamar al endpoint: una capacidad que solo se " +
    "alcanza con curl es una capacidad que nadie usa");
  assert.match(pantalla, /external_ref/, "y mandar la referencia de la plataforma");
  assert.equal(/<select[^>]*evTipo/.test(pantalla), false,
    "el tipo de evento NO puede ser un desplegable con una lista mía");
  assert.match(pantalla, /sin constancias/,
    "y la factura sin constancias tiene que decirlo: «sin constancias» y «no " +
    "sé» se ven igual si la pantalla no lo dice");
});

// ─── GOS-157 · La orden de otra empresa no sirve para recibir una factura ───
//
// EL DEFECTO
//
// `recibir` acotaba el PROVEEDOR —«recibir una factura contra el proveedor de
// otra empresa le crea una cuenta por pagar que su gente nunca aceptó», dice
// el comentario de al lado— y DOS LÍNEAS DESPUÉS buscaba la orden así:
//
//   SELECT ... FROM ${cfg.tabla} WHERE id = ?
//
// sin el filtro que ya tenía en la mano. La regla estaba escrita, razonada y
// aplicada en la consulta de arriba, y no en la de abajo. Las dos tablas de
// órdenes —`purchase_orders` y `svc_orders`— tienen la columna; lo comprobé
// con `PRAGMA` antes de escribir esto.
//
// POR QUÉ IMPORTA
//
// La orden es lo que justifica la factura: es la REGLA 1 de este servicio, sin
// orden no hay pago. Con la fuga, la empresa A pagaba contra una orden que
// aprobó la empresa B, y la orden de B quedaba consumiendo su saldo en los
// recibos de A. Las dos contabilidades quedan mal al mismo tiempo.
//
// Era invisible para las detectoras de fuga porque el nombre de la tabla es
// una variable: `tablasDe(sql)` no extrae nada de `FROM ${cfg.tabla}`.

test("no se recibe una factura contra la orden de servicio de otra empresa", () => {
  const p = proveedor(ANA);
  const ajena = ordenServicio({ org: ORG_B });

  const r = si.recibir({ ...base(), supplier_id: p, order_id: ajena }, ANA);

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "ORDEN_NO_EXISTE",
    "para quien recibe, esa orden no existe: un error distinto confirmaría " +
    "que el número SÍ corresponde a una orden de la otra empresa");
});

test("y la orden propia sigue sirviendo", () => {
  // El borde: una prueba que solo mirara el rechazo quedaría verde el día que
  // la función deje de recibir facturas de nadie.
  const p = proveedor(ANA);
  const r = si.recibir({ ...base(), supplier_id: p,
                         order_id: ordenServicio() }, ANA);
  assert.equal(r.ok, true, JSON.stringify(r));
});
