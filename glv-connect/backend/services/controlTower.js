"use strict";
// Torre de Control — reglas del despacho terrestre.

const crypto = require("node:crypto");
const db = require("../db/database");
// GOS-65 · El motor de dinero: las sumas de valores monetarios van en unidades
// menores, no en punto flotante ni en SQL.
const M = require("./money");
const tenant = require("./tenantScope");
const { esSuperusuario } = require("./superusuario");

// GOS-72 · El alcance por empresa, derivado de quién actúa.
//
// Este servicio recibe el ID del usuario y no la petición, igual que
// `services/portOperations.js`. Misma forma y mismo motivo para el `1=1`
// cuando no hay id: devolver «no hay nada» ante una llamada sin usuario
// convertiría un defecto de llamada en datos desaparecidos.
// GOS-74 · El cuerpo vive en `services/tenantScope.js`: estaba copiado acá y
// en otros cuatro servicios.
const filtroDeUsuario = tenant.filtroDeUsuario;

// GOS-73 · Y la empresa como ID, para escribirla en las altas.
//
// `organizationOf` devuelve un OBJETO: pasarlo tal cual a un INSERT guardaría
// «[object Object]», que es el defecto que cometí en GOS-70.
function organizacionDeUsuario(userId) {
  if (!userId) return null;
  return tenant.organizationOf({ id: userId })?.organizationId ?? null;
}

// GOS-73 · La empresa propia, para lo que se crea sin usuario y sin padre.
//
// Es la misma suposición que hace la migración en `db/schema/tenancyFase5.js`,
// y queda escrita en los dos sitios: toda fila que existe se creó operando
// como GLV. Se consulta cada vez y no se guarda en una constante: el módulo se
// carga antes de que las pruebas siembren sus organizaciones.
// GOS-87 · Renombrada y movida: el cuerpo está en `tenantScope`. Se llamaba
// `organizacionPropia` y ese nombre ya engaña, porque hay tres empresas
// propias. Lo que esto devuelve es la FUNDADORA, que es a quien pertenece lo
// que no tiene autor conocido.
const organizacionPropia = () => tenant.organizacionFundadora();
const consecutivo = require("./consecutivo");
const cifras = require("../utils/cifras");
const listas = require("../utils/listas");
const fecha = require("../utils/fechaLocal");

// Recorrido del despacho. Los estados bloqueantes impiden avanzar sin cumplir
// su condición: sin estudio de seguridad aprobado no se carga, y sin remesas
// cumplidas no se cumple el manifiesto.
const TRANSITIONS = {
  CREADO:            ["ASIGNADO", "ANULADO"],
  ASIGNADO:          ["ENTURNADO", "RECHAZADO", "ANULADO"],
  ENTURNADO:         ["SEGURIDAD_APROBADA", "RECHAZADO", "ANULADO"],
  SEGURIDAD_APROBADA:["LISTO_PARA_CARGUE", "RECHAZADO"],
  LISTO_PARA_CARGUE: ["TARADO", "RECHAZADO"],
  TARADO:            ["EN_CARGUE"],
  EN_CARGUE:         ["CARGADO"],
  CARGADO:           ["DESTARADO"],
  DESTARADO:         ["DOCUMENTOS_EMITIDOS", "REPESAJE"],
  REPESAJE:          ["DESTARADO"],
  DOCUMENTOS_EMITIDOS:["EN_RUTA"],
  EN_RUTA:           ["ARRIBO_DESTINO", "ACCIDENTE"],
  ACCIDENTE:         ["EN_RUTA", "ANULADO"],
  ARRIBO_DESTINO:    ["EN_DESCARGUE"],
  EN_DESCARGUE:      ["ENTREGADO"],
  ENTREGADO:         ["CUMPLIDO_REMESA"],
  CUMPLIDO_REMESA:   ["CUMPLIDO_MANIFIESTO"],
  CUMPLIDO_MANIFIESTO:["LIQUIDADO"],
  LIQUIDADO:         ["CERRADO"],
  CERRADO:           [],
  RECHAZADO:         ["ASIGNADO"],
  ANULADO:           [],
};

// Estados de los que no se sale: el despacho terminó.
//
// Se DERIVA de la máquina de estados en lugar de escribirse a mano. Escribí la
// lista a mano primero y puse ENTREGADO, que está mal: ENTREGADO tiene
// transición a CUMPLIDO_REMESA, así que un despacho entregado cuya remesa nunca
// se cumplió SÍ está trabado — y es justo el caso que hay que ver, porque sin
// remesa cumplida no se le paga al transportador.
//
// Derivarlo hace imposible esa clase de error: si mañana alguien le agrega una
// transición a CERRADO, deja de contarse como terminado solo.
const ESTADOS_TERMINALES = new Set(
  Object.entries(TRANSITIONS).filter(([, salidas]) => salidas.length === 0).map(([e]) => e));

// Sello de tiempo que corresponde a cada estado.
const STATE_STAMP = {
  EN_CARGUE: "loading_started_at", CARGADO: "loading_ended_at",
  EN_RUTA: "departed_at", ARRIBO_DESTINO: "arrived_at",
  EN_DESCARGUE: "unloading_started_at", ENTREGADO: "delivered_at",
  CUMPLIDO_REMESA: "remesa_fulfilled_at", CUMPLIDO_MANIFIESTO: "manifiesto_fulfilled_at",
  CERRADO: "closed_at",
};

const ISSUE_TYPES  = ["FALTANTE", "SOBRANTE", "AVERIA", "RECHAZO_CLIENTE", "DEMORA", "SAQUEO"];
const ALERT_TYPES  = ["DESVIACION_RUTA", "PARADA_NO_AUTORIZADA", "PANICO", "JAMMING",
                      "APERTURA_SELLO", "EXCESO_VELOCIDAD", "SIN_SENAL"];
const EVENT_SOURCES = ["GLV", "TRANSPORTADORA", "CONDUCTOR", "GPS", "RNDC", "CLIENTE"];
const ADVANCE_CONCEPTS = ["COMBUSTIBLE", "PEAJES", "VIATICOS", "OTROS"];

// El cargue y el descargue tienen ocho horas de límite legal.
const MAX_LOADING_HOURS = 8;
const round = (n, d = 2) => Number(Number(n).toFixed(d));

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function hoursBetween(a, b) {
  if (!a || !b) return null;
  const from = new Date(String(a).replace(" ", "T") + (String(a).endsWith("Z") ? "" : "Z"));
  const to   = new Date(String(b).replace(" ", "T") + (String(b).endsWith("Z") ? "" : "Z"));
  if (isNaN(from) || isNaN(to)) return null;
  return round((to - from) / 3600000, 2);
}

// ─── Avance del despacho ─────────────────────────────────────────────────────

// ─── GOS-197 · EL RASTRO DEL VIAJE Y LOS INCIDENTES SOBRE ÉL ────────────────
//
// `ct_positions` y `ct_alerts` tenían tabla y nadie las escribía. Una torre de
// control sin posiciones no puede decir dónde va el camión, y sin alertas
// registradas no puede explicar después por qué avisó —ni demostrar que avisó—.
//
// Lo encontró el barrido de tablas que nadie escribe (GOS-186).
//
// LO QUE NO DECIDO YO, Y ES LA PARTE IMPORTANTE
//
// CUÁNDO se levanta una alerta sola es política del negocio: a qué velocidad,
// cuántos metros fuera de ruta, cuántos minutos detenido. Eso depende de lo que
// GLV haya acordado con sus clientes y con sus transportadoras, y un umbral
// inventado por mí haría que la torre avise de lo que no importa y calle lo que
// sí —y a la tercera alerta falsa nadie vuelve a mirar la pantalla—.
//
// Así que lo que se construye es: registrar la posición que llega, levantar una
// alerta cuando el operador ve algo, y cerrarla diciendo en qué quedó. La
// automática queda como pregunta 20.
//
// Y LA POSICIÓN NO SE «CORRIGE»: llegan muchas y todas se guardan. Un rastro
// con filas editadas no es un rastro. Si una viene mal, lo que vale es que se
// vea al lado de las otras.
function registrarPosicion({ dispatchId, recordedAt, latitude, longitude,
                             speedKmh, heading, odometerKm, ignition,
                             provider, userId = null } = {}) {
  const lat = Number(latitude), lon = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, error: "LATITUD_INVALIDA", raw: String(latitude),
             detail: "La latitud va de -90 a 90. Una posición fuera de rango " +
                     "pone el camión en un sitio que no existe y el rastro " +
                     "deja de servir para nada." };
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return { ok: false, error: "LONGITUD_INVALIDA", raw: String(longitude),
             detail: "La longitud va de -180 a 180." };
  }

  // La hora la manda quien reporta: una posición se recibe después de ocurrir,
  // y la hora del servidor diría la del registro y no la del paso del camión.
  // Sin ella se usa la de la operación, no `new Date()`.
  const cuando = String(recordedAt ?? "").trim() || fecha.ahora();

  // El INSERT se acota solo: no inserta nada si el despacho no está en el
  // alcance de quien reporta. Es lo que aprendí en GOS-193 —el alcance no puede
  // depender de que una guarda siga estando cerca— y acá además es la única
  // defensa, porque la tabla de posiciones no tiene columna de empresa.
  const f = filtroDeUsuario(userId, "d");
  const info = db.prepare(`INSERT INTO ct_positions
      (dispatch_id, recorded_at, latitude, longitude, speed_kmh, heading,
       odometer_km, ignition, provider)
    SELECT d.id, ?,?,?,?,?,?,?,?
      FROM ct_dispatches d WHERE d.id = ? AND ${f.sql}`)
    .run(cuando, lat, lon,
         speedKmh != null ? Number(speedKmh) : null,
         heading != null ? Number(heading) : null,
         odometerKm != null ? Number(odometerKm) : null,
         ignition == null ? null : (ignition ? 1 : 0),
         provider || null, dispatchId, ...f.params);

  if (!info.changes) return { ok: false, error: "DISPATCH_NOT_FOUND" };
  return { ok: true, id: info.lastInsertRowid, recorded_at: cuando };
}

// El rastro de un despacho, de la más vieja a la más nueva, con la última
// aparte: lo que la torre pregunta primero es «dónde va».
function rastroDe(dispatchId, userId = null) {
  const f = filtroDeUsuario(userId, "d");
  const d = db.prepare(
    `SELECT d.id, d.dispatch_code FROM ct_dispatches d
      WHERE d.id = ? AND ${f.sql}`).get(dispatchId, ...f.params);
  if (!d) return null;

  const posiciones = db.prepare(`SELECT * FROM ct_positions
    WHERE dispatch_id = ? ORDER BY recorded_at, id`).all(d.id);

  return { dispatch_code: d.dispatch_code, posiciones,
           ultima: posiciones.length ? posiciones[posiciones.length - 1] : null,
           // Sin posiciones NO se dice «detenido» ni «sin novedad»: se dice que
           // no hay rastro. Un vacío presentado como normalidad es lo que hace
           // que nadie pregunte por el camión que dejó de reportar.
           sin_rastro: posiciones.length === 0 };
}

// ─── GOS-198 · LOS PUNTOS DE CONTROL DEL CORREDOR ───────────────────────────
//
// `ct_checkpoints` tenía tabla —secuencia, nombre, coordenadas, obligatorio y
// la hora prevista de paso— y nadie la escribía nunca. Y los cinco corredores
// de `ct_routes` están sembrados desde el principio y **tampoco** los lee nadie:
// no había forma de verlos ni de ponerle puntos a ninguno.
//
// Sin puntos de control la torre no tiene contra qué medir un retraso: puede
// decir dónde va el camión —eso lo cerró GOS-197— y no puede decir si va tarde,
// que es la pregunta que hace el cliente.
//
// LO QUE NO SE CONSTRUYE ACÁ, Y ES A PROPÓSITO
//
// El sistema NO declara que el camión «pasó» por un punto. Decidirlo exige un
// radio —a cuántos metros de la coordenada cuenta como paso— y ese radio es la
// misma decisión del dueño que quedó abierta en la pregunta 21. Con un radio
// inventado, un camión que pasa por la vía de al lado quedaría registrado como
// que llegó, y el retraso se mediría contra un paso que no ocurrió.
//
// Lo que se construye es el PLAN: los puntos del corredor en orden, con su hora
// prevista calculada desde la salida real del despacho. Eso ya es contra qué
// comparar, y lo compara la persona que mira la pantalla.

// Los corredores con cuántos puntos tiene cada uno. Son configuración global
// —la tabla no tiene columna de empresa, porque el corredor Barranquilla-Bogotá
// es el mismo para las tres— así que acá no hay filtro por empresa que derivar.
function rutas() {
  return db.prepare(`SELECT r.*,
      (SELECT COUNT(*) FROM ct_checkpoints c WHERE c.route_id = r.id) AS puntos
    FROM ct_routes r ORDER BY r.active DESC, r.code`).all();
}

function puntosDeRuta(routeId) {
  const r = db.prepare("SELECT id, code, name, transit_hours FROM ct_routes WHERE id = ?")
    .get(routeId);
  if (!r) return null;
  const puntos = db.prepare(`SELECT * FROM ct_checkpoints
    WHERE route_id = ? ORDER BY sequence, id`).all(r.id);
  return { ruta: r, puntos,
           // Un corredor sin puntos no es un corredor «sin novedad»: es uno
           // contra el que no se puede medir nada. Se dice.
           sin_puntos: puntos.length === 0 };
}

function definirPuntoDeControl({ routeId, sequence, name, latitude, longitude,
                                 mandatory = true, etaHours } = {}) {
  const r = db.prepare("SELECT id, transit_hours FROM ct_routes WHERE id = ?")
    .get(routeId);
  if (!r) return { ok: false, error: "RUTA_NO_EXISTE" };

  const nombre = String(name ?? "").trim();
  if (!nombre) return { ok: false, error: "NOMBRE_REQUERIDO" };

  const seq = Number(sequence);
  if (!Number.isInteger(seq) || seq < 1) {
    return { ok: false, error: "SECUENCIA_INVALIDA", raw: String(sequence),
             detail: "La secuencia es el orden del punto en el recorrido: un " +
                     "entero desde 1." };
  }
  // Dos puntos con la misma secuencia dejan el recorrido sin orden, y el orden
  // es lo único que hace que un punto esté «antes» que otro.
  const yaEsta = db.prepare(
    "SELECT name FROM ct_checkpoints WHERE route_id = ? AND sequence = ?")
    .get(r.id, seq);
  if (yaEsta) {
    return { ok: false, error: "SECUENCIA_OCUPADA", ocupada_por: yaEsta.name,
             detail: `El punto ${seq} del recorrido ya es «${yaEsta.name}».` };
  }

  let eta = null;
  if (etaHours !== undefined && etaHours !== null && String(etaHours).trim() !== "") {
    eta = Number(etaHours);
    if (!Number.isFinite(eta) || eta < 0) {
      return { ok: false, error: "ETA_INVALIDA", raw: String(etaHours) };
    }
    // Un punto DEL camino no puede estar previsto después de que el viaje
    // entero termine: o la hora está mal, o el tránsito del corredor está mal,
    // y guardarlo haría que el recorrido se mida contra un plan imposible.
    if (r.transit_hours != null && eta > Number(r.transit_hours)) {
      return { ok: false, error: "ETA_MAYOR_QUE_TRANSITO",
               transito_horas: Number(r.transit_hours),
               detail: `El corredor entero son ${r.transit_hours} horas, así ` +
                       `que un punto del camino no puede estar previsto a las ${eta}.` };
    }
    // Y el orden del recorrido tiene que coincidir con el reloj: el punto 3 no
    // puede estar previsto antes que el 2. Se comprueba contra los vecinos
    // guardados, no contra el orden en que se teclearon.
    const antes = db.prepare(`SELECT name, sequence, eta_hours FROM ct_checkpoints
      WHERE route_id = ? AND sequence < ? AND eta_hours IS NOT NULL AND eta_hours >= ?
      ORDER BY sequence DESC LIMIT 1`).get(r.id, seq, eta);
    if (antes) {
      return { ok: false, error: "ETA_FUERA_DE_ORDEN", choca_con: antes.name,
               detail: `«${antes.name}» es el punto ${antes.sequence} y está ` +
                       `previsto a las ${antes.eta_hours}: el ${seq} no puede ` +
                       `estar a las ${eta}.` };
    }
    const despues = db.prepare(`SELECT name, sequence, eta_hours FROM ct_checkpoints
      WHERE route_id = ? AND sequence > ? AND eta_hours IS NOT NULL AND eta_hours <= ?
      ORDER BY sequence LIMIT 1`).get(r.id, seq, eta);
    if (despues) {
      return { ok: false, error: "ETA_FUERA_DE_ORDEN", choca_con: despues.name,
               detail: `«${despues.name}» es el punto ${despues.sequence} y está ` +
                       `previsto a las ${despues.eta_hours}: el ${seq} no puede ` +
                       `estar a las ${eta}.` };
    }
  }

  const lat = latitude == null || String(latitude).trim() === "" ? null : Number(latitude);
  const lon = longitude == null || String(longitude).trim() === "" ? null : Number(longitude);
  if (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) {
    return { ok: false, error: "LATITUD_INVALIDA", raw: String(latitude) };
  }
  if (lon !== null && (!Number.isFinite(lon) || lon < -180 || lon > 180)) {
    return { ok: false, error: "LONGITUD_INVALIDA", raw: String(longitude) };
  }

  const info = db.prepare(`INSERT INTO ct_checkpoints
    (route_id, sequence, name, latitude, longitude, mandatory, eta_hours)
    VALUES (?,?,?,?,?,?,?)`)
    .run(r.id, seq, nombre, lat, lon, mandatory ? 1 : 0, eta);

  return { ok: true, id: info.lastInsertRowid, sequence: seq, name: nombre,
           // Un punto sin coordenada sirve para el orden y NO para comparar con
           // el rastro, que viene en coordenadas. Se dice al guardar, no se
           // descubre el día que alguien intente cruzarlos.
           aviso: lat === null || lon === null
             ? "El punto quedó sin coordenada: sirve para el orden del " +
               "recorrido y no se puede cruzar con el rastro del camión."
             : null };
}

// El plan del recorrido de UN despacho: los puntos de su corredor con la hora
// prevista de paso, calculada desde su salida real.
function planDeRecorrido(dispatchId, userId = null) {
  const f = filtroDeUsuario(userId, "d");
  const d = db.prepare(`SELECT d.id, d.dispatch_code, d.route_id, d.departed_at,
      d.arrived_at, r.code AS route_code, r.name AS route_name, r.transit_hours
    FROM ct_dispatches d LEFT JOIN ct_routes r ON r.id = d.route_id
     WHERE d.id = ? AND ${f.sql}`).get(dispatchId, ...f.params);
  if (!d) return null;

  // Sin corredor asignado no hay plan posible, y eso NO se presenta como un
  // recorrido sin puntos: son dos cosas distintas de arreglar.
  if (!d.route_id) {
    return { dispatch_code: d.dispatch_code, sin_ruta: true, puntos: [],
             sin_salida: !d.departed_at };
  }

  const puntos = db.prepare(`SELECT * FROM ct_checkpoints
    WHERE route_id = ? ORDER BY sequence, id`).all(d.route_id);

  // La salida es el único ancla honesto de la hora prevista. Sin ella se
  // entregan las horas del plan y NINGUNA hora de reloj: calcularla desde la
  // creación del despacho diría que el camión va tarde por haberse creado
  // ayer, y ésa es la clase de cifra inventada que hace que nadie crea en la
  // pantalla.
  const salida = d.departed_at ? fecha.instanteDe(d.departed_at) : NaN;
  const conHora = puntos.map(p => ({
    ...p,
    hora_prevista: Number.isNaN(salida) || p.eta_hours == null
      ? null
      : new Date(salida + Number(p.eta_hours) * 3600000)
          .toISOString().slice(0, 19).replace("T", " "),
  }));

  return { dispatch_code: d.dispatch_code, route_code: d.route_code,
           route_name: d.route_name, transit_hours: d.transit_hours,
           departed_at: d.departed_at, arrived_at: d.arrived_at,
           puntos: conHora,
           sin_ruta: false,
           sin_puntos: puntos.length === 0,
           sin_salida: !d.departed_at,
           // El sistema no dice que el camión pasó por ningún punto: para eso
           // falta el radio de la pregunta 21. Que la pantalla lo diga es
           // mejor que dejar creer que una columna vacía significa «no pasó».
           paso_no_detectado: true };
}

// ─── Alertas ────────────────────────────────────────────────────────────────

const SEVERIDADES = ["BAJA", "MEDIA", "ALTA"];

function levantarAlerta({ dispatchId, alertType, severity = "MEDIA", latitude,
                          longitude, detail, userId = null } = {}) {
  const tipo = String(alertType ?? "").trim().toUpperCase();
  if (!tipo) {
    return { ok: false, error: "TIPO_REQUERIDO",
             detail: "Una alerta sin tipo no se puede contar ni buscar después: " +
                     "PARADA_NO_PREVISTA, DESVIO, EXCESO_VELOCIDAD, el que sea." };
  }
  const sev = String(severity).toUpperCase();
  if (!SEVERIDADES.includes(sev)) {
    return { ok: false, error: "SEVERIDAD_INVALIDA", valid: SEVERIDADES };
  }

  const f = filtroDeUsuario(userId, "d");
  const info = db.prepare(`INSERT INTO ct_alerts
      (dispatch_id, alert_type, severity, latitude, longitude, detail)
    SELECT d.id, ?,?,?,?,?
      FROM ct_dispatches d WHERE d.id = ? AND ${f.sql}`)
    .run(tipo, sev,
         latitude != null ? Number(latitude) : null,
         longitude != null ? Number(longitude) : null,
         detail || null, dispatchId, ...f.params);

  if (!info.changes) return { ok: false, error: "DISPATCH_NOT_FOUND" };
  return { ok: true, id: info.lastInsertRowid, alert_type: tipo, severity: sev };
}

// Registrar el contacto con el conductor, escalar, o cerrar. Son los tres pasos
// que una torre de control hace con una alerta, y la tabla ya tenía las columnas
// de los tres sin que nadie las llenara.
function atenderAlerta({ alertId, accion, resultado, escalatedTo,
                         userId = null } = {}) {
  const f = filtroDeUsuario(userId, "d");
  const a = db.prepare(`SELECT al.* FROM ct_alerts al
    JOIN ct_dispatches d ON d.id = al.dispatch_id
    WHERE al.id = ? AND ${f.sql}`).get(alertId, ...f.params);
  if (!a) return { ok: false, error: "ALERTA_NO_EXISTE" };
  if (a.status === "CERRADA") {
    return { ok: false, error: "ALERTA_YA_CERRADA",
             detail: "Una alerta cerrada no se reabre: si el problema volvió, " +
                     "es otra alerta, y el rastro tiene que mostrar las dos." };
  }

  // ─── CADA `UPDATE` DERIVA SU FILTRO JUNTO A LA CONSULTA ──────────────────
  //
  // La alerta ya se trajo acotada arriba, y aun así cada escritura repite la
  // comprobación. La detectora de alcance me lo marcó dos veces: primero
  // porque no la repetía, y después porque la había puesto en una variable
  // declarada quince líneas más arriba —y su convención es que el filtro se
  // derive AL LADO de la consulta—.
  //
  // Conformé el código a la convención en vez de ensanchar el detector, que es
  // la regla de este proyecto: un detector que se ensancha para que una prueba
  // pase deja de detectar. Tres llamadas iguales se ven repetitivas y son
  // exactamente lo que la convención compra: el día que alguien mueva uno de
  // estos bloques, se lleva su filtro puesto.
  //
  // `ct_alerts` no tiene columna de empresa: se acota por su despacho, que sí
  // la tiene.
  if (accion === "CONTACTO") {
    if (!String(resultado ?? "").trim()) {
      return { ok: false, error: "RESULTADO_REQUERIDO",
               detail: "Registrar un contacto sin decir en qué quedó es anotar " +
                       "que se llamó, no que se verificó." };
    }
    const g = filtroDeUsuario(userId, "dd");
    const u = db.prepare(`UPDATE ct_alerts SET contacted_at = ?, contact_result = ?
      WHERE id = ? AND EXISTS (SELECT 1 FROM ct_dispatches dd
        WHERE dd.id = ct_alerts.dispatch_id AND ${g.sql})`)
      .run(fecha.ahora(), String(resultado).trim(), a.id, ...g.params);
    if (!u.changes) return { ok: false, error: "ALERTA_NO_EXISTE" };
    return { ok: true, id: a.id, status: a.status, contactado: true };
  }

  if (accion === "ESCALAR") {
    if (!String(escalatedTo ?? "").trim()) {
      return { ok: false, error: "DESTINATARIO_REQUERIDO",
               detail: "Escalar sin decir A QUIÉN deja la alerta en el aire: " +
                       "es lo que después nadie puede reconstruir." };
    }
    const g = filtroDeUsuario(userId, "dd");
    const u = db.prepare(`UPDATE ct_alerts SET escalated_at = ?, escalated_to = ?,
      severity = 'ALTA' WHERE id = ? AND EXISTS (SELECT 1 FROM ct_dispatches dd
        WHERE dd.id = ct_alerts.dispatch_id AND ${g.sql})`)
      .run(fecha.ahora(), String(escalatedTo).trim(), a.id, ...g.params);
    if (!u.changes) return { ok: false, error: "ALERTA_NO_EXISTE" };
    return { ok: true, id: a.id, escalada: true,
             aviso: "La alerta queda en severidad ALTA: escalar es decir que " +
                    "deja de ser rutina." };
  }

  if (accion === "CERRAR") {
    if (!String(resultado ?? "").trim()) {
      return { ok: false, error: "RESOLUCION_REQUERIDA",
               detail: "Cerrar una alerta sin decir en qué quedó deja la torre " +
                       "sin poder explicar qué pasó con el viaje." };
    }
    const g = filtroDeUsuario(userId, "dd");
    const u = db.prepare(`UPDATE ct_alerts SET status = 'CERRADA', closed_at = ?,
      closed_by = ?, resolution = ? WHERE id = ? AND EXISTS (
        SELECT 1 FROM ct_dispatches dd
         WHERE dd.id = ct_alerts.dispatch_id AND ${g.sql})`)
      .run(fecha.ahora(), userId ?? null, String(resultado).trim(), a.id,
           ...g.params);
    if (!u.changes) return { ok: false, error: "ALERTA_NO_EXISTE" };
    return { ok: true, id: a.id, status: "CERRADA" };
  }

  return { ok: false, error: "ACCION_INVALIDA",
           valid: ["CONTACTO", "ESCALAR", "CERRAR"] };
}

function alertasDe(dispatchId, userId = null) {
  const f = filtroDeUsuario(userId, "d");
  return db.prepare(`SELECT al.*, u.name AS closed_by_name FROM ct_alerts al
    JOIN ct_dispatches d ON d.id = al.dispatch_id
    LEFT JOIN users u ON u.id = al.closed_by
    WHERE al.dispatch_id = ? AND ${f.sql}
    ORDER BY al.raised_at DESC, al.id DESC`).all(dispatchId, ...f.params);
}

function transition(dispatchId, toState, { userId, source = "GLV", actorName,
                                            lat, lon, payload, note, occurredAt } = {}) {
  const a = filtroDeUsuario(userId);
  const d = db.prepare(
    `SELECT * FROM ct_dispatches WHERE id = ? AND ${a.sql}`)
    .get(dispatchId, ...a.params);
  // Un despacho de otra empresa responde «no existe»: distinguirlo diría qué
  // despachos tienen las otras empresas del grupo.
  if (!d) return { ok: false, error: "DISPATCH_NOT_FOUND" };
  if (!canTransition(d.state, toState)) {
    return { ok: false, error: "INVALID_TRANSITION", from: d.state, to: toState,
             allowed: TRANSITIONS[d.state] || [] };
  }

  // Sin estudio de seguridad aprobado no se carga. Es control BASC.
  if (toState === "SEGURIDAD_APROBADA" && !d.security_cleared) {
    return { ok: false, error: "SECURITY_NOT_CLEARED",
             detail: "Registre el estudio de seguridad aprobado antes de avanzar." };
  }
  if (toState === "LISTO_PARA_CARGUE" && !d.security_cleared) {
    return { ok: false, error: "SECURITY_NOT_CLEARED",
             detail: "Sin estudio de seguridad aprobado el vehículo no carga." };
  }

  // No se emiten documentos sin peso neto: la remesa lo exige.
  if (toState === "DOCUMENTOS_EMITIDOS" && !(d.net_kg > 0)) {
    return { ok: false, error: "NET_WEIGHT_REQUIRED",
             detail: "La remesa necesita el peso neto, que sale de tara y destara." };
  }

  // El manifiesto no se cumple antes que las remesas ni sin reportar el flete.
  if (toState === "CUMPLIDO_MANIFIESTO") {
    if (!d.remesa_fulfilled_at) {
      return { ok: false, error: "REMESA_NOT_FULFILLED",
               detail: "Primero se cumple la remesa, después el manifiesto." };
    }
    if (!d.invoice_document_id) {
      return { ok: false, error: "FREIGHT_INVOICE_REQUIRED",
               detail: "El flete se reporta con la factura electrónica antes de cumplir el manifiesto." };
    }
  }

  db.transaction(() => {
    const stamp = STATE_STAMP[toState];
    const sets = ["state = ?", "updated_at = datetime('now')"];
    const vals = [toState];
    if (stamp) { sets.push(`${stamp} = ?`); vals.push(occurredAt || new Date().toISOString().slice(0, 19).replace("T", " ")); }
    vals.push(dispatchId);
    // El filtro se deriva ACÁ y no se reusa el de arriba: una comprobación que
    // de verdad protege está escrita junto a lo que protege, no cincuenta
    // líneas más arriba. Es lo que dice el propio detector.
    const u = filtroDeUsuario(userId);
    const hecho = db.prepare(`UPDATE ct_dispatches SET ${sets.join(", ")}
       WHERE id = ? AND ${u.sql}`).run(...vals, ...u.params);

    // ─── GOS-73 · Si el despacho no cambió, el evento NO se escribe ─────────
    //
    // `ct_events.dispatch_id` es NOT NULL, así que su empresa es la del
    // despacho y no necesita columna propia. Lo que sí necesitaba es que el
    // INSERT no confiara en el UPDATE de la línea de arriba: si el filtro deja
    // el UPDATE en cero filas, el evento se insertaba igual y quedaba un
    // movimiento registrado sobre un despacho que no se movió.
    //
    // Hoy no es alcanzable —el SELECT del principio ya comprobó el alcance y
    // esto corre síncrono dentro de una transacción—, y por eso lo encontré
    // leyendo y no por una prueba en rojo. Se vuelve alcanzable en cuanto el
    // usuario pueda cambiar de empresa entre las dos consultas, que es lo que
    // pasa con PostgreSQL y dos peticiones a la vez.
    //
    // Lanzar deshace la transacción entera: es lo correcto. Un despacho sin
    // mover con un evento que dice que se movió es peor que un error.
    if (hecho.changes === 0) {
      throw new Error("DESPACHO_NO_ACTUALIZADO: el avance no tocó ninguna fila, " +
        "así que el evento no se registra.");
    }

    db.prepare(`INSERT INTO ct_events
      (dispatch_id, event_type, from_state, to_state, source, actor_name, user_id,
       occurred_at, latitude, longitude, payload_json, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(dispatchId, toState, d.state, toState,
      source, actorName ?? null, userId ?? null,
      occurredAt || new Date().toISOString().slice(0, 19).replace("T", " "),
      lat ?? null, lon ?? null, payload ? JSON.stringify(payload) : null, note ?? null);
  })();

  return { ok: true, from: d.state, to: toState };
}

// Registra el peso y calcula el neto. Es lo que alimenta la remesa.
// Mínimo creíble de un pesaje de vehículo de carga, en kilos.
//
// Defecto 47 · «Mayor que cero» no alcanza para un peso. Una tara de 2,5 kg
// para una tractomula no es creíble, y era lo único que se comprobaba: el bruto
// superaba la tara de sobra, el neto salía 33.997,5 kg en lugar de 32.000, y el
// tiquete quedaba firmado. Dos toneladas de más facturadas, con papel.
//
// Quinientos kilos es el piso de lo defendible: ningún vehículo de carga pesa
// menos vacío, y una cifra por debajo de eso es el separador de miles leído
// como decimal. Si alguna vez hay que pesar algo más liviano en esta misma
// báscula, el número se sube acá y queda dicho por qué.
const MINIMO_PESAJE_KG = 500;

// ─── GOS-110 · LOS ESTADOS EN QUE EL PESO YA NO SE REESCRIBE ────────────────
//
// Lo midió el auditor adversario: con permiso de editar reescribió el peso neto
// de un despacho ya ENTREGADO —de 32.000 a 25.000— y de uno CERRADO —de 32.000
// a 45.000—. Las dos veces 200, aceptado, y sin dejar evento en la bitácora del
// despacho.
//
// El peso neto es la base de la remesa, del flete y del faltante que se le
// reclama al transportador. Reescribirlo después de entregado cambia lo que ya
// se cobró y lo que ya se reclamó.
//
// Y contradecía el principio de la respuesta 16 del dueño, que yo mismo
// implementé en el expediente de operación: cerrado no se modifica salvo
// superusuario. El despacho no heredó la regla, así que acá está, usando la
// MISMA función de superusuario y no una copia.
const ESTADOS_SIN_REPESAJE = ["ENTREGADO", "LIQUIDADO", "CERRADO"];

// ─── GOS-114 · LOS DOS PESOS DEL MISMO CAMIÓN, CRUZADOS ─────────────────────
//
// Defecto 15 del informe de funcionalidad, abierto desde la primera auditoría
// porque «exige decidir cuál de los dos pesos manda».
//
// ESA DECISIÓN SIGUE SIENDO DEL DUEÑO, Y NO LA TOMO. Lo que sí es un defecto
// técnico, y es el que se cierra acá: los dos netos convivían SIN QUE NADA LOS
// COMPARARA. El tiquete de báscula del puerto podía decir 32.000 kg y el
// despacho terrestre 36.000, y lo único que avisaba era la desviación contra lo
// PLANEADO, que compara contra el plan y no contra la báscula.
//
// Cuatro toneladas de diferencia es el faltante que se le reclama al
// transportador. En la liquidación se usaba el número que alguien copiara a
// mano, y nadie sabía que había dos.
//
// EL VÍNCULO YA EXISTÍA, Y NO HIZO FALTA UNA COLUMNA NUEVA
//
// `ct_dispatches.visit_id` y `weight_tickets.visit_id` apuntan a la misma
// visita del camión. Agregar `weight_ticket_id` al despacho habría sido un
// SEGUNDO camino a la misma relación, que es cómo se consigue que los dos se
// desincronicen. Se usa el que hay.
//
// Se excluyen los tiquetes ANULADOS: un tiquete anulado no es una medición, es
// una medición retirada, y compararse contra ella produciría una discrepancia
// de algo que nadie sostiene.
// El tiquete se acota por la EMPRESA DEL DESPACHO, y no por la del usuario que
// pregunta: lo que se compara es el pesaje del mismo camión de la misma
// empresa. Sin este filtro, un tiquete de otra empresa del grupo que compartiera
// visita produciría una discrepancia con un número ajeno —y la detectora de
// fugas lo marcó, con razón, en la primera corrida.
function pesoDeBascula(dispatch) {
  if (!dispatch?.visit_id) return null;
  if (dispatch.organization_id == null) return null;
  const t = db.prepare(
    `SELECT id, ticket_number, net_kg, status FROM weight_tickets
      WHERE visit_id = ? AND organization_id = ?
        AND status != 'ANULADO' AND net_kg IS NOT NULL
      ORDER BY id DESC LIMIT 1`).get(dispatch.visit_id, dispatch.organization_id);
  return t || null;
}

// El dictamen del cruce. Devuelve `null` cuando no hay nada que comparar —y eso
// NO es «cuadra»: es que no hay báscula, que es distinto— y el detalle cuando
// los dos números existen.
//
// POR QUÉ EL EVENTO DE DISCREPANCIA VA DENTRO DE LA MISMA TRANSACCIÓN DEL PESAJE
//
// Son dos hechos del mismo pesaje: dejarlos en dos transacciones permite que
// quede el peso nuevo SIN la discrepancia que lo acompaña, y entonces la
// liquidación vuelve a hacerse sobre un número que nadie señaló.
//
// Y hay una segunda razón, que la detectora de alcance heredado me enseñó en la
// primera corrida: un evento escrito lejos del filtro del despacho es uno que
// el próximo cambio deja suelto. Mi comentario de ocho líneas ahí arriba empujó
// el INSERT fuera de la ventana de veinticinco líneas de la detectora y la
// consulta salió marcada teniendo el filtro al lado. Es la TERCERA vez en este
// proyecto que un comentario largo rompe una ventana —ya pasó en GOS-98 y en el
// kardex de GOS-108—, así que el razonamiento vive acá y allá queda una línea.
function cruceDePesos(dispatch) {
  const t = pesoDeBascula(dispatch);
  if (!t) return null;
  if (dispatch.net_kg == null) {
    return { estado: "SIN_PESAJE_TERRESTRE", tiquete: t.ticket_number,
             bascula_kg: t.net_kg, despacho_kg: null, cuadra: null,
             detail: `Hay tiquete de báscula (${t.ticket_number}: ${t.net_kg} kg) y ` +
                     `el despacho no tiene neto registrado todavía.` };
  }
  const diferencia = round(Number(dispatch.net_kg) - Number(t.net_kg));
  if (diferencia === 0) {
    return { estado: "CUADRA", cuadra: true, tiquete: t.ticket_number,
             bascula_kg: t.net_kg, despacho_kg: dispatch.net_kg, diferencia_kg: 0 };
  }
  // NO se elige un ganador. El sistema dice que hay dos cifras y cuánto se
  // separan; cuál manda es una decisión de la operación, y está preguntada en
  // docs/PREGUNTAS_ABIERTAS.md.
  return { estado: "DISCREPANCIA", cuadra: false, tiquete: t.ticket_number,
           bascula_kg: t.net_kg, despacho_kg: dispatch.net_kg,
           diferencia_kg: diferencia,
           detail: `El tiquete de báscula dice ${t.net_kg} kg y el despacho ` +
                   `${dispatch.net_kg} kg: ${Math.abs(diferencia)} kg de diferencia. ` +
                   `Esa diferencia es el faltante que se le reclama al ` +
                   `transportador, así que la liquidación no puede hacerse con ` +
                   `el número que alguien copie: hay que resolver cuál de los ` +
                   `dos pesajes vale y por qué.` };
}

function recordWeights({ dispatchId, tareKg, grossKg, userId = null }) {
  const a = filtroDeUsuario(userId);
  const d = db.prepare(
    // `visit_id` entra en la lista porque el cruce contra la báscula cuelga de
    // la visita del camión. Mi primera versión no lo pedía y el cruce salía
    // siempre vacío: la consulta decidía, sin decirlo, que no hay báscula.
    `SELECT id, planned_kg, state, tare_kg, gross_kg, net_kg, visit_id, organization_id
       FROM ct_dispatches WHERE id = ? AND ${a.sql}`)
    .get(dispatchId, ...a.params);
  if (!d) return { ok: false, error: "DISPATCH_NOT_FOUND" };

  const terminal = ESTADOS_SIN_REPESAJE.includes(d.state);
  if (terminal && !esSuperusuario(userId)) {
    return { ok: false, error: "DESPACHO_EN_ESTADO_TERMINAL", state: d.state,
      detail: `El despacho está ${d.state} y su peso neto es ${d.net_kg ?? "sin registrar"} ` +
              `kg. Repesarlo después de entregado cambia la base de la remesa, del ` +
              `flete y del faltante que ya se le reclamó al transportador, así que ` +
              `solo lo puede hacer un superusuario y queda marcado con su nombre. ` +
              `Si el peso de verdad estaba mal, pídaselo.` };
  }

  // Se lee con `cifras.leerCifra` y no con `Number()`. Quien teclea en Colombia
  // escribe «2.500» para dos mil quinientos y `Number("2.500")` es 2,5. Acá no
  // hay moneda con la que resolver la ambigüedad —son kilos—, así que la salida
  // correcta es negarse, no adivinar.
  // Los códigos TARE_REQUIRED y GROSS_REQUIRED se conservan: son los que ya
  // consumen la ruta y sus pruebas, y cambiarlos rompería a quien los lee sin
  // arreglar nada.
  const leer = (valor, nombre, faltante, columna) => {
    const r = cifras.leerCifra(valor, nombre,
      { requerido: true, minimo: MINIMO_PESAJE_KG });
    if (r.ok) return r;
    return { ok: false, campo: columna, detail: r.detail,
             error: r.error === "CAMPO_REQUERIDO" || r.error === "DEBE_SER_POSITIVO"
               ? faltante : r.error };
  };

  const t = leer(tareKg,  "tara",  "TARE_REQUIRED",  "tare_kg");
  if (!t.ok) return t;
  const g = leer(grossKg, "bruto", "GROSS_REQUIRED", "gross_kg");
  if (!g.ok) return g;

  const tare = t.value, gross = g.value;
  if (gross <= tare) {
    return { ok: false, error: "GROSS_BELOW_TARE",
             detail: "El peso bruto debe superar la tara." };
  }
  const net = round(gross - tare);
  const u = filtroDeUsuario(userId);

  // ─── GOS-110 · EL PESAJE DEJA EVENTO EN LA BITÁCORA DEL DESPACHO ─────────
  //
  // El auditor adversario anotó que el repesaje solo quedaba en la bitácora de
  // auditoría, y no en `ct_events`, que es la que alguien abre cuando quiere
  // saber qué le pasó a ESTE despacho. Un cambio de peso que no aparece en la
  // historia del despacho es un cambio que hay que ir a buscar a otra parte,
  // y nadie lo busca.
  //
  // Se escribe con el peso ANTERIOR dentro, porque la pregunta que alguien va
  // a hacer en seis meses es «de cuánto a cuánto», no «cuánto quedó».
  const reescribe = d.net_kg != null;
  // GOS-114 · Dos hechos del mismo pesaje, una transacción. Ver `cruceDePesos`.
  const cruce = cruceDePesos({ ...d, net_kg: net });
  const escribir = db.transaction(() => {
    db.prepare(`UPDATE ct_dispatches SET tare_kg = ?, gross_kg = ?, net_kg = ?,
       updated_at = datetime('now') WHERE id = ? AND ${u.sql}`)
      .run(tare, gross, net, dispatchId, ...u.params);
    db.prepare(`INSERT INTO ct_events
      (dispatch_id, event_type, from_state, to_state, source, user_id, occurred_at,
       payload_json, note)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(dispatchId,
      reescribe ? "REPESAJE" : "PESAJE", d.state, d.state, "SISTEMA", userId ?? null,
      new Date().toISOString().slice(0, 19).replace("T", " "),
      JSON.stringify({ antes: { tare_kg: d.tare_kg, gross_kg: d.gross_kg, net_kg: d.net_kg },
                       ahora: { tare_kg: tare, gross_kg: gross, net_kg: net },
                       tras_estado_terminal: terminal || undefined }),
      terminal ? "Repesaje en estado terminal, autorizado por superusuario." : null);
    if (cruce && cruce.estado === "DISCREPANCIA") {
      // El alcance se deriva OTRA VEZ junto a esta consulta, por lo mismo que
      // lo hace `transition` con su evento: no se confía en la comprobación de
      // treinta líneas más arriba. Hoy no es alcanzable —un proceso,
      // better-sqlite3 síncrono— y se vuelve alcanzable con PostgreSQL y dos
      // peticiones a la vez, que es cuando una discrepancia podría quedar
      // escrita sobre un despacho que ya no es de quien la escribe.
      const uCruce = filtroDeUsuario(userId);
      const suyo = db.prepare(
        `SELECT 1 FROM ct_dispatches WHERE id = ? AND ${uCruce.sql}`)
        .get(dispatchId, ...uCruce.params);
      if (!suyo) throw new Error("DESPACHO_FUERA_DE_ALCANCE: la discrepancia no " +
        "se registra sobre un despacho que no es de quien pesa.");
      db.prepare(`INSERT INTO ct_events
        (dispatch_id, event_type, from_state, to_state, source, user_id, occurred_at,
         payload_json, note)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(dispatchId, "DISCREPANCIA_BASCULA",
        d.state, d.state, "SISTEMA", userId ?? null,
        new Date().toISOString().slice(0, 19).replace("T", " "),
        JSON.stringify(cruce), cruce.detail);
    }
  });
  escribir();

  const diff = d.planned_kg ? round(Math.abs(net - d.planned_kg) / d.planned_kg * 100, 3) : null;
  return { ok: true, net_kg: net, planned_kg: d.planned_kg, deviation_pct: diff,
           ...(cruce ? { cruce_bascula: cruce } : {}) };
}

// ─── Plazo de protesta ───────────────────────────────────────────────────────

// El artículo 1028 del Código de Comercio: si el faltante o la avería es
// notoria, la protesta se formula en el acto de la entrega. En los demás
// casos, dentro de los tres días siguientes. Vencido el plazo se pierde el
// derecho a reclamar, así que esto no se deja a criterio de nadie.
function protestDeadline({ deliveredAt, notorious }) {
  if (!deliveredAt) return null;
  const base = String(deliveredAt).slice(0, 10);
  if (notorious) return base;                       // mismo día de la entrega
  const d = new Date(`${base}T00:00:00Z`);
  // Una fecha que no se puede leer no es un plazo de cero: es la ausencia de
  // plazo. Antes `toISOString` lanzaba "Invalid time value" y la consulta de
  // una novedad con la fecha mal escrita salía como 500.
  if (isNaN(d)) return null;
  d.setUTCDate(d.getUTCDate() + 3);
  return d.toISOString().slice(0, 10);
}

function evaluateIssue({ deliveredAt, detectedAt, notorious, quantityKg,
                         tolerancePct, plannedKg,
                         // GOS-59 · Cómo se mide la carga y cuánto falta contado.
                         cargoMeasure = "PESO", quantityUnits = null,
                         detectedPlace = null }) {
  const deadline = protestDeadline({ deliveredAt, notorious });
  const detected = detectedAt ? String(detectedAt).slice(0, 10) : null;
  const delivered = deliveredAt ? String(deliveredAt).slice(0, 10) : null;

  // Defecto 34 · Con las fechas al revés, el reclamo salía SIEMPRE en plazo.
  //
  // Las dos fechas —cuándo se entregó y cuándo se detectó el faltante— están
  // juntas en el formulario y se intercambian. El plazo del artículo 1028 se
  // cuenta desde la entrega, así que con `detected_at` anterior a
  // `delivered_at` la comparación `detected <= deadline` se cumple de sobra y
  // `within_deadline` sale verdadero pase lo que pase.
  //
  // Un reclamo presentado fuera de plazo con un papel que dice que estaba en
  // plazo es peor que no presentarlo: se pierde el derecho Y se pierde el
  // tiempo de quien lo tramitó creyendo lo que decía el sistema.
  //
  // LO QUE NO DECIDO
  //
  // La auditoría recomienda bloquear para los tipos de novedad que solo se
  // detectan en la entrega y avisar en el resto —un robo en tránsito sí se
  // detecta antes de entregar—, y dice que «quién va en cada grupo es decisión
  // de la operación». No invento esa lista.
  //
  // Lo que sí hago es dejar de MENTIR. Con las fechas incoherentes no se puede
  // decir que esté en plazo ni que esté fuera: `within_deadline` queda en
  // `null` —no sé— y no en `true`. Confundir «no sé» con «sí» es lo que hacía
  // que el reclamo saliera reclamable.
  const fechasIncoherentes = !!(detected && delivered && detected < delivered);

  const within = fechasIncoherentes ? null
               : (deadline && detected) ? detected <= deadline
               : null;

  // ─── GOS-59 · La carga CONTADA no tiene tolerancia de merma ──────────────
  //
  // EL DEFECTO, Y CUÁNTO COSTABA
  //
  // Esta función aplicaba una tolerancia PORCENTUAL a toda carga. El dueño lo
  // describió con el caso exacto: «hay despachos que son 680 sacos y deben
  // llegar 680, si no llegan este faltante responde la transportadora».
  //
  // Con 680 sacos y un 1% pactado, el sistema calculaba una tolerancia de 6,8
  // «unidades» y declaraba NO RECLAMABLE un faltante de seis sacos. En cada
  // despacho. El reclamo se perdía por el cálculo del propio sistema.
  //
  // POR QUÉ NO ES UN AJUSTE DE FÓRMULA SINO DOS FÍSICAS
  //
  // La merma por peso existe y es la razón por la que la tolerancia se pactó:
  // el granel se humedece, se asienta, se derrama, y nadie puede entregar
  // exactamente los kilos que cargó. Un saco no se evapora. Aplicarle un
  // porcentaje a una cuenta es confundir una pérdida física inevitable con una
  // unidad que o está o no está.
  //
  // Así que con carga contada la tolerancia es CERO y el faltante completo es
  // reclamable. Y se DICE en la respuesta, porque quien registra la novedad
  // probablemente tecleó el porcentaje del contrato y tiene que saber que acá
  // no aplica.
  const contada = String(cargoMeasure || "PESO").toUpperCase() === "UNIDADES";

  let toleranceKg = null, excessKg = null;
  let toleranceUnits = null, excessUnits = null;
  let avisoTolerancia = null;

  if (contada) {
    toleranceUnits = 0;
    excessUnits = quantityUnits != null
      ? Math.max(0, Math.round(Number(quantityUnits))) : null;
    if (tolerancePct != null && Number(tolerancePct) > 0) {
      avisoTolerancia =
        `Se aportó una tolerancia del ${tolerancePct}% y NO se aplicó: esta carga ` +
        `se cuenta por unidades, y una unidad no se evapora. Lo despachado debe ` +
        `llegar completo y el faltante es reclamable en su totalidad. La ` +
        `tolerancia de merma es para carga a granel, que se mide por peso.`;
    }
  } else if (tolerancePct != null && plannedKg) {
    toleranceKg = round(Number(plannedKg) * Number(tolerancePct) / 100);
    excessKg = quantityKg != null ? round(Math.max(0, Number(quantityKg) - toleranceKg)) : null;
  }

  // ─── Quién responde, según DÓNDE se detectó ──────────────────────────────
  //
  // El dueño: «si es en bodega cliente, si es transporte transportadora, para
  // reclamos e informes».
  //
  // La regla de fondo es la CUSTODIA: una vez la carga entró a la bodega del
  // cliente, el riesgo pasó. Un faltante detectado en transporte lo responde
  // quien tenía la carga en ese momento.
  //
  // Es una SUGERENCIA y no una imposición: el campo `responsible` existe y lo
  // llena una persona. Lo que hace el sistema es decir qué se deduce del lugar,
  // para que quien difiera lo haga a propósito y no por descuido.
  const RESPONSABLE_POR_LUGAR = {
    TRANSPORTE: "TRANSPORTADORA",
    BODEGA_CLIENTE: "CLIENTE",
  };
  const lugar = detectedPlace ? String(detectedPlace).toUpperCase() : null;
  const responsableSugerido = lugar ? (RESPONSABLE_POR_LUGAR[lugar] ?? null) : null;

  return {
    protest_deadline: deadline,
    within_deadline: within,
    tolerance_kg: toleranceKg,
    excess_kg: excessKg,
    cargo_measure: contada ? "UNIDADES" : "PESO",
    tolerance_units: toleranceUnits,
    excess_units: excessUnits,
    responsable_sugerido: responsableSugerido,
    // `within === true` y no `within` a secas: con `null` —fechas incoherentes
    // o faltantes— la novedad NO sale reclamable. Es la diferencia entre decir
    // «no se puede evaluar» y decir «sí, reclame».
    // `claimable` mira el exceso de la medida QUE CORRESPONDA. Antes miraba
    // solo el de peso, así que un faltante de seis sacos con `excess_kg` nulo
    // salía reclamable por casualidad y no por la regla.
    claimable: within === true && (contada
      ? (excessUnits == null || excessUnits > 0)
      : (excessKg == null || excessKg > 0)),
    fechas_incoherentes: fechasIncoherentes || undefined,
    warning: avisoTolerancia
      ? avisoTolerancia
      : fechasIncoherentes
      ? `La novedad se detectó el ${detected}, ANTES de la entrega del ` +
        `${delivered}. El plazo del artículo 1028 se cuenta desde la entrega, ` +
        `así que con estas fechas no se puede evaluar si el reclamo está en ` +
        `plazo. Revise si se intercambiaron: están juntas en el formulario. ` +
        `Si de verdad se detectó antes —un robo en tránsito—, la fecha de ` +
        `entrega es la que hay que corregir.`
      : within === false
      ? "Fuera del plazo de protesta: el reclamo al transportador se pierde."
      : null,
  };
}

// ─── Tiempos legales ─────────────────────────────────────────────────────────

// El Decreto 1017 limita a ocho horas el cargue y el descargue. Lo que pase
// de ahí se cobra como tiempo de espera al generador de la carga.
function operationTimes(dispatch) {
  const loading   = hoursBetween(dispatch.loading_started_at, dispatch.loading_ended_at);
  const unloading = hoursBetween(dispatch.unloading_started_at, dispatch.unloading_ended_at);
  const transit   = hoursBetween(dispatch.departed_at, dispatch.arrived_at);
  return {
    loading_hours: loading,
    unloading_hours: unloading,
    transit_hours: transit,
    loading_excess: loading != null ? round(Math.max(0, loading - MAX_LOADING_HOURS)) : null,
    unloading_excess: unloading != null ? round(Math.max(0, unloading - MAX_LOADING_HOURS)) : null,
    exceeds_legal_limit: (loading != null && loading > MAX_LOADING_HOURS)
                      || (unloading != null && unloading > MAX_LOADING_HOURS),
  };
}

// El RNDC no expide manifiesto si el flete está por debajo del mínimo oficial.
function checkFreightFloor({ freightValue, sicetacMinimum }) {
  if (sicetacMinimum == null) {
    return { ok: true, checked: false,
             note: "Sin referencia del mínimo oficial: verificar antes de expedir el manifiesto." };
  }
  const value = Number(freightValue), floor = Number(sicetacMinimum);
  if (!(value > 0)) return { ok: false, error: "FREIGHT_REQUIRED" };
  if (value < floor) {
    return { ok: false, error: "FREIGHT_BELOW_MINIMUM", freight: value, minimum: floor,
             shortfall: round(floor - value),
             detail: "El registro nacional no expide manifiesto por debajo del mínimo oficial." };
  }
  return { ok: true, checked: true, margin: round(value - floor) };
}

// ─── Anticipos ───────────────────────────────────────────────────────────────

// ─── GOS-190 · LEGALIZAR UN ANTICIPO, QUE NO EXISTÍA ────────────────────────
//
// `ct_advance_settlements` se LEÍA en dos sitios y nadie la escribía nunca:
//
//   · `advanceBalance` calcula `settled_value` y `fully_settled` sumándola, así
//     que TODO anticipo de flete quedaba eternamente pendiente;
//   · `advancesByCarrier` arma el consolidado por transportadora con lo no
//     legalizado y su antigüedad, que es —dice el comentario de esa función—
//     «una cifra que alguien usa para cobrar».
//
// O sea que GLV le cobraba a cada transportadora el anticipo COMPLETO como no
// legalizado, incluso el que el conductor ya había legalizado con facturas de
// combustible y peajes en la mano. La plata salió y no había forma de registrar
// que volvió en soportes.
//
// Lo encontró el barrido de tablas que nadie escribe (GOS-186) y la misma
// técnica que destapó el medio millón de la caja menor: seguir el dinero por la
// máquina de estados en vez de leer la función sola.
//
// LO QUE NO DECIDO YO
//
//   · QUÉ SOPORTE VALE. `evidence_type` es texto y el valor por omisión es
//     FACTURA; no armo una lista cerrada porque un peaje y un tanqueo no
//     siempre traen factura, y cerrar la lista dejaría al conductor sin poder
//     legalizar lo que sí trajo.
//   · SI SE PUEDE LEGALIZAR MÁS DE LO ENTREGADO. Eso sí lo rechazo, y no es
//     una regla de negocio: es aritmética. Un anticipo de un millón legalizado
//     con un millón doscientos no es un anticipo legalizado, es un reembolso de
//     doscientos mil que necesita su propio documento. El rechazo lo dice con
//     esas palabras en vez de dejar el saldo en negativo.
// ─── GOS-190 · LA LISTA DE ANTICIPOS, QUE TAMPOCO EXISTÍA ───────────────────
//
// `advancesByCarrier` devuelve el CONSOLIDADO por transportadora, sin ids: con
// eso se puede ver cuánto debe cada una y no se puede legalizar ninguno, porque
// legalizar necesita el anticipo. Era la otra mitad del mismo hueco.
//
// Se reusa la aritmética del consolidado —misma consulta acotada, mismas sumas
// por moneda— en vez de escribir una segunda: dos consultas que calculan lo
// legalizado se desvían, y la que se desvía es siempre la que nadie mira.
function anticipos(userId = null) {
  const f = filtroDeUsuario(userId, "a");
  const rows = db.prepare(`SELECT a.id, a.advance_code, a.carrier_name,
      a.advance_value, a.currency, a.concept, a.status, a.disbursed_at,
      a.dispatch_id
    FROM ct_advances a
   WHERE a.status != 'ANULADO' AND ${f.sql}
   ORDER BY a.id DESC LIMIT 200`).all(...f.params);

  if (!rows.length) return [];

  const porAnticipo = db.prepare(
    `SELECT advance_id, value FROM ct_advance_settlements
      WHERE advance_id IN (${rows.map(() => "?").join(",")})`)
    .all(...rows.map(r => r.id));
  const liquidadoDe = new Map();
  for (const l of porAnticipo) {
    if (!liquidadoDe.has(l.advance_id)) liquidadoDe.set(l.advance_id, []);
    liquidadoDe.get(l.advance_id).push(l.value ?? 0);
  }

  return rows.map(r => {
    const moneda = r.currency || "COP";
    const legalizado = M.toDecimal(M.sumRates(
      liquidadoDe.get(r.id) || [], moneda, 2));
    return { ...r,
      settled_value: round(legalizado),
      pending: round(r.advance_value - legalizado),
      fully_settled: round(legalizado) >= r.advance_value,
      // La moneda supuesta se dice acá también: un listado de plata sin moneda
      // que no avisa es el mismo defecto que GOS-137 cerró en el saldo.
      moneda_supuesta: r.currency ? null :
        `Este anticipo no tiene moneda registrada y se calculó en ${moneda}.` };
  });
}

function legalizarAnticipo({ advanceId, evidenceRef, evidenceType = "FACTURA",
                             value, note, userId = null } = {}) {
  const saldo = advanceBalance(advanceId, userId);
  if (!saldo) return { ok: false, error: "ANTICIPO_NO_EXISTE" };

  if (!String(evidenceRef ?? "").trim()) {
    return { ok: false, error: "SOPORTE_REQUERIDO",
             detail: "Legalizar sin decir con qué soporte deja el anticipo " +
                     "legalizado y sin nada que mostrar: la referencia del " +
                     "soporte es lo único que después se puede buscar." };
  }

  const moneda = saldo.currency || "COP";
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) {
    return { ok: false, error: "VALOR_INVALIDO", raw: String(value),
             detail: "El valor legalizado tiene que ser un número mayor que " +
                     "cero. Para corregir una legalización anterior no se usa " +
                     "un valor negativo: se anula la que estaba mal." };
  }

  // Aritmética, no regla de negocio: con el motor de dinero y no con coma
  // flotante, porque lo que se decide es si el anticipo quedó legalizado.
  const nuevoTotal = M.toDecimal(M.sumRates(
    [saldo.settled_value, v], moneda, 2));
  if (nuevoTotal > Number(saldo.advance_value)) {
    return { ok: false, error: "EXCEDE_EL_ANTICIPO",
             anticipo: Number(saldo.advance_value),
             legalizado: Number(saldo.settled_value), intento: v,
             detail: `El anticipo es de ${saldo.advance_value} y ya tiene ` +
                     `${saldo.settled_value} legalizado: estos ${v} lo dejarían ` +
                     `en ${nuevoTotal}. Lo que pasa del anticipo no es ` +
                     `legalización, es un reembolso al conductor y necesita su ` +
                     `propio documento.` };
  }

  // ─── GOS-272 · LA LEGALIZACIÓN SE ACOTA SOLA ────────────────────────────
  //
  // Era un INSERT normal, y el alcance venía de `advanceBalance` unas líneas
  // más arriba —que sí lo comprueba y devuelve nulo para un anticipo ajeno—.
  // La detectora de alcance heredado lo marcaba, y tiene razón: una guarda que
  // está en otra función se borra en un refactor sin que nada avise, y acá lo
  // que se escribe es la legalización de un anticipo de flete, o sea plata.
  //
  // `INSERT … SELECT` que no inserta nada si el anticipo no está en el
  // alcance, con la condición escrita LITERALMENTE para que la detectora la
  // vea: una condición interpolada le resulta invisible.
  // `filtroDeUsuario` devuelve `{ sql, params }` —lo leí en vez de suponerlo,
  // que es donde me equivoqué cinco veces en esta sesión— y `ct_advances`
  // tiene su propia columna de empresa, así que no hace falta unir con el
  // despacho: el filtro va directo sobre el anticipo.
  const fl = filtroDeUsuario(userId, "a");
  const info = db.prepare(`INSERT INTO ct_advance_settlements
      (advance_id, evidence_ref, evidence_type, value, approved_by, note)
    SELECT a.id, ?, ?, ?, ?, ?
      FROM ct_advances a
     WHERE a.id = ? AND ${fl.sql}`)
    .run(String(evidenceRef).trim(),
         String(evidenceType || "FACTURA").trim().toUpperCase(), v,
         userId ?? null, note || null,
         advanceId, ...fl.params);
  if (!info.changes) {
    // El INSERT acotado puede no insertar nada: si el anticipo dejó de estar
    // en el alcance entre la comprobación y esta línea, no hay fila. Decirlo
    // es la diferencia entre «se guardó» y una respuesta que miente.
    return { ok: false, error: "ANTICIPO_NO_EXISTE", advance_id: advanceId,
             detail: "El anticipo dejó de estar disponible mientras se " +
                     "registraba la legalización." };
  }

  const despues = advanceBalance(advanceId, userId);
  return { ok: true, id: info.lastInsertRowid,
           legalizado: despues.settled_value, pendiente: despues.pending,
           fully_settled: despues.fully_settled,
           ...(despues.fully_settled
               ? { aviso: "El anticipo quedó legalizado por completo: deja de " +
                          "contar como pendiente en el consolidado de la " +
                          "transportadora." }
               : {}) };
}

// Las legalizaciones de un anticipo. Guardar sin poder consultar deja a quien
// legaliza sin poder mostrar nada, que es la mitad del defecto que esto cierra.
function legalizacionesDe(advanceId, userId = null) {
  const saldo = advanceBalance(advanceId, userId);
  if (!saldo) return null;

  // GOS-294 · EL FILTRO VA DENTRO, Y LO PIDIÓ LA DETECTORA HEREDADA.
  //
  // Decía que el alcance venía de `advanceBalance`, que ya acotó. Eso es el
  // patrón «salvado por el vecindario»: una guarda que vive en otra llamada se
  // borra en un refactor sin que nada avise, y acá lo que se lista son los
  // soportes de plata entregada a un transportador.
  //
  // `ct_advance_settlements` no tiene columna de empresa —cuelga del anticipo,
  // que sí la tiene— así que el filtro se escribe LITERALMENTE unido al padre.
  // La detectora lee el texto de la consulta: uno interpolado le es invisible.
  // El filtro va CALIFICADO con el alias del anticipo: `users` también tiene
  // `organization_id`, y sin calificar SQLite responde «ambiguous column name»
  // —en tiempo de CONSULTA, no al preparar, así que solo se ve al llamar—. Me
  // costó una corrida del suite completo.
  const fs3 = filtroDeUsuario(userId, "a");
  const filas = db.prepare(`SELECT s.*, u.name AS approved_by_name
       FROM ct_advance_settlements s
       JOIN ct_advances a ON a.id = s.advance_id
       LEFT JOIN users u ON u.id = s.approved_by
      WHERE s.advance_id = ? AND ${fs3.sql}
      ORDER BY s.settled_at, s.id`).all(advanceId, ...fs3.params);

  return { ...saldo, legalizaciones: filas };
}

// ═══ GOS-294 · EL ANTICIPO DE FLETE SE APRUEBA Y SE DESEMBOLSA ══════════════
//
// LO QUE SE MIDIÓ ANTES DE ESCRIBIR UNA LÍNEA
//
// **Cero `UPDATE ct_advances` en todo el código.** El anticipo nacía con
// `status: 'SOLICITADO'` y nada volvía a tocarlo nunca. Las columnas
// `approved_by`, `approved_at` y `disbursed_at` existen desde el principio y
// **ninguna consulta las escribía**.
//
// LAS TRES CONSECUENCIAS, TODAS MEDIBLES
//
// 1. Un anticipo de flete no se podía aprobar ni desembolsar: quedaba
//    SOLICITADO para siempre, y cualquier pantalla que filtre por estado
//    mostraba todo como pendiente de pedir.
// 2. `advancesByCarrier` calcula la antigüedad con `if (pending > 0 &&
//    r.disbursed_at)`, y `disbursed_at` siempre era NULO: **el aviso de 30 y 60
//    días no se disparaba nunca**. Un aviso que no puede dispararse es peor que
//    no tenerlo, porque alguien cree que algo se está vigilando.
// 3. GLV le entrega plata al transportador y el sistema registraba solo la
//    SOLICITUD, no la salida.
//
// POR QUÉ ESTO NO ES UNA REGLA DE NEGOCIO INVENTADA
//
// El ciclo lo declara el propio esquema: `requested_at`, `approved_by`,
// `approved_at`, `disbursed_at`, `settled_value`. Solicitar, aprobar,
// desembolsar y legalizar. No elijo yo el camino: lo implemento. Lo que NO
// decido es el tope de quién aprueba cuánto —eso ya vive en el módulo de
// autoridad y esta función le pregunta—.

const ESTADOS_DE_ANTICIPO = {
  SOLICITADO:   ["APROBADO", "RECHAZADO", "ANULADO"],
  APROBADO:     ["DESEMBOLSADO", "ANULADO"],
  DESEMBOLSADO: ["ANULADO"],   // se cierra legalizando, no cambiando de estado
  RECHAZADO:    ["SOLICITADO", "ANULADO"],
  ANULADO:      [],
};

function pasoDeAnticipo(desde, hasta) {
  const permitidos = ESTADOS_DE_ANTICIPO[String(desde || "").toUpperCase()] || [];
  if (!permitidos.includes(hasta)) {
    return { ok: false, error: "TRANSICION_INVALIDA", from: desde, to: hasta,
      valid: permitidos,
      detail: `Un anticipo en ${desde} no pasa a ${hasta}. Desde ahí solo se ` +
              `puede ir a: ${permitidos.join(", ") || "ninguna parte"}.` };
  }
  return { ok: true };
}

/**
 * Aprobar un anticipo de flete. Escribe quién y cuándo, que es lo que después
 * se le muestra a quien pregunte por qué salió esa plata.
 */
function aprobarAnticipo({ advanceId, note, userId = null } = {}) {
  // La fila se lee ACÁ y no con `advanceBalance`: ése devuelve el SALDO
  // —valor, legalizado, pendiente— y NO el estado ni el autor, que es lo que
  // esta función necesita. Lo supuse y las cuatro llamadas devolvieron
  // «TRANSICION_INVALIDA desde undefined», que es el intérprete diciendo que
  // adiviné una forma en vez de leerla.
  const fl = filtroDeUsuario(userId);
  const a = db.prepare(`SELECT id, advance_code, status, created_by, currency,
        advance_value FROM ct_advances WHERE id = ? AND ${fl.sql}`)
    .get(advanceId, ...fl.params);
  if (!a) return { ok: false, error: "ANTICIPO_NO_EXISTE" };

  const paso = pasoDeAnticipo(a.status, "APROBADO");
  if (!paso.ok) return paso;

  // Quien aprueba no puede ser quien pidió: es la separación de funciones que
  // el resto del sistema ya aplica, y acá es plata que sale.
  if (userId && Number(a.created_by) === Number(userId)) {
    return { ok: false, error: "NO_SE_APRUEBA_A_SI_MISMO",
      detail: "Quien pidió el anticipo no lo aprueba. Es plata que sale, y una " +
              "sola persona pidiendo y aprobando es la combinación que la " +
              "separación de funciones existe para impedir." };
  }

  // El filtro de empresa va EN el UPDATE y no se apoya en la lectura de arriba:
  // el id viene de la petición.
  //
  // INMEDIBLE POR CONDUCTA, Y SE DICE: saboteé la línea quitando el filtro y la
  // prueba siguió verde, porque la lectura de arriba ya responde «no existe»
  // antes de llegar acá. Es defensa en profundidad —lo mismo que pasó en
  // GOS-282 con los requisitos aduaneros— así que se mide POR FORMA en la
  // prueba, no fingiendo que una prueba de conducta la cubre.
  const f = filtroDeUsuario(userId);
  const upd = db.prepare(`UPDATE ct_advances
      SET status = 'APROBADO', approved_by = ?, approved_at = ?
    WHERE id = ? AND status = 'SOLICITADO' AND ${f.sql}`)
    .run(userId, fecha.ahora(), a.id, ...f.params);
  if (!upd.changes) {
    return { ok: false, error: "NO_DISPONIBLE",
      detail: "Ese anticipo dejó de estar en SOLICITADO mientras se aprobaba." };
  }

  return { ok: true, id: a.id, advance_code: a.advance_code, status: "APROBADO",
    approved_at: fecha.ahora(), note: String(note ?? "").trim() || null };
}

/**
 * Registrar el desembolso. Es lo que arranca el reloj de la antigüedad: sin
 * esta fecha el aviso de 30 y 60 días no tiene desde cuándo contar.
 */
function desembolsarAnticipo({ advanceId, disbursedAt = null, userId = null } = {}) {
  // La fila se lee ACÁ y no con `advanceBalance`: ése devuelve el SALDO
  // —valor, legalizado, pendiente— y NO el estado ni el autor, que es lo que
  // esta función necesita. Lo supuse y las cuatro llamadas devolvieron
  // «TRANSICION_INVALIDA desde undefined», que es el intérprete diciendo que
  // adiviné una forma en vez de leerla.
  const fl = filtroDeUsuario(userId);
  const a = db.prepare(`SELECT id, advance_code, status, created_by, currency,
        advance_value FROM ct_advances WHERE id = ? AND ${fl.sql}`)
    .get(advanceId, ...fl.params);
  if (!a) return { ok: false, error: "ANTICIPO_NO_EXISTE" };

  const paso = pasoDeAnticipo(a.status, "DESEMBOLSADO");
  if (!paso.ok) return paso;

  // La fecha del desembolso es un DÍA de la operación, no un instante del
  // reloj del servidor: el servidor corre en UTC y la operación en UTC−5, y de
  // esta fecha sale la antigüedad que decide si un anticipo está vencido.
  const dia = fecha.leerDia(disbursedAt ?? fecha.hoy(), { campo: "disbursed_at" });
  if (!dia.ok) return { ok: false, error: dia.error, detail: dia.detail };
  if (dia.dia > fecha.hoy()) {
    return { ok: false, error: "FECHA_FUTURA",
      detail: `El desembolso está fechado ${dia.dia} y hoy es ${fecha.hoy()}: ` +
              `una plata que todavía no salió no empieza a envejecer.` };
  }

  const f = filtroDeUsuario(userId);
  const upd = db.prepare(`UPDATE ct_advances
      SET status = 'DESEMBOLSADO', disbursed_at = ?
    WHERE id = ? AND status = 'APROBADO' AND ${f.sql}`)
    .run(dia.dia, a.id, ...f.params);
  if (!upd.changes) {
    return { ok: false, error: "NO_DISPONIBLE",
      detail: "Ese anticipo dejó de estar en APROBADO mientras se desembolsaba." };
  }

  return { ok: true, id: a.id, advance_code: a.advance_code,
    status: "DESEMBOLSADO", disbursed_at: dia.dia,
    aviso: "Desde hoy cuenta la antigüedad: a los 30 y a los 60 días sin " +
           "legalizar, el consolidado por transportadora lo reporta vencido." };
}

function advanceBalance(advanceId, userId = null) {
  // GOS-73 · El saldo de un anticipo es plata de UNA empresa.
  //
  // Se leía por id a secas: con el número del anticipo de otra empresa del
  // grupo se veía su flete, su valor y cuánto le falta por legalizar. Un
  // anticipo ajeno responde «no existe», como el despacho ajeno, porque
  // distinguir los dos casos ya diría que existe.
  const f = filtroDeUsuario(userId);
  const a = db.prepare(
    `SELECT * FROM ct_advances WHERE id = ? AND ${f.sql}`).get(advanceId, ...f.params);
  if (!a) return null;
  // GOS-65 · La suma, en unidades menores y no en SQL. Lo que se decide con
  // este número es `fully_settled`, o sea si un anticipo de flete quedó
  // legalizado: una deriva por debajo deja un anticipo eternamente pendiente
  // por un centavo de ruido binario, y una por encima lo da por legalizado
  // faltando plata.
  //
  // ─── GOS-137 · LA MONEDA, QUE ANTES SE SUPONÍA ────────────────────────────
  //
  // Acá decía que `ct_advances` no tiene columna de moneda y que se asumía el
  // peso «porque el anticipo de ruta del transporte terrestre colombiano se da
  // en efectivo y en pesos». La suposición quedaba escrita, que era lo correcto
  // mientras la columna no existiera.
  //
  // Ya existe, y sale del DESPACHO: el anticipo es contra ese flete, así que su
  // moneda es la del flete. No es una regla nueva —`freight_currency` ya se
  // escribía— era una que se perdía al pasar al anticipo.
  //
  // CUANDO NO SE SABE, SE DICE. Un anticipo viejo, o uno pedido antes de que
  // exista el despacho, tiene la columna nula. Ahí se calcula con el exponente
  // del peso —dos decimales, igual que el dólar, así que el redondeo no cambia—
  // y la respuesta lo INFORMA en `moneda_supuesta`. Un número sin moneda que no
  // avisa es el defecto; con aviso es un dato incompleto que alguien puede
  // completar.
  const moneda = a.currency || "COP";
  // GOS-272 · Acotada por su anticipo DENTRO de la consulta, y no por la
  // comprobación de arriba: el filtro no puede depender de que una guarda siga
  // estando cerca. Condición literal, por la detectora.
  const fs2 = filtroDeUsuario(userId, "a");
  const liquidaciones = db.prepare(`
    SELECT l.value FROM ct_advance_settlements l
      JOIN ct_advances a ON a.id = l.advance_id
     WHERE l.advance_id = ? AND ${fs2.sql}`)
    .all(advanceId, ...fs2.params);
  const settled = M.toDecimal(M.sumRates(
    liquidaciones.map(l => l.value ?? 0), moneda, 2));
  return {
    advance_value: a.advance_value,
    settled_value: round(settled),
    pending: round(a.advance_value - settled),
    fully_settled: round(settled) >= a.advance_value,
    currency: a.currency ?? null,
    moneda_supuesta: a.currency ? null :
      `Este anticipo no tiene moneda registrada y se calculó en ${moneda}. ` +
      `Viene de antes de que la columna existiera, o se pidió sin despacho. ` +
      `Registre el despacho del flete para que la moneda salga de él.`,
  };
}

// Consolidado por transportadora con la antigüedad de lo no legalizado.
function advancesByCarrier(userId = null) {
  // GOS-65 · Igual que arriba: no se suma en SQL. Acá además alimenta el
  // consolidado por transportadora, o sea una cifra que alguien usa para
  // cobrar.
  //
  // GOS-73 · Y ACOTADO POR EMPRESA, que es lo que le faltaba.
  //
  // Este consolidado sumaba los anticipos de TODAS las empresas del grupo en
  // una sola cifra por transportadora. Es la cifra con la que alguien le cobra
  // a un transportador lo que no ha legalizado: mezclar cuatro empresas ahí no
  // es una fuga de lectura, es un cobro equivocado.
  // GOS-137 · El NIT de la transportadora viaja con el consolidado.
  //
  // LA PANTALLA LO PEDÍA Y LA API NO LO DABA: `ModulePanels.jsx` muestra la
  // tabla «Anticipos por transportadora» con cuatro columnas —`carrier_nit`,
  // `advance_total`, `settled_total` y `balance`— y esta función devolvía
  // `carrier`, `total`, `settled` y `pending`. Las cuatro columnas salían EN
  // BLANCO: el NIT, lo entregado, lo legalizado y el saldo.
  //
  // O sea que la cifra con la que alguien le cobra a un transportador no estaba
  // en pantalla, y la tabla parecía funcionar porque la columna del CONTEO sí
  // coincidía de nombre. Es la tercera vez en este proyecto que una pantalla
  // lee campos con otro nombre; las dos anteriores fueron el botón de emitir
  // que nunca aparecía y las diez pantallas sin endpoint.
  //
  // Los nombres que se conservan son los de la PANTALLA, por dos razones: son
  // los más explícitos —«balance» dice qué es, «pending» no dice de qué— y
  // cambiar la pantalla dejaría los nombres viejos en una API que nadie más
  // consume. Las pruebas que usaban los viejos se actualizan con el motivo.
  const f = filtroDeUsuario(userId, "a");
  const rows = db.prepare(`SELECT a.carrier_name, a.id, a.advance_value, a.status,
      a.disbursed_at, a.currency, c.nit AS carrier_nit
    FROM ct_advances a
    LEFT JOIN port_carriers c ON c.id = a.carrier_id
   WHERE a.status != 'ANULADO' AND ${f.sql}`).all(...f.params);

  // Las legalizaciones se traen SOLO de los anticipos que ya pasaron el
  // filtro, y no todas para después cruzarlas: una legalización ajena no tiene
  // por qué viajar hasta acá para que luego nadie la use.
  const porAnticipo = rows.length
    ? db.prepare(`SELECT advance_id, value FROM ct_advance_settlements
        WHERE advance_id IN (${rows.map(() => "?").join(",")})`).all(...rows.map(r => r.id))
    : [];
  const liquidadoDe = new Map();
  for (const l of porAnticipo) {
    if (!liquidadoDe.has(l.advance_id)) liquidadoDe.set(l.advance_id, []);
    liquidadoDe.get(l.advance_id).push(l.value ?? 0);
  }
  for (const r of rows) {
    // GOS-137 · Cada anticipo suma en SU moneda. El exponente del peso y el del
    // dólar son los mismos, así que el redondeo no cambia; lo que cambia es que
    // el consolidado de abajo ya puede decir si está mezclando monedas, y antes
    // ni podía preguntarlo.
    r.settled = M.toDecimal(M.sumRates(liquidadoDe.get(r.id) || [], r.currency || "COP", 2));
  }

  // ─── GOS-137 · SE AGRUPA POR TRANSPORTADORA **Y MONEDA** ──────────────────
  //
  // Agrupaba solo por transportadora, así que un transportador con anticipos en
  // pesos y en dólares quedaba con UNA cifra que sumaba las dos. Mil dólares y
  // mil pesos daban dos mil de algo que no existe, y con esa cifra alguien
  // cobra.
  //
  // Es la misma clase que GOS-98 cerró en la liquidación portuaria —«en dos
  // monedas guarda solo el total de una»— y antes de este commit no se podía ni
  // detectar, porque el anticipo no tenía moneda.
  //
  // Una fila por transportadora y moneda. La fila dice su moneda, así que quien
  // cobra ve «USD 1.000» y «COP 1.000» en vez de «2.000».
  // ─── GOS-195 · LA ANTIGÜEDAD, CON EL MISMO ANCLAJE EN LOS DOS LADOS ──────
  //
  // Era `new Date()` —un INSTANTE— restado de la medianoche UTC del día del
  // desembolso. Mezclar un instante con una medianoche da una antigüedad que se
  // corre un día cerca del borde, y lo que decide es en qué tramo de mora cae
  // el anticipo: 30 días o 60.
  //
  // `fecha.diasEntre` ancla los DOS lados al mediodía UTC, que es lo que
  // mantiene la cuenta estable en cualquier zona del continente. El motivo
  // largo está en `utils/fechaLocal.js`.
  const hoyLocal = fecha.hoy();
  const byCarrier = new Map();
  for (const r of rows) {
    const nombre = r.carrier_name || "Sin transportadora";
    const moneda = r.currency || null;
    const key = `${nombre}\u0000${moneda ?? ""}`;
    if (!byCarrier.has(key)) {
      byCarrier.set(key, { carrier: nombre, carrier_nit: r.carrier_nit ?? null,
                           currency: moneda, advances: 0, advance_total: 0,
                           settled_total: 0, balance: 0,
                           overdue_30: 0, overdue_60: 0,
                           // Cuando el anticipo no trae moneda se calcula con el
                           // exponente del peso y se DICE, en vez de presentar
                           // una cifra sin unidad como si la tuviera.
                           ...(moneda ? {} : { moneda_supuesta:
                             "Estos anticipos no tienen moneda registrada y se " +
                             "calcularon en COP. Vienen de antes de que la " +
                             "columna existiera, o se pidieron sin despacho." }) });
    }
    const slot = byCarrier.get(key);
    // El NIT se completa si alguna de las filas del grupo lo trae: el anticipo
    // pedido sin `carrier_id` deja el nombre y no el NIT.
    if (!slot.carrier_nit && r.carrier_nit) slot.carrier_nit = r.carrier_nit;
    const pending = round(r.advance_value - r.settled);
    slot.advances++;
    slot.advance_total = round(slot.advance_total + r.advance_value);
    slot.settled_total = round(slot.settled_total + r.settled);
    slot.balance = round(slot.balance + pending);
    if (pending > 0 && r.disbursed_at) {
      const days = fecha.diasEntre(r.disbursed_at, hoyLocal) ?? 0;
      if (days > 60)      slot.overdue_60 = round(slot.overdue_60 + pending);
      else if (days > 30) slot.overdue_30 = round(slot.overdue_30 + pending);
    }
  }
  return [...byCarrier.values()].sort((a, b) => b.balance - a.balance);
}

// ─── Cola del registro nacional ──────────────────────────────────────────────

// Se persiste antes de enviar y se reintenta. Un error de red se reintenta;
// uno de validación necesita que alguien corrija.
// GOS-51 · Qué documento del RNDC es un envío.
//
// La columna del despacho donde va el radicado depende de esto, y no se deduce
// del número de proceso: la numeración la fija el Ministerio de Transporte y
// cambia, y un número que yo recuerde no es una fuente. Este repositorio ya
// tiene anotado un defecto por escribir un número legal sin citarlo.
//
// OTRO existe para los procesos que no llenan ninguna de las dos columnas del
// despacho —cumplimientos, novedades, terceros—: el radicado queda en la cola,
// que es donde corresponde, y nada se inventa.
const RNDC_DOCUMENTS = ["REMESA", "MANIFIESTO", "OTRO"];

// GOS-59 · Cómo se mide una carga, y es una lista cerrada porque el valor
// DECIDE si la tolerancia de merma aplica.
//
//   PESO      granel: se pesa, y la merma existe. La tolerancia pactada aplica.
//   UNIDADES  contada —sacos, bultos, cajas, animales—: lo despachado debe
//             llegar completo. La tolerancia NO aplica.
const CARGO_MEASURES = ["PESO", "UNIDADES"];

// A qué columna del despacho va el radicado de cada documento.
const COLUMNA_DE_RADICADO = { REMESA: "rndc_remesa", MANIFIESTO: "rndc_manifiesto" };

function enqueueRndc({ dispatchId, processId, processName, payload, documentKind,
                       userId = null }) {
  if (!processId) return { ok: false, error: "PROCESS_REQUIRED" };

  // ─── GOS-73 · De qué empresa es este envío ────────────────────────────────
  //
  // La cola no tenía columna de organización NI `created_by`: nada decía quién
  // encoló. Y `enqueueRndc` ni siquiera recibía el usuario, así que tampoco
  // comprobaba que el despacho fuera de quien encola.
  //
  // Eso es más que una fuga de lectura: encolar contra el despacho de otra
  // empresa hace que el radicado que devuelva el RNDC se escriba —o se intente
  // escribir— en el manifiesto ajeno. El número con el que un conductor
  // responde en un puesto de control no puede venir del despacho de otro.
  //
  // La empresa sale del DESPACHO cuando lo hay, porque un envío al RNDC es
  // sobre una carga concreta; y de quien encola cuando no lo hay.
  //
  // Y SI NO HAY NI DESPACHO NI USUARIO, NO SE DEJA EN NULO
  //
  // Defecto mío, encontrado por una prueba de GOS-72 que se puso roja: una
  // tarea del sistema encola sin usuario, y la primera versión de esto
  // guardaba `organization_id` nulo. El filtro es `organization_id = ?` y nada
  // es igual a nulo, así que esa fila quedaba INVISIBLE para todas las
  // empresas —incluida la que la encoló—: un envío al RNDC que nadie puede
  // volver a ver ni marcar. Esconder datos es peor que el defecto que esto
  // viene a cerrar, y es la misma regla que la migración ya tenía escrita.
  const fd = filtroDeUsuario(userId, "d");
  let organizationId = organizacionDeUsuario(userId);
  if (dispatchId) {
    const d = db.prepare(
      `SELECT d.id, d.organization_id FROM ct_dispatches d
        WHERE d.id = ? AND ${fd.sql}`).get(dispatchId, ...fd.params);
    // «No existe» y no «no es suyo»: distinguirlos diría qué despachos tienen
    // las otras empresas del grupo.
    if (!d) return { ok: false, error: "DISPATCH_NOT_FOUND" };
    organizationId = d.organization_id ?? organizationId;
  }
  if (organizationId == null) organizationId = organizacionPropia();

  // No es requerido: la cola ya existía sin este dato y hay filas sin él. Lo
  // que SÍ se hace es rechazar un valor que no sea de la lista, porque un
  // documento mal declarado escribiría el radicado en la columna equivocada,
  // y un manifiesto radicado anotado como remesa es peor que no anotarlo.
  const doc = listas.valorDeLista(documentKind, RNDC_DOCUMENTS, "document_kind");
  if (!doc.ok) return doc;

  const body = typeof payload === "string" ? payload : JSON.stringify(payload ?? {});
  const key = crypto.createHash("sha256")
    .update(`${dispatchId ?? "s"}:${processId}:${body}`).digest("hex");
  // ALCANCE GLOBAL A PROPOSITO: `idempotency_key` tiene UNIQUE a nivel de
  // tabla, así que la pregunta «¿ya existe esta clave?» es global por
  // construcción. Acotarla por empresa haría que una clave de otra empresa NO
  // se encontrara acá y el INSERT de abajo reventara contra el UNIQUE con un
  // error de base de datos en vez de una respuesta. Se busca global y se
  // compara la empresa DESPUÉS, que es lo que protege sin romper el índice.
  const existing = db.prepare(
    "SELECT id, status, organization_id FROM ct_rndc_queue WHERE idempotency_key = ?").get(key);
  if (existing) {
    // La clave sale de despacho + proceso + cuerpo. Con despacho ya está
    // comprobado que es nuestro; sin despacho, dos empresas pueden generar la
    // misma clave con el mismo proceso y el mismo cuerpo. En ese caso NO se
    // devuelve el id ajeno: con él se podría marcar el resultado de una
    // radicación que no es suya.
    if (existing.organization_id != null && organizationId != null
        && existing.organization_id !== organizationId) {
      return { ok: false, error: "CLAVE_EN_USO",
               detail: "Otro envío con el mismo proceso y el mismo cuerpo ya está " +
                       "en la cola. Si es un envío distinto, encólelo con su despacho " +
                       "para que no comparta clave." };
    }
    return { ok: true, id: existing.id, duplicate: true, status: existing.status };
  }

  const info = db.prepare(`INSERT INTO ct_rndc_queue
    (dispatch_id, process_id, process_name, payload, idempotency_key, document_kind,
     organization_id)
    VALUES (?,?,?,?,?,?,?)`).run(dispatchId ?? null, processId, processName ?? null,
                               body, key, doc.value, organizationId);
  return { ok: true, id: info.lastInsertRowid, duplicate: false,
    // Sin el documento declarado, el radicado no va a poder llegar al
    // despacho. Se avisa al encolar y no al radicar, que es cuando ya no se
    // puede corregir sin rehacer el envío.
    ...(doc.value ? {} : { aviso:
      "Este envío no dice qué documento del RNDC es, así que cuando se radique " +
      "el número va a quedar solo en la cola y no en el despacho. Declare " +
      `document_kind: ${RNDC_DOCUMENTS.join(", ")}.` }) };
}

const TRANSIENT_ERRORS = ["TIMEOUT", "CONEXION", "SERVICIO_NO_DISPONIBLE", "HTTP_5XX"];

function markRndcResult({ queueId, success, radicationNo, errorCode, errorMessage,
                          userId = null }) {
  // GOS-73 · El envío se lee acotado por empresa. Marcar el resultado de una
  // radicación ajena escribiría el radicado del RNDC en la cola de otra
  // empresa y subiría sus intentos.
  const fq = filtroDeUsuario(userId);
  const q = db.prepare(
    `SELECT * FROM ct_rndc_queue WHERE id = ? AND ${fq.sql}`).get(queueId, ...fq.params);
  if (!q) return { ok: false, error: "QUEUE_ITEM_NOT_FOUND" };

  // GOS-51 · Una radicación aceptada no se vuelve a marcar.
  //
  // Sin esto, llamar dos veces con éxito —un reintento del operador, un
  // conector que no vio la primera respuesta— sobreescribiría el radicado con
  // otro número y subiría `attempts`. El radicado del RNDC es el número con el
  // que el transportador responde ante una autoridad en carretera: el primero
  // que llegó es el bueno.
  if (q.status === "ACEPTADO" && q.radication_no) {
    return { ok: false, error: "YA_RADICADO", status: "ACEPTADO",
             radication_no: q.radication_no,
             detail: `Este envío ya quedó radicado con el número ` +
                     `${q.radication_no}. Si el RNDC devolvió otro, es un envío ` +
                     `distinto y hay que encolarlo aparte.` };
  }

  if (success) {
    // El filtro se deriva ACÁ y no se reusa el de la lectura: una comprobación
    // que de verdad protege está escrita junto a lo que protege.
    const fu = filtroDeUsuario(userId);
    db.prepare(`UPDATE ct_rndc_queue SET status = 'ACEPTADO', radication_no = ?,
      attempts = attempts + 1, last_attempt_at = datetime('now')
      WHERE id = ? AND ${fu.sql}`)
      .run(radicationNo ?? null, queueId, ...fu.params);

    // ─── El radicado llega al DESPACHO, que es donde se consulta ──────────
    //
    // EL DEFECTO QUE ESTO CIERRA
    //
    // `ct_dispatches.rndc_remesa` y `rndc_manifiesto` no las escribía nadie, y
    // la pantalla SÍ las muestra: `ModulePanels.jsx` imprime «Remesa RNDC» y
    // «Manifiesto RNDC» en la ficha del despacho. Dos campos que nunca podían
    // tener valor.
    //
    // Y no es cosmético: el número de la remesa y el del manifiesto son con lo
    // que el conductor responde en un puesto de control. Si el sistema no los
    // tiene, nadie los puede consultar cuando el conductor llama desde la
    // carretera, que es justo el momento en que se necesitan.
    // EL UPDATE VA ACOTADO POR ORGANIZACIÓN, Y NO ES CEREMONIA
    //
    // GOS-73 · Esto deducía la empresa de quién creó el despacho, porque
    // `ct_dispatches` no tenía columna propia. Desde GOS-72 la tiene, así que
    // usa el filtro genérico: la deducción dependía de que el creador siguiera
    // en la misma empresa, y si lo trasladaban el despacho se mudaba con él.
    //
    // Sin esto, un `dispatch_id` en la cola apuntando al despacho de otra
    // empresa —un dato mal copiado, una fila heredada de antes del alcance—
    // escribiría el radicado en el despacho ajeno. Y un radicado del RNDC en el
    // despacho equivocado es peor que ninguno: el conductor daría un número que
    // no corresponde a su carga en un puesto de control.
    //
    // Es la misma técnica que GOS-41 usó para el evento de caja, y por la misma
    // razón: me negué a subir el trinquete de deuda heredada y preferí acotar la
    // escritura. Un trinquete que cede cada vez que estorba no protege nada.
    //
    // `userId` opcional: cuando no se sabe quién actúa —una tarea del sistema—
    // no se escribe en el despacho y se dice por qué, en vez de escribir sin
    // comprobar.
    const columna = COLUMNA_DE_RADICADO[q.document_kind];
    let enElDespacho = false;
    if (columna && q.dispatch_id && radicationNo && userId) {
      const fdd = filtroDeUsuario(userId);
      const hecho = db.prepare(
        `UPDATE ct_dispatches SET ${columna} = ?
          WHERE id = ? AND ${fdd.sql}`)
        .run(radicationNo, q.dispatch_id, ...fdd.params);
      enElDespacho = hecho.changes > 0;
    }

    const salida = { ok: true, status: "ACEPTADO", radication_no: radicationNo,
                     en_el_despacho: enElDespacho };
    if (!enElDespacho) {
      // Se dice POR QUÉ no llegó, que son tres razones distintas y cada una se
      // arregla de forma distinta.
      salida.aviso = !radicationNo
        ? "Radicación aceptada SIN número. El RNDC siempre devuelve uno: si no " +
          "llegó, la radicación no está confirmada y el despacho queda sin con " +
          "qué responder en un puesto de control."
        : !q.dispatch_id
        ? "Radicado guardado en la cola. Este envío no está ligado a ningún " +
          "despacho, así que no hay dónde anotarlo."
        : !userId
        ? "Radicado guardado en la cola. No se sabe quién registra el resultado, " +
          "así que no se escribe en el despacho sin comprobar de qué empresa es."
        : `Radicado guardado en la cola. Este envío está declarado como ` +
          `${q.document_kind || "sin documento"}, y solo REMESA y MANIFIESTO ` +
          `tienen columna en el despacho.`;
    }
    return salida;
  }

  const kind = TRANSIENT_ERRORS.includes(String(errorCode || "").toUpperCase())
    ? "TRANSITORIO" : "VALIDACION";
  const status = kind === "TRANSITORIO" ? "PENDIENTE" : "RECHAZADO";
  const fe = filtroDeUsuario(userId);
  db.prepare(`UPDATE ct_rndc_queue SET status = ?, error_code = ?, error_message = ?,
    error_kind = ?, attempts = attempts + 1, last_attempt_at = datetime('now')
    WHERE id = ? AND ${fe.sql}`)
    .run(status, errorCode ?? null, errorMessage ?? null, kind, queueId, ...fe.params);

  return { ok: true, status, error_kind: kind,
    detail: kind === "TRANSITORIO"
      ? "Error de transporte: se reintenta."
      : "Error de validación: requiere corrección manual." };
}

// GOS-64 · El año de la serie sale de `services/consecutivo.js`.
//
// Era `new Date().getFullYear()`, el reloj del proceso —UTC en producción—. El
// 31 de diciembre después de las 19:00 de Bogotá eso da el año siguiente, y el
// consecutivo sale en la serie entrante: el primer documento real de enero
// queda 00002 y la serie que cierra termina con un hueco. GOS-52 lo arregló en
// `animalHealth` y el arreglo llegó a una de doce copias.
// ─── GOS-130 · ACÁ HABÍA UN `nextCode` Y NADIE LO LLAMABA ───────────────────
//
// Lo medí al migrar las series a numeración por empresa: este ayudante estaba
// exportado y NINGÚN módulo, ruta ni prueba lo invocaba. Los consecutivos del
// despacho terrestre los emite `services/entityCreate.js`, que tiene el suyo.
//
// POR QUÉ SE BORRA EN VEZ DE MIGRARSE
//
// Migrarlo habría sacado este archivo de la lista de series pendientes sin que
// un solo documento cambiara de numeración: la lista habría dicho «migrado»
// sobre una función que no numera nada. Un trinquete que cuenta código muerto
// mide menos de lo que parece, y el que cuenta mal es peor que el que falta.

module.exports = {
  aprobarAnticipo, desembolsarAnticipo, ESTADOS_DE_ANTICIPO,
  ESTADOS_TERMINALES,
  TRANSITIONS, STATE_STAMP, ISSUE_TYPES, ALERT_TYPES, EVENT_SOURCES,
  ADVANCE_CONCEPTS, MAX_LOADING_HOURS, TRANSIENT_ERRORS, RNDC_DOCUMENTS, CARGO_MEASURES,
  canTransition, transition, recordWeights, hoursBetween, cruceDePesos,
  protestDeadline, evaluateIssue, operationTimes, checkFreightFloor,
  registrarPosicion, rastroDe, levantarAlerta, atenderAlerta, alertasDe,
  rutas, puntosDeRuta, definirPuntoDeControl, planDeRecorrido,
  SEVERIDADES,
  advanceBalance, advancesByCarrier, anticipos,
  legalizarAnticipo, legalizacionesDe,
  enqueueRndc, markRndcResult,
  round,
};
