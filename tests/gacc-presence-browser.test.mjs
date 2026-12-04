// Navegador (Chromium): presencia GACC en portada, /pollo y /pollo-colombiano#china; idiomas, responsive, enlaces.
// Requiere: PLAYWRIGHT_CORE=<ruta a playwright-core> CHROME_PATH=/usr/bin/chromium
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
  let u = decodeURIComponent(q.url.split('?')[0]); if (u === '/') u = '/index.html'; else u = u.replace(/\/$/, '');
  let f = path.join(root, u); if (!existsSync(f) && existsSync(f + '.html')) f += '.html';
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const N = 'YA110000PDY110K805';
const widths = [1280, 390, 320];
const langs = ['es', 'en', 'pt-br', 'ar', 'zh'];
let n = 0;
const ok = (m) => { n++; console.log('ok -', m); };

async function page(w, url) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, hasTouch: w <= 768 });
  const p = await ctx.newPage();
  await p.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
  await p.goto(base + url, { waitUntil: 'domcontentloaded' });
  return { p, ctx };
}
const fontPx = (p, sel) => p.$eval(sel, (e) => parseFloat(getComputedStyle(e).fontSize));

for (const w of widths) {
  // Portada
  for (const l of langs) {
    const { p, ctx } = await page(w, '/');
    await p.evaluate((x) => setLang(x), l);
    const vis = await p.$$eval('#gacc [lang-' + l + ']', (els) => els.filter((e) => e.offsetParent).map((e) => e.textContent.trim()).filter(Boolean));
    assert.ok(vis.length >= 3, `portada ${l} ${w}: título, alcance y enlace visibles`);
    assert.ok(await p.isVisible('#gacc .gacc-id'));
    assert.match(await p.textContent('#gacc .gacc-id'), new RegExp(N));
    assert.ok(await fontPx(p, '#gacc .gacc-id') >= 17, 'número legible');
    assert.ok(await fontPx(p, '#gacc p:not(.gacc-id)') >= 15, 'texto legible');
    const box = await p.$eval('#gacc .gacc-id', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; });
    assert.ok(box[0] >= 0 && box[1] <= w, `número dentro del viewport ${w}`);
    await ctx.close();
  }
  ok(`portada ${w}px: 5 idiomas, número legible y dentro del viewport`);

  // Navegación: escritorio (enlace) o móvil (menú + toque real)
  {
    const { p, ctx } = await page(w, '/');
    if (w > 768) {
      assert.ok(await p.isVisible('.nav-links a.nav-gacc'));
      await Promise.all([p.waitForURL(/pollo-colombiano.*#china/), p.click('.nav-links a.nav-gacc')]);
    } else {
      await p.tap('#navHamburger');
      assert.ok(await p.isVisible('#mobMenuOverlay a.nav-gacc'));
      await Promise.all([p.waitForURL(/pollo-colombiano.*#china/), p.tap('#mobMenuOverlay a.nav-gacc')]);
    }
    assert.ok(await p.isVisible('#china .gacc-number'));
    assert.match(await p.textContent('#china .gacc-number'), new RegExp(N));
    await ctx.close();
    ok(`navegación ${w}px lleva al bloque #china`);
  }
  // Enlace del bloque de portada
  {
    const { p, ctx } = await page(w, '/');
    await Promise.all([p.waitForURL(/pollo-colombiano.*#china/), p.click('#gacc a')]);
    assert.ok(await p.isVisible('#china'));
    await ctx.close();
    ok(`enlace del bloque de portada ${w}px`);
  }
  // /pollo
  for (const l of ['es', 'en', 'pt', 'ar', 'zh']) {
    const { p, ctx } = await page(w, '/pollo');
    await p.selectOption('#language', l);
    const t = await p.textContent('#gacc [data-i18n=gaccT]');
    assert.ok(t.trim().length > 3);
    assert.match(await p.textContent('#gacc .gacc-id'), new RegExp(N));
    assert.ok(await p.isVisible('#gacc [data-i18n=gaccN]'));
    await Promise.all([p.waitForURL(/pollo-colombiano.*#china/), p.click('#gacc a')]);
    await ctx.close();
  }
  ok(`/pollo ${w}px: 5 idiomas y enlace a #china`);
  // Bloque China: alcance en 5 idiomas
  for (const l of langs) {
    const { p, ctx } = await page(w, '/pollo-colombiano');
    await p.evaluate((x) => { document.body.classList.remove(...[...document.body.classList].filter((c) => c.startsWith('lang-'))); document.body.classList.add('lang-' + x); }, l);
    const el = p.locator('#gacc-alcance [lang-' + l + ']');
    assert.ok((await el.textContent()).length > 40, `alcance ${l}`);
    await ctx.close();
  }
  ok(`#china ${w}px: alcance en 5 idiomas`);
    // /pollo-brasil
  for (const l of langs) {
    const { p, ctx } = await page(w, '/pollo-brasil');
    await p.selectOption('#agriLanguage', l);
    const vis = await p.$$eval('#gacc [lang-' + l + ']', (els) => els.filter((e) => e.offsetParent).map((e) => e.textContent.trim()).filter(Boolean));
    assert.ok(vis.length >= 3, `pollo-brasil ${l} ${w}`);
    assert.match(await p.textContent('#gacc .gacc-id'), new RegExp(N));
    assert.ok(await fontPx(p, '#gacc .gacc-id') >= 17, 'número legible');
    const box = await p.$eval('#gacc .gacc-id', (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; });
    assert.ok(box[0] >= 0 && box[1] <= w, `número dentro del viewport ${w}`);
    const pos = await p.evaluate(() => { const h = document.querySelector('.poultry-hero').getBoundingClientRect(), g = document.querySelector('#gacc').getBoundingClientRect(), c = document.querySelector('main > section.section.alt').getBoundingClientRect(); return [h.bottom, g.top, g.bottom, c.top]; });
    assert.ok(Math.abs(pos[1] - pos[0]) < 2 && pos[2] <= pos[3] + 1, 'GACC bajo el hero y antes del catálogo');
    await ctx.close();
  }
  {
    const { p, ctx } = await page(w, '/pollo-brasil');
    assert.ok(await p.isVisible('a.nav-gacc'));
    await p.click('a.nav-gacc');
    assert.match(p.url(), /#gacc$/);
    await Promise.all([p.waitForURL(/pollo-colombiano.*#china/), p.click('#gacc a')]);
    assert.ok(await p.isVisible('#china'));
    await ctx.close();
  }
  ok(`/pollo-brasil ${w}px: 5 idiomas, posición, ancla y enlace a #china`);
  // Portada: el bloque aparece al comenzar la visita (justo bajo el hero)
  {
    const { p, ctx } = await page(w, '/');
    const pos = await p.evaluate(() => [document.querySelector('.hero.home-production').getBoundingClientRect().bottom, document.querySelector('#gacc').getBoundingClientRect().top]);
    assert.ok(Math.abs(pos[1] - pos[0]) < 2, 'GACC inmediatamente bajo el hero');
    await ctx.close();
    ok(`portada ${w}px: GACC bajo el hero`);
  }
  // Sin overlay fijo de pantalla completa
  for (const u of ['/', '/pollo', '/pollo-colombiano', '/pollo-brasil']) {
    const { p, ctx } = await page(w, u);
    const bad = await p.evaluate(() => [...document.querySelectorAll('*')].filter((e) => { const s = getComputedStyle(e); if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden') return false; const r = e.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; }).map((e) => e.id || e.className));
    assert.deepEqual(bad, [], `${u} ${w}: sin capa fija a pantalla completa`);
    await ctx.close();
  }
  ok(`sin overlay de pantalla completa ${w}px`);
}
await browser.close(); server.close();
console.log(`# ${n} grupos ok`);
