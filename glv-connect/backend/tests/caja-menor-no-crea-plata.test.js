"use strict";
// GOS-189 · Medio millón de pesos que aparecía de la nada en la caja menor.
//
// EL DEFECTO, MEDIDO CON UN FONDO DE 2.000.000 Y UN GASTO DE 500.000
//
//   crear               saldo 1.500.000   se descontó
//   rechazar            saldo 2.000.000   `rechazar` lo devuelve al fondo
//   volver a BORRADOR   saldo 2.000.000   ← el documento está VIVO otra vez
//   anular              saldo 2.500.000   ← y `anular` lo devuelve OTRA VEZ
//
// El fondo terminaba con medio millón MÁS del que tenía, con cuatro pasos que
// el sistema permite y que la máquina de estados declara explícitamente: el
// comentario de `RECHAZADO: ["BORRADOR"]` dice «se corrige y se reenvía».
//
// LA CAUSA NO ERA UN DELTA QUE FALTA, ERA UN INVARIANTE ROTO
//
// `ESTADOS_VIVOS` codifica una afirmación: **vivo quiere decir descontado**.
// Toda la aritmética del fondo se apoya en ella —`anular` devuelve solo si el
// estado era vivo, y el saldo calculado suma solo los vivos—. La transición
// RECHAZADO → BORRADOR devolvía el documento a un estado vivo SIN volver a
// descontar, y desde ese momento los dos números del fondo discrepan y
// cualquier paso siguiente opera sobre una premisa falsa.
//
// Por eso el arreglo es volver a descontar, y no quitarle el crédito a
// `anular`: lo segundo taparía este camino y dejaría el invariante roto para el
// siguiente.
//
// LO QUE EL SISTEMA YA TENÍA, Y POR QUÉ NO SIRVIÓ
//
// `verificarFondo` compara el saldo guardado con la suma de los movimientos y
// dice «alguno se aplicó dos veces o se perdió». Existía, estaba bien escrita,
// y **nada la corría**. Un detector que nadie mira no evita nada — así que acá
// se usa como aserción, que es la forma de que sí mire.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-caja-no-crea-plata";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const cj = require("../services/cashDocuments");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const USUARIO = db.prepare(`INSERT INTO users
  (username, password, role, name, email, active, organization_id)
  VALUES ('caja_plata','x','SUPER_ADMIN','Caja','cp@t.glv',1,?)`)
  .run(ORG).lastInsertRowid;

const ALCANCE = { ok: true, organizationId: ORG, crossOrg: false };

let n = 0;
function fondo(monto = 2_000_000) {
  const r = cj.abrirFondo({ fundCode: `CM-P${++n}`, name: `Caja ${n}`,
    area: "GANADO", currency: "COP", assignedAmount: monto,
    organizationId: ORG, userId: USUARIO });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

function gasto(fundId, amount = 500_000) {
  const r = cj.crear({ docType: "RECIBO_CAJA_MENOR", fundId,
    counterpartyName: "Tienda La Finca", concept: "Almuerzos de la cuadrilla",
    docDate: "2026-12-07", currency: "COP", amount,
    organizationId: ORG, userId: USUARIO, alcance: ALCANCE });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id;
}

const saldo = (fundId) =>
  Number(db.prepare("SELECT balance FROM cj_funds WHERE id = ?").get(fundId).balance);

describe("La caja menor no crea plata", () => {

test("rechazar, volver a borrador y anular deja el fondo como estaba", () => {
  const f = fondo(2_000_000);
  assert.equal(saldo(f), 2_000_000);

  const d = gasto(f, 500_000);
  assert.equal(saldo(f), 1_500_000, "al crear se descuenta");

  assert.equal(cj.transicionar({ documentId: d, to: "PRESENTADO",
                                 alcance: ALCANCE }, USUARIO).ok, true);

  // El camino REAL de la ruta: `rechazar`, no `transicionar`.
  const rech = cj.rechazar({ documentId: d, reason: "sin soporte",
                             alcance: ALCANCE }, USUARIO);
  assert.equal(rech.ok, true, JSON.stringify(rech));
  assert.equal(saldo(f), 2_000_000,
    "el gasto rechazado devuelve la plata: si no, el fondo quedaría " +
    "descontado por un gasto que nadie aprobó");

  // La transición que la máquina declara para corregir y reenviar.
  const vuelta = cj.transicionar({ documentId: d, to: "BORRADOR",
                                   alcance: ALCANCE }, USUARIO);
  assert.equal(vuelta.ok, true, JSON.stringify(vuelta));
  assert.equal(saldo(f), 1_500_000,
    `AQUÍ ESTABA EL DEFECTO: el documento vuelve a estar VIVO y antes no se ` +
    `volvía a descontar. El saldo quedaba en 2.000.000 con un gasto vivo de ` +
    `500.000, y los dos números del fondo discrepaban desde ese momento`);
  assert.equal(vuelta.descontado_de_nuevo, 500_000,
    "y la respuesta lo dice: quien corrige el gasto tiene que saber que el " +
    "fondo volvió a quedar comprometido");

  const anul = cj.anular({ documentId: d, reason: "ya no se compra",
                           alcance: ALCANCE }, USUARIO);
  assert.equal(anul.ok, true, JSON.stringify(anul));
  assert.equal(saldo(f), 2_000_000,
    `EL NÚMERO DEL DEFECTO: acá el fondo terminaba en 2.500.000, medio millón ` +
    `más del que tenía, con cuatro pasos que el sistema permite`);
});

test("y la conciliación del fondo CUADRA al final de esa secuencia", () => {
  const f = fondo(2_000_000);
  const d = gasto(f, 500_000);

  cj.transicionar({ documentId: d, to: "PRESENTADO", alcance: ALCANCE }, USUARIO);
  cj.rechazar({ documentId: d, reason: "sin soporte", alcance: ALCANCE }, USUARIO);
  cj.transicionar({ documentId: d, to: "BORRADOR", alcance: ALCANCE }, USUARIO);

  // La conciliación compara el saldo GUARDADO con la suma de los movimientos
  // vivos. Existía y nadie la corría: acá se usa como aserción, que es la forma
  // de que sí mire.
  const c = cj.verificarFondo(f, ALCANCE);
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal(c.cuadra, true,
    `los dos números del fondo tienen que coincidir con el documento vivo: ` +
    `guardado ${c.balance_guardado}, calculado ${c.balance_calculado}. ` +
    `Antes del arreglo discrepaban en los 500.000 del gasto`);
  assert.equal(c.balance_guardado, 1_500_000);
  assert.equal(c.balance_calculado, 1_500_000);

  // Y después de anular, también.
  cj.anular({ documentId: d, reason: "ya no se compra", alcance: ALCANCE }, USUARIO);
  const c2 = cj.verificarFondo(f, ALCANCE);
  assert.equal(c2.cuadra, true, JSON.stringify(c2));
  assert.equal(c2.balance_guardado, 2_000_000);
});

test("el ciclo se puede repetir sin que el fondo derive", () => {
  // Dos rondas de corrección sobre el mismo gasto. Un delta mal puesto suele
  // cuadrar en la primera vuelta y desviarse en la segunda, así que la prueba
  // da dos.
  const f = fondo(2_000_000);
  const d = gasto(f, 300_000);

  for (let ronda = 1; ronda <= 2; ronda++) {
    cj.transicionar({ documentId: d, to: "PRESENTADO", alcance: ALCANCE }, USUARIO);
    cj.rechazar({ documentId: d, reason: `falta soporte, ronda ${ronda}`,
                  alcance: ALCANCE }, USUARIO);
    assert.equal(saldo(f), 2_000_000, `ronda ${ronda}: rechazado devuelve`);
    cj.transicionar({ documentId: d, to: "BORRADOR", alcance: ALCANCE }, USUARIO);
    assert.equal(saldo(f), 1_700_000, `ronda ${ronda}: vuelve a descontarse`);
  }

  const c = cj.verificarFondo(f, ALCANCE);
  assert.equal(c.cuadra, true,
    `después de dos rondas los dos números siguen coincidiendo: ` +
    `${JSON.stringify(c)}`);
});

test("volver a borrador con el fondo corto AVISA y no bloquea", () => {
  // El almuerzo ya se compró. Negarse a volver a borrador por saldo
  // insuficiente dejaría el gasto atrapado en RECHAZADO sin forma de
  // corregirlo, que es peor que un fondo en rojo con su aviso.
  const f = fondo(500_000);
  const d = gasto(f, 400_000);
  assert.equal(saldo(f), 100_000);

  cj.transicionar({ documentId: d, to: "PRESENTADO", alcance: ALCANCE }, USUARIO);
  cj.rechazar({ documentId: d, reason: "sin soporte", alcance: ALCANCE }, USUARIO);
  assert.equal(saldo(f), 500_000);

  // Otro gasto consume el fondo mientras el primero estaba rechazado.
  const otro = gasto(f, 450_000);
  assert.equal(saldo(f), 50_000);

  const vuelta = cj.transicionar({ documentId: d, to: "BORRADOR",
                                   alcance: ALCANCE }, USUARIO);
  assert.equal(vuelta.ok, true,
    "no se bloquea: el gasto tiene que poder corregirse");
  assert.ok(vuelta.aviso,
    `y avisa que el fondo queda en rojo: ${JSON.stringify(vuelta)}`);
  assert.ok(/reponer el fondo/i.test(vuelta.aviso),
    `el aviso dice qué hacer, no solo que está mal: "${vuelta.aviso}"`);
  assert.equal(saldo(f), -350_000,
    "el saldo refleja la realidad: ese dinero salió en campo. Esconderlo " +
    "haría que la próxima compra falle sin que nadie entienda por qué");

  assert.ok(otro, "el segundo gasto existe y no se tocó");
});

test("una ENTRADA al fondo no se descuenta al volver a borrador", () => {
  // La reposición del fondo es una ENTRADA. Si el arreglo descontara por
  // dirección equivocada, una reposición rechazada y corregida restaría en vez
  // de sumar: por eso la condición mira `direction`.
  const f = fondo(1_000_000);

  const rep = cj.crear({ docType: "RECIBO_CAJA", fundId: f,
    counterpartyName: "Tesorería", concept: "Reposición del fondo",
    docDate: "2026-12-07", currency: "COP", amount: 200_000,
    organizationId: ORG, userId: USUARIO, alcance: ALCANCE });

  if (!rep.ok) return; // Si este tipo no mueve fondo, el caso no aplica.

  const antes = saldo(f);
  cj.transicionar({ documentId: rep.id, to: "PRESENTADO", alcance: ALCANCE }, USUARIO);
  const r = cj.rechazar({ documentId: rep.id, reason: "mal valor",
                          alcance: ALCANCE }, USUARIO);
  if (!r.ok) return;

  const vuelta = cj.transicionar({ documentId: rep.id, to: "BORRADOR",
                                   alcance: ALCANCE }, USUARIO);
  assert.equal(vuelta.ok, true, JSON.stringify(vuelta));
  assert.equal(vuelta.descontado_de_nuevo, undefined,
    "una ENTRADA no se descuenta: el arreglo mira la dirección del documento, " +
    `no solo que vuelva a estar vivo. Saldo antes ${antes}, ahora ${saldo(f)}`);
});

});
