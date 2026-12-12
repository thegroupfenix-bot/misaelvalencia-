"use strict";
// Lectura de cifras que NO son dinero: kilos, cabezas de ganado, toneladas.
//
// POR QUÉ ESTO EXISTE APARTE DE `services/money.js`
//
// `money.js` puede resolver la ambigüedad de «2.500» porque conoce la moneda y
// por tanto la convención del separador: en pesos son dos mil quinientos, en
// dólares dos con cinco. Acá no hay moneda. Son kilos. No hay nada con lo que
// decidir, así que la salida correcta no es adivinar: es negarse.
//
// POR QUÉ ESTÁ EN `utils/` Y NO SIGUE DENTRO DE `entityCreate.js`
//
// Defecto 47 de la auditoría. La reparación del defecto 30 cubrió las nueve
// altas de `entityCreate`, donde vivía `numeroAmbiguo`. El pesaje no pasa por
// ahí: `services/controlTower.js` y `services/portOperations.js` leían con
// `Number(tareKg)` directo.
//
// Y el resultado no se nota. Una tara de 2,5 kg para una tractomula no es
// creíble, pero la única comprobación era que el bruto superara la tara —que
// con 2,5 se cumple de sobra—, así que el neto salía 33.997,5 kg en lugar de
// 32.000 y el tiquete quedaba firmado. Dos toneladas de más facturadas, con
// papel.
//
// La recomendación de la auditoría era exactamente esto: «mover
// `numeroAmbiguo()` a un sitio compartido y usarlo en los dos servicios de
// pesaje». Una regla copiada en tres sitios se arregla en uno.

// ¿El texto es un número escrito de forma ambigua?
//
// Esto NO es una sutileza de formato: es el error de captura más caro del
// sistema. Quien teclea cifras en Colombia escribe «2.500» para dos mil
// quinientos, y `Number("2.500")` es 2,5. El dato entra sin una sola queja y
// queda guardado tres órdenes de magnitud por debajo.
function numeroAmbiguo(v) {
  if (typeof v !== "string") return false;
  const s = v.trim();
  if (!s) return false;
  // Una coma en una cifra sin moneda: puede ser el decimal europeo o el
  // separador de miles anglosajón, y las dos lecturas son plausibles.
  if (s.includes(",")) return true;
  // Agrupación de miles con punto: «2.500», «2.500.000».
  return /^\d{1,3}(\.\d{3})+$/.test(s);
}

// Lee una cifra sin moneda y devuelve `{ ok, value }` o el error.
//
// Se devuelve el error en lugar de lanzarlo porque quien llama decide: un
// servicio devuelve `{ ok: false }` y una ruta responde 400. Lanzar obligaría a
// envolver cada llamada en un try/catch, y la que se olvide sale como 500.
//
// `minimo` existe porque «mayor que cero» no alcanza para un peso: 2,5 kg es
// mayor que cero y no es la tara de una tractomula. Pero el mínimo lo pone
// quien conoce el dato —una báscula de camiones no pesa lo mismo que una de
// sacos—, no este lector.
// GOS-245 · `permitirNegativo` existe por un dato concreto: el MARGEN de un
// fletamento puede ser negativo, porque un viaje puede dar pérdida, y esconder
// la pérdida sería peor que el defecto que este lector cierra. Por omisión
// sigue en falso: un peso, una tarifa de demora o una cantidad de carga
// negativa no tienen lectura legítima.
function leerCifra(valor, campo, { requerido = false, minimo = null,
                                   permitirCero = false,
                                   permitirNegativo = false } = {}) {
  // GOS-245 · Un campo con SOLO ESPACIOS cuenta como no informado.
  //
  // Lo encontró una prueba mía: `" "` entraba y se guardaba como CERO, porque
  // `Number(" ")` es 0 y la comprobación de vacío era `=== ""`. En una tarifa
  // de demora eso es «no hay demora que cobrar» sobre un reclamo de cientos de
  // miles de dólares; en un peso es una tara de cero kilos.
  //
  // Y peor con `requerido`: un espacio pasaba como cifra válida, así que el
  // campo obligatorio quedaba informado en cero en vez de rechazado. Es el
  // mismo defecto que este lector existe para cerrar, un nivel más abajo.
  if (valor === undefined || valor === null
      || (typeof valor === "string" && valor.trim() === "")) {
    return requerido
      ? { ok: false, error: "CAMPO_REQUERIDO", field: campo,
          detail: `Falta ${campo}.` }
      : { ok: true, value: null };
  }

  if (numeroAmbiguo(valor)) {
    return { ok: false, error: "NUMERO_AMBIGUO", field: campo, raw: String(valor),
             detail: `"${valor}" se puede leer de dos maneras según de dónde sea ` +
                     `quien lo escribió. Escriba ${campo} sin separador de miles ` +
                     `y con punto decimal: 2500 o 2500.75.` };
  }

  const n = Number(valor);
  if (!Number.isFinite(n)) {
    return { ok: false, error: "NO_ES_NUMERO", field: campo, raw: String(valor),
             detail: `${campo} debe ser un número, llegó "${valor}".` };
  }
  if (n < 0 && !permitirNegativo) {
    return { ok: false, error: "NO_PUEDE_SER_NEGATIVO", field: campo, value: n,
             detail: `${campo} no puede ser negativo (${n}).` };
  }
  if (n === 0 && !permitirCero) {
    return { ok: false, error: "DEBE_SER_POSITIVO", field: campo, value: n,
             detail: `${campo} debe ser mayor que cero.` };
  }
  if (minimo !== null && n < minimo) {
    return { ok: false, error: "POR_DEBAJO_DEL_MINIMO", field: campo, value: n,
             minimo,
             detail: `${campo} de ${n} está por debajo del mínimo creíble ` +
                     `(${minimo}). Suele ser el separador de miles leído como ` +
                     `decimal: revise si quiso escribir ${Math.round(n * 1000)}.` };
  }
  return { ok: true, value: n };
}

module.exports = { numeroAmbiguo, leerCifra };
