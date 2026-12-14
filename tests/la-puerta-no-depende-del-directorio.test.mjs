// GOS-351 · El veredicto de la puerta no puede depender de dónde se la lance.
//
// CÓMO APARECIÓ
//
// La puerta salió ROJA con `deploy-htaccess · salida=1` mientras esa misma
// prueba pasaba al correrla suelta. No era el código: `correr_node_test`
// ejecuta `node --test <archivo>` SIN cambiar de directorio, y varias pruebas de
// la raíz leen con rutas relativas (`.cpanel.yml`, `.htaccess`). Lanzada desde
// la raíz la puerta daba verde; lanzada desde `glv-connect`, roja.
//
// POR QUÉ IMPORTA MÁS DE LO QUE PARECE
//
// En un sentido es ruido: una roja que no es un defecto enseña a desconfiar de
// la puerta, y una puerta en la que no se confía se termina ignorando. En el
// otro sentido es peor: el día que `.htaccess` SÍ pierda su política de
// seguridad, el síntoma sería idéntico al de hoy y nadie podría distinguirlos.
//
// Esta prueba exige la línea que lo arregla. No comprueba «que el guion
// contenga un cd» en general: comprueba que entre a `$RAIZ` y que lo haga ANTES
// de correr nada, que es lo que hace que el veredicto sea el mismo siempre.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('la puerta se para en la raíz antes de correr cualquier suite', async () => {
  const g = await readFile('glv-connect/backend/herramientas/puerta-de-calidad.sh', 'utf8');

  // AL PRINCIPIO DE SU LÍNEA, y esto me lo enseñó un sabotaje propio: mi primera
  // versión buscaba el texto `cd "$RAIZ" ||` con `indexOf`, y al sabotearla con
  // `true || cd "$RAIZ" ||` —un cd que YA NO SE EJECUTA— la prueba siguió verde.
  // Buscar una subcadena mide que el texto esté escrito, no que corra.
  const m = /^cd "\$RAIZ" \|\|/m.exec(g);
  const iCd = m ? m.index : -1;
  assert.ok(iCd > 0,
    'la puerta tiene que entrar a $RAIZ. Sin eso, las pruebas de la raíz que ' +
    'leen con rutas relativas pasan o fallan según desde dónde se la lance, y ' +
    'un veredicto que depende del directorio del que lo llamaron no es un veredicto');

  // ANTES de la primera suite: ponerlo después dejaría la sección 1 corriendo
  // en el directorio de quien llamó, y el defecto volvería a medias.
  const iPrimera = g.indexOf('for z in America/Bogota');
  assert.ok(iPrimera > 0, 'no encontré el bucle de zonas horarias');
  assert.ok(iCd < iPrimera,
    'el cambio de directorio tiene que estar ANTES de la primera suite');
});

test('y las pruebas de la raíz que leen rutas relativas siguen existiendo', async () => {
  // El contrapeso. Si mañana ninguna prueba de la raíz leyera rutas relativas,
  // la prueba de arriba estaría defendiendo una línea que ya no hace falta, y
  // habría que decirlo en vez de dejarla puesta por costumbre.
  const t = await readFile('tests/deploy-htaccess.test.mjs', 'utf8');
  assert.match(t, /readFile\('\.cpanel\.yml'/,
    'si esta prueba pasa a leer con rutas absolutas, revise si el cd de la ' +
    'puerta sigue haciendo falta en vez de darlo por sentado');
});

test('GOS-373 · el ayudante del veredicto se resuelve ANTES del cd, y su ausencia aborta', async () => {
  // El defecto que esta prueba fija, y lo introdujo el arreglo de ARRIBA: el cd
  // a $RAIZ se agregó encima de una linea que cargaba el ayudante con una ruta
  // RELATIVA, asi que lanzando la puerta como `bash herramientas/puerta-de-calidad.sh`
  // desde `glv-connect/backend` el dirname valia «herramientas» y despues del cd
  // se resolvia contra la raiz, donde no existe. `correr_node_test` quedaba sin
  // definir y las etapas 2 y 3 se reportaban rojas por un motivo ajeno al codigo.
  //
  // Se mide el ORDEN, no que el texto este escrito, por la misma razon que la
  // prueba de arriba: una linea correcta puesta despues del cd no sirve de nada.
  const g = await readFile('glv-connect/backend/herramientas/puerta-de-calidad.sh', 'utf8');

  const mDir = /^HERRAMIENTAS="\$\(cd "\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)" && pwd\)"/m.exec(g);
  assert.ok(mDir, 'la puerta tiene que resolver su propia carpeta a ruta ABSOLUTA');
  const mCd = /^cd "\$RAIZ" \|\|/m.exec(g);
  assert.ok(mCd, 'no encontre el cd a $RAIZ');
  assert.ok(mDir.index < mCd.index,
    'la carpeta del guion tiene que quedar resuelta ANTES del cd: resolverla ' +
    'despues la vuelve relativa a la raiz, que es justo el defecto');

  // Y la carga tiene que usar esa variable, no volver al dirname relativo.
  const mSrc = /^\. "\$HERRAMIENTAS\/veredicto-node-test\.sh"/m.exec(g);
  assert.ok(mSrc, 'el ayudante se carga desde $HERRAMIENTAS, no desde un dirname relativo');
  assert.ok(mCd.index < mSrc.index, 'la carga va despues del cd, como estaba');

  // La ausencia del ayudante tiene que ABORTAR. Fallar cerrado por suerte no es
  // fallar cerrado: sin esta guarda, `set -u` no ve una funcion que falta.
  assert.match(g, /declare -F correr_node_test/,
    'la puerta tiene que comprobar que el ayudante DEFINIO la funcion, no solo que el archivo existe');
  assert.match(g, /PUERTA ROJA — falta el ayudante del veredicto/,
    'si el ayudante no esta, la puerta tiene que decirlo y abortar, no dar un veredicto a medias');
});

test('y el ayudante existe y define la funcion de verdad', async () => {
  // El contrapeso: las comprobaciones de arriba defienden una guarda. Esta mide
  // que lo que la guarda protege sigue estando, para que la guarda no quede
  // cuidando un archivo que ya nadie usa.
  const a = await readFile('glv-connect/backend/herramientas/veredicto-node-test.sh', 'utf8');
  assert.match(a, /^correr_node_test\(\)/m,
    'el ayudante tiene que seguir definiendo correr_node_test');
});

test('GOS-378 · un rojo de la suite nombra la prueba que fallo', async () => {
  // El defecto que fija: la etapa de las tres zonas se quedaba solo con los
  // conteos --`# pass N # fail M`-- y tiraba el resto, asi que un rojo informaba
  // que algo paso y nada mas. Eso costo cuatro rondas de busqueda a ciegas,
  // descartando diecisiete archivos de prueba uno por uno, para algo que la
  // propia salida sabia desde el primer segundo: el nombre lo tuvo que dar
  // GitHub, no la puerta.
  const g = await readFile('glv-connect/backend/herramientas/puerta-de-calidad.sh', 'utf8');

  // Se mide que la rama del ROJO imprima las lineas `not ok`, no que el texto
  // aparezca en alguna parte del archivo: una linea correcta fuera de esa rama
  // no se ejecutaria nunca, que es la misma leccion que las pruebas de arriba.
  const rama = /\*\)\s*\n\s*FALLAS=\$\(\(FALLAS \+ 1\)\)\n([\s\S]{0,400}?);;/m.exec(g);
  assert.ok(rama, 'no encontre la rama que marca el rojo de las tres zonas');
  assert.match(rama[1], /grep -E '\^not ok/,
    'la rama del rojo tiene que imprimir las pruebas que fallaron, no solo el conteo');

  // Y el conteo se conserva: es el veredicto. Si el detalle lo reemplazara, la
  // puerta dejaria de poder decir verde o rojo.
  assert.match(g, /grep -E '\^# \(pass\|fail\)'/,
    'el conteo de pass/fail sigue siendo lo que decide el veredicto');
});

test('GOS-393 · el registro de pruebas de la raiz coincide con la realidad', async () => {
  // El defecto que fija, y es el mismo patron que GOS-391 y GOS-392 encontraron
  // en otras guardas: el piso de la puerta se escribio cuando habia 12 pruebas
  // en la raiz. Al medirlo habia 27. Quince podian desaparecer y la puerta
  // seguia dando su piso por bueno, porque un piso que vale la mitad de la
  // realidad no detecta perder la mitad: solo detecta perderlo todo.
  //
  // Esta prueba es la otra mitad del trinquete. La puerta se pone roja si hay
  // MENOS de lo registrado; esta falla si hay MAS, para obligar a subir el
  // numero en el mismo commit que agrega la prueba. Sin ella, el registro se
  // queda atras otra vez y volvemos exactamente al defecto de origen.
  const g = await readFile('glv-connect/backend/herramientas/puerta-de-calidad.sh', 'utf8');
  const leer = (nombre) => {
    const m = new RegExp(`^${nombre}=(\\d+)`, 'm').exec(g);
    assert.ok(m, `la puerta tiene que declarar ${nombre}`);
    return Number(m[1]);
  };

  const archivos = (await readdir('tests')).filter(f => f.endsWith('.test.mjs'));
  const corridas = archivos.filter(f => !f.includes('browser')).length;

  assert.equal(leer('REGISTRO_TOTAL'), archivos.length,
    `la puerta registra ${leer('REGISTRO_TOTAL')} pruebas en la raiz y hay ${archivos.length}. ` +
    'Si se agregaron, suba el numero en la puerta; si se perdieron, averigue cuales ' +
    'antes de bajarlo.');
  assert.equal(leer('REGISTRO_CORRIDAS'), corridas,
    `la puerta registra ${leer('REGISTRO_CORRIDAS')} pruebas sin navegador y hay ${corridas}.`);
});
