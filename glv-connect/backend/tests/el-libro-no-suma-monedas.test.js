"use strict";
// GOS-285 · El libro no suma pesos con dólares
//
// EL DEFECTO, REPRODUCIDO ANTES DE TOCAR NADA
//
// `balanceDePrueba` sumaba `SUM(l.debit_minor)` agrupando SOLO por cuenta, y el
// comprobante lleva SU PROPIA moneda. Dos asientos, uno de 100 COP y otro de
// 100 USD, daban esto:
//
//   total_debe: 20000   ·   cuadra: true   ·   moneda: (no la decía)
//
// Es la forma más peligrosa de este defecto: el número parece correcto, suma
// bien consigo mismo, y **nada avisa**. El mismo agrupamiento sin moneda estaba
// en `financialStatements.saldos`, así que el balance general y el estado de
// resultados tenían el defecto completo: un activo y una utilidad que no son de
// ninguna moneda.
//
// GLV factura exportaciones en dólares y opera en Colombia en pesos, así que
// esto no es un caso de laboratorio: es el caso normal de la empresa.
//
// POR QUÉ SE SEPARA Y NO SE CONVIERTE
//
// Convertir exigiría inventarme de dónde sale la tasa y con qué fecha, y el
// número convertido ES el balance que alguien firma. Separar es además la misma
// decisión que ya se tomó en GOS-103 para la valorización del inventario, con
// la respuesta 12 del dueño. Consolidar queda como pregunta abierta.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
// 1. Que con una sola moneda la forma de siempre no cambie, y diga cuál es.
// 2. Que con dos, cada una cuadre y se presente por separado.
// 3. Que NO se devuelva un total único sumado.
// 4. Que los totales ausentes vayan en `null` y no en cero.
// 5. Que el balance general y el estado de resultados hagan lo mismo.
// 6. Que la pantalla presente un total ausente como «—» y no como «0,00».

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-monedas-libro";

const H = require("./helpers/func-harness");
const con = require("../services/accounting");
const ef = require("../services/financialStatements");

const jefe = H.seed("gos285_conta", "SUPER_ADMIN");
con.sembrarClases(H.GLV, jefe.id);
for (const [code, name, parent] of [["130505", "Clientes nacionales", "1"],
                                    ["413505", "Ventas de servicios", "4"]]) {
  const r = con.crearCuenta({ code, name, parent_code: parent, postable: true }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
}

function asiento(moneda, importeMenor, fecha = "2026-11-10") {
  const r = con.crearComprobante({
    voucher_date: fecha, description: `Asiento de prueba en ${moneda}`,
    currency: moneda,
    lines: [{ account_code: "130505", debit_minor: importeMenor, description: "debe" },
            { account_code: "413505", credit_minor: importeMenor, description: "haber" }],
  }, jefe.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  const c = con.contabilizar(r.id, jefe.id);
  assert.equal(c.ok, true, JSON.stringify(c));
  return r.id;
}

test("con UNA moneda, la forma de siempre, y dice cuál es", () => {
  asiento("COP", 10000);

  const b = con.balanceDePrueba(jefe.id);
  assert.equal(b.ok, true);
  assert.equal(b.moneda, "COP", "no dice en qué moneda está el balance: " + JSON.stringify(b.moneda));
  assert.equal(b.total_debe, 10000, JSON.stringify(b));
  assert.equal(b.cuadra, true);
  assert.ok(Array.isArray(b.filas) && b.filas.length === 2,
    "las pantallas que leen `filas` tienen que seguir leyendo lo mismo: " + JSON.stringify(b.filas));
  assert.equal(b.monedas.length, 1);
});

test("con DOS monedas no hay total único, y cada una cuadra aparte", () => {
  asiento("USD", 10000);

  const b = con.balanceDePrueba(jefe.id);
  assert.equal(b.ok, true);
  assert.equal(b.monedas.length, 2, JSON.stringify(b.monedas));
  assert.deepEqual(b.monedas.map(m => m.moneda), ["COP", "USD"]);
  for (const m of b.monedas) {
    assert.equal(m.total_debe, 10000, `${m.moneda}: ${JSON.stringify(m)}`);
    assert.equal(m.cuadra, true, `${m.moneda} no cuadra: ${JSON.stringify(m)}`);
  }

  // LO QUE NO PUEDE PASAR: el total sumado. 10000 + 10000 = 20000 era el
  // defecto, y era indistinguible de un balance correcto.
  assert.notEqual(b.total_debe, 20000,
    "el balance volvió a sumar monedas distintas en un solo total");
  assert.equal(b.total_debe, null,
    "un total ausente va en `null`, no en cero: un cero se lee como «el libro " +
    "está vacío». " + JSON.stringify(b.total_debe));
  assert.equal(b.total_haber, null);
  assert.match(String(b.aviso), /moneda/i, "no explica por qué no hay total: " + b.aviso);

  // `filas` vacía y no nula: una pantalla que todavía haga `filas.map` se caería,
  // y una pantalla caída es una pantalla en blanco.
  assert.deepEqual(b.filas, []);
});

test("el balance general y el estado de resultados hacen lo mismo", () => {
  const bg = ef.balance(jefe.id, { hasta: "2026-12-31" });
  assert.equal(bg.ok, true, JSON.stringify(bg));
  assert.equal(bg.monedas.length, 2, JSON.stringify(bg.monedas?.map(m => m.moneda)));
  assert.equal(bg.activo, null,
    "el activo sumó dos monedas: " + JSON.stringify(bg.activo));
  for (const m of bg.monedas) {
    assert.equal(m.activo, 10000, `${m.moneda}: ${JSON.stringify(m.activo)}`);
  }

  const er = ef.resultados(jefe.id, { desde: "2026-01-01", hasta: "2026-12-31" });
  assert.equal(er.ok, true, JSON.stringify(er));
  assert.equal(er.monedas.length, 2);
  assert.equal(er.ingresos, null,
    "la utilidad sumó dos monedas: " + JSON.stringify(er.ingresos));
  for (const m of er.monedas) {
    assert.equal(m.ingresos, 10000, `${m.moneda}: ${JSON.stringify(m.ingresos)}`);
  }
});

test("la pantalla presenta un total ausente como «—», no como «0,00»", () => {
  // De forma, como las demás pruebas de pantalla: el suite no ejecuta React.
  const src = fs.readFileSync(
    path.join(__dirname, "..", "..", "frontend", "src", "components", "Contabilidad.jsx"),
    "utf8");

  assert.ok(/function cifra\(menores\)/.test(src),
    "desapareció `cifra()`, que es lo que distingue «no hay total» de «el total es cero»");
  const i = src.indexOf("function cifra(menores)");
  assert.ok(/null[\s\S]{0,60}"—"/.test(src.slice(i, i + 300)),
    "`cifra()` dejó de devolver «—» para un total ausente: " + src.slice(i, i + 200));

  // Y que ninguna de las tres cabeceras de cifras vuelva a usar `pesos()` sobre
  // un total que puede ser nulo. Son las tres que el servidor puede dejar sin
  // cifra: balance de prueba, balance general y estado de resultados.
  for (const campo of ["b.total_debe", "b.total_haber", "b.activo", "b.pasivo",
                       "b.patrimonio_total", "r.ingresos", "r.gastos",
                       "r.utilidad_bruta", "r.resultado"]) {
    assert.ok(!src.includes(`pesos(${campo})`),
      `«${campo}» se presenta con pesos(): con varias monedas vale null y se ` +
      `mostraría como 0,00, que se lee como «no hay nada»`);
    assert.ok(src.includes(`cifra(${campo})`),
      `«${campo}» ya no se presenta con cifra()`);
  }

  // El aviso de varias monedas NO puede salir en el recuadro rojo del descuadre:
  // cada moneda cuadra, y pintarlo en rojo diría que el balance no balancea.
  assert.ok(/\{b\.aviso && \(b\.monedas \|\| \[\]\)\.length <= 1 && \(/.test(src),
    "el aviso de varias monedas volvió al recuadro de descuadre, en rojo");
});
