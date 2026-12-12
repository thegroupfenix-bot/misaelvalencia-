"use strict";
// GOS-179 · Los plazos de pago que el dueño acordó, en UN solo sitio.
//
// POR QUÉ ESTE ARCHIVO NACE AHORA
//
// Su respuesta C4, textual: «90 días máximo normal, pero hay casos de 120
// días». Esos dos números vivían dentro de `services/einvoicing.js`, que es el
// único que los usaba, y ahí estaban bien.
//
// Dejaron de estar bien al construir la pantalla de condiciones comerciales,
// que fija el plazo de pago por tipo de operación: escribir 90 y 120 ahí habría
// sido la segunda copia, y en este sistema la segunda copia es cómo nacieron
// siete defectos —una regla escrita dos veces, arreglada en una sola—.
//
// Así que se sacan ANTES de duplicarlos, no después de que la copia se desfase.
// La diferencia no es de estilo: la copia que se desfasa no avisa.
//
// QUÉ SON Y QUÉ NO SON
//
// Son DATOS del negocio, no constantes técnicas. Salen de lo que el dueño
// respondió y por eso están acá con su cita, en vez de escondidos dentro de una
// comparación. El día que acuerde otro plazo, se cambia acá y lo ven los dos
// módulos que preguntan.
//
// Y NO BLOQUEAN. Un plazo de 150 días no es un error de digitación: es un
// acuerdo que el dueño no ha mencionado todavía. El sistema avisa que está
// fuera de lo acordado y deja pasar, porque la alternativa —bloquear— pondría
// al sistema a decidir una condición comercial que no le corresponde.

// «90 días máximo normal»
const PLAZO_NORMAL = 90;

// «pero hay casos de 120 días»
const PLAZO_EXCEPCIONAL = 120;

// Cómo se lee un plazo contra lo acordado. Devuelve el aviso o `null`, nunca un
// rechazo: quien decide un plazo de pago es el dueño, no el sistema.
//
// Tres tramos y no dos, porque «excepcional» y «fuera de lo acordado» no son lo
// mismo: el primero el dueño lo nombró, el segundo no. Juntarlos haría que un
// plazo de 120 —que él dijo que existe— se viera igual que uno de 300.
function evaluarPlazo(dias) {
  const d = Number(dias);
  if (!Number.isFinite(d) || d <= PLAZO_NORMAL) return null;

  if (d <= PLAZO_EXCEPCIONAL) {
    return { nivel: "EXCEPCIONAL", dias: d,
             aviso: `${d} días pasa de los ${PLAZO_NORMAL} del plazo normal. El ` +
                    `dueño mencionó casos de hasta ${PLAZO_EXCEPCIONAL}, así que ` +
                    `es excepcional pero acordado.` };
  }
  return { nivel: "FUERA_DE_LO_ACORDADO", dias: d,
           aviso: `${d} días está por encima de los ${PLAZO_EXCEPCIONAL} que es ` +
                  `el caso más largo que el dueño mencionó. No se bloquea —el ` +
                  `plazo lo acuerda él, no el sistema— pero conviene que quede ` +
                  `dicho que sale de lo conocido.` };
}

module.exports = { PLAZO_NORMAL, PLAZO_EXCEPCIONAL, evaluarPlazo };
