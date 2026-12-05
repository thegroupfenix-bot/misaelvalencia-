// Prueba de navegador (Chromium) de la instalación PWA en registro-proveedores.html y registro-clientes.html.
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
  let u = decodeURIComponent(q.url.split('?')[0]);
  const f = path.join(root, u);
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
let base = '';
const PAGES = ['registro-proveedores', 'registro-clientes'];
const results = [];
const t = async (name, fn) => { await fn(); results.push(name); console.log('  PASS', name); };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });

for (const PAGE of PAGES) {
base = `http://127.0.0.1:${server.address().port}/${PAGE}.html`;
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

await t(PAGE + ': ' + 'HTML: sin modal, backdrop ni overlay a pantalla completa en CSS propio', async () => {
  const html = readFileSync(path.join(root, PAGE + '.html'), 'utf8');
  const pwaCss = html.slice(html.indexOf('PWA INSTALL ('), html.indexOf('END PWA INSTALL'));
  assert.ok(pwaCss.length > 100);
  assert.ok(!/position:\s*fixed/.test(pwaCss) && !/inset:\s*0/.test(pwaCss) && !/backdrop/i.test(pwaCss));
  assert.ok(!/role="dialog"|aria-modal/.test(html));
});

await t(PAGE + ': ' + 'escritorio: botón visible; clic sin prompt muestra guía no modal y cerrable', async () => {
  const p = await open();
  assert.ok(await vis(p, '#pwa-install-nav-btn'));
  assert.ok(!(await vis(p, '#navHamburger')));
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide') && await vis(p, '#pwaGuideGeneric'));
  assert.notEqual(await p.$eval('#pwaGuide', (e) => getComputedStyle(e).position), 'fixed');
  assert.equal(await p.evaluate(() => document.body.style.overflow), '');
  await p.click('#pwaGuideClose');
  assert.ok(!(await vis(p, '#pwaGuide')));
  await p.click('#pwa-install-nav-btn'); await p.keyboard.press('Escape');
  assert.ok(!(await vis(p, '#pwaGuide')));
});

await t(PAGE + ': ' + 'prompt nativo solo con clic; cancelar muestra guía; aceptar oculta botones', async () => {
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
  await t(`${PAGE}: móvil ${width}px: hamburguesa visible y tocable; panel acotado con botón; guía iOS`, async () => {
    const p = await open({ ua: IPHONE, viewport: { width, height: 800 }, touch: true });
    assert.ok(!(await vis(p, '#pwa-install-nav-btn')));
    const box = await p.$eval('#navHamburger', (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; });
    assert.ok(box.l >= 0 && box.r <= width && box.w >= 40 && box.h >= 40, JSON.stringify(box));
    assert.ok(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y).closest('#navHamburger') !== null, { x: (box.l + box.r) / 2, y: (box.t + box.b) / 2 }));
    await p.tap('#navHamburger');
    assert.ok(await vis(p, '#mobMenuOverlay') && await vis(p, '#mobInstallBtn'));
    const m = await p.$eval('#mobMenuOverlay', (e) => { const c = getComputedStyle(e), b = e.getBoundingClientRect(); return { pos: c.position, l: b.left, r: b.right, h: b.height }; });
    assert.notEqual(m.pos, 'fixed'); assert.ok(m.l >= 0 && m.r <= width && m.h < 800);
    await p.touchscreen.tap(8, 700);
    assert.ok(!(await vis(p, '#mobMenuOverlay')));
    await p.tap('#navHamburger'); await p.keyboard.press('Escape');
    assert.ok(!(await vis(p, '#mobMenuOverlay')));
    await p.tap('#navHamburger'); await p.tap('#mobInstallBtn');
    assert.ok(await vis(p, '#pwaGuideIOS'));
    const txt = await p.$eval('#pwaGuide', (e) => e.textContent);
    assert.ok(/Compartir/.test(txt) && /Agregar a pantalla de inicio/.test(txt) && /iPad/.test(txt));
    assert.ok(!(await vis(p, '#mobMenuOverlay')));
  });
}
await t(PAGE + ': ' + 'iPadOS en modo escritorio recibe la guía iOS; Mac real la genérica', async () => {
  const p = await open({ ua: IPAD_DESKTOP, touch: true }, "Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});Object.defineProperty(navigator,'platform',{get:()=>'MacIntel'});");
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuideIOS'));
  const m = await open({ ua: IPAD_DESKTOP }, "Object.defineProperty(navigator,'maxTouchPoints',{get:()=>0});");
  await m.click('#pwa-install-nav-btn');
  assert.ok(!(await vis(m, '#pwaGuideIOS')) && await vis(m, '#pwaGuideGeneric'));
});
await t(PAGE + ': ' + 'standalone oculta botones y guía; appinstalled también', async () => {
  const s = await open({}, "const mm=window.matchMedia.bind(window);window.matchMedia=(q)=>q.includes('standalone')?{matches:true,addEventListener(){},addListener(){}}:mm(q);");
  assert.ok(!(await vis(s, '#pwa-install-nav-btn')) && !(await vis(s, '#pwaGuide')));
  const p = await open();
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  await p.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert.ok(!(await vis(p, '#pwa-install-nav-btn')) && !(await vis(p, '#pwaGuide')) && !(await vis(p, '#mobInstallBtn')));
});
await t(PAGE + ': ' + 'sin overlay de pantalla completa en reposo ni con guía abierta', async () => {
  const p = await open();
  await p.click('#pwa-install-nav-btn');
  const cover = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const c = getComputedStyle(e); if (c.position !== 'fixed' || c.display === 'none') return false; const b = e.getBoundingClientRect(); return b.width >= innerWidth * 0.9 && b.height >= innerHeight * 0.9; }).map((e) => e.tagName + '.' + e.className));
  assert.deepEqual(cover, []);
});


await t(`${PAGE}: envío y verificación intactos con la guía abierta; sin modal`, async () => {
  const p = await open();
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  assert.ok(await p.evaluate(() => document.querySelectorAll('form, input, button[type="submit"], [onclick]').length > 0));
  assert.equal(await p.evaluate(() => document.body.style.overflow), '');
  assert.ok(await p.evaluate(() => document.querySelectorAll('[role="dialog"],[aria-modal="true"]').length === 0));
  assert.ok(await p.evaluate(() => !!document.querySelector('script[src*="glv-forms.js"]')));
});
}
await browser.close(); server.close();
console.log(`OK ${results.length}/${results.length}`);
