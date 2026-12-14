// ─── GOS-413 · CUATRO RESALTADOS QUE NUNCA SE PINTARON ──────────────────────
//
// Cuatro sitios escribian su fondo asi:
//
//     background: "color-mix(in srgb, var(--warn) 9%, transparent)"
//
// `--warn` NO EXISTE. Los tokens reales se llaman `--warn-fg` y `--warn-bg`. Y
// una variable sin definir dentro de un `color-mix`, SIN RESPALDO, no es un
// error visible: el valor entero queda invalido y el fondo computa a
// `rgba(0, 0, 0, 0)` --transparente--. COMPROBADO EN NAVEGADOR, no deducido del
// estandar.
//
// O sea: una fila marcada como pendiente se veia IGUAL que una normal. Un dia
// festivo en el calendario, una linea de acta con novedad, una orden de servicio
// cumplida. El resaltado no fallaba: simplemente no aparecia, y nadie lo nota
// porque no hay error en ningun sitio.
//
// Los cuatro pasan a `var(--warn-bg)` y `var(--ok-bg)`, que existen en los dos
// temas y son exactamente el tinte que esos sitios querian, sin mezcla.
//
// El quinto caso es el cartel de fallo compartido del kit: usaba
// `var(--danger, #b4232a)`, el mismo nombre inexistente pero CON respaldo, asi
// que se veia. Dos problemas igual: el respaldo es fijo y no voltea, y el dia
// que alguien defina `--danger` la tarjeta cambiaria sola.
//
// COMO APARECIO: persiguiendo un artefacto de mi propio medidor de contraste.
// Venia reportando un fondo como `rgb(1,1,1)` desde hacia cuatro ciclos y yo lo
// habia dejado «sin explicacion». La causa era mia --`color-mix` computa a
// `color(srgb 0.95 0.90 0.91)`, con canales de 0 a 1, y mi lector los trataba
// como 0-255-- y al ir a arreglarlo aparecio esto, que no es mio.
//
// LO QUE ESTA PRUEBA DEFIENDE: que ninguna variable de tema usada sin respaldo
// este sin definir. No mira si el COLOR es bonito ni si contrasta --para eso
// estan las otras dos-- sino algo mas basico: que la variable exista.
import { test } from 'node:test';
import assert from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';

const SRC = new URL('../glv-connect/frontend/src/', import.meta.url);

async function archivosJsx() {
  const out = [];
  for (const sub of ['components/', 'components/ui/']) {
    const d = await readdir(new URL(sub, SRC));
    out.push(...d.filter(f => f.endsWith('.jsx')).map(f => sub + f));
  }
  out.push('App.jsx');
  return out;
}

async function definidas() {
  // TODOS los sitios donde el proyecto define variables, no solo `theme.css`.
  // `index.html` define `--font-sans` y `--font-mono` en un bloque <style>, y mi
  // primera version no lo miraba: acusaba 24 usos legitimos. Tercera vez hoy que
  // un detector que no ve todo lo que deberia señala al inocente, y eso manda a
  // buscar al sitio equivocado, que cuesta tiempo real.
  const css = (await readFile(new URL('theme.css', SRC), 'utf8')) +
              (await readFile(new URL('../index.html', SRC), 'utf8'));
  // Lo que el tema DECLARA. Se lee del archivo, no de una lista escrita a mano:
  // una copia a mano se desfasa y entonces la prueba mide lo vieja que esta la
  // copia, que es el defecto que GOS-391 encontro.
  // NO solo al comienzo de linea: el tema agrupa tres tokens por linea
  // --`--ok-bg: ...;  --ok-fg: ...;  --ok-bd: ...;`-- y un patron anclado a `^`
  // solo ve el primero. Mi primera version hacia eso y acuso a `--danger-fg`,
  // que SI existe. Un detector que no ve la mitad de lo definido acusa a quien
  // no es, y eso manda a buscar al sitio equivocado.
  return new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map(m => m[1]));
}

// `var(--x)`, CON o SIN respaldo. La version anterior solo miraba las que no
// tenian respaldo, razonando que un respaldo es una decision deliberada. Eso era
// falso y lo delato medir: diez sitios usaban `var(--warn, #b26a00)` y nombres
// asi, con un respaldo que es un color FIJO del tema claro. Funcionan --por eso
// nadie los vio-- pero NO VOLTEAN: en modo oscuro daban de 2,54 a 4,04:1, y con
// el token correcto dan 10,25, 6,19 y 5,30. El respaldo no los salvaba, los
// escondia. Y el dia que alguien defina el nombre, cambian solos.
//
// Un respaldo sigue siendo legitimo cuando la variable EXISTE: ahi protege de un
// navegador viejo, que es para lo que esta.
const USO_DE_VAR = /var\(\s*(--[a-z0-9-]+)\s*[,)]/gi;

// Variables que NO vienen del tema: las define el propio componente en linea, o
// las pone el navegador. Se nombran una por una, porque una exencion por patron
// --«las que empiezan por x»-- deja entrar lo que nadie reviso.
const NO_SON_DEL_TEMA = new Set([]);

test('ninguna variable de tema usada esta sin definir, con respaldo o sin el', async () => {
  const def = await definidas();
  const malas = [];
  for (const rel of await archivosJsx()) {
    const t = await readFile(new URL(rel, SRC), 'utf8');
    const codigo = t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const vistas = new Set();
    for (const m of codigo.matchAll(USO_DE_VAR)) {
      const v = m[1];
      if (def.has(v) || NO_SON_DEL_TEMA.has(v) || vistas.has(v)) continue;
      // Puede definirla el propio archivo, en un estilo en linea.
      if (new RegExp(`${v}\\s*:`).test(codigo)) continue;
      vistas.add(v);
      malas.push(`${rel}: ${v}`);
    }
  }
  assert.deepEqual(malas, [],
    'estas variables no las define el tema. Sin respaldo el valor queda ' +
    'invalido en silencio --dentro de un `color-mix` el fondo computa ' +
    'transparente-- y CON respaldo es peor de ver: funciona, pero con un color ' +
    'fijo que no voltea con el tema:\n  ' + malas.join('\n  '));
});

test('y el tema define variables, o la comprobacion no mide nada', async () => {
  // El contrapeso. Si `theme.css` cambiara de sitio, el conjunto quedaria vacio
  // y la prueba de arriba acusaria a TODAS las variables --ruido-- o, con el
  // patron al reves, a ninguna. Se fija el piso por lo medido.
  const def = await definidas();
  assert.ok(def.size >= 40,
    `el tema define ${def.size} variables; se midieron 69 al escribir esto. ` +
    `O theme.css cambio de sitio, o el patron dejo de casar.`);
});

test('y hay usos de var() que revisar', async () => {
  let usos = 0;
  for (const rel of await archivosJsx()) {
    const t = await readFile(new URL(rel, SRC), 'utf8');
    usos += [...t.matchAll(USO_DE_VAR)].length;
  }
  assert.ok(usos >= 200,
    `solo ${usos} usos de var() sin respaldo; se midieron mas de 200 al ` +
    `escribir esto. La comprobacion de arriba no esta mirando lo que cree.`);
});
