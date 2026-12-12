"use strict";
// GOS-212 · La cola del RNDC que nadie podía resolver.
//
// EL HUECO, CON UNA CIFRA EQUIVOCADA ENCIMA
//
// El reporte al Registro Nacional de Despachos de Carga va en cola con
// reintento, para que si el RNDC no responde el despacho no se detenga. Pero
// `POST /control-tower/rndc/:id/result` —lo que registra qué contestó el RNDC—
// estaba sin pantalla, y **la cola no se mostraba en ninguna parte**: solo se
// contaba en una cifra del tablero. Así que un envío encolado se quedaba
// PENDIENTE para siempre y nadie podía anotar el radicado, que es el número con
// el que el conductor responde en un puesto de control.
//
// Y la cifra que lo contaba estaba mal: filtraba `status !== "OK" &&
// status !== "ENVIADO"`, y la cola usa PENDIENTE, ACEPTADO y RECHAZADO. Ninguna
// fila es nunca «OK» ni «ENVIADO», así que contaba TODAS —los radicados
// también— y decía que había más pendiente ante la autoridad del que había.
//
// LO QUE SE MIDE
//
// Los tres caminos de la respuesta del RNDC —radicado, error transitorio que
// vuelve a la cola, error definitivo que rechaza—, que un envío ya radicado no
// se vuelva a radicar, y que la lista de códigos transitorios la SIRVA el
// servidor, porque es la que decide y una copia en la pantalla se separa de
// ella.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-cola-rndc";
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

const JEFE = H.seed("rndc_jefe", "SUPER_ADMIN");
const T = () => ({ token: JEFE.token });
const MI_ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
  .get(JEFE.id).organization_id;

let n = 0;
function despacho(org = MI_ORG) {
  return db.prepare(`INSERT INTO ct_dispatches
      (dispatch_code, state, organization_id) VALUES (?, 'EN_RUTA', ?)`)
    .run(`DSP-RN-${++n}`, org).lastInsertRowid;
}

// Un envío encolado, por la ruta real.
// La ruta es `POST /rndc/enqueue` con el despacho en el cuerpo, y los nombres
// van en camelCase porque el servicio los lee así. Las dos cosas las leí del
// enrutador después de que mi primera versión —`/dispatches/:id/rndc` con
// snake_case— no existiera.
async function encolado(dispatchId) {
  const r = await call("POST", "/control-tower/rndc/enqueue",
    { ...T(), body: { dispatchId, processId: `000${++n}`,
                      processName: "Manifiesto de carga",
                      documentKind: "MANIFIESTO", payload: { x: 1 } } });
  assert.equal(r.status < 300, true, JSON.stringify(r.body));
  return r.body.id;
}

describe("La cola del RNDC se puede resolver", () => {

test("el servidor SIRVE los códigos transitorios, para que la pantalla no los copie", async () => {
  const r = await call("GET", "/control-tower/transitions", T());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.errores_transitorios),
    "la lista que DECIDE si un envío vuelve a la cola tiene que venir del " +
    "servidor: copiada en la pantalla se separa de ella, y entonces un error " +
    "reintentable queda marcado como rechazo definitivo: " +
    JSON.stringify(Object.keys(r.body)));
  assert.ok(r.body.errores_transitorios.includes("TIMEOUT"),
    "y trae los códigos de verdad: " +
    JSON.stringify(r.body.errores_transitorios));
});

test("un radicado deja el envío ACEPTADO, y no se radica dos veces", async () => {
  const id = await encolado(despacho());

  const cola = await call("GET", "/control-tower/rndc/queue", T());
  assert.equal(cola.status, 200, JSON.stringify(cola.body));
  const mio = cola.body.queue.find(q => q.id === id);
  assert.equal(mio.status, "PENDIENTE",
    "encolado arranca PENDIENTE, que es lo que la cifra del tablero cuenta");

  const r = await call("POST", `/control-tower/rndc/${id}/result`,
    { ...T(), body: { success: true, radication_no: "RAD-00099" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "ACEPTADO");

  const otra = await call("GET", "/control-tower/rndc/queue", T());
  const ya = otra.body.queue.find(q => q.id === id);
  assert.equal(ya.radication_no, "RAD-00099",
    "el radicado se GUARDA: es el número con el que el conductor responde en " +
    "un puesto de control");

  // Dos radicados para el mismo documento es un problema ante la autoridad.
  const dos = await call("POST", `/control-tower/rndc/${id}/result`,
    { ...T(), body: { success: true, radication_no: "RAD-00100" } });
  assert.equal(dos.body.error, "YA_RADICADO",
    "un reintento del operador no puede producir un segundo radicado: " +
    JSON.stringify(dos.body));
  assert.equal(dos.body.radication_no, "RAD-00099",
    "y el rechazo dice con cuál quedó, para que nadie lo busque");
});

test("un error TRANSITORIO devuelve el envío a la cola; uno definitivo lo rechaza", async () => {
  const trans = await encolado(despacho());
  const r1 = await call("POST", `/control-tower/rndc/${trans}/result`,
    { ...T(), body: { success: false, error_code: "TIMEOUT",
                      error_message: "El RNDC no respondió" } });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.status, "PENDIENTE",
    "un error de red no es un rechazo del documento: el envío vuelve a la cola " +
    "y se reintenta, que es la razón por la que la cola existe");
  assert.equal(r1.body.error_kind, "TRANSITORIO");

  const defin = await encolado(despacho());
  const r2 = await call("POST", `/control-tower/rndc/${defin}/result`,
    { ...T(), body: { success: false, error_code: "PLACA_NO_EXISTE",
                      error_message: "La placa no está en el registro" } });
  assert.equal(r2.body.status, "RECHAZADO",
    "un rechazo del documento NO se reintenta: hay que corregirlo antes de " +
    "volver a encolarlo, y reintentar en bucle solo gasta el servicio");
  assert.notEqual(r2.body.error_kind, "TRANSITORIO");

  // Y los dos cuentan como trabajo pendiente —uno por radicar, otro por
  // corregir—, que es lo que la cifra del tablero tiene que decir.
  const cola = await call("GET", "/control-tower/rndc/queue", T());
  const estados = cola.body.queue
    .filter(q => q.id === trans || q.id === defin)
    .map(q => q.status).sort();
  assert.deepEqual(estados, ["PENDIENTE", "RECHAZADO"]);
  assert.equal(estados.filter(e => e !== "ACEPTADO").length, 2,
    "ninguno de los dos es ACEPTADO, así que los dos cuentan como pendientes. " +
    "La cifra del tablero filtraba por «OK» y «ENVIADO», que NO EXISTEN, así " +
    "que contaba también los radicados");
});

test("la cola de otra empresa no se ve ni se resuelve", async () => {
  const otra = db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(MI_ORG);
  if (!otra) return; // una sola empresa sembrada

  // La columna se llama `payload`, no `payload_json`: undécimo nombre de
  // memoria del día, cazado por la base.
  const ajeno = db.prepare(`INSERT INTO ct_rndc_queue
      (dispatch_id, process_id, process_name, document_kind, payload,
       status, organization_id)
    VALUES (?,?,?,?,?, 'PENDIENTE', ?)`)
    .run(despacho(otra.id), "0001", "Manifiesto", "MANIFIESTO", "{}", otra.id)
    .lastInsertRowid;

  const cola = await call("GET", "/control-tower/rndc/queue", T());
  assert.ok(!cola.body.queue.some(q => q.id === ajeno),
    "la cola de otra empresa lleva su radicado de manifiesto: " +
    JSON.stringify(cola.body.queue.map(q => q.id)));

  const r = await call("POST", `/control-tower/rndc/${ajeno}/result`,
    { ...T(), body: { success: true, radication_no: "RAD-AJENO" } });
  assert.notEqual(r.status, 200,
    "anotarle el radicado a otra empresa es afirmar ante la autoridad por " +
    "cuenta de ella: " + JSON.stringify(r.body));

  const sigue = db.prepare(
    "SELECT status, radication_no FROM ct_rndc_queue WHERE id = ?").get(ajeno);
  assert.equal(sigue.radication_no, null);
  assert.equal(sigue.status, "PENDIENTE");
});

});
