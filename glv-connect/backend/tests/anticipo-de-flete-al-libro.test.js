"use strict";
// GOS-295 · El anticipo de flete llega al libro
//
// EL HUECO QUE CIERRA
//
// GOS-294 le dio al anticipo de flete el ciclo que su esquema declaraba
// —aprobar y desembolsar— y lo dejó fuera del libro, igual que GOS-291 dejó el
// del cliente. Es plata que SALE al transportador y la contabilidad no se
// enteraba.
//
// LOS DOS MOMENTOS, Y POR QUÉ SON DOS FUENTES
//
//   DESEMBOLSAR  ->  sale plata del banco y nace un DERECHO contra el
//                    transportador, que debe el soporte del gasto
//   LEGALIZAR    ->  ese derecho se cancela contra el COSTO del flete
//
// Es el espejo del anticipo del cliente, y el papel de línea es OTRO: aquél
// crea un pasivo, éste un activo. Archivar los dos bajo el mismo nombre es el
// mal etiquetado que la lista cerrada de papeles existe para evitar.
//
// LO QUE ESTAS PRUEBAS DEFIENDEN
//
// 1. Que un anticipo que todavía no se desembolsó NO entre al libro: asentarlo
//    sacaría del banco un dinero que no ha salido.
// 2. Que el asiento del desembolso cuadre y use la fecha del desembolso.
// 3. Que la legalización produzca SU asiento y NO toque banco.
// 4. Que no se contabilice dos veces.
// 5. Que cerrar el mes no deje ninguno de los dos fuera del libro.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-flete-al-libro";
process.env.NODE_ENV = "test";

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const con = require("../services/accounting");
const ct = require("../services/controlTower");

const PIDE = H.seed("gos295_pide", "SUPER_ADMIN");
const JEFE = H.seed("gos295_jefe", "SUPER_ADMIN");

con.sembrarClases(H.GLV, JEFE.id);
for (const [code, name, parent] of [["111005", "Bancos", "1"],
                                    ["133005", "Anticipos a transportadores", "1"],
                                    ["613505", "Costo de fletes", "6"]]) {
  const r = con.crearCuenta({ code, name, parent_code: parent, postable: true }, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));
}

let n = 0;
function anticipo({ valor = 1800000 } = {}) {
  n += 1;
  return db.prepare(`INSERT INTO ct_advances
      (advance_code, carrier_name, freight_value, advance_pct, advance_value,
       currency, status, created_by, organization_id, requested_at)
    VALUES (?, 'Transportes GOS-295', 6000000, 30, ?, 'COP', 'SOLICITADO', ?, ?,
            datetime('now'))`)
    .run(`ANT-295-${n}`, valor, PIDE.id, H.GLV).lastInsertRowid;
}

function desembolsado(opciones = {}) {
  const id = anticipo(opciones);
  assert.equal(ct.aprobarAnticipo({ advanceId: id, userId: JEFE.id }).ok, true);
  const d = ct.desembolsarAnticipo({ advanceId: id,
    disbursedAt: opciones.disbursedAt ?? null, userId: JEFE.id });
  assert.equal(d.ok, true, JSON.stringify(d));
  return id;
}

function reglasDelDesembolso() {
  for (const [role, code, side] of [["BANCO", "111005", "CREDITO"],
                                    ["ANTICIPO_ENTREGADO", "133005", "DEBITO"]]) {
    const r = con.guardarRegla({ source_kind: "ANTICIPO_DE_FLETE", line_role: role,
      account_code: code, side,
      justification: "Sale plata del banco y nace el derecho contra el transportador" },
      JEFE.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

function reglasDeLaLegalizacion() {
  for (const [role, code, side] of [["COSTO", "613505", "DEBITO"],
                                    ["ANTICIPO_ENTREGADO", "133005", "CREDITO"]]) {
    const r = con.guardarRegla({ source_kind: "LEGALIZACION_DE_ANTICIPO",
      line_role: role, account_code: code, side,
      justification: "El derecho se cancela contra el costo del flete" }, JEFE.id);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
}

describe("El anticipo de flete llega al libro", () => {

test("lo que NO se ha desembolsado no entra al libro", () => {
  const id = anticipo();
  const r = con.asentarAnticipoDeFlete(id, {}, JEFE.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "ESTADO_NO_ASENTABLE");
  assert.match(r.detail, /no ha salido/,
    "el motivo no dice lo que importa —que el dinero no salió—: " + r.detail);

  // Y tampoco aparece en la lista de pendientes de asentar.
  assert.ok(!con.anticiposDeFleteSinAsentar(JEFE.id).documentos.some(x => x.id === id));
});

test("sin reglas, la lista dice qué falta antes de pulsar nada", () => {
  const id = desembolsado();
  const d = con.anticiposDeFleteSinAsentar(JEFE.id).documentos.find(x => x.id === id);
  assert.ok(d, "el anticipo desembolsado no aparece como pendiente");
  assert.equal(d.se_puede_asentar, false);
  assert.deepEqual(d.reglas_que_faltan.sort(), ["ANTICIPO_ENTREGADO", "BANCO"],
    JSON.stringify(d));
  assert.equal(con.asentarAnticipoDeFlete(id, {}, JEFE.id).error, "FALTAN_REGLAS");
});

test("con reglas, el desembolso produce su asiento y cuadra", () => {
  reglasDelDesembolso();
  const id = desembolsado({ valor: 1800000, disbursedAt: "2026-11-20" });

  const r = con.asentarAnticipoDeFlete(id, {}, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.cuadra, true, JSON.stringify(r));
  assert.equal(String(r.debe), "180000000", JSON.stringify(r));

  const v = con.comprobante(r.id, JEFE.id).comprobante;
  assert.equal(v.source_kind, "ANTICIPO_DE_FLETE");
  // La fecha del DESEMBOLSO, no la de hoy: el dinero salió ese día.
  assert.equal(String(v.voucher_date).slice(0, 10), "2026-11-20", JSON.stringify(v));

  // Sale de la lista por construcción, y no se contabiliza dos veces.
  assert.ok(!con.anticiposDeFleteSinAsentar(JEFE.id).documentos.some(x => x.id === id));
  assert.equal(con.asentarAnticipoDeFlete(id, {}, JEFE.id).ok, false);
});

test("la legalización produce SU asiento y NO toca banco", () => {
  reglasDelDesembolso(); reglasDeLaLegalizacion();
  const id = desembolsado({ valor: 1800000 });
  assert.equal(con.asentarAnticipoDeFlete(id, {}, JEFE.id).ok, true);

  const leg = ct.legalizarAnticipo({ advanceId: id, evidenceRef: "FACT-295",
    value: 1800000, userId: JEFE.id });
  assert.equal(leg.ok, true, JSON.stringify(leg));

  const pend = con.legalizacionesSinAsentar(JEFE.id).documentos
    .find(x => x.advance_code === `ANT-295-${n}`);
  assert.ok(pend, "la legalización no aparece como pendiente de asiento");
  assert.equal(pend.se_puede_asentar, true, JSON.stringify(pend));

  const r = con.asentarLegalizacion(pend.id, {}, JEFE.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.cuadra, true, JSON.stringify(r));

  // Legalizar NO mueve plata: ninguna línea toca la cuenta de bancos. Lo que
  // cambia es que ese dinero deja de ser un anticipo y pasa a ser costo.
  const lineas = con.comprobante(r.id, JEFE.id).lineas;
  assert.ok(!lineas.some(l => l.account_code === "111005"),
    "la legalización tocó bancos: sacaría del banco una plata que ya salió. " +
    JSON.stringify(lineas));
  assert.ok(lineas.some(l => l.account_code === "613505"),
    "la legalización no llegó al costo del flete: " + JSON.stringify(lineas));
});

test("CERRAR EL MES no deja un anticipo de flete fuera del libro", () => {
  // Tercera fuente que se agrega a la lista del cierre, y el motivo es siempre
  // el mismo: la que no esté ahí queda fuera del libro para siempre.
  const id = desembolsado({ valor: 500000, disbursedAt: "2026-09-10" });
  assert.ok(id > 0);

  const cierre = con.cerrarPeriodo({ year: 2026, month: 9 }, JEFE.id);
  assert.equal(cierre.ok, false,
    "cerró septiembre con un anticipo de flete sin asentar: no podría entrar al " +
    "libro nunca. " + JSON.stringify(cierre));
  assert.equal(cierre.error, "DOCUMENTOS_SIN_ASENTAR");
  assert.match(cierre.detail, /flete/i, "el aviso no lo nombra: " + cierre.detail);
});

});
