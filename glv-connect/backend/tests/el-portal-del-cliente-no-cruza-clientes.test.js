"use strict";
// Los dos ANTES de requerir el andamiaje: `db/database` se conecta al
// requerirse, y el token se firma con el secreto que haya en ese momento.
process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-portal-del-cliente";

// GOS-525 · El portal, probado por donde el mundo lo toca: HTTP.
//
// POR QUÉ ESTA PRUEBA EXISTE SI YA HAY UNA DE AISLAMIENTO
//
// `el-cliente-solo-ve-lo-suyo` prueba el SERVICIO: que `expediente(A, opDeB)`
// devuelva nada. Esta prueba el CAMINO: que un cliente con sesión abierta no
// alcance la operación de otro por la ruta, que es lo único que un navegador
// puede intentar.
//
// No es la misma prueba dos veces. Entre el servicio y la ruta hay una guarda
// —`requireClient`— y un parámetro que viene de la URL, y los dos son lugares
// donde el acotamiento se pierde sin que el servicio se entere. Un servicio
// correcto detrás de una ruta que le pasa el cliente equivocado es un servicio
// que filtra con toda corrección los datos de otro.
//
// LO QUE AFIRMA:
//   1. sin sesión no se entra;
//   2. un funcionario interno —que NO es cliente— no entra al portal;
//   3. el cliente ve su lista y solo la suya;
//   4. pedir por URL la operación de otro responde 404 y no 403: un 403 ya
//      confirmaría que esa operación existe, y eso también es información del
//      otro cliente;
//   5. el expediente propio sí abre, para que nada de lo anterior pase por
//      estar todo roto.

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/func-harness");

const db = H.db;
const USER_ALTA = db.prepare("SELECT id FROM users WHERE active = 1 LIMIT 1").get().id;

function crearCliente(nombre) {
  return db.prepare(`INSERT INTO clients (type, name, country, active, created_by)
    VALUES ('buyer', ?, 'CO', 1, ?)`).run(nombre, USER_ALTA).lastInsertRowid;
}

function crearOperacion(clientId, codigo) {
  return db.prepare(`INSERT INTO operations_spine
    (operation_code, organization_id, operation_kind, client_name, client_id,
     supplier_name, product, quantity, uom, stage, status, created_by)
    VALUES (?, ?, 'IMPORTACION', ?, ?, 'Proveedor Reservado SA', 'Urea', 30000,
            'TM', 'LOGISTICA', 'ABIERTA', ?)`)
    .run(codigo, H.GLV, "Cliente " + clientId, clientId, USER_ALTA).lastInsertRowid;
}

// Dos clientes con portal, cada uno con su operación, y un funcionario interno.
const CLI_UNO = crearCliente("Importadora Uno SA");
const CLI_DOS = crearCliente("Importadora Dos SA");
const OP_UNO = crearOperacion(CLI_UNO, "OP-PORTAL-UNO");
const OP_DOS = crearOperacion(CLI_DOS, "OP-PORTAL-DOS");

const portalUno = H.seed("portal_uno", "CLIENT");
const portalDos = H.seed("portal_dos", "CLIENT");
const interno   = H.seed("portal_interno", "SUPER_ADMIN");

db.prepare("UPDATE users SET linked_client_id = ? WHERE id = ?").run(CLI_UNO, portalUno.id);
db.prepare("UPDATE users SET linked_client_id = ? WHERE id = ?").run(CLI_DOS, portalDos.id);

let srv, pedir;

test("montaje", async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; pedir = H.client(s.base);
});

after(() => { if (srv) srv.close(); });

test("sin sesión no se entra al portal", async () => {
  const r = await pedir("GET", "/client-portal/operations", {});
  assert.ok(r.status === 401 || r.status === 403,
    `el portal respondió ${r.status} a alguien sin sesión`);
});

test("un funcionario interno no entra al portal del cliente", async () => {
  // El portal NO es una vista más del sistema: es la cara de afuera. Un
  // SUPER_ADMIN tiene que mirar la operación por su propio módulo, donde queda
  // registrado quién la miró, y no por la puerta del cliente.
  const r = await pedir("GET", "/client-portal/operations", { token: interno.token });
  assert.equal(r.status, 403,
    "un usuario interno entró por la puerta del cliente");
});

test("cada cliente ve su lista y solo la suya", async () => {
  const uno = await pedir("GET", "/client-portal/operations", { token: portalUno.token });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));
  assert.deepEqual(uno.body.operaciones.map(o => o.operation_code), ["OP-PORTAL-UNO"]);

  const dos = await pedir("GET", "/client-portal/operations", { token: portalDos.token });
  assert.equal(dos.status, 200);
  assert.deepEqual(dos.body.operaciones.map(o => o.operation_code), ["OP-PORTAL-DOS"]);
});

test("pedir por URL la operación de otro responde 404, no 403", async () => {
  const r = await pedir("GET", `/client-portal/operations/${OP_DOS}`,
    { token: portalUno.token });
  assert.equal(r.status, 404,
    `el cliente uno alcanzó la operación del cliente dos: ${r.status} ` +
    JSON.stringify(r.body));
  // Y al revés, porque un acotamiento que solo funciona en un sentido no es un
  // acotamiento: es una coincidencia de cómo quedaron los números.
  const r2 = await pedir("GET", `/client-portal/operations/${OP_UNO}`,
    { token: portalDos.token });
  assert.equal(r2.status, 404);
});

test("el expediente propio sí abre, y sin los datos de la casa", async () => {
  const r = await pedir("GET", `/client-portal/operations/${OP_UNO}`,
    { token: portalUno.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.operacion.operation_code, "OP-PORTAL-UNO");

  const campos = Object.keys(r.body.operacion);
  for (const prohibido of ["supplier_name", "organization_id", "owner_id",
                           "created_by", "legal_entity", "client_id"]) {
    assert.ok(!campos.includes(prohibido),
      `el portal publica «${prohibido}»: a quién le compra GLV y cómo está ` +
      `organizada por dentro no le competen al cliente`);
  }
  // Y el texto plano del cuerpo tampoco lo trae por otra vía —un bloque
  // anidado, un eco del cuerpo—, que es como se escapa un dato que la lista
  // blanca de la operación sí filtró.
  assert.ok(!JSON.stringify(r.body).includes("Proveedor Reservado SA"),
    "el nombre del proveedor salió en alguna parte del expediente");
});
