"use strict";
// GOS-169 · La pantalla de autoridades lee campos reales, y convierte bien el techo.
//
// LA AFIRMACIÓN QUE MÁS VALE DE ESTE ARCHIVO
//
// El servidor recibe el techo de autoridad en UNIDADES MENORES. El peso
// colombiano usa dos decimales internos, así que un techo de un millón de pesos
// son cien millones de unidades menores.
//
// Equivocarse en ese factor pone un techo CIEN VECES mayor o menor que el que
// alguien quiso, y nadie lo nota: la fila se guarda, la pantalla la muestra con
// el mismo factor equivocado y queda coherente consigo misma. El único sitio
// donde se descubre es el día que alguien aprueba un pago que no debía, o no
// puede aprobar uno que sí.
//
// Por eso esta prueba no comprueba solo que los campos existan: comprueba que
// la conversión de la pantalla y la lectura del servidor den EL MISMO DINERO.
//
// LA REGLA DE «LEE CAMPOS REALES» VIVE EN EL AYUDANTE
//
// `tests/helpers/campos-de-pantalla.js`, compartido desde GOS-163. Acá quedan
// solo las fixtures, que es lo único que no se puede unificar.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-autoridad";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const H = require("./helpers/func-harness");
const C = require("./helpers/campos-de-pantalla");
const db = H.db;
const M = require("../services/money");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const GLV = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const JEFE = H.seed("aut_jefe", "SUPER_ADMIN");
const SUBALTERNO = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('aut_sub','x','DIRECTOR','Subalterno','s@t.glv',1,?)`)
  .run(GLV).lastInsertRowid;

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "Autoridad.jsx");

// `a` es una autoridad de la lista, `d` una delegación, `u` una persona del
// desplegable, `res` el resultado del barrido. `e` NO va: el ayudante lo
// rechaza, porque es el evento del navegador.
const RECORRE = ["a", "d", "u", "res"];

const PROPIOS = [
  // Del catálogo de autoridades, no de `authoritiesOf`: la pantalla usa las dos
  // listas y la comparación de abajo las junta.
  "code", "description", "needs_scope", "active",
  // Objetos y claves que la pantalla arma.
  "datos", "error", "authorities", "users", "pending", "delegations",
];

describe("La pantalla de autoridades lee campos que la API devuelve", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 10,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: JEFE.token };

  // Una autoridad con techo, concedida por la ruta real.
  const conTecho = db.prepare(
    "SELECT code FROM authorities WHERE has_limit = 1 AND active = 1 LIMIT 1").get();
  assert.ok(conTecho, "hace falta una autoridad con techo en el catálogo sembrado");

  const UN_MILLON_EN_MENORES = 100000000;
  const dado = await call("POST", "/authority/grant", { ...t, body: {
    userId: SUBALTERNO, authorityCode: conTecho.code, scope: "finanzas",
    limitMinor: UN_MILLON_EN_MENORES, limitCurrency: "COP",
    reason: "Prueba de pantalla" } });
  assert.equal(dado.status, 200, JSON.stringify(dado.body));

  const { anotar, vistas } = C.anotador();

  const cat = await call("GET", "/authority/catalog", t);
  (cat.body.authorities || []).forEach(anotar);

  const suyas = await call("GET", `/authority/of/${SUBALTERNO}`, t);
  (suyas.body.authorities || []).forEach(anotar);

  const mias = await call("GET", "/authority/mine", t);
  (mias.body.authorities || []).forEach(anotar);

  // Una delegación VIVA, o la lista vuelve vacía y `from_name`/`to_name` nunca
  // aparecen: la comparación diría que la pantalla lee campos inexistentes
  // cuando lo que falta es el dato de la prueba. Me pasó: esos dos campos
  // salieron marcados en la primera corrida.
  //
  // Se siembra la fila directo y no por la ruta porque delegar exige que quien
  // delega TENGA la autoridad y que otro se la haya concedido antes —la
  // auto-concesión está prohibida—, y ese camino ya lo cubren las pruebas del
  // módulo. Acá lo que se mide son los NOMBRES de los campos.
  // `authority_delegations` no tiene columna de empresa: su frontera la da
  // quien delega, y por eso la detectora de arneses no la exige.
  db.prepare(`INSERT INTO authority_delegations
    (from_user_id, to_user_id, authority_code, scope, valid_from, valid_until,
     reason, created_by)
    VALUES (?,?,?,'finanzas','2026-01-01','2030-12-31','Turno de prueba',?)`)
    .run(JEFE.id, SUBALTERNO, conTecho.code, JEFE.id);

  const dele = await call("GET", "/authority/delegations", t);
  const filas = dele.body.delegations || [];
  assert.ok(filas.length > 0,
    `la lista de delegaciones vino vacía: ${JSON.stringify(dele.body).slice(0, 200)}`);
  filas.forEach(anotar);

  const gente = await call("GET", "/users", t);
  (Array.isArray(gente.body) ? gente.body : []).forEach(anotar);

  const barrido = await call("POST", "/authority/sweep", { ...t, body: {} });
  anotar(barrido.body);

  // GOS-342 · La comprobación de lo autorizado. Se agrega al barrido en vez de
  // exentar su campo: la pantalla lee `detail`, que el servidor SÍ devuelve pero
  // solo en las respuestas de FALLO —«lo que se va a ejecutar no es lo que se
  // autorizó»—, y un barrido que solo pasa por los caminos felices no lo ve.
  //
  // Hace falta una solicitud REAL y autorizada: sobre un id que no existe la
  // respuesta es `NOT_FOUND` a secas, sin `detail`, y el barrido seguiría sin
  // ver el campo. Lo comprobé antes de escribir esto en vez de suponerlo.
  const solicitud = db.prepare(`INSERT INTO authorization_requests
      (request_code, subject, request_kind, scope, description, origin,
       requested_by, requested_at, status, amount_minor, currency,
       payload_json, payload_hash, organization_id)
      VALUES ('AUT-CAMPOS-1', 'Anticipo', 'PAGO', 'OPERACION', 'Del barrido',
              'MANUAL', ?, '2026-12-13', 'AUTORIZADA', 1000, 'COP',
              '{"a":1}', 'huella-que-no-coincide', ?)`)
    .run(JEFE.id, GLV).lastInsertRowid;

  const comprobar = await call("POST", `/authority/requests/${solicitud}/verify`,
    { ...t, body: { payload: { a: 2 } } });
  anotar(comprobar.body);
  assert.equal(comprobar.body.error, "CONTENIDO_ALTERADO",
    `el contenido no coincide con la huella guardada: ${JSON.stringify(comprobar.body)}`);
  assert.ok(comprobar.body.detail,
    "y la respuesta tiene que traer la FRASE, que es lo que la pantalla " +
    "muestra a quien discute el monto");

  assert.ok(vistas.size > 15,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las rutas ` +
    `no devolvieron las filas creadas y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("autoridades", faltan,
              "tests/pantalla-autoridad-lee-campos-reales.test.js"));
});

test("el techo que la pantalla convierte es el MISMO dinero que el servidor lee",
     async () => {
  // La prueba que justifica el archivo. La pantalla pide pesos y manda unidades
  // menores; si el factor no coincide con el del motor de dinero, el techo
  // queda cien veces mal y la pantalla lo muestra coherente consigo misma.
  const t = { token: JEFE.token };
  const conTecho = db.prepare(
    "SELECT code FROM authorities WHERE has_limit = 1 AND active = 1 LIMIT 1").get();

  // Lo que la PANTALLA hace: `Math.round(n * 10 ** 2)` sobre lo que se escribe.
  // Se replica acá a propósito, con el mismo número que una persona teclearía.
  const PESOS_TECLEADOS = 1000000;
  const DECIMALES_DE_LA_PANTALLA = 2;
  const menoresQueManda = Math.round(PESOS_TECLEADOS * 10 ** DECIMALES_DE_LA_PANTALLA);

  const r = await call("POST", "/authority/grant", { ...t, body: {
    userId: SUBALTERNO, authorityCode: conTecho.code, scope: "compras",
    limitMinor: menoresQueManda, limitCurrency: "COP", reason: "Factor" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare(`SELECT limit_minor, limit_currency FROM user_authorities
    WHERE user_id = ? AND authority_code = ? AND scope = 'compras'`)
    .get(SUBALTERNO, conTecho.code);
  assert.equal(fila.limit_minor, menoresQueManda);

  // Y el motor de dinero —el único que manda sobre el formato— tiene que leer
  // de vuelta el millón que la persona escribió.
  const leido = M.format(M.fromMinor(fila.limit_minor, fila.limit_currency),
                         { symbol: false });
  assert.equal(leido, "1.000.000",
    `el techo guardado se lee como «${leido}» y la persona escribió ` +
    `${PESOS_TECLEADOS}. Si no coinciden, el factor de la pantalla y el del ` +
    `motor de dinero no son el mismo, y el techo quedó cien veces mal sin que ` +
    `nada lo diga.`);
});

test("el techo decide de verdad quién puede aprobar", async () => {
  // Que el número se guarde bien no sirve si no gobierna nada. Esta prueba ata
  // el techo de la pantalla a la decisión que el sistema toma con él: por eso
  // el factor importa.
  const au = require("../services/authority");
  const conTecho = db.prepare(
    "SELECT code FROM authorities WHERE has_limit = 1 AND active = 1 LIMIT 1").get();

  const bajoElTecho = au.canAuthorize({ userId: SUBALTERNO,
    authorityCode: conTecho.code, scope: "compras",
    amountMinor: 50000000, currency: "COP" });   // medio millón de pesos
  assert.equal(bajoElTecho.ok, true, JSON.stringify(bajoElTecho));

  const sobreElTecho = au.canAuthorize({ userId: SUBALTERNO,
    authorityCode: conTecho.code, scope: "compras",
    amountMinor: 200000000, currency: "COP" });  // dos millones de pesos
  assert.equal(sobreElTecho.ok, false,
    "dos millones están por encima de un techo de un millón: si esto pasa, el " +
    "techo no está gobernando nada");
});

test("la pantalla no ofrece lo que el servidor prohíbe", async () => {
  // La auto-concesión y la delegación en nombre ajeno están prohibidas en el
  // servidor desde GOS-106. La pantalla excluye a la propia persona de los dos
  // desplegables, y esta prueba fija que el servidor siga rechazándolas: si
  // algún día dejara de hacerlo, la exclusión de la pantalla sería lo único que
  // lo impide, y una pantalla no es una guarda.
  const t = { token: JEFE.token };
  const conTecho = db.prepare(
    "SELECT code FROM authorities WHERE has_limit = 1 AND active = 1 LIMIT 1").get();

  const aSiMismo = await call("POST", "/authority/grant", { ...t, body: {
    userId: JEFE.id, authorityCode: conTecho.code, scope: "x",
    limitMinor: 100, limitCurrency: "COP" } });
  assert.notEqual(aSiMismo.status, 200, JSON.stringify(aSiMismo.body));
  assert.match(JSON.stringify(aSiMismo.body), /AUTO_CONCESION/,
    "la auto-concesión tiene que seguir prohibida en el SERVIDOR");

  const porOtro = await call("POST", "/authority/delegate", { ...t, body: {
    fromUserId: SUBALTERNO, toUserId: JEFE.id, authorityCode: conTecho.code,
    validFrom: "2026-01-01", validUntil: "2026-12-31", reason: "x" } });
  assert.equal(porOtro.status, 403, JSON.stringify(porOtro.body));
  assert.match(JSON.stringify(porOtro.body), /SOLO_SE_DELEGA_LO_PROPIO/);
});

});
