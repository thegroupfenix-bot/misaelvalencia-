"use strict";
// Tarifario portuario.
//
// Modela las dos formas en que cobran los puertos y operadores colombianos:
//
//   Tarifa plana por tonelada — Delta cobra empaque, transporte a zona franca,
//   arrume y almacenamiento en pesos por tonelada.
//
//   Tarifa escalonada por período — Barranquilla cobra almacenaje por décadas
//   sobre el valor CIF: 0,88 % la primera, 0,99 % la segunda, 1,20 % la
//   tercera y 1,80 % la cuarta, tras 15 días libres.
//
// Regla clave: una década iniciada se cobra completa. Y toda liquidación
// guarda copia de la tarifa con que se calculó, para que renegociar no cambie
// los números históricos.

module.exports = function portTariffsSchema(db, safeAlter) {
  db.exec(`
    -- Un puerto tiene varios muelles y cada sociedad portuaria opera el suyo
    -- con oferta propia. Monómeros, por ejemplo, solo presta descargue: el
    -- ensacado, la bodega, el transporte interno y el cargue se contratan
    -- aparte con otros proveedores.
    CREATE TABLE IF NOT EXISTS port_terminals (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      code          TEXT    NOT NULL UNIQUE,
      name          TEXT    NOT NULL,
      port_code     TEXT    NOT NULL,
      port_name     TEXT,
      operator      TEXT    NOT NULL,
      terminal_kind TEXT    NOT NULL DEFAULT 'MULTIPROPOSITO',
      max_loa_m     REAL,
      max_beam_m    REAL,
      max_draft_m   REAL,
      max_holds     INTEGER,
      has_storage   INTEGER NOT NULL DEFAULT 0,
      has_bagging   INTEGER NOT NULL DEFAULT 0,
      has_inland_transport INTEGER NOT NULL DEFAULT 0,
      has_direct_truck_load INTEGER NOT NULL DEFAULT 0,
      services_json TEXT,
      notes         TEXT,
      active        INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tariffs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      code         TEXT    NOT NULL UNIQUE,
      name         TEXT    NOT NULL,
      provider     TEXT    NOT NULL,
      terminal_id  INTEGER REFERENCES port_terminals(id),
      port_code    TEXT,
      scope        TEXT    NOT NULL DEFAULT 'TERMINAL',
      currency     TEXT    NOT NULL DEFAULT 'COP',
      valid_from   TEXT    NOT NULL,
      valid_until  TEXT,
      document_ref TEXT,
      notes        TEXT,
      status       TEXT    NOT NULL DEFAULT 'BORRADOR',
      approved_by  INTEGER REFERENCES users(id),
      approved_at  TEXT,
      created_by   INTEGER REFERENCES users(id),
      created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Un concepto cobrable. rate_type dice cómo se calcula.
    CREATE TABLE IF NOT EXISTS tariff_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      tariff_id   INTEGER NOT NULL REFERENCES tariffs(id) ON DELETE CASCADE,
      service_code TEXT   NOT NULL,
      name        TEXT    NOT NULL,
      rate_type   TEXT    NOT NULL DEFAULT 'POR_TONELADA',
      rate_value  REAL,
      currency    TEXT,
      uom         TEXT    NOT NULL DEFAULT 'TM',
      min_charge  REAL,
      free_days   INTEGER NOT NULL DEFAULT 0,
      period_days INTEGER,
      basis       TEXT    NOT NULL DEFAULT 'PESO_DESCARGADO',
      prorate     TEXT    NOT NULL DEFAULT 'PERIODO_COMPLETO',
      notes       TEXT,
      sort_order  INTEGER NOT NULL DEFAULT 100,
      UNIQUE(tariff_id, service_code)
    );

    -- Escalones de un concepto escalonado. Las décadas de Barranquilla.
    CREATE TABLE IF NOT EXISTS tariff_brackets (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id         INTEGER NOT NULL REFERENCES tariff_items(id) ON DELETE CASCADE,
      sequence        INTEGER NOT NULL,
      label           TEXT,
      period_from_day INTEGER NOT NULL,
      period_to_day   INTEGER,
      rate_value      REAL    NOT NULL,
      rate_type       TEXT    NOT NULL DEFAULT 'PCT_CIF',
      UNIQUE(item_id, sequence)
    );

    -- Liquidación. Congela la tarifa usada para que el histórico no cambie.
    CREATE TABLE IF NOT EXISTS tariff_settlements (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      settlement_code TEXT    NOT NULL UNIQUE,
      tariff_id       INTEGER REFERENCES tariffs(id),
      client_name     TEXT,
      operation_ref   TEXT,
      product         TEXT,
      lot_ref         TEXT,
      quantity_t      REAL    NOT NULL,
      cif_value       REAL,
      cif_currency    TEXT    NOT NULL DEFAULT 'USD',
      trm             REAL,
      entry_date      TEXT,
      exit_date       TEXT,
      storage_days    INTEGER,
      total_amount    REAL,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      rate_snapshot   TEXT,
      status          TEXT    NOT NULL DEFAULT 'BORRADOR',
      approved_by     INTEGER REFERENCES users(id),
      approved_at     TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── GOS-98 · DEFECTO 16 · EL TOTAL DE CADA MONEDA, SIN PERDER NINGUNO ───
    --
    -- El servicio hacía bien lo difícil: sumaba por moneda y devolvía
    -- "totals_by_currency" con "mixed_currency" marcado, con su comentario
    -- escrito —«un total que mezcla dólares y pesos no es un total»—. La ruta
    -- descartaba las dos cosas y guardaba solo "total_amount", que es el total
    -- de la moneda DE LA TARIFA.
    --
    -- Resultado medido por la auditoría: una tarifa en USD con un renglón de
    -- porteo en COP produce una liquidación con un renglón de 1.200.000 COP, y
    -- la fila guardada dice 1.840 USD. Un millón doscientos mil pesos
    -- desaparecen del registro, y la consulta de liquidaciones repite ese total
    -- sin mencionar el renglón en pesos.
    --
    -- POR QUÉ UNA TABLA HIJA Y NO UNA COLUMNA JSON
    --
    -- Un total por moneda es un dato que se consulta y se suma —«cuánto se
    -- liquidó en pesos este mes»—, y eso en JSON obliga a parsear en SQL o a
    -- traerse todas las filas al código. La liquidación ya tiene su JSON para
    -- lo que de verdad es una foto que nadie consulta: "rate_snapshot".
    --
    -- ─── Y POR QUÉ EL COMENTARIO DE LA RUTA ES CORTO ────────────────────────
    --
    -- El motivo largo vive acá y no junto a la consulta, y eso lo decidió una
    -- detectora. La de alcance heredado busca la prueba de que una consulta
    -- está acotada en una ventana de VEINTICINCO LÍNEAS alrededor de ella. Puse
    -- primero el INSERT de los totales con un comentario de veintidós líneas, y
    -- la detectora marcó dos fugas: la mía Y LA DE AL LADO, el INSERT de los
    -- renglones, que llevaba meses acotado. Mi comentario lo había empujado
    -- fuera de la ventana.
    --
    -- Es un efecto real y vale la pena dejarlo escrito: junto a una consulta
    -- acotada, un comentario largo ROMPE la prueba de que está acotada. La
    -- explicación va donde no estorba —acá— y junto a la consulta queda lo que
    -- hay que leer para entenderla en su sitio.
    --
    -- "total_amount" y "currency" SE QUEDAN donde están. Son la cifra de
    -- cabecera que ya usan la pantalla y los informes, y quitarlas rompería lo
    -- que funciona. Lo que cambia es que ya no son LO ÚNICO que se guarda.
    CREATE TABLE IF NOT EXISTS tariff_settlement_totals (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      settlement_id INTEGER NOT NULL REFERENCES tariff_settlements(id) ON DELETE CASCADE,
      currency      TEXT    NOT NULL,
      amount        REAL    NOT NULL,
      -- La moneda de la tarifa, que es la que "total_amount" repite. Marcarla
      -- deja ver de un vistazo cuál es la cifra de cabecera y cuáles son las
      -- que antes se perdían.
      is_base       INTEGER NOT NULL DEFAULT 0,
      UNIQUE(settlement_id, currency)
    );

    CREATE TABLE IF NOT EXISTS tariff_settlement_lines (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      settlement_id INTEGER NOT NULL REFERENCES tariff_settlements(id) ON DELETE CASCADE,
      sequence      INTEGER NOT NULL,
      service_code  TEXT,
      concept       TEXT    NOT NULL,
      detail        TEXT,
      quantity      REAL,
      uom           TEXT,
      rate_value    REAL,
      rate_type     TEXT,
      amount        REAL    NOT NULL,
      currency      TEXT    NOT NULL DEFAULT 'COP'
    );

    CREATE INDEX IF NOT EXISTS idx_titem_tariff  ON tariff_items(tariff_id);
    CREATE INDEX IF NOT EXISTS idx_tbrk_item     ON tariff_brackets(item_id);
    CREATE INDEX IF NOT EXISTS idx_tsl_settle    ON tariff_settlement_lines(settlement_id);
    CREATE INDEX IF NOT EXISTS idx_tset_status   ON tariff_settlements(status);
  `);

  // Migración: las tarifas creadas antes de existir los terminales.
  safeAlter("ALTER TABLE tariffs ADD COLUMN terminal_id INTEGER REFERENCES port_terminals(id)");
  safeAlter("ALTER TABLE tariffs ADD COLUMN scope TEXT NOT NULL DEFAULT 'TERMINAL'");

  // ─── GOS-191 · LA LLAVE DE IDEMPOTENCIA DE LA LIQUIDACIÓN ─────────────────
  //
  // Liquidar una tarifa portuaria crea un cobro con su consecutivo. Sin llave,
  // dos clics seguidos en «Liquidar» producen DOS liquidaciones del mismo
  // movimiento, con dos consecutivos, y dos cobros al cliente por lo mismo.
  //
  // Es el defecto 48-51 de la auditoría —duplicados por doble clic— que el
  // sistema ya resolvió en caja menor, documento soporte, facturación
  // electrónica y anticipos, y que faltaba acá: cuatro módulos con llave y el
  // quinto sin ella.
  //
  // El índice es ÚNICO y PARCIAL, igual que los otros cuatro: parcial porque
  // una liquidación sin llave es legítima —las que ya existen, y las que entran
  // por un camino que no es la pantalla— y un índice único sobre nulos las
  // haría choque entre ellas.
  safeAlter("ALTER TABLE tariff_settlements ADD COLUMN idempotency_key TEXT");
  safeAlter(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tset_idem
             ON tariff_settlements(idempotency_key)
             WHERE idempotency_key IS NOT NULL`);

  // Terminales del puerto de Barranquilla. Cada sociedad portuaria tiene su
  // oferta: lo que no presta hay que contratarlo con un tercero.
  //
  // Las capacidades marcadas aquí deben confirmarse con cada terminal antes
  // de usarlas en una cotización en firme.
  const insTerm = db.prepare(`INSERT OR IGNORE INTO port_terminals
    (code, name, port_code, port_name, operator, terminal_kind, max_loa_m, max_beam_m,
     max_draft_m, max_holds, has_storage, has_bagging, has_inland_transport,
     has_direct_truck_load, services_json, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["SPRB", "Sociedad Portuaria Regional de Barranquilla", "BAQ", "Barranquilla",
     "Sociedad Portuaria Regional de Barranquilla S.A.", "MULTIPROPOSITO",
     210, 32, null, 5, 1, 0, 0, 1,
     JSON.stringify(["DESCARGUE_DIRECTO","DESCARGUE_INDIRECTO","ALMACENAJE","PORTEO","CARGUE_CAMION"]),
     "Presta descargue y almacenaje en bodega interna. El ensacado se contrata aparte."],
    ["MONOMEROS", "Muelle de Monómeros", "BAQ", "Barranquilla",
     "Monómeros Colombo Venezolanos S.A.", "GRANEL_SOLIDO",
     null, null, null, null, 0, 0, 0, 1,
     JSON.stringify(["DESCARGUE_DIRECTO"]),
     "Solo presta descargue. Bodega, ensacado, transporte interno y cargue para distribución se contratan por separado."],
    ["BITCO", "Barranquilla International Terminal Company", "BAQ", "Barranquilla",
     "BITCO S.A.", "MULTIPROPOSITO", null, null, null, null, 1, 0, 0, 1,
     JSON.stringify(["DESCARGUE_DIRECTO","DESCARGUE_INDIRECTO","ALMACENAJE"]),
     "Terminal del grupo Puerto de Barranquilla."],
    ["RIOGRANDE", "Sociedad Portuaria Río Grande", "BAQ", "Barranquilla",
     "Sociedad Portuaria Río Grande S.A.", "MULTIPROPOSITO",
     null, null, null, null, 1, 0, 0, 1,
     JSON.stringify(["DESCARGUE_DIRECTO","DESCARGUE_INDIRECTO","ALMACENAJE"]),
     "Terminal del grupo Puerto de Barranquilla; emite la oferta comercial del grupo."],
    ["ZF-BAQ", "Zona Franca de Barranquilla", "BAQ", "Barranquilla",
     "Operador de zona franca", "ZONA_FRANCA",
     null, null, null, null, 1, 1, 1, 1,
     JSON.stringify(["ALMACENAJE","EMPAQUE","TRANSPORTE_INTERNO","BASCULA","FMM"]),
     "Régimen de zona franca. Requiere formulario de movimiento de mercancías."],
  ].forEach(r => insTerm.run(...r)))();

  // Las dos tarifas de las cotizaciones recibidas, como punto de partida.
  const insT = db.prepare(`INSERT OR IGNORE INTO tariffs
    (code, name, provider, port_code, currency, valid_from, valid_until, document_ref, notes, status)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const insI = db.prepare(`INSERT OR IGNORE INTO tariff_items
    (tariff_id, service_code, name, rate_type, rate_value, uom, free_days, period_days, basis, notes, sort_order)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const insB = db.prepare(`INSERT OR IGNORE INTO tariff_brackets
    (item_id, sequence, label, period_from_day, period_to_day, rate_value, rate_type)
    VALUES (?,?,?,?,?,?,?)`);
  const tid = (c) => db.prepare("SELECT id FROM tariffs WHERE code = ?").get(c)?.id;
  const iid = (t, s) => db.prepare(
    "SELECT id FROM tariff_items WHERE tariff_id = ? AND service_code = ?").get(t, s)?.id;

  db.transaction(() => {
    // Puerto de Barranquilla — operación a granel, vigente todo 2027.
    insT.run("SPRB-GRANEL-2027", "Operación portuaria a granel", "Puerto de Barranquilla",
      "BAQ", "USD", "2027-01-01", "2027-12-31", "FCO 130",
      "Oferta mercantil para fertilizantes a granel. Almacenaje por décadas sobre valor CIF.",
      "VIGENTE");
    const baq = tid("SPRB-GRANEL-2027");
    if (baq) {
      insI.run(baq, "DESCARGUE_DIRECTO", "Descargue directo", "POR_TONELADA", 8.20, "TM", 0, null,
        "PESO_DESCARGADO", "Incluye uso de instalaciones a la carga y al operador marítimo", 10);
      insI.run(baq, "DESCARGUE_INDIRECTO", "Descargue indirecto a bodega interna", "POR_TONELADA",
        10.20, "TM", 0, null, "PESO_DESCARGADO",
        "Incluye porteo, arrume y cargue a camión", 20);
      insI.run(baq, "ALMACENAJE", "Almacenaje en bodega interna", "ESCALONADO", null, "TM",
        15, 10, "VALOR_CIF",
        "Quince días libres. Luego por décadas sobre el mayor saldo de la década.", 30);

      const alm = iid(baq, "ALMACENAJE");
      if (alm) {
        insB.run(alm, 1, "Primera década",  16, 25, 0.88, "PCT_CIF");
        insB.run(alm, 2, "Segunda década",  26, 35, 0.99, "PCT_CIF");
        insB.run(alm, 3, "Tercera década",  36, 45, 1.20, "PCT_CIF");
        insB.run(alm, 4, "Cuarta década",   46, null, 1.80, "PCT_CIF");
      }
    }

    // Delta Logística — servicios en zona franca, vigencia corta.
    insT.run("DELTA-SPBQ-2026", "Servicios portuarios y zona franca", "Delta Logística y Equipos",
      "SPRB", "COP", "2026-11-27", "2026-12-27", "PBQ20261127",
      "Oferta de servicios. Vigencia de 30 días. Anticipo 50 % y 15 días contra factura.",
      "VIGENTE");
    const delta = tid("DELTA-SPBQ-2026");
    if (delta) {
      [
        ["EMPAQUE_BODEGA",   "Empaque en bodega",                   78400, 10],
        ["TRANSPORTE_ZF",    "Transporte a almacenamiento zona franca", 24651, 20],
        ["ARRUME_MAQUINARIA","Arrume en bodega con maquinaria",     11541, 30],
        ["ALMACENAJE_MES",   "Almacenamiento mensual",              25460, 40],
        ["ARMADO_BIGBAG",    "Armado de big bag",                   70000, 50],
        ["EMPAQUE_COSTADO",  "Empaque a costado de buque",          60200, 60],
        ["TRANSPORTE_ZF_SAC","Transporte a zona franca en sacos",   25680, 70],
        ["RECIBO_BODEGA",    "Recibo de producto en bodega",        15320, 80],
        ["ALMACENAJE_SACOS", "Almacenamiento mensual en sacos",     22680, 90],
      ].forEach(([code, name, rate, order]) =>
        insI.run(delta, code, name, "POR_TONELADA", rate, "TM", 0, null, "PESO_DESCARGADO", null, order));

      [
        ["BASCULA",        "Servicio de báscula",                    22410, 100],
        ["FMM",            "Formulario de movimiento de mercancías", 22410, 110],
        ["DESCOMPACTACION","Descompactación",                        10205, 120],
        ["PASE_SALIDA",    "Pase por salida de vehículo",             8964, 130],
      ].forEach(([code, name, rate, order]) =>
        insI.run(delta, code, name, "POR_EVENTO", rate, "EVENTO", 0, null, "EVENTO", null, order));
    }
    // Vincular cada tarifa con el terminal que la emite.
    const termId = (c) => db.prepare("SELECT id FROM port_terminals WHERE code = ?").get(c)?.id;
    const link = db.prepare("UPDATE tariffs SET terminal_id = ? WHERE code = ? AND terminal_id IS NULL");
    link.run(termId("RIOGRANDE"), "SPRB-GRANEL-2027");
    link.run(termId("ZF-BAQ"),    "DELTA-SPBQ-2026");
  })();
};
