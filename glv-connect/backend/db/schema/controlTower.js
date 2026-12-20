"use strict";
// Torre de Control — transporte terrestre de carga.
//
// Sigue cada despacho desde que se asigna el vehículo hasta el cumplido ante
// el Registro Nacional de Despachos de Carga, con eventos que puede reportar
// GLV, la transportadora, el conductor, el equipo de rastreo o el propio RNDC.
//
// Tres reglas legales que el modelo refleja:
//
//   El Decreto 1017 de 2025 impide expedir manifiesto si el flete está por
//   debajo del mínimo oficial, fija cinco días para pagarlo y limita a ocho
//   horas el cargue y el descargue.
//
//   Primero se cumplen todas las remesas, después el manifiesto. Y el flete
//   se reporta con la factura electrónica antes de cumplir el manifiesto.
//
//   El artículo 1028 del Código de Comercio exige protestar un faltante
//   notorio en el acto de la entrega, y dentro de tres días en los demás
//   casos. Vencido el plazo se pierde el reclamo, así que el sistema lo
//   calcula solo.

module.exports = function controlTowerSchema(db, safeAlter) {
  db.exec(`
    -- Corredor de transporte con su tiempo de tránsito estimado.
    CREATE TABLE IF NOT EXISTS ct_routes (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      code            TEXT    NOT NULL UNIQUE,
      name            TEXT    NOT NULL,
      origin          TEXT    NOT NULL,
      destination     TEXT    NOT NULL,
      distance_km     REAL,
      transit_hours   REAL,
      risk_level      TEXT    NOT NULL DEFAULT 'MEDIO',
      corridor_geojson TEXT,
      notes           TEXT,
      active          INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS ct_checkpoints (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      route_id   INTEGER NOT NULL REFERENCES ct_routes(id) ON DELETE CASCADE,
      sequence   INTEGER NOT NULL,
      name       TEXT    NOT NULL,
      latitude   REAL,
      longitude  REAL,
      mandatory  INTEGER NOT NULL DEFAULT 1,
      eta_hours  REAL
    );

    CREATE TABLE IF NOT EXISTS ct_geofences (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT    NOT NULL UNIQUE,
      name        TEXT    NOT NULL,
      fence_kind  TEXT    NOT NULL DEFAULT 'PARADA_AUTORIZADA',
      latitude    REAL,
      longitude   REAL,
      radius_m    REAL,
      polygon_geojson TEXT,
      active      INTEGER NOT NULL DEFAULT 1
    );

    -- El despacho. Un vehículo, un conductor, una carga, una ruta.
    CREATE TABLE IF NOT EXISTS ct_dispatches (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_code   TEXT    NOT NULL UNIQUE,
      state           TEXT    NOT NULL DEFAULT 'CREADO',
      carrier_id      INTEGER REFERENCES port_carriers(id),
      carrier_name    TEXT,
      vehicle_plate   TEXT,
      trailer_plate   TEXT,
      driver_name     TEXT,
      driver_document TEXT,
      driver_phone    TEXT,
      route_id        INTEGER REFERENCES ct_routes(id),
      origin          TEXT,
      destination     TEXT,
      client_name     TEXT,
      product         TEXT,
      lot_ref         TEXT,
      -- GOS-59 · CÓMO SE MIDE LA CARGA, y por qué el sistema necesita saberlo.
      --
      -- El dueño lo dijo así: «hay despachos que son 680 sacos y deben llegar
      -- 680, si no llegan este faltante responde la transportadora».
      --
      -- Hasta ahora el modelo solo tenía kilos, y la evaluación de una novedad
      -- aplicaba una tolerancia PORCENTUAL a todo. Con 680 sacos y un 1% eso le
      -- regala SEIS SACOS por despacho a la transportadora, en cada despacho, y
      -- el sistema declararía el reclamo no reclamable.
      --
      -- La merma por peso existe —granel que se humedece, se asienta, se
      -- derrama— y es la razón por la que la tolerancia se pactó. Pero un saco
      -- no se evapora: la carga CONTADA no tiene merma, y aplicarle un
      -- porcentaje es confundir dos físicas distintas.
      --
      -- 'PESO' por omisión: es la conducta de hoy, así que ningún despacho ya
      -- registrado cambia de evaluación por este campo.
      cargo_measure   TEXT    NOT NULL DEFAULT 'PESO',
      planned_units   INTEGER,
      cargo_unit_name TEXT,
      planned_kg      REAL,
      tare_kg         REAL,
      gross_kg        REAL,
      net_kg          REAL,
      seal_numbers    TEXT,
      loading_order_id INTEGER REFERENCES loading_orders(id),
      visit_id        INTEGER REFERENCES truck_visits(id),
      freight_value   REAL,
      freight_currency TEXT NOT NULL DEFAULT 'COP',
      sicetac_minimum REAL,
      rndc_remesa     TEXT,
      rndc_manifiesto TEXT,
      remesa_fulfilled_at    TEXT,
      manifiesto_fulfilled_at TEXT,
      invoice_document_id INTEGER REFERENCES fe_documents(id),
      security_cleared INTEGER NOT NULL DEFAULT 0,
      security_cleared_at TEXT,
      security_valid_until TEXT,
      loading_started_at   TEXT,
      loading_ended_at     TEXT,
      unloading_started_at TEXT,
      unloading_ended_at   TEXT,
      departed_at     TEXT,
      arrived_at      TEXT,
      delivered_at    TEXT,
      closed_at       TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Evento canónico. Lo mismo reporta GLV, la transportadora o el rastreo.
    CREATE TABLE IF NOT EXISTS ct_events (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_id    INTEGER NOT NULL REFERENCES ct_dispatches(id) ON DELETE CASCADE,
      event_type     TEXT    NOT NULL,
      from_state     TEXT,
      to_state       TEXT,
      source         TEXT    NOT NULL DEFAULT 'GLV',
      actor_name     TEXT,
      user_id        INTEGER REFERENCES users(id),
      occurred_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      reported_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      latitude       REAL,
      longitude      REAL,
      geofence_id    INTEGER REFERENCES ct_geofences(id),
      payload_json   TEXT,
      attachments    TEXT,
      idempotency_key TEXT UNIQUE,
      note           TEXT
    );

    -- Posiciones del equipo de rastreo. Tabla aparte por volumen.
    CREATE TABLE IF NOT EXISTS ct_positions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_id INTEGER NOT NULL REFERENCES ct_dispatches(id) ON DELETE CASCADE,
      recorded_at TEXT    NOT NULL,
      latitude    REAL    NOT NULL,
      longitude   REAL    NOT NULL,
      speed_kmh   REAL,
      heading     REAL,
      odometer_km REAL,
      ignition    INTEGER,
      provider    TEXT
    );

    -- Alertas de seguridad en ruta.
    CREATE TABLE IF NOT EXISTS ct_alerts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_id  INTEGER NOT NULL REFERENCES ct_dispatches(id) ON DELETE CASCADE,
      alert_type   TEXT    NOT NULL,
      severity     TEXT    NOT NULL DEFAULT 'MEDIA',
      raised_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      latitude     REAL,
      longitude    REAL,
      detail       TEXT,
      status       TEXT    NOT NULL DEFAULT 'ABIERTA',
      contacted_at TEXT,
      contact_result TEXT,
      escalated_at TEXT,
      escalated_to TEXT,
      closed_at    TEXT,
      closed_by    INTEGER REFERENCES users(id),
      resolution   TEXT
    );

    -- Novedades de entrega. El plazo de protesta se calcula, no se digita.
    CREATE TABLE IF NOT EXISTS ct_delivery_issues (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_code       TEXT    NOT NULL UNIQUE,
      dispatch_id      INTEGER NOT NULL REFERENCES ct_dispatches(id) ON DELETE CASCADE,
      issue_type       TEXT    NOT NULL,
      notorious        INTEGER NOT NULL DEFAULT 0,
      detected_at      TEXT    NOT NULL,
      delivered_at     TEXT,
      protest_deadline TEXT,
      within_deadline  INTEGER,
      quantity_kg      REAL,
      -- GOS-59 · El faltante CONTADO, en unidades. No es lo mismo que el peso:
      -- seis sacos faltantes son seis sacos, no «el 1% del peso».
      quantity_units   INTEGER,
      -- Y DÓNDE se detectó, que es lo que decide quién responde.
      --
      -- El dueño: «si es en bodega cliente, si es transporte transportadora,
      -- para reclamos e informes».
      --
      -- La regla de fondo es la custodia: una vez la carga entró a la bodega del
      -- cliente, el riesgo pasó. Un faltante detectado en transporte lo responde
      -- quien tenía la carga.
      detected_place   TEXT,
      estimated_value  REAL,
      tolerance_kg     REAL,
      excess_kg        REAL,
      -- GOS-66 · La tolerancia y el exceso CONTADOS.
      --
      -- GOS-59 enseñó al evaluador a calcularlos —una carga contada no tiene
      -- tolerancia de merma: 680 sacos despachados son 680 entregados— y los
      -- devolvía en la respuesta. Pero no se guardaban y la tabla no tenía
      -- columnas, así que para una carga contada la fila quedaba sin tolerancia
      -- NI exceso: tolerance_kg y excess_kg son nulos porque la medida es
      -- unidades.
      --
      -- El dato salía una vez por pantalla y se perdía. Un informe de
      -- «qué faltantes pasaron la tolerancia» solo podía responder por la carga
      -- a granel, que es justo la que SÍ tiene tolerancia.
      --
      -- Se guarda lo aplicado EN SU MOMENTO y no se recalcula al leer: si la
      -- regla de tolerancia cambia, un reclamo viejo tiene que seguir diciendo
      -- con qué tolerancia se evaluó. Es la lección de GOS-52.
      tolerance_units  INTEGER,
      excess_units     INTEGER,
      responsible      TEXT,
      evidence         TEXT,
      status           TEXT    NOT NULL DEFAULT 'ABIERTA',
      charged_value    REAL,
      debit_note_id    INTEGER REFERENCES fe_documents(id),
      created_by       INTEGER REFERENCES users(id),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Anticipos de transporte y su legalización.
    CREATE TABLE IF NOT EXISTS ct_advances (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      advance_code   TEXT    NOT NULL UNIQUE,
      dispatch_id    INTEGER REFERENCES ct_dispatches(id),
      carrier_id     INTEGER REFERENCES port_carriers(id),
      carrier_name   TEXT,
      freight_value  REAL    NOT NULL,
      advance_pct    REAL,
      advance_value  REAL    NOT NULL,
      concept        TEXT    NOT NULL DEFAULT 'COMBUSTIBLE',
      payment_method TEXT,
      beneficiary    TEXT,
      requested_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      approved_by    INTEGER REFERENCES users(id),
      approved_at    TEXT,
      disbursed_at   TEXT,
      settled_value  REAL    NOT NULL DEFAULT 0,
      status         TEXT    NOT NULL DEFAULT 'SOLICITADO',
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ct_advance_settlements (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      advance_id  INTEGER NOT NULL REFERENCES ct_advances(id) ON DELETE CASCADE,
      evidence_ref TEXT   NOT NULL,
      evidence_type TEXT  NOT NULL DEFAULT 'FACTURA',
      value       REAL    NOT NULL,
      settled_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      approved_by INTEGER REFERENCES users(id),
      note        TEXT
    );

    -- Cola de mensajes al RNDC. Se persiste antes de enviar y se reintenta.
    CREATE TABLE IF NOT EXISTS ct_rndc_queue (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_id   INTEGER REFERENCES ct_dispatches(id),
      process_id    TEXT    NOT NULL,
      process_name  TEXT,
      payload       TEXT    NOT NULL,
      status        TEXT    NOT NULL DEFAULT 'PENDIENTE',
      radication_no TEXT,
      error_code    TEXT,
      error_message TEXT,
      error_kind    TEXT,
      attempts      INTEGER NOT NULL DEFAULT 0,
      last_attempt_at TEXT,
      idempotency_key TEXT UNIQUE,
      -- GOS-51 · Qué documento del RNDC es este envío: REMESA, MANIFIESTO u
      -- OTRO. Lo declara quien encola, porque quien encola lo sabe.
      --
      -- POR QUÉ NO SE DEDUCE DEL process_id
      --
      -- El RNDC numera sus procesos, y yo sé de memoria qué número es cada
      -- uno. Pero este repositorio ya tiene un defecto anotado por escribir un
      -- número legal sin fuente ni fecha de vigencia -las ocho horas de cargue
      -- en controlTower.js-, y la numeración del Ministerio de Transporte
      -- cambia. Un número que yo recuerde no es una fuente.
      --
      -- Declararlo es además más honesto: el operador que reporta sabe si está
      -- radicando una remesa o un manifiesto, y el sistema no tiene que
      -- adivinarlo para decidir en qué columna del despacho va el radicado.
      document_kind TEXT,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );


    CREATE INDEX IF NOT EXISTS idx_ctd_state    ON ct_dispatches(state);
    CREATE INDEX IF NOT EXISTS idx_ctd_carrier  ON ct_dispatches(carrier_id);
    CREATE INDEX IF NOT EXISTS idx_ctev_disp    ON ct_events(dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_ctpos_disp   ON ct_positions(dispatch_id, recorded_at);
    CREATE INDEX IF NOT EXISTS idx_ctal_status  ON ct_alerts(status, severity);
    CREATE INDEX IF NOT EXISTS idx_ctdi_disp    ON ct_delivery_issues(dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_ctadv_status ON ct_advances(status);
    CREATE INDEX IF NOT EXISTS idx_ctq_status   ON ct_rndc_queue(status);
  `);

  // Geocercas base de la operación.
  const insG = db.prepare(`INSERT OR IGNORE INTO ct_geofences
    (code, name, fence_kind, radius_m) VALUES (?,?,?,?)`);
  db.transaction(() => [
    ["ORIG-SPRB",   "Puerto de Barranquilla",      "ORIGEN",            500],
    ["ORIG-ZF-BAQ", "Zona Franca Barranquilla",    "ORIGEN",            400],
    ["PARADA-01",   "Parada autorizada km 50",     "PARADA_AUTORIZADA", 200],
    ["RIESGO-01",   "Zona de riesgo identificada", "ZONA_RIESGO",      2000],
  ].forEach(r => insG.run(...r)))();

  const insR = db.prepare(`INSERT OR IGNORE INTO ct_routes
    (code, name, origin, destination, distance_km, transit_hours, risk_level)
    VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["BAQ-BOG", "Barranquilla a Bogotá",     "Barranquilla", "Bogotá",     1000, 24, "ALTO"],
    ["BAQ-MDE", "Barranquilla a Medellín",   "Barranquilla", "Medellín",    700, 18, "ALTO"],
    ["BAQ-BGA", "Barranquilla a Bucaramanga","Barranquilla", "Bucaramanga", 560, 14, "MEDIO"],
    ["BAQ-VPR", "Barranquilla a Valledupar", "Barranquilla", "Valledupar",  300,  7, "MEDIO"],
    ["BAQ-STM", "Barranquilla a Santa Marta","Barranquilla", "Santa Marta",  95,  2, "BAJO"],
  ].forEach(r => insR.run(...r)))();

  // GOS-51 · En las bases que ya existen, el CREATE TABLE IF NOT EXISTS no
  // agrega la columna nueva.
  safeAlter("ALTER TABLE ct_rndc_queue ADD COLUMN document_kind TEXT");

  // ─── GOS-519 · LA CONTINGENCIA DE UN DESPACHO SIN CANTIDAD ────────────────
  //
  // Respuesta del dueño a la P76: «el despacho debe agregarse para salir, pero
  // debemos tener contingencias; algo de última hora podrá agregarse si es
  // autorizado y se agrega la autorización soporte».
  //
  // O sea: la cantidad es obligatoria, y la excepción EXISTE pero deja rastro.
  // Por eso son tres columnas y no una bandera: quién autorizó, con qué
  // facultad y por qué. Una excepción que solo dice «autorizada» no se puede
  // defender seis meses después ante un reclamo, que es justo cuando se mira.
  //
  // `en` guarda CUÁNDO, porque la facultad puede retirarse mañana y el despacho
  // tiene que seguir diciendo con cuál se autorizó entonces.
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN sin_cantidad_por INTEGER");
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN sin_cantidad_facultad TEXT");
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN sin_cantidad_motivo TEXT");
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN sin_cantidad_en TEXT");

  // GOS-59 · La medida de la carga y el faltante contado.
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN cargo_measure TEXT NOT NULL DEFAULT 'PESO'");
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN planned_units INTEGER");
  safeAlter("ALTER TABLE ct_dispatches ADD COLUMN cargo_unit_name TEXT");
  safeAlter("ALTER TABLE ct_delivery_issues ADD COLUMN quantity_units INTEGER");
  safeAlter("ALTER TABLE ct_delivery_issues ADD COLUMN detected_place TEXT");

  // GOS-66 · La tolerancia y el exceso contados, que GOS-59 calculaba y no
  // guardaba. Ver el motivo en el CREATE TABLE de arriba.
  safeAlter("ALTER TABLE ct_delivery_issues ADD COLUMN tolerance_units INTEGER");
  safeAlter("ALTER TABLE ct_delivery_issues ADD COLUMN excess_units INTEGER");

  // ─── GOS-137 · LA MONEDA DEL ANTICIPO DE FLETE ─────────────────────────────
  //
  // `docs/COLA_DE_TRABAJO.md` lo tenía anotado como defecto de integridad
  // financiera: tres columnas de dinero —`freight_value`, `advance_value` y
  // `settled_value`— sin una columna que diga de qué moneda son. En un sistema
  // que mueve COP, USD y BRL, un monto sin moneda es un número que no se sabe
  // qué vale.
  //
  // LO QUE MEDÍ ANTES DE TOCAR NADA, Y LA NOTA ESTABA A MEDIAS
  //
  // La nota nombraba dos tablas. `inventory_movements` YA tiene `currency` y YA
  // se escribe, desde la moneda de la bodega: esa mitad estaba hecha y la nota
  // no lo sabía. La que de verdad faltaba es esta.
  //
  // DE DÓNDE SALE, Y POR QUÉ NO SE INVENTA
  //
  // `ct_dispatches.freight_currency` existe y se escribe —con COP por omisión,
  // que es la moneda del anticipo de ruta del transporte terrestre colombiano—.
  // El anticipo es contra ESE flete, así que su moneda es la del despacho: no es
  // una regla nueva, es dejar de perder una que el sistema ya tenía.
  //
  // Queda NULA y no en COP para las filas que ya existen y para el anticipo que
  // nace sin despacho. Nulo dice «no se sabe», que es la verdad; ponerle COP
  // diría que alguien lo decidió. La respuesta lo informa en vez de callarlo,
  // igual que hace el inventario.
  safeAlter("ALTER TABLE ct_advances ADD COLUMN currency TEXT");

  // ─── GOS-509 · CON QUÉ SE PESÓ, Y POR QUÉ SE JUSTIFICA LA MERMA ──────────
  //
  // Sale de la respuesta del dueño a la P70, que no se agota en el 5 %:
  //
  //   «Para que la merma no genere sanción aduanera, debe justificarse
  //    técnicamente por la naturaleza del producto --higroscopicidad,
  //    volatilidad, manipulación mecánica o condiciones atmosféricas-- y
  //    certificarse mediante el pesaje en básculas portuarias autorizadas o
  //    inspección de calados (draft survey).»
  //
  // El sistema ya aplicaba el 5 % del Decreto 1165 y NO capturaba nada de
  // eso. O sea que un acta podía decir «dentro de tolerancia» sin que exista
  // la certificación que permite invocarla: la cifra se vería bien y no
  // protegería de nada.
  //
  // Van como ALTER y no dentro del CREATE: la tabla ya existe en toda base
  // instalada, y `CREATE TABLE IF NOT EXISTS` no agrega columnas. Ese error
  // ya lo cometí hoy con otra tabla y habría tumbado el servidor al
  // arrancar.
  const alterar = db.safeAlter
    || ((sql) => { try { db.exec(sql); } catch { /* ya existe */ } });
  alterar("ALTER TABLE ct_delivery_issues ADD COLUMN weighing_method TEXT");
  alterar("ALTER TABLE ct_delivery_issues ADD COLUMN technical_justification TEXT");
};
