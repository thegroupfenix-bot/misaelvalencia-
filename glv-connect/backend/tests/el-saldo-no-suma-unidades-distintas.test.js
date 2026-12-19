"use strict";
// GOS-500 · UN SALDO NO SE SUMA MEZCLANDO UNIDADES
//
// El defecto que cierra, y hay que describirlo con precisión porque es
// LATENTE, no vivo:
//
// `saldo()` hacía `SUM(cantidad)` sin mirar la columna `unidad`. Hoy eso no
// produce un número malo, y conviene decirlo sin inflarlo: la unidad se copia
// del contrato al imputar, y no existe ninguna ruta que permita cambiar
// `custom_unit` después --solo hay INSERT--, así que todas las entregas de un
// contrato llevan hoy la misma unidad.
//
// Lo que sí estaba mal es que `unidad` se guardaba y no se leía nunca. Una
// columna que no decide nada es exactamente como se veían las fugas entre
// empresas de los ciclos pasados: llena, y ninguna consulta mirándola. Y el
// comentario del propio esquema anticipa el caso --«si mañana alguien corrige
// la unidad del contrato, lo ya despachado se despachó en la unidad que decía
// entonces»-- sin ponerle guarda.
//
// Si esos datos llegan alguna vez --una ruta de edición futura, una corrección
// directa en la base, una importación-- sumar 2.900 cabezas con 500 kg da
// 3.400 contra un contrato de 4.000, y sobre ese número se autoriza un
// embarque. Es la misma clase de defecto que mezclar monedas en un total.
//
// POR QUÉ LA PRUEBA ESCRIBE EN LA BASE DIRECTAMENTE: porque el único camino
// por el que pueden aparecer unidades mezcladas es un camino que la API no
// controla. Montar el caso por la API sería imposible, y montarlo de otra
// forma sería no probarlo.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-saldo-unidades";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const ent = require("../services/spaEntregas");

let srv;
before(async () => { const s = await H.start(H.makeApp()); srv = s.server; });
after(() => srv.close());

const ADMIN = H.seed("uni_admin", "SUPER_ADMIN");
const ORG = ADMIN.organization_id;

let n = 0;
function contrato({ cabezas = 4000, unidad = null } = {}) {
  const id = `SPA-UNI-${++n}`;
  db.prepare(`INSERT INTO documents
      (id, type, status, client, agent, date, destination, product,
       headcount, custom_unit, organization_id)
    VALUES (?, 'SPA', 'Activo', 'Comprador del Golfo', 'Agente', '2026-12-18',
            'AE', 'Bovino en pie', ?, ?, ?)`)
    .run(id, cabezas, unidad, ORG);
  return id;
}

function entrega(docId, cantidad, unidad) {
  db.prepare(`INSERT INTO spa_entregas
      (document_id, cantidad, unidad, fecha, organization_id)
    VALUES (?,?,?, '2026-12-18', ?)`).run(docId, cantidad, unidad, ORG);
}

describe("El saldo no suma unidades distintas", () => {

test("con una sola unidad el saldo se calcula, que es el caso normal", () => {
  const id = contrato({ cabezas: 4000 });
  entrega(id, 800, "cabezas");
  entrega(id, 1200, "cabezas");
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.ok, true);
  // El contrapeso. Sin esto, la guarda podria estar bloqueando SIEMPRE y la
  // prueba de abajo saldria verde por el motivo equivocado: un saldo que
  // nunca se calcula no se equivoca nunca, y tampoco sirve para nada.
  assert.equal(s.entregado, 2000, "con una sola unidad tiene que sumar");
  assert.equal(s.restante, 2000);
  assert.equal(s.sin_saldo, null, "no debe estorbar cuando no hay mezcla");
});

test("con dos unidades NO entrega un total, y dice por que", () => {
  const id = contrato({ cabezas: 4000 });
  entrega(id, 2900, "cabezas");
  entrega(id, 500, "kg");
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.ok, true);
  assert.equal(s.entregado, null, "no puede dar un total que mezcla unidades");
  assert.equal(s.restante, null);
  assert.equal(s.pct, null);
  assert.deepEqual(s.unidades_mezcladas, ["cabezas", "kg"]);
  assert.match(s.sin_saldo, /unidad/i);
  // Que nombre las unidades: un aviso que no dice cuales obliga a ir a buscar
  // a mano entre todas las entregas cual es la rara.
  assert.match(s.sin_saldo, /kg/);
  // Y que el numero malo NO aparezca por ninguna parte: 3400 es la suma que
  // habria salido antes, y es justo la que no puede llegar a una pantalla.
  assert.ok(!JSON.stringify(s).includes("3400"),
    "el total mezclado no puede viajar en la respuesta ni como dato suelto");
});

test("una unidad distinta a la del contrato tampoco se suma, aunque sea una sola", () => {
  // Todas las entregas coinciden entre si, pero ninguna coincide con el
  // contrato. Una guarda que solo mirara «hay mas de una unidad?» dejaria
  // pasar esto, y es el caso mas probable de los dos: alguien corrige la
  // unidad del contrato DESPUES de haber despachado.
  const id = contrato({ cabezas: 4000 });
  entrega(id, 1000, "kg");
  entrega(id, 500, "kg");
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.entregado, null, "la unidad del contrato manda");
  assert.match(s.sin_saldo, /distinta/i);
});

test("lo anulado no cuenta para decidir si hay mezcla", () => {
  const id = contrato({ cabezas: 4000 });
  entrega(id, 800, "cabezas");
  entrega(id, 500, "kg");
  // Se anula justamente la que mete la unidad rara. Si la guarda contara lo
  // anulado, el saldo quedaria bloqueado para siempre despues de corregir un
  // error, que es lo contrario de lo que debe pasar al corregir.
  db.prepare(`UPDATE spa_entregas SET anulada_en = datetime('now'),
                                      anulada_motivo = 'unidad equivocada'
               WHERE document_id = ? AND unidad = 'kg'`).run(id);
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.entregado, 800, "tras anular la rara, el saldo vuelve a salir");
  assert.equal(s.sin_saldo, null);
});


// ─── GOS-501 · VALORES ABSURDOS ─────────────────────────────────────────────
//
// Salieron de sondear la funcion con lo que intentaria un empleado
// saboteando. De ocho valores imposibles, seis ya se rechazaban --negativo,
// cero, texto, infinito, NaN, nulo-- y DOS entraban.

test("una cantidad mayor de lo que la aritmetica aguanta se rechaza", () => {
  // `1e21` entraba sin mas, y el saldo quedaba en -1e21 para siempre.
  // Por encima de MAX_SAFE_INTEGER los enteros de JavaScript dejan de ser
  // exactos EN SILENCIO, asi que cualquier saldo calculado con ellos es
  // basura aritmetica. El limite es tecnico, no comercial: no dice cuanto se
  // puede despachar, dice hasta donde la maquina sabe sumar.
  const id = contrato({ cabezas: 1000 });
  const r = ent.imputar({ documentId: id, cantidad: 1e21, fecha: "2026-12-18" }, ADMIN);
  assert.equal(r.ok, false);
  assert.equal(r.error, "CANTIDAD_FUERA_DE_RANGO");

  // Y que no haya quedado nada escrito: un rechazo que igual inserta es peor
  // que no rechazar, porque deja el dato y ademas dice que no lo dejo.
  const s = ent.saldo(id, ADMIN);
  assert.equal(s.entregado, 0, "un rechazo no puede dejar la fila escrita");
  assert.equal(s.restante, 1000);
});

test("el borde exacto de lo que si se puede sumar sigue entrando", () => {
  // El contrapeso. Sin esto, una guarda demasiado estrecha --o puesta por
  // error en `>=`-- rechazaria cifras legitimas y la prueba de arriba seguiria
  // verde, porque solo comprueba que lo imposible se rechaza.
  //
  // GOS-505 · VA CONTRA UN CONTRATO SIN CANTIDAD DECLARADA, a proposito.
  // Desde que pasarse de lo pactado BLOQUEA (P72, contestada por el dueno),
  // una cifra enorme contra un contrato de mil chocaria con ESE bloqueo y no
  // con el limite aritmetico, y la prueba ya no mediria lo que dice medir.
  // Sin cantidad contratada no hay contra que pasarse, asi que lo unico que
  // puede rechazarla es el borde de la aritmetica, que es el punto.
  const id = `SPA-UNI-SIN-${++n}`;
  db.prepare(`INSERT INTO documents
      (id, type, status, client, agent, date, destination, product, organization_id)
    VALUES (?, 'SPA', 'Activo', 'C', 'A', '2026-12-18', 'AE', 'Bovino', ?)`)
    .run(id, ORG);

  const r = ent.imputar({ documentId: id, cantidad: Number.MAX_SAFE_INTEGER,
                          fecha: "2026-12-18" }, ADMIN);
  assert.equal(r.ok, true, "el mayor entero exacto todavia es un numero sumable");
});

test("las seis formas que ya se rechazaban siguen rechazandose", () => {
  // No las arregle yo; estaban bien. Van escritas para que un refactor de la
  // validacion no las pierda sin que nada avise: es justo el tipo de guarda
  // que desaparece al reescribir un `if`.
  const id = contrato({ cabezas: 1000 });
  for (const malo of [-500, 0, "ochocientas", Infinity, NaN, null]) {
    const r = ent.imputar({ documentId: id, cantidad: malo, fecha: "2026-12-18" }, ADMIN);
    assert.equal(r.ok, false, `deberia rechazar ${String(malo)}`);
    assert.equal(r.error, "CANTIDAD_INVALIDA", `por el motivo correcto: ${String(malo)}`);
  }
  assert.equal(ent.saldo(id, ADMIN).entregado, 0, "ninguno pudo escribir");
});

});
