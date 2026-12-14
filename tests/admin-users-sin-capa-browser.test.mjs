// «Gestión Usuarios» (AdminUsers): Crear, Editar y Restablecer contraseña abren como
// SECCIÓN EN LA PÁGINA, sin capa de pantalla completa (ni position:fixed+inset:0, ni
// dialog/aria-modal). Se conservan validaciones y contraseña temporal. API SIMULADA, datos FICTICIOS.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/admin-users-sin-capa-browser.test.mjs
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
  { id: 11, username: 'ficticio.uno', name: 'Uno Ficticio', email: 'uno@example.invalid', role: 'AGENTE', active: 1, preferred_lang: 'es' },
  { id: 12, username: 'ficticio.dos', name: 'Dos Ficticio', email: 'dos@example.invalid', role: 'AGENTE', active: 1, preferred_lang: 'es' },
];

async function abrir(viewport) {
  const ctx = await browser.newContext({ viewport });
  const reg = { posts: [], patches: [], resets: [] };
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname, m = route.request().method();
    if (p === '/auth/me') return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN', name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 });
    if (p === '/access/my-modules') return json(route, { modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' }, { code: 'admin-users', name: 'Gestión Usuarios', icon: 'ti-user-cog' }] });
    if (p === '/admin/users' && m === 'GET') return json(route, USUARIOS);
    if (p === '/admin/users' && m === 'POST') { reg.posts.push(route.request().postDataJSON()); return json(route, { ok: true, id: 99 }); }
    if (/^\/admin\/users\/\d+\/reset-password$/.test(p)) { reg.resets.push([p, route.request().postDataJSON()]); return json(route, { ok: true }); }
    if (/^\/admin\/users\/\d+$/.test(p) && m === 'PATCH') { reg.patches.push([p, route.request().postDataJSON()]); return json(route, { ok: true }); }
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users)\b/.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view="admin-users"]', { timeout: 20000 });
  await page.evaluate(() => document.querySelector('[data-view="admin-users"]').scrollIntoView({ block: 'center' }));
  await page.click('[data-view="admin-users"]');
  await page.waitForSelector('[data-abrir-editar]', { timeout: 10000 });
  return { page, ctx, reg, errores };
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
const enLinea = (page) => page.evaluate(() => {
  const p = document.querySelector('[data-panel-en-linea]');
  if (!p) return null;
  const r = p.getBoundingClientRect();
  return { pos: getComputedStyle(p).position, visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight };
});

for (const [nombre, viewport] of [['escritorio 1440', { width: 1440, height: 900 }], ['móvil 390', { width: 390, height: 844 }]]) {
  const { page, ctx, reg, errores } = await abrir(viewport);
  const tag = nombre;
  try {
    // ── Sin papelera, y la explicacion donde la persona la busca (GOS-372) ──
    // El dueno cerro el borrado de personas: "borrar no es viable hay que
    // bloquearlo y desactivar es diferente". El servidor ya responde 409 en
    // DELETE /admin/users/:id; esto comprueba la otra mitad, que la pantalla
    // no ofrezca una accion que va a ser rechazada y diga por que.
    const papeleras = await page.locator('button:has-text("Eliminar"), [title*="Eliminar"], .ti-trash').count();
    check(papeleras === 0, `${tag}: la pantalla no ofrece papelera (halladas ${papeleras})`);
    const nota = page.locator('[data-nota-eliminar]');
    const hayNota = await nota.count() === 1 && await nota.isVisible();
    check(hayNota && /[Dd]esactivar/.test(await nota.innerText()), `${tag}: explica que se desactiva y se conserva el historial`);

    // ── Crear ───────────────────────────────────────────────────────────────
    await page.click('[data-abrir-crear]');
    let p = await enLinea(page);
    check(p && p.pos !== 'fixed' && p.visible, `${tag}: Crear abre como sección en la página y a la vista ${JSON.stringify(p)}`);
    check((await capas(page)).length === 0, `${tag}: Crear sin capa de pantalla completa`);
    check(await page.locator('input[type=password]').getAttribute('type') === 'password', `${tag}: contraseña temporal oculta`);
    await page.click('[data-crear-usuario]');
    check(await page.getByText('son obligatorios').count() === 1 && reg.posts.length === 0, `${tag}: validación de obligatorios intacta, sin petición`);
    const inputs = page.locator('[data-panel-en-linea] input');
    await inputs.nth(0).fill('Nuevo Ficticio'); await inputs.nth(1).fill('nuevo.ficticio');
    await inputs.nth(2).fill('nuevo@example.invalid');
    await page.locator('[data-panel-en-linea] input[type=password]').fill('abc');
    await page.click('[data-crear-usuario]');
    check(await page.getByText('al menos 6 caracteres').count() === 1 && reg.posts.length === 0, `${tag}: mínimo 6 caracteres intacto`);
    await page.locator('[data-panel-en-linea] input[type=password]').fill('Secreto-Ficticio-1');
    await page.click('[data-crear-usuario]');
    await page.waitForFunction(() => !document.querySelector('[data-panel-en-linea]'), null, { timeout: 5000 });
    check(reg.posts.length === 1 && reg.posts[0].temporary_password === 'Secreto-Ficticio-1', `${tag}: alta envía UNA petición con la contraseña temporal`);

    // ── Editar ──────────────────────────────────────────────────────────────
    await page.locator('[data-abrir-editar]').nth(1).click();
    p = await enLinea(page);
    check(p && p.pos !== 'fixed' && p.visible, `${tag}: Editar abre en la página y a la vista ${JSON.stringify(p)}`);
    check((await capas(page)).length === 0, `${tag}: Editar sin capa de pantalla completa`);
    await page.locator('[data-panel-en-linea] input').first().fill('');
    await page.click('[data-guardar-usuario]');
    check(await page.getByText('Nombre y email son obligatorios').count() === 1 && reg.patches.length === 0, `${tag}: validación de Editar intacta`);
    await page.locator('[data-panel-en-linea] input').first().fill('Dos Editado');
    await page.click('[data-guardar-usuario]');
    await page.waitForFunction(() => !document.querySelector('[data-panel-en-linea]'), null, { timeout: 5000 });
    check(reg.patches.length === 1 && reg.patches[0][0] === '/admin/users/12' && reg.patches[0][1].name === 'Dos Editado', `${tag}: guardar = UN PATCH a la fila elegida`);

    // ── Restablecer contraseña ──────────────────────────────────────────────
    await page.locator('[data-abrir-restablecer]').nth(0).click();
    p = await enLinea(page);
    check(p && p.pos !== 'fixed' && p.visible, `${tag}: Restablecer abre en la página y a la vista ${JSON.stringify(p)}`);
    check((await capas(page)).length === 0, `${tag}: Restablecer sin capa de pantalla completa`);
    check(await page.locator('[data-panel-en-linea] input').getAttribute('type') === 'password', `${tag}: nueva contraseña oculta`);
    await page.locator('[data-panel-en-linea] input').fill('abc');
    await page.click('[data-restablecer-clave]');
    check(reg.resets.length === 0, `${tag}: menos de 6 caracteres no envía petición`);
    await page.locator('[data-panel-en-linea] input').fill('Temporal-Ficticia-1');
    await page.click('[data-restablecer-clave]');
    await page.waitForFunction(() => !document.querySelector('[data-panel-en-linea]'), null, { timeout: 5000 });
    check(reg.resets.length === 1 && reg.resets[0][0] === '/admin/users/11/reset-password' && reg.resets[0][1].temporary_password === 'Temporal-Ficticia-1', `${tag}: restablecer = UNA petición a la fila elegida`);
    check(errores.length === 0, `${tag}: sin errores de JavaScript ${JSON.stringify(errores)}`);
  } catch (e) { check(false, `${tag}: ${String(e.message).split('\n')[0]}`); }
  finally { await ctx.close(); }
}

// Guarda estática: ninguna de las vistas convertidas vuelve a escribir un overlay de pantalla completa.
const SRC = 'glv-connect/frontend/src';
for (const f of ['App.jsx', 'components/AdminUsers.jsx', 'components/MediaCenter.jsx', 'components/PriceCenterView.jsx', 'components/OperationsLogistics.jsx']) {
  const t = fs.readFileSync(path.join(SRC, f), 'utf8');
  check(!/position:\s*["']fixed["']\s*,\s*inset:\s*0/.test(t), `${f}: sin position:fixed + inset:0`);
}
// El borrado de personas no vuelve por la puerta de atras: ni handler ni ruta.
{
  const t = fs.readFileSync(path.join(SRC, 'components/AdminUsers.jsx'), 'utf8');
  check(!/adminDeleteUser|method:\s*["']DELETE["']/.test(t), 'AdminUsers.jsx: sin handler de borrado');
}

await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
