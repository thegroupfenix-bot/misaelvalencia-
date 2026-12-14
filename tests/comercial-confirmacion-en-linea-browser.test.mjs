// Prueba de navegador: aprobar/rechazar cotizaciones con confirmación EN LÍNEA (sin modal ni capa a pantalla completa).
// Frontend real compilado (vite build), API simulada con page.route, datos ficticios, sin red externa.
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium PLAYWRIGHT_CORE=<ruta a playwright-core> node tests/comercial-confirmacion-en-linea-browser.test.mjs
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

const QUOTE = { id: 7, quote_number: 'COT-FICT-0007', status: 'PENDING_APPROVAL', product_code: 'PROD-FICTICIO-DE-NOMBRE-LARGO-PARA-FORZAR-DESBORDE-EN-MOVIL', origin_country: 'CO', destination_country: 'CN',
  quantity: 100, unit: 'kg', currency: 'USD', price_per_unit: 5, total_value: 500, min_authorized_price: 4, incoterm: 'CIF', created_by: 'ficticio', submitted_by: 'ficticio', audit: [] };
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function open(viewport) {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 500 });
  const posts = [];
  let gate = null;
  await ctx.route('**/*', async (route) => {
    const req = route.request(); const u = new URL(req.url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return json(route, { id: 1, username: 'dir', role: 'COMMERCIAL_DIRECTOR', name: 'Directora Ficticia', email: 'd@example.invalid' });
    if (/^\/commercial\/quotes\/7\/(approve|reject)$/.test(p)) {
      posts.push({ path: p, body: JSON.parse(req.postData() || '{}') });
      if (gate) await gate.promise; // respuesta demorada para medir el bloqueo de duplicados
      return json(route, { ok: true });
    }
    if (p === '/commercial/quotes/7') return json(route, QUOTE);
    if (p === '/commercial/quotes') return json(route, [QUOTE]);
    if (/^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|credentials|data-scope|accounting|calendario|einvoicing|health|api)\b/.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/');
  return { page, ctx, posts, setGate: (g) => { gate = g; } };
}

async function goApprovals(page) {
  await page.getByRole('button', { name: /Comercial/ }).first().click();
  await page.getByRole('button', { name: /Aprobaciones/ }).first().click();
  await page.getByText('COT-FICT-0007').first().waitFor();
}
async function goDetail(page) {
  await page.getByRole('button', { name: 'COT-FICT-0007' }).first().click();
  await page.getByRole('button', { name: /Aprobar/ }).first().waitFor();
}

// Sin modal ni capa a pantalla completa en TODO el documento, y el panel dentro del flujo.
async function assertInFlow(page, testId, label) {
  const info = await page.evaluate((id) => {
    const vw = innerWidth, vh = innerHeight, bad = [];
    if (document.querySelector('dialog, [role="dialog"], [aria-modal="true"], :modal')) bad.push('dialog/aria-modal');
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || (cs.position !== 'fixed' && cs.position !== 'sticky')) continue;
      if (cs.position === 'fixed') {
        const r = el.getBoundingClientRect();
        if (r.width >= vw * 0.85 && r.height >= vh * 0.85) bad.push('fixed a pantalla completa: ' + (el.id || el.className || el.tagName));
      }
    }
    for (const el of document.querySelectorAll('[style]')) {
      const s = el.getAttribute('style') || '';
      if (/position:\s*fixed/.test(s) && /inset:\s*0(px)?\b/.test(s) && el.getBoundingClientRect().width >= vw * 0.85) bad.push('inline fixed+inset:0');
    }
    if (getComputedStyle(document.body).overflow === 'hidden' || getComputedStyle(document.documentElement).overflow === 'hidden') bad.push('scroll bloqueado');
    const el = document.querySelector(`[data-testid="${id}"]`);
    if (!el) return { bad: [...bad, 'confirmación ausente'] };
    let n = el, fixedAncestor = false;
    while (n && n !== document.body) { if (getComputedStyle(n).position === 'fixed') fixedAncestor = true; n = n.parentElement; }
    if (fixedAncestor) bad.push('confirmación dentro de un contenedor fixed');
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (cs.position !== 'static') bad.push('position=' + cs.position);
    if (r.width <= 0 || r.height <= 0) bad.push('confirmación sin tamaño');
    if (r.right > vw + 1 || r.left < -1) bad.push(`desborda el ancho (left=${r.left}, right=${r.right}, vw=${vw})`);
    // En el flujo: se desplaza con la página (su posición absoluta cambia al hacer scroll del documento) y ocupa espacio.
    const docH = document.documentElement.scrollHeight;
    return { bad, docH, top: r.top + scrollY };
  }, testId);
  assert.deepEqual(info.bad, [], `${label}: ${info.bad.join('; ')}`);
}

const results = [];
const scrolled = [];
const skipped = [];
for (const [vpName, viewport] of [['escritorio', { width: 1280, height: 800 }], ['móvil', { width: 390, height: 844 }]]) {
  // ── Listado (cola de aprobaciones) ──────────────────────────────────────────
  for (const kind of ['approve', 'reject']) {
    const { page, ctx, posts, setGate } = await open(viewport);
    const label = `${vpName} · listado · ${kind}`;
    await goApprovals(page);
    const sel = `[data-testid="confirm-list-${kind}"]`;
    const trigger = page.getByRole('button', { name: kind === 'approve' ? /^\s*Aprobar/ : /^\s*Rechazar/ }).first();
    await trigger.click();
    await page.waitForSelector(sel);
    await assertInFlow(page, `confirm-list-${kind}`, label);
    assert.equal(await page.locator(`table ${sel}`).count(), 0, label + ': fuera del contenedor con scroll de la tabla');

    if (kind === 'reject') {
      await page.locator(sel).getByRole('button', { name: 'Rechazar' }).click();
      await page.locator(sel).getByText('Este campo es obligatorio.').waitFor();
      assert.equal(posts.length, 0, label + ': sin motivo no se envía nada');
    }
    // cancelar
    await page.locator(sel).getByRole('button', { name: 'Cancelar' }).click();
    assert.equal(await page.locator(sel).count(), 0, label + ': cancelar cierra');
    assert.equal(posts.length, 0, label + ': cancelar no envía');

    // confirmar con doble clic: un solo envío
    const gate = {}; gate.promise = new Promise((r) => { gate.release = r; }); setGate(gate);
    await trigger.click();
    await page.waitForSelector(sel);
    if (kind === 'reject') await page.locator(sel).getByRole('textbox').fill('Precio bajo el mínimo');
    const confirmBtn = page.locator(sel).locator('[data-action="confirm"]');
    await confirmBtn.dblclick();
    await page.waitForTimeout(150);
    assert.equal(posts.length, 1, label + ': doble clic = un solo envío');
    assert.equal(posts[0].path, `/commercial/quotes/7/${kind}`);
    if (kind === 'reject') assert.equal(posts[0].body.reason, 'Precio bajo el mínimo');
    gate.release();
    await page.waitForTimeout(100);
    assert.equal(posts.length, 1, label + ': sigue un solo envío');
    await ctx.close(); results.push(label); console.log('PASS', label);

    // ─── GOS-390 · DESPLAZAR LA TABLA Y DESPUES CONFIRMAR ───────────────────
    //
    // El caso que produjo el defecto de GOS-388 y que esta prueba NO cubria: lo
    // que fallaba no era abrir la confirmacion, era abrirla CON LA TABLA
    // DESPLAZADA. Mientras el que se desplazaba era el contenido entero, ese
    // desplazamiento arrastraba la confirmacion fuera de la pantalla --medido
    // entonces: left=-24 sobre 390px--. Ahora la tabla se desplaza DENTRO de su
    // contenedor, asi que la confirmacion no se debe mover ni un pixel.
    //
    // La auditoria lo pidio dos veces y tenia razon: esta prueba pasaba porque
    // NADA desplazaba la tabla, no porque estuviera demostrado que desplazarla
    // no arrastre nada. Una prueba que pasa porque el caso no ocurre no mide el
    // caso. Va en el caso de LISTADO y no en el de detalle, porque la tabla
    // ancha esta en la cola de aprobaciones.
    {
      const { page: p2, ctx: c2, posts: posts2 } = await open(viewport);
      const etiqueta = `${vpName} · tabla desplazada · ${kind}`;
      await goApprovals(p2);

      // El contenedor de ESTA fila debe existir siempre: si falta, es un fallo, no un "no aplica".
      const envL = p2.locator('.gos-tabla-ancha', { hasText: 'COT-FICT-0007' }).first();
      assert.equal(await envL.count(), 1, `${etiqueta}: falta .gos-tabla-ancha con la fila COT-FICT-0007`);
      const medida = await envL.evaluate((env) => ({ sw: env.scrollWidth, cw: env.clientWidth }));
      const desborda = medida.sw > medida.cw + 1;

      if (!desborda && viewport.width >= 500) {
        // Unica omision permitida: la tabla cabe en escritorio. Se declara y NO cuenta como PASS.
        skipped.push(etiqueta);
        console.log('SKIP', etiqueta, `(la tabla cabe en escritorio: ${medida.sw} <= ${medida.cw}; no se cuenta como PASS)`);
      } else {
        // En 390 px la tabla DEBE desbordar (datos largos); si no, el caso no se probo.
        assert.ok(desborda, `${etiqueta}: la tabla no desborda a ${viewport.width}px (${medida.sw} <= ${medida.cw}), el caso no se probo`);
        const sl = await envL.evaluate((env) => { env.scrollLeft = env.scrollWidth; return env.scrollLeft; });
        assert.ok(sl > 0, `${etiqueta}: la tabla no se desplazo, asi que el caso no se probo`);
        const trig = envL.getByRole('button', { name: kind === 'approve' ? /^\s*Aprobar/ : /^\s*Rechazar/ }).first();
        assert.equal(await trig.count(), 1, `${etiqueta}: falta el boton dentro del contenedor de la fila`);
        await trig.click({ force: true });
        await p2.waitForSelector(sel);
        const despues = await p2.evaluate(() => {
          const env = document.querySelector('.gos-tabla-ancha');
          const main = document.querySelector('main');
          return { envSl: env ? env.scrollLeft : -1, mainSl: main ? main.scrollLeft : -1, docSl: document.documentElement.scrollLeft };
        });
        assert.ok(despues.envSl > 0, `${etiqueta}: la tabla ya no esta desplazada al abrir la confirmacion (scrollLeft=${despues.envSl})`);
        assert.equal(despues.mainSl, 0, `${etiqueta}: main.scrollLeft=${despues.mainSl}, el contenido entero se desplazo`);
        assert.equal(despues.docSl, 0, `${etiqueta}: el documento se desplazo de lado`);
        await assertInFlow(p2, `confirm-list-${kind}`, etiqueta);
        assert.equal(posts2.length, 0, `${etiqueta}: abrir no envia nada`);
        scrolled.push(etiqueta);
        console.log('PASS', etiqueta, `(tabla en ${sl}px de ${medida.sw}; main.scrollLeft=0)`);
      }
      await c2.close();
    }
  }
  // ── Detalle ────────────────────────────────────────────────────────────────
  for (const kind of ['approve', 'reject']) {
    const { page, ctx, posts, setGate } = await open(viewport);
    const label = `${vpName} · detalle · ${kind}`;
    await goApprovals(page); await goDetail(page);
    const sel = `[data-testid="confirm-detail-${kind}"]`;
    const trigger = page.getByRole('button', { name: kind === 'approve' ? /^\s*Aprobar/ : /^\s*Rechazar/ }).first();
    await trigger.click();
    await page.waitForSelector(sel);
    await assertInFlow(page, `confirm-detail-${kind}`, label);
    if (kind === 'reject') {
      await page.locator(sel).getByRole('button', { name: 'Rechazar' }).click();
      await page.locator(sel).getByText('Este campo es obligatorio.').waitFor();
      assert.equal(posts.length, 0, label + ': sin motivo no se envía nada');
    }
    await page.locator(sel).getByRole('button', { name: 'Cancelar' }).click();
    assert.equal(await page.locator(sel).count(), 0, label + ': cancelar cierra');
    assert.equal(posts.length, 0, label + ': cancelar no envía');

    const gate = {}; gate.promise = new Promise((r) => { gate.release = r; }); setGate(gate);
    await trigger.click();
    await page.waitForSelector(sel);
    if (kind === 'reject') await page.locator(sel).getByRole('textbox').fill('Precio bajo el mínimo');
    await page.locator(sel).locator('[data-action="confirm"]').dblclick();
    await page.waitForTimeout(150);
    assert.equal(posts.length, 1, label + ': doble clic = un solo envío');
    assert.equal(posts[0].path, `/commercial/quotes/7/${kind}`);
    gate.release();
    await page.waitForTimeout(100);
    assert.equal(posts.length, 1, label + ': sigue un solo envío');
    await ctx.close(); results.push(label); console.log('PASS', label);
  }
}
await browser.close(); server.close();
assert.equal(results.length, 8);
// El caso de tabla desplazada es obligatorio en movil (390 px): 2 escenarios. En escritorio solo se omite si la tabla cabe.
assert.equal(scrolled.filter((e) => e.startsWith('móvil')).length, 2, 'movil: aprobar y rechazar con la tabla desplazada son obligatorios');
assert.equal(scrolled.length + skipped.length, 4, 'los 4 casos de tabla desplazada deben ejecutarse o declararse omitidos');
console.log(`OK ${results.length} escenarios (4 confirmaciones × escritorio y móvil) + ${scrolled.length} con tabla desplazada, ${skipped.length} omitidos`);
