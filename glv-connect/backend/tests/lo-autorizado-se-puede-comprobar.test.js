"use strict";
// GOS-342 · «Yo autoricé otra cosa»: la prueba documental no se podía pedir.
//
// DE DÓNDE SALIÓ
//
// Siguiendo el mismo frente del ciclo anterior —deshacer un hecho, el cuarto
// auditor que el dueño pidió— medí qué tablas guardan una HUELLA de su
// contenido y cuáles la verifican al leer. Siete tablas la guardan.
//
// LO QUE MI DETECTOR DIJO Y ERA FALSO, otra vez
//
// Acusó a tres de no verificarla: `authorization_requests`,
// `supplier_applications` y `quote_leads`. Al mirarlas a mano, dos SÍ la
// consultan —los dos formularios web la usan como clave de CONFLICTO: si llega
// el mismo código con otro contenido, responden 409— y mi detector buscaba el
// patrón de un sello de integridad, no el de una clave de duplicado. Séptimo
// detector mío equivocado en el día, y es la misma forma siempre: el detector
// supone la manera en que el código resuelve algo.
//
// EL HALLAZGO, el único real de los tres
//
// `authority.verifyPayload` existe, está probado, tiene ruta
// —`POST /authority/requests/:id/verify`— y **ninguna pantalla lo llamaba**. Su
// propio comentario dice para qué está:
//
//     La disputa clásica es "yo autoricé otra cosa". Se resuelve comparando el
//     hash de lo que se aprobó contra lo que se fue a ejecutar.
//
// O sea: la prueba documental que resuelve esa disputa estaba construida y no
// se podía pedir desde la aplicación. Es la clase de GOS-48 —un control
// correcto que nadie invoca— y acá la mitad que faltaba era la pantalla.
//
// LO QUE NO SE HIZO, Y POR QUÉ
//
// No se cableó antes de ejecutar. Decidir QUÉ operaciones exigen autorización
// previa —qué monto, qué módulo, qué cargo— es regla del negocio y no se
// inventa. Lo que sí se puede sin decidir nada es que una persona pueda pedir
// la comprobación, que es exactamente para lo que el servicio se escribió.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1 · Que la comprobación distinga las TRES respuestas que importan: coincide,
//     contenido alterado, y solicitud no autorizada todavía.
// 2 · Que una solicitud de otra empresa responda NOT_FOUND: la huella del
//     contenido de una autorización ajena no se comprueba desde fuera.
// 3 · Que la pantalla llame la ruta y NO reacomode el contenido antes de
//     mandarlo.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-verificar-payload";

const H = require("./helpers/func-harness");
const { sinComentarios: quitar } = require("./helpers/fuente");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Autoridad.jsx");

const CONTENIDO = { concepto: "Anticipo a transportador", monto_minor: 600000000,
                    moneda: "COP", operacion: "OP-2026-0041" };

function huellaDe(payload) {
  return require("node:crypto").createHash("sha256")
    .update(JSON.stringify(payload)).digest("hex");
}

// Las obligatorias de `authorization_requests` se leyeron del esquema y no de
// memoria: mi primer intento puso cinco columnas y faltaban `request_code`,
// `request_kind`, `scope`, `description`, `origin`, `requested_by` y
// `requested_at`. La prueba falló nombrando la primera, que es lo que un NOT
// NULL sirve para hacer.
let seq = 0;
let solicitante = null;
function insertar({ status, orgId = H.GLV, payload = null, hash = null, autor = null }) {
  seq += 1;
  // `requested_by` también es obligatoria, y con razón: una solicitud de
  // autorización sin autor no se le puede reclamar a nadie. Se siembra una vez.
  if (autor == null) {
    solicitante = solicitante ?? H.seed("gos342_pide", "AGENTE").id;
    autor = solicitante;
  }
  return H.db.prepare(`INSERT INTO authorization_requests
      (request_code, subject, request_kind, scope, description, origin,
       requested_by, requested_at, status, amount_minor, currency,
       payload_json, payload_hash, organization_id)
      VALUES (?, 'Anticipo a transportador', 'PAGO', 'OPERACION',
              'Anticipo de combustible y peajes', 'MANUAL',
              ?, '2026-12-13', ?, ?, 'COP', ?, ?, ?)`)
    .run(`AUT-GOS342-${seq}`, autor, status,
         payload?.monto_minor ?? 100,
         payload ? JSON.stringify(payload) : null, hash, orgId)
    .lastInsertRowid;
}

// Una solicitud ya autorizada, sembrada con su contenido congelado. Se escribe
// directo porque lo que se mide es la COMPROBACIÓN, no el camino de aprobación
// —que tiene sus propias pruebas en authority.test.js—.
function solicitudAutorizada(orgId = H.GLV, payload = CONTENIDO) {
  return insertar({ status: "AUTORIZADA", orgId, payload,
                    hash: huellaDe(payload) });
}

test("ESTE es el defecto: la comprobación existía y no se podía pedir", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos342_a", "SUPER_ADMIN");
    const id = solicitudAutorizada();

    const igual = await pedir("POST", `/authority/requests/${id}/verify`,
      { token: jefe.token, body: { payload: CONTENIDO } });
    assert.ok(igual.status < 400, JSON.stringify(igual.body));
    assert.equal(igual.body.ok, true,
      "el mismo contenido tiene que coincidir, o la comprobación no sirve para " +
      "defender nada");

    // Un peso de más en el monto: la disputa real.
    const alterado = { ...CONTENIDO, monto_minor: CONTENIDO.monto_minor + 100 };
    const r = await pedir("POST", `/authority/requests/${id}/verify`,
      { token: jefe.token, body: { payload: alterado } });
    assert.equal(r.body.ok, false);
    assert.equal(r.body.error, "CONTENIDO_ALTERADO");
    assert.match(String(r.body.detail), /no es lo que se autorizó/,
      "el motivo tiene que decirlo en palabras: un código solo no se le " +
      "muestra a quien discute el monto");
  } finally { server.close(); }
});

test("una solicitud que NO está autorizada se distingue de una alterada", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos342_b", "SUPER_ADMIN");
    const id = insertar({ status: "PENDIENTE", payload: CONTENIDO,
                          hash: huellaDe(CONTENIDO) });

    const r = await pedir("POST", `/authority/requests/${id}/verify`,
      { token: jefe.token, body: { payload: CONTENIDO } });
    assert.equal(r.body.ok, false);
    assert.equal(r.body.error, "NO_AUTORIZADA",
      "el contenido COINCIDE pero la solicitud no está aprobada: confundir " +
      "los dos casos diría «alterado» sobre algo intacto, y quien lo lea " +
      "buscaría una manipulación que no hubo");
    assert.equal(r.body.status, "PENDIENTE",
      "y dice en qué estado está, que es lo que hay que resolver");
  } finally { server.close(); }
});

test("una solicitud sin contenido congelado lo DICE en vez de pasar", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const jefe = H.seed("gos342_c", "SUPER_ADMIN");
    const id = insertar({ status: "AUTORIZADA" });  // sin payload ni huella

    const r = await pedir("POST", `/authority/requests/${id}/verify`,
      { token: jefe.token, body: { payload: CONTENIDO } });
    assert.equal(r.body.error, "SIN_CONTENIDO_CONGELADO",
      "sin huella guardada NO hay contra qué comparar, y responder «coincide» " +
      "sería firmar una comprobación que no se hizo");
    assert.match(String(r.body.detail), /no hay contra qué comparar/);
  } finally { server.close(); }
});

test("la autorización de otra empresa no se comprueba desde fuera", async () => {
  const { server, base } = await H.start(H.makeApp());
  const pedir = H.client(base);
  try {
    const otra = H.makeOrg("GOS342X", "Otra del grupo");
    const ajena = solicitudAutorizada(otra);
    const jefe = H.seed("gos342_d", "SUPER_ADMIN");

    const r = await pedir("POST", `/authority/requests/${ajena}/verify`,
      { token: jefe.token, body: { payload: CONTENIDO } });
    assert.equal(r.body.error, "NOT_FOUND",
      "404 y no «alterado»: responder sobre el contenido de una autorización " +
      "ajena ya dice si acertó el monto, que es una forma de adivinarlo");
  } finally { server.close(); }
});

test("la pantalla llama la ruta y NO reacomoda el contenido", () => {
  const p = quitar(fs.readFileSync(PANTALLA, "utf8"));

  const i = p.indexOf("function Comprobar()");
  assert.ok(i > 0,
    "no existe la pantalla de comprobación: la ruta seguiría sin camino y la " +
    "prueba documental que resuelve «yo autoricé otra cosa» no se podría pedir");
  assert.match(p, /\{ k: "comprobar", t: "Comprobar lo autorizado", C: Comprobar \}/,
    "la pestaña existe y nadie la monta: una pantalla que no se pinta es igual " +
    "a una que no existe");

  const bloque = p.slice(i, p.indexOf("\nconst PESTANAS", i));
  assert.match(bloque, /apiFetch\(`\/authority\/requests\/\$\{Number\(id\)\}\/verify`/,
    "la pantalla no llama la ruta de comprobación");

  // El contenido se manda TAL CUAL. `JSON.parse` y nada más: reordenar claves,
  // quitar espacios o recomponer el objeto cambiaría la huella y la respuesta
  // diría «alterado» sobre algo idéntico. Una comprobación que da falsos
  // positivos deja de usarse en una semana.
  assert.match(bloque, /payload = JSON\.parse\(texto\)/,
    "el contenido tiene que ir tal cual se pegó");
  assert.doesNotMatch(bloque, /JSON\.stringify\(JSON\.parse/,
    "recomponer el JSON antes de mandarlo cambia la huella y la comprobación " +
    "diría «alterado» sobre algo idéntico");

  // Y un JSON roto no se manda: el servidor calcularía la huella de un texto
  // malo y respondería «alterado», que es la respuesta equivocada a un
  // problema de copiado.
  // ANCLADO A LA RAMA DEL `catch`, no al nombre suelto. Buscar `setMalFormado`
  // a secas pasaba verde con el sabotaje puesto, porque la función lo llama DOS
  // veces —`setMalFormado(null)` al empezar y `setMalFormado(e.message)` en el
  // catch— y quitar la segunda dejaba la primera para que la prueba la
  // encontrara. Es la trampa del nombre que sobrevive en otro sitio, por
  // decimoquinta vez en esta sesión.
  assert.match(bloque, /catch \(e\) \{[\s\S]{0,400}setMalFormado\(e\.message\);[\s\S]{0,200}return/,
    "un contenido ilegible tiene que detenerse en la pantalla, decir que es " +
    "del copiado y NO mandarse: si se manda, el servidor calcula la huella de " +
    "un texto roto y responde «alterado», que es la respuesta equivocada");
});
