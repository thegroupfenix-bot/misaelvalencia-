// GOS-457 · Acusar recibo de un soporte: el botón que no existía.
//
// `POST /doc-support/issuances/:id/acknowledge` existía desde que se construyó
// el módulo y ninguna pantalla lo llamaba. Las distribuciones —a qué áreas se
// repartió el soporte— vienen en `GET /doc-support/issuances/:id`, y esa ruta
// tampoco se llamaba: el listado solo traía el soporte.
//
// O sea que toda distribución se quedaba en PENDIENTE para siempre, y la
// pregunta «¿portería recibió el pase de salida?» no tenía respuesta en el
// sistema aunque el sistema supiera responderla.
//
// LO QUE AFIRMA, y por qué cada cosa:
//   1. el botón de distribución abre el detalle y lista las áreas;
//   2. el área SIN acusar ofrece el botón y acusar llama a la ruta correcta
//      con el código de SU área —no el de otra, que es el error que no se ve—;
//   3. el área YA acusada NO ofrece el botón, porque el servidor lo rechaza con
//      ALREADY_ACKNOWLEDGED y ofrecerlo sería ofrecer un fallo.
//
// La 2 comprueba el CUERPO de la petición, no solo que se haya hecho: mandar el
// área equivocada acusa a nombre de quien no recibió, y eso no falla —deja un
// acuse falso, que es peor que no tenerlo—.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/acuse-de-recibo-browser.test.mjs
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

const SOPORTE = {
  id: 31, issuance_code: 'DSUP-0031', doc_number: 'PS-00031',
  doc_kind: 'PASE_DE_SALIDA', title: 'Pase de salida',
  status: 'EMITIDO', issued_at: '2026-12-17T10:00:00', reprinted_count: 0,
  requires_signature: 0, firmas: 0,
};

// Dos áreas a propósito: una sin acusar y una ya acusada. Con una sola no se
// puede distinguir «muestra el botón» de «muestra el botón donde no va».
const REPARTO = [
  { id: 1, issuance_id: 31, area_code: 'PORTERIA', status: 'PENDIENTE',
    acknowledged_at: null },
  { id: 2, issuance_id: 31, area_code: 'BODEGA', status: 'ACUSADO',
    acknowledged_at: '2026-12-17T11:30:00' },
];

async function abrir() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errores = [];
  const enviados = [];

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
        { code: 'doc-support', name: 'Soportes documentales', icon: 'ti-files' },
      ] });
    }
    if (p === '/doc-support/issuances' && route.request().method() === 'GET') {
      return json(route, { ok: true, issuances: [SOPORTE], sin_firma: 0 });
    }
    if (p === '/doc-support/issuances/31' && route.request().method() === 'GET') {
      return json(route, { ok: true, ...SOPORTE,
                           distributions: REPARTO, reprints: [] });
    }
    if (p === '/doc-support/issuances/31/acknowledge') {
      let cuerpo = null;
      try { cuerpo = JSON.parse(route.request().postData() || 'null'); } catch { /* vacío */ }
      enviados.push(cuerpo);
      return json(route, { ok: true });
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
  await page.getByText(/Soportes documentales/i).first().click({ timeout: 15000 });
  await page.getByRole('button', { name: /^Distribución$/i }).first()
    .click({ timeout: 15000 });

  return { page, ctx, errores, enviados };
}

test('el detalle lista las áreas a las que se repartió el soporte', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    await page.getByText(/Distribución de PS-00031/i).first()
      .waitFor({ timeout: 15000 });

    for (const area of ['PORTERIA', 'BODEGA']) {
      assert.ok(await page.getByText(area, { exact: false }).count() > 0,
        `el área ${area} no aparece. Sin la lista de áreas no se puede saber a ` +
        `quién se repartió el soporte, que es la mitad de la pregunta.`);
    }

    // El conteo, que es lo que se mira de un vistazo.
    await page.getByText(/1 de 2 áreas acusaron recibo/i).first()
      .waitFor({ timeout: 10000 });

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('acusar manda el código del área que acusa, no el de otra', async () => {
  const { page, ctx, errores, enviados } = await abrir();
  try {
    // ESPERAR ANTES DE CONTAR. La primera versión contaba de una, y pasaba sola
    // y fallaba dentro de la suite completa: «esperaba un botón y encontré 0».
    // No era el código —el panel se pinta igual— sino que bajo carga todavía no
    // se había pintado cuando yo contaba. Una prueba cuyo resultado depende de
    // lo ocupada que esté la máquina es peor que no tenerla: enseña a mirar un
    // rojo y volver a correr.
    await page.getByText(/áreas acusaron recibo/i).first().waitFor({ timeout: 15000 });

    const botones = page.getByRole('button', { name: /Acusar recibo/i });

    // UNO solo: el área ya acusada no debe ofrecerlo. Si hubiera dos, la
    // pantalla estaría ofreciendo acusar lo ya acusado, que el servidor
    // rechaza con ALREADY_ACKNOWLEDGED.
    assert.equal(await botones.count(), 1,
      `esperaba un solo botón de acusar —solo PORTERIA está sin acusar— y ` +
      `encontré ${await botones.count()}. Un botón sobre un área ya acusada es ` +
      `un botón que el servidor va a rechazar.`);

    await botones.first().click();
    await page.waitForTimeout(600);

    assert.equal(enviados.length, 1,
      `la petición de acuse no salió (${enviados.length} llamadas). El botón ` +
      `existe y no hace nada, que es peor que no tenerlo.`);
    assert.equal(enviados[0]?.areaCode, 'PORTERIA',
      `el acuse salió con el área «${enviados[0]?.areaCode}» en vez de ` +
      `PORTERIA. Mandar el área equivocada NO falla: deja un acuse a nombre de ` +
      `quien no recibió, que es peor que no tener acuse.`);

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
