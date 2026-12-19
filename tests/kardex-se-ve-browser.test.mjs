// GOS-473 · El kardex se ve, con su signo y su moneda por fila.
//
// `GET /procurement/kardex` existía y ninguna pantalla la llamaba. La pantalla
// de inventario muestra las EXISTENCIAS —cuánto hay— y tiene el formulario para
// registrar un movimiento. Lo que no había es la lista de los movimientos: se
// podía registrar una salida y no ver ninguna salida registrada.
//
// Para inventario, el kardex ES el rastro. La existencia es el saldo; el kardex
// es de dónde salió ese saldo. Sin él, una cifra que no cuadra con la bodega
// física no se puede explicar.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. la pestaña existe y lista los movimientos;
//   2. el SIGNO va pegado a la cantidad —entró o salió— porque un kardex se lee
//      por la cantidad, y cruzar a otra columna para saber el sentido es cómo se
//      lee mal una cifra;
//   3. el costo va con la moneda DE SU FILA: cada bodega declara la suya y dos
//      filas del mismo kardex pueden estar en monedas distintas;
//   4. la CAUSA del ajuste se muestra: el módulo la exige al registrar, y
//      pedirla sin mostrarla nunca es pedir un dato que no sirve;
//   5. el filtro por artículo vuelve a pedir al servidor —no filtra en la
//      pantalla—, porque el servidor trae un tope de mil filas y filtrar sobre
//      un tope ya aplicado deja fuera lo que estaba más atrás;
//   6. y si llegan mil, lo dice: un kardex truncado en silencio miente sobre
//      cuándo empezó el movimiento de un artículo.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/kardex-se-ve-browser.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const DIST = process.env.DIST || '/tmp/glv-dist';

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

const ITEMS = [
  { id: 1, sku: 'SAC-50', name: 'Saco de 50 kg' },
  { id: 2, sku: 'EST-01', name: 'Estiba de madera' },
];
const BODEGAS = [
  { id: 10, code: 'BG-3', name: 'Bodega 3', warehouse_currency: 'COP' },
  { id: 11, code: 'MIA', name: 'Miami', warehouse_currency: 'USD' },
];

// Dos filas en MONEDAS DISTINTAS a propósito: es el caso que distingue «muestra
// la moneda de la fila» de «muestra una moneda fija».
const MOVIMIENTOS = [
  { id: 501, item_id: 1, sku: 'SAC-50', name: 'Saco de 50 kg',
    warehouse_id: 10, warehouse_code: 'BG-3', warehouse_name: 'Bodega 3',
    lot_code: 'L-2026-08', movement_type: 'issue', quantity: 120,
    unit_cost: 4500, currency: 'COP', adjustment_cause: null,
    notes: 'Despacho a cliente', created_at: '2026-12-17T15:40:00' },
  { id: 502, item_id: 2, sku: 'EST-01', name: 'Estiba de madera',
    warehouse_id: 11, warehouse_code: 'MIA', warehouse_name: 'Miami',
    lot_code: null, movement_type: 'adjustment_out', quantity: 3,
    unit_cost: 12.5, currency: 'USD', adjustment_cause: 'MERMA',
    notes: 'Rotas en el descargue', created_at: '2026-12-17T11:05:00' },
];

async function abrir({ movimientos = MOVIMIENTOS } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errores = [];
  const pedidos = [];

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
    if (p === '/procurement/items') return json(route, ITEMS);
    if (p === '/procurement/warehouses') return json(route, BODEGAS);
    if (p === '/procurement/kardex') {
      pedidos.push(u.search);
      const itemId = u.searchParams.get('item_id');
      // El servidor filtra: la prueba lo imita para poder comprobar que la
      // pantalla PIDE de nuevo en vez de filtrar lo que ya tenía.
      return json(route, itemId
        ? movimientos.filter(m => String(m.item_id) === itemId)
        : movimientos);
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
  await page.getByRole('button', { name: /^Kardex$/i }).first()
    .click({ timeout: 15000 });
  await page.getByText(/qué movimientos hubo/i).first().waitFor({ timeout: 15000 });

  // ESPERAR LA TABLA, NO EL ENCABEZADO. El encabezado está en la tarjeta del
  // filtro y se pinta antes de que llegue la respuesta; esperar solo eso dejaba
  // a cada prueba empezando con la tabla a medio cargar. Pasaba sola y fallaba
  // en la suite: es el mismo defecto de fragilidad que corregí en GOS-462, y
  // acá volví a caer en él.
  await page.locator('table').first().waitFor({ timeout: 15000 });

  return { page, ctx, errores, pedidos };
}

test('la pestaña lista los movimientos con su signo', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    // Una salida de 120 tiene que verse como salida, con el signo pegado.
    await page.getByText('−120').first().waitFor({ timeout: 10000 });
    assert.ok(await page.getByText(/Salida/).count() > 0, 'falta el tipo en palabras');
    assert.ok(await page.getByText('L-2026-08').count() > 0,
      'falta el lote: en inventario de alimentos el lote es lo que se rastrea');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('el costo va con la moneda de SU fila, no con una fija', async () => {
  // Dos bodegas, dos monedas. Es el defecto que GOS-465 cerró en el PDF: poner
  // el símbolo equivocado sobre una cifra correcta no falla, y solo lo nota
  // quien conozca la operación.
  const { page, ctx } = await abrir();
  try {
    // GOS-508 · SE ESPERA LA FILA, NO SE CUENTA Y YA.
    //
    // Acá había `getByText(...).count()`, y `count()` NO espera: devuelve lo
    // que haya en el DOM en ese instante. Si la tabla todavía no se dibujó,
    // cuenta cero y la prueba falla sin que nada esté mal.
    //
    // Fallaba una de cada cuatro corridas. Una prueba inestable es un defecto
    // en sí misma: enseña a volver a correrla hasta que pase, y así es como
    // se acaba ignorando una falla de verdad. La de abajo, la del dólar, ya
    // usaba `waitFor` --por eso nunca falló-- así que la diferencia estaba a
    // la vista en el mismo bloque.
    const cop = page.getByText(/4\.500/).first();
    await cop.waitFor({ timeout: 10000 });

    const usd = page.getByText(/12,50/).first();
    await usd.waitFor({ timeout: 10000 });
    const texto = await usd.textContent();
    assert.match(texto, /US\$|USD/,
      `el costo en dólares salió como «${texto}». Cada bodega declara su moneda ` +
      `y dos filas del mismo kardex pueden estar en monedas distintas.`);
  } finally {
    await ctx.close();
  }
});

test('la causa del ajuste se muestra', async () => {
  // El módulo la EXIGE al registrar un ajuste, justamente para poder explicarlo
  // después. Pedirla y no mostrarla nunca es pedir un dato que no sirve.
  const { page, ctx } = await abrir();
  try {
    await page.getByText(/Merma/).first().waitFor({ timeout: 10000 });
    assert.ok(await page.getByText(/Rotas en el descargue/).count() > 0,
      'falta la nota: la causa dice QUÉ clase de ajuste y la nota dice qué pasó');
  } finally {
    await ctx.close();
  }
});

test('filtrar por artículo vuelve a pedir al servidor', async () => {
  // No filtra lo que ya tiene. El servidor trae un tope de mil filas: filtrar
  // sobre un tope ya aplicado deja fuera los movimientos que estaban más atrás,
  // y el resultado se ve igual de completo que uno que sí lo está.
  const { page, ctx, pedidos } = await abrir();
  try {
    const antes = pedidos.length;
    await page.getByRole('combobox').first().selectOption('2');
    await page.waitForTimeout(700);

    assert.ok(pedidos.length > antes,
      'cambiar el filtro no volvió a pedir: la pantalla está filtrando lo que ' +
      'ya tenía, y eso pierde lo que quedó fuera del tope de mil.');
    assert.match(pedidos[pedidos.length - 1], /item_id=2/,
      `el último pedido fue «${pedidos[pedidos.length - 1]}»: el filtro no viajó.`);

    // Y la tabla queda con lo del artículo pedido. Se busca DENTRO de la
    // tabla: los códigos también están en las opciones ocultas del desplegable,
    // y mi primera versión encontró el <option> en vez de la celda.
    const tabla = page.locator('table');
    await tabla.getByText('EST-01').first().waitFor({ timeout: 10000 });
    assert.equal(await tabla.getByText('SAC-50').count(), 0,
      'quedó una fila de otro artículo después de filtrar');
  } finally {
    await ctx.close();
  }
});

test('si llega el tope de mil, lo dice', async () => {
  // Un kardex truncado en silencio miente sobre cuándo empezó el movimiento de
  // un artículo, y quien lo use para cuadrar una bodega no se entera.
  const mil = Array.from({ length: 1000 }, (_, i) => ({
    ...MOVIMIENTOS[0], id: 1000 + i,
  }));
  const { page, ctx } = await abrir({ movimientos: mil });
  try {
    await page.getByText(/es el tope/i).first().waitFor({ timeout: 15000 });
    assert.ok(await page.getByText(/acote por artículo o por bodega/i).count() > 0,
      'dice que hay tope y no dice qué hacer');
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
