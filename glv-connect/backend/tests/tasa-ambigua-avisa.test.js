"use strict";
// GOS-288 · Una tasa que admite dos lecturas lo dice
//
// LO QUE SE MIDIÓ, Y LO QUE NO SE TOCÓ
//
// «3.900» en una moneda cuyo separador de miles es el punto se lee 3900. Eso
// está DECIDIDO desde GOS-96 y defendido por cuatro pruebas, y no se toca: mi
// primera versión de este cambio lo rechazaba por ambiguo y las cuatro se
// pusieron rojas, que es exactamente para lo que están.
//
// Lo que faltaba es la otra mitad. Medido:
//
//   parseRate("5.421", { convention: "BRL" })  →  5421
//
// 5,421 reales por dólar es la tasa real del real; 5421 es mil veces esa. Con
// un IMPORTE la convención resuelve la ambigüedad —el punto es miles— y es
// correcto. Con una TASA las dos lecturas son plausibles y se diferencian en
// mil veces. Y dos de los seis llamadores pasan `convention: currency`, así que
// la moneda del documento decide cómo se lee lo que teclea una persona.
//
// POR QUÉ AVISA Y NO BLOQUEA
//
// El rango de plausibilidad es de quien conoce el par: `agribusiness` tiene el
// suyo —100 a 50.000— y bloquea. Esta función no sabe el par, así que no puede
// decidir cuál lectura es la buena. Lo que sí puede es no callarse.
//
// Y el aviso VIAJA hasta la respuesta: guardarlo sin mostrarlo lo convertiría
// en un aviso que no avisa, que en este repositorio ya costó dos defectos.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-tasa-ambigua";

const M = require("../services/money");

test("la lectura decidida NO cambia", () => {
  // Esto es lo que no se puede romper al avisar.
  assert.equal(M.parseRate("3.900", { convention: "COP" }).value, 3900);
  assert.equal(M.parseRate("5.421", { convention: "BRL" }).value, 5421);
  assert.equal(M.parseRate("1.234.567", { convention: "COP" }).value, 1234567);
  assert.equal(M.parseRate("3900", { convention: "COP" }).value, 3900);
  assert.equal(M.parseRate("3.9", { convention: "COP" }).value, 3.9);
});

test("avisa cuando el texto admitía la otra lectura, y nombra cuál era", () => {
  const r = M.parseRate("5.421", { convention: "BRL" });
  assert.equal(r.ok, true);
  assert.ok(r.aviso, "no avisó de que 5,421 era la otra lectura: " + JSON.stringify(r));
  assert.match(r.aviso, /5\.421/, "el aviso no nombra la otra lectura: " + r.aviso);
  assert.match(r.aviso, /mil veces/, "el aviso no dice cuánto se diferencian: " + r.aviso);

  const cop = M.parseRate("3.900", { convention: "COP" });
  assert.ok(cop.aviso, "la TRM tecleada con punto tampoco avisa: " + JSON.stringify(cop));
});

test("NO avisa cuando no hay ambigüedad", () => {
  // Un aviso que salta siempre se aprende a ignorar, y entonces el que importa
  // tampoco se mira. Las cuatro formas que no son ambiguas no avisan:
  for (const [v, c] of [["1.085", "USD"],      // el punto ES el decimal del dólar
                        ["1.234.567", "COP"],  // dos separadores: solo pueden ser miles
                        ["3900", "COP"],       // sin separador
                        ["5,421", "BRL"]]) {   // la coma ES el decimal del real
    const r = M.parseRate(v, { convention: c });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.aviso, undefined,
      `avisó sin ambigüedad en ${JSON.stringify(v)} (${c}): ${r.aviso}`);
  }
  // Y un número ya numérico no pasa por el texto, así que tampoco avisa.
  assert.equal(M.parseRate(3900, { convention: "COP" }).aviso, undefined);
});

test("el aviso LLEGA a la respuesta del documento, no se queda adentro", () => {
  // La parte que de verdad importa: que no sea un aviso que nadie ve. Se mide
  // sobre el texto de los dos servicios que pasan `convention: currency`, que
  // son los que pueden recibir una tasa de otra moneda.
  const fs = require("node:fs");
  const path = require("node:path");
  for (const archivo of ["cashDocuments.js", "purchaseSupport.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", "services", archivo), "utf8");
    assert.ok(/if \(t\.aviso\) avisoDeTasa = t\.aviso;/.test(src),
      `${archivo} dejó de recoger el aviso de la tasa`);
    // Y que la variable esté declarada FUERA del `if`: adentro muere al cerrar
    // el bloque y el `return` no la ve. Me pasó, y 35 pruebas lo dijeron.
    const i = src.indexOf("let avisoDeTasa = null;");
    const j = src.indexOf('if (exchangeRate !== undefined');
    assert.ok(i > 0 && i < j,
      `${archivo}: la declaración del aviso volvió a quedar dentro del bloque`);
    assert.ok(/avisoDeTasa\].filter\(Boolean\)|aviso: avisoDeTasa|avisoDeTasa \+ " "/.test(src),
      `${archivo} recoge el aviso y no lo devuelve: se queda adentro`);
  }
});
