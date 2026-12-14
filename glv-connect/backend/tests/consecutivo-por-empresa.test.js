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

test("GOS-129 · el dictamen veterinario separa la serie por empresa", () => {
  const co = ORG("GLV"), us = ORG("GLVUS");
  // Las columnas obligatorias se llenan de verdad: un arnés que inserta menos
  // de lo que el esquema exige no prueba el camino que recorre el sistema. Es
  // el defecto que este repositorio ya pagó seis veces.
  const lote = (codigo, org) => db.prepare(`INSERT INTO animal_lots
    (lot_code, species_code, head_count, organization_id, created_by)
    VALUES (?,'BOV',120,?,?)`)
    .run(codigo, org, CO.id).lastInsertRowid;
  const loteCo = lote("LOT-CONS-CO", co), loteUs = lote("LOT-CONS-US", us);

  const siguiente = (org) => consecutivo.porPrefijoYAnio(
    "INS", "vet_inspections", "inspection_code", 5, { organizationId: org });
  const dictamen = (codigo, lot, org) => db.prepare(`INSERT INTO vet_inspections
    (inspection_code, lot_id, organization_id) VALUES (?,?,?)`).run(codigo, lot, org);

  dictamen(siguiente(co), loteCo, co);
  assert.equal(siguiente(us), "INS-GLVUS-2026-00001",
    "Miami NO continúa la serie de Colombia");
  dictamen(siguiente(us), loteUs, us);
  assert.equal(siguiente(co), "INS-GLV-2026-00002",
    "la serie de Colombia no la movió el dictamen de Miami");
});

test("GOS-129 · la novedad de entrega cuenta por la empresa de su despacho", () => {
  // Esta tabla NO tiene `organization_id` a propósito, así que la serie se
  // cuenta preguntándole al padre. Es la mitad que ninguna otra prueba cubre:
  // si el filtro del padre estuviera mal, la serie volvería a ser una sola y el
  // código seguiría diciendo `NOV-GLV-…`.
  const co = ORG("GLV"), us = ORG("GLVUS");
  const dCo = despacho(CO), dUs = despacho(US);

  const siguiente = (org) => consecutivo.porEmpresaDelPadre(
    "NOV", "ct_delivery_issues", "issue_code", 5,
    { padre: "ct_dispatches", fk: "dispatch_id", organizationId: org });
  const novedad = (codigo, disp) => db.prepare(`INSERT INTO ct_delivery_issues
    (issue_code, dispatch_id, issue_type, detected_at)
    VALUES (?,?,'FALTANTE','2026-03-01')`).run(codigo, disp);

  novedad(siguiente(co), dCo);
  novedad(siguiente(co), dCo);
  assert.equal(siguiente(us), "NOV-GLVUS-2026-00001",
    "la novedad de un despacho de Miami arranca su propia serie");
  novedad(siguiente(us), dUs);
  assert.equal(siguiente(co), "NOV-GLV-2026-00003",
    "las dos de Colombia siguen contadas, y la de Miami no las movió");
});

test("GOS-129 · el filtro del padre NO cuenta una fila de la otra empresa", () => {
  // ESTA ES LA PRUEBA QUE SÍ MIDE EL FILTRO, Y LA ANTERIOR NO LA MEDÍA
  //
  // Lo comprobé a la manera de siempre: dejé el filtro en `1=1` y la prueba de
  // arriba siguió pasando. Y tenía que pasar —el prefijo `NOV-GLVUS-` ya
  // separa las dos series, así que contar o no contar al vecino da lo mismo
  // mientras cada código lleve su propio segmento—.
  //
  // El filtro existe para el caso en que un código NO coincide con su fila:
  // una importación vieja, un dato corregido a mano, un cambio de formato.
  // Acá hay una novedad con el código de Colombia colgada de un despacho de
  // MIAMI. Sin filtro, el contador la cuenta como novedad 9 de Colombia y la
  // siguiente sale 10, dejando un hueco de siete números que nadie puede
  // explicar ante una revisión de continuidad.
  const co = ORG("GLV");
  const dUs = despacho(US);
  db.prepare(`INSERT INTO ct_delivery_issues
    (issue_code, dispatch_id, issue_type, detected_at)
    VALUES ('NOV-GLV-2026-00009', ?, 'FALTANTE', '2026-03-01')`).run(dUs);

  const siguiente = consecutivo.porEmpresaDelPadre(
    "NOV", "ct_delivery_issues", "issue_code", 5,
    { padre: "ct_dispatches", fk: "dispatch_id", organizationId: co });
  assert.notEqual(siguiente, "NOV-GLV-2026-00010",
    "contó una fila cuyo DESPACHO es de la otra empresa: el filtro del padre " +
    "no está aplicando, y la serie de Colombia acaba de saltar siete números");
});

test("GOS-129 · sin empresa, la serie del padre queda como estaba", () => {
  // No se acota por un padre que no se preguntó: con empresa nula el helper
  // devuelve la serie compartida, sin segmento y sin filtro.
  const c = consecutivo.porEmpresaDelPadre("NOV", "ct_delivery_issues", "issue_code", 5,
    { padre: "ct_dispatches", fk: "dispatch_id", organizationId: null });
  assert.match(c, /^NOV-2026-\d{5}$/, `sin empresa no se inventa segmento: ${c}`);
});

test("GOS-129 · un padre con nombre que no es identificador se rechaza", () => {
  // El filtro se arma por interpolación de texto, así que el nombre del padre
  // se valida igual que el de la tabla. Sin esto, un nombre con comillas sería
  // inyección en el SQL del contador.
  assert.throws(() => consecutivo.porEmpresaDelPadre("NOV", "t", "c", 5,
    { padre: "ct_dispatches; DROP TABLE users", fk: "dispatch_id", organizationId: 1 }),
    /no es un identificador/);
});

test("GOS-130 · la autorización, la auditoría, el hallazgo y el costeo", () => {
  // Las cuatro de este ciclo. `authorization_requests` ya tenía columna desde
  // GOS-83; las otras tres la reciben acá, y las cuatro se cuentan por ella.
  const co = ORG("GLV"), us = ORG("GLVUS");
  const series = [
    ["AUT", "authorization_requests", "request_code", 5],
    ["AUD", "mg_audits", "audit_code", 5],
    ["HAL", "mg_findings", "finding_code", 5],
    ["COST", "agro_costings", "costing_code", 5],
  ];
  for (const [prefijo, tabla, columna, ancho] of series) {
    const siguiente = (org) => consecutivo.porPrefijoYAnio(
      prefijo, tabla, columna, ancho, { organizationId: org });
    assert.equal(siguiente(co), `${prefijo}-GLV-2026-00001`, `${tabla} en Colombia`);
    assert.equal(siguiente(us), `${prefijo}-GLVUS-2026-00001`,
      `${tabla}: Miami NO continúa la serie de Colombia`);
  }
});

test("GOS-130 · las tres tablas nuevas tienen de verdad la columna", () => {
  // La prueba de arriba pasaría igual si la columna no existiera... no: la
  // consulta reventaría con «no such column», que es exactamente cómo se
  // descubrió el defecto de `client_deliveries` en GOS-128. Esto lo dice
  // directo, para que el motivo quede nombrado y no haya que deducirlo de un
  // error de SQLite.
  for (const t of ["mg_audits", "mg_findings", "agro_costings", "vet_inspections",
                   "client_deliveries"]) {
    const tiene = db.prepare(`PRAGMA table_info(${t})`).all()
      .some(c => c.name === "organization_id");
    assert.equal(tiene, true, `${t} necesita organization_id para numerar por empresa`);
  }
});

test("GOS-131 · las seis últimas series separan por empresa", () => {
  const co = ORG("GLV"), us = ORG("GLVUS");
  const series = [
    ["SOP", "doc_issuances", "issuance_code", 6],
    ["OPS", "logistics_ops", "operation_number", 4],
    ["FIX", "charter_fixtures", "fixture_number", 4],
    ["EVD", "visual_evidence", "evidence_number", 4],
    ["CNT", "count_events", "event_number", 4],
  ];
  for (const [prefijo, tabla, columna, ancho] of series) {
    const siguiente = (org) => consecutivo.porPrefijoYAnio(
      prefijo, tabla, columna, ancho, { organizationId: org });
    assert.equal(siguiente(co), `${prefijo}-GLV-2026-${"1".padStart(ancho, "0")}`, tabla);
    assert.equal(siguiente(us), `${prefijo}-GLVUS-2026-${"1".padStart(ancho, "0")}`,
      `${tabla}: Miami NO continúa la serie de Colombia`);
  }
});

test("GOS-131 · el código de operación, que es LLAVE PRIMARIA, ya no choca", () => {
  // Acá la serie compartida no daba un código feo: daba un alta que REVIENTA.
  // `operations.id` es la llave primaria, así que la cuarta exportación de
  // granos de Colombia de la segunda empresa chocaba con la de la primera.
  const co = ORG("GLV"), us = ORG("GLVUS");
  const codigo = (org) => consecutivo.porPrefijoYAnio(
    "CO-GR", "operations", "id", 3, { organizationId: org });
  const alta = (id, org) => db.prepare(
    "INSERT INTO operations (id, product_category, organization_id) VALUES (?,'COMMODITIES',?)")
    .run(id, org);

  const a = codigo(co); alta(a, co);
  const b = codigo(us);
  assert.notEqual(b, a, "las dos empresas pedían el MISMO id de operación");
  alta(b, us);  // y por eso esto no revienta

  assert.equal(codigo(co), "CO-GR-GLV-2026-002",
    "la serie de Colombia sigue en su propio número");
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
  // ─── GOS-131 · LA LISTA QUEDÓ VACÍA, Y ESO NO LA JUBILA ───────────────────
  //
  // Las veintinueve series del sistema numeran por empresa. La lista se queda
  // acá, vacía: ahora su trabajo es el inverso del que tenía. Antes decía qué
  // faltaba; ahora cualquier serie nueva que nazca compartida aparece sola y
  // la prueba falla con el archivo señalado.
  //
  // Es la misma forma que tiene `tests/omisiones-con-motivo.test.js` desde que
  // su lista llegó a cero.
  const PENDIENTES = [];

  // ─── GOS-129 · LA DETECTORA MIRA LOS LLAMADORES, NO SOLO EL AYUDANTE ──────
  //
  // MI DEFECTO, Y LO VI AL CORRER ESTO
  //
  // Nueve de los diecisiete sitios NO llaman a `porPrefijoYAnio` directo: lo
  // llaman a través de un `nextCode(tabla, columna, prefijo)` propio del
  // módulo. Al pasarle la empresa a ESE ayudante, el archivo entero desapareció
  // de la lista —el ayudante ya menciona `organizationId`— aunque tres de sus
  // siete llamadores siguen compartiendo la serie.
  //
  // O sea: la detectora se puso verde midiendo el ayudante en vez de los
  // llamadores, que es la clase de detector que se vuelve un sello de goma.
  //
  // Ahora cuenta los ARGUMENTOS de cada llamada al ayudante: una llamada
  // migrada pasa la empresa como cuarto argumento. `services/consecutivo.js`
  // queda fuera del barrido porque es la IMPLEMENTACIÓN —su rama «sin empresa»
  // es el comportamiento documentado, no un llamador sin migrar—.
  const argumentos = (s) => {
    let d = 0, n = s.trim() ? 1 : 0;
    for (const ch of s) {
      if ("([{".includes(ch)) d++;
      else if (")]}".includes(ch)) d--;
      else if (ch === "," && d === 0) n++;
    }
    return n;
  };

  const sinEmpresa = [];
  const conEmpresa = [];
  for (const dir of ["services", "routes"]) {
    for (const f of fs.readdirSync(path.join(RAIZ, dir)).filter(x => x.endsWith(".js"))) {
      const rel = `${dir}/${f}`;
      // Los comentarios se blanquean: este archivo y `consecutivo.js` CITAN la
      // llamada al explicar el defecto. Es la trampa que este repositorio ya
      // pagó seis veces.
      const src = fs.readFileSync(path.join(RAIZ, rel), "utf8")
        .split("\n").map(l => (/^\s*(\/\/|\*|\/\*)/.test(l) ? "" : l)).join("\n");
      for (const m of src.matchAll(/porPrefijoYAnio\(([\s\S]{0,300}?)\)\s*;/g)) {
        // GOS-130 · Una llamada SIN literal de texto no numera ningún
        // documento: reenvía lo que le pasaron —`porPrefijoYAnio(prefijo,
        // tabla, columna, 5)`— y es la rama «sin empresa» del ayudante del
        // módulo, que es comportamiento documentado y no un sitio sin migrar.
        //
        // La serie de un documento SIEMPRE nombra su tabla y su prefijo con
        // texto literal, así que esa es la marca que distingue a las dos. Sin
        // esto, el trinquete acusaba a `entityCreate` y a `consecutivo` por su
        // propio ayudante y la lista dejaba de significar «series compartidas».
        if (!/['"`]/.test(m[1])) continue;
        if (m[1].includes("organizationId")) conEmpresa.push(rel);
        else sinEmpresa.push(rel);
      }
      for (const m of src.matchAll(/(?<!function )\bnext(?:Code|Codigo)\(([\s\S]{0,300}?)\)\s*;/g)) {
        if (!/['"`]/.test(m[1])) continue;
        if (m[1].includes("organizationId") || argumentos(m[1]) >= 4) conEmpresa.push(rel);
        else sinEmpresa.push(rel);
      }
    }
  }

  // ─── GOS-131 · LA CUENTA, MEDIDA, PORQUE LA MÍA ESTABA MAL ────────────────
  //
  // En los mensajes de GOS-129 y GOS-130 escribí «van doce de dieciocho» y
  // «dieciséis de dieciocho». El dieciocho era el conteo ORIGINAL de diecisiete
  // sitios más uno, y el conteo real creció mientras trabajaba: la detectora se
  // afinó dos veces y aparecieron llamadas que el patrón viejo no veía.
  //
  // Así que el denominador que le reporté al dueño no era el verdadero. Un
  // número de avance sacado de mi cuenta y no de una medición es exactamente
  // la clase de afirmación que este archivo existe para no hacer: ahora la
  // cuenta sale de acá, y si alguien agrega una serie el número se mueve solo.
  assert.equal(sinEmpresa.length, 0,
    `series que todavía comparten numeración: ${sinEmpresa.length}. ` +
    "Si subió, se agregó una serie compartida. Si bajó, actualice el número.");
  assert.ok(conEmpresa.length >= 29,
    `series que ya numeran por empresa: ${conEmpresa.length}, y eran 29. ` +
    "Si bajó, una migrada se revirtió.");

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

test("GOS-130 · la detectora distingue un reenvío de una serie de documento", () => {
  // La regla que acabo de agregar, fijada: la serie de un documento nombra su
  // tabla con texto literal; un reenvío solo pasa variables. Sin esta prueba,
  // ensanchar el «continue» para que una lista quedara verde no costaría nada,
  // y así es como un trinquete se vuelve un adorno.
  const reenvio = 'return consecutivo.porPrefijoYAnio(prefijo, tabla, columna, 5);';
  const serie   = 'const c = consecutivo.porPrefijoYAnio("COST", "agro_costings", "costing_code", 5);';
  const re = /porPrefijoYAnio\(([\s\S]{0,300}?)\)\s*;/g;
  assert.equal(/['"`]/.test([...reenvio.matchAll(re)][0][1]), false, "reenvío: sin literal");
  re.lastIndex = 0;
  assert.equal(/['"`]/.test([...serie.matchAll(re)][0][1]), true, "serie: con literal");
});

test("GOS-129 · la detectora reconoce un AYUDANTE llamado sin empresa", () => {
  // El defecto que acabo de cometer: pasarle la empresa al ayudante del módulo
  // sacaba el archivo de la lista aunque sus llamadores no la pasaran. Esto fija
  // la regla por la que ahora se mide: cuarto argumento o no está migrado.
  const argumentos = (s) => {
    let d = 0, n = s.trim() ? 1 : 0;
    for (const ch of s) {
      if ("([{".includes(ch)) d++;
      else if (")]}".includes(ch)) d--;
      else if (ch === "," && d === 0) n++;
    }
    return n;
  };
  const re = /(?<!function )\bnext(?:Code|Codigo)\(([\s\S]{0,300}?)\)\s*;/g;
  const sin = 'const code = nextCode("mg_audits", "audit_code", "AUD");';
  const con = 'const code = nextCode("ct_advances", "advance_code", "ANT", { organizationId: o });';
  assert.equal(argumentos([...sin.matchAll(re)][0][1]), 3, "tres argumentos: sin empresa");
  re.lastIndex = 0;
  assert.equal(argumentos([...con.matchAll(re)][0][1]), 4, "cuatro argumentos: con empresa");

  // Y una llamada con la empresa POSICIONAL, que es la forma de `sst`,
  // `tariffs` y `clientReports`: también son cuatro.
  re.lastIndex = 0;
  const posicional = 'const code = nextCode("PT", "sst_work_permits", "permit_number", org);';
  assert.equal(argumentos([...posicional.matchAll(re)][0][1]), 4);

  // El paréntesis anidado no engaña al conteo: `organizacionDe(req)` es UN
  // argumento, no dos. Era la trampa obvia de contar comas a lo bruto.
  re.lastIndex = 0;
  const anidado = 'const code = nextCode("LIQ", "t", "c", organizacionDe(req, { a: 1 }));';
  assert.equal(argumentos([...anidado.matchAll(re)][0][1]), 4);
});

});
