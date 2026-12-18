"use strict";
// ─── GOS-488 · LA SERIE POR MES DEL INFORME EJECUTIVO ───────────────────────
//
// Un informe ejecutivo sin tendencia es una foto. `/reports/executive` devuelve
// el presente y nada decía si sube o baja.
//
// LO QUE ESTE ARCHIVO DEFIENDE, Y CADA COSA PORQUE SIN ELLA EL NÚMERO MIENTE
//
//   1. CONTROL POSITIVO · la serie trae lo que se sembró. Sin esto, todo lo de
//      abajo pasaría con la ruta devolviendo listas vacías: es el error que ya
//      cometí cuatro veces en esta corrida.
//
//   2. POR MONEDA, NUNCA SUMADAS. Un mes que suma pesos con dólares parece
//      exacto y no lo es. Misma regla que el gráfico de bodegas y que
//      GOS-465/466.
//
//   3. POR TIPO DE DOCUMENTO, NUNCA SUMADOS. `commercial_documents` guarda
//      PROFORMA y COMMERCIAL_INVOICE, y el MISMO embarque pasa por las dos: la
//      proforma primero, la factura comercial después. Sumarlas cuenta el
//      embarque DOS VECES y duplica el mes. Separadas dicen además algo que el
//      total escondería: cuánto se proformó contra cuánto se facturó.
//
//      (Y el vocabulario salió de la BASE, no de mi memoria: escribí «SCO, FCO,
//      SPA» tomándolo de los rótulos de los botones y la restricción CHECK me
//      corrigió. Es la octava vez en esta corrida que escribo un nombre de
//      memoria y el esquema tiene razón.)
//
//   4. LO ANULADO NO CUENTA. Un documento cancelado no es negocio.
//
//   5. NO CRUZA DE EMPRESA. La serie es plata: el mes de una empresa no puede
//      llevar los documentos de otra.
//
//   6. LOS MESES SIN MOVIMIENTO VIENEN EN CERO, no faltan. Un hueco se dibuja
//      como una línea que salta de marzo a mayo y se lee «no hubo datos»;
//      cero es información y es otra cosa.
//
//   7. LA PLATA VIENE EN UNIDADES MENORES, entera. Dividir por cien en el
//      servidor metería coma flotante en el único sitio donde el dinero es
//      entero.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-serie-por-mes";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const fecha = require("../utils/fechaLocal");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'SERB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('SERB', 'Otra del grupo para la serie', 'PROPIA')`).run().lastInsertRowid;
})();

const DE_A = H.seed("ser_de_a", "SUPER_ADMIN");
const DE_B = H.seed("ser_de_b", "SUPER_ADMIN", { orgId: ORG_B });
const ORG_A = DE_A.organization_id;

const MES = fecha.hoy().slice(0, 7);
const DIA = `${MES}-15`;

// `legal_entity_id` es NOT NULL y cada entidad legal tiene SU empresa. Se busca
// la de la empresa que se está sembrando, no una fija: sembrar un documento de
// B con la entidad legal de A haría pasar la prueba de aislamiento por la razón
// equivocada.
function entidadDe(org) {
  const y = db.prepare(
    "SELECT id FROM legal_entities WHERE organization_id = ? LIMIT 1").get(org);
  if (y) return y.id;
  return db.prepare(`INSERT INTO legal_entities
      (legal_name, country_code, active, created_by, organization_id)
    VALUES (?, 'CO', 1, ?, ?)`)
    .run(`Entidad de prueba ${org}`, DE_A.id, org).lastInsertRowid;
}

// Las obligatorias salen de `PRAGMA table_info` de una vez y no de a una:
// `document_number, document_type, legal_entity_id, client_id, currency_code,
// issue_date, created_by`. Descubrirlas por ensayo y error cuesta una corrida
// por columna, y lo hice dos veces antes de acordarme.
//
// EL CLIENTE ES DEL GRUPO, no de una empresa: `clients` no lleva columna de
// empresa a propósito, y por qué está escrito encima de la tabla (GOS-485). Así
// que uno solo alcanza para las dos.
const CLIENTE = db.prepare(
  `INSERT INTO clients (type, name) VALUES ('buyer', 'Comprador de prueba')`)
  .run().lastInsertRowid;

let n = 0;
function documento({ org = ORG_A, tipo = "PROFORMA", moneda = "COP",
                     total = 1000000, dia = DIA, anulado = false } = {}) {
  const id = db.prepare(`INSERT INTO commercial_documents
      (document_number, document_type, currency_code, issue_date, total_minor,
       cancelled_at, created_by, organization_id, legal_entity_id, client_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(`DOC-${++n}`, tipo, moneda, dia, total,
         anulado ? `${dia} 10:00:00` : null, DE_A.id, org,
         entidadDe(org), CLIENTE).lastInsertRowid;
  return id;
}

const serie = (quien, meses) =>
  call("GET", `/reports/series${meses ? `?meses=${meses}` : ""}`, { token: quien.token });

const fila = (filas, { mes = MES, moneda = "COP", tipo } = {}) =>
  filas.find(r => r.mes === mes && r.moneda === moneda &&
                  (tipo === undefined || r.tipo === tipo));

describe("La serie por mes del informe ejecutivo", () => {

// ─── 1 · CONTROL POSITIVO ──────────────────────────────────────────────────

test("la serie trae lo que se sembró, con su mes y su moneda", async () => {
  documento({ total: 5000000 });
  const r = await serie(DE_A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const f = fila(r.body.comercial, { tipo: "PROFORMA" });
  assert.ok(f, `el control positivo falló: no está el mes sembrado: ${
    JSON.stringify(r.body.comercial)}`);
  assert.equal(f.total_minor, 5000000);
  assert.equal(f.cuantos, 1);
  // Y dice de qué fecha salen los meses. Quien lee una tendencia tiene derecho
  // a saber qué la ordena: no es lo mismo la de emisión que la de pago.
  assert.equal(r.body.fecha_usada, "issue_date");

  // LAS DOS CIFRAS, Y QUE CONCUERDEN. `total_minor` es la autoritativa —entera,
  // exacta— y `total` es la misma pasada por el motor de dinero para poder
  // DIBUJARLA. Si la pantalla dividiera por cien por su cuenta, funcionaría con
  // el peso, el dólar y el real, y se rompería callada el día que entre una
  // moneda sin centavos.
  assert.equal(f.total, 50000,
    `la cifra para dibujar no concuerda con la autoritativa: ${JSON.stringify(f)}`);
});

// ─── 2 · POR MONEDA, NUNCA SUMADAS ─────────────────────────────────────────

test("dos monedas en el mismo mes salen separadas, no sumadas", async () => {
  const antesCop = fila((await serie(DE_A)).body.comercial,
                        { tipo: "COMMERCIAL_INVOICE" })?.total_minor || 0;
  documento({ tipo: "COMMERCIAL_INVOICE", moneda: "COP", total: 3000000 });
  documento({ tipo: "COMMERCIAL_INVOICE", moneda: "USD", total: 700 });

  const r = await serie(DE_A);
  const cop = fila(r.body.comercial, { moneda: "COP", tipo: "COMMERCIAL_INVOICE" });
  const usd = fila(r.body.comercial, { moneda: "USD", tipo: "COMMERCIAL_INVOICE" });
  assert.ok(cop && usd, `faltan las dos monedas: ${JSON.stringify(r.body.comercial)}`);
  assert.equal(cop.total_minor, antesCop + 3000000);
  assert.equal(usd.total_minor, 700,
    "los dólares quedaron sumados con los pesos: un mes que mezcla monedas " +
    "parece exacto y no lo es");
  assert.ok(r.body.monedas.includes("COP") && r.body.monedas.includes("USD"));
});

// ─── 3 · POR TIPO, NUNCA SUMADOS ───────────────────────────────────────────

test("el mismo embarque, proformado y facturado, no se cuenta dos veces", async () => {
  // Un embarque recorre los dos documentos. Si la serie los sumara, este mes
  // saldría por el DOBLE de lo que de verdad se movió.
  const mes = "2026-03";
  documento({ tipo: "PROFORMA", total: 900000000, dia: `${mes}-10` });
  documento({ tipo: "COMMERCIAL_INVOICE", total: 900000000, dia: `${mes}-12` });

  const r = await serie(DE_A, 24);
  const delMes = r.body.comercial.filter(x => x.mes === mes && x.moneda === "COP");
  assert.equal(delMes.length, 2,
    `los dos tipos tienen que venir separados: ${JSON.stringify(delMes)}`);
  for (const x of delMes) {
    assert.equal(x.total_minor, 900000000,
      `${x.tipo} no trae su propio valor: ${JSON.stringify(x)}`);
  }
  // Y ninguna fila trae la suma de los dos, que es lo que no puede pasar.
  assert.ok(!delMes.some(x => x.total_minor === 1800000000),
    "una fila trae los dos sumados: el mismo embarque contado dos veces");
});

// ─── 4 · LO ANULADO NO CUENTA ──────────────────────────────────────────────

test("un documento anulado no infla el mes", async () => {
  const mes = "2026-05";
  documento({ tipo: "COMMERCIAL_INVOICE", total: 11000000, dia: `${mes}-02` });
  const antes = (await serie(DE_A, 24)).body.comercial
    .find(x => x.mes === mes && x.tipo === "COMMERCIAL_INVOICE");
  assert.ok(antes, "el control positivo falló: no está el mes");
  assert.equal(antes.total_minor, 11000000);

  documento({ tipo: "COMMERCIAL_INVOICE", total: 99000000, dia: `${mes}-03`, anulado: true });
  const despues = (await serie(DE_A, 24)).body.comercial
    .find(x => x.mes === mes && x.tipo === "COMMERCIAL_INVOICE");
  assert.equal(despues.total_minor, 11000000,
    "el anulado entró al mes: es plata que nadie va a cobrar");
  assert.equal(despues.cuantos, 1);
});

// ─── 5 · NO CRUZA DE EMPRESA ───────────────────────────────────────────────

test("el mes de una empresa no lleva los documentos de la otra", async () => {
  const mes = "2026-07";
  documento({ org: ORG_A, tipo: "PROFORMA", total: 4000000, dia: `${mes}-05` });

  // Control positivo en las dos direcciones: A sí lo ve.
  const vistoPorA = (await serie(DE_A, 24)).body.comercial
    .find(x => x.mes === mes && x.tipo === "PROFORMA");
  assert.ok(vistoPorA, "el control positivo falló: A no ve su propio documento");

  documento({ org: ORG_B, tipo: "PROFORMA", total: 88000000, dia: `${mes}-06` });
  const otraVez = (await serie(DE_A, 24)).body.comercial
    .find(x => x.mes === mes && x.tipo === "PROFORMA");
  assert.equal(otraVez.total_minor, 4000000,
    "el mes de A creció al sembrarle un documento a B: la serie cruza de empresa");

  const vistoPorB = (await serie(DE_B, 24)).body.comercial
    .find(x => x.mes === mes && x.tipo === "PROFORMA");
  assert.equal(vistoPorB?.total_minor, 88000000,
    "y B tiene que ver el suyo: el aislamiento vale en las dos direcciones");
});

// ─── 6 · LOS MESES VIENEN COMPLETOS ────────────────────────────────────────

test("devuelve la lista de meses completa, con los vacíos", async () => {
  const r = await serie(DE_A, 6);
  assert.equal(r.body.meses.length, 6,
    `faltan meses: ${JSON.stringify(r.body.meses)}`);
  assert.equal(r.body.meses[r.body.meses.length - 1], MES,
    "el último mes de la serie tiene que ser el actual");
  // Ordenados y sin repetir: una serie desordenada se dibuja como una línea
  // que va y vuelve.
  assert.deepEqual([...r.body.meses].sort(), r.body.meses);
  assert.equal(new Set(r.body.meses).size, 6);
});

test("el tope de meses no se puede desbordar", async () => {
  const r = await serie(DE_A, 9999);
  assert.ok(r.body.meses.length <= 36,
    `pidió 9999 meses y devolvió ${r.body.meses.length}`);
});

});
