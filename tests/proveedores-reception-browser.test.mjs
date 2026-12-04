// Reproducción aislada: registro-proveedores.html REAL (HTML+glv-forms.js) en Chromium contra el Code.gs REAL
// ejecutado en vm con Google simulado (hoja, MailApp, Lock). Datos ficticios. Sin tráfico externo.
// Requiere: playwright-core ; CHROME_PATH=/usr/bin/chromium
import assert from 'node:assert/strict';
import http from 'node:http';
import { backend } from './helpers/glv-forms-backend.mjs';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = process.env.SITE_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const types = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = http.createServer((q, r) => {
    const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
    if (f.startsWith(root + path.sep) && existsSync(f) && statSync(f).isFile()) { r.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); r.end(readFileSync(f)); }
    else { r.statusCode = 404; r.end(''); }
  }).listen(0);
  const port = server.address().port;
  const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  const kinds = {
    supplier: { call: 'submitPRV()', fill: { p_empresa: 'Proveedor Ficticio SA', p_pais: 'Colombia', p_nit: '000', p_productos: 'x', p_rep: 'Ana', p_email: 'prov@example.invalid', p_tel: '1' }, checks: ['p_check1', 'p_check2'], ok: '#prvSuccess' },
    service: { call: 'submitSVC()', fill: { svcType: 'flete', sv_empresa: 'Servicio Ficticio SA', sv_pais: 'Colombia', sv_email: 'svc@example.invalid', sv_rep: 'Ana', sv_desc: 'x' }, checks: [], ok: '#svcSuccess' },
    other: { call: 'submitOtro()', fill: { otroType: 'otro', ot_empresa: 'Otro Ficticio SA', ot_rep: 'Ana', ot_email: 'otro@example.invalid', ot_tel: '1', ot_descripcion: 'x' }, checks: ['ot_check'], ok: '#otroSuccess' },
  };
  let failed = 0;
  for (const [kind, k] of Object.entries(kinds)) {
    const b = backend();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const seen = [];
    await ctx.route('**/*', async (route) => {
      const u = route.request().url();
      if (u.startsWith('http://127.0.0.1')) return route.continue();
      if (u.startsWith('https://script.google.com/')) {
        const hdr = { 'access-control-allow-origin': '*' };
        // el backend real solo acepta orígenes de producción; se mapea el origen local al de producción
        if (route.request().method() === 'GET') {
          const p = new URL(u).searchParams;
          b.props.set('GLV_TEST_ORIGIN', p.get('origin')); b.props.set('GLV_MODE', 'LIVE');
          b.ctx.origins_ = () => [p.get('origin')];
          return route.fulfill({ contentType: 'application/json', headers: hdr, body: JSON.stringify(b.challenge(p.get('origin'), p.get('channel'))) });
        }
        const body = JSON.parse(route.request().postData());
        const out = b.post(route.request().postData());
        seen.push({ action: body.action || 'submit', out: out.error || out.state || (out.ok ? 'ok' : '?') });
        return route.fulfill({ contentType: 'application/json', headers: hdr, body: JSON.stringify(out) });
      }
      return route.abort();
    });
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/registro-proveedores.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.GLVForms);
    await page.evaluate(([fill, checks]) => {
      for (const [id, v] of Object.entries(fill)) { const e = document.getElementById(id); if (!e) throw new Error('falta ' + id); e.tagName === 'SELECT' ? (e.value = v, e.selectedIndex < 1 && (e.selectedIndex = 1)) : (e.value = v); }
      checks.forEach((id) => { document.getElementById(id).checked = true; });
    }, [k.fill, k.checks]);
    await page.evaluate((c) => { window.__r = eval(c); }, k.call);
    await page.waitForTimeout(6000);
    const status = await page.evaluate(() => [...document.querySelectorAll('[data-glv-status]')].map((e) => e.textContent));
    const panel = await page.locator('[data-glv-verification]').count();
    console.log(kind, JSON.stringify({ seen, status, panel, rows: b.sheets.Proveedores.rows.length - 1, errs }));
    if (!panel) failed++;
    await ctx.close();
  }
  await browser.close(); server.close();
  process.exit(failed ? 1 : 0);
}
