"use strict";
// Sanidad animal y autoridades veterinarias.
//
// GLV moviliza bovinos y ovinos en pie. No comercializa aves vivas: el pollo
// se maneja congelado, que es carga refrigerada y no animal vivo.
//
// GOS opera con orígenes y destinos en varios países, así que la autoridad
// sanitaria, el documento que emite y los requisitos no se pueden fijar a
// Colombia. Cada país trae su autoridad y cada ruta origen-destino su propio
// juego de exigencias.
//
// Un embarque de animales vivos sin el certificado del país destino no sale,
// y uno que llega sin el permiso de importación se devuelve o se sacrifica.
// Por eso el control de vigencias es el corazón del módulo.

module.exports = function animalHealthSchema(db, safeAlter) {
  db.exec(`
    -- Autoridad veterinaria oficial de cada país.
    CREATE TABLE IF NOT EXISTS vet_authorities (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      country_code  TEXT    NOT NULL,
      country_name  TEXT    NOT NULL,
      authority_name TEXT   NOT NULL,
      acronym       TEXT,
      role_kind     TEXT    NOT NULL DEFAULT 'AMBAS',
      issues_json   TEXT,
      website       TEXT,
      notes         TEXT,
      active        INTEGER NOT NULL DEFAULT 1,
      UNIQUE(country_code, acronym)
    );

    -- Especies y categorías que se movilizan.
    CREATE TABLE IF NOT EXISTS animal_species (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      code           TEXT    NOT NULL UNIQUE,
      name           TEXT    NOT NULL,
      scientific_name TEXT,
      family         TEXT    NOT NULL DEFAULT 'BOVINO',
      avg_weight_kg  REAL,
      space_m2_head  REAL,
      active         INTEGER NOT NULL DEFAULT 1
    );

    -- Requisitos sanitarios por ruta de comercio. Lo que exige el destino.
    CREATE TABLE IF NOT EXISTS health_requirements (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      origin_country  TEXT    NOT NULL,
      destination_country TEXT NOT NULL,
      species_code    TEXT    NOT NULL,
      requirement_kind TEXT   NOT NULL,
      name            TEXT    NOT NULL,
      description     TEXT,
      mandatory       INTEGER NOT NULL DEFAULT 1,
      lead_days       INTEGER,
      validity_days   INTEGER,
      issued_by       TEXT,
      legal_basis     TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      UNIQUE(origin_country, destination_country, species_code, requirement_kind, name)
    );

    -- ─── GOS-337 · Quién dice que el catálogo de una ruta está completo ─────
    --
    -- health_requirements dice QUÉ se cargó. No decía NADA sobre si lo
    -- cargado es todo lo que el destino exige, y el expediente daba
    -- «COMPLETO» con un solo requisito cumplido. Medido: un requisito de los
    -- doce que una ruta real exige, satisfecho, y el veredicto salía COMPLETO
    -- con el aviso en nulo.
    --
    -- Eso hace que cargar un catálogo PARCIAL sea peor que no cargar nada: sin
    -- requisitos el sistema avisa «nadie los ha cargado, consúltelos con la
    -- autoridad», y con tres de doce dice «completo».
    --
    -- Esta tabla guarda la afirmación de una PERSONA: «para esta ruta y esta
    -- especie, contra esta fuente y en esta fecha, el catálogo está completo».
    -- Sin esa fila, el expediente nunca lee COMPLETO.
    CREATE TABLE IF NOT EXISTS health_requirement_routes (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      origin_country  TEXT    NOT NULL,
      destination_country TEXT NOT NULL,
      species_code    TEXT    NOT NULL,
      -- Contra qué se confirmó: el certificado bilateral, la resolución, la
      -- consulta a la autoridad. Sin esto la confirmación no se puede defender.
      source          TEXT    NOT NULL,
      confirmed_by    INTEGER REFERENCES users(id),
      confirmed_at    TEXT    NOT NULL,
      -- Se puede retirar: una ruta confirmada en 2024 no sigue confirmada
      -- cuando el destino cambia sus exigencias.
      withdrawn_at    TEXT,
      withdrawn_by    INTEGER REFERENCES users(id),
      withdraw_reason TEXT,
      UNIQUE(origin_country, destination_country, species_code)
    );

    -- Lote de animales. La unidad que se mueve y se certifica.
    CREATE TABLE IF NOT EXISTS animal_lots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_code        TEXT    NOT NULL UNIQUE,
      species_code    TEXT    NOT NULL,
      head_count      INTEGER NOT NULL,
      avg_weight_kg   REAL,
      total_weight_kg REAL,
      origin_country  TEXT,
      origin_farm     TEXT,
      origin_farm_id  TEXT,
      destination_country TEXT,
      destination     TEXT,
      client_name     TEXT,
      operation_kind  TEXT    NOT NULL DEFAULT 'EXPORTACION',
      status          TEXT    NOT NULL DEFAULT 'EN_FORMACION',
      quarantine_start TEXT,
      quarantine_end  TEXT,
      shipped_at      TEXT,
      arrived_at      TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Identificación individual. Cada animal lleva su marca.
    CREATE TABLE IF NOT EXISTS animal_individuals (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_id        INTEGER NOT NULL REFERENCES animal_lots(id) ON DELETE CASCADE,
      tag_number    TEXT    NOT NULL,
      tag_kind      TEXT    NOT NULL DEFAULT 'CARAVANA',
      sex           TEXT,
      age_months    INTEGER,
      weight_kg     REAL,
      breed         TEXT,
      fit_for_transport INTEGER,
      unfit_reason  TEXT,
      status        TEXT    NOT NULL DEFAULT 'ACTIVO',
      notes         TEXT,
      UNIQUE(lot_id, tag_number)
    );

    -- Certificados y permisos emitidos o recibidos, con su vigencia.
    CREATE TABLE IF NOT EXISTS health_certificates (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      certificate_no  TEXT    NOT NULL,
      lot_id          INTEGER REFERENCES animal_lots(id) ON DELETE CASCADE,
      certificate_kind TEXT   NOT NULL,
      authority_id    INTEGER REFERENCES vet_authorities(id),
      issuing_country TEXT,
      issued_at       TEXT    NOT NULL,
      valid_until     TEXT,
      issued_by_name  TEXT,
      license_number  TEXT,
      file_ref        TEXT,
      status          TEXT    NOT NULL DEFAULT 'VIGENTE',
      notes           TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(certificate_no, certificate_kind)
    );

    -- Pruebas de laboratorio exigidas antes del embarque.
    CREATE TABLE IF NOT EXISTS health_tests (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_id        INTEGER REFERENCES animal_lots(id) ON DELETE CASCADE,
      individual_id INTEGER REFERENCES animal_individuals(id),
      test_name     TEXT    NOT NULL,
      disease       TEXT,
      sampled_at    TEXT,
      result_at     TEXT,
      result        TEXT,
      laboratory    TEXT,
      valid_until   TEXT,
      file_ref      TEXT,
      notes         TEXT
    );

    -- Inspección veterinaria: del lote o individual.
    CREATE TABLE IF NOT EXISTS vet_inspections (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      inspection_code TEXT   NOT NULL UNIQUE,
      lot_id         INTEGER REFERENCES animal_lots(id) ON DELETE CASCADE,
      inspection_kind TEXT   NOT NULL DEFAULT 'PRE_EMBARQUE',
      performed_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      veterinarian   TEXT,
      license_number TEXT,
      location       TEXT,
      head_inspected INTEGER,
      head_fit       INTEGER,
      head_unfit     INTEGER,
      findings       TEXT,
      verdict        TEXT    NOT NULL DEFAULT 'APTO',
      file_ref       TEXT,
      created_by     INTEGER REFERENCES users(id)
    );

    -- Mortalidad y novedades durante el viaje o la cuarentena.
    CREATE TABLE IF NOT EXISTS animal_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_id      INTEGER NOT NULL REFERENCES animal_lots(id) ON DELETE CASCADE,
      individual_id INTEGER REFERENCES animal_individuals(id),
      event_kind  TEXT    NOT NULL,
      occurred_at TEXT    NOT NULL,
      stage       TEXT    NOT NULL DEFAULT 'VIAJE',
      head_count  INTEGER NOT NULL DEFAULT 1,
      cause       TEXT,
      reported_by TEXT,
      notes       TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_vetauth_country ON vet_authorities(country_code);
    CREATE INDEX IF NOT EXISTS idx_hreq_route      ON health_requirements(origin_country, destination_country);
    CREATE INDEX IF NOT EXISTS idx_alot_status     ON animal_lots(status);
    CREATE INDEX IF NOT EXISTS idx_aind_lot        ON animal_individuals(lot_id);
    CREATE INDEX IF NOT EXISTS idx_hcert_lot       ON health_certificates(lot_id);
    CREATE INDEX IF NOT EXISTS idx_htest_lot       ON health_tests(lot_id);
    CREATE INDEX IF NOT EXISTS idx_aev_lot         ON animal_events(lot_id);
  `);

  // ─── GOS-264 · De dónde salió la muerte ───────────────────────────────────
  //
  // La mortalidad que se anota en una parada de bienestar tiene que entrar en
  // la historia del lote, porque es ahí donde la tasa la lee. Pero si además
  // alguien la registra a mano, el mismo animal se cuenta dos veces y la tasa
  // se infla. Esta columna ata el evento a su parada, y el índice ÚNICO —
  // parcial, porque los eventos registrados a mano no tienen parada de origen—
  // hace que registrar la misma parada otra vez no agregue una muerte más.
  //
  // Va DESPUÉS del CREATE, que es la trampa de orden de GOS-262.
  safeAlter("ALTER TABLE animal_events ADD COLUMN source_welfare_log_id INTEGER REFERENCES journey_welfare_log(id)");
  (db.safeIndex || ((sql) => db.exec(sql)))(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_aev_parada
       ON animal_events(source_welfare_log_id)
     WHERE source_welfare_log_id IS NOT NULL`);

  db.exec(`
  `);

  // Perfil regulatorio por país. La base es el reglamento europeo, que es el
  // más completo, y cada país agrega o reemplaza lo suyo. Ninguna cifra vive
  // en el código: todas aquí, con su vigencia y su fuente, porque cambian.
  db.exec(`
    CREATE TABLE IF NOT EXISTS reg_profiles (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      country_code   TEXT    NOT NULL,
      country_name   TEXT    NOT NULL,
      permit_doc     TEXT    NOT NULL,
      permit_name    TEXT    NOT NULL,
      issuing_body   TEXT,
      checkpoint_required INTEGER NOT NULL DEFAULT 0,
      id_scheme      TEXT,
      norm_refs      TEXT,
      effective_from TEXT    NOT NULL,
      effective_to   TEXT,
      source_citation TEXT,
      notes          TEXT,
      UNIQUE(country_code, effective_from)
    );

    -- Densidad de carga. Un rango por categoría de peso, con su fuente.
    CREATE TABLE IF NOT EXISTS reg_density_rules (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_scope  TEXT    NOT NULL DEFAULT 'BASE',
      species_family TEXT    NOT NULL,
      category       TEXT    NOT NULL,
      weight_from_kg REAL,
      weight_to_kg   REAL,
      m2_min         REAL    NOT NULL,
      m2_max         REAL    NOT NULL,
      transport_mode TEXT    NOT NULL DEFAULT 'TERRESTRE',
      effective_from TEXT    NOT NULL,
      effective_to   TEXT,
      source_citation TEXT,
      verified       INTEGER NOT NULL DEFAULT 0,
      UNIQUE(profile_scope, species_family, category, transport_mode, effective_from)
    );

    -- Tiempos máximos de viaje y descanso.
    CREATE TABLE IF NOT EXISTS reg_journey_limits (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_scope   TEXT    NOT NULL DEFAULT 'BASE',
      species_family  TEXT    NOT NULL,
      weaned          INTEGER NOT NULL DEFAULT 1,
      max_leg_hours   REAL    NOT NULL,
      rest_hours      REAL    NOT NULL,
      max_total_hours REAL,
      water_interval_hours REAL,
      effective_from  TEXT    NOT NULL,
      effective_to    TEXT,
      source_citation TEXT,
      verified        INTEGER NOT NULL DEFAULT 0,
      UNIQUE(profile_scope, species_family, weaned, effective_from)
    );

    -- Vehículo ganadero con su habilitación sanitaria.
    CREATE TABLE IF NOT EXISTS livestock_vehicles (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      plate           TEXT    NOT NULL UNIQUE,
      country_code    TEXT,
      vehicle_type    TEXT,
      internal_length_m REAL,
      internal_width_m  REAL,
      usable_area_m2  REAL,
      pen_count       INTEGER,
      clear_height_m  REAL,
      floor_type      TEXT,
      has_ramp        INTEGER NOT NULL DEFAULT 1,
      sanitary_auth_no TEXT,
      auth_expires_at TEXT,
      species_allowed TEXT,
      active          INTEGER NOT NULL DEFAULT 1
    );

    -- Alistamiento del vehículo antes de cargar animales.
    CREATE TABLE IF NOT EXISTS vehicle_readiness (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      check_code    TEXT    NOT NULL UNIQUE,
      vehicle_id    INTEGER REFERENCES livestock_vehicles(id),
      lot_id        INTEGER REFERENCES animal_lots(id),
      performed_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      performed_by  INTEGER REFERENCES users(id),
      inspector_name TEXT,
      wash_cert_no  TEXT,
      wash_product  TEXT,
      bedding_type  TEXT,
      seal_numbers  TEXT,
      items_json    TEXT    NOT NULL,
      verdict       TEXT    NOT NULL DEFAULT 'APTO',
      blocking_failures INTEGER NOT NULL DEFAULT 0,
      notes         TEXT
    );

    -- Bitácora de bienestar durante el viaje.
    CREATE TABLE IF NOT EXISTS journey_welfare_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_id       INTEGER NOT NULL REFERENCES animal_lots(id) ON DELETE CASCADE,
      recorded_at  TEXT    NOT NULL,
      stop_kind    TEXT    NOT NULL DEFAULT 'DESCANSO',
      location     TEXT,
      water_given  INTEGER NOT NULL DEFAULT 0,
      feed_given   INTEGER NOT NULL DEFAULT 0,
      animals_down INTEGER NOT NULL DEFAULT 0,
      mortality    INTEGER NOT NULL DEFAULT 0,
      temperature_c REAL,
      humidity_pct REAL,
      recorded_by  TEXT,
      notes        TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_regprof_country ON reg_profiles(country_code);
    CREATE INDEX IF NOT EXISTS idx_regdens_scope   ON reg_density_rules(profile_scope, species_family);
    CREATE INDEX IF NOT EXISTS idx_vready_lot      ON vehicle_readiness(lot_id);
    CREATE INDEX IF NOT EXISTS idx_jwlog_lot       ON journey_welfare_log(lot_id);
  `);

  // Perfiles regulatorios. Cada país con su documento de movilización.
  const insP = db.prepare(`INSERT OR IGNORE INTO reg_profiles
    (country_code, country_name, permit_doc, permit_name, issuing_body,
     checkpoint_required, id_scheme, norm_refs, effective_from, source_citation, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["CO", "Colombia", "GSMI", "Guía Sanitaria de Movilización Interna", "ICA", 1,
     "DIN", "Resolución ICA 8940 de 2024", "2024-01-01",
     "Resolución ICA 8940 de 2024, que derogó la 6896 de 2016 y la 93206 de 2021",
     "Un solo origen, un solo destino, un solo vehículo. Se sella en los puestos de control."],
    ["BR", "Brasil", "GTA", "Guia de Trânsito Animal", "MAPA", 1,
     "SISBOV", "Instrução Normativa 09 de 2021; Portaria SDA 1280 de 2025", "2021-01-01",
     "Instrução Normativa MAPA 09 de 2021", "Confirmar vigencia de la Portaria 1280 de 2025."],
    ["AR", "Argentina", "DTE", "Documento de Tránsito Electrónico", "SENASA", 1,
     "RENSPA", "Resolución SENASA 723 de 2025", "2025-01-01",
     "Resolución SENASA 723 de 2025",
     "Exige habilitación sanitaria del vehículo y certificado único de lavado permanente."],
    ["UY", "Uruguay", "GPT", "Guía de Propiedad y Tránsito", "MGAP", 1,
     "SNIG", "Decreto 464 de 2025", "2025-01-01", "Decreto 464 de 2025",
     "Guía digital. Caravana individual antes de los seis meses o del primer movimiento."],
    ["MX", "México", "CZM", "Certificado Zoosanitario de Movilización", "SENASICA", 1,
     "SINIIGA", "NOM-051-ZOO-1995; NOM-024-ZOO-1995", "1995-01-01",
     "NOM-051-ZOO-1995 sobre trato humanitario en la movilización", null],
    // GOS-528 · Chile, que el dueño nombró entre los países de ORIGEN al
    // contestar P2 —«los de origen de los países Brasil, Colombia, Uruguay,
    // Argentina, Chile»— y era el único de los cinco que faltaba.
    //
    // Comprobado en la fuente oficial, no de memoria: el SAG exige el Formulario
    // de Movimiento Animal (FMA) para todo traslado entre establecimientos con
    // RUP, y el DIIO —arete o bolo ruminal con número oficial de nueve dígitos—
    // es el identificador que se anota en él. El formulario se pide en oficinas
    // del SAG, en unidades de Carabineros o por SIPEC, y solo se entrega a
    // establecimientos con la Declaración de Existencia de Animales vigente.
    ["CL", "Chile", "FMA", "Formulario de Movimiento Animal", "SAG", 1,
     "DIIO", "Programa Oficial de Trazabilidad Animal, Resolución SAG 6774 de 2015",
     "2015-01-01",
     "SAG · Registro de Movimiento Animal y trámite «Solicitud para Obtener " +
     "Formulario de Movimiento Animal (FMA)»; versión del formulario vigente " +
     "desde el 8 de agosto de 2024",
     "Solo se entrega a establecimientos con la DEA vigente. El movimiento por " +
     "lote se identifica en un adjunto que acompaña a los animales hasta el " +
     "destino. Noviembre de 2025: resolución que exige captura electrónica del " +
     "DIIO en ferias ganaderas; confirmar si aplica a nuestras operaciones."],
    ["EU", "Unión Europea", "LIBRO_RUTA", "Cuaderno de hoja de ruta", "Autoridad competente", 1,
     "EID", "Reglamento (CE) 1/2005", "2005-01-05",
     "Reglamento (CE) 1/2005, anexo I",
     "Base de referencia del sistema. Exige certificado de competencia del conductor."],
  ].forEach(r => insP.run(...r)))();

  // Densidades de referencia del reglamento europeo. Marcadas como no
  // verificadas porque la tabla consolidada difiere entre versiones: hay que
  // confirmarlas contra el texto oficial antes de usarlas como regla dura.
  const insD = db.prepare(`INSERT OR IGNORE INTO reg_density_rules
    (profile_scope, species_family, category, weight_from_kg, weight_to_kg,
     m2_min, m2_max, transport_mode, effective_from, source_citation, verified)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const EU = "Reglamento (CE) 1/2005, anexo I, capítulo VII";
  db.transaction(() => [
    ["BASE","BOVINO","Terneros pequeños",    null,  60, 0.30, 0.40, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","BOVINO","Terneros medianos",      60, 140, 0.40, 0.70, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","BOVINO","Terneros pesados",      140, 250, 0.70, 0.95, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","BOVINO","Bovinos medianos",      250, 400, 0.95, 1.30, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","BOVINO","Bovinos pesados",       400, 700, 1.30, 1.60, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","BOVINO","Bovinos muy pesados",   700,null, 1.60, 2.00, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","OVINO","Ovinos esquilados",     null,  55, 0.20, 0.30, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","OVINO","Ovinos sin esquilar",   null,  55, 0.30, 0.40, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","PORCINO","Porcinos de engorde",  null, 100, 0.35, 0.50, "TERRESTRE", "2005-01-05", EU, 0],
    ["BASE","EQUINO","Equinos adultos",       null,null, 1.75, 2.50, "TERRESTRE", "2005-01-05", EU, 0],
  ].forEach(r => insD.run(...r)))();

  // Tiempos máximos de viaje. También sin verificar contra el texto oficial.
  const insJ = db.prepare(`INSERT OR IGNORE INTO reg_journey_limits
    (profile_scope, species_family, weaned, max_leg_hours, rest_hours, max_total_hours,
     water_interval_hours, effective_from, source_citation, verified)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const EUV = "Reglamento (CE) 1/2005, anexo I, capítulo V";
  db.transaction(() => [
    ["BASE","BOVINO",  1, 14, 1, 29,  null, "2005-01-05", EUV, 0],
    ["BASE","BOVINO",  0,  9, 1, 19,  null, "2005-01-05", EUV, 0],
    ["BASE","OVINO",   1, 14, 1, 29,  null, "2005-01-05", EUV, 0],
    ["BASE","OVINO",   0,  9, 1, 19,  null, "2005-01-05", EUV, 0],
    ["BASE","PORCINO", 1, 24, 0, 24,  null, "2005-01-05", EUV, 0],
    ["BASE","EQUINO",  1, 24, 0, 24,     8, "2005-01-05", EUV, 0],
  ].forEach(r => insJ.run(...r)))();

  // Autoridades veterinarias oficiales. Punto de partida verificable:
  // cada una debe confirmarse con la autoridad antes de usarla en un embarque.
  const insA = db.prepare(`INSERT OR IGNORE INTO vet_authorities
    (country_code, country_name, authority_name, acronym, role_kind, issues_json, notes)
    VALUES (?,?,?,?,?,?,?)`);
  const CERT = JSON.stringify(["CERTIFICADO_ZOOSANITARIO", "PERMISO_IMPORTACION", "GUIA_MOVILIZACION"]);
  db.transaction(() => [
    ["CO", "Colombia", "Instituto Colombiano Agropecuario", "ICA", "AMBAS",
     JSON.stringify(["CERTIFICADO_ZOOSANITARIO", "GUIA_MOVILIZACION", "REGISTRO_PREDIO"]),
     "Expide la guía sanitaria de movilización interna y el certificado de exportación"],
    ["BR", "Brasil", "Ministério da Agricultura e Pecuária", "MAPA", "AMBAS", CERT, null],
    ["AR", "Argentina", "Servicio Nacional de Sanidad y Calidad Agroalimentaria", "SENASA", "AMBAS", CERT, null],
    ["UY", "Uruguay", "Ministerio de Ganadería, Agricultura y Pesca", "MGAP", "AMBAS", CERT, null],
    ["PY", "Paraguay", "Servicio Nacional de Calidad y Salud Animal", "SENACSA", "AMBAS", CERT, null],
    ["CL", "Chile", "Servicio Agrícola y Ganadero", "SAG", "AMBAS", CERT, null],
    ["MX", "México", "Servicio Nacional de Sanidad, Inocuidad y Calidad Agroalimentaria", "SENASICA", "AMBAS", CERT, null],
    ["PE", "Perú", "Servicio Nacional de Sanidad Agraria", "SENASA_PE", "AMBAS", CERT, null],
    ["EC", "Ecuador", "Agencia de Regulación y Control Fito y Zoosanitario", "AGROCALIDAD", "AMBAS", CERT, null],
    ["BO", "Bolivia", "Servicio Nacional de Sanidad Agropecuaria", "SENASAG", "AMBAS", CERT, null],
    ["US", "Estados Unidos", "Animal and Plant Health Inspection Service", "APHIS", "AMBAS", CERT, null],
    ["AU", "Australia", "Department of Agriculture, Fisheries and Forestry", "DAFF", "EXPORTADOR", CERT,
     "La autoridad marítima australiana certifica además los buques ganaderos"],
    ["ES", "España", "Ministerio de Agricultura, Pesca y Alimentación", "MAPA_ES", "AMBAS", CERT, null],
    ["TR", "Turquía", "Ministerio de Agricultura y Silvicultura", "TOB", "AMBAS", CERT, null],
    ["SA", "Arabia Saudita", "Autoridad General de Alimentos y Medicamentos", "SFDA", "IMPORTADOR", CERT, null],
    ["AE", "Emiratos Árabes Unidos", "Ministerio de Cambio Climático y Medio Ambiente", "MOCCAE", "IMPORTADOR", CERT, null],
    ["EG", "Egipto", "Autoridad General de Servicios Veterinarios", "GOVS", "IMPORTADOR", CERT, null],
    ["JO", "Jordania", "Ministerio de Agricultura", "MOA_JO", "IMPORTADOR", CERT, null],
    ["LB", "Líbano", "Ministerio de Agricultura", "MOA_LB", "IMPORTADOR", CERT, null],
    ["IQ", "Irak", "Ministerio de Agricultura", "MOA_IQ", "IMPORTADOR", CERT, null],
    ["QA", "Catar", "Ministerio de Municipalidad", "MME", "IMPORTADOR", CERT, null],
    ["KW", "Kuwait", "Autoridad Pública de Agricultura y Pesca", "PAAF", "IMPORTADOR", CERT, null],
    ["OM", "Omán", "Ministerio de Agricultura, Pesca y Recursos Hídricos", "MAF", "IMPORTADOR", CERT, null],
    ["MA", "Marruecos", "Oficina Nacional de Seguridad Sanitaria de Productos Alimentarios", "ONSSA", "AMBAS", CERT, null],
  ].forEach(r => insA.run(...r)))();

  // Especies con su espacio mínimo de referencia. Los valores deben ajustarse
  // a la norma del destino: la europea y la australiana difieren.
  const insS = db.prepare(`INSERT OR IGNORE INTO animal_species
    (code, name, scientific_name, family, avg_weight_kg, space_m2_head) VALUES (?,?,?,?,?,?)`);
  db.transaction(() => [
    ["BOV_ENGORDE",  "Bovino de engorde",   "Bos taurus",      "BOVINO", 350, 1.20],
    ["BOV_CRIA",     "Bovino de cría",      "Bos taurus",      "BOVINO", 450, 1.45],
    ["BOV_TERNERO",  "Ternero",             "Bos taurus",      "BOVINO", 150, 0.70],
    ["BOV_CEBU",     "Bovino cebú",         "Bos indicus",     "BOVINO", 400, 1.35],
    ["OVI_ENGORDE",  "Ovino de engorde",    "Ovis aries",      "OVINO",   40, 0.25],
    ["OVI_CRIA",     "Ovino de cría",       "Ovis aries",      "OVINO",   55, 0.32],
    ["CAP_ENGORDE",  "Caprino de engorde",  "Capra hircus",    "CAPRINO", 35, 0.24],
    ["POR_ENGORDE",  "Porcino de engorde",  "Sus scrofa",      "PORCINO", 100, 0.42],
    ["EQU_CABALLO",  "Equino",              "Equus caballus",  "EQUINO",  450, 2.50],
  ].forEach(r => insS.run(...r)))();

  // Alcance real del ganado en pie, según el propietario de la operación:
  // ovinos (ovejas y corderos) y bovinos (novillos, vacas de leche y vacas de
  // genética) en gran volumen. Los caprinos quedan cargados para una
  // operación futura. El cerdo y el pollo se comercializan como carne, no en
  // pie, y el equino nunca estuvo en el negocio.
  //
  // El espacio por cabeza sigue el mismo modelo alométrico que las especies
  // ya sembradas (Área = k × Peso^0,66, con k ≈ 0,0255 en bovinos y 0,022 en
  // ovinos), para que no haya dos criterios conviviendo en la misma tabla.
  db.transaction(() => {
    [
      ["BOV_NOVILLO",       "Novillo de engorde",            "Bos taurus", "BOVINO", 420, 1.37],
      ["BOV_VACA_LECHE",    "Vaca de leche",                 "Bos taurus", "BOVINO", 550, 1.64],
      ["BOV_VACA_GENETICA", "Vaca de genética (reproductora)", "Bos taurus", "BOVINO", 550, 1.64],
      ["OVI_OVEJA",         "Oveja adulta",                  "Ovis aries", "OVINO",   55, 0.32],
      ["OVI_CORDERO",       "Cordero",                       "Ovis aries", "OVINO",   40, 0.25],

      // Bufalinos. Son otra especie, no una variedad de bovino: en vivo
      // llevan subpartida propia (0102.31 y 0102.39 frente a 0102.21 y
      // 0102.29 del ganado vacuno), aunque su carne va con la de los bovinos
      // en el capítulo 2. El espacio sigue el mismo modelo alométrico, porque
      // el reglamento europeo los trata dentro del ganado vacuno.
      ["BUF_NOVILLO",       "Novillo bufalino",              "Bubalus bubalis", "BUFALINO", 450, 1.44],
      ["BUF_ADULTO",        "Bufalino adulto",               "Bubalus bubalis", "BUFALINO", 600, 1.74],
      ["BUF_HEMBRA",        "Búfala",                        "Bubalus bubalis", "BUFALINO", 550, 1.64],
    ].forEach(r => insS.run(...r));

    // Se desactiva, no se borra: si alguno vuelve al alcance basta reactivarlo
    // y el histórico de lotes que lo referencie sigue siendo legible.
    const off = db.prepare("UPDATE animal_species SET active = 0 WHERE code = ?");

    // Cubiertos por los códigos nuevos; tener dos códigos para el mismo
    // animal hace que un lote se clasifique de dos maneras distintas.
    ["BOV_ENGORDE", "BOV_CRIA", "OVI_ENGORDE", "OVI_CRIA"].forEach(c => off.run(c));

    // Fuera del negocio: el cerdo se exporta como canal y cortes, no en pie.
    ["POR_ENGORDE", "EQU_CABALLO"].forEach(c => off.run(c));
  })();

  // ─── GOS-226 · P2 · LA CLAVE DE VERIFICACIÓN DE UN REQUISITO ──────────────
  //
  // El dueño pidió que los requisitos sanitarios se mantengan abiertos y se
  // apliquen en cada operación. Para APLICARLOS hay que poder decir si un lote
  // los cumple, y eso exige saber QUÉ dato los satisface.
  //
  // `satisfies_with` es esa clave, y es EXPLÍCITA a propósito: el requisito
  // declara qué enfermedad o qué nombre de prueba lo cumple, y el expediente
  // compara exacto. La alternativa era emparejar por parecido de texto entre
  // el nombre del requisito y el de la prueba, y eso es exactamente cómo se da
  // por cumplido un requisito con la prueba equivocada —y un lote sale con un
  // dictamen que no vale en el puerto de llegada—.
  //
  // Un requisito SIN clave no se da por incumplido ni por cumplido: se marca
  // como «de verificación manual», que es la verdad.
  safeAlter("ALTER TABLE health_requirements ADD COLUMN satisfies_with TEXT");
  // De dónde salió el requisito, para distinguir lo que trae el sistema con su
  // fuente de lo que alguien tecleó: las dos cosas valen, y no son iguales.
  safeAlter("ALTER TABLE health_requirements ADD COLUMN source_kind TEXT DEFAULT 'MANUAL'");

  // GOS-353 · LA HABILITACIÓN CADUCA, y hasta hoy no tenía cómo decirlo.
  //
  // El comentario de `health_requirement_routes` ya anticipaba el problema —«una
  // ruta confirmada en 2024 no sigue confirmada cuando el destino cambia sus
  // exigencias»— y la única salida era que alguien la RETIRARA a mano. Un
  // protocolo sanitario con fecha de vencimiento escrita en el papel quedaba
  // confirmado para siempre hasta que una persona se acordara.
  //
  // POR QUÉ ESTA SÍ PUEDE BLOQUEAR, con el criterio de GOS-352:
  // una fecha de caducidad solo existe si una persona la escribió. O sea que una
  // ruta vencida es una AFIRMACIÓN («este papel vale hasta tal día»), igual que
  // una retirada, y no silencio. Una ruta sin fecha no vence nunca: la ausencia
  // de fecha es silencio y no se interpreta.
  //
  // Y se distingue de RETIRADA a propósito: quien lo lea necesita saber si el
  // destino se cerró o si solo caducó el papel. Lo primero puede ser un brote;
  // lo segundo se arregla renovando el protocolo. Un solo estado para las dos
  // cosas mandaría a la persona a buscar el problema equivocado.
  safeAlter("ALTER TABLE health_requirement_routes ADD COLUMN valid_until TEXT");

  // GOS-360 · REABRIR UNA RUTA NO PUEDE BORRAR POR QUÉ SE CERRÓ.
  //
  // Lo encontré haciendo de agente de lógica ilógica sobre lo que construí hoy,
  // y lo medí antes de afirmarlo: confirmar una ruta ya retirada ejecuta
  // `ON CONFLICT ... DO UPDATE SET withdrawn_at = NULL, withdrawn_by = NULL,
  // withdraw_reason = NULL`. O sea que «brote de fiebre aftosa en la zona de
  // origen» queda en NULO.
  //
  // El escenario, que no es rebuscado: una ruta se cierra por un brote; una
  // venta queda bloqueada por eso (GOS-352); alguien con permiso de ganadería
  // la reconfirma para destrabar la venta, y el motivo del cierre desaparece.
  // Queda rastro de quién confirmó, pero no de QUÉ se borró, así que nadie
  // puede saber después que esa ruta estuvo cerrada por sanidad.
  //
  // NO SE BLOQUEA LA REAPERTURA: una ruta se reabre de verdad cuando el brote
  // termina, y bloquear dejaría el destino cerrado para siempre. Lo que se
  // guarda es la HISTORIA, que es lo que permite auditar la decisión.
  //
  // Y se guarda en la FILA, no solo en una bitácora aparte: un dato que solo
  // vive en un registro que nadie consulta es un dato que en la práctica no
  // existe. Acá viaja con la ruta y sale en la lista.
  //
  // `withdrawn_at IS NULL` SIGUE SIGNIFICANDO «activa» —no se toca— para no
  // cambiarle el sentido a las consultas que ya lo usan.
  safeAlter("ALTER TABLE health_requirement_routes ADD COLUMN prev_withdrawn_at TEXT");
  safeAlter("ALTER TABLE health_requirement_routes ADD COLUMN prev_withdraw_reason TEXT");
  safeAlter("ALTER TABLE health_requirement_routes ADD COLUMN reopened_by INTEGER REFERENCES users(id)");
  safeAlter("ALTER TABLE health_requirement_routes ADD COLUMN reopened_at TEXT");
  safeAlter("ALTER TABLE health_requirements ADD COLUMN created_by INTEGER REFERENCES users(id)");
  safeAlter("ALTER TABLE health_requirements ADD COLUMN created_at TEXT");
  safeAlter("ALTER TABLE health_requirements ADD COLUMN deactivated_by INTEGER REFERENCES users(id)");
  safeAlter("ALTER TABLE health_requirements ADD COLUMN deactivated_at TEXT");
  safeAlter("ALTER TABLE health_requirements ADD COLUMN deactivate_reason TEXT");
};