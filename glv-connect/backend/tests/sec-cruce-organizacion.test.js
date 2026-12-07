"use strict";
// Segunda pasada de seguridad — ATAQUE AL SISTEMA CORRIENDO (2026-12-07).
//
// Cruce entre organizaciones en `operations_spine`, la ÚNICA tabla que hoy
// lleva alcance de organización (ORG_SCOPED en services/tenantScope.js).
//
// El listado (`GET /operations-spine`) y el expediente (`GET /:id/dossier`)
// filtran por organización en el servicio. Pero dos rutas por id leían sus
// tablas hijas directamente, SIN verificar que la operación padre fuera de la
// organización de quien pregunta:
//
//   GET /operations-spine/:id/log              → operation_log (bitácora)
//   GET /operations-spine/:id/readiness/:stage → operation_evidence
//
// Un usuario de otra organización podía, pidiendo por id, leer la bitácora
// completa (acciones, fechas, nombre del operario) y la preparación de etapa
// de una operación ajena. Verificado en vivo antes de reparar.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "sec-cruce-org";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helpers/func-harness");

let server, base, call, orgB, opId;

before(async () => {
  const app = H.makeApp();
  const s = await H.start(app);
  server = s.server; base = s.base; call = H.client(base);

  orgB = H.makeOrg("SEC_ORGB", "Organización B");

  // Un DIRECTOR de GLV abre una operación con un cliente identificable.
  const aGlv = H.seed("co_glv", "DIRECTOR", { orgId: H.GLV });
  const open = await call("POST", "/operations-spine", {
    token: aGlv.token,
    body: { operationKind: "IMPORTACION", clientName: "Cliente Confidencial GLV",
            product: "café verde", quantity: 20, uom: "TON" },
  });
  assert.equal(open.status, 200, "la operación de GLV debe abrirse");
  opId = open.body.id;
});
after(() => server && server.close());

test("el expediente por id de otra organización devuelve NOT_FOUND (ya estaba bien)", async () => {
  const b = H.seed("co_orgb_1", "DIRECTOR", { orgId: orgB });
  const r = await call("GET", `/operations-spine/${opId}/dossier`, { token: b.token });
  assert.equal(r.status, 404);
});

test("ATAQUE: la bitácora por id NO se filtra a otra organización", async () => {
  const b = H.seed("co_orgb_2", "DIRECTOR", { orgId: orgB });
  const r = await call("GET", `/operations-spine/${opId}/log`, { token: b.token });
  assert.equal(r.status, 404, "la bitácora de una operación ajena debe responder NOT_FOUND");
  assert.ok(!r.body?.log, "no debe devolver filas de bitácora de otra organización");
});

test("ATAQUE: la preparación de etapa por id NO se filtra a otra organización", async () => {
  const b = H.seed("co_orgb_3", "DIRECTOR", { orgId: orgB });
  const r = await call("GET", `/operations-spine/${opId}/readiness/COMERCIAL`, { token: b.token });
  assert.equal(r.status, 404, "la preparación de etapa de una operación ajena debe responder NOT_FOUND");
  assert.ok(r.body?.evidence === undefined, "no debe devolver la evidencia de otra organización");
});

test("LEGÍTIMO: la misma organización sí ve su bitácora y su preparación de etapa", async () => {
  const a = H.seed("co_glv_2", "DIRECTOR", { orgId: H.GLV });
  const log = await call("GET", `/operations-spine/${opId}/log`, { token: a.token });
  assert.equal(log.status, 200);
  assert.ok(Array.isArray(log.body.log) && log.body.log.length >= 1, "debe ver su propia bitácora");

  const ready = await call("GET", `/operations-spine/${opId}/readiness/COMERCIAL`, { token: a.token });
  assert.equal(ready.status, 200);
  assert.ok(Array.isArray(ready.body.evidence), "debe ver su propia preparación de etapa");
});
