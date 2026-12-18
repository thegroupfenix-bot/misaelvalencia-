// GOS-477 · El distintivo de estado se lee, en los dos modos.
//
// CORRIGE LO QUE YO MISMO AFIRMÉ EN GOS-476. Dije que el distintivo de estado
// «en oscuro queda oscuro sobre oscuro», describiéndolo como un defecto del modo
// oscuro. Al calcularlo resultó peor y distinto:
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
// Falla en los DOS modos, y en seis de siete colores falla también —o solo— en
// el CLARO, que es el modo que se usa hoy. Reporté un defecto de modo oscuro y
// era un defecto a secas, más grande.
//
// LA CAUSA ES ESTRUCTURAL, no un color mal elegido: un color sobre un tinte del
// MISMO color nunca contrasta, porque el tinte es ese color lavado.
//
// ESTA PRUEBA FIJA LA REGLA Y SU PISO. No comprueba que una pantalla se vea de
// cierta forma —eso cambia—, sino que la función que decide los colores no
// devuelva nunca un par por debajo de 4,5:1. Es lo único que no puede
// deteriorarse sin que nada avise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distintivo, contraste } from '../glv-connect/frontend/src/lib/distintivo.js';

const aRgb = (h) => {
  const n = h.replace('#', '');
  return [0, 2, 4].map(i => parseInt(n.slice(i, i + 2), 16));
};

// Los colores de estado que de verdad usa el sistema, sacados de los nueve
// archivos que pintan distintivos. No es una lista inventada para que pase.
const COLORES = [
  '#6b7280', '#7c3aed', '#0891b2', '#059669', '#374151',
  '#dc2626', '#d97706', '#1B2A4A', '#4ade80', '#2563eb', '#f59e0b',
];

test('ningún color de estado da un distintivo por debajo de 4,5:1', () => {
  for (const c of COLORES) {
    const d = distintivo(c);
    const r = contraste(aRgb(d.background), aRgb(d.color));
    assert.ok(r >= 4.5,
      `el color ${c} dio ${d.background} con texto ${d.color}: ${r.toFixed(2)}:1, ` +
      `por debajo del piso de 4,5. Un distintivo que no se lee es una etiqueta ` +
      `de estado que nadie puede leer, y el estado es para lo que existe.`);
  }
});

test('y conserva el TONO, que es para lo que existe el distintivo', () => {
  // Si oscurecer cambiara el tono, un «en tránsito» verde podría salir parecido
  // a un «documentos» violeta y el distintivo dejaría de distinguir, que es su
  // único trabajo. Se oscurece multiplicando los tres canales por igual, así
  // que la proporción entre ellos —el tono— no se mueve.
  const verde = aRgb(distintivo('#059669').background);
  const violeta = aRgb(distintivo('#7c3aed').background);

  // En el verde manda el canal verde; en el violeta, el rojo y el azul.
  assert.ok(verde[1] > verde[0] && verde[1] > verde[2],
    `el verde dejó de ser verde: ${distintivo('#059669').background}`);
  assert.ok(violeta[2] > violeta[1] && violeta[0] > violeta[1],
    `el violeta dejó de ser violeta: ${distintivo('#7c3aed').background}`);
});

test('un color que ya contrasta no se toca', () => {
  // Oscurecer de más es un cambio visual sin motivo. El azul marino de la marca
  // ya da 14:1 con blanco, así que tiene que salir igual.
  assert.equal(distintivo('#1B2A4A').background.toLowerCase(), '#1b2a4a',
    'oscureció un color que ya contrastaba de sobra');
  assert.equal(distintivo('#374151').background.toLowerCase(), '#374151');
});

test('un color que no se entiende cae a los tokens del tema', () => {
  // Devolver nada dejaría una pastilla transparente con texto blanco encima:
  // invisible sobre fondo claro. Los tokens siempre contrastan.
  for (const malo of [null, undefined, '', 'rojo', '#xyz', '#12345']) {
    const d = distintivo(malo);
    assert.match(d.background, /^var\(--/,
      `«${String(malo)}» devolvió «${d.background}» en vez de un token del tema`);
    assert.match(d.color, /^var\(--/);
  }
});

test('la fórmula del contraste es la de la norma', () => {
  // Si esto estuviera mal, todo lo de arriba daría verde sobre pares ilegibles.
  // Los dos extremos son conocidos: blanco sobre negro es 21:1, y un color
  // consigo mismo es 1:1.
  assert.equal(Math.round(contraste([255, 255, 255], [0, 0, 0])), 21);
  assert.equal(Math.round(contraste([120, 120, 120], [120, 120, 120])), 1);
});

test('y el defecto que esto cierra era real: el par viejo no pasaba', () => {
  // Deja medido POR QUÉ se cambió, no solo que lo nuevo pase. Si algún día el
  // par viejo pasara el piso, este arreglo sobraría y habría que revisarlo.
  const alfa = 0x22 / 255;
  const sobre = (c, fondo) => c.map((v, i) => v * alfa + fondo[i] * (1 - alfa));
  const CLARO = aRgb('#f6f7f9'), OSCURO = aRgb('#0f141b');

  let fallanEnClaro = 0, fallanEnOscuro = 0;
  for (const h of ['#6b7280', '#7c3aed', '#0891b2', '#059669', '#374151',
                   '#dc2626', '#d97706']) {
    const c = aRgb(h);
    if (contraste(c, sobre(c, CLARO)) < 4.5) fallanEnClaro++;
    if (contraste(c, sobre(c, OSCURO)) < 4.5) fallanEnOscuro++;
  }
  assert.ok(fallanEnClaro >= 6,
    `con el par viejo fallaban ${fallanEnClaro} de 7 en CLARO. Si ahora pasan, ` +
    `el defecto ya no existe y este arreglo hay que revisarlo en vez de ` +
    `conservarlo.`);
  assert.ok(fallanEnOscuro >= 6,
    `con el par viejo fallaban ${fallanEnOscuro} de 7 en oscuro.`);
});
