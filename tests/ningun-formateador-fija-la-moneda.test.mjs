// GOS-465 · Ningún formateador de dinero fija la moneda a mano.
//
// EL DEFECTO, MEDIDO: `GlvPDF.jsx` —el generador de los documentos comerciales
// que se le mandan al cliente— tenía un `fmtCurrency` que escribía
// `currency: "USD"` literal. Cuatro llamadas, todas imprimiendo el VALOR DEL
// CONTRATO y el valor del embarque.
//
// Lo que lo vuelve un defecto y no un valor por omisión: ese mismo archivo
// importa `resolvePdfCurrency` y lo llama dentro de `DocPDF`, con un comentario
// que dice «el resolvedor canónico de moneda, declarado al alcance de la
// función». O sea que la moneda de verdad estaba resuelta y a mano, y el número
// salía en dólares igual.
//
// Y en el mismo documento, en sus condiciones generales: «All prices are
// denominated in the currency stated in the offer». El papel promete una cosa y
// el número dice otra. Es el papel que activa el proceso de SPA.
//
// POR QUÉ UNA DETECTORA Y NO SOLO EL ARREGLO: una moneda fijada a mano no falla
// nunca. No rompe la compilación, no lanza una excepción y no se ve en una
// prueba de que el PDF se genera: sale un número con el símbolo equivocado, y
// solo lo nota quien conozca la operación. Es la clase de defecto que vuelve
// porque copiar un formateador es más rápido que buscar el que ya existe.
//
// LO QUE MIDE: un `Intl.NumberFormat` con `style: "currency"` cuya moneda sea
// una cadena literal en vez de una variable.
//
// LO QUE NO MIDE, dicho para no fingir que es un analizador: lee texto, no
// entiende alcances. Una moneda armada por concatenación, o guardada en una
// variable con un literal adentro, se le escapa. El error posible es dejar pasar
// una, no acusar a quien hizo lo correcto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const RAIZ = 'glv-connect/frontend/src';

// ─── LAS EXCEPCIONES, POR ARCHIVO Y CON SU MOTIVO ──────────────────────────
//
// Una lista de excepciones sin motivos es la que nadie revisa.
const A_PROPOSITO = {
  'IntlFormatValidationAgent.js':
    'No formatea para mostrar: llama a .format(0) con un código de moneda solo ' +
    'para ver si Intl lo acepta. El literal es el valor de prueba, no la ' +
    'moneda de ningún importe.',
  'validationSupervisor.js':
    'Lo mismo: formatea un cero para validar que el código de moneda existe. ' +
    'Si fallara, el supervisor lo reporta. No sale a ninguna pantalla.',
  'safeCurrencyResolver.js':
    'Es la red de seguridad: su trabajo es DEVOLVER "USD" cuando no hay moneda ' +
    'válida. El literal acá es la decisión deliberada de a qué caer, y está en ' +
    'un solo sitio justamente para que nadie más la tome.',
  'plata.js':
    'El formateador compartido. Su literal es el valor por omisión del ' +
    'parámetro —`moneda = "COP"`—, no una moneda fijada dentro del formato: ' +
    'quien lo llame con otra, manda.',
};

const RE = /Intl\.NumberFormat\s*\([\s\S]{0,400}?\)/g;
// `currency:` seguido de una CADENA literal. Una variable no tiene comillas.
const RE_LITERAL = /currency\s*:\s*["'`]([A-Za-z]{3})["'`]/;

async function archivos(dir) {
  const salida = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...await archivos(p));
    else if (/\.jsx?$/.test(e.name)) salida.push(p);
  }
  return salida;
}

async function monedasFijadas() {
  const hallados = [];
  for (const f of await archivos(RAIZ)) {
    const nombre = path.basename(f);
    if (A_PROPOSITO[nombre]) continue;
    const src = await readFile(f, 'utf8');
    for (const m of src.matchAll(RE)) {
      if (!/style\s*:\s*["'`]currency["'`]/.test(m[0])) continue;
      const lit = RE_LITERAL.exec(m[0]);
      if (!lit) continue;
      const linea = src.slice(0, m.index).split('\n').length;
      hallados.push(`${nombre}:${linea}  currency: "${lit[1]}"`);
    }
  }
  return hallados.sort();
}

test('ningún formateador de dinero fija la moneda con un literal', async () => {
  const hallados = await monedasFijadas();
  assert.deepEqual(hallados, [],
    `${hallados.length} formateador(es) con la moneda escrita a mano. Un ` +
    `importe en pesos o en reales saldría con el símbolo de otra moneda, y eso ` +
    `NO FALLA: sale un número con el símbolo equivocado y solo lo nota quien ` +
    `conozca la operación.\n\n` +
    `Use la moneda que el documento ya resolvió. En el PDF es ` +
    `\`fmtPdfCurrency(valor, resolvedCurrency)\`; en una pantalla, ` +
    `\`plata(valor, moneda)\` de lib/plata.js.\n\n` +
    `Si el literal NO es la moneda de un importe —validar un código, o la ` +
    `moneda a la que cae la red de seguridad— agregue el archivo a A_PROPOSITO ` +
    `con el motivo escrito.\n\n  ${hallados.join('\n  ')}`);
});

test('y la detectora reconoce una moneda fijada cuando la hay', async () => {
  // Sin esto no se distingue de un detector roto: una lista vacía es también lo
  // que devuelve el que dejó de leer los archivos.
  const falso = 'new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })';
  const m = [...falso.matchAll(RE)];
  assert.equal(m.length, 1, 'la expresión no encuentra un formateador escrito así');
  assert.equal(RE_LITERAL.exec(m[0][0])?.[1], 'USD',
    'tiene que reconocer el literal: es exactamente lo que GlvPDF tenía');

  // Y lo que NO debe acusar: la moneda pasada como variable, que es lo correcto.
  const bueno = 'new Intl.NumberFormat("en-US", { style: "currency", currency: resolvedCurrency })';
  const b = [...bueno.matchAll(RE)];
  assert.equal(RE_LITERAL.exec(b[0][0]), null,
    'una moneda en variable no puede contar como fijada, o la detectora ' +
    'acusaría a quien hizo lo correcto y se desactivaría en una semana');
});

test('hay archivos que revisar y las exenciones siguen existiendo', async () => {
  const todos = await archivos(RAIZ);
  assert.ok(todos.length > 60,
    `solo ${todos.length} archivos: la detectora dejó de encontrar el ` +
    `directorio y pasaría sin medir nada.`);

  const nombres = new Set(todos.map(f => path.basename(f)));
  for (const [archivo, motivo] of Object.entries(A_PROPOSITO)) {
    assert.ok(nombres.has(archivo),
      `${archivo} está exento y ya no existe: una exención a un archivo ` +
      `borrado es ruido que esconde la siguiente.`);
    assert.ok(motivo.length > 40,
      `el motivo de ${archivo} es demasiado corto para explicar nada.`);
  }
});
