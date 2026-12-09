"use strict";
// ─── GOS-123 · LA REMISIÓN ──────────────────────────────────────────────────
//
// El documento que viaja con la carga. El motivo de que exista está en
// `db/schema/remissions.js`, y en una frase: el acta de recibo comparaba lo
// recibido contra lo PLANEADO, y un reclamo se sostiene comparando lo que se le
// ENTREGÓ al transportador contra lo que descargó.
//
// Todo lo que la remisión dice se deriva del despacho. No se teclea nada de la
// carga: pedirlo otra vez crearía un tercer número del mismo hecho.

const db = require("../db/database");
const tenant = require("./tenantScope");
const consecutivo = require("./consecutivo");
const fecha = require("../utils/fechaLocal");

const filtroDe = tenant.filtroDeActor;

// ─── De dónde sale la cantidad que viaja ────────────────────────────────────
//
// Importa y queda escrito en el documento, porque cambia cuánto vale en un
// reclamo:
//
//   PESAJE  el neto de la báscula. Es el bueno: es lo que se entregó.
//   CONTEO  las unidades contadas al cargar.
//   PLAN    lo planeado, porque el despacho todavía no tiene pesaje ni conteo.
//           La remisión se emite igual —hay operaciones donde el papel sale
//           antes de la báscula— pero AVISA, porque contra un plan el reclamo
//           vuelve a comparar lo que no se entregó.
function cantidadQueViaja(d) {
  if (d.net_kg != null) {
    return { fuente: "PESAJE", net_kg: Number(d.net_kg),
             units: d.planned_units ?? null };
  }
  if (d.cargo_measure === "UNIDADES" && d.planned_units != null) {
    // Hoy el despacho no tiene columna de unidades CONTADAS al cargar: lo
    // único que hay es lo planeado. Así que esto es PLAN y se dice, en vez de
    // llamarlo CONTEO porque suena mejor.
    return { fuente: "PLAN", net_kg: d.planned_kg ?? null,
             units: Number(d.planned_units) };
  }
  if (d.planned_kg != null) {
    return { fuente: "PLAN", net_kg: Number(d.planned_kg),
             units: d.planned_units ?? null };
  }
  return null;
}

function emitir(datos, user) {
  const b = datos || {};
  const alc = tenant.scope(user);
  if (!alc.ok) return { ok: false, error: alc.error, detail: alc.detail };

  const fd = filtroDe(user, "d");
  const d = db.prepare(
    `SELECT d.* FROM ct_dispatches d WHERE d.id = ? AND ${fd.sql}`)
    .get(b.dispatch_id, ...fd.params);
  if (!d) {
    // No se distingue «no existe» de «es de otra empresa», igual que en el
    // acta: distinguirlas diría qué ids de despacho tienen las otras empresas.
    return { ok: false, error: "DESPACHO_NO_DISPONIBLE",
             detail: "Ese despacho no existe o no es de su organización." };
  }

  const f = filtroDe(user);
  const viva = db.prepare(
    `SELECT id, remission_code, issued_at FROM ct_remissions
      WHERE dispatch_id = ? AND status = 'EMITIDA' AND ${f.sql}`)
    .get(d.id, ...f.params);
  if (viva) {
    // Dos remisiones vivas del mismo despacho son dos papeles que dicen qué
    // viaja, y el día del reclamo cada parte presenta el que le conviene.
    return { ok: false, error: "YA_TIENE_REMISION",
             remission_id: viva.id, remission_code: viva.remission_code,
             detail: `Este despacho ya tiene remisión (${viva.remission_code}, ` +
                     `del ${String(viva.issued_at).slice(0, 10)}). Si hay que ` +
                     `corregirla, anúlela con su motivo y emita otra: dos ` +
                     `remisiones vivas del mismo despacho son dos papeles que ` +
                     `dicen qué viaja.` };
  }

  const cantidad = cantidadQueViaja(d);
  if (!cantidad) {
    return { ok: false, error: "DESPACHO_SIN_CANTIDAD",
             detail: "El despacho no tiene peso ni unidades, así que no hay " +
                     "nada que la remisión pueda decir que viaja. Registre el " +
                     "pesaje o la cantidad planeada primero." };
  }

  // GOS-126 · La serie es POR EMPRESA: dos empresas del grupo no comparten
  // numeración, y el código lleva la empresa dentro para que se identifique sin
  // ir a buscar la fila.
  const code = consecutivo.porPrefijoYAnio(
    "REM", "ct_remissions", "remission_code", 5,
    { organizationId: alc.organizationId ?? null });

  const info = db.prepare(`INSERT INTO ct_remissions
    (remission_code, dispatch_id, organization_id, client_name, product, lot_ref,
     cargo_measure, units, cargo_unit_name, net_kg, origin, destination,
     carrier_name, vehicle_plate, trailer_plate, driver_name, driver_document,
     seal_numbers, quantity_source, issued_at, issued_by,
     received_by_name, received_by_document, signed_at, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    code, d.id, alc.organizationId ?? null,
    d.client_name ?? null, d.product ?? null, d.lot_ref ?? null,
    d.cargo_measure ?? null, cantidad.units, d.cargo_unit_name ?? null,
    cantidad.net_kg, d.origin ?? null, d.destination ?? null,
    d.carrier_name ?? null, d.vehicle_plate ?? null, d.trailer_plate ?? null,
    d.driver_name ?? null, d.driver_document ?? null, d.seal_numbers ?? null,
    cantidad.fuente,
    // La fecha de emisión es el día de la OPERACIÓN y no el del servidor: una
    // remisión emitida a las 19:30 de Bogotá no es de mañana.
    fecha.ahora(),
    user?.id ?? null,
    b.received_by_name ? String(b.received_by_name).trim() : null,
    b.received_by_document ? String(b.received_by_document).trim() : null,
    b.received_by_name && b.received_by_document ? fecha.ahora() : null,
    b.notes ? String(b.notes).trim() : null);

  const avisos = [];
  if (cantidad.fuente === "PLAN") {
    avisos.push("La cantidad de esta remisión sale del PLAN, no de la báscula " +
      "ni de un conteo. Un reclamo contra el transportador comparado con un " +
      "plan compara contra algo que nadie entregó: registre el pesaje y emita " +
      "la remisión de nuevo si todavía no ha salido el camión.");
  }
  if (!b.received_by_name || !b.received_by_document) {
    avisos.push("La remisión queda SIN el nombre y documento de quien recibe la " +
      "carga. Así no prueba que el transportador se la llevó: prueba que " +
      "alguien escribió que se la llevó, y eso se descubre el día del reclamo.");
  }

  return { ok: true, id: info.lastInsertRowid, remission_code: code,
           dispatch_code: d.dispatch_code, quantity_source: cantidad.fuente,
           net_kg: cantidad.net_kg, units: cantidad.units,
           ...(avisos.length ? { avisos } : {}) };
}

// ─── Firmar ─────────────────────────────────────────────────────────────────
//
// Separado de emitir porque el papel se imprime y se firma después, en el
// patio. Quien firma no es usuario del sistema: es el conductor.
function firmar(id, datos, user) {
  const b = datos || {};
  const f = filtroDe(user);
  const r = db.prepare(
    `SELECT * FROM ct_remissions WHERE id = ? AND ${f.sql}`).get(id, ...f.params);
  if (!r) return { ok: false, error: "REMISION_NO_DISPONIBLE" };
  if (r.status !== "EMITIDA") {
    return { ok: false, error: "REMISION_ANULADA",
             detail: "Una remisión anulada no se firma." };
  }
  const nombre = String(b.received_by_name || "").trim();
  const documento = String(b.received_by_document || "").trim();
  if (!nombre || !documento) {
    return { ok: false, error: "FIRMA_INCOMPLETA",
             detail: "La firma necesita el nombre Y el documento de quien recibe " +
                     "la carga. Un nombre sin documento no identifica a nadie el " +
                     "día del reclamo." };
  }
  db.prepare(`UPDATE ct_remissions
     SET received_by_name = ?, received_by_document = ?, signed_at = ?
     WHERE id = ? AND ${f.sql}`)
    .run(nombre, documento, fecha.ahora(), id, ...f.params);
  return { ok: true, id, remission_code: r.remission_code,
           received_by_name: nombre, received_by_document: documento };
}

// ─── Anular ─────────────────────────────────────────────────────────────────
function anular(id, datos, user) {
  const b = datos || {};
  const f = filtroDe(user);
  const r = db.prepare(
    `SELECT * FROM ct_remissions WHERE id = ? AND ${f.sql}`).get(id, ...f.params);
  if (!r) return { ok: false, error: "REMISION_NO_DISPONIBLE" };
  if (r.status === "ANULADA") {
    return { ok: false, error: "YA_ANULADA", annulled_at: r.annulled_at };
  }
  const motivo = String(b.reason || "").trim();
  if (!motivo) {
    // La misma regla que el ajuste de inventario y la corrección del acta: lo
    // que se deshace se explica, o en seis meses nadie sabe por qué.
    return { ok: false, error: "MOTIVO_REQUERIDO",
             detail: "Anular una remisión exige el motivo: es el papel con el " +
                     "que se entregó la carga." };
  }
  db.prepare(`UPDATE ct_remissions
     SET status = 'ANULADA', annulled_reason = ?, annulled_by = ?, annulled_at = ?
     WHERE id = ? AND ${f.sql}`)
    .run(motivo, user?.id ?? null, fecha.ahora(), id, ...f.params);
  return { ok: true, id, remission_code: r.remission_code, status: "ANULADA" };
}

// ─── Consultas ──────────────────────────────────────────────────────────────

// La remisión VIVA de un despacho. Es la que el acta usa para comparar, así que
// devuelve solo la emitida: una anulada no dice qué viajó.
function vivaDeDespacho(dispatchId, user) {
  const f = filtroDe(user);
  return db.prepare(
    `SELECT * FROM ct_remissions
      WHERE dispatch_id = ? AND status = 'EMITIDA' AND ${f.sql}
      ORDER BY id DESC LIMIT 1`).get(dispatchId, ...f.params) || null;
}

function deDespacho(dispatchId, user) {
  const f = filtroDe(user);
  return db.prepare(
    `SELECT * FROM ct_remissions WHERE dispatch_id = ? AND ${f.sql}
      ORDER BY id DESC`).all(dispatchId, ...f.params);
}

function listar({ desde = null, hasta = null, limit = 100 } = {}, user) {
  // El alias `r` es obligatorio: la consulta une `ct_remissions` con
  // `ct_dispatches` y LAS DOS tienen `organization_id`, así que un filtro sin
  // alias es un `ambiguous column name`. Es el mismo defecto que el acta ya
  // había pagado con sus dos filtros.
  const alcance = filtroDe(user, "r");
  const extra = [];
  const args = [...alcance.params];
  // El DÍA de `issued_at` se saca con `diaLocalSql` y no con `date()` pelado:
  // la columna guarda un instante, y `date()` lo parte en UTC. Una remisión
  // emitida a las 19:30 de Bogotá quedaría fuera de un filtro «hasta hoy»
  // porque para el servidor ya es mañana. Lo marcó la detectora del reloj de
  // operación, que vigila justo esto.
  if (desde) { extra.push(`${fecha.diaLocalSql("r.issued_at")} >= ?`); args.push(String(desde).slice(0, 10)); }
  if (hasta) { extra.push(`${fecha.diaLocalSql("r.issued_at")} <= ?`); args.push(String(hasta).slice(0, 10)); }
  const tope = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return db.prepare(`SELECT r.*, d.dispatch_code
     FROM ct_remissions r JOIN ct_dispatches d ON d.id = r.dispatch_id
    WHERE ${alcance.sql}${extra.length ? ` AND ${extra.join(" AND ")}` : ""}
    ORDER BY r.issued_at DESC LIMIT ${tope}`).all(...args);
}

module.exports = { emitir, firmar, anular, vivaDeDespacho, deDespacho, listar,
                   cantidadQueViaja };
