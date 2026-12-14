"use strict";
// Defecto 55 · La huella del documento existía y NADIE la comparaba.
//
// EL DEFECTO
//
// `payload_hash` está para poder demostrar que lo guardado es lo que se envió a
// la DIAN. Se calculaba al crear el documento y ahí se quedaba. Si el contenido
// cambiaba después —por SQL, por una corrección a mano, por un endpoint
// futuro— la huella seguía siendo la del contenido viejo, y NINGUNA consulta la
// comparaba con nada.
//
// Era un campo que se llamaba integridad. Tener el mecanismo y no consultarlo
// es peor que no tenerlo: el nombre del campo convence a quien lo lee de que
// alguien está mirando.
//
// POR QUÉ LA VERIFICACIÓN VA EN `GET /einvoicing/:id` Y NO EN UNA RUTA APARTE
//
// Una ruta aparte hay que acordarse de llamarla. La consulta del documento se
// llama siempre, así que la respuesta llega sin que nadie la pida: es la única
// forma de que un documento alterado se note sin que haya que sospechar
// primero.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-fe-integridad";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const db = require("../db/database");
const fe = require("../services/einvoicing");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/einvoicing", require("../routes/einvoicing"));

describe("Integridad del documento electrónico", () => {

let server, base, ADMIN;

const LINEA = { description: "Urea granular", quantity: 1000, uom: "TM",
                unit_price: 2000000, tax_rate: 0 };

const mkDoc = (over = {}) => fe.createDocument({
  clientName: "Agro Caribe SAS", clientNit: "900123456",
  issueDate: "2026-12-06", lines: [LINEA], ...over });

before(() => new Promise(r => {
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES ('fe_int',?,'SUPER_ADMIN','Integridad','fe_int@t.glv',1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`)
    .run(bcrypt.hashSync("x", 10)).lastInsertRowid;
  ADMIN = jwt.sign({ id, username: "fe_int", role: "SUPER_ADMIN" },
                   process.env.JWT_SECRET, { expiresIn: "1h" });
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function get(path) {
  const res = await fetch(`${base}${path}`, { headers: { Cookie: `glv_token=${ADMIN}` } });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

// ─── El documento intacto ───────────────────────────────────────────────────

test("un documento sin tocar dice que su huella CUADRA", async () => {
  // La mitad que más importa de una alarma es que NO salte cuando no debe. Si
  // la huella recalculada no coincidiera con la guardada en el caso normal,
  // todo documento aparecería alterado y la gente aprendería a ignorar el
  // aviso en una semana.
  const d = mkDoc();
  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.integridad.estado, "CUADRA");
  assert.equal(r.body.integridad.cuadra, true);
});

// ─── GOS-113 · EL CAMINO REAL: UNA LÍNEA SIN UNIDAD ────────────────────────
//
// La prueba de arriba pasaba desde el primer día y la del defecto 55 seguía
// saltada, así que nadie notó esto: la de arriba manda `uom: "TM"` escrito a
// mano, y el formulario NO manda unidad.
//
// La huella se resumía sobre las líneas CALCULADAS y el INSERT aplicaba
// `l.uom || "TM"`. Una línea sin unidad se resumía con `null` y se guardaba
// con `"TM"`, así que TODA factura creada por el camino real nacía acusada de
// ALTERADO. Un mecanismo de integridad que acusa a todos es un mecanismo
// apagado.
//
// Ahora la huella se resume sobre las filas guardadas, que es lo mismo que se
// verifica. Esta prueba defiende el camino que la otra no tocaba.
test("un documento creado SIN unidad en la línea también CUADRA", async () => {
  const d = fe.createDocument({
    clientName: "Sin Unidad SAS", clientNit: "900123457",
    issueDate: "2026-12-06",
    // Sin `uom` y sin `tax_rate`: tal como llega del formulario.
    lines: [{ description: "Urea granular", quantity: 10, unit_price: 1800000 }] });
  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.integridad.estado, "CUADRA",
    `la unidad la pone el INSERT por omisión, y la huella tiene que resumir lo ` +
    `GUARDADO: ${JSON.stringify(r.body.integridad)}`);
  // Y la unidad quedó puesta de verdad, para que la prueba no pase porque el
  // valor por omisión desapareció.
  assert.equal(r.body.lines[0].uom, "TM");
});

test("la huella guardada es la de las filas de la base, no la del cálculo", () => {
  // La mitad que fija el POR QUÉ: si alguien volviera a resumir el cálculo, la
  // prueba de arriba podría seguir pasando por casualidad el día que el INSERT
  // deje de poner un valor por omisión. Esto compara contra la base.
  const d = fe.createDocument({
    clientName: "Huella De La Base SAS", clientNit: "900123458",
    issueDate: "2026-12-06",
    lines: [{ description: "Urea", quantity: 3, unit_price: 1000000 }] });
  const doc = db.prepare("SELECT * FROM fe_documents WHERE id = ?").get(d.id);
  const lines = db.prepare(
    "SELECT * FROM fe_document_lines WHERE document_id = ? ORDER BY sequence").all(d.id);
  assert.equal(doc.payload_hash, fe.payloadHash({ ...doc, lines }));
});

// ─── El documento alterado ──────────────────────────────────────────────────

test("cambiar el total por SQL hace que la huella NO cuadre", async () => {
  // El caso del defecto: una corrección a mano en la base. Antes el documento
  // seguía devolviéndose como cualquier otro, con la huella del contenido viejo
  // al lado del contenido nuevo, y nada las comparaba.
  const d = mkDoc();
  db.prepare("UPDATE fe_documents SET total = total + 1000000 WHERE id = ?").run(d.id);

  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.body.integridad.estado, "ALTERADO");
  assert.equal(r.body.integridad.cuadra, false);
  assert.equal(r.body.integridad.huella_guardada, d.payload_hash);
  assert.notEqual(r.body.integridad.huella_actual, d.payload_hash);
  assert.match(r.body.integridad.detail, /cambió después/);
});

test("cambiar una LÍNEA también se detecta, no solo la cabecera", async () => {
  // La huella cubre las líneas, y es donde está el dinero: el total de la
  // cabecera puede quedar igual mientras una cantidad cambia. Si solo se
  // verificara la cabecera, la alteración más rentable pasaría limpia.
  const d = mkDoc();
  db.prepare("UPDATE fe_document_lines SET quantity = 5000 WHERE document_id = ?").run(d.id);

  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.body.integridad.cuadra, false);
});

test("cambiar la fecha de emisión se detecta", async () => {
  const d = mkDoc();
  db.prepare("UPDATE fe_documents SET issue_date = '2026-01-01' WHERE id = ?").run(d.id);
  assert.equal((await get(`/einvoicing/${d.id}`)).body.integridad.cuadra, false);
});

test("cambiar el NIT del cliente se detecta", async () => {
  const d = mkDoc();
  db.prepare("UPDATE fe_documents SET client_nit = '800999888' WHERE id = ?").run(d.id);
  assert.equal((await get(`/einvoicing/${d.id}`)).body.integridad.cuadra, false);
});

// ─── Lo que el mecanismo NO cubre, dicho en voz alta ────────────────────────

test("sin huella guardada no dice que cuadre NI que no: dice que no sabe", async () => {
  // Confundir «no sé» con «está bien» es justo lo peligroso, y hay documentos
  // reales sin huella: los creados antes de que el campo existiera. Devolver
  // `cuadra: false` los marcaría a todos como alterados; devolver `true` sería
  // una mentira. El tercer estado es el único honesto.
  const d = mkDoc();
  db.prepare("UPDATE fe_documents SET payload_hash = NULL WHERE id = ?").run(d.id);

  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.body.integridad.estado, "SIN_HUELLA");
  assert.equal(r.body.integridad.cuadra, null);
  assert.match(r.body.integridad.detail, /No quiere decir que el contenido esté intacto/);
});

test("una huella de la versión anterior dice NO VERIFICABLE, no ALTERADO", async () => {
  // EL DEFECTO DENTRO DEL DEFECTO
  //
  // La auditoría decía que la huella se calculaba y nadie la comparaba. Al
  // escribir la comparación salió que la huella NO ERA REPRODUCIBLE: se
  // resumían las líneas CALCULADAS al crear, y al verificar hay que resumir las
  // filas GUARDADAS, que traen además `id` y `document_id`. Un documento
  // intacto daba «alterado». Lo encontró la primera prueba de este archivo.
  //
  // Cambiar la forma de la huella arregla eso, y crea un problema nuevo: todos
  // los documentos anteriores dirían «ALTERADO» sin que nadie los hubiera
  // tocado. Un mecanismo de integridad que acusa en falso se desactiva en una
  // semana, y entonces no queda ni el mecanismo ni la confianza.
  //
  // De ahí la versión del algoritmo: la huella vieja no se compara, se declara
  // no verificable. No se le absuelve ni se le acusa.
  const d = mkDoc();
  db.prepare("UPDATE fe_documents SET payload_hash_algo = NULL WHERE id = ?").run(d.id);

  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.body.integridad.estado, "NO_VERIFICABLE");
  assert.equal(r.body.integridad.cuadra, null, "ni true ni false: no se sabe");
  assert.equal(r.body.integridad.algoritmo_guardado, "v1");
  assert.match(r.body.integridad.detail, /tampoco se le acusa/);
});

test("GOS-93: la huella v2 tampoco se acusa, y el vencimiento sí entra en la v3", async () => {
  // La versión del algoritmo subió a v3 porque la fecha de vencimiento entró
  // en el contenido resumido. Esta prueba vigila las DOS mitades de ese cambio.
  //
  // UNA · El documento emitido antes del cambio dice «no verificable». Es el
  // mismo cuidado que la prueba de arriba, pero sobre la versión concreta que
  // ESTE cambio deja atrás: aquella pinta el caso general con `NULL`, y un
  // documento real de ayer tiene "v2" escrito, no nulo. Si alguien subiera la
  // versión sin mirar, acusaría de alterados a todos los documentos ya
  // emitidos, que es lo contrario de lo que un control de integridad debe
  // hacer.
  const viejo = mkDoc();
  db.prepare("UPDATE fe_documents SET payload_hash_algo = 'v2' WHERE id = ?").run(viejo.id);
  const rv = await get(`/einvoicing/${viejo.id}`);
  assert.equal(rv.body.integridad.estado, "NO_VERIFICABLE");
  assert.equal(rv.body.integridad.cuadra, null);
  assert.equal(rv.body.integridad.algoritmo_guardado, "v2");

  // DOS · Y la huella nueva VIGILA el vencimiento de verdad. Sin esto la
  // versión habría subido por nada: alguien podría cambiar por SQL el plazo de
  // una factura emitida —lo que el cliente debe y cuándo— y la integridad
  // seguiría diciendo que cuadra.
  const d = mkDoc();
  const antes = await get(`/einvoicing/${d.id}`);
  assert.equal(antes.body.integridad.estado, "CUADRA",
    "recién creado tiene que cuadrar, o la prueba de abajo no mide nada");

  db.prepare("UPDATE fe_documents SET due_date = '2099-01-01' WHERE id = ?").run(d.id);
  const despues = await get(`/einvoicing/${d.id}`);
  assert.equal(despues.body.integridad.estado, "ALTERADO");
  assert.equal(despues.body.integridad.cuadra, false);
});

test("la huella se reproduce igual desde el cálculo y desde la base", async () => {
  // La prueba de la causa, no del síntoma. Si esto se rompiera, volvería el
  // defecto: el documento intacto acusado de alterado.
  const d = mkDoc();
  const doc = db.prepare("SELECT * FROM fe_documents WHERE id = ?").get(d.id);
  const lineas = db.prepare(
    "SELECT * FROM fe_document_lines WHERE document_id = ? ORDER BY sequence").all(d.id);

  assert.equal(fe.payloadHash({ ...doc, lines: lineas }), d.payload_hash,
    "las filas guardadas tienen que dar la misma huella que las líneas calculadas");

  // Y el orden de las líneas no la cambia: la consulta las trae por `sequence`
  // y el cálculo en el orden del formulario. Si coincidieran por casualidad,
  // dejarían de coincidir el día que alguien cambie un ORDER BY.
  assert.equal(fe.payloadHash({ ...doc, lines: [...lineas].reverse() }), d.payload_hash);
});

test("la verificación no estorba: el documento y sus líneas siguen llegando", async () => {
  // Una guarda nueva que rompe la respuesta es peor que el defecto. Lo que
  // consumía esta ruta antes tiene que seguir funcionando igual.
  const d = mkDoc({ resolutionId: null });
  const r = await get(`/einvoicing/${d.id}`);
  assert.equal(r.body.document.client_name, "Agro Caribe SAS");
  assert.equal(r.body.lines.length, 1);
  assert.ok(Array.isArray(r.body.events));
});

test("un documento que no existe sigue dando 404 y no un veredicto de integridad", async () => {
  const r = await get("/einvoicing/999999");
  assert.equal(r.status, 404);
  assert.equal(r.body.integridad, undefined);
});

});
