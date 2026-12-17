// GOS-459 · Volver oficial o retirar un tipo del catálogo de credenciales.
//
// La pantalla ya dejaba AGREGAR un tipo al menú y decía «agregado como
// PROPUESTO». Lo que no había era cómo volverlo oficial ni retirarlo:
// `POST /credentials/catalogs/:cual/:code/estado` existía sin pantalla, así que
// todo tipo nuevo se quedaba propuesto para siempre y el desplegable de
// registrar una credencial se iba llenando de «· propuesto».
//
// Y al construirlo apareció una trampa: `GET /credentials/catalogs` devolvía
// solo ACTIVO y PROPUESTO. Eso está bien para llenar el desplegable de
// registro, pero convertía el botón de retirar en algo IRREVERSIBLE desde la
// pantalla: se retira por error, el tipo desaparece de la única lista que hay,
// y no queda forma de pedir que lo reactiven. Por eso la tarjeta de
// administración pide `?retirados=1` y el desplegable de registro NO.
//
// LO QUE AFIRMA:
//   1. la tarjeta pide los retirados y el retirado aparece con su estado;
//   2. un RETIRADO ofrece «Reactivar» y no «Retirar» —y al revés para un
//      ACTIVO—, porque ofrecer lo que el estado ya es sería ofrecer un fallo;
//   3. la petición sale con el estado correcto y sobre el código correcto;
//   4. quien recibe 403 no ve la tarjeta, en vez de ver una que no puede usar.
//
// La 4 es la que evita una pantalla que promete lo que no puede cumplir:
// administrar el catálogo pide `management.APROBAR`, que casi nadie tiene.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/catalogo-de-credenciales-browser.test.mjs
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

// Tres estados a propósito: con uno solo no se distingue «muestra el botón» de
// «muestra el botón donde no va».
const CATALOGO = {
  ok: true,
  kinds: [
    { code: 'MATRICULA_PRO', label: 'Matrícula profesional', habilita: 1, status: 'ACTIVO' },
    { code: 'CURSO_ALTURAS', label: 'Curso de alturas', habilita: 0, status: 'PROPUESTO' },
    { code: 'VIEJO_RETIRADO', label: 'Tipo retirado', habilita: 0, status: 'RETIRADO' },
  ],
  disciplines: [
    { code: 'VETERINARIA', label: 'Veterinaria', status: 'ACTIVO' },
  ],
};

async function abrir({ prohibido = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errores = [];
  const enviados = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    const conRetirados = u.searchParams.get('retirados') === '1';

    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                           name: 'Prueba Ficticia', email: 'p@example.invalid',
                           profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json(route, { modules: [
        // Las credenciales viven DENTRO del panel de SST —ahí están los
        // exámenes médicos y los permisos de trabajo, que son lo mismo: papeles
        // con vencimiento que deciden qué puede hacer alguien—. Mi primera
        // versión navegó a «Firmas» y la tarjeta no aparecía: el camino se lee
        // del código, no de la memoria.
        { code: 'sst', name: 'Seguridad y Salud', icon: 'ti-first-aid-kit' },
      ] });
    }
    if (p === '/credentials/catalogs') {
      // La tarjeta de administración pide `?retirados=1`; el desplegable de
      // registro no. Devolver distinto según la bandera es lo que permite
      // comprobar que cada uno pide lo suyo.
      if (conRetirados && prohibido) {
        return json(route, { ok: false, error: 'Permiso requerido' }, 403);
      }
      return json(route, conRetirados
        ? CATALOGO
        : { ...CATALOGO, kinds: CATALOGO.kinds.filter(k => k.status !== 'RETIRADO') });
    }
    if (/^\/credentials\/catalogs\/(kind|discipline)\/[A-Z_]+\/estado$/.test(p)) {
      let cuerpo = null;
      try { cuerpo = JSON.parse(route.request().postData() || 'null'); } catch { /* vacío */ }
      enviados.push({ ruta: p, cuerpo });
      return json(route, { ok: true });
    }
    if (p === '/credentials/mias') return json(route, { ok: true, credenciales: [] });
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
  await page.getByText(/Seguridad y Salud/i).first().click({ timeout: 15000 });

  return { page, ctx, errores, enviados };
}

test('la tarjeta muestra los retirados, que es lo que hace reversible el retiro', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    await page.getByText(/Catálogo de tipos y disciplinas/i).first()
      .waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: /^Administrar$/i }).click({ timeout: 10000 });

    await page.getByText('VIEJO_RETIRADO').first().waitFor({ timeout: 10000 });
    assert.ok(await page.getByText(/retirado/i).count() > 0,
      'el tipo retirado no aparece con su estado. Sin verlo no hay cómo pedir ' +
      'que lo reactiven, y retirar por error queda irreversible.');

    // Y el aviso de cuántos esperan volverse oficiales, que es lo que se mira
    // sin abrir nada.
    await page.getByText(/esperan volverse oficiales/i).first()
      .waitFor({ timeout: 10000 });

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('cada estado ofrece su acción y no la que ya es', async () => {
  const { page, ctx } = await abrir();
  try {
    await page.getByRole('button', { name: /^Administrar$/i }).click({ timeout: 15000 });
    await page.getByText('VIEJO_RETIRADO').first().waitFor({ timeout: 10000 });

    // Un RETIRADO: ofrece reactivar y NO retirar.
    assert.equal(await page.getByRole('button', { name: /^Reactivar$/i }).count(), 1,
      'el tipo retirado no ofrece reactivarlo, que es lo único que se puede ' +
      'hacer con él.');

    // Dos vigentes (uno activo, uno propuesto) más una disciplina activa:
    // tres pueden retirarse. El retirado NO.
    assert.equal(await page.getByRole('button', { name: /^Retirar$/i }).count(), 3,
      `esperaba tres botones de retirar —los tres vigentes— y encontré ` +
      `${await page.getByRole('button', { name: /^Retirar$/i }).count()}. Un ` +
      `botón de retirar sobre uno ya retirado es un botón que no hace nada.`);

    // Y solo el PROPUESTO ofrece volverse oficial; el ACTIVO ya lo es.
    assert.equal(await page.getByRole('button', { name: /Volver oficial/i }).count(), 1,
      'el conteo de «volver oficial» no cuadra: solo el propuesto debería ' +
      'ofrecerlo, porque el activo ya es oficial.');
  } finally {
    await ctx.close();
  }
});

test('la petición sale sobre el código correcto y con el estado correcto', async () => {
  const { page, ctx, enviados } = await abrir();
  try {
    await page.getByRole('button', { name: /^Administrar$/i }).click({ timeout: 15000 });
    await page.getByRole('button', { name: /^Reactivar$/i }).click({ timeout: 10000 });
    await page.waitForTimeout(700);

    assert.equal(enviados.length, 1,
      `la petición no salió (${enviados.length} llamadas): el botón existe y ` +
      `no hace nada.`);
    assert.match(enviados[0].ruta, /\/kind\/VIEJO_RETIRADO\/estado$/,
      `la petición salió sobre «${enviados[0].ruta}». Obrar sobre el código ` +
      `equivocado NO falla: cambia el estado de OTRO tipo del catálogo.`);
    assert.equal(enviados[0].cuerpo?.status, 'ACTIVO',
      `el estado salió como «${enviados[0].cuerpo?.status}» en vez de ACTIVO: ` +
      `el botón de reactivar estaría retirando.`);
  } finally {
    await ctx.close();
  }
});

test('quien no puede administrarlo no ve la tarjeta', async () => {
  // Administrar el catálogo pide `management.APROBAR`, que casi nadie tiene. Una
  // tarjeta que se ve y responde 403 al pulsar es una promesa que la pantalla no
  // puede cumplir, y enseña a desconfiar de los botones.
  const { page, ctx } = await abrir({ prohibido: true });
  try {
    // CONTAR UNA AUSENCIA EXIGE PRIMERO UNA PRESENCIA. Esperar unos
    // milisegundos y contar cero es lo mismo que no medir nada: bajo carga, la
    // tarjeta podría no haberse pintado todavía y la prueba daría verde por la
    // razón equivocada. Así que primero se espera algo que SÍ tiene que estar
    // —el formulario de registrar una credencial, que no depende del permiso de
    // administrar el catálogo— y recién ahí se cuenta la ausencia.
    await page.getByText(/Credenciales/i).first().waitFor({ timeout: 15000 });
    await page.getByText(/registrar|credencial/i).first().waitFor({ timeout: 15000 });
    assert.equal(await page.getByText(/Catálogo de tipos y disciplinas/i).count(), 0,
      'la tarjeta se muestra a quien el servidor le responde 403. Se abre, ' +
      'ofrece botones y ninguno puede funcionar.');
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
