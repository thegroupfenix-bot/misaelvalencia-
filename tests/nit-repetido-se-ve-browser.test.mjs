// GOS-469 · El informe de NIT repetido se ve, y se ve ARRIBA.
//
// `GET /clients/nit-duplicados` existía desde GOS-63, estaba probada, y
// NINGUNA pantalla la llamaba: ni siquiera había una función para ella en el
// cliente de API. El sistema detectaba el mismo contribuyente escrito de tres
// formas distintas —«890.903.938-8», «8909039388», «890903938»— y no se lo
// decía a nadie.
//
// El dueño lo pidió con estas palabras: «si aparecen debe activar verificacion
// de cliente, mantener el primero y detener activacion del nuevo informando nit
// en uso y registrado». El bloqueo del alta ya existía; faltaba el «si
// aparecen».
//
// LO QUE AFIRMA, y por qué cada cosa:
//   1. con repetidos, el aviso aparece y nombra cuántos grupos hay;
//   2. muestra TODAS las formas en que está escrito el NIT, que es la
//      explicación de por qué dos filas son el mismo contribuyente;
//   3. aparece ARRIBA de la lista de clientes, no debajo;
//   4. SIN repetidos no aparece nada;
//   5. y si el informe responde 403 —pide nivel 65— la pantalla de clientes
//      sigue funcionando.
//
// La 3 no es cosmética: un NIT repetido se arregla antes de seguir registrando.
// Debajo de doscientas filas no lo ve nadie.
//
// La 5 es la que evita el defecto peor: si el informe se pidiera dentro de la
// carga principal, un 403 en un informe accesorio dejaría sin pantalla de
// clientes a todo el que no tenga ese nivel.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/nit-repetido-se-ve-browser.test.mjs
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

// Dos formas del MISMO contribuyente: con el dígito de verificación pegado y
// sin él. Es la pareja que el informe existe para encontrar, y la que no se
// parece a simple vista.
const DUPLICADOS = {
  ok: true,
  grupos: 1,
  duplicados: [{
    escrito_como: ['890.903.938-8', '8909039388'],
    clientes: [
      { id: 11, glv_code: 'GLV-C-0011', glv_code_permanent: null,
        name: 'Cuadrillas del Caribe', company: 'Cuadrillas del Caribe SAS',
        tax_id: '890.903.938-8', kyc_status: 'APPROVED', created_at: '2026-01-10' },
      { id: 42, glv_code: 'GLV-C-0042', glv_code_permanent: null,
        name: 'Cuadrillas Caribe', company: 'CUADRILLAS DEL CARIBE S.A.S.',
        tax_id: '8909039388', kyc_status: 'PENDING', created_at: '2026-11-02' },
    ],
  }],
  nota: 'Resuélvalos con la acción DUPLICATE sobre el registro que sobra, ' +
        'apuntando al canónico. Mientras haya repetidos, el índice único de la ' +
        'base no se puede crear.',
};

const SIN_DUPLICADOS = {
  ok: true, grupos: 0, duplicados: [],
  nota: 'No hay NITs repetidos. El índice único de la base protege el maestro.',
};

const CLIENTES = [
  { id: 11, glv_code: 'GLV-C-0011', name: 'Cuadrillas del Caribe',
    company: 'Cuadrillas del Caribe SAS', country: 'CO', type: 'SUPPLIER',
    kyc_status: 'APPROVED' },
];

async function abrir({ informe = DUPLICADOS, estado = 200 } = {}) {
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
    if (p === '/clients/nit-duplicados') {
      return estado === 200
        ? json(route, informe)
        : json(route, { error: 'Permiso requerido: clients.VER' }, estado);
    }
    if (p === '/clients') return json(route, CLIENTES);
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
  await page.getByText(/^Clientes$/i).first().click({ timeout: 15000 });
  await page.getByText(/Clientes & Contrapartes/i).first().waitFor({ timeout: 15000 });

  return { page, ctx, errores };
}

test('con repetidos, el aviso aparece y explica por qué son el mismo', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    await page.getByText(/NIT repetido/i).first().waitFor({ timeout: 15000 });

    // Las DOS formas, que es la explicación de por qué dos filas son el mismo
    // contribuyente: sin verlas, el aviso parece un error del sistema.
    for (const forma of ['890.903.938-8', '8909039388']) {
      assert.ok(await page.getByText(forma, { exact: false }).count() > 0,
        `falta la forma «${forma}». Sin ver las dos, nadie entiende por qué el ` +
        `sistema dice que son el mismo contribuyente: no se parecen.`);
    }

    // Y los dos registros, con su estado de verificación: el que decide cuál
    // sobra necesita saber cuál ya está aprobado.
    assert.ok(await page.getByText('GLV-C-0011').count() > 0, 'falta un registro');
    assert.ok(await page.getByText('GLV-C-0042').count() > 0, 'falta el otro');

    // El motivo del servidor, tal cual: dice la consecuencia real —el índice
    // único no se puede crear— y no un consejo.
    assert.ok(await page.getByText(/índice único/i).count() > 0,
      'no se muestra el motivo que manda el servidor');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('el aviso va ARRIBA de la lista de clientes, no debajo', async () => {
  // No es cosmético: un NIT repetido se arregla antes de seguir registrando.
  // Debajo de doscientas filas no lo ve nadie, y entonces el informe existe y no
  // sirve —que es de donde venimos—.
  const { page, ctx } = await abrir();
  try {
    const aviso = page.getByText(/NIT repetido/i).first();
    await aviso.waitFor({ timeout: 15000 });
    const yAviso = (await aviso.boundingBox())?.y ?? Infinity;

    const filtro = page.getByPlaceholder(/GLV Code, empresa, país/i).first();
    const yFiltro = (await filtro.boundingBox())?.y ?? -Infinity;

    assert.ok(yAviso < yFiltro,
      `el aviso salió a ${yAviso}px y los filtros a ${yFiltro}px: quedó DEBAJO. ` +
      `Un NIT repetido se arregla antes de seguir registrando.`);
  } finally {
    await ctx.close();
  }
});

test('sin repetidos no aparece nada', async () => {
  // Una tarjeta permanente que casi siempre dice «todo bien» se deja de leer, y
  // entonces el día que diga otra cosa tampoco se lee.
  const { page, ctx } = await abrir({ informe: SIN_DUPLICADOS });
  try {
    await page.waitForTimeout(600);
    assert.equal(await page.getByText(/NIT repetido/i).count(), 0,
      'el aviso aparece sin haber repetidos: una tarjeta que casi siempre dice ' +
      '«todo bien» se deja de leer.');
  } finally {
    await ctx.close();
  }
});

test('si el informe responde 403, la pantalla de clientes sigue funcionando', async () => {
  // El informe pide nivel 65. Si se pidiera dentro de la carga principal, un 403
  // en un informe ACCESORIO dejaría sin pantalla de clientes a todo el que no
  // tenga ese nivel: un defecto peor que el hueco que vine a cerrar.
  const { page, ctx, errores } = await abrir({ estado: 403 });
  try {
    await page.getByText(/Clientes & Contrapartes/i).first().waitFor({ timeout: 15000 });
    assert.ok(await page.getByPlaceholder(/GLV Code, empresa, país/i).count() > 0,
      'la pantalla de clientes se rompió porque un informe accesorio respondió 403');
    assert.equal(await page.getByText(/NIT repetido/i).count(), 0,
      'con 403 no hay informe que mostrar');
    assert.deepEqual(errores, [],
      `un 403 esperado lanzó errores a la consola: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
