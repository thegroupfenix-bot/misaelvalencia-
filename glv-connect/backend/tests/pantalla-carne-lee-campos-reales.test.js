"use strict";
// GOS-172 · La pantalla de exportación de carne lee campos reales, y separa los
// DOS «no» de la liberación.
//
// LO QUE MÁS IMPORTA DE ESTE ARCHIVO
//
// `release` puede contestar «no» por dos razones distintas:
//
//   EMBARQUE_BLOQUEADO    falta un certificado o hay una incompatibilidad
//   CERTIFICA_Y_LIBERA    quien cargó el certificado no puede liberar
//
// La primera se arregla consiguiendo un papel. La segunda NO se arregla con
// ningún papel: la tiene que liberar otra persona. Si la pantalla las pintara
// igual, mandaría a buscar un documento cuando lo que hace falta es un
// compañero, y al contrario.
//
// Esta prueba provoca las dos y afirma que vienen con códigos distintos, porque
// es de lo único que la pantalla puede fiarse para distinguirlas.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-carne";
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

// Dos personas: una certifica y otra libera. Es lo que la segregación exige, y
// con un solo usuario la prueba no podría medirla.
const QUIEN_CERTIFICA = H.seed("carne_cert", "DIRECTOR");
const QUIEN_LIBERA = H.seed("carne_lib", "DIRECTOR");

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "ExportacionCarne.jsx");

// `r` es el resultado de evaluar o liberar, `c` un certificado del lote,
// `q` un requisito del destino, `b` un bloqueo, `w` un aviso, `s` un esquema,
// `p` un producto. `e` no va: el ayudante lo rechaza.
const RECORRE = ["r", "c", "q", "b", "w", "s", "p", "sod"];

const PROPIOS = [
  "datos", "error", "products", "schemes", "bodies", "certificates", "ok",
  // Objetos anidados que la pantalla lee por su nombre: se miden aparte.
  "product", "blocking", "warnings", "requirements", "valid",
];

describe("La pantalla de carne lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 15,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: QUIEN_CERTIFICA.token };
  const { anotar, vistas } = C.anotador();

  const cat = await call("GET", "/meat-export/catalog", t);
  (cat.body.products || []).forEach(anotar);
  const esq = await call("GET", "/meat-export/schemes", t);
  const esquemas = esq.body.schemes || [];
  esquemas.forEach(anotar);
  const ent = await call("GET", "/meat-export/bodies", t);
  (ent.body.bodies || []).forEach(anotar);

  // Un certificado cargado por la ruta.
  const porLote = esquemas.find(x => x.binds_at === "LOTE") || esquemas[0];
  assert.ok(porLote, "hace falta un esquema sembrado");
  const LOTE = `LOTE-CARNE-${Date.now()}`;
  const cert = await call("POST", "/meat-export/certificates", { ...t, body: {
    lotCode: LOTE, scheme: porLote.scheme_code,
    certificateNumber: "CERT-0001", issuedAt: "2026-01-01",
    validUntil: "2030-12-31", species: "BOVINO", quantityKg: 25000 } });
  assert.equal(cert.status, 200, JSON.stringify(cert.body));
  anotar(cert.body);

  const delLote = await call("GET",
    `/meat-export/lots/${encodeURIComponent(LOTE)}/certificates`, t);
  (delLote.body.certificates || []).forEach(anotar);

  // Evaluar: un destino que exige certificación, para que vengan bloqueos Y
  // requisitos. Si solo se probara un embarque sin bloqueos, los campos del
  // «no» quedarían sin medir y son los que la pantalla lista.
  const evalua = await call("POST", "/meat-export/evaluate", { ...t, body: {
    destination: "CN", species: "BOVINO", thermal: "CONGELADO",
    lotCode: LOTE, transitDays: 35 } });
  assert.equal(evalua.status, 200,
    "evaluar contesta 200 incluso cuando bloquea: es una consulta, no una " +
    `acción — ${JSON.stringify(evalua.body).slice(0, 200)}`);
  anotar(evalua.body);
  (evalua.body.blocking || []).forEach(anotar);
  (evalua.body.warnings || []).forEach(anotar);
  (evalua.body.requirements || []).forEach(anotar);
  anotar(evalua.body.product);

  // UNA LIBERACIÓN EXITOSA, que es el único sitio donde aparece
  // `sod_override`. Sin esto salía marcado como campo inexistente, y es
  // precisamente el campo que la pantalla muestra en amarillo: un superusuario
  // SÍ puede liberar lo que él mismo certificó, y queda registrado.
  //
  // Hacen falta dos cosas a la vez: un destino SIN requisitos —para que el
  // embarque no esté bloqueado— y un superusuario que haya certificado el
  // lote. Con cualquiera de las dos sola no se llega a este camino.
  const JEFE = H.seed("carne_super", "SUPER_ADMIN");
  const LOTE_LIBRE = `LOTE-LIBRE-${Date.now()}`;
  const certJefe = await call("POST", "/meat-export/certificates",
    { token: JEFE.token, body: {
      lotCode: LOTE_LIBRE, scheme: porLote.scheme_code, species: "BOVINO" } });
  assert.equal(certJefe.status, 200, JSON.stringify(certJefe.body));

  const liberado = await call("POST", "/meat-export/release",
    { token: JEFE.token, body: {
      // Un destino sin requisitos sembrados: el embarque no tiene qué
      // bloquearlo, así que lo único que queda en juego es la segregación.
      destination: "ZZ", species: "BOVINO", thermal: "CONGELADO",
      lotCode: LOTE_LIBRE } });
  assert.equal(liberado.status, 200,
    `con un destino sin requisitos el embarque no está bloqueado: ` +
    JSON.stringify(liberado.body).slice(0, 250));
  assert.equal(liberado.body.sod_override, "SUPER_ADMIN",
    "y queda registrado que lo liberó quien lo certificó, por su nivel: es " +
    "lo que la pantalla muestra en amarillo para que no se entere en una " +
    "auditoría");
  assert.equal(liberado.body.released, true);
  anotar(liberado.body);

  assert.ok(vistas.size > 25,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron lo creado y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("exportación de carne", faltan,
              "tests/pantalla-carne-lee-campos-reales.test.js"));
});

test("evaluar devuelve TODOS los bloqueos, no el primero", async () => {
  // El servidor lo hace a propósito y su comentario lo dice: «quien pregunta
  // necesita ver todos los bloqueos a la vez, no el primero que aparezca». Un
  // embarque al que le faltan tres papeles se resuelve una vez, no en tres
  // viajes, y la pantalla los lista todos porque vienen todos.
  const r = await call("POST", "/meat-export/evaluate",
    { token: QUIEN_CERTIFICA.token, body: {
      destination: "CN", species: "BOVINO", thermal: "REFRIGERADO",
      transitDays: 90 } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, false,
    `con 90 días de tránsito en refrigerado y sin planta ni lote tiene que ` +
    `bloquear: ${JSON.stringify(r.body).slice(0, 250)}`);
  assert.ok(Array.isArray(r.body.blocking) && r.body.blocking.length >= 2,
    `tienen que venir VARIOS bloqueos, no uno: ` +
    JSON.stringify(r.body.blocking));
  for (const b of r.body.blocking) {
    assert.ok(b.code, `cada bloqueo trae su código: ${JSON.stringify(b)}`);
    assert.ok(b.detail,
      `y su explicación en palabras, que es lo que la pantalla lista: ` +
      JSON.stringify(b));
  }
});

test("los DOS «no» de la liberación vienen con códigos distintos", async () => {
  // La afirmación que justifica el archivo.
  const LOTE = `LOTE-SOD-${Date.now()}`;
  const esq = await call("GET", "/meat-export/schemes",
                         { token: QUIEN_CERTIFICA.token });
  const porLote = (esq.body.schemes || []).find(x => x.binds_at === "LOTE")
               || (esq.body.schemes || [])[0];

  // QUIEN_CERTIFICA carga el certificado.
  const cert = await call("POST", "/meat-export/certificates",
    { token: QUIEN_CERTIFICA.token, body: {
      lotCode: LOTE, scheme: porLote.scheme_code, species: "BOVINO" } });
  assert.equal(cert.status, 200, JSON.stringify(cert.body));

  // 1 · El MISMO que certificó intenta liberar: CERTIFICA_Y_LIBERA.
  const propio = await call("POST", "/meat-export/release",
    { token: QUIEN_CERTIFICA.token, body: {
      destination: "CN", species: "BOVINO", thermal: "CONGELADO",
      lotCode: LOTE } });
  assert.equal(propio.status, 409, JSON.stringify(propio.body));
  assert.equal(propio.body.error, "CERTIFICA_Y_LIBERA",
    `el «no» de la segregación tiene su propio código, y es de lo único que ` +
    `la pantalla puede fiarse para no mandar a buscar un papel: ` +
    JSON.stringify(propio.body));
  assert.ok(Array.isArray(propio.body.schemes) && propio.body.schemes.length > 0,
    "y dice QUÉ esquemas certificó esa persona");
  assert.ok(propio.body.detail, "con su explicación en palabras");

  // 2 · OTRA persona intenta liberar el mismo embarque, al que le falta
  //     certificación: EMBARQUE_BLOQUEADO. Otro código, otro problema.
  const ajeno = await call("POST", "/meat-export/release",
    { token: QUIEN_LIBERA.token, body: {
      destination: "CN", species: "BOVINO", thermal: "CONGELADO",
      lotCode: LOTE } });
  assert.equal(ajeno.status, 409, JSON.stringify(ajeno.body));
  assert.equal(ajeno.body.error, "EMBARQUE_BLOQUEADO",
    `para OTRA persona el problema es el embarque, no quién libera: ` +
    JSON.stringify(ajeno.body).slice(0, 250));
  assert.ok(Array.isArray(ajeno.body.blocking) && ajeno.body.blocking.length > 0,
    "y viene con la lista de bloqueos, que es lo que hay que resolver");

  assert.notEqual(propio.body.error, ajeno.body.error,
    "los dos «no» NO pueden tener el mismo código: la pantalla los pinta " +
    "distinto porque se arreglan de formas distintas");
});

test("un error de DATO no es ninguno de los dos «no»", async () => {
  // El tercer caso, y el que mi primera versión de la pantalla confundía: un
  // destino que no existe o una especie desconocida se arregla en el
  // formulario. Yo trataba como segregación todo lo que no fuera
  // EMBARQUE_BLOQUEADO, así que esto habría caído en la tarjeta que dice
  // «usted cargó el certificado de este lote» —y habría mandado a buscar otra
  // persona cuando lo que había que corregir era una casilla—.
  const r = await call("POST", "/meat-export/evaluate",
    { token: QUIEN_LIBERA.token, body: {
      destination: "CN", species: "UNICORNIO", thermal: "CONGELADO" } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "ESPECIE_DESCONOCIDA");
  assert.ok(Array.isArray(r.body.valid) && r.body.valid.length > 0,
    "y trae la lista de especies válidas, que la pantalla muestra para que " +
    "quien se equivocó sepa qué escribir");
  assert.ok(db.prepare("SELECT COUNT(*) c FROM lot_certificates").get().c >= 0);
});

});
