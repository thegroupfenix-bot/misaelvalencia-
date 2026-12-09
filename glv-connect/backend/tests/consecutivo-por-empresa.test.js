"use strict";
// ─── GOS-126 · DOS EMPRESAS DEL GRUPO NO COMPARTEN NUMERACIÓN ───────────────
//
// El dueño lo dijo con todas las palabras en el inventario de soportes:
//
// > «Consecutivo independiente por entidad y por tipo. Dos empresas del grupo
// >  no pueden compartir numeración, y la factura y el recibo de caja tampoco.»
//
// LO QUE MEDÍ ANTES DE TOCAR NADA
//
// De los diecisiete sitios que piden un consecutivo, UNO numeraba por empresa
// —el expediente de operación, que ya pasaba `filtroSql`— y los otros dieciséis
// compartían la serie entre las tres empresas. La remisión número 5 de Colombia
// y la de Miami eran la misma serie.
//
// POR QUÉ LA EMPRESA VA DENTRO DEL CÓDIGO
//
// Numerar por empresa con el mismo formato produce DOS documentos con el mismo
// código, y varias de esas columnas son `UNIQUE` globales: el segundo no
// entraría. Las dos salidas eran quitar el UNIQUE global —reconstruir cada
// tabla con los datos dentro— o meter la empresa en la serie.
//
// La segunda resuelve además algo que la primera no: el código DICE qué empresa
// lo emitió. Un `REM-GLVUS-2026-00001` en un correo o en un reclamo se
// identifica solo.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-consecutivo-empresa";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const consecutivo = require("../services/consecutivo");

const RAIZ = path.join(__dirname, "..");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ORG = (code) => db.prepare("SELECT id FROM organizations WHERE code = ?").get(code).id;
const CO = H.seed("cons_co", "SUPER_ADMIN");
const US = H.seed("cons_us", "SUPER_ADMIN", { orgId: ORG("GLVUS") });

let seq = 0;
function despacho(user) {
  const organization_id = db.prepare(
    "SELECT organization_id FROM users WHERE id = ?").get(user.id).organization_id;
  return db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, client_name,
     product, cargo_measure, planned_kg, net_kg, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    `DSP-CONS-${++seq}`, "CREADO", "Transportes", "CNS100", "Luis Díaz",
    "Cliente", "Urea", "PESO", 32000, 31400, organization_id).lastInsertRowid;
}

describe("El consecutivo es por empresa", () => {

// ─── 1 · LA REGLA, MEDIDA DE PUNTA A PUNTA ──────────────────────────────────

test("cada empresa arranca su propia serie en 00001", async () => {
  const a = await call("POST", "/remissions",
    { token: CO.token, body: { dispatch_id: despacho(CO) } });
  const b = await call("POST", "/remissions",
    { token: US.token, body: { dispatch_id: despacho(US) } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));

  assert.equal(a.body.remission_code, "REM-GLV-2026-00001");
  assert.equal(b.body.remission_code, "REM-GLVUS-2026-00001",
    "la segunda empresa NO continúa la serie de la primera");
});

test("la serie de una empresa avanza sin que la otra la mueva", async () => {
  // Es la mitad que de verdad importa: con la serie compartida, emitir en
  // Miami hacía saltar el número de Colombia, y una autoridad que revise
  // continuidad de consecutivos ve un hueco que nadie puede explicar.
  const antes = await call("POST", "/remissions",
    { token: CO.token, body: { dispatch_id: despacho(CO) } });
  await call("POST", "/remissions",
    { token: US.token, body: { dispatch_id: despacho(US) } });
  await call("POST", "/remissions",
    { token: US.token, body: { dispatch_id: despacho(US) } });
  const despues = await call("POST", "/remissions",
    { token: CO.token, body: { dispatch_id: despacho(CO) } });

  const n = (c) => Number(c.slice(-5));
  assert.equal(n(despues.body.remission_code), n(antes.body.remission_code) + 1,
    `la serie de Colombia saltó: ${antes.body.remission_code} -> ` +
    `${despues.body.remission_code}, y en medio solo emitió Miami`);
});

test("el código DICE qué empresa lo emitió", async () => {
  const r = await call("POST", "/remissions",
    { token: US.token, body: { dispatch_id: despacho(US) } });
  assert.match(r.body.remission_code, /^REM-GLVUS-/,
    "un código en un correo o en un reclamo tiene que identificarse solo");
});

// ─── 2 · SIN EMPRESA, LA SERIE QUEDA COMO ESTABA ────────────────────────────

test("sin empresa no se inventa un segmento", () => {
  // Una tarea del sistema o un catálogo compartido no tienen empresa. Meterle
  // una inventada para completar el formato sería escribir en el código de un
  // documento algo que nadie decidió.
  assert.equal(consecutivo.serieDeEmpresa(null), "");
  assert.equal(consecutivo.serieDeEmpresa(undefined), "");
});

test("una empresa que no existe tampoco produce segmento", () => {
  // No se adivina: un código con el nombre de una empresa inventada sería peor
  // que uno sin empresa.
  assert.equal(consecutivo.serieDeEmpresa(999999), "");
});

test("la empresa del segmento es el código de la organización, no su id", () => {
  assert.equal(consecutivo.serieDeEmpresa(ORG("GLV")), "GLV-");
  assert.equal(consecutivo.serieDeEmpresa(ORG("GLVBR")), "GLVBR-");
});

// ─── 3 · LO YA EMITIDO NO SE RENUMERA ───────────────────────────────────────

test("un código viejo sin empresa no estorba a la serie nueva", () => {
  // La serie nueva es otro prefijo, así que `LIKE 'ACT-GLV-2026-%'` no ve a
  // `ACT-2026-00007`. Es lo que permite el cambio sin renumerar nada, que es lo
  // que el dueño pidió conservar en la respuesta 14.
  const org = ORG("GLV");
  const d = despacho(CO);
  db.prepare(`INSERT INTO ct_receptions
    (reception_code, dispatch_id, received_at, place, received_kg,
     organization_id, created_by)
    VALUES ('ACT-2026-00007', ?, '2026-01-01', 'BODEGA_CLIENTE', 1000, ?, ?)`)
    .run(d, org, CO.id);

  const siguiente = consecutivo.porPrefijoYAnio(
    "ACT", "ct_receptions", "reception_code", 5, { organizationId: org });
  assert.equal(siguiente, "ACT-GLV-2026-00001",
    "la serie nueva arranca en 1 y el código viejo se queda como está");
});

// ─── 3bis · GOS-128 · LAS TRES SERIES DE ESTE CICLO ─────────────────────────
//
// POR QUÉ ESTAS TRES SE MIDEN SOBRE EL CONTADOR Y NO SOBRE LA RUTA
//
// La ruta ya está medida en `sst.test.js` y `client-reports.test.js`, que
// comprueban el FORMATO del código que devuelve. Lo que esas pruebas no pueden
// ver es si la serie de una empresa AVANZA con lo que emitió la otra: para eso
// hace falta emitir en dos empresas, y cada uno de esos arneses tiene una sola.
//
// Acá se mide lo que de verdad decide la regla: que contar por empresa cuente.

test("GOS-128 · la entrega al cliente separa la serie por empresa", () => {
  // `client_deliveries` no tenía `organization_id`: la consulta reventaba con
  // «no such column». Agregar la columna sin escribirla habría sido peor que no
  // tenerla —el código diría `ENT-GLV-…` contando filas en nulo, o sea una
  // serie compartida con cara de separada—, así que esto mide las dos mitades.
  const co = ORG("GLV"), us = ORG("GLVUS");
  const opCo = db.prepare(`INSERT INTO client_operations
    (operation_code, client_name, organization_id) VALUES ('OPC-CONS-CO', 'Cliente CO', ?)`)
    .run(co).lastInsertRowid;
  const opUs = db.prepare(`INSERT INTO client_operations
    (operation_code, client_name, organization_id) VALUES ('OPC-CONS-US', 'Cliente US', ?)`)
    .run(us).lastInsertRowid;

  const entrega = (codigo, op, org) => db.prepare(`INSERT INTO client_deliveries
    (delivery_code, operation_id, organization_id) VALUES (?,?,?)`).run(codigo, op, org);

  const siguiente = (org) => consecutivo.porPrefijoYAnio(
    "ENT", "client_deliveries", "delivery_code", 5, { organizationId: org });

  assert.equal(siguiente(co), "ENT-GLV-2026-00001");
  entrega(siguiente(co), opCo, co);
  entrega(siguiente(co), opCo, co);

  assert.equal(siguiente(us), "ENT-GLVUS-2026-00001",
    "Miami NO continúa la serie de Colombia");
  entrega(siguiente(us), opUs, us);

  assert.equal(siguiente(co), "ENT-GLV-2026-00003",
    "la serie de Colombia no la movió lo que emitió Miami");
});

test("GOS-128 · el permiso de trabajo y la liquidación también", () => {
  // Las otras dos del ciclo. Sus tablas YA tenían la columna, así que acá lo
  // que se mide es el paso del parámetro, que es donde se olvida.
  const co = ORG("GLV"), us = ORG("GLVUS");
  const permiso = (org) => consecutivo.porPrefijoYAnio(
    "PT", "sst_work_permits", "permit_number", 4, { organizationId: org });
  const liquidacion = (org) => consecutivo.porPrefijoYAnio(
    "LIQ", "tariff_settlements", "settlement_code", 4, { organizationId: org });

  assert.equal(permiso(co), "PT-GLV-2026-0001");
  assert.equal(permiso(us), "PT-GLVUS-2026-0001");
  assert.equal(liquidacion(co), "LIQ-GLV-2026-0001");
  assert.equal(liquidacion(us), "LIQ-GLVUS-2026-0001");
});

// ─── 4 · EL TRINQUETE DE LO QUE FALTA ───────────────────────────────────────

test("las series que todavía no numeran por empresa están nombradas", () => {
  // Quedan nueve sitios sin migrar y NO se migran a ciegas: ocho reciben la
  // tabla como PARÁMETRO —`nextCode(prefix, table, column)`— así que hay que
  // mirar, uno por uno, si quien llama conoce su empresa. Migrar sin eso
  // produciría un `organizationId` nulo, el segmento vacío y la sensación de
  // estar arreglado.
  //
  // El trinquete es una LISTA y no un número: un número deja cambiar un sitio
  // por otro sin que nada avise.
  // La lista MEDIDA, no la que yo supuse: mi primera versión contó solo las
  // series sobre tablas registradas en `ORG_SCOPED` y dejó fuera cuatro
  // archivos de rutas y el documento soporte. La detectora los encontró, que
  // es para lo que está.
  //
  // Y hay dos clases distintas de pendiente, que conviene no confundir:
  //
  //   la tabla YA TIENE columna de empresa y solo falta pasarla —`authority`,
  //   `controlTower`, `portTariffs`, `clientReports`—;
  //
  //   la tabla NO TIENE columna de empresa, así que antes hay que dársela:
  //   `doc_issuances` del documento soporte es el caso, y medido: no la tiene.
  //   Pasar un `organizationId` ahí produciría el segmento vacío y la
  //   sensación de estar arreglado.
  const PENDIENTES = [
    "routes/operations-logistics.js",
    "routes/operations.js",
    "routes/vessel-charter.js",
    "routes/visual-evidence.js",
    "services/agribusiness.js",
    "services/animalHealth.js",
    "services/authority.js",
    "services/controlTower.js",
    "services/documentSupport.js",
    "services/entityCreate.js",
    "services/managementCore.js",
  ];

  const sinEmpresa = [];
  for (const dir of ["services", "routes"]) {
    for (const f of fs.readdirSync(path.join(RAIZ, dir)).filter(x => x.endsWith(".js"))) {
      const rel = `${dir}/${f}`;
      // Los comentarios se blanquean: este archivo y `consecutivo.js` CITAN la
      // llamada al explicar el defecto. Es la trampa que este repositorio ya
      // pagó seis veces.
      const src = fs.readFileSync(path.join(RAIZ, rel), "utf8")
        .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");
      for (const m of src.matchAll(/porPrefijoYAnio\(([\s\S]{0,300}?)\)\s*;/g)) {
        if (!m[1].includes("organizationId")) sinEmpresa.push(rel);
      }
    }
  }

  assert.deepEqual([...new Set(sinEmpresa)].sort(), PENDIENTES,
    "La lista de series que NO numeran por empresa cambió.\n" +
    "Si agregó una: dos empresas del grupo van a compartir esa numeración.\n" +
    "Si migró una: quítela de PENDIENTES, con su prueba.");
});

test("la detectora reconoce una llamada sin empresa", () => {
  // Una detectora que nunca vio el defecto no sirve: esto comprueba que el
  // patrón casa con la forma exacta que tenían los dieciséis sitios.
  const sinEmpresa = 'const code = consecutivo.porPrefijoYAnio("OS", "svc_orders", "order_code", 5);';
  const conEmpresa = 'const code = consecutivo.porPrefijoYAnio("OS", "t", "c", 5, { organizationId: x });';
  const re = /porPrefijoYAnio\(([\s\S]{0,300}?)\)\s*;/g;
  assert.equal([...sinEmpresa.matchAll(re)][0][1].includes("organizationId"), false);
  re.lastIndex = 0;
  assert.equal([...conEmpresa.matchAll(re)][0][1].includes("organizationId"), true);
});

});
