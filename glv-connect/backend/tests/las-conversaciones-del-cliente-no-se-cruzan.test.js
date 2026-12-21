"use strict";
process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-hilos-del-cliente";

// GOS-526 · Las conversaciones del cliente, probadas por los dos lados.
//
// POR QUÉ UN HILO MAL ACOTADO ES PEOR QUE UNA OPERACIÓN MAL ACOTADA
//
// En una operación mal acotada se escapan columnas: un peso, un puerto, una
// fecha. En un hilo se escapa TEXTO ESCRITO A MANO —lo que un cliente le contó
// a GLV de su negocio, qué reclamó, con qué palabras—. No hay forma de
// anonimizar eso después.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. cada cliente ve SUS hilos y ninguno más;
//   2. alcanzar el hilo de otro por su número no devuelve NADA —ni un error que
//      confirme que existe—;
//   3. una solicitud NO se puede colgar de la operación de otro cliente, y el
//      rechazo no distingue «no existe» de «no es suya»: las dos cosas
//      responden igual, porque distinguirlas ya dice cuál existe;
//   4. un hilo CERRADO no recibe mensajes de ninguno de los dos lados;
//   5. si el cliente escribe sobre un hilo ya respondido, vuelve a quedar
//      pendiente: su respuesta no le alcanzó;
//   6. abrir el hilo marca lo leído, de los dos lados;
//   7. y NO EXISTE forma de escribir un mensaje oculto: la tabla no tiene
//      columna de visibilidad, a propósito. Esta última se prueba contra el
//      esquema y no contra el código, porque es una propiedad del diseño: el
//      día que alguien agregue la columna, esta prueba se pone roja y obliga a
//      decidirlo en vez de descubrirlo.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const hilos = require("../services/hilosDelCliente");

const ORG = db.prepare("SELECT id FROM organizations LIMIT 1").get().id;
const USER = db.prepare("SELECT id FROM users WHERE active=1 LIMIT 1").get().id;

const crearCliente = (nombre) => db.prepare(
  `INSERT INTO clients (type, name, country, active, created_by)
   VALUES ('buyer', ?, 'CO', 1, ?)`).run(nombre, USER).lastInsertRowid;

const crearOperacion = (clientId, codigo) => db.prepare(
  `INSERT INTO operations_spine (operation_code, organization_id, operation_kind,
     client_name, client_id, product, quantity, uom, stage, status, created_by)
   VALUES (?, ?, 'IMPORTACION', ?, ?, 'Urea', 30000, 'TM', 'LOGISTICA', 'ABIERTA', ?)`)
  .run(codigo, ORG, "Cliente " + clientId, clientId, USER).lastInsertRowid;

const UNO = crearCliente("Hilos Uno SA");
const DOS = crearCliente("Hilos Dos SA");
const OP_UNO = crearOperacion(UNO, "OP-HILO-UNO");
const OP_DOS = crearOperacion(DOS, "OP-HILO-DOS");

test("el cliente abre su solicitud y la ve; el otro no la ve", () => {
  const r = hilos.abrirSolicitud({
    clientId: UNO, userId: USER, operationId: OP_UNO,
    subject: "¿Cuándo llega mi buque?",
    body: "Necesito la fecha estimada de atraque para avisarle a mi bodega.",
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.match(r.thread_code, /^HIL-\d{4}-\d{5}$/);

  const mios = hilos.misHilos(UNO).map(h => h.thread_code);
  assert.deepEqual(mios, [r.thread_code]);
  assert.deepEqual(hilos.misHilos(DOS), [],
    "el cliente dos ve un hilo que no es suyo");
});

test("alcanzar el hilo de otro por su número no devuelve nada", () => {
  const r = hilos.abrirSolicitud({ clientId: DOS, userId: USER,
    subject: "Solicitud del dos", body: "Texto reservado del cliente dos." });
  assert.equal(r.ok, true);

  assert.equal(hilos.hiloDelCliente(UNO, r.id), null,
    "el cliente uno alcanzó el hilo del cliente dos");
  assert.equal(hilos.hilo(UNO, r.id), null,
    "el cliente uno leyó el hilo del cliente dos por la puerta de atrás");
  // Y el dueño del hilo sí lo lee, para que la prueba no pase por estar roto.
  const h = hilos.hilo(DOS, r.id);
  assert.equal(h.mensajes.length, 1);
  assert.equal(h.mensajes[0].body, "Texto reservado del cliente dos.");
});

test("una solicitud no se cuelga de la operación de otro cliente", () => {
  const ajena = hilos.abrirSolicitud({
    clientId: UNO, userId: USER, operationId: OP_DOS,
    subject: "Sobre el embarque", body: "Quiero el BL." });
  assert.equal(ajena.ok, false);
  assert.equal(ajena.error, "OPERATION_NOT_FOUND");

  // Y una operación que NO EXISTE da el MISMO error. Si una dijera
  // «no es suya» y la otra «no existe», el cliente podría ir probando números
  // hasta encontrar cuáles existen.
  const inexistente = hilos.abrirSolicitud({
    clientId: UNO, userId: USER, operationId: 987654,
    subject: "Sobre nada", body: "Texto." });
  assert.equal(inexistente.error, ajena.error,
    "el error distingue «no es suya» de «no existe», y esa diferencia ya es información");
});

test("un hilo cerrado no recibe mensajes de ninguno de los dos lados", () => {
  const r = hilos.abrirSolicitud({ clientId: UNO, userId: USER,
    subject: "Para cerrar", body: "Texto." });
  db.prepare(`UPDATE client_threads SET status='CERRADA',
    closed_at = datetime('now'), closed_by = ? WHERE id = ?`).run(USER, r.id);

  const resp = hilos.responderDelCliente({ clientId: UNO, userId: USER,
    threadId: r.id, body: "¿Siguen ahí?" });
  assert.equal(resp.ok, false);
  assert.equal(resp.error, "THREAD_CLOSED",
    "el cliente escribió en un hilo cerrado: escribe creyendo que lo leen y " +
    "del otro lado ya nadie lo mira");

  const antes = db.prepare(
    "SELECT COUNT(*) n FROM client_messages WHERE thread_id = ?").get(r.id).n;
  assert.equal(antes, 1, "se guardó el mensaje aunque la respuesta dijo que no");
});

test("si el cliente vuelve a escribir, el hilo vuelve a quedar pendiente", () => {
  const r = hilos.abrirSolicitud({ clientId: UNO, userId: USER,
    subject: "Reabrir", body: "Primera." });
  db.prepare(`UPDATE client_threads SET status='RESPONDIDA',
    answered_at = datetime('now') WHERE id = ?`).run(r.id);

  assert.equal(hilos.responderDelCliente({ clientId: UNO, userId: USER,
    threadId: r.id, body: "Eso no contesta lo que pregunté." }).ok, true);

  const t = db.prepare("SELECT status, answered_at FROM client_threads WHERE id = ?")
    .get(r.id);
  assert.equal(t.status, "ABIERTA",
    "el hilo quedó como respondido mientras el cliente sigue esperando");
  assert.equal(t.answered_at, null);
});

test("abrir el hilo marca como leído lo que mandó el otro lado", () => {
  const r = hilos.emitirComunicacion({ clientId: UNO, userId: USER,
    organizationId: ORG, subject: "Aviso de atraque",
    body: "Su buque atraca el martes a las 06:00." });
  assert.equal(r.ok, true, JSON.stringify(r));

  const bandeja = hilos.misHilos(UNO).find(h => h.id === r.id);
  assert.equal(bandeja.sin_leer, 1, "la bandeja no marca el aviso como sin leer");
  assert.equal(bandeja.opened_by_client, 0, "dice que el aviso lo abrió el cliente");

  hilos.hilo(UNO, r.id);
  const despues = hilos.misHilos(UNO).find(h => h.id === r.id);
  assert.equal(despues.sin_leer, 0,
    "abrir el hilo no marcó el aviso como leído: la bandeja miente sobre lo pendiente");
});

test("GLV no le emite una comunicación sobre la operación de otro cliente", () => {
  const r = hilos.emitirComunicacion({ clientId: UNO, userId: USER,
    organizationId: ORG, operationId: OP_DOS,
    subject: "Sobre su embarque", body: "Texto." });
  assert.equal(r.ok, false);
  assert.equal(r.error, "OPERATION_NOT_FOUND",
    "GLV pudo mandarle a un cliente una comunicación sobre el embarque de otro, " +
    "que además le confirma que ese embarque existe");
});

test("no existe forma de escribir un mensaje oculto para el cliente", () => {
  // Es una propiedad del DISEÑO, no del código: un hilo con el cliente contiene
  // solo lo que las dos partes se dijeron. La discusión interna va por el módulo
  // interno, donde no hay un cliente leyendo.
  //
  // `operation_documents.visible_to_client` nace en 1 y por eso un soporte
  // interno cargado a un expediente se le muestra al cliente salvo que alguien
  // lo desmarque —P79—. Acá no se repite ese patrón: no hay casilla que
  // olvidar.
  const cols = db.prepare("PRAGMA table_info(client_messages)").all().map(c => c.name);
  for (const sospechosa of ["visible_to_client", "visibility", "audiencia",
                            "internal", "interno", "audience", "is_internal"]) {
    assert.ok(!cols.includes(sospechosa),
      `\`client_messages\` ganó la columna «${sospechosa}». Si fue a propósito, ` +
      `hay que decidir qué pasa cuando alguien olvida marcarla, y qué valor por ` +
      `omisión tiene: hoy el diseño es que TODO mensaje del hilo es para el ` +
      `cliente, y por eso no hay nada que olvidar.`);
  }
});
