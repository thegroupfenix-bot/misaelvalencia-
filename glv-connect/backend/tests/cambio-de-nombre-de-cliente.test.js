"use strict";
// GOS-185 · Revisar un cambio de razón social, y el nombre anterior que se
// perdía.
//
// EL DEFECTO
//
// Aprobar un cambio de nombre sobrescribe `clients.company` y reescribe el KYC
// cifrado con el nombre nuevo. El nombre con el que el cliente estaba
// registrado hasta ese momento **no quedaba en ninguna parte**: la solicitud
// guarda el nombre PEDIDO, no el que había, y la bitácora registra la acción, el
// usuario y el id del cliente, pero no los nombres.
//
// En un expediente de conocimiento del cliente eso pesa. Con quién se contrató
// antes es parte del expediente: sin el nombre anterior no se puede explicar una
// factura vieja que dice otra razón social, ni revisar al cliente contra una
// lista por el nombre que usaba.
//
// Se guarda en la solicitud, que es donde ya está el rastro de quién aprobó y
// cuándo: el antes, el después, el autor y la fecha en la misma fila.
//
// Y LA PANTALLA, que era lo que la lista de deuda contaba: el cliente podía
// pedir el cambio desde su portal y nadie podía responderle sin llamar a la API
// a mano. Una solicitud que entra y no tiene dónde atenderse se queda pendiente
// para siempre, y el cliente sigue facturado con un nombre que él mismo dijo que
// estaba mal.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-cambio-nombre";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const REVISOR = H.seed("cn_revisor", "COMPLIANCE");
const AJENO = H.seed("cn_ajeno", "AGENTE");

let n = 0;
function cliente(nombre = "Comercializadora Vieja SAS") {
  const code = `CL-${++n}`;
  return db.prepare(`INSERT INTO clients (glv_code, company, name, type)
    VALUES (?, ?, ?, 'CLIENTE')`)
    .run(code, nombre, nombre).lastInsertRowid;
}

function solicitud(clientId, pedido = "Comercializadora Nueva SAS", motivo = null) {
  return db.prepare(`INSERT INTO client_name_change_requests
      (client_id, requested_name, reason, status)
    VALUES (?, ?, ?, 'PENDING')`)
    .run(clientId, pedido, motivo).lastInsertRowid;
}

describe("Cambio de razón social de un cliente", () => {

test("aprobar guarda el nombre ANTERIOR, que antes se perdía", async () => {
  const t = { token: REVISOR.token };
  const id = cliente("Comercializadora Vieja SAS");
  const req = solicitud(id, "Comercializadora Nueva SAS",
                        "Cambio de razón social por fusión");

  const r = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { ...t, body: { status: "APPROVED", review_notes: "Certificado verificado" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare(
    "SELECT * FROM client_name_change_requests WHERE id = ?").get(req);

  assert.equal(fila.previous_name, "Comercializadora Vieja SAS",
    "el nombre anterior tiene que quedar: sin él no se puede explicar una " +
    "factura vieja que dice otra razón social, ni revisar al cliente contra " +
    "una lista por el nombre que usaba");
  assert.equal(fila.requested_name, "Comercializadora Nueva SAS");
  assert.equal(fila.status, "APPROVED");
  assert.equal(fila.reviewed_by, REVISOR.id,
    "y quién lo aprobó, en la misma fila que el antes y el después");
  assert.ok(fila.reviewed_at);

  // Y el cliente quedó con el nombre nuevo, que es el efecto que se pedía.
  const c = db.prepare("SELECT company FROM clients WHERE id = ?").get(id);
  assert.equal(c.company, "Comercializadora Nueva SAS");
});

test("rechazar también guarda el nombre que tenía", async () => {
  const t = { token: REVISOR.token };
  const id = cliente("Transportes del Sur SAS");
  const req = solicitud(id, "Otro Nombre SAS");

  const r = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { ...t, body: { status: "REJECTED", review_notes: "Sin certificado" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare(
    "SELECT * FROM client_name_change_requests WHERE id = ?").get(req);
  assert.equal(fila.previous_name, "Transportes del Sur SAS",
    "en un rechazo el nombre no cambia, pero dejar escrito cuál era en el " +
    "momento de la decisión es lo que permite entender la decisión después");

  // Y el cliente NO cambió de nombre.
  const c = db.prepare("SELECT company FROM clients WHERE id = ?").get(id);
  assert.equal(c.company, "Transportes del Sur SAS");
});

test("un rechazo SIN motivo se acepta, y es la pregunta 16", async () => {
  const t = { token: REVISOR.token };
  const id = cliente();
  const req = solicitud(id);

  const r = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { ...t, body: { status: "REJECTED" } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = db.prepare(
    "SELECT review_notes FROM client_name_change_requests WHERE id = ?").get(req);
  assert.equal(fila.review_notes, null,
    "la columna admite nulo, así que NO lo bloqueo: exigirlo es una regla del " +
    "dueño. La pantalla lo pide y avisa, porque un «no» sin explicación le " +
    "llega al cliente igual y vuelve como una llamada");
});

test("quien no puede revisar recibe 403, y por eso la pantalla se esconde", async () => {
  const id = cliente();
  const req = solicitud(id);

  const lista = await call("GET", "/client-portal/admin/name-change-requests",
                           { token: AJENO.token });
  assert.equal(lista.status, 403, JSON.stringify(lista.body));

  const revision = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { token: AJENO.token, body: { status: "APPROVED" } });
  assert.equal(revision.status, 403, JSON.stringify(revision.body));

  // La pantalla esconde el bloque para estos roles. No es la guarda —la guarda
  // está acá— es para no mostrarle un error a quien no le corresponde la tarea.
});

test("una solicitud ya revisada no se puede revisar otra vez", async () => {
  const t = { token: REVISOR.token };
  const id = cliente();
  const req = solicitud(id);

  const primera = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { ...t, body: { status: "APPROVED" } });
  assert.equal(primera.status, 200, JSON.stringify(primera.body));

  const segunda = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { ...t, body: { status: "REJECTED" } });
  assert.equal(segunda.status, 404, JSON.stringify(segunda.body));
  // El doble clic sobre el botón no puede volver a correr la aprobación: la
  // consulta solo busca PENDIENTES, y eso es lo que lo impide.
});

test("un estado inventado se rechaza", async () => {
  const t = { token: REVISOR.token };
  const id = cliente();
  const req = solicitud(id);

  const r = await call("PATCH",
    `/client-portal/admin/name-change-requests/${req}/review`,
    { ...t, body: { status: "QUIZAS" } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  // La pantalla tiene dos botones y no un campo de estado, por esto.
});

test("la lista pendiente trae lo que la pantalla muestra", async () => {
  const t = { token: REVISOR.token };
  const id = cliente("Agropecuaria del Valle SAS");
  solicitud(id, "Agropecuaria del Valle SA", "Pasamos de SAS a SA");

  const r = await call("GET", "/client-portal/admin/name-change-requests", t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = (Array.isArray(r.body) ? r.body : [])
    .find(x => x.requested_name === "Agropecuaria del Valle SA");
  assert.ok(fila, JSON.stringify(r.body).slice(0, 200));

  // Los campos que la pantalla pinta. El nombre ACTUAL al lado del pedido es lo
  // que permite decidir: sin él, aprobar es decir sí a un nombre sin saber de
  // qué nombre se viene.
  for (const campo of ["glv_code", "company", "current_name", "requested_name",
                       "reason", "created_at"]) {
    assert.ok(campo in fila,
      `la lista tiene que traer ${campo}: ${Object.keys(fila).join(", ")}`);
  }

  // `file_name` viene del documento de respaldo, y es nulo cuando no hay.
  // La pantalla distingue los dos casos: una solicitud sin soporte se puede
  // aprobar, y por eso hay que VER que no lo trae.
  assert.ok("file_name" in fila);
  assert.equal(fila.file_name, null);
});

});
