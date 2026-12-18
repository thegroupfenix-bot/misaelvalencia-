// ─── GOS-488 · LA TENDENCIA POR MES SE VE, Y NO MEZCLA MONEDAS ──────────────
//
// Un informe ejecutivo sin tendencia es una foto. El tablero decía cuánto hay
// HOY y nada decía si sube o baja.
//
// LO QUE ESTA PRUEBA DEFIENDE
//
//   1. CONTROL POSITIVO · la tendencia se dibuja, con sus dos líneas y sus
//      meses. Sin esto, todo lo demás pasaría con el panel roto.
//
//   2. UN GRÁFICO POR MONEDA. Dos líneas en monedas distintas dentro de un
//      mismo eje se comparan por ALTURA aunque no sean comparables. Cada moneda
//      tiene su gráfico y su escala.
//
//   3. LA IDENTIDAD NO DEPENDE DEL COLOR. El naranja de la segunda serie queda
//      en 2,88:1 sobre blanco, por debajo del piso de 3:1 de un elemento
//      gráfico; el validador lo marca y exige RELIEVE. Por eso cada línea lleva
//      su nombre escrito en el extremo, además de la leyenda, y hay vista de
//      tabla. Acá se comprueba que el nombre esté, no que el color se vea.
//
//   4. SIN DATOS SE DICE. Un marco con rejilla y sin líneas parece que algo
//      falló.
//
//   5. LAS DOS SERIES NO SE SUMAN. Proforma y factura comercial son el mismo
//      embarque en dos momentos: la pantalla las muestra aparte, y acá se
//      comprueba que el número de cada una sea el suyo y no la suma.
//
//   6. LOS DOS TEMAS, Y MIRARLO. La captura es el último paso del método y el
//      que más se salta. En el gráfico anterior fue lo único que encontró un
//      defecto que siete pruebas en verde no vieron.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const DIST = process.env.DIST;
if (!DIST || !fs.existsSync(path.join(DIST, 'index.html'))) {
  test('el frontend compilado hace falta', { skip: 'sin DIST' }, () => {});
  process.exit(0);
}
// Por `require` y no por `import`: playwright vive en las herramientas globales
// y la resolución de módulos ESM no llega ahí.
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    f = path.join(DIST, 'index.html');
  }
  const t = f.endsWith('.js') ? 'text/javascript'
          : f.endsWith('.css') ? 'text/css'
          : f.endsWith('.svg') ? 'image/svg+xml' : 'text/html';
  r.writeHead(200, { 'Content-Type': t });
  r.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'] });

const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|port-ops|credentials|data-scope|accounting|calendario|einvoicing|health|api|cash-documents|withholdings|payroll|purchase-support|doc-support|management|meat-export|cargo-intelligence|client-reports|customs|firmas|operations-spine|operations-logistics|visual-evidence|quotes|cotizacion|registration|extracto-contable|images)\b/;

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body) });

const MESES = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];

// Valores DISTINTOS entre las dos series a propósito: si la pantalla las
// sumara, el número que sale no sería ninguno de los dos.
const COMERCIAL = [
  { mes: '2026-09', moneda: 'COP', tipo: 'PROFORMA', cuantos: 2, total_minor: 400000000, total: 4000000 },
  { mes: '2026-10', moneda: 'COP', tipo: 'PROFORMA', cuantos: 3, total_minor: 900000000, total: 9000000 },
  { mes: '2026-10', moneda: 'COP', tipo: 'COMMERCIAL_INVOICE', cuantos: 1, total_minor: 300000000, total: 3000000 },
  { mes: '2026-12', moneda: 'COP', tipo: 'COMMERCIAL_INVOICE', cuantos: 2, total_minor: 700000000, total: 7000000 },
  { mes: '2026-11', moneda: 'USD', tipo: 'PROFORMA', cuantos: 1, total_minor: 1250000, total: 12500 },
];

function serie({ meses = MESES, filas = COMERCIAL, monedas = ['COP', 'USD'] } = {}) {
  return { generated_at: '2026-12-18T11:00:00Z', meses, fecha_usada: 'issue_date',
           comercial: filas, proveedor: [], monedas };
}

async function abrir(opciones = {}, { tema = 'light' } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1100 }, colorScheme: tema });
  const errores = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                           name: 'Prueba Ficticia', email: 'p@example.invalid',
                           profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json(route, { modules: [
        { code: 'procurement', name: 'Compras e Inventario', icon: 'ti-shopping-cart' },
      ] });
    }
    if (p === '/reports/series') return json(route, serie(opciones));
    if (p === '/reports/executive') {
      return json(route, { generated_at: '2026-12-18T11:00:00Z',
        kpis: { open_alerts: 0, pending_purchase_requests: 0,
                pending_purchase_orders: 0, low_stock_items: 0,
                inventory_value: 0, inventory_currency: 'COP',
                inventory_mixed_currencies: false,
                inventory_currencies_found: ['COP'] },
        overdue_orders: [], inventory_by_warehouse: [], open_tasks: [] });
    }
    if (RUTAS_DE_API.test(p)) return json(route, []);
    return route.continue();
  });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource|net::ERR_/.test(t)) return;
    errores.push(t.slice(0, 200));
  });

  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.getByText(/Compras e Inventario/i).first().click({ timeout: 15000 });
  await page.locator('[data-serie="por-mes"]').first().waitFor({ timeout: 15000 });
  return { page, ctx, errores };
}

// ─── 1 y 2 · CONTROL POSITIVO Y UN GRÁFICO POR MONEDA ──────────────────────

test('se dibuja una tendencia por moneda, nunca una sola mezclada', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const panel = page.locator('[data-serie="por-mes"]').first();
    const cop = panel.locator('[data-moneda="COP"]');
    const usd = panel.locator('[data-moneda="USD"]');
    assert.equal(await cop.count(), 1,
      'el control positivo falló: no hay gráfico de pesos');
    assert.equal(await usd.count(), 1,
      'los dólares quedaron dentro del gráfico de pesos: dos monedas en un ' +
      'mismo eje se comparan por altura aunque no sean comparables');

    // Cada uno con su propio dibujo, no uno compartido.
    assert.equal(await cop.locator('svg').count(), 1);
    assert.equal(await usd.locator('svg').count(), 1);
    assert.ok(await cop.locator('polyline').count() >= 1,
      'el gráfico de pesos no tiene ninguna línea');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 3 · LA IDENTIDAD NO DEPENDE DEL COLOR ─────────────────────────────────

test('cada línea lleva su nombre escrito, además de la leyenda', async () => {
  const { page, ctx } = await abrir();
  try {
    const panel = page.locator('[data-serie="por-mes"]').first();
    const txt = await panel.innerText();
    // En el extremo de la línea, dentro del dibujo.
    const dentro = await panel.locator('[data-moneda="COP"] svg text').allTextContents();
    assert.ok(dentro.some(t => /Proformado/.test(t)),
      `falta el nombre de la primera serie en el dibujo: ${JSON.stringify(dentro)}`);
    assert.ok(dentro.some(t => /Facturado/.test(t)),
      `falta el nombre de la segunda serie en el dibujo: ${JSON.stringify(dentro)}`);
    // Y la leyenda, que va ADEMÁS y no en lugar de.
    assert.equal(await panel.locator('[data-leyenda]').count(), 2,
      `la leyenda tiene que tener las dos series: ${txt.slice(0, 160)}`);
  } finally { await ctx.close(); }
});

// ─── 4 · SIN DATOS SE DICE ─────────────────────────────────────────────────

test('sin documentos lo dice, en vez de una rejilla vacía', async () => {
  const { page, ctx } = await abrir({ filas: [], monedas: [] });
  try {
    const panel = page.locator('[data-serie="por-mes"]').first();
    assert.equal(await panel.getAttribute('data-vacio'), '1');
    assert.equal(await panel.locator('svg').count(), 0);
    assert.match(await panel.innerText(), /no hay documentos emitidos/i);
  } finally { await ctx.close(); }
});

// ─── 5 · LAS DOS SERIES NO SE SUMAN ────────────────────────────────────────

test('la tabla muestra cada serie con su propio número, no la suma', async () => {
  const { page, ctx } = await abrir();
  try {
    const panel = page.locator('[data-serie="por-mes"]').first();
    await panel.getByRole('button', { name: /Ver la tabla/i }).click();
    const txt = await panel.innerText();
    // Octubre: 9.000.000 proformado y 3.000.000 facturado. Si se sumaran
    // saldría 12.000.000, que no es ninguno de los dos.
    assert.match(txt, /9\.000\.000/, `falta el proformado de octubre: ${txt.slice(0, 300)}`);
    assert.match(txt, /3\.000\.000/, 'falta el facturado de octubre');
    assert.ok(!/12\.000\.000/.test(txt),
      'aparece la suma de las dos series: el mismo embarque contado dos veces');
  } finally { await ctx.close(); }
});

// ─── 6 · LOS DOS TEMAS ─────────────────────────────────────────────────────

for (const tema of ['light', 'dark']) {
  test(`la tendencia se dibuja en tema ${tema}`, async () => {
    const { page, ctx, errores } = await abrir({}, { tema });
    try {
      const panel = page.locator('[data-serie="por-mes"]').first();
      const linea = panel.locator('[data-moneda="COP"] polyline').first();
      const color = await linea.evaluate(el => getComputedStyle(el).stroke);
      assert.ok(/rgb/.test(color),
        `la línea no resolvió su color en tema ${tema}: ${color}`);
      await page.screenshot({
        path: `/tmp/claude-0/-home-user-misaelvalencia-/b78aca5b-10c0-5d06-9012-2af5ab7d0f86/scratchpad/serie-${tema}.png`,
        clip: await panel.boundingBox(), scale: 'css' });
      assert.deepEqual(errores, [], `errores en tema ${tema}: ${errores.join(' | ')}`);
    } finally { await ctx.close(); }
  });
}

test.after(async () => { await browser.close(); server.close(); });
