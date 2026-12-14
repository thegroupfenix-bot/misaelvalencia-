// ─── GOS-391 · DOS INVENTARIOS DE PRUEBAS QUE NO COINCIDIAN ──────────────────
//
// El defecto que cierra, y lo encontró una salvedad que otro agente declaró con
// honestidad --«test:pwa-browser no encadena esta prueba, la ejecuté aparte»--:
// hay DOS listas de pruebas de navegador y no coinciden.
//
//   · La PUERTA de calidad enumera los archivos `tests/*browser*.test.mjs` del
//     directorio, así que corre todo lo que exista.
//   · Los guiones de `package.json` las nombran A MANO, repartidas en cinco
//     guiones distintos.
//
// Medido al escribir esto: 19 archivos en el directorio, 18 nombrados. El que
// faltaba era `app-sin-pantallas-en-blanco-browser.test.mjs` --justo la que
// comprueba que ninguna pantalla salga vacía, que es el defecto por el que el
// dueño preguntó más veces--. Existía, pasaba en la puerta, y NADIE que corriera
// `npm run test:pwa-browser` la ejecutaba.
//
// Por qué importa fuera de esta sesión: la puerta solo corre acá. El día que
// GOS se despliegue en el servidor propio, lo que se ejecute será un guión de
// npm, no esta puerta. Una prueba sin encadenar es una prueba que allá no
// existe.
//
// Y por qué la guarda y no solo agregar el archivo que faltaba: una lista que se
// mantiene a mano vuelve a desfasarse. Lo que hay que arreglar no es el renglón
// que falta, es que PUEDA faltar sin que nada avise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const dePaquete = async () => {
  const p = JSON.parse(await readFile('package.json', 'utf8'));
  const encadenadas = new Set();
  for (const guion of Object.values(p.scripts || {})) {
    for (const m of String(guion).matchAll(/tests\/([a-z0-9-]*browser\.test\.mjs)/g)) {
      encadenadas.add(m[1]);
    }
  }
  return encadenadas;
};

test('toda prueba de navegador del directorio está nombrada en algún guión', async () => {
  const enDisco = (await readdir('tests'))
    .filter(f => f.includes('browser') && f.endsWith('.test.mjs'));
  const encadenadas = await dePaquete();

  const sueltas = enDisco.filter(f => !encadenadas.has(f)).sort();
  assert.deepEqual(sueltas, [],
    'estas pruebas existen y ningún guión de npm las corre. La puerta de calidad ' +
    'sí las ejecuta porque enumera el directorio, así que pasan desapercibidas ' +
    'hasta que alguien corra la suite fuera de esta sesión --por ejemplo en el ' +
    'servidor propio--, donde simplemente no se ejecutan:\n  ' + sueltas.join('\n  '));
});

test('y ningún guión nombra una prueba que ya no existe', async () => {
  // El contrapeso, y no es simétrico por casualidad: un nombre que sobra hace
  // fallar el guión entero con «cannot find module», así que se descubre solo.
  // Un nombre que FALTA no hace fallar nada, y por eso es el peligroso. Se
  // comprueban los dos porque la lista tiene que cuadrar en ambos sentidos.
  const enDisco = new Set((await readdir('tests'))
    .filter(f => f.includes('browser') && f.endsWith('.test.mjs')));
  const encadenadas = await dePaquete();

  const fantasmas = [...encadenadas].filter(f => !enDisco.has(f)).sort();
  assert.deepEqual(fantasmas, [],
    `guiones que nombran pruebas inexistentes: ${fantasmas.join(', ')}`);
});

test('y hay pruebas de navegador que contar', async () => {
  // Sin esto, borrar el directorio entero dejaría las dos comprobaciones de
  // arriba en verde comparando dos listas vacías. Es el mismo cero engañoso que
  // esta sesión ya pagó tres veces.
  const enDisco = (await readdir('tests'))
    .filter(f => f.includes('browser') && f.endsWith('.test.mjs'));
  assert.ok(enDisco.length >= 15,
    `solo ${enDisco.length} pruebas de navegador: la comparación de arriba no ` +
    'está midiendo lo que cree');
});
