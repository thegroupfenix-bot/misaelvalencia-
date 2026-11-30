// Prueba de navegador (Chromium) del flujo de instalación PWA de index.html.
// Requiere: npm i --no-save playwright-core ; CHROME_PATH=/usr/bin/chromium
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const html = readFileSync(path.join(root, 'index.html'));
const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url.split('?')[0] === '/' ? html : ''); }).listen(0);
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
await t('móvil: botón dentro del menú; guía iOS Compartir → Agregar a pantalla de inicio (iPhone)', async () => {
  const p = await open({ ua: IPHONE, viewport: { width: 390, height: 800 }, touch: true });
  assert.ok(!(await vis(p, '#pwa-install-nav-btn')));
  await p.evaluate(() => document.getElementById('navHamburger').click()); // clic programático: en el sandbox sin red el nav desborda (preexistente)
  assert.ok(await vis(p, '#mobInstallBtn'));
  await p.click('#mobInstallBtn', { force: true });
  assert.ok(await vis(p, '#pwaGuideIOS'));
  const txt = await p.$eval('#pwaGuide', (e) => e.textContent);
  assert.ok(/Compartir/.test(txt) && /Agregar a pantalla de inicio/.test(txt));
  assert.ok(!(await vis(p, '#mobMenuOverlay')), 'el menú se cierra al abrir la guía');
});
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
  await p.evaluate(() => document.getElementById('navHamburger').click()); // clic programático: en el sandbox sin red el nav desborda (preexistente)
  assert.ok(!(await vis(p, '#mobInstallBtn')));
});

await browser.close(); server.close();
console.log(`OK ${results.length}/${results.length}`);
