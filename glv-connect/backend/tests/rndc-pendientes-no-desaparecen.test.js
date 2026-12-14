"use strict";
// GOS-287 · «Qué me falta por radicar» salía vacío
//
// CÓMO APARECIÓ
//
// Barriendo los comentarios que AFIRMAN que algo no existe y comprobándolos
// contra el esquema vivo. `routes/control-tower.js` decía: «`ct_dispatches` no
// tiene columna de organización —es deuda de la Fase 5 del alcance—». La tiene,
// y la tabla está registrada en `tenantScope`. El comentario se quedó viejo y
// la consulta con él.
//
// LO QUE PRODUCÍA, REPRODUCIDO ANTES DEL ARREGLO
//
// La consulta acotaba por la empresa de QUIEN CREÓ el despacho, con dos LEFT
// JOIN encadenados. Sembradas dos filas de la propia empresa —una sin despacho
// y otra con despacho— la consulta veía CERO:
//
//   · la de sin despacho, porque el LEFT JOIN deja el usuario en nulo;
//   · la de con despacho, porque `created_by` también puede ser nulo.
//
// Y `ct_rndc_queue` tiene columna propia justamente por eso: está registrada en
// `tenantScope` con el motivo escrito —`dispatch_id` es NULLABLE y de verdad
// llega nulo, así que no se puede acotar por el padre—.
//
// POR QUÉ ES GRAVE Y NO COSMÉTICO
//
// La pantalla es «qué me falta por radicar», y vacío ahí se lee como «no hay
// nada pendiente». El radicado del RNDC es con lo que el conductor responde en
// un puesto de control: creer que está radicado cuando no lo está se descubre
// en la carretera.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que una fila SIN despacho se vea.
// 2. Que una fila con despacho de creador nulo se vea.
// 3. Que la de otra empresa NO se vea —la otra mitad: una consulta que lo trae
//    todo también pasaría las dos de arriba—.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-rndc-pendientes";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const OTRA = H.makeOrg("GOS287-OTRA");
const JEFE = H.seed("gos287_jefe", "SUPER_ADMIN");
const AJENO = H.seed("gos287_ajeno", "SUPER_ADMIN", { orgId: OTRA });

let n = 0;
// Se siembra DIRECTO en la tabla y es a propósito: lo que se mide es la lectura
// con filas que la ruta de encolar no produce —sin despacho, y con un despacho
// de creador nulo—, que son exactamente los dos casos que desaparecían.
function enCola(org, { dispatchId = null } = {}) {
  n += 1;
  return db.prepare(`INSERT INTO ct_rndc_queue
      (dispatch_id, process_id, process_name, payload, status, organization_id)
    VALUES (?, ?, 'Manifiesto de carga', '{"x":1}', 'PENDIENTE', ?)`)
    .run(dispatchId, `P${1000 + n}`, org).lastInsertRowid;
}

function despachoSinAutor(org) {
  n += 1;
  return db.prepare(`INSERT INTO ct_dispatches (dispatch_code, organization_id, created_by)
    VALUES (?, ?, NULL)`).run(`DSP-287-${n}`, org).lastInsertRowid;
}

describe("Los pendientes del RNDC no desaparecen", () => {

test("la fila SIN despacho y la de creador nulo se ven; la ajena no", async () => {
  const sinDespacho = enCola(H.GLV);
  const conDespacho = enCola(H.GLV, { dispatchId: despachoSinAutor(H.GLV) });
  const ajena = enCola(OTRA, { dispatchId: despachoSinAutor(OTRA) });

  const r = await call("GET", "/control-tower/rndc/pendientes", { token: JEFE.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = (r.body.pendientes || []).map(x => x.id);

  assert.ok(ids.includes(sinDespacho),
    "la fila sin despacho desapareció: es el caso para el que existe la columna " +
    "propia de la cola. " + JSON.stringify(ids));
  assert.ok(ids.includes(conDespacho),
    "la fila cuyo despacho no tiene autor desapareció: `created_by` puede ser " +
    "nulo y la consulta se apoyaba en él. " + JSON.stringify(ids));

  // La otra mitad. Sin esto, una consulta que devolviera TODO pasaría lo de
  // arriba y habría cambiado una fuga por otra.
  assert.ok(!ids.includes(ajena),
    "se ve la cola de otra empresa: trae la placa, el conductor y el flete. " +
    JSON.stringify(ids));
});

test("la otra empresa ve la suya y solo la suya", async () => {
  const r = await call("GET", "/control-tower/rndc/pendientes", { token: AJENO.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const filas = r.body.pendientes || [];
  assert.ok(filas.length > 0, "la otra empresa no ve ni la suya: " + JSON.stringify(filas));
  for (const f of filas) {
    assert.equal(
      db.prepare("SELECT organization_id FROM ct_rndc_queue WHERE id = ?").get(f.id).organization_id,
      OTRA, "le llegó una fila que no es suya: " + JSON.stringify(f));
  }
});

});
