// GOS-467 · Ningún formateador de dinero trunca los centavos.
//
// EL FRENTE QUE CIERRA. Empezó en GOS-464 con tres copias de `plata` que no
// eran iguales —dos truncaban a cero decimales— y siguió en GOS-465 con el PDF
// del cliente. Medido entonces: quedaban cuatro sitios más, y los cuatro están
// cerrados acá:
//
//   utils/calculations.js          · el motor comercial, 15 llamadas
//   components/FinanceView.jsx     · el panel de finanzas
//   components/GlvPDF.jsx          · la tabla de resumen de operación
//   core/pdf/ExecutivePdfIntegrationBridge.js · el resumen ejecutivo
//
// Lo que `maximumFractionDigits: 0` hace con un importe: USD 48.320,75 sale
// «$48,321». No falla, no avisa, y se ve igual de bien que la cifra correcta.
// En el motor comercial y en el PDF son los números con los que se cotiza y con
// los que se firma.
//
// POR QUÉ ESTE TRINQUETE NACE EN VERDE, y eso importa: un trinquete que nace
// rojo con una lista de pendientes se desactiva en una semana. Primero se
// cerraron los cuatro sitios, y recién después se puso la guarda. Hoy el
// recuento es CERO fuera de las exenciones, así que cualquier sitio nuevo es un
// sitio nuevo.
//
// LA REGLA VIVE EN UN SOLO LUGAR: `decimalesDe` en `lib/plata.js`. Se exportó
// aparte porque el PDF y el motor comercial escriben en `en-US` —es el formato
// de los documentos de exportación— y cambiarles el idioma movería la coma y el
// punto en cada papel ya emitido. Lo que comparten es la regla, que es donde
// estaba el defecto; el idioma es lo único propio de cada uno.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { decimalesDe } from '../glv-connect/frontend/src/lib/plata.js';

const RAIZ = 'glv-connect/frontend/src';

// ─── LAS EXCEPCIONES, POR ARCHIVO Y CON SU MOTIVO ──────────────────────────
const A_PROPOSITO = {
  'IntlFormatValidationAgent.js':
    'No formatea para mostrar: llama a .format(0) para ver si Intl acepta un ' +
    'código de moneda. Los decimales de un cero de prueba no son los de ningún ' +
    'importe.',
  'validationSupervisor.js':
    'Lo mismo: formatea un cero para validar que el código existe. No sale a ' +
    'ninguna pantalla ni a ningún documento.',
};

// `maximumFractionDigits: 0` escrito literal. Una expresión —`decimalesDe(n)`—
// no es un cero.
const RE = /maximumFractionDigits\s*:\s*0\b/;

async function archivos(dir) {
  const salida = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...await archivos(p));
    else if (/\.jsx?$/.test(e.name)) salida.push(p);
  }
  return salida;
}

async function truncadores() {
  const hallados = [];
  for (const f of await archivos(RAIZ)) {
    const nombre = path.basename(f);
    if (A_PROPOSITO[nombre]) continue;
    const src = await readFile(f, 'utf8');
    for (const [i, linea] of src.split('\n').entries()) {
      // Un comentario que cite la regla vieja para explicar el arreglo no es un
      // truncador. Es la lección de GOS-180, que ya me costó un falso rojo en
      // GOS-466 desde el otro lado.
      if (/^\s*(\/\/|\*)/.test(linea)) continue;
      if (RE.test(linea)) hallados.push(`${nombre}:${i + 1}`);
    }
  }
  return hallados.sort();
}

test('ningún formateador de dinero trunca los centavos', async () => {
  const hallados = await truncadores();
  assert.deepEqual(hallados, [],
    `${hallados.length} formateador(es) truncan los centavos. USD 48.320,75 ` +
    `sale «$48,321»: no falla, no avisa, y se ve igual de bien que la cifra ` +
    `correcta.\n\n` +
    `Use \`decimalesDe(valor)\` de lib/plata.js en ` +
    `\`minimumFractionDigits\` y \`maximumFractionDigits\`, o \`plata()\` ` +
    `entera si la pantalla puede usar el idioma del sistema.\n\n` +
    `Si el cero NO son los decimales de un importe —formatear un cero para ` +
    `validar un código de moneda— agregue el archivo a A_PROPOSITO con su ` +
    `motivo.\n\n  ${hallados.join('\n  ')}`);
});

test('y la detectora reconoce un truncador cuando lo hay', async () => {
  // Una lista vacía es también lo que devuelve un detector roto, y en este
  // repositorio ya hubo varios de esos.
  assert.equal(RE.test('{ style: "currency", maximumFractionDigits: 0 }'), true,
    'tiene que reconocer el literal: es exactamente lo que había en los cuatro ' +
    'sitios que este ciclo cerró');

  // Y lo que NO debe acusar: la regla compartida, que es lo correcto.
  assert.equal(RE.test('maximumFractionDigits: decimalesDe(n)'), false,
    'una expresión no es un cero, o la detectora acusaría a quien hizo lo ' +
    'correcto y se desactivaría en una semana');

  const todos = await archivos(RAIZ);
  assert.ok(todos.length > 60,
    `solo ${todos.length} archivos: la detectora dejó de encontrar el ` +
    `directorio y pasaría sin medir nada.`);
});

test('la regla compartida hace lo que esta guarda defiende', async () => {
  // El trinquete solo vale si la alternativa que propone es correcta. Si
  // `decimalesDe` devolviera siempre 0, cada sitio «arreglado» seguiría
  // truncando y esta guarda daría verde sobre el mismo defecto con otro nombre.
  assert.equal(decimalesDe(48320.75), 2, 'un importe con centavos lleva dos');
  assert.equal(decimalesDe(48320), 0, 'uno entero no lleva ninguno');
  assert.equal(decimalesDe(970.0000000000001), 0,
    'un entero con basura de coma flotante sigue siendo entero: ese residuo es ' +
    'real y GOS-463 lo encontró en los saldos de caja menor');
  assert.equal(decimalesDe(NaN), 0, 'lo que no es número no rompe el formato');
});

test('las exenciones siguen existiendo y siguen explicadas', async () => {
  const nombres = new Set((await archivos(RAIZ)).map(f => path.basename(f)));
  for (const [archivo, motivo] of Object.entries(A_PROPOSITO)) {
    assert.ok(nombres.has(archivo),
      `${archivo} está exento y ya no existe: una exención a un archivo ` +
      `borrado es ruido que esconde la siguiente.`);
    assert.ok(motivo.length > 40,
      `el motivo de ${archivo} es demasiado corto para explicar nada.`);
    // Y tiene que seguir teniendo el truncador: si lo quitaron, la exención
    // sobra y hay que borrarla en vez de dejarla acumulando.
    const src = await readFile(path.join(RAIZ, ...(await rutaDe(archivo))), 'utf8');
    assert.ok(RE.test(src),
      `${archivo} ya no trunca nada: saque la exención en vez de dejarla.`);
  }
});

async function rutaDe(nombre) {
  for (const f of await archivos(RAIZ)) {
    if (path.basename(f) === nombre) return [path.relative(RAIZ, f)];
  }
  throw new Error(`no encontré ${nombre}`);
}
