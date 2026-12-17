// ─── GOS-447 · LAS LÍNEAS FINANCIERAS DE UN FLETAMENTO SE SUMAN BIEN ────────
//
// QUÉ ENCONTRÉ Y POR QUÉ ESTO EXISTE
//
// La pantalla de un fletamento mostraba al director financiero tres cifras
// —«Costo Viaje», «Margen Esperado», «Margen Real»— y las tres salían en $0
// SIEMPRE: el servidor las acepta y las protege por nivel, pero NINGUNA
// pantalla tiene un campo que las escriba. Un cero que nadie puso se lee como
// un hecho: «este viaje no costó nada».
//
// Y al lado había un panel donde ese mismo director SÍ carga líneas de ingreso
// y egreso, una por una… que la pantalla listaba sin sumar. O sea: el dato
// estaba y el número no aparecía por ningún lado.
//
// Sumar líneas que alguien escribió no inventa ninguna regla de negocio: es
// aritmética sobre lo que ya está. Lo que no se hace es escribir el resultado
// en esas tres columnas —si el margen guardado debe salir de estas líneas o
// escribirse aparte es decisión del dueño, y queda preguntada—.
//
// POR QUÉ SE PRUEBA ACÁ Y NO EN EL NAVEGADOR: el arnés de navegador simula
// todas las rutas VACÍAS, así que no habría ni una línea que sumar. La cuenta
// se sacó a su propio módulo para poder llamarla directo. Una cuenta que no se
// puede comprobar es decorativa.

import assert from "node:assert/strict";
import test from "node:test";
import { totalesPorMoneda } from "../glv-connect/frontend/src/lib/totalesPorMoneda.js";

test("suma ingresos y egresos de una sola moneda", () => {
  const r = totalesPorMoneda([
    { currency: "USD", direction: "INCOME", amount: 120000 },
    { currency: "USD", direction: "EXPENSE", amount: 45000 },
    { currency: "USD", direction: "EXPENSE", amount: 5000 },
  ]);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { moneda: "USD", ingresos: 120000, egresos: 50000, neto: 70000 });
});

// LA AFIRMACIÓN QUE MÁS IMPORTA. Si las monedas se mezclaran, el neto sería un
// número que no es de ninguna moneda —el defecto de «dinero sin moneda» que
// este proyecto ya cerró en contabilidad—.
test("NO mezcla monedas distintas en un solo número", () => {
  const r = totalesPorMoneda([
    { currency: "USD", direction: "INCOME", amount: 100 },
    { currency: "EUR", direction: "INCOME", amount: 100 },
    { currency: "USD", direction: "EXPENSE", amount: 30 },
  ]);
  assert.equal(r.length, 2, `se esperaban dos grupos y hay ${r.length}: ${JSON.stringify(r)}`);
  const porMoneda = Object.fromEntries(r.map(x => [x.moneda, x.neto]));
  assert.deepEqual(porMoneda, { EUR: 100, USD: 70 },
    "los netos por moneda no son los suyos: algo se sumó cruzado");
});

test("una línea sin moneda no se mete en la de otro", () => {
  const r = totalesPorMoneda([
    { currency: "USD", direction: "INCOME", amount: 100 },
    { direction: "EXPENSE", amount: 40 },
    { currency: "", direction: "EXPENSE", amount: 10 },
  ]);
  const usd = r.find(x => x.moneda === "USD");
  assert.equal(usd.neto, 100,
    "una línea sin moneda se restó del total en dólares: no se sabe en qué " +
    "moneda está, así que no puede tocar ninguna");
  const sinMoneda = r.find(x => x.moneda === "—");
  assert.ok(sinMoneda, "la línea sin moneda desapareció en vez de verse aparte");
  assert.equal(sinMoneda.egresos, 50, "las dos líneas sin moneda deben agruparse juntas");
});

// Un texto que no es número daría NaN, y un NaN sumado envenena el total
// entero: a partir de ahí todo es NaN y la pantalla muestra «NaN» donde iba la
// plata. Se descarta en vez de sumarse.
test("un monto que no es número no envenena el total", () => {
  const r = totalesPorMoneda([
    { currency: "USD", direction: "INCOME", amount: 100 },
    { currency: "USD", direction: "EXPENSE", amount: "mil quinientos" },
    { currency: "USD", direction: "EXPENSE", amount: 25 },
  ]);
  assert.equal(r[0].neto, 75, `el neto salió ${r[0].neto}`);
  assert.ok(Number.isFinite(r[0].neto), "el neto dejó de ser un número");
});

test("una línea sin dirección no se cuenta en ninguno de los dos", () => {
  const r = totalesPorMoneda([
    { currency: "USD", direction: "INCOME", amount: 100 },
    { currency: "USD", amount: 999 },
  ]);
  assert.deepEqual(
    { ingresos: r[0].ingresos, egresos: r[0].egresos, neto: r[0].neto },
    { ingresos: 100, egresos: 0, neto: 100 },
    "una línea sin dirección movió el neto: no se sabe si entra o sale, y " +
    "adivinarlo cambia el resultado");
});

test("sin líneas no inventa un total", () => {
  assert.deepEqual(totalesPorMoneda([]), []);
  assert.deepEqual(totalesPorMoneda(null), [],
    "con una respuesta que no es lista debería devolver vacío y no reventar");
});

// El orden es estable para que la pantalla no baile entre recargas.
test("los grupos salen en orden de moneda", () => {
  const r = totalesPorMoneda([
    { currency: "USD", direction: "INCOME", amount: 1 },
    { currency: "EUR", direction: "INCOME", amount: 1 },
    { currency: "GBP", direction: "INCOME", amount: 1 },
  ]);
  assert.deepEqual(r.map(x => x.moneda), ["EUR", "GBP", "USD"]);
});
