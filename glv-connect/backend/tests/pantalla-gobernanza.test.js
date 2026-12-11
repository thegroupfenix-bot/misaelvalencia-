"use strict";
// GOS-182 · La pantalla de gobernanza lee campos reales, y la clave del
// proveedor no entra por el formulario.
//
// QUÉ CUBRE
//
//   POST /governance/sweep           escalar las tareas vencidas
//   POST /governance/integrations    registrar un conector con un proveedor
//
// LO QUE ESTE ARCHIVO FIJA Y NO ES LA PANTALLA
//
// 1 · EL CONECTOR GUARDA UNA REFERENCIA, NO LA CLAVE. `auth_mode` queda en
//     `api_key_reference` por omisión: el registro dice con quién se habla y
//     por dónde, y el secreto vive en las variables de entorno del servidor.
//
//     La pantalla no ofrece el campo, y acá se afirma el valor por omisión.
//     Si algún día el servidor guardara la clave, esta prueba se pone roja: es
//     una regla del dueño —«no pongas credenciales en código»— y el formulario
//     de una integración es justo donde se rompe, porque hay un campo libre y
//     una clave a mano.
//
// 2 · LA DIRECCIÓN TIENE QUE SER HTTPS, y lo exige el servidor. La pantalla lo
//     avisa antes de intentar porque mandar credenciales por HTTP a un
//     proveedor no se puede deshacer después, pero la guarda de verdad está en
//     el servidor y es la que se prueba.
//
// 3 · EL BARRIDO ESCALA Y NO CIERRA. Crea una alerta por tarea vencida y deja
//     la tarea como estaba. Una pantalla que dijera «resuelto» después de
//     barrer estaría describiendo algo que no pasó.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-gobernanza";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const H = require("./helpers/func-harness");
const C = require("./helpers/campos-de-pantalla");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("gob_jefe", "SUPER_ADMIN");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Gobernanza.jsx");

// `a` es una alerta, `t` una tarea, `c` un conector, `o` un dueño de módulo,
// `campos` el formulario y `res` la respuesta del barrido.
const RECORRE = ["a", "t", "c", "o", "campos", "res"];

const PROPIOS = [
  "datos", "error", "tasks", "alerts", "ok",
  // Las dos claves del catálogo de categorías que la pantalla arma.
  "v",
];

// Una tarea vencida de verdad, para que el barrido tenga qué escalar y la
// alerta exista con todos sus campos. Sin esto, `alerts` viene vacío y las seis
// columnas de esa tabla no se comparan contra nada — el defecto que cometí en
// GOS-178 y que repetí en GOS-179.
function tareaVencida(titulo = "Cerrar el acta del buque") {
  return db.prepare(`INSERT INTO tasks (title, status, module, department, deadline, created_at, organization_id)
     VALUES (?, 'pending', 'operations', 'Operaciones', ?, datetime('now'),
             (SELECT id FROM organizations WHERE code='GLV'))`)
    .run(titulo, "2020-01-01 00:00:00").lastInsertRowid;
}

describe("La pantalla de gobernanza lee campos reales", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 12,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: JEFE.token };
  const { anotar, vistas } = C.anotador();

  tareaVencida();

  const barrido = await call("POST", "/governance/sweep", { ...t, body: {} });
  assert.equal(barrido.status, 200, JSON.stringify(barrido.body));
  anotar(barrido.body);
  assert.ok(barrido.body.reviewed >= 1,
    `el barrido tiene que haber escalado la tarea vencida que se sembró: ` +
    `${JSON.stringify(barrido.body)}`);

  const vig = await call("GET", "/governance/oversight", t);
  assert.equal(vig.status, 200, JSON.stringify(vig.body));
  (vig.body.tasks || []).forEach(anotar);
  const alertas = vig.body.alerts || [];
  assert.ok(alertas.length > 0,
    `sin alertas no se miden los campos de esa tabla: ` +
    `${JSON.stringify(vig.body).slice(0, 200)}`);
  alertas.forEach(anotar);

  const con = await call("POST", "/governance/integrations", { ...t, body: {
    code: "naviera-prueba", provider_name: "Naviera de Prueba",
    category: "carrier", base_url: "https://api.naviera.example" } });
  assert.equal(con.status, 201, JSON.stringify(con.body));
  anotar(con.body);

  const lista = await call("GET", "/governance/integrations", t);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  (Array.isArray(lista.body) ? lista.body : []).forEach(anotar);

  const dueños = await call("GET", "/governance/module-ownership", t);
  (Array.isArray(dueños.body) ? dueños.body : []).forEach(anotar);

  assert.ok(vistas.size > 20,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las ` +
    `rutas no devolvieron lo pedido y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("la gobernanza", faltan, "tests/pantalla-gobernanza.test.js"));
});

test("el conector guarda una REFERENCIA a la clave, no la clave", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/governance/integrations", { ...t, body: {
    code: "aduana-prueba", provider_name: "Aduana de Prueba",
    category: "customs" } });

  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.auth_mode, "api_key_reference",
    `el conector guarda una REFERENCIA, no el secreto. Es la regla del dueño ` +
    `—no poner credenciales en código— y el formulario de una integración es ` +
    `justo donde se rompe: ${JSON.stringify(r.body)}`);

  // Y la respuesta no trae ninguna columna que huela a secreto. Si alguien
  // agregara una, esto se pone rojo y hay que decidirlo a conciencia.
  for (const campo of Object.keys(r.body)) {
    assert.ok(!/key|secret|token|password/i.test(campo),
      `la respuesta del conector trae un campo "${campo}", que parece un ` +
      `secreto. Lo que se guarda es con quién se habla y por dónde`);
  }

  // La pantalla tampoco ofrece el campo: un formulario con una casilla para la
  // clave es una invitación a pegarla.
  const fs = require("node:fs");
  const src = fs.readFileSync(PANTALLA, "utf8");
  const codigo = src.replace(/\/\*[\s\S]*?\*\//g, " ")
                    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.ok(!/api_key|apiKey|"secret"|password/i.test(codigo),
    "la pantalla no puede tener un campo para la clave del proveedor");
});

test("la dirección del conector tiene que ser HTTPS, y lo exige el servidor", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/governance/integrations", { ...t, body: {
    code: "puerto-inseguro", provider_name: "Puerto Inseguro",
    category: "port", base_url: "http://api.puerto.example" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok(/HTTPS/i.test(String(r.body.error)),
    `el rechazo tiene que nombrar HTTPS: mandar credenciales por HTTP a un ` +
    `proveedor no se puede deshacer después. ${JSON.stringify(r.body)}`);

  // Y la guarda está en el SERVIDOR, no solo en la pantalla: si solo estuviera
  // en la pantalla, bastaría con llamar a la API para registrar un conector
  // por HTTP.
  const porHttps = await call("POST", "/governance/integrations", { ...t, body: {
    code: "puerto-seguro", provider_name: "Puerto Seguro",
    category: "port", base_url: "https://api.puerto.example" } });
  assert.equal(porHttps.status, 201, JSON.stringify(porHttps.body));
});

test("una categoría inventada se rechaza", async () => {
  const t = { token: JEFE.token };

  const r = await call("POST", "/governance/integrations", { ...t, body: {
    code: "categoria-rara", provider_name: "Proveedor Raro",
    category: "lo_que_sea" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  // La pantalla ofrece las cinco categorías en un desplegable y no un campo
  // libre, por esto: una sexta inventada da un rechazo que el formulario no
  // explicaba.
});

test("el barrido ESCALA y no cierra la tarea", async () => {
  const t = { token: JEFE.token };
  const id = tareaVencida("Revisar el manifiesto del contenedor");

  const antes = db.prepare("SELECT status FROM tasks WHERE id = ?").get(id).status;
  const r = await call("POST", "/governance/sweep", { ...t, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const despues = db.prepare("SELECT status FROM tasks WHERE id = ?").get(id).status;
  assert.equal(despues, antes,
    "el barrido pone el aviso donde se ve; NO cierra ni reasigna. Una " +
    "pantalla que dijera «resuelto» después de barrer describiría algo que " +
    "no pasó");

  const alerta = db.prepare(
    "SELECT * FROM operational_alerts WHERE task_id = ?").get(id);
  assert.ok(alerta, "y la alerta sí se creó");
  assert.equal(alerta.status, "open");
  assert.ok(alerta.recipient_role,
    "la alerta tiene que decir A QUIÉN le llega, o es un aviso sin destino");
});

test("barrer dos veces no duplica la alerta", async () => {
  const t = { token: JEFE.token };
  const id = tareaVencida("Firmar el acta de descargue");

  await call("POST", "/governance/sweep", { ...t, body: {} });
  await call("POST", "/governance/sweep", { ...t, body: {} });

  const cuantas = db.prepare(
    "SELECT COUNT(*) c FROM operational_alerts WHERE task_id = ?").get(id).c;
  assert.equal(cuantas, 1,
    "dos barridos de la misma tarea vencida son un doble clic, no dos " +
    "alertas: la clave única por tarea, nivel y tipo es la que lo impide");
});

});
