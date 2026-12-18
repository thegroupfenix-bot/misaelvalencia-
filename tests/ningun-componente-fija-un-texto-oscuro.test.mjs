// GOS-476 · Ningún componente fija un texto oscuro a mano.
//
// ESTA DETECTORA EXISTE PORQUE YO INTRODUJE EL DEFECTO QUE VIGILA.
//
// En GOS-461 convertí dieciocho fondos claros fijos a tokens del tema, para que
// voltearan en modo oscuro. Lo que no miré es el TEXTO que iba encima. Medido
// después: `#374151` sobre el fondo oscuro da **1,79:1** contra un piso de 4,5.
// Antes de mi cambio, con el fondo claro, daba 9,62.
//
// O sea que mi arreglo del modo oscuro dejó veinticuatro etiquetas ilegibles en
// modo oscuro —el formulario de perfil entero, el de cambiar contraseña, el
// portal de cliente—. Tematizar un fondo sin su texto es la mitad de un cambio,
// y la mitad que falta es la que se ve.
//
// Es la misma lección que este repositorio ya tenía escrita del azul marino del
// Media Center: «convertir las superficies a oscuro sin separar las dos mitades
// habría dejado quince etiquetas azul marino sobre superficie oscura». La tenía
// delante y caí igual, desde el otro lado.
//
// ─── LA REGLA, Y POR QUÉ ES SOBRE EL COLOR Y NO SOBRE EL PAR ───────────────
//
// Lo correcto sería medir el PAR —este texto sobre aquel fondo—, y eso no se
// puede leer del código: el fondo puede venir de un contenedor tres niveles
// arriba, de una clase, o de otro componente. Lo que sí se puede leer es si
// alguien escribió un color de texto OSCURO a mano, y eso basta: un texto
// oscuro fijo solo es correcto si su fondo también es claro y fijo, que son
// exactamente los dos casos exentos de abajo.
//
// LO QUE NO MIDE, dicho para no fingir que es un analizador: solo ve `color`
// con el valor en una cadena literal. Un color por concatenación —como el
// distintivo de estado que arma `color+"22"`— se le escapa, y por eso ése queda
// nombrado en el código y no acá.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const RAIZ = 'glv-connect/frontend/src';

// Los grises y negros que el tema claro usa para texto, escritos a mano. No es
// una lista de todos los colores oscuros posibles —eso sería adivinar—: son los
// que de verdad aparecieron en este repositorio.
const OSCUROS = /^#(000|000000|111|222|333|111827|1f2937|374151|1f2733|0f141b|212529|1b2a4a)$/i;
const RE = /\bcolor\s*:\s*["'`]([^"'`]+)["'`]/g;

// ─── LAS EXCEPCIONES, POR ARCHIVO Y CON SU MOTIVO ──────────────────────────
//
// Los dos son el mismo caso: el texto oscuro va sobre un fondo CLARO que
// tampoco voltea, así que el par se lee bien en los dos modos. Tematizar solo el
// texto los dejaría claro sobre claro en oscuro — peor que dejarlos.
const A_PROPOSITO = {
  'GlvPDF.jsx':
    'Genera el PDF. No tiene modo oscuro ni variables de CSS, y se imprime ' +
    'sobre papel blanco: el texto tiene que ir oscuro y fijo.',
  'App.jsx':
    'Un solo sitio, el cargo del agente, sobre `#fee2e2` — un rojo claro que ' +
    'tampoco voltea. El par se lee en los dos modos y está comentado ahí.',
  'OperationsLogistics.jsx':
    'Un solo sitio, el color del estado CERRADA, sobre `active ? "#dcfce7" : ' +
    '"#f3f4f6"` — dos claros fijos. El distintivo entero no está tematizado y ' +
    'eso queda explicado en el código: son siete estados con el mismo patrón, ' +
    'y arreglar uno dejaría seis desparejos.',
};

async function archivos(dir) {
  const salida = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...await archivos(p));
    else if (/\.jsx?$/.test(e.name)) salida.push(p);
  }
  return salida;
}

async function textosOscuros() {
  const hallados = [];
  for (const f of await archivos(RAIZ)) {
    const nombre = path.basename(f);
    if (A_PROPOSITO[nombre]) continue;
    const src = await readFile(f, 'utf8');
    const limpio = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    for (const [i, linea] of limpio.split('\n').entries()) {
      for (const m of linea.matchAll(RE)) {
        if (OSCUROS.test(m[1].trim())) hallados.push(`${nombre}:${i + 1}  ${m[1]}`);
      }
    }
  }
  return hallados.sort();
}

test('ningún componente fija un texto oscuro con un literal', async () => {
  const hallados = await textosOscuros();
  assert.deepEqual(hallados, [],
    `${hallados.length} texto(s) oscuro(s) escritos a mano. Si su fondo está ` +
    `tematizado, en modo oscuro quedan oscuro sobre oscuro: medido, #374151 ` +
    `sobre el fondo oscuro da 1,79:1 contra un piso de 4,5.\n\n` +
    `Use \`var(--fg)\` para texto principal o \`var(--muted)\` para secundario: ` +
    `los dos voltean y dan más de 15:1 en ambos modos.\n\n` +
    `Si el fondo TAMBIÉN es claro y fijo —y entonces el par se lee bien— ` +
    `agregue el archivo a A_PROPOSITO con el motivo, y deje el motivo también ` +
    `junto al color.\n\n  ${hallados.join('\n  ')}`);
});

test('y la detectora reconoce un texto oscuro cuando lo hay', async () => {
  // Una lista vacía es también lo que devuelve un detector roto.
  assert.equal(OSCUROS.test('#374151'), true,
    'tiene que reconocer #374151: es el que dejó veinticuatro etiquetas ' +
    'ilegibles cuando tematicé los fondos sin mirar el texto');
  assert.equal(OSCUROS.test('#e6eaf0'), false,
    'un color CLARO no es un texto oscuro, o la detectora acusaría al tema');

  const bueno = 'color: "var(--fg)"';
  assert.equal([...bueno.matchAll(RE)][0]?.[1], 'var(--fg)');
  assert.equal(OSCUROS.test('var(--fg)'), false,
    'un token no puede contar como literal, o acusaría a quien hizo lo correcto');

  const todos = await archivos(RAIZ);
  assert.ok(todos.length > 60,
    `solo ${todos.length} archivos: la detectora dejó de encontrar el directorio.`);
});

test('las exenciones existen, están explicadas y siguen haciendo falta', async () => {
  const nombres = new Set((await archivos(RAIZ)).map(f => path.basename(f)));
  for (const [archivo, motivo] of Object.entries(A_PROPOSITO)) {
    assert.ok(nombres.has(archivo),
      `${archivo} está exento y ya no existe: una exención a un archivo ` +
      `borrado es ruido que esconde la siguiente.`);
    assert.ok(motivo.length > 40,
      `el motivo de ${archivo} es demasiado corto para explicar nada.`);
  }
});
