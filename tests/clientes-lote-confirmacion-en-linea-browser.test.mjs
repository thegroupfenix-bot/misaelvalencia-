// «Clientes y Contrapartes»: Archivar / Reactivar en lote se confirman EN LÍNEA (sin window.confirm
// ni capa). Cancelar/Escape = 0 escrituras; Confirmar = UNA petición por cliente elegido, sin duplicados;
// si cambia la selección mientras se pide confirmar, se cancela. API SIMULADA, datos FICTICIOS.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/clientes-lote-confirmacion-en-linea-browser.test.mjs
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
const CLIENTES = [101, 102, 103].map((id, i) => ({ id, name: `Cliente Ficticio ${i + 1}`, company: `Empresa Ficticia ${i + 1}`, glv_code: `GLV-F${id}`, country: 'Colombia', kyc_status: 'ACTIVE_CLIENT', lifecycle_status: 'ACTIVE', type: 'CLIENT', operations_count: 0, documents_count: 0 }));

async function abrir(viewport) {
  const ctx = await browser.newContext({ viewport });
  const reg = { escrituras: [] };
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname, m = route.request().method();
    if (p === '/auth/me') return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN', name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 });
    if (p === '/access/my-modules') return json(route, { modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' }, { code: 'clients', name: 'Clientes', icon: 'ti-users' }] });
    if (p === '/clients' && m === 'GET') return json(route, CLIENTES);
    if (m !== 'GET' && /^\/clients\//.test(p)) {
      reg.escrituras.push({ m, p, body: route.request().postDataJSON?.() });
      await new Promise((r) => setTimeout(r, 150));
      return json(route, { ok: true });
    }
    if (m !== 'GET') reg.escrituras.push({ m, p });
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api)\b/.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [], dialogos = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('dialog', (d) => { dialogos.push(d.type()); d.dismiss(); });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view="clients"]', { timeout: 20000 });
  await page.evaluate(() => document.querySelector('[data-view="clients"]').scrollIntoView({ block: 'center' }));
  await page.click('[data-view="clients"]');
  await page.waitForSelector('tbody input[type=checkbox]', { timeout: 10000 });
  return { page, ctx, reg, errores, dialogos };
}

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
const lifecycle = (reg) => reg.escrituras.filter((e) => /lifecycle/.test(e.p));

for (const [nombre, viewport] of [['escritorio 1440', { width: 1440, height: 900 }], ['móvil 390', { width: 390, height: 844 }]]) {
  for (const [boton, accion, razon] of [['Archivar', 'ARCHIVE', 'Archivado en lote'], ['Reactivar', 'REACTIVATE', 'Reactivado en lote']]) {
    const tag = `${nombre} ${boton}`;
    const { page, ctx, reg, errores, dialogos } = await abrir(viewport);
    try {
      const cajas = page.locator('tbody input[type=checkbox]');
      await cajas.nth(0).check(); await cajas.nth(1).check();
      const barra = page.getByRole('button', { name: boton, exact: true });
      await barra.click();
      const conf = page.locator('[data-confirmar-lote]');
      check(await conf.count() === 1 && (await conf.getAttribute('data-confirmar-lote')) === accion, `${tag}: una confirmación en línea`);
      const txt = await conf.innerText();
      check(txt.includes(boton) && txt.includes('2'), `${tag}: muestra la acción y la cantidad (2)`);
      check((await capas(page)).length === 0, `${tag}: sin diálogo ni capa de pantalla completa`);
      check(dialogos.length === 0, `${tag}: ningún diálogo nativo`);
      // Cancelar
      await conf.locator('[data-cancelar]').click();
      check(await conf.count() === 0 && lifecycle(reg).length === 0, `${tag}: Cancelar = 0 escrituras`);
      // Escape
      await barra.click();
      await page.locator('[data-confirmar-lote] [data-confirmar]').focus();
      await page.keyboard.press('Escape');
      check(await page.locator('[data-confirmar-lote]').count() === 0 && lifecycle(reg).length === 0, `${tag}: Escape = 0 escrituras`);
      // Cambia la selección → cancela
      await barra.click();
      await cajas.nth(2).check();
      await page.waitForFunction(() => !document.querySelector('[data-confirmar-lote]'), null, { timeout: 3000 }).catch(() => {});
      check(await page.locator('[data-confirmar-lote]').count() === 0 && lifecycle(reg).length === 0, `${tag}: si cambia la selección se cancela, 0 escrituras`);
      await cajas.nth(2).uncheck();
      // Confirmar (doble clic) = una petición por cliente
      await barra.click();
      await page.locator('[data-confirmar-lote] [data-confirmar]').dblclick();
      await page.waitForTimeout(1200);
      const l = lifecycle(reg);
      const ps = l.map((e) => e.p).sort();
      check(l.length === 2 && new Set(ps).size === 2 && ps.every((p) => /\/clients\/10[12]\//.test(p)), `${tag}: UNA petición por cliente seleccionado ${JSON.stringify(ps)}`);
      check(l.every((e) => e.body?.action === accion && e.body?.reason === razon), `${tag}: acción ${accion} en cada petición`);
      check((await capas(page)).length === 0 && dialogos.length === 0, `${tag}: tras confirmar, sin capas ni diálogos`);
      check(errores.length === 0, `${tag}: sin errores de JavaScript ${JSON.stringify(errores)}`);
    } catch (e) { check(false, `${tag}: ${String(e.message).split('\n')[0]}`); }
    finally { await ctx.close(); }
  }
}

await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
