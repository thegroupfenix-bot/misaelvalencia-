"use strict";
// Aritmética de dinero — exactitud, redondeo, reparto y conversión.
//
// El plan maestro prohíbe el punto flotante en cálculos financieros. Estas
// pruebas verifican que la prohibición se cumple de verdad: no que el módulo
// "parezca" exacto en un par de casos, sino que lo sea en los casos donde el
// float falla, y que el reparto nunca pierda ni invente una unidad menor.

const { test } = require("node:test");
const assert = require("node:assert/strict");

const M = require("../services/money");

// Comparar por texto exacto, no por Number: si comparáramos con Number
// estaríamos volviendo a meter el float que queremos demostrar innecesario.
const str = (m, d) => M.toString(m, d);

// ─── El problema que este módulo resuelve ────────────────────────────────────

test("el punto flotante falla donde el entero no", () => {
  // El caso canónico: 4,35 pesos por cien unidades. En float el producto
  // queda por debajo de 435, así que redondear a centavos da 434: un peso
  // perdido por línea, y nadie sabe dónde.
  assert.equal(4.35 * 100, 434.99999999999994);
  assert.equal(Math.floor(4.35 * 100), 434);

  // En enteros es exacto.
  assert.equal(str(M.mul(M.fromDecimal("4.35", "COP"), 100)), "435.00");

  // No todo producto falla: 1234,56 × 1000 sí es exacto en float. Por eso el
  // problema es tan difícil de ver probando a mano.
  assert.equal(1234.56 * 1000, 1234560);
});

test("0,1 + 0,2 en float no da 0,3; en dinero sí", () => {
  assert.notEqual(0.1 + 0.2, 0.3);
  const a = M.fromDecimal("0.10", "USD");
  const b = M.fromDecimal("0.20", "USD");
  assert.equal(str(M.add(a, b)), "0.30");
});

test("sumar mil líneas de 0,01 da exactamente 10,00", () => {
  const lineas = new Array(1000).fill(M.fromDecimal("0.01", "USD"));
  assert.equal(str(M.sum(lineas)), "10.00");

  // El equivalente en float se desvía.
  let f = 0;
  for (let i = 0; i < 1000; i++) f += 0.01;
  assert.notEqual(f, 10);
});

test("sumar cien mil líneas sigue siendo exacto", () => {
  const lineas = new Array(100000).fill(M.fromDecimal("0.07", "USD"));
  assert.equal(str(M.sum(lineas)), "7000.00");
});

// ─── Construcción y lectura ──────────────────────────────────────────────────

test("fromDecimal acepta número, texto y entero", () => {
  assert.equal(M.toMinor(M.fromDecimal(1234.56, "USD")), 123456);
  assert.equal(M.toMinor(M.fromDecimal("1234.56", "USD")), 123456);
  assert.equal(M.toMinor(M.fromDecimal(1234, "USD")), 123400);
  assert.equal(M.toMinor(M.fromDecimal("0", "USD")), 0);
});

test("fromDecimal lee el formato colombiano y el anglosajón", () => {
  assert.equal(str(M.fromDecimal("1.234.567,89", "COP")), "1234567.89");
  assert.equal(str(M.fromDecimal("1,234,567.89", "USD")), "1234567.89");
  assert.equal(str(M.fromDecimal("1234567,89", "COP")), "1234567.89");
  assert.equal(str(M.fromDecimal("1234567.89", "USD")), "1234567.89");
});

test("una sola coma con tres dígitos se lee como miles, no como decimal", () => {
  // "1,500" es mil quinientos en formato anglosajón, no uno con cinco.
  assert.equal(str(M.fromDecimal("1,500", "USD")), "1500.00");
  // Pero "1,50" son dos decimales.
  assert.equal(str(M.fromDecimal("1,50", "USD")), "1.50");
});

test("fromDecimal tolera símbolos, espacios y signos", () => {
  assert.equal(str(M.fromDecimal("US$ 1.234,56", "USD")), "1234.56");
  assert.equal(str(M.fromDecimal("  $ 500 ", "COP")), "500.00");
  assert.equal(str(M.fromDecimal("-1234.56", "USD")), "-1234.56");
  assert.equal(str(M.fromDecimal("+99.99", "USD")), "99.99");
});

test("nulo, vacío e indefinido son cero, no un error", () => {
  // Vienen así de columnas REAL que admiten NULL.
  for (const v of [null, undefined, ""]) {
    assert.equal(M.toMinor(M.fromDecimal(v, "USD")), 0, `falló con ${JSON.stringify(v)}`);
  }
});

test("un texto que no es importe falla con código", () => {
  assert.throws(() => M.fromDecimal("abc", "USD"), (e) => e.code === "FORMATO_INVALIDO");
  assert.throws(() => M.fromDecimal("1.2.3.4,5,6", "USD"), /FORMATO_INVALIDO|./);
});

test("NaN e infinito fallan en lugar de propagarse", () => {
  assert.throws(() => M.fromDecimal(NaN, "USD"), (e) => e.code === "VALOR_NO_FINITO");
  assert.throws(() => M.fromDecimal(Infinity, "USD"), (e) => e.code === "VALOR_NO_FINITO");
  assert.throws(() => M.fromDecimal(-Infinity, "USD"), (e) => e.code === "VALOR_NO_FINITO");
});

test("fromMinor exige un entero", () => {
  assert.equal(str(M.fromMinor(123456, "USD")), "1234.56");
  assert.throws(() => M.fromMinor(123.45, "USD"), (e) => e.code === "MINOR_NO_ENTERO");
});

test("una moneda desconocida falla en lugar de asumir centavos", () => {
  assert.throws(() => M.fromDecimal(1, "XYZ"), (e) => e.code === "MONEDA_DESCONOCIDA");
});

test("el objeto de dinero es inmutable", () => {
  const m = M.fromDecimal("10.00", "USD");
  assert.throws(() => { "use strict"; m.minor = 999; }, TypeError);
  assert.equal(m.minor, 1000);
});

test("coerce pasa un Money sin tocarlo y convierte lo demás", () => {
  const m = M.fromDecimal("5.00", "USD");
  assert.equal(M.coerce(m), m);
  assert.equal(str(M.coerce(5, "USD")), "5.00");
});

// ─── Monedas con exponente distinto de dos ───────────────────────────────────

test("el dinar kuwaití tiene tres decimales", () => {
  const m = M.fromDecimal("1234.567", "KWD");
  assert.equal(M.toMinor(m), 1234567);
  assert.equal(str(m), "1234.567");
});

test("el yen no tiene decimales", () => {
  const m = M.fromDecimal("1234", "JPY");
  assert.equal(M.toMinor(m), 1234);
  assert.equal(str(m), "1234");
});

test("un decimal en yenes se redondea al entero", () => {
  assert.equal(str(M.fromDecimal("1234.6", "JPY")), "1235");
  assert.equal(str(M.fromDecimal("1234.4", "JPY")), "1234");
});

test("el peso colombiano calcula con dos decimales y se muestra sin centavos", () => {
  const m = M.fromDecimal("1234567.89", "COP");
  assert.equal(str(m), "1234567.89");          // cálculo
  assert.equal(M.format(m, { symbol: false }), "1.234.568"); // presentación
});

// ─── Redondeo ────────────────────────────────────────────────────────────────

test("HALF_UP se aleja del cero en el empate", () => {
  assert.equal(M._divRound(5n, 2n, M.ROUND.HALF_UP), 3n);
  assert.equal(M._divRound(-5n, 2n, M.ROUND.HALF_UP), -3n);
  assert.equal(M._divRound(7n, 2n, M.ROUND.HALF_UP), 4n);
  assert.equal(M._divRound(-7n, 2n, M.ROUND.HALF_UP), -4n);
});

test("HALF_EVEN va al par en el empate", () => {
  assert.equal(M._divRound(5n, 2n, M.ROUND.HALF_EVEN), 2n);   // 2,5 -> 2
  assert.equal(M._divRound(7n, 2n, M.ROUND.HALF_EVEN), 4n);   // 3,5 -> 4
  assert.equal(M._divRound(-5n, 2n, M.ROUND.HALF_EVEN), -2n);
  assert.equal(M._divRound(11n, 2n, M.ROUND.HALF_EVEN), 6n);  // 5,5 -> 6
  assert.equal(M._divRound(9n, 2n, M.ROUND.HALF_EVEN), 4n);   // 4,5 -> 4
});

test("FLOOR va hacia menos infinito y CEIL hacia más infinito", () => {
  assert.equal(M._divRound(7n, 2n, M.ROUND.FLOOR), 3n);
  assert.equal(M._divRound(-7n, 2n, M.ROUND.FLOOR), -4n);
  assert.equal(M._divRound(7n, 2n, M.ROUND.CEIL), 4n);
  assert.equal(M._divRound(-7n, 2n, M.ROUND.CEIL), -3n);
});

test("TRUNC va hacia cero en ambos signos", () => {
  assert.equal(M._divRound(7n, 2n, M.ROUND.TRUNC), 3n);
  assert.equal(M._divRound(-7n, 2n, M.ROUND.TRUNC), -3n);
});

test("una división exacta no se altera con ningún modo", () => {
  for (const mode of Object.values(M.ROUND)) {
    assert.equal(M._divRound(10n, 2n, mode), 5n, `falló en ${mode}`);
    assert.equal(M._divRound(-10n, 2n, mode), -5n, `falló en ${mode}`);
  }
});

test("dividir por cero falla", () => {
  assert.throws(() => M._divRound(1n, 0n), (e) => e.code === "DIVISION_POR_CERO");
});

test("el denominador negativo no invierte el redondeo", () => {
  assert.equal(M._divRound(7n, -2n, M.ROUND.HALF_UP), -4n);
  assert.equal(M._divRound(-7n, -2n, M.ROUND.HALF_UP), 4n);
});

test("un decimal con más dígitos que la moneda se redondea una sola vez", () => {
  assert.equal(str(M.fromDecimal("1.005", "USD")), "1.01");
  assert.equal(str(M.fromDecimal("1.004", "USD")), "1.00");
  assert.equal(str(M.fromDecimal("1.0049999", "USD")), "1.00");
  assert.equal(str(M.fromDecimal("-1.005", "USD")), "-1.01");
});

// ─── Suma y resta ────────────────────────────────────────────────────────────

test("sumar y restar son exactos y conservan la moneda", () => {
  const a = M.fromDecimal("1234.56", "USD");
  const b = M.fromDecimal("765.44", "USD");
  assert.equal(str(M.add(a, b)), "2000.00");
  assert.equal(str(M.sub(a, b)), "469.12");
  assert.equal(M.add(a, b).currency, "USD");
});

test("no se pueden sumar monedas distintas sin tasa", () => {
  const usd = M.fromDecimal("100", "USD");
  const cop = M.fromDecimal("400000", "COP");
  assert.throws(() => M.add(usd, cop), (e) => e.code === "MONEDAS_DISTINTAS");
  assert.throws(() => M.sub(usd, cop), (e) => e.code === "MONEDAS_DISTINTAS");
  assert.throws(() => M.compare(usd, cop), (e) => e.code === "MONEDAS_DISTINTAS");
});

test("el mensaje de monedas distintas dice qué hacer", () => {
  try {
    M.add(M.fromDecimal(1, "USD"), M.fromDecimal(1, "COP"));
    assert.fail("debió fallar");
  } catch (e) {
    assert.match(e.detail, /convert/);
  }
});

test("sum con lista vacía es cero, no un error", () => {
  assert.equal(str(M.sum([], "USD")), "0.00");
  assert.equal(M.sum([], "COP").currency, "COP");
});

test("sum toma la moneda del primer elemento", () => {
  const r = M.sum([M.fromDecimal("1", "COP"), M.fromDecimal("2", "COP")]);
  assert.equal(r.currency, "COP");
});

test("sum rechaza una lista con monedas mezcladas", () => {
  assert.throws(
    () => M.sum([M.fromDecimal("1", "USD"), M.fromDecimal("1", "COP")]),
    (e) => e.code === "MONEDAS_DISTINTAS",
  );
});

test("negar, valor absoluto y los predicados de signo", () => {
  const neg = M.fromDecimal("-50.25", "USD");
  assert.equal(str(M.negate(neg)), "50.25");
  assert.equal(str(M.abs(neg)), "50.25");
  assert.equal(str(M.abs(M.fromDecimal("50.25", "USD"))), "50.25");
  assert.ok(M.isNegative(neg));
  assert.ok(!M.isPositive(neg));
  assert.ok(M.isZero(M.zero("USD")));
  assert.ok(!M.isNegative(M.zero("USD")));
  assert.ok(!M.isPositive(M.zero("USD")));
});

test("menos cero se muestra como cero, sin signo", () => {
  assert.equal(str(M.negate(M.zero("USD"))), "0.00");
  assert.equal(M.format(M.negate(M.zero("USD")), { symbol: false }), "0,00");
});

// ─── Multiplicación, división y porcentaje ───────────────────────────────────

test("multiplicar por una cantidad con decimales", () => {
  // 452,38 × 1.234,5678 = 558.493,7814
  const precio = M.fromDecimal("452.38", "USD");
  assert.equal(str(M.mul(precio, "1234.5678")), "558493.78");
});

test("multiplicar por cero y por uno", () => {
  const m = M.fromDecimal("999.99", "USD");
  assert.equal(str(M.mul(m, 0)), "0.00");
  assert.equal(str(M.mul(m, 1)), "999.99");
});

test("multiplicar por un negativo invierte el signo", () => {
  assert.equal(str(M.mul(M.fromDecimal("100", "USD"), -1)), "-100.00");
  assert.equal(str(M.mul(M.fromDecimal("-100", "USD"), -2)), "200.00");
});

test("dividir reparte y redondea una vez", () => {
  assert.equal(str(M.div(M.fromDecimal("100", "USD"), 3)), "33.33");
  assert.equal(str(M.div(M.fromDecimal("100", "USD"), 4)), "25.00");
  assert.equal(str(M.div(M.fromDecimal("10", "USD"), 3)), "3.33");
});

test("dividir por cero falla con código", () => {
  assert.throws(
    () => M.div(M.fromDecimal("100", "USD"), 0),
    (e) => e.code === "DIVISION_POR_CERO",
  );
});

test("el porcentaje toma puntos, no fracción", () => {
  const base = M.fromDecimal("1000000", "COP");
  assert.equal(str(M.percent(base, 19)), "190000.00");   // IVA del 19 %
  assert.equal(str(M.percent(base, 0.5)), "5000.00");    // prima de seguro
  assert.equal(str(M.percent(base, 2.5)), "25000.00");
  assert.equal(str(M.percent(base, 100)), "1000000.00");
  assert.equal(str(M.percent(base, 0)), "0.00");
});

test("el porcentaje de un importe impar redondea bien", () => {
  // 19 % de 1.234,57 = 234,5683 -> 234,57
  assert.equal(str(M.percent(M.fromDecimal("1234.57", "COP"), 19)), "234.57");
});

// ─── Total de línea ──────────────────────────────────────────────────────────

test("lineTotal con precio y cantidad de alta precisión", () => {
  // 452,375 USD/TM × 1.234,5678 TM = 558.487,6085
  const t = M.lineTotal({ unitPrice: "452.375", quantity: "1234.5678", currency: "USD" });
  assert.equal(str(t), "558487.61");

  // El tercer decimal del precio no se pierde: con el precio truncado a dos
  // decimales el total es seis dólares distinto.
  const truncado = M.lineTotal({ unitPrice: "452.38", quantity: "1234.5678", currency: "USD" });
  assert.notEqual(str(truncado), str(t));
});

test("lineTotal no pierde los decimales del precio unitario", () => {
  // Un precio de 0,000001 por unidad × un millón de unidades = 1,00
  const t = M.lineTotal({ unitPrice: "0.000001", quantity: 1000000, currency: "USD" });
  assert.equal(str(t), "1.00");
});

test("lineTotal con cantidad cero da cero", () => {
  assert.equal(str(M.lineTotal({ unitPrice: "999.99", quantity: 0, currency: "USD" })), "0.00");
});

test("lineTotal de mil líneas suma exacto", () => {
  // Mil líneas de 33,333 TM a 30,003 USD/TM.
  const lineas = new Array(1000).fill(null).map(() =>
    M.lineTotal({ unitPrice: "30.003", quantity: "33.333", currency: "USD" }));
  // Cada línea: 30,003 × 33,333 = 1.000,089999 -> 1.000,09
  assert.equal(str(lineas[0]), "1000.09");
  assert.equal(str(M.sum(lineas)), "1000090.00");
});

// ─── Reparto exacto ──────────────────────────────────────────────────────────

test("repartir 100 en tres partes no pierde el centavo", () => {
  const partes = M.split(M.fromDecimal("100", "USD"), 3);
  assert.deepEqual(partes.map((p) => str(p)), ["33.34", "33.33", "33.33"]);
  assert.equal(str(M.sum(partes)), "100.00");
});

test("repartir 0,01 entre tres: uno recibe todo y dos reciben nada", () => {
  const partes = M.split(M.fromDecimal("0.01", "USD"), 3);
  assert.deepEqual(partes.map((p) => str(p)), ["0.01", "0.00", "0.00"]);
  assert.equal(str(M.sum(partes)), "0.01");
});

test("repartir un flete por peso suma exactamente el flete", () => {
  const flete = M.fromDecimal("10000", "USD");
  const pesos = ["12345.678", "23456.789", "34567.890"];
  const partes = M.allocate(flete, pesos);
  assert.equal(str(M.sum(partes)), "10000.00");
  assert.equal(partes.length, 3);
  // El reparto es proporcional: el peso mayor recibe la parte mayor.
  assert.ok(M.gt(partes[2], partes[1]));
  assert.ok(M.gt(partes[1], partes[0]));
});

test("el reparto es exacto con muchas partes y restos difíciles", () => {
  for (const n of [7, 11, 13, 97, 101, 999]) {
    const total = M.fromDecimal("1000", "USD");
    const partes = M.split(total, n);
    assert.equal(partes.length, n);
    assert.equal(str(M.sum(partes)), "1000.00", `falló con ${n} partes`);
  }
});

test("el reparto de un importe negativo también cuadra", () => {
  const partes = M.allocate(M.fromDecimal("-100", "USD"), [1, 1, 1]);
  assert.equal(str(M.sum(partes)), "-100.00");
  assert.ok(partes.every((p) => M.isNegative(p) || M.isZero(p)));
});

test("repartir cero da ceros", () => {
  const partes = M.allocate(M.zero("USD"), [5, 3, 2]);
  assert.deepEqual(partes.map((p) => str(p)), ["0.00", "0.00", "0.00"]);
});

test("con todos los pesos en cero se reparte en partes iguales", () => {
  const partes = M.allocate(M.fromDecimal("90", "USD"), [0, 0, 0]);
  assert.deepEqual(partes.map((p) => str(p)), ["30.00", "30.00", "30.00"]);
});

test("un peso en cero recibe cero, no un error", () => {
  const partes = M.allocate(M.fromDecimal("100", "USD"), [1, 0, 1]);
  assert.equal(str(partes[1]), "0.00");
  assert.equal(str(M.sum(partes)), "100.00");
});

test("un peso negativo falla: no tiene sentido en un reparto", () => {
  assert.throws(
    () => M.allocate(M.fromDecimal("100", "USD"), [1, -1]),
    (e) => e.code === "PESO_NEGATIVO",
  );
});

test("el reparto sin pesos falla", () => {
  assert.throws(() => M.allocate(M.fromDecimal("100", "USD"), []), (e) => e.code === "SIN_PESOS");
  assert.throws(() => M.split(M.fromDecimal("100", "USD"), 0), (e) => e.code === "PARTES_INVALIDAS");
  assert.throws(() => M.split(M.fromDecimal("100", "USD"), 1.5), (e) => e.code === "PARTES_INVALIDAS");
});

test("el reparto es reproducible: mismos datos, mismo resultado", () => {
  const a = M.allocate(M.fromDecimal("1000.01", "USD"), [3, 3, 3]);
  const b = M.allocate(M.fromDecimal("1000.01", "USD"), [3, 3, 3]);
  assert.deepEqual(a.map((x) => str(x)), b.map((x) => str(x)));
});

test("con restos iguales la unidad sobrante va al índice menor", () => {
  const partes = M.allocate(M.fromDecimal("10.00", "USD"), [1, 1, 1]);
  // 1000 / 3 = 333 con resto 1: el centavo sobrante va al primero.
  assert.deepEqual(partes.map((p) => str(p)), ["3.34", "3.33", "3.33"]);
});

// ─── Conversión entre monedas ────────────────────────────────────────────────

test("convertir con tasa explícita", () => {
  const usd = M.fromDecimal("1000", "USD");
  const cop = M.convert(usd, "COP", "4350.75");
  assert.equal(str(cop), "4350750.00");
  assert.equal(cop.currency, "COP");
});

test("convertir a la misma moneda devuelve lo mismo", () => {
  const usd = M.fromDecimal("1000", "USD");
  assert.equal(M.convert(usd, "USD", 1), usd);
});

test("convertir ajusta el exponente entre monedas distintas", () => {
  // USD (2 decimales) a JPY (0 decimales)
  const jpy = M.convert(M.fromDecimal("100.00", "USD"), "JPY", "155.25");
  assert.equal(str(jpy), "15525");

  // USD (2) a KWD (3 decimales)
  const kwd = M.convert(M.fromDecimal("100.00", "USD"), "KWD", "0.3065");
  assert.equal(str(kwd), "30.650");
});

test("una tasa no positiva falla", () => {
  const usd = M.fromDecimal("100", "USD");
  assert.throws(() => M.convert(usd, "COP", 0), (e) => e.code === "TASA_INVALIDA");
  assert.throws(() => M.convert(usd, "COP", -1), (e) => e.code === "TASA_INVALIDA");
});

test("con una tasa exacta la ida y vuelta devuelve el importe original", () => {
  const usd = M.fromDecimal("1000.33", "USD");
  const cop = M.convert(usd, "COP", 4000);
  assert.equal(str(cop), "4001320.00");
  assert.equal(str(M.convert(cop, "USD", "0.00025")), "1000.33");
});

test("con una tasa inversa redondeada la vuelta NO devuelve el original", () => {
  // Esto no es un defecto: la tasa inversa 1/4350,75 no cabe en seis
  // decimales, así que la vuelta arrastra el error de la tasa, no del dinero.
  // La prueba lo fija por escrito para que nadie use la ida y vuelta como
  // verificación de una conciliación: se concilia contra la TRM del día.
  const usd = M.fromDecimal("1000.33", "USD");
  const cop = M.convert(usd, "COP", "4350.75");
  const back = M.convert(cop, "USD", "0.000230");

  assert.notEqual(M.toMinor(back), M.toMinor(usd));
  // El error viene de la tasa: 0,000230 frente a 0,00022984... son 7 por diez
  // mil, que sobre mil dólares es menos de un dólar.
  assert.ok(Math.abs(M.toMinor(back) - M.toMinor(usd)) < 100);
});

// ─── Comparación ─────────────────────────────────────────────────────────────

test("los comparadores funcionan en ambos signos", () => {
  const a = M.fromDecimal("100", "USD");
  const b = M.fromDecimal("200", "USD");
  const neg = M.fromDecimal("-100", "USD");

  assert.equal(M.compare(a, b), -1);
  assert.equal(M.compare(b, a), 1);
  assert.equal(M.compare(a, a), 0);
  assert.ok(M.lt(a, b) && M.lte(a, b) && M.lte(a, a));
  assert.ok(M.gt(b, a) && M.gte(b, a) && M.gte(a, a));
  assert.ok(M.eq(a, M.fromDecimal("100.00", "USD")));
  assert.ok(M.lt(neg, a));
});

test("min y max aceptan lista o argumentos sueltos", () => {
  const a = M.fromDecimal("100", "USD");
  const b = M.fromDecimal("200", "USD");
  const c = M.fromDecimal("-50", "USD");
  assert.equal(str(M.min(a, b, c)), "-50.00");
  assert.equal(str(M.max(a, b, c)), "200.00");
  assert.equal(str(M.min([a, b, c])), "-50.00");
  assert.equal(str(M.max([a, b, c])), "200.00");
});

// ─── Impuestos ───────────────────────────────────────────────────────────────

test("withTax da base, impuesto y total que cuadran", () => {
  const { base, tax, total } = M.withTax(M.fromDecimal("1000000", "COP"), 19);
  assert.equal(str(base), "1000000.00");
  assert.equal(str(tax), "190000.00");
  assert.equal(str(total), "1190000.00");
  assert.equal(str(M.add(base, tax)), str(total));
});

test("withoutTax saca la base de un total con IVA incluido", () => {
  const { base, tax, total } = M.withoutTax(M.fromDecimal("1190000", "COP"), 19);
  assert.equal(str(base), "1000000.00");
  assert.equal(str(tax), "190000.00");
  assert.equal(str(total), "1190000.00");
});

test("base más impuesto es siempre exactamente el total que entró", () => {
  // El impuesto sale por diferencia, así que no puede haber descuadre de un
  // centavo ni con los totales más incómodos.
  for (const t of ["1190000", "1.00", "0.01", "999999.99", "7777777.77", "3.33"]) {
    const r = M.withoutTax(M.fromDecimal(t, "COP"), 19);
    assert.equal(str(M.add(r.base, r.tax)), str(r.total), `descuadró con ${t}`);
  }
});

test("withTax y withoutTax se invierten dentro de un centavo", () => {
  for (const b of ["1000000", "1234.56", "0.07", "88888.88"]) {
    const base = M.fromDecimal(b, "COP");
    const conIva = M.withTax(base, 19).total;
    const vuelta = M.withoutTax(conIva, 19).base;
    assert.ok(Math.abs(M.toMinor(vuelta) - M.toMinor(base)) <= 1, `falló con ${b}`);
  }
});

test("un impuesto del cero por ciento no cambia nada", () => {
  const r = M.withTax(M.fromDecimal("1000", "USD"), 0);
  assert.equal(str(r.total), "1000.00");
  assert.equal(str(r.tax), "0.00");
  const s = M.withoutTax(M.fromDecimal("1000", "USD"), 0);
  assert.equal(str(s.base), "1000.00");
});

// ─── Margen ──────────────────────────────────────────────────────────────────

test("el margen se calcula sobre el ingreso, con dos decimales", () => {
  assert.equal(M.marginPct(M.fromDecimal("1000", "USD"), M.fromDecimal("800", "USD")), 20);
  assert.equal(M.marginPct(M.fromDecimal("1000", "USD"), M.fromDecimal("1000", "USD")), 0);
  assert.equal(M.marginPct(M.fromDecimal("1000", "USD"), M.fromDecimal("1200", "USD")), -20);
  assert.equal(M.marginPct(M.fromDecimal("3000", "USD"), M.fromDecimal("2000", "USD")), 33.33);
});

test("sin ingreso el margen es nulo, no infinito ni NaN", () => {
  assert.equal(M.marginPct(M.zero("USD"), M.fromDecimal("100", "USD")), null);
});

test("el margen exige la misma moneda", () => {
  assert.throws(
    () => M.marginPct(M.fromDecimal("1000", "USD"), M.fromDecimal("1000", "COP")),
    (e) => e.code === "MONEDAS_DISTINTAS",
  );
});

// ─── Presentación ────────────────────────────────────────────────────────────

test("format agrupa los miles según el idioma", () => {
  const m = M.fromDecimal("1234567.89", "USD");
  assert.equal(M.format(m, { symbol: false, locale: "es-CO" }), "1.234.567,89");
  assert.equal(M.format(m, { symbol: false, locale: "en-US" }), "1,234,567.89");
});

test("format pone símbolo y código cuando se piden", () => {
  const m = M.fromDecimal("1500", "USD");
  assert.equal(M.format(m), "US$ 1.500,00");
  assert.equal(M.format(m, { code: true }), "US$ 1.500,00 USD");
  assert.equal(M.format(m, { symbol: false, code: true }), "1.500,00 USD");
});

test("format respeta el signo negativo", () => {
  assert.equal(M.format(M.fromDecimal("-1500", "USD")), "-US$ 1.500,00");
});

test("format acepta los decimales que se le pidan", () => {
  const m = M.fromDecimal("1234.56", "USD");
  assert.equal(M.format(m, { symbol: false, decimals: 0 }), "1.235");
  assert.equal(M.format(m, { symbol: false, decimals: 2 }), "1.234,56");
});

// ─── toDecimal: la frontera con las columnas REAL de hoy ─────────────────────

test("toDecimal devuelve el número que va a la columna REAL", () => {
  assert.equal(M.toDecimal(M.fromDecimal("1234.56", "USD")), 1234.56);
  assert.equal(M.toDecimal(M.fromDecimal("0", "USD")), 0);
  assert.equal(M.toDecimal(M.fromDecimal("-99.99", "USD")), -99.99);
});

test("la ida y vuelta por la columna REAL no pierde nada", () => {
  // Es la garantía que permite dejar el almacenamiento como está mientras la
  // migración a unidades menores espera su turno en la cola.
  const casos = ["0.01", "0.99", "1.00", "1234.56", "999999.99", "12345678.90",
                 "-1234.56", "0.00", "87654321.09"];
  for (const c of casos) {
    const original = M.fromDecimal(c, "USD");
    const enBase = M.toDecimal(original);          // lo que se guarda
    const leido = M.fromDecimal(enBase, "USD");    // lo que se lee
    assert.equal(str(leido), str(original), `se perdió precisión con ${c}`);
  }
});

// ─── Límites ─────────────────────────────────────────────────────────────────

test("un importe por encima del entero seguro falla en lugar de mentir", () => {
  // 2^53 centavos son unos 90 billones de dólares: nadie los factura, pero si
  // alguien teclea un cero de más, mejor un error que un número silenciosamente
  // incorrecto.
  assert.throws(
    () => M.fromDecimal("99999999999999999999", "USD"),
    (e) => e.code === "DESBORDE",
  );
});

test("multiplicar hasta desbordar también falla", () => {
  const grande = M.fromMinor(Number.MAX_SAFE_INTEGER - 1, "USD");
  assert.throws(() => M.mul(grande, 1000), (e) => e.code === "DESBORDE");
});

test("se trabaja sin problema con importes grandes pero reales", () => {
  // Un barco completo de fertilizante: 30.000 TM a 450 USD/TM = 13,5 millones.
  const t = M.lineTotal({ unitPrice: "450.00", quantity: 30000, currency: "USD" });
  assert.equal(str(t), "13500000.00");

  // Y lo mismo en pesos, que son tres órdenes de magnitud más.
  const cop = M.convert(t, "COP", "4350.75");
  assert.equal(str(cop), "58735125000.00");
});

// ─── Propiedades, sobre datos aleatorios ─────────────────────────────────────

test("propiedad: a + b - b = a, en mil casos aleatorios", () => {
  for (let i = 0; i < 1000; i++) {
    const a = M.fromMinor(Math.floor((Math.random() - 0.5) * 1e9), "USD");
    const b = M.fromMinor(Math.floor((Math.random() - 0.5) * 1e9), "USD");
    assert.equal(M.toMinor(M.sub(M.add(a, b), b)), M.toMinor(a));
  }
});

test("propiedad: la suma no depende del orden, en mil casos", () => {
  for (let i = 0; i < 1000; i++) {
    const lista = new Array(20).fill(null).map(() =>
      M.fromMinor(Math.floor((Math.random() - 0.5) * 1e7), "USD"));
    const directo = M.toMinor(M.sum(lista));
    const alReves = M.toMinor(M.sum([...lista].reverse()));
    const mezclado = M.toMinor(M.sum([...lista].sort(() => Math.random() - 0.5)));
    assert.equal(directo, alReves);
    assert.equal(directo, mezclado);
  }
});

test("propiedad: todo reparto suma el total, en mil casos", () => {
  for (let i = 0; i < 1000; i++) {
    const total = M.fromMinor(Math.floor(Math.random() * 1e8), "USD");
    const n = 2 + Math.floor(Math.random() * 15);
    const pesos = new Array(n).fill(null).map(() => Math.random() * 1000);
    const partes = M.allocate(total, pesos);
    assert.equal(M.toMinor(M.sum(partes)), M.toMinor(total),
      `el reparto perdió unidades con ${n} partes`);
  }
});

test("propiedad: base + impuesto = total, en mil casos", () => {
  for (let i = 0; i < 1000; i++) {
    const total = M.fromMinor(Math.floor(Math.random() * 1e9), "COP");
    const pct = Math.floor(Math.random() * 40);
    const r = M.withoutTax(total, pct);
    assert.equal(M.toMinor(M.add(r.base, r.tax)), M.toMinor(total));
  }
});

test("propiedad: el texto exacto y toDecimal coinciden, en mil casos", () => {
  for (let i = 0; i < 1000; i++) {
    const m = M.fromMinor(Math.floor((Math.random() - 0.5) * 1e11), "USD");
    assert.equal(M.toDecimal(m), Number(M.toString(m)));
  }
});

test("propiedad: multiplicar por n equivale a sumar n veces", () => {
  for (let i = 0; i < 200; i++) {
    const m = M.fromMinor(Math.floor(Math.random() * 1e6), "USD");
    const n = 1 + Math.floor(Math.random() * 50);
    const porMul = M.toMinor(M.mul(m, n));
    const porSuma = M.toMinor(M.sum(new Array(n).fill(m)));
    assert.equal(porMul, porSuma, `falló con n=${n}`);
  }
});

// ─── Lectura estricta: los defectos que el parser tenía ──────────────────────

test("una letra en el importe falla; antes \"1e5\" se leía como 15,00", () => {
  // El parser borraba los caracteres desconocidos, así que la "e" desaparecía
  // y quedaba "15". Un precio de cien mil se convertía en quince.
  assert.throws(() => M.fromDecimal("1e5", "USD"), (e) => e.code === "FORMATO_INVALIDO");
  assert.throws(() => M.fromDecimal("1E5", "USD"), (e) => e.code === "FORMATO_INVALIDO");
  assert.throws(() => M.fromDecimal("12abc", "USD"), (e) => e.code === "FORMATO_INVALIDO");
  assert.throws(() => M.fromDecimal("mil", "USD"), (e) => e.code === "FORMATO_INVALIDO");
});

test("los separadores desordenados fallan; antes se leían como un número", () => {
  // "1.2.3.4,5,6" daba 1234,56 en silencio.
  for (const malo of ["1.2.3.4,5,6", "1.23.4567", "1,23,456.78", "1.234.5,67", "12.3456,78"]) {
    assert.throws(
      () => M.fromDecimal(malo, "USD"),
      (e) => e.code === "FORMATO_INVALIDO",
      `debió rechazar ${JSON.stringify(malo)}`,
    );
  }
});

test("más de un separador decimal falla", () => {
  assert.throws(() => M.fromDecimal("1.234,56,78", "COP"), (e) => e.code === "FORMATO_INVALIDO");
});

test("solo separadores, sin dígitos, falla", () => {
  for (const malo of [".", ",", "...", "-", "()"]) {
    assert.throws(() => M.fromDecimal(malo, "USD"), (e) => e.code === "FORMATO_INVALIDO");
  }
});

test("la convención de la moneda resuelve el separador suelto ambiguo", () => {
  // Un separador con tres dígitos detrás es ambiguo. Se resuelve por moneda,
  // no por conjetura: en pesos el punto agrupa miles, en dólares es decimal.
  assert.equal(str(M.fromDecimal("1.500", "COP")), "1500.00");
  assert.equal(str(M.fromDecimal("1.500", "USD")), "1.50");
  assert.equal(str(M.fromDecimal("1,500", "USD")), "1500.00");
  assert.equal(str(M.fromDecimal("1,500", "COP")), "1.50");
});

test("un separador que no agrupa de a tres es decimal, no miles", () => {
  // "1,50" no puede ser miles porque "50" no es un grupo de tres.
  assert.equal(str(M.fromDecimal("1,50", "USD")), "1.50");
  assert.equal(str(M.fromDecimal("1.50", "COP")), "1.50");
  assert.equal(str(M.fromDecimal("12,3456", "USD")), "12.35");
});

test("la notación contable con paréntesis es negativa", () => {
  assert.equal(str(M.fromDecimal("(1.234,56)", "COP")), "-1234.56");
  assert.equal(str(M.fromDecimal("($500)", "COP")), "-500.00");
});

test("el signo detrás del símbolo también cuenta", () => {
  assert.equal(str(M.fromDecimal("US$ -1,234.56", "USD")), "-1234.56");
  assert.equal(str(M.fromDecimal("-US$ 1,234.56", "USD")), "-1234.56");
});

test("el código ISO al final se ignora si es una moneda registrada", () => {
  assert.equal(str(M.fromDecimal("1,234.56 USD", "USD")), "1234.56");
  // Pero una sigla cualquiera es un error de captura, no un código.
  assert.throws(() => M.fromDecimal("1234.56 XYZ", "USD"), (e) => e.code === "FORMATO_INVALIDO");
});

test("los importes con símbolo de las monedas MENA se leen", () => {
  assert.equal(str(M.fromDecimal("د.إ 1,234.56", "AED")), "1234.56");
  assert.equal(str(M.fromDecimal("﷼ 1,234.567", "SAR")), "1234.57");
  assert.equal(str(M.fromDecimal("د.ك 1,234.567", "KWD")), "1234.567");
});

test("miles bien agrupados se aceptan en las dos convenciones", () => {
  assert.equal(str(M.fromDecimal("1.234.567.890", "COP")), "1234567890.00");
  assert.equal(str(M.fromDecimal("1,234,567,890", "USD")), "1234567890.00");
  assert.equal(str(M.fromDecimal("12.345", "COP")), "12345.00");
  assert.equal(str(M.fromDecimal("123.456", "COP")), "123456.00");
});

// ─── Tasas y precios unitarios ──────────────────────────────────────────────
//
// La distinción entre un IMPORTE y una TASA, que aprendí rompiéndola.
//
// Sumé los cuatro costos unitarios de la matriz de precios con `sum`, que
// redondea al exponente de la moneda, y un costo de 0,0042 dólares por kilo se
// convirtió en CERO: el precio de venta de esa ruta quedó en cero. Lo detectó
// una prueba del precio unitario que había escrito diez minutos antes para
// otra cosa.

test("sumRates conserva los decimales que una moneda no tiene", () => {
  // Un costo por kilo de menos de un centavo es legítimo en comercio de
  // commodities: se vende por toneladas. Redondearlo a centavos lo borra.
  assert.equal(M.sumRates([0.0042], "USD"), 0.0042);
  assert.equal(M.sumRates([0.0042, 0.0008], "USD"), 0.005);
  assert.notEqual(M.sumRates([0.0042], "USD"), 0,
    "si esto da cero, el precio de venta de la ruta queda en cero");
});

test("sum SÍ redondea al exponente, y por eso no sirve para tasas", () => {
  // No es un defecto de `sum`: es su trabajo. Un importe tiene que caer en el
  // exponente porque no se puede facturar medio centavo. La prueba existe
  // para que la diferencia entre las dos funciones quede escrita.
  assert.equal(M.toDecimal(M.sum([M.fromDecimal(0.0042, "USD")], "USD")), 0);
});

test("sumRates no arrastra el error de coma flotante", () => {
  // Cuatro veces 0,07 con `+` da 0.27999999999999997.
  assert.equal(M.sumRates([0.07, 0.07, 0.07, 0.07], "USD"), 0.28);
  assert.equal(M.sumRates([0.1, 0.2], "USD"), 0.3);
});

test("sumRates trata el nulo y el ausente como cero", () => {
  // Los tres costos accesorios de la matriz tienen 0 por omisión y pueden
  // llegar nulos. Un nulo no puede envenenar la suma entera.
  assert.equal(M.sumRates([10, null, undefined, 0], "USD"), 10);
  assert.equal(M.sumRates([], "USD"), 0);
});

test("sumRates respeta el exponente de cada moneda sobre la escala extra", () => {
  // La escala es exponente + 6, así que el dinar kuwaití (3 decimales) llega
  // a nueve y el yen (0) a seis. Lo que importa es que ninguno pierda lo que
  // su moneda sí distingue.
  assert.equal(M.sumRates([0.0001, 0.0002], "KWD"), 0.0003);
  assert.equal(M.sumRates([0.5, 0.25], "JPY"), 0.75,
    "el yen no tiene decimales como importe, pero una tasa por unidad sí");
});
