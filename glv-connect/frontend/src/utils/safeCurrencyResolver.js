/**
 * safeCurrencyResolver.js — V9.2 PDF Currency Safety Net
 *
 * Single source of truth for currency resolution in PDF rendering.
 * All Intl.NumberFormat calls must use safeCurrencyResolver() — never
 * a raw variable that could be undefined.
 *
 * Invariant: always returns a non-empty string — never throws, never returns undefined.
 */

const VALID_ISO_CURRENCIES = new Set([
  "USD","EUR","GBP","AED","SAR","CNY","JPY","BRL","COP","MXN","CAD","AUD",
  "CHF","NZD","SGD","HKD","NOK","SEK","DKK","INR","KRW","THB","MYR","IDR",
  "PHP","TRY","ZAR","EGP","NGN","GHS","KES","MAD","DZD","TND","XOF","XAF",
]);

/**
 * Resolve a currency code to a valid ISO 4217 string.
 * Falls back to "USD" if value is missing, empty, or not a string.
 *
 * @param {*} value — any value (may be undefined, null, empty string, etc.)
 * @returns {string} — valid ISO 4217 currency code, always "USD" minimum
 */
export function safeCurrencyResolver(value) {
  if (!value || typeof value !== "string" || value.trim() === "") {
    return "USD";
  }
  const upper = value.trim().toUpperCase();
  // Accept any 3-letter uppercase code — some currencies may be valid but not in our set
  if (/^[A-Z]{3}$/.test(upper)) return upper;
  return "USD";
}

/**
 * Canonical PDF currency resolver.
 * Reads from multiple sources in priority order.
 *
 * @param {object} firstCdRow  — first CommercialEngine row
 * @param {object} [oilsConfig] — oils configuration object (optional)
 * @param {object} [payload]   — raw document payload (optional)
 * @returns {string}            — safe ISO currency code
 */
export function resolvePdfCurrency(firstCdRow = {}, oilsConfig = {}, payload = {}) {
  const raw =
    firstCdRow?.currency ||
    oilsConfig?.currency ||
    payload?.currency ||
    null;
  return safeCurrencyResolver(raw);
}

/**
 * Format a number as currency — PDF-safe, never throws.
 *
 * @param {*}      value     — number to format
 * @param {string} currency  — ISO code (will be resolved via safeCurrencyResolver)
 * @returns {string}          — formatted string or "—"
 */
// GOS-464 · LOS CENTAVOS SE MUESTRAN CUANDO LOS HAY, también en el PDF.
//
// Esta función truncaba a CERO decimales, igual que dos de las tres copias de
// `plata` que había en los paneles. Medido: USD 1.234,56 salía «$1,235» y
// USD 0,49 salía «$0».
//
// En una pantalla eso ya es un defecto. Acá es peor, porque el PDF es el
// documento que se le manda al cliente: una factura o un soporte que dice
// «$1,235» donde el importe es 1.234,56 no cuadra con lo que se cobró, y quien
// lo revise va a buscar el error en la cuenta y no en el formato.
//
// La regla es la misma que en `lib/plata.js`: se muestran los centavos que
// existen y no se inventan los que no. Un importe entero sigue saliendo entero,
// así que ningún PDF en pesos cambia.
//
// EL LOCALE NO SE TOCA. `en-US` está acá a propósito —es el formato de los
// documentos de exportación— y cambiarlo movería la coma y el punto en cada PDF
// ya emitido. El defecto eran los decimales, no el idioma.
export function fmtPdfCurrency(value, currency) {
  try {
    const n = parseFloat(value);
    if (!isFinite(n) || isNaN(n)) return "—";
    const c = safeCurrencyResolver(currency);
    // Se redondea a centavos antes de preguntar: un entero que viaja como
    // 970.0000000000001 tiene resto y no tiene centavos de más.
    const decimales = Math.round(n * 100) % 100 === 0 ? 0 : 2;
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: c,
      minimumFractionDigits: decimales,
      maximumFractionDigits: decimales,
    }).format(n);
  } catch {
    return "—";
  }
}
