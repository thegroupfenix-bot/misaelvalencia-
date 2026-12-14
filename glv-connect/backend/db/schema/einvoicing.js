"use strict";
// Facturación electrónica por proveedor tecnológico.
//
// Decisión: GLV no se licencia ante la DIAN. Integra un proveedor autorizado
// por API. Pero el ERP sigue siendo la fuente de verdad, por tres razones:
//
//   La obligación de conservar los documentos cinco años es del facturador,
//   no del proveedor. Si el XML firmado solo vive allá, el riesgo es nuestro.
//
//   La resolución de facturación es del contribuyente. Al cambiar de
//   proveedor el consecutivo tiene que cuadrar exacto o quedan huecos.
//
//   El consecutivo lo asigna uno solo. Si lo asignan el ERP y el proveedor
//   a la vez, se duplica o se salta.
//
// En Colombia NO existe anular una factura emitida. Se corrige con nota
// crédito que referencia el CUFE original. Por eso no hay estado ANULADA
// ni operación de anulación en este módulo.

module.exports = function einvoicingSchema(db, safeAlter) {

  db.exec(`
    -- Resolución de facturación otorgada por la DIAN.
    CREATE TABLE IF NOT EXISTS fe_resolutions (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      resolution_no  TEXT    NOT NULL,
      doc_type       TEXT    NOT NULL DEFAULT 'FACTURA_VENTA',
      prefix         TEXT    NOT NULL,
      number_from    INTEGER NOT NULL,
      number_to      INTEGER NOT NULL,
      current_number INTEGER NOT NULL,
      valid_from     TEXT    NOT NULL,
      valid_until    TEXT    NOT NULL,
      technical_key  TEXT,
      active         INTEGER NOT NULL DEFAULT 1,
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(prefix, number_from, number_to),
      CHECK(number_to >= number_from),
      CHECK(current_number >= number_from - 1)
    );

    -- Proveedor tecnológico configurado. Se guarda cuál emitió cada documento
    -- para poder migrar sin perder trazabilidad.
    CREATE TABLE IF NOT EXISTS fe_providers (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT    NOT NULL UNIQUE,
      name        TEXT    NOT NULL,
      protocol    TEXT    NOT NULL DEFAULT 'REST',
      base_url    TEXT,
      environment TEXT    NOT NULL DEFAULT 'PRUEBAS',
      active      INTEGER NOT NULL DEFAULT 0,
      notes       TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS fe_documents (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_type        TEXT    NOT NULL DEFAULT 'FACTURA_VENTA',
      resolution_id   INTEGER REFERENCES fe_resolutions(id),
      prefix          TEXT,
      consecutive     INTEGER,
      full_number     TEXT,
      client_name     TEXT    NOT NULL,
      client_nit      TEXT,
      issue_date      TEXT    NOT NULL,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      exchange_rate   REAL,
      subtotal        REAL    NOT NULL DEFAULT 0,
      taxes           REAL    NOT NULL DEFAULT 0,
      withholdings    REAL    NOT NULL DEFAULT 0,
      total           REAL    NOT NULL DEFAULT 0,
      cufe            TEXT,
      status          TEXT    NOT NULL DEFAULT 'BORRADOR',
      provider_id     INTEGER REFERENCES fe_providers(id),
      provider_doc_id TEXT,
      attempts        INTEGER NOT NULL DEFAULT 0,
      last_error      TEXT,
      references_id   INTEGER REFERENCES fe_documents(id),
      reference_reason TEXT,
      idempotency_key TEXT    UNIQUE,
      payload_hash    TEXT,
      operation_ref   TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(prefix, consecutive)
    );

    CREATE TABLE IF NOT EXISTS fe_document_lines (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES fe_documents(id) ON DELETE CASCADE,
      sequence    INTEGER NOT NULL,
      code        TEXT,
      description TEXT    NOT NULL,
      quantity    REAL    NOT NULL,
      uom         TEXT    NOT NULL DEFAULT 'TM',
      unit_price  REAL    NOT NULL,
      discount    REAL    NOT NULL DEFAULT 0,
      tax_code    TEXT,
      tax_rate    REAL    NOT NULL DEFAULT 0,
      tax_amount  REAL    NOT NULL DEFAULT 0,
      line_total  REAL    NOT NULL
    );

    -- Archivos que el facturador debe conservar por su cuenta.
    CREATE TABLE IF NOT EXISTS fe_document_files (
      document_id   INTEGER PRIMARY KEY REFERENCES fe_documents(id) ON DELETE CASCADE,
      xml_signed    TEXT,
      xml_sha256    TEXT,
      pdf_ref       TEXT,
      app_response  TEXT,
      stored_at     TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS fe_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES fe_documents(id) ON DELETE CASCADE,
      event_type  TEXT    NOT NULL,
      code        TEXT,
      message     TEXT,
      raw_payload TEXT,
      occurred_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_fedoc_status  ON fe_documents(status);
    CREATE INDEX IF NOT EXISTS idx_fedoc_cufe    ON fe_documents(cufe);
    CREATE INDEX IF NOT EXISTS idx_fedoc_ref     ON fe_documents(references_id);
    CREATE INDEX IF NOT EXISTS idx_feline_doc    ON fe_document_lines(document_id);
    CREATE INDEX IF NOT EXISTS idx_feev_doc      ON fe_events(document_id);
    CREATE INDEX IF NOT EXISTS idx_feres_active  ON fe_resolutions(active, doc_type);
  `);

  // Proveedores conocidos. Ninguno queda activo: se elige al configurar.
  const insP = db.prepare(`INSERT OR IGNORE INTO fe_providers
    (code, name, protocol, notes) VALUES (?,?,?,?)`);
  db.transaction(() => [
    ["ALEGRA",  "Alegra",            "REST",
     "API REST documentada con autenticación básica. Verificar plan y costos."],
    ["SIIGO",   "Siigo",             "REST",
     "API REST. Requiere plan que habilite integración."],
    ["HKA",     "The Factory HKA",   "SOAP",
     "Protocolo SOAP. Fuerte en volumen corporativo."],
    ["CARVAJAL","Carvajal T&S",      "PROPIETARIO",
     "Servicio corporativo. Credenciales y endpoints los entrega el proveedor."],
  ].forEach(r => insP.run(...r)))();
  // Clave de idempotencia del formulario que creó el documento.
  //
  // Va al FINAL del esquema a propósito. Estaba al principio y la tabla
  // todavía no existía: en una base nueva el ALTER y el índice fallaban en
  // silencio, y en la de desarrollo funcionaba porque la tabla ya estaba de
  // arranques anteriores. Es el mismo error de orden que dejó a la
  // organización propia sin el último módulo registrado.
  //
  // El cliente genera la clave una vez al abrir el formulario y la reenvía en
  // cada intento: dos envíos del mismo formulario traen la misma clave, dos
  // ventas distintas traen claves distintas por idénticas que sean sus cifras.
  //
  // El índice es UNIQUE en la base y no solo una comprobación en el código:
  // un doble clic simultáneo puede pasar la comprobación dos veces antes de
  // que ninguna inserte, y la restricción es lo único que lo detiene.
  safeAlter("ALTER TABLE fe_documents ADD COLUMN idempotency_key TEXT");
  // GOS-262 · Acá había `catch { /* el índice ya existe */ }`, y el comentario
  // era falso: con `IF NOT EXISTS` un índice que ya está no lanza nada. Lo que
  // sí lanza es un UNIQUE sobre datos que ya tienen repetidos — y entonces la
  // restricción que es «lo único que detiene un doble clic simultáneo», tres
  // líneas más arriba en este mismo archivo, NO QUEDA CREADA y se emiten dos
  // facturas. Ese silencio era el más caro del archivo.
  (db.safeIndex || ((sql) => db.exec(sql)))(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_fedoc_idem
     ON fe_documents(idempotency_key) WHERE idempotency_key IS NOT NULL`);

  // Defecto 55 · Con qué algoritmo se calculó la huella.
  //
  // Hace falta porque la huella cambió de forma: la primera versión resumía las
  // líneas calculadas y no era reproducible desde la base, así que un documento
  // intacto daba «alterado». La nueva resume una proyección canónica.
  //
  // Sin esta columna, todos los documentos anteriores pasarían a decir
  // «ALTERADO» el día del cambio, y eso es exactamente lo que no debe hacer un
  // mecanismo de integridad: acusar a documentos que nadie tocó. Con la
  // columna, un documento con huella vieja dice «no verificable» —que es la
  // verdad— en lugar de acusarlo o absolverlo.
  safeAlter("ALTER TABLE fe_documents ADD COLUMN payload_hash_algo TEXT");

  // ─── GOS-93 · LA FECHA DE VENCIMIENTO, QUE SÍ PUEDE SER FUTURA ─────────────
  //
  // > «Generación y transmisión inmediata: el mismo día en que ocurre la venta
  // >  o la prestación. FECHA DE VENCIMIENTO SÍ PUEDE SER FUTURA según lo
  // >  acordado.»                                              (respuesta 17)
  //
  // La tabla tenía UNA sola fecha, `issue_date`, y el dueño acaba de decir que
  // son dos cosas distintas con reglas opuestas: la de emisión no se adelanta
  // ni un día, la de vencimiento se acuerda y vive en el futuro.
  //
  // POR QUÉ LA COLUMNA VA EN EL MISMO CAMBIO QUE EL BLOQUEO
  //
  // Si solo se cerrara la fecha de emisión a HOY, quien acordó «pago el 30»
  // se queda sin ningún lugar donde escribirlo —y el único campo de fecha que
  // vería en pantalla sería el de emisión—. Cerrar la puerta sin abrir la que
  // corresponde es cómo se enseña a la gente a usar mal un campo: el plazo
  // acabaría metido en la fecha de emisión, que es justo el error que esto
  // bloquea. Las dos mitades de la respuesta 17 son una sola.
  //
  // `payment_term_days` de `operation_terms` NO sirve para esto: ese es el
  // plazo pactado del tipo de negocio —«30 días contra descargue»—, un
  // parámetro de la negociación. Esto es la fecha concreta que lleva impresa
  // ESTA factura, y la DIAN la pide en el documento.
  safeAlter("ALTER TABLE fe_documents ADD COLUMN due_date TEXT");

  // ─── GOS-94 · LA CONTINGENCIA POR FALLA TECNOLÓGICA ────────────────────────
  //
  // > «Excepción por contingencia: SOLO CON FALLA TECNOLÓGICA COMPROBADA, 48
  // >  horas calendario después de restablecido el servicio.»  (respuesta 17)
  //
  // Dos palabras de esa frase son el diseño entero.
  //
  // «COMPROBADA» — por eso `evidence` es NOT NULL y el servicio rechaza una
  // declaración sin ella. Una contingencia es la única excusa válida para no
  // haber transmitido el mismo día, así que una contingencia que se declara
  // sola, con un clic y sin papel, no es una excepción: es un botón para
  // borrar el incumplimiento. Lo que hace la diferencia entre las dos cosas es
  // exigir la prueba EN EL MOMENTO de declararla, cuando existe, y no después,
  // cuando hay que justificar.
  //
  // «DESPUÉS DE RESTABLECIDO» — por eso `restored_at` es una columna aparte y
  // admite nulo. Mientras la falla sigue, el plazo NO ha empezado: no se puede
  // exigir transmitir contra un servicio que no responde. El reloj de las 48
  // horas arranca cuando el servicio vuelve, y ese instante es un dato que
  // alguien registra, no una deducción.
  //
  // POR QUÉ NO ES UNA BANDERA EN `fe_documents`
  //
  // Una falla del proveedor no afecta a UNA factura: afecta a todas las de esa
  // ventana. Con una bandera por documento habría que marcarlas una por una
  // —y las que entren mañana, también—, y la pregunta «¿por qué estas treinta
  // facturas salieron tarde?» no tendría una sola respuesta que leer. Es un
  // hecho de la empresa con fechas propias, así que es una fila propia.
  //
  // CON COLUMNA DE EMPRESA, Y NO HEREDADA
  //
  // Una falla en el proveedor de GLV Services SAS no excusa a GLV Global Food
  // Services LLC: son obligaciones ante autoridades distintas. Nace con
  // `organization_id` NOT NULL, así que es alcance de primera clase —no hija
  // de nadie— y queda registrada en ORG_SCOPED para que la detectora exija el
  // filtro en cada consulta que la toque.
  db.exec(`
    CREATE TABLE IF NOT EXISTS fe_contingencies (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      -- Qué falló. No es decorativo: la contingencia del proveedor
      -- tecnológico, la de los servicios de la DIAN y la propia se resuelven
      -- con gente distinta, y el informe de cada una va a otro sitio.
      kind            TEXT    NOT NULL
                      CHECK (kind IN ('PROVEEDOR','DIAN','PROPIA')),
      provider_id     INTEGER REFERENCES fe_providers(id),
      started_at      TEXT    NOT NULL,
      restored_at     TEXT,
      -- «Comprobada». Sin esto no hay contingencia, hay una afirmación.
      evidence        TEXT    NOT NULL,
      evidence_ref    TEXT,
      declared_by     INTEGER REFERENCES users(id),
      restored_by     INTEGER REFERENCES users(id),
      notes           TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_fecont_abierta
      ON fe_contingencies(organization_id, restored_at);
    CREATE INDEX IF NOT EXISTS idx_fecont_ventana
      ON fe_contingencies(organization_id, started_at);
  `);
};
