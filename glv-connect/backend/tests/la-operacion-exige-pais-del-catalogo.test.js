"use strict";
process.env.DB_PATH = ":memory:";

// GOS-520 · El país de una operación sale del catálogo, como en la cotización.
//
// LA RESPUESTA DEL DUEÑO
//
// Le reporté que solo las cotizaciones y los clientes exigían que el país
// estuviera en el catálogo, y que las operaciones aceptaban cualquiera —o sea
// que se podía crear una operación con un país que una cotización rechazaría—.
// Contestó: «sí, bajo la lógica, sin salir de la lógica».
//
// QUÉ ACEPTABA ANTES, Y NO ES UNA EXAGERACIÓN
//
// La pantalla pedía origen y destino con CAMPOS DE TEXTO LIBRE. «Qatar», «QA»,
// «qatar» y «Katar» entraban como cuatro países distintos, y ninguno servía
// para nada: lo que conecta un destino con sus requisitos sanitarios es el
// catálogo, y un texto escrito a mano no está en él.
//
// POR QUÉ ACÁ Y NO EN `/operations`
//
// Medido antes de elegir dónde: `operations` tiene CERO filas —ninguna pantalla
// la llena— y `operations_spine` tiene las operaciones de verdad. Validar la
// ruta muerta habría sido trabajo sin efecto. Y además recibe NOMBRES de país
// —su mapa interno es `{ Brazil: "BR", … }`—, así que exigirle códigos de dos
// letras la habría roto.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. un país inventado no entra, que es la regla;
//   2. el error DICE cuál campo y qué valor, porque un rechazo que no dice qué
//      corregir obliga a adivinar;
//   3. la minúscula se perdona: exigir mayúsculas sería castigar una forma de
//      escribir, no un dato equivocado;
//   4. el país sigue siendo OPCIONAL —no toda operación tiene los dos lados
//      desde el principio— y eso no podía romperse;
//   5. y Venezuela, que el dueño mandó agregar, entra: la regla y el catálogo
//      tienen que estar de acuerdo o la regla estorba.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const spine = require("../services/operationSpine");

const USER = db.prepare("SELECT id FROM users WHERE active=1 LIMIT 1").get().id;
const BASE = { operationKind: "IMPORTACION", clientName: "Cliente de prueba",
               organizationId: 1, userId: USER };

test("un país que no está en el catálogo no entra", () => {
  const r = spine.open({ ...BASE, originCountry: "Katar" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "PAIS_FUERA_DEL_CATALOGO");
});

test("el error dice cuál campo y qué valor", () => {
  // Un rechazo que no dice qué corregir obliga a adivinar, y adivinar sobre un
  // formulario largo termina en volver a escribirlo entero.
  const r = spine.open({ ...BASE, destinationCountry: "XX" });
  assert.equal(r.campo, "destinationCountry",
    "no dice cuál de los dos países está mal");
  assert.equal(r.valor, "XX", "no devuelve el valor rechazado");
  assert.ok(/dos letras/.test(r.detail), "no dice qué formato espera");
  assert.ok(/nadie puede comprobar/.test(r.detail),
    "no dice POR QUÉ importa: que los requisitos de esa ruta no se pueden " +
    "comprobar si el país no está en el catálogo");
});

test("la minúscula se perdona; lo que no existe, no", () => {
  // Exigir mayúsculas sería castigar una forma de escribir en vez de un dato
  // equivocado. Lo que se rechaza es el país que no existe, no el teclado.
  const bien = spine.open({ ...BASE, originCountry: "co", destinationCountry: "br" });
  assert.equal(bien.ok, true, `rechazó códigos válidos en minúscula: ${JSON.stringify(bien)}`);
});

test("el país sigue siendo opcional", () => {
  // No toda operación tiene los dos lados desde el principio. Exigirlos sería
  // una regla que el dueño no pidió.
  const sinPais = spine.open({ ...BASE });
  assert.equal(sinPais.ok, true, `exigió país donde es opcional: ${JSON.stringify(sinPais)}`);

  const soloOrigen = spine.open({ ...BASE, originCountry: "CO" });
  assert.equal(soloOrigen.ok, true, "exigió el destino cuando solo hay origen");
});

test("Venezuela entra: la regla y el catálogo están de acuerdo", () => {
  // El dueño la mandó agregar en GOS-518. Si la regla la rechazara, la regla
  // estorbaría en vez de proteger.
  const r = spine.open({ ...BASE, originCountry: "VE", destinationCountry: "CO" });
  assert.equal(r.ok, true, `rechazó Venezuela, que está en el catálogo: ${JSON.stringify(r)}`);
});
