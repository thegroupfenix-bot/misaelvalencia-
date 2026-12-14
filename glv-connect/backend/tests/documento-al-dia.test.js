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
  // ─── GOS-132 · LAS TRECE FILAS QUE LA LISTA NO MIRABA ──────────────────────
  //
  // EL AGUJERO, Y LO QUE SE COLÓ POR ÉL
  //
  // De las VEINTIUNA filas de las dos tablas del catálogo, esta lista cubría
  // ocho. Las otras trece no las miraba nadie, y por ahí se colaron TRES filas
  // que decían «no» con el código hecho: el certificado de retención en la
  // fuente y los de reteIVA y reteICA, que viven en `services/withholdings.js`
  // con sus rutas, su pantalla y veintisiete pruebas.
  //
  // Es el MISMO daño que esta prueba se construyó para impedir, en GOS-100,
  // después de que pasara tres veces en un día. La prueba funcionaba; lo que
  // fallaba era su alcance: una lista a mano cubre lo que alguien se acordó de
  // poner, y lo que no se acordó queda invisible y pareciendo vigilado.
  //
  // Por eso ahora, además, hay una comprobación de COBERTURA: toda fila de las
  // dos tablas tiene que tener sonda. Sin eso, la próxima fila que se agregue
  // al documento nace sin vigilancia y nadie se enterará.
  { fila: "Factura electrónica de venta",
    existe: () => /"FACTURA_VENTA"/.test(leer("services/einvoicing.js")) },
  { fila: "Certificado de retención en la fuente",
    existe: () => /RENTA:\s*"CRF"/.test(leer("services/withholdings.js")) },
  { fila: "Certificados de reteIVA y reteICA",
    existe: () => /IVA:\s*"CRI"/.test(leer("services/withholdings.js")) &&
                  /ICA:\s*"CRA"/.test(leer("services/withholdings.js")) },
  { fila: "Orden de compra",
    existe: () => /INSERT INTO purchase_orders/.test(leer("routes/procurement.js")) },
  { fila: "Remisión / entrega",
    existe: () => fs.existsSync(path.join(RAIZ, "services", "remissions.js")) },
  { fila: "Acta de recibo o conformidad",
    existe: () => fs.existsSync(path.join(RAIZ, "services", "receptions.js")) },
  { fila: "Nota de ajuste de inventario",
    existe: () => /AJUSTE/.test(leer("routes/procurement.js")) },
  { fila: "Legalización de anticipo",
    existe: () => /ct_advances/.test(leer("services/controlTower.js")) ||
                  /ct_advances/.test(leer("services/entityCreate.js")) },
  // ─── Y las cinco que de verdad NO están ───────────────────────────────────
  //
  // Sus sondas buscan la AUSENCIA, igual que las otras: el día que alguna se
  // construya, la prueba falla pidiendo que la tabla lo diga. Un «no» sin
  // sonda es una afirmación que nadie comprueba, y las tres mentiras de arriba
  // eran exactamente eso.
  { fila: "Documento soporte de pago de nómina electrónica",
    existe: () => /"NOMINA_ELECTRONICA"/.test(leer("services/einvoicing.js")) },
  { fila: "RADIAN",
    existe: () => fs.existsSync(path.join(RAIZ, "services", "radian.js")) },
  { fila: "Documento equivalente / tiquete POS",
    existe: () => /"TIQUETE_POS"|"DOCUMENTO_EQUIVALENTE"/.test(leer("services/einvoicing.js")) },
  { fila: "Comprobante de diario",
    // El archivo real es `services/accounting.js`, no el `journalEntries.js`
    // que esta sonda adivinó antes de que existiera. Y no basta con que el
    // archivo esté: se exige la regla que hace que el libro sea un libro, para
    // que la fila no se ponga en verde con un archivo vacío.
    existe: () => /NO_CUADRA/.test(leer("services/accounting.js")) },
  { fila: "Conciliación bancaria",
    existe: () => fs.existsSync(path.join(RAIZ, "services", "bankReconciliation.js")) },
  { fila: "Estados financieros",
    // No basta el archivo: se exige la comprobación de la ecuación contable,
    // que es lo que separa un estado financiero de una suma de columnas.
    existe: () => /NO BALANCEA/.test(leer("services/financialStatements.js")) },
];

// ─── GOS-122 · LA TABLA DEL ORDEN DE CONSTRUCCIÓN, TAMBIÉN VIGILADA ────────
//
// La prueba de arriba cubría la tabla del CATÁLOGO de documentos (sección 2) y
// la de la sección 4 —«lo que recomiendo construir, en orden»— se desfasó
// entera: de doce puntos, SIETE ya estaban hechos y uno lo había descartado el
// dueño. La tabla decía «construir» sobre módulos que llevan semanas
// funcionando.
//
// Es el mismo daño, un nivel más arriba: un documento que da por ausente algo
// que existe invita a construirlo OTRA VEZ al lado. Y era más peligroso que en
// la sección 2, porque esa tabla es la que dice QUÉ HACER A CONTINUACIÓN: yo
// mismo vine a construir la nota crédito y la encontré hecha, con sus
// controles y sus pruebas.
//
// La celda de estado es la CUARTA de esa tabla —`| # | Qué | Por qué | Estado |
// Horas |`— y por eso tiene su propio lector.
const SONDAS_ORDEN = [
  { fila: "Documento soporte en adquisiciones a no obligados", hecho: true,
    existe: () => fs.existsSync(path.join(RAIZ, "services", "purchaseSupport.js")) },
  { fila: "Nota crédito y nota débito electrónicas", hecho: true,
    existe: () => /"NOTA_DEBITO"/.test(leer("services/einvoicing.js")) &&
                  /"NOTA_CREDITO"/.test(leer("services/einvoicing.js")) },
  { fila: "Recibo de caja y comprobante de egreso", hecho: true,
    existe: () => /RECIBO_CAJA:\s*\{/.test(leer("services/cashDocuments.js")) &&
                  /COMPROBANTE_EGRESO:\s*\{/.test(leer("services/cashDocuments.js")) },
  { fila: "Orden de servicio", hecho: true,
    existe: () => fs.existsSync(path.join(RAIZ, "services", "serviceOrders.js")) },
  { fila: "Certificados de retención", hecho: true,
    existe: () => fs.existsSync(path.join(RAIZ, "services", "withholdings.js")) },
  { fila: "Declaración de cambio por exportación", hecho: true,
    existe: () => fs.existsSync(path.join(RAIZ, "services", "fxDeclarations.js")) },
  // GOS-123 · Esta fila pasó de «mitad» a «hecho» cuando se construyó la
  // remisión, y la sonda se corrigió con ella. ERA UNA SONDA VACUA: buscaba
  // «remision» en los NOMBRES de los archivos de `services/`, y el archivo se
  // llama `remissions.js` —plural en inglés— así que no casaba nunca.
  //
  // Lo descubrí midiendo: borré el servicio a propósito y la prueba siguió
  // pasando. Con `hecho: false` y una sonda que nunca encuentra nada, las dos
  // mitades de la comprobación se anulaban entre sí.
  //
  // Es la tercera prueba vacua de este proyecto, y las tres se vieron igual:
  // deshaciendo el arreglo y comprobando que la prueba vuelve a fallar. Una
  // prueba que no se mide al revés no se sabe si mide.
  { fila: "Remisión y acta de recibo", hecho: true,
    existe: () => fs.existsSync(path.join(RAIZ, "services", "remissions.js")) &&
                  fs.existsSync(path.join(RAIZ, "services", "receptions.js")) },
];

// La celda de estado de la tabla del orden: la cuarta columna.
function celdaDeOrden(doc, fila) {
  for (const linea of doc.split("\n")) {
    if (!linea.trimStart().startsWith("|")) continue;
    const celdas = linea.split("|").map(c => c.trim());
    const nombre = (celdas[2] || "").replace(/\*\*/g, "").trim();
    if (nombre.toLowerCase() === fila.toLowerCase()) {
      return (celdas[4] || "").replace(/\*\*/g, "").trim();
    }
  }
  return null;
}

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

test("GOS-122: la tabla del orden de construcción dice la verdad", () => {
  const doc = fs.readFileSync(DOC, "utf8");
  const mentiras = [];

  for (const s of SONDAS_ORDEN) {
    const celda = celdaDeOrden(doc, s.fila);
    assert.notEqual(celda, null,
      `la fila «${s.fila}» ya no está en la tabla del orden: si se renombró, ` +
      `hay que renombrarla acá; si se quitó, hay que quitar la sonda.`);

    const diceHecho = /^(hecho|mitad|parcial)/i.test(celda);
    const hay = s.existe();
    if (s.hecho && !hay) {
      mentiras.push(`«${s.fila}»: la sonda no lo encuentra en el código`);
    }
    if (s.hecho && !diceHecho) {
      mentiras.push(`«${s.fila}»: está hecho y la tabla dice "${celda}"`);
    }
    if (!s.hecho && hay) {
      mentiras.push(`«${s.fila}»: ya está construido y la tabla sigue diciendo "${celda}"`);
    }
  }

  assert.deepEqual(mentiras, [],
    "La tabla del ORDEN DE CONSTRUCCIÓN y el código no dicen lo mismo:\n  " +
    mentiras.join("\n  ") +
    "\n\nEsa tabla es la que dice qué hacer a continuación: si da por ausente " +
    "algo que existe, lo siguiente que pase será construirlo otra vez al lado.");
});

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

test("GOS-132: TODA fila de las dos tablas del catálogo tiene sonda", () => {
  // ─── LA COMPROBACIÓN QUE FALTABA, Y ES LA QUE IMPORTA ──────────────────────
  //
  // La prueba de arriba compara cada sonda con su fila. Lo que NO podía ver es
  // una fila SIN sonda: de veintiuna filas, trece no las miraba nadie, y por
  // ahí se colaron tres que decían «no» con el módulo hecho y probado.
  //
  // Una lista a mano cubre lo que alguien se acordó de poner. Esto hace que
  // acordarse no sea opcional: la fila nueva entra al documento y la prueba
  // falla hasta que tenga sonda.
  //
  // Se leen las filas de las tablas de TRES columnas —`| documento | para qué |
  // hoy |`—, que son las dos del catálogo. Las de cuatro son la del orden de
  // construcción y las vigila `SONDAS_ORDEN`.
  const doc = fs.readFileSync(DOC, "utf8");
  const filas = [];
  for (const linea of doc.split("\n")) {
    if (!linea.trimStart().startsWith("|")) continue;
    const celdas = linea.split("|").map(c => c.trim());
    if (celdas.length < 5) continue;
    if (celdas.length > 5 && celdas[4]) continue;   // tabla de 4+ columnas
    const nombre = (celdas[1] || "").replace(/\*\*/g, "").trim();
    if (!nombre || /^[-: ]+$/.test(nombre)) continue;
    if (nombre.toLowerCase() === "documento") continue;   // encabezado
    filas.push(nombre);
  }

  // El piso: si la extracción dejara de encontrar filas, la comprobación
  // pasaría vacía y aprobaría todo. Es la lección de las tres pruebas vacuas.
  assert.ok(filas.length >= 20,
    `solo se extrajeron ${filas.length} filas del catálogo, y son 21. ` +
    "Si el formato de las tablas cambió, hay que arreglar esta extracción " +
    "antes de creerle a la prueba.");

  const cubiertas = new Set(SONDAS.map(s => s.fila.toLowerCase()));
  const sinSonda = filas.filter(f => !cubiertas.has(f.toLowerCase()));

  assert.deepEqual(sinSonda, [],
    "Estas filas del catálogo no tienen sonda, así que lo que dicen no lo " +
    "comprueba nadie:\n  " + sinSonda.join("\n  ") +
    "\n\nUn «no» sin sonda es una afirmación sin medir, y es como tres filas " +
    "siguieron diciendo «no» con el módulo hecho, probado y con pantalla.");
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
