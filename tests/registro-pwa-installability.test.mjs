// Elegibilidad de instalación real (Chromium, contexto seguro localhost) de cotizacion, registro-proveedores y registro-clientes.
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
const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  const f = path.join(root, u);
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
const origin = `http://localhost:${server.address().port}`; // localhost = contexto seguro
const PAGES = ['cotizacion', 'registro-proveedores', 'registro-clientes'];
const t = async (name, fn) => { await fn(); console.log('  PASS', name); };
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
// Contexto persistente: los contextos de newContext() son incógnito y Chromium rechaza la instalación ('in-incognito').
const opts = { executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] };
const browser = { async newContext() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pwa-')); const ctx = await chromium.launchPersistentContext(dir, opts);
  const close = ctx.close.bind(ctx); ctx.close = async () => { await close(); rmSync(dir, { recursive: true, force: true }); }; return ctx; }, async close() {} };

await t('manifest servido: scope, start_url e iconos cubren Cotizaciones y las páginas de registro', async () => {
  const res = await fetch(origin + '/manifest.webmanifest');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /manifest\+json|json/);
  const m = await res.json();
  assert.equal(m.scope, '/');
  assert.equal(m.display, 'standalone');
  for (const p of PAGES) assert.ok(('/' + p).startsWith(m.scope), p + ' dentro del scope');
  for (const i of m.icons) assert.equal((await fetch(origin + i.src)).status, 200, i.src);
});

for (const PAGE of PAGES) {
  await t(PAGE + ': enlaza el manifiesto y registra /sw.js con scope /', () => {
    const html = readFileSync(path.join(root, PAGE + '.html'), 'utf8');
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(html, /register\("\/sw\.js", \{ scope: "\/" \}\)/);
  });
  await t(PAGE + ': Chromium la considera instalable (sin errores de instalabilidad)', async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${origin}/${PAGE}.html`, { waitUntil: 'load' });
    const manifestHref = await page.evaluate(() => document.querySelector('link[rel=manifest]')?.href);
    assert.equal(manifestHref, origin + '/manifest.webmanifest');
    assert.ok(await page.evaluate(() => window.isSecureContext));
    await page.evaluate(() => navigator.serviceWorker.ready);
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/')).scope);
    assert.equal(scope, origin + '/');
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Page.enable');
    let errs = [];
    for (let i = 0; i < 10; i++) {
      ({ installabilityErrors: errs } = await cdp.send('Page.getInstallabilityErrors'));
      if (!errs.length) break;
      await page.waitForTimeout(300);
    }
    assert.deepEqual(errs, [], 'errores de instalabilidad: ' + JSON.stringify(errs));
    const { url, manifest } = await cdp.send('Page.getAppManifest');
    assert.equal(url, origin + '/manifest.webmanifest');
    assert.equal(manifest.scope, origin + '/');
    assert.equal(manifest.startUrl, origin + '/');
    await ctx.close();
  });
  await t(PAGE + ': el SW no intercepta HTML ni POST de formularios (sin cambio de caché)', async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${origin}/${PAGE}.html`, { waitUntil: 'load' });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload({ waitUntil: 'load' });
    const cached = await page.evaluate(async () => {
      const out = [];
      for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(new URL(r.url).pathname);
      return out;
    });
    assert.ok(!cached.some((p) => p.endsWith('.html') || p.includes('registration') || p.includes('/services/glv-forms/')), JSON.stringify(cached));
    await ctx.close();
  });
}
await browser.close();
server.close();
console.log('OK registro-pwa-installability');
