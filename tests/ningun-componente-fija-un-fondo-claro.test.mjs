// GOS-461 · Ningún componente fija un fondo CLARO a mano.
//
// POR QUÉ HACE FALTA, HABIENDO YA UNA PRUEBA DE PANELES EN OSCURO: esa mide la
// luminancia REAL de lo que se pinta, y solo señala SUPERFICIES GRANDES. Lo
// comprobé devolviendo a mano el chip claro de una tarea y la prueba siguió
// verde, con su propio mensaje diciéndolo: «ninguna superficie grande se queda
// clara ([])». Un chip es chico, así que pasa.
//
// Y un chip claro con texto gris dentro de una tarjeta oscura es justo lo que
// hace que la aplicación se vea a medio terminar: no es ilegible —el texto
// contrasta contra el chip— pero el chip no contrasta contra nada. Por eso esta
// detectora mira el CÓDIGO y no los píxeles: atrapa el literal donde se escribe,
// sea grande o chico.
//
// LO QUE MIDE: un literal de color CLARO usado como `background` en los
// componentes. Medido antes de escribirla: eran ocho componentes y dieciocho
// sitios, y hoy son cero. El trinquete arranca en cero y no puede crecer.
//
// LO QUE NO MIDE, dicho para no fingir que es un analizador: solo ve
// `background` y `backgroundColor` con el valor en una cadena literal. Un color
// armado por concatenación, o guardado en una variable y usado después, se le
// escapa. El error posible es dejar pasar uno, no acusar a quien no debe, y eso
// es lo correcto para un trinquete que alguien tiene que poder bajar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const RAIZ = 'glv-connect/frontend/src/components';

// ─── LAS EXCEPCIONES, UNA POR UNA Y CON SU MOTIVO ──────────────────────────
//
// Una lista de excepciones sin motivos es la que nadie revisa y donde el
// próximo mete lo que le estorba. Van por NOMBRE DE ARCHIVO, no por número.
const A_PROPOSITO = {
  'GlvPDF.jsx':
    'Genera el PDF. Un PDF no tiene modo oscuro ni variables de CSS: el color ' +
    'tiene que ir fijo, y además tiene que ser el claro, porque se imprime ' +
    'sobre papel blanco. Son 415 literales y los 415 están bien.',

  // GOS-489 · El informe ejecutivo en PDF. Mismo motivo, con una vuelta más:
  // acá el literal marcado es el FONDO DE LA PÁGINA, y una página de PDF es
  // papel. `@react-pdf/renderer` no entiende `var(--bg)` ni tiene modo oscuro,
  // y un informe impreso en oscuro gastaría el tóner de la empresa en pintar
  // el fondo. Es UNO SOLO y es el correcto.
  'InformeEjecutivoPdf.jsx':
    'Genera el PDF del informe ejecutivo. El literal es el fondo de la ' +
    'página, que es papel blanco: un PDF no tiene modo oscuro ni variables ' +
    'de CSS, y el mismo criterio que exime a GlvPDF.jsx lo exime a él.',
};

// Lo que cuenta como «claro»: los grises y blancos del tema claro que aparecen
// escritos a mano en este repositorio. No es una lista de todos los colores
// claros posibles —eso sería adivinar—: son los que de verdad se usaron.
const CLAROS = /^#(fff|ffffff|fefefe|fafafa|f9fafb|f8fafc|f3f4f6|f1f5f9|f6f7f9|eef2ff|e5e7eb|edf2f7)$|^white$/i;

const RE_FONDO = /background(?:Color)?\s*:\s*["'`]([^"'`]+)["'`]/g;

async function archivos(dir) {
  const salida = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...await archivos(p));
    else if (/\.jsx?$/.test(e.name)) salida.push(p);
  }
  return salida;
}

async function fondosClaros() {
  const hallados = [];
  for (const f of await archivos(RAIZ)) {
    const nombre = path.basename(f);
    if (A_PROPOSITO[nombre]) continue;
    const src = await readFile(f, 'utf8');
    const lineas = src.split('\n');
    for (const [i, linea] of lineas.entries()) {
      for (const m of linea.matchAll(RE_FONDO)) {
        const v = m[1].trim();
        if (v.includes('var(')) continue;
        if (CLAROS.test(v)) hallados.push(`${nombre}:${i + 1}  ${v}`);
      }
    }
  }
  return hallados.sort();
}

test('ningún componente fija un fondo claro con un literal', async () => {
  const hallados = await fondosClaros();
  assert.deepEqual(hallados, [],
    `${hallados.length} fondo(s) claro(s) escritos a mano. En modo oscuro se ` +
    `quedan claros: una pastilla o un recuadro claro dentro de una interfaz ` +
    `oscura, que es lo que hace que la aplicación se vea a medio terminar.\n\n` +
    `Use un token del tema: --chip-bg para una pastilla, --surface-alt para un ` +
    `recuadro, --bg para el fondo de una pantalla. Los tres voltean solos.\n\n` +
    `Si el color TIENE que ir fijo —un PDF, por ejemplo— agregue el archivo a ` +
    `A_PROPOSITO en esta prueba, con el motivo escrito.\n\n` +
    `  ${hallados.join('\n  ')}`);
});

test('y la detectora reconoce un fondo claro cuando lo hay', async () => {
  // Sin esto, la prueba de arriba no se distingue de una que no mide nada: una
  // lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo varios de esos.
  const falso = 'background: "#f3f4f6", padding: 4';
  const m = [...falso.matchAll(RE_FONDO)];
  assert.equal(m.length, 1, 'la expresión no encuentra un fondo escrito así');
  assert.equal(CLAROS.test(m[0][1].trim()), true,
    '#f3f4f6 tiene que contar como claro: es el gris que estaban usando los ' +
    'ocho componentes que esta prueba vino a limpiar');

  // Y lo que NO debe acusar: un token, que es la forma correcta.
  const bueno = 'background: "var(--chip-bg)"';
  const b = [...bueno.matchAll(RE_FONDO)];
  assert.equal(b[0][1].includes('var('), true,
    'un token tiene que reconocerse como token, o la prueba acusaría a quien ' +
    'hizo lo correcto y se desactivaría en una semana');
});

test('hay componentes que revisar, y el PDF sigue exento con su motivo', async () => {
  const todos = await archivos(RAIZ);
  assert.ok(todos.length > 50,
    `solo ${todos.length} componentes: la detectora dejó de encontrar el ` +
    `directorio y pasaría sin medir nada.`);

  for (const [archivo, motivo] of Object.entries(A_PROPOSITO)) {
    assert.ok(todos.some(f => path.basename(f) === archivo),
      `${archivo} está exento y ya no existe: una exención a un archivo ` +
      `borrado es ruido que esconde la siguiente.`);
    assert.ok(motivo.length > 40,
      `el motivo de ${archivo} es demasiado corto para explicar nada.`);
  }
});
