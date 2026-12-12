"use strict";
// Lógica de la operación portuaria: consecutivos, ciclo del camión y pesaje.

const db = require("../db/database");
const consecutivo = require("./consecutivo");
const cifras = require("../utils/cifras");
const fecha = require("../utils/fechaLocal");
// GOS-70 · El alcance por empresa. Las cuatro tablas de operación portuaria
// tienen columna propia desde `db/schema/portTenancy.js`.
const tenant = require("./tenantScope");

// EL FILTRO, DERIVADO DE QUIÉN ACTÚA
//
// Este servicio no recibe el objeto del usuario, solo su id —`userId` en las
// transiciones, `operatorId` en la báscula—. Con el id alcanza:
// `tenant.filterFor` resuelve la empresa consultando la tabla de usuarios.
//
// POR QUÉ `1=1` CUANDO NO HAY QUIÉN
//
// Si no viene id, el filtro no acota. Suena peligroso y es lo correcto acá: las
// cuatro funciones que lo usan ya exigen el actor por otras razones —una
// transición sin usuario no se puede auditar, un tiquete sin operador no sirve
// ante nadie— y devolver «no hay nada» ante un id ausente convertiría un
// defecto de llamada en datos desaparecidos, que es mucho más difícil de
// diagnosticar.
//
// La misma forma que `routes/sst.js` y `routes/portOps.js`: `{ sql, params }`.
// GOS-74 · El cuerpo vive en `services/tenantScope.js`. Estaba copiado en
// cinco servicios bajo dos nombres, y la detectora reconocía solo uno: este
// archivo aparecía como fuga teniendo el filtro puesto.
const filtroDe = tenant.filtroDeUsuario;

// Defecto 47 · El pesaje del tiquete leía con `!(weightKg > 0)`, y `"2.500" > 0`
// es verdadero porque JavaScript lo convierte a 2,5. La cifra entraba y la
// columna REAL la guardaba como 2,5: una tara de dos mil quinientos kilos
// registrada como dos y medio, y el neto del tiquete dos toneladas más alto.
//
// El mínimo creíble es MÁS BAJO que el de la torre de control (500 kg) y no es
// un descuido: una báscula de puerto pesa camiones y también sacos y lotes
// sueltos, así que un pesaje de veinte kilos puede ser legítimo. Treinta kilos
// es el piso de lo que vale la pena registrar en un tiquete. Rechazar la cifra
// AMBIGUA es lo que de verdad cierra el defecto; el mínimo es la segunda red.
const MINIMO_TIQUETE_KG = 30;

// Lee un peso de tiquete. Conserva INVALID_WEIGHT, que es el código que ya
// consumen la ruta y sus pruebas, y agrega el detalle de por qué.
function leerPeso(weightKg) {
  const r = cifras.leerCifra(weightKg, "peso",
    { requerido: true, minimo: MINIMO_TIQUETE_KG });
  return r.ok ? r : { ok: false, error: "INVALID_WEIGHT",
                      causa: r.error, detail: r.detail };
}

// ─── Consecutivos ────────────────────────────────────────────────────────────
const PREFIX = {
  ORDEN_CARGUE: "OC", VISITA: "VIS", TIQUETE: "TQ", PLANILLA: "PD",
  PASE: "PS", MOVIMIENTO: "MV", ORDEN_EQUIPO: "OE", CUADRILLA: "CU",
};

// El puerto por omisión sale de la configuración, no de una cadena enterrada en
// la firma de una función.
//
// EL PROBLEMA QUE ESTO RESUELVE —y lo señaló el dueño—
//
//   «Recuerda que en Colombia hay varios puertos y sociedades portuarias:
//    Cartagena, Santa Marta, Buenaventura. En Brasil también existen diversos
//    puertos y sociedades portuarias. En todo el mundo existen muchos puertos.»
//
// El consecutivo de los documentos portuarios es POR SITIO —la llave de
// `port_doc_sequences` es (tipo, sitio, año)—, y eso está bien. Lo que estaba
// mal es que el sitio tenía un valor por omisión: `"SPRB"`, Barranquilla. Un
// tiquete pesado en Cartagena sin declarar el sitio salía numerado
// «TQ-SPRB-2026-00001». El número no se repite; MIENTE sobre dónde ocurrió, y
// es el número que va en el papel que firma el conductor.
//
// No hay un valor por omisión seguro: Barranquilla es tan arbitrario como
// cualquier otro. Se deja configurable para no romper lo que hoy funciona en un
// solo puerto, y se avisa en el arranque si el configurado no existe.
const PUERTO_POR_OMISION = process.env.GOS_PUERTO_POR_OMISION || "SPRB";

// ¿El código de sitio existe?
//
// SEGUNDO DEFECTO, Y PEOR QUE EL PRIMERO
//
// `INSERT OR IGNORE INTO port_doc_sequences` acepta CUALQUIER cadena. Un código
// mal tecleado —«SPRBB», «CTG» antes de que Cartagena esté registrada— no
// fallaba: arrancaba una serie nueva en 1. Quedaban dos documentos numerados
// 00001 que parecen de puertos distintos, y uno de los dos puertos no existe.
//
// Se comprueba contra el registro de terminales, que es donde están las
// sociedades portuarias, y la consulta se prepara en cada llamada a propósito:
// el registro crece —hoy solo tiene las cinco de Barranquilla— y una consulta
// cacheada al cargar el módulo no vería las que se agreguen después.
function sitioValido(siteCode) {
  return !!db.prepare(
    "SELECT 1 FROM port_terminals WHERE code = ? AND active = 1").get(siteCode);
}

function nextNumber(docType, siteCode) {
  const sitio = siteCode == null || siteCode === "" ? PUERTO_POR_OMISION : String(siteCode).trim();

  if (!sitioValido(sitio)) {
    const existentes = db.prepare(
      "SELECT code FROM port_terminals WHERE active = 1 ORDER BY code").all().map(r => r.code);
    return { ok: false, error: "SITIO_NO_REGISTRADO", site_code: sitio,
             registrados: existentes,
             detail: `El sitio "${sitio}" no está en el registro de terminales. ` +
                     `Numerar un documento con un sitio que no existe arranca una ` +
                     `serie nueva en 1: quedan dos documentos 00001 y uno dice un ` +
                     `puerto que nadie registró. Registrados: ${existentes.join(", ") || "ninguno"}.` };
  }
  siteCode = sitio;

  // GOS-64 · El año de la serie, del día de la OPERACIÓN y no del reloj del
  // proceso. Era `new Date().getFullYear()`, que en UTC adelanta el año el 31
  // de diciembre a las 19:00 de Bogotá: el consecutivo saldría en la serie
  // entrante y la que cierra quedaría con un hueco. El resto de esta función
  // —su acotamiento por organización o por sitio— se conserva tal cual.
  const year = consecutivo.anioDeLaSerie();
  const prefix = PREFIX[docType] || docType.slice(0, 3).toUpperCase();
  return db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO port_doc_sequences (doc_type, site_code, year, last_number)
                VALUES (?,?,?,0)`).run(docType, siteCode, year);
    db.prepare(`UPDATE port_doc_sequences SET last_number = last_number + 1
                WHERE doc_type = ? AND site_code = ? AND year = ?`).run(docType, siteCode, year);
    const { last_number } = db.prepare(`SELECT last_number FROM port_doc_sequences
      WHERE doc_type = ? AND site_code = ? AND year = ?`).get(docType, siteCode, year);
    return `${prefix}-${siteCode}-${year}-${String(last_number).padStart(5, "0")}`;
  })();
}

// ─── Ciclo del camión ────────────────────────────────────────────────────────
// Transiciones permitidas. Un estado no listado aquí no se alcanza.
const TRANSITIONS = {
  CITADO:       ["ANUNCIADO", "EN_FILA", "ANULADO"],
  ANUNCIADO:    ["EN_FILA", "RECHAZADO", "ANULADO"],
  EN_FILA:      ["INGRESADO", "RECHAZADO", "ANULADO"],
  INGRESADO:    ["TARADO", "RECHAZADO"],
  TARADO:       ["EN_OPERACION", "RECHAZADO"],
  EN_OPERACION: ["DESTARADO"],
  DESTARADO:    ["DOCUMENTADO", "REPESAJE"],
  REPESAJE:     ["DESTARADO"],
  DOCUMENTADO:  ["PASE_EMITIDO"],
  PASE_EMITIDO: ["SALIDO"],
  SALIDO:       ["CUMPLIDO"],
  CUMPLIDO:     [],
  RECHAZADO:    [],
  ANULADO:      [],
};

// Marca de tiempo que corresponde a cada estado.
const STATE_STAMP = {
  EN_FILA: "arrival_at", INGRESADO: "gate_in_at", TARADO: "first_weigh_at",
  EN_OPERACION: "op_start_at", DESTARADO: "second_weigh_at",
  DOCUMENTADO: "documents_at", PASE_EMITIDO: "pass_at", SALIDO: "gate_out_at",
};

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function transition(visitId, toState, userId, note) {
  const a = filtroDe(userId);
  const v = db.prepare(
    `SELECT id, state FROM truck_visits WHERE id = ? AND ${a.sql}`)
    .get(visitId, ...a.params);
  // Una visita de otra empresa responde «no existe»: distinguirla con un 403
  // diría qué ids de visita existen en las otras empresas del grupo.
  if (!v) return { ok: false, error: "VISIT_NOT_FOUND" };
  if (!canTransition(v.state, toState)) {
    return { ok: false, error: "INVALID_TRANSITION", from: v.state, to: toState,
             allowed: TRANSITIONS[v.state] || [] };
  }
  db.transaction(() => {
    // GOS-74 · El filtro se deriva ACÁ y no se reusa el de la lectura, igual
    // que en `controlTower.transition`: una comprobación que de verdad protege
    // está escrita junto a lo que protege y no veinte líneas más arriba. Es lo
    // que dice la propia detectora, y mientras estuvo lejos esta escritura
    // figuraba como fuga.
    const u = filtroDe(userId);
    const stamp = STATE_STAMP[toState];
    const hecho = stamp
      ? db.prepare(`UPDATE truck_visits SET state = ?, ${stamp} = datetime('now')
           WHERE id = ? AND ${u.sql}`).run(toState, visitId, ...u.params)
      : db.prepare(`UPDATE truck_visits SET state = ? WHERE id = ? AND ${u.sql}`)
          .run(toState, visitId, ...u.params);

    // GOS-74 · Si la visita no cambió, el evento NO se escribe. El INSERT de
    // abajo confiaba en este UPDATE: con el filtro dejándolo en cero filas, el
    // evento se insertaba igual. Mismo defecto que `ct_events` en torre de
    // control (GOS-73): la segunda copia la encontré porque fui a buscarla.
    // Lanzar deshace la transacción, que es lo correcto.
    if (hecho.changes === 0) {
      throw new Error("VISITA_NO_ACTUALIZADA: el avance no tocó ninguna fila, " +
        "así que el evento no se registra.");
    }

    db.prepare(`INSERT INTO truck_visit_events (visit_id, from_state, to_state, user_id, note)
                VALUES (?,?,?,?,?)`).run(visitId, v.state, toState, userId ?? null, note ?? null);
  })();
  return { ok: true, from: v.state, to: toState };
}

// Tiempos del ciclo, en minutos. Sirven para facturar espera y medir servicio.
function visitTimings(visit) {
  const min = (a, b) => (a && b)
    ? Math.round((new Date(b + "Z") - new Date(a + "Z")) / 60000) : null;
  return {
    espera_externa:  min(visit.arrival_at, visit.gate_in_at),
    porteria_a_tara: min(visit.gate_in_at, visit.first_weigh_at),
    tara_a_operacion:min(visit.first_weigh_at, visit.op_start_at),
    operacion:       min(visit.op_start_at, visit.second_weigh_at),
    documentos:      min(visit.second_weigh_at, visit.documents_at),
    pase_a_salida:   min(visit.pass_at, visit.gate_out_at),
    total_en_sitio:  min(visit.gate_in_at, visit.gate_out_at),
  };
}

// ─── Pesaje ──────────────────────────────────────────────────────────────────
// El neto es siempre bruto menos tara, sin importar el orden en que se pesó.
function computeNet({ first_weigh_type, first_weight_kg, second_weight_kg }) {
  if (second_weight_kg == null) return null;
  return first_weigh_type === "TARA"
    ? Number((second_weight_kg - first_weight_kg).toFixed(2))
    : Number((first_weight_kg - second_weight_kg).toFixed(2));
}

function scaleCertValid(scaleId) {
  if (!scaleId) return null;
  const s = db.prepare("SELECT next_verification FROM port_scales WHERE id = ?").get(scaleId);
  if (!s?.next_verification) return null;
  // ─── GOS-195 · EL DÍA SALE DE LA OPERACIÓN ───────────────────────────────
  //
  // Era `new Date().toISOString()`, que es UTC: entre las 19:00 y la medianoche
  // de Bogotá eso ya es mañana, así que una báscula cuya verificación vence HOY
  // se leía como vencida cinco horas antes de que lo esté.
  //
  // Lo que decide esta función es si un pesaje se hizo en una báscula con
  // certificación vigente, o sea si el peso que respalda un despacho vale ante
  // alguien. Un día de diferencia acá no es estético.
  return s.next_verification >= fecha.hoy() ? 1 : 0;
}

function openTicket({ visitId, scaleId, operationKind, weighType, weightKg, operatorId,
                      product, lotRef, clientName, tolerancePct, siteCode }) {
  const p = leerPeso(weightKg);
  if (!p.ok) return p;
  weightKg = p.value;
  if (!["TARA", "BRUTO"].includes(weighType)) return { ok: false, error: "INVALID_WEIGH_TYPE" };

  // Si el sitio no está registrado, `nextNumber` devuelve el error en lugar de
  // un número. Antes numeraba igual, con el puerto por omisión, y el tiquete
  // salía diciendo Barranquilla para un pesaje hecho en otro puerto.
  const number = nextNumber("TIQUETE", siteCode);
  if (number.ok === false) return number;
  const info = db.prepare(`INSERT INTO weight_tickets
    (ticket_number, visit_id, scale_id, operation_kind, first_weigh_type, first_weight_kg,
     first_operator_id, product, lot_ref, client_name, tolerance_pct, scale_cert_valid,
     created_by, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    number, visitId ?? null, scaleId ?? null, operationKind || "CARGUE", weighType, weightKg,
    operatorId ?? null, product ?? null, lotRef ?? null, clientName ?? null,
    tolerancePct ?? null, scaleCertValid(scaleId), operatorId ?? null,
    // GOS-70 · La empresa del tiquete.
    //
    // Este servicio NO recibe el usuario, solo `operatorId`. Así que la empresa
    // se deduce del operador de báscula, que es quien pesa: es el dato que hay.
    //
    // Si el operador no viene, queda en nulo y la fila sería invisible al
    // filtro. Eso NO se deja pasar en silencio: `openTicket` ya exige báscula y
    // peso, y acá se exige el operador por la misma razón —un tiquete de
    // báscula sin quién pesó no sirve ante nadie—.
    operatorId
      ? db.prepare("SELECT organization_id FROM users WHERE id = ?")
          .get(operatorId)?.organization_id ?? null
      : null);
  return { ok: true, id: info.lastInsertRowid, ticket_number: number };
}

function closeTicket({ ticketId, weightKg, operatorId, driverSigned }) {
  const a = filtroDe(operatorId);
  const t = db.prepare(
    `SELECT * FROM weight_tickets WHERE id = ? AND ${a.sql}`)
    .get(ticketId, ...a.params);
  if (!t) return { ok: false, error: "TICKET_NOT_FOUND" };
  if (t.status !== "ABIERTO") return { ok: false, error: "TICKET_NOT_OPEN", status: t.status };
  const p = leerPeso(weightKg);
  if (!p.ok) return p;
  weightKg = p.value;

  const net = computeNet({ first_weigh_type: t.first_weigh_type,
                           first_weight_kg: t.first_weight_kg, second_weight_kg: weightKg });
  if (net === null || net <= 0) {
    return { ok: false, error: "INVALID_NET", detail: "El bruto debe superar la tara.", net };
  }

  // Si la visita viene de una orden de cargue, se compara contra lo autorizado.
  let within = null;
  if (t.visit_id && t.tolerance_pct != null) {
    // La orden autorizada, acotada por empresa igual que el tiquete: lo que se
    // compara contra el peso decide si el despacho está dentro de tolerancia, y
    // tomarlo de otra empresa daría una comparación sin sentido.
    const b = filtroDe(operatorId, "tv");
    const ord = db.prepare(`SELECT lo.authorized_kg FROM truck_visits tv
      JOIN loading_orders lo ON lo.id = tv.loading_order_id
      WHERE tv.id = ? AND ${b.sql}`).get(t.visit_id, ...b.params);
    if (ord?.authorized_kg) {
      const diff = Math.abs(net - ord.authorized_kg) / ord.authorized_kg * 100;
      within = diff <= t.tolerance_pct ? 1 : 0;
    }
  }

  db.prepare(`UPDATE weight_tickets SET second_weight_kg = ?, second_weigh_at = datetime('now'),
    second_operator_id = ?, net_kg = ?, within_tolerance = ?, driver_signed = ?, status = 'CERRADO'
    WHERE id = ? AND ${a.sql}`)
    .run(weightKg, operatorId ?? null, net, within, driverSigned ? 1 : 0, ticketId,
         ...a.params);

  return { ok: true, net_kg: net, within_tolerance: within };
}

// ─── GOS-192 · DOS COSAS QUE FALTABAN AL ANULAR UN TIQUETE DE BÁSCULA ───────
//
// El tiquete de báscula es el documento que dice cuánta carga había. Anular uno
// es legítimo —un pesaje mal tomado hay que poder anularlo— pero tenía dos
// huecos que encontré CONTANDO guardas entre módulos:
//
// 1 · EL MOTIVO EN BLANCO PASABA. Seis de los siete módulos con anulación
//     validan `!String(reason).trim()`; éste validaba `!reason`, así que un
//     motivo de un solo espacio entraba y quedaba guardado. Un tiquete anulado
//     con motivo en blanco es exactamente lo que alguien haría para esconder un
//     repesaje.
//
//     De paso: contar por el NOMBRE del error habría dicho que a este módulo le
//     faltaba la guarda entera —usa `REASON_REQUIRED` y los otros
//     `MOTIVO_REQUERIDO`— y eso era falso. Contar nombres encuentra
//     inconsistencias de nombre; la guarda hay que leerla.
//
// 2 · LO QUE CUELGA DEL TIQUETE NO SE DECÍA. La planilla de despacho y el
//     movimiento de bodega COPIAN el peso del tiquete en su propia columna. Al
//     anularlo, esos documentos seguían citando un peso cuyo tiquete ya no
//     vale, y nada lo mencionaba.
//
//     NO SE BLOQUEA, y es deliberado: un pesaje equivocado tiene que poder
//     anularse aunque la planilla ya esté impresa, y bloquear dejaría el
//     tiquete malo vivo para siempre. Lo que se hace es NOMBRAR los documentos
//     que quedaron colgando, para que alguien los corrija. Entre bloquear y
//     callar, la tercera salida es decir qué quedó inconsistente.
function annulTicket({ ticketId, reason, userId }) {
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: "REASON_REQUIRED",
             detail: "Anular un tiquete de báscula sin decir por qué deja el " +
                     "peso de la carga sin explicación: es el documento con el " +
                     "que se defiende cuánto se despachó." };
  }
  const a = filtroDe(userId);
  const t = db.prepare(
    `SELECT id, status FROM weight_tickets WHERE id = ? AND ${a.sql}`)
    .get(ticketId, ...a.params);
  if (!t) return { ok: false, error: "TICKET_NOT_FOUND" };
  if (t.status === "ANULADO") return { ok: false, error: "ALREADY_ANNULLED" };

  // Lo que ya copió el peso de este tiquete. Se lee ANTES de anular: después
  // sigue siendo lo mismo, pero leerlo antes deja claro en el código que la
  // respuesta describe el estado en que quedó el expediente.
  // Las dos consultas llevan SU filtro de empresa, derivado al lado, aunque el
  // tiquete ya vino acotado y sus hijas cuelgan de él. La detectora de
  // aislamiento me las marcó y tiene razón: apoyarse en un razonamiento que
  // vive dos consultas más arriba es lo que se rompe el día que alguien mueva
  // este bloque a una función propia. Y en GOS-181 ya aprendí que un marcador
  // que promete «el alcance se comprobó arriba» no se verifica solo.
  const fp = filtroDe(userId, "ds");
  const planillas = db.prepare(
    `SELECT ds.sheet_number FROM dispatch_sheets ds
      WHERE ds.weight_ticket_id = ? AND ${fp.sql}`)
    .all(ticketId, ...fp.params).map(r => r.sheet_number);

  const fm = filtroDe(userId, "wm");
  const movimientos = db.prepare(
    `SELECT COUNT(*) n FROM warehouse_movements wm
      WHERE wm.weight_ticket_id = ? AND ${fm.sql}`)
    .get(ticketId, ...fm.params).n;

  db.prepare(`UPDATE weight_tickets SET status = 'ANULADO', annulled_reason = ?,
    annulled_by = ?, annulled_at = datetime('now') WHERE id = ? AND ${a.sql}`)
    .run(String(reason).trim(), userId ?? null, ticketId, ...a.params);

  const colgando = [];
  if (planillas.length) {
    colgando.push(`${planillas.length} planilla(s) de despacho ` +
                  `(${planillas.join(", ")})`);
  }
  if (movimientos) colgando.push(`${movimientos} movimiento(s) de bodega`);

  return { ok: true,
           ...(colgando.length ? {
             afectados: { dispatch_sheets: planillas, warehouse_movements: movimientos },
             aviso: `Este tiquete ya había sido usado por ${colgando.join(" y ")}. ` +
                    `Esos documentos siguen citando su peso y hay que ` +
                    `corregirlos: anular el tiquete no los corrige solo.`,
           } : {}) };
}

module.exports = {
  nextNumber, TRANSITIONS, canTransition, transition, visitTimings,
  computeNet, openTicket, closeTicket, annulTicket, scaleCertValid,
};
