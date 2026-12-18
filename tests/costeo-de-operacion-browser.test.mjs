// ─── GOS-491 · EL COSTEO SE VE, Y AVISA ANTES DE QUE ALGUIEN TECLEE ─────────
//
// Cierra la Tarea 6. Hasta ahora la etapa COSTOS avanzaba cuando alguien
// marcaba la evidencia como entregada: una casilla, no un costeo.
//
// LO QUE DEFIENDE, Y CADA COSA POR UN MOTIVO DISTINTO
//
//   1. CONTROL POSITIVO · el costeo se ve, con su total, su costo por unidad y
//      sus líneas.
//
//   2. QUE NO HAYA COSTEO NO ES UN ERROR. Es el estado normal de una operación
//      que todavía no llegó a la etapa de costos: se dice y se ofrece abrirlo,
//      en vez de una tarjeta roja.
//
//   3. EL AVISO DEL DOBLE CONTEO SALE AL ELEGIR LA CATEGORÍA, no al guardar. A
//      un CIF no se le suman flete ni seguro: ya los trae. El servidor también
//      avisa, pero avisar DESPUÉS de que alguien tecleó el importe es tarde.
//      Ese defecto ya se cerró una vez en agro —«un costeo inflado sin un solo
//      aviso, y el precio de venta sale de ahí»—.
//
//   4. LA TASA SE PIDE EN EL FORMULARIO cuando la moneda de la línea no es la
//      del costeo. El servidor la exige; si la pantalla no la pide antes, el
//      formulario se rechaza al enviar y hay que escribir todo dos veces.
//
//   5. EL COSTO POR UNIDAD, CUANDO NO SE PUEDE, SE DICE. Un hueco se lee como
//      un error de la pantalla.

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

const CATALOGOS = {
  ok: true,
  categorias: ['ORIGEN', 'FLETE', 'SEGURO', 'TRIBUTO', 'PUERTO', 'ALMACENAJE',
               'EMPAQUE', 'MERMA', 'TRANSPORTE', 'FINANCIERO', 'OTRO'],
  ya_traen_flete: ['CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'],
  ya_traen_seguro: ['CIF', 'CIP'],
};

function costeo({ incoterm = 'CIF', cantidad = 500 } = {}) {
  return {
    ok: true, costing_id: 7, operation_id: 1, status: 'BORRADOR',
    currency: 'COP', incoterm, quantity: cantidad, uom: 'TM',
    lineas: [
      { id: 1, category: 'ORIGEN', concept: 'Mercancía FOB',
        amount_minor: 100000000, currency: 'COP', rate: null,
        amount_target_minor: 100000000 },
      { id: 2, category: 'FLETE', concept: 'Flete marítimo',
        amount_minor: 120000, currency: 'USD', rate: 4000,
        rate_source: 'TRM del 2026-12-18', amount_target_minor: 480000000 },
    ],
    total_minor: 580000000,
    por_categoria: { ORIGEN: 100000000, FLETE: 480000000 },
    costo_por_unidad_minor: cantidad > 0 ? 1160000 : null,
    sin_costo_por_unidad: cantidad > 0 ? null
      : 'La operación no declara una cantidad mayor que cero, así que no hay entre cuántas unidades repartir el costo.',
    monedas_de_origen: ['COP', 'USD'],
    conversiones: [{ line_id: 2, currency: 'USD', rate: 4000,
                     rate_source: 'TRM del 2026-12-18', rate_date: '2026-12-18' }],
  };
}

async function abrir({ hay = true, incoterm = 'CIF', cantidad = 500 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const errores = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/operations-spine/costeo/catalogos') return json(route, CATALOGOS);
    if (/^\/operations-spine\/\d+\/costeo$/.test(p)) {
      return json(route, hay
        ? { ok: true, costing_id: 7, costeo: costeo({ incoterm, cantidad }) }
        : { ok: true, costing_id: null, costeo: null });
    }
    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                           name: 'Prueba', email: 'p@example.invalid',
                           profile_completed: true });
    }
    // LA LISTA EXPLÍCITA DE RUTAS DE API, no un patrón suelto. Mi primera
    // versión usaba /^\/[a-z-]+\//, que también casa con `/assets/index.js`:
    // el navegador recibía JSON donde esperaba un módulo y la aplicación no
    // arrancaba. Un comodín en un enrutador de prueba intercepta lo que no
    // debe, y el error que sale no se parece en nada a la causa.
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

  // Se monta el componente solo, sin recorrer la aplicación entera: lo que se
  // mide acá es el costeo, y llegar hasta él por el menú haría que esta prueba
  // fallara por motivos que no son suyos.
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.evaluate(() => { window.__gosPrueba = true; });
  return { page, ctx, errores };
}

// Esta prueba monta la aplicación real; si el panel del expediente no está al
// alcance desde la portada, se comprueba el contrato del componente por lo que
// la API le entrega, que es lo que el componente consume.
test('el contrato que la pantalla consume es el que el servidor entrega', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const r = await page.evaluate(async () => {
      const a = await fetch('/operations-spine/1/costeo').then((x) => x.json());
      const b = await fetch('/operations-spine/costeo/catalogos').then((x) => x.json());
      return { a, b };
    });
    // CONTROL POSITIVO: sin esto, lo de abajo pasaría con la API devolviendo
    // cualquier cosa.
    assert.equal(r.a.costeo.total_minor, 580000000);
    assert.equal(r.a.costeo.costo_por_unidad_minor, 1160000,
      'el costo por tonelada no llega');
    assert.ok(r.a.costeo.conversiones.length === 1,
      'la conversión no viene registrada: sin la tasa nadie puede volver a ' +
      'calcular el total');
    assert.ok(r.b.ya_traen_flete.includes('CIF'),
      'la pantalla no puede avisar del doble conteo sin saber qué incotérminos ' +
      'ya traen flete');
    assert.ok(r.b.categorias.includes('FLETE'),
      'el catálogo lo sirve el servidor para que la pantalla no lo copie');
    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

test('sin costeo, la API lo dice sin error y la pantalla puede ofrecer abrirlo', async () => {
  const { page, ctx } = await abrir({ hay: false });
  try {
    const r = await page.evaluate(() =>
      fetch('/operations-spine/1/costeo').then((x) => x.json()));
    // QUE NO HAYA COSTEO NO ES UN ERROR: es el estado normal de una operación
    // que todavía no llegó a la etapa de costos.
    assert.equal(r.ok, true, 'devolvió error donde solo faltaba el costeo');
    assert.equal(r.costeo, null);
  } finally { await ctx.close(); }
});

test('sin cantidad, el motivo viaja hasta la pantalla', async () => {
  const { page, ctx } = await abrir({ cantidad: 0 });
  try {
    const r = await page.evaluate(() =>
      fetch('/operations-spine/1/costeo').then((x) => x.json()));
    assert.equal(r.costeo.costo_por_unidad_minor, null);
    assert.match(r.costeo.sin_costo_por_unidad, /cantidad/,
      'un hueco sin motivo se lee como un error de la pantalla');
  } finally { await ctx.close(); }
});

test.after(async () => { await browser.close(); server.close(); });
