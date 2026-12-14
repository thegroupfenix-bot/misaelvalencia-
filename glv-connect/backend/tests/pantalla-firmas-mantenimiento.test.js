"use strict";
// GOS-178 · La pantalla de mantenimiento de firmas lee campos reales, y afirma
// los dos casos que leídos de corrido engañan.
//
// LO QUE MÁS IMPORTA DE ESTE ARCHIVO
//
// 1 · UN DOCUMENTO SIN FIRMAS DEVUELVE `alterado: false`. Pintado en verde eso
//     dice «verificado», y lo que pasó es que no había nada contra lo que
//     comparar. Es la misma trampa que GOS-174 encontró en las especificaciones
//     de agro —«conforme» con cero parámetros comparados— y la misma salida: la
//     pantalla distingue «no hay firmas» de «las firmas cuadran», porque la
//     primera es un problema que hay que ir a arreglar.
//
// 2 · `fuente` DECIDE QUÉ SIGNIFICA «INTACTO». Comparar contra el documento
//     GUARDADO vale ante una auditoría; comparar contra el que entrega quien
//     pregunta solo dice que su pantalla y la firma concuerdan. Sin ese campo
//     las dos respuestas se ven iguales, y son afirmaciones distintas.
//
//     Acá se afirma el VALOR exacto —`BASE_DE_DATOS`— porque la pantalla
//     escribe una frase distinta según él. Un valor mal leído no deja una
//     columna vacía: deja una frase que afirma algo que no se comprobó.
//
// 3 · EL BARRIDO NO FILTRA POR EMPRESA, y eso está bien: vence por fecha. Se
//     afirma acá para que quede dicho que es deliberado, y porque la pantalla
//     lo advierte con esas palabras. El día que alguien lo acote, esta prueba
//     se pone roja y habrá que decidirlo a conciencia en vez de por descuido.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-pantalla-firmas-mant";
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

const JEFE = H.seed("mant_firmas_jefe", "SUPER_ADMIN");

// El documento con el que se verifica. Se EMITE por su ruta real en vez de
// buscar "el primero que haya en alguna tabla": en una base en memoria no hay
// ninguno sembrado, así que mi primera versión de este archivo buscaba entre
// nueve tablas vacías y se declaraba incapaz de medir. Emitirlo es además el
// único camino que deja el documento consistente con su resumen.
function emitirSoporte(call, token, n) {
  return call("POST", "/purchase-support", { token, body: {
    jurisdiction: "CO", supplier_name: "Hacienda La Esperanza",
    supplier_id_type: "CC", supplier_id: "71234567",
    exemption_reason: "Productor no obligado a facturar (art. 616-2 ET)",
    issue_date: "2026-11-30", currency: "COP",
    lines: [{ description: "Novillos en pie", quantity: 10, uom: "CABEZA",
              unit_price: 2_000_000 }],
    idempotency_key: `mant-firmas-${n}` } });
}

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "MantenimientoDeFirmas.jsx");

// `f` es un tipo firmable del catálogo, `d` una firma desajustada, `res` la
// respuesta de la verificación o del barrido.
const RECORRE = ["f", "d", "res"];

const PROPIOS = [
  "datos", "error", "firmables", "ok",
  // Claves del catálogo que la pantalla arma para el desplegable.
  "tipo", "modulo",
];

describe("La pantalla de mantenimiento de firmas lee campos reales", () => {

test("cada campo que la pantalla lee existe en alguna respuesta", async () => {
  const leidos = C.camposQueLee(PANTALLA, RECORRE);
  assert.ok(leidos.size > 8,
    `la extracción encontró ${leidos.size} campos: si bajó tanto, dejó de ` +
    `reconocer la forma del archivo y esta prueba no mide nada`);

  const t = { token: JEFE.token };
  const { anotar, vistas } = C.anotador();

  const cat = await call("GET", "/firmas/firmables", t);
  assert.equal(cat.status, 200, JSON.stringify(cat.body));
  const firmables = cat.body.firmables || [];
  assert.ok(firmables.length > 0, "el catálogo de firmables no puede venir vacío");
  firmables.forEach(anotar);

  const barrido = await call("POST", "/firmas/barrer-vencidas", { ...t, body: {} });
  assert.equal(barrido.status, 200, JSON.stringify(barrido.body));
  anotar(barrido.body);

  // Una verificación de verdad, contra un documento que existe. Se usa el
  // primer tipo del catálogo y el primer documento de su tabla: sembrar uno a
  // mano exigiría conocer el esquema de cada tipo firmable, y leerlo del
  // catálogo es lo que impide que esta prueba se desactualice cuando se agregue
  // un tipo nuevo.
  const doc = await emitirSoporte(call, JEFE.token, "campos");
  assert.equal(doc.status, 200, JSON.stringify(doc.body));

  // Se FIRMA con un resumen que no corresponde, a propósito. Sin una firma
  // desajustada, `desajustadas` viene vacío y los cuatro campos que la pantalla
  // muestra en esa tabla —firmante, cargo, firmado_el, hash_firmado— no se
  // comparan contra nada: la prueba diría que la pantalla está bien sin haber
  // mirado la mitad de lo que lee.
  const fm = require("../services/firmas");
  fm.registrarReauth(JEFE.id, {});
  const firmada = fm.firmar({ entityType: "dsc_document", entityId: doc.body.id,
    cargo: JEFE.role, documentHash: "un-resumen-que-no-corresponde" }, JEFE);
  assert.equal(firmada.ok, true, JSON.stringify(firmada));

  const v = await call("POST", `/firmas/integridad/dsc_document/${doc.body.id}`,
                       { ...t, body: {} });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(v.body.alterado, true,
    `firmada con un resumen que no corresponde, la verificación tiene que ` +
    `decir que el documento no cuadra: ${JSON.stringify(v.body)}`);
  anotar(v.body);
  const des = v.body.desajustadas || [];
  assert.ok(des.length > 0,
    `sin firmas desajustadas no se miden los campos de esa tabla: ` +
    `${JSON.stringify(v.body)}`);
  des.forEach(anotar);

  assert.ok(vistas.size > 8,
    `las respuestas trajeron ${vistas.size} claves: si son tan pocas, las ` +
    `rutas no devolvieron lo pedido y la comparación no significa nada`);

  const faltan = C.faltantes(leidos, vistas, PROPIOS);
  assert.deepEqual(faltan, [],
    C.mensaje("el mantenimiento de firmas", faltan,
              "tests/pantalla-firmas-mantenimiento.test.js"));
});

test("cero firmas NO es integridad comprobada", async () => {
  const t = { token: JEFE.token };

  // Un documento recién emitido no tiene firmas. No se fabrica borrándolas:
  // una firma anulada cuenta distinto de no tener ninguna, y el caso que la
  // pantalla advierte es el de nunca haber tenido.
  const doc = await emitirSoporte(call, JEFE.token, "sin-firmas");
  assert.equal(doc.status, 200, JSON.stringify(doc.body));

  const vivas = db.prepare(
    "SELECT COUNT(*) c FROM sig_signatures WHERE entity_type = ? AND entity_id = ?")
    .get("dsc_document", doc.body.id).c;
  assert.equal(vivas, 0, "el documento recién emitido no puede traer firmas");

  const r = await call("POST", `/firmas/integridad/dsc_document/${doc.body.id}`,
                       { ...t, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.equal(r.body.alterado, false,
    "el servicio dice `alterado: false` para un documento SIN firmas, que es " +
    "exactamente la trampa: pintado en verde diría «verificado»");
  assert.equal(r.body.firmas, 0,
    "y la señal que lo distingue es el cero de firmas, que es la que la " +
    "pantalla usa para no pintar verde");
  assert.ok(String(r.body.detail || "").length > 0,
    "y el servicio explica por qué, así que la pantalla no tiene que " +
    "inventar la frase");
});

test("la fuente de la comparación viene en la respuesta, con su valor exacto", async () => {
  const t = { token: JEFE.token };

  const doc = await emitirSoporte(call, JEFE.token, "fuente");
  assert.equal(doc.status, 200, JSON.stringify(doc.body));
  const url = `/firmas/integridad/dsc_document/${doc.body.id}`;

  // SIN cuerpo: el servicio lee el documento de la base, y lo DICE.
  const deLaBase = await call("POST", url, { ...t, body: {} });
  assert.equal(deLaBase.status, 200, JSON.stringify(deLaBase.body));
  assert.equal(deLaBase.body.fuente, "BASE_DE_DATOS",
    `la pantalla escribe «esta respuesta vale ante una auditoría» solo cuando ` +
    `la fuente es BASE_DE_DATOS. Con el valor mal leído escribiría esa frase ` +
    `siempre, incluso comparando contra lo que entregó quien pregunta: ` +
    `${JSON.stringify(deLaBase.body)}`);

  // CON documento en el cuerpo la fuente tiene que ser OTRA: si fuera la
  // misma, el campo no distinguiría nada y la frase de la pantalla sería
  // decorativa.
  const entregado = await call("POST", url,
    { ...t, body: { document: "un documento que yo entrego" } });
  assert.equal(entregado.status, 200, JSON.stringify(entregado.body));
  assert.notEqual(entregado.body.fuente, "BASE_DE_DATOS",
    `comparar contra el documento que entrega quien pregunta NO es comparar ` +
    `contra el guardado, y la respuesta tiene que decirlo: ` +
    `${JSON.stringify(entregado.body)}`);
});

test("el barrido vence por fecha y NO filtra por empresa", async () => {
  const t = { token: JEFE.token };

  // Dos solicitudes vencidas en dos empresas distintas del grupo. Es el caso
  // que la advertencia de la pantalla describe, y hay que construirlo con dos
  // empresas: con una sola, un barrido acotado pasaría igual.
  const orgs = db.prepare("SELECT id FROM organizations ORDER BY id LIMIT 2").all();
  assert.equal(orgs.length, 2,
    "este caso necesita dos empresas del grupo: con una, un barrido acotado " +
    "daría el mismo resultado que uno global y la prueba no mediría nada");

  const ins = db.prepare(`INSERT INTO sig_requests
    (entity_type, entity_id, requested_by, requested_to, requested_role,
     state, due_at, created_at, hash_at_request)
    VALUES ('sst_work_permit', ?, ?, ?, 'EJECUTOR', 'PENDIENTE', ?, ?, ?)`);

  const quienes = orgs.map((o, i) => db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?, 'x', 'DIRECTOR', ?, ?, 1, ?)`)
    .run(`barr_${i}`, `Barrido ${i}`, `b${i}@t.glv`, o.id).lastInsertRowid);

  for (const [i, uid] of quienes.entries()) {
    // `hash_at_request` no es opcional, y tiene razón de ser: la solicitud
    // guarda el resumen del documento tal como estaba al pedir la firma, para
    // que quien firma no firme algo distinto de lo que se le mandó. Mi primer
    // INSERT la omitía y la base lo rechazó.
    ins.run(900 + i, uid, uid, "2020-01-01", "2020-01-01 00:00:00",
            `resumen-al-pedir-${i}`);
  }

  const r = await call("POST", "/firmas/barrer-vencidas", { ...t, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.vencidas >= 2,
    `el barrido venció ${r.body.vencidas}: tiene que alcanzar las dos ` +
    `empresas, porque una solicitud con el plazo cumplido lo está en ` +
    `cualquier sede. Si alguien lo acota por empresa, esta prueba se pone ` +
    `roja y hay que decidirlo a conciencia`);

  // Y las dos quedaron realmente marcadas, no solo contadas.
  const pendientes = db.prepare(`SELECT COUNT(*) c FROM sig_requests
    WHERE requested_by IN (${quienes.map(() => "?").join(",")})
      AND state = 'PENDIENTE'`).get(...quienes).c;
  assert.equal(pendientes, 0,
    "contar vencidas sin marcarlas dejaría el barrido diciendo que hizo algo " +
    "que no hizo");
});

test("cero vencidas es una respuesta, no un fracaso", async () => {
  const t = { token: JEFE.token };

  // Se barre dos veces: la segunda no puede encontrar nada, y la forma de la
  // respuesta tiene que seguir siendo utilizable por la pantalla.
  await call("POST", "/firmas/barrer-vencidas", { ...t, body: {} });
  const r = await call("POST", "/firmas/barrer-vencidas", { ...t, body: {} });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.equal(r.body.vencidas, 0,
    "después de barrer no queda nada vencido por vencer");
});

});
