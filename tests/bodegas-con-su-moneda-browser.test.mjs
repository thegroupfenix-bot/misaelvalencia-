// GOS-510 · La bodega se crea CON su moneda, y la que no la tiene lo dice.
//
// QUÉ ESTABA MAL
//
// `POST /procurement/warehouses` acepta `currency` y la valida contra el motor
// de dinero. El formulario que existía pedía código, nombre, país y dirección
// —y NO la moneda—, así que toda bodega creada desde la aplicación nacía con
// moneda nula. La moneda de la bodega es la que valora su inventario y la que
// heredan sus movimientos: una bodega sin moneda recibe mercancía y la valora
// en nada.
//
// Y `PATCH /warehouses/:id/currency` existe justamente para declararla después
// —el servidor lo construyó para las bodegas nacidas antes de la columna— y no
// tenía pantalla ninguna. O sea que una bodega nacida sin moneda no podía
// recibirla nunca sin entrar a la base a mano.
//
// Las ubicaciones (`GET/POST /warehouses/:id/locations`) estaban en la misma
// situación: construidas, probadas, sin una sola pantalla que las llamara.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. el formulario de crear OFRECE la moneda, que es el hueco que cerró;
//   2. las monedas salen de `/finance/currencies` —el motor— y no de una lista
//      escrita en la pantalla: la contraprueba sirve una moneda inventada y
//      exige verla, porque una lista propia no la tendría;
//   3. una bodega sin moneda SE SEÑALA y ofrece declararla, en vez de verse
//      igual que una que sí la tiene;
//   4. declarar la moneda avisa que los movimientos viejos NO se reescriben,
//      porque eso es lo que el servidor hace y callarlo haría creer lo
//      contrario a quien lo declara;
//   5. las ubicaciones se ven y se agregan contra SU bodega;
//   6. y hay UN SOLO formulario de crear bodega: el panel reemplazó al viejo,
//      no se sumó al lado. Dos formularios para lo mismo es la redundancia que
//      el dueño prohibió, y el viejo era el que no pedía moneda.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/bodegas-con-su-moneda-browser.test.mjs
import { test, after } from 'node:test';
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

// El navegador se cierra DESPUÉS de las pruebas, no en el cuerpo del módulo:
// node:test corre las pruebas cuando el módulo ya terminó, así que cerrarlo
// arriba las deja a todas con «browser has been closed».
after(async () => { await browser.close(); server.close(); });

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body) });

// Una CON moneda y una SIN, que es lo que distingue «señala la que falta» de
// «pinta a todas igual».
const BODEGAS = [
  { id: 10, code: 'BG-PTO', name: 'Bodega puerto', country: 'CO',
    address: 'Muelle 4', currency: 'COP', active: 1 },
  { id: 11, code: 'BG-MIA', name: 'Bodega Miami', country: 'US',
    address: null, currency: null, active: 1 },
];

// `ZZK` no existe en ninguna parte salvo acá. Si la pantalla la muestra es
// porque la leyó del servidor; una lista escrita en el archivo no la tendría.
const MONEDAS = {
  USD: { exponent: 2, displayExponent: 2, symbol: 'US$', name: 'Dólar estadounidense' },
  COP: { exponent: 2, displayExponent: 0, symbol: '$',   name: 'Peso colombiano' },
  ZZK: { exponent: 2, displayExponent: 2, symbol: 'Z$',  name: 'Moneda de prueba' },
};

const UBICACIONES = [
  { id: 71, warehouse_id: 10, code: 'PATIO-1', name: 'Patio de graneles', active: 1 },
  { id: 72, warehouse_id: 10, code: 'SILO-A',  name: null, active: 1 },
];

async function abrir({ bodegas = BODEGAS } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const errores = [];
  const enviados = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    const m = route.request().method();

    if (m !== 'GET') {
      enviados.push({ m, p, body: route.request().postDataJSON?.() ?? null });
      return json(route, { ok: true, id: 99 }, 201);
    }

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
    if (p === '/procurement/warehouses') return json(route, bodegas);
    if (p === '/finance/currencies') {
      return json(route, { ok: true, default: 'COP', currencies: MONEDAS });
    }
    if (/^\/procurement\/warehouses\/\d+\/locations$/.test(p)) {
      const id = Number(p.split('/')[3]);
      return json(route, { ok: true,
        locations: UBICACIONES.filter((x) => x.warehouse_id === id) });
    }
    // Todo lo demás que no sea un archivo estático se responde vacío.
    if (!/\.(js|css|html|woff2?|png|svg|ico|map)$/.test(p) && p !== '/') {
      return json(route, []);
    }
    return route.continue();
  });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('console', (mm) => {
    if (mm.type() !== 'error') return;
    const t = mm.text();
    if (/Failed to load resource|net::ERR_/.test(t)) return;
    errores.push(t.slice(0, 200));
  });

  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.getByText(/Compras e Inventario/i).first().click({ timeout: 15000 });
  await page.getByRole('button', { name: /^Catálogo$/i }).first()
    .click({ timeout: 15000 });
  // Esperar el panel mismo, no el encabezado de la pestaña: el encabezado se
  // pinta antes de que lleguen las bodegas.
  await page.locator('[data-crear-bodega]').first().waitFor({ timeout: 15000 });

  return { page, ctx, errores, enviados };
}

test('el formulario de crear bodega ofrece la moneda', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const sel = page.locator('[data-bodega-moneda]');
    assert.equal(await sel.count(), 1,
      'el formulario de crear no ofrece la moneda: es el hueco que este cambio cierra');

    // Y las tres piezas que el servidor exige tienen que estar.
    for (const anc of ['data-bodega-codigo', 'data-bodega-nombre']) {
      assert.equal(await page.locator(`[${anc}]`).count(), 1, `falta ${anc}`);
    }
    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

test('las monedas salen del motor y no de una lista de la pantalla', async () => {
  const { page, ctx } = await abrir();
  try {
    const opciones = await page.locator('[data-bodega-moneda] option')
      .allTextContents();
    const texto = opciones.join(' | ');
    assert.ok(/ZZK/.test(texto),
      `la pantalla no leyó las monedas del servidor: ${texto}`);
    assert.ok(/Moneda de prueba/.test(texto),
      'muestra el código pero no el nombre que sirvió el motor');
  } finally { await ctx.close(); }
});

test('la bodega sin moneda se señala y ofrece declararla', async () => {
  const { page, ctx } = await abrir();
  try {
    await page.getByText(/Moneda sin declarar/i).first()
      .waitFor({ timeout: 10000 });

    // La que SÍ la tiene no debe ofrecer el formulario de declararla.
    assert.equal(await page.locator('[data-declarar-moneda="BG-PTO"]').count(), 0,
      'ofrece declarar la moneda de una bodega que ya la tiene');
    assert.equal(await page.locator('[data-declarar-moneda="BG-MIA"]').count(), 1,
      'no ofrece declarar la moneda de la bodega que no la tiene');
  } finally { await ctx.close(); }
});

test('declarar la moneda avisa que los movimientos viejos no se reescriben',
  async () => {
    const { page, ctx, enviados } = await abrir();
    try {
      await page.locator('[data-declarar-moneda="BG-MIA"]')
        .selectOption('USD', { timeout: 10000 });
      await page.getByRole('button', { name: /^Declarar$/ }).first().click();

      await page.getByText(/no se reescriben/i).first()
        .waitFor({ timeout: 10000 });

      const patch = enviados.find((x) => x.m === 'PATCH');
      assert.ok(patch, `no se envió el PATCH: ${JSON.stringify(enviados)}`);
      assert.equal(patch.p, '/procurement/warehouses/11/currency',
        'el PATCH no va contra la bodega que se está declarando');
      assert.equal(patch.body?.currency, 'USD');
    } finally { await ctx.close(); }
  });

test('las ubicaciones se ven y se agregan contra su bodega', async () => {
  const { page, ctx, enviados } = await abrir();
  try {
    await page.locator('[data-abrir-bodega="BG-PTO"]').click({ timeout: 10000 });
    await page.locator('[data-ubicacion="PATIO-1"]').first()
      .waitFor({ timeout: 10000 });
    assert.equal(await page.locator('[data-ubicacion="SILO-A"]').count(), 1,
      'no lista la ubicación sin nombre: el código basta para existir');

    await page.locator('[data-ubicacion-codigo]').fill('BAHIA-2');
    await page.locator('[data-agregar-ubicacion]').click();

    const post = enviados.find((x) => x.m === 'POST' && /locations$/.test(x.p));
    assert.ok(post, `no se envió la ubicación: ${JSON.stringify(enviados)}`);
    assert.equal(post.p, '/procurement/warehouses/10/locations',
      'la ubicación no se envía contra la bodega abierta');
    assert.equal(post.body?.code, 'BAHIA-2');
  } finally { await ctx.close(); }
});

test('hay UN SOLO formulario de crear bodega', async () => {
  // El panel REEMPLAZÓ al formulario viejo. Si quedaran los dos, el viejo
  // seguiría creando bodegas sin moneda y este cambio no habría servido de
  // nada: la pantalla ofrecería la forma correcta y la incorrecta a la vez.
  const { page, ctx } = await abrir();
  try {
    assert.equal(await page.locator('[data-crear-bodega]').count(), 1,
      'hay más de un formulario de crear bodega');
    const botones = await page.getByRole('button', { name: /^Crear bodega$/ })
      .count();
    assert.equal(botones, 1, `hay ${botones} botones «Crear bodega»`);
  } finally { await ctx.close(); }
});

test('una bodega recién creada se envía con su moneda', async () => {
  const { page, ctx, enviados } = await abrir();
  try {
    await page.locator('[data-bodega-codigo]').fill('BG-NUEVA');
    await page.locator('[data-bodega-nombre]').fill('Bodega nueva');
    await page.locator('[data-bodega-moneda]').selectOption('ZZK');
    await page.locator('[data-crear-bodega]').click();

    const post = enviados.find((x) => x.m === 'POST' &&
      x.p === '/procurement/warehouses');
    assert.ok(post, `no se envió el alta: ${JSON.stringify(enviados)}`);
    assert.equal(post.body?.currency, 'ZZK',
      'la moneda elegida no llegó al servidor');
    assert.equal(post.body?.code, 'BG-NUEVA');
  } finally { await ctx.close(); }
});

test('sin bodegas lo dice, en vez de quedarse en blanco', async () => {
  const { page, ctx, errores } = await abrir({ bodegas: [] });
  try {
    await page.getByText(/Todavía no hay ninguna bodega/i).first()
      .waitFor({ timeout: 10000 });
    await page.getByText(/no tiene dónde descargar/i).first()
      .waitFor({ timeout: 10000 });
    assert.deepEqual(errores, [], `errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});
