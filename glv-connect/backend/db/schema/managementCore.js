"use strict";
// Núcleo común del sistema de gestión.
//
// SG-SST, ISO 9001 y BASC piden casi lo mismo: documentos controlados,
// auditorías internas, hallazgos, acciones correctivas, capacitación,
// indicadores y revisión por la dirección.
//
// Por eso hay una sola implementación de cada cosa, con una columna que dice
// a qué normas aplica. Así una auditoría recorre un proceso una vez y califica
// las tres normas, y una capacitación no se carga tres veces.
//
// Lo exclusivo de cada norma vive en su propio módulo:
//   SG-SST  — comités, exámenes médicos, accidentes, plan de emergencias
//   ISO 9001 — satisfacción del cliente, producto no conforme, calibración
//   BASC    — sellos, inspección de unidades, rutas, visitantes, incidentes

module.exports = function managementCoreSchema(db, safeAlter) {
  db.exec(`
    -- Procesos de la organización. Todo lo demás cuelga de aquí.
    CREATE TABLE IF NOT EXISTS mg_processes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT    NOT NULL UNIQUE,
      name        TEXT    NOT NULL,
      kind        TEXT    NOT NULL DEFAULT 'MISIONAL',
      owner_id    INTEGER REFERENCES users(id),
      description TEXT,
      active      INTEGER NOT NULL DEFAULT 1
    );

    -- Requisito de una norma. El par norma+numeral es la clave del cruce:
    -- permite auditar una vez y calificar varias normas.
    CREATE TABLE IF NOT EXISTS mg_requirements (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      norm        TEXT    NOT NULL,
      clause      TEXT    NOT NULL,
      title       TEXT    NOT NULL,
      description TEXT,
      mandatory   INTEGER NOT NULL DEFAULT 1,
      active      INTEGER NOT NULL DEFAULT 1,
      UNIQUE(norm, clause)
    );

    -- Documentos controlados, con versiones. La versión vigente es una sola.
    CREATE TABLE IF NOT EXISTS mg_documents (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      code          TEXT    NOT NULL UNIQUE,
      title         TEXT    NOT NULL,
      doc_type      TEXT    NOT NULL DEFAULT 'PROCEDIMIENTO',
      process_id    INTEGER REFERENCES mg_processes(id),
      norms         TEXT    NOT NULL DEFAULT '',
      retention_years INTEGER,
      active        INTEGER NOT NULL DEFAULT 1,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS mg_document_versions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id   INTEGER NOT NULL REFERENCES mg_documents(id) ON DELETE CASCADE,
      version       TEXT    NOT NULL,
      status        TEXT    NOT NULL DEFAULT 'BORRADOR',
      change_reason TEXT,
      file_ref      TEXT,
      prepared_by   INTEGER REFERENCES users(id),
      reviewed_by   INTEGER REFERENCES users(id),
      approved_by   INTEGER REFERENCES users(id),
      approved_at   TEXT,
      valid_from    TEXT,
      valid_until   TEXT,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(document_id, version)
    );

    -- Riesgos. La base es común; cada norma agrega lo suyo en su extensión.
    CREATE TABLE IF NOT EXISTS mg_risks (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      code            TEXT    NOT NULL UNIQUE,
      process_id      INTEGER REFERENCES mg_processes(id),
      norms           TEXT    NOT NULL DEFAULT '',
      description     TEXT    NOT NULL,
      cause           TEXT,
      consequence     TEXT,
      probability     INTEGER,
      impact          INTEGER,
      inherent_level  TEXT,
      existing_controls TEXT,
      residual_prob   INTEGER,
      residual_impact INTEGER,
      residual_level  TEXT,
      treatment       TEXT,
      owner_id        INTEGER REFERENCES users(id),
      review_date     TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Programa anual de auditorías.
    CREATE TABLE IF NOT EXISTS mg_audit_programs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      year        INTEGER NOT NULL,
      norms       TEXT    NOT NULL DEFAULT '',
      criteria    TEXT,
      approved_by INTEGER REFERENCES users(id),
      approved_at TEXT,
      status      TEXT    NOT NULL DEFAULT 'BORRADOR',
      UNIQUE(year)
    );

    CREATE TABLE IF NOT EXISTS mg_audits (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_code    TEXT    NOT NULL UNIQUE,
      program_id    INTEGER REFERENCES mg_audit_programs(id),
      audit_type    TEXT    NOT NULL DEFAULT 'INTERNA',
      norms         TEXT    NOT NULL DEFAULT '',
      scope         TEXT,
      lead_auditor_id INTEGER REFERENCES users(id),
      team          TEXT,
      independence_note TEXT,
      planned_from  TEXT,
      planned_to    TEXT,
      executed_at   TEXT,
      status        TEXT    NOT NULL DEFAULT 'PLANIFICADA',
      report_ref    TEXT,
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Lista de verificación: una fila por requisito evaluado.
    -- Un mismo recorrido califica requisitos de normas distintas.
    CREATE TABLE IF NOT EXISTS mg_audit_items (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      audit_id       INTEGER NOT NULL REFERENCES mg_audits(id) ON DELETE CASCADE,
      requirement_id INTEGER REFERENCES mg_requirements(id),
      process_id     INTEGER REFERENCES mg_processes(id),
      question       TEXT,
      evidence_asked TEXT,
      result         TEXT,
      evidence_found TEXT,
      note           TEXT,
      evaluated_at   TEXT,
      evaluated_by   INTEGER REFERENCES users(id)
    );

    -- Hallazgos. Un hallazgo de auditoría externa entra en la misma tabla.
    CREATE TABLE IF NOT EXISTS mg_findings (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      finding_code   TEXT    NOT NULL UNIQUE,
      source         TEXT    NOT NULL DEFAULT 'AUDITORIA_INTERNA',
      audit_id       INTEGER REFERENCES mg_audits(id),
      process_id     INTEGER REFERENCES mg_processes(id),
      requirement_id INTEGER REFERENCES mg_requirements(id),
      norms          TEXT    NOT NULL DEFAULT '',
      finding_type   TEXT    NOT NULL DEFAULT 'NC_MENOR',
      description    TEXT    NOT NULL,
      objective_evidence TEXT,
      responsible_id INTEGER REFERENCES users(id),
      due_date       TEXT,
      root_cause     TEXT,
      analysis_method TEXT,
      immediate_action TEXT,
      corrective_action TEXT,
      effectiveness_check TEXT,
      verified_by    INTEGER REFERENCES users(id),
      verified_at    TEXT,
      status         TEXT    NOT NULL DEFAULT 'ABIERTO',
      closed_at      TEXT,
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Capacitación: un evento sirve a varias normas a la vez.
    CREATE TABLE IF NOT EXISTS mg_trainings (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      training_code TEXT    NOT NULL UNIQUE,
      topic         TEXT    NOT NULL,
      norms         TEXT    NOT NULL DEFAULT '',
      mandatory     INTEGER NOT NULL DEFAULT 0,
      periodicity   TEXT,
      instructor    TEXT,
      held_at       TEXT,
      duration_hours REAL,
      location      TEXT,
      status        TEXT    NOT NULL DEFAULT 'PLANIFICADA',
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS mg_training_attendance (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      training_id INTEGER NOT NULL REFERENCES mg_trainings(id) ON DELETE CASCADE,
      person_name TEXT    NOT NULL,
      document_id TEXT,
      position    TEXT,
      user_id     INTEGER REFERENCES users(id),
      attended    INTEGER NOT NULL DEFAULT 1,
      score       REAL,
      passed      INTEGER,
      signed      INTEGER NOT NULL DEFAULT 0,
      signature_ref TEXT,
      UNIQUE(training_id, document_id)
    );

    -- Indicadores. Se guarda numerador y denominador, no solo el resultado:
    -- la auditoría pide poder rehacer el cálculo.
    CREATE TABLE IF NOT EXISTS mg_indicators (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT    NOT NULL UNIQUE,
      name        TEXT    NOT NULL,
      norms       TEXT    NOT NULL DEFAULT '',
      process_id  INTEGER REFERENCES mg_processes(id),
      formula     TEXT,
      unit        TEXT,
      periodicity TEXT    NOT NULL DEFAULT 'MENSUAL',
      target      REAL,
      direction   TEXT    NOT NULL DEFAULT 'MENOR_MEJOR',
      active      INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS mg_indicator_values (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      indicator_id INTEGER NOT NULL REFERENCES mg_indicators(id) ON DELETE CASCADE,
      period       TEXT    NOT NULL,
      numerator    REAL,
      denominator  REAL,
      result       REAL,
      note         TEXT,
      recorded_by  INTEGER REFERENCES users(id),
      recorded_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(indicator_id, period)
    );

    -- Revisión por la dirección: obligatoria en las tres normas.
    CREATE TABLE IF NOT EXISTS mg_management_reviews (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      review_code TEXT    NOT NULL UNIQUE,
      year        INTEGER NOT NULL,
      norms       TEXT    NOT NULL DEFAULT '',
      held_at     TEXT,
      attendees   TEXT,
      inputs      TEXT,
      decisions   TEXT,
      resources   TEXT,
      status      TEXT    NOT NULL DEFAULT 'BORRADOR',
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_mgdv_doc     ON mg_document_versions(document_id);
    CREATE INDEX IF NOT EXISTS idx_mgai_audit   ON mg_audit_items(audit_id);
    CREATE INDEX IF NOT EXISTS idx_mgf_status   ON mg_findings(status);
    CREATE INDEX IF NOT EXISTS idx_mgf_audit    ON mg_findings(audit_id);
    CREATE INDEX IF NOT EXISTS idx_mgta_train   ON mg_training_attendance(training_id);
    CREATE INDEX IF NOT EXISTS idx_mgiv_ind     ON mg_indicator_values(indicator_id);
    CREATE INDEX IF NOT EXISTS idx_mgreq_norm   ON mg_requirements(norm);
  `);

  // Procesos típicos de una importadora con operación portuaria.
  const insProc = db.prepare(
    "INSERT OR IGNORE INTO mg_processes (code, name, kind, description) VALUES (?,?,?,?)");
  db.transaction(() => [
    ["DIR",  "Direccionamiento estratégico", "ESTRATEGICO", "Planeación, revisión y mejora"],
    ["COM",  "Comercial",                    "MISIONAL",    "Cotización, contratos y clientes"],
    ["IMP",  "Importación y aduanas",        "MISIONAL",    "Nacionalización y comercio exterior"],
    ["OPP",  "Operación portuaria",          "MISIONAL",    "Descargue, almacenamiento y despacho"],
    ["EMP",  "Empaque",                      "MISIONAL",    "Ensacado y armado de big bag"],
    ["TRA",  "Transporte y distribución",    "MISIONAL",    "Despacho terrestre al cliente"],
    ["CAL",  "Calidad",                      "APOYO",       "Muestreo, análisis y conformidad"],
    ["SST",  "Seguridad y salud en el trabajo", "APOYO",    "Prevención de accidentes y enfermedad"],
    ["SEG",  "Seguridad de la cadena",       "APOYO",       "Control y seguridad BASC"],
    ["FIN",  "Financiero y contable",        "APOYO",       "Contabilidad, tesorería y tributos"],
    ["TAL",  "Talento humano",               "APOYO",       "Selección, contratación y formación"],
    ["TIC",  "Tecnología",                   "APOYO",       "Sistemas e información"],
  ].forEach(r => insProc.run(...r)))();

  // Requisitos. Se siembran los que mueven el cumplimiento día a día;
  // el resto se carga desde la interfaz.
  const insReq = db.prepare(
    "INSERT OR IGNORE INTO mg_requirements (norm, clause, title, description) VALUES (?,?,?,?)");
  db.transaction(() => [
    // Decreto 1072 de 2015 y Resolución 0312 de 2019
    ["SGSST", "2.2.4.6.6",  "Política de seguridad y salud", "Firmada por el representante legal y comunicada."],
    ["SGSST", "2.2.4.6.8",  "Obligaciones del empleador", "Responsabilidades definidas y asignadas."],
    ["SGSST", "2.2.4.6.12", "Documentación del sistema", "Conservada de forma controlada y legible."],
    ["SGSST", "2.2.4.6.13", "Conservación de documentos", "Veinte años desde que cesa la relación laboral."],
    ["SGSST", "2.2.4.6.15", "Identificación de peligros", "Metodología documentada y actualizada anualmente."],
    ["SGSST", "2.2.4.6.17", "Plan de trabajo anual", "Con objetivos, metas, responsables y recursos."],
    ["SGSST", "2.2.4.6.21", "Programa de capacitación", "Anual, con cobertura por cargo."],
    ["SGSST", "2.2.4.6.25", "Prevención y atención de emergencias", "Plan, brigada y simulacros."],
    ["SGSST", "2.2.4.6.29", "Auditoría de cumplimiento", "Anual, con alcance definido."],
    ["SGSST", "2.2.4.6.31", "Revisión por la alta dirección", "Anual, documentada."],
    ["SGSST", "2.2.4.6.32", "Investigación de incidentes", "De todo accidente y enfermedad laboral."],
    ["SGSST", "R0312-16",   "Estándares mínimos", "Sesenta estándares por riesgo IV o V."],
    ["SGSST", "R0312-27",   "Autoevaluación anual", "Con plan de mejoramiento si es inferior al 85 %."],
    ["SGSST", "R0312-30",   "Indicadores mínimos", "Frecuencia, severidad, mortalidad, prevalencia, incidencia y ausentismo."],
    // ISO 9001:2015
    ["ISO9001", "4.4",  "Procesos del sistema", "Identificados, con entradas, salidas y responsables."],
    ["ISO9001", "5.2",  "Política de calidad", "Documentada, comunicada y disponible."],
    ["ISO9001", "6.1",  "Riesgos y oportunidades", "Determinados y con acciones planificadas."],
    ["ISO9001", "7.2",  "Competencia", "Determinada, con evidencia de formación."],
    ["ISO9001", "7.5",  "Información documentada", "Creación, control, versión y disposición."],
    ["ISO9001", "8.4",  "Control de proveedores externos", "Criterios de evaluación y reevaluación."],
    ["ISO9001", "8.7",  "Salidas no conformes", "Identificadas, controladas y documentadas."],
    ["ISO9001", "9.1",  "Seguimiento y medición", "Qué, cómo y cuándo se mide."],
    ["ISO9001", "9.2",  "Auditoría interna", "Programa basado en riesgo, auditores independientes."],
    ["ISO9001", "9.3",  "Revisión por la dirección", "Con entradas y salidas definidas."],
    ["ISO9001", "10.2", "No conformidad y acción correctiva", "Con causa raíz y verificación de eficacia."],
    // BASC V.6-2022
    ["BASC", "6.1",  "Gestión del riesgo", "Identificación y tratamiento por proceso y eslabón."],
    ["BASC", "7.2",  "Seguridad del personal", "Verificación de antecedentes antes de contratar y reverificación."],
    ["BASC", "7.3",  "Capacitación en seguridad", "Programa con cobertura y evaluación."],
    ["BASC", "8.1",  "Asociados de negocio", "Debida diligencia, listas restrictivas y reevaluación anual."],
    ["BASC", "8.2",  "Seguridad de la carga", "Cadena de custodia y trazabilidad."],
    ["BASC", "8.3",  "Inspección de unidades", "Siete puntos documentados, con rechazo registrado."],
    ["BASC", "8.4",  "Control de sellos", "Alta seguridad ISO 17712, con inventario y consecutivos."],
    ["BASC", "8.5",  "Seguridad en el transporte", "Rutas autorizadas, rastreo y control de paradas."],
    ["BASC", "8.6",  "Control de acceso físico", "Identificación, visitantes y áreas restringidas."],
    ["BASC", "8.7",  "Seguridad de la información", "Usuarios, accesos y respaldo."],
    ["BASC", "9.1",  "Gestión de incidentes", "Reporte, investigación y notificación a autoridades."],
    ["BASC", "9.2",  "Auditoría interna", "Anual, previa a la de certificación."],
    ["BASC", "10.1", "Mejora continua", "Acciones correctivas con verificación."],
  ].forEach(r => insReq.run(...r)))();

  // Indicadores obligatorios de SG-SST, con sus fórmulas.
  const insInd = db.prepare(`INSERT OR IGNORE INTO mg_indicators
    (code, name, norms, formula, unit, periodicity, direction) VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["SST_FREC", "Frecuencia de accidentalidad", "SGSST",
     "(accidentes del mes / trabajadores del mes) × 100", "%", "MENSUAL", "MENOR_MEJOR"],
    ["SST_SEV", "Severidad de accidentalidad", "SGSST",
     "((días de incapacidad + días cargados) / trabajadores del mes) × 100", "%", "MENSUAL", "MENOR_MEJOR"],
    ["SST_MORT", "Proporción de accidentes mortales", "SGSST",
     "(accidentes mortales del año / total accidentes del año) × 100", "%", "ANUAL", "MENOR_MEJOR"],
    ["SST_PREV", "Prevalencia de enfermedad laboral", "SGSST",
     "(casos nuevos y antiguos / promedio de trabajadores) × 100000", "por 100 mil", "ANUAL", "MENOR_MEJOR"],
    ["SST_INC", "Incidencia de enfermedad laboral", "SGSST",
     "(casos nuevos / promedio de trabajadores) × 100000", "por 100 mil", "ANUAL", "MENOR_MEJOR"],
    ["SST_AUS", "Ausentismo por causa médica", "SGSST",
     "(días de ausencia / días programados) × 100", "%", "MENSUAL", "MENOR_MEJOR"],
    ["BASC_INSP", "Inspecciones de unidad ejecutadas", "BASC",
     "(inspecciones realizadas / despachos) × 100", "%", "MENSUAL", "MAYOR_MEJOR"],
    ["BASC_SELLOS", "Sellos conformes", "BASC",
     "(sellos conformes / sellos verificados) × 100", "%", "MENSUAL", "MAYOR_MEJOR"],
    ["BASC_ASOC", "Asociados con debida diligencia vigente", "BASC",
     "(asociados vigentes / asociados activos) × 100", "%", "MENSUAL", "MAYOR_MEJOR"],
    ["BASC_INC", "Incidentes de seguridad", "BASC",
     "incidentes del período", "cantidad", "MENSUAL", "MENOR_MEJOR"],
    ["MG_HALL", "Hallazgos cerrados en plazo", "SGSST,ISO9001,BASC",
     "(hallazgos cerrados en plazo / hallazgos vencidos) × 100", "%", "MENSUAL", "MAYOR_MEJOR"],
    ["MG_CAP", "Cobertura de capacitación", "SGSST,ISO9001,BASC",
     "(asistentes / convocados) × 100", "%", "MENSUAL", "MAYOR_MEJOR"],
  ].forEach(r => insInd.run(...r)))();

  // ─── GOS-216 · LA CAPACITACIÓN ES DE UNA EMPRESA ───────────────────────────
  //
  // `mg_trainings` nació sin columna de organización, y al construir su alta el
  // trinquete de consecutivos lo marcó: en este sistema TODA serie de documento
  // es por empresa, y una serie compartida es exactamente lo que ese trinquete
  // existe para no permitir.
  //
  // No es una regla de negocio que yo invente: la asistencia a una capacitación
  // es de la GENTE de una empresa —cada una tiene su nómina— y el código del
  // curso es un documento como los demás. Lo que sigue siendo del dueño es si
  // los INDICADORES del sistema de gestión se miden por empresa o para el grupo,
  // que es la pregunta 23 y es otra cosa: un indicador es un catálogo, una
  // capacitación es un hecho con asistentes.
  //
  // La asistencia NO lleva columna: es hija de su capacitación y se acota por
  // ella, que es la convención de este repositorio para las tablas hijas.
  safeAlter("ALTER TABLE mg_trainings ADD COLUMN organization_id INTEGER " +
            "REFERENCES organizations(id)");

  // ─── GOS-217 · EL RIESGO Y LA REVISIÓN TAMBIÉN SON DE UNA EMPRESA ──────────
  //
  // Mismo motivo que la capacitación: el trinquete de consecutivos exige que
  // toda serie de documento sea por empresa, y sin columna no hay serie por
  // empresa que derivar.
  //
  // Y HAY UN ARGUMENTO MÁS FUERTE QUE LA CONVENCIÓN, que conviene dejar escrito
  // porque es el que decide en caso de duda: **separar ahora es reversible;
  // unir después no.** Si el dueño contesta que las tres empresas comparten un
  // solo sistema de gestión certificado (pregunta 23), volver a verlo todo
  // junto es cambiar un filtro. Si lo hubiera dejado compartido y la respuesta
  // es que cada una tiene el suyo, las filas ya estarían mezcladas y nadie
  // podría decir cuál era de quién.
  safeAlter("ALTER TABLE mg_risks ADD COLUMN organization_id INTEGER " +
            "REFERENCES organizations(id)");
  safeAlter("ALTER TABLE mg_management_reviews ADD COLUMN organization_id " +
            "INTEGER REFERENCES organizations(id)");
  // El programa de auditoría NO la lleva, y es a propósito: su clave es
  // `UNIQUE(year)`, así que el año es único en todo el sistema. Darle empresa
  // exigiría cambiar esa clave a (año, empresa), y eso sí cambia una regla
  // —«un programa por año»— que no me toca decidir. Queda con la pregunta 23.
};
