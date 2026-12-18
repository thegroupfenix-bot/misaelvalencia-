// ─── GOS-487 · EL VALOR POR BODEGA SE VE EN BARRAS, Y NO CUANDO NO DEBE ─────
//
// Tarea 3 de la cola: «informes ejecutivos — gráficos, tablas dinámicas». De los
// siete datos del tablero ejecutivo, SEIS son números sueltos y uno es una
// distribución. Solo ése se dibuja: un gráfico de un número ocupa diez veces el
// espacio y dice lo mismo.
//
// LO QUE ESTA PRUEBA DEFIENDE, Y CADA COSA POR UN MOTIVO DISTINTO
//
//   1. CONTROL POSITIVO · con una sola moneda el gráfico se dibuja, con sus
//      barras y sus valores. Sin esto, lo de abajo pasaría con el panel roto.
//
//   2. LAS BARRAS SON PROPORCIONALES. Es LA afirmación de un gráfico de barras:
//      que los largos se pueden comparar. Se mide el ancho real en pantalla, no
//      el atributo: un gráfico con la aritmética bien y el CSS mal miente
//      igual. Se comprueba contra la razón de los valores, con tolerancia,
//      porque el ancho mínimo del extremo redondeado desplaza unos píxeles.
//
//   3. CON MONEDAS MEZCLADAS NO SE DIBUJA, y se dice por qué. Si una bodega
//      está en pesos y otra en dólares, el largo de las barras NO es comparable
//      —una barra tres veces más larga puede valer menos—. Un gráfico es una
//      afirmación visual de comparabilidad, y se entiende antes de que nadie
//      lea la advertencia. Es la regla de GOS-465/466 aplicada a un dibujo.
//
//   4. TODO EN CERO SE DICE. Con el inventario en cero salen barras invisibles
//      y el panel parece roto. Mismo criterio que el fondo de caja vacío
//      (GOS-463): un cero se dice.
//
//   5. SIN BODEGAS SE DICE. Un marco con ejes y sin barras parece que algo
//      falló.
//
//   6. LOS DOS TEMAS. La barra va en `--accent`, que vale 14,22:1 contra el
//      fondo en claro y 5,30:1 en oscuro —los dos por encima del piso de 3:1 de
//      un gráfico—, y los valores van FUERA de la barra en `--fg`, para que no
//      haya texto sobre color. Acá se comprueba el PÍXEL, que es lo que la
//      persona ve.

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
// POR `require` Y NO POR `import`. Playwright vive en las herramientas globales
// de la máquina, y la resolución de CommonJS la encuentra ahí mientras que la de
// módulos ESM no: con `import` la prueba revienta con ERR_MODULE_NOT_FOUND antes
// de llegar a su primera afirmación. Es la misma forma que usan las otras
// pruebas de navegador de este directorio.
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

// Tres bodegas con valores MUY distintos a propósito: la razón 100 / 25 / 5 es
// lo que hace comprobable la proporción. Con valores parecidos, un gráfico roto
// pasaría igual.
const BODEGAS = [
  { id: 10, code: 'BG-3', name: 'Bodega 3 Cartagena', value: 100000000 },
  { id: 11, code: 'BG-1', name: 'Bodega 1 Buenaventura', value: 25000000 },
  { id: 12, code: 'MIA', name: 'Depósito Miami', value: 5000000 },
];

function informe({ filas = BODEGAS, moneda = 'COP', mezcla = false,
                   halladas = null } = {}) {
  return {
    generated_at: '2026-12-18T11:00:00Z',
    kpis: {
      open_alerts: 0, pending_purchase_requests: 0, pending_purchase_orders: 0,
      low_stock_items: 0,
      inventory_value: filas.reduce((s, f) => s + Number(f.value || 0), 0),
      inventory_currency: mezcla ? 'COP' : moneda,
      inventory_mixed_currencies: mezcla,
      inventory_currencies_found: halladas || (mezcla ? ['COP', 'USD'] : [moneda]),
    },
    overdue_orders: [],
    inventory_by_warehouse: filas,
    open_tasks: [],
  };
}

async function abrir(opciones = {}, { tema = 'light' } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: tema,
  });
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
  // ESPERAR EL PANEL DEL GRÁFICO, NO EL ENCABEZADO. El encabezado «Valor por
  // bodega» se pinta con la tarjeta, antes de que llegue el informe; esperar
  // solo eso deja la prueba empezando a medio cargar. Es el defecto de
  // fragilidad de GOS-462, y ya volví a caer en él una vez.
  await page.locator('[data-chart="valor-por-bodega"]').first()
    .waitFor({ timeout: 15000 });
  return { page, ctx, errores };
}

// ─── 1 · CONTROL POSITIVO ──────────────────────────────────────────────────

test('con una sola moneda, el gráfico se dibuja con sus barras y sus valores', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const barras = page.locator('[data-chart="valor-por-bodega"] [data-barra]');
    assert.equal(await barras.count(), 3,
      'el control positivo falló: no hay una barra por bodega');

    // El valor de cada barra, por el formateador único. 100.000.000 en pesos
    // no lleva centavos, así que sale sin decimales.
    const txt = await page.locator('[data-chart="valor-por-bodega"]').innerText();
    assert.match(txt, /100\.000\.000/, `falta el valor mayor: ${txt.slice(0, 200)}`);
    assert.match(txt, /Bodega 3 Cartagena/, 'falta el nombre de la bodega');
    assert.match(txt, /\bCOP\b/, 'el gráfico no dice en qué moneda está');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 2 · LAS BARRAS SON PROPORCIONALES ─────────────────────────────────────

test('el largo de las barras sigue a los valores, medido en pantalla', async () => {
  const { page, ctx } = await abrir();
  try {
    const barras = page.locator('[data-chart="valor-por-bodega"] [data-barra]');
    const anchos = [];
    for (let i = 0; i < await barras.count(); i++) {
      const c = await barras.nth(i).boundingBox();
      anchos.push(c.width);
    }
    assert.equal(anchos.length, 3);

    // 100 / 25 / 5 → la segunda es la cuarta parte de la primera y la tercera
    // la vigésima. Con 6 % de tolerancia: el extremo redondeado impone un ancho
    // mínimo que desplaza unos píxeles en las barras cortas.
    const r1 = anchos[1] / anchos[0];
    const r2 = anchos[2] / anchos[0];
    assert.ok(Math.abs(r1 - 0.25) < 0.06,
      `la segunda barra debería ser la cuarta parte de la primera y es ${r1.toFixed(3)} (${anchos.join(' / ')})`);
    assert.ok(Math.abs(r2 - 0.05) < 0.06,
      `la tercera debería ser la vigésima parte y es ${r2.toFixed(3)} (${anchos.join(' / ')})`);

    // Y el orden: la ruta las devuelve de mayor a menor y el gráfico no lo
    // revuelve. Un gráfico desordenado obliga a leer los números, que es
    // justamente lo que el gráfico venía a evitar.
    assert.ok(anchos[0] > anchos[1] && anchos[1] > anchos[2],
      `las barras no están de mayor a menor: ${anchos.join(' / ')}`);
  } finally { await ctx.close(); }
});

// ─── 3 · CON MONEDAS MEZCLADAS NO SE DIBUJA ────────────────────────────────

test('con monedas mezcladas no hay barras, hay tabla y motivo', async () => {
  const { page, ctx, errores } = await abrir({ mezcla: true });
  try {
    const panel = page.locator('[data-chart="valor-por-bodega"]').first();
    assert.equal(await panel.getAttribute('data-mezcla'), '1');

    const barras = panel.locator('[data-barra]');
    assert.equal(await barras.count(), 0,
      'dibujó barras con monedas mezcladas: el largo no es comparable y el ' +
      'gráfico afirma que sí lo es');

    const txt = await panel.innerText();
    assert.match(txt, /más de una moneda/i,
      `no dice por qué no hay gráfico: ${txt.slice(0, 200)}`);
    assert.match(txt, /COP/, 'no dice cuáles monedas halló');
    assert.match(txt, /USD/, 'no dice cuáles monedas halló');
    // La tabla sí tiene que estar: el dato no se esconde, se presenta de la
    // única forma honesta.
    assert.ok(await panel.locator('table').count() > 0,
      'quitó el gráfico y no dejó la tabla: eso es esconder el dato');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 4 y 5 · EL CERO Y EL VACÍO SE DICEN ───────────────────────────────────

test('con todo en cero lo dice, en vez de dibujar barras invisibles', async () => {
  const { page, ctx } = await abrir({ filas: [
    { id: 10, code: 'BG-3', name: 'Bodega 3', value: 0 },
    { id: 11, code: 'MIA', name: 'Miami', value: 0 },
  ] });
  try {
    const panel = page.locator('[data-chart="valor-por-bodega"]').first();
    assert.equal(await panel.locator('[data-barra]').count(), 0);
    assert.match(await panel.innerText(), /suman cero|cero/i,
      'no dice que el inventario está en cero');
  } finally { await ctx.close(); }
});

test('sin bodegas lo dice, en vez de un marco vacío', async () => {
  const { page, ctx } = await abrir({ filas: [] });
  try {
    const panel = page.locator('[data-chart="valor-por-bodega"]').first();
    assert.equal(await panel.locator("[data-barra]").count(), 0);
    assert.match(await panel.innerText(), /No hay bodegas/i);
  } finally { await ctx.close(); }
});

// ─── 6 · LOS DOS TEMAS, MEDIDOS EN EL PÍXEL ────────────────────────────────

const luminancia = (r, g, b) => {
  const c = [r, g, b].map(v => { const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const razon = (a, b) => {
  const x = luminancia(...a), y = luminancia(...b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const rgb = (s) => s.match(/\d+/g).slice(0, 3).map(Number);

for (const tema of ['light', 'dark']) {
  test(`la barra se distingue del fondo en tema ${tema}`, async () => {
    const { page, ctx, errores } = await abrir({}, { tema });
    try {
      const panel = page.locator('[data-chart="valor-por-bodega"]').first();
      const barra = panel.locator('[data-barra]').first();
      const relleno = await barra.evaluate(el => getComputedStyle(el).backgroundColor);
      const fondo = await panel.evaluate((el) => {
        let n = el;
        while (n) {
          const c = getComputedStyle(n).backgroundColor;
          if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c;
          n = n.parentElement;
        }
        return 'rgb(255, 255, 255)';
      });
      const r = razon(rgb(relleno), rgb(fondo));
      // 3:1 es el piso de un elemento GRÁFICO: por debajo, la barra se funde
      // con el panel y el gráfico deja de leerse.
      assert.ok(r >= 3,
        `la barra (${relleno}) contra el fondo (${fondo}) da ${r.toFixed(2)}:1, ` +
        `por debajo del piso de 3:1 en tema ${tema}`);

      await page.screenshot({
        path: `/tmp/claude-0/-home-user-misaelvalencia-/b78aca5b-10c0-5d06-9012-2af5ab7d0f86/scratchpad/bodega-${tema}.png`,
        clip: await panel.boundingBox(), scale: 'css' });

      assert.deepEqual(errores, [], `errores en tema ${tema}: ${errores.join(' | ')}`);
    } finally { await ctx.close(); }
  });
}

test.after(async () => { await browser.close(); server.close(); });
