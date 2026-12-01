// Prueba de navegador: cotización del catálogo en cotizacion.html como panel en la página (HTML/JS reales).
// Apps Script simulado con page.route; sin tráfico externo; datos ficticios.
// Requiere: playwright-core ; CHROME_PATH=/usr/bin/chromium
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/cotizacion.html`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const GLV = 'GLV-COT-2026-000001', GOOD = '123456';
const panel = '[data-glv-verification]';

async function open(viewport) {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
  const calls = [], bodies = [], gates = {};
  await ctx.route('**/*', async (route) => {
    const u = route.request().url();
    if (u.startsWith('http://127.0.0.1')) return route.continue();
    if (u.startsWith('https://script.google.com/')) {
      const req = route.request();
      const h = { 'access-control-allow-origin': '*' };
      if (req.method() === 'GET') return route.fulfill({ contentType: 'application/json', headers: h, body: JSON.stringify({ ok: true, origin: new URL(u).searchParams.get('origin'), channel: new URL(u).searchParams.get('channel'), issued: Date.now() - 5000, signature: 'sim' }) });
      const body = JSON.parse(req.postData() || '{}');
      calls.push(body.action || 'submit'); bodies.push(body);
      const g = gates[body.action || 'submit']; if (g) await g.promise; // respuesta demorada
      let out;
      if (!body.action) out = { ok: true, state: 'PENDIENTE', resendAt: new Date(Date.now() + 2000).toISOString() };
      else if (body.verificationCode === GOOD) out = { ok: true, code: GLV, mailStatus: 'SENT', registeredAt: new Date().toISOString() };
      else out = { ok: false, error: 'INVALID_CODE' };
      return route.fulfill({ contentType: 'application/json', headers: h, body: JSON.stringify(out) });
    }
    return route.abort();
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.GLVForms && window.buildCatalog);
  await page.evaluate(() => { document.querySelectorAll('.stab').forEach((b) => { if (/catalogo/.test(b.getAttribute('onclick') || '')) b.click(); }); });
  await page.waitForSelector('.prod-btn-form', { state: 'visible' });
  return { page, ctx, calls, bodies, gates };
}

async function layers(page) {
  return page.evaluate(() => {
    const out = [];
    if (document.querySelector('dialog') || document.querySelector(':modal')) out.push('dialog/modal');
    if (getComputedStyle(document.body).overflow === 'hidden' || getComputedStyle(document.documentElement).overflow === 'hidden') out.push('scroll bloqueado');
    const q = document.getElementById('quoteModal'), cs = getComputedStyle(q);
    if (cs.position === 'fixed' || cs.position === 'absolute') out.push('panel ' + cs.position);
    for (const e of document.querySelectorAll('body *')) {
      const s = getComputedStyle(e); if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden') continue;
      const b = e.getBoundingClientRect();
      if (b.width >= innerWidth - 0.5 && b.height >= innerHeight - 0.5 && s.backgroundColor !== 'rgba(0, 0, 0, 0)') out.push('capa fija: ' + (e.id || e.className));
    }
    return out;
  });
}

function gate(gates, key) { let release; const promise = new Promise((r) => { release = r; }); gates[key] = { promise, release: () => { delete gates[key]; release(); } }; return gates[key]; }
const fillA = async (page, tag) => { await page.fill('#m_n', 'Ana ' + tag); await page.fill('#m_e', 'Empresa ' + tag); await page.fill('#m_em', 'ficticio@example.invalid'); await page.fill('#m_d', 'Destino ' + tag); };
const statusText = (page) => page.evaluate(() => (document.querySelector('#quoteModal [data-glv-status]')?.textContent || '').trim());
const visible = (page) => page.locator(panel).count();

// A→B con respuestas demoradas: no se mezclan datos ni códigos y no queda verificación huérfana.
async function contextSwitch(vp) {
  const name = `${vp.width}px contexto`;
  const { page, ctx, calls, bodies, gates } = await open(vp);
  const prods = await page.evaluate(() => Array.from(document.querySelectorAll('.prod-btn-form')).slice(0, 2).map((b) => b.getAttribute('onclick').match(/openModal\('(.*)'\)/)[1]));
  const [A, B] = prods; assert.notEqual(A, B);
  const openProd = async (n) => { await page.evaluate((x) => openModal(x), n); };
  const send = () => page.click('#quoteModal .bg');

  // 1) Cambio de A a B mientras llega la respuesta del envío: no aparece verificación ajena.
  await openProd(A); await fillA(page, 'A'); let g = gate(gates, 'submit'); await send();
  await page.waitForFunction(() => document.querySelector('#quoteModal .bg').disabled);
  await openProd(B);
  assert.equal(await page.inputValue('#m_n'), '', name + ': datos de A limpiados al abrir B');
  g.release(); await page.waitForTimeout(600);
  assert.equal(await visible(page), 0, name + ': sin verificación de A tras cambiar a B');
  assert.equal(await statusText(page), '', name + ': el estado de B no muestra nada de A tras la respuesta demorada');
  assert.equal(await page.evaluate(() => window.__opened.length), 0);
  assert.deepEqual(await layers(page), []);

  // 2) Verificación de A visible y se abre B: se retira; B no hereda código ni datos.
  await page.evaluate(() => closeModal());
  await openProd(A); await fillA(page, 'A'); await send();
  await page.waitForSelector(panel, { timeout: 15000 });
  await openProd(B);
  assert.equal(await visible(page), 0, name + ': la verificación de A se retira al abrir B');
  assert.equal(await page.locator('#quoteModal').isVisible(), true);
  assert.equal((await page.textContent('#mProd')).trim(), B);

  // 3) Cerrar el panel no deja verificación huérfana.
  await fillA(page, 'B'); await send(); await page.waitForSelector(panel, { timeout: 15000 });
  await page.click('#quoteModal .modal-close');
  assert.equal(await visible(page), 0, name + ': cerrar retira la verificación');

  // 4) Verificación de A con respuesta demorada y cambio a B: el WhatsApp lleva SOLO datos de A y su GLV.
  await openProd(A); await fillA(page, 'A'); await send(); await page.waitForSelector(panel, { timeout: 15000 });
  await page.fill('#glv-verification-code', GOOD);
  g = gate(gates, 'verify'); await page.click(`${panel} button[type=submit]`);
  await page.waitForFunction(() => document.querySelector(`${'[data-glv-verification]'} button[type=submit]`)?.disabled);
  await openProd(B); await fillA(page, 'B');
  g.release();
  await page.waitForFunction(() => window.__opened.length > 0, null, { timeout: 15000 });
  const url = decodeURIComponent(await page.evaluate(() => window.__opened[0]));
  assert.ok(url.includes(GLV) && url.includes(A) && url.includes('Ana A') && url.includes('Empresa A'), name + ': mensaje con producto y datos de A');
  assert.ok(!url.includes(B) && !url.includes('Ana B') && !url.includes('Empresa B'), name + ': sin datos de B en el mensaje de A');
  assert.equal(await page.inputValue('#m_n'), 'Ana B', name + ': los datos de B siguen intactos');
  assert.equal(await statusText(page), '', name + ': el estado visible de B no contiene el GLV de A tras la verificación demorada');
  assert.ok(!(await page.textContent('#quoteModal')).includes(GLV), name + ': el GLV de A no aparece en el panel de B');
  await page.evaluate(() => closeModal()); await openProd(B);
  assert.equal(await statusText(page), '', name + ': al reabrir, sin estado de A');
  assert.ok(!(await page.textContent('#quoteModal')).includes(GLV));
  assert.equal(await visible(page), 0);
  assert.deepEqual(await layers(page), []);
  await page.evaluate(() => scrollBy(0, 200)); assert.ok(await page.evaluate(() => scrollY) > 0, name + ': página desplazable');

  // 5) Respuesta tardía de revisión (con código) y de error durante el envío de A: no escribe en B ni reaparece al reabrir.
  for (const mode of ['review', 'error']) {
    await page.evaluate(() => closeModal());
    await openProd(A); await fillA(page, 'A'); g = gate(gates, 'submit');
    await page.route('https://script.google.com/macros/**', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await g.promise;
      const h = { 'access-control-allow-origin': '*' };
      return route.fulfill({ contentType: 'application/json', headers: h, body: JSON.stringify(mode === 'review' ? { ok: true, code: GLV, mailStatus: 'FAILED' } : { ok: false }) });
    });
    await send(); await page.waitForFunction(() => document.querySelector('#quoteModal .bg').disabled);
    await openProd(B); await fillA(page, 'B');
    g.release(); await page.waitForTimeout(800);
    assert.equal(await statusText(page), '', name + ': respuesta tardía (' + mode + ') de A no escribe en B');
    assert.ok(!(await page.textContent('#quoteModal')).includes(GLV));
    await page.evaluate(() => closeModal()); await openProd(B);
    assert.equal(await statusText(page), '', name + ': tras reabrir no reaparece (' + mode + ')');
    await page.unroute('https://script.google.com/macros/**');
  }
  assert.deepEqual(await layers(page), []);
  await ctx.close(); console.log('  PASS cambio A→B con respuestas demoradas a ' + vp.width + 'px');
}

const results = [];
for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
  const name = `${vp.width}px`;
  const { page, ctx, calls, bodies } = await open(vp);
  const btn = page.locator('.prod-btn-form').first();
  const product = await page.evaluate(() => { const b = document.querySelector('.prod-btn-form'); return b.getAttribute('onclick').match(/openModal\('(.*)'\)/)[1]; });
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  assert.ok(await page.locator('#quoteModal.show').isVisible(), name + ': panel visible');
  assert.equal((await page.textContent('#mProd')).trim(), product, name + ': producto seleccionado');
  assert.deepEqual(await layers(page), [], name + ': sin capa de pantalla completa');
  // Fuera del panel la página es interactiva (sin captura de foco) y desplazable.
  await page.focus('#gn_e').catch(() => {});
  const y0 = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, 400); await page.waitForTimeout(150);
  await page.evaluate(() => scrollBy(0, 300));
  assert.notEqual(await page.evaluate(() => scrollY), y0, name + ': la página se desplaza');
  // Validación: sin datos no se envía
  await page.locator('#quoteModal').scrollIntoViewIfNeeded();
  await page.click('#quoteModal .bb.wa-green');
  await page.waitForTimeout(300);
  assert.equal(calls.length, 0, name + ': la validación impide el envío vacío');
  assert.equal(await page.locator(panel).count(), 0);
  // Datos ficticios y envío
  await page.fill('#m_n', 'Ana Prueba'); await page.fill('#m_e', 'Empresa Ficticia SAS');
  await page.fill('#m_em', 'ficticio@example.invalid'); await page.fill('#m_d', 'Chile · 1 FCL');
  // Cerrar y reabrir el mismo producto conserva los datos
  await page.click('#quoteModal .modal-close');
  assert.ok(!(await page.locator('#quoteModal').isVisible()), name + ': panel cerrado');
  assert.deepEqual(await layers(page), []);
  await btn.scrollIntoViewIfNeeded(); await btn.click();
  assert.equal(await page.inputValue('#m_n'), 'Ana Prueba', name + ': datos conservados');
  await page.click('#quoteModal .bg');
  await page.waitForSelector(panel, { timeout: 15000 });
  assert.deepEqual(await layers(page), [], name + ': sin capa en verificación');
  await page.fill('#glv-verification-code', GOOD);
  await page.click(`${panel} button[type=submit]`);
  await page.waitForFunction(() => window.__opened.length > 0, null, { timeout: 15000 });
  const url = await page.evaluate(() => window.__opened[0]);
  assert.ok(url.includes(encodeURIComponent(GLV)), name + ': confirmación con número GLV');
  assert.ok(url.includes(encodeURIComponent(product)), name + ': producto en el mensaje');
  assert.ok(bodies.some((b) => JSON.stringify(b).includes(product)), name + ': producto enviado a Apps Script');
  assert.deepEqual(await layers(page), [], name + ': sin capa tras confirmar');
  // Volver al catálogo: cerrar con Escape y seguir interactivo
  await page.keyboard.press('Escape');
  assert.ok(!(await page.locator('#quoteModal').isVisible()), name + ': Escape cierra el panel');
  await page.evaluate(() => scrollTo(0, 0));
  await page.evaluate(() => scrollBy(0, 200));
  assert.ok(await page.evaluate(() => scrollY) > 0, name + ': página desplazable tras cerrar');
  await ctx.close();
  results.push(name); console.log('  PASS cotización del catálogo en panel a ' + name);
}
for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) await contextSwitch(vp);
await browser.close(); server.close();
console.log('OK', results.length, 'viewports');
