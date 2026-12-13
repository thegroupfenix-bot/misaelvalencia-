"use strict";
// Operación portuaria — maestros, órdenes de cargue, ciclo del camión,
// tiquetes de báscula, planillas, pases, bodega, equipos y cuadrillas.
//
// Usa el eje de acciones: cada ruta exige el permiso concreto que le toca.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const ops = require("../services/portOperations");
const { topeLimite, audit, cifrasDelCuerpo, marcaDeAutoaprobacion } = require("./_helpers");
const { numeroAmbiguo } = require("../utils/cifras");
// GOS-70 · Fase 5 del alcance en las cuatro tablas de operación portuaria.
//
// Hasta ahora `routes/portOps.js` tenía DIECISIETE de las 63 fugas de alcance
// heredado —el archivo con más de todo el sistema— y eran la orden de cargue,
// la visita del camión, el tiquete de báscula y el movimiento de bodega: el
// centro del negocio. Un usuario de una empresa del grupo podía leer y
// modificar la orden de cargue de otra.
//
// Las cuatro tienen ahora columna propia (ver `db/schema/portTenancy.js`), así
// que el filtro es el genérico y no una subconsulta por el padre: acotar por
// `operation_id` no habría protegido nada, porque esa columna no la escribe
// nadie —defecto 17 de la auditoría, abierto—.
const tenant = require("../services/tenantScope");

const M = "port-ops";
const ok  = (res, data) => res.json({ ok: true, ...data });
const bad = (res, code, extra = {}) => res.status(400).json({ ok: false, error: code, ...extra });

// La bitácora la escribe el andamiaje común. Esta ruta tenía su propia copia
// de `audit()`, idéntica a la de los otros cuatro módulos y con el mismo
// defecto: insertaba en columnas que no existían y omitía `username`, que es
// NOT NULL, así que la inserción fallaba siempre y el try/catch silencioso se
// lo tragaba. Cinco copias del mismo error es lo que pasa cuando se duplica
// una función en lugar de importarla.

router.use(authenticate);

// La empresa de quien escribe, como ID.
//
// `tenant.organizationOf` devuelve un OBJETO —{organizationId,
// platformOperator}— y mi primera versión se lo pasó directo al INSERT, que
// habría guardado «[object Object]». `scope()` es el que da el id, y además es
// el que usan los módulos nuevos de esta sesión.
//
// Ojo con el nombre de la otra clave: `scope()` devuelve `crossOrg`, no
// `platformOperator`. Confundirlas me costó un defecto en GOS-47, donde el
// operador de plataforma resultó ser el único que NO podía auditar al grupo.
function organizacionDe(req) {
  const s = tenant.scope(req.user);
  return s.ok ? (s.organizationId ?? null) : null;
}

// El filtro de organización de este módulo, en un solo lugar.
//
// MISMA FORMA QUE `routes/sst.js`, Y NO UNA TERCERA
//
// Mi primera versión devolvía `{y, donde, args}` con nombres propios. El
// detector estricto de fugas la marcó: reconoce una consulta como filtrada
// cuando interpola un fragmento llamado `sql` Y ve `filtro(req` o `filterFor(`
// cerca. Con nombres propios el filtro estaba puesto y era invisible.
//
// Podría haber ensanchado el detector, y habría sido el camino equivocado: la
// forma `filtro(req, alias) -> { sql, params }` ya existe en SST desde GOS-56, y
// una tercera forma del mismo fragmento es exactamente cómo se desincronizan
// —este repositorio ya pagó siete copias de otra condición—.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [],
           // El fragmento listo para concatenar a un `WHERE 1=1`. Vacío cuando
           // quien pregunta es operador de plataforma y ve todo.
           y: f.sql ? ` AND ${f.sql}` : "" };
}

// ─── Maestros ────────────────────────────────────────────────────────────────
const MASTERS = {
  carriers: { table: "port_carriers", fields: ["nit","name","habilitacion","phone","email"], required: ["nit","name"] },
  vehicles: { table: "port_vehicles", fields: ["plate","trailer_plate","vehicle_type","carrier_id","capacity_kg","ref_tare_kg"], required: ["plate"] },
  drivers:  { table: "port_drivers",  fields: ["document_id","name","license_number","license_expires","phone","carrier_id"], required: ["document_id","name"] },
  scales:   { table: "port_scales",   fields: ["code","name","location","capacity_kg","division_kg","last_verification","next_verification"], required: ["code","name"] },
  locations:{ table: "port_locations",fields: ["code","name","kind","regime","capacity_t"], required: ["code","name"] },
  equipment:{ table: "port_equipment",fields: ["code","name","equipment_type","serial","hourly_rate","rate_currency"], required: ["code","name","equipment_type"] },
};

// ─── GOS-47 · Dos defectos de este archivo, del auditor de seguridad ────────
//
// 1 · CONTAMINACIÓN DE PROTOTIPO
//
// Era `MASTERS[req.params.kind]`. Con `kind = "constructor"` eso devuelve el
// constructor de Object, que es un valor verdadero, así que la guarda
// `if (!m)` no disparaba y la línea siguiente armaba
// `SELECT * FROM undefined`: error de SQL y 500 con el rastro en los registros.
// Lo mismo con `__proto__` y `toString`.
//
// `Object.hasOwn` pregunta si la CLAVE es propia del objeto y no heredada, que
// es lo que de verdad se quiere saber acá.
//
// 2 · DATOS PERSONALES DEL CONDUCTOR EN LA BITÁCORA
//
// `audit(req, ..., req.body)` guardaba el cuerpo COMPLETO de la petición. Para
// el maestro de conductores eso es documento de identidad, nombre, número de
// licencia y teléfono, en claro, en una tabla que cualquier auditor consulta
// con buscador. Un maestro de conductores es dato personal de un tercero que
// no es cliente ni empleado de GLV, y la bitácora no es el sitio donde vive.
//
// Lo que la auditoría necesita saber es QUÉ CAMPOS se tocaron y sobre qué
// registro, no sus valores: el valor está en la tabla del maestro, que tiene
// su propia puerta. Así que se guardan los nombres de los campos.
function maestro(kind) {
  return Object.hasOwn(MASTERS, kind) ? MASTERS[kind] : null;
}

// Los nombres de los campos que venían en el cuerpo, sin sus valores.
//
// Se filtran contra los campos DECLARADOS del maestro: si alguien manda
// `{"password": "..."}` en el cuerpo, ni se guarda el valor ni se guarda que
// lo intentó con ese nombre, que también sería contar de más.
function camposTocados(m, body) {
  if (!body || typeof body !== "object") return [];
  return [...m.fields, "active"].filter(f => Object.hasOwn(body, f));
}

// GOS-335 · EL REGISTRO DE LOS CATÁLOGOS, para que la pantalla no lo copie.
//
// Arriba hay un registro con los campos de cada maestro y cuáles son
// obligatorios. La pantalla del puerto podía LEER los maestros y no crearlos, y
// construir el formulario exigía o bien copiar ese registro —que se desfasa el
// día que el servidor cambie un obligatorio— o bien adivinar.
//
// Va ANTES de `/masters/:kind`, que es paramétrica: la trampa de orden que este
// repositorio documenta y que ya dejó un endpoint inalcanzable.
router.get("/masters", requirePerm(M, "VER"), (req, res) => {
  res.json({ ok: true, maestros: Object.fromEntries(
    Object.entries(MASTERS).map(([k, m]) => [k, {
      tabla: m.table, campos: m.fields, obligatorios: m.required }])) });
});

router.get("/masters/:kind", requirePerm(M, "VER"), (req, res) => {
  const m = maestro(req.params.kind);
  if (!m) return res.status(404).json({ ok: false, error: "UNKNOWN_MASTER" });
  // ALCANCE GLOBAL A PROPOSITO: los seis maestros de `MAESTROS` —transportadores,
  // vehículos, conductores, básculas, ubicaciones y equipos— NO tienen columna de
  // empresa; lo comprobé con `PRAGMA table_info` en los seis. Son la realidad
  // física del puerto, compartida: la misma báscula pesa para las tres empresas y
  // el mismo camión entra por la misma portería. Si alguna vez un maestro tiene
  // que ser de una empresa, lo que cambia es el esquema, no esta consulta.
  const rows = db.prepare(`SELECT * FROM ${m.table} WHERE active = 1 ORDER BY id DESC`).all();
  return ok(res, { items: rows });
});

router.post("/masters/:kind", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const m = maestro(req.params.kind);
    if (!m) return res.status(404).json({ ok: false, error: "UNKNOWN_MASTER" });
    const missing = m.required.filter(f => !req.body?.[f]);
    if (missing.length) return bad(res, "REQUIRED_FIELDS", { fields: missing });
    const cols = m.fields.filter(f => req.body[f] !== undefined);
    const info = db.prepare(
      `INSERT INTO ${m.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .run(...cols.map(c => req.body[c]));
    audit(req, "PORT_MASTER_CREATE", req.params.kind, info.lastInsertRowid,
      { campos: camposTocados(m, req.body) });
    return ok(res, { id: info.lastInsertRowid });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ ok: false, error: "DUPLICATE" });
    console.error("[POST /port-ops/masters]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.patch("/masters/:kind/:id", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const m = maestro(req.params.kind);
    if (!m) return res.status(404).json({ ok: false, error: "UNKNOWN_MASTER" });
    const cols = [...m.fields, "active"].filter(f => req.body?.[f] !== undefined);
    if (!cols.length) return bad(res, "NO_FIELDS");
    // ALCANCE GLOBAL A PROPOSITO: el mismo maestro compartido del listado de
    // arriba. La fila se identifica por su id y no hay empresa que filtrar,
    // porque la tabla no tiene la columna.
    db.prepare(`UPDATE ${m.table} SET ${cols.map(c => `${c} = ?`).join(", ")} WHERE id = ?`)
      .run(...cols.map(c => req.body[c]), req.params.id);
    audit(req, "PORT_MASTER_UPDATE", req.params.kind, req.params.id,
      { campos: camposTocados(m, req.body) });
    return ok(res, {});
  } catch (e) {
    console.error("[PATCH /port-ops/masters]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Órdenes de cargue ───────────────────────────────────────────────────────
router.get("/loading-orders", requirePerm(M, "VER"), (req, res) => {
  const { status, limit = 100 } = req.query;
  // GOS-70 · El alcance va DENTRO de la plantilla y no concatenado después.
  //
  // Mi primera versión hacía `WHERE 1=1` y le sumaba el fragmento con `q += `.
  // El filtro estaba puesto y funcionaba, pero el detector estricto no podía
  // verlo: reconoce la interpolación del fragmento en el SQL. Y tenía razón en
  // exigirlo —un filtro concatenado tres líneas abajo es un filtro que alguien
  // borra sin notar que era el del alcance—.
  const a = filtro(req, "lo");
  let q = `SELECT lo.*, c.name AS carrier_name, v.plate, d.name AS driver_name, l.name AS location_name
           FROM loading_orders lo
           LEFT JOIN port_carriers c  ON c.id = lo.carrier_id
           LEFT JOIN port_vehicles v  ON v.id = lo.vehicle_id
           LEFT JOIN port_drivers d   ON d.id = lo.driver_id
           LEFT JOIN port_locations l ON l.id = lo.location_id
           WHERE ${a.sql}`;
  const p = [...a.params];
  if (status) { q += " AND lo.status = ?"; p.push(status); }
  q += " ORDER BY lo.id DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { orders: db.prepare(q).all(...p) });
});

router.post("/loading-orders", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.product)           return bad(res, "PRODUCT_REQUIRED");
    // GOS-247 · Los KILOS AUTORIZADOS son el tope del cargue: el báscula
    // compara contra ellos. `b.authorized_kg > 0` con la cadena "25.000" es
    // verdadero —JavaScript convierte antes de comparar— así que pasaba, y el
    // tope quedaba en 25 kg. Un cargue de 25 toneladas contra un tope de 25 kg
    // es un sobrecargue del cien mil por ciento que nadie ve, porque la cifra
    // guardada es coherente consigo misma.
    // ─── LO QUE NO SE TOCA: EL CÓDIGO DE ERROR QUE YA EXISTÍA ───────────────
    //
    // Mi primera versión reemplazó la guarda de abajo por el lector, y el
    // lector devuelve sus propios códigos (`CAMPO_REQUERIDO`,
    // `DEBE_SER_POSITIVO`). Eso le cambió el nombre a tres errores que ya
    // tenían contrato y prueba, y la suite completa me marcó los tres.
    //
    // Es la MISMA lección que está escrita en `leerToneladas` desde GOS-98, y
    // la volví a cometer. Así que el lector se usa solo para lo que agrega
    // —rechazar la forma ambigua y CONVERTIR— y la guarda vieja queda intacta
    // con su código: un error que ya tiene contrato no se renombra de paso.
    if (numeroAmbiguo(b.authorized_kg)) {
      return res.status(400).json({ ok: false,
        ...cifrasDelCuerpo(b, { authorized_kg: {} }).error });
    }
    if (!(b.authorized_kg > 0)) return bad(res, "AUTHORIZED_KG_REQUIRED");
    const numLO = cifrasDelCuerpo(b, { authorized_kg: { requerido: true, permitirCero: false } });
    if (!numLO.ok) return res.status(400).json({ ok: false, ...numLO.error });
    const num = ops.nextNumber("ORDEN_CARGUE", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO loading_orders
      (order_number, order_type, client_id, client_name, product, presentation, authorized_kg,
       location_id, lot_ref, destination, carrier_id, vehicle_id, driver_id, bl_reference,
       vessel_name, valid_from, valid_until, created_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      number, b.order_type || "CARGUE", b.client_id ?? null, b.client_name ?? null,
      b.product, b.presentation || "GRANEL", numLO.vals.authorized_kg, b.location_id ?? null,
      b.lot_ref ?? null, b.destination ?? null, b.carrier_id ?? null, b.vehicle_id ?? null,
      b.driver_id ?? null, b.bl_reference ?? null, b.vessel_name ?? null,
      b.valid_from ?? null, b.valid_until ?? null, req.user.id,
      // La empresa de quien crea. Se escribe en el INSERT y no en un UPDATE
      // posterior: es la lección del defecto 48, donde la clave de idempotencia
      // iba en un UPDATE y dejaba una ventana entre el SELECT y el guardado.
      organizacionDe(req));
    audit(req, "LOADING_ORDER_CREATE", "loading_order", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, order_number: number });
  } catch (e) {
    console.error("[POST /port-ops/loading-orders]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Autorizar es un permiso distinto de crear: ahí está la separación de funciones.
router.post("/loading-orders/:id/authorize", requirePerm(M, "APROBAR"), (req, res) => {
  try {
    // El alcance va EN la consulta y no en una comprobación posterior: así una
    // orden de otra empresa responde «no existe» en vez de 403, y un 403
    // revelaría qué ids existen en las otras empresas del grupo.
    const a = filtro(req);
    const o = db.prepare(
      `SELECT id, status, order_number, created_by FROM loading_orders
        WHERE id = ? AND ${a.sql}`).get(req.params.id, ...a.params);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (o.status !== "BORRADOR") return bad(res, "NOT_IN_DRAFT", { status: o.status });
    if (o.created_by === req.user.id && req.user.role !== "SUPER_ADMIN") {
      return res.status(403).json({ ok: false, error: "SELF_APPROVAL_FORBIDDEN",
        detail: "Quien crea la orden no puede autorizarla." });
    }
    // El UPDATE acotado igual que el SELECT de arriba: es barato y protege de
    // que alguien quite la lectura acotada en un refactor.
    db.prepare(`UPDATE loading_orders SET status = 'AUTORIZADA', authorized_by = ?,
      authorized_at = datetime('now') WHERE id = ? AND ${a.sql}`)
      .run(req.user.id, o.id, ...a.params);
    // GOS-341 · Si quien autoriza es quien creó la orden, pasó por la excepción
    // del superusuario y queda ANOTADO. Sin esto la bitácora dice
    // `LOADING_ORDER_AUTHORIZE` igual que cuando autoriza una segunda persona, y
    // el control que la segregación de funciones existe para dejar por escrito
    // no queda por escrito en ninguna parte.
    const marca = marcaDeAutoaprobacion(o.created_by, req);
    audit(req, "LOADING_ORDER_AUTHORIZE", "loading_order", o.id,
          { number: o.order_number, ...marca });
    return ok(res, marca);
  } catch (e) {
    console.error("[POST /port-ops/loading-orders/:id/authorize]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/loading-orders/:id/annul", requirePerm(M, "ANULAR"), (req, res) => {
  const { reason } = req.body || {};
  if (!reason) return bad(res, "REASON_REQUIRED");
  const a = filtro(req);
  const o = db.prepare(
    `SELECT id, status FROM loading_orders WHERE id = ? AND ${a.sql}`)
    .get(req.params.id, ...a.params);
  if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  if (o.status === "CUMPLIDA") return bad(res, "ALREADY_FULFILLED");
  // El UPDATE se acota igual, aunque la fila ya se trajo acotada: es barato y
  // protege de que alguien quite el SELECT de arriba.
  db.prepare(`UPDATE loading_orders SET status = 'ANULADA', annulled_reason = ?,
    annulled_by = ?, annulled_at = datetime('now')
    WHERE id = ? AND ${a.sql}`).run(reason, req.user.id, o.id, ...a.params);
  audit(req, "LOADING_ORDER_ANNUL", "loading_order", o.id, { reason });
  return ok(res, {});
});

// ─── Ciclo del camión ────────────────────────────────────────────────────────
router.get("/visits", requirePerm(M, "VER"), (req, res) => {
  const { state, limit = 100 } = req.query;
  const a = filtro(req, "tv");
  let q = `SELECT tv.*, v.plate, d.name AS driver_name, c.name AS carrier_name,
                  lo.order_number, lo.product, lo.authorized_kg
           FROM truck_visits tv
           LEFT JOIN port_vehicles v   ON v.id = tv.vehicle_id
           LEFT JOIN port_drivers d    ON d.id = tv.driver_id
           LEFT JOIN port_carriers c   ON c.id = tv.carrier_id
           LEFT JOIN loading_orders lo ON lo.id = tv.loading_order_id
           WHERE ${a.sql}`;
  const p = [...a.params];
  if (state) { q += " AND tv.state = ?"; p.push(state); }
  q += " ORDER BY tv.id DESC LIMIT ?"; p.push(topeLimite(limit));
  const visits = db.prepare(q).all(...p).map(v => ({ ...v, timings: ops.visitTimings(v) }));
  return ok(res, { visits });
});

router.get("/visits/:id", requirePerm(M, "VER"), (req, res) => {
  const a = filtro(req);
  const v = db.prepare(
    `SELECT * FROM truck_visits WHERE id = ? AND ${a.sql}`)
    .get(req.params.id, ...a.params);
  if (!v) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  return ok(res, {
    visit: { ...v, timings: ops.visitTimings(v), allowed_next: ops.TRANSITIONS[v.state] || [] },
    events: db.prepare(`SELECT e.*, u.username FROM truck_visit_events e
      LEFT JOIN users u ON u.id = e.user_id WHERE e.visit_id = ? ORDER BY e.id`).all(v.id),
    // Los tiquetes de la visita, acotados también: la visita ya vino acotada,
    // pero un tiquete podría apuntar a ella desde otra empresa si alguna vez
    // se cargan datos a mano.
    tickets: db.prepare(
      `SELECT * FROM weight_tickets WHERE visit_id = ? AND ${a.sql} ORDER BY id`)
      .all(v.id, ...a.params),
  });
});

router.post("/visits", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.vehicle_id) return bad(res, "VEHICLE_REQUIRED");
    if (b.loading_order_id) {
      const a = filtro(req);
      const o = db.prepare(
        `SELECT status FROM loading_orders WHERE id = ? AND ${a.sql}`)
        .get(b.loading_order_id, ...a.params);
      if (!o) return res.status(404).json({ ok: false, error: "ORDER_NOT_FOUND" });
      if (o.status !== "AUTORIZADA") {
        return bad(res, "ORDER_NOT_AUTHORIZED", { status: o.status,
          detail: "El camión no puede entrar con una orden sin autorizar." });
      }
    }
    const num = ops.nextNumber("VISITA", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO truck_visits
      (visit_number, loading_order_id, vehicle_id, driver_id, carrier_id, appointment_at,
       created_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?)`).run(number, b.loading_order_id ?? null, b.vehicle_id,
      b.driver_id ?? null, b.carrier_id ?? null, b.appointment_at ?? null, req.user.id,
      organizacionDe(req));
    db.prepare(`INSERT INTO truck_visit_events (visit_id, from_state, to_state, user_id, note)
                VALUES (?,NULL,'CITADO',?,?)`).run(info.lastInsertRowid, req.user.id, "Visita creada");
    audit(req, "TRUCK_VISIT_CREATE", "truck_visit", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, visit_number: number });
  } catch (e) {
    console.error("[POST /port-ops/visits]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/visits/:id/transition", requirePerm(M, "EDITAR"), (req, res) => {
  const { to_state, note } = req.body || {};
  if (!to_state) return bad(res, "TO_STATE_REQUIRED");
  const r = ops.transition(Number(req.params.id), to_state, req.user.id, note);
  if (!r.ok) return res.status(r.error === "VISIT_NOT_FOUND" ? 404 : 409).json({ ok: false, ...r });
  audit(req, "TRUCK_VISIT_TRANSITION", "truck_visit", req.params.id, r);
  return ok(res, r);
});

// ─── Tiquetes de báscula ─────────────────────────────────────────────────────
router.get("/tickets", requirePerm(M, "VER"), (req, res) => {
  const { status, limit = 100 } = req.query;
  const a = filtro(req, "t");
  let q = `SELECT t.*, s.name AS scale_name, v.plate
           FROM weight_tickets t
           LEFT JOIN port_scales s  ON s.id = t.scale_id
           LEFT JOIN truck_visits tv ON tv.id = t.visit_id
           LEFT JOIN port_vehicles v ON v.id = tv.vehicle_id
           WHERE ${a.sql}`;
  const p = [...a.params];
  if (status) { q += " AND t.status = ?"; p.push(status); }
  q += " ORDER BY t.id DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { tickets: db.prepare(q).all(...p) });
});

router.post("/tickets", requirePerm(M, "CREAR"), (req, res) => {
  const b = req.body || {};
  const r = ops.openTicket({
    visitId: b.visit_id, scaleId: b.scale_id, operationKind: b.operation_kind,
    // El peso va SIN convertir. `Number(b.weight_kg)` acá convertía "2.500" en
    // 2,5 antes de que el servicio pudiera verlo, así que la guarda de cifra
    // ambigua nunca llegaba a mirar el texto: la ruta ya había adivinado por
    // ella. Quien lee la cifra es `utils/cifras.js`, una sola vez.
    weighType: b.weigh_type, weightKg: b.weight_kg, operatorId: req.user.id,
    product: b.product, lotRef: b.lot_ref, clientName: b.client_name,
    tolerancePct: b.tolerance_pct, siteCode: b.site_code,
  });
  // Se reenvía el detalle y la causa, no solo el código. Un INVALID_WEIGHT
  // pelado deja a quien capturó "2.500" sin saber cómo escribirlo, y vuelve a
  // escribir lo mismo.
  if (!r.ok) return res.status(400).json({ ...r, ok: false });
  audit(req, "WEIGHT_TICKET_OPEN", "weight_ticket", r.id, { number: r.ticket_number });
  return ok(res, r);
});

router.post("/tickets/:id/close", requirePerm(M, "EDITAR"), (req, res) => {
  const b = req.body || {};
  const r = ops.closeTicket({ ticketId: Number(req.params.id), weightKg: b.weight_kg,
    operatorId: req.user.id, driverSigned: b.driver_signed });
  if (!r.ok) return res.status(r.error === "TICKET_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });
  audit(req, "WEIGHT_TICKET_CLOSE", "weight_ticket", req.params.id, r);
  return ok(res, r);
});

router.post("/tickets/:id/annul", requirePerm(M, "ANULAR"), (req, res) => {
  const r = ops.annulTicket({ ticketId: Number(req.params.id),
    reason: req.body?.reason, userId: req.user.id });
  if (!r.ok) return res.status(r.error === "TICKET_NOT_FOUND" ? 404 : 400).json({ ok: false, ...r });
  audit(req, "WEIGHT_TICKET_ANNUL", "weight_ticket", req.params.id, { reason: req.body?.reason });
  return ok(res, r);
});

// ─── Planilla de despacho ────────────────────────────────────────────────────
router.post("/dispatch-sheets", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.visit_id) return bad(res, "VISIT_REQUIRED");
    // GOS-161 · La VISITA se comprueba, igual que el tiquete de abajo.
    //
    // `b.visit_id` entraba al INSERT tal como venía del cuerpo, así que una
    // empresa colgaba su planilla de la visita de camión de otra. El tiquete de
    // báscula SÍ se comprobaba con el filtro dos líneas más abajo, y la visita
    // no: la misma regla aplicada en una de dos llaves, en la misma función.
    //
    // 404 y no 403: un 403 sobre el id de una visita ajena confirma que existe.
    const fv = filtro(req);
    const visita = db.prepare(
      `SELECT id FROM truck_visits WHERE id = ? AND ${fv.sql}`)
      .get(b.visit_id, ...fv.params);
    if (!visita) {
      return res.status(404).json({ ok: false, error: "VISIT_NOT_FOUND",
        detail: "Esa visita no existe o no es de su empresa. Una planilla " +
                "colgada de la visita de otra empresa no es despachable por " +
                "ninguna de las dos." });
    }
    const t = b.weight_ticket_id
      ? (() => {
          const a = filtro(req);
          return db.prepare(
            `SELECT net_kg, status FROM weight_tickets WHERE id = ? AND ${a.sql}`)
            .get(b.weight_ticket_id, ...a.params);
        })()
      : null;
    if (b.weight_ticket_id && (!t || t.status !== "CERRADO")) {
      return bad(res, "TICKET_NOT_CLOSED", { detail: "La planilla exige un tiquete cerrado." });
    }
    const num = ops.nextNumber("PLANILLA", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    // GOS-162 · La empresa se ESCRIBE, y el marcador de GOS-161 se retira.
    //
    // Acá decía `ALCANCE COMPROBADO ARRIBA`, escrito cuando la planilla no
    // tenía columna propia y lo único que había que comprobar era la visita.
    // Al darle la columna, la detectora estricta debía marcar este INSERT por
    // no ponerla —y NO lo marcó, porque ese marcador excusa la consulta
    // entera—. Una excusa escrita para una razón sigue valiendo cuando la razón
    // cambia: por eso se retira en vez de ajustarse.
    // GOS-247 · El peso neto de la planilla es lo que se le entrega al cliente
    // y lo que se le factura. Cuando viene del tiquete de báscula (`t.net_kg`)
    // ya está leído; cuando lo teclea quien despacha, no lo estaba.
    const numDS = cifrasDelCuerpo(b, { net_kg: {}, packages_count: {} });
    if (!numDS.ok) return res.status(400).json({ ok: false, ...numDS.error });
    const info = db.prepare(`INSERT INTO dispatch_sheets
      (sheet_number, visit_id, loading_order_id, weight_ticket_id, net_kg, packages_count,
       seals, vessel_name, bl_reference, destination, dispatcher_id, driver_signed,
       organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.visit_id, b.loading_order_id ?? null,
      b.weight_ticket_id ?? null, t?.net_kg ?? numDS.vals.net_kg, numDS.vals.packages_count,
      b.seals ?? null, b.vessel_name ?? null, b.bl_reference ?? null, b.destination ?? null,
      req.user.id, b.driver_signed ? 1 : 0, organizacionDe(req));
    audit(req, "DISPATCH_SHEET_CREATE", "dispatch_sheet", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, sheet_number: number });
  } catch (e) {
    console.error("[POST /port-ops/dispatch-sheets]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.get("/dispatch-sheets", requirePerm(M, "VER"), (req, res) => {
  // ─── GOS-162 · Acotada por su COLUMNA ────────────────────────────────────
  //
  // GOS-161 cerró acá una fuga —esta consulta no tenía WHERE y listaba las
  // planillas de las tres empresas— acotándola por la visita del camión. Era
  // lo único disponible entonces, y tenía dos costos que quedaron escritos:
  //
  //   · el alcance dependía de que la ruta exigiera la visita, no de los datos;
  //   · una planilla sin visita desaparecía para TODOS, dueña incluida, porque
  //     el JOIN la excluía.
  //
  // Con la columna propia los dos costos se van. Hay prueba de lo segundo: se
  // le quita la visita a una planilla y su dueña la sigue viendo.
  const f = filtro(req);
  return ok(res, { sheets: db.prepare(
    `SELECT * FROM dispatch_sheets WHERE ${f.sql} ORDER BY id DESC LIMIT ?`)
    .all(...f.params, Number(req.query.limit) || 100) });
});

// ─── Pase de salida ──────────────────────────────────────────────────────────
router.post("/exit-passes", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.visit_id) return bad(res, "VISIT_REQUIRED");
    const a = filtro(req);
    const v = db.prepare(
      `SELECT state FROM truck_visits WHERE id = ? AND ${a.sql}`)
      .get(b.visit_id, ...a.params);
    if (!v) return res.status(404).json({ ok: false, error: "VISIT_NOT_FOUND" });
    if (v.state !== "DOCUMENTADO") {
      return bad(res, "VISIT_NOT_DOCUMENTED", { state: v.state,
        detail: "El pase se emite solo con los documentos listos." });
    }
    const num = ops.nextNumber("PASE", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    // GOS-162 · La empresa se escribe, por lo mismo que en la planilla. La
    // visita sigue comprobada arriba con el filtro —esta ruta SÍ tenía esa
    // regla—, y ahora además la fila lleva su propia empresa.
    const info = db.prepare(`INSERT INTO exit_passes
      (pass_number, visit_id, docs_verified, issued_by, guard_name, organization_id)
      VALUES (?,?,?,?,?,?)`)
      .run(number, b.visit_id, JSON.stringify(b.docs_verified || []), req.user.id,
           b.guard_name ?? null, organizacionDe(req));
    ops.transition(Number(b.visit_id), "PASE_EMITIDO", req.user.id, `Pase ${number}`);
    audit(req, "EXIT_PASS_ISSUE", "exit_pass", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, pass_number: number });
  } catch (e) {
    console.error("[POST /port-ops/exit-passes]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// ─── Movimientos de bodega ───────────────────────────────────────────────────
router.get("/warehouse-movements", requirePerm(M, "VER"), (req, res) => {
  const { location_id, lot_ref, limit = 200 } = req.query;
  const a = filtro(req, "m");
  let q = `SELECT m.*, l.name AS location_name FROM warehouse_movements m
           LEFT JOIN port_locations l ON l.id = m.location_id
           WHERE ${a.sql}`;
  const p = [...a.params];
  if (location_id) { q += " AND m.location_id = ?"; p.push(location_id); }
  if (lot_ref)     { q += " AND m.lot_ref = ?";     p.push(lot_ref); }
  q += " ORDER BY m.id DESC LIMIT ?"; p.push(topeLimite(limit));
  return ok(res, { movements: db.prepare(q).all(...p) });
});

// ─── GOS-110 · Las dos patas de una reclasificación, en una transacción ─────
//
// Va en una función aparte y no dentro de la ruta porque son dos INSERT que
// tienen que entrar o no entrar JUNTOS: si entrara solo el que suma, el saldo
// total subiría, que es exactamente el defecto que esto cierra.
function reclasificar(req, res, b, causa, destino) {
  const numOrigen = ops.nextNumber("MOVIMIENTO", b.site_code);
  if (numOrigen.ok === false) return res.status(400).json(numOrigen);
  const numDestino = ops.nextNumber("MOVIMIENTO", b.site_code);
  if (numDestino.ok === false) return res.status(400).json(numDestino);

  const grupo = `RECLA-${numOrigen}`;
  const ins = db.prepare(`INSERT INTO warehouse_movements
    (movement_number, movement_type, adjustment_cause, reclass_group, location_id,
     lot_ref, product, qty_kg, packages_count, packaging_state, source_doc_type,
     source_doc_ref, visit_id, weight_ticket_id, keeper_id, inspector_id, notes,
     created_by, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  const escribir = db.transaction(() => {
    const comun = [b._packages, b.packaging_state ?? null,
      b.source_doc_type ?? null, b.source_doc_ref ?? null, b.visit_id ?? null,
      b.weight_ticket_id ?? null, req.user.id, b.inspector_id ?? null,
      b.notes ?? null, req.user.id, organizacionDe(req)];
    // La pata que RESTA del origen. Es la que nadie escribía.
    const sale = ins.run(numOrigen, "AJUSTE", causa, grupo, b.location_id ?? null,
      b.lot_ref ?? null, b.product ?? null, -Math.abs(b._qty), ...comun);
    // La pata que SUMA al destino. Lo que el destino no diga, lo hereda del
    // origen: reclasificar de producto no cambia la ubicación.
    const entra = ins.run(numDestino, "AJUSTE", causa, grupo,
      destino.location_id ?? b.location_id ?? null,
      destino.lot_ref ?? b.lot_ref ?? null,
      destino.product ?? b.product ?? null, Math.abs(b._qty), ...comun);
    return { sale: sale.lastInsertRowid, entra: entra.lastInsertRowid };
  });

  const ids = escribir();
  audit(req, "WAREHOUSE_RECLASS", "warehouse_movement", ids.sale,
    { group: grupo, qty: Math.abs(b._qty), cause: causa,
      from: { product: b.product ?? null, location_id: b.location_id ?? null,
              lot_ref: b.lot_ref ?? null },
      to: { product: destino.product ?? b.product ?? null,
            location_id: destino.location_id ?? b.location_id ?? null,
            lot_ref: destino.lot_ref ?? b.lot_ref ?? null } });
  return ok(res, { reclass_group: grupo, adjustment_cause: causa,
    saldo_total_sin_cambio: true,
    out: { id: ids.sale, movement_number: numOrigen, qty_kg: -Math.abs(b._qty) },
    in:  { id: ids.entra, movement_number: numDestino, qty_kg: Math.abs(b._qty) } });
}

router.post("/warehouse-movements", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!["INGRESO","SALIDA","TRASLADO","AJUSTE"].includes(b.movement_type)) {
      return bad(res, "INVALID_MOVEMENT_TYPE");
    }
    // ─── GOS-247 · EL PESO, LEÍDO ANTES DE TODO LO QUE DEPENDE DE ÉL ────────
    //
    // `Math.abs(Number("1.500"))` es 1,5 y `> 0` es verdadero, así que la
    // guarda de abajo la pasaba y el movimiento entraba con mil veces menos
    // peso. Y de este número dependen TRES cosas más en esta misma ruta: el
    // tope de precisión, la regla de signo de la merma y del sobrante, y el
    // saldo de la bodega, que es una suma de estos valores.
    //
    // El peso SÍ puede ser negativo: un ajuste por merma resta, y esa es la
    // regla de signo que se comprueba más abajo.
    if (numeroAmbiguo(b.qty_kg) || numeroAmbiguo(b.packages_count)) {
      return res.status(400).json({ ok: false,
        ...cifrasDelCuerpo(b, { qty_kg: { permitirNegativo: true }, packages_count: {} }).error });
    }
    if (!(Math.abs(Number(b.qty_kg)) > 0)) return bad(res, "QTY_REQUIRED");
    const numWM = cifrasDelCuerpo(b, {
      qty_kg: { requerido: true, permitirCero: false, permitirNegativo: true },
      packages_count: {},
    });
    if (!numWM.ok) return res.status(400).json({ ok: false, ...numWM.error });
    b._qty = numWM.vals.qty_kg;
    b._packages = numWM.vals.packages_count;

    // ─── GOS-110 · UN PESO TIENE QUE SER UN NÚMERO QUE SE PUEDA SUMAR ───────
    //
    // El auditor adversario registró 1e308 kilos y entró. No es un tope de
    // negocio —cuánta carga cabe en una bodega no lo decido yo— es aritmética:
    // `/stock` SUMA estos valores, y un sumando de ese tamaño convierte el
    // saldo en `Infinity`. Con eso el inventario de esa bodega deja de tener
    // saldo, no queda con un saldo grande.
    //
    // El límite es el del entero seguro expresado en GRAMOS, que es la
    // precisión con la que el peso se captura: por encima de 2^53 gramos
    // —unas nueve mil millones de toneladas— las sumas empiezan a perder
    // gramos en silencio, y un inventario que pierde en silencio es peor que
    // uno que rechaza.
    const gramos = b._qty * 1000;
    if (!Number.isFinite(gramos) || Math.abs(gramos) > Number.MAX_SAFE_INTEGER) {
      return res.status(400).json({ ok: false, error: "PESO_FUERA_DE_RANGO",
        detail: `El peso ${b.qty_kg} kg no se puede sumar sin perder precisión. ` +
                `El saldo de la bodega es una suma de estos valores, y un ` +
                `sumando así la convierte en infinito o le quita gramos en ` +
                `silencio.` });
    }

    // ─── GOS-101 · UN AJUSTE DE INVENTARIO TIENE QUE DECIR POR QUÉ ──────────
    //
    // El AJUSTE era el único movimiento que podía cambiar el inventario sin
    // explicarse: mismo formulario que un ingreso, con las notas opcionales.
    //
    // Un ajuste sin causa escrita es como se cuadra un inventario que no
    // cuadra, y no hace falta mala fe: al cierre faltan 800 kg, alguien
    // registra un AJUSTE y el saldo vuelve a cuadrar. El faltante desaparece
    // sin que nadie lo haya decidido, y la merma que el cliente asume —el 2 %
    // de la respuesta 19— deja de poderse medir contra nada.
    //
    // Solo aplica al AJUSTE. Un ingreso se explica solo —llegó el camión— y
    // exigirle la misma justificación sería estorbar donde no hay riesgo.
    const CAUSAS = ["MERMA", "SOBRANTE", "RECLASIFICACION", "OTRO"];
    let causa = null;
    if (b.movement_type === "AJUSTE") {
      causa = String(b.adjustment_cause || "").toUpperCase();
      if (!CAUSAS.includes(causa)) {
        return res.status(400).json({ ok: false, error: "CAUSA_DE_AJUSTE_REQUERIDA",
          validas: CAUSAS,
          detail: "Un ajuste de inventario tiene que decir su causa: MERMA, " +
                  "SOBRANTE, RECLASIFICACION u OTRO. Sin causa, un ajuste es " +
                  "un cambio de saldo que nadie puede explicar después." });
      }
      if (!String(b.notes || "").trim()) {
        return res.status(400).json({ ok: false, error: "MOTIVO_DE_AJUSTE_REQUERIDO",
          detail: "Escriba en las notas qué pasó: de dónde salió el sobrante, " +
                  "dónde se perdió el peso, de qué clase a qué clase se " +
                  "reclasificó. La causa clasifica; el motivo es lo que alguien " +
                  "va a leer en seis meses." });
      }

      // ─── LA CAUSA Y EL SIGNO NO PUEDEN CONTRADECIRSE ─────────────────────
      //
      // Esto NO es una regla de negocio: es lo que significan las palabras. Una
      // MERMA es peso que se perdió, así que baja el saldo; un SOBRANTE es peso
      // que apareció, así que lo sube. Nada lo comprobaba, y el signo del
      // AJUSTE es lo único que decide en qué dirección se mueve el inventario
      // —`/stock` suma el AJUSTE tal como venga—.
      //
      // Así que una merma registrada como +800 AUMENTABA el inventario mientras
      // la causa decía que se había perdido peso. Es la misma clase que el
      // defecto 43: dos casillas que describen lo mismo y nada obliga a que
      // concuerden.
      //
      // ─── GOS-110 · LA RECLASIFICACIÓN YA NO ES UN AJUSTE SUELTO ──────────
      //
      // Acá decía que RECLASIFICACION admite los dos signos «a propósito:
      // pasar mil kilos de primera a segunda son dos movimientos, uno que
      // resta y otro que suma». La descripción era correcta y el control
      // estaba a medias: NADA OBLIGABA AL QUE RESTA.
      //
      // El auditor adversario registró un `+800` con causa RECLASIFICACION, y
      // el saldo total subió 800 kilos de carga que nadie recibió. Con causa
      // escrita, con nota, y pasando todas las comprobaciones.
      //
      // Ahora es UNA petición con DOS patas que se escriben en la misma
      // transacción: `qty_kg` positivo es cuánto se mueve, y `reclass_to` dice
      // a dónde. El saldo total no cambia, que es lo que significa la palabra.
      if (causa === "RECLASIFICACION") {
        const destino = b.reclass_to || {};
        const hayDestino = destino.product != null || destino.location_id != null ||
                           destino.lot_ref != null;
        if (!hayDestino) {
          return res.status(400).json({ ok: false, error: "RECLASIFICACION_SIN_DESTINO",
            detail: "Una reclasificación no es un ajuste suelto: es el mismo peso " +
                    "cambiando de clase, así que tiene DOS patas y el saldo total " +
                    "no se mueve. Mande reclass_to con el producto, la ubicación " +
                    "o el lote de destino, y qty_kg POSITIVO con cuánto se pasa. " +
                    "Si lo que quiere es que el saldo cambie, la causa es MERMA, " +
                    "SOBRANTE u OTRO." });
        }
        if (b._qty <= 0) {
          return res.status(400).json({ ok: false, error: "RECLASIFICACION_CON_PESO_POSITIVO",
            detail: `En una reclasificación qty_kg es cuánto se pasa al destino, ` +
                    `así que va positivo y llegó ${b.qty_kg}. El sistema escribe ` +
                    `la pata que resta.` });
        }
        const mismoProducto = destino.product == null ||
          String(destino.product) === String(b.product ?? "");
        const mismaUbicacion = destino.location_id == null ||
          String(destino.location_id) === String(b.location_id ?? "");
        const mismoLote = destino.lot_ref == null ||
          String(destino.lot_ref) === String(b.lot_ref ?? "");
        if (mismoProducto && mismaUbicacion && mismoLote) {
          return res.status(400).json({ ok: false, error: "RECLASIFICACION_AL_MISMO_SITIO",
            detail: "El destino es el mismo producto, ubicación y lote que el " +
                    "origen: eso no reclasifica nada, solo escribe dos " +
                    "movimientos que se anulan." });
        }
        return reclasificar(req, res, b, causa, destino);
      }
      const qty = b._qty;
      if (causa === "MERMA" && qty > 0) {
        return res.status(400).json({ ok: false, error: "MERMA_NO_SUMA",
          detail: `Una merma es peso que se perdió: el ajuste tiene que ser ` +
                  `negativo y llegó ${qty}. Si el peso APARECIÓ, la causa es ` +
                  `SOBRANTE.` });
      }
      if (causa === "SOBRANTE" && qty < 0) {
        return res.status(400).json({ ok: false, error: "SOBRANTE_NO_RESTA",
          detail: `Un sobrante es peso que apareció: el ajuste tiene que ser ` +
                  `positivo y llegó ${qty}. Si el peso se PERDIÓ, la causa es ` +
                  `MERMA.` });
      }
    } else if (b.adjustment_cause) {
      // Una causa de ajuste en un movimiento que no es ajuste es un formulario
      // mal llenado, y guardarla dejaría un INGRESO con causa «MERMA» que
      // después nadie sabe leer.
      return res.status(400).json({ ok: false, error: "CAUSA_SOLO_EN_AJUSTE",
        detail: `La causa de ajuste solo aplica a un movimiento de tipo AJUSTE, ` +
                `y este es ${b.movement_type}.` });
    }
    const num = ops.nextNumber("MOVIMIENTO", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO warehouse_movements
      (movement_number, movement_type, adjustment_cause, location_id, lot_ref, product,
       qty_kg, packages_count,
       packaging_state, source_doc_type, source_doc_ref, visit_id, weight_ticket_id,
       keeper_id, inspector_id, notes, created_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.movement_type, causa,
      b.location_id ?? null,
      b.lot_ref ?? null, b.product ?? null, b._qty, b._packages,
      b.packaging_state ?? null, b.source_doc_type ?? null, b.source_doc_ref ?? null,
      b.visit_id ?? null, b.weight_ticket_id ?? null, req.user.id, b.inspector_id ?? null,
      b.notes ?? null, req.user.id, organizacionDe(req));
    audit(req, "WAREHOUSE_MOVEMENT", "warehouse_movement", info.lastInsertRowid,
      { number, type: b.movement_type, qty: b.qty_kg, cause: causa });
    return ok(res, { id: info.lastInsertRowid, movement_number: number,
                     ...(causa ? { adjustment_cause: causa } : {}) });
  } catch (e) {
    console.error("[POST /port-ops/warehouse-movements]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

// Saldo por ubicación y lote, calculado desde los movimientos.
// GOS-70 · `_req` PASÓ A `req`, Y ESO NO ES ESTILO
//
// Esta ruta recibía `_req` —el guion bajo dice «no se usa»— y mi primera versión
// le metió `${a.sql}` en el SQL sin crear el alcance. Cargó igual, porque la
// plantilla se evalúa al LLAMAR y no al requerir: habría reventado con un
// ReferenceError en la primera petición de inventario.
//
// Es la quinta vez en esta sesión que un `_req` con `req` en el cuerpo me pasa
// algo. El guion bajo es una promesa de que el parámetro no se usa, y romperla
// sin quitarlo deja el defecto invisible para el que lee.
router.get("/stock", requirePerm(M, "VER"), (req, res) => {
  const a = filtro(req, "m");
  // El saldo de bodega POR EMPRESA. Sin el filtro, el inventario de una empresa
  // del grupo sumaba los movimientos de otra y el número no era de nadie.
  return ok(res, { stock: db.prepare(`
    SELECT l.code AS location_code, l.name AS location_name, l.regime, m.product, m.lot_ref,
           SUM(CASE WHEN m.movement_type IN ('INGRESO','AJUSTE') THEN m.qty_kg
                    ELSE -m.qty_kg END) AS balance_kg
    FROM warehouse_movements m
    LEFT JOIN port_locations l ON l.id = m.location_id
    WHERE ${a.sql}
    GROUP BY m.location_id, m.product, m.lot_ref
    HAVING balance_kg != 0
    ORDER BY l.code, m.product`).all(...a.params) });
});

// ─── Equipos y cuadrillas ────────────────────────────────────────────────────
router.get("/equipment-orders", requirePerm(M, "VER"), (_req, res) => {
  const orders = db.prepare(`SELECT o.*, e.name AS equipment_name, e.equipment_type
    FROM equipment_service_orders o LEFT JOIN port_equipment e ON e.id = o.equipment_id
    ORDER BY o.id DESC LIMIT 100`).all();
  const dt = db.prepare("SELECT * FROM equipment_downtime").all();
  return ok(res, { orders: orders.map(o => ({
    ...o, downtime: dt.filter(d => d.service_order_id === o.id),
    downtime_minutes: dt.filter(d => d.service_order_id === o.id).reduce((s, d) => s + d.minutes, 0),
  })) });
});

router.post("/equipment-orders", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.equipment_id) return bad(res, "EQUIPMENT_REQUIRED");
    if (!b.shift_date)   return bad(res, "SHIFT_DATE_REQUIRED");
    // GOS-247 · `rate` es la tarifa por hora del equipo y `hourmeter_start` la
    // lectura del horómetro con la que se liquidan las horas: las dos deciden
    // lo que se le cobra al cliente por el montacargas o la grúa.
    const numEQ = cifrasDelCuerpo(b, { hourmeter_start: {}, rate: {} });
    if (!numEQ.ok) return res.status(400).json({ ok: false, ...numEQ.error });
    const num = ops.nextNumber("ORDEN_EQUIPO", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO equipment_service_orders
      (order_number, equipment_id, client_name, vessel_name, shift_date, shift,
       hourmeter_start, operator_id, rate, rate_basis, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.equipment_id, b.client_name ?? null,
      b.vessel_name ?? null, b.shift_date, b.shift || "DIURNO", numEQ.vals.hourmeter_start,
      b.operator_id ?? null, numEQ.vals.rate, b.rate_basis || "HORA", req.user.id);
    audit(req, "EQUIPMENT_ORDER_CREATE", "equipment_order", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, order_number: number });
  } catch (e) {
    console.error("[POST /port-ops/equipment-orders]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/equipment-orders/:id/close", requirePerm(M, "EDITAR"), (req, res) => {
  try {
    const o = db.prepare("SELECT * FROM equipment_service_orders WHERE id = ?").get(req.params.id);
    if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
    if (o.status !== "ABIERTA") return bad(res, "NOT_OPEN", { status: o.status });
    const end = Number(req.body?.hourmeter_end);
    if (!(end >= 0)) return bad(res, "HOURMETER_END_REQUIRED");
    if (o.hourmeter_start != null && end < o.hourmeter_start) {
      return bad(res, "HOURMETER_BACKWARDS", { start: o.hourmeter_start, end });
    }
    const downtimeMin = db.prepare(
      "SELECT COALESCE(SUM(minutes),0) m FROM equipment_downtime WHERE service_order_id = ?").get(o.id).m;
    const gross = o.hourmeter_start != null ? end - o.hourmeter_start : null;
    const effective = gross != null ? Number((gross - downtimeMin / 60).toFixed(2)) : null;
    db.transaction(() => {
      db.prepare(`UPDATE equipment_service_orders SET hourmeter_end = ?, effective_hours = ?,
        status = 'CERRADA' WHERE id = ?`).run(end, effective, o.id);
      db.prepare("UPDATE port_equipment SET hourmeter = ? WHERE id = ?").run(end, o.equipment_id);
    })();
    audit(req, "EQUIPMENT_ORDER_CLOSE", "equipment_order", o.id, { effective, downtimeMin });
    return ok(res, { effective_hours: effective, downtime_minutes: downtimeMin });
  } catch (e) {
    console.error("[POST /port-ops/equipment-orders/:id/close]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

router.post("/equipment-orders/:id/downtime", requirePerm(M, "CREAR"), (req, res) => {
  const b = req.body || {};
  if (!b.cause) return bad(res, "CAUSE_REQUIRED");
  // GOS-247 · Los minutos de tiempo muerto se DESCUENTAN de lo que se cobra, o
  // se le cobran a quien lo causó: `Number("1.500") > 0` es verdadero y dejaba
  // entrar 1,5 minutos donde iban mil quinientos.
  if (numeroAmbiguo(b.minutes)) {
    return res.status(400).json({ ok: false, ...cifrasDelCuerpo(b, { minutes: {} }).error });
  }
  if (!(Number(b.minutes) > 0)) return bad(res, "MINUTES_REQUIRED");
  const numDT = cifrasDelCuerpo(b, { minutes: { requerido: true, permitirCero: false } });
  if (!numDT.ok) return res.status(400).json({ ok: false, ...numDT.error });
  const o = db.prepare("SELECT id FROM equipment_service_orders WHERE id = ?").get(req.params.id);
  if (!o) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const info = db.prepare(`INSERT INTO equipment_downtime
    (service_order_id, cause, minutes, responsible_party, started_at, ended_at, note)
    VALUES (?,?,?,?,?,?,?)`).run(o.id, b.cause, numDT.vals.minutes,
    b.responsible_party || "NEUTRO", b.started_at ?? null, b.ended_at ?? null, b.note ?? null);
  return ok(res, { id: info.lastInsertRowid });
});

router.get("/gang-controls", requirePerm(M, "VER"), (_req, res) => {
  return ok(res, { controls: db.prepare(
    "SELECT * FROM gang_controls ORDER BY id DESC LIMIT 100").all() });
});

router.post("/gang-controls", requirePerm(M, "CREAR"), (req, res) => {
  try {
    const b = req.body || {};
    if (!b.shift_date) return bad(res, "SHIFT_DATE_REQUIRED");
    // GOS-247 · El control de cuadrilla es la nómina del turno y el rendimiento
    // con el que se liquida: toneladas movidas, bultos y la tarifa. Un turno de
    // 1.500 toneladas registrado como 1,5 subestima el rendimiento de la
    // cuadrilla y el cobro al cliente en la misma proporción.
    const numGC = cifrasDelCuerpo(b, {
      workers_count: {}, tons_moved: {}, packages_moved: {}, rate: {},
    });
    if (!numGC.ok) return res.status(400).json({ ok: false, ...numGC.error });
    const num = ops.nextNumber("CUADRILLA", b.site_code);
    if (num.ok === false) return res.status(400).json(num);
    const number = num;
    const info = db.prepare(`INSERT INTO gang_controls
      (control_number, vessel_name, hold_ref, shift_date, shift, foreman_name, workers_count,
       start_at, end_at, tons_moved, packages_moved, rate, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(number, b.vessel_name ?? null, b.hold_ref ?? null,
      b.shift_date, b.shift || "DIURNO", b.foreman_name ?? null, numGC.vals.workers_count,
      b.start_at ?? null, b.end_at ?? null, numGC.vals.tons_moved, numGC.vals.packages_moved,
      numGC.vals.rate, req.user.id);
    audit(req, "GANG_CONTROL_CREATE", "gang_control", info.lastInsertRowid, { number });
    return ok(res, { id: info.lastInsertRowid, control_number: number });
  } catch (e) {
    console.error("[POST /port-ops/gang-controls]", e.message);
    return res.status(500).json({ ok: false, error: "SERVICE_ERROR" });
  }
});

module.exports = router;
