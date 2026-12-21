"use strict";
// Reportes al cliente — qué recibe cada cliente según el tipo de operación.
//
// Un cliente de carga suelta espera conciliación de pesos e informe de merma.
// Uno de contenedores espera movimientos, sellos y estadía.
// Un armador espera acta de hechos, calado y rendimiento por gancho.
//
// Por eso el tipo de cliente y el tipo de operación definen qué reportes se
// habilitan y qué documentos se le entregan.

module.exports = function clientReportsSchema(db, safeAlter) {
  db.exec(`
    -- Perfil operativo del cliente: define qué ve y qué se le entrega.
    CREATE TABLE IF NOT EXISTS client_op_profiles (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id      INTEGER,
      client_name    TEXT    NOT NULL,
      cargo_type     TEXT    NOT NULL DEFAULT 'CARGA_SUELTA',
      operation_type TEXT    NOT NULL DEFAULT 'VENTA',
      portal_access  INTEGER NOT NULL DEFAULT 0,
      contact_email  TEXT,
      notes          TEXT,
      active         INTEGER NOT NULL DEFAULT 1,
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(client_id)
    );

    -- Catálogo de reportes disponibles, con el tipo de carga y operación
    -- al que aplica cada uno.
    CREATE TABLE IF NOT EXISTS report_catalog (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      code           TEXT    NOT NULL UNIQUE,
      name           TEXT    NOT NULL,
      description    TEXT,
      cargo_types    TEXT    NOT NULL,
      operation_types TEXT   NOT NULL,
      source_module  TEXT,
      active         INTEGER NOT NULL DEFAULT 1,
      sort_order     INTEGER NOT NULL DEFAULT 100
    );

    -- Qué reportes tiene habilitado un cliente concreto.
    CREATE TABLE IF NOT EXISTS client_enabled_reports (
      profile_id  INTEGER NOT NULL REFERENCES client_op_profiles(id) ON DELETE CASCADE,
      report_code TEXT    NOT NULL,
      enabled     INTEGER NOT NULL DEFAULT 1,
      enabled_by  INTEGER REFERENCES users(id),
      enabled_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(profile_id, report_code)
    );

    -- Expediente de la operación: lo que se le entrega al cliente.
    CREATE TABLE IF NOT EXISTS client_operations (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_code  TEXT    NOT NULL UNIQUE,
      profile_id      INTEGER REFERENCES client_op_profiles(id),
      client_name     TEXT    NOT NULL,
      cargo_type      TEXT    NOT NULL DEFAULT 'CARGA_SUELTA',
      operation_type  TEXT    NOT NULL DEFAULT 'VENTA',
      vessel_name     TEXT,
      voyage_ref      TEXT,
      bl_reference    TEXT,
      product         TEXT,
      declared_kg     REAL,
      received_kg     REAL,
      delivered_kg    REAL,
      port_code       TEXT,
      started_at      TEXT,
      finished_at     TEXT,
      status          TEXT    NOT NULL DEFAULT 'ABIERTA',
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Documentos y evidencia adjuntos a la operación.
    -- Se marca si el cliente puede verlo: no todo lo interno se comparte.
    CREATE TABLE IF NOT EXISTS operation_documents (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id    INTEGER NOT NULL REFERENCES client_operations(id) ON DELETE CASCADE,
      doc_type        TEXT    NOT NULL,
      title           TEXT    NOT NULL,
      file_ref        TEXT,
      media_kind      TEXT    NOT NULL DEFAULT 'DOCUMENTO',
      issued_at       TEXT,
      issuer          TEXT,
      visible_to_client INTEGER NOT NULL DEFAULT 1,
      uploaded_by     INTEGER REFERENCES users(id),
      uploaded_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      notes           TEXT
    );

    -- Entregas al cliente: qué se le envió, cuándo y quién lo autorizó.
    CREATE TABLE IF NOT EXISTS client_deliveries (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_code  TEXT    NOT NULL UNIQUE,
      operation_id   INTEGER NOT NULL REFERENCES client_operations(id) ON DELETE CASCADE,
      report_code    TEXT,
      channel        TEXT    NOT NULL DEFAULT 'PORTAL',
      recipient      TEXT,
      document_ids   TEXT,
      sent_at        TEXT,
      sent_by        INTEGER REFERENCES users(id),
      status         TEXT    NOT NULL DEFAULT 'PREPARADA',
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_cop_client    ON client_op_profiles(client_id);
    CREATE INDEX IF NOT EXISTS idx_copdoc_op     ON operation_documents(operation_id);
    CREATE INDEX IF NOT EXISTS idx_clientop_prof ON client_operations(profile_id);
    CREATE INDEX IF NOT EXISTS idx_deliv_op      ON client_deliveries(operation_id);
  `);

  // Catálogo de reportes. cargo_types y operation_types usan '*' para "todos".
  const ins = db.prepare(`INSERT OR IGNORE INTO report_catalog
    (code, name, description, cargo_types, operation_types, source_module, sort_order)
    VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["BL_COPIA", "Conocimiento de embarque",
     "Copia del documento de transporte marítimo.", "*", "*", "client-reports", 10],
    ["LISTA_CARGA", "Lista de carga",
     "Detalle de lo embarcado por lote y bodega.", "*", "*", "client-reports", 20],
    ["LISTA_DESPACHO", "Lista de despachos",
     "Camiones despachados con placa, peso neto y destino.", "CARGA_SUELTA,CONTENEDOR", "*", "port-ops", 30],
    ["CONCILIACION_PESOS", "Conciliación de pesos",
     "Peso del conocimiento de embarque contra báscula y bodega.", "CARGA_SUELTA,BARCO_COMPLETO", "*", "port-ops", 40],
    ["INFORME_MERMA", "Informe de merma",
     "Diferencia por etapa y su atribución.", "CARGA_SUELTA,BARCO_COMPLETO", "*", "port-ops", 50],
    ["INVENTARIO_BODEGA", "Inventario en bodega",
     "Saldo por ubicación, lote y régimen aduanero.", "CARGA_SUELTA", "*", "port-ops", 60],
    ["EVIDENCIA_VISUAL", "Fotos y videos",
     "Registro visual del descargue, estado de la carga y empaque.", "*", "*", "visual-evidence", 70],
    ["CERTIFICADO_CALIDAD", "Certificados de calidad",
     "Análisis de laboratorio y certificados del producto.", "*", "*", "client-reports", 80],
    // GOS-525 · Llevaba 'VENTA,IMPORTACION' y dejaba la EXPORTACIÓN afuera, así
    // que a un cliente de exportación el portal no le mostraba ni un documento
    // de aduana —y el dueño los pidió por nombre—. Una exportación tiene
    // declaración de exportación y autorización de embarque igual que una
    // importación tiene declaración y levante.
    ["DOCS_ADUANEROS", "Documentos aduaneros",
     "Declaración, levante o autorización de embarque, y tránsitos.",
     "*", "VENTA,IMPORTACION,EXPORTACION", "customs", 90],
    ["SOF_ACTA_HECHOS", "Acta de hechos del buque",
     "Cronología de la operación firmada por capitán y agente.", "BARCO_COMPLETO", "ARMADOR", "vessel-charter", 100],
    ["DRAFT_SURVEY", "Arqueo por calados",
     "Determinación de peso por calados, inicial y final.", "BARCO_COMPLETO", "ARMADOR", "vessel-charter", 110],
    ["RENDIMIENTO_DESCARGUE", "Rendimiento de descargue",
     "Toneladas por hora y por gancho, con tiempos muertos.", "BARCO_COMPLETO", "ARMADOR", "port-ops", 120],
    ["LIQUIDACION_PLANCHA", "Liquidación de plancha",
     "Tiempo de plancha usado, demoras o despacho.", "BARCO_COMPLETO", "ARMADOR", "vessel-charter", 130],
    ["MOVIMIENTO_CONTENEDORES", "Movimiento de contenedores",
     "Entradas, salidas, sellos y días de estadía.", "CONTENEDOR", "*", "operations-logistics", 140],
    ["CONTROL_SELLOS", "Control de sellos",
     "Sellos colocados y verificados en cada punto.", "CONTENEDOR,CONTENEDOR_REFRIGERADO", "*", "client-reports", 150],

    // ─── GOS-525 · LO QUE SOLO APLICA A ANIMALES VIVOS ─────────────────────
    //
    // A un cliente de animales en pie no se le reporta merma: se le reporta
    // MORTALIDAD. El dueño lo dijo al contestar cómo viajan —«vivos,
    // despiertos, comiendo y tomando agua»—, y de ahí salen estos cuatro.
    //
    // Van marcados SOLO para ANIMALES_VIVOS, no con '*': un cliente de urea no
    // tiene por qué ver una casilla de mortalidad, y una casilla vacía en el
    // portal se lee como un pendiente.
    ["MORTALIDAD_VIAJE", "Mortalidad del viaje",
     "Cabezas embarcadas, llegadas vivas y bajas por día, con su causa.",
     "ANIMALES_VIVOS", "*", "livestock", 160],
    ["BIENESTAR_ABORDO", "Alimentación, agua y bienestar a bordo",
     "Consumo de alimento y agua, ventilación y densidad por corral.",
     "ANIMALES_VIVOS", "*", "livestock", 170],
    ["CERTIFICADO_ZOOSANITARIO", "Certificado zoosanitario",
     "Certificado oficial de exportación y requisitos del país de destino.",
     "ANIMALES_VIVOS", "*", "livestock", 180],
    ["INSPECCION_EMBARQUE_ANIMALES", "Inspección de embarque",
     "Revisión veterinaria previa, apto de embarque y novedades.",
     "ANIMALES_VIVOS", "*", "livestock", 190],

    // ─── GOS-525 · LO QUE SOLO APLICA A REFRIGERADO ────────────────────────
    //
    // En seco una diferencia es merma; en refrigerado una ruptura de frío es la
    // pérdida del contenedor completo. Por eso el registro de temperatura no es
    // un anexo: es EL soporte del reclamo.
    ["CADENA_DE_FRIO", "Registro de temperatura",
     "Temperatura registrada desde el llenado hasta la entrega, con alarmas.",
     "CONTENEDOR_REFRIGERADO", "*", "client-reports", 200],
    ["PRE_ENFRIAMIENTO", "Preenfriamiento y llenado",
     "Temperatura de la carga y del equipo al llenar, y hora de conexión.",
     "CONTENEDOR_REFRIGERADO", "*", "client-reports", 210],
  ].forEach(r => ins.run(...r)))();

  // ─── GOS-525 · LOS REPORTES DE CONTENEDOR TAMBIÉN SON DEL REFRIGERADO ──────
  //
  // El catálogo se siembra con INSERT OR IGNORE, que NO toca una fila que ya
  // existe. Así que cambiar `cargo_types` arriba no alcanza: en una base que ya
  // arrancó —la de producción— esas dos filas se quedan en 'CONTENEDOR' y un
  // cliente de refrigerado no vería ni sus movimientos ni sus sellos.
  //
  // Movimientos y sellos no distinguen si el contenedor enfría: un reefer entra,
  // sale, acumula estadía y lleva sello igual que un seco.
  db.prepare(`UPDATE report_catalog SET cargo_types = 'CONTENEDOR,CONTENEDOR_REFRIGERADO'
    WHERE code IN ('MOVIMIENTO_CONTENEDORES','CONTROL_SELLOS') AND cargo_types = 'CONTENEDOR'`).run();

  // Por lo mismo: la exportación entra a los documentos aduaneros en las bases
  // que ya existen, donde la fila sembrada se quedó sin ella.
  db.prepare(`UPDATE report_catalog SET operation_types = 'VENTA,IMPORTACION,EXPORTACION'
    WHERE code = 'DOCS_ADUANEROS' AND operation_types = 'VENTA,IMPORTACION'`).run();
};
