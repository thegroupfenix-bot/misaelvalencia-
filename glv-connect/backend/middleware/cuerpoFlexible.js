"use strict";
// ─── GOS-121 · LAS DOS CONVENCIONES DEL CUERPO, ACEPTADAS LAS DOS ───────────
//
// Defecto 19 del informe. En GOS conviven dos convenciones para nombrar los
// campos del cuerpo de una petición:
//
//   camelCase            /operations-spine, /control-tower, /agro, /livestock
//   minúscula_con_guión  /port-ops, /tariffs, /sst, /client-reports
//
// Medido: el MISMO concepto, con el mismo valor, se acepta en un módulo y se
// rechaza en el otro. `{ tariffId, quantityT }` en `/tariffs/settlements`
// devuelve `TARIFF_REQUIRED` —como si no hubiera mandado la tarifa— y
// `{ tareKg, grossKg }` en `/control-tower` funciona.
//
// Quien integra la aplicación tiene que saberse de memoria cuál usa cada
// módulo, y el error que recibe cuando se equivoca NO DICE que el problema es
// el nombre: dice que falta el campo. Eso es media hora buscando en el sitio
// equivocado, cada vez.
//
// POR QUÉ SE ACEPTAN LAS DOS Y NO SE ELIGE UNA
//
// Elegir una y migrar la otra mitad es la decisión «limpia», y es la que daña
// lo que funciona: rompería a todo cliente que ya llama a los ocho módulos de
// la convención que se abandone —incluida la aplicación de GLV, que llama a los
// dos grupos— y el dueño pidió mejorar sin dañar.
//
// Aceptar las dos no tiene ese costo y resuelve el problema de quien integra:
// manda como quiera y funciona en todas partes. La convención «correcta» de
// cada módulo sigue siendo la que su código lee, así que no hay que tocar
// ningún manejador.
//
// SOLO EL PRIMER NIVEL, Y ES A PROPÓSITO
//
// Varios módulos guardan un campo del cuerpo TAL CUAL como JSON —`payload_json`
// en los eventos del despacho, `details_json` en los eventos de entidad— así
// que agregar alias dentro de esos objetos ensuciaría lo guardado con claves
// que nadie mandó. Y las líneas de un documento tienen forma documentada por
// módulo.
//
// El problema que esto cierra está en la FRONTERA del módulo, que es el primer
// nivel. Más abajo no hace falta y sí hace daño.
//
// Y NUNCA SOBREESCRIBE
//
// Si las dos formas llegan, cada una conserva su valor. Un cuerpo con
// `tariff_id: 1` y `tariffId: 2` es un cliente confundido, y decidir yo cuál
// gana sería elegir en silencio: el manejador lee la que su código nombra, que
// es exactamente lo que habría pasado sin este middleware.

// `tariff_id` → `tariffId`
const aCamel = (k) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

// `tariffId` → `tariff_id`. Las secuencias de mayúsculas se tratan como una
// palabra —`quantityT` da `quantity_t`, no `quantity_t_`— porque el sufijo de
// unidad en una letra es como este sistema nombra los pesos y las cantidades.
const aGuion = (k) => k
  .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
  .toLowerCase();

function cuerpoFlexible(req, _res, next) {
  const b = req.body;
  // Solo un objeto plano. Un arreglo en la raíz, un texto o nulo se dejan
  // intactos: no son un cuerpo con campos nombrados.
  if (!b || typeof b !== "object" || Array.isArray(b)) return next();

  for (const k of Object.keys(b)) {
    for (const alias of [aCamel(k), aGuion(k)]) {
      if (alias !== k && !(alias in b)) b[alias] = b[k];
    }
  }
  next();
}

module.exports = { cuerpoFlexible, aCamel, aGuion };
