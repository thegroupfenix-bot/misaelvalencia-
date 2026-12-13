// «Gestión de Usuarios»: eliminar se confirma EN LÍNEA (sin window.confirm ni capa)
// y la contraseña temporal del alta es type=password / autocomplete=new-password y
// se limpia al cerrar o completar el alta. API SIMULADA, datos FICTICIOS.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/usuarios-confirmacion-en-linea-browser.test.mjs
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
const USUARIOS = [
  { id: 11, username: 'ficticio.uno', name: 'Uno Ficticio', email: 'uno@example.invalid', role: 'ANALISTA', active: 1 },
  { id: 12, username: 'ficticio.dos', name: 'Dos Ficticio', email: 'dos@example.invalid', role: 'ANALISTA', active: 1 },
];

async function abrir(viewport) {
  const ctx = await browser.newContext({ viewport });
  const reg = { deletes: [], posts: [] };
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname, m = route.request().method();
    if (p === '/auth/me') return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN', name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 });
    if (p === '/access/my-modules') return json(route, { modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' }, { code: 'usuarios', name: 'Usuarios', icon: 'ti-users' }] });
    if (p === '/admin/users/puedo') return json(route, { crear: true, desactivar: true, eliminar: true, roles_que_puede_conceder: ['ANALISTA'] });
    if (p === '/access/positions') return json(route, { positions: [{ id: 5, name: 'Cargo ficticio' }] });
    if (p === '/users' && m === 'GET') return json(route, USUARIOS);
    if (p === '/admin/users' && m === 'POST') { reg.posts.push(route.request().postDataJSON()); return json(route, { ok: true, id: 99 }); }
    if (/^\/admin\/users\/\d+$/.test(p) && m === 'DELETE') {
      reg.deletes.push(p);
      await new Promise((r) => setTimeout(r, 400)); // da tiempo a un doble clic
      return json(route, { ok: true });
    }
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api)\b/.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [], dialogos = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('dialog', (d) => { dialogos.push(d.type()); d.dismiss(); });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view="usuarios"]', { timeout: 20000 });
  await page.evaluate(() => document.querySelector('[data-view="usuarios"]').scrollIntoView({ block: 'center' }));
  await page.click('[data-view="usuarios"]');
  await page.waitForSelector('[data-eliminar]', { timeout: 10000 });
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

for (const [nombre, viewport] of [['escritorio 1440', { width: 1440, height: 900 }], ['móvil 390', { width: 390, height: 844 }]]) {
  const { page, ctx, reg, errores, dialogos } = await abrir(viewport);
  const tag = nombre;
  try {
    // ── Alta: campo de contraseña ────────────────────────────────────────────
    await page.click('[data-alta]');
    const pw = page.locator('[data-temporary-password]');
    check(await pw.getAttribute('type') === 'password', `${tag}: la contraseña temporal es type=password (oculta)`);
    check(await pw.getAttribute('autocomplete') === 'new-password', `${tag}: autocomplete=new-password`);
    await pw.fill('Secreto-Ficticio-1');
    await page.click('[data-alta]'); // «Cerrar»
    check(await page.locator('[data-temporary-password]').count() === 0, `${tag}: al cerrar el alta el campo desaparece`);
    await page.click('[data-alta]');
    check(await page.locator('[data-temporary-password]').inputValue() === '', `${tag}: al reabrir, el secreto no sobrevive al cierre`);
    // Completar el alta
    const f = page.locator('[data-temporary-password]').locator('xpath=ancestor::div[1]');
    const inputs = f.locator('input');
    await inputs.nth(0).fill('nuevo.ficticio'); await inputs.nth(1).fill('Nuevo Ficticio');
    await inputs.nth(2).fill('nuevo@example.invalid'); await inputs.nth(3).fill('Secreto-Ficticio-2');
    const sels = f.locator('select');
    await sels.nth(0).selectOption('ANALISTA'); await sels.nth(1).selectOption('5');
    await page.click('[data-crear]');
    await page.waitForFunction(() => !document.querySelector('[data-temporary-password]'), null, { timeout: 5000 });
    check(reg.posts.length === 1 && reg.posts[0].temporary_password === 'Secreto-Ficticio-2', `${tag}: alta envía una sola petición`);
    check(true, `${tag}: al completar el alta el formulario se cierra`);
    await page.click('[data-alta]');
    check(await page.locator('[data-temporary-password]').inputValue() === '', `${tag}: tras completar el alta el secreto quedó limpio`);
    await page.click('[data-alta]');

    // ── Eliminar en línea ────────────────────────────────────────────────────
    await page.locator('[data-eliminar]').nth(1).click();
    const conf = page.locator('[data-confirmar-eliminar]');
    check(await conf.count() === 1, `${tag}: aparece UNA confirmación en línea`);
    const txt = await conf.innerText();
    check(txt.includes('ficticio.dos') && /para siempre/.test(txt), `${tag}: identifica al usuario y avisa borrado permanente`);
    check(await conf.evaluate((el) => !!el.closest('tr') && getComputedStyle(el).position !== 'fixed'), `${tag}: está junto a la fila, no flotante`);
    check((await capas(page)).length === 0, `${tag}: sin diálogo ni capa de pantalla completa`);
    check(await conf.getByRole('button', { name: 'Cancelar' }).count() === 1 && await conf.getByRole('button', { name: 'Confirmar' }).count() === 1, `${tag}: botones Cancelar y Confirmar`);
    await page.click('[data-cancelar-eliminar]');
    check(await conf.count() === 0 && reg.deletes.length === 0, `${tag}: Cancelar cierra sin enviar petición`);
    await page.locator('[data-eliminar]').nth(1).click();
    await page.locator('[data-confirmar]').dblclick();
    await page.waitForFunction(() => !document.querySelector('[data-confirmar-eliminar]'), null, { timeout: 5000 });
    await page.waitForTimeout(600);
    check(reg.deletes.length === 1 && reg.deletes[0] === '/admin/users/12', `${tag}: Confirmar (doble clic) = UNA petición, a la fila elegida ${JSON.stringify(reg.deletes)}`);
    check(dialogos.length === 0, `${tag}: ningún window.confirm/alert/prompt ${JSON.stringify(dialogos)}`);
    check(errores.length === 0, `${tag}: sin errores de JavaScript ${JSON.stringify(errores)}`);
  } catch (e) { check(false, `${tag}: ${String(e.message).split('\n')[0]}`); }
  finally { await ctx.close(); }
}

await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
