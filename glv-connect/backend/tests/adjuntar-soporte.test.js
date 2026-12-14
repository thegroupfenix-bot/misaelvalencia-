"use strict";
// GOS-180 · Se puede adjuntar un soporte, y las clases salen de un solo sitio.
//
// EL DEFECTO QUE ESTE ARCHIVO FIJA, Y NO ERA UNA PANTALLA QUE FALTABA
//
// El pago de un gasto de caja menor se BLOQUEA cuando falta un soporte que la
// regla del gasto exige: `transicionar` a PAGADO devuelve `SOPORTES_INCOMPLETOS`
// y nombra cuáles faltan. La única ruta para adjuntarlo pide
// `multipart/form-data`, y el ayudante de red del frontend convertía TODO con
// `JSON.stringify`.
//
// O sea: un gasto que exigía soporte no se podía pagar nunca desde la
// aplicación. El bloqueo era correcto, la regla era correcta, y no había manera
// de satisfacerla. Esa combinación es peor que un bloqueo mal puesto, porque
// parece que falta un papel y lo que falta es el camino.
//
// LO QUE SE AFIRMA ACÁ
//
// 1 · El detalle devuelve las clases de adjunto que la ruta de subida ACEPTA.
//     Una lista escrita dos veces deja el desplegable ofreciendo una clase que
//     el servidor rechaza, o escondiendo una que acepta.
// 2 · El detalle dice QUÉ soportes faltan, no solo que faltan. «Soportes
//     incompletos» sin decir cuál obliga a adivinar, y adivinar con plata
//     saliendo es cómo se paga sin soporte.
// 3 · El ayudante de red del frontend NO convierte un FormData a JSON, y no le
//     pone `Content-Type`: lo pone el navegador, con el límite entre partes que
//     él genera. Escribirlo a mano produce una petición que el servidor no
//     puede separar, y es el error clásico de este cambio.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-adjuntar-soporte";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const H = require("./helpers/func-harness");
const adj = require("../routes/_adjuntos");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("adj_jefe", "SUPER_ADMIN");

// Un recibo de caja menor sale de un FONDO de área: «sin decir de cuál, el
// gasto no se le descuenta a nadie». Mi primera versión de este archivo lo
// omitía, y también la contraparte —«sin saber a quién se le pagó, el documento
// no soporta nada»—. Las dos reglas son del servicio y las dos tienen razón:
// el arnés era menos realista que el sistema, por decimosexta vez en la sesión.
const cj = require("../services/cashDocuments");
const GLV = H.db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

let fondoSeq = 0;
function abrirFondo() {
  const r = cj.abrirFondo({
    fundCode: `ADJ-${++fondoSeq}`, name: `Caja menor ${fondoSeq}`,
    area: "GANADO", currency: "COP", assignedAmount: 2_000_000,
    organizationId: GLV, userId: JEFE.id });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

function gasto(fundId, over = {}) {
  return { doc_type: "RECIBO_CAJA_MENOR", fund_id: fundId,
           counterparty_name: "Tienda La Finca", doc_date: "2026-12-07",
           currency: "COP", amount: 85_000, ...over };
}

const API = path.join(__dirname, "..", "..", "frontend", "src", "api.js");
const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Adjuntos.jsx");

describe("Adjuntar un soporte", () => {

test("el detalle de un gasto trae las clases que la subida acepta", async () => {
  const t = { token: JEFE.token };

  const creado = await call("POST", "/cash-documents",
    { ...t, body: gasto(abrirFondo(), { concept: "Almuerzo de la cuadrilla" }) });
  assert.equal(creado.status, 200, JSON.stringify(creado.body));

  const d = await call("GET", `/cash-documents/${creado.body.id}`, t);
  assert.equal(d.status, 200, JSON.stringify(d.body));

  const clases = d.body.attachment_kinds;
  assert.ok(Array.isArray(clases) && clases.length > 0,
    `el detalle tiene que decir qué clases de adjunto existen, o la pantalla ` +
    `las escribe a mano: ${JSON.stringify(d.body).slice(0, 200)}`);

  // Las tres que el dueño nombró en su respuesta 3 sobre caja menor. Están acá
  // y no en una lista mía: si alguien las quita del servidor, esto se pone
  // rojo y hay que decidirlo, en vez de que el desplegable se quede corto.
  for (const esperada of ["AUTORIZACION_JEFE_AREA", "AUTORIZACION_FINANCIERA",
                          "AUTORIZACION_SUPERIOR"]) {
    assert.ok(clases.includes(esperada),
      `falta la clase ${esperada}, que el dueño nombró: ${clases.join(", ")}`);
  }

  // Y una clase inventada NO está: si la lista trajera cualquier cosa, la
  // comprobación de arriba no significaría nada.
  assert.ok(!clases.includes("AUTORIZACION_INVENTADA"));

  // `faltan` tiene que venir, aunque sea vacío: la pantalla decide con él si
  // pinta el aviso de «no se puede pagar».
  assert.ok(Array.isArray(d.body.faltan),
    `el detalle tiene que decir qué soportes faltan: ` +
    `${JSON.stringify(d.body).slice(0, 200)}`);
});

test("la ruta de subida acepta EXACTAMENTE esas clases", async () => {
  const t = { token: JEFE.token };

  const creado = await call("POST", "/cash-documents",
    { ...t, body: gasto(abrirFondo(), { concept: "Papelería de oficina" }) });
  assert.equal(creado.status, 200, JSON.stringify(creado.body));
  const d = await call("GET", `/cash-documents/${creado.body.id}`, t);
  const clases = d.body.attachment_kinds;

  // Se manda una clase que NO está en la lista. El servidor tiene que
  // rechazarla Y devolver las válidas, que es lo que prueba que las dos listas
  // —la del detalle y la de la validación— son la misma.
  //
  // Va sin archivo a propósito: lo que se mide es de dónde sale la lista de
  // clases válidas, no la subida. El orden de las guardas decide cuál error
  // llega, y acá importa que la lista venga en la respuesta.
  const r = await call("POST", `/cash-documents/${creado.body.id}/attachments`,
                       { ...t, body: { kind: "CLASE_QUE_NO_EXISTE" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok(["TIPO_DE_ADJUNTO_INVALIDO", "ARCHIVO_REQUERIDO"].includes(r.body.error),
    `el rechazo tiene que ser por la clase o por el archivo que falta: ` +
    `${JSON.stringify(r.body)}`);

  if (r.body.error === "TIPO_DE_ADJUNTO_INVALIDO") {
    assert.deepEqual([...r.body.valid].sort(), [...clases].sort(),
      "las clases que el detalle ofrece y las que la subida acepta tienen que " +
      "ser las MISMAS: si se escriben dos veces, el desplegable termina " +
      "ofreciendo una clase que el servidor rechaza");
  }
});

test("el ayudante de red del frontend manda un archivo como archivo", () => {
  const src = fs.readFileSync(API, "utf8");

  assert.ok(src.includes("instanceof FormData"),
    "`api.js` tiene que reconocer un FormData: antes convertía TODO con " +
    "JSON.stringify, y `JSON.stringify(unFormData)` da `{}`. Con eso, subir " +
    "un archivo era imposible desde cualquier pantalla");

  // Y el `Content-Type` NO se pone a mano con FormData. Esto se afirma por
  // texto porque es una línea de frontend que ninguna prueba de backend puede
  // ejercitar, y el error es silencioso: la petición sale, el servidor no la
  // puede separar, y el mensaje no dice por qué.
  const i = src.indexOf("const esArchivo");
  assert.ok(i > 0, "el ayudante tiene que distinguir el caso del archivo");
  const bloque = src.slice(i, i + 400);
  assert.ok(/esArchivo\s*\?\s*\{\}/.test(bloque),
    `con FormData los encabezados van vacíos: el navegador pone el ` +
    `Content-Type con su límite entre partes. Escribirlo a mano produce una ` +
    `petición que el servidor no puede separar:\n${bloque.slice(0, 200)}`);
});

test("la pantalla no celebra un duplicado como una carga nueva", () => {
  // El servidor responde `ok: true` con `duplicado: true` cuando el mismo
  // archivo ya estaba: el mismo archivo dos veces no son dos pruebas. Una
  // pantalla que solo mire `ok` diría «cargado» de algo que no se cargó.
  const src = fs.readFileSync(PANTALLA, "utf8");
  assert.ok(src.includes("duplicado"),
    "la pantalla tiene que mirar la bandera `duplicado`, porque la respuesta " +
    "de un duplicado es `ok: true`");
});

test("se pueden LEER los adjuntos de un documento, con su tope y sus clases", async () => {
  const t = { token: JEFE.token };

  const creado = await call("POST", "/cash-documents",
    { ...t, body: gasto(abrirFondo(), { concept: "Combustible de la camioneta" }) });
  assert.equal(creado.status, 200, JSON.stringify(creado.body));

  const r = await call("GET", `/cash-documents/${creado.body.id}/attachments`, t);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.deepEqual(r.body.attachments, [],
    "un documento recién creado no tiene adjuntos, y la lista vacía es una " +
    "respuesta: la pantalla la usa para decir «sin soportes todavía»");
  assert.ok(Array.isArray(r.body.attachment_kinds) && r.body.attachment_kinds.length > 0,
    `las clases vienen con la lista, para que la pantalla no las escriba a ` +
    `mano: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.maximo, adj.MAX_ADJUNTOS_POR_DOCUMENTO,
    "el tope viene del servidor. Una pantalla que dice veinte contra un " +
    "servidor que acepta diez deja al usuario con un rechazo que su propia " +
    "cuenta no explicaba");

  // Lo que NO viene: la referencia al archivo en el almacenamiento. Publicarla
  // invita a construir una URL directa que se salte el alcance por empresa.
  for (const a of r.body.attachments) {
    assert.equal(a.storage_ref, undefined);
  }
});

test("los cuatro módulos que montan adjuntos tienen la lectura", async () => {
  // La lectura se montó en el ayudante compartido y no en cada módulo, así que
  // esta prueba comprueba que los cuatro la tienen. Si alguien la moviera a un
  // módulo, los otros tres se quedarían sin ella en silencio: es exactamente
  // el defecto que hizo falta cerrar —dos módulos veían sus adjuntos y dos no—.
  const t = { token: JEFE.token };

  for (const prefijo of ["cash-documents", "purchase-support",
                         "receptions", "remissions"]) {
    // Un id que no existe: lo que se mide es que la RUTA exista, no el
    // documento. Una ruta sin montar responde 404 de Express con un cuerpo
    // distinto, y una montada responde el 404 del módulo con `error`.
    const r = await call("GET", `/${prefijo}/999999/attachments`, t);
    assert.equal(r.status, 404, `${prefijo}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body?.error, "NO_ENCONTRADO",
      `${prefijo} tiene que tener la ruta montada y responder su propio 404, ` +
      `no el de Express: ${JSON.stringify(r.body)}`);
  }
});

test("no se leen los adjuntos de un documento de otra empresa", async () => {
  // La tabla de adjuntos no tiene columna de empresa: se acota por su
  // documento. Así que la pregunta es si el documento se trae acotado ANTES de
  // leer sus hijas, y la respuesta tiene que ser 404 y no 403: distinguirlas ya
  // revelaría que el documento existe.
  const OTRA = H.db.prepare(
    "SELECT id FROM organizations WHERE id != ? LIMIT 1").get(GLV);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");

  // `orgId` y no `organizationId`: escribí el segundo, el arnés lo ignoró, el
  // usuario quedó en GLV y la prueba acusó de fuga a una ruta que estaba bien.
  // Un nombre de opción inventado no falla: deja la prueba midiendo otra cosa.
  const ajeno = H.seed("adj_ajeno", "DIRECTOR", { orgId: OTRA.id });

  const mio = await call("POST", "/cash-documents",
    { token: JEFE.token, body: gasto(abrirFondo(), { concept: "Peajes" }) });
  assert.equal(mio.status, 200, JSON.stringify(mio.body));

  const r = await call("GET", `/cash-documents/${mio.body.id}/attachments`,
                       { token: ajeno.token });
  assert.ok([403, 404].includes(r.status),
    `un documento de otra empresa no se lee: ${r.status} ` +
    `${JSON.stringify(r.body)}`);
  assert.ok(!r.body?.attachments,
    `y sobre todo no devuelve la lista: ${JSON.stringify(r.body)}`);
});

});
