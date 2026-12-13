// Prueba de navegador: verificación de correo de registro-clientes.html (HTML y glv-forms.js reales).
// GOS-344 · Backend de GOS simulado con page.route; sin tráfico externo. Datos
// ficticios. Antes decía «Apps Script simulado» y esa era la prueba del desfase:
// la página se movió a /registration/* y esta cabecera se quedó nombrando al
// servidor anterior.
// Requiere: playwright-core ; CHROME_PATH=/usr/bin/chromium
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
  else { r.statusCode = 404; r.end(''); }
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/registro-clientes.html`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const GLV = 'GLV-CL-2026-000001', GOOD = '123456';

async function open(viewport) {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
  const calls = [];
  // ─── GOS-344 · SE SIMULA EL BACKEND QUE LA PÁGINA USA DE VERDAD ──────────
  //
  // Esta prueba simulaba APPS SCRIPT, o sea que se escribió cuando
  // `registro-clientes.html` usaba el flujo compartido de `glv-forms.js`. La
  // página se movió al backend de GOS —`/registration/request-code`,
  // `/verify-code`, `/resend-code`— y la prueba se quedó midiendo el contrato
  // de otro servidor: por eso llevaba roja desde entonces, y nadie lo vio
  // porque la puerta no corría las de navegador hasta GOS-343.
  //
  // Y una CORRECCIÓN de lo que yo mismo escribí al encontrarla: dije que esta
  // página «no tiene los cinco intentos ni el vencimiento» del componente
  // compartido. Es FALSO. Los impone el SERVIDOR —CODE_EXPIRY de 15 minutos,
  // MAX_ATTEMPTS 5, MAX_RESENDS 3 en `routes/registration.js`—, que es más
  // fuerte que hacerlo en el navegador: lo del navegador se salta con la
  // consola. Lo único que sí le falta es el multiidioma.
  //
  // Las respuestas que se simulan abajo son las FORMAS REALES, leídas de
  // `routes/registration.js` y de lo que la página lee de ellas, no inventadas:
  //
  //   request-code  → { ok, state:'PENDING', email: enmascarado, resend_at }
  //   verify-code   → { ok, glv_code, registeredAt }  |  400/404/410/429 con
  //                   { error, expired?, too_many_attempts? }
  //   resend-code   → { ok, resent_at, resend_at, resends_remaining }
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith('http://127.0.0.1')) return route.continue();
    const m = /\/registration\/(request-code|verify-code|resend-code)$/.exec(u);
    if (m) {
      const req = route.request();
      const body = JSON.parse(req.postData() || '{}');
      calls.push(m[1]);
      const json = (status, out) => route.fulfill({ status, contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
      if (m[1] === 'request-code') {
        return json(200, { ok: true, state: 'PENDING', email: 'f***@example.invalid',
                           resend_at: new Date(Date.now() + 2000).toISOString() });
      }
      if (m[1] === 'resend-code') {
        return json(200, { ok: true, resent_at: new Date().toISOString(),
                           resend_at: new Date(Date.now() + 60000).toISOString(),
                           resends_remaining: 2 });
      }
      if (String(body.code) === GOOD) {
        return json(200, { ok: true, glv_code: GLV, registeredAt: new Date().toISOString() });
      }
      // El 400 con su frase es lo que la página pinta en el `role="alert"`.
      return json(400, { ok: false, error: 'Código incorrecto.' });
    }
    return route.abort();
  });
  const page = await ctx.newPage();
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.submitKYC === 'function');
  // Rellena el formulario real con datos ficticios.
  await page.evaluate(() => {
    const set = (id, v) => { const e = document.getElementById(id); if (!e) throw new Error('falta ' + id); if (e.tagName === 'SELECT') { e.selectedIndex = Math.max(1, e.selectedIndex); } else e.value = v; };
    ['k_empresa', 'k_nit', 'k_pais', 'k_direccion', 'k_actividad', 'k_rep', 'k_cargo', 'k_tel', 'k_productos'].forEach((id) => { const e = document.getElementById(id); if (e) { if (e.tagName === 'SELECT') e.selectedIndex = 1; else e.value = 'Dato ficticio'; } });
    document.getElementById('k_email').value = 'ficticio@example.invalid';
    document.getElementById('k_tipo_comprador').tagName === 'SELECT' ? (document.getElementById('k_tipo_comprador').selectedIndex = 1) : (document.getElementById('k_tipo_comprador').value = 'x');
    ['k_check1', 'k_check2', 'k_check3'].forEach((id) => { document.getElementById(id).checked = true; });
  });
  return { page, ctx, calls };
}
const panel = '[data-glv-verification]';
async function noFullScreenLayer(page) {
  return page.evaluate((sel) => {
    const out = [];
    if (document.querySelector('dialog')) out.push('dialog presente');
    if (document.querySelector('dialog[open]') || document.querySelector(':modal')) out.push('modal abierto');
    const p = document.querySelector(sel);
    if (!p) return ['sin panel'];
    const cs = getComputedStyle(p);
    if (cs.position === 'fixed' || cs.position === 'absolute') out.push('posición ' + cs.position);
    const r = p.getBoundingClientRect();
    if (r.width >= innerWidth - 0.5 && r.height >= innerHeight - 0.5) out.push('cubre viewport');
    if (getComputedStyle(document.body).overflow === 'hidden' || getComputedStyle(document.documentElement).overflow === 'hidden') out.push('scroll bloqueado');
    // Nada de capas fijas a pantalla completa con fondo
    for (const e of document.querySelectorAll('body *')) {
      const s = getComputedStyle(e); if (s.position !== 'fixed' || s.display === 'none' || s.visibility === 'hidden') continue;
      const b = e.getBoundingClientRect();
      if (b.width >= innerWidth - 0.5 && b.height >= innerHeight - 0.5 && s.backgroundColor !== 'rgba(0, 0, 0, 0)') out.push('capa fija: ' + (e.id || e.className));
    }
    if (r.left < -0.5 || r.right > innerWidth + 0.5) out.push('recorte horizontal ' + Math.round(r.left) + '..' + Math.round(r.right));
    return out;
  }, panel);
}
const results = [];
for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
  const name = `${vp.width}px`;
  const { page, ctx, calls } = await open(vp);
  await page.evaluate(() => { window.submitKYC(); });
  await page.waitForSelector(panel, { timeout: 15000 }).catch(async (e) => { console.log('STATUS:', await page.evaluate(() => document.querySelector('#kycForm [data-glv-status]')?.textContent), 'calls', calls); throw e; });
  assert.deepEqual(await noFullScreenLayer(page), [], name + ': sin capa de pantalla completa');
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'glv-verification-code', name + ': foco inicial en el código');
  assert.ok(await page.locator('#kycForm').isVisible(), name + ': el formulario sigue en la página');
  assert.equal(await page.locator('#kycSuccess.show').count(), 0);
  // El resto de la página sigue interactiva: se puede mover el foco fuera del panel (no hay trampa).
  await page.focus('#k_empresa');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'k_empresa', name + ': foco no atrapado');
  await page.focus('#glv-verification-code');
  // Código incorrecto
  await page.fill('#glv-verification-code', '000000');
  // GOS-344 · `[data-verify]` y no `button[type=submit]`: el panel de esta página
  // vive DENTRO de `#kycForm` y un formulario no anida otro, así que su botón de
  // verificar no puede ser `submit` sin enviar el KYC entero con Enter. El
  // gancho es el mismo contrato; la etiqueta HTML no puede serlo.
  await page.click(`${panel} [data-verify]`);
  await page.waitForFunction((s) => /ncorrecto/.test(document.querySelector(s + ' [role=status]').textContent), panel);
  assert.equal(await page.locator('#kycSuccess.show').count(), 0, name + ': el código incorrecto no confirma');
  assert.equal(await page.getAttribute('#glv-verification-code', 'aria-invalid'), 'true');
  // Reenvío (espera a que venza la cuenta atrás simulada de 2 s)
  const resend = page.locator(`${panel} [data-resend]`);
  await page.waitForFunction((s) => !document.querySelector(s + ' [data-resend]').disabled, panel, { timeout: 8000 });
  await resend.click();
  await page.waitForFunction((s) => /Nuevo código/.test(document.querySelector(s + ' [role=status]').textContent), panel);
  // Los nombres son los EXTREMOS REALES, no apodos: si mañana la página llama a
  // otro, la prueba lo dice en vez de pasar por casualidad.
  assert.ok(calls.includes('resend-code'), name + ': reenvío pedido al backend de GOS');
  // Retorno al formulario
  await page.click(`${panel} [data-back]`);
  assert.equal(await page.locator(panel).count(), 0, name + ': el panel se cierra');
  assert.ok(await page.locator('#kycForm').isVisible());
  // Reintento y código correcto
  await page.evaluate(() => { window.submitKYC(); });
  await page.waitForSelector(panel, { timeout: 15000 });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'glv-verification-code');
  await page.fill('#glv-verification-code', GOOD);
  // GOS-344 · `[data-verify]` y no `button[type=submit]`: el panel de esta página
  // vive DENTRO de `#kycForm` y un formulario no anida otro, así que su botón de
  // verificar no puede ser `submit` sin enviar el KYC entero con Enter. El
  // gancho es el mismo contrato; la etiqueta HTML no puede serlo.
  await page.click(`${panel} [data-verify]`);
  await page.waitForSelector('#kycSuccess.show', { timeout: 15000 });
  assert.match(await page.textContent('#cliCodeDisplay'), new RegExp(GLV), name + ': número GLV visible');
  assert.equal(await page.locator(panel).count(), 0, name + ': el panel desaparece al confirmar');
  assert.ok(!(await page.locator('#kycForm').isVisible()));
  assert.ok(calls.filter((c) => c === 'verify-code').length >= 2,
    name + ': se verificó dos veces — la fallida y la buena');
  await ctx.close();
  results.push(name); console.log('  PASS verificación en línea a ' + name);
}
await browser.close(); server.close();
console.log('OK', results.length, 'viewports');
