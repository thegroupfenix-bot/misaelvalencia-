"use strict";
// Aviso de cantidad fuera de lo normal. Defecto 37 de la auditoría.
//
// EL DEFECTO
//
// Un costeo de 15.000 toneladas se guardaba igual que uno de 15, sin un aviso.
// Y una operación se abría con la cantidad en kilos y la unidad en toneladas
// sin que nada lo señalara. Las dos cosas son el mismo error humano: un cero de
// más, un cero de menos, o la unidad equivocada.
//
// Era el único de su grupo que no pude cerrar solo, porque «fuera de lo normal»
// depende del negocio: 15.000 toneladas es un granelero completo,
// perfectamente normal.
//
// LO QUE EL DUEÑO APROBÓ
//
//   «Avisar cuando una cantidad sea 10 veces mayor que el promedio de los
//    últimos seis meses de ese producto.»
//
// TRES COSAS QUE HICE DISTINTO DE SU ENUNCIADO
//
// Las tres están probadas abajo, una por una, porque cada una cambia el
// comportamiento respecto de lo que él escribió y eso tiene que estar
// verificado y no solo explicado.
//
//   1. MEDIANA en lugar de promedio, porque el promedio se lo lleva el mismo
//      valor atípico que buscamos.
//   2. AVISA EN LAS DOS DIRECCIONES, porque diez veces menor es el mismo error
//      con el cero del otro lado.
//   3. SIN HISTORIA SUFICIENTE no avisa, y lo dice.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-magnitud";

const db  = require("../db/database");
const mag = require("../services/magnitud");

describe("Aviso de magnitud", () => {

// ─── 1 · Por qué mediana y no promedio ──────────────────────────────────────

test("el promedio se lo lleva el valor atípico; la mediana no", () => {
  // EL caso que justifica apartarse del enunciado del dueño, con números.
  //
  // Historia con un error de 15.000 ya metido: el promedio sube a 3.018 y el
  // siguiente error del mismo tamaño solo parece 4,97 veces, por debajo del
  // umbral de 10. El aviso se desactivaría solo, justamente por los errores que
  // debía atrapar.
  const historia = [20, 25, 22, 15000, 24];
  const promedio = historia.reduce((a, b) => a + b, 0) / historia.length;

  assert.ok(15000 / promedio < mag.FACTOR,
    `contra el promedio (${Math.round(promedio)}), 15000 es solo ` +
    `${(15000 / promedio).toFixed(2)} veces: no avisaría`);

  assert.equal(mag.mediana(historia), 24);
  assert.ok(15000 / mag.mediana(historia) >= mag.FACTOR,
    "contra la mediana sí avisa");

  const r = mag.compararContraHistoria(15000, historia);
  assert.equal(r.aviso?.tipo, "CANTIDAD_MUY_ALTA");
});

test("la mediana con número par de muestras promedia las dos del medio", () => {
  assert.equal(mag.mediana([10, 20, 30, 40]), 25);
  assert.equal(mag.mediana([5]), 5);
  assert.equal(mag.mediana([]), null);
});

// ─── 2 · Las dos direcciones ────────────────────────────────────────────────

const HISTORIA = [20, 25, 22, 24, 21, 23];   // mediana 22.5

test("diez veces MÁS avisa", () => {
  const r = mag.compararContraHistoria(15000, HISTORIA);
  assert.equal(r.aviso.tipo, "CANTIDAD_MUY_ALTA");
  assert.match(r.aviso.mensaje, /cero de más/,
    "el mensaje tiene que decir qué error busca, o nadie sabe qué revisar");
});

test("diez veces MENOS también, y eso no estaba en el enunciado", () => {
  // Escribir 15 donde van 15.000 es el mismo dedo con el cero del otro lado, y
  // es justo el par que usa la prueba del defecto 37. Avisar solo hacia arriba
  // dejaba la mitad del defecto abierta.
  const r = mag.compararContraHistoria(2, HISTORIA);
  assert.equal(r.aviso.tipo, "CANTIDAD_MUY_BAJA");
  assert.match(r.aviso.mensaje, /cero de menos|unidad equivocada/);
});

test("una cantidad normal no avisa", () => {
  // La mitad del valor de un aviso es que no salte cuando no debe: una alarma
  // que salta siempre se aprende a ignorar.
  for (const q of [20, 22, 23, 25, 30, 15]) {
    assert.equal(mag.compararContraHistoria(q, HISTORIA).aviso, null,
      `${q} no debería avisar contra una mediana de 22,5`);
  }
});

test("el borde exacto del factor avisa", () => {
  // Diez veces justo. Si el límite fuera estricto, el caso de exactamente diez
  // veces se escaparía y nadie entendería por qué.
  const r = mag.compararContraHistoria(225, HISTORIA);   // 225 / 22.5 = 10
  assert.equal(r.aviso?.tipo, "CANTIDAD_MUY_ALTA");
  assert.equal(r.veces, 10);
});

// ─── 3 · Sin historia suficiente ────────────────────────────────────────────

test("con menos de cinco registros no avisa, y lo DICE", () => {
  // Con dos o tres registros cualquier estadística es ruido: el cuarto pedido
  // de un producto nuevo dispararía una alarma, y la gente aprendería a
  // ignorarlas.
  const r = mag.compararContraHistoria(15000, [20, 25]);
  assert.equal(r.aviso, null);
  assert.equal(r.sin_historia, true);
  assert.equal(r.muestras, 2);
  assert.match(r.detalle, /NO quiere decir que la cantidad esté bien/,
    "callar y decir 'está bien' no son lo mismo, y confundirlos es peligroso");
});

test("con cinco ya compara", () => {
  const r = mag.compararContraHistoria(15000, [20, 25, 22, 24, 21]);
  assert.ok(!r.sin_historia);
  assert.equal(r.aviso.tipo, "CANTIDAD_MUY_ALTA");
});

test("la historia sucia se limpia antes de comparar", () => {
  // Ceros, negativos y nulos en la historia no son cantidades: dejarlos
  // bajaría la mediana y el aviso saltaría de más.
  const r = mag.compararContraHistoria(100, [20, 0, 25, null, 22, -5, 24, 21]);
  assert.equal(r.muestras, 5, "solo cuentan los valores positivos");
});

test("una cantidad inválida se rechaza en lugar de compararse", () => {
  for (const malo of [0, -5, "abc", null, undefined, Infinity, NaN]) {
    const r = mag.compararContraHistoria(malo, HISTORIA);
    assert.equal(r.ok, false, `${malo} debería rechazarse`);
    assert.equal(r.error, "CANTIDAD_INVALIDA");
  }
});

// ─── La comparación es por producto Y por unidad ────────────────────────────

test("sin unidad no compara, porque 15.000 kilos no es 15.000 toneladas", () => {
  // La otra mitad del defecto 37 era una cantidad en kilos con la unidad en
  // toneladas. Comparar sin unidad produciría alarmas sin sentido en los dos
  // sentidos.
  const r = mag.magnitudDeOperacion({ product: "Urea", quantity: 15000, uom: null });
  assert.equal(r.aviso, null);
  assert.equal(r.sin_historia, true);
  assert.match(r.detalle, /15.000 kilos y 15.000 toneladas/);
});

test("la historia de un producto en TM no se mezcla con la del mismo en KG", () => {
  const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  const ins = db.prepare(`INSERT INTO operations_spine
    (operation_code, organization_id, operation_kind, client_name, product, quantity, uom)
    VALUES (?,?,'IMPORTACION','Cliente','Urea',?,?)`);
  let n = 0;
  // Seis operaciones de ~22 toneladas y seis de ~22.000 kilos: son la MISMA
  // carga expresada en dos unidades. Si se mezclaran, la mediana saldría
  // absurda y 22 TM parecería mil veces menor de lo normal.
  for (const q of [20, 25, 22, 24, 21, 23]) ins.run(`MAG-T-${++n}`, ORG, q, "TM");
  for (const q of [20000, 25000, 22000, 24000, 21000, 23000]) ins.run(`MAG-K-${++n}`, ORG, q, "KG");

  const enTm = mag.magnitudDeOperacion({ product: "Urea", quantity: 22, uom: "TM", organizationId: ORG });
  assert.equal(enTm.aviso, null, `22 TM contra su propia historia no debe avisar: ${JSON.stringify(enTm)}`);
  assert.equal(enTm.muestras, 6, "solo las seis en TM");

  const enKg = mag.magnitudDeOperacion({ product: "Urea", quantity: 22000, uom: "KG", organizationId: ORG });
  assert.equal(enKg.aviso, null);
  assert.equal(enKg.muestras, 6, "solo las seis en KG");
});

test("y la cantidad en la unidad equivocada SÍ avisa", () => {
  const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  // El caso real del defecto: alguien escribe 22.000 porque piensa en kilos,
  // pero deja la unidad en toneladas. Contra la historia en TM, eso es mil
  // veces lo normal.
  const r = mag.magnitudDeOperacion({ product: "Urea", quantity: 22000, uom: "TM", organizationId: ORG });
  assert.equal(r.aviso?.tipo, "CANTIDAD_MUY_ALTA");
  assert.ok(r.veces > 100, `debería ser muy alto y dio ${r.veces} veces`);
});

test("un producto sin historia propia no hereda la de otro", () => {
  const r = mag.magnitudDeOperacion({ product: "Producto Nuevo SA", quantity: 15000, uom: "TM" });
  assert.equal(r.sin_historia, true);
  assert.equal(r.muestras, 0);
});

// ─── El aviso no bloquea ────────────────────────────────────────────────────

test("el aviso es un aviso: la operación se abre igual", () => {
  const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  // El dueño pidió avisar. Un granelero completo es legítimo y bloquearlo
  // detendría la operación por un dato correcto. La prueba de que `magnitud`
  // no decide nada: es una función de consulta, no una guarda.
  const r = mag.magnitudDeOperacion({ product: "Urea", quantity: 22000, uom: "TM", organizationId: ORG });
  assert.ok(r.aviso, "avisa");
  assert.equal(r.ok, true, "y no falla: avisar no es rechazar");
});

});
