// GOS-464 · El formateador de dinero no esconde centavos ni los inventa.
//
// Había DIECISÉIS llamadas a `Intl.NumberFormat` con `style: "currency"` en doce
// archivos, y tres eran la misma función `plata` copiada en tres paneles. Las
// tres copias no eran iguales, así que el MISMO importe se mostraba distinto
// según la pantalla.
//
// Lo que esta prueba fija, con los números que medí antes de tocar nada:
//
//   USD 0,49      se mostraba «US$ 0»     — plata real mostrada como CERO
//   USD 1.234,56  se mostraba «US$ 1.235» — los centavos desaparecían
//   BRL 1.234,56  se mostraba «BRL 1.235» — sin símbolo y sin centavos
//
// El de 0,49 es el que importa: estaba en el panel de RETENCIONES, que son
// cifras de impuestos. Nadie duda de un cero; va a creer que no hay retención.
//
// Y LO QUE NO DEBE HACER, que es la otra mitad: no agregar «,00» a un peso
// colombiano. Dejar que `Intl` decidiera solo —usando el exponente de la
// moneda— habría puesto dos ceros en cada cifra de toda la aplicación. Eso es un
// cambio visible en cada pantalla que no arregla ningún defecto.
//
// Las dos mitades juntas son la regla: los centavos se muestran cuando los hay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plata } from '../glv-connect/frontend/src/lib/plata.js';

// `Intl` usa espacios finos y no separa igual en todos los entornos, así que se
// compara por lo que importa —los dígitos y la coma decimal— y no por la cadena
// entera. Comparar la cadena exacta haría que la prueba se ponga roja al
// actualizar Node, que es un rojo que no significa nada.
const digitos = (s) => s.replace(/[^\d.,]/g, '');

test('no esconde los centavos que existen', () => {
  assert.equal(digitos(plata(0.49, 'USD')), '0,49',
    'USD 0,49 tiene que mostrarse con sus centavos. Mostrarlo como «US$ 0» es ' +
    'enseñar un cero donde hay plata, y en el panel de retenciones eso se lee ' +
    'como «no hay retención».');

  assert.equal(digitos(plata(1234.56, 'USD')), '1.234,56',
    'los centavos de un importe en dólares no se redondean: US$ 1.234,56 y ' +
    'US$ 1.235 son dos importes distintos.');

  assert.equal(digitos(plata(1234.56, 'BRL')), '1.234,56',
    'lo mismo en reales.');
});

test('y no inventa centavos donde no los hay', () => {
  // La otra mitad de la regla. Sin esto, «arreglar» los centavos habría puesto
  // «,00» en cada cifra en pesos de toda la aplicación.
  assert.equal(digitos(plata(1234567, 'COP')), '1.234.567',
    'un peso colombiano entero no lleva «,00»: son dos ceros que nadie escribe ' +
    'acá y un cambio visible en cada pantalla que no arregla nada.');

  assert.equal(digitos(plata(1000, 'USD')), '1.000',
    'tampoco en dólares: si no hay centavos, no se muestran.');
});

test('el real lleva su símbolo, no su código', () => {
  // Retenciones formateaba SIEMPRE con el locale de Colombia, así que un
  // importe en reales salía «BRL 1.235»: sin el símbolo, con el código pegado.
  assert.match(plata(1234.56, 'BRL'), /R\$/,
    'en reales tiene que salir «R$». Sin el locale de Brasil sale el código ' +
    '«BRL», que es lo que pasaba en retenciones.');
  assert.doesNotMatch(plata(1234.56, 'BRL'), /\bBRL\b/,
    'salió el código además del símbolo');
});

test('lo que no es un número sale como guion, no como NaN', () => {
  for (const v of [null, undefined, '', 'abc', NaN, Infinity]) {
    assert.equal(plata(v, 'COP'), '—',
      `${String(v)} tiene que salir como guion. «$ NaN» parece una cifra rota ` +
      `en vez de un dato que falta, y quien lo vea va a reportar un error del ` +
      `cálculo cuando lo que falta es el dato.`);
  }
  // Y el cero SÍ es un número: tiene que mostrarse, no salir como guion.
  assert.equal(digitos(plata(0, 'COP')), '0',
    'un saldo de cero es un dato, no un dato que falta: un fondo vacío tiene ' +
    'que poder mostrar su cero.');
});

test('una moneda que Intl no conoce no deja la pantalla sin el número', () => {
  const r = plata(1234.5, 'XYZ');
  assert.match(r, /1234\.5|1\.234,5/,
    `una moneda desconocida devolvió «${r}». Vale más mostrar el número con el ` +
    `código pegado que un guion donde hay plata.`);
});

test('se pueden forzar los decimales donde una columna debe alinearse', () => {
  assert.equal(digitos(plata(1234, 'USD', { decimales: 2 })), '1.234,00');
  assert.equal(digitos(plata(1234.56, 'COP', { decimales: 0 })), '1.235');
});

test('la regla no se engaña con un decimal de coma flotante', () => {
  // Un 1.234,56 que viaja como 1234.5600000000001 tiene resto al dividir por 1,
  // así que mirar `n % 1` habría dicho «tiene centavos» sobre un entero sucio.
  // Por eso la regla redondea a centavos antes de preguntar.
  assert.equal(digitos(plata(970.0000000000001, 'COP')), '970',
    'un entero con basura de coma flotante tiene que salir entero: si no, ' +
    'cada saldo movido muchas veces mostraría «,00» de la nada.');
  assert.equal(digitos(plata(1234.5600000000001, 'USD')), '1.234,56',
    'y uno con centavos de verdad tiene que conservarlos');
});

// ─── El formateador del PDF, que tenía el mismo defecto ────────────────────
//
// `fmtPdfCurrency` vive aparte porque el PDF usa el formato de los documentos
// de exportación —locale `en-US`, coma de miles y punto decimal— y tiene su
// propia red de seguridad para la moneda. Lo que compartía con los paneles era
// el truncado a cero decimales.
//
// Acá pesa más que en una pantalla: el PDF es el documento que se le manda al
// cliente. Una factura que dice «$1,235» donde el importe es 1.234,56 no cuadra
// con lo que se cobró, y quien lo revise va a buscar el error en la cuenta.
//
// El locale NO se tocó: cambiarlo movería la coma y el punto en cada PDF ya
// emitido, y el defecto eran los decimales, no el idioma. Por eso acá se
// comprueba el formato en-US y no el de Colombia.
import { fmtPdfCurrency } from '../glv-connect/frontend/src/utils/safeCurrencyResolver.js';

test('el PDF tampoco esconde los centavos', () => {
  assert.match(fmtPdfCurrency(1234.56, 'USD'), /1,234\.56/,
    'el PDF redondeaba US$ 1.234,56 a «$1,235». En el documento que se le manda ' +
    'al cliente eso no cuadra con lo que se cobró.');
  assert.match(fmtPdfCurrency(0.49, 'USD'), /0\.49/,
    'US$ 0,49 salía como «$0» en el PDF: un importe real impreso como cero.');
});

test('y el PDF sigue sin inventar centavos ni cambiar de idioma', () => {
  const entero = fmtPdfCurrency(1234567, 'COP');
  assert.doesNotMatch(entero, /\.00/,
    `un importe entero salió con «.00» (${entero}): ningún PDF en pesos debía ` +
    `cambiar con este arreglo.`);
  // El formato en-US se conserva: miles con coma. Si esto se pone rojo, alguien
  // cambió el idioma del documento y no los decimales.
  assert.match(entero, /1,234,567/,
    `el PDF cambió de formato de miles (${entero}). El locale en-US es ` +
    `deliberado —es el de los documentos de exportación— y moverlo cambia cada ` +
    `PDF ya emitido.`);
});

test('el PDF no se rompe con un dato que falta', () => {
  for (const v of [null, undefined, 'abc', NaN]) {
    assert.equal(fmtPdfCurrency(v, 'USD'), '—',
      `${String(v)} tiene que salir como guion en el PDF, no como «$NaN»`);
  }
});
