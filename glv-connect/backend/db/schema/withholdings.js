"use strict";
// GOS-44 · Retenciones practicadas y sus certificados.
//
// EL HUECO: UN MONTO ÚNICO NO PUEDE PRODUCIR UN CERTIFICADO
//
// Hoy `fe_documents.withholdings` y `dsc_documents.withholdings` son UN número.
// Con eso no se puede emitir un certificado de retención, porque el certificado
// necesita decir QUÉ retención, SOBRE QUÉ BASE y A QUÉ TARIFA. «Retuve 150.000»
// no es un certificado: es una resta.
//
// Y HAY UN HUECO PEOR, QUE ES EL QUE CUESTA
//
// Con un monto único el sistema no puede saber si una retención se practicó o
// se olvidó. GLV compra ganado en pie a productores; si GLV es agente retenedor
// y no retiene, GLV responde por esa plata ante la DIAN —no el vendedor—. Una
// compra de veinte millones sin retención registrada no se distingue hoy de una
// compra correcta.
//
// LO QUE SÍ SÉ Y LO QUE NO
//
// La estructura de una retención es la misma en cualquier régimen: concepto,
// base, tarifa, monto, periodo, y a nombre de quién. Eso lo construyo.
//
// Las TARIFAS no. Y no por prudencia genérica: a la fecha de escribir esto el
// régimen colombiano está EN DISPUTA. El comunicado de prensa 070 de la DIAN
// describe la suspensión provisional del Decreto 572 de 2025 y dice que las
// bases y tarifas anteriores siguen aplicando desde el 8 de mayo de 2026 «hasta
// nuevo aviso»; otra fuente afirma que el Consejo de Estado revocó esa
// suspensión el 2 de junio de 2026 con vigencia desde el 1 de julio. Los
// resultados no lo resuelven.
//
// Sembrar una tarifa en ese estado sería escribir en un certificado tributario
// un número que está en litigio. Se siembra como REFERENCIA sin confirmar, con
// la fuente, para que un contador la confirme o la corrija.

module.exports = function withholdingsSchema(db, safeAlter) {

  db.exec(`
    -- Los conceptos de retención y su tarifa. La tarifa va acá y no en el
    -- código porque cambia por decreto, y un número en el código queda viejo sin
    -- que nadie se entere: sigue dando un resultado plausible.
    CREATE TABLE IF NOT EXISTS rt_concepts (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      code            TEXT    NOT NULL,
      name            TEXT    NOT NULL,
      -- RENTA | IVA | ICA | CREE u otro. Un certificado por tipo.
      tax_kind        TEXT    NOT NULL DEFAULT 'RENTA',
      organization_id INTEGER REFERENCES organizations(id),

      rate_pct        REAL,
      -- La base mínima en UVT. Por debajo de ella no se retiene, y es la razón
      -- por la que una compra pequeña sin retención es correcta: sin este dato,
      -- el sistema no puede distinguir «no había que retener» de «se olvidó».
      min_base_uvt    REAL,
      min_base_amount REAL,

      -- De dónde viene la tarifa y si está confirmada. La distinción es la misma
      -- que en las reglas de Brasil: una referencia que yo busqué no puede
      -- parecer una norma que alguien verificó.
      source          TEXT,
      confirmed       INTEGER NOT NULL DEFAULT 0,
      note            TEXT,

      valid_from      TEXT,
      valid_until     TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Cada retención practicada, con su base y su tarifa. ESTO es lo que
    -- produce un certificado.
    CREATE TABLE IF NOT EXISTS rt_withholdings (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER REFERENCES organizations(id),
      concept_id      INTEGER REFERENCES rt_concepts(id),
      concept_code    TEXT    NOT NULL,
      tax_kind        TEXT    NOT NULL,

      -- A quién se le retuvo. Puede ser un tercero sin registro —el ganadero de
      -- la finca— así que el nombre es texto y el identificador obligatorio: sin
      -- identificación no hay certificado posible.
      subject_name    TEXT    NOT NULL,
      subject_id_type TEXT,
      subject_id      TEXT    NOT NULL,

      -- De qué documento salió. Uno de los dos, no los dos.
      source_kind     TEXT    NOT NULL,   -- FE_DOCUMENTO | SOPORTE_COMPRA | CAJA
      source_id       INTEGER NOT NULL,
      source_number   TEXT,

      doc_date        TEXT    NOT NULL,
      -- El periodo del certificado: un certificado es por año gravable, y los
      -- bimestres importan para IVA e ICA.
      period_year     INTEGER NOT NULL,
      period_month    INTEGER,

      currency        TEXT    NOT NULL DEFAULT 'COP',
      base_amount     REAL    NOT NULL,
      rate_pct        REAL    NOT NULL,
      amount          REAL    NOT NULL,

      -- La UVT con la que se evaluó la base mínima. Se guarda la usada, no se
      -- recalcula después: la UVT de 2026 no es la de 2027, y un certificado
      -- emitido en 2026 se defiende con la de 2026.
      uvt_year        INTEGER,
      uvt_value       REAL,

      annulled_at     TEXT,
      annulled_reason TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- El certificado emitido. Agrupa las retenciones de un sujeto en un periodo.
    CREATE TABLE IF NOT EXISTS rt_certificates (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      cert_number     TEXT    NOT NULL,
      organization_id INTEGER REFERENCES organizations(id),
      tax_kind        TEXT    NOT NULL,
      subject_name    TEXT    NOT NULL,
      subject_id      TEXT    NOT NULL,
      period_year     INTEGER NOT NULL,
      period_month    INTEGER,

      total_base      REAL    NOT NULL DEFAULT 0,
      total_amount    REAL    NOT NULL DEFAULT 0,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      lines_count     INTEGER NOT NULL DEFAULT 0,

      -- La huella de lo que se certificó. Si una retención se anula después de
      -- emitir el certificado, el certificado deja de corresponder y hay que
      -- poder detectarlo: es un documento que el vendedor usa en su declaración.
      payload_hash    TEXT,
      payload_hash_algo TEXT,

      issued_by       INTEGER REFERENCES users(id),
      issued_at       TEXT    NOT NULL DEFAULT (datetime('now')),
      annulled_at     TEXT,
      annulled_reason TEXT,
      annulled_by     INTEGER REFERENCES users(id)
    );

    -- Qué retenciones entraron en qué certificado. Sin esto no se puede volver
    -- a armar el certificado ni saber si una retención ya se certificó.
    CREATE TABLE IF NOT EXISTS rt_certificate_lines (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      certificate_id INTEGER NOT NULL REFERENCES rt_certificates(id) ON DELETE CASCADE,
      withholding_id INTEGER NOT NULL REFERENCES rt_withholdings(id),
      base_amount    REAL    NOT NULL,
      rate_pct       REAL    NOT NULL,
      amount         REAL    NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rt_sequences (
      tax_kind        TEXT    NOT NULL,
      organization_id INTEGER,
      year            INTEGER NOT NULL,
      last_number     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tax_kind, organization_id, year)
    );
  `);

  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rt_concepto
             ON rt_concepts(code, organization_id, tax_kind) WHERE active = 1`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rt_cert_numero
             ON rt_certificates(tax_kind, organization_id, cert_number)`);
    // Una retención por documento y concepto DENTRO DE UNA ORGANIZACIÓN.
    //
    // La primera versión no llevaba `organization_id`, y lo encontró una prueba
    // cuyos números de documento se pisaron entre dos empresas. El efecto era
    // peor que ocultar: IMPEDÍA que la segunda empresa registrara la retención
    // que legalmente debe registrar, porque la primera ya tenía una con el mismo
    // `source_id` — que es un autoincremento por empresa.
    //
    // Se recrea en lugar de usar solo `IF NOT EXISTS`: en una base que ya tenga
    // el índice viejo, `IF NOT EXISTS` lo dejaría tal cual y el defecto seguiría.
    try { db.exec("DROP INDEX IF EXISTS idx_rt_una_por_doc"); } catch { /* no existía */ }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rt_una_por_doc
             ON rt_withholdings(organization_id, source_kind, source_id, concept_code)
             WHERE annulled_at IS NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rt_sujeto
             ON rt_withholdings(subject_id, period_year, tax_kind)`);
    // Una retención ya certificada no entra en otro certificado.
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_rt_una_vez
             ON rt_certificate_lines(withholding_id)`);
  } catch { /* ya existen */ }

  // ─── La referencia de la compra de ganado, SIN CONFIRMAR ──────────────────
  //
  // Se siembra porque es lo que hace la pregunta concreta en lugar de en blanco,
  // y se siembra INACTIVA y sin confirmar: así no se aplica a ningún cálculo
  // hasta que alguien la revise y la active.
  //
  // El régimen está en disputa a la fecha. Eso va en la nota, no en un
  // comentario que nadie lee desde la pantalla.
  db.prepare(`INSERT OR IGNORE INTO rt_concepts
    (code, name, tax_kind, rate_pct, min_base_uvt, source, confirmed, note, active)
    VALUES (?,?,?,?,?,?,?,?,0)`).run(
    "AGRO_SIN_PROCESO",
    "Compra de bienes o productos agrícolas o pecuarios sin procesamiento industrial",
    "RENTA", 1.5, 70,
    "Tablas de retención 2026 de terceros; comunicado de prensa 070 de la DIAN",
    0,
    "SIN CONFIRMAR Y SIN ACTIVAR. Es el concepto que cubre la compra de ganado " +
    "en pie. La tarifa del 1,5 % sobre base mínima de 70 UVT aparece en las " +
    "tablas de 2026, y a opción del agente retenedor no es obligatorio retener " +
    "cuando el pago no supera 70 UVT. PERO EL RÉGIMEN ESTÁ EN DISPUTA: el " +
    "comunicado 070 de la DIAN describe la suspensión provisional del Decreto " +
    "572 de 2025 y dice que las bases y tarifas anteriores siguen aplicando " +
    "desde el 8 de mayo de 2026 hasta nuevo aviso, mientras otra fuente afirma " +
    "que el Consejo de Estado revocó esa suspensión el 2 de junio de 2026 con " +
    "vigencia desde el 1 de julio. Confirmar con contador antes de activar: un " +
    "certificado de retención es un documento que el vendedor usa en su " +
    "declaración de renta.");

  // ─── El módulo y su función ───────────────────────────────────────────────
  const cols = new Set(db.prepare("PRAGMA table_info(modules)").all().map(c => c.name));
  const campos = ["code", "name", "icon", "category", "sort_order", "min_level",
                  "description", "mythic_name", "mythic_meaning"].filter(c => cols.has(c));
  const valores = {
    code: "withholdings", name: "Retenciones", icon: "ti-percentage",
    category: "FINANZAS", sort_order: 178, min_level: 50,
    description: "Retenciones practicadas con su base y su tarifa, y los " +
      "certificados que el vendedor necesita para su declaracion",
    mythic_name: "NEMESIS",
    mythic_meaning: "La que da a cada uno lo que le corresponde, sin mas y sin menos",
  };
  db.prepare(`INSERT OR IGNORE INTO modules (${campos.join(",")})
    VALUES (${campos.map(() => "?").join(",")})`).run(...campos.map(c => valores[c]));

  {
    const insPerm = db.prepare(`INSERT OR IGNORE INTO permissions
      (module_code, resource, action, description) VALUES (?,?,?,?)`);
    for (const [a, d] of [
      ["VER", "Consultar retenciones y certificados"],
      ["CREAR", "Registrar una retencion practicada"],
      ["APROBAR", "Emitir un certificado de retencion"],
      ["ANULAR", "Anular una retencion o un certificado"],
      ["EXPORTAR", "Exportar las retenciones"],
    ]) insPerm.run("withholdings", "*", a, d);

    db.prepare(`INSERT OR IGNORE INTO functions (code,name,description,area)
      VALUES ('CERTIFICA_RETENCIONES','Emitir certificados de retencion',
        'Emitir el certificado que el vendedor usa en su declaracion de renta. Se concede aparte de registrar la retencion: certificar es afirmar ante un tercero y ante la DIAN que la retencion se practico.',
        'CONTABILIDAD')`).run();

    const f = db.prepare(
      "SELECT id FROM functions WHERE code='CERTIFICA_RETENCIONES'").get()?.id;
    if (f) {
      const insFp = db.prepare(
        "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
      for (const a of ["VER", "CREAR", "APROBAR", "EXPORTAR"]) {
        const pid = db.prepare(
          "SELECT id FROM permissions WHERE module_code='withholdings' AND action=?")
          .get(a)?.id;
        if (pid) insFp.run(f, pid);
      }
    }
  }
};
