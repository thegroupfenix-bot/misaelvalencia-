"use strict";
// GOS-271 · El expediente aduanero no cruza de empresa
//
// CÓMO APARECIÓ ESTE DEFECTO, Y POR QUÉ LLEVABA TANTO ESCONDIDO
//
// `routes/customs.js` no tenía **ni una** consulta acotada: cualquier usuario
// que pasara la puerta del módulo veía el expediente aduanero de las tres
// empresas del grupo — número de declaración, tributos, partida arancelaria,
// agencia de aduanas y fecha de levante.
//
// Y la detectora de aislamiento no lo veía. Deriva las relaciones padre-hija
// de `PRAGMA foreign_key_list`, y el `CREATE TABLE` de `customs_cases` vivía
// DENTRO del propio archivo de ruta: la llave foránea a `operations` existía y
// era invisible para el detector, porque la tabla solo nacía al montarse la
// ruta.
//
// Lo destapó mover el DDL a `db/schema/customs.js`, que es lo que GOS-271
// venía a hacer por motivos estructurales. Once consultas quedaron marcadas de
// golpe. Es el mismo patrón que GOS-262: poner el esquema donde corresponde
// hizo visible un defecto que llevaba meses escondido.
//
// POR QUÉ SE ACOTA POR LA OPERACIÓN
//
// `customs_cases` no tiene `organization_id`: pertenece a una operación, y la
// operación a una empresa. Agregarle la columna sería una tercera copia del
// dato que se puede contradecir con el padre.
//
// LO QUE ESTA PRUEBA AFIRMA, Y LAS DOS MITADES
//
// Que la empresa ajena no ve ni escribe — y que la empresa DUEÑA sí. Sin la
// segunda, «nadie ve nada» pasaría la prueba y el módulo quedaría inservible.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-aduanas-alcance";

const H = require("./helpers/func-harness");

const otra = H.makeOrg("GOS271-OTRA");
const propio = H.seed("gos271_propio", "SUPER_ADMIN");
const ajeno = H.seed("gos271_ajeno", "SUPER_ADMIN", { orgId: otra });

// Una operación de cada empresa. El expediente aduanero cuelga de ella, y de
// ahí sale su empresa.
function operacion(id, org) {
  // SIN `OR IGNORE`, y el motivo vale escrito: la primera versión de esta
  // siembra lo usaba y `product_category` es NOT NULL, así que la fila NO SE
  // INSERTABA y el fallo quedaba en silencio. La prueba de crear el expediente
  // propio salió roja con «Operación no encontrada» y mandó a buscar el
  // defecto al arreglo del alcance, donde no estaba.
  //
  // Es el mismo silencio que esta sesión viene cerrando en el código, cometido
  // en una siembra: `OR IGNORE` convierte una restricción incumplida en una
  // fila que nunca existió.
  H.db.prepare(`INSERT INTO operations
      (id, organization_id, type, status, product_category, currency)
    VALUES (?,?, 'export', 'active', 'LIVE_ANIMALS', 'USD')`).run(id, org);
  return id;
}
const OP_PROPIA = operacion("OP-GOS271-PROPIA", H.GLV);
const OP_AJENA = operacion("OP-GOS271-AJENA", otra);

let srv, pedir;

test("montaje", async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; pedir = H.client(s.base);
});

async function crearCaso(user, operationId) {
  return pedir("POST", "/customs/cases", {
    token: user.token,
    body: { operation_id: operationId, direction: "export",
            origin_country: "CO", destination_country: "AE",
            hs_code: "0102.29", customs_agency: "Agencia GOS-271" },
  });
}

test("la empresa dueña SÍ crea y ve su expediente", async () => {
  const r = await crearCaso(propio, OP_PROPIA);
  assert.equal(r.status, 201, `crear falló: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.operation_id, OP_PROPIA);

  const lista = await pedir("GET", "/customs/cases", { token: propio.token });
  assert.equal(lista.status, 200);
  assert.ok(lista.body.some(c => c.id === r.body.id),
    "si la dueña no ve su propio expediente, el arreglo rompió el módulo en " +
    "vez de cerrar la fuga");
});

test("NO se puede colgar un expediente de la operación de otra empresa", async () => {
  // Esta es la fuga de ESCRITURA: con el id de una operación ajena, el
  // expediente quedaba colgado de ella y desde ahí su empresa lo veía.
  const r = await crearCaso(propio, OP_AJENA);
  assert.equal(r.status, 404,
    `se pudo crear un expediente sobre la operación de otra empresa: ` +
    JSON.stringify(r.body));
  assert.match(String(r.body.error), /Operación no encontrada/i,
    "404 y no 403: decir «no tiene permiso» ya revela que la operación existe");

  // Y no quedó nada a medias.
  const n = H.db.prepare(
    "SELECT COUNT(*) c FROM customs_cases WHERE operation_id = ?").get(OP_AJENA).c;
  assert.equal(n, 0, "el INSERT … SELECT no insertó nada, que es el punto");
});

test("la empresa ajena no ve el expediente en la lista ni en el tablero", async () => {
  const lista = await pedir("GET", "/customs/cases", { token: ajeno.token });
  assert.equal(lista.status, 200);
  assert.equal(lista.body.length, 0,
    `la empresa ajena vio ${lista.body.length} expediente(s): ` +
    JSON.stringify(lista.body).slice(0, 300));

  const tablero = await pedir("GET", "/customs/dashboard", { token: ajeno.token });
  if (tablero.status === 200) {
    const casos = tablero.body.cases || tablero.body || [];
    assert.equal(Array.isArray(casos) ? casos.length : 0, 0,
      `el tablero filtró expedientes ajenos: ${JSON.stringify(tablero.body).slice(0, 300)}`);
  }
});

test("la empresa ajena no lee, ni modifica, ni le agrega requisitos", async () => {
  const mio = H.db.prepare(
    "SELECT id FROM customs_cases WHERE operation_id = ?").get(OP_PROPIA);
  assert.ok(mio, "hace falta un expediente propio para medir");

  const patch = await pedir("PATCH", `/customs/cases/${mio.id}`, {
    token: ajeno.token, body: { declaration_number: "ROBADO-1" } });
  assert.equal(patch.status, 404,
    `la empresa ajena modificó el expediente: ${JSON.stringify(patch.body)}`);

  const reqs = await pedir("GET", `/customs/cases/${mio.id}/requirements`,
    { token: ajeno.token });
  assert.equal(reqs.status, 200);
  assert.equal(reqs.body.length, 0, "los requisitos tampoco cruzan");

  const alta = await pedir("POST", `/customs/cases/${mio.id}/requirements`, {
    token: ajeno.token, body: { title: "Requisito ajeno" } });
  assert.equal(alta.status, 404,
    `la empresa ajena le agregó un requisito: ${JSON.stringify(alta.body)}`);

  // Y el número de declaración sigue como estaba.
  const ahora = H.db.prepare(
    "SELECT declaration_number FROM customs_cases WHERE id = ?").get(mio.id);
  assert.notEqual(ahora.declaration_number, "ROBADO-1");
});

test("la dueña sí agrega y lee sus requisitos", async () => {
  const mio = H.db.prepare(
    "SELECT id FROM customs_cases WHERE operation_id = ?").get(OP_PROPIA);
  const alta = await pedir("POST", `/customs/cases/${mio.id}/requirements`, {
    token: propio.token, body: { title: "Certificado zoosanitario" } });
  assert.equal(alta.status, 201, `la dueña no pudo agregar: ${JSON.stringify(alta.body)}`);

  const reqs = await pedir("GET", `/customs/cases/${mio.id}/requirements`,
    { token: propio.token });
  assert.equal(reqs.body.length, 1);
  assert.equal(reqs.body[0].title, "Certificado zoosanitario");
});

test("un expediente SIN operación se atribuye a la empresa de su CREADOR", async () => {
  // ACÁ ME EQUIVOQUÉ PRIMERO, Y LO CORRIGIÓ LA SUITE.
  //
  // Mi primera regla fue «sin operación no hay empresa, así que lo ve solo el
  // operador de plataforma». Tres pruebas que ya existían se pusieron rojas y
  // tenían razón: abren un expediente sin operación —el caso real de empezar
  // el trámite antes de que la operación exista— y le agregan requisitos. Con
  // mi regla, el expediente quedaba invisible PARA QUIEN LO ACABABA DE CREAR.
  //
  // Se atribuye por `created_by`, que es el dato que la tabla sí tiene. Misma
  // decisión que GOS-232 para los documentos sin operación.
  const r = await pedir("POST", "/customs/cases", {
    token: propio.token,
    body: { direction: "import", origin_country: "BR", destination_country: "CO" },
  });
  assert.equal(r.status, 201, `crear sin operación falló: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.operation_id, null);

  const mia = await pedir("GET", "/customs/cases", { token: propio.token });
  assert.equal(mia.body.some(c => c.id === r.body.id), true,
    "quien lo creó TIENE que verlo: si no, no puede ni agregarle un requisito");

  // Y la otra empresa no, que es la mitad que importa.
  const suya = await pedir("GET", "/customs/cases", { token: ajeno.token });
  assert.equal(suya.body.some(c => c.id === r.body.id), false,
    "la empresa ajena no puede ver un expediente creado por otra");

  // Y le puede agregar requisitos, que es lo que las tres pruebas existentes
  // hacían y mi primera regla rompía.
  const alta = await pedir("POST", `/customs/cases/${r.body.id}/requirements`, {
    token: propio.token, body: { title: "Mandato aduanero" } });
  assert.equal(alta.status, 201, `no pudo agregar requisito: ${JSON.stringify(alta.body)}`);
});

test("modificar un requisito: la ajena no puede y la dueña sí", async () => {
  // Esta prueba mide LA PUERTA, no el alcance del UPDATE. El 404 de la ajena lo
  // produce la lectura acotada de unas líneas antes, así que seguiría verde si
  // el UPDATE volviera a ser `WINVALIDO id=?` a secas. Lo comprobé sabotéandolo:
  // 9/9 en verde con el UPDATE sin alcance. Por eso el alcance propio del
  // UPDATE se mide por FORMA en la prueba siguiente, no por conducta.
  const mio = H.db.prepare(
    "SELECT id FROM customs_cases WHERE operation_id = ?").get(OP_PROPIA);
  const alta = await pedir("POST", `/customs/cases/${mio.id}/requirements`, {
    token: propio.token, body: { title: "Certificado de origen" } });
  assert.equal(alta.status, 201, JSON.stringify(alta.body));
  const reqId = alta.body.id;

  // La empresa ajena no lo modifica.
  const ajena = await pedir("PATCH", `/customs/requirements/${reqId}`, {
    token: ajeno.token, body: { notes: "ROBADO" } });
  assert.equal(ajena.status, 404, JSON.stringify(ajena.body));

  // Y la dueña sí.
  const mia = await pedir("PATCH", `/customs/requirements/${reqId}`, {
    token: propio.token, body: { notes: "Pedido a la agencia" } });
  assert.equal(mia.status, 200, JSON.stringify(mia.body));
  assert.equal(
    H.db.prepare("SELECT notes FROM customs_requirements WHERE id = ?").get(reqId).notes,
    "Pedido a la agencia");
});

test("el UPDATE de requisitos acota POR SÍ MISMO, no por la lectura de arriba", () => {
  // GOS-282 · El UPDATE era `WHERE id=?` a secas y su alcance venía de la
  // lectura acotada de unas líneas antes: el patrón «salvado por el vecindario»,
  // donde borrar la guarda cercana en un refactor deja la escritura abierta sin
  // que nada avise.
  //
  // Ninguna detectora lo cubre: `customs_requirements` y `customs_cases` no
  // tienen columna de empresa —su alcance viene de la operación— así que no
  // están en el registro de tablas acotadas. Y por conducta es inmedible, porque
  // la lectura de arriba responde 404 antes de llegar al UPDATE. Queda medido
  // por forma, que es lo que el repositorio ya hace con los filtros de empresa.
  const fuente = fs.readFileSync(
    path.join(__dirname, "..", "routes", "customs.js"), "utf8");
  const i = fuente.indexOf("UPDATE customs_requirements SET");
  assert.ok(i > 0, "no encontré el UPDATE de requisitos en routes/customs.js");
  const sentencia = fuente.slice(i, i + 900);
  assert.ok(/organization_id/.test(sentencia),
    "el UPDATE de requisitos quedó sin filtro de empresa dentro de la propia sentencia");
  assert.ok(/customs_requirements\.customs_case_id/.test(sentencia),
    "el UPDATE de requisitos ya no se ata a su caso por correlación: su alcance volvió a depender de la lectura de arriba");
  assert.ok(/upd\.changes/.test(fuente.slice(i, i + 1200)),
    "el UPDATE de requisitos no comprueba si escribió: cero filas pasaría como éxito");
});

test("cierre", () => { srv?.close(); });

