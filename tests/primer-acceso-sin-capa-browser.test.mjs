// Primer acceso del portal: contraseña obligatoria y luego perfil obligatorio,
// ambos como VISTAS en el flujo de la página (sin diálogo, backdrop ni capa de
// pantalla completa). Datos SIMULADOS; escritorio y móvil.
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node tests/primer-acceso-sin-capa-browser.test.mjs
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
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
let fallas = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fallas++; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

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
const sinFixed = (page, sel) => page.locator(sel).evaluate((el) => {
  for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return false;
  return true;
});

for (const [nombre, viewport] of [['escritorio 1440', { width: 1440, height: 900 }], ['móvil 390', { width: 390, height: 844 }]]) {
  const ctx = await browser.newContext({ viewport });
  let user = { id: 7, username: 'agente.ficticio', role: 'AGENTE', name: 'Agente Ficticio', email: 'a@example.invalid', first_login: 1, profile_completed: 0 };
  const pwdPosts = [], puts = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname, m = route.request().method();
    if (p === '/auth/me') return json(route, user);
    if (p === '/auth/change-password' && m === 'POST') {
      pwdPosts.push(route.request().postDataJSON());
      user = { ...user, first_login: 0 };
      return json(route, { ok: true });
    }
    if (p === '/profile/me') {
      if (m === 'PUT') { puts.push(route.request().postDataJSON()); user = { ...user, profile_completed: 1 }; return json(route, { ok: true }); }
      return json(route, { phone: null, cargo: null, signature_b64: null });
    }
    if (p === '/access/my-modules') return json(route, { modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' }] });
    if (RUTAS_DE_API.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  const errores = [];
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  const t = nombre;
  try {
    await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
    // PASO 1: contraseña
    const paso1 = page.locator('[data-testid="change-password-step"]');
    await paso1.waitFor({ timeout: 20000 });
    check(await paso1.isVisible(), `${t}: paso 1 (contraseña) visible`);
    check(await sinFixed(page, '[data-testid="change-password-step"]'), `${t}: paso 1 sin ancestro position:fixed`);
    let cs = await capas(page);
    check(cs.length === 0, `${t}: paso 1 sin diálogo ni capa de viewport ${JSON.stringify(cs)}`);
    check(await page.locator('[data-view]').count() === 0, `${t}: paso 1 bloquea el portal (sin menú)`);
    check(await page.locator('[data-testid="profile-setup-modal"]').count() === 0, `${t}: el perfil NO aparece antes que la contraseña`);
    // Validación
    await page.getByPlaceholder('Mínimo 8 caracteres').fill('corta');
    await page.getByPlaceholder('Repetir contraseña').fill('corta');
    await page.getByRole('button', { name: /Actualizar contraseña/ }).click();
    await page.getByText(/al menos 8 caracteres/).waitFor({ timeout: 3000 });
    check(pwdPosts.length === 0 && await paso1.isVisible(), `${t}: contraseña corta rechazada y el paso sigue obligatorio`);
    await page.getByPlaceholder('Mínimo 8 caracteres').fill('Clave-ficticia-1');
    await page.getByPlaceholder('Repetir contraseña').fill('otra-distinta-1');
    await page.getByRole('button', { name: /Actualizar contraseña/ }).click();
    await page.getByText(/no coinciden/).waitFor({ timeout: 3000 });
    check(pwdPosts.length === 0 && await paso1.isVisible(), `${t}: confirmación distinta rechazada y el paso sigue obligatorio`);
    await page.getByPlaceholder('Repetir contraseña').fill('Clave-ficticia-1');
    await page.getByRole('button', { name: /Actualizar contraseña/ }).click();

    // PASO 2: perfil
    const paso2 = page.locator('[data-testid="profile-setup-modal"]');
    await paso2.waitFor({ timeout: 10000 });
    check(pwdPosts.length === 1 && pwdPosts[0].newPassword === 'Clave-ficticia-1', `${t}: POST /auth/change-password enviado una vez`);
    check(await paso2.isVisible(), `${t}: paso 2 (perfil) visible después de la contraseña`);
    check(await sinFixed(page, '[data-testid="profile-setup-modal"]'), `${t}: paso 2 sin ancestro position:fixed`);
    cs = await capas(page);
    check(cs.length === 0, `${t}: paso 2 sin diálogo ni capa de viewport ${JSON.stringify(cs)}`);
    check(await page.locator('[data-view]').count() === 0, `${t}: paso 2 bloquea el portal (sin menú)`);
    check(await page.locator('[data-testid="change-password-step"]').count() === 0, `${t}: el paso 1 ya no está`);
    // Obligatorio: sin teléfono y firma no se completa
    await page.getByRole('button', { name: /Guardar perfil y continuar/ }).click();
    await page.waitForTimeout(500);
    check(puts.length === 0 && await paso2.isVisible() && await page.locator('[data-view]').count() === 0, `${t}: perfil incompleto no se guarda ni libera el portal`);
    await paso2.locator('input[placeholder="+1 000 000 0000"]').fill('+57 300 000 0000');
    await paso2.locator('input[type=file]').first().setInputFiles({ name: 'firma.png', mimeType: 'image/png', buffer: PNG });
    await paso2.getByText(/Firma cargada/).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /Guardar perfil y continuar/ }).click();
    await page.waitForSelector('[data-view]', { timeout: 10000 });
    check(puts.length === 1 && puts[0].phone === '+57 300 000 0000' && /^data:image\/png/.test(puts[0].signature_b64 || ''), `${t}: PUT /profile/me con teléfono y firma`);
    check(await page.locator('[data-testid="profile-setup-modal"]').count() === 0, `${t}: terminados ambos pasos se libera el portal`);
    cs = await capas(page);
    check(cs.length === 0, `${t}: portal sin capas ${JSON.stringify(cs)}`);
    check(errores.length === 0, `${t}: sin errores de JavaScript ${JSON.stringify(errores)}`);
  } catch (e) { check(false, `${t}: ${String(e.message).split('\n')[0]}`); }
  finally { await ctx.close(); }
}
await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
