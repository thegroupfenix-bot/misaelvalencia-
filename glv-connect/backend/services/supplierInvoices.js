"use strict";
// GOS-88 · La factura del proveedor: sin orden no hay pago, y el umbral decide
// el camino.
//
// LAS DOS REGLAS SON DEL DUEÑO (respuesta 3), y las dos tienen dientes:
//
// > «Toda factura debe tener una orden de compra o servicio emitida. Sin esta
// >  no se hacen pagos, despacho, soportes de la norma.»
//
// > «Las facturas deben revisarse antes de pagar saldos, esto con facturas
// >  mayores a 200.000 pesos colombianos o equivalente en dólares. Para saldos
// >  menores deben cargarse y se manejan por caja menor.»
//
// Y la respuesta 11 explica POR QUÉ la vigencia de la orden importa: «cuenta de
// cobro con orden de servicio vencida debe solicitar orden actualizada, así
// evitamos que nos envíen facturas dobles por el mismo servicio».

const db = require("../db/database");
const tenant = require("./tenantScope");
const M = require("./money");
const fecha = require("../utils/fechaLocal");

const filtroDeUsuario = tenant.filtroDeUsuario;

const TIPOS_ORDEN = ["COMPRA", "SERVICIO"];

const ESTADOS = {
  RECIBIDA:    ["EN_REVISION", "RECHAZADA"],
  EN_REVISION: ["APROBADA", "RECHAZADA"],
  APROBADA:    ["PAGADA", "RECHAZADA"],
  PAGADA:      [],
  RECHAZADA:   [],
};

// ─── De dónde sale la orden de cada tipo ────────────────────────────────────
//
// Son dos tablas distintas porque son dos cosas distintas: la orden de COMPRA
// trae mercancía y se cierra cuando llega; la de SERVICIO no trae mercancía y
// se cierra cuando alguien acepta que se prestó.
//
// `purchase_orders` SE CREA DENTRO DE `routes/procurement.js`, con un `db.exec`
// al requerir el archivo de ruta. Por eso esta tabla no tiene llave foránea a
// la orden: al cargar el esquema esa tabla todavía no existe, y una llave a
// algo inexistente hace que toda alta reviente con «no such table» —lo medí
// hoy con `supplier_applications`, que estaba igual—.
//
// Son DIECINUEVE tablas en esa situación, en cuatro archivos de ruta. Está
// anotado en docs/COLA_DE_TRABAJO.md con su trinquete: no es algo que se
// arregle dentro del commit de otra cosa.
//
// Mientras eso siga así, la comprobación de que la orden existe vive ACÁ, con
// prueba. Una comprobación en el servicio es más débil que una llave foránea
// —una carga de datos la salta— y queda dicho en lugar de disimulado.
const ORDENES = {
  COMPRA:   { tabla: "purchase_orders", vigencia: null,
              estado: "status", vivos: ["approved", "partially_received", "received"] },
  SERVICIO: { tabla: "svc_orders", vigencia: "service_to",
              estado: "status", vivos: ["APROBADA", "PRESTADA"] },
};

function existeTabla(nombre) {
  return !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(nombre);
}

// ─── El techo, leído de donde ya vive ───────────────────────────────────────
//
// `cj_expense_rules` es la frontera de la caja menor, y el dueño la puso como
// el MISMO umbral de esta factura: por encima revisión, por debajo caja menor.
// Leerla de ahí es lo que impide que haya dos verdades del mismo número.
//
// Si no hay regla para esa moneda, NO se adivina un techo: se devuelve nulo y
// quien llama decide qué hacer con eso. Un techo inventado haría que el sistema
// rechace un pago citando una política que nadie fijó, y es el motivo que
// `services/cashDocuments.js` ya tenía escrito para dejar la tabla vacía.
function techoDeCajaMenor(organizationId, currency) {
  const r = db.prepare(`SELECT max_amount, note FROM cj_expense_rules
     WHERE organization_id IS ? AND expense_category = '*' AND currency = ?
       AND active = 1`).get(organizationId ?? null, currency);
  if (r?.max_amount == null) return null;
  return { minor: M.toMinor(M.fromDecimal(String(r.max_amount), currency)),
           nota: r.note || null };
}

function organizacionDe(userId) {
  if (!userId) return tenant.organizacionFundadora();
  return tenant.organizationOf({ id: userId })?.organizationId
      ?? tenant.organizacionFundadora();
}

// ─── Recibir una factura ────────────────────────────────────────────────────

function recibir(b = {}, userId = null) {
  const falta = ["supplier_id", "supplier_number", "issue_date", "currency",
                 "order_kind", "order_id"].filter(c => !b[c]);
  if (falta.length) {
    return { ok: false, error: "CAMPOS_REQUERIDOS", fields: falta,
             detail: "La orden —de compra o de servicio— es obligatoria: sin " +
                     "ella no se hacen pagos ni despacho." };
  }
  if (!TIPOS_ORDEN.includes(b.order_kind)) {
    return { ok: false, error: "TIPO_DE_ORDEN_INVALIDO", valid: TIPOS_ORDEN };
  }

  const org = organizacionDe(userId);
  const f = filtroDeUsuario(userId);

  // El proveedor tiene que ser de la empresa de quien recibe. Recibir una
  // factura contra el proveedor de otra empresa del grupo le crea una cuenta
  // por pagar que su gente nunca aceptó.
  const prov = db.prepare(
    `SELECT id, supplier_code, activation FROM suppliers
      WHERE id = ? AND ${f.sql}`).get(b.supplier_id, ...f.params);
  if (!prov) return { ok: false, error: "PROVEEDOR_NO_EXISTE" };

  // ─── REGLA 1 · SIN ORDEN NO HAY PAGO ──────────────────────────────────────
  const cfg = ORDENES[b.order_kind];
  if (!existeTabla(cfg.tabla)) {
    // Se dice, no se disimula: la tabla de órdenes de compra se crea dentro de
    // un archivo de ruta, así que puede no existir según qué se haya montado.
    return { ok: false, error: "ORDENES_NO_DISPONIBLES", tabla: cfg.tabla,
             detail: `La tabla ${cfg.tabla} no existe en esta base. No se ` +
                     `puede comprobar la orden, y sin comprobarla no se recibe ` +
                     `la factura.` };
  }

  const cols = ["id", cfg.estado, ...(cfg.vigencia ? [cfg.vigencia] : [])].join(", ");
  const orden = db.prepare(`SELECT ${cols} FROM ${cfg.tabla} WHERE id = ?`)
    .get(b.order_id);
  if (!orden) {
    return { ok: false, error: "ORDEN_NO_EXISTE",
             order_kind: b.order_kind, order_id: b.order_id,
             detail: "Toda factura debe tener una orden emitida. Sin orden no " +
                     "se hacen pagos, despacho ni soportes." };
  }

  // ─── REGLA 2 · LA ORDEN VENCIDA NO SE PROCESA ─────────────────────────────
  //
  // «Si está vencida no la procesarán. Cuenta de cobro con orden de servicio
  //  vencida debe solicitar orden actualizada, así evitamos que nos envíen
  //  facturas dobles por el mismo servicio.»
  //
  // La fecha se compara contra el día de la OPERACIÓN y no contra `new Date()`:
  // el servidor corre en UTC y la operación en UTC−5, así que entre las 19:00 y
  // la medianoche de Bogotá una orden que vence hoy se apagaría cinco horas
  // antes. Es el defecto que este repositorio cerró en diez sitios.
  let vigenciaOrden = null;
  if (cfg.vigencia && orden[cfg.vigencia]) {
    vigenciaOrden = String(orden[cfg.vigencia]).slice(0, 10);
    if (vigenciaOrden < fecha.hoy()) {
      return { ok: false, error: "ORDEN_VENCIDA",
               order_id: b.order_id, valid_until: vigenciaOrden,
               detail: `La orden venció el ${vigenciaOrden}. Solicite una orden ` +
                       `actualizada: procesar contra una orden vencida es como ` +
                       `se cobra dos veces el mismo servicio.` };
    }
  }

  // ─── El dinero, por el motor ──────────────────────────────────────────────
  const leer = (v, nombre) => {
    if (v === undefined || v === null || v === "") return 0;
    try { return M.toMinor(M.fromDecimal(String(v), b.currency)); }
    catch { return null; }
  };
  const subtotal = leer(b.subtotal, "subtotal");
  const taxes = leer(b.taxes, "taxes");
  const deducciones = leer(b.deductions, "deductions");
  if ([subtotal, taxes, deducciones].some(v => v === null)) {
    return { ok: false, error: "IMPORTE_ILEGIBLE",
             detail: "Los importes se leen con la convención de la moneda. " +
                     `"1.500" en pesos son mil quinientos, no uno y medio.` };
  }
  // El total se CALCULA, no se recibe: es el defecto 33 de la auditoría, donde
  // el navegador ponía el total de un documento comercial.
  const total = subtotal + taxes - deducciones;
  if (total < 0) {
    return { ok: false, error: "TOTAL_NEGATIVO", total_minor: total,
             detail: "Las deducciones no pueden superar al subtotal más los " +
                     "impuestos: una factura de proveedor con total negativo es " +
                     "una nota crédito, y se registra como tal." };
  }

  // ─── El camino lo decide el umbral ────────────────────────────────────────
  const techo = techoDeCajaMenor(org, b.currency);
  if (!techo) {
    return { ok: false, error: "SIN_UMBRAL_CONFIGURADO", currency: b.currency,
             detail: `No hay techo de caja menor registrado para ${b.currency} ` +
                     `en esta empresa. Sin él no se puede decidir si la factura ` +
                     `va a revisión de contabilidad o a caja menor, y adivinarlo ` +
                     `sería fijar una política que nadie decidió.` };
  }
  const route = total > techo.minor ? "REVISION_CONTABILIDAD" : "CAJA_MENOR";

  let info;
  try {
    info = db.prepare(`INSERT INTO supplier_invoices
      (supplier_id, supplier_number, issue_date, currency,
       subtotal_minor, taxes_minor, deductions_minor, total_minor,
       order_kind, order_id, order_valid_until,
       route, route_threshold_minor, state, area_code,
       organization_id, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'RECIBIDA', ?,?,?)`)
      .run(prov.id, String(b.supplier_number), String(b.issue_date).slice(0, 10),
           b.currency, subtotal, taxes, deducciones, total,
           b.order_kind, b.order_id, vigenciaOrden,
           route, techo.minor, b.area_code ?? null, org, userId);
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) {
      // Acotada de verdad y no exceptuada: el índice único es
      // (supplier_id, supplier_number) y el proveedor ya pasó el filtro de
      // empresa arriba, así que sus facturas son de esta empresa por
      // construcción. Poner el filtro no cuesta nada y no hace falta marcar
      // una exención, que es lo que haría falta si el choque pudiera venir de
      // otra empresa.
      const fy = filtroDeUsuario(userId);
      const ya = db.prepare(
        `SELECT id, state FROM supplier_invoices
          WHERE supplier_id = ? AND supplier_number = ? AND ${fy.sql}`)
        .get(prov.id, String(b.supplier_number), ...fy.params);
      return { ok: false, error: "FACTURA_YA_RECIBIDA", id: ya?.id, state: ya?.state,
               detail: `La factura ${b.supplier_number} de este proveedor ya está ` +
                       `registrada. El mismo número del mismo proveedor es la misma ` +
                       `factura: es la primera defensa contra el cobro doble.` };
    }
    throw e;
  }

  return { ok: true, id: info.lastInsertRowid, route,
           total_minor: total, total: M.toDecimal(M.fromMinor(total, b.currency)),
           umbral_minor: techo.minor,
           ...(route === "CAJA_MENOR" ? { aviso:
             "Va por CAJA MENOR. Quien pague debe anexar los soportes, la " +
             "autorización escrita o el correo del jefe de área, y el documento " +
             "de autorización financiera que permite pagar por caja menor. Si el " +
             "motivo no está cubierto, hace falta un director o el representante " +
             "legal." } : { aviso:
             "Va a REVISIÓN DE CONTABILIDAD antes de pagar saldos." }) };
}

// ─── Mover el estado ────────────────────────────────────────────────────────

function cambiarEstado({ invoiceId, hasta, nota = null, userId = null }) {
  const f = filtroDeUsuario(userId);
  const fac = db.prepare(
    `SELECT id, state, route FROM supplier_invoices WHERE id = ? AND ${f.sql}`)
    .get(invoiceId, ...f.params);
  if (!fac) return { ok: false, error: "FACTURA_NO_EXISTE" };

  if (!ESTADOS[hasta]) {
    return { ok: false, error: "ESTADO_INVALIDO", valid: Object.keys(ESTADOS) };
  }
  if (!(ESTADOS[fac.state] || []).includes(hasta)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: fac.state, to: hasta,
             allowed: ESTADOS[fac.state] || [] };
  }

  // ─── GOS-89 · PAGAR NO ES UN ESTADO MÁS, Y ESTE ERA UN DEFECTO MÍO ────────
  //
  // Agregué `registrarPago` —que exige el soporte y notifica al jefe del área
  // y al proveedor— y dejé que esta función siguiera admitiendo
  // APROBADA → PAGADA. O sea DOS caminos al mismo estado, y el segundo se
  // saltaba el soporte y no avisaba a nadie. Medido antes de arreglarlo:
  //
  //   cambiarEstado -> PAGADA   { ok: true }
  //   avisos al jefe            0
  //   avisos al proveedor       0
  //
  // Dos puertas al mismo hecho es cómo una de las dos se queda sin las
  // comprobaciones de la otra, y es el defecto que este repositorio persigue
  // con el detector de «un verbo, una puerta». Lo cometí en el mismo commit
  // que las notificaciones y lo encontré probando a mano si existía la segunda
  // puerta, no porque la suite se pusiera roja: la suite estaba verde.
  //
  // `ESTADOS` conserva PAGADA porque es la verdad de la máquina —la arista
  // existe— y lo que se cierra es ESTA entrada.
  if (hasta === "PAGADA") {
    return { ok: false, error: "USE_REGISTRAR_PAGO",
             detail: "Pagar no es solo mover el estado: exige la referencia del " +
                     "soporte y notifica al jefe del área y al proveedor. Use " +
                     "POST /suppliers/invoices/:id/pago." };
  }
  // Rechazar exige motivo: es lo que se le explica al proveedor, y sin eso
  // nadie puede decir después por qué no se le pagó.
  if (hasta === "RECHAZADA" && !nota) {
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Rechazar una factura exige motivo: es lo que se le " +
                     "explica al proveedor." };
  }
  // Una factura que va a revisión no se paga sin pasar por ella. La máquina ya
  // lo impide —RECIBIDA no va a PAGADA— y queda dicho por qué existe ese paso.
  const fu = filtroDeUsuario(userId);
  db.prepare(`UPDATE supplier_invoices SET state = ?, state_note = ?,
      updated_at = ? WHERE id = ? AND ${fu.sql}`)
    .run(hasta, nota ?? null, fecha.ahora(), invoiceId, ...fu.params);

  return { ok: true, from: fac.state, to: hasta, route: fac.route };
}

// ─── GOS-89 · A QUIÉN SE LE AVISA CUANDO SE PAGA ────────────────────────────
//
// > «Contabilidad procesa, paga y envía confirmación de que ya pagó a ese
// >  proveedor al jefe del área logística; este a su vez determina si comparte
// >  con su personal. Lógico, al proveedor se le notifica del pago en la
// >  plataforma con soportes anexos.»                          (respuesta 3)
//
// Tres destinatarios, y cada uno por un canal distinto:
//
//   quien paga        lo sabe: es quien hizo la acción.
//   el jefe del ÁREA  por el buzón por persona —`authority_notices`—, que ya
//                     existe y que seis sitios del sistema usan así, algunos
//                     sin relación con autorizaciones.
//   el proveedor      por su expediente, con `visible_to_supplier = 1`, que es
//                     el canal que GOS-86 construyó para él.
//
// Y el jefe decide si lo reparte a su gente: el sistema NO lo hace por él.
// Eso está dicho en la respuesta y es una decisión, no un olvido.
//
// ─── CÓMO SE RESUELVE «EL JEFE DEL ÁREA», Y LO QUE AHÍ FALTA ────────────────
//
// El sistema sabe ÁREAS —`positions.area`— y sabe el rol de cada cargo, pero
// NADA marca quién es el jefe. Así que se deriva: los usuarios de esa área con
// el NIVEL DE ROL MÁS ALTO, que es el dato que existe.
//
// La respuesta 24 del dueño es lo que hace defendible esa derivación, porque
// agrupa a los dos: «autorizaciones, los jefes o coordinadores según
// asignación en el sistema de usuarios». Un jefe y un coordinador de la misma
// área comparten nivel en varios casos —`JEFE_OPERACIONES_PORTUARIAS` y
// `COORDINADOR_LOGISTICO` son los dos LOGISTICS— y por eso notificar a los del
// nivel más alto no elige entre ellos: los incluye.
//
// LO QUE NO HAGO: inventar un «es jefe». Si el área no resuelve a nadie, la
// respuesta lo DICE en vez de notificar al vacío, y queda la pregunta abierta:
// ¿quiere una marca explícita de jefatura en el cargo, o el nivel alcanza?
function jefesDelArea(areaCode, organizationId) {
  if (!areaCode) return [];
  const { ROLE_LEVEL } = require("../middleware/rbac");

  const candidatos = db.prepare(`SELECT u.id, u.name, u.username, u.role
      FROM users u
      JOIN positions p ON p.id = u.position_id
     WHERE p.area = ? AND u.active = 1 AND u.organization_id IS ?`)
    .all(areaCode, organizationId ?? null);
  if (!candidatos.length) return [];

  const nivel = (u) => ROLE_LEVEL[u.role] || 0;
  const tope = Math.max(...candidatos.map(nivel));
  return candidatos.filter(u => nivel(u) === tope);
}

// ─── Registrar el pago, y avisar ────────────────────────────────────────────
//
// Es un paso aparte de `cambiarEstado` porque el pago no es solo un estado: es
// el momento en que se avisa, y avisar tiene destinatarios que hay que
// resolver. Mezclarlo con la máquina de estados escondería que puede fallar en
// resolver a quién avisar.
function registrarPago({ invoiceId, soporte = null, userId = null }) {
  // El filtro va con ALIAS: esta consulta une dos tablas que las DOS tienen
  // `organization_id`, así que un filtro sin alias es ambiguo y SQLite lo
  // rechaza con «ambiguous column name». Para eso el ayudante recibe el alias.
  const f = filtroDeUsuario(userId, "i");
  const fac = db.prepare(
    `SELECT i.*, s.supplier_code FROM supplier_invoices i
       JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.id = ? AND ${f.sql}`).get(invoiceId, ...f.params);
  if (!fac) return { ok: false, error: "FACTURA_NO_EXISTE" };

  if (fac.state !== "APROBADA") {
    return { ok: false, error: "NO_ESTA_APROBADA", state: fac.state,
             detail: `Solo se paga una factura APROBADA, y esta está en ` +
                     `${fac.state}. Una factura que va a revisión no se paga ` +
                     `sin pasar por ella.` };
  }

  // El soporte del pago no es opcional: es lo que se le anexa al proveedor.
  if (!soporte) {
    return { ok: false, error: "SOPORTE_REQUERIDO",
             detail: "El pago se le notifica al proveedor CON SOPORTES ANEXOS. " +
                     "Sin la referencia del soporte no hay qué anexarle." };
  }

  const jefes = jefesDelArea(fac.area_code, fac.organization_id);

  db.transaction(() => {
    const fu = filtroDeUsuario(userId);
    db.prepare(`UPDATE supplier_invoices SET state = 'PAGADA', state_note = ?,
        updated_at = ? WHERE id = ? AND ${fu.sql}`)
      .run(`Pago con soporte ${soporte}`, fecha.ahora(), invoiceId, ...fu.params);

    // Al jefe del área, por el buzón que ya existe.
    const avisa = db.prepare(`INSERT INTO authority_notices
      (user_id, notice_kind, title, body) VALUES (?,?,?,?)`);
    for (const j of jefes) {
      avisa.run(j.id, "PROVEEDOR_FACTURA_PAGADA",
        `Pagada la factura ${fac.supplier_number} de ${fac.supplier_code}`,
        `Contabilidad pagó la factura ${fac.supplier_number}. Soporte: ` +
        `${soporte}. Usted decide si lo comparte con su personal.`);
    }

    // Y al proveedor, en su expediente, que es su canal.
    db.prepare(`INSERT INTO supplier_events
      (supplier_id, event_kind, detail, visible_to_supplier, user_id)
      VALUES (?,?,?,1,?)`).run(fac.supplier_id, "PAGO_NOTIFICADO",
      `Factura ${fac.supplier_number} pagada. Soporte: ${soporte}.`, userId);
  })();

  return { ok: true, state: "PAGADA",
           notificados: jefes.map(j => ({ id: j.id, name: j.name || j.username })),
           proveedor_notificado: true,
           // Si el área no resuelve a nadie, se DICE. Un aviso que el sistema
           // creyó enviar y no envió es peor que ninguno: nadie lo va a buscar.
           ...(jefes.length ? {} : { aviso:
             fac.area_code
               ? `El pago quedó registrado y el proveedor fue notificado, pero ` +
                 `el área "${fac.area_code}" no resuelve a ningún jefe activo ` +
                 `en esta empresa: NADIE del área recibió la confirmación. ` +
                 `Asigne el cargo en el sistema de usuarios.`
               : `El pago quedó registrado y el proveedor fue notificado, pero ` +
                 `esta factura no dice de qué ÁREA es, así que no hay jefe a ` +
                 `quien confirmarle. Regístrela con su área.` }) };
}

module.exports = { TIPOS_ORDEN, ESTADOS, ORDENES, recibir, cambiarEstado,
                   techoDeCajaMenor, jefesDelArea, registrarPago };
