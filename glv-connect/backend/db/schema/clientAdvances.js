"use strict";
// GOS-291 · El anticipo del CLIENTE, que es plata que entra
//
// POR QUÉ NO EXISTÍA Y POR QUÉ SE CONSTRUYE AHORA
//
// `ct_advances` son los anticipos que GLV le paga al TRANSPORTADOR: plata que
// sale. El anticipo del cliente —plata que entra— no estaba en ninguna parte,
// y tampoco nada que dijera cuánto ha pagado un cliente contra una factura.
// Medido antes de escribir esto: ni `fe_documents`, ni `clients`, ni
// `commercial_quotes` tienen una sola columna de anticipo, abono o saldo, y no
// hay ninguna tabla de pagos ni de cobros.
//
// La RESPUESTA C1 del dueño dice exactamente qué hacer, y no se inventa nada:
//
//   «Se factura completo, se abona saldo en factura o anticipo y se deja saldo
//    pendiente. Que se cobra con factura final con celdas donde dejan todo
//    explicado pero LA FACTURA ES TOTAL. Siempre abonamos anticipo y se emite
//    nota adjunta con el saldo pendiente y soportes de anticipos.»
//
// De ahí salen las dos tablas y ninguna más:
//
//   · el anticipo recibido, con su soporte;
//   · qué parte de qué anticipo se aplica a qué factura.
//
// LO QUE NO SE GUARDA, A PROPÓSITO
//
// El SALDO. Ni el del anticipo ni el de la factura. Los dos se derivan sumando
// las aplicaciones, porque una columna de saldo es una segunda verdad que se
// desincroniza: este repositorio ya pagó ese defecto con la lista de documentos
// pendientes de contabilizar, y la decisión de entonces —derivarla— es la misma
// que acá. Si el saldo viviera en una columna, un día diría una cosa y la suma
// de los abonos otra, y nadie sabría cuál creer.
//
// Y la factura NO se toca: su total sigue siendo el total. Eso es literal de la
// respuesta del dueño, y además es lo correcto ante la DIAN —un anticipo no
// reduce la base gravable de la factura, se cruza como un abono—.

module.exports = function clientAdvancesSchema(db, _safeAlter) {
  db.exec(`
    -- Un anticipo recibido de un cliente. La moneda es la del anticipo y no se
    -- convierte: aplicar un anticipo en dólares a una factura en pesos exigiría
    -- una tasa y una fecha, que es la decisión abierta P40.
    CREATE TABLE IF NOT EXISTS client_advances (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      advance_code     TEXT    NOT NULL,
      client_id        INTEGER NOT NULL REFERENCES clients(id),
      received_at      TEXT    NOT NULL,              -- AAAA-MM-DD, día de la operación
      amount_minor     INTEGER NOT NULL,              -- unidades menores enteras
      currency         TEXT    NOT NULL DEFAULT 'COP',
      payment_method   TEXT,
      -- El soporte: la respuesta del dueño pide que la nota lleve «soportes de
      -- anticipos», así que la referencia del comprobante es obligatoria. Un
      -- anticipo sin soporte no se puede cruzar con nada ante un revisor.
      support_ref      TEXT    NOT NULL,
      concept          TEXT,
      status           TEXT    NOT NULL DEFAULT 'DISPONIBLE',
      created_by       INTEGER REFERENCES users(id),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
      organization_id  INTEGER REFERENCES organizations(id),
      UNIQUE(organization_id, advance_code),
      CHECK(amount_minor > 0),
      CHECK(status IN ('DISPONIBLE','APLICADO','DEVUELTO','ANULADO'))
    );

    -- Qué parte de qué anticipo se abona a qué factura. Un anticipo se puede
    -- repartir entre varias facturas y una factura puede recibir varios: por eso
    -- es una tabla y no una columna en ninguna de las dos.
    CREATE TABLE IF NOT EXISTS client_advance_applications (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      advance_id       INTEGER NOT NULL REFERENCES client_advances(id),
      document_id      INTEGER NOT NULL REFERENCES fe_documents(id),
      amount_minor     INTEGER NOT NULL,
      applied_at       TEXT    NOT NULL DEFAULT (datetime('now')),
      applied_by       INTEGER REFERENCES users(id),
      note             TEXT,
      -- Revertir un abono NO lo borra: deja la fila y marca la reversión, igual
      -- que un asiento contabilizado se reversa y no se edita. Borrarla haría
      -- desaparecer de la historia que el abono existió.
      reversed_at      TEXT,
      reversed_by      INTEGER REFERENCES users(id),
      reverse_reason   TEXT,
      CHECK(amount_minor > 0)
    );

    -- GOS-291 · EL CÓDIGO NO SE REPITE NI CON EMPRESA NULA.
    --
    -- La clave UNIQUE de la tabla no cierra el caso de empresa
    -- nula: en SQLite dos NULL no chocan, así que dos anticipos con el mismo
    -- código coexistirían. Se cierra con dos índices parciales, igual que las
    -- cinco claves contables de GOS-273.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cadv_codigo_con_empresa
      ON client_advances(organization_id, advance_code)
      WHERE organization_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cadv_codigo_sin_empresa
      ON client_advances(advance_code)
      WHERE organization_id IS NULL;

    CREATE INDEX IF NOT EXISTS idx_cadv_cliente
      ON client_advances(organization_id, client_id, status);
    CREATE INDEX IF NOT EXISTS idx_cadv_app_anticipo
      ON client_advance_applications(advance_id);
    CREATE INDEX IF NOT EXISTS idx_cadv_app_doc
      ON client_advance_applications(document_id);
  `);
};
