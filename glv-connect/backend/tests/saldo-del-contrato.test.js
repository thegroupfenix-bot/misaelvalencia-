"use strict";
// ─── GOS-494 · EL SALDO DE UN CONTRATO ──────────────────────────────────────
//
// DE DÓNDE SALE, Y ES UNA RESPUESTA DEL DUEÑO
//
//   «Vendemos sí por contrato UNA SOLA ENTREGA y POR VARIAS ENTREGAS, así
//    vendemos actualmente.»
//
// LO QUE FALTABA
//
// El contrato existía como documento —cliente, producto, cabezas, precio— y
// NADA decía cuántas de esas cabezas ya salieron. La cifra que decide si hay
// que salir a comprar ganado vivía en la cabeza de alguien o en un Excel.
//
// Una entrega sola no es un caso distinto: es un contrato con un embarque. Por
// eso no hay dos mecanismos.
//
// LO QUE DEFIENDE
//
//   1. CONTROL POSITIVO · se imputa una entrega y el saldo baja.
//   2. VARIAS ENTREGAS SUMAN, y el saldo es lo contratado menos lo entregado.
//   3. LO ANULADO NO CUENTA, y anular exige motivo. Una entrega anulada que
//      siguiera sumando dejaría el saldo mintiendo justo después de corregir
//      un error.
//   4. PASARSE SE AVISA Y NO SE BLOQUEA. Qué debe hacer el sistema al pasarse
//      es la única pregunta que la respuesta del dueño dejó abierta (P72), y
//      decidirla por él sería inventarse una regla del negocio.
//   5. ENTREGAR CONTRA UN CONTRATO NO ACTIVO TAMBIÉN SE AVISA, por lo mismo.
//   6. SIN CANTIDAD CONTRATADA NO HAY SALDO, Y SE DICE. Devolver cero haría
//      creer que ya se entregó todo.
//   7. NO CRUZA DE EMPRESA.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-saldo-contrato";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const ent = require("../services/spaEntregas");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv.close());

const ORG_B = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'SALB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('SALB', 'Otra del grupo para saldo', 'PROPIA')`).run().lastInsertRowid;
})();

const ADMIN = H.seed("sal_admin", "SUPER_ADMIN");
const DE_B  = H.seed("sal_de_b", "SUPER_ADMIN", { orgId: ORG_B });
const ORG_A = ADMIN.organization_id;

let n = 0;
function contrato({ org = ORG_A, cabezas = 5000, estado = "Activo" } = {}) {
  const id = `SPA-SAL-${++n}`;
  db.prepare(`INSERT INTO documents
      (id, type, status, client, agent, date, destination, product,
       headcount, avg_weight, price_per_kg, currency, organization_id)
    VALUES (?, 'SPA', ?, 'Comprador del Golfo', 'Agente', '2026-12-18', 'SA',
            'Bovino en pie', ?, 420, 4.5, 'USD', ?)`)
    .run(id, estado, cabezas, org);
  return id;
}

describe("El saldo de un contrato", () => {

// ─── 1 y 2 · EL SALDO BAJA, Y VARIAS ENTREGAS SUMAN ────────────────────────

test("una entrega baja el saldo", () => {
  const id = contrato({ cabezas: 5000 });

  // Control positivo: antes de entregar nada, el saldo es todo lo contratado.
  const antes = ent.saldo(id, ADMIN);
  assert.equal(antes.ok, true, JSON.stringify(antes));
  assert.equal(antes.contratado, 5000);
  assert.equal(antes.entregado, 0);
  assert.equal(antes.restante, 5000,
    "el control positivo falló: sin entregas el saldo es todo lo contratado");

  const r = ent.imputar({ documentId: id, cantidad: 800 }, ADMIN);
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.entregado, 800);
  assert.equal(s.restante, 4200);
  assert.equal(s.pct, 16);
  assert.equal(s.unidad, "cabezas");
});

test("varias entregas suman, que es como se vende de verdad", () => {
  const id = contrato({ cabezas: 5000 });
  for (const q of [800, 1200, 900]) {
    assert.equal(ent.imputar({ documentId: id, cantidad: q }, ADMIN).ok, true);
  }
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.entregado, 2900);
  assert.equal(s.restante, 2100,
    `el saldo no resta bien: ${JSON.stringify(s)}`);
});

test("una sola entrega no es un caso aparte: es un contrato con un embarque", () => {
  const id = contrato({ cabezas: 600 });
  ent.imputar({ documentId: id, cantidad: 600 }, ADMIN);
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.restante, 0);
  assert.equal(s.pct, 100);
  assert.equal(s.excedido, false, "entregar exactamente lo pactado no es pasarse");
});

// ─── 3 · LO ANULADO NO CUENTA ──────────────────────────────────────────────

test("anular una entrega la quita del saldo, y exige motivo", () => {
  const id = contrato({ cabezas: 1000 });
  const e = ent.imputar({ documentId: id, cantidad: 400 }, ADMIN);
  assert.equal(ent.saldo(id, ADMIN).restante, 600);

  const sinMotivo = ent.anular(e.entrega_id, "", ADMIN);
  assert.equal(sinMotivo.ok, false);
  assert.equal(sinMotivo.error, "MOTIVO_REQUERIDO", JSON.stringify(sinMotivo));

  const r = ent.anular(e.entrega_id, "Se cargó dos veces el mismo embarque.", ADMIN);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(ent.saldo(id, ADMIN).restante, 1000,
    "la entrega anulada siguió contando: el saldo miente justo después de " +
    "corregir un error");

  // SE ANULA, NO SE BORRA: el rastro tiene que quedar.
  const l = ent.lista(id, ADMIN);
  assert.equal(l.entregas.length, 1, "la entrega desapareció en vez de anularse");
  assert.match(l.entregas[0].anulada_motivo, /dos veces/);
});

// ─── 4 y 5 · LOS DOS AVISOS, QUE NO BLOQUEAN ───────────────────────────────

// ─── GOS-505 · ESTA REGLA CAMBIÓ, Y POR LA MEJOR RAZÓN ─────────────────────
//
// Esta prueba decía «pasarse se avisa y NO se bloquea», y era correcta cuando
// se escribió: era el valor por omisión DECLARADO mientras la P72 estuviera
// sin contestar, con el motivo escrito --bloquear por una regla que no se
// puede citar paraliza embarques que hoy salen--.
//
// El dueño la contestó el 19 de diciembre de 2026:
//
//   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
//    que agregue y tenga esa facultad: un jefe, director o coordinador,
//    agregando informe y trazabilidad de esto.»
//
// Así que ahora bloquea. La prueba no se borró: se dio vuelta, y queda el
// rastro de que el comportamiento anterior era deliberado y no un descuido.
test("pasarse de lo contratado BLOQUEA y abre una novedad", () => {
  const id = contrato({ cabezas: 1000 });
  const r = ent.imputar({ documentId: id, cantidad: 1200 }, ADMIN);

  assert.equal(r.ok, false, "desde la respuesta del dueño, pasarse bloquea");
  assert.equal(r.error, "EXCESO_SIN_HABILITAR");
  assert.ok(r.novedad_id, "y deja la novedad abierta, que es el rastro");
  assert.equal(r.exceso, 200);

  // Y LO QUE MÁS IMPORTA: la entrega NO quedó escrita. Un bloqueo que igual
  // inserta es peor que no bloquear, porque deja el dato y además dice que no
  // lo dejó.
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.entregado, 0, "un bloqueo no puede dejar la entrega escrita");
  assert.equal(s.restante, 1000);
});

test("entregar contra un contrato no activo se avisa y NO se bloquea", () => {
  const id = contrato({ cabezas: 1000, estado: "Pendiente" });
  const r = ent.imputar({ documentId: id, cantidad: 100 }, ADMIN);
  assert.equal(r.ok, true);
  assert.match(r.aviso || "", /no activo|Pendiente/,
    `no avisó del contrato sin activar: ${JSON.stringify(r)}`);
});

test("y sobre un contrato activo y dentro de lo pactado NO avisa nada", () => {
  // Un aviso que sale siempre se aprende a ignorar.
  const id = contrato({ cabezas: 1000, estado: "Activo" });
  const r = ent.imputar({ documentId: id, cantidad: 100 }, ADMIN);
  assert.equal(r.aviso, undefined,
    `avisó donde no correspondía: ${JSON.stringify(r)}`);
});

// ─── 6 · SIN CANTIDAD CONTRATADA NO HAY SALDO ──────────────────────────────

test("sin cantidad contratada lo dice, en vez de devolver cero", () => {
  const id = contrato({ cabezas: 0 });
  ent.imputar({ documentId: id, cantidad: 300 }, ADMIN);
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.contratado, null);
  assert.equal(s.restante, null,
    "devolvió un saldo sobre una cantidad que nadie declaró");
  assert.equal(s.entregado, 300, "lo despachado sí se tiene que ver");
  assert.match(s.sin_saldo, /no declara una cantidad/);
});

// ─── 7 · NO CRUZA DE EMPRESA ───────────────────────────────────────────────

test("B no imputa ni lee el saldo de un contrato de A", () => {
  const id = contrato({ org: ORG_A });
  assert.equal(ent.imputar({ documentId: id, cantidad: 10 }, ADMIN).ok, true,
    "el control positivo falló: A no pudo imputar en el suyo");

  const deB = ent.imputar({ documentId: id, cantidad: 999 }, DE_B);
  assert.equal(deB.ok, false);
  assert.equal(deB.error, "CONTRATO_NO_ENCONTRADO",
    `B imputó una entrega en un contrato de A: ${JSON.stringify(deB)}`);

  const leido = ent.saldo(id, DE_B);
  assert.equal(leido.ok, false);
  assert.equal(leido.error, "CONTRATO_NO_ENCONTRADO");
});

// ─── Por HTTP, que es el contrato real ─────────────────────────────────────

test("el ciclo completo funciona por HTTP", async () => {
  const id = contrato({ cabezas: 2000 });
  const A = { token: ADMIN.token };

  const puesta = await call("POST", `/documents/${id}/entregas`,
    { ...A, body: { cantidad: 500, nota: "Primer embarque" } });
  assert.equal(puesta.status, 200, JSON.stringify(puesta.body));

  const r = await call("GET", `/documents/${id}/entregas`, A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.restante, 1500);
  assert.equal(r.body.entregas.length, 1);

  const an = await call("POST", `/documents/entregas/${puesta.body.entrega_id}/anular`,
    { ...A, body: { motivo: "El embarque no salió." } });
  assert.equal(an.status, 200, JSON.stringify(an.body));

  const r2 = await call("GET", `/documents/${id}/entregas`, A);
  assert.equal(r2.body.restante, 2000, "anular no devolvió el saldo");
});

});
