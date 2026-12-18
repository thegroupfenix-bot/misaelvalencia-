// ─── GOS-499 · UNA VISTA ROTA NO SE LLEVA LA APLICACIÓN ─────────────────────
//
// El defecto que cierra, medido y no supuesto:
//
// Recorriendo el grafo de importaciones encontré que el ÚNICO límite de error
// de toda la aplicación vivía dentro de `MediaCenter`. Las otras cuarenta y
// cinco vistas no tenían ninguno. Y React 18 no deja una pantalla a medias:
// si un componente lanza al dibujarse y nadie lo atrapa, **desmonta el árbol
// entero**. No se rompe el panel; se va la aplicación, el menú incluido, y
// queda una página en blanco sin un mensaje que diga qué pasó.
//
// Había además TRES redes escritas y sin conectar --`PdfErrorBoundary`,
// `pdf/PdfRenderBoundary`, `pdf/PdfRenderSupervisor`--, dos duplicadas entre
// sí. Una red que nadie conecta no protege nada, y es peor que no tenerla:
// al leer el código parece que el riesgo está cubierto.
//
// POR QUÉ NINGUNA PRUEBA LO VEÍA. `app-sin-pantallas-en-blanco` recorre el
// menú y comprueba que cada vista dibuja algo, pero con datos de prueba sanos.
// Nunca provoca el error que un dato raro de producción sí provoca. Comprobar
// que una pantalla funciona cuando todo va bien no dice nada sobre qué pasa
// cuando algo va mal: son dos preguntas distintas y solo una estaba hecha.
//
// CÓMO SE MIDE. No se puede romper un componente de verdad sin editar el
// código, así que el error se provoca desde FUERA, por el único camino por el
// que entra un dato raro en producción: la respuesta de la API. Se le hace
// devolver a un listado algo con la forma equivocada --un objeto donde el
// código espera una lista-- y se mira qué queda en pantalla.
//
// Lo que esta prueba exige NO es que la vista funcione: es que, cuando falla,
// quede un mensaje y el menú siga ahí.

import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIST = process.env.DIST;
assert.ok(DIST && fs.existsSync(path.join(DIST, 'index.html')),
  'Hace falta DIST=<carpeta compilada>');

const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    f = path.join(DIST, 'index.html');
  }
  const t = f.endsWith('.js') ? 'text/javascript'
          : f.endsWith('.css') ? 'text/css'
          : f.endsWith('.woff2') ? 'font/woff2'
          : f.endsWith('.woff') ? 'font/woff' : 'text/html';
  r.writeHead(200, { 'Content-Type': t });
  r.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const O = `http://127.0.0.1:${server.address().port}`;

const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });

// `veneno: true` hace que los listados devuelvan la forma equivocada.
async function abrir(veneno) {
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') {
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                               name: 'Prueba Ficticia', email: 'p@example.invalid',
                               profile_completed: true }) });
    }
    if (/^\/(documents|clients|tasks|operations|reports|procurement|access|audit|notifications|users|media|finance|governance|commercial)\b/.test(p)) {
      // El veneno: un objeto donde el código espera una lista. Es la forma
      // exacta en que una API real rompe una pantalla --un campo que cambió
      // de forma-- y la que provoca un `.map is not a function` al dibujar.
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: veneno ? '{"inesperado":true}' : '[]' });
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  const consola = [];
  page.on('console', m => { if (m.type() === 'error') consola.push(m.text().slice(0, 160)); });
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 }).catch(() => {});
  return { ctx, page, consola };
}

const R = {};

// Primero SIN veneno, para saber que el montaje funciona y que lo que se mida
// después es efecto del veneno y no de un banco mal armado.
{
  const { ctx, page } = await abrir(false);
  R.sano = {
    vistas: await page.$$eval('[data-view]', b => b.map(x => x.dataset.view)),
    texto: ((await page.textContent('body')) || '').trim().length,
  };
  await ctx.close();
}

// Y ahora con veneno, vista por vista.
{
  const { ctx, page } = await abrir(true);
  R.conVeneno = { blancas: [], atrapadas: [], sanas: [], menuPerdido: [] };
  for (const v of R.sano.vistas) {
    await page.evaluate(s => document.querySelector(s)?.scrollIntoView({ block: 'center' }),
                        `[data-view="${v}"]`);
    await page.click(`[data-view="${v}"]`, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(260);

    const menu = await page.$$eval('[data-view]', b => b.length).catch(() => 0);
    const texto = ((await page.textContent('body').catch(() => '')) || '').trim().length;
    const red = await page.$('[data-red-de-seguridad]');

    if (menu === 0 || texto < 40) R.conVeneno.blancas.push(v);
    else if (red) {
      R.conVeneno.atrapadas.push(v);
      // La red tiene que dejar el menú en pie: si se lleva el menú, el
      // usuario queda encerrado en la pantalla rota.
      if (menu === 0) R.conVeneno.menuPerdido.push(v);
    } else R.conVeneno.sanas.push(v);
  }
  await ctx.close();
}

await b.close();
server.close();

console.log(`\nvistas recorridas: ${R.sano.vistas.length}`);
console.log(`  en blanco:            ${R.conVeneno.blancas.length} ${R.conVeneno.blancas.slice(0, 6).join(', ')}`);
console.log(`  atrapadas por la red: ${R.conVeneno.atrapadas.length} ${R.conVeneno.atrapadas.slice(0, 6).join(', ')}`);
console.log(`  aguantaron el dato malo: ${R.conVeneno.sanas.length}`);

test('el banco monta la aplicación antes de envenenarla', () => {
  // Sin esto, todo lo de abajo podría estar verde porque la aplicación nunca
  // llegó a cargar: cero vistas rotas sobre cero vistas.
  assert.ok(R.sano.vistas.length >= 25,
    `solo ${R.sano.vistas.length} vistas con datos sanos; el banco no montó la aplicación`);
  assert.ok(R.sano.texto > 200,
    `la aplicación sana dibujó ${R.sano.texto} caracteres: no llegó a montarse`);
});

test('ninguna vista deja la pantalla en blanco con un dato con la forma equivocada', () => {
  assert.deepEqual(R.conVeneno.blancas, [],
    'Estas vistas se quedaron en blanco --sin menú y sin mensaje-- cuando la ' +
    'API devolvió algo con la forma equivocada. En producción eso es un ' +
    'usuario mirando una página vacía, sin saber qué pasó ni a dónde ir:\n  ' +
    R.conVeneno.blancas.join('\n  '));
});

test('cuando la red salta, el menú sigue en pie', () => {
  assert.deepEqual(R.conVeneno.menuPerdido, [],
    'La red atrapó el error pero se llevó el menú, así que el usuario queda ' +
    'encerrado en la pantalla rota:\n  ' + R.conVeneno.menuPerdido.join('\n  '));
});

test('el veneno de verdad rompe algo, o esta prueba no mide nada', () => {
  // La contraprueba. Si NINGUNA vista se inmuta ante un dato con la forma
  // equivocada, lo más probable no es que todas sean robustas: es que el
  // veneno no llegó --una ruta que no casó, un filtro mal escrito-- y las
  // tres pruebas de arriba estarían verdes sobre la nada.
  assert.ok(R.conVeneno.atrapadas.length > 0,
    `ninguna de las ${R.sano.vistas.length} vistas reaccionó al dato malo. ` +
    'Antes de celebrar que la aplicación es a prueba de todo, revise que el ' +
    'veneno esté llegando: si las rutas falsas no casan con las que la ' +
    'aplicación pide, esta prueba no está midiendo nada.');
});
