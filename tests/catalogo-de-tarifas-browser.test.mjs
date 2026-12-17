// GOS-455 · El catálogo de tarifas se abre y sus desplegables traen opciones.
//
// POR QUÉ NO BASTA EL BARRIDO DE PANTALLAS EN BLANCO: ése recorre los ítems del
// menú y comprueba que cada pantalla pinte algo. La pestaña «Catálogo de
// tarifas» está DENTRO de la pantalla de tarifas, detrás de un botón, así que
// el barrido nunca la abre: la pantalla pinta «Liquidar» y el barrido se da por
// satisfecho.
//
// Y lo que más puede fallar acá es justo lo que no se ve: los tres desplegables
// —clase de tarifa, base de cobro y prorrateo— no tienen sus valores escritos en
// la pantalla. Los PIDEN al servidor, para no ser una segunda copia de las
// listas contra las que el servidor valida. Si esa petición falla o devuelve
// otra forma, los desplegables salen VACÍOS: la pantalla se ve bien, no hay
// error en consola, y no se puede cargar un solo concepto.
//
// Un desplegable vacío es un fallo silencioso, que es la clase de defecto que
// este repositorio lleva todo el día encontrando. Por eso esta prueba cuenta las
// opciones, no la presencia del elemento.
//
// Se corre así:
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/catalogo-de-tarifas-browser.test.mjs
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

const json = (route, body) => route.fulfill({
  status: 200, contentType: 'application/json', body: JSON.stringify(body) });

// Las tres listas que el servidor sirve en /tariffs/service-chain. Acá se
// simulan con valores DISTINTOS de los reales a propósito: si la pantalla los
// tuviera escritos por dentro, las opciones que aparezcan serían las de verdad
// y no éstas, y la prueba lo nota.
const CLASES = ['CLASE_UNO', 'CLASE_DOS', 'CLASE_TRES'];
const BASES = ['BASE_UNO', 'BASE_DOS'];
const PRORRATEOS = ['PRORRATEO_UNO', 'PRORRATEO_DOS'];

const TARIFA_BORRADOR = {
  id: 7, code: 'PRUEBA-2027', name: 'Tarifa de prueba', provider: 'Muelle Ficticio',
  status: 'BORRADOR', currency: 'COP', valid_from: '2027-01-01', valid_until: null,
  items: 0,
};

async function abrirCatalogo() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
    // El menú se arma de los módulos ASIGNADOS; sin ninguno cae a una lista
    // fija que —hasta GOS-456— no incluía el tarifario. Acá se asigna, que es
    // el caso del usuario bien configurado.
    if (p === '/access/my-modules') {
      return json(route, { modules: [
        { code: 'tariffs', name: 'Tarifario Portuario', icon: 'ti-anchor' },
      ] });
    }
    if (p === '/tariffs/service-chain') {
      return json(route, { ok: true, chain: [], rate_types: CLASES,
                           basis_types: BASES, prorate_types: PRORRATEOS });
    }
    if (p === '/tariffs') return json(route, { ok: true, tariffs: [TARIFA_BORRADOR] });
    if (p === '/tariffs/7') {
      return json(route, { ok: true, tariff: TARIFA_BORRADOR, items: [] });
    }
    // Todo lo demás de la API, vacío: la pantalla tiene que funcionar sin datos.
    if (RUTAS_DE_API.test(p)) {
      return json(route, []);
    }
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

  // Llegar a tarifas por el menú, y de ahí a la pestaña del catálogo. Se busca
  // por el texto que ve la persona: si el botón se renombra, la prueba falla y
  // eso está bien, porque significa que el camino cambió.
  await page.getByText(/Tarifario Portuario/i).first().click({ timeout: 15000 });
  await page.getByRole('button', { name: /Catálogo de tarifas/i }).click({ timeout: 15000 });

  return { page, ctx, errores };
}

test('la pestaña del catálogo se abre y deja crear una versión', async () => {
  const { page, ctx, errores } = await abrirCatalogo();
  try {
    await page.getByText(/Cargar una versión nueva de tarifa/i)
      .first().waitFor({ timeout: 15000 });

    // El botón arranca deshabilitado: código, nombre, proveedor y fecha son
    // obligatorios en el servidor, así que ofrecerlo antes sería ofrecer un
    // fallo.
    const crear = page.getByRole('button', { name: /Crear versión en borrador/i });
    assert.equal(await crear.isDisabled(), true,
      'el botón de crear estaba habilitado con el formulario vacío: el ' +
      'servidor lo rechazaría con CODE_REQUIRED, y un botón que falla por algo ' +
      'que la pantalla ya podía saber enseña a desconfiar de los botones.');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('los tres desplegables traen las opciones que manda el servidor', async () => {
  const { page, ctx, errores } = await abrirCatalogo();
  try {
    // Abrir los conceptos de la tarifa en borrador: ahí viven los desplegables.
    await page.getByRole('button', { name: /^Conceptos$/i }).first()
      .click({ timeout: 15000 });

    // ESPERAR ANTES DE LEER. Contar sin esperar pasa sola y falla dentro de la
    // suite completa, no porque el código cambie sino porque bajo carga el
    // formulario todavía no se pintó. Una prueba cuyo resultado depende de lo
    // ocupada que esté la máquina enseña a mirar un rojo y volver a correr.
    await page.getByText(/Agregar un concepto/i).first().waitFor({ timeout: 15000 });

    const opciones = await page.evaluate(() =>
      [...document.querySelectorAll('select')].map(s =>
        [...s.options].map(o => o.value)));

    assert.ok(opciones.length >= 3,
      `esperaba al menos tres desplegables y encontré ${opciones.length}. Sin ` +
      `ellos no se puede elegir clase de tarifa, base de cobro ni prorrateo, y ` +
      `los tres cambian la cifra que se cobra.`);

    const todas = opciones.flat();
    for (const v of [...CLASES, ...BASES, ...PRORRATEOS]) {
      assert.ok(todas.includes(v),
        `el desplegable no ofrece «${v}», que es uno de los valores que el ` +
        `servidor mandó en /tariffs/service-chain. O la pantalla no los está ` +
        `leyendo, o los tiene escritos por dentro —que es la segunda copia que ` +
        `esta pantalla existe para no tener—.\n\nLo que sí ofrece: ` +
        `${JSON.stringify(opciones)}`);
    }

    // Y ninguno vacío: tres listas vacías pasarían cualquier comprobación de
    // presencia y dejarían la pantalla inservible.
    for (const [i, o] of opciones.entries()) {
      assert.ok(o.length > 0,
        `el desplegable ${i + 1} salió sin una sola opción: la pantalla se ve ` +
        `bien y no se puede cargar un concepto.`);
    }

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('y una tarifa VIGENTE no ofrece tocar sus conceptos', async () => {
  // El contrapeso. El servidor se niega a modificar una tarifa vigente —«cree
  // una nueva versión»— y la pantalla no debe ofrecer lo que el servidor va a
  // rechazar. Sin esta afirmación, cerrar el hueco podría dejar el formulario
  // visible sobre una vigente, que es prometer una edición imposible.
  TARIFA_BORRADOR.status = 'VIGENTE';
  const { page, ctx } = await abrirCatalogo();
  try {
    await page.getByRole('button', { name: /^Conceptos$/i }).first()
      .click({ timeout: 15000 });
    await page.getByText(/sus conceptos ya no se tocan/i)
      .first().waitFor({ timeout: 15000 });

    const agregar = page.getByRole('button', { name: /Agregar concepto/i });
    assert.equal(await agregar.count(), 0,
      'sobre una tarifa VIGENTE la pantalla ofrecía agregar conceptos, y el ' +
      'servidor lo rechaza con TARIFF_IS_CURRENT.');
  } finally {
    TARIFA_BORRADOR.status = 'BORRADOR';
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
