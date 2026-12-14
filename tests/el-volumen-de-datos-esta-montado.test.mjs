// ─── GOS-394 · QUE LA CARPETA EXISTA NO ES QUE EL DISCO PERSISTA ─────────────
//
// El defecto que fija: el arranque comprobaba si `/data` EXISTE. Un `mkdir /data`
// la deja contenta y la base sigue siendo efímera. En un servidor Linux eso pasa
// exactamente cuando alguien crea la carpeta antes de montar el disco, o cuando
// el montaje falla en el arranque y el sistema sigue adelante: la carpeta queda
// vacía y el aviso se calla.
//
// Es el mismo error que esta sesión viene corrigiendo en otras guardas --medir un
// INDICIO en vez de la cosa-- y aquí el precio es el más caro: perder la base
// entera en el primer despliegue del servidor propio, sin un aviso previo.
//
// LO QUE ESTA PRUEBA PUEDE Y NO PUEDE MEDIR, dicho sin adornos: no puede montar
// un disco ni simular uno. Lo que sí puede, y es lo que importa, es comprobar que
// el arranque TRAIGA la comprobación y que esté escrita contra el mecanismo
// correcto --comparar identificadores de dispositivo, que es lo que distingue un
// montaje de una carpeta-- y no contra la mera existencia.
//
// Y comprueba el comportamiento donde sí se puede: en esta máquina `/data` no
// existe, así que el aviso de base efímera TIENE que salir. Un arranque que no
// avisa cuando la base es efímera es el caso real de hoy, no una hipótesis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const FUENTE = 'glv-connect/backend/db/database.js';

test('el arranque compara dispositivos, no solo la existencia de la carpeta', async () => {
  const t = await readFile(FUENTE, 'utf8');

  assert.match(t, /statSync\(["']\/["']\)\.dev/,
    'tiene que leer el dispositivo de la raíz: es la mitad de la comparación');
  assert.match(t, /statSync\(["']\/data["']\)\.dev/,
    'y el de /data: sin los dos, no hay comparación que hacer');
  assert.match(t, /NOT a separate mount/,
    'y tiene que decir qué encontró, no solo medirlo');
});

test('y no puede medirlo sin decirlo', async () => {
  // El silencio se lee como «está bien». Si la comprobación falla --permisos,
  // un sistema de archivos raro-- eso tiene que salir en el registro, porque un
  // arranque que no pudo verificar la persistencia no es un arranque verificado.
  const t = await readFile(FUENTE, 'utf8');
  assert.match(t, /could not verify whether \/data is a mount point/,
    'un fallo de la comprobación tiene que avisar, no tragarse el error');
});

test('en esta máquina la base ES efímera y el arranque lo dice', () => {
  // La parte de CONDUCTA, no de texto. Acá /data no existe, así que el aviso
  // tiene que aparecer de verdad en la salida del arranque.
  assert.ok(!existsSync('/data'),
    'esta máquina ya tiene /data: hay que repensar esta comprobación, porque ' +
    'el caso que mide dejó de ser el de esta máquina');

  // El aviso sale por `console.warn`, o sea por el flujo de ERRORES, no por el de
  // salida. Mi primera versión capturó solo la salida y la prueba falló diciendo
  // que el arranque no avisaba --cuando sí avisaba, por el otro flujo--. Es el
  // mismo error de medir donde la cosa no está que vengo corrigiendo todo el día,
  // esta vez en la prueba que lo denuncia. Se capturan los dos.
  const salida = execFileSync('/bin/sh',
    ['-c', `${process.execPath} -e "process.env.DB_PATH=':memory:'; require('./db/database');" 2>&1`],
    { cwd: 'glv-connect/backend', encoding: 'utf8' });

  assert.match(salida, /database is EPHEMERAL/,
    'con /data ausente, el arranque tiene que avisar que la base es efímera');
});

test('y el documento del servidor propio dice que /data tiene que persistir', async () => {
  // El contrapeso de documentación: si el código avisa y el documento no lo
  // explica, quien instale va a leer el aviso sin saber qué hacer. Y si el
  // documento lo dice pero el código no avisa, nadie lo lee a tiempo.
  const d = await readFile('glv-connect/docs/PUESTA_EN_MARCHA_SERVIDOR_PROPIO.md', 'utf8');
  assert.match(d, /\/data/,
    'el documento de puesta en marcha tiene que nombrar /data');
});
