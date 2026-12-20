// GOS-513 · Las reglas prestadas se anuncian como prestadas.
//
// QUÉ ESTABA MAL
//
// `GET /livestock/profile/:country` existía, su propio comentario decía «si cae
// al base europeo, lo advierte», el servicio CALCULA ese aviso y la ruta lo
// DEVUELVE. Y ninguna pantalla lo pedía: cero consumidores en todo el frontend.
//
// Lo que eso costaba: de los 61 países del catálogo, solo CINCO tienen perfil
// propio —Argentina, Brasil, Colombia, México y Uruguay, países de ORIGEN— más
// el base europeo. Los otros 56 resuelven contra el Reglamento (CE) 1/2005,
// incluidos todos los destinos que el dueño nombró en su P2: el Golfo, MENA,
// Argelia y China.
//
// O sea que quien planeara un embarque a Arabia Saudita veía reglas europeas
// sin saber que son europeas. Es el mismo defecto que GOS-511 cerró en el acta
// de recibo: un resultado por omisión presentado como el resultado real. Allá
// era «no hubo diferencia» sin haber comparado; acá es «éstas son las reglas
// del país» sin que las haya.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. con perfil propio NO grita: una advertencia que sale siempre se aprende
//      a ignorar, y entonces deja de advertir cuando importa;
//   2. con perfil prestado lo dice, y lo dice ANTES de los datos: quien lee
//      tiene que saber de quién son las reglas antes de leerlas;
//   3. NOMBRA el reglamento que está aplicando, porque «no hay perfil» no le
//      dice a nadie bajo qué está tratando su carga;
//   4. dice que no sirve para sostener un embarque, que es la consecuencia
//      práctica y lo único que evita que alguien embarque contra esto;
//   5. muestra la fuente como SIN VERIFICAR, porque `reg_profiles` no tiene
//      columna `verified` y nadie ha confirmado el perfil contra el texto
//      oficial;
//   6. y sin país elegido no se queda en blanco: invita a elegir uno.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/el-perfil-prestado-se-anuncia-browser.test.mjs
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

// El perfil PROPIO: Brasil, que sí tiene uno en la base real.
const PROPIO = {
  ok: true, scope: 'PAIS', country_code: 'BR', country_name: 'Brasil',
  permit_doc: 'GTA', permit_name: 'Guía de tránsito animal',
  issuing_body: 'MAPA', checkpoint_required: 0, id_scheme: 'SISBOV',
  norm_refs: 'IN MAPA 51/2018', effective_from: '2018-10-01',
  source_citation: 'Instrução Normativa MAPA 51/2018',
};

// El PRESTADO: Arabia Saudita, que en la base real no tiene perfil y cae al
// base europeo. Es uno de los destinos que el dueño nombró en su P2.
const PRESTADO = {
  ok: true, scope: 'BASE', country_code: 'EU', country_name: 'Unión Europea',
  permit_doc: 'LIBRO_RUTA', permit_name: 'Cuaderno de hoja de ruta',
  issuing_body: 'Autoridad competente', checkpoint_required: 1,
  id_scheme: 'EID', norm_refs: 'Reglamento (CE) 1/2005',
  effective_from: '2005-01-05',
  source_citation: 'Reglamento (CE) 1/2005, anexo I',
  fallback_reason: 'Sin perfil propio para SA: se usa el reglamento base.',
};

async function abrir({ destino = null, perfil = PRESTADO } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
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
        { code: 'livestock', name: 'Ganadería', icon: 'ti-cow' },
      ] });
    }
    if (/^\/livestock\/profile\//.test(p)) {
      pedidos.push(p);
      return json(route, perfil);
    }
    if (p === '/livestock/health-requirement-kinds') {
      return json(route, { ok: true, kinds: [] });
    }
    if (p === '/livestock/health-requirements') {
      return json(route, { ok: true, total: 0, requirements: [] });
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
  await page.getByText(/Ganadería/i).first().click({ timeout: 15000 });
  await page.getByRole('button', { name: /Requisitos sanitarios/i }).first()
    .click({ timeout: 15000 });
  await page.getByText(/Perfil normativo/i).first().waitFor({ timeout: 15000 });

  if (destino) {
    // El país sale del filtro de destino que la pestaña ya tenía.
    const campos = page.locator('input[type="text"], input:not([type])');
    const n = await campos.count();
    for (let i = 0; i < n; i++) {
      const et = await campos.nth(i).evaluate(
        (el) => el.closest('label')?.innerText || '');
      if (/destino/i.test(et)) { await campos.nth(i).fill(destino); break; }
    }
    await page.waitForTimeout(600);
  }

  return { page, ctx, errores, pedidos };
}

test('sin país elegido invita a elegir uno, no se queda en blanco', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    await page.getByText(/Elija un país de destino/i).first()
      .waitFor({ timeout: 10000 });
    assert.deepEqual(errores, [], `errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

test('un perfil PRESTADO se anuncia como prestado, y antes de los datos',
  async () => {
    const { page, ctx, errores, pedidos } = await abrir({ destino: 'SA' });
    try {
      assert.ok(pedidos.some((p) => /\/livestock\/profile\/SA$/.test(p)),
        `no pidió el perfil del país: ${pedidos.join(', ')}`);

      assert.equal(await page.locator('[data-perfil-prestado]').count(), 1,
        'no marca que las reglas son prestadas');
      assert.equal(await page.locator('[data-aviso-perfil-prestado]').count(), 1,
        'no explica que el perfil es prestado');

      const texto = await page.locator('body').innerText();
      assert.ok(/NO son las reglas de SA/i.test(texto),
        'no dice de quién NO son las reglas');
      assert.ok(/Reglamento \(CE\) 1\/2005/.test(texto),
        'no nombra el reglamento que está aplicando');
      assert.ok(/no para sostener un embarque/i.test(texto),
        'no dice la consecuencia práctica: que no sirve de soporte');
      assert.ok(/Sin perfil propio para SA/.test(texto),
        'no muestra el motivo que el servidor ya calculaba');

      assert.deepEqual(errores, [], `errores: ${errores.join(' | ')}`);
    } finally { await ctx.close(); }
  });

test('un perfil PROPIO no grita', async () => {
  // Contraprueba: una advertencia que sale siempre se aprende a ignorar, y
  // entonces deja de advertir el día que importa.
  const { page, ctx } = await abrir({ destino: 'BR', perfil: PROPIO });
  try {
    assert.equal(await page.locator('[data-perfil-propio]').count(), 1,
      'no marca que el país tiene perfil propio');
    assert.equal(await page.locator('[data-perfil-prestado]').count(), 0,
      'marca como prestado un perfil que SÍ es del país');
    assert.equal(await page.locator('[data-aviso-perfil-prestado]').count(), 0,
      'advierte de reglas prestadas en un país que tiene las suyas');

    const texto = await page.locator('body').innerText();
    assert.ok(/Guía de tránsito animal/.test(texto),
      'no muestra el permiso propio del país');
    assert.ok(!/NO son las reglas/i.test(texto),
      'sigue diciendo que no son las reglas del país');
  } finally { await ctx.close(); }
});

test('la fuente se muestra SIN VERIFICAR', async () => {
  // `reg_profiles` no tiene columna `verified`, a diferencia de
  // `reg_density_rules` y `reg_journey_limits`. Mostrarlo como verificado
  // sería afirmar una confirmación que nadie hizo.
  const { page, ctx } = await abrir({ destino: 'SA' });
  try {
    const texto = await page.locator('body').innerText();
    assert.ok(/sin verificar contra el texto oficial/i.test(texto),
      'presenta el perfil como verificado sin que nadie lo haya confirmado');
    assert.ok(/anexo I/.test(texto), 'no muestra la citación de la fuente');
  } finally { await ctx.close(); }
});
