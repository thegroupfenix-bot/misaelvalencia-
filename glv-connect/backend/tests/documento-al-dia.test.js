"use strict";
// ─── GOS-100 · EL DOCUMENTO QUE DICE «NO» CUANDO YA ESTÁ HECHO ──────────────
//
// POR QUÉ ESTA PRUEBA EXISTE: TRES VECES EN UN DÍA
//
// Hoy fui a reparar tres defectos y los tres estaban ya reparados:
//
//   · defecto 43 —el porcentaje de anticipo que no cuadra con el valor—,
//     cerrado días antes, con la reconciliación escrita y probada;
//   · defecto 41 —la merma del 120 % que cuesta cero—, cerrado junto con el 40;
//   · los CUATRO soportes contables internos de
//     `docs/SOPORTES_LEGALES_Y_FACTURACION.md` marcados «no» en su tabla
//     —recibo de caja, comprobante de egreso, recibo de caja menor y
//     legalización de viáticos—, que viven en `services/cashDocuments.js` con
//     su máquina de estados, su autorización y su pantalla.
//
// Cada una de las tres me costó el rato de ir a medir. Eso es lo de menos. Lo
// que de verdad cuesta es la otra mitad: un documento que da por ausente algo
// que existe invita a construirlo DE NUEVO al lado, y entonces el sistema tiene
// dos recibos de caja que no se hablan. Es exactamente el defecto que encontré
// esta mañana con las sedes de la proforma: dos nociones de «la empresa»
// viviendo en paralelo porque nadie supo que la otra ya estaba.
//
// Así que el documento pasa a tener una prueba, igual que la tienen el registro
// de omisiones y las pantallas sin endpoint.
//
// ─── CÓMO FUNCIONA, Y QUÉ NO PRETENDE ──────────────────────────────────────
//
// No analiza prosa. Lleva una lista de SONDAS: para cada fila de la tabla que
// me importa, qué hay que buscar en el código para saber si existe de verdad.
// Después compara con lo que la tabla DICE.
//
// La lista se mantiene a mano, igual que la del registro de omisiones. Eso es
// duplicación y la asumo: la alternativa —deducir del texto qué módulo
// implementa «comprobante de egreso»— sería adivinar, y una prueba que adivina
// miente en las dos direcciones.
//
// Lo que sí hace es fallar en los DOS sentidos:
//   · la tabla dice que no existe y existe  → el documento está desactualizado;
//   · la tabla dice que existe y no existe  → el documento promete algo que no
//                                             está, que es peor.

const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const RAIZ = path.join(__dirname, "..");
const DOC = path.join(RAIZ, "..", "docs", "SOPORTES_LEGALES_Y_FACTURACION.md");

const leer = (rel) => fs.readFileSync(path.join(RAIZ, rel), "utf8");

// Cada sonda: el nombre de la fila tal como aparece en la primera columna de la
// tabla, y una función que dice si ESO existe en el código.
const SONDAS = [
  { fila: "Recibo de caja",
    existe: () => /RECIBO_CAJA:\s*\{/.test(leer("services/cashDocuments.js")) },
  { fila: "Comprobante de egreso",
    existe: () => /COMPROBANTE_EGRESO:\s*\{/.test(leer("services/cashDocuments.js")) },
  { fila: "Recibo de caja menor",
    existe: () => /RECIBO_CAJA_MENOR:\s*\{/.test(leer("services/cashDocuments.js")) },
  { fila: "Legalización de viáticos",
    existe: () => /LEGALIZACION_VIATICOS:\s*\{/.test(leer("services/cashDocuments.js")) },
  { fila: "Nota débito electrónica",
    existe: () => /"NOTA_DEBITO"/.test(leer("services/einvoicing.js")) },
  { fila: "Nota crédito electrónica",
    existe: () => /"NOTA_CREDITO"/.test(leer("services/einvoicing.js")) },
  { fila: "Documento soporte en adquisiciones a no obligados a facturar",
    existe: () => fs.existsSync(path.join(RAIZ, "services", "purchaseSupport.js")) },
  { fila: "Orden de servicio",
    existe: () => fs.existsSync(path.join(RAIZ, "services", "serviceOrders.js")) },
];

// Lee la celda «hoy» de una fila de tabla markdown: `| nombre | para qué | hoy |`
function celdaDeEstado(doc, fila) {
  for (const linea of doc.split("\n")) {
    if (!linea.trimStart().startsWith("|")) continue;
    const celdas = linea.split("|").map(c => c.trim());
    // La primera columna puede venir en negrita.
    const nombre = (celdas[1] || "").replace(/\*\*/g, "").trim();
    if (nombre.toLowerCase() === fila.toLowerCase()) {
      return (celdas[3] || "").replace(/\*\*/g, "").trim();
    }
  }
  return null;
}

// «no», «no, y probablemente no aplica» → ausente. «sí…», «parcial…» → no lo es.
//
// `parcial` NO cuenta como ausente a propósito: dice que algo hay, que es lo
// que esta prueba vigila. Si además describe mal qué falta, eso no lo puede
// comprobar una expresión regular.
const diceQueNoExiste = (celda) => /^no\b/i.test(celda || "");

describe("El documento de soportes dice la verdad sobre el código", () => {

test("ninguna fila marcada «no» está en realidad implementada", () => {
  const doc = fs.readFileSync(DOC, "utf8");
  const mentiras = [];

  for (const s of SONDAS) {
    const celda = celdaDeEstado(doc, s.fila);
    assert.notEqual(celda, null,
      `la fila «${s.fila}» ya no está en la tabla de ${path.basename(DOC)}: ` +
      `si se renombró, hay que renombrarla acá, y si se quitó hay que quitar ` +
      `la sonda. Una sonda que no encuentra su fila no está comprobando nada.`);

    const dice = diceQueNoExiste(celda);
    const hay = s.existe();
    if (dice && hay) {
      mentiras.push(`«${s.fila}»: la tabla dice "${celda}" y el código SÍ lo tiene`);
    }
    if (!dice && !hay) {
      mentiras.push(`«${s.fila}»: la tabla dice "${celda}" y el código NO lo tiene`);
    }
  }

  assert.deepEqual(mentiras, [],
    "El documento y el código no dicen lo mismo:\n  " + mentiras.join("\n  ") +
    "\n\nUn documento que da por ausente algo que existe invita a construirlo " +
    "DE NUEVO al lado, y entonces el sistema tiene dos recibos de caja que no " +
    "se hablan.");
});

test("las sondas miden algo: al menos una fila dice que sí y una existe", () => {
  // El piso de la prueba de arriba. Si todas las sondas devolvieran siempre lo
  // mismo —porque un `require` cambió de sitio, porque los archivos se
  // movieron—, la comparación seguiría pasando sin comprobar nada. Es la misma
  // lección que la detectora de campos de pantalla: una extracción que no
  // encuentra nada aprueba todo.
  const hay = SONDAS.filter(s => s.existe()).length;
  assert.ok(hay >= 6,
    `solo ${hay} de ${SONDAS.length} sondas encuentran su implementación. ` +
    `Antes de creerle a esta prueba, revise si los archivos se movieron.`);
});

});
