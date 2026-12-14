"use strict";
// GOS-263 · Los silencios que SÍ tienen que seguir siendo silencios
//
// Hay `try/catch` vacíos que están bien y no hay que quitar: la bitácora no
// puede detener un despacho, y el registro de una negación de acceso no puede
// detener la negación. Si la escritura del rastro falla, la operación sigue.
// Esa política es correcta y se queda.
//
// LO QUE NO ESTÁ BIEN es que, cuando fallen, nadie se entere. Este proyecto ya
// lo pagó: durante mucho tiempo la inserción en `audit_log` fallaba en TODAS
// las llamadas —faltaban columnas y `username` es NOT NULL— y **once módulos
// creían estar dejando rastro y no dejaban ninguno**. El `catch` vacío no
// causó el defecto; lo mantuvo invisible.
//
// Así que el silencio se conserva hacia la operación y se rompe hacia quien
// diagnostica: cada fallo se registra en consola y queda contado acá, donde
// una prueba puede exigir que después de operaciones reales el contador esté
// en CERO. Eso es lo que habría atrapado el defecto de las once módulos.
//
// POR QUÉ LA LISTA TIENE TECHO
//
// Si la bitácora se cae, falla en cada petición. Una lista sin cota es una
// fuga de memoria lenta —el mismo defecto que el mapa del limitador de
// peticiones tenía hasta GOS-261—. Se guardan las primeras del tipo y se
// cuenta el resto: para diagnosticar hace falta UN ejemplo y el número, no
// diez mil copias del mismo mensaje.

const TOPE_EJEMPLOS = 40;

const ejemplos = [];              // { donde, error, cuando }
const conteo = new Map();         // donde → cuántas veces

/**
 * Registra un fallo que NO debe detener la operación en curso.
 *
 * @param {string} donde  Qué escritura falló, p. ej. "bitacora" o
 *                        "tenant_access_denials". Es la clave del contador,
 *                        así que tiene que ser estable, no interpolada.
 * @param {unknown} e     El error atrapado.
 */
function registrarSilencio(donde, e) {
  const error = String(e?.message || e);
  conteo.set(donde, (conteo.get(donde) || 0) + 1);

  if (ejemplos.length < TOPE_EJEMPLOS) {
    ejemplos.push({ donde, error, cuando: new Date().toISOString() });
    // Solo el primero de cada tipo va a consola. El resto se cuenta: si la
    // bitácora se cae, el arranque no puede convertirse en diez mil líneas
    // iguales que tapan todo lo demás.
    console.error(`[silencio] «${donde}» falló y la operación siguió: ${error}`);
  }
}

/** Todo lo que falló en silencio: para pruebas y para `/health/detail`. */
function silencios() {
  return {
    total: [...conteo.values()].reduce((a, b) => a + b, 0),
    porSitio: Object.fromEntries(conteo),
    ejemplos: ejemplos.slice(),
  };
}

/** Solo para pruebas: deja el registro como estaba. */
function limpiarSilencios() {
  ejemplos.length = 0;
  conteo.clear();
}

module.exports = { registrarSilencio, silencios, limpiarSilencios, TOPE_EJEMPLOS };
