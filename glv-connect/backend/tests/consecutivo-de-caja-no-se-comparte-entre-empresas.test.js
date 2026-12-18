"use strict";
// ─── GOS-480 · EL CONSECUTIVO DE CAJA LLEVA LA EMPRESA ──────────────────────
//
// EL DEFECTO
//
// `cj_sequences` ya llevaba una fila por empresa y por año, así que las series
// SÍ eran independientes. Lo que no decía nada era el código impreso: las dos
// empresas del grupo sacaban `RC-2026-000001`.
//
// Dos comprobantes de caja DISTINTOS con el MISMO número. Eso no se puede
// defender ante un revisor fiscal, ante la DIAN ni ante un juez: pedir «el
// recibo de caja RC-2026-000001» devuelve dos documentos de dos empresas.
//
// POR QUÉ PASÓ, Y ES EL PATRÓN QUE MÁS SE REPITE
//
// Este módulo se escribió su PROPIO consecutivo en vez de usar el compartido
// —`consecutivo.porPrefijoYAnio`, que lo usan ocho de los once módulos y que sí
// mete el segmento—. La regla estaba escrita dos veces y se arregló una sola.
//
// Y una prueba FIJABA el formato defectuoso: exigía `/^RC-\d{4}-\d{6}$/`, que
// es el formato de un comprobante SIN empresa. Con esa expresión, el sistema
// habría seguido numerando igual para las dos empresas y la prueba lo habría
// seguido aprobando. Es el mismo error que cometieron nueve pruebas con el
// consecutivo de despachos.
//
// LO QUE ESTE ARCHIVO DEFIENDE
//
//   1. CONTROL POSITIVO: con empresa, el código la lleva.
//   2. DOS EMPRESAS, DOS CÓDIGOS. Lo que de verdad importa: que el número no
//      se repita entre empresas. Se comprueba que la SERIE sí sea
//      independiente —las dos empiezan en 1, que es lo correcto— y que aun así
//      los códigos sean distintos.
//   3. SIN EMPRESA NO CAMBIA NADA. Los códigos ya emitidos siguen siendo
//      legítimos: `serieDeEmpresa(null)` devuelve vacío. Si esto cambiara,
//      habría que reescribir documentos ya emitidos, que es peor.
//   4. LOS CUATRO TIPOS. RC, CE, CM y LV son todos documentos de plata y los
//      cuatro pasan por la misma función.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-consecutivo-caja";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;
const cash = require("../services/cashDocuments");

const ORG_A = db.prepare("SELECT id, code FROM organizations WHERE code = 'GLV'").get();
const ORG_B = (() => {
  const y = db.prepare("SELECT id, code FROM organizations WHERE code = 'CJB'").get();
  if (y) return y;
  const id = db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('CJB', 'Otra del grupo para caja', 'PROPIA')`).run().lastInsertRowid;
  return { id, code: "CJB" };
})();

const numeroDe = (code) => Number(code.slice(code.lastIndexOf("-") + 1));

describe("El consecutivo de caja lleva la empresa", () => {

// ─── 1 · CONTROL POSITIVO ──────────────────────────────────────────────────

test("con empresa, el código lleva su segmento", () => {
  const c = cash.siguienteNumero("RECIBO_CAJA", ORG_A.id);
  assert.match(c, new RegExp(`^RC-${ORG_A.code}-\\d{4}-\\d{6}$`),
    `el control positivo falló: ${c}`);
});

// ─── 2 · DOS EMPRESAS, DOS CÓDIGOS ─────────────────────────────────────────

test("dos empresas no sacan el mismo número de comprobante", () => {
  const a = cash.siguienteNumero("COMPROBANTE_EGRESO", ORG_A.id);
  const b = cash.siguienteNumero("COMPROBANTE_EGRESO", ORG_B.id);

  // La serie SÍ es independiente, y eso está bien: cada empresa numera desde
  // uno. Lo que no puede pasar es que el CÓDIGO sea el mismo.
  assert.equal(numeroDe(b), 1,
    `la serie de la otra empresa no arrancó en uno: ${b}`);
  assert.notEqual(a, b,
    `las dos empresas sacaron el mismo código de comprobante: ${a}`);
  assert.ok(a.includes(`-${ORG_A.code}-`), a);
  assert.ok(b.includes(`-${ORG_B.code}-`), b);
});

test("y la serie de cada empresa sigue avanzando por su cuenta", () => {
  const a1 = cash.siguienteNumero("RECIBO_CAJA_MENOR", ORG_A.id);
  const b1 = cash.siguienteNumero("RECIBO_CAJA_MENOR", ORG_B.id);
  const a2 = cash.siguienteNumero("RECIBO_CAJA_MENOR", ORG_A.id);
  assert.equal(numeroDe(a2), numeroDe(a1) + 1,
    "la empresa A saltó o repitió número");
  assert.equal(numeroDe(b1), 1, `B no arrancó en uno: ${b1}`);
  assert.notEqual(a1, b1);
});

// ─── 3 · SIN EMPRESA NO CAMBIA NADA ────────────────────────────────────────

test("sin empresa el formato es el de antes, y no se reescribe nada", () => {
  const c = cash.siguienteNumero("LEGALIZACION_VIATICOS", null);
  assert.match(c, /^LV-\d{4}-\d{6}$/,
    `cambiar esto obligaría a reescribir códigos ya emitidos: ${c}`);
});

// ─── 4 · LOS CUATRO TIPOS ──────────────────────────────────────────────────

test("los cuatro tipos de documento de caja llevan la empresa", () => {
  for (const [tipo, pre] of [["RECIBO_CAJA", "RC"], ["COMPROBANTE_EGRESO", "CE"],
                             ["RECIBO_CAJA_MENOR", "CM"],
                             ["LEGALIZACION_VIATICOS", "LV"]]) {
    const c = cash.siguienteNumero(tipo, ORG_B.id);
    assert.match(c, new RegExp(`^${pre}-${ORG_B.code}-\\d{4}-\\d{6}$`),
      `${tipo} salió sin la empresa: ${c}`);
  }
});

});
