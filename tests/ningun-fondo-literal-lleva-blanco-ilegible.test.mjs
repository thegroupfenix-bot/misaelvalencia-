// ─── GOS-412 · FONDOS DE COLOR QUE NO AGUANTAN EL TEXTO BLANCO QUE LLEVAN ───
//
// Trece botones y pastillas escribian `background: "#xxxxxx", color: "#fff"` con
// un color de fondo demasiado claro para el blanco:
//
//   verde  #059669  ->  3,77:1
//   cian   #0891b2  ->  3,68:1
//   ambar  #d97706  ->  3,19:1
//
// Los tres por debajo de AA --4,5:1-- y, a diferencia de los defectos de los
// ciclos anteriores, estos fallan en LOS DOS TEMAS: no son un problema del modo
// oscuro, se ven asi hoy en la pantalla que se usa todos los dias. El peor era
// el boton «Cola de aprobaciones».
//
// Se reemplazan por el tono vecino que SI carga blanco --#047857, #0e7490,
// #b45309: 5,48, 5,36 y 5,02:1-- conservando el color: verde sigue verde, ambar
// sigue ambar. No se cambia lo que el color significa, se lo hace legible.
//
// POR QUE ESTA GUARDA ES ESTATICA Y NO DE NAVEGADOR. El barrido de navegador
// solo ve lo que la vista PINTA, y con la API vacia varias de estas pastillas no
// aparecen: de los trece sitios, el navegador solo vio moverse cuatro. Una
// guarda que depende de que haya datos deja pasar lo que no se dibujo. Aqui se
// lee el codigo y se CALCULA el contraste, que no es comparar el codigo con una
// copia del codigo --el defecto de GOS-391-- sino con una propiedad medible.
//
// LO QUE NO MIRA, y por eso no basta por si sola: un fondo que viene de una
// variable o de un token no se ve aqui. Para eso esta la prueba de navegador del
// acento, que mide el pixel. Las dos se complementan y ninguna reemplaza a la
// otra.
import { test } from 'node:test';
import assert from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';

const DIR = new URL('../glv-connect/frontend/src/', import.meta.url);

const lum = (hex) => {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const c = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// `background: "#xxx"` seguido, en la misma declaracion de estilo, de un texto
// blanco. El limite de 90 caracteres mantiene el par dentro del mismo objeto:
// sin el, el patron cruzaria de un elemento al siguiente y acusaria a quien no es.
const PAR = /background: *"(#[0-9a-fA-F]{3,6})"[^}]{0,90}?color: *"(?:#fff|#ffffff|white)"/g;

async function archivos() {
  const comps = (await readdir(new URL('components/', DIR)))
    .filter(f => f.endsWith('.jsx')).map(f => `components/${f}`);
  return [...comps, 'App.jsx'];
}

async function pares() {
  const out = [];
  for (const rel of await archivos()) {
    const t = await readFile(new URL(rel, DIR), 'utf8');
    // Se quitan los comentarios: una linea que EXPLICA el defecto no es el
    // defecto. Es la misma leccion de la guarda de dialogos nativos.
    const codigo = t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const m of codigo.matchAll(PAR)) {
      out.push({ archivo: rel, bg: m[1], r: Number(ratio('#ffffff', m[1]).toFixed(2)) });
    }
  }
  return out;
}

test('ningun fondo literal lleva texto blanco por debajo de 4.5:1', async () => {
  const malos = (await pares()).filter(p => p.r < 4.5);
  assert.deepEqual(malos, [],
    'estos fondos son demasiado claros para el texto blanco que llevan encima, ' +
    'y fallan en LOS DOS TEMAS --no es un problema del modo oscuro--. Use el ' +
    'tono vecino que si carga blanco, conservando el color:\n  ' +
    malos.map(m => `${m.archivo}: ${m.bg} con blanco = ${m.r}:1`).join('\n  '));
});

test('y hay pares que juzgar, o la comprobacion de arriba no mide nada', async () => {
  // El contrapeso. Sin el, un cambio en el patron o en la ruta del directorio
  // dejaria la primera prueba comparando una lista vacia contra otra vacia, que
  // es como se desfaso la guarda de dialogos de GOS-392.
  const todos = await pares();
  assert.ok(todos.length >= 20,
    `solo ${todos.length} pares fondo/blanco encontrados; se midieron 29 al ` +
    `escribir esto. O el patron dejo de casar, o el directorio cambio de sitio.`);
});

test('y el calculo del contraste es correcto', async () => {
  // Se comprueba el INSTRUMENTO, no solo lo que dice. Un medidor de contraste
  // mal escrito da verde sobre cualquier cosa, y esta sesion ya tuvo tres
  // medidores que afirmaban mas de lo que median.
  assert.equal(Number(ratio('#ffffff', '#000000').toFixed(2)), 21);
  assert.equal(Number(ratio('#ffffff', '#ffffff').toFixed(2)), 1);
  assert.equal(Number(ratio('#ffffff', '#d97706').toFixed(2)), 3.19);
  assert.equal(Number(ratio('#ffffff', '#b45309').toFixed(2)), 5.02);
});
