"use strict";
// ─── GOS-123 · LA REMISIÓN: EL DOCUMENTO QUE VIAJA CON LA CARGA ─────────────
//
// Es la mitad que faltaba del punto 6 de `docs/SOPORTES_LEGALES_Y_FACTURACION.md`
// —«remisión y acta de recibo»—: el acta estaba hecha desde GOS-66 y la
// remisión no existía en ninguna tabla ni ruta.
//
// EL HUECO QUE CIERRA, Y ES DE PLATA
//
// El acta de recibo compara lo recibido contra `planned_kg` / `planned_units`:
// lo PLANEADO. Y lo planeado no es lo que salió.
//
// Un despacho se planea con 32.000 kg, se carga y la báscula da 31.400 —el
// camión no cargó más— y llegan 31.400. Contra el PLAN eso es un faltante de
// 600 kg que se le reclama al transportador, y el transportador entregó
// exactamente lo que recibió. Al revés también: se planean 30.000, se cargan
// 32.000 y llegan 31.400; contra el plan SOBRAN 1.400 y lo que hay es un
// faltante de 600 que nadie ve.
//
// Un reclamo se sostiene comparando lo que se le ENTREGÓ al transportador
// contra lo que descargó. Eso es la remisión: el documento que viaja con la
// carga y dice qué se entregó.
//
// POR QUÉ SE DERIVA Y NO SE TECLEA
//
// Todo lo que la remisión dice ya está en el despacho: el peso neto de la
// báscula, las unidades, el producto, el lote, la placa, el conductor, el
// cliente y la ruta. Pedirlo otra vez crearía un TERCER número del mismo hecho
// —después del plan y del pesaje— y el día que los tres no coincidan nadie
// sabría cuál manda.
//
// Así que la remisión toma una FOTO del despacho en el momento de emitirse. La
// foto es a propósito: el despacho sigue cambiando —se entrega, se liquida, se
// cierra— y la remisión tiene que seguir diciendo lo que decía el papel que el
// conductor firmó. Un documento que cambia después de firmado no es un
// documento.
//
// LO QUE NO DECIDO YO, Y QUEDA PREGUNTADO
//
// Si emitir la remisión es OBLIGATORIO antes de despachar es una regla de la
// operación: hay cargas que salen con remisión del cliente y no de GLV. Hoy
// AVISA y no bloquea, y la pregunta está en docs/PREGUNTAS_ABIERTAS.md (E8).
//
// Tampoco decido quién puede firmarla por el transportador. Se registra quién
// recibió —nombre y documento— porque sin eso el papel no prueba nada, pero no
// se exige un cargo: el conductor que firma no es usuario del sistema.
module.exports = function (db, safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ct_remissions (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      remission_code    TEXT NOT NULL UNIQUE,
      dispatch_id       INTEGER NOT NULL REFERENCES ct_dispatches(id),
      organization_id   INTEGER REFERENCES organizations(id),

      -- ─── La foto del despacho al emitir ───────────────────────────────────
      -- Se copia y no se consulta por llave: el despacho sigue cambiando y la
      -- remisión tiene que decir lo que decía el papel firmado.
      client_name       TEXT,
      product           TEXT,
      lot_ref           TEXT,
      cargo_measure     TEXT,
      units             INTEGER,
      cargo_unit_name   TEXT,
      net_kg            REAL,
      origin            TEXT,
      destination       TEXT,
      carrier_name      TEXT,
      vehicle_plate     TEXT,
      trailer_plate     TEXT,
      driver_name       TEXT,
      driver_document   TEXT,
      seal_numbers      TEXT,

      -- De dónde salió la cantidad que viaja: del PESAJE de la báscula o del
      -- PLAN, cuando el despacho todavía no tiene pesaje. Queda escrito porque
      -- cambia cuánto vale el documento en un reclamo.
      quantity_source   TEXT NOT NULL CHECK(quantity_source IN ('PESAJE','CONTEO','PLAN')),

      status            TEXT NOT NULL DEFAULT 'EMITIDA'
                        CHECK(status IN ('EMITIDA','ANULADA')),
      issued_at         TEXT NOT NULL,
      issued_by         INTEGER REFERENCES users(id),

      -- La firma de quien recibe la carga del lado del transportador. No es un
      -- usuario del sistema: es el conductor, y lo que prueba el papel es que
      -- esa persona concreta se llevó esa carga.
      received_by_name     TEXT,
      received_by_document TEXT,
      signed_at            TEXT,

      annulled_reason   TEXT,
      annulled_by       INTEGER REFERENCES users(id),
      annulled_at       TEXT,
      notes             TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_remissions_dispatch
      ON ct_remissions(dispatch_id, status);
  `);

  // ─── GOS-124 · LOS ADJUNTOS DEL PAPEL FIRMADO ─────────────────────────────
  //
  // Lo pidió el dueño: «poder tener la opción de cargar archivos en PDF o JPG de
  // recibos de campo o facturas de terceros». La remisión y el acta son los dos
  // papeles que de verdad se firman en el patio y en la bodega del cliente, y
  // la foto del papel firmado es la prueba: lo que el sistema guarda es el
  // cálculo, y lo que un transportador discute es la firma.
  //
  // DOS TABLAS Y NO UNA GENÉRICA, Y EL MOTIVO ESTÁ MEDIDO
  //
  // La lógica de adjuntar YA ESTÁ COMPARTIDA en `routes/_adjuntos.js`: la
  // huella SHA-256, la lista de tipos admitidos, el rechazo de ejecutables, el
  // doble clic del mismo archivo, el 503 cuando no hay almacenamiento y el
  // INSERT acotado por empresa. Eso es lo que no se puede duplicar, y no se
  // duplica.
  //
  // Lo que se repite es la FORMA de la tabla, y a cambio cada adjunto conserva
  // su llave foránea al documento del que es prueba. Una tabla genérica con
  // `entity_type` + `entity_id` no puede tener esa llave: el día que alguien
  // borre un acta quedarían adjuntos apuntando a un número que ya no existe, y
  // un soporte huérfano es exactamente lo que no debe pasar con una prueba.
  //
  // El ayudante compartido ya está escrito para esta forma —recibe `tabla` y
  // `tablaPadre`— así que agregarlas es usarlo, no copiarlo.
  for (const [tabla, padre] of [
    ["ct_remission_attachments", "ct_remissions"],
    ["ct_reception_attachments", "ct_receptions"],
  ]) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${tabla} (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES ${padre}(id),
        kind        TEXT NOT NULL,
        file_name   TEXT NOT NULL,
        mime_type   TEXT,
        size_bytes  INTEGER,
        storage_ref TEXT NOT NULL,
        -- La huella del ARCHIVO. Sirve para demostrar que el adjunto que está
        -- hoy es el que se cargó entonces: un adjunto que se puede reemplazar
        -- sin que se note no sirve como soporte.
        sha256      TEXT NOT NULL,
        uploaded_by INTEGER REFERENCES users(id),
        uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_${tabla}_doc ON ${tabla}(document_id);
    `);
  }

  // El acta apunta a la remisión contra la que se comparó, cuando había una.
  // Nulo significa que se comparó contra el plan, y eso tiene que quedar
  // escrito en el acta: es la diferencia entre un reclamo que se sostiene y uno
  // que compara contra un número que nadie entregó.
  safeAlter("ALTER TABLE ct_receptions ADD COLUMN remission_id INTEGER REFERENCES ct_remissions(id)");
  safeAlter("ALTER TABLE ct_receptions ADD COLUMN compared_against TEXT");
};
