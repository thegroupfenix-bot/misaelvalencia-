// ─── GOS-447 · Totales de líneas financieras, por moneda ────────────────────
//
// POR QUÉ ESTO VIVE EN SU PROPIO ARCHIVO Y NO DENTRO DEL COMPONENTE
//
// Escrito dentro del JSX, el único modo de comprobarlo sería montar el
// navegador, entrar, abrir un fletamento y llegar a la pestaña de financieros
// —y el arnés de pruebas simula todas las rutas VACÍAS, así que no habría ni
// una línea que sumar—. Una cuenta que no se puede comprobar es decorativa.
// Acá se puede llamar directo.
//
// POR QUÉ SE SUMA POR MONEDA Y NUNCA EN UN SOLO NÚMERO
//
// Cada línea trae la suya —USD, EUR, GBP—. Sumarlas juntas daría una cifra que
// no es de ninguna moneda, que es el defecto de «dinero sin moneda» que este
// proyecto ya cerró en contabilidad. Convertirlas exigiría una tasa, y la tasa
// de qué día es una decisión que nadie tomó: así que no se convierte, se
// separa.

/**
 * Agrupa líneas financieras por moneda y devuelve ingresos, egresos y neto.
 *
 * Una línea sin moneda NO se mezcla con las demás: cae en su propio grupo
 * «—», visible, en vez de sumarse a una moneda que no se sabe cuál es.
 *
 * @param {Array<{currency?: string, direction?: string, amount?: number|string}>} lineas
 * @returns {Array<{moneda: string, ingresos: number, egresos: number, neto: number}>}
 */
export function totalesPorMoneda(lineas) {
  if (!Array.isArray(lineas)) return [];

  const porMoneda = new Map();
  for (const l of lineas) {
    const moneda = (l?.currency || "").trim() || "—";
    if (!porMoneda.has(moneda)) porMoneda.set(moneda, { ingresos: 0, egresos: 0 });
    const g = porMoneda.get(moneda);

    // `Number("")` es 0 y `Number(undefined)` es NaN: las dos se tratan como
    // cero, pero un texto que no es número —«mil quinientos»— también daría
    // NaN, y sumarlo envenenaría el total entero con un NaN que se propaga.
    // Por eso se descarta lo que no sea finito en vez de sumarlo.
    const monto = Number(l?.amount);
    if (!Number.isFinite(monto)) continue;

    if (l?.direction === "INCOME") g.ingresos += monto;
    else if (l?.direction === "EXPENSE") g.egresos += monto;
    // Una línea sin dirección no se cuenta en ninguno de los dos: no se sabe
    // si entra o sale, y adivinarlo mueve el neto.
  }

  return [...porMoneda.entries()]
    .map(([moneda, g]) => ({ moneda, ...g, neto: g.ingresos - g.egresos }))
    .sort((a, b) => a.moneda.localeCompare(b.moneda));
}
