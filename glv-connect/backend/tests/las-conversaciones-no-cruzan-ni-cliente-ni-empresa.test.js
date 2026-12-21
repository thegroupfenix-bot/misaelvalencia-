"use strict";
process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-hilos-http";

// GOS-526 · Las conversaciones por HTTP, en los DOS ejes que las acotan.
//
// Un hilo se acota distinto según quién mire, y es a propósito:
//
//   el CLIENTE ve lo suyo en las tres empresas del grupo —es cliente del
//   grupo—;
//   el FUNCIONARIO ve lo de SU empresa —es empleado de una—.
//
// Dos reglas distintas sobre la misma tabla es justo donde se rompe el
// acotamiento: alguien cambia una pensando que vale para las dos. Por eso las
// dos se prueban acá, en el mismo archivo, una al lado de la otra.
//
// LO QUE AFIRMA:
//   1. el cliente lista y abre SUS hilos por HTTP;
//   2. el hilo de otro cliente responde 404 —no 403, que ya confirmaría que
//      existe—;
//   3. un funcionario interno NO entra por la puerta del cliente;
//   4. un funcionario de OTRA empresa no ve ni abre el hilo, ni le escribe, ni
//      lo cierra;
//   5. el de la empresa dueña sí hace las cuatro cosas, para que lo anterior no
//      pase por estar el módulo roto;
//   6. y responder deja el hilo RESPONDIDA, que es lo que el cliente ve.

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/func-harness");

const db = H.db;
const USER_ALTA = db.prepare("SELECT id FROM users WHERE active = 1 LIMIT 1").get().id;
const OTRA = H.makeOrg("GOS526-OTRA");

const crearCliente = (nombre) => db.prepare(
  `INSERT INTO clients (type, name, country, active, created_by)
   VALUES ('buyer', ?, 'CO', 1, ?)`).run(nombre, USER_ALTA).lastInsertRowid;

const crearOperacion = (clientId, codigo, org) => db.prepare(
  `INSERT INTO operations_spine (operation_code, organization_id, operation_kind,
     client_name, client_id, product, quantity, uom, stage, status, created_by)
   VALUES (?, ?, 'IMPORTACION', ?, ?, 'Urea', 30000, 'TM', 'LOGISTICA', 'ABIERTA', ?)`)
  .run(codigo, org, "Cliente " + clientId, clientId, USER_ALTA).lastInsertRowid;

const CLI_UNO = crearCliente("HTTP Uno SA");
const CLI_DOS = crearCliente("HTTP Dos SA");
const OP_UNO = crearOperacion(CLI_UNO, "OP-H526-UNO", H.GLV);

const portalUno = H.seed("h526_portal_uno", "CLIENT");
const portalDos = H.seed("h526_portal_dos", "CLIENT");
const propio    = H.seed("h526_propio", "SUPER_ADMIN");
const ajeno     = H.seed("h526_ajeno", "SUPER_ADMIN", { orgId: OTRA });

db.prepare("UPDATE users SET linked_client_id = ? WHERE id = ?").run(CLI_UNO, portalUno.id);
db.prepare("UPDATE users SET linked_client_id = ? WHERE id = ?").run(CLI_DOS, portalDos.id);

let srv, pedir;
let hiloUno, hiloDos;

test("montaje", async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; pedir = H.client(s.base);
});

after(() => { if (srv) srv.close(); });

test("el cliente abre su solicitud por HTTP", async () => {
  const r = await pedir("POST", "/client-portal/threads", {
    token: portalUno.token,
    body: { subject: "¿Cuándo descargan?", operation_id: OP_UNO,
            body: "Necesito coordinar los camiones de mi bodega." },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  hiloUno = r.body.id;

  const d = await pedir("POST", "/client-portal/threads", {
    token: portalDos.token,
    body: { subject: "Solicitud del dos", body: "Texto reservado del dos." },
  });
  assert.equal(d.status, 201);
  hiloDos = d.body.id;

  const lista = await pedir("GET", "/client-portal/threads", { token: portalUno.token });
  assert.equal(lista.status, 200);
  assert.deepEqual(lista.body.hilos.map(h => h.id), [hiloUno],
    "la bandeja del cliente uno trae hilos que no son suyos");
});

test("el hilo de otro cliente responde 404, no 403", async () => {
  const r = await pedir("GET", `/client-portal/threads/${hiloDos}`,
    { token: portalUno.token });
  assert.equal(r.status, 404,
    `el cliente uno alcanzó el hilo del cliente dos: ${r.status}`);

  // Y escribirle tampoco: un 400 «cerrado» o un 403 ya dirían que existe.
  const w = await pedir("POST", `/client-portal/threads/${hiloDos}/messages`,
    { token: portalUno.token, body: { body: "Hola" } });
  assert.equal(w.status, 404);
});

test("un funcionario interno no entra por la puerta del cliente", async () => {
  const r = await pedir("GET", "/client-portal/threads", { token: propio.token });
  assert.equal(r.status, 403,
    "un usuario interno leyó la bandeja del cliente por su propia puerta");
});

test("un funcionario de otra empresa no ve, ni abre, ni escribe, ni cierra", async () => {
  const lista = await pedir("GET", "/client-reports/threads", { token: ajeno.token });
  if (lista.status === 200) {
    assert.ok(!(lista.body.threads || []).some(t => t.id === hiloUno),
      "la empresa ajena ve en su bandeja el hilo de un cliente de otra empresa");
  }

  const abrir = await pedir("GET", `/client-reports/threads/${hiloUno}`,
    { token: ajeno.token });
  assert.equal(abrir.status, 404, "la empresa ajena abrió el hilo");

  const escribir = await pedir("POST", `/client-reports/threads/${hiloUno}/messages`,
    { token: ajeno.token, body: { body: "Le escribo yo." } });
  assert.equal(escribir.status, 404, "la empresa ajena le escribió al cliente de otra");

  const cerrar = await pedir("PATCH", `/client-reports/threads/${hiloUno}/close`,
    { token: ajeno.token });
  assert.equal(cerrar.status, 404, "la empresa ajena cerró el hilo de otra");
});

test("la empresa dueña sí lo abre, responde y el cliente lo ve respondido", async () => {
  const abrir = await pedir("GET", `/client-reports/threads/${hiloUno}`,
    { token: propio.token });
  assert.equal(abrir.status, 200, JSON.stringify(abrir.body));
  assert.equal(abrir.body.mensajes.length, 1);

  const resp = await pedir("POST", `/client-reports/threads/${hiloUno}/messages`,
    { token: propio.token, body: { body: "Descargan el martes 06:00." } });
  assert.equal(resp.status, 200, JSON.stringify(resp.body));

  // Y el cliente lo ve, con la respuesta adentro y el hilo marcado.
  const visto = await pedir("GET", `/client-portal/threads/${hiloUno}`,
    { token: portalUno.token });
  assert.equal(visto.status, 200);
  assert.equal(visto.body.status, "RESPONDIDA");
  assert.ok(visto.body.mensajes.some(m => m.body === "Descargan el martes 06:00."),
    "el cliente no ve la respuesta de GLV en su propio hilo");
  // Y no ve QUÉ FUNCIONARIO le contestó: el nombre de un empleado es
  // información de la casa, no del cliente.
  assert.ok(!Object.keys(visto.body.mensajes[0]).includes("author_id"),
    "el portal publica qué funcionario escribió cada mensaje");
});

test("un hilo cerrado por GLV ya no recibe mensajes del cliente", async () => {
  const cerrar = await pedir("PATCH", `/client-reports/threads/${hiloUno}/close`,
    { token: propio.token });
  assert.equal(cerrar.status, 200, JSON.stringify(cerrar.body));

  const r = await pedir("POST", `/client-portal/threads/${hiloUno}/messages`,
    { token: portalUno.token, body: { body: "Una cosa más." } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "THREAD_CLOSED");
});
