// Prueba de navegador (Chromium) de la instalación PWA en registro-clientes.html.
// Datos ficticios; el backend de GOS se simula con page.route (sin tráfico externo).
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
const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/registro-clientes.html`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const GLV = 'GLV-CL-2026-000001', GOOD = '123456';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';

async function open(opts = {}, init = '') {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 800 }, userAgent: opts.ua, hasTouch: opts.touch });
  const calls = [];
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('http://127.0.0.1')) return route.continue();
    const m = /\/registration\/(request-code|verify-code|resend-code)$/.exec(u);
    if (!m) return route.abort();
    const body = JSON.parse(route.request().postData() || '{}');
    calls.push(m[1]);
    const json = (status, out) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
    if (m[1] === 'request-code') return json(200, { ok: true, state: 'PENDING', email: 'f***@example.invalid', resend_at: new Date(Date.now() + 2000).toISOString() });
    if (m[1] === 'resend-code') return json(200, { ok: true, resent_at: new Date().toISOString(), resend_at: new Date(Date.now() + 60000).toISOString(), resends_remaining: 2 });
    if (String(body.code) === GOOD) return json(200, { ok: true, glv_code: GLV, registeredAt: new Date().toISOString() });
    return json(400, { ok: false, error: 'Código incorrecto.' });
  });
  const page = await ctx.newPage();
  await page.addInitScript(init);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.submitKYC === 'function');
  return { page, calls };
}
const vis = (p, sel) => p.locator(sel).isVisible();
const fire = (p, outcome) => p.evaluate((o) => {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  e.prompt = () => { window.__prompted = (window.__prompted || 0) + 1; };
  e.userChoice = Promise.resolve({ outcome: o });
  window.dispatchEvent(e);
}, outcome);
const fill = (p) => p.evaluate(() => {
  ['k_empresa', 'k_nit', 'k_pais', 'k_direccion', 'k_actividad', 'k_rep', 'k_cargo', 'k_tel', 'k_productos'].forEach((id) => { const e = document.getElementById(id); if (e) { if (e.tagName === 'SELECT') e.selectedIndex = Math.max(1, e.selectedIndex); else e.value = 'Dato ficticio'; } });
  document.getElementById('k_email').value = 'ficticio@example.invalid';
  const t = document.getElementById('k_tipo_comprador'); if (t.tagName === 'SELECT') t.selectedIndex = 1; else t.value = 'x';
  ['k_check1', 'k_check2', 'k_check3'].forEach((id) => { document.getElementById(id).checked = true; });
});
const layers = (p) => p.evaluate(() => {
  const out = [];
  for (const e of document.querySelectorAll('body *')) {
    const s = getComputedStyle(e); if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden') continue;
    const b = e.getBoundingClientRect();
    if (b.width >= innerWidth * 0.85 && b.height >= innerHeight * 0.85) out.push(e.id || e.tagName);
  }
  if (document.querySelector('dialog[open]') || document.querySelector(':modal')) out.push('modal');
  if (getComputedStyle(document.body).overflow === 'hidden' && document.body.style.overflow) out.push('scroll');
  if (getComputedStyle(document.documentElement).overflow === 'hidden') out.push('scroll-html');
  return out;
});
const results = [];
const t = async (name, fn) => { await fn(); results.push(name); console.log('  PASS', name); };

await t('HTML: manifiesto enlazado, SW registrado, CSS sin fixed/inset:0/backdrop, sin dialog', async () => {
  const html = readFileSync(path.join(root, 'registro-clientes.html'), 'utf8');
  assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"') && html.includes("register('/sw.js'"));
  const css = html.slice(html.indexOf('PWA INSTALL ('), html.indexOf('END PWA INSTALL'));
  assert.ok(css.length > 100 && !/position:\s*fixed/.test(css) && !/inset:\s*0/.test(css) && !/backdrop/i.test(css));
  assert.ok(!/role="dialog"|aria-modal|iosGuideBackdrop/.test(html));
  assert.ok(!/body\.style\.overflow\s*=\s*'hidden'/.test(html));
});

await t('escritorio: botón visible, hamburguesa oculta; clic sin prompt muestra guía genérica cerrable', async () => {
  const { page: p } = await open();
  assert.ok(await vis(p, '#pwa-install-nav-btn'));
  assert.ok(!(await vis(p, '#navHamburger')));
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide') && await vis(p, '#pwaGuideGeneric') && !(await vis(p, '#pwaGuideIOS')));
  assert.notEqual(await p.$eval('#pwaGuide', (e) => getComputedStyle(e).position), 'fixed');
  assert.deepEqual(await layers(p), []);
  await p.click('#pwaGuideClose');
  assert.ok(!(await vis(p, '#pwaGuide')));
  await p.click('#pwa-install-nav-btn'); await p.keyboard.press('Escape');
  assert.ok(!(await vis(p, '#pwaGuide')));
});

await t('prompt nativo solo al pulsar; cancelar muestra guía; aceptar oculta controles', async () => {
  const { page: p } = await open();
  await fire(p, 'dismissed');
  assert.equal(await p.evaluate(() => window.__prompted || 0), 0);
  await p.click('#pwa-install-nav-btn');
  assert.equal(await p.evaluate(() => window.__prompted), 1);
  await p.waitForSelector('#pwaGuide', { state: 'visible' });
  await fire(p, 'accepted');
  await p.click('#pwa-install-nav-btn');
  await p.waitForSelector('#pwa-install-nav-btn', { state: 'hidden' });
  assert.ok(!(await vis(p, '#pwaGuide')) && !(await vis(p, '#mobInstallBtn')));
});

for (const width of [320, 390]) {
  await t(`iPhone ${width}px: botón dentro del menú móvil, guía Safari, sin capas`, async () => {
    const { page: p } = await open({ ua: IPHONE, viewport: { width, height: 800 }, touch: true });
    assert.ok(!(await vis(p, '#pwa-install-nav-btn')));
    assert.ok(!(await vis(p, '#mobInstallBtn')));
    await p.tap('#navHamburger');
    assert.ok(await vis(p, '#mobInstallBtn'));
    assert.deepEqual(await layers(p), []);
    await p.tap('#mobInstallBtn');
    assert.ok(await vis(p, '#pwaGuide') && await vis(p, '#pwaGuideIOS') && !(await vis(p, '#pwaGuideGeneric')));
    assert.match(await p.textContent('#pwaGuideIOS'), /Safari/);
    assert.match(await p.textContent('#pwaGuideIOS'), /Compartir/);
    assert.ok(!(await vis(p, '#mobMenuOverlay')), 'el menú se cierra al instalar');
    assert.deepEqual(await layers(p), []);
    await p.tap('#pwaGuideClose');
    assert.ok(!(await vis(p, '#pwaGuide')));
  });
}

await t('iPadOS en modo escritorio recibe la guía Safari', async () => {
  const { page: p } = await open({ ua: IPAD_DESKTOP, touch: true }, "Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5})");
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuideIOS') && !(await vis(p, '#pwaGuideGeneric')));
});

await t('standalone oculta controles y guía; appinstalled también', async () => {
  const { page: s } = await open({}, "Object.defineProperty(navigator,'standalone',{get:()=>true})");
  assert.ok(!(await vis(s, '#pwa-install-nav-btn')) && !(await vis(s, '#pwaGuide')) && !(await vis(s, '#mobInstallBtn')));
  const { page: p } = await open();
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  await p.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert.ok(!(await vis(p, '#pwa-install-nav-btn')) && !(await vis(p, '#pwaGuide')) && !(await vis(p, '#mobInstallBtn')));
});

await t('envío y verificación con datos ficticios con la guía abierta; sin modal ni pantalla completa', async () => {
  const { page: p, calls } = await open();
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  await fill(p);
  await p.evaluate(() => { window.submitKYC(); });
  const panel = '[data-glv-verification]';
  await p.waitForSelector(panel, { timeout: 15000 });
  assert.ok(await vis(p, '#pwaGuide'), 'la guía sigue abierta durante la verificación');
  assert.deepEqual(await layers(p), []);
  await p.fill('#glv-verification-code', '000000');
  await p.click(`${panel} [data-verify]`);
  await p.waitForFunction((s) => /ncorrecto/.test(document.querySelector(s + ' [role=status]').textContent), panel);
  await p.fill('#glv-verification-code', GOOD);
  await p.click(`${panel} [data-verify]`);
  await p.waitForSelector('#kycSuccess.show', { timeout: 15000 });
  assert.match(await p.textContent('#cliCodeDisplay'), new RegExp(GLV));
  assert.ok(await vis(p, '#pwaGuide'));
  assert.deepEqual(await layers(p), []);
  assert.ok(calls.includes('request-code') && calls.filter((c) => c === 'verify-code').length === 2);
  await p.click('#pwaGuideClose');
  assert.ok(!(await vis(p, '#pwaGuide')));
});

await t('guía abierta no tapa los enlaces del encabezado ni cambia idioma', async () => {
  const { page: p } = await open();
  await p.click('#pwa-install-nav-btn');
  const ok = await p.evaluate(() => { const a = document.querySelector('a.ncta'); const b = a.getBoundingClientRect(); const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!e && !!e.closest('a.ncta'); });
  assert.ok(ok);
  await p.evaluate(() => setLang('en'));
  assert.match(await p.textContent('#pwa-install-nav-btn'), /Install GLV/);
});

await browser.close(); server.close();
console.log(`OK ${results.length}/${results.length}`);
