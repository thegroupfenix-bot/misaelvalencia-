// Tareas y ficha KYC: se abren y se cierran EN LA PÁGINA (sin position:fixed+inset:0, sin
// fondo de cobertura, sin dialog/aria-modal) y las confirmaciones son en línea (sin
// window.confirm/prompt/alert). Cancelar o escribir un código incorrecto NO envía ninguna
// solicitud de modificación. Chromium a 1440 y 390 px. API SIMULADA, datos FICTICIOS.
// Además: ninguna de las cuatro vistas conserva confirm/prompt/alert nativos en el código.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/dialogos-en-linea-browser.test.mjs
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

// ── Código fuente: sin diálogos nativos ni capas fijas en las cuatro vistas ──
const COMP = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'glv-connect', 'frontend', 'src', 'components');
for (const f of ['TasksView.jsx', 'GosLeadsPanel.jsx', 'ClientDetailPage.jsx', 'PriceCenterView.jsx']) {
  const src = fs.readFileSync(path.join(COMP, f), 'utf8');
  check(!/\b(window\.)?(confirm|prompt|alert)\s*\(/.test(src), `${f}: sin confirm/prompt/alert nativos`);
  check(!/position:\s*["']fixed["']/.test(src), `${f}: sin position:fixed`);
}

const LEAD = { id: 7, glv_code: 'GLV-FICT-0007', company: 'Empresa Ficticia SA', name: 'Comercial Ficticio', representative: 'Rep Ficticio', kyc_status: 'PRE_REGISTRATION', lead_status: 'NEW', lifecycle_status: 'ACTIVE', created_at: '2026-01-01T00:00:00Z', email: 'x@example.invalid', country: 'CO' };
const TAREA = { id: 3, title: 'Tarea Ficticia Uno', description: 'd', priority: 'medium', status: 'pending', deadline: null, evidence: '' };

async function abrir(viewport) {
  const ctx = await browser.newContext({ viewport });
  const reg = { escrituras: [] };
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname, m = route.request().method();
    if (p === '/auth/me') return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN', name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 });
    if (p === '/access/my-modules') return json(route, { modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' }, { code: 'tasks', name: 'Tareas', icon: 'ti-checklist' }, { code: 'gos-leads', name: 'GOS Leads', icon: 'ti-users-group' }] });
    if (m !== 'GET' && /^\/(tasks|clients)\b/.test(p)) { reg.escrituras.push(`${m} ${p}`); return json(route, { ok: true, id: 1 }); }
    if (p === '/tasks') return json(route, [TAREA]);
    if (p === '/clients/leads') return json(route, [LEAD]);
    if (p === `/clients/${LEAD.id}/kyc-data`) return json(route, { client: { company: LEAD.company, kyc_data: {} }, submissions: [] });
    if (/^\/clients\/\d+\/documents$/.test(p)) return json(route, []);
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users)\b/.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [], dialogos = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('dialog', (d) => { dialogos.push(d.type()); d.dismiss(); });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  return { page, ctx, reg, errores, dialogos };
}

async function irA(page, vista) {
  await page.waitForSelector(`[data-view="${vista}"]`, { timeout: 20000 });
  await page.evaluate((v) => document.querySelector(`[data-view="${v}"]`).scrollIntoView({ block: 'center' }), vista);
  await page.click(`[data-view="${vista}"]`);
}

// Capas por ESTILOS CALCULADOS: cualquier elemento fixed, o con aspecto de cobertura, o dialog/aria-modal.
const capas = (page) => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight, mal = [];
  if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) mal.push('dialog/aria-modal');
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (cs.position === 'fixed' && r.width * r.height >= 0.85 * vw * vh) mal.push(`${el.tagName} fixed ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (cs.position === 'fixed' && cs.top === '0px' && cs.left === '0px' && cs.right === '0px' && cs.bottom === '0px') mal.push(`${el.tagName} inset:0`);
  }
  return mal;
});

for (const [nombre, viewport] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]]) {
  const { page, ctx, reg, errores, dialogos } = await abrir(viewport);
  const sinCambios = (msg) => check(reg.escrituras.length === 0, `${nombre}px ${msg}: ninguna solicitud de modificación (${reg.escrituras.join(', ') || 'ninguna'})`);

  // ── Tareas ──
  await irA(page, 'tasks');
  await page.getByText('Tarea Ficticia Uno').first().waitFor({ state: 'attached', timeout: 10000 });
  await page.getByRole('button', { name: /Nueva Tarea/ }).first().click();
  await page.waitForSelector('[data-tarea-en-linea]', { timeout: 5000 });
  let mal = await capas(page);
  check(mal.length === 0, `${nombre}px tarea abierta: sin capas (${mal.join('; ') || 'ok'})`);
  check(await page.getByText('Tarea Ficticia Uno').count() === 0, `${nombre}px tarea abierta: el formulario sustituye al listado`);
  await page.fill('[data-tarea-en-linea] input', 'Borrador que se descarta');
  await page.click('[data-cancelar-tarea]');
  check(await page.locator('[data-tarea-en-linea]').count() === 0, `${nombre}px cancelar cierra la tarea`);
  await page.getByText('Tarea Ficticia Uno').first().waitFor({ state: 'attached', timeout: 5000 });
  check(true, `${nombre}px retorno al listado de tareas`);
  await page.getByRole('button', { name: /Nueva Tarea/ }).first().click();
  await page.waitForSelector('[data-tarea-en-linea]');
  await page.click('[data-tarea-en-linea] button[aria-label^="Cerrar"]');
  check(await page.locator('[data-tarea-en-linea]').count() === 0, `${nombre}px «×» cierra la tarea`);
  await page.getByRole('button', { name: /Nueva Tarea/ }).first().click();
  await page.waitForSelector('[data-tarea-en-linea]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  // Escape sobre el body no llega a la sección: se prueba con el foco dentro.
  if (await page.locator('[data-tarea-en-linea]').count()) { await page.focus('[data-tarea-en-linea] input'); await page.keyboard.press('Escape'); }
  check(await page.locator('[data-tarea-en-linea]').count() === 0, `${nombre}px Escape cierra la tarea`);
  sinCambios('abrir/cerrar tarea');

  // eliminar tarea: cancelar no envía; confirmar envía una vez
  await page.click('button[title="Eliminar"]');
  await page.waitForSelector('[data-confirmacion-en-linea]');
  mal = await capas(page);
  check(mal.length === 0, `${nombre}px confirmar eliminar tarea: sin capas (${mal.join('; ') || 'ok'})`);
  await page.click('[data-confirmacion-en-linea] [data-cancelar]');
  check(await page.locator('[data-confirmacion-en-linea]').count() === 0, `${nombre}px cancelar cierra la confirmación`);
  sinCambios('cancelar eliminar tarea');
  await page.click('button[title="Eliminar"]');
  await page.click('[data-confirmacion-en-linea] [data-confirmar]');
  await page.waitForTimeout(300);
  check(reg.escrituras.join() === 'DELETE /tasks/3', `${nombre}px confirmar elimina una vez (${reg.escrituras.join()})`);
  reg.escrituras.length = 0;

  // ── Ficha KYC ──
  await irA(page, 'gos-leads');
  await page.getByRole('button', { name: 'Revisar' }).first().click();
  await page.waitForSelector('[data-ficha-kyc]', { timeout: 10000 });
  mal = await capas(page);
  check(mal.length === 0, `${nombre}px ficha KYC abierta: sin capas (${mal.join('; ') || 'ok'})`);
  const caja = await page.evaluate(() => { const r = document.querySelector('[data-ficha-kyc]').getBoundingClientRect(); return { w: r.width, vw: innerWidth }; });
  check(caja.w <= caja.vw + 1, `${nombre}px ficha KYC cabe en el ancho (${Math.round(caja.w)}/${caja.vw})`);
  await page.click('[data-volver-listado]');
  check(await page.locator('[data-ficha-kyc]').count() === 0, `${nombre}px «Volver al listado» cierra la ficha`);
  await page.getByRole('button', { name: 'Revisar' }).first().waitFor({ timeout: 5000 });
  check(true, `${nombre}px retorno al listado de leads`);
  await page.getByRole('button', { name: 'Revisar' }).first().click();
  await page.waitForSelector('[data-ficha-kyc]');
  await page.click('[data-ficha-kyc] button[aria-label^="Cerrar"]');
  check(await page.locator('[data-ficha-kyc]').count() === 0, `${nombre}px «×» cierra la ficha`);
  sinCambios('abrir/cerrar ficha');

  // archivar KYC: cancelar
  await page.getByRole('button', { name: 'Revisar' }).first().click();
  await page.waitForSelector('[data-ficha-kyc]');
  await page.getByRole('button', { name: /Archivar \(KYC\)/ }).click();
  await page.waitForSelector('[data-confirmacion-en-linea]');
  await page.click('[data-confirmacion-en-linea] [data-cancelar]');
  sinCambios('cancelar archivar KYC');

  // suspender: motivo opcional, cancelar
  await page.getByRole('button', { name: 'Ciclo de Vida' }).click();
  await page.getByRole('button', { name: /^\s*Suspender/ }).first().click();
  await page.waitForSelector('[data-confirmacion-en-linea] input');
  await page.click('[data-confirmacion-en-linea] [data-cancelar]');
  sinCambios('cancelar suspender');

  // duplicado: ID inválido no envía
  await page.getByRole('button', { name: /Duplicado/ }).first().click();
  await page.fill('[data-confirmacion-en-linea] input', 'abc');
  await page.click('[data-confirmacion-en-linea] [data-confirmar]');
  check(await page.locator('[data-confirmacion-error]').count() === 1, `${nombre}px duplicado con ID inválido muestra el error en línea`);
  sinCambios('duplicado con ID inválido');
  await page.click('[data-confirmacion-en-linea] [data-cancelar]');

  // eliminación permanente: doble confirmación con código exacto
  await page.getByRole('button', { name: /ELIMINAR PERMANENTE/ }).click();
  await page.click('[data-confirmacion-en-linea] [data-cancelar]');
  sinCambios('cancelar eliminación permanente (paso 1)');
  await page.getByRole('button', { name: /ELIMINAR PERMANENTE/ }).click();
  await page.click('[data-confirmacion-en-linea] [data-confirmar]');
  await page.waitForSelector('[data-confirmacion-en-linea] input');
  mal = await capas(page);
  check(mal.length === 0, `${nombre}px código exacto: sin capas (${mal.join('; ') || 'ok'})`);
  await page.fill('[data-confirmacion-en-linea] input', 'GLV-FICT-9999');
  await page.click('[data-confirmacion-en-linea] [data-confirmar]');
  check(await page.locator('[data-confirmacion-error]').count() === 1, `${nombre}px código incorrecto muestra el error en línea`);
  sinCambios('código incorrecto');
  await page.click('[data-confirmacion-en-linea] [data-cancelar]');
  sinCambios('cancelar código exacto');
  await page.getByRole('button', { name: /ELIMINAR PERMANENTE/ }).click();
  await page.click('[data-confirmacion-en-linea] [data-confirmar]');
  await page.fill('[data-confirmacion-en-linea] input', LEAD.glv_code);
  await page.click('[data-confirmacion-en-linea] [data-confirmar]');
  await page.waitForTimeout(300);
  check(reg.escrituras.join() === 'DELETE /clients/7', `${nombre}px código exacto elimina una vez (${reg.escrituras.join()})`);

  check(dialogos.length === 0, `${nombre}px sin diálogos nativos (${dialogos.join(',') || 'ninguno'})`);
  check(errores.length === 0, `${nombre}px sin errores de página (${errores.join('; ') || 'ok'})`);
  await ctx.close();
}

await browser.close();
server.close();
if (fallas) { console.log(`\n${fallas} FALLA(S)`); process.exit(1); }
console.log('\nOK: tareas y ficha KYC en línea, sin diálogos nativos ni capas, a 1440 y 390 px');
