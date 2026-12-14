"use strict";
// Aritmética de dinero en unidades menores enteras.
//
// El plan maestro de GOS lo exige en una línea:
//
//   "Usar importes de precisión fija o unidades menores.
//    No usar punto flotante para cálculos financieros."
//
// La razón es demostrable en una línea de Node:
//
//   1234.56 * 1000  ->  1234560.0000000312
//
// Ese error no se ve en una factura. Se ve al sumar mil líneas, al conciliar
// una liquidación portuaria contra la factura del operador, o al cerrar el
// margen de una operación. Entonces ya no se sabe de dónde salió.
//
// Aquí el dinero nunca es un decimal. Es un entero de unidades menores más su
// moneda: USD 1.234,56 es { minor: 123456, currency: "USD" }. Las sumas y
// restas son exactas por construcción. Las multiplicaciones pasan por BigInt
// y redondean una sola vez, al final, con un modo explícito.
//
// Lo que este módulo NO hace, a propósito: cambiar cómo se guardan las
// columnas. Hoy las columnas de dinero son REAL y guardan decimales. Cambiar
// su significado a unidades menores rompería los datos ya cargados en
// producción, así que la conversión del almacenamiento es una tarea aparte,
// anotada en docs/COLA_DE_TRABAJO.md. Mientras tanto se convierte en la
// frontera: `fromDecimal` al leer, `toDecimal` al escribir, y en medio todo
// el cálculo es entero.

// ---------------------------------------------------------------------------
// Monedas
// ---------------------------------------------------------------------------
// `exponent` es cuántos decimales tiene la unidad menor para efectos de
// cálculo y almacenamiento. `displayExponent` es cuántos se muestran, que no
// siempre es lo mismo: el peso colombiano se calcula con dos decimales porque
// un precio por kilo los necesita, pero se factura y se muestra sin centavos,
// porque en Colombia no circulan.
//
// ─── GOS-155 · QUIÉN LEE `displayExponent`, PORQUE CASI LA BORRO ────────────
//
// La lee `format()` de este mismo archivo, como valor por omisión de su opción
// `decimals`. De ahí la consumen los dos mensajes de `services/authority.js`
// que nombran un techo de dinero.
//
// Lo escribo porque fui a quitarla creyéndola configuración muerta: busqué
// `displayExponent` con grep y solo la vi en esta tabla y en dos comentarios.
// La lectura real está DESESTRUCTURADA —`decimals = info.displayExponent`— y un
// grep del nombre de la clave no la encuentra en esa forma.
//
// Me frenó la prueba «el peso colombiano calcula con dos decimales y se muestra
// sin centavos», que existía justamente para esto. Sin ella habría borrado una
// conducta viva con un commit que decía estar limpiando algo muerto.
//
// Y para que quede dicho: la PANTALLA no pasa por acá. `fmtMoneda` del frontend
// pone dos decimales siempre —la respuesta 13 del dueño—, así que un importe en
// pesos se ve con centavos en las tablas y sin centavos en esos dos mensajes de
// autoridad. Las dos cosas son a propósito y ahora están escritas.

const CURRENCIES = {
  USD: { exponent: 2, displayExponent: 2, symbol: "US$", name: "Dólar estadounidense" },
  COP: { exponent: 2, displayExponent: 0, symbol: "$",   name: "Peso colombiano" },
  EUR: { exponent: 2, displayExponent: 2, symbol: "€",   name: "Euro" },
  GBP: { exponent: 2, displayExponent: 2, symbol: "£",   name: "Libra esterlina" },
  BRL: { exponent: 2, displayExponent: 2, symbol: "R$",  name: "Real brasileño" },
  CNY: { exponent: 2, displayExponent: 2, symbol: "¥",   name: "Yuan chino" },
  // Destinos MENA, que son el mercado fuerte.
  AED: { exponent: 2, displayExponent: 2, symbol: "د.إ", name: "Dirham de los Emiratos" },
  SAR: { exponent: 2, displayExponent: 2, symbol: "﷼",  name: "Riyal saudí" },
  QAR: { exponent: 2, displayExponent: 2, symbol: "﷼",  name: "Riyal catarí" },
  EGP: { exponent: 2, displayExponent: 2, symbol: "E£",  name: "Libra egipcia" },
  // Las monedas de tres decimales existen y rompen cualquier código que
  // asuma centavos. Están aquí para que no se asuma.
  KWD: { exponent: 3, displayExponent: 3, symbol: "د.ك", name: "Dinar kuwaití" },
  BHD: { exponent: 3, displayExponent: 3, symbol: ".د.ب", name: "Dinar bareiní" },
  OMR: { exponent: 3, displayExponent: 3, symbol: "﷼",  name: "Rial omaní" },
  JOD: { exponent: 3, displayExponent: 3, symbol: "د.ا", name: "Dinar jordano" },
  // Y las de cero decimales también.
  JPY: { exponent: 0, displayExponent: 0, symbol: "¥",   name: "Yen japonés" },
  KRW: { exponent: 0, displayExponent: 0, symbol: "₩",   name: "Won surcoreano" },
};

const DEFAULT_CURRENCY = "USD";

// Escala de trabajo para precios unitarios y tarifas. Un precio FOB por
// tonelada con dos decimales pierde información cuando se multiplica por
// 12.345,678 toneladas, así que los precios se guardan con más decimales que
// los importes. Seis es suficiente y cabe de sobra en un entero seguro.
const RATE_SCALE = 6;

// Modos de redondeo. HALF_UP es el que usa la facturación comercial y el que
// espera la DIAN; HALF_EVEN sirve para reparticiones estadísticas donde el
// sesgo acumulado importa.
const ROUND = {
  HALF_UP: "HALF_UP",     // 0,5 se aleja del cero: 2,5 -> 3 y -2,5 -> -3
  HALF_EVEN: "HALF_EVEN", // 0,5 va al par más cercano: 2,5 -> 2 y 3,5 -> 4
  FLOOR: "FLOOR",         // hacia -infinito
  CEIL: "CEIL",           // hacia +infinito
  TRUNC: "TRUNC",         // hacia cero
};

const MAX_SAFE = Number.MAX_SAFE_INTEGER; // 2^53 - 1

// ---------------------------------------------------------------------------
// Errores
// ---------------------------------------------------------------------------

class MoneyError extends Error {
  constructor(code, detail) {
    super(detail);
    this.name = "MoneyError";
    this.code = code;
    this.detail = detail;
  }
}

function fail(code, detail) {
  throw new MoneyError(code, detail);
}

// ---------------------------------------------------------------------------
// Utilidades internas
// ---------------------------------------------------------------------------

function currencyInfo(code) {
  const c = String(code || DEFAULT_CURRENCY).toUpperCase();
  const info = CURRENCIES[c];
  if (!info) fail("MONEDA_DESCONOCIDA", `La moneda "${c}" no está registrada en money.js`);
  return { code: c, ...info };
}

function pow10(n) {
  return 10n ** BigInt(n);
}

// Divide dos BigInt redondeando según el modo. Devuelve BigInt.
// Trabaja con el signo explícito para que HALF_UP se aleje del cero de verdad
// y no dependa de cómo BigInt trunca la división.
function divRound(numerator, denominator, mode = ROUND.HALF_UP) {
  if (denominator === 0n) fail("DIVISION_POR_CERO", "No se puede dividir por cero");

  let num = numerator;
  let den = denominator;
  if (den < 0n) { num = -num; den = -den; }

  const negative = num < 0n;
  const abs = negative ? -num : num;

  const q = abs / den;
  const r = abs % den;

  if (r === 0n) return negative ? -q : q;

  let up;
  switch (mode) {
    case ROUND.TRUNC:
      up = false;
      break;
    case ROUND.FLOOR:
      up = negative; // hacia -infinito: si es negativo crece en magnitud
      break;
    case ROUND.CEIL:
      up = !negative;
      break;
    case ROUND.HALF_EVEN: {
      const twice = r * 2n;
      if (twice > den) up = true;
      else if (twice < den) up = false;
      else up = q % 2n !== 0n; // empate: subir solo si quedaría impar
      break;
    }
    case ROUND.HALF_UP:
    default: {
      const twice = r * 2n;
      up = twice >= den;
      break;
    }
  }

  const result = up ? q + 1n : q;
  return negative ? -result : result;
}

function assertSafe(big, what = "el importe") {
  if (big > BigInt(MAX_SAFE) || big < -BigInt(MAX_SAFE)) {
    fail("DESBORDE", `${what} excede el entero seguro (2^53). Valor: ${big.toString()}`);
  }
  return Number(big);
}

// Símbolos de moneda admitidos al principio o al final del importe. Se quitan
// como símbolos; cualquier otra letra hace fallar la lectura.
const SYMBOL_RE = new RegExp(
  "^(US\\$|R\\$|E£|\\.د\\.ب|د\\.إ|د\\.ك|د\\.ا|[$€£¥₩﷼])" +
  "|(US\\$|R\\$|E£|\\.د\\.ب|د\\.إ|د\\.ك|د\\.ا|[$€£¥₩﷼])$",
  "g",
);

// Monedas que se teclean con coma decimal. La convención resuelve el único
// caso realmente ambiguo: un separador suelto con tres dígitos detrás.
const COMMA_DECIMAL = new Set(["COP", "EUR", "BRL"]);

function decimalSeparatorFor(currencyCode) {
  return COMMA_DECIMAL.has(String(currencyCode || "").toUpperCase()) ? "," : ".";
}

// ¿Los miles están agrupados de a tres? "1.234.567" sí, "1.23.4567" no.
function isGroupedCorrectly(text, groupSep) {
  const esc = groupSep === "." ? "\\." : ",";
  return new RegExp(`^\\d{1,3}(${esc}\\d{3})*$`).test(text);
}

// Convierte una entrada decimal a BigInt de unidades menores sin pasar por
// punto flotante cuando viene como texto. Un número de JS ya perdió precisión
// antes de llegar aquí, así que se acepta pero se redondea de inmediato.
//
// `owner` es la moneda cuya convención de separadores se aplica. Para factores
// y cantidades, que se escriben en notación de programa, el valor por omisión
// es el correcto.
function decimalToMinorBig(input, exponent, mode, owner = DEFAULT_CURRENCY) {
  const exponentOwner = owner;
  if (input == null || input === "") return 0n;

  if (typeof input === "bigint") return input * pow10(exponent);

  if (typeof input === "number") {
    if (!Number.isFinite(input)) fail("VALOR_NO_FINITO", `Valor no finito: ${input}`);
    // Se pasa por texto con suficientes decimales para no arrastrar el ruido
    // binario del número original.
    return decimalToMinorBig(input.toFixed(Math.min(exponent + 6, 20)), exponent, mode, owner);
  }

  const raw = String(input);
  let s = raw.trim();
  if (!s) return 0n;

  // El orden importa: primero se quitan espacios, luego el signo, luego el
  // símbolo de moneda, y solo entonces se valida. Nada se "limpia" borrando
  // caracteres desconocidos: borrar la "e" de "1e5" lo convertía en 15.
  s = s.replace(/[\s  ]/g, "");

  let negative = false;

  // Notación contable: (1.234,56) es negativo.
  if (/^\(.+\)$/.test(s)) { negative = true; s = s.slice(1, -1); }

  if (/^[-+]/.test(s)) { negative = negative !== (s[0] === "-"); s = s.slice(1); }

  // Símbolo de moneda, al principio o al final.
  s = s.replace(SYMBOL_RE, "");

  // Código ISO al final, pero solo si es una moneda registrada: "1234.56 USD".
  s = s.replace(/[A-Za-z]{3}$/, (m) => (CURRENCIES[m.toUpperCase()] ? "" : m));

  // El signo puede haber quedado detrás del símbolo: "US$ -1.234,56".
  if (/^[-+]/.test(s)) { negative = negative !== (s[0] === "-"); s = s.slice(1); }

  // A partir de aquí solo se admiten dígitos y separadores. Cualquier otra
  // cosa es un error de captura y se rechaza en lugar de interpretarse.
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) {
    fail("FORMATO_INVALIDO", `No se puede leer ${JSON.stringify(raw)} como importe`);
  }

  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;

  // Qué separador es el decimal. No se adivina por "lo que parece": se
  // resuelve con una regla fija, y la convención de la moneda decide el caso
  // ambiguo de un solo separador con tres dígitos detrás, donde "1.500" es
  // mil quinientos en pesos y uno con cinco en dólares.
  let decSep = null;

  if (dots && commas) {
    // Con los dos presentes no hay ambigüedad: el último es el decimal.
    decSep = s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
    const groupSep = decSep === "," ? "." : ",";
    if ((decSep === "," ? commas : dots) !== 1) {
      fail("FORMATO_INVALIDO",
        `${JSON.stringify(raw)} tiene más de un separador decimal`);
    }
    if (!isGroupedCorrectly(s.split(decSep)[0], groupSep)) {
      fail("FORMATO_INVALIDO",
        `${JSON.stringify(raw)} no tiene los miles agrupados de a tres`);
    }
  } else if (dots > 1 || commas > 1) {
    // Repetido: solo puede ser separador de miles.
    const groupSep = dots > 1 ? "." : ",";
    if (!isGroupedCorrectly(s, groupSep)) {
      fail("FORMATO_INVALIDO",
        `${JSON.stringify(raw)} no tiene los miles agrupados de a tres`);
    }
  } else if (dots === 1 || commas === 1) {
    const sep = dots === 1 ? "." : ",";
    const after = s.length - s.indexOf(sep) - 1;
    const conventionalDecimal = decimalSeparatorFor(exponentOwner);

    if (sep === conventionalDecimal) {
      decSep = sep;
    } else if (after === 3 && isGroupedCorrectly(s, sep)) {
      decSep = null; // es el separador de miles de la moneda
    } else {
      // No agrupa de a tres, así que no puede ser miles: es el decimal,
      // tecleado con el separador de la otra convención.
      decSep = sep;
    }
  }

  // Normalizar a "entero.decimales".
  if (decSep) {
    const other = decSep === "," ? "." : ",";
    s = s.split(other).join("").replace(decSep, ".");
  } else {
    s = s.replace(/[.,]/g, "");
  }

  const [intPart = "0", fracPart = ""] = s.split(".");
  const padded = (fracPart + "0".repeat(exponent)).slice(0, exponent);
  const extra = fracPart.slice(exponent);

  let minor = BigInt(intPart || "0") * pow10(exponent) + BigInt(padded || "0");

  // Si venían más decimales de los que la moneda admite, se redondea una vez.
  if (extra.length) {
    const rounded = divRound(BigInt(extra), pow10(extra.length), mode);
    minor += rounded;
  }

  return negative ? -minor : minor;
}

// ---------------------------------------------------------------------------
// Construcción
// ---------------------------------------------------------------------------

function isMoney(x) {
  return !!x && typeof x === "object" && typeof x.minor === "number" &&
         typeof x.currency === "string" && Number.isInteger(x.minor);
}

function make(minorBig, currency) {
  const info = currencyInfo(currency);
  return Object.freeze({
    minor: assertSafe(minorBig, `El importe en ${info.code}`),
    currency: info.code,
    exponent: info.exponent,
  });
}

// De un decimal (lo que hay hoy en las columnas REAL, o lo que teclea un
// usuario) a dinero exacto.
function fromDecimal(value, currency = DEFAULT_CURRENCY, mode = ROUND.HALF_UP) {
  const info = currencyInfo(currency);
  return make(decimalToMinorBig(value, info.exponent, mode, info.code), info.code);
}

// De unidades menores ya enteras.
function fromMinor(minor, currency = DEFAULT_CURRENCY) {
  if (!Number.isFinite(Number(minor))) fail("VALOR_NO_FINITO", `Unidades menores no finitas: ${minor}`);
  const n = Number(minor);
  if (!Number.isInteger(n)) {
    fail("MINOR_NO_ENTERO", `Las unidades menores deben ser enteras, llegó ${minor}`);
  }
  return make(BigInt(n), currency);
}

function zero(currency = DEFAULT_CURRENCY) {
  return make(0n, currency);
}

// Acepta lo que sea y devuelve dinero: útil en los bordes donde no se sabe si
// llega un Money, un número de la base o un texto del formulario.
function coerce(value, currency = DEFAULT_CURRENCY) {
  if (isMoney(value)) return value;
  return fromDecimal(value, currency);
}

// ---------------------------------------------------------------------------
// Salida
// ---------------------------------------------------------------------------

// A decimal, para guardar en las columnas REAL de hoy y para las APIs.
function toDecimal(m) {
  const money = coerce(m);
  const info = currencyInfo(money.currency);
  return Number(toString(money, info.exponent));
}

function toMinor(m) {
  return coerce(m).minor;
}

// A texto con punto decimal, sin separador de miles. Es la representación
// exacta: no pasa por Number, así que no pierde nada.
function toString(m, decimals) {
  const money = coerce(m);
  const info = currencyInfo(money.currency);
  const exp = info.exponent;
  const want = decimals == null ? exp : decimals;

  const negative = money.minor < 0;
  const abs = BigInt(Math.abs(money.minor));
  const divisor = pow10(exp);
  const int = abs / divisor;
  const frac = (abs % divisor).toString().padStart(exp, "0");

  let out = exp === 0 ? int.toString() : `${int}.${frac}`;

  if (want !== exp) {
    const scaled = divRound(abs * pow10(want), divisor, ROUND.HALF_UP);
    const d = pow10(want);
    const i2 = scaled / d;
    const f2 = (scaled % d).toString().padStart(want, "0");
    out = want === 0 ? i2.toString() : `${i2}.${f2}`;
  }

  return negative && /[1-9]/.test(out) ? `-${out}` : out;
}

// Para mostrar: separadores de miles y los decimales que la moneda usa de cara
// al usuario, no los que usa para calcular.
function format(m, opts = {}) {
  const money = coerce(m);
  const info = currencyInfo(money.currency);
  const {
    decimals = info.displayExponent,
    symbol = true,
    code = false,
    locale = "es-CO",
  } = opts;

  const text = toString(money, decimals);
  const negative = text.startsWith("-");
  const [int, frac = ""] = text.replace("-", "").split(".");

  const groupSep = locale.startsWith("es") || locale.startsWith("pt") ? "." : ",";
  const decSep = groupSep === "." ? "," : ".";
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, groupSep);

  let body = frac ? `${grouped}${decSep}${frac}` : grouped;
  if (symbol) body = `${info.symbol} ${body}`;
  if (code) body = `${body} ${info.code}`;
  return negative ? `-${body}` : body;
}

// ---------------------------------------------------------------------------
// Aritmética
// ---------------------------------------------------------------------------

function sameCurrency(a, b) {
  if (a.currency !== b.currency) {
    fail("MONEDAS_DISTINTAS",
      `No se pueden operar ${a.currency} y ${b.currency} sin tasa de cambio. ` +
      `Usá convert() con la tasa y su fecha.`);
  }
}

function add(a, b) {
  const x = coerce(a), y = coerce(b, a && a.currency);
  sameCurrency(x, y);
  return make(BigInt(x.minor) + BigInt(y.minor), x.currency);
}

function sub(a, b) {
  const x = coerce(a), y = coerce(b, a && a.currency);
  sameCurrency(x, y);
  return make(BigInt(x.minor) - BigInt(y.minor), x.currency);
}

function negate(a) {
  const x = coerce(a);
  return make(-BigInt(x.minor), x.currency);
}

function abs(a) {
  const x = coerce(a);
  return make(x.minor < 0 ? -BigInt(x.minor) : BigInt(x.minor), x.currency);
}

// Suma una lista. Exacta sin importar cuántos elementos: es el caso que el
// punto flotante arruina en silencio.
function sum(list, currency = DEFAULT_CURRENCY) {
  if (!Array.isArray(list) || !list.length) return zero(currency);
  const first = coerce(list[0], currency);
  let acc = BigInt(first.minor);
  for (let i = 1; i < list.length; i++) {
    const m = coerce(list[i], first.currency);
    sameCurrency(first, m);
    acc += BigInt(m.minor);
  }
  return make(acc, first.currency);
}

// Multiplica por un escalar: cantidad, factor, número de unidades. El escalar
// puede tener decimales (12.345,678 toneladas) y se maneja como entero
// escalado, no como float.
function mul(a, factor, opts = {}) {
  const { mode = ROUND.HALF_UP, scale = RATE_SCALE } = opts;
  const x = coerce(a);
  const f = decimalToMinorBig(factor, scale, mode);
  return make(divRound(BigInt(x.minor) * f, pow10(scale), mode), x.currency);
}

function div(a, divisor, opts = {}) {
  const { mode = ROUND.HALF_UP, scale = RATE_SCALE } = opts;
  const x = coerce(a);
  const d = decimalToMinorBig(divisor, scale, mode);
  if (d === 0n) fail("DIVISION_POR_CERO", "No se puede dividir un importe por cero");
  return make(divRound(BigInt(x.minor) * pow10(scale), d, mode), x.currency);
}

// Un porcentaje: 19 significa 19 %, no 0,19. Es el IVA, el flete como
// porcentaje, la prima de seguro, la retención.
function percent(a, pct, opts = {}) {
  const { mode = ROUND.HALF_UP, scale = RATE_SCALE } = opts;
  const x = coerce(a);
  const p = decimalToMinorBig(pct, scale, mode);
  return make(divRound(BigInt(x.minor) * p, pow10(scale) * 100n, mode), x.currency);
}

// Precio unitario por cantidad. Es la operación más común del sistema y la
// que más se equivoca: el precio lleva más decimales que el importe, así que
// se escala el precio, se multiplica entero y se redondea una sola vez.
//
//   lineTotal({ unitPrice: 452.375, quantity: 1234.5678, currency: "USD" })
//
function lineTotal({ unitPrice, quantity, currency = DEFAULT_CURRENCY, mode = ROUND.HALF_UP, scale = RATE_SCALE }) {
  const info = currencyInfo(currency);
  const price = decimalToMinorBig(unitPrice, info.exponent + scale, mode, info.code);

  // Defecto 44 · Las dos casillas de la misma línea hablaban idiomas distintos.
  //
  // El precio se leía con la convención de la MONEDA del documento y la cantidad
  // con la convención por omisión del módulo, que es la del dólar. En una
  // factura en pesos, «1.500» en el precio eran mil quinientos y «1.500» en la
  // cantidad era uno con cinco. Quien captura no tenía forma de saberlo.
  //
  // Leer las dos con la misma convención no pierde nada: con la del peso,
  // «1.500» da 1500 (punto con tres dígitos detrás, agrupado: son miles) y
  // «1.5» sigue dando 1,5 (un dígito detrás, no agrupa: es el decimal). Las dos
  // lecturas legítimas se conservan.
  //
  // ESTO NO CIERRA EL DEFECTO POR SÍ SOLO, y la razón la dio el dueño:
  // «trabajamos en pesos pero vendemos en dólares». Un funcionario colombiano
  // que llena una factura en dólares y escribe «1.500» toneladas quiere decir
  // mil quinientas, y la convención del dólar lee 1,5. La moneda del documento
  // no es la convención de quien teclea. Por eso la cifra ambigua se RECHAZA en
  // el borde donde llega el texto —`computeTotals`—, que es donde se puede
  // pedir que la reescriban. Acá solo se deja de usar dos reglas para la misma
  // línea.
  const qty = decimalToMinorBig(quantity, scale, mode, info.code);
  const product = price * qty; // escala: exponent + 2*scale
  return make(divRound(product, pow10(scale * 2), mode), info.code);
}

// ---------------------------------------------------------------------------
// Reparto exacto
// ---------------------------------------------------------------------------
// Distribuir un flete de USD 10.000 entre tres líneas por peso deja centavos
// huérfanos: 3.333,33 × 3 = 9.999,99. Falta un centavo y la conciliación no
// cuadra. Este reparto usa el método del resto mayor: reparte el piso y
// entrega las unidades que sobran de a una, a las líneas con mayor resto.
// La suma del resultado es siempre igual al total. Siempre.

function allocate(total, weights, opts = {}) {
  const { mode = ROUND.FLOOR } = opts;
  const t = coerce(total);

  if (!Array.isArray(weights) || !weights.length) {
    fail("SIN_PESOS", "allocate necesita al menos un peso");
  }

  const w = weights.map((x, i) => {
    const n = decimalToMinorBig(x, RATE_SCALE, ROUND.HALF_UP);
    if (n < 0n) fail("PESO_NEGATIVO", `El peso en la posición ${i} es negativo`);
    return n;
  });

  const totalWeight = w.reduce((s, x) => s + x, 0n);

  // Sin pesos útiles, se reparte en partes iguales: es lo menos sorprendente.
  if (totalWeight === 0n) {
    return allocate(t, weights.map(() => 1), opts);
  }

  const totalMinor = BigInt(t.minor);
  const negative = totalMinor < 0n;
  const absTotal = negative ? -totalMinor : totalMinor;

  const shares = w.map((x) => (absTotal * x) / totalWeight);
  const remainders = w.map((x, i) => ({ i, rem: (absTotal * x) % totalWeight }));

  let distributed = shares.reduce((s, x) => s + x, 0n);
  let left = absTotal - distributed;

  // Las unidades que sobran van a los restos más grandes. Con restos iguales
  // gana el índice menor, para que el reparto sea reproducible.
  remainders.sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.i - b.i));
  let k = 0;
  while (left > 0n) {
    shares[remainders[k % remainders.length].i] += 1n;
    left -= 1n;
    k++;
  }

  return shares.map((s) => make(negative ? -s : s, t.currency));
}

// Reparto en partes iguales, que es allocate con pesos uniformes.
function split(total, parts) {
  const n = Number(parts);
  if (!Number.isInteger(n) || n < 1) fail("PARTES_INVALIDAS", `Partes inválidas: ${parts}`);
  return allocate(total, new Array(n).fill(1));
}

// ---------------------------------------------------------------------------
// Conversión entre monedas
// ---------------------------------------------------------------------------
// Nunca implícita. La tasa y su fecha son parte del dato: una liquidación en
// COP de una factura en USD se audita contra la TRM del día, no contra la de
// hoy, así que quien convierte tiene que decir con qué tasa lo hizo.

function convert(a, toCurrency, rate, opts = {}) {
  const { mode = ROUND.HALF_UP, scale = RATE_SCALE } = opts;
  const x = coerce(a);
  const to = currencyInfo(toCurrency);
  const from = currencyInfo(x.currency);

  if (from.code === to.code) return x;

  const r = decimalToMinorBig(rate, scale, mode);
  if (r <= 0n) fail("TASA_INVALIDA", `La tasa de cambio debe ser positiva, llegó ${rate}`);

  // Ajuste por diferencia de exponentes: USD (2) a JPY (0) o a KWD (3).
  const diff = to.exponent - from.exponent;
  let num = BigInt(x.minor) * r;
  let den = pow10(scale);
  if (diff > 0) num *= pow10(diff);
  else if (diff < 0) den *= pow10(-diff);

  return make(divRound(num, den, mode), to.code);
}

// ---------------------------------------------------------------------------
// Comparación
// ---------------------------------------------------------------------------

function compare(a, b) {
  const x = coerce(a), y = coerce(b, a && a.currency);
  sameCurrency(x, y);
  return x.minor < y.minor ? -1 : x.minor > y.minor ? 1 : 0;
}

const eq  = (a, b) => compare(a, b) === 0;
const lt  = (a, b) => compare(a, b) < 0;
const lte = (a, b) => compare(a, b) <= 0;
const gt  = (a, b) => compare(a, b) > 0;
const gte = (a, b) => compare(a, b) >= 0;

const isZero     = (a) => coerce(a).minor === 0;
const isPositive = (a) => coerce(a).minor > 0;
const isNegative = (a) => coerce(a).minor < 0;

function min(...list) {
  const flat = list.flat();
  return flat.reduce((acc, x) => (acc == null || lt(x, acc) ? coerce(x) : acc), null);
}

function max(...list) {
  const flat = list.flat();
  return flat.reduce((acc, x) => (acc == null || gt(x, acc) ? coerce(x) : acc), null);
}

// ---------------------------------------------------------------------------
// Ayudas de dominio
// ---------------------------------------------------------------------------

// Base más impuesto, devolviendo las tres cifras que una factura necesita.
function withTax(base, taxPct, opts = {}) {
  const b = coerce(base, opts.currency);
  const tax = percent(b, taxPct, opts);
  return { base: b, tax, total: add(b, tax) };
}

// Al revés: de un total que ya incluye impuesto, sacar la base. Hace falta
// cuando el cliente negocia sobre el precio final.
function withoutTax(total, taxPct, opts = {}) {
  const t = coerce(total, opts.currency);
  const scale = opts.scale ?? RATE_SCALE;
  const mode = opts.mode ?? ROUND.HALF_UP;
  const p = decimalToMinorBig(taxPct, scale, mode);

  // total = base × (100 + pct) / 100, con pct = p / 10^scale. Despejando:
  //   base = total × 100 × 10^scale / (100 × 10^scale + p)
  const base = make(
    divRound(BigInt(t.minor) * 100n * pow10(scale), 100n * pow10(scale) + p, mode),
    t.currency,
  );

  // El impuesto sale por diferencia, no por un segundo redondeo: así
  // base + impuesto es exactamente el total que entró.
  return { base, tax: sub(t, base), total: t };
}

// Margen sobre el precio de venta, en puntos porcentuales con dos decimales.
function marginPct(revenue, cost) {
  const r = coerce(revenue);
  const c = coerce(cost, r.currency);
  sameCurrency(r, c);
  if (r.minor === 0) return null; // sin ingreso no hay margen que calcular
  const profit = BigInt(r.minor) - BigInt(c.minor);
  return Number(divRound(profit * 10000n, BigInt(r.minor), ROUND.HALF_UP)) / 100;
}

// ─── Tasas y precios unitarios: NO son importes ─────────────────────────────
//
// LA DISTINCIÓN QUE ESTO EXISTE PARA MARCAR
//
// Un importe se liquida: tiene que caer en el exponente de su moneda, porque
// no se puede facturar medio centavo. Un precio unitario NO se liquida: se
// multiplica por una cantidad y es el PRODUCTO el que se liquida.
//
// Por eso un costo de 0,0042 dólares por kilo es perfectamente legítimo, y
// 0,0042 × 250.000 kg = 1.050,00 es un importe exacto.
//
// Lo aprendí rompiéndolo. Sumé los cuatro costos unitarios de la matriz de
// precios con `sum`, que redondea al exponente de la moneda, y un costo de
// 0,0042 por kilo se convirtió en CERO. El precio de venta de esa ruta quedó
// en cero y la prueba que lo detectó la había escrito yo mismo diez minutos
// antes para otra cosa.
//
// Así que las tasas se suman a `exponent + scale` —seis decimales extra por
// omisión, los mismos que usa `lineTotal` para el precio unitario— y el
// redondeo al exponente ocurre una sola vez, al calcular el total de la línea.
function sumRates(values, currency = DEFAULT_CURRENCY, scale = RATE_SCALE) {
  const info = currencyInfo(currency);
  const escala = info.exponent + scale;
  let acc = 0n;
  for (const v of values) {
    acc += decimalToMinorBig(v == null ? 0 : v, escala, ROUND.HALF_UP, info.code);
  }
  // Se devuelve decimal, no Money: un Money a esta escala mentiría sobre lo
  // que es, porque `minor` dejaría de ser unidades menores de la moneda.
  return Number(acc) / Number(pow10(escala));
}

// Lee una TASA desde texto o número: tasa de cambio, TRM, factor.
//
// DEFECTOS 45 Y 46 · El mismo error en dos sitios.
//
//   45. `services/einvoicing.js`: la tasa del documento solo se comprobaba con
//       `!exchangeRate`. Un texto entraba tal cual en la columna y la
//       conversión posterior daba NaN o cero según quién la hiciera.
//   46. `services/agribusiness.js`: `Number(trm)`. Una TRM tecleada «3.900»
//       se leía como 3,9 y el costeo entero salía mil veces menor —valor en
//       aduana, arancel, base de IVA, costo por tonelada, precio de venta—,
//       **coherente consigo mismo**, que es lo que lo volvía indetectable.
//       Y asimétrico: con «4.215,73» sí fallaba, porque `Number()` de eso es
//       NaN. El error se detectaba o no según cuántos separadores llevara.
//
// POR QUÉ NO ES `fromDecimal`, QUE ES LO QUE RECOMENDABA LA AUDITORÍA
//
// La auditoría dice «la TRM es un importe y debería leerse con
// `money.fromDecimal(trm, "COP")`». La mitad es correcta: la convención del
// peso resuelve el único caso ambiguo —«3.900» son tres mil novecientos en
// pesos y tres con nueve en dólares— y eso es exactamente lo que hace falta.
//
// La otra mitad no: `fromDecimal` REDONDEA AL EXPONENTE DE LA MONEDA, porque
// un importe se liquida y no se puede facturar medio centavo. Una tasa no se
// liquida: se multiplica. Leerla como importe en COP la recorta a dos
// decimales, y leerla como importe en una moneda de exponente 0 —yen, won— la
// recorta a enteros. Es el mismo error que me costó un precio de venta en cero
// al sumar costos unitarios con `sum`, treinta líneas más arriba.
//
// Así que se usa la CONVENCIÓN de la moneda para desambiguar, y la escala de
// tasas para no perder precisión. Son dos cosas distintas que `fromDecimal`
// junta porque para un importe coinciden.
// ─── GOS-96 · Leer una CIFRA que no es dinero ni tasa ───────────────────────
//
// POR QUÉ EXISTE, Y ES UN DEFECTO MÍO DE HACE QUINCE MINUTOS
//
// Escribí los campos de proyecto de la proforma —«textos, cifras, valores»— y
// para la CIFRA tomé prestado `parseRate`, porque ya leía «12.500,75» con la
// convención correcta y no quería duplicar la lectura del texto.
//
// Estaba mal, y lo vi al probar el lector con valores de borde antes de
// empujar. `parseRate` lee una TASA DE CAMBIO y por eso rechaza el cero y los
// negativos: una tasa en cero es una división por cero esperando a ocurrir.
// Una cifra de proyecto no tiene esa regla. «Días de demora: 0» es un dato
// legítimo, y «variación: -3» también. Y el mensaje habría sido absurdo: «una
// tasa de cambio debe ser mayor que cero» en un campo que dice «Toneladas».
//
// Tomar prestada una función por lo que SABE HACER y heredarle de paso sus
// REGLAS es la clase de defecto que este repositorio paga una y otra vez. La
// corrección no es agregar un segundo lector de texto: es separar lo que de
// verdad se comparte —leer «12.500,75» sin convertirlo en 12,5— de lo que es
// propio de una tasa. Así que `parseRate` se expresa ahora SOBRE este lector y
// le añade lo suyo, y no hay dos lecturas del mismo texto que puedan
// separarse.
function parseDecimal(input, { convention = "COP", scale = RATE_SCALE } = {}) {
  if (input === null || input === undefined || input === "") {
    return { ok: false, error: "CIFRA_REQUERIDA" };
  }
  let valor;
  try {
    const minor = decimalToMinorBig(input, scale, ROUND.HALF_UP, convention);
    valor = Number(minor) / Number(pow10(scale));
  } catch {
    return { ok: false, error: "CIFRA_INVALIDA",
             detail: `No se puede leer ${JSON.stringify(String(input))} como cifra.` };
  }
  if (!Number.isFinite(valor)) {
    return { ok: false, error: "CIFRA_INVALIDA", detail: "La cifra no es un número finito." };
  }
  return { ok: true, value: valor };
}

function parseRate(input, { convention = "COP", scale = RATE_SCALE } = {}) {
  // GOS-96 · La lectura del texto es la de `parseDecimal` —`convention` solo
  // aporta la convención de separadores, y la escala es la de tasas y no el
  // exponente de esa moneda—. Lo que esta función agrega es lo que es PROPIO
  // de una tasa, y está abajo. Los nombres de error se conservan: son parte
  // del contrato de quien ya la llama.
  const leida = parseDecimal(input, { convention, scale });
  if (!leida.ok) {
    return leida.error === "CIFRA_REQUERIDA"
      ? { ok: false, error: "TASA_REQUERIDA" }
      : { ok: false, error: "TASA_INVALIDA",
          detail: leida.detail
            ? leida.detail.replace("como cifra", "como tasa")
                          .replace("La cifra no es", "La tasa no es")
            : undefined };
  }
  const valor = leida.value;
  // Cero o negativo no es una tasa de cambio plausible: es una división por
  // cero esperando a ocurrir, o un signo invertido que da importes negativos.
  //
  // El RANGO de plausibilidad —«una TRM de 3,9 pesos por dólar no existe»— no
  // va acá y sí va en quien llama. `services/agribusiness.js` ya tiene el suyo,
  // 100 a 50.000, y bloquea en lugar de avisar porque un costeo mil veces fuera
  // de escala es coherente consigo mismo y nadie lo nota al revisarlo. Ese
  // rango vale para el peso contra el dólar y no para cualquier par: una tasa
  // euro/dólar de 1,08 lo incumpliría. Por eso el rango es de quien conoce el
  // par, y este lector solo garantiza que «3.900» no se convierta en 3,9.
  if (valor <= 0) {
    return { ok: false, error: "TASA_NO_POSITIVA", value: valor,
             detail: `Una tasa de cambio debe ser mayor que cero, llegó ${valor}.` };
  }
  // ─── GOS-288 · LA LECTURA SE MANTIENE, Y SE AVISA DE LA OTRA ──────────────
  //
  // «3.900» en una moneda cuyo separador de miles es el punto se lee 3900, y eso
  // NO se toca: es la decisión de GOS-96, defendida por cuatro pruebas. Mi
  // primera versión de este cambio la revertía, y las cuatro se pusieron rojas
  // —que es exactamente para lo que están—.
  //
  // Lo que sí falta es que la otra lectura no desaparezca sin decir nada. Medido:
  //
  //   parseRate("5.421", { convention: "BRL" })  →  5421
  //
  // 5,421 reales por dólar es la tasa real del real; 5421 es mil veces esa. Con
  // un IMPORTE la convención resuelve la ambigüedad; con una TASA las dos
  // lecturas son plausibles y se diferencian en mil veces. Y dos de los seis
  // llamadores pasan `convention: currency`, así que la moneda del documento
  // decide cómo se lee lo que teclea una persona.
  //
  // El rango de plausibilidad es de quien conoce el par —`agribusiness` tiene el
  // suyo, 100 a 50.000, y bloquea—. Lo que esta función puede hacer sin saber el
  // par es NO callarse: devuelve el valor decidido y, junto a él, el aviso de
  // cuál fue la otra lectura. Quien no lo mire se comporta igual que antes, así
  // que no rompe nada; quien lo muestre deja de perder la pregunta.
  if (typeof input === "string") {
    const t = input.trim();
    const m = /^-?\d{1,3}([.,])\d{3}$/.exec(t);
    if (m && m[1] !== decimalSeparatorFor(convention)) {
      return { ok: true, value: valor,
        aviso: `Se leyó ${JSON.stringify(t)} como ${valor}, tomando «${m[1]}» ` +
               `como separador de miles. Si quiso decir ${t.replace(m[1], ".")}, ` +
               `escríbalo con punto decimal: se diferencian en mil veces.` };
    }
  }

  return { ok: true, value: valor };
}

// ─── Agregados que vienen de SQL ────────────────────────────────────────────
//
// EL PROBLEMA QUE RESUELVE
//
// Ochenta columnas de dinero de este sistema son REAL, en unidades mayores
// con decimales. Un viaje de ida y vuelta por una de ellas es seguro: 1234.56
// se guarda como 1234.5599999999999 y se lee de vuelta como 1234.56.
//
// Lo que no es seguro es `SUM()` en SQL, porque acumula el error de cada
// término. Medido en esta base:
//
//   SELECT SUM(v) de cien filas con 0.07  →  7.000000000000001
//
// Eso es lo que hoy sale por HTTP hacia el navegador como el total de una
// orden de compra, como el valor del inventario y como el total de demoras.
// No es un error de centavos: es un número que se ve roto en pantalla, y un
// total que no vuelve a dar igual si alguien lo compara con `===`.
//
// POR QUÉ NO SE ARREGLA MIGRANDO LAS COLUMNAS
//
// Se arreglará —está en la cola— pero migrar ochenta columnas a enteros toca
// cada lectura y cada escritura de cada módulo. Mientras eso pasa, el error
// ya está saliendo por la API. Esto lo corta en el borde, que es donde se ve,
// con una línea por consulta en lugar de una migración por tabla.
//
// POR QUÉ FALLA EN VOZ ALTA
//
// Si el agregado no es un número finito, significa que algo guardado está
// corrupto. Devolver 0 lo esconde, y este sistema ya tiene demasiados sitios
// donde el dato malo pasa por bueno. Así que lanza, y el `guard` de la ruta
// lo convierte en un error visible. Un tablero que se cae se arregla; un
// tablero que miente, no se nota.
function roundAggregate(value, currency = DEFAULT_CURRENCY) {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) {
    fail("AGREGADO_NO_FINITO",
      `La suma dio ${value}, que no es un número: hay un valor corrupto en la columna`);
  }
  // El viaje por unidades menores enteras aplica el exponente de la moneda:
  // dos decimales para USD, tres para KWD, cero para JPY. Redondear "a dos"
  // en todas partes sería inventar centavos donde no existen.
  return toDecimal(fromDecimal(n, currency));
}

module.exports = {
  CURRENCIES, DEFAULT_CURRENCY, RATE_SCALE, ROUND, MoneyError,
  roundAggregate, sumRates, parseRate, parseDecimal,
  currencyInfo, isMoney,
  fromDecimal, fromMinor, zero, coerce,
  toDecimal, toMinor, toString, format,
  add, sub, negate, abs, sum, mul, div, percent, lineTotal,
  allocate, split, convert,
  compare, eq, lt, lte, gt, gte, isZero, isPositive, isNegative, min, max,
  withTax, withoutTax, marginPct,
  // Expuesto para pruebas del redondeo.
  _divRound: divRound,
};
