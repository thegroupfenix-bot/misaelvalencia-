// ─── GOS-518/520 · EL FORMULARIO «ABRIR OPERACION» Y LA PWA, EN NAVEGADOR ────
//
// ModulePanels.jsx cambió (origen/destino pasan de texto libre a desplegable
// del catálogo) y no tenía evidencia de navegador. Esta prueba abre el
// formulario `AbrirOperacion` en escritorio (1440) y móvil (390) y comprueba:
//   · origen y destino cargan el catálogo, conservan «— sin definir —»,
//     ofrecen Venezuela y NO son campos de texto libre;
//   · en ese flujo no hay modal, backdrop ni overlay fixed de pantalla completa;
//   · el flujo de instalación PWA (index.html, donde viven los controles; el
//     SPA no declara ninguno) cumple el protocolo en escritorio y móvil.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST || '/tmp/glv-dist';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const serve = (dir, spa) => http.createServer((q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  let f = path.join(dir, u === '/' ? '/index.html' : u);
  const ok = f.startsWith(dir) && fs.existsSync(f) && fs.statSync(f).isFile();
  if (!ok) { if (!spa) { s.statusCode = 404; return s.end(''); } f = path.join(dir, 'index.html'); }
  s.writeHead(200, { 'Content-Type': T[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
const spa = serve(DIST, true), site = serve(root, false);
await Promise.all([spa, site].map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
const SPA = `http://127.0.0.1:${spa.address().port}`;
const SITE = `http://127.0.0.1:${site.address().port}/`;
const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
const json = (r, b) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
const PAISES = [
  { code: 'CO', name: 'Colombia', name_es: 'Colombia' },
  { code: 'QA', name: 'Qatar', name_es: 'Catar' },
  { code: 'VE', name: 'Venezuela', name_es: 'Venezuela' },
];
const t = async (name, fn) => { await fn(); console.log('PASS', name); };

// Capas a pantalla completa: fixed/absolute/sticky que cubren >=85 % del viewport.
const capas = (p) => p.evaluate(() => {
  const vw = innerWidth, vh = innerHeight;
  return [...document.querySelectorAll('body *')].filter((e) => {
    const c = getComputedStyle(e);
    if (!['fixed', 'sticky'].includes(c.position) || c.display === 'none' || c.visibility === 'hidden') return false;
    const b = e.getBoundingClientRect();
    return b.width >= vw * 0.85 && b.height >= vh * 0.85;
  }).map((e) => e.id || e.tagName);
});

for (const [nombre, vp] of [['escritorio', { width: 1440, height: 900 }], ['móvil', { width: 390, height: 800 }]]) {
  await t(`${nombre}: AbrirOperacion — catálogo, «sin definir», Venezuela, sin texto libre, sin overlay`, async () => {
    const ctx = await browser.newContext({ viewport: vp, hasTouch: nombre === 'móvil' });
    const posts = [];
    await ctx.route('**/*', async (r) => {
      const u = new URL(r.request().url()); if (u.origin !== SPA) return r.abort();
      const p = u.pathname;
      if (r.request().method() === 'POST') { posts.push(p); return json(r, { ok: true }); }
      if (p === '/auth/me') return json(r, { id: 1, username: 'p', role: 'SUPER_ADMIN', name: 'P', email: 'p@example.invalid', profile_completed: 1 });
      if (p === '/access/my-modules') return json(r, { modules: [{ code: 'dashboard', name: 'D', icon: 'ti-dashboard' }, { code: 'operations-spine', name: 'Expedientes', icon: 'ti-sitemap' }] });
      if (p === '/clients/catalog/countries') return json(r, PAISES);
      if (p === '/operations-spine/kinds') return json(r, { operation_kinds: ['EXPORT_MEAT', 'LIVESTOCK'] });
      if (p === '/operations-spine/overview') return json(r, { operations: [] });
      if (p.startsWith('/operations-spine')) return json(r, { operations: [], total: 0 });
      if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users)\b/.test(p)) return json(r, []);
      return r.continue();
    });
    const page = await ctx.newPage();
    await page.goto(SPA + '/', { waitUntil: 'domcontentloaded' });
    if (nombre === 'móvil') {
      // En móvil la navegación vive tras el menú; se abre por la vía real si existe.
      await page.waitForTimeout(800);
    }
    await page.waitForSelector('[data-view="operations-spine"]', { state: 'attached', timeout: 20000 });
    await page.evaluate(() => document.querySelector('[data-view="operations-spine"]').click());
    await page.getByRole('button', { name: 'Abrir', exact: true }).click();
    await page.waitForSelector('select[data-origen]');
    for (const sel of ['select[data-origen]', 'select[data-destino]']) {
      await page.waitForFunction((s) => document.querySelector(s).options.length > 2, sel);
      const o = await page.$eval(sel, (e) => ({ tag: e.tagName, opts: [...e.options].map((x) => [x.value, x.textContent.trim()]) }));
      assert.equal(o.tag, 'SELECT', `${sel} es desplegable, no texto libre`);
      assert.deepEqual(o.opts[0], ['', '— sin definir —'], 'conserva «sin definir» y es la primera');
      assert.ok(o.opts.some(([v, n]) => v === 'VE' && n === 'Venezuela'), 'permite Venezuela');
      assert.deepEqual(o.opts.slice(1).map((x) => x[0]), PAISES.map((p) => p.code), 'solo ofrece el catálogo');
      assert.ok(!(await page.$eval(sel, (e) => e.hasAttribute('list'))), 'sin datalist');
      // Texto libre rechazado: el desplegable no admite un valor ajeno al catálogo.
      assert.equal(await page.$eval(sel, (e) => { e.value = 'Katar'; return e.value; }), '', '«Katar» no se acepta');
      await page.selectOption(sel, 'VE');
      assert.equal(await page.$eval(sel, (e) => e.value), 'VE');
    }
    // No hay campo de texto para Origen/Destino.
    for (const l of ['Origen', 'Destino']) {
      const n = await page.evaluate((l) => [...document.querySelectorAll('label')].filter((x) => x.textContent.trim().startsWith(l)).flatMap((x) => [...x.querySelectorAll('input')]).length, l);
      assert.equal(n, 0, `${l} no tiene input de texto`);
    }
    assert.deepEqual(await capas(page), [], 'sin overlay de pantalla completa');
    assert.equal(await page.$('[role=dialog],[aria-modal=true],dialog[open]'), null, 'sin modal');
    assert.equal(await page.evaluate(() => document.body.style.overflow), '', 'scroll no bloqueado');
    assert.deepEqual(posts, [], 'nada se envía al elegir');
    await ctx.close();
  });
}

// ─── Instalación PWA (index.html) en escritorio y móvil ─────────────────────
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
const abrir = async (o = {}, init = '') => {
  const ctx = await browser.newContext({ viewport: o.vp || { width: 1280, height: 800 }, userAgent: o.ua, hasTouch: o.touch });
  await ctx.route(/^(?!http:\/\/127\.0\.0\.1)/, (r) => r.abort());
  const p = await ctx.newPage(); await p.addInitScript(init);
  await p.goto(SITE, { waitUntil: 'domcontentloaded' }); return p;
};
const vis = (p, s) => p.locator(s).isVisible();
const fire = (p, outcome) => p.evaluate((o) => {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  e.prompt = () => { window.__prompted = (window.__prompted || 0) + 1; };
  e.userChoice = Promise.resolve({ outcome: o }); window.dispatchEvent(e);
}, outcome);

await t('PWA escritorio: botón visible; sin prompt nativo → guía breve no bloqueante, sin overlay', async () => {
  const p = await abrir();
  assert.ok(await vis(p, '#pwa-install-nav-btn'));
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuide'));
  assert.notEqual(await p.$eval('#pwaGuide', (e) => getComputedStyle(e).position), 'fixed');
  assert.ok((await p.$eval('#pwaGuide', (e) => e.textContent.replace(/\s+/g, " ").trim().length)) < 900, 'guía breve');
  assert.equal(await p.$('#iosGuideBackdrop'), null);
  assert.deepEqual(await capas(p), []);
  assert.equal(await p.evaluate(() => document.body.style.overflow), '');
});
await t('PWA con beforeinstallprompt: prompt nativo solo por acción explícita', async () => {
  const p = await abrir();
  await fire(p, 'accepted');
  assert.equal(await p.evaluate(() => window.__prompted || 0), 0, 'no se dispara solo');
  await p.click('#pwa-install-nav-btn');
  assert.equal(await p.evaluate(() => window.__prompted), 1);
});
await t('PWA móvil: botón dentro del menú; instrucciones Safari iPhone; sin overlay', async () => {
  const p = await abrir({ ua: IPHONE, vp: { width: 390, height: 800 }, touch: true });
  assert.ok(!(await vis(p, '#pwa-install-nav-btn')), 'en móvil el botón de barra no se muestra');
  await p.tap('#navHamburger');
  assert.ok(await vis(p, '#mobInstallBtn'), 'botón dentro del menú móvil');
  await p.tap('#mobInstallBtn');
  assert.ok(await vis(p, '#pwaGuideIOS'));
  const txt = await p.$eval('#pwaGuide', (e) => e.textContent);
  assert.ok(/Compartir/.test(txt) && /Agregar a pantalla de inicio/.test(txt));
  assert.deepEqual(await capas(p), []);
});
await t('PWA iPad (iPadOS en modo escritorio): instrucciones Safari', async () => {
  const p = await abrir({ ua: IPAD, touch: true }, "Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5});Object.defineProperty(navigator,'platform',{get:()=>'MacIntel'});");
  await p.click('#pwa-install-nav-btn');
  assert.ok(await vis(p, '#pwaGuideIOS'));
});
await t('PWA instalada (standalone): ambos botones y guía ocultos, escritorio y móvil', async () => {
  const init = "const mm=window.matchMedia.bind(window);window.matchMedia=(q)=>q.includes('standalone')?{matches:true,addEventListener(){},addListener(){}}:mm(q);";
  for (const o of [{}, { ua: IPHONE, vp: { width: 390, height: 800 }, touch: true }]) {
    const p = await abrir(o, init);
    assert.ok(!(await vis(p, '#pwa-install-nav-btn')));
    if (o.touch) await p.tap('#navHamburger');
    assert.ok(!(await vis(p, '#mobInstallBtn')));
    assert.ok(!(await vis(p, '#pwaGuide')));
  }
});
await t('registro-clientes.html: controles presentes y sin capas a pantalla completa', async () => {
  const p = await abrir();
  await p.goto(SITE + 'registro-clientes.html', { waitUntil: 'domcontentloaded' });
  assert.ok(await p.evaluate(() => !!(document.querySelector('#pwa-install-nav-btn') && document.querySelector('#mobInstallBtn') && document.querySelector('#pwaGuide'))));
  assert.deepEqual(await capas(p), []);
  assert.equal(await p.$('#iosGuideBackdrop'), null);
});

await browser.close(); spa.close(); site.close();
console.log('OK abrir-operacion-pwa-browser');
