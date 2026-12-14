"use strict";
// Seguridad y Salud en el Trabajo.
//
// Se apoya en el núcleo de gestión para lo compartido (documentos, hallazgos,
// capacitación, indicadores) y agrega lo exclusivo de la norma colombiana:
// matriz de peligros, permisos de trabajo, inspecciones, entrega de elementos
// de protección, accidentes, exámenes médicos, plan anual y autoevaluación.
//
// La operación portuaria es riesgo IV o V, así que aplican los 60 estándares
// mínimos completos sin importar el número de trabajadores.
//
// Conservación: 20 años desde que cesa la relación laboral para exámenes,
// entrega de elementos, inducción, capacitación y actas de comité.

module.exports = function occupationalSafetySchema(db, safeAlter) {
  db.exec(`
    -- Firma electrónica reutilizable. Sirve a cualquier formato, también de BASC.
    -- Guarda lo que la Ley 527 y el Decreto 2364 exigen para que sea oponible:
    -- identidad, vínculo con el documento y detección de alteración.
    CREATE TABLE IF NOT EXISTS sig_signatures (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type    TEXT    NOT NULL,
      entity_id      INTEGER NOT NULL,
      signer_role    TEXT    NOT NULL,
      signer_name    TEXT    NOT NULL,
      signer_document TEXT,
      signer_position TEXT,
      user_id        INTEGER REFERENCES users(id),
      method         TEXT    NOT NULL DEFAULT 'TRAZO_TABLET',
      stroke_ref     TEXT,
      document_hash  TEXT,
      template_version TEXT,
      signed_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      latitude       REAL,
      longitude      REAL,
      gps_accuracy   REAL,
      device_info    TEXT,
      ip             TEXT
    );

    -- Matriz de peligros bajo GTC 45.
    CREATE TABLE IF NOT EXISTS sst_hazards (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      -- GOS-56 · La empresa dueña del registro.
      --
      -- Once tablas sst_* no tenían alcance de organización, y eran invisibles
      -- para las dos detectoras de fuga: la estricta exige organization_id en
      -- la consulta y una tabla SIN la columna nunca entra a su lista, así que
      -- el punto ciego era la ausencia de la columna y no la consulta.
      --
      -- Acá pesa más que en otros módulos: un permiso de trabajo en altura, un
      -- examen médico ocupacional y un accidente son de UNA empresa. Si el
      -- grupo opera dos, el responsable de SST de una no tiene por qué ver los
      -- accidentes de la otra, y menos los exámenes médicos de su gente.
      --
      -- Las cuatro tablas hijas -inspection_items, plan_activities,
      -- self_assessment_items y los adjuntos- NO llevan la columna: su alcance
      -- viene del padre por la clave externa, que es como el resto del sistema
      -- lo resuelve.
      --
      -- SIN REFERENCES organizations(id), Y NO ES DESCUIDO
      --
      -- Este archivo de esquema se carga ANTES que db/schema/tenancy.js, que es
      -- el que crea la tabla organizations. Con la clave externa declarada,
      -- SQLite falla al PREPARAR el primer INSERT de la siembra de peligros:
      -- "no such table: main.organizations". Lo comprobé.
      --
      -- Los módulos que SÍ la declaran -dsc_documents, cj_documents- se cargan
      -- después de tenancy y por eso pueden. Mover el orden de carga para poder
      -- poner una clave externa sería tocar la secuencia de arranque de todo el
      -- esquema por una restricción de integridad que acá no agrega nada: el
      -- valor lo escribe el sello de la petición y no un formulario.
      organization_id INTEGER,
      code            TEXT    NOT NULL UNIQUE,
      process_id      INTEGER REFERENCES mg_processes(id),
      activity        TEXT    NOT NULL,
      routine         INTEGER NOT NULL DEFAULT 1,
      hazard_class    TEXT    NOT NULL,
      hazard_desc     TEXT    NOT NULL,
      effects         TEXT,
      existing_source TEXT,
      existing_medium TEXT,
      existing_person TEXT,
      nd              INTEGER,
      ne              INTEGER,
      np              INTEGER,
      nc              INTEGER,
      nr              INTEGER,
      risk_level      TEXT,
      acceptability   TEXT,
      exposed_count   INTEGER,
      proposed_controls TEXT,
      prepared_by     INTEGER REFERENCES users(id),
      reviewed_by     INTEGER REFERENCES users(id),
      approved_by     INTEGER REFERENCES users(id),
      valid_from      TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Permisos de trabajo de alto riesgo. Vencen el mismo día o turno.
    CREATE TABLE IF NOT EXISTS sst_work_permits (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      permit_number   TEXT    NOT NULL UNIQUE,
      permit_type     TEXT    NOT NULL,
      task            TEXT    NOT NULL,
      location        TEXT,
      height_meters   REAL,
      atmosphere_o2   REAL,
      atmosphere_lel  REAL,
      atmosphere_h2s  REAL,
      atmosphere_co   REAL,
      atmosphere_at   TEXT,
      hot_work_guard  TEXT,
      rescue_plan     TEXT,
      weather_note    TEXT,
      checklist_json  TEXT,
      valid_from      TEXT    NOT NULL,
      valid_until     TEXT    NOT NULL,
      issued_by       INTEGER REFERENCES users(id),
      closed_at       TEXT,
      closed_by       INTEGER REFERENCES users(id),
      status          TEXT    NOT NULL DEFAULT 'ABIERTO',
      cancel_reason   TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Inspecciones de seguridad con sus hallazgos.
    CREATE TABLE IF NOT EXISTS sst_inspections (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      inspection_code TEXT   NOT NULL UNIQUE,
      inspection_type TEXT   NOT NULL DEFAULT 'GENERAL',
      process_id     INTEGER REFERENCES mg_processes(id),
      location       TEXT,
      inspector_id   INTEGER REFERENCES users(id),
      performed_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      status         TEXT    NOT NULL DEFAULT 'ABIERTA',
      summary        TEXT,
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sst_inspection_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      inspection_id INTEGER NOT NULL REFERENCES sst_inspections(id) ON DELETE CASCADE,
      item          TEXT    NOT NULL,
      result        TEXT    NOT NULL DEFAULT 'CONFORME',
      severity      TEXT,
      observation   TEXT,
      photo_ref     TEXT,
      responsible_id INTEGER REFERENCES users(id),
      due_date      TEXT,
      closed_at     TEXT,
      finding_id    INTEGER REFERENCES mg_findings(id)
    );

    -- Entrega de elementos de protección personal. Conservar 20 años.
    CREATE TABLE IF NOT EXISTS sst_ppe_deliveries (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      delivery_code TEXT    NOT NULL UNIQUE,
      person_name   TEXT    NOT NULL,
      person_document TEXT  NOT NULL,
      position      TEXT,
      process_id    INTEGER REFERENCES mg_processes(id),
      delivered_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      delivered_by  INTEGER REFERENCES users(id),
      reason        TEXT    NOT NULL DEFAULT 'NUEVO',
      items_json    TEXT    NOT NULL,
      signed        INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Accidentes e incidentes. El reporte a la aseguradora va en 2 días hábiles.
    CREATE TABLE IF NOT EXISTS sst_incidents (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      incident_code   TEXT    NOT NULL UNIQUE,
      incident_type   TEXT    NOT NULL DEFAULT 'INCIDENTE',
      occurred_at     TEXT    NOT NULL,
      reported_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      process_id      INTEGER REFERENCES mg_processes(id),
      location        TEXT,
      person_name     TEXT,
      person_document TEXT,
      position        TEXT,
      description     TEXT    NOT NULL,
      injury_type     TEXT,
      body_part       TEXT,
      witnesses       TEXT,
      lost_days       INTEGER NOT NULL DEFAULT 0,
      charged_days    INTEGER NOT NULL DEFAULT 0,
      furat_sent      INTEGER NOT NULL DEFAULT 0,
      furat_sent_at   TEXT,
      furat_reference TEXT,
      investigated_at TEXT,
      immediate_causes TEXT,
      basic_causes    TEXT,
      method          TEXT,
      actions         TEXT,
      finding_id      INTEGER REFERENCES mg_findings(id),
      status          TEXT    NOT NULL DEFAULT 'REPORTADO',
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Exámenes médicos ocupacionales. El diagnóstico NO se guarda aquí:
    -- es dato sensible bajo la Ley 1581 y queda en custodia del médico.
    CREATE TABLE IF NOT EXISTS sst_medical_exams (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      exam_code       TEXT    NOT NULL UNIQUE,
      person_name     TEXT    NOT NULL,
      person_document TEXT    NOT NULL,
      position        TEXT,
      exam_type       TEXT    NOT NULL,
      performed_at    TEXT    NOT NULL,
      valid_until     TEXT,
      provider        TEXT,
      aptitude        TEXT,
      restrictions    TEXT,
      recommendations TEXT,
      acknowledged    INTEGER NOT NULL DEFAULT 0,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Plan anual de trabajo bajo ciclo de mejora.
    CREATE TABLE IF NOT EXISTS sst_annual_plans (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      year        INTEGER NOT NULL UNIQUE,
      budget      REAL,
      approved_by INTEGER REFERENCES users(id),
      approved_at TEXT,
      status      TEXT    NOT NULL DEFAULT 'BORRADOR'
    );

    CREATE TABLE IF NOT EXISTS sst_plan_activities (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id         INTEGER NOT NULL REFERENCES sst_annual_plans(id) ON DELETE CASCADE,
      phva            TEXT    NOT NULL DEFAULT 'PLANEAR',
      requirement_id  INTEGER REFERENCES mg_requirements(id),
      description     TEXT    NOT NULL,
      responsible_id  INTEGER REFERENCES users(id),
      financial_resource TEXT,
      human_resource  TEXT,
      technical_resource TEXT,
      planned_date    TEXT,
      executed_date   TEXT,
      weight          REAL    NOT NULL DEFAULT 1,
      status          TEXT    NOT NULL DEFAULT 'PROGRAMADA',
      evidence_ref    TEXT,
      note            TEXT
    );

    -- Autoevaluación de estándares mínimos. Si da 85 % o menos, hay plan de mejora.
    CREATE TABLE IF NOT EXISTS sst_self_assessments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER,  -- GOS-56
      year        INTEGER NOT NULL UNIQUE,
      standard_set TEXT   NOT NULL DEFAULT '60',
      total_score REAL,
      rating      TEXT,
      performed_at TEXT,
      performed_by INTEGER REFERENCES users(id),
      sent_to_arl INTEGER NOT NULL DEFAULT 0,
      sent_at     TEXT,
      status      TEXT    NOT NULL DEFAULT 'BORRADOR'
    );

    CREATE TABLE IF NOT EXISTS sst_self_assessment_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      assessment_id INTEGER NOT NULL REFERENCES sst_self_assessments(id) ON DELETE CASCADE,
      standard_code TEXT    NOT NULL,
      standard_name TEXT    NOT NULL,
      cycle         TEXT,
      max_score     REAL    NOT NULL,
      obtained      REAL    NOT NULL DEFAULT 0,
      complies      TEXT    NOT NULL DEFAULT 'NO',
      justification TEXT,
      evidence_ref  TEXT,
      activity_id   INTEGER REFERENCES sst_plan_activities(id),
      UNIQUE(assessment_id, standard_code)
    );

    CREATE INDEX IF NOT EXISTS idx_sig_entity    ON sig_signatures(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_sstperm_stat  ON sst_work_permits(status);
    CREATE INDEX IF NOT EXISTS idx_sstinsp_item  ON sst_inspection_items(inspection_id);
    CREATE INDEX IF NOT EXISTS idx_sstinc_occ    ON sst_incidents(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_sstexam_doc   ON sst_medical_exams(person_document);
    CREATE INDEX IF NOT EXISTS idx_sstact_plan   ON sst_plan_activities(plan_id);
    CREATE INDEX IF NOT EXISTS idx_sstsai_assess ON sst_self_assessment_items(assessment_id);
  `);

  // Peligros típicos de descargue de granel y bodega, bajo GTC 45.
  const insHaz = db.prepare(`INSERT OR IGNORE INTO sst_hazards
    (code, activity, hazard_class, hazard_desc, effects, exposed_count, proposed_controls)
    VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["PEL-001", "Descargue de granel en muelle", "FISICO",
     "Material particulado de urea en suspensión", "Irritación respiratoria y ocular", 12,
     "Respirador con filtro, humectación, rotación de personal"],
    ["PEL-002", "Operación bajo gancho de grúa", "CONDICIONES_SEGURIDAD",
     "Caída de carga suspendida", "Trauma grave o muerte", 8,
     "Señalización de área, prohibición de tránsito bajo carga, vigía"],
    ["PEL-003", "Trimado manual en bodega de buque", "BIOMECANICO",
     "Manipulación de cargas y postura forzada", "Lesión osteomuscular", 10,
     "Pausas activas, herramienta adecuada, rotación"],
    ["PEL-004", "Ingreso a bodega de buque", "CONDICIONES_SEGURIDAD",
     "Espacio confinado con posible deficiencia de oxígeno", "Asfixia", 6,
     "Permiso de trabajo, medición de atmósfera, vigía y plan de rescate"],
    ["PEL-005", "Tránsito de montacargas en bodega", "CONDICIONES_SEGURIDAD",
     "Atropellamiento o colisión", "Trauma grave", 15,
     "Vías demarcadas, alarma de retroceso, chaleco reflectivo"],
    ["PEL-006", "Ensacado con cosedora", "MECANICO",
     "Atrapamiento en partes móviles", "Amputación o herida", 8,
     "Guardas fijas, parada de emergencia, capacitación"],
    ["PEL-007", "Trabajo en altura sobre arrumes", "CONDICIONES_SEGURIDAD",
     "Caída de altura superior a 1,50 metros", "Trauma grave o muerte", 5,
     "Permiso de trabajo en alturas, arnés, línea de vida, persona autorizada"],
    ["PEL-008", "Operación en muelle a la intemperie", "FISICO",
     "Exposición a radiación solar y calor", "Golpe de calor, lesión dérmica", 20,
     "Hidratación, sombra, protector solar, ropa adecuada"],
    ["PEL-009", "Manejo de carnes y pollo en frío", "FISICO",
     "Exposición a baja temperatura", "Hipotermia, lesión articular", 6,
     "Ropa térmica, tiempos de exposición limitados"],
    ["PEL-010", "Conducción de vehículo de carga", "CONDICIONES_SEGURIDAD",
     "Accidente de tránsito", "Trauma grave o muerte", 12,
     "Plan estratégico de seguridad vial, control de fatiga, mantenimiento"],
  ].forEach(r => insHaz.run(...r)))();
  // ─── GOS-38 · La identidad del firmante sale del usuario autenticado ──────
  //
  // EL DEFECTO
  //
  // `signDocument` recibía `signerName` y `signerRole` del CUERPO de la
  // petición, y `user_id` era opcional. Con eso cualquiera firmaba un permiso
  // de trabajo en alturas como «Juan Pérez, DIRECTOR» sin ser Juan Pérez ni
  // director. La tabla cita la Ley 527 y el Decreto 2364 —identidad, vínculo
  // con el documento, detección de alteración— y la identidad era un campo de
  // texto libre.
  //
  // LO QUE EL DUEÑO PIDIÓ
  //
  //   «Son documentos en línea, cada usuario tiene su identificador. Al ser en
  //    línea debemos facilitar que en la celda de firma aparezca dónde
  //    ingresar el identificador o autenticarse ahí mismo, en ese formato en
  //    línea. Pero también que el funcionario generador pueda enviarlo al
  //    coordinador o jefe en turno vía ERP interna; éste abre el mensaje, que
  //    es el formato, y lo firma, el cual vuelve al funcionario firmado y
  //    autenticado. Esto debe aplicarse a todo lo que necesite firma de
  //    soporte o autorización en el ERP.»
  //
  // Las columnas nuevas sirven a eso. Se agregan a la tabla que ya existe y no
  // en una tabla paralela: dos tablas de firmas significarían que una pantalla
  // consulta la que no tiene nada, y ese defecto ya apareció hoy con la tabla
  // de niveles de rol siete veces.

  // Firma ASISTIDA. El dueño no lo nombró así, pero es el caso real: el
  // soldador no tiene el teléfono en la mano y el supervisor opera el
  // dispositivo mientras él firma.
  //
  // Quedan los DOS nombres a propósito. Si solo quedara el del firmante, una
  // firma asistida sería indistinguible de una suplantación; si solo quedara
  // el del operador, el documento no diría de quién es la firma.
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN on_behalf_of_user_id INTEGER REFERENCES users(id)");
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN on_behalf_of_name TEXT");
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN on_behalf_of_document TEXT");

  // Cuándo se volvió a autenticar quien firmó.
  //
  // Es lo que distingue una firma de un clic. Una sesión abierta en un
  // computador de patio la usa cualquiera que pase; pedir la contraseña en el
  // momento de firmar es lo que ata la firma a la persona y no al navegador.
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN reauth_at TEXT");

  // ¿El cargo que dice la firma se comprobó contra lo que esa persona es?
  //
  // Se guarda el resultado y no solo el cargo, porque un documento de hace dos
  // años tiene que poder decir si en su momento se verificó o si se aceptó sin
  // comprobar. Si solo se guardara el cargo, no habría forma de distinguirlo.
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN role_verified INTEGER NOT NULL DEFAULT 0");

  // Una firma NO se borra: se anula con motivo y queda.
  //
  // Borrarla deja un documento con un hueco que nadie puede explicar, y en una
  // investigación la ausencia de una firma y su anulación son cosas
  // distintas.
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN revoked_at TEXT");
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN revoked_reason TEXT");
  safeAlter("ALTER TABLE sig_signatures ADD COLUMN revoked_by INTEGER REFERENCES users(id)");

  // ─── La reautenticación la registra el SERVIDOR ───────────────────────────
  //
  // Un agujero en mi propia primera versión: `firmar` recibía `reauthAt` del
  // CUERPO de la petición. Cualquiera mandaba la hora actual y se saltaba la
  // reautenticación entera.
  //
  // Es exactamente el defecto que este módulo vino a cerrar —confiarle al
  // cliente un dato que debe probar algo— un nivel más arriba: arreglé el
  // nombre del firmante y dejé que el cliente afirmara haber escrito su
  // contraseña.
  //
  // Ahora el servidor anota la reautenticación cuando comprueba la contraseña,
  // y `firmar` la CONSULTA. El cliente no manda ninguna hora.
  //
  // Una fila por usuario: la reautenticación más reciente es la única que
  // importa, y guardar el historial de cada una llenaría la tabla sin que
  // nadie lo mire. Lo que sí queda es la firma, que lleva su `reauth_at`.
  db.exec(`
    CREATE TABLE IF NOT EXISTS sig_reauth (
      user_id    INTEGER PRIMARY KEY REFERENCES users(id),
      at         TEXT    NOT NULL,
      ip         TEXT,
      -- Para qué documento se autenticó. Sin esto, autenticarse para firmar un
      -- recibo de caja serviría para firmar un permiso de alturas en los
      -- siguientes cinco minutos, y eso no es lo que la persona autorizó.
      scope_type TEXT,
      scope_id   INTEGER
    );
  `);

  // ─── Envío a firma por el ERP interno ─────────────────────────────────────
  //
  // «el funcionario generador pueda enviarlo al coordinador o jefe en turno vía
  // ERP interna; éste abre el mensaje, que es el formato, y lo firma, el cual
  // vuelve al funcionario firmado y autenticado»
  //
  // El mensaje NO lleva el documento adentro: lleva a QUÉ documento apunta. Si
  // llevara una copia, el jefe firmaría una copia y el original podría haber
  // cambiado en el camino; y la copia en el mensaje sería un segundo lugar
  // donde vive el mismo dato.
  //
  // Lo que sí se congela es el HASH en el momento del envío: así, si el
  // documento cambia entre el envío y la firma, se puede detectar y avisar en
  // lugar de firmar algo distinto de lo que se mandó.
  db.exec(`
    CREATE TABLE IF NOT EXISTS sig_requests (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type    TEXT    NOT NULL,
      entity_id      INTEGER NOT NULL,
      -- El cargo en que se pide firmar: responsable de SST, jefe de turno.
      requested_role TEXT    NOT NULL,
      requested_by   INTEGER NOT NULL REFERENCES users(id),
      requested_to   INTEGER NOT NULL REFERENCES users(id),
      message        TEXT,
      -- El resumen del documento TAL COMO ESTABA al enviarlo.
      hash_at_request TEXT   NOT NULL,
      state          TEXT    NOT NULL DEFAULT 'PENDIENTE'
                     CHECK(state IN ('PENDIENTE','FIRMADA','RECHAZADA','CANCELADA','VENCIDA')),
      -- Una solicitud de firma sin fecha de respuesta se queda pendiente para
      -- siempre y nadie la reclama. El silencio no firma.
      due_at         TEXT,
      signature_id   INTEGER REFERENCES sig_signatures(id),
      decided_at     TEXT,
      decided_note   TEXT,
      created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sigreq_para   ON sig_requests(requested_to, state);
    CREATE INDEX IF NOT EXISTS idx_sigreq_doc    ON sig_requests(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_sigreq_estado ON sig_requests(state, due_at);
  `);


  // ─── GOS-61 · Excepciones al calendario de festivos ──────────────────────
  //
  // El calendario lo CALCULA `utils/festivos.js` con la regla de la Ley 51 de
  // 1983 y la Pascua, así que no hay que cargar una tabla cada diciembre —y el
  // año que alguien se olvidara, el sistema diría que no hay festivos y
  // calcularía mal todos los plazos, en silencio—.
  //
  // Lo que el cálculo NO puede saber: un decreto puede declarar un festivo que
  // no está en la regla, y un día puede dejar de serlo. Eso se carga acá.
  //
  // `source` es obligatorio y dice de dónde salió la excepción. Una fecha
  // festiva sin fuente es un plazo legal movido por nadie sabe quién.
  db.exec(`
    CREATE TABLE IF NOT EXISTS cal_holiday_exceptions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      holiday_date TEXT   NOT NULL,
      name        TEXT    NOT NULL,
      -- DECRETO agrega un festivo; EXCLUIDO quita uno que el cálculo puso.
      kind        TEXT    NOT NULL DEFAULT 'DECRETO'
                  CHECK(kind IN ('DECRETO','EXCLUIDO')),
      source      TEXT    NOT NULL,
      country     TEXT    NOT NULL DEFAULT 'CO',
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(holiday_date, country)
    );
  `);

  // GOS-56 · En las bases que ya existen, el CREATE TABLE IF NOT EXISTS no
  // agrega la columna nueva.
  safeAlter("ALTER TABLE sst_hazards ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_work_permits ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_inspections ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_ppe_deliveries ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_incidents ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_medical_exams ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_annual_plans ADD COLUMN organization_id INTEGER");
  safeAlter("ALTER TABLE sst_self_assessments ADD COLUMN organization_id INTEGER");

};
