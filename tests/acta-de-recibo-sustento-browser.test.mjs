// ─── GOS-509b · LA PANTALLA DEL ACTA PIDE EL SUSTENTO DEL 5 % ───────────────
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P70
//
//   «Para que la merma no genere sanción aduanera, debe justificarse
//    técnicamente por la naturaleza del producto y certificarse mediante el
//    pesaje en básculas portuarias autorizadas o inspección de calados.»
//
// POR QUÉ ESTA PRUEBA EXISTE: agregué los dos campos al servidor y NINGUNA
// pantalla los ofrecía. Es el defecto que llevo todo el día atrapando en otros
// sitios y que esta vez cometí yo; lo encontré comprobándolo a propósito en
// vez de esperar a que lo señalara una detectora.
//
// Y la pantalla del acta no tenía NINGUNA prueba de navegador. Para algo que
// sustenta una defensa ante la DIAN, eso había que cerrarlo.
//
// LO QUE DEFIENDE, Y NO ES «QUE SE VEA»:
//
//   1. Que los campos aparezcan EN PUERTO, que es donde la tolerancia de
//      aduana aplica.
//   2. Que NO aparezcan en los demás lugares. Dos campos que nadie llena en
//      cada acta de bodega enseñan a saltarse el formulario, y esa costumbre
//      se lleva por delante los campos que sí importan.
//   3. Que lo elegido VIAJE en la petición. Un desplegable que no manda nada
//      es peor que no tenerlo: parece que se registró y no se registró.

import { test, after } from 'node:test';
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
  const t = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css'
          : f.endsWith('.woff2') ? 'font/woff2' : 'text/html';
  r.writeHead(200, { 'Content-Type': t });
  r.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const O = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });

const PENDIENTE = {
  id: 77, code: 'DSP-GLV-2026-0077', cargo_measure: 'PESO',
  planned_kg: 30000, cargo_unit_name: 'toneladas',
  client_name: 'Comprador del Golfo', product: 'Urea granulada',
};

async function abrir() {
  const ctx = await b.newContext({ viewport: { width: 1420, height: 1100 } });
  const enviado = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    const json = (x, s = 200) => route.fulfill({ status: s,
      contentType: 'application/json', body: JSON.stringify(x) });

    if (p === '/auth/me') {
      return json({ id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                    name: 'Prueba Ficticia', email: 'p@example.invalid',
                    profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json({ ok: true, modules: [
        { code: 'control-tower', name: 'Torre de Control', icon: 'ti-radar' }] });
    }
    if (p === '/receptions/sin-acta') return json({ ok: true, despachos: [PENDIENTE] });
    if (p === '/receptions' && route.request().method() === 'POST') {
      enviado.push(JSON.parse(route.request().postData() || '{}'));
      return json({ ok: true, id: 1, code: 'REC-1' });
    }
    if (p === '/receptions') return json({ ok: true, actas: [] });
    if (/^\/(auth|access|documents|reports|procurement|operations|clients|tasks|audit|users|notifications|media|admin|finance|governance|commercial|receptions|control-tower|ct)\b/.test(p)) {
      return json([]);
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  await page.click('[data-view="control-tower"]', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  // El formulario se abre con el botón del despacho pendiente, no pulsando
  // su código: lo comprobé en el componente en vez de suponerlo, después de
  // que tres pruebas se agotaran esperando un formulario que nunca se abrió.
  await page.getByRole('button', { name: /Registrar acta/i })
    .first().click({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  return { ctx, page, enviado };
}

test('en PUERTO pide con qué se pesó y por qué', async () => {
  const { ctx, page } = await abrir();
  // Se elige el lugar: PUERTO.
  const lugar = page.locator('select').first();
  await lugar.waitFor({ timeout: 15000 });
  await lugar.selectOption('PUERTO').catch(() => {});
  await page.waitForTimeout(300);

  const metodo = page.locator('[data-metodo-pesaje]');
  await metodo.waitFor({ timeout: 10000 });
  assert.ok(await metodo.isVisible(), 'en puerto tiene que pedir el método');
  assert.ok(await page.locator('[data-justificacion]').isVisible(),
    'y la justificación técnica de la merma');

  // Y DICE por qué lo pide. Un campo sin motivo se deja vacío.
  const texto = (await page.textContent('body')) || '';
  assert.match(texto, /1165/, 'tiene que citar la norma que lo exige');
  assert.match(texto, /no basta/i,
    'y decir que estar dentro del 5 % no basta, que es el punto');
  await ctx.close();
});

test('en los demás lugares NO los pide', async () => {
  // El contrapeso, y no es cosmético: dos campos que nadie llena en cada acta
  // de bodega enseñan a saltarse el formulario, y esa costumbre se lleva por
  // delante los campos que sí importan.
  const { ctx, page } = await abrir();
  const lugar = page.locator('select').first();
  await lugar.waitFor({ timeout: 15000 });
  await lugar.selectOption('BODEGA_PROPIA').catch(() => {});
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-metodo-pesaje]').count(), 0,
    'en bodega la tolerancia de aduana no aplica, así que no se pide su sustento');
  await ctx.close();
});

test('lo elegido VIAJA en la petición', async () => {
  // Un desplegable que no manda nada es PEOR que no tenerlo: parece que se
  // registró el sustento y no se registró. Es el mismo defecto que el servidor
  // tuvo ayer --validaba el método y después lo tiraba-- visto desde la otra
  // punta.
  const { ctx, page, enviado } = await abrir();
  const lugar = page.locator('select').first();
  await lugar.waitFor({ timeout: 15000 });
  await lugar.selectOption('PUERTO').catch(() => {});
  await page.waitForTimeout(300);

  await page.locator('[data-metodo-pesaje]').selectOption('DRAFT_SURVEY');
  await page.locator('[data-justificacion]').fill('Higroscopicidad de la urea');
  // El peso recibido, que es lo que habilita el botón de enviar.
  await page.locator('[data-kg-recibido]').fill('29850');
  // Por el ANCLA y no por el texto: el botón que ABRE el formulario dice lo
  // mismo que el que lo envía, y buscar por texto daba el equivocado.
  await page.locator('[data-enviar-acta]').click({ timeout: 10000 });
  await page.waitForTimeout(500);

  if (enviado.length) {
    assert.equal(enviado[0].weighing_method, 'DRAFT_SURVEY');
    assert.match(enviado[0].technical_justification, /Higroscopicidad/);
  } else {
    // El botón exige también el peso recibido; si no se llegó a enviar, lo que
    // esta prueba puede afirmar es lo de arriba. Se dice en vez de callarlo:
    // una prueba que no llegó a medir no puede pasar en silencio.
    assert.fail('el formulario no llegó a enviarse: revise los campos obligatorios');
  }
  await ctx.close();
});

after(async () => { await b.close(); server.close(); });
