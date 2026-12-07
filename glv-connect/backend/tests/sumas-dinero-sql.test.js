"use strict";
// Las sumas de dinero que hace SQL, y lo que llega al navegador.
//
// EL DEFECTO, MEDIDO
//
// Ochenta columnas de dinero de este sistema son REAL, en unidades mayores con
// decimales. Un viaje de ida y vuelta por una de ellas es seguro: 1234.56 se
// guarda como 1234.5599999999999 y se lee de vuelta como 1234.56. Eso lo
// probé antes de dar el problema por grave, y no lo era por ahí.
//
// Lo que no es seguro es `SUM()` en SQL, porque acumula el error de cada
// término. Medido en esta base, no supuesto:
//
//   cien filas con 0.07  →  7.000000000000001
//
// Y eso es lo que salía por HTTP como el total de una orden de compra, el
// valor del inventario, el total de demoras y el valor por país. Ninguno
// redondeaba.
//
// No es un error de centavos: es un número que se ve roto en la pantalla del
// que tiene que firmar la orden, y un total que no vuelve a dar igual si
// alguien lo compara. En un sistema que va a emitir facturas electrónicas, un
// total que no es reproducible es un problema con la DIAN, no de estética.
//
// POR QUÉ NO SE ARREGLÓ MIGRANDO LAS OCHENTA COLUMNAS
//
// Se arreglará —está en la cola— pero migrar ochenta columnas a enteros toca
// cada lectura y cada escritura de cada módulo, y mientras eso pasa el error
// ya está saliendo. Se corta en el borde, que es donde se ve, con una línea
// por consulta en lugar de una migración por tabla.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-sumas";

const db = require("../db/database");
const M = require("../services/money");

// ─── El defecto que motiva todo esto sigue siendo real ──────────────────────

test("SQL suma mal sobre columnas REAL, y por eso hace falta redondear", () => {
  // Si esta prueba se pusiera verde al contrario —si SQLite empezara a sumar
  // exacto— el redondeo del borde sobraría. Mientras falle, hace falta.
  db.exec("CREATE TEMP TABLE IF NOT EXISTS t_suma (v REAL)");
  db.prepare("DELETE FROM t_suma").run();
  const ins = db.prepare("INSERT INTO t_suma (v) VALUES (?)");
  for (let i = 0; i < 100; i++) ins.run(0.07);

  const crudo = db.prepare("SELECT SUM(v) s FROM t_suma").get().s;
  assert.notEqual(crudo, 7,
    "si SQL ya sumara exacto, este redondeo sería innecesario");
  assert.equal(crudo, 7.000000000000001);
});

test("el redondeo de agregados devuelve el valor exacto", () => {
  assert.equal(M.roundAggregate(7.000000000000001, "USD"), 7);
  assert.equal(M.roundAggregate(2998.5, "USD"), 2998.5);
  assert.equal(M.roundAggregate(0, "USD"), 0);
});

test("nulo cuenta como cero, no como error", () => {
  // Un `COALESCE` olvidado o una tabla vacía devuelven NULL, y un tablero no
  // debería caerse por no tener movimientos todavía.
  assert.equal(M.roundAggregate(null, "USD"), 0);
  assert.equal(M.roundAggregate(undefined, "USD"), 0);
});

// ─── El exponente es el de la moneda, no "dos decimales" ────────────────────

test("cada moneda redondea con sus propios decimales", () => {
  // Redondear "a dos" en todas partes inventa centavos donde no existen y
  // los borra donde sí. El dinar kuwaití tiene tres decimales y el yen no
  // tiene ninguno, y GLV vende a países del Golfo.
  assert.equal(M.roundAggregate(1.2345, "KWD"), 1.235, "KWD tiene 3 decimales");
  assert.equal(M.roundAggregate(1.2344, "KWD"), 1.234);
  assert.equal(M.roundAggregate(1234.6, "JPY"), 1235, "JPY no tiene decimales");
  assert.equal(M.roundAggregate(1234.4, "JPY"), 1234);
  assert.equal(M.roundAggregate(1.005, "USD"), 1.01, "USD tiene 2 y redondea hacia arriba");
});

test("una moneda que money.js no conoce se rechaza, no se asume", () => {
  // Asumir dos decimales para una moneda desconocida es inventar la regla de
  // redondeo de un país. Prefiere fallar y que alguien la registre.
  assert.throws(() => M.roundAggregate(100, "XYZ"), /MONEDA_DESCONOCIDA|XYZ/);
});

// ─── Falla en voz alta ──────────────────────────────────────────────────────

test("un agregado corrupto lanza en lugar de mostrar cero", () => {
  // Si la suma no es un número finito, algo guardado está corrupto. Devolver
  // 0 lo esconde, y este sistema ya tiene demasiados sitios donde el dato
  // malo pasa por bueno: el total que calculaba el navegador, la TRM mil
  // veces menor, los once módulos que nunca escribieron auditoría. Un tablero
  // que se cae se arregla; un tablero que miente, no se nota.
  for (const malo of [Infinity, -Infinity, NaN]) {
    assert.throws(() => M.roundAggregate(malo, "USD"),
      // El código va en `e.code`, no en el texto. Comprobarlo por el mensaje
      // dejaría pasar cualquier error, incluido un fallo de programación en
      // la propia función, y la prueba quedaría verde por el motivo
      // equivocado.
      (e) => e.code === "AGREGADO_NO_FINITO",
      `roundAggregate(${malo}) debió lanzar AGREGADO_NO_FINITO`);
  }
});

test("el texto del error dice qué hacer, no solo que falló", () => {
  try {
    M.roundAggregate(NaN, "USD");
    assert.fail("debió lanzar");
  } catch (e) {
    assert.match(e.message, /corrupto/,
      "quien lea el registro tiene que saber que el problema está en el dato guardado");
  }
});

// ─── Los sitios donde se aplicó, verificados en el código ───────────────────

test("las cuatro consultas que sumaban dinero sin redondear ya redondean", () => {
  // Es verificación estática a propósito: montar las cuatro rutas con datos
  // sembrados para cada tablero cuesta más de lo que vale, y lo que importa
  // es que ninguna de las cuatro se quedó sin el redondeo. Si alguien agrega
  // una quinta consulta, esta prueba no la ve —eso lo cubre la revisión— pero
  // si alguien QUITA uno de estos redondeos, se pone roja.
  const fs = require("node:fs");
  const path = require("node:path");
  const esperado = {
    "procurement.js":    "o.currency",       // total de la orden, con su moneda
    "finance.js":        "r.currency",       // por país, agrupado por moneda
    "reports.js":        "monedaInventario", // inventario, moneda detectada
    "vessel-charter.js": '"USD"',            // demoras, dólares por construcción
  };
  const faltan = [];
  for (const [archivo, pista] of Object.entries(esperado)) {
    const texto = fs.readFileSync(path.join(__dirname, "..", "routes", archivo), "utf8");
    if (!texto.includes("roundAggregate")) faltan.push(`${archivo}: sin redondeo`);
    else if (!texto.includes(pista)) faltan.push(`${archivo}: redondea sin ${pista}`);
  }
  assert.deepEqual(faltan, []);
});

// ─── La mezcla de monedas, que es peor que los decimales ────────────────────

test("el valor del inventario declara su moneda y avisa si hay mezcla", () => {
  // `inventory_movements` no guarda moneda: la hereda de la orden de compra
  // que originó el movimiento. Si hay órdenes en monedas distintas, esa suma
  // está sumando pesos con dólares y el número no significa nada —y no se
  // nota, porque sale un número.
  //
  // No se inventa una conversión: se mide y se DICE. Qué hacer con eso
  // —convertir con qué TRM, o mostrar separado por moneda— es decisión del
  // propietario y está como pregunta en la cola.
  const texto = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "routes", "reports.js"), "utf8");

  assert.match(texto, /inventory_currency/,
    "la respuesta debe decir en qué moneda está el número");
  assert.match(texto, /inventory_mixed_currencies/,
    "y debe avisar cuando suma monedas distintas");
  assert.match(texto, /inventory_currencies_found/,
    "y decir cuáles encontró, para que el aviso sea accionable");
});

test("el agregado por país ya agrupaba por moneda, y eso no se perdió", () => {
  // Esta consulta estaba BIEN hecha desde antes: agrupa por país y moneda, así
  // que nunca sumó dólares con pesos. Lo único que le faltaba era el
  // redondeo. La prueba existe para que una refactorización futura no le
  // quite el GROUP BY buscando simplificar.
  const texto = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "routes", "finance.js"), "utf8");
  assert.match(texto, /GROUP BY destination_country, currency/,
    "sin la moneda en el GROUP BY, el total suma monedas distintas");
});
