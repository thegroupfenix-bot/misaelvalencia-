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
//   (escritorio 1440 y móvil 390/320: sin desborde, sin capas ni modales)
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

async function abrir({ bodegas = BODEGAS, ancho = 1440, alto = 1000 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: ancho, height: alto },
    isMobile: ancho < 600, hasTouch: ancho < 600 });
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
    for (let i = 0; i < 50 && !enviados.some((x) => /locations$/.test(x.p)); i++) {
      await page.waitForTimeout(100);
    }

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

// ─── Escritorio y móvil: nada desborda ni se sale del viewport ──────────────
//
// Las rejillas de 2 y 3 columnas fijas empujaban campos y botones fuera de la
// pantalla a 320 px. Se mide en el navegador, con la bodega SIN moneda y una
// ficha de ubicaciones abierta para que los tres formularios existan a la vez.
async function medir(page) {
  return page.evaluate(() => {
    const de = document.documentElement, main = document.querySelector('main');
    const vw = de.clientWidth;
    const fuera = [];
    const sel = '[data-bodega-codigo],[data-bodega-nombre],[data-bodega-pais],' +
      '[data-bodega-moneda],[data-bodega-direccion],[data-crear-bodega],' +
      '[data-declarar-moneda],[data-ubicacion-codigo],[data-ubicacion-nombre],' +
      '[data-agregar-ubicacion]';
    const visibles = [];
    const angostos = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      const ancla = [...el.attributes].find((a) => a.name.startsWith('data-')).name;
      visibles.push(ancla);
      // Un campo de texto o selector debe ser utilizable: bajo 140 px una opción
      // como «COP — Peso colombiano» se corta. La versión anterior dejaba el
      // «Declarar» en una fila flex que a 320 px lo achicaba a ~105 px.
      if (/^(INPUT|SELECT)$/.test(el.tagName) && r.width < 140) {
        angostos.push(`${ancla}: ${r.width.toFixed(0)}px`);
      }
      if (r.width < 20 || r.height < 15 || r.left < -0.5 || r.right > vw + 0.5) {
        fuera.push(`${ancla}: left=${r.left.toFixed(0)} right=${r.right.toFixed(0)} vw=${vw}`);
      }
    }
    // Capas: nada fijo/absoluto que cubra la pantalla, ni bloqueo de scroll.
    const capas = [];
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      const r = el.getBoundingClientRect();
      if (r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.95 &&
          cs.display !== 'none' && cs.visibility !== 'hidden') {
        capas.push(el.tagName + '.' + el.className);
      }
    }
    return {
      vw, docScroll: de.scrollWidth - de.clientWidth,
      bodyScroll: document.body.scrollWidth - de.clientWidth,
      mainScroll: main ? main.scrollWidth - main.clientWidth : 0,
      hayMain: !!main, fuera, angostos, visibles, capas,
      dialogos: document.querySelectorAll('dialog[open],[role="dialog"],[aria-modal="true"],.modal,.backdrop').length,
      bloqueo: [de, document.body].map((e) => getComputedStyle(e).overflow)
        .filter((o) => o === 'hidden').length,
    };
  });
}

for (const [nombre, ancho, alto] of [
  ['escritorio 1440', 1440, 1000], ['móvil 390', 390, 844], ['móvil 320', 320, 640],
]) {
  test(`${nombre}: los tres formularios caben, se ven y se pueden accionar`,
    async () => {
      const { page, ctx, errores, enviados } = await abrir({ ancho, alto });
      try {
        await page.locator('[data-abrir-bodega="BG-PTO"]').click({ timeout: 10000 });
        await page.locator('[data-agregar-ubicacion]').waitFor({ timeout: 10000 });
        await page.locator('[data-declarar-moneda="BG-MIA"]').waitFor({ timeout: 10000 });

        const m = await medir(page);
        assert.ok(m.hayMain, 'no existe <main>');
        assert.equal(m.docScroll, 0, `documentElement desplaza ${m.docScroll}px en horizontal`);
        assert.equal(m.bodyScroll, 0, `body desplaza ${m.bodyScroll}px en horizontal`);
        assert.equal(m.mainScroll, 0, `main desplaza ${m.mainScroll}px en horizontal`);
        assert.deepEqual(m.fuera, [], `controles fuera del viewport o sin tamaño: ${m.fuera.join(' | ')}`);
        assert.deepEqual(m.angostos, [],
          `campos demasiado angostos para usarse (<140px): ${m.angostos.join(' | ')}`);
        assert.ok(m.visibles.length >= 10,
          `faltan controles (${m.visibles.length}/10): ${m.visibles.join(',')}`);
        assert.deepEqual(m.capas, [], `capa de pantalla completa: ${m.capas.join(',')}`);
        assert.equal(m.dialogos, 0, 'se creó un modal o dialog');
        assert.equal(m.bloqueo, 0, 'se bloqueó el scroll (overflow:hidden en html/body)');

        // Accionables: cada control se desplaza hasta verse y recibe el clic/escritura
        // en su centro (Playwright falla si otro elemento lo tapa).
        const envio = async (m, re) => {
          for (let i = 0; i < 50 && !enviados.some((x) => x.m === m && re.test(x.p)); i++) {
            await page.waitForTimeout(100);
          }
        };
        // Tras cada acción la lista se recarga: se espera cada envío y se
        // vuelve a esperar el control siguiente antes de usarlo.
        const tarjeta = page.locator('[data-bodega-codigo]');
        await tarjeta.scrollIntoViewIfNeeded();
        await tarjeta.fill('BG-RESP');
        await page.locator('[data-bodega-nombre]').fill('Bodega responsiva');
        await page.locator('[data-bodega-moneda]').selectOption('ZZK');
        await page.locator('[data-crear-bodega]').click({ timeout: 5000 });
        await envio('POST', /^\/procurement\/warehouses$/);

        const decl = page.locator('[data-declarar-moneda="BG-MIA"]');
        await decl.waitFor({ timeout: 10000 });
        await decl.selectOption('USD');
        await page.locator('[data-bodega="BG-MIA"]').getByRole('button', { name: /^Declarar$/ })
          .click({ timeout: 5000 });
        await envio('PATCH', /currency$/);

        const cod = page.locator('[data-ubicacion-codigo]');
        await cod.waitFor({ timeout: 10000 });
        await cod.fill('BAHIA-9');
        await page.locator('[data-agregar-ubicacion]').click({ timeout: 5000 });
        await envio('POST', /locations$/);

        const tipos = enviados.map((x) => `${x.m} ${x.p}`);
        assert.ok(tipos.includes('POST /procurement/warehouses'), `sin alta: ${tipos}`);
        assert.ok(tipos.includes('PATCH /procurement/warehouses/11/currency'), `sin PATCH: ${tipos}`);
        assert.ok(tipos.includes('POST /procurement/warehouses/10/locations'), `sin ubicación: ${tipos}`);

        const despues = await medir(page);
        assert.equal(despues.docScroll, 0, 'desborda tras accionar');
        assert.equal(despues.mainScroll, 0, 'main desborda tras accionar');
        assert.deepEqual(despues.capas, [], 'apareció una capa tras accionar');
        assert.equal(despues.dialogos, 0, 'apareció un dialog tras accionar');
        assert.deepEqual(errores, [], `errores: ${errores.join(' | ')}`);
      } finally { await ctx.close(); }
    });
}

// ─── GOS-512 · RECARGAR NO PUEDE BORRAR LO QUE SE ESTÁ ESCRIBIENDO ──────────
//
// La pantalla hacía `lista.cargando ? <Cargando/> : <lista/>`. En la PRIMERA
// carga está bien. En una RECARGA sustituía la lista entera por un texto, React
// desmontaba las filas, y con ellas se iban los campos no controlados de
// adentro.
//
// El efecto medido: elegir «USD» en declarar la moneda, crear una bodega —que
// recarga la lista— y el select vuelve a vacío. Y como lleva `required`,
// pulsar «Declarar» NO ENVÍA NADA y no lanza ningún error: el navegador muestra
// su burbuja de validación y el botón parece no hacer nada.
//
// Lo destapó la prueba de ancho móvil de arriba, porque en móvil la recarga
// alcanza a ocurrir entre elegir y pulsar. En escritorio pasaba por
// milisegundos, no porque estuviera bien. Esta prueba lo afirma DIRECTAMENTE,
// a ancho de escritorio y sin depender de ninguna carrera: si alguien revierte
// el arreglo, el mensaje dice qué se rompió en vez de hablar de anchos.
test('una recarga de la lista no borra lo que el usuario ya eligió', async () => {
  const { page, ctx, enviados } = await abrir();
  try {
    const sel = page.locator('[data-declarar-moneda="BG-MIA"]');
    await sel.selectOption('USD', { timeout: 10000 });
    assert.equal(await sel.inputValue(), 'USD', 'no quedó elegida de entrada');

    // Crear una bodega dispara `lista.recargar()`, que es lo que antes
    // desmontaba la fila de BG-MIA con su select adentro.
    await page.locator('[data-bodega-codigo]').fill('BG-RECARGA');
    await page.locator('[data-bodega-nombre]').fill('Bodega de recarga');
    await page.locator('[data-crear-bodega]').click();
    for (let i = 0; i < 40 && !enviados.some((x) => x.m === 'POST'
         && x.p === '/procurement/warehouses'); i++) {
      await page.waitForTimeout(50);
    }
    await page.waitForTimeout(400);

    assert.equal(await sel.inputValue(), 'USD',
      'la recarga borró la moneda que el usuario ya había elegido');

    // Y lo que importa de verdad: el botón SÍ envía después de la recarga.
    await page.locator('[data-bodega="BG-MIA"]')
      .getByRole('button', { name: /^Declarar$/ }).click({ timeout: 5000 });
    for (let i = 0; i < 40 && !enviados.some((x) => x.m === 'PATCH'); i++) {
      await page.waitForTimeout(50);
    }
    const patch = enviados.find((x) => x.m === 'PATCH');
    assert.ok(patch, `«Declarar» no envió nada tras la recarga: ${
      enviados.map((x) => x.m + ' ' + x.p).join(', ')}`);
    assert.equal(patch.body?.currency, 'USD');
  } finally { await ctx.close(); }
});
