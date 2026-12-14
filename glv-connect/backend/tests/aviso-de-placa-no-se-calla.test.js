"use strict";
// GOS-287 · El aviso de placa duplicada no se calla por un autor nulo
//
// LA MISMA NOTA VIEJA, EL OTRO SITIO
//
// `services/entityCreate.js` decía: «`ct_dispatches` no tiene columna de
// organización, así que se acota por la de quien lo creó». La tiene, y esa
// elección tenía un precio que el comentario no veía: el `JOIN users ON
// u.id = d.created_by` **no casa cuando `created_by` es nulo**, y entonces el
// aviso de que la misma placa ya tiene un despacho sin cerrar hoy simplemente
// no sale.
//
// `created_by` es NULLABLE y llega nulo: un despacho creado por una integración
// o por una siembra no tiene autor. Ese despacho era invisible para el aviso.
//
// POR QUÉ IMPORTA
//
// El aviso existe porque un despacho duplicado produce un manifiesto ante el
// ministerio para un viaje que nadie hizo. Un avisador que no avisa es peor que
// no tenerlo, porque se confía en él — ya pasó dos veces en este proyecto.
//
// Acotar por la columna además lo hace más exacto en la otra dirección: un
// duplicado capturado por OTRA persona de la misma empresa es un duplicado
// igual, y antes tampoco se veía si el primero no tenía autor.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-aviso-placa";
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

const OTRA = H.makeOrg("GOS287P-OTRA");
const ADMIN = H.seed("gos287p_admin", "SUPER_ADMIN");
const AJENO = H.seed("gos287p_ajeno", "SUPER_ADMIN", { orgId: OTRA });

const cuerpo = (placa) => ({ carrier_name: "Transportes GOS-287",
  vehicle_plate: placa, origin: "Cartagena", destination: "Bogotá",
  planned_kg: 34000, driver_document: "1098765432" });

describe("El aviso de placa duplicada no se calla", () => {

test("avisa aunque el primer despacho no tenga autor", async () => {
  // Un despacho de ESTA empresa, sin autor, de hoy y sin cerrar: el caso que el
  // JOIN dejaba invisible. Se siembra directo porque la ruta siempre pone autor.
  db.prepare(`INSERT INTO ct_dispatches
      (dispatch_code, vehicle_plate, state, organization_id, created_by)
    VALUES ('DSP-287P-1', 'SIN111', 'EN_RUTA', ?, NULL)`).run(H.GLV);

  const r = await call("POST", "/control-tower/dispatches",
    { token: ADMIN.token, body: cuerpo("SIN111") });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.aviso,
    "el aviso se calló porque el despacho anterior no tiene autor: el JOIN a " +
    "`users` no casaba y la placa repetida pasaba sin una sola señal. " +
    JSON.stringify(r.body));
  assert.equal(r.body.posible_duplicado[0].dispatch_code, "DSP-287P-1");
});

test("y NO avisa por un despacho de otra empresa con la misma placa", async () => {
  // La otra mitad. Las placas se repiten entre transportadoras contratadas por
  // varias empresas, así que un aviso que mirara todas filtraría el código de
  // despacho ajeno — que es el defecto que la acotación vino a cerrar.
  db.prepare(`INSERT INTO ct_dispatches
      (dispatch_code, vehicle_plate, state, organization_id, created_by)
    VALUES ('DSP-287P-AJENO', 'AJE222', 'EN_RUTA', ?, ?)`).run(OTRA, AJENO.id);

  const r = await call("POST", "/control-tower/dispatches",
    { token: ADMIN.token, body: cuerpo("AJE222") });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.aviso, undefined,
    "el aviso delató un despacho de otra empresa: " + JSON.stringify(r.body));
  assert.equal(r.body.posible_duplicado, undefined);
});

});
