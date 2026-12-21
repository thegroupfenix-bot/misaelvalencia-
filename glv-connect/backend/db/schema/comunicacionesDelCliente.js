"use strict";
// GOS-526 · Las comunicaciones y solicitudes del cliente.
//
// LO QUE EL DUEÑO PIDIÓ, de su mensaje sobre el portal:
//
//   «Verá comunicaciones que se hayan emitido […] verá un módulo para generar
//    comunicaciones y solicitudes […] el cliente podrá enviar solicitudes por el
//    portal […] deberá enviar alertas al cliente.»
//
// ─── UNA DECISIÓN QUE QUITA UNA TABLA Y UN DEFECTO ──────────────────────────
//
// Iba a hacer tres cosas: comunicaciones, solicitudes y alertas. Son la misma:
// un hilo entre el cliente y GLV. Lo que cambia es quién lo abre y si espera
// respuesta.
//
//   solicitud   → la abre el CLIENTE y espera respuesta.
//   comunicación → la abre GLV y puede o no esperarla.
//   alerta      → una comunicación que GLV emite sin esperar respuesta.
//
// Tres tablas serían tres bandejas de entrada, tres acotamientos que mantener
// alineados y tres lugares donde buscar «qué me dijo GLV». Una sola le da al
// cliente UNA bandeja, que es lo que una persona espera.
//
// ─── POR QUÉ NO HAY MARCA DE VISIBILIDAD EN LOS MENSAJES ────────────────────
//
// Esto es a propósito y es la decisión más importante del archivo.
//
// `operation_documents.visible_to_client` nace en 1, y por eso un soporte
// interno cargado a un expediente se le muestra al cliente salvo que alguien lo
// desmarque. Es un defecto latente que quedó anotado como P79.
//
// No lo repito acá. UN HILO CON EL CLIENTE CONTIENE SOLO LO QUE LAS DOS PARTES
// SE DIJERON. No hay nota interna, no hay mensaje oculto, no hay casilla que
// marcar: lo que se escribe acá, el cliente lo lee. La discusión interna va por
// el módulo interno, donde no hay un cliente leyendo.
//
// Una marca de audiencia sería más flexible y sería la que alguien olvida
// desmarcar un martes a las siete de la tarde.

module.exports = function comunicacionesDelClienteSchema(db, safeAlter) {
  db.exec(`
    -- El hilo: una solicitud o una comunicación, con su estado.
    --
    -- El estado vive en el HILO y no en cada mensaje porque es del asunto: una
    -- solicitud se responde o se cierra, un mensaje suelto no.
    CREATE TABLE IF NOT EXISTS client_threads (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_code     TEXT    NOT NULL UNIQUE,
      -- NOT NULL a propósito: este id ES el acotamiento del portal. Un hilo sin
      -- cliente no se le puede mostrar a nadie sin adivinar de quién es.
      client_id       INTEGER NOT NULL REFERENCES clients(id),
      -- La operación es opcional: el dueño dijo que el cliente puede enviar
      -- solicitudes, y no toda solicitud es sobre un embarque —«¿me actualizan
      -- mis datos de contacto?» no lo es—.
      operation_id    INTEGER REFERENCES operations_spine(id),
      kind            TEXT    NOT NULL DEFAULT 'SOLICITUD'
                      CHECK(kind IN ('SOLICITUD','COMUNICACION')),
      subject         TEXT    NOT NULL,
      status          TEXT    NOT NULL DEFAULT 'ABIERTA'
                      CHECK(status IN ('ABIERTA','EN_CURSO','RESPONDIDA','CERRADA')),
      -- Quién lo abrió. Importa para el cliente —«esto lo pedí yo» contra «esto
      -- me lo mandaron»— y para GLV, que mide cuánto tarda en responder.
      opened_by_client INTEGER NOT NULL DEFAULT 0,
      -- Nulo cuando lo abre el cliente desde el portal: el autor es él, y queda
      -- en el mensaje.
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      answered_at     TEXT,
      closed_at       TEXT,
      closed_by       INTEGER REFERENCES users(id),
      organization_id INTEGER REFERENCES organizations(id)
    );

    -- Los mensajes del hilo. SIN marca de visibilidad: ver arriba.
    CREATE TABLE IF NOT EXISTS client_messages (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id   INTEGER NOT NULL REFERENCES client_threads(id) ON DELETE CASCADE,
      body        TEXT    NOT NULL,
      -- De qué lado viene. No se deduce del rol del autor: un funcionario podría
      -- escribir en nombre del cliente al transcribir una llamada, y entonces el
      -- lado y el autor no coinciden.
      from_client INTEGER NOT NULL DEFAULT 0,
      author_id   INTEGER REFERENCES users(id),
      -- Cuándo lo leyó el otro lado. Nulo = sin leer. El cliente ve si GLV ya
      -- leyó su solicitud, que es la mitad de la ansiedad de esperar una.
      read_at     TEXT,
      created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_cthread_client ON client_threads(client_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_cthread_op     ON client_threads(operation_id);
    CREATE INDEX IF NOT EXISTS idx_cmsg_thread    ON client_messages(thread_id, created_at);
  `);
};
