// GOS-477 · Un distintivo de estado que se lee, en los dos modos.
//
// EL DEFECTO, MEDIDO —y corrige lo que yo mismo afirmé en GOS-476—.
//
// Trece sitios en nueve archivos pintan un distintivo de estado así:
//
//     { background: color + "22", color: color }
//
// El mismo color como texto y como fondo al 13% de opacidad. Dije que eso
// «en oscuro queda oscuro sobre oscuro», y al calcularlo resultó peor y
// distinto: **falla en los DOS modos, y en seis de siete colores falla también
// —o solo— en el claro**, que es el modo que se usa hoy.
//
//   color      claro   oscuro
//   #6b7280     3,83     3,35
//   #7c3aed     4,38     2,95
//   #0891b2     2,94     4,31   ← peor en CLARO
//   #059669     3,01     4,25   ← peor en CLARO
//   #374151     7,72     1,70   ← el único que falla solo en oscuro
//   #dc2626     3,68     3,54
//   #d97706     2,59     4,96   ← falla SOLO en claro
//
// El piso es 4,5:1. La causa es estructural: un color sobre un tinte del MISMO
// color nunca va a contrastar, porque el tinte es ese color lavado. No es un
// color mal elegido; es la forma del par.
//
// ─── LA REGLA, Y POR QUÉ ÉSTA ──────────────────────────────────────────────
//
// El fondo es el color SÓLIDO, oscurecido lo justo para que el texto BLANCO
// llegue a 4,5:1. Se oscurece multiplicando los tres canales por igual, así que
// el TONO se conserva: un «en tránsito» verde sigue siendo verde y se distingue
// de un «documentos» violeta, que es para lo que existe el distintivo.
//
// Medido sobre los nueve colores del sistema: peor caso 4,52. Cinco no cambian
// nada; cuatro bajan entre 10% y 40% de claridad.
//
// POR QUÉ NO LA OTRA OPCIÓN QUE PROBÉ: también calculé «tinte claro fijo con el
// texto oscurecido», que conserva el aspecto de hoy y da 4,51 de peor caso. La
// descarté porque deja un parche CLARO sobre una interfaz oscura, que es
// exactamente lo que hace que la aplicación se vea a medio terminar —y es el
// defecto que GOS-461 vino a cerrar—. Un color saturado con texto blanco se ve
// bien sobre claro y sobre oscuro: por eso los sistemas de diseño hacen así los
// distintivos de estado.
//
// POR QUÉ NO TOKENS DEL TEMA: los `--ok-bg`/`--ok-on-tint` existen para los
// estados SEMÁNTICOS —bien, aviso, peligro—. Estos trece sitios usan colores
// arbitrarios por estado de negocio, uno por módulo, y no hay un conjunto
// semántico que los cubra. Inventarlo sería decidir qué significa cada estado,
// que no me toca.

const LIMITE = 4.5;
const BLANCO = [255, 255, 255];

function aRgb(hex) {
  const n = String(hex || "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(n)) return null;
  return [0, 2, 4].map(i => parseInt(n.slice(i, i + 2), 16));
}

const aHex = (rgb) =>
  "#" + rgb.map(v => Math.max(0, Math.min(255, Math.round(v)))
    .toString(16).padStart(2, "0")).join("");

function luminancia(rgb) {
  const c = rgb.map(v => v / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/**
 * El contraste entre dos colores, como lo define la norma.
 * Se exporta porque las pruebas lo necesitan y porque tenerlo en un solo sitio
 * evita la tercera copia de la misma fórmula.
 */
export function contraste(a, b) {
  const [x, y] = [luminancia(a), luminancia(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/**
 * El estilo de un distintivo de estado: fondo sólido y texto blanco, con el
 * fondo oscurecido lo justo para alcanzar el piso de contraste.
 *
 * @param {string} color  El color del estado, en `#rrggbb`.
 * @returns {{background: string, color: string}}
 */
export function distintivo(color) {
  const c = aRgb(color);
  // Un color que no se entiende no puede dejar el distintivo sin fondo: cae a
  // los tokens del tema, que siempre contrastan. Devolver nada dejaría una
  // pastilla transparente con texto blanco encima, ilegible sobre claro.
  if (!c) return { background: "var(--chip-bg)", color: "var(--chip-fg)" };

  for (let k = 100; k >= 20; k--) {
    const p = c.map(v => (v * k) / 100);
    if (contraste(p, BLANCO) >= LIMITE) {
      return { background: aHex(p), color: "#ffffff" };
    }
  }
  // Ningún color necesita bajar de 20% —el negro puro da 21:1— pero si alguna
  // vez pasara, el negro es la respuesta correcta y no un fondo a medias.
  return { background: "#101010", color: "#ffffff" };
}

export default distintivo;
