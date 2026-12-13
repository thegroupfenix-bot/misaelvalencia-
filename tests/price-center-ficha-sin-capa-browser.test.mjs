// Centro de Precios: abrir una ficha desde la lista la muestra EN LA PÁGINA (sin
// position:fixed+inset:0, sin fondo oscuro, sin dialog/aria-modal), con cierre accesible,
// acciones de administrador y copia de precios de referencia. Mide estilos CALCULADOS en los
// elementos internos (la comprobación estática no ve estilos condicionales). API SIMULADA, datos FICTICIOS.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/price-center-ficha-sin-capa-browser.test.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const DIST = process.env.DIST || '/tmp/glv-dist';
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
let fallas = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fallas++; };
const PRODUCTOS = [
  { id: 1, name_es: 'Producto Ficticio Uno', name_en: 'Fictitious One', category_slug: 'prueba', fob_price: 1.5, cif_price: 2.5, availability: 'available', price_updated_at: new Date().toISOString(), origin_countries: ['CO'], incoterms: ['FOB'] },
  { id: 2, name_es: 'Producto Ficticio Dos', name_en: 'Fictitious Two', category_slug: 'prueba', fob_price: 3, cif_price: 4, availability: 'seasonal', price_updated_at: new Date().toISOString(), origin_countries: ['CO'], incoterms: ['CIF'] },
];

async function abrir(viewport, role) {
  const ctx = await browser.newContext({ viewport });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return json(route, { id: 1, username: 'prueba', role, name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 });
    if (p === '/access/my-modules') return json(route, { modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' }, { code: 'price-center', name: 'Price Center', icon: 'ti-database' }] });
    if (p === '/price-center/products') return json(route, PRODUCTOS);
    if (p === '/price-center/categories') return json(route, [{ id: 1, slug: 'prueba', name_es: 'Prueba', name_en: 'Test' }]);
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users|price-center)\b/.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view="price-center"]', { timeout: 20000 });
  await page.evaluate(() => document.querySelector('[data-view="price-center"]').scrollIntoView({ block: 'center' }));
  await page.click('[data-view="price-center"]');
  await page.getByText('Producto Ficticio Uno').first().waitFor({ timeout: 10000 });
  return { page, ctx, errores };
}

// Estilos calculados de la ficha y de TODOS sus elementos internos, más cualquier capa en el documento.
const medir = (page) => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight, mal = [];
  if (document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')) mal.push('dialog/aria-modal');
  const ficha = document.querySelector('[data-detalle-producto]');
  if (!ficha) return { existe: false, mal };
  const nodos = [ficha, ...ficha.querySelectorAll('*'), ...(ficha.closest('[data-panel-en-linea]') ? [ficha.closest('[data-panel-en-linea]')] : [])];
  for (const el of nodos) {
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') mal.push(`${el.tagName} position:fixed`);
    if (cs.position === 'fixed' && cs.top === '0px' && cs.left === '0px') mal.push(`${el.tagName} inset:0`);
  }
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height >= 0.85 * vw * vh) mal.push(`${el.tagName} fixed ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  const r = ficha.getBoundingClientRect();
  return { existe: true, mal, visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh, anchoOk: r.width <= vw + 1 };
});

for (const [nombre, viewport] of [['escritorio 1440', { width: 1440, height: 900 }], ['móvil 390', { width: 390, height: 844 }]]) {
  for (const role of ['SUPER_ADMIN', 'AGENTE']) {
    const tag = `${nombre} ${role}`;
    const { page, ctx, errores } = await abrir(viewport, role);
    try {
      check(await page.locator('[data-detalle-producto]').count() === 0, `${tag}: la lista se ve sin ficha abierta`);
      await page.getByText('Producto Ficticio Uno').first().click();
      await page.waitForSelector('[data-detalle-producto]', { timeout: 5000 });
      const m = await medir(page);
      check(m.existe && m.visible && m.anchoOk, `${tag}: la ficha se abre a la vista ${JSON.stringify(m)}`);
      check(m.mal.length === 0, `${tag}: estilos calculados sin capa (fixed/inset:0/dialog) ${JSON.stringify(m.mal)}`);
      const cierre = page.locator('[data-cerrar-detalle]');
      check(await cierre.getAttribute('aria-label') === 'Cerrar ficha del producto', `${tag}: cierre accesible con nombre`);
      check(await page.getByText('SOLO REFERENCIA').count() === 1, `${tag}: aviso de precios de referencia conservado`);
      const admin = role === 'SUPER_ADMIN';
      const acciones = await page.locator('[data-detalle-producto]').getByRole('button', { name: /Editar|Duplicar|Historial|Archivar/ }).count();
      check(admin ? acciones === 4 : acciones === 0, `${tag}: acciones de administrador ${admin ? 'presentes' : 'ausentes'} (${acciones})`);
      await cierre.click();
      await page.waitForFunction(() => !document.querySelector('[data-detalle-producto]'), null, { timeout: 5000 });
      check(await page.getByText('Producto Ficticio Dos').first().isVisible(), `${tag}: al cerrar vuelve a la lista`);
      check(errores.length === 0, `${tag}: sin errores de JavaScript ${JSON.stringify(errores)}`);
    } catch (e) { check(false, `${tag}: ${String(e.message).split('\n')[0]}`); }
    finally { await ctx.close(); }
  }
}

// Guarda estática, incluidos los estilos CONDICIONALES (position: cond ? "fixed" : ...).
const t = fs.readFileSync('glv-connect/frontend/src/components/PriceCenterView.jsx', 'utf8');
check(!/position:\s*[^,}]*["']fixed["']/.test(t), 'PriceCenterView.jsx: sin position:fixed (ni condicional)');
check(!/inset:\s*[^,}]*\b0\b/.test(t.replace(/inset:\s*"auto"/g, '')), 'PriceCenterView.jsx: sin inset:0 (ni condicional)');

await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
