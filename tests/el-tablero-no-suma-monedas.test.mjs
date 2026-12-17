// GOS-466 · El «Valor negociado» del tablero no suma monedas distintas.
//
// EL DEFECTO: el tablero calculaba
//
//     docs.filter(d => d.type === "SPA" || d.type === "FCO")
//         .reduce((s, d) => s + (d.totalValue || 0), 0)
//
// y lo mostraba con símbolo de dólar. La tabla `documents` tiene columna
// `currency` y el backend la resuelve y la valida documento por documento, así
// que un contrato en pesos y uno en dólares se sumaban como si fueran lo mismo.
//
// POR QUÉ ES DE LOS PEORES: un número que suma pesos con dólares no está mal
// por poco. No significa nada, y se ve exactamente igual que uno que sí
// significa algo. Nadie va a dudar de la cifra del tablero.
//
// Este repositorio ya cerró el mismo defecto en el libro contable
// —`el-libro-no-suma-monedas`— y en los fletamentos (GOS-447), que es de donde
// salió `totalesPorMoneda`. Acá se reusa esa función en vez de escribir una
// tercera: una regla escrita tres veces se arregla una sola.
//
// LO QUE ESTA PRUEBA MIDE: el cálculo, no el píxel. Reproduce exactamente la
// expresión que el tablero usa —filtrar, mapear a líneas, agrupar— y comprueba
// que el resultado separa las monedas. Si el tablero cambiara su cálculo, esta
// prueba seguiría verde, y eso queda dicho acá en vez de fingido: lo que la
// vigila es la detectora de monedas fijadas, que sí lee el archivo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { totalesPorMoneda } from '../glv-connect/frontend/src/lib/totalesPorMoneda.js';
import { plata } from '../glv-connect/frontend/src/lib/plata.js';

// El cálculo del tablero, tal como quedó.
function valorNegociado(docs) {
  const porMoneda = totalesPorMoneda(
    docs.filter(d => d.type === 'SPA' || d.type === 'FCO')
        .map(d => ({ currency: d.currency, direction: 'INCOME',
                     amount: d.totalValue })));
  return porMoneda.length === 0
    ? plata(0, 'USD')
    : porMoneda.map(m => plata(m.ingresos, m.moneda)).join('  ·  ');
}

const digitos = (s) => s.replace(/[^\d.,·\s]/g, '').trim();

test('dos monedas se muestran separadas, no sumadas', () => {
  const r = valorNegociado([
    { type: 'SPA', currency: 'USD', totalValue: 1000 },
    { type: 'FCO', currency: 'COP', totalValue: 5000000 },
  ]);

  // Lo que NO puede pasar: un solo número de 5.001.000, que es pesos sumados a
  // dólares y no significa nada.
  assert.doesNotMatch(r, /5\.001\.000|5001000/,
    `el tablero sumó pesos con dólares y mostró «${r}». Ese número no ` +
    `significa nada y se ve igual que uno que sí significa algo.`);

  assert.match(r, /1\.000/, 'falta el total en dólares');
  assert.match(r, /5\.000\.000/, 'falta el total en pesos');
  assert.match(r, /·/, 'las dos monedas tienen que verse separadas');
});

test('una sola moneda se sigue viendo como un número', () => {
  // El contrapeso. Si separar monedas hiciera que un tablero de una sola moneda
  // mostrara «US$ 1.000  ·  » o una lista de uno, el arreglo habría empeorado el
  // caso normal, que es el de casi todos los días.
  const r = valorNegociado([
    { type: 'SPA', currency: 'USD', totalValue: 1000 },
    { type: 'FCO', currency: 'USD', totalValue: 2500 },
  ]);
  assert.match(r, /3\.500/, 'dos documentos en la MISMA moneda sí se suman');
  assert.doesNotMatch(r, /·/,
    `con una sola moneda no debe aparecer el separador: salió «${r}»`);
});

test('solo entran los SPA y los FCO, como antes', () => {
  // El filtro es parte del cálculo y no se tocó. Si entrara una cotización, la
  // cifra del tablero contaría dinero que nadie se comprometió a pagar.
  const r = valorNegociado([
    { type: 'SPA', currency: 'USD', totalValue: 1000 },
    { type: 'SCO', currency: 'USD', totalValue: 9999 },
    { type: 'COTIZACION', currency: 'USD', totalValue: 7777 },
  ]);
  assert.match(r, /1\.000/);
  assert.doesNotMatch(r, /9\.999|7\.777|10\.999/,
    `entró un documento que no es SPA ni FCO: «${r}». El tablero contaría ` +
    `dinero que nadie se comprometió a pagar.`);
});

test('un documento sin moneda no envenena el total de los demás', () => {
  // `totalesPorMoneda` agrupa lo que no tiene moneda bajo «—». Lo que no puede
  // pasar es que arrastre a los otros, ni que un valor no numérico vuelva NaN
  // el total entero: eso ya pasó en los fletamentos y por eso existe la función.
  const r = valorNegociado([
    { type: 'SPA', currency: 'USD', totalValue: 1000 },
    { type: 'FCO', currency: null, totalValue: 500 },
    { type: 'FCO', currency: 'USD', totalValue: 'no es un número' },
  ]);
  assert.match(r, /1\.000/,
    `el total en dólares se perdió: «${r}». Un documento sin moneda o con un ` +
    `valor roto no puede llevarse los que sí están bien.`);
  assert.doesNotMatch(r, /NaN/, `salió un NaN: «${r}»`);
});

test('sin documentos muestra cero, no un guion ni vacío', () => {
  const r = valorNegociado([]);
  assert.match(r, /0/,
    `sin documentos salió «${r}». Un tablero en blanco donde va una cifra se ` +
    `lee como un error de carga, no como «todavía no hay nada negociado».`);
});

test('el tablero usa este cálculo y no volvió al reduce de antes', async () => {
  // La parte que SÍ ata esta prueba al código: si alguien devuelve el `reduce`
  // que sumaba monedas distintas, esto se pone rojo. Sin esta afirmación, la
  // prueba de arriba estaría comprobando una función que el tablero podría ya
  // no estar usando.
  // LOS COMENTARIOS NO CUENTAN. Mi primera versión leyó el archivo entero y se
  // puso roja: el comentario que explica el arreglo CITA el `reduce` viejo para
  // decir qué era. Es la lección que este repositorio ya tiene escrita en
  // GOS-180 —un comentario que nombra algo lo daba por presente— y volví a
  // caer en ella desde el otro lado.
  const crudo = await readFile('glv-connect/frontend/src/App.jsx', 'utf8');
  const src = crudo
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  assert.match(src, /totalesPorMoneda\(/,
    'App.jsx dejó de usar `totalesPorMoneda`: si volvió a sumar con `reduce`, ' +
    'el tablero vuelve a sumar pesos con dólares.');
  assert.doesNotMatch(src, /reduce\(\(s, d\) => s \+ \(d\.totalValue \|\| 0\), 0\)/,
    'volvió el `reduce` que sumaba el valor de cada documento sin mirar su ' +
    'moneda.');
});
