"use strict";
// GOS-296 · Toda fuente con lista de pendientes entra en el cierre de período
//
// POR QUÉ EXISTE ESTE TRINQUETE
//
// Es un detector sobre MI error recurrente, no sobre el código de otro. Tres
// veces seguidas tuve que acordarme de agregar una fuente nueva a la lista del
// cierre de período:
//
//   GOS-283 · lo descubrí: cerrar el mes dejaba fuera del libro, PARA SIEMPRE,
//             los documentos sin asentar de ese mes —asentarlos después se
//             niega con PERIODO_CERRADO—.
//   GOS-292 · dos fuentes nuevas (anticipo del cliente y su abono).
//   GOS-295 · dos más (anticipo de flete y su legalización).
//
// Las tres veces me acordé. La cuarta puede que no, y entonces el hueco se
// reabre sin que nada avise: el cierre pasaría limpio y los documentos de esa
// fuente quedarían fuera del libro del mes que se cerró.
//
// Acordarse es exactamente lo que un trinquete reemplaza.
//
// QUÉ MIDE, Y POR QUÉ ASÍ
//
// Cada lista de pendientes acepta un filtro `mes` —se lo agregué en GOS-283
// justamente para que el cierre pudiera contar lo de ese mes—. Así que la
// propiedad es verificable: **toda función `…SinAsentar` tiene que estar
// llamada dentro de `cerrarPeriodo` con `{ mes, limit: TOPE }`**.
//
// No mide «hay feeds suficientes» ni cuenta fuentes del catálogo: hay fuentes
// legítimas sin lista de pendientes —NOMINA, LIQUIDACION_PORTUARIA— porque
// nada las alimenta todavía. Exigirles una lista sería un aviso que salta
// siempre.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-fuentes-cierre";

const SRC = fs.readFileSync(
  path.join(__dirname, "..", "services", "accounting.js"), "utf8");

// Sin los comentarios: este archivo CITA sus propias funciones al explicarlas,
// y un detector que lea los comentarios se cuenta a sí mismo. Me pasó tres
// veces en esta sesión con otros detectores.
const CODIGO = SRC.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");

test("toda lista de pendientes está en el cierre de período", () => {
  const listas = [...CODIGO.matchAll(/^function (\w*SinAsentar)\(/gm)].map(m => m[1]);

  assert.ok(listas.length >= 8,
    `encontró ${listas.length} listas de pendientes y hay al menos ocho: la ` +
    `expresión dejó de reconocer la forma y esta prueba está verde sin medir nada`);

  // El cuerpo de `cerrarPeriodo`, acotado a la función.
  const i = CODIGO.indexOf("function cerrarPeriodo(");
  assert.ok(i > 0, "no se encontró `cerrarPeriodo`");
  const fin = CODIGO.indexOf("\nfunction ", i + 10);
  const cuerpo = CODIGO.slice(i, fin > i ? fin : i + 9000);

  const ausentes = listas.filter(f => !cuerpo.includes(`${f}(userId, { mes, limit: TOPE })`));
  assert.deepEqual(ausentes, [],
    "Hay listas de pendientes que el cierre de período NO consulta. Cerrar un " +
    "mes dejaría esos documentos fuera del libro PARA SIEMPRE, porque " +
    "asentarlos después se niega con PERIODO_CERRADO. Es el defecto de GOS-283, " +
    "que una fuente nueva reabre al no agregarse acá:\n  - " + ausentes.join("\n  - "));
});

test("cada lista acepta el filtro `mes`, que es lo que el cierre necesita", () => {
  // Sin el parámetro, la llamada del cierre contaría los pendientes de TODOS
  // los meses y se negaría a cerrar por documentos de otro mes: el cierre
  // quedaría bloqueado para siempre, que es el defecto contrario y también malo.
  const listas = [...CODIGO.matchAll(/^function (\w*SinAsentar)\(([^)]*)\)/gm)];
  assert.ok(listas.length >= 8, `encontró ${listas.length} listas`);

  const sinMes = listas.filter(([, , args]) => !/\bmes\s*=\s*null\b/.test(args))
    .map(([, nombre]) => nombre);
  assert.deepEqual(sinMes, [],
    "Hay listas de pendientes sin el filtro `mes`. El cierre las llamaría sin " +
    "poder acotar al mes que cierra, y contaría pendientes de otros meses:\n  - " +
    sinMes.join("\n  - "));
});

test("el detector se mide a sí mismo: reconoce una lista nueva", () => {
  // Una lista vacía es también lo que devuelve un detector roto, y este
  // repositorio ya tuvo dos de esos. Se comprueba con la forma real de una
  // declaración, no con la del archivo —que podría cambiar y dejar la prueba
  // verde sin mirar nada—.
  const ejemplo = "function inventadoSinAsentar(userId, { limit = 100, mes = null } = {}) {";
  assert.ok(/^function (\w*SinAsentar)\(/m.test(ejemplo),
    "la expresión dejó de reconocer la forma de una lista de pendientes");
  assert.ok(/\bmes\s*=\s*null\b/.test(ejemplo),
    "la expresión dejó de reconocer el filtro de mes");
  // Y que NO reconozca algo que no es una lista de pendientes.
  assert.ok(!/^function (\w*SinAsentar)\(/m.test("function asentarFactura(id) {"),
    "el detector confunde una función de asentar con una lista de pendientes");
});
