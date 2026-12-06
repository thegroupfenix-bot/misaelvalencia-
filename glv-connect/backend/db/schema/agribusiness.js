"use strict";
// Agronegocios — catálogo de fertilizantes, presentaciones y costeo CIF/FOB.
//
// El catálogo trae los fertilizantes que se comercializan en Colombia con su
// grado, densidad y subpartida. Las especificaciones de calidad y sus
// tolerancias quedan como datos editables, nunca fijos en el código: las
// resoluciones del ICA cambian y el límite de cadmio está en revisión.
//
// Nota sobre unidades: "bulto" es ambiguo en Colombia. En fertilizantes se usa
// como saco de 50 kg, pero el DANE lo define en 62,5 kg para agropecuarios.
// Por eso toda presentación guarda su kg_por_unidad explícito.

module.exports = function agribusinessSchema(db, safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agro_products (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      code             TEXT    NOT NULL UNIQUE,
      commercial_name  TEXT    NOT NULL,
      technical_name   TEXT,
      product_type     TEXT    NOT NULL,
      n_pct            REAL,
      p2o5_pct         REAL,
      k2o_pct          REAL,
      secondary_json   TEXT,
      tariff_code      TEXT,
      density_min      REAL,
      density_max      REAL,
      requires_ica     INTEGER NOT NULL DEFAULT 1,
      ica_registration TEXT,
      ica_valid_until  TEXT,
      origin_country   TEXT,
      typical_use      TEXT,
      active           INTEGER NOT NULL DEFAULT 1,
      created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Presentaciones con su costo de empaque y rendimiento.
    CREATE TABLE IF NOT EXISTS agro_presentations (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      code              TEXT    NOT NULL UNIQUE,
      name              TEXT    NOT NULL,
      kg_per_unit       REAL    NOT NULL,
      units_per_tonne   REAL,
      packaging_cost    REAL,
      cost_currency     TEXT    NOT NULL DEFAULT 'COP',
      yield_t_hour      REAL,
      process_loss_pct  REAL    NOT NULL DEFAULT 0,
      tare_kg           REAL    NOT NULL DEFAULT 0,
      active            INTEGER NOT NULL DEFAULT 1
    );

    -- Especificación de calidad por producto. Las tolerancias son editables.
    CREATE TABLE IF NOT EXISTS agro_specs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id  INTEGER NOT NULL REFERENCES agro_products(id) ON DELETE CASCADE,
      parameter   TEXT    NOT NULL,
      unit        TEXT,
      min_value   REAL,
      max_value   REAL,
      target      REAL,
      method      TEXT,
      note        TEXT,
      UNIQUE(product_id, parameter)
    );

    -- Unidades de medida con su equivalencia en kilos. Evita el lío del bulto.
    CREATE TABLE IF NOT EXISTS agro_units (
      code        TEXT    PRIMARY KEY,
      name        TEXT    NOT NULL,
      kg          REAL    NOT NULL,
      note        TEXT
    );

    -- Índices de precio internacional y nacional.
    CREATE TABLE IF NOT EXISTS agro_price_index (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      index_name  TEXT    NOT NULL,
      product_id  INTEGER REFERENCES agro_products(id),
      incoterm    TEXT,
      port        TEXT,
      value       REAL    NOT NULL,
      currency    TEXT    NOT NULL DEFAULT 'USD',
      unit        TEXT    NOT NULL DEFAULT 'TM',
      quoted_at   TEXT    NOT NULL,
      source      TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(index_name, product_id, quoted_at)
    );

    -- Costeo de una venta. Guarda cada componente como línea para poder
    -- explicar el precio, y congela la tasa de cambio usada.
    CREATE TABLE IF NOT EXISTS agro_costings (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      costing_code   TEXT    NOT NULL UNIQUE,
      product_id     INTEGER REFERENCES agro_products(id),
      presentation_id INTEGER REFERENCES agro_presentations(id),
      incoterm       TEXT    NOT NULL DEFAULT 'CIF',
      quantity_t     REAL    NOT NULL,
      fob_usd_t      REAL,
      freight_usd_t  REAL,
      insurance_pct  REAL,
      cif_usd_t      REAL,
      trm            REAL,
      trm_date       TEXT,
      tariff_pct     REAL    NOT NULL DEFAULT 0,
      vat_pct        REAL    NOT NULL DEFAULT 0,
      margin_pct     REAL,
      total_cost_cop_t REAL,
      sale_price_cop_t REAL,
      status         TEXT    NOT NULL DEFAULT 'BORRADOR',
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agro_costing_lines (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      costing_id  INTEGER NOT NULL REFERENCES agro_costings(id) ON DELETE CASCADE,
      sequence    INTEGER NOT NULL,
      concept     TEXT    NOT NULL,
      category    TEXT    NOT NULL DEFAULT 'OTRO',
      amount_cop_t REAL   NOT NULL,
      is_tax      INTEGER NOT NULL DEFAULT 0,
      note        TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_agrospec_prod ON agro_specs(product_id);
    CREATE INDEX IF NOT EXISTS idx_agroidx_prod  ON agro_price_index(product_id);
    CREATE INDEX IF NOT EXISTS idx_agrocl_cost   ON agro_costing_lines(costing_id);
  `);

  // Unidades colombianas. El bulto se deja explícito por su ambigüedad.
  const insU = db.prepare("INSERT OR IGNORE INTO agro_units (code,name,kg,note) VALUES (?,?,?,?)");
  db.transaction(() => [
    ["TM",      "Tonelada métrica", 1000, "Unidad base del sistema"],
    ["KG",      "Kilogramo", 1, null],
    ["SACO50",  "Saco de 50 kg", 50, "Presentación dominante en fertilizantes"],
    ["BIGBAG",  "Big bag de 1 tonelada", 1000, "También existen de 500 y 1250 kg"],
    ["QUINTAL", "Quintal", 50, "Definición DANE: 100 libras. En otros países son 45,36 kg"],
    ["BULTO",   "Bulto", 50, "Ambiguo: en fertilizantes 50 kg, DANE agropecuario 62,5 kg"],
    ["ARROBA",  "Arroba", 12.5, "Uso en café"],
    ["SHORTTON","Short ton", 907.18, "Contratos de Estados Unidos"],
  ].forEach(r => insU.run(...r)))();

  // Presentaciones. Los costos quedan en cero para que los cargue el usuario
  // con sus valores reales; no invento cifras de mercado.
  const insP = db.prepare(`INSERT OR IGNORE INTO agro_presentations
    (code, name, kg_per_unit, units_per_tonne, process_loss_pct, tare_kg) VALUES (?,?,?,?,?,?)`);
  db.transaction(() => [
    ["GRANEL",  "Granel",             1000, 1,  0.5, 0],
    ["SACO50",  "Saco de 50 kg",        50, 20, 1.0, 0.12],
    ["BIGBAG",  "Big bag de 1 tonelada",1000, 1, 0.5, 2.0],
    ["SACO25",  "Saco de 25 kg",        25, 40, 1.0, 0.08],
  ].forEach(r => insP.run(...r)))();

  // Catálogo de fertilizantes comercializados en Colombia.
  const insPr = db.prepare(`INSERT OR IGNORE INTO agro_products
    (code, commercial_name, technical_name, product_type, n_pct, p2o5_pct, k2o_pct,
     secondary_json, tariff_code, density_min, density_max, typical_use)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["UREA-GR", "Urea granular", "Carbamida granulada", "NITROGENADO", 46, 0, 0,
     null, "3102.10", 740, 780, "Aplicación directa en arroz, maíz, pastos y palma"],
    ["UREA-PR", "Urea perlada", "Carbamida perlada", "NITROGENADO", 46, 0, 0,
     null, "3102.10", 680, 730, "Mezclas físicas y aplicación manual"],
    ["UAN-32", "UAN 32", "Nitrato de amonio y urea en solución", "NITROGENADO", 32, 0, 0,
     null, "3102.80", 1320, 1320, "Fertirriego y aplicación foliar"],
    ["NA-34", "Nitrato de amonio", "Nitrato de amonio", "NITROGENADO", 34, 0, 0,
     null, "3102.30", 960, 1000, "Cultivos de clima frío; control de explosivos"],
    ["SAM-21", "Sulfato de amonio", "Sulfato de amonio", "NITROGENADO", 21, 0, 0,
     '{"S":24}', "3102.21", 900, 1100, "Suelos alcalinos; aporta azufre"],
    ["NCA-155", "Nitrato de calcio", "Nitrato de calcio", "NITROGENADO", 15.5, 0, 0,
     '{"Ca":19}', "3102.60", 1000, 1100, "Hortalizas y frutales; corrige calcio"],
    ["DAP", "DAP 18-46-0", "Fosfato diamónico", "FOSFATADO", 18, 46, 0,
     null, "3105.30", 900, 1000, "Siembra en café, maíz y papa"],
    ["MAP", "MAP 11-52-0", "Fosfato monoamónico", "FOSFATADO", 11, 52, 0,
     null, "3105.40", 900, 1050, "Siembra; mayor solubilidad que el DAP"],
    ["SSP", "Superfosfato simple", "Superfosfato simple", "FOSFATADO", 0, 20, 0,
     '{"Ca":20,"S":12}', "3103.11", 950, 1100, "Aporta fósforo, calcio y azufre"],
    ["TSP", "Superfosfato triple", "Superfosfato triple", "FOSFATADO", 0, 46, 0,
     null, "3103.19", 950, 1050, "Fuente concentrada de fósforo"],
    ["ROCA-P", "Roca fosfórica", "Fosfato tricálcico natural", "FOSFATADO", 0, 30, 0,
     null, "2510.20", 1200, 1500, "Suelos ácidos; liberación lenta"],
    ["KCL", "Cloruro de potasio", "Cloruro de potasio", "POTASICO", 0, 0, 60,
     null, "3104.20", 1000, 1100, "Palma, banano, caña y papa"],
    ["SOP", "Sulfato de potasio", "Sulfato de potasio", "POTASICO", 0, 0, 50,
     '{"S":18}', "3104.30", 1100, 1300, "Cultivos sensibles al cloro"],
    ["KNO3", "Nitrato de potasio", "Nitrato de potasio", "POTASICO", 13, 0, 46,
     null, "3105.20", 1100, 1200, "Fertirriego y foliar en hortalizas"],
    ["NPK-151515", "Triple 15", "Mezcla física NPK 15-15-15", "COMPUESTO", 15, 15, 15,
     null, "3105.20", 950, 1100, "Arroz, maíz y pastos; el más usado en Colombia"],
    ["NPK-161616", "Triple 16", "Mezcla física NPK 16-16-16", "COMPUESTO", 16, 16, 16,
     null, "3105.20", 950, 1100, "Uso general en cultivos semestrales"],
    ["NPK-181818", "Triple 18", "Mezcla física NPK 18-18-18", "COMPUESTO", 18, 18, 18,
     null, "3105.20", 950, 1100, "Uso general de alta concentración"],
    ["NPK-103010", "10-30-10", "Mezcla física NPK 10-30-10", "COMPUESTO", 10, 30, 10,
     null, "3105.20", 950, 1100, "Siembra y establecimiento"],
    ["NPK-102030", "10-20-30", "Mezcla física NPK 10-20-30", "COMPUESTO", 10, 20, 30,
     null, "3105.20", 950, 1100, "Cultivos exigentes en potasio"],
    ["NPK-1212172", "12-12-17-2", "Mezcla física NPK con magnesio", "COMPUESTO", 12, 12, 17,
     '{"Mg":2}', "3105.20", 950, 1100, "Palma y banano"],
    ["SMG", "Sulfato de magnesio", "Sulfato de magnesio heptahidratado", "SECUNDARIO", 0, 0, 0,
     '{"Mg":16,"S":13}', "3104.90", 1000, 1200, "Corrige deficiencia de magnesio"],
    ["KIES", "Kieserita", "Sulfato de magnesio monohidratado", "SECUNDARIO", 0, 0, 0,
     '{"Mg":25,"S":20}', "2530.20", 1200, 1400, "Magnesio de liberación gradual"],
    ["BORO", "Bórax agrícola", "Tetraborato de sodio", "MENOR", 0, 0, 0,
     '{"B":11}', "2840.19", 850, 1000, "Corrige deficiencia de boro"],
    ["ZNSO4", "Sulfato de zinc", "Sulfato de zinc heptahidratado", "MENOR", 0, 0, 0,
     '{"Zn":33,"S":17}', "2833.26", 1100, 1300, "Corrige deficiencia de zinc"],
    ["CAL-DOL", "Cal dolomita", "Carbonato doble de calcio y magnesio", "ENMIENDA", 0, 0, 0,
     '{"CaO":30,"MgO":18}', "2518.10", 1200, 1400, "Corrige acidez y aporta magnesio"],
    ["CAL-AGR", "Cal agrícola", "Carbonato de calcio", "ENMIENDA", 0, 0, 0,
     '{"CaO":52}', "2521.00", 1300, 1500, "Corrige acidez del suelo"],
    ["MO-ORG", "Materia orgánica", "Compost o gallinaza procesada", "ORGANICO", 0, 0, 0,
     null, "3101.00", 500, 700, "Mejora estructura y retención de humedad"],
  ].forEach(r => insPr.run(...r)))();

  // Especificaciones de calidad de la urea, que es el producto principal.
  const pid = (code) => db.prepare("SELECT id FROM agro_products WHERE code = ?").get(code)?.id;
  const insS = db.prepare(`INSERT OR IGNORE INTO agro_specs
    (product_id, parameter, unit, min_value, max_value, target, method, note)
    VALUES (?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    const urea = pid("UREA-GR");
    if (urea) [
      ["Nitrógeno total", "%", 45.7, null, 46, "Kjeldahl", "Tolerancia comercial de 0,3 puntos"],
      ["Humedad", "%", null, 0.5, 0.3, "Karl Fischer", "Sobre 0,5 % hay riesgo de apelmazamiento"],
      ["Biuret", "%", null, 1.0, 0.8, "Espectrofotometría", "Agrícola hasta 1 %; foliar hasta 0,3 %"],
      ["Granulometría 2 a 4 mm", "%", 90, null, 95, "Tamizado", "Retenido en malla"],
      ["Dureza", "kgf", 2.5, null, 3.0, "Crushing strength", "Por gránulo"],
    ].forEach(r => insS.run(urea, ...r));

    const dap = pid("DAP");
    if (dap) [
      ["Nitrógeno total", "%", 17.5, null, 18, "Kjeldahl", null],
      ["Fósforo asimilable", "%", 45, null, 46, "Citrato de amonio", null],
      ["Humedad", "%", null, 2.0, 1.0, "Karl Fischer", null],
      ["Cadmio", "mg/kg P2O5", null, null, null, "Absorción atómica",
       "Verificar el límite vigente con el ICA antes de contratar"],
    ].forEach(r => insS.run(dap, ...r));

    const kcl = pid("KCL");
    if (kcl) [
      ["Potasio soluble", "%", 59, null, 60, "Fotometría de llama", null],
      ["Humedad", "%", null, 0.5, 0.2, "Karl Fischer", null],
    ].forEach(r => insS.run(kcl, ...r));
  })();
};
