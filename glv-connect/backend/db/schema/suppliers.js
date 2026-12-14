"use strict";
// GOS-86 · El proveedor como ENTE APARTE.
//
// LO QUE EL DUEÑO DECIDIÓ, LITERAL
//
// > «Un proveedor es un ente aparte. A estos se les debe pagar, cruzar cuentas,
// >  cumplidos, facturas, inspecciones de entregas, tareas cumplidas, informes,
// >  deducciones, anticipos y saldos.»
//
// Eso cierra la pregunta que estaba parando el módulo entero, y cierra también
// un defecto: hasta hoy el KYC de un proveedor se guardaba en `clients` con
// `type = 'buyer'`. El tipo se validaba contra CLIENT/SUPPLIER/BROKER, se
// archivaba en `kyc_submissions`… y se descartaba al insertar.
//
// POR QUÉ TABLA PROPIA Y NO UNA COLUMNA EN `clients`
//
// La razón no es técnica y por eso la decidió él: **un proveedor tiene cuentas
// por PAGAR y un cliente cuentas por COBRAR.** Si comparten tabla comparten
// expediente, cartera e historial, y un cruce de cuentas con un tercero que es
// las dos cosas —pasa: una transportadora que también compra— se vuelve
// imposible de leer.
//
// LO QUE ESTE ARCHIVO NO HACE
//
// No trae el flujo de la factura del proveedor —umbral de 200.000, orden de
// compra obligatoria, caja menor, notificaciones— que es la respuesta 3 y va
// en su propio commit. Acá está el ENTE: quién es, cómo se identifica, de qué
// tipo es y en qué estado de activación está.

module.exports = function suppliersSchema(db, safeAlter) {
  db.exec(`
    -- ─── El buzón público de postulaciones ──────────────────────────────────
    --
    -- Esta tabla vivía dentro de routes/suppliers.js, creada con un db.exec al
    -- requerir el archivo de ruta. Eso es un DDL que solo existe si la ruta se
    -- monta, o sea un esquema que depende del enrutamiento.
    --
    -- Y cobró de inmediato: la llave foránea de suppliers.application_id
    -- apuntaba a una tabla que al cargar el esquema todavía no existía, con
    -- foreign_keys en 1. Medido: toda alta con application_id reventaba con
    -- «no such table: main.supplier_applications», que es un error que no dice
    -- nada de la causa.
    --
    -- La definición se trae IDÉNTICA. Mover no es rediseñar.
    CREATE TABLE IF NOT EXISTS supplier_applications (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      glv_code     TEXT NOT NULL UNIQUE,
      retry_id     TEXT NOT NULL UNIQUE,
      kind         TEXT NOT NULL,
      company      TEXT NOT NULL,
      email        TEXT NOT NULL,
      country      TEXT,
      payload_hash TEXT NOT NULL,
      data         TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      received_at  TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      receipts     INTEGER NOT NULL DEFAULT 1
    );

    -- ─── El proveedor ────────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS suppliers (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,

      -- El código es el USUARIO DEL PORTAL, que es regla permanente del dueño:
      -- «el código asignado al cliente o proveedor debe ser su usuario». La
      -- serie es GLV-CO-PRO-<año>-<n>, que él aprobó en la respuesta 9 «así
      -- diferenciamos del año del cliente y ya tenemos el ISO 9001 coordinando».
      supplier_code   TEXT    NOT NULL UNIQUE,

      -- ─── El tipo decide el ACCESO, y es la respuesta 10 ──────────────────
      --
      -- > «Los proveedores menores no tendrían acceso: son proveedores menores
      -- >  de un solo día o semana. Los recurrentes podemos darles acceso para
      -- >  que accedan a su información: recurrentes, contratistas de servicios
      -- >  continuos de bajo valor.»
      --
      -- RECURRENTE  transportadora, contratista de servicio continuo. Portal,
      --             a SU propia información. Nunca a la torre de control:
      --             «darle acceso a la torre de control no es recomendado».
      -- MENOR       de un día o una semana. Sin acceso.
      --
      -- QUIÉN LO DECIDE SIGUE PREGUNTADO: lo marca quien registra, o sale de
      -- un umbral —monto al año, número de órdenes—. Hoy lo marca quien
      -- registra, que es lo que su respuesta sostiene; el umbral era sugerencia
      -- mía y no la doy por aprobada.
      supplier_kind   TEXT    NOT NULL DEFAULT 'MENOR'
                              CHECK (supplier_kind IN ('RECURRENTE','MENOR')),

      -- ─── El estado de activación ─────────────────────────────────────────
      --
      -- > «Debemos hacer que los proveedores cumplan un proceso de activación
      -- >  completo como lo maneja Shell, Móvil, algo similar pero no tan
      -- >  complejo.»
      --
      -- Y de la respuesta 3: «el proveedor que ya tiene acceso al portal está
      -- revisado, sabemos su actividad, códigos CIIU, todo». O sea que la
      -- revisión va ANTES del acceso, y no es un trámite posterior.
      --
      -- SUSPENDIDO existe aparte de RECHAZADO porque no es lo mismo: uno nunca
      -- entró y el otro entró y hay que cortarle el acceso sin perder su
      -- historia de pagos.
      activation      TEXT    NOT NULL DEFAULT 'POSTULADO'
                              CHECK (activation IN
                                ('POSTULADO','EN_REVISION','ACTIVO','RECHAZADO','SUSPENDIDO')),
      activation_note TEXT,
      activated_at    TEXT,
      activated_by    INTEGER REFERENCES users(id),

      -- ─── Identidad fiscal ────────────────────────────────────────────────
      --
      -- tax_id_norm con índice único parcial, igual que en clients: es el
      -- defecto 51 —«el mismo NIT en dos clientes distintos»— y no hay razón
      -- para volver a pagarlo en la tabla nueva. Dos expedientes del mismo
      -- contribuyente parten la cartera en dos, y acá sería la cuenta por
      -- pagar la que se parte.
      legal_name      TEXT    NOT NULL,
      trade_name      TEXT,
      tax_id          TEXT,
      tax_id_norm     TEXT,
      country         TEXT    NOT NULL DEFAULT 'CO',
      email           TEXT,
      phone           TEXT,
      address         TEXT,

      -- La actividad económica, que el dueño nombró como parte de lo revisado.
      -- Lista separada por comas: un proveedor puede tener varias.
      ciiu_codes      TEXT,

      -- ─── El alcance por empresa, desde el primer día ─────────────────────
      --
      -- No se hereda ni se deduce: la tabla nace con su columna. Es la lección
      -- de las trece tablas que hubo que migrar después —de GOS-70 a GOS-85—
      -- y de las diecisiete consultas de la factura electrónica que esperaron
      -- una respuesta del dueño porque la columna no existía desde el inicio.
      organization_id INTEGER REFERENCES organizations(id),

      -- De dónde salió: el buzón público de postulaciones, si vino por ahí.
      application_id  INTEGER REFERENCES supplier_applications(id),

      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_suppliers_org  ON suppliers(organization_id);
    CREATE INDEX IF NOT EXISTS idx_suppliers_kind ON suppliers(supplier_kind);
    CREATE INDEX IF NOT EXISTS idx_suppliers_act  ON suppliers(activation);

    -- ─── Los documentos del proveedor ───────────────────────────────────────
    --
    -- QUÉ DOCUMENTOS EXIGE LA ACTIVACIÓN SIGUE PREGUNTADO. El dueño nombró la
    -- factura; lo normal es además certificado bancario, RUT o equivalente,
    -- cámara de comercio, póliza y hoja de vida del proveedor. NO los doy por
    -- supuestos: la tabla guarda lo que se suba y el catálogo de exigidos se
    -- configura, no se quema en el código.
    CREATE TABLE IF NOT EXISTS supplier_documents (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id   INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      document_type TEXT    NOT NULL,
      file_name     TEXT    NOT NULL,
      file_size     INTEGER,
      mime_type     TEXT,
      r2_key        TEXT,
      url           TEXT,
      -- La vigencia del documento: una póliza vencida no sirve de soporte, y
      -- es la misma idea que el dueño pidió para la orden de servicio en la
      -- respuesta 11 —«tendrán una celda de vigencia; si está vencida no la
      -- procesarán»—.
      valid_until   TEXT,
      -- No se borra, se anula. Un soporte que desaparece es un problema en una
      -- revisión; se marca con motivo y queda.
      status        TEXT    NOT NULL DEFAULT 'ACTIVE'
                            CHECK (status IN ('ACTIVE','VOID')),
      void_reason   TEXT,
      uploaded_by   INTEGER REFERENCES users(id),
      uploaded_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_supplier_docs ON supplier_documents(supplier_id, status);

    -- ─── La bitácora del expediente del proveedor ───────────────────────────
    --
    -- Aparte de la bitácora de auditoría del sistema: esta es la historia que
    -- se le muestra AL PROVEEDOR en su portal y la que sostiene un cruce de
    -- cuentas. El dueño pidió «informes» y «cruzar cuentas», y las dos cosas
    -- se leen de acá.
    CREATE TABLE IF NOT EXISTS supplier_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      event_kind  TEXT    NOT NULL,
      detail      TEXT,
      -- Si el proveedor lo ve en su portal. Una nota interna de compras no
      -- tiene por qué mostrársele.
      visible_to_supplier INTEGER NOT NULL DEFAULT 0,
      user_id     INTEGER REFERENCES users(id),
      occurred_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_supplier_events ON supplier_events(supplier_id, occurred_at);
  `);

  // ─── El vínculo del usuario con su proveedor ──────────────────────────────
  //
  // `users.linked_client_id` existía para el cliente; esta es su pareja. NO se
  // reusa la del cliente: un proveedor no es un cliente, y meter las dos
  // cosas en una columna es exactamente lo que el dueño decidió NO hacer al
  // contestar que «un proveedor es un ente aparte».
  //
  // Y tener las dos separadas permite el caso real que lo justifica: una
  // transportadora que también nos compra tendría las dos, y con una sola
  // columna habría que elegir cuál pierde.
  safeAlter("ALTER TABLE users ADD COLUMN linked_supplier_id INTEGER REFERENCES suppliers(id)");

  // El NIT único, con índice PARCIAL: hay proveedores legítimos sin NIT
  // —personas naturales no obligadas, proveedores del exterior— y en SQLite
  // varios nulos no violan un índice único, pero se escribe explícito para que
  // se lea la intención.
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_suppliers_tax_norm
               ON suppliers(tax_id_norm)
             WHERE tax_id_norm IS NOT NULL AND tax_id_norm != ''`);
  } catch (e) {
    console.error(`[DB] AVISO: no se pudo crear idx_suppliers_tax_norm: ${e.message}`);
  }

  // La secuencia del código, en tabla, igual que la del cliente. Una tabla de
  // secuencia aguanta dos peticiones a la vez; leer el último código no.
  db.exec(`
    INSERT OR IGNORE INTO glv_code_sequences(entity_code, last_seq)
    VALUES ('GLV-CO-PRO', 0);
  `);
};
