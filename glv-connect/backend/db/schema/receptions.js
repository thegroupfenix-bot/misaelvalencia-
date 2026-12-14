"use strict";
// GOS-66 · El acta de recibo: cuánto llegó, quién lo recibió y dónde.
//
// LO QUE EL DUEÑO PIDIÓ, LITERAL
//
// > «Si es en bodega cliente, si es transporte transportadora, para reclamos e
// > informes. Recuerda que hay despachos que son 680 sacos y deben llegar 680,
// > si no llegan este faltante responde la transportadora.»
//
// EL HUECO QUE CIERRA, Y NO ES EL QUE PARECE
//
// La plantilla `ACTA_DESCARGUE` existía, con firma obligatoria y su diseño de
// copias. La evaluación del faltante existía: plazo del artículo 1028,
// tolerancia por medida y responsable sugerido según el lugar. Lo que NO había
// era el punto donde se registra CUÁNTO LLEGÓ.
//
// Así que la novedad se teclea a mano: alguien resta 680 menos lo que contó y
// escribe el resultado en un formulario. Tres consecuencias:
//
//   el número que decide quién paga lo escribe una persona de memoria;
//   nada emite el acta, que es el papel con el que se reclama; y
//   «llegó con menos» no tiene contra qué compararse, porque lo despachado y lo
//   recibido nunca quedan en la misma fila.
//
// Esta tabla es esa fila. De ella sale la novedad —por la vía que ya existe, no
// por una nueva— y de ella sale el acta.
//
// POR QUÉ UNA SOLA ACTA POR DESPACHO
//
// Un despacho se recibe una vez. Si el conteo estaba mal, eso es una
// CORRECCIÓN del acta con motivo, no un acta nueva: dos actas del mismo
// descargue con cifras distintas es exactamente lo que un transportador usaría
// para discutir un reclamo. De ahí el UNIQUE.

module.exports = function receptionsSchema(db, safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ct_receptions (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      reception_code TEXT   NOT NULL UNIQUE,
      dispatch_id   INTEGER NOT NULL REFERENCES ct_dispatches(id),

      -- Cuándo se recibió. Es un INSTANTE: de él y de la fecha de entrega sale
      -- el plazo del artículo 1028 para reclamar.
      received_at   TEXT    NOT NULL,

      -- DÓNDE se revisó, que es lo que decide quién responde. La lista la
      -- valida el servicio con utils/listas.js, no un CHECK: un CHECK obliga a
      -- migrar la base para agregar un lugar.
      --
      --   TRANSPORTE      en tránsito o al descargar del camión -> transportadora
      --   BODEGA_CLIENTE  en la bodega del cliente              -> cliente
      --   PUERTO          en el patio o el muelle
      --   BODEGA_PROPIA   en bodega de GLV
      place         TEXT    NOT NULL,

      -- Lo que llegó, en las dos medidas. Cuál manda lo decide
      -- ct_dispatches.cargo_measure: una carga contada se compara por
      -- unidades y una a granel por peso. Las dos columnas existen porque un
      -- despacho contado también se pesa, y el peso sirve de contraste.
      received_units INTEGER,
      received_kg   REAL,

      -- Quién firmó el recibo en el destino. Sin nombre y documento, el acta no
      -- prueba que alguien recibió: prueba que alguien escribió que recibió.
      receiver_name TEXT,
      receiver_document TEXT,

      observations  TEXT,

      -- El acta emitida (doc_issuances) y la novedad creada
      -- (ct_delivery_issues), si hubo diferencia. Son punteros a lo que YA
      -- existe: esta tabla no reimplementa ninguno de los dos.
      issuance_id   INTEGER,
      issue_id      INTEGER,

      -- La corrección, si la hubo. No se borra el conteo anterior: se guarda
      -- con su motivo, porque dos cifras distintas del mismo descargue es lo
      -- que alguien usaría para discutir el reclamo y hay que poder explicarlo.
      corrected_at  TEXT,
      corrected_by  INTEGER REFERENCES users(id),
      correction_reason TEXT,
      previous_units INTEGER,
      previous_kg   REAL,

      organization_id INTEGER REFERENCES organizations(id),
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),

      -- Un despacho se recibe UNA vez.
      UNIQUE(dispatch_id)
    );

    CREATE INDEX IF NOT EXISTS idx_recep_desp ON ct_receptions(dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_recep_org  ON ct_receptions(organization_id);
    CREATE INDEX IF NOT EXISTS idx_recep_fecha ON ct_receptions(received_at);
  `);
};
