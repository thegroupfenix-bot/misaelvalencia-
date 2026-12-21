"use strict";
// GOS-526 · Las comunicaciones y solicitudes del cliente, de los dos lados.
//
// Un hilo es una conversación entre el cliente y GLV: una solicitud que el
// cliente abre, o una comunicación que GLV emite. El esquema explica por qué
// son una sola cosa y no tres; acá va la parte que importa del código:
//
// ─── LA PUERTA, OTRA VEZ, Y POR EL MISMO MOTIVO ─────────────────────────────
//
// `hiloDelCliente` es a los hilos lo que `operacionDelCliente` es a las
// operaciones: la ÚNICA forma de alcanzar un hilo desde el portal. Los mensajes
// no se consultan nunca por su `thread_id` a secas; se consultan por un hilo que
// esta función ya demostró del cliente.
//
// Un portal que filtra mal no falla: MUESTRA. Y un hilo mal acotado es peor que
// una operación mal acotada, porque adentro hay texto escrito a mano —lo que un
// cliente le contó a GLV de su negocio— y no columnas de un embarque.
//
// ─── QUIÉN PUEDE ESCRIBIR EN UN HILO CERRADO ────────────────────────────────
//
// Nadie. Ni el cliente ni GLV. Un hilo cerrado con mensajes nuevos adentro es un
// hilo que alguien dio por terminado y sigue vivo: el cliente escribe creyendo
// que lo leen, y del otro lado ya nadie lo mira. Para seguir hablando se abre
// otro hilo, que aparece como pendiente.

const db = require("../db/database");
const consecutivo = require("./consecutivo");

const ESTADOS = ["ABIERTA", "EN_CURSO", "RESPONDIDA", "CERRADA"];
const TIPOS = ["SOLICITUD", "COMUNICACION"];

// El código del hilo. Consecutivo por año, como el resto de los códigos de GOS.
//
// DOS COSAS QUE ESCRIBÍ MAL Y UN DETECTOR CORRIGIÓ
//
// 1. El año salía de `new Date().getFullYear()`, o sea del RELOJ DEL PROCESO.
//    En producción el proceso corre en UTC y la operación está en Bogotá
//    (UTC−5) y en Brasil (UTC−3): el 31 de diciembre después de las 19:00 de
//    Bogotá, el reloj ya dice el año entrante. Un hilo abierto esa tarde saldría
//    numerado en la serie del año siguiente, y el primero real de enero quedaría
//    en 00002 con un hueco en la serie que cierra.
//
// 2. El consecutivo lo armaba a mano con un `ORDER BY thread_code DESC`, que es
//    orden ALFABÉTICO. `consecutivo.siguienteDeSerie` ya resolvió ese mismo
//    problema —lo dice su propio comentario— y yo lo estaba volviendo a
//    resolver al lado, peor.
//
// ALCANCE GLOBAL A PROPOSITO: la serie es del GRUPO y no de una empresa. Dos
// empresas con su propia numeración producirían dos hilos «HIL-2026-00007», y un
// código repetido en una bandeja compartida no se puede citar por teléfono.
function siguienteCodigo() {
  return consecutivo.siguienteDeSerie({
    serie: `HIL-${consecutivo.anioDeLaSerie()}-`,
    tabla: "client_threads", columna: "thread_code", ancho: 5,
  });
}

// ─── LA PUERTA ──────────────────────────────────────────────────────────────
function hiloDelCliente(clientId, threadId) {
  if (!clientId || !threadId) return null;
  // ALCANCE GLOBAL A PROPOSITO: la frontera es el CLIENTE de la sesión, igual
  // que en `portalDelCliente`. Un cliente del grupo habla con el grupo: un hilo
  // suyo abierto por GLVUS es suyo aunque su otra operación sea de GLV Colombia.
  const h = db.prepare(
    "SELECT * FROM client_threads WHERE id = ? AND client_id = ?")
    .get(Number(threadId), Number(clientId));
  return h || null;
}

// ─── LO QUE VE EL CLIENTE ───────────────────────────────────────────────────
function misHilos(clientId) {
  if (!clientId) return [];
  // ALCANCE GLOBAL A PROPOSITO: mismo motivo que la puerta.
  //
  // El último mensaje y los sin leer van en subconsultas y no en una segunda
  // vuelta por hilo: una bandeja de treinta hilos haría sesenta consultas, y de
  // ahí salen las pantallas que tardan tres segundos en pintar una lista.
  return db.prepare(`SELECT t.id, t.thread_code, t.kind, t.subject, t.status,
      t.opened_by_client, t.created_at, t.answered_at, t.closed_at,
      t.operation_id,
      (SELECT o.operation_code FROM operations_spine o WHERE o.id = t.operation_id) AS operation_code,
      (SELECT m.body FROM client_messages m WHERE m.thread_id = t.id
        ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS ultimo_mensaje,
      (SELECT m.created_at FROM client_messages m WHERE m.thread_id = t.id
        ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS ultimo_en,
      (SELECT COUNT(*) FROM client_messages m WHERE m.thread_id = t.id
        AND m.from_client = 0 AND m.read_at IS NULL) AS sin_leer
    FROM client_threads t
    WHERE t.client_id = ?
    ORDER BY COALESCE(t.closed_at IS NOT NULL, 0), t.created_at DESC, t.id DESC`)
    .all(Number(clientId));
}

// El hilo con sus mensajes. Marca como leídos los de GLV, porque abrir el hilo
// ES leerlo: pedir además un clic en «marcar como leído» deja la bandeja
// mintiendo sobre lo que el cliente ya vio.
function hilo(clientId, threadId) {
  const h = hiloDelCliente(clientId, threadId);
  if (!h) return null;

  // ALCANCE COMPROBADO ARRIBA: `h.id` es el hilo que la puerta ya demostró del
  // cliente.
  db.prepare(`UPDATE client_messages SET read_at = datetime('now')
    WHERE thread_id = ? AND from_client = 0 AND read_at IS NULL`).run(h.id);

  // ALCANCE COMPROBADO ARRIBA: ídem. Sin `author_id`: al cliente no le compete
  // qué funcionario de GLV le contestó, y el nombre de un empleado es
  // información de la casa.
  const mensajes = db.prepare(`SELECT id, body, from_client, read_at, created_at
    FROM client_messages WHERE thread_id = ?
    ORDER BY created_at, id`).all(h.id);

  return {
    id: h.id, thread_code: h.thread_code, kind: h.kind, subject: h.subject,
    status: h.status, opened_by_client: h.opened_by_client,
    created_at: h.created_at, answered_at: h.answered_at, closed_at: h.closed_at,
    operation_id: h.operation_id,
    mensajes,
  };
}

// ─── EL CLIENTE ABRE UNA SOLICITUD ──────────────────────────────────────────
function abrirSolicitud({ clientId, userId, subject, body, operationId = null }) {
  if (!clientId) return { ok: false, error: "CLIENT_REQUIRED" };
  const asunto = String(subject || "").trim();
  const texto = String(body || "").trim();
  if (!asunto) return { ok: false, error: "SUBJECT_REQUIRED" };
  if (!texto) return { ok: false, error: "BODY_REQUIRED" };
  if (asunto.length > 200) return { ok: false, error: "SUBJECT_TOO_LONG" };
  if (texto.length > 5000) return { ok: false, error: "BODY_TOO_LONG" };

  // Si la solicitud nombra una operación, tiene que ser SUYA. Sin esto, el
  // cliente podría colgar su solicitud de la operación de otro y —peor— ver ese
  // número de operación confirmado como existente.
  let org = null;
  if (operationId != null && operationId !== "") {
    // ALCANCE GLOBAL A PROPOSITO: se exige `client_id`, que es la frontera del
    // portal; la empresa sale de la operación y se copia al hilo.
    const op = db.prepare(
      "SELECT id, organization_id FROM operations_spine WHERE id = ? AND client_id = ?")
      .get(Number(operationId), Number(clientId));
    if (!op) return { ok: false, error: "OPERATION_NOT_FOUND" };
    org = op.organization_id;
  }

  const code = siguienteCodigo();
  const info = db.transaction(() => {
    const t = db.prepare(`INSERT INTO client_threads
      (thread_code, client_id, operation_id, kind, subject, status,
       opened_by_client, created_by, organization_id)
      VALUES (?,?,?,'SOLICITUD',?,'ABIERTA',1,?,?)`)
      .run(code, Number(clientId),
           operationId != null && operationId !== "" ? Number(operationId) : null,
           asunto, userId ?? null, org);
    db.prepare(`INSERT INTO client_messages (thread_id, body, from_client, author_id)
      VALUES (?,?,1,?)`).run(t.lastInsertRowid, texto, userId ?? null);
    return t;
  })();

  return { ok: true, id: info.lastInsertRowid, thread_code: code };
}

// ─── EL CLIENTE RESPONDE EN SU HILO ─────────────────────────────────────────
function responderDelCliente({ clientId, userId, threadId, body }) {
  const h = hiloDelCliente(clientId, threadId);
  if (!h) return { ok: false, error: "THREAD_NOT_FOUND" };
  if (h.closed_at) return { ok: false, error: "THREAD_CLOSED" };
  const texto = String(body || "").trim();
  if (!texto) return { ok: false, error: "BODY_REQUIRED" };
  if (texto.length > 5000) return { ok: false, error: "BODY_TOO_LONG" };

  db.transaction(() => {
    // ALCANCE COMPROBADO ARRIBA: el hilo vino de la puerta.
    db.prepare(`INSERT INTO client_messages (thread_id, body, from_client, author_id)
      VALUES (?,?,1,?)`).run(h.id, texto, userId ?? null);
    // Vuelve a quedar pendiente para GLV: si el cliente escribe sobre un hilo
    // marcado RESPONDIDA, es porque la respuesta no le alcanzó.
    // ALCANCE COMPROBADO ARRIBA: ídem.
    db.prepare(`UPDATE client_threads SET status = 'ABIERTA', answered_at = NULL
      WHERE id = ? AND status IN ('RESPONDIDA','EN_CURSO')`).run(h.id);
  })();
  return { ok: true };
}

// ─── GLV EMITE UNA COMUNICACIÓN O UNA ALERTA ────────────────────────────────
//
// Una alerta es una comunicación que no espera respuesta: no hay tabla de
// alertas, porque sería la misma bandeja contada dos veces.
function emitirComunicacion({ clientId, userId, organizationId, subject, body,
                              operationId = null }) {
  const asunto = String(subject || "").trim();
  const texto = String(body || "").trim();
  if (!clientId) return { ok: false, error: "CLIENT_REQUIRED" };
  if (!asunto) return { ok: false, error: "SUBJECT_REQUIRED" };
  if (!texto) return { ok: false, error: "BODY_REQUIRED" };

  const cliente = db.prepare("SELECT id, active FROM clients WHERE id = ?").get(Number(clientId));
  if (!cliente) return { ok: false, error: "CLIENT_NOT_FOUND" };
  if (!cliente.active) return { ok: false, error: "CLIENT_INACTIVE" };

  if (operationId != null && operationId !== "") {
    // La operación tiene que ser de ESE cliente y de la empresa de quien emite.
    // Lo primero evita mandarle a un cliente una comunicación sobre el embarque
    // de otro —que además le confirmaría que existe—; lo segundo evita que una
    // empresa del grupo escriba sobre la operación de otra.
    const op = db.prepare(`SELECT id FROM operations_spine
      WHERE id = ? AND client_id = ?
        AND (organization_id IS NULL OR organization_id = ?)`)
      .get(Number(operationId), Number(clientId), organizationId ?? null);
    if (!op) return { ok: false, error: "OPERATION_NOT_FOUND" };
  }

  const code = siguienteCodigo();
  const info = db.transaction(() => {
    const t = db.prepare(`INSERT INTO client_threads
      (thread_code, client_id, operation_id, kind, subject, status,
       opened_by_client, created_by, organization_id)
      VALUES (?,?,?,'COMUNICACION',?,'ABIERTA',0,?,?)`)
      .run(code, Number(clientId),
           operationId != null && operationId !== "" ? Number(operationId) : null,
           asunto, userId ?? null, organizationId ?? null);
    db.prepare(`INSERT INTO client_messages (thread_id, body, from_client, author_id)
      VALUES (?,?,0,?)`).run(t.lastInsertRowid, texto, userId ?? null);
    return t;
  })();
  return { ok: true, id: info.lastInsertRowid, thread_code: code };
}

module.exports = {
  ESTADOS, TIPOS,
  hiloDelCliente, misHilos, hilo,
  abrirSolicitud, responderDelCliente, emitirComunicacion,
};
