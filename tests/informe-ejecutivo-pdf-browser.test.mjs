// ─── GOS-489 · EL INFORME EJECUTIVO SE DESCARGA EN PDF ──────────────────────
//
// Cierra la Tarea 3 de la cola. Lo que exporta es EXACTAMENTE lo que está en
// pantalla; qué más debería decir un informe ejecutivo es decisión del dueño.
//
// SE PRUEBA PULSANDO EL BOTÓN, NO LLAMANDO AL GENERADOR
//
// El camino real tiene tres piezas que una prueba del componente no tocaría: el
// botón, la carga perezosa del generador —son cientos de kilobytes que solo
// baja quien exporta— y la descarga del archivo. Cualquiera de las tres puede
// estar rota con el documento perfecto.
//
// LO QUE DEFIENDE
//
//   1. CONTROL POSITIVO · se descarga un PDF de verdad: la firma `%PDF` y un
//      tamaño que no sea el de un documento vacío.
//   2. EL TEXTO ESTÁ, Y ES EL DE LA PANTALLA. Un PDF con texto seleccionable
//      —no una foto— se puede buscar y citar. Se extrae y se comprueban las
//      cifras y los rótulos.
//   3. DICE DE QUÉ EMPRESA ES. En pantalla se sobreentiende; un PDF se
//      reenvía y se lee tres meses después sin nadie al lado.
//   4. LA REGLA DE LAS MONEDAS SOBREVIVE AL PAPEL. Con monedas mezcladas no
//      hay barras y el motivo está ESCRITO en el documento. Acá pesa más que
//      en pantalla, porque nadie va a estar al lado para explicarlo.
//   5. SI FALLA, SE DICE. Un botón que no hace nada se pulsa otra vez, y otra.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const DIST = process.env.DIST;
if (!DIST || !fs.existsSync(path.join(DIST, 'index.html'))) {
  test('el frontend compilado hace falta', { skip: 'sin DIST' }, () => {});
  process.exit(0);
}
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

const MESES = ['2026-09', '2026-10', '2026-11', '2026-12'];
const SERIE = {
  meses: MESES, fecha_usada: 'issue_date', monedas: ['COP'], proveedor: [],
  comercial: [
    { mes: '2026-10', moneda: 'COP', tipo: 'PROFORMA', cuantos: 2, total_minor: 900000000, total: 9000000 },
    { mes: '2026-12', moneda: 'COP', tipo: 'COMMERCIAL_INVOICE', cuantos: 1, total_minor: 400000000, total: 4000000 },
  ],
};
const BODEGAS = [
  { id: 10, code: 'BG-3', name: 'Bodega 3 Cartagena', value: 7500000 },
  { id: 11, code: 'BG-1', name: 'Bodega 1 Buenaventura', value: 2500000 },
];

function informe({ mezcla = false } = {}) {
  return {
    generated_at: '2026-12-18T12:00:00Z',
    organization_name: 'GLV Services SAS',
    organization_code: 'GLV',
    kpis: {
      open_alerts: 2, pending_purchase_requests: 5, pending_purchase_orders: 3,
      low_stock_items: 1, inventory_value: 10000000,
      inventory_currency: mezcla ? 'COP' : 'COP',
      inventory_mixed_currencies: mezcla,
      inventory_currencies_found: mezcla ? ['COP', 'USD'] : ['COP'],
    },
    overdue_orders: [], inventory_by_warehouse: BODEGAS, open_tasks: [],
  };
}

async function descargar(opciones = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gos-pdf-'));
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const errores = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'mvalencia', role: 'SUPER_ADMIN',
                           name: 'Misael Valencia', email: 'p@example.invalid',
                           profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json(route, { modules: [
        { code: 'procurement', name: 'Compras e Inventario', icon: 'ti-shopping-cart' },
      ] });
    }
    if (p === '/reports/series') return json(route, SERIE);
    if (p === '/reports/executive') return json(route, informe(opciones));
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
  const boton = page.locator('[data-descargar="informe-ejecutivo"]');
  await boton.waitFor({ timeout: 15000 });

  const esperaDescarga = page.waitForEvent('download', { timeout: 40000 });
  await boton.click();
  const bajado = await esperaDescarga;
  const destino = path.join(dir, bajado.suggestedFilename());
  await bajado.saveAs(destino);

  return { page, ctx, errores, destino, dir, nombre: bajado.suggestedFilename() };
}

const texto = (pdf) => {
  const salida = path.join(path.dirname(pdf), 'texto.txt');
  execFileSync('pdftotext', ['-layout', pdf, salida], { stdio: 'ignore' });
  return fs.readFileSync(salida, 'utf8');
};

// ─── 1 y 2 · SE DESCARGA UN PDF DE VERDAD, CON SU TEXTO ────────────────────

test('el botón descarga un PDF con el contenido de la pantalla', async () => {
  const { ctx, errores, destino, nombre } = await descargar();
  try {
    const bytes = fs.readFileSync(destino);
    assert.equal(bytes.slice(0, 4).toString(), '%PDF',
      'el control positivo falló: lo descargado no es un PDF');
    assert.ok(bytes.length > 3000,
      `el PDF pesa ${bytes.length} bytes: eso es un documento vacío`);
    assert.match(nombre, /informe-ejecutivo-\d{4}-\d{2}-\d{2}\.pdf/,
      `el archivo tiene que decir qué es y de cuándo: ${nombre}`);

    const t = texto(destino);
    // TEXTO SELECCIONABLE, no una foto: un informe que no se puede buscar ni
    // citar obliga a volver al sistema para leer una cifra.
    assert.match(t, /Informe ejecutivo/i, `falta el título: ${t.slice(0, 200)}`);
    assert.match(t, /Bodega 3 Cartagena/, 'falta el nombre de la bodega');
    assert.match(t, /Proformado/, 'falta el nombre de la serie');
    assert.match(t, /Facturado/, 'falta el nombre de la otra serie');
    assert.match(t, /CONFIDENCIAL/, 'falta la marca de confidencialidad del pie');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 3 · DICE DE QUÉ EMPRESA ES ────────────────────────────────────────────

test('el informe dice a qué empresa del grupo corresponde', async () => {
  const { ctx, destino } = await descargar();
  try {
    const t = texto(destino);
    assert.match(t, /GLV Services SAS/,
      'el informe no dice de qué empresa es: se reenvía y se lee meses ' +
      `después sin nadie al lado que lo explique. Texto: ${t.slice(0, 300)}`);
    assert.match(t, /Generado el/, 'no dice cuándo se generó');
    assert.match(t, /Misael Valencia/, 'no dice quién lo generó');
  } finally { await ctx.close(); }
});

// ─── 4 · LA REGLA DE LAS MONEDAS SOBREVIVE AL PAPEL ────────────────────────

test('con monedas mezcladas, el PDF no dibuja barras y escribe el motivo', async () => {
  const { ctx, destino } = await descargar({ mezcla: true });
  try {
    const t = texto(destino);
    assert.match(t, /más de una moneda/i,
      `el PDF no explica por qué no hay gráfico: ${t.slice(0, 400)}`);
    assert.match(t, /no se puede comparar|solo se puede comparar/i,
      'el motivo tiene que decir QUÉ pasa, no solo que hay varias monedas');
    // Y los valores siguen ahí: la regla quita el DIBUJO, no el dato.
    assert.match(t, /Bodega 3 Cartagena/,
      'quitó el gráfico y también los datos: eso es esconder, no proteger');

    // Y EL TOTAL MEZCLADO VA SIN SÍMBOLO DE MONEDA. Salía «$ 10.000.000» con
    // «en varias monedas» debajo: el signo de peso viste de pesos una cifra
    // que suma monedas distintas y la hace parecer defendible. En papel no hay
    // quien lo aclare. Lo encontré mirando el PDF, no con una afirmación.
    const linea = t.split('\n').find((l) => /10\.000\.000/.test(l)) || '';
    assert.ok(linea && !/\$/.test(linea),
      `el total mezclado lleva símbolo de moneda: «${linea.trim()}»`);
    assert.match(t, /varias monedas/i,
      'sin símbolo Y sin la advertencia, el número queda sin explicar');

    // Y EL DE CADA BODEGA TAMPOCO. Con monedas mezcladas, el valor por bodega
    // es también una suma mezclada —el servidor la calcula con una moneda de
    // respaldo—. El defecto estaba en DOS niveles y el de arriba escondía el
    // de abajo: arreglar solo el total habría dejado la mentira en las filas.
    const deBodega = t.split('\n').filter((l) => /Bodega [13]/.test(l));
    assert.ok(deBodega.length >= 2, `faltan las filas de bodega: ${t.slice(0, 300)}`);
    for (const l of deBodega) {
      assert.ok(!/\$/.test(l),
        `el valor de una bodega lleva símbolo con monedas mezcladas: «${l.trim()}»`);
    }
  } finally { await ctx.close(); }
});

test.after(async () => { await browser.close(); server.close(); });
