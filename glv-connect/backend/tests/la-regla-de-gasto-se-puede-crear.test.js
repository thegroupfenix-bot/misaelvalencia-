"use strict";
// GOS-316 · El sistema recomendaba reglas de gasto y no había forma de adoptarlas.
//
// DE DÓNDE SALIÓ
//
// Segunda de las catorce escrituras sin pantalla que midió GOS-315.
//
// LO QUE HAY HOY, MEDIDO
//
//   seis reglas, todas con categoría '*' —el comodín—, dos por empresa:
//   COP 200.000 y USD 50, origen EMPRESA.
//
// Esos son los valores que el dueño contestó en su A2. Lo que NO se puede es
// crear una regla POR CATEGORÍA, que es justamente para lo que sirven: un tope
// distinto para combustible que para papelería, y la exigencia de soporte donde
// corresponde.
//
// Y EL DETALLE QUE LO VUELVE ABSURDO
//
// La pantalla ya muestra `GET /expense-rules/recommended`: el sistema
// **recomienda** fondo por área, gasto individual y punto de reposición, con su
// razón y su advertencia. Recomienda, y **no hay dónde aceptar la
// recomendación**. Lo único que se puede hacer con ella es leerla.
//
// LAS TRES PALANCAS, Y POR QUÉ IMPORTAN LAS TRES
//
// GOS-92 encontró que de las cuatro columnas de la regla solo `max_amount` se
// consultaba: quien configuraba que un gasto exige soporte creía que quedaba
// exigido y no quedaba. Eso se cerró. Pero las palancas siguen sin poder
// crearse, así que la mitad del arreglo no sirve de nada:
//
//   max_amount           el tope del gasto por categoría
//   requires_auth_above  desde cuánto se exige autorización (el CERO es
//                        legítimo: significa «siempre»)
//   requires_attachment  si exige soporte
//
// POR QUÉ EL CERO TIENE QUE PODER ESCRIBIRSE
//
// «Siempre exige autorización» se escribe con un cero. Si la pantalla tratara el
// cero como «vacío» —el atajo natural en JavaScript— esa regla sería
// inexpresable, y la categoría más delicada sería precisamente la que no se
// puede configurar.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-regla-gasto";

const PANTALLA = path.join(__dirname, "..", "..", "frontend", "src",
                           "components", "CashDocumentsPanel.jsx");
const RUTA = path.join(__dirname, "..", "routes", "cash-documents.js");

function sinComentarios(archivo) {
  const s = fs.readFileSync(archivo, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return s.split("\n").filter(l => !l.trim().startsWith("//")).join("\n");
}

// El bloque del componente, no el archivo: en GOS-314 tres pruebas mías pasaron
// antes de escribir el formulario por buscar palabras sueltas en un archivo
// grande. Falla si el componente no existe, en vez de dar la prueba por buena.
function bloque() {
  const todo = sinComentarios(PANTALLA);
  const i = todo.indexOf("function CrearReglaDeGasto");
  assert.ok(i >= 0,
    "no existe el componente que crea una regla de gasto: ninguna de estas " +
    "pruebas estaría midiendo nada");
  const resto = todo.slice(i + 1);
  const j = resto.search(/\nfunction |\nexport /);
  return todo.slice(i, j > 0 ? i + 1 + j : undefined);
}

test("hoy todas las reglas son del comodín, no hay ninguna por categoría", () => {
  // Se mide contra el sistema tal como está, no contra una hipótesis.
  const db = require("../db/database");
  const filas = db.prepare("SELECT expense_category FROM cj_expense_rules").all();
  assert.ok(filas.length > 0, "sin reglas sembradas esta prueba no mide nada");
  const porCategoria = filas.filter(f => f.expense_category !== "*");
  assert.equal(porCategoria.length, 0,
    `ya hay ${porCategoria.length} regla(s) por categoría: entonces el caso que ` +
    `esta prueba describe cambió y conviene revisar su texto`);
});

test("la aplicación puede CREAR una regla de gasto", () => {
  const b = bloque();
  assert.match(b, /apiFetch\(\s*["'`]\/cash-documents\/expense-rules["'`]/,
    "ninguna pantalla crea una regla de gasto: el sistema recomienda topes y no " +
    "hay dónde aceptarlos, así que lo único que se puede hacer con la " +
    "recomendación es leerla");
  assert.match(b, /method:\s*"POST"/,
    "la pantalla nombra la ruta y no la llama como escritura");
});

test("manda las tres palancas, no solo el tope", () => {
  // GOS-92 cerró que las tres se CONSULTEN. Sin poder crearlas, ese arreglo no
  // sirve de nada.
  const ruta = sinComentarios(RUTA);
  for (const c of ["max_amount", "requires_auth_above", "requires_attachment"]) {
    assert.ok(ruta.includes(c), `la ruta dejó de aceptar «${c}»`);
  }

  const b = bloque();
  const cuerpo = b.slice(b.indexOf("body: {"), b.indexOf("} });") + 1);
  assert.ok(cuerpo.length > 40,
    "no se pudo leer el cuerpo de la petición: esta prueba no mide nada");
  for (const [campo, porque] of [
    ["expense_category", "sin categoría el servidor la rechaza, y una regla con " +
                         "comodín es la que ya existe"],
    ["max_amount", "es el tope del gasto"],
    ["requires_auth_above", "es desde cuánto se exige autorización"],
    ["requires_attachment", "es si exige soporte, la palanca de GOS-92"],
  ]) {
    assert.match(cuerpo, new RegExp(`${campo}:`),
      `el formulario no manda «${campo}» en la petición: ${porque}`);
  }
});

test("el cero se puede escribir: «siempre exige autorización»", () => {
  // Si la pantalla tratara el cero como vacío —el atajo natural en
  // JavaScript—, la regla más estricta sería inexpresable, y sería justo la
  // categoría más delicada la que no se puede configurar.
  const b = bloque();
  assert.doesNotMatch(b, /requires_auth_above:\s*\w+\.requires_auth_above\s*\|\|/,
    "el monto desde el que se exige autorización se manda con `||`, así que un " +
    "CERO se convierte en vacío: «siempre exige autorización» quedaría " +
    "inexpresable");
  // Y que exista la comprobación explícita de «vacío», que es lo que distingue
  // un cero escrito de una casilla en blanco.
  assert.match(b, /===\s*""|trim\(\)\s*===\s*""|length\s*===\s*0|\?\s*undefined/,
    "la pantalla no distingue una casilla vacía de un cero escrito");
});

test("la recomendación se puede adoptar, no solo leer", () => {
  // El sistema calcula fondo por área, gasto individual y punto de reposición
  // con su razón. Mostrarlos sin poder aceptarlos deja al lector copiando
  // números a mano a otra pantalla que tampoco existía.
  const todo = sinComentarios(PANTALLA);
  assert.match(todo, /expense-rules\/recommended/,
    "la pantalla dejó de pedir la recomendación: esta prueba mediría otra cosa");
  // SE EXIGE EL ATAJO QUE LA ADOPTA, no que la palabra aparezca: «recomendacion»
  // es el nombre del parámetro y queda en el bloque aunque el atajo se borre.
  // Séptima vez en esta sesión que mido el nombre en vez del efecto, y la
  // séptima vez lo encontró un sabotaje.
  const b = bloque();
  assert.match(b, /setF\([\s\S]{0,120}max_amount:\s*String\(sugerido\)/,
    "el formulario no deja llevar la cifra recomendada al tope: quien la lea " +
    "tiene que copiarla a mano, y copiar a mano es donde se pierde un cero");
  assert.match(b, /plata\(sugerido\)/,
    "el formulario no muestra cuánto recomienda el sistema, así que el atajo " +
    "pondría una cifra que nadie vio");
});

test("el botón no se habilita sin categoría", () => {
  // Esta prueba FALTABA: el sabotaje que quita la condición del botón pasó
  // verde porque no había nada que la midiera. Un sabotaje que no muerde no
  // siempre señala una prueba débil — a veces señala una que no escribí.
  //
  // Sin categoría el servidor contesta CATEGORIA_REQUERIDA, y ofrecer el botón
  // para que falle enseña que los botones mienten.
  const b = bloque();
  const deshabilitado = b.match(/disabled=\{([^}]*)\}/g) || [];
  const gobierna = deshabilitado.filter(d => /expense_category|categoria/.test(d));
  assert.ok(gobierna.length > 0,
    "el botón de crear no depende de la categoría: ofrecería mandar algo que " +
    `el servidor rechaza. Encontrado: ${deshabilitado.join(" | ")}`);
});
