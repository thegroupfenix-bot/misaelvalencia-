"use strict";
// GOS-57 · El dinero en pantalla se lee igual que en el servidor.
//
// POR QUÉ ESTA PRUEBA VIVE EN LA SUITE DEL BACKEND
//
// El módulo que mide es `frontend/src/money.js`, y el frontend no tiene corredor
// de pruebas propio. Node importa un módulo ESM desde CommonJS con `import()`
// dinámico, así que se puede probar desde acá sin montar una segunda suite.
//
// Y tiene que probarse: parsea dinero. Es el único lugar del frontend donde un
// error de una coma cambia un precio por cien.
//
// EL DEFECTO QUE CIERRA
//
// El frontend mostraba importes dividiendo por 100 a mano:
//
//   fmtMoneda(p.amount_minor / 100, { currency: p.currency })
//
// Eso asume dos decimales para TODA moneda. El motor del servidor tiene una
// tabla con DOS exponentes por moneda —uno para calcular y otro para mostrar—
// porque el peso colombiano se calcula con centavos y se factura sin ellos.
// Dividir por 100 se come esa distinción.
//
// LA PARTE QUE MÁS IMPORTA: LA CIFRA AMBIGUA
//
// Este sistema ya cerró un defecto por adivinar: «1.500» es mil quinientos en
// la convención colombiana y uno punto cinco en la anglosajona, y el backend
// RECHAZA una cifra ambigua cuando no tiene moneda con la que resolverla.
//
// En pantalla sí hay moneda, así que la ambigüedad se puede resolver. Lo que no
// se puede es resolverla con una heurística: la regla tiene que ser explícita y
// estas pruebas la fijan.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const RUTA = path.join(__dirname, "..", "..", "frontend", "src", "money.js");

let dinero;
let MONEDAS;
before(async () => {
  dinero = await import(`file://${RUTA}`);
  // Se carga la MISMA tabla que sirve el servidor, no una copia escrita acá:
  // si se copiara, esta prueba pasaría aunque las dos se separaran, que es el
  // defecto que el módulo cierra.
  MONEDAS = require("../services/money").CURRENCIES;
  await dinero.cargarMonedas(async () => ({ ok: true, currencies: MONEDAS }));
});

test("la tabla que usa la pantalla es la del servidor, no una copia", () => {
  // Si alguien copia la tabla al frontend, esta prueba no lo nota —no puede—,
  // pero sí nota que el módulo NO traiga su propia tabla escrita.
  const fs = require("node:fs");
  const texto = fs.readFileSync(RUTA, "utf8");
  const codigo = texto.split("\n").filter(l => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  assert.ok(!/exponent:\s*\d/.test(codigo),
    "el módulo del frontend NO puede traer la tabla de monedas escrita: dos " +
    "tablas se separan, y la que se queda atrás es la que redondea mal una factura");
  assert.match(codigo, /\/finance\/currencies/,
    "la tiene que pedir al servidor");
});

test("el peso colombiano se calcula con centavos y se muestra sin ellos", () => {
  // Es la distinción que el `/100` a mano se comía, y la que el comentario del
  // motor del servidor explica: un precio por kilo necesita los centavos, pero
  // en Colombia no circulan.
  assert.equal(dinero.exponente("COP"), 2, "se CALCULA con dos decimales");
  assert.equal(dinero.exponenteVisible("COP"), 0, "y se MUESTRA sin decimales");

  assert.equal(dinero.exponente("USD"), 2);
  assert.equal(dinero.exponenteVisible("USD"), 2);
});

test("la cifra ambigua se resuelve con una regla, no con una corazonada", () => {
  // El caso que el dueño describió: en Colombia «1.500» es mil quinientos.
  assert.equal(dinero.aMenores("1.500", "COP"), 150000,
    "«1.500» son mil quinientos pesos, o sea 150.000 centavos");
  assert.equal(dinero.aMenores("1.500,25", "COP"), 150025,
    "el último separador con uno o dos dígitos detrás es el decimal");
  assert.equal(dinero.aMenores("1,500.25", "USD"), 150025,
    "y la convención anglosajona da el mismo número");
  assert.equal(dinero.aMenores("420,00", "USD"), 42000);
  assert.equal(dinero.aMenores("420", "USD"), 42000);
  assert.equal(dinero.aMenores("1.234.567", "COP"), 123456700,
    "varios separadores de miles seguidos no parten el número");
});

test("lo que no se puede leer devuelve nulo, no cero", () => {
  // Un cero silencioso en un precio es una factura de regalo. Es la misma
  // disciplina de `utils/cifras.js` en el servidor.
  for (const basura of ["", "   ", "abc", "US$", "-", ",", ".", null, undefined]) {
    assert.equal(dinero.aMenores(basura, "USD"), null,
      `«${basura}» no es una cifra y tiene que dar nulo`);
  }
  // Y el cero escrito a propósito SÍ es cero.
  assert.equal(dinero.aMenores("0", "USD"), 0);
  assert.equal(dinero.aMenores("0,00", "USD"), 0);
});

test("la MONEDA es lo que desambigua, no el número de dígitos", () => {
  // Esta prueba la escribí mal y encontró algo mejor que lo que yo buscaba.
  //
  // Afirmaba que «10,999» en dólares eran diez con tres decimales, truncados a
  // 10,99. Mi regla lo leía como diez mil novecientos noventa y nueve. Las dos
  // lecturas son defendibles mirando solo el texto.
  //
  // Mirando la moneda no: el dólar tiene DOS decimales, así que tres dígitos
  // detrás del separador no pueden ser decimales y solo pueden ser miles. La
  // regla pasó de usar «uno o dos dígitos» fijo a usar el exponente de la
  // moneda, y con eso deja de ser una corazonada.
  assert.equal(dinero.aMenores("10,999", "USD"), 1099900,
    "tres dígitos no caben en los dos decimales del dólar: es separador de miles");
  assert.equal(dinero.aMenores("10,99", "USD"), 1099,
    "dos sí caben: es el separador decimal");
  assert.equal(dinero.aMenores("10,9", "USD"), 1090,
    "y uno también");
});

test("los decimales que caben no se redondean, se usan tal cual", () => {
  // Y cuando el texto trae MÁS decimales de los que la moneda admite, el
  // separador pasa a ser de miles por la regla de arriba, así que nunca hay un
  // decimal que truncar. Es mejor así: redondear acá y en el servidor con
  // reglas distintas produce diferencias de un centavo que nadie sabe explicar.
  // El servidor es el que redondea.
  assert.equal(dinero.aMenores("0,07", "USD"), 7);
  assert.equal(dinero.aMenores("0,70", "USD"), 70);
});

test("ir y volver no pierde el importe", () => {
  for (const [texto, moneda, esperado] of [
    ["1.500", "COP", 1500],
    ["420,50", "USD", 420.5],
    ["0,01", "USD", 0.01],
    ["999.999,99", "COP", 999999.99],
  ]) {
    const menores = dinero.aMenores(texto, moneda);
    assert.equal(dinero.deMenores(menores, moneda), esperado,
      `«${texto}» ${moneda} tiene que volver como ${esperado}`);
  }
});

test("el importe se muestra con el símbolo y los decimales de su moneda", () => {
  // 150000 centavos de peso son 1.500 pesos, SIN centavos.
  const cop = dinero.formatear(150000, "COP");
  assert.match(cop, /1\.500/, `el peso se muestra sin centavos: ${cop}`);
  assert.ok(!/1\.500,00/.test(cop), `y no con ellos: ${cop}`);
  assert.match(cop, /COP/);

  // 42050 centavos de dólar son 420,50 CON centavos.
  const usd = dinero.formatear(42050, "USD");
  assert.match(usd, /420,50/, `el dólar sí los muestra: ${usd}`);
  assert.match(usd, /US\$/);

  assert.equal(dinero.formatear(null, "USD"), "—");
});

test("una moneda que el servidor no conoce se marca, no se finge", () => {
  // Mostrar un importe con autoridad cuando no se sabe su escala es peor que
  // decir que no se sabe: el que lo lee toma una decisión con él.
  const raro = dinero.formatear(12345, "XYZ");
  assert.match(raro, /\(\?\)/,
    `una moneda desconocida tiene que quedar marcada: ${raro}`);
});

test("el total de línea que muestra la pantalla es el que va a calcular el servidor", () => {
  // 25 toneladas a 420,00 son 10.500,00. El caso exacto del defecto que
  // `validateLines` cerró en el servidor: antes aceptaba el total del navegador
  // sin comprobar que fuera precio por cantidad, y un documento podía guardar
  // un centavo con subtotal y total coherentes con la cifra falsa.
  const precio = dinero.aMenores("420,00", "USD");
  assert.equal(precio, 42000);
  assert.equal(dinero.totalDeLinea({ precioMenores: precio, cantidad: 25, moneda: "USD" }),
    1050000, "25 × 420,00 son 10.500,00");

  // Y lo mismo que calcula el motor del servidor, para que la pantalla no
  // muestre una cifra y el servidor rechace otra.
  const M = require("../services/money");
  const delServidor = M.toMinor(M.lineTotal({
    unitPrice: M.toDecimal(M.fromMinor(precio, "USD")),
    quantity: 25,
    currency: "USD",
  }));
  assert.equal(dinero.totalDeLinea({ precioMenores: precio, cantidad: 25, moneda: "USD" }),
    delServidor,
    "la pantalla y el servidor tienen que dar el MISMO total, o la petición se " +
    "rechaza por una diferencia de redondeo entre dos implementaciones");

  // Una cantidad con coma decimal, que es como se escribe en Colombia.
  assert.equal(dinero.totalDeLinea({ precioMenores: 42000, cantidad: "2,5", moneda: "USD" }),
    105000);
});

test("sin la tabla, el módulo no finge saber la escala", async () => {
  // El caso de red caída. Se sigue trabajando con el supuesto de dos decimales
  // —que es el de casi toda moneda— y el formato lo DICE.
  const aislado = await import(`file://${RUTA}?sinTabla=1`);
  await aislado.cargarMonedas(async () => { throw new Error("sin red"); });
  assert.equal(aislado.exponente("COP"), 2, "el supuesto por omisión son dos decimales");
  assert.match(aislado.formatear(150000, "COP"), /\(\?\)/,
    "y el importe queda marcado mientras la tabla no llegue");
});
