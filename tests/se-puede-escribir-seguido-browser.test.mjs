// GOS-516/517 · Se escribe seguido, y el desplegable no ofrece lo que el
// servidor rechaza.
//
// LOS DOS DEFECTOS QUE EL DUEÑO ENCONTRÓ USANDO LA APLICACIÓN
//
// 1 · SE ESCRIBÍA UNA SOLA TECLA Y HABÍA QUE VOLVER A HACER CLIC.
//
// `Label` y `Field` estaban declarados DENTRO del cuerpo de
// `CommercialNewQuote`. Cada tecla cambia el estado, el componente se vuelve a
// dibujar, y en ese dibujo `Field` y `Label` son funciones NUEVAS. React
// compara el tipo de componente de una posición a la siguiente: si cambió,
// desmonta el subárbol y monta otro. O sea que cada tecla destruía el `<input>`
// y creaba uno nuevo, sin foco.
//
// El valor nunca se perdía —vive en el estado del padre—, así que leyendo el
// código del formulario todo parece correcto. Lo que se perdía era el foco del
// navegador, que no está en ningún estado de React.
//
// 2 · EL DESPLEGABLE OFRECÍA 193 PAÍSES Y EL SERVIDOR ACEPTA 61.
//
// La lista salía de `WORLD_COUNTRIES`, escrita en el frontend. El servidor
// valida contra `country_catalog`. El dueño eligió Venezuela —que está en la
// lista y no en el catálogo— y recibió «VE no es un país del catálogo» después
// de llenar todo el formulario.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. se escriben CINCO caracteres seguidos y llegan los cinco. Es la
//      reproducción exacta del defecto: con él, solo llegaba el primero;
//   2. el foco sigue en el mismo campo después de escribir, que es la causa
//      medida directamente y no por su síntoma;
//   3. lo mismo en un campo de texto, no solo en uno numérico, porque el
//      defecto no era del tipo de campo sino del remontaje;
//   4. el desplegable de países ofrece lo que el servidor sirve, y NADA más:
//      la contraprueba sirve un catálogo de dos países y exige ver dos;
//   5. un país que el servidor no tiene NO aparece, aunque esté en la lista de
//      193 del frontend —se usa Venezuela, que es el caso real—;
//   6. y mientras el catálogo carga lo dice, en vez de parecer que no hay
//      países.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/se-puede-escribir-seguido-browser.test.mjs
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
after(async () => { await browser.close(); server.close(); });

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body) });

// DOS países a propósito, y ninguno es Venezuela: es lo que distingue «lee el
// catálogo» de «sigue usando la lista de 193 del frontend».
const CATALOGO = [
  { code: 'CO', name: 'Colombia', name_es: 'Colombia', active: 1 },
  { code: 'BR', name: 'Brazil', name_es: 'Brasil', active: 1 },
];

async function abrir({ catalogo = CATALOGO, demorar = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const errores = [];

  await ctx.route('**/*', async (route) => {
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
        { code: 'commercial', name: 'Comercial', icon: 'ti-chart-bar' },
      ] });
    }
    if (p === '/clients/catalog/countries') {
      if (demorar) await new Promise((r) => setTimeout(r, 2500));
      return json(route, catalogo);
    }
    if (!/\.(js|css|html|woff2?|png|svg|ico|map)$/.test(p) && p !== '/') {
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
  await page.getByText(/^Comercial$/).first().click({ timeout: 15000 });
  await page.getByText(/Nueva cotización/i).first().click({ timeout: 15000 });
  await page.getByText(/Información de la cotización/i).first()
    .waitFor({ timeout: 15000 });

  return { page, ctx, errores };
}

// El campo de cantidad, que es donde el dueño lo encontró: escribió «30000».
const campoCantidad = (page) => page.locator('input[placeholder="ej. 5000"]');

test('se escriben cinco caracteres seguidos y llegan los cinco', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const campo = campoCantidad(page);
    await campo.waitFor({ timeout: 10000 });
    await campo.click();

    // `keyboard.type` escribe en LO QUE TENGA EL FOCO, no en un elemento
    // localizado de nuevo cada vez. Si el campo se remonta, las teclas
    // siguientes caen en la nada y el valor se queda en el primer carácter.
    // Eso es exactamente lo que hay que reproducir: `fill()` no lo haría,
    // porque asigna el valor de una sola vez.
    await page.keyboard.type('30000', { delay: 60 });

    assert.equal(await campo.inputValue(), '30000',
      'se perdió el foco al escribir: solo llegó parte de lo tecleado');
    assert.deepEqual(errores, [], `errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

test('el foco sigue en el mismo campo después de escribir', async () => {
  // La causa, medida directamente. La prueba de arriba mide el síntoma; ésta
  // mide que el `<input>` del DOM sea el mismo y conserve el foco, que es lo
  // que el remontaje rompía.
  const { page, ctx } = await abrir();
  try {
    const campo = campoCantidad(page);
    await campo.click();
    await page.keyboard.type('123', { delay: 60 });

    const sigueEnfocado = await campo.evaluate(
      (el) => el === document.activeElement);
    assert.equal(sigueEnfocado, true,
      'el campo perdió el foco: el componente se está remontando en cada tecla');
  } finally { await ctx.close(); }
});

test('también se escribe seguido en un campo de texto', async () => {
  // El defecto no era del tipo de campo sino del remontaje, así que tiene que
  // valer igual para texto libre.
  const { page, ctx } = await abrir();
  try {
    const campo = page.locator('input[placeholder="ej. 30/60/90 días"]');
    await campo.waitFor({ timeout: 10000 });
    await campo.click();
    await page.keyboard.type('40-40-20', { delay: 50 });

    assert.equal(await campo.inputValue(), '40-40-20',
      'se perdió el foco en el campo de condiciones de pago');
  } finally { await ctx.close(); }
});

test('el desplegable ofrece lo que el servidor sirve, y nada más', async () => {
  const { page, ctx } = await abrir();
  try {
    const origen = page.locator('select').first();
    await origen.waitFor({ timeout: 10000 });

    const valores = await page.locator('select').first().locator('option')
      .evaluateAll((os) => os.map((o) => o.value).filter(Boolean));

    assert.deepEqual(valores.sort(), ['BR', 'CO'],
      `el desplegable no sale del catálogo del servidor: ${valores.join(', ')}`);
  } finally { await ctx.close(); }
});

test('un país que el servidor NO tiene no aparece, aunque esté en la lista del frontend',
  async () => {
    // Venezuela es el caso real: está en las 193 del frontend y no en las 61
    // del catálogo. Ofrecerla hacía que el dueño llenara todo el formulario
    // para recibir «VE no es un país del catálogo» al guardar.
    const { page, ctx } = await abrir();
    try {
      await page.locator('select').first().waitFor({ timeout: 10000 });
      const texto = await page.locator('body').innerText();
      assert.ok(!/Venezuela/i.test(texto),
        'sigue ofreciendo Venezuela, que el servidor rechaza');

      const todos = await page.locator('select option')
        .evaluateAll((os) => os.map((o) => o.value));
      assert.ok(!todos.includes('VE'),
        'el código VE sigue entre las opciones');
    } finally { await ctx.close(); }
  });

test('mientras el catálogo carga, lo dice', async () => {
  // Un desplegable vacío y mudo hace pensar que no hay países. Decirlo es la
  // diferencia entre esperar y volver a intentar.
  const { page, ctx } = await abrir({ demorar: true });
  try {
    // El texto de un `<option>` dentro de un `<select>` cerrado no cuenta como
    // texto visible para el buscador, así que se lee del elemento. Mi primera
    // versión usaba `getByText` y fallaba por eso, no por la pantalla.
    // `state: 'attached'`, no el «visible» por omisión: un `<option>` dentro de
    // un `<select>` cerrado NUNCA es visible, así que esperar visibilidad se
    // agota siempre. Es el mismo motivo por el que `getByText` tampoco lo veía.
    await page.locator('select option').first()
      .waitFor({ state: 'attached', timeout: 8000 });
    const textos = await page.locator('select').first().locator('option')
      .allTextContents();
    assert.ok(textos.some((t) => /Cargando países/i.test(t)),
      `no avisa que el catálogo está cargando: ${textos.join(' | ')}`);
  } finally { await ctx.close(); }
});
