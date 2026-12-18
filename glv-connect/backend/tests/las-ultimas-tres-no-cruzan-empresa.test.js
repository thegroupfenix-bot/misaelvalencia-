"use strict";
// ─── GOS-482 · LAS ÚLTIMAS TRES TABLAS ACOTADAS, PROBADAS POR CONDUCTA ──────
//
// POR QUÉ ESTE ARCHIVO
//
// 85 tablas llevan columna de empresa y están registradas como acotadas. Una
// detectora estática comprueba que la columna EXISTA. Eso no basta, y lo
// aprendimos caro: las dos fugas reales de los últimos ciclos tenían la columna
// llena y ninguna lectura la filtraba. **Una columna llena que no decide nada
// es la peor forma del defecto, porque parece resuelto.**
//
// Quedaban tres sin prueba de CONDUCTA. Este archivo las cierra:
//
//   · `fx_settings`       — el plazo de reintegro de divisas, por empresa
//   · `dsc_documents`     — los soportes de compra
//   · `client_deliveries` — lo que se le entregó a un cliente
//
// CADA UNA CON CONTROL POSITIVO PRIMERO. Sin eso, un camino roto por cualquier
// otra razón hace pasar todas las comprobaciones de abajo: es el error que ya
// cometí cuatro veces, la última hace un rato en este mismo ciclo, cuando leí
// un campo de respuesta que no existía y habría comparado cero contra cero.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-ultimas-tres";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const fx = require("../services/fxDeclarations");
const ps = require("../services/purchaseSupport");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv.close());

const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'U3B'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('U3B', 'Tercera del grupo', 'PROPIA')`).run().lastInsertRowid;
})();

const DE_A = H.seed("u3_de_a", "SUPER_ADMIN");
const DE_B = H.seed("u3_de_b", "SUPER_ADMIN", { orgId: ORG_B });
const ORG_A = DE_A.organization_id;

// ─── 1 · fx_settings · el plazo de reintegro ───────────────────────────────
//
// Este importa porque es un PLAZO LEGAL: el reintegro de divisas tiene un
// vencimiento, y si una empresa lee el plazo de otra, declara tarde o
// declara de más. No es un dato de pantalla, es una fecha con consecuencia.

describe("fx_settings · el plazo de reintegro es de cada empresa", () => {

test("cada empresa lee SU plazo, no el de la otra", () => {
  const a = fx.fijarPlazo({ days: 90, source: "Circular DCIN 10-4" }, DE_A);
  assert.equal(a.ok, true, JSON.stringify(a));
  const b = fx.fijarPlazo({ days: 120, source: "Caso especial de la filial" }, DE_B);
  assert.equal(b.ok, true, JSON.stringify(b));

  // Control positivo: cada una ve lo que acaba de fijar.
  assert.equal(fx.catalogos(DE_A).reintegro_days, 90,
    "el control positivo falló: A no ve el plazo que acaba de fijar");
  assert.equal(fx.catalogos(DE_B).reintegro_days, 120,
    "el control positivo falló: B no ve el plazo que acaba de fijar");

  // Y la fuente también, que es lo que alguien citaría en una auditoría.
  assert.match(fx.catalogos(DE_A).reintegro_source, /DCIN/,
    "A está leyendo la fuente de la otra empresa");
  assert.match(fx.catalogos(DE_B).reintegro_source, /filial/,
    "B está leyendo la fuente de la otra empresa");
});

test("fijar el plazo de una no le mueve el de la otra", () => {
  fx.fijarPlazo({ days: 45, source: "Cambio solo de A" }, DE_A);
  assert.equal(fx.catalogos(DE_B).reintegro_days, 120,
    "cambiar el plazo de A le cambió el de B: la configuración está " +
    "compartida cuando no debe estarlo");
  assert.equal(fx.catalogos(DE_A).reintegro_days, 45);
});

});

// ─── 2 · dsc_documents · los soportes de compra ────────────────────────────

describe("dsc_documents · el soporte de compra no se lee desde otra empresa", () => {

let idDeA;
test("control positivo: su propia empresa sí lo lee", () => {
  // Las columnas obligatorias salen de `PRAGMA table_info`, no de memoria:
  // `jurisdiction`, `supplier_name` e `issue_date` son NOT NULL sin defecto, y
  // escribirlas de memoria es el error que la base me corrige una y otra vez.
  idDeA = db.prepare(`INSERT INTO dsc_documents
      (doc_number, jurisdiction, supplier_name, issue_date, state,
       organization_id, created_by)
    VALUES ('SOP-A-0001', 'CO', 'Proveedor de A', '2026-12-01', 'BORRADOR', ?, ?)`)
    .run(ORG_A, DE_A.id).lastInsertRowid;

  const visto = ps.documentoEnAlcance(idDeA, { organizationId: ORG_A });
  assert.ok(visto, "el control positivo falló: A no ve su propio soporte");
  assert.equal(visto.doc_number, "SOP-A-0001");
});

test("la otra empresa no lo ve, ni adivinando el id", () => {
  // El id es un entero consecutivo: adivinarlo es trivial. Por eso la guarda
  // tiene que estar donde se toca el dato y no donde se recibe la petición.
  const visto = ps.documentoEnAlcance(idDeA, { organizationId: ORG_B });
  assert.equal(visto, undefined,
    `B leyó el soporte de compra de A pasando el id: ${JSON.stringify(visto)}`);
});

test("y con la empresa en nulo tampoco se abre la puerta", () => {
  // Un alcance sin empresa es el síntoma de un usuario mal configurado. No
  // puede significar «ve todo»: significa que no ve nada acotado.
  const visto = ps.documentoEnAlcance(idDeA, {});
  assert.equal(visto, undefined,
    "un alcance sin empresa abrió el soporte de otra: un usuario mal " +
    "configurado no puede volverse un usuario con más acceso");
});

});

// ─── 3 · client_deliveries · lo que se le entregó al cliente ───────────────
//
// Esta se prueba POR HTTP y no por el servicio, a propósito: la consulta de
// entregas vive en el enrutador y se apoya en que el expediente ya venga
// acotado —hay un comentario que lo afirma—. Una prueba del servicio no
// mediría esa cadena. Lo que se fija acá es la afirmación completa.

describe("client_deliveries · la entrega al cliente no cruza de empresa", () => {

test("B no ve el expediente de A, así que tampoco sus entregas", async () => {
  const A = { token: DE_A.token };
  const B = { token: DE_B.token };
  const o = await call("POST", "/client-reports/operations",
    { ...A, body: { client_name: "Cliente de A" } });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const d = await call("POST", `/client-reports/operations/${o.body.id}/documents`,
    { ...A, body: { doc_type: "BL", title: "Conocimiento de embarque" } });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  const e = await call("POST", `/client-reports/operations/${o.body.id}/deliveries`,
    { ...A, body: { document_ids: [d.body.id], channel: "CORREO",
                    recipient: "cliente@ejemplo.com" } });
  assert.equal(e.status, 200, JSON.stringify(e.body));

  // Control positivo: A sí ve su entrega. Sin esto, el 404 de abajo podría
  // venir de que la entrega nunca se creó.
  const vistoPorA = await call("GET", `/client-reports/operations/${o.body.id}`, A);
  assert.equal(vistoPorA.status, 200, JSON.stringify(vistoPorA.body));
  assert.equal((vistoPorA.body.deliveries ?? []).length, 1,
    `el control positivo falló: A no ve su propia entrega: ${
      JSON.stringify(vistoPorA.body.deliveries)}`);

  // Y ahora lo que importa.
  const vistoPorB = await call("GET", `/client-reports/operations/${o.body.id}`, B);
  assert.notEqual(vistoPorB.status, 200,
    `B abrió el expediente de A: ${JSON.stringify(vistoPorB.body)}`);
  const entregas = vistoPorB.body?.deliveries ?? [];
  assert.equal(entregas.length, 0,
    `B recibió las entregas de A —con el canal y el correo del cliente—: ${
      JSON.stringify(entregas)}`);
});

});
