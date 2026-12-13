// «Mi Perfil» (modo edición) es un PANEL INTEGRADO en la página, no una capa.
//
// El menú lateral abría `ProfileModal` con `position: fixed; inset: 0`: una capa
// de pantalla completa que tapaba el portal. La regla del protocolo
// (.github/AI_AUTOMATION_PROTOCOL.md) es que no haya modal, backdrop ni overlay
// de pantalla completa. Esta prueba abre el frontend compilado con datos
// SIMULADOS, abre «Mi Perfil» desde Seguridad y desde Indicadores, en escritorio
// y móvil, y mide: sin diálogo modal, sin elemento fijo que cubra el viewport,
// menú accesible, y que editar + guardar + actualizar el perfil sigue andando.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/mi-perfil-sin-capa-browser.test.mjs
import assert from 'node:assert/strict';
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

const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|port-ops|credentials|data-scope|accounting|calendario|einvoicing|health|api|cash-documents|withholdings|payroll|purchase-support|doc-support|management|meat-export|cargo-intelligence|client-reports|customs|firmas|operations-spine|operations-logistics|visual-evidence|quotes|cotizacion|registration|extracto-contable|indicators|profile)\b/;
const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

let fallas = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fallas++; };

// 1×1 PNG para la firma simulada.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function abrir(viewport) {
  const ctx = await browser.newContext({ viewport });
  const puts = [];
  let gets = 0;
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN', name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 });
    // «Indicadores» (vista `management`) solo aparece en el menú por módulos asignados.
    if (p === '/access/my-modules') return json(route, { modules: [
      { code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' },
      { code: 'admin-security', name: 'Seguridad', icon: 'ti-shield-lock' },
      { code: 'management', name: 'Indicadores', icon: 'ti-chart-bar' }] });
    if (p === '/profile/me') {
      if (route.request().method() === 'PUT') { puts.push(route.request().postDataJSON()); return json(route, { ok: true }); }
      gets++;
      return json(route, { phone: '+57 000', cargo: 'Cargo ficticio', signature_b64: null });
    }
    if (RUTAS_DE_API.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  return { page, ctx, puts, errores, gets: () => gets };
}

// Mide capas: diálogo modal, aria-modal, o cualquier elemento fijo/absoluto que cubra ≥85 % del viewport.
const capas = (page) => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight, out = [];
  if (document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')) out.push('dialog/aria-modal');
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height >= 0.85 * vw * vh) out.push(`${el.tagName} fixed ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return out;
});

for (const [nombre, viewport] of [['escritorio 1440', { width: 1440, height: 900 }], ['móvil 390', { width: 390, height: 844 }]]) {
  for (const vista of ['admin-security', 'management']) {
    const { page, ctx, puts, errores, gets } = await abrir(viewport);
    const tag = `${nombre} · ${vista}`;
    try {
      check(await page.locator(`[data-view="${vista}"]`).count() === 1, `${tag}: el ítem de menú existe`);
      await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), `[data-view="${vista}"]`);
      await page.click(`[data-view="${vista}"]`);
      await page.waitForTimeout(400);
      await page.evaluate(() => [...document.querySelectorAll('aside button')].find(b => /Mi Perfil/.test(b.textContent)).scrollIntoView({ block: 'center' }));
      await page.getByRole('button', { name: /Mi Perfil/ }).first().click();
      const panel = page.locator('[data-testid="profile-panel"]');
      await panel.waitFor({ timeout: 5000 });
      check(await panel.isVisible(), `${tag}: el panel Mi Perfil se muestra`);
      check(await panel.evaluate((el) => !!el.closest('main')), `${tag}: el panel está dentro del flujo de <main>`);
      const pos = await panel.evaluate((el) => { const o = []; for (let n = el; n; n = n.parentElement) o.push(getComputedStyle(n).position); return o; });
      check(!pos.includes('fixed'), `${tag}: ni el panel ni sus ancestros son position:fixed`);
      const cs = await capas(page);
      check(cs.length === 0, `${tag}: sin diálogo modal ni capa de viewport ${JSON.stringify(cs)}`);
      // El menú sigue accesible: se puede alcanzar y pulsar el ítem con el panel abierto.
      await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: 'center' }), `[data-view="${vista}"]`);
      const tope = await page.evaluate((s) => {
        const b = document.querySelector(s), r = b.getBoundingClientRect();
        const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!e && (b === e || b.contains(e));
      }, `[data-view="${vista}"]`);
      check(tope, `${tag}: el ítem del menú queda alcanzable (elementFromPoint)`);
      await page.click(`[data-view="${vista}"]`, { timeout: 5000 });
      check(true, `${tag}: se pudo pulsar el menú con el panel abierto`);

      // Edición, guardado y actualización (solo en la combinación de escritorio/Seguridad y móvil/Indicadores, para no repetir).
      if (vista === 'admin-security' || nombre.startsWith('móvil')) {
        await page.getByRole('button', { name: /Mi Perfil/ }).first().click();
        await panel.waitFor({ timeout: 5000 });
        const antes = gets();
        await panel.locator('input[placeholder="+1 000 000 0000"]').fill('+57 300 000 0000');
        await panel.locator('input[type=file]').first().setInputFiles({ name: 'firma.png', mimeType: 'image/png', buffer: PNG });
        await panel.getByText(/Firma cargada/).waitFor({ timeout: 5000 });
        await panel.getByRole('button', { name: /Guardar cambios/ }).click();
        await page.waitForFunction(() => !document.querySelector('[data-testid="profile-panel"]'), null, { timeout: 5000 });
        check(puts.length === 1 && puts[0].phone === '+57 300 000 0000' && /^data:image\/png/.test(puts[0].signature_b64 || ''), `${tag}: PUT /profile/me con teléfono y firma editados`);
        check(gets() > antes, `${tag}: el perfil se vuelve a pedir tras guardar`);
      }
      check(errores.length === 0, `${tag}: sin errores de JavaScript ${JSON.stringify(errores)}`);
    } catch (e) { check(false, `${tag}: ${String(e.message).split('\n')[0]}`); }
    finally { await ctx.close(); }
  }
}

await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
