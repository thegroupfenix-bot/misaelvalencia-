// Prueba de navegador (Chromium) del flujo de instalación PWA de index.html.
// Requiere: npm i --no-save playwright-core ; CHROME_PATH=/usr/bin/chromium
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
// Sirve los archivos reales del repositorio (CSS incluido); el tráfico externo (fuentes) se bloquea en el navegador.
const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0]); if (u === '/') u = '/index.html';
  const f = path.join(root, u);
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });

async function open(opts = {}, init = '') {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 800 }, userAgent: opts.ua, hasTouch: opts.touch });
  await ctx.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
  const page = await ctx.newPage();
  await page.addInitScript(init);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  return page;
}
const vis = (p, sel) => p.locator(sel).isVisible();
const fire = (p, outcome) => p.evaluate((o) => {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  e.prompt = () => { window.__prompted = (window.__prompted || 0) + 1; };
  e.userChoice = Promise.resolve({ outcome: o });
  window.dispatchEvent(e);
}, outcome);
const results = [];
const t = async (name, fn) => { await fn(); results.push(name); console.log('  PASS', name); };

await t('escritorio: botón visible sin beforeinstallprompt; clic muestra guía no modal y cerrable', async () => {
  const p = await open();
  assert.ok(await vis(p, '#pwa-install-nav-btn'));
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  const pos = await p.$eval('#pwaGuide', (e) => getComputedStyle(e).position);
  assert.notEqual(pos, 'fixed');
  assert.equal(await p.$('#iosGuideBackdrop'), null);
  // no bloquea: la página sigue interactiva (el hamburguesa/enlaces reciben clic)
  assert.equal(await p.evaluate(() => document.body.style.overflow), '');
  await p.click('#iosGuideClose');
  assert.ok(!(await vis(p, '#pwaGuide')));
  await p.click('#pwa-install-nav-btn'); await p.keyboard.press('Escape');
  assert.ok(!(await vis(p, '#pwaGuide')));
});

await t('prompt nativo solo con clic; cancelar muestra guía; aceptar oculta botones', async () => {
  const p = await open();
  await fire(p, 'dismissed');
  assert.equal(await p.evaluate(() => window.__prompted || 0), 0);
  await p.click('#pwa-install-nav-btn');
  assert.equal(await p.evaluate(() => window.__prompted), 1);
  await p.waitForSelector('#pwaGuide', { state: 'visible' });
  await fire(p, 'accepted');
  await p.click('#pwa-install-nav-btn');
  await p.waitForSelector('#pwa-install-nav-btn', { state: 'hidden' });
  assert.ok(!(await vis(p, '#pwaGuide')));
  assert.ok(!(await vis(p, '#mobInstallBtn')));
});

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
for (const width of [320, 390]) {
  await t(`móvil ${width}px: hamburguesa visible, toque real abre panel acotado sin overlay; instalar muestra guía iOS`, async () => {
    const p = await open({ ua: IPHONE, viewport: { width, height: 800 }, touch: true });
    assert.ok(!(await vis(p, '#pwa-install-nav-btn')));
    // Visible, dentro del viewport y no tapado por otro elemento
    const box = await p.$eval('#navHamburger', (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; });
    assert.ok(box.l >= 0 && box.r <= width && box.w >= 40 && box.h >= 40, `hamburguesa dentro del viewport ${JSON.stringify(box)}`);
    const top = await p.evaluate(({ x, y }) => document.elementFromPoint(x, y).closest('#navHamburger') !== null, { x: (box.l + box.r) / 2, y: (box.t + box.b) / 2 });
    assert.ok(top, 'la hamburguesa recibe el toque (no está tapada)');
    // Toque/clic real sobre el control visible (sin invocación programática)
    await p.tap('#navHamburger');
    assert.ok(await vis(p, '#mobMenuOverlay'));
    assert.equal(await p.getAttribute('#navHamburger', 'aria-expanded'), 'true');
    const m = await p.$eval('#mobMenuOverlay', (e) => { const c = getComputedStyle(e), b = e.getBoundingClientRect(); return { pos: c.position, bg: c.backgroundColor, l: b.left, r: b.right, h: b.height, role: e.getAttribute('role'), modal: e.getAttribute('aria-modal') }; });
    assert.ok(m.l >= 0 && m.r <= width, 'panel dentro del viewport');
    assert.ok(m.h < 800, 'panel acotado, no ocupa toda la pantalla');
    assert.notEqual(m.role, 'dialog'); assert.equal(m.modal, null);
    assert.equal(await p.evaluate(() => document.body.style.overflow), '', 'no se bloquea el scroll');
    // La página sigue interactiva: un toque fuera del panel lo cierra
    await p.touchscreen.tap(8, 700);
    assert.ok(!(await vis(p, '#mobMenuOverlay')));
    await p.tap('#navHamburger');
    await p.tap('#navHamburger');
    assert.ok(!(await vis(p, '#mobMenuOverlay')), 'segundo toque en la hamburguesa cierra');
    await p.tap('#navHamburger');
    await p.keyboard.press('Escape');
    assert.ok(!(await vis(p, '#mobMenuOverlay')));
    await p.tap('#navHamburger');
    await p.tap('#mobInstallBtn');
    assert.ok(await vis(p, '#pwaGuideIOS'));
    const txt = await p.$eval('#pwaGuide', (e) => e.textContent);
    assert.ok(/Compartir/.test(txt) && /Agregar a pantalla de inicio/.test(txt));
    assert.ok(!(await vis(p, '#mobMenuOverlay')), 'el menú se cierra al abrir la guía');
  });
}
await t('iPadOS en modo escritorio (Macintosh + táctil) recibe la guía iOS; Mac real la genérica', async () => {
  const p = await open({ ua: IPAD_DESKTOP, touch: true }, "Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});Object.defineProperty(navigator,'platform',{get:()=>'MacIntel'});");
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuideIOS'));
  const m = await open({ ua: IPAD_DESKTOP }, "Object.defineProperty(navigator,'maxTouchPoints',{get:()=>0});");
  await m.click('#pwa-install-nav-btn');
  assert.ok(!(await vis(m, '#pwaGuideIOS')) && await vis(m, '#pwaGuideGeneric'));
});
await t('modo standalone oculta botones y guía; appinstalled también', async () => {
  const s = await open({}, "const mm=window.matchMedia.bind(window);window.matchMedia=(q)=>q.includes('standalone')?{matches:true,addEventListener(){},addListener(){}}:mm(q);");
  assert.ok(!(await vis(s, '#pwa-install-nav-btn')));
  assert.ok(!(await vis(s, '#pwaGuide')));
  const p = await open();
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  await p.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert.ok(!(await vis(p, '#pwa-install-nav-btn')) && !(await vis(p, '#pwaGuide')));
  assert.ok(!(await vis(p, '#mobInstallBtn')));
});

await t('registro-clientes.html: controles de instalación presentes y sin capas a pantalla completa', async () => {
  const p = await open();
  await p.goto(base + 'registro-clientes.html', { waitUntil: 'domcontentloaded' });
  const r = await p.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const big = [...document.querySelectorAll('body *')].filter((e) => {
      const c = getComputedStyle(e); if (c.position !== 'fixed' || c.display === 'none' || c.visibility === 'hidden') return false;
      const b = e.getBoundingClientRect(); return b.width >= vw * 0.85 && b.height >= vh * 0.85;
    }).map((e) => e.id || e.tagName);
    const inline = [...document.querySelectorAll('[style]')].filter((e) => /position\s*:\s*fixed/.test(e.getAttribute('style')) && /inset\s*:\s*0/.test(e.getAttribute('style'))).length;
    return { big, inline, install: !!(document.querySelector('#pwa-install-nav-btn') && document.querySelector('#mobInstallBtn') && document.querySelector('#pwaGuide')), backdrop: !!document.querySelector('#iosGuideBackdrop'), overflow: document.body.style.overflow };
  });
  assert.deepEqual(r.big, []); assert.equal(r.inline, 0); assert.equal(r.install, true); assert.equal(r.backdrop, false); assert.equal(r.overflow, '');
});
await t('guía abierta no tapa WhatsApp: elementFromPoint lo devuelve', async () => {
  const p = await open();
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  const ok = await p.evaluate(() => {
    const a = document.querySelector('a.wa-btn'); if (!a) return false;
    const b = a.getBoundingClientRect(); if (!b.width) return false;
    const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return !!e && !!e.closest('a.wa-btn') && getComputedStyle(a).pointerEvents !== 'none';
  });
  assert.ok(ok);
});

await browser.close(); server.close();
console.log(`OK ${results.length}/${results.length}`);
