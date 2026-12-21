"use strict";
// Columna vertebral de la operación.
//
// El plan maestro exige unir comercial, compras, inventario, logística,
// aduana, entrega y cierre bajo un identificador común, y no permitir avanzar
// cuando falte una aprobación o una evidencia obligatoria.
//
// Hasta ahora cada módulo era una isla: un despacho no sabía de qué operación
// era, y una liquidación no se podía cruzar con el costeo. Esta tabla es el
// hilo que los une.
//
// La operación tiene ocho etapas obligatorias. Cada una registra responsable,
// fecha límite, documentos requeridos, estado y bitácora.

module.exports = function operationSpineSchema(db, safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS operations_spine (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_code  TEXT    NOT NULL UNIQUE,
      organization_id INTEGER,
      legal_entity    TEXT,
      operation_kind  TEXT    NOT NULL DEFAULT 'IMPORTACION',
      business_line   TEXT,
      client_name     TEXT,
      client_id       INTEGER,
      supplier_name   TEXT,
      product         TEXT,
      product_code    TEXT,
      quantity        REAL,
      uom             TEXT    NOT NULL DEFAULT 'TM',
      origin_country  TEXT,
      destination_country TEXT,
      port_code       TEXT,
      terminal_id     INTEGER REFERENCES port_terminals(id),
      vessel_name     TEXT,
      bl_reference    TEXT,
      incoterm        TEXT,
      currency        TEXT    NOT NULL DEFAULT 'USD',
      stage           TEXT    NOT NULL DEFAULT 'CLIENTE_KYC',
      status          TEXT    NOT NULL DEFAULT 'ABIERTA',
      opened_at       TEXT    NOT NULL DEFAULT (datetime('now')),
      closed_at       TEXT,
      owner_id        INTEGER REFERENCES users(id),
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Las ocho etapas con su responsable, plazo y evidencias.
    CREATE TABLE IF NOT EXISTS operation_stages (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id  INTEGER NOT NULL REFERENCES operations_spine(id) ON DELETE CASCADE,
      stage_code    TEXT    NOT NULL,
      sequence      INTEGER NOT NULL,
      name          TEXT    NOT NULL,
      owner_id      INTEGER REFERENCES users(id),
      due_date      TEXT,
      started_at    TEXT,
      completed_at  TEXT,
      status        TEXT    NOT NULL DEFAULT 'PENDIENTE',
      blocked_reason TEXT,
      notes         TEXT,
      UNIQUE(operation_id, stage_code)
    );

    -- Qué evidencia exige cada etapa. Sin ella no avanza.
    CREATE TABLE IF NOT EXISTS operation_evidence (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id  INTEGER NOT NULL REFERENCES operations_spine(id) ON DELETE CASCADE,
      stage_code    TEXT    NOT NULL,
      evidence_kind TEXT    NOT NULL,
      name          TEXT    NOT NULL,
      mandatory     INTEGER NOT NULL DEFAULT 1,
      provided      INTEGER NOT NULL DEFAULT 0,
      source_module TEXT,
      source_entity TEXT,
      source_id     INTEGER,
      issuance_id   INTEGER REFERENCES doc_issuances(id),
      provided_at   TEXT,
      provided_by   INTEGER REFERENCES users(id),
      notes         TEXT
    );

    -- Vínculo con lo que cada módulo produce. Un registro por pieza.
    CREATE TABLE IF NOT EXISTS operation_links (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id  INTEGER NOT NULL REFERENCES operations_spine(id) ON DELETE CASCADE,
      module_code   TEXT    NOT NULL,
      entity        TEXT    NOT NULL,
      entity_id     INTEGER NOT NULL,
      reference     TEXT,
      linked_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      linked_by     INTEGER REFERENCES users(id),
      UNIQUE(operation_id, entity, entity_id)
    );

    -- Bitácora de la operación.
    CREATE TABLE IF NOT EXISTS operation_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id INTEGER NOT NULL REFERENCES operations_spine(id) ON DELETE CASCADE,
      event_kind   TEXT    NOT NULL,
      stage_code   TEXT,
      detail       TEXT,
      user_id      INTEGER REFERENCES users(id),
      occurred_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_opsp_stage   ON operations_spine(stage, status);
    CREATE INDEX IF NOT EXISTS idx_opsp_org     ON operations_spine(organization_id);
    CREATE INDEX IF NOT EXISTS idx_opstg_op     ON operation_stages(operation_id);
    CREATE INDEX IF NOT EXISTS idx_opev_op      ON operation_evidence(operation_id, stage_code);
    CREATE INDEX IF NOT EXISTS idx_oplk_op      ON operation_links(operation_id);
    CREATE INDEX IF NOT EXISTS idx_oplk_entity  ON operation_links(entity, entity_id);
    CREATE INDEX IF NOT EXISTS idx_oplog_op     ON operation_log(operation_id);
  `);

  // Los módulos que no tenían vínculo ahora lo llevan.
  safeAlter("ALTER TABLE ct_dispatches  ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE loading_orders ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE truck_visits   ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE animal_lots    ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  // ─── GOS-521 · EL LOTE SABE EN QUÉ BUQUE VIAJÓ ────────────────────────────
  //
  // Respuesta del dueño a la P77 —cuál de las tres tablas de viaje es «el
  // viaje» para animales en pie—: «buque fletado de pie con espacio en buques
  // especializados, vivos, despiertos, comiendo y tomando agua; son buques
  // especializados».
  //
  // Fletado ⇒ `vessel_voyages`, que es el viaje del mundo del fletamento y
  // cuelga de `charter_fixtures`. No `logistics_voyages`, que es el de línea
  // regular con reserva.
  //
  // QUÉ FALTABA, MEDIDO
  //
  // `animal_lots` tenía `operation_id` y ningún enlace al viaje. Con varios
  // viajes en una misma operación —lo normal en un embarque grande— no se podía
  // saber qué lote fue en qué buque, y por lo tanto tampoco a QUÉ VIAJE
  // atribuir una mortalidad. El dueño lo dijo con otras palabras al contestar:
  // el comprador paga lo que llega vivo.
  safeAlter("ALTER TABLE animal_lots    ADD COLUMN voyage_id INTEGER REFERENCES vessel_voyages(id)");
  safeAlter("ALTER TABLE weight_tickets ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE tariff_settlements ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE fe_documents   ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE client_operations ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");
  safeAlter("ALTER TABLE warehouse_movements ADD COLUMN operation_id INTEGER REFERENCES operations_spine(id)");

  // ─── GOS-525 · LA OPERACIÓN DEL CLIENTE SABE DE QUIÉN ES ────────────────────
  //
  // `client_operations` es la cara que el cliente ve de una operación: de ahí
  // cuelgan sus documentos —BL, lista de empaque, certificados— y sus entregas.
  //
  // Identificaba al cliente por `client_name`, UN TEXTO ESCRITO A MANO. Eso
  // alcanza para imprimir un informe y NO alcanza para abrirle un portal: la
  // pregunta «¿esta operación es de quien está mirando?» no se puede contestar
  // comparando nombres. Dos razones sociales parecidas, una tilde, un cambio de
  // nombre, y el portal le muestra a un cliente la operación de otro —o le
  // esconde la suya—. El dueño fue explícito: «NO verá otros clientes, otras
  // operaciones de otros clientes».
  //
  // El nombre se queda: es lo que va impreso en el informe y lo que el cliente
  // reconoce. Lo que se agrega es CON QUÉ se decide el acceso.
  safeAlter("ALTER TABLE client_operations ADD COLUMN client_id INTEGER REFERENCES clients(id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_clientop_client ON client_operations(client_id)");

  // Las ocho etapas de la cadena, con la evidencia que cada una exige.
  db.exec(`
    CREATE TABLE IF NOT EXISTS operation_stage_catalog (
      stage_code  TEXT    PRIMARY KEY,
      sequence    INTEGER NOT NULL,
      name        TEXT    NOT NULL,
      description TEXT,
      owner_role  TEXT,
      evidence_json TEXT
    );
  `);

  const insS = db.prepare(`INSERT OR IGNORE INTO operation_stage_catalog
    (stage_code, sequence, name, description, owner_role, evidence_json) VALUES (?,?,?,?,?,?)`);
  const E = (...items) => JSON.stringify(
    items.map(([kind, name, mandatory = true]) => ({ kind, name, mandatory })));

  db.transaction(() => [
    ["CLIENTE_KYC", 1, "Cliente, verificación y evaluación comercial",
     "Alta del cliente, debida diligencia y cupo", "COMPLIANCE",
     E(["KYC", "Verificación del cliente aprobada"],
       ["LISTA_RESTRICTIVA", "Consulta en listas restrictivas"],
       ["CUPO", "Cupo de crédito asignado", false])],

    ["COTIZACION", 2, "Cotización, proforma y aprobación",
     "Oferta al cliente y su aprobación", "COMMERCIAL_DIRECTOR",
     E(["COTIZACION", "Cotización emitida"],
       ["APROBACION_PRECIO", "Precio aprobado"])],

    ["CONTRATO", 3, "Contrato, presupuesto y apertura",
     "Contrato firmado y operación abierta", "DIRECTOR",
     E(["CONTRATO", "Contrato firmado"],
       ["PRESUPUESTO", "Presupuesto de la operación"])],

    ["COMPRA", 4, "Compra, reserva de inventario y proveedores",
     "Orden de compra y reserva", "LOGISTICS",
     E(["ORDEN_COMPRA", "Orden de compra emitida"],
       ["RESERVA", "Inventario reservado", false])],

    ["LOGISTICA", 5, "Logística, documentos, transporte, aduana y evidencia",
     "Embarque, descargue, nacionalización y despacho", "LOGISTICS",
     E(["BL", "Conocimiento de embarque"],
       ["DECLARACION_IMPORTACION", "Declaración de importación"],
       ["LEVANTE", "Levante aduanero"],
       ["TIQUETE_BASCULA", "Tiquetes de báscula"],
       ["EVIDENCIA_VISUAL", "Registro fotográfico", false])],

    ["ENTREGA", 6, "Entrega, factura y cuentas por cobrar",
     "Entrega al cliente y facturación", "ACCOUNTING",
     E(["ACTA_ENTREGA", "Acta de entrega firmada"],
       ["FACTURA", "Factura emitida"],
       ["REMESA", "Remesa de transporte", false])],

    ["COSTOS", 7, "Costos, cuentas por pagar y conciliación",
     "Costeo real y conciliación de cuentas", "ACCOUNTING",
     E(["COSTEO", "Costeo de desembarque"],
       ["LIQUIDACION_PORTUARIA", "Liquidación del operador portuario"],
       ["CONCILIACION", "Conciliación de cuentas"])],

    ["CIERRE", 8, "Expediente auditable y cierre",
     "Margen final y expediente completo", "CFO",
     E(["MARGEN", "Margen final calculado"],
       ["EXPEDIENTE", "Expediente completo del cliente"])],
  ].forEach(r => insS.run(...r)))();
};
