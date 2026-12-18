// GOS-464 · Un solo formateador de dinero, y la regla de los centavos.
//
// EL DEFECTO, MEDIDO: había DIECISÉIS llamadas a `Intl.NumberFormat` con
// `style: "currency"` repartidas en doce archivos, y tres de ellas eran una
// función llamada `plata` copiada en tres paneles distintos. Las tres copias NO
// eran iguales:
//
//   · soportes de compra : maximumFractionDigits 2
//   · retenciones        : maximumFractionDigits 0, y SIN el locale de Brasil
//   · caja y egresos     : maximumFractionDigits 0, con el locale de Brasil
//
// O sea que el MISMO importe se mostraba distinto según la pantalla. Medido:
//
//   USD 1.234,56 → «US$ 1.235»  en dos paneles de tres
//   USD    0,49  → «US$ 0»      en dos paneles de tres
//   BRL 1.234,56 → «BRL 1.235»  en retenciones, en vez de «R$ 1.234,56»
//
// El de 0,49 es el que de verdad duele: un importe real mostrado como CERO, y
// en el panel de retenciones, que son cifras de impuestos. Nadie va a dudar de
// un cero: va a creer que no hay retención.
//
// Y el mismo truncado estaba en `fmtPdfCurrency`, que es peor, porque el PDF es
// el documento que se le manda al cliente.
//
// ─── LA REGLA ──────────────────────────────────────────────────────────────
//
// Los centavos se muestran CUANDO LOS HAY. Nunca se esconden, y no se agregan
// donde no están.
//
// Por qué no dejar que `Intl` decida solo: `Intl` usa el exponente de la moneda,
// así que un peso colombiano saldría «$ 1.234.567,00» —dos ceros que nadie
// escribe acá— en TODA la aplicación. Eso es un cambio visible en cada pantalla
// y no arregla ningún defecto: los pesos de estas operaciones son enteros.
//
// Por qué no dejar cero decimales, que es lo que había: esconde plata que
// existe, y eso sí es un defecto. Un importe en dólares o en reales sin sus
// centavos es otro importe.
//
// La regla de en medio es la única que no miente en ninguno de los dos sentidos.
//
// ─── LO QUE NO HACE ────────────────────────────────────────────────────────
//
// No resuelve la moneda ni la valida: para eso está `safeCurrencyResolver`, que
// ya existe y tiene su propia lista de ISO. Este archivo formatea; aquél decide
// qué moneda es. Juntar las dos cosas en una función es como nace la siguiente
// copia.

// Los locales por moneda. Es una lista CORTA a propósito: solo las monedas en
// las que el grupo opera y en las que el locale cambia lo que se ve. Para todo
// lo demás, español de Colombia, que es el idioma del sistema.
//
// `BRL` está acá porque sin `pt-BR` sale «BRL 1.235» en vez de «R$ 1.235»: el
// símbolo se pierde y queda el código, que es exactamente lo que pasaba en
// retenciones.
const LOCALES = {
  BRL: "pt-BR",
  USD: "es-CO",
  COP: "es-CO",
};

const PREDETERMINADO = "es-CO";

/**
 * Cuántos decimales lleva este importe: los que tenga, o ninguno.
 *
 * GOS-467 · Se exporta aparte porque hay formateadores que NO pueden usar
 * `plata()` entera: el PDF y el motor comercial escriben en `en-US` —es el
 * formato de los documentos de exportación— y cambiarles el idioma movería la
 * coma y el punto en cada papel ya emitido. Lo que sí tienen que compartir es la
 * REGLA, que es donde estaba el defecto.
 *
 * Si cada uno la copiara, volveríamos a tener la regla escrita en cinco sitios,
 * que es de donde venimos: tres copias de `plata` que no eran iguales.
 *
 * Se redondea a centavos antes de preguntar y no se mira `n % 1`: un entero que
 * viaja como 970.0000000000001 tiene resto y no tiene centavos de más. Ese
 * residuo es real —GOS-463 lo encontró en los saldos de caja menor—.
 *
 * @param {number} n
 * @returns {0|2}
 */
export function decimalesDe(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) % 100 === 0 ? 0 : 2;
}

/**
 * Formatea un importe con su moneda.
 *
 * @param {number|string|null|undefined} valor
 * @param {string} [moneda="COP"]
 * @param {{decimales?: number}} [opciones] `decimales` fuerza cuántos mostrar,
 *   para los pocos sitios que necesitan una cantidad fija —una columna que debe
 *   alinearse, por ejemplo—. Sin él rige la regla: los que haya.
 * @returns {string} El importe formateado, o «—» si no hay nada que mostrar.
 */
export function plata(valor, moneda = "COP", opciones = {}) {
  if (valor === null || valor === undefined || valor === "") return "—";

  const n = Number(valor);
  // Un NaN formateado sale como «NaN» o como «$ NaN», que es peor que un guion:
  // parece una cifra rota en vez de un dato que falta.
  if (!Number.isFinite(n)) return "—";

  const mon = String(moneda || "COP").toUpperCase();

  const decimales = opciones.decimales !== undefined
    ? opciones.decimales
    // ¿Tiene centavos? Se mira con el valor redondeado a dos decimales, no con
    // `n % 1`: un 1.234,56 guardado como 1234.5600000000001 tiene resto y no
    // tiene centavos de más.
    : decimalesDe(n);

  // GOS-489 · `sinMoneda`: el número SIN símbolo, para cuando no hay una sola
  // moneda que ponerle.
  //
  // Lo encontré mirando el PDF del informe: el valor del inventario salía como
  // «$ 10.000.000» con «en varias monedas (COP, USD)» debajo. El signo de peso
  // está MINTIENDO — viste de pesos una cifra que suma monedas distintas y la
  // hace parecer defendible, que es justo lo que no es.
  //
  // Es el defecto de GOS-466 en otra forma, y lo introduje yo al pasar ese
  // total por el formateador «solo para darle forma»: la forma incluía el
  // símbolo. Un total mezclado se muestra DESNUDO, con la advertencia al lado.
  if (opciones.sinMoneda) {
    return new Intl.NumberFormat(LOCALES[mon] || PREDETERMINADO, {
      minimumFractionDigits: decimales,
      maximumFractionDigits: decimales,
    }).format(n);
  }

  try {
    return new Intl.NumberFormat(LOCALES[mon] || PREDETERMINADO, {
      style: "currency",
      currency: mon,
      minimumFractionDigits: decimales,
      maximumFractionDigits: decimales,
    }).format(n);
  } catch {
    // Una moneda que `Intl` no conoce no puede dejar la pantalla sin el número:
    // vale más «1234.56 XYZ» que un guion donde hay plata.
    return `${n} ${mon}`;
  }
}

export default plata;
