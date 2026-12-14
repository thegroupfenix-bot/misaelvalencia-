// ─── GOS-392 · LA GUARDA SOLO CUBRIA LO QUE ALGUIEN RECORDO NOMBRAR ──────────
//
// El defecto que cierra, y es el mismo patron que GOS-391 encontro en las
// pruebas: la guarda de dialogos nativos de GOS-385 recorre una LISTA ESCRITA A
// MANO de cuatro vistas. Hay 81 componentes. Un `confirm` nuevo en cualquiera de
// los otros 77 pasa sin que nada avise.
//
// Medido al escribir esto: SEIS dialogos nativos vivos fuera de la lista.
//
//   CargoIntelligence.jsx      confirm
//   Ganaderia.jsx              window.prompt
//   ModulePanels.jsx           window.confirm + alert   (GOS-404, el ultimo)
//   OperationsLogistics.jsx    alert
//   App.jsx                    window.prompt      (en ClientDetailModal, muerto)
//
// Por que importan: un `confirm` o un `alert` nativo bloquea la pagina entera, y
// un `prompt` NO SE PUEDE PROBAR --no es parte del documento-- asi que una
// confirmacion hecha con `prompt` es un control que nadie puede verificar. En
// movil algunos navegadores directamente los suprimen: el control desaparece sin
// avisar a nadie.
//
// COMO FUNCIONA ESTA GUARDA, y por que no es la lista otra vez: recorre TODOS los
// componentes del directorio y compara contra una deuda nombrada. La deuda solo
// puede ENCOGER: un dialogo en un archivo que no este en la lista pone la prueba
// en rojo, y quitar uno de la lista sin quitarlo del codigo tambien. Lo que no
// puede es crecer en silencio, que es lo unico que la version anterior permitia.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

const DIR = 'glv-connect/frontend/src';
// GOS-403 · El patron distingue USAR de NOMBRAR, y me lo cobro un falso positivo
// propio que vivio tres informes: `CargoIntelligence.jsx` declara una funcion
// PROPIA llamada `confirm()` que habla con el servidor --no abre ningun cuadro--
// y mi patron la contaba como dialogo nativo.
//
// Lo que NO se hace: ignorar todo lo que se llame `confirm`. Si manana alguien
// declara una funcion propia con ese nombre y adentro llama al dialogo del
// navegador, ignorarla por el nombre dejaria pasar justo lo que esta guarda
// existe para atrapar.
//
// Lo que si: descartar las DECLARACIONES --`function confirm(`, `const confirm =`,
// `async confirm(`-- y contar solo las LLAMADAS. Y `window.confirm` cuenta
// siempre, exista o no una funcion propia, porque ahi no hay ambiguedad.
const DIALOGO_EXPLICITO = /\bwindow\s*\.\s*(?:confirm|prompt|alert)\s*\(/;
const DIALOGO_SUELTO    = /(?<![.\w$])(?:confirm|prompt|alert)\s*\(/;
const DECLARACION = /(?:^|\s)(?:async\s+)?function\s+(?:confirm|prompt|alert)\s*\(|(?:const|let|var)\s+(?:confirm|prompt|alert)\s*=/;

function usaDialogoNativo(codigo) {
  if (DIALOGO_EXPLICITO.test(codigo)) return true;
  // Linea por linea: una declaracion no es una llamada, y hay archivos que
  // tienen las dos cosas.
  for (const linea of codigo.split("\n")) {
    if (DECLARACION.test(linea)) continue;
    if (DIALOGO_SUELTO.test(linea)) return true;
  }
  return false;
}

// Deuda conocida, con su motivo. No es una exencion permanente: es el estado del
// dia que se midio, para que no crezca mientras se convierte.
// GOS-404 · La deuda llego a CERO. El ultimo era ModulePanels.jsx, con el
// `window.confirm` del restablecimiento de contingencia y el `alert` del rechazo
// de una autorizacion.
//
// El objeto vacio NO es una guarda apagada, y conviene decir por que: la primera
// prueba ahora exige que NINGUN componente use dialogos nativos --cualquiera
// nuevo sale rojo de inmediato-- y la tercera comprueba que la lista de archivos
// no quedo vacia, que es la unica forma de que las dos primeras den verde
// comparando nada contra nada.
const DEUDA = {};

async function archivos() {
  const comps = (await readdir(`${DIR}/components`))
    .filter(f => f.endsWith('.jsx')).map(f => `components/${f}`);
  return [...comps, 'App.jsx'];
}

async function conDialogo() {
  const out = [];
  for (const rel of await archivos()) {
    const t = await readFile(`${DIR}/${rel}`, 'utf8');
    // Se quitan los comentarios: una linea que EXPLICA que ya no hay `confirm`
    // no es un `confirm`. Sin esto, los comentarios de GOS-385 y GOS-387 --que
    // dicen «sin window.confirm»-- marcarian sus propios archivos.
    const codigo = t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (usaDialogoNativo(codigo)) out.push(rel);
  }
  return out.sort();
}

test('ningun dialogo nativo fuera de la deuda nombrada', async () => {
  const hallados = await conDialogo();
  const nuevos = hallados.filter(f => !(f in DEUDA));
  assert.deepEqual(nuevos, [],
    'estos archivos usan confirm, prompt o alert y no estan en la deuda. Un ' +
    'dialogo nativo bloquea la pagina entera, y un `prompt` no se puede probar ' +
    'en navegador, asi que una confirmacion hecha con uno es un control que ' +
    'nadie puede verificar:\n  ' + nuevos.join('\n  '));
});

test('y la deuda no nombra archivos que ya se limpiaron', async () => {
  // El contrapeso que hace que la deuda solo pueda encoger. Sin el, un archivo
  // ya convertido se quedaria en la lista para siempre, y la lista dejaria de
  // describir la realidad --que es como la guarda anterior se desfaso--.
  const hallados = new Set(await conDialogo());
  const sobran = Object.keys(DEUDA).filter(f => !hallados.has(f)).sort();
  assert.deepEqual(sobran, [],
    'estos ya no tienen dialogos nativos: quitelos de la DEUDA para que no ' +
    `vuelva a crecer por la puerta de atras: ${sobran.join(', ')}`);
});

test('y hay componentes que revisar', async () => {
  // Tercera vez que esta sesion pone este contrapeso, y por la misma razon: si
  // el directorio cambiara de sitio, las dos comprobaciones de arriba quedarian
  // en verde comparando listas vacias.
  const todos = await archivos();
  assert.ok(todos.length >= 50,
    `solo ${todos.length} componentes: la comparacion no esta midiendo lo que cree`);
});
