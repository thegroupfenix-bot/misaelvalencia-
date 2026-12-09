"use strict";
// Operación portuaria: maestros, ciclo del camión y comprobantes.
//
// El flujo diario es: orden de cargue → visita del camión → tiquete de báscula
// (tara y destara) → planilla de despacho → pase de salida.
//
// Todo comprobante lleva consecutivo por tipo, sede y año, y se anula con
// motivo — nunca se borra.

module.exports = function portOperationsSchema(db, safeAlter) {
  db.exec(`
    -- ─── Maestros ──────────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS port_carriers (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      nit            TEXT    NOT NULL UNIQUE,
      name           TEXT    NOT NULL,
      habilitacion   TEXT,
      phone          TEXT,
      email          TEXT,
      active         INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS port_vehicles (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      plate           TEXT    NOT NULL UNIQUE,
      trailer_plate   TEXT,
      vehicle_type    TEXT,
      carrier_id      INTEGER REFERENCES port_carriers(id),
      capacity_kg     REAL,
      ref_tare_kg     REAL,
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS port_drivers (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id     TEXT    NOT NULL UNIQUE,
      name            TEXT    NOT NULL,
      license_number  TEXT,
      license_expires TEXT,
      phone           TEXT,
      carrier_id      INTEGER REFERENCES port_carriers(id),
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- La verificación metrológica de una báscula de uso comercial la exige la
    -- SIC; si está vencida, el tiquete queda marcado.
    CREATE TABLE IF NOT EXISTS port_scales (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      code                TEXT    NOT NULL UNIQUE,
      name                TEXT    NOT NULL,
      location            TEXT,
      capacity_kg         REAL,
      division_kg         REAL,
      last_verification   TEXT,
      next_verification   TEXT,
      active              INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS port_equipment (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      code            TEXT    NOT NULL UNIQUE,
      name            TEXT    NOT NULL,
      equipment_type  TEXT    NOT NULL,
      serial          TEXT,
      hourmeter       REAL    NOT NULL DEFAULT 0,
      hourly_rate     REAL,
      rate_currency   TEXT    NOT NULL DEFAULT 'COP',
      active          INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS port_locations (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT    NOT NULL UNIQUE,
      name        TEXT    NOT NULL,
      kind        TEXT    NOT NULL DEFAULT 'BODEGA',
      regime      TEXT    NOT NULL DEFAULT 'TAN',
      capacity_t  REAL,
      active      INTEGER NOT NULL DEFAULT 1
    );

    -- ─── Consecutivos ──────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS port_doc_sequences (
      doc_type   TEXT    NOT NULL,
      site_code  TEXT    NOT NULL DEFAULT 'SPRB',
      year       INTEGER NOT NULL,
      last_number INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(doc_type, site_code, year)
    );

    -- ─── Orden de cargue ───────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS loading_orders (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number      TEXT    NOT NULL UNIQUE,
      order_type        TEXT    NOT NULL DEFAULT 'CARGUE',
      client_id         INTEGER,
      client_name       TEXT,
      product           TEXT    NOT NULL,
      presentation      TEXT    NOT NULL DEFAULT 'GRANEL',
      authorized_kg     REAL    NOT NULL,
      location_id       INTEGER REFERENCES port_locations(id),
      lot_ref           TEXT,
      destination       TEXT,
      carrier_id        INTEGER REFERENCES port_carriers(id),
      vehicle_id        INTEGER REFERENCES port_vehicles(id),
      driver_id         INTEGER REFERENCES port_drivers(id),
      bl_reference      TEXT,
      vessel_name       TEXT,
      valid_from        TEXT,
      valid_until       TEXT,
      status            TEXT    NOT NULL DEFAULT 'BORRADOR',
      authorized_by     INTEGER REFERENCES users(id),
      authorized_at     TEXT,
      created_by        INTEGER REFERENCES users(id),
      created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
      annulled_reason   TEXT,
      annulled_by       INTEGER REFERENCES users(id),
      annulled_at       TEXT
    );

    -- ─── Ciclo del camión ──────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS truck_visits (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_number      TEXT    NOT NULL UNIQUE,
      loading_order_id  INTEGER REFERENCES loading_orders(id),
      vehicle_id        INTEGER REFERENCES port_vehicles(id),
      driver_id         INTEGER REFERENCES port_drivers(id),
      carrier_id        INTEGER REFERENCES port_carriers(id),
      state             TEXT    NOT NULL DEFAULT 'CITADO',
      appointment_at    TEXT,
      arrival_at        TEXT,
      gate_in_at        TEXT,
      first_weigh_at    TEXT,
      op_start_at       TEXT,
      op_end_at         TEXT,
      second_weigh_at   TEXT,
      documents_at      TEXT,
      pass_at           TEXT,
      gate_out_at       TEXT,
      rejection_reason  TEXT,
      created_by        INTEGER REFERENCES users(id),
      created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Bitácora inmutable de cambios de estado.
    CREATE TABLE IF NOT EXISTS truck_visit_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id    INTEGER NOT NULL REFERENCES truck_visits(id) ON DELETE CASCADE,
      from_state  TEXT,
      to_state    TEXT    NOT NULL,
      occurred_at TEXT    NOT NULL DEFAULT (datetime('now')),
      user_id     INTEGER REFERENCES users(id),
      note        TEXT
    );

    -- ─── Tiquete de báscula ────────────────────────────────────────────────
    -- En cargue el primer pesaje es la tara y el segundo el bruto.
    -- En descargue es al revés. El neto siempre es bruto menos tara.
    CREATE TABLE IF NOT EXISTS weight_tickets (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_number      TEXT    NOT NULL UNIQUE,
      visit_id           INTEGER REFERENCES truck_visits(id),
      scale_id           INTEGER REFERENCES port_scales(id),
      operation_kind     TEXT    NOT NULL DEFAULT 'CARGUE',
      first_weigh_type   TEXT    NOT NULL,
      first_weight_kg    REAL    NOT NULL,
      first_weigh_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      first_operator_id  INTEGER REFERENCES users(id),
      second_weight_kg   REAL,
      second_weigh_at    TEXT,
      second_operator_id INTEGER REFERENCES users(id),
      net_kg             REAL,
      product            TEXT,
      lot_ref            TEXT,
      client_name        TEXT,
      tolerance_pct      REAL,
      within_tolerance   INTEGER,
      scale_cert_valid   INTEGER,
      driver_signed      INTEGER NOT NULL DEFAULT 0,
      status             TEXT    NOT NULL DEFAULT 'ABIERTO',
      annulled_reason    TEXT,
      annulled_by        INTEGER REFERENCES users(id),
      annulled_at        TEXT,
      created_by         INTEGER REFERENCES users(id),
      created_at         TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── Planilla de despacho ──────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS dispatch_sheets (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      sheet_number      TEXT    NOT NULL UNIQUE,
      visit_id          INTEGER REFERENCES truck_visits(id),
      loading_order_id  INTEGER REFERENCES loading_orders(id),
      weight_ticket_id  INTEGER REFERENCES weight_tickets(id),
      net_kg            REAL,
      packages_count    INTEGER,
      seals             TEXT,
      vessel_name       TEXT,
      bl_reference      TEXT,
      destination       TEXT,
      dispatcher_id     INTEGER REFERENCES users(id),
      dispatched_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      driver_signed     INTEGER NOT NULL DEFAULT 0,
      status            TEXT    NOT NULL DEFAULT 'EMITIDA',
      annulled_reason   TEXT
    );

    -- ─── Pase de salida ────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS exit_passes (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      pass_number   TEXT    NOT NULL UNIQUE,
      visit_id      INTEGER REFERENCES truck_visits(id),
      docs_verified TEXT,
      issued_by     INTEGER REFERENCES users(id),
      issued_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      gate_out_at   TEXT,
      guard_name    TEXT,
      status        TEXT    NOT NULL DEFAULT 'EMITIDO'
    );

    -- ─── Movimientos de bodega ─────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS warehouse_movements (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      movement_number  TEXT    NOT NULL UNIQUE,
      movement_type    TEXT    NOT NULL,
      location_id      INTEGER REFERENCES port_locations(id),
      lot_ref          TEXT,
      product          TEXT,
      qty_kg           REAL    NOT NULL,
      packages_count   INTEGER,
      packaging_state  TEXT,
      source_doc_type  TEXT,
      source_doc_ref   TEXT,
      visit_id         INTEGER REFERENCES truck_visits(id),
      weight_ticket_id INTEGER REFERENCES weight_tickets(id),
      keeper_id        INTEGER REFERENCES users(id),
      inspector_id     INTEGER REFERENCES users(id),
      occurred_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      notes            TEXT,
      created_by       INTEGER REFERENCES users(id)
    );

    -- ─── Uso de equipos y cuadrillas ───────────────────────────────────────
    CREATE TABLE IF NOT EXISTS equipment_service_orders (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number     TEXT    NOT NULL UNIQUE,
      equipment_id     INTEGER REFERENCES port_equipment(id),
      client_name      TEXT,
      vessel_name      TEXT,
      shift_date       TEXT    NOT NULL,
      shift            TEXT    NOT NULL DEFAULT 'DIURNO',
      hourmeter_start  REAL,
      hourmeter_end    REAL,
      effective_hours  REAL,
      operator_id      INTEGER REFERENCES users(id),
      rate             REAL,
      rate_basis       TEXT    NOT NULL DEFAULT 'HORA',
      status           TEXT    NOT NULL DEFAULT 'ABIERTA',
      created_by       INTEGER REFERENCES users(id),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- El tiempo muerto define quién lo paga, por eso lleva responsable.
    CREATE TABLE IF NOT EXISTS equipment_downtime (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      service_order_id  INTEGER NOT NULL REFERENCES equipment_service_orders(id) ON DELETE CASCADE,
      cause             TEXT    NOT NULL,
      minutes           REAL    NOT NULL,
      responsible_party TEXT    NOT NULL DEFAULT 'NEUTRO',
      started_at        TEXT,
      ended_at          TEXT,
      note              TEXT
    );

    CREATE TABLE IF NOT EXISTS gang_controls (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      control_number  TEXT    NOT NULL UNIQUE,
      vessel_name     TEXT,
      hold_ref        TEXT,
      shift_date      TEXT    NOT NULL,
      shift           TEXT    NOT NULL DEFAULT 'DIURNO',
      foreman_name    TEXT,
      workers_count   INTEGER,
      start_at        TEXT,
      end_at          TEXT,
      tons_moved      REAL,
      packages_moved  INTEGER,
      rate            REAL,
      status          TEXT    NOT NULL DEFAULT 'ABIERTO',
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_lo_status      ON loading_orders(status);
    CREATE INDEX IF NOT EXISTS idx_tv_state       ON truck_visits(state);
    CREATE INDEX IF NOT EXISTS idx_tv_order       ON truck_visits(loading_order_id);
    CREATE INDEX IF NOT EXISTS idx_tve_visit      ON truck_visit_events(visit_id);
    CREATE INDEX IF NOT EXISTS idx_wt_visit       ON weight_tickets(visit_id);
    CREATE INDEX IF NOT EXISTS idx_wt_status      ON weight_tickets(status);
    CREATE INDEX IF NOT EXISTS idx_wm_location    ON warehouse_movements(location_id);
    CREATE INDEX IF NOT EXISTS idx_wm_lot         ON warehouse_movements(lot_ref);
    CREATE INDEX IF NOT EXISTS idx_eso_equipment  ON equipment_service_orders(equipment_id);
  `);

  // Semillas mínimas para que el módulo sea usable desde el primer día.
  const insScale = db.prepare(
    "INSERT OR IGNORE INTO port_scales (code, name, location, capacity_kg, division_kg) VALUES (?,?,?,?,?)");
  db.transaction(() => [
    ["BAS-01", "Báscula 1 — Entrada", "Portería principal", 80000, 20],
    ["BAS-02", "Báscula 2 — Salida",  "Portería principal", 80000, 20],
  ].forEach(r => insScale.run(...r)))();

  const insLoc = db.prepare(
    "INSERT OR IGNORE INTO port_locations (code, name, kind, regime, capacity_t) VALUES (?,?,?,?,?)");
  db.transaction(() => [
    ["BOD-01", "Bodega 1",            "BODEGA",       "TAN",  15000],
    ["BOD-02", "Bodega 2",            "BODEGA",       "TAN",  15000],
    ["ZF-01",  "Zona Franca — Bodega", "BODEGA",      "ZF",   10000],
    ["PAT-01", "Patio descubierto",   "PATIO",        "TAN",   5000],
    ["MUE-01", "Muelle",              "ZONA_PRIMARIA","ZP",    null],
  ].forEach(r => insLoc.run(...r)))();

  // ─── GOS-101 · EL AJUSTE DE INVENTARIO ERA UN MOVIMIENTO SIN DOCUMENTO ────
  //
  // Un AJUSTE es donde se registran mermas, sobrantes y reclasificaciones, y
  // era el único tipo de movimiento que podía cambiar el inventario SIN DECIR
  // POR QUÉ: mismo formulario que un ingreso, con las notas opcionales.
  //
  // Un ajuste sin causa escrita es como se cuadra un inventario que no cuadra.
  // No hace falta mala fe: al cierre de mes faltan 800 kg, alguien registra un
  // AJUSTE y el saldo vuelve a cuadrar. El faltante desaparece del sistema sin
  // que nadie lo haya decidido, y la merma que el cliente asume —el 2 % de la
  // respuesta 19 del dueño— ya no se puede medir contra nada.
  //
  // LAS TRES CAUSAS SON LAS QUE LA AUDITORÍA NOMBRA, NO UNAS QUE YO ME INVENTE
  //
  // "mermas, sobrantes, reclasificaciones" es la descripción textual de este
  // documento en docs/SOPORTES_LEGALES_Y_FACTURACION.md. OTRO existe porque el
  // dueño lo pidió expresamente para las novedades —«agregar la mayor cantidad
  // de opciones y dejar otro para agregar una fuera de la lista»— y acá vale lo
  // mismo: una lista cerrada sin salida se llena de la opción más parecida.
  safeAlter("ALTER TABLE warehouse_movements ADD COLUMN adjustment_cause TEXT");

  // ─── GOS-110 · LAS DOS PATAS DE UNA RECLASIFICACIÓN, ATADAS ───────────────
  //
  // Lo encontró el auditor adversario. GOS-101 dejó escrito que una
  // reclasificación «son DOS movimientos, uno que resta de una clase y otro que
  // suma a la otra»… y nada obligaba al que resta. Un `+800` con causa
  // RECLASIFICACION entraba solo, y el saldo total subía 800 kilos de carga que
  // nadie recibió.
  //
  // Reclasificar significa cambiar de clase LO MISMO: el saldo total no se
  // mueve. Eso no es una regla de negocio que yo pueda fijar, es lo que
  // significa la palabra, igual que «una merma no suma».
  //
  // Esta columna ata las dos patas: se escriben en la misma transacción y
  // llevan el mismo grupo, así que el que lee el kardex ve la pareja y no dos
  // ajustes sueltos que podrían no tener nada que ver.
  safeAlter("ALTER TABLE warehouse_movements ADD COLUMN reclass_group TEXT");

  const insEq = db.prepare(
    "INSERT OR IGNORE INTO port_equipment (code, name, equipment_type, hourly_rate) VALUES (?,?,?,?)");
  db.transaction(() => [
    ["GRU-01", "Grúa móvil 1",       "GRUA",       null],
    ["MON-01", "Montacargas 1",      "MONTACARGA", null],
    ["CAR-01", "Cargador frontal 1", "CARGADOR",   null],
    ["TOL-01", "Tolva 1",            "TOLVA",      null],
    ["COS-01", "Cosedora 1",         "COSEDORA",   null],
  ].forEach(r => insEq.run(...r)))();
};
