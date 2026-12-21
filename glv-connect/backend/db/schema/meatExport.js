"use strict";
// Exportación de carnes: cortes, presentaciones y certificación por destino.
//
// Lo que el propietario de la operación define como alcance real:
//
//   - Pollo congelado: entero y todos los cortes
//   - Cerdo: entero y cortes
//   - Carne bovina: cortes, congelado y refrigerado
//   - Cordero: carcasa y cortes
//   - Certificación según destino: halal, kosher, o GACC para China
//
// La parte que no es obvia y que ordena todo este esquema: esas tres
// certificaciones no son la misma clase de requisito y no se cumplen en el
// mismo momento.
//
//   HALAL y KOSHER son requisitos religiosos sobre el sacrificio y el
//   producto. Se certifican por lote, y el certificado solo vale si la
//   entidad que lo emite está aceptada por el país de destino: Arabia Saudita
//   y Malasia no aceptan las mismas certificadoras.
//
//   GACC no es una certificación del producto: es el registro de la planta
//   ante la Administración General de Aduanas de China. Si la planta no está
//   registrada no hay embarque posible, por bueno que sea el lote. Se
//   verifica antes de cotizar, no antes de embarcar.
//
// Y una incompatibilidad que conviene que el sistema impida en lugar de
// advertir: un mismo lote no puede ser halal y kosher. Son dos ritos de
// sacrificio distintos y excluyentes.

module.exports = function meatExportSchema(db, safeAlter) {
  db.exec(`
    -- ─── Catálogo de productos cárnicos ──────────────────────────────────
    CREATE TABLE IF NOT EXISTS meat_products (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      code          TEXT    NOT NULL UNIQUE,
      species       TEXT    NOT NULL,   -- BOVINO | OVINO | CAPRINO | PORCINO | POLLO
      name_es       TEXT    NOT NULL,
      name_en       TEXT,
      presentation  TEXT    NOT NULL,   -- ENTERO | CARCASA | MEDIA_CARCASA | CORTE | MENUDENCIA | MDM
      bone          TEXT    NOT NULL DEFAULT 'NA', -- CON_HUESO | SIN_HUESO | NA
      thermal       TEXT    NOT NULL,   -- CONGELADO | REFRIGERADO | AMBAS
      hs_frozen     TEXT,
      hs_chilled    TEXT,
      -- La subpartida de seis dígitos del Sistema Armonizado es estable, pero
      -- el arancel colombiano usa diez dígitos. Mientras no se confronte con
      -- el arancel vigente esto queda marcado como no verificado, y el
      -- servicio lo advierte: una declaración no se hace con un dato así.
      hs_verified   INTEGER NOT NULL DEFAULT 0,
      shelf_life_frozen_days  INTEGER,
      shelf_life_chilled_days INTEGER,
      typical_pack  TEXT,
      yield_pct     REAL,
      notes         TEXT,
      active        INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── Esquemas de certificación ───────────────────────────────────────
    CREATE TABLE IF NOT EXISTS export_cert_schemes (
      scheme_code  TEXT    PRIMARY KEY,
      name         TEXT    NOT NULL,
      kind         TEXT    NOT NULL,   -- RELIGIOSA | REGISTRO_PLANTA | SANITARIA
      binds_at     TEXT    NOT NULL,   -- LOTE | PLANTA | EMBARQUE
      authority    TEXT,
      description  TEXT,
      active       INTEGER NOT NULL DEFAULT 1
    );

    -- ─── Entidades certificadoras ────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS cert_bodies (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      scheme_code  TEXT    NOT NULL REFERENCES export_cert_schemes(scheme_code),
      body_code    TEXT    NOT NULL,
      name         TEXT    NOT NULL,
      country      TEXT,
      notes        TEXT,
      active       INTEGER NOT NULL DEFAULT 1,
      UNIQUE(scheme_code, body_code)
    );

    -- Qué certificadora acepta cada destino. Esta tabla es la que decide si
    -- un certificado sirve, y se carga desde las cartas de aceptación
    -- reales, no desde una suposición. Vacía para un destino significa
    -- "no sabemos", y el servicio lo dice en lugar de dejar pasar.
    CREATE TABLE IF NOT EXISTS cert_body_acceptance (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      scheme_code         TEXT    NOT NULL,
      body_code           TEXT    NOT NULL,
      destination_country TEXT    NOT NULL,
      accepted            INTEGER NOT NULL DEFAULT 1,
      valid_from          TEXT,
      valid_until         TEXT,
      source              TEXT,
      verified            INTEGER NOT NULL DEFAULT 0,
      notes               TEXT,
      UNIQUE(scheme_code, body_code, destination_country)
    );

    -- ─── Qué exige cada destino ──────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS destination_cert_requirements (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      destination_country TEXT    NOT NULL,
      species             TEXT,
      scheme_code         TEXT    NOT NULL REFERENCES export_cert_schemes(scheme_code),
      mandatory           INTEGER NOT NULL DEFAULT 1,
      verified            INTEGER NOT NULL DEFAULT 0,
      source              TEXT,
      notes               TEXT,
      UNIQUE(destination_country, species, scheme_code)
    );

    -- ─── Registro de plantas ─────────────────────────────────────────────
    -- GACC y los registros equivalentes se verifican aquí. Una planta sin
    -- registro vigente no puede embarcar a ese destino.
    CREATE TABLE IF NOT EXISTS plant_registrations (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      plant_code          TEXT    NOT NULL,
      plant_name          TEXT,
      country             TEXT,
      scheme_code         TEXT    NOT NULL REFERENCES export_cert_schemes(scheme_code),
      destination_country TEXT,
      registration_number TEXT,
      species_json        TEXT,
      status              TEXT    NOT NULL DEFAULT 'VIGENTE',
      valid_from          TEXT,
      valid_until         TEXT,
      notes               TEXT,
      created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
      -- destination_country usa el centinela '*' para "cualquier destino", no
      -- NULL: con NULL esta restricción no impediría duplicados, porque en SQL
      -- NULL no es igual a NULL.
      UNIQUE(plant_code, scheme_code, destination_country)
    );

    -- ─── Certificados emitidos por lote ──────────────────────────────────
    CREATE TABLE IF NOT EXISTS lot_certificates (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id  INTEGER,
      lot_code      TEXT    NOT NULL,
      scheme_code   TEXT    NOT NULL REFERENCES export_cert_schemes(scheme_code),
      body_code     TEXT,
      certificate_number TEXT,
      issued_at     TEXT,
      valid_until   TEXT,
      plant_code    TEXT,
      species       TEXT,
      product_code  TEXT,
      quantity_kg   REAL,
      status        TEXT    NOT NULL DEFAULT 'VIGENTE',
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_meatp_species ON meat_products(species, active);
    CREATE INDEX IF NOT EXISTS idx_certacc_dest  ON cert_body_acceptance(destination_country, scheme_code);
    CREATE INDEX IF NOT EXISTS idx_destreq_dest  ON destination_cert_requirements(destination_country);
    CREATE INDEX IF NOT EXISTS idx_plantreg      ON plant_registrations(plant_code, scheme_code);
    CREATE INDEX IF NOT EXISTS idx_lotcert_op    ON lot_certificates(operation_id);
    CREATE INDEX IF NOT EXISTS idx_lotcert_lot   ON lot_certificates(lot_code);
  `);

  // ─── Esquemas ──────────────────────────────────────────────────────────
  const insSch = db.prepare(`INSERT OR IGNORE INTO export_cert_schemes
    (scheme_code, name, kind, binds_at, authority, description) VALUES (?,?,?,?,?,?)`);

  db.transaction(() => [
    ["HALAL", "Certificación halal", "RELIGIOSA", "LOTE",
     "Entidad certificadora aceptada por el país de destino",
     "Sacrificio y proceso conforme al rito islámico. El certificado solo vale si " +
     "la certificadora está aceptada por el destino: no existe un halal universal."],

    ["KOSHER", "Certificación kosher", "RELIGIOSA", "LOTE",
     "Rabinato o entidad kosher reconocida por el destino",
     "Sacrificio y proceso conforme a la ley judía, con supervisión de shojet y " +
     "mashguíaj. Excluyente con el halal sobre el mismo lote."],

    ["GACC", "Registro de planta ante la aduana de China", "REGISTRO_PLANTA", "PLANTA",
     "General Administration of Customs of China",
     "La planta debe estar registrada ante la GACC y autorizada para la especie " +
     "que exporta. Sin registro vigente no hay embarque, por conforme que esté el lote."],

    ["CERT_SANITARIO", "Certificado sanitario oficial", "SANITARIA", "EMBARQUE",
     "Autoridad sanitaria del país de origen",
     "Certificado zoosanitario o de inocuidad emitido por la autoridad del origen " +
     "en el formato que exige el destino."],
  ].forEach(r => insSch.run(...r)))();

  // ─── Qué exige cada destino ────────────────────────────────────────────
  // Se carga lo estructural, que no cambia: los destinos de mayoría musulmana
  // exigen halal, China exige registro GACC, Israel exige kosher. Queda
  // marcado como no verificado porque la exigencia concreta por especie sale
  // del protocolo firmado con cada autoridad, no de una regla general.
  const insReq = db.prepare(`INSERT OR IGNORE INTO destination_cert_requirements
    (destination_country, species, scheme_code, mandatory, verified, source, notes)
    VALUES (?,?,?,?,?,?,?)`);

  // GOS-528 · Argelia (DZ) entra a la lista. El dueño la nombró por su nombre
  // al contestar P2 —«toda la zona MENA, Argelia, China, los del Golfo
  // Pérsico»— y era el único de esos destinos que faltaba: los otros diecisiete
  // ya estaban sembrados desde antes.
  //
  // Entra con `verified = 0`, igual que sus diecisiete vecinos, y eso NO es un
  // descuido: ninguna de estas 36 filas está verificada contra la norma del
  // país. Marcarla como verificada porque «es obvio que Argelia pide halal»
  // sería afirmar ante una autoridad extranjera algo que nadie comprobó.
  const HALAL_DEST = ["SA", "AE", "QA", "KW", "BH", "OM", "JO", "IQ", "IR", "LB",
                      "EG", "MA", "DZ", "MY", "ID", "PK", "TR"];

  // "Todas las especies" se escribe con el centinela '*', no con NULL.
  //
  // El motivo es un defecto que estuvo en producción: en SQL **NULL no es
  // igual a NULL**, así que UNIQUE(destination_country, species, scheme_code)
  // NO impide duplicados cuando species es NULL, y `INSERT OR IGNORE` nunca
  // ve conflicto. La tabla crecía 36 filas en cada arranque —cada despliegue,
  // cada reinicio, cada corrida de pruebas— y llegó a 2.160 filas donde
  // debían haber 36.
  //
  // Con un centinela la restricción funciona sola, sin índices sobre
  // expresiones, y la intención queda legible: '*' significa "todas".
  const TODAS = "*";

  db.transaction(() => {
    // Limpieza de los duplicados que dejó el defecto. Conserva la fila de
    // menor id de cada combinación.
    db.prepare(`DELETE FROM destination_cert_requirements WHERE id NOT IN (
      SELECT MIN(id) FROM destination_cert_requirements
       GROUP BY destination_country, COALESCE(species, '*'), scheme_code)`).run();

    // Y normaliza las que quedaron con NULL.
    db.prepare(`UPDATE destination_cert_requirements SET species = ?
                 WHERE species IS NULL`).run(TODAS);
  })();

  db.transaction(() => {
    for (const d of HALAL_DEST) {
      insReq.run(d, TODAS, "HALAL", 1, 0,
        "Regla estructural: destino de mayoría musulmana",
        "Confirmar la certificadora aceptada en cert_body_acceptance antes de cotizar.");
      insReq.run(d, TODAS, "CERT_SANITARIO", 1, 0, "Regla estructural", null);
    }

    insReq.run("CN", TODAS, "GACC", 1, 0,
      "Regla estructural: China exige registro de planta",
      "El registro se verifica antes de cotizar, no antes de embarcar.");
    insReq.run("CN", TODAS, "CERT_SANITARIO", 1, 0, "Regla estructural", null);

    insReq.run("IL", TODAS, "KOSHER", 1, 0,
      "Regla estructural: destino kosher",
      "El Rabinato del destino debe aprobar la planta y la supervisión.");
    insReq.run("IL", TODAS, "CERT_SANITARIO", 1, 0, "Regla estructural", null);
  })();

  // ─── Certificadoras ────────────────────────────────────────────────────
  // Solo las que existen y son conocidas en los orígenes sudamericanos. La
  // aceptación por destino NO se siembra: cambia a menudo y se carga desde
  // las cartas de aceptación reales. Una aceptación inventada haría pasar un
  // embarque que el destino rechazaría en puerto.
  const insBody = db.prepare(`INSERT OR IGNORE INTO cert_bodies
    (scheme_code, body_code, name, country, notes) VALUES (?,?,?,?,?)`);

  db.transaction(() => [
    ["HALAL", "FAMBRAS", "FAMBRAS Halal", "BR", null],
    ["HALAL", "CDIAL",   "CDIAL Halal", "BR", null],
    ["HALAL", "CIRA",    "Centro Islámico de la República Argentina", "AR", null],
    ["HALAL", "CIU",     "Centro Islámico del Uruguay", "UY", null],
    ["KOSHER", "OU",     "Orthodox Union", "US", null],
    ["KOSHER", "OK",     "OK Kosher Certification", "US", null],
    ["KOSHER", "STAR_K", "Star-K Kosher Certification", "US", null],
  ].forEach(r => insBody.run(...r)))();

  // ─── Productos cárnicos ────────────────────────────────────────────────
  const insP = db.prepare(`INSERT OR IGNORE INTO meat_products
    (code, species, name_es, name_en, presentation, bone, thermal,
     hs_frozen, hs_chilled, shelf_life_frozen_days, shelf_life_chilled_days,
     typical_pack, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  // Vidas útiles de referencia, no de contrato: el congelado a -18 °C sostiene
  // del orden de dos años y el refrigerado al vacío unas pocas semanas, pero
  // el número que vale es el que certifica la planta para cada producto.
  const VU_CONG = 730;
  const VU_REFR_VACIO = 90;
  const VU_REFR_CORTO = 21;

  db.transaction(() => {
    // ── BOVINO: cortes, congelado y refrigerado ──────────────────────────
    const BOV = [
      ["CARCASA",       "Canal bovina",             "Bovine carcass",      "CARCASA",       "CON_HUESO", "0202.10", "0201.10"],
      ["MEDIA_CARCASA", "Media canal bovina",       "Bovine half-carcass", "MEDIA_CARCASA", "CON_HUESO", "0202.10", "0201.10"],
      ["LOMO_FINO",     "Lomo fino",                "Tenderloin",          "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["LOMO_ANCHO",    "Lomo ancho",               "Ribeye",              "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["BIFE_ANGOSTO",  "Bife angosto",             "Striploin",           "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["PUNTA_ANCA",    "Punta de anca",            "Rump cap / picanha",  "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["CENTRO_PIERNA", "Centro de pierna",         "Knuckle",             "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["BOLA_PIERNA",   "Bola de pierna",           "Inside round",        "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["MUCHACHO",      "Muchacho redondo",         "Eye round",           "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["CADERA",        "Cadera",                   "Outside round",       "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["CHATAS",        "Chatas",                   "Shoulder clod",       "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["BRAZO",         "Brazo",                    "Chuck",               "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["PECHO",         "Pecho",                    "Brisket",             "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["FALDA",         "Falda",                    "Flank",               "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["COSTILLA",      "Costilla",                 "Short ribs",          "CORTE", "CON_HUESO", "0202.20", "0201.20"],
      ["MORRILLO",      "Morrillo",                 "Chuck tender",        "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["RECORTES",      "Recortes",                 "Trimmings",           "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      // Menudencias: renglón fuerte en MENA, no un residuo.
      ["HIGADO",        "Hígado",                   "Liver",               "MENUDENCIA", "NA", "0206.22", "0206.10"],
      ["LENGUA",        "Lengua",                   "Tongue",              "MENUDENCIA", "NA", "0206.21", "0206.10"],
      ["CORAZON",       "Corazón",                  "Heart",               "MENUDENCIA", "NA", "0206.29", "0206.10"],
      ["RUMEN",         "Rumen / mondongo",         "Tripe",               "MENUDENCIA", "NA", "0206.29", "0206.10"],
      ["RINON",         "Riñón",                    "Kidney",              "MENUDENCIA", "NA", "0206.29", "0206.10"],
    ];
    for (const [c, es, en, pres, bone, hsF, hsC] of BOV) {
      insP.run(`BOV_${c}`, "BOVINO", es, en, pres, bone, "AMBAS", hsF, hsC,
               VU_CONG, VU_REFR_VACIO, "Caja de cartón, bolsa al vacío", null);
    }

    // ── OVINO / CORDERO: carcasa y cortes ────────────────────────────────
    const OVI = [
      ["CARCASA",       "Canal de cordero",       "Lamb carcass",      "CARCASA",       "CON_HUESO", "0204.30", "0204.10"],
      ["MEDIA_CARCASA", "Media canal de cordero", "Lamb half-carcass", "MEDIA_CARCASA", "CON_HUESO", "0204.30", "0204.10"],
      ["CARCASA_OVEJA", "Canal de oveja",         "Sheep carcass",     "CARCASA",       "CON_HUESO", "0204.41", "0204.21"],
      ["PIERNA",        "Pierna",                 "Leg",               "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["PIERNA_SH",     "Pierna sin hueso",       "Boneless leg",      "CORTE", "SIN_HUESO", "0204.43", "0204.23"],
      ["BRAZUELO",      "Brazuelo / espaldilla",  "Shoulder",          "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["COSTILLAR",     "Costillar",              "Rack",              "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["FRENCH_RACK",   "Costillar francés",      "French rack",       "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["LOMO",          "Lomo",                   "Loin",              "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["CHULETA",       "Chuleta",                "Chop",              "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["CUELLO",        "Cuello",                 "Neck",              "CORTE", "CON_HUESO", "0204.42", "0204.22"],
      ["FALDA",         "Falda",                  "Flap",              "CORTE", "SIN_HUESO", "0204.43", "0204.23"],
      ["RECORTES",      "Recortes",               "Trimmings",         "CORTE", "SIN_HUESO", "0204.43", "0204.23"],
      ["MENUDENCIAS",   "Menudencias de ovino",   "Sheep offal",       "MENUDENCIA", "NA", "0206.90", "0206.80"],
    ];
    for (const [c, es, en, pres, bone, hsF, hsC] of OVI) {
      insP.run(`OVI_${c}`, "OVINO", es, en, pres, bone, "AMBAS", hsF, hsC,
               VU_CONG, VU_REFR_VACIO, "Caja de cartón, bolsa al vacío", null);
    }

    // ── PORCINO: entero y cortes ─────────────────────────────────────────
    const POR = [
      ["CANAL",       "Canal porcina",        "Swine carcass",      "CARCASA",       "CON_HUESO", "0203.21", "0203.11"],
      ["MEDIA_CANAL", "Media canal porcina",  "Swine half-carcass", "MEDIA_CARCASA", "CON_HUESO", "0203.21", "0203.11"],
      ["PIERNA",      "Pierna / jamón",       "Ham",                "CORTE", "CON_HUESO", "0203.22", "0203.12"],
      ["PIERNA_SH",   "Pierna sin hueso",     "Boneless ham",       "CORTE", "SIN_HUESO", "0203.29", "0203.19"],
      ["BRAZUELO",    "Brazuelo / paleta",    "Shoulder / picnic",  "CORTE", "CON_HUESO", "0203.22", "0203.12"],
      ["LOMO",        "Lomo",                 "Loin",               "CORTE", "SIN_HUESO", "0203.29", "0203.19"],
      ["COSTILLA",    "Costilla",             "Ribs",               "CORTE", "CON_HUESO", "0203.29", "0203.19"],
      ["PANCETA",     "Tocino / panceta",     "Belly",              "CORTE", "SIN_HUESO", "0203.29", "0203.19"],
      ["PAPADA",      "Papada",               "Jowl",               "CORTE", "SIN_HUESO", "0203.29", "0203.19"],
      ["PATAS",       "Patas",                "Feet",               "MENUDENCIA", "CON_HUESO", "0206.49", "0206.30"],
      ["RECORTES",    "Recortes",             "Trimmings",          "CORTE", "SIN_HUESO", "0203.29", "0203.19"],
      ["MENUDENCIAS", "Menudencias de cerdo", "Swine offal",        "MENUDENCIA", "NA", "0206.49", "0206.30"],
    ];
    for (const [c, es, en, pres, bone, hsF, hsC] of POR) {
      insP.run(`POR_${c}`, "PORCINO", es, en, pres, bone, "AMBAS", hsF, hsC,
               VU_CONG, VU_REFR_CORTO, "Caja de cartón", null);
    }

    // ── POLLO: entero y todas las partes ─────────────────────────────────
    //
    // Se venden todas las partes. El entero viene en dos líneas, blanco y
    // amarillo, porque el color de la piel depende de la alimentación —el
    // amarillo de dietas con maíz y xantofilas— y define mercados distintos:
    // algunos destinos aceptan solo uno de los dos.
    const POL = [
      ["ENTERO_BLANCO",   "Pollo blanco entero",           "Whole white-skinned chicken", "ENTERO", "CON_HUESO", "0207.12", "0207.11"],
      ["ENTERO_AMARILLO", "Pollo amarillo entero",         "Whole yellow-skinned chicken", "ENTERO", "CON_HUESO", "0207.12", "0207.11"],
      ["ENTERO",          "Pollo entero",                  "Whole chicken",             "ENTERO", "CON_HUESO", "0207.12", "0207.11"],
      ["ENTERO_SM",       "Pollo entero sin menudencias",  "Whole chicken, no offal",   "ENTERO", "CON_HUESO", "0207.12", "0207.11"],
      ["PECHUGA_CH",      "Pechuga con hueso",             "Bone-in breast",            "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["PECHUGA_SH",      "Pechuga sin hueso",             "Boneless breast",           "CORTE", "SIN_HUESO", "0207.14", "0207.13"],
      ["PIERNA_PERNIL",   "Pierna pernil",                 "Leg quarter",               "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["MUSLO",           "Muslo",                         "Drumstick",                 "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["CONTRAMUSLO",     "Contramuslo",                   "Thigh",                     "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["ALA",             "Ala",                           "Wing",                      "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["MEDIA_ALA",       "Media ala",                     "Wing mid-joint",            "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["PUNTA_ALA",       "Punta de ala",                  "Wing tip",                  "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["ESPINAZO",        "Espinazo",                      "Back",                      "CORTE", "CON_HUESO", "0207.14", "0207.13"],
      ["PATAS",           "Patas de pollo",                "Chicken paws",              "MENUDENCIA", "CON_HUESO", "0207.14", "0207.13"],
      ["HIGADO",          "Hígado de pollo",               "Chicken liver",             "MENUDENCIA", "NA", "0207.14", "0207.13"],
      ["CORAZON",         "Corazón de pollo",              "Chicken heart",             "MENUDENCIA", "NA", "0207.14", "0207.13"],
      ["MOLLEJA",         "Molleja",                       "Gizzard",                   "MENUDENCIA", "NA", "0207.14", "0207.13"],
      ["MDM",             "Carne separada mecánicamente",  "Mechanically deboned meat", "MDM", "SIN_HUESO", "0207.14", "0207.13"],
    ];
    for (const [c, es, en, pres, bone, hsF, hsC] of POL) {
      insP.run(`POL_${c}`, "POLLO", es, en, pres, bone, "CONGELADO", hsF, hsC,
               VU_CONG, VU_REFR_CORTO, "Caja de cartón, bolsa individual",
               c === "PATAS"
                 ? "Renglón de mayor margen hacia China: ese destino exige registro GACC de la planta."
                 : null);
    }
  })();

  // ─── Línea genética y marmoleo ─────────────────────────────────────────
  //
  // El wagyu no es una especie: es una línea genética de bovino, y sus cortes
  // son los mismos. Lo que lo distingue comercialmente es el marmoleo, y ahí
  // está todo su valor: un lomo ancho wagyu grado alto vale un múltiplo del
  // mismo corte comercial. Vender wagyu sin declarar el grado no es vender
  // wagyu: el grado es el precio.
  //
  // Las escalas no son una sola. La japonesa BMS va de 1 a 12; la australiana
  // de AUS-MEAT, de 0 a 9 y más. Un número sin su escala no dice nada, así
  // que se guardan juntos.
  safeAlter("ALTER TABLE meat_products ADD COLUMN breed_line TEXT NOT NULL DEFAULT 'COMERCIAL'");
  safeAlter("ALTER TABLE meat_products ADD COLUMN marbling_scale TEXT");
  safeAlter("ALTER TABLE meat_products ADD COLUMN marbling_min REAL");

  // Orígenes desde los que se arma la exportación de este producto. La
  // admisibilidad se habilita por pareja origen-destino, no por destino
  // suelto, así que el origen es parte del producto y no un dato de la
  // operación.
  safeAlter("ALTER TABLE meat_products ADD COLUMN origin_countries TEXT");

  const insP2 = db.prepare(`INSERT OR IGNORE INTO meat_products
    (code, species, name_es, name_en, presentation, bone, thermal,
     hs_frozen, hs_chilled, shelf_life_frozen_days, shelf_life_chilled_days,
     typical_pack, notes, breed_line, marbling_scale, marbling_min)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

  db.transaction(() => {
    // ── BUFALINO ─────────────────────────────────────────────────────────
    // En el capítulo 2 del Sistema Armonizado la carne de búfalo va con la de
    // los bovinos, así que comparte subpartida con ella. En vivo no: ahí el
    // búfalo tiene la suya. Se cataloga como especie aparte porque el
    // requisito sanitario del destino y el precio difieren, aunque el arancel
    // de la carne coincida.
    const BUF = [
      ["CARCASA",       "Canal bufalina",          "Buffalo carcass",      "CARCASA",       "CON_HUESO", "0202.10", "0201.10"],
      ["MEDIA_CARCASA", "Media canal bufalina",    "Buffalo half-carcass", "MEDIA_CARCASA", "CON_HUESO", "0202.10", "0201.10"],
      ["LOMO_FINO",     "Lomo fino bufalino",      "Buffalo tenderloin",   "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["LOMO_ANCHO",    "Lomo ancho bufalino",     "Buffalo ribeye",       "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["BIFE_ANGOSTO",  "Bife angosto bufalino",   "Buffalo striploin",    "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["PUNTA_ANCA",    "Punta de anca bufalina",  "Buffalo rump cap",     "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["CENTRO_PIERNA", "Centro de pierna",        "Buffalo knuckle",      "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["BOLA_PIERNA",   "Bola de pierna",          "Buffalo inside round", "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["MUCHACHO",      "Muchacho redondo",        "Buffalo eye round",    "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["CADERA",        "Cadera",                  "Buffalo outside round","CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["BRAZO",         "Brazo",                   "Buffalo chuck",        "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["PECHO",         "Pecho",                   "Buffalo brisket",      "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["COSTILLA",      "Costilla",                "Buffalo short ribs",   "CORTE", "CON_HUESO", "0202.20", "0201.20"],
      ["RECORTES",      "Recortes",                "Buffalo trimmings",    "CORTE", "SIN_HUESO", "0202.30", "0201.30"],
      ["HIGADO",        "Hígado bufalino",         "Buffalo liver",        "MENUDENCIA", "NA", "0206.22", "0206.10"],
      ["LENGUA",        "Lengua bufalina",         "Buffalo tongue",       "MENUDENCIA", "NA", "0206.21", "0206.10"],
      ["RUMEN",         "Rumen bufalino",          "Buffalo tripe",        "MENUDENCIA", "NA", "0206.29", "0206.10"],
    ];
    for (const [c, es, en, pres, bone, hsF, hsC] of BUF) {
      insP2.run(`BUF_${c}`, "BUFALINO", es, en, pres, bone, "AMBAS", hsF, hsC,
                730, 90, "Caja de cartón, bolsa al vacío", null,
                "COMERCIAL", null, null);
    }

    // ── WAGYU ────────────────────────────────────────────────────────────
    // Solo los cortes que de verdad se comercian como wagyu. Catalogar los
    // veintidós cortes bovinos en versión wagyu sería inventar surtido: el
    // valor del wagyu está en los cortes de marmoleo alto, y un muchacho
    // redondo wagyu no es un renglón de exportación.
    //
    // La escala por omisión es la japonesa BMS, que es la referencia del
    // comercio mundial de wagyu. marbling_min es el grado mínimo que la línea
    // garantiza; el grado real de cada lote se declara al embarcar.
    const WAGYU = [
      ["LOMO_FINO",    "Lomo fino wagyu",      "Wagyu tenderloin",  5],
      ["LOMO_ANCHO",   "Lomo ancho wagyu",     "Wagyu ribeye",      5],
      ["BIFE_ANGOSTO", "Bife angosto wagyu",   "Wagyu striploin",   5],
      ["PUNTA_ANCA",   "Punta de anca wagyu",  "Wagyu rump cap",    4],
      ["PECHO",        "Pecho wagyu",          "Wagyu brisket",     4],
      ["COSTILLA",     "Costilla wagyu",       "Wagyu short ribs",  4],
      ["BRAZO",        "Brazo wagyu",          "Wagyu chuck roll",  4],
      ["RECORTES",     "Recortes wagyu",       "Wagyu trimmings",   3],
    ];
    for (const [c, es, en, bms] of WAGYU) {
      const hueso = c === "COSTILLA" ? "CON_HUESO" : "SIN_HUESO";
      insP2.run(`WAG_${c}`, "BOVINO", es, en, "CORTE", hueso, "AMBAS",
                hueso === "CON_HUESO" ? "0202.20" : "0202.30",
                hueso === "CON_HUESO" ? "0201.20" : "0201.30",
                730, 90, "Caja de cartón, bolsa al vacío individual",
                "El grado de marmoleo es el precio: un lote sin grado declarado no se libera.",
                "WAGYU", "BMS", bms);
    }
  })();

  // ─── Orígenes del pollo ────────────────────────────────────────────────
  //
  // El propietario precisó que el pollo se arma desde Colombia o Brasil. El
  // origen es parte del producto porque la admisibilidad se habilita por
  // pareja origen-destino, no por destino suelto.
  db.transaction(() => {
    const org = db.prepare("UPDATE meat_products SET origin_countries = ? WHERE species = 'POLLO'");
    org.run(JSON.stringify(["CO", "BR"]));

    // Y se revierte una desactivación anterior: se habían desactivado catorce
    // productos de pollo por una lectura equivocada del alcance. Se venden
    // todas las partes. Esto repara la base ya desplegada, donde quedaron
    // inactivos.
    db.prepare("UPDATE meat_products SET active = 1 WHERE species = 'POLLO'").run();
  })();

  // Enlace con la columna vertebral de la operación.
  safeAlter("ALTER TABLE lot_certificates ADD COLUMN operation_code TEXT");

  // El grado real del lote embarcado, que puede superar el mínimo de la línea.
  safeAlter("ALTER TABLE lot_certificates ADD COLUMN marbling_scale TEXT");
  safeAlter("ALTER TABLE lot_certificates ADD COLUMN marbling_grade REAL");
};
