// GOS-526 · El cliente le escribe a GLV y lee lo que GLV le escribe.
//
// QUÉ FALTABA
//
// El dueño lo pidió por nombre: «verá un módulo para generar comunicaciones y
// solicitudes […] el cliente podrá enviar solicitudes por el portal […] deberá
// enviar alertas al cliente». No existía ni la tabla.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. la bandeja se ve, con sus hilos y su estado —no una pantalla en blanco—;
//   2. lo sin leer SE SEÑALA: una bandeja que no lo marca hace que el cliente
//      tenga que abrir hilo por hilo para saber si le contestaron;
//   3. se abre un hilo y se ven LOS DOS LADOS, distinguiendo quién dijo qué;
//   4. abrir una solicitud manda lo que dice que manda, a la ruta que dice, con
//      la operación elegida —y la lista de operaciones sale de las SUYAS—;
//   5. un hilo CERRADO lo explica en vez de esconder el botón: esconderlo deja
//      al cliente buscándolo;
//   6. HAY UN SOLO SELECTOR DE IDIOMA en todo el portal y cambia las dos
//      pantallas. Dos selectores es un defecto: se cambia uno y la otra mitad
//      del portal se queda en español;
//   7. y en móvil no desborda.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/mis-comunicaciones-en-el-portal-browser.test.mjs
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

const OPERACIONES = [
  { id: 4, operation_code: 'OP-2026-URE-001', product: 'Urea granulada 46%',
    quantity: 30000, uom: 'TM', origin_country: 'VE', destination_country: 'CO',
    stage: 'LOGISTICA', status: 'ABIERTA', opened_at: '2026-12-01 08:00:00' },
];

// Tres hilos: uno con respuesta sin leer, uno cerrado, y un aviso de GLV.
const HILOS = [
  { id: 11, thread_code: 'HIL-2026-00011', kind: 'SOLICITUD',
    subject: '¿Cuándo descargan mi urea?', status: 'RESPONDIDA',
    opened_by_client: 1, created_at: '2026-12-10 09:00:00',
    answered_at: '2026-12-10 15:00:00', closed_at: null,
    operation_id: 4, operation_code: 'OP-2026-URE-001',
    ultimo_mensaje: 'El descargue arranca el martes a las 06:00.',
    ultimo_en: '2026-12-10 15:00:00', sin_leer: 1 },
  { id: 12, thread_code: 'HIL-2026-00012', kind: 'COMUNICACION',
    subject: 'Aviso de atraque', status: 'ABIERTA', opened_by_client: 0,
    created_at: '2026-12-11 07:00:00', answered_at: null, closed_at: null,
    operation_id: null, operation_code: null,
    ultimo_mensaje: 'Su buque atraca el martes.', ultimo_en: '2026-12-11 07:00:00',
    sin_leer: 0 },
  { id: 13, thread_code: 'HIL-2026-00013', kind: 'SOLICITUD',
    subject: 'Copia del BL', status: 'CERRADA', opened_by_client: 1,
    created_at: '2026-12-05 10:00:00', answered_at: '2026-12-05 12:00:00',
    closed_at: '2026-12-06 09:00:00', operation_id: 4,
    operation_code: 'OP-2026-URE-001',
    ultimo_mensaje: 'Adjunto la copia.', ultimo_en: '2026-12-05 12:00:00',
    sin_leer: 0 },
];

const DETALLE = {
  11: { id: 11, thread_code: 'HIL-2026-00011', kind: 'SOLICITUD',
        subject: '¿Cuándo descargan mi urea?', status: 'RESPONDIDA',
        opened_by_client: 1, created_at: '2026-12-10 09:00:00',
        answered_at: '2026-12-10 15:00:00', closed_at: null, operation_id: 4,
        mensajes: [
          { id: 1, body: 'Necesito coordinar los camiones de mi bodega.',
            from_client: 1, read_at: '2026-12-10 10:00:00', created_at: '2026-12-10 09:00:00' },
          { id: 2, body: 'El descargue arranca el martes a las 06:00.',
            from_client: 0, read_at: null, created_at: '2026-12-10 15:00:00' },
        ] },
  13: { id: 13, thread_code: 'HIL-2026-00013', kind: 'SOLICITUD',
        subject: 'Copia del BL', status: 'CERRADA', opened_by_client: 1,
        created_at: '2026-12-05 10:00:00', answered_at: '2026-12-05 12:00:00',
        closed_at: '2026-12-06 09:00:00', operation_id: 4,
        mensajes: [
          { id: 3, body: 'Por favor la copia del BL.', from_client: 1,
            read_at: '2026-12-05 11:00:00', created_at: '2026-12-05 10:00:00' },
          { id: 4, body: 'Adjunto la copia.', from_client: 0,
            read_at: '2026-12-05 13:00:00', created_at: '2026-12-05 12:00:00' },
        ] },
};

async function abrir({ ancho = 1440, alto = 1100 } = {}) {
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
      return json(route, { id: 99, thread_code: 'HIL-2026-00099' }, 201);
    }

    if (p === '/auth/me') {
      return json(route, { id: 50, username: 'glv-co-cli-2026-01107',
                           role: 'CLIENT', name: 'Portal cliente',
                           email: 'cliente@example.invalid', profile_completed: true });
    }
    if (p === '/client-portal/me') {
      return json(route, { client_id: 7, username: 'glv-co-cli-2026-01107',
                           glv_code: 'GLV-CO-CLI-2026-01107',
                           company: 'Importadora de Prueba SA', country: 'CO',
                           email: 'cliente@example.invalid', kyc_status: 'APPROVED',
                           preferred_lang: 'es' });
    }
    if (p === '/client-portal/name-change-requests') return json(route, []);
    if (p === '/client-portal/operations') return json(route, { operaciones: OPERACIONES });
    if (p.startsWith('/client-portal/operations/')) return json(route, {});
    if (p === '/client-portal/threads') return json(route, { hilos: HILOS });
    const mm = p.match(/^\/client-portal\/threads\/(\d+)$/);
    if (mm) return json(route, DETALLE[mm[1]] || {});

    if (p.endsWith('.js') || p.endsWith('.css') || p.endsWith('.svg') || p === '/' ||
        p.endsWith('.html') || p.endsWith('.ico')) return route.continue();
    return json(route, {});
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
  await page.waitForSelector('[data-testid="mis-comunicaciones"]', { timeout: 15000 });
  return { ctx, page, errores, enviados };
}

test('la bandeja se ve, con sus hilos y su estado', async () => {
  const { ctx, page, errores } = await abrir();
  try {
    const texto = await page.locator('[data-testid="mis-comunicaciones"]').innerText();
    assert.ok(texto.includes('¿Cuándo descargan mi urea?'), 'no muestra mi solicitud');
    assert.ok(texto.includes('Aviso de atraque'), 'no muestra el aviso de GLV');
    assert.ok(/Mis comunicaciones/i.test(texto),
      'no habla en primera persona: no dice «Mis comunicaciones»');
    // El tipo se distingue: una solicitud mía no se lee igual que un aviso suyo.
    assert.ok(texto.includes('Solicitud mía') && texto.includes('Aviso de GLV'),
      'no distingue lo que pedí yo de lo que me mandaron');
    assert.deepEqual(errores, [], 'la consola del navegador trae errores');
  } finally { await ctx.close(); }
});

test('lo que no he leído se señala', async () => {
  const { ctx, page } = await abrir();
  try {
    const marca = page.locator('[data-sin-leer]');
    assert.equal(await marca.count(), 1,
      'la bandeja no marca lo sin leer: tendría que abrir hilo por hilo para ' +
      'saber si me contestaron');
    assert.match(await marca.first().innerText(), /1 mensaje sin leer/i);
  } finally { await ctx.close(); }
});

test('abro un hilo y veo los dos lados', async () => {
  const { ctx, page } = await abrir();
  try {
    await page.locator('[data-testid="mis-comunicaciones"]')
      .getByRole('button', { name: /Ver mi expediente/i }).first().click();
    await page.waitForSelector('[data-testid="mi-hilo"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes('El descargue arranca'), null, { timeout: 10000 });

    const t = await page.locator('[data-testid="mi-hilo"]').innerText();
    assert.ok(t.includes('Necesito coordinar los camiones'), 'no muestra lo que yo escribí');
    assert.ok(t.includes('El descargue arranca el martes'), 'no muestra la respuesta de GLV');
    assert.ok(t.includes('Yo') && t.includes('GLV'),
      'no distingue quién dijo qué: un hilo sin lados no se puede leer');
  } finally { await ctx.close(); }
});

test('abro una solicitud y se manda lo que dice que manda', async () => {
  const { ctx, page, enviados } = await abrir();
  try {
    await page.locator('[data-testid="abrir-solicitud"]').click();
    await page.locator('[data-testid="solicitud-asunto"]').fill('Necesito el certificado');
    await page.locator('[data-testid="solicitud-mensaje"]')
      .fill('El comprador en destino me lo está pidiendo.');
    // La lista de operaciones sale de LAS MÍAS: si saliera de otra parte no
    // tendría este código.
    const opciones = await page.locator('[data-testid="solicitud-operacion"] option')
      .allInnerTexts();
    assert.ok(opciones.some(o => o.includes('OP-2026-URE-001')),
      'el desplegable no ofrece mis operaciones');
    await page.locator('[data-testid="solicitud-operacion"]').selectOption('4');
    await page.locator('[data-testid="enviar-solicitud"]').click();
    await page.waitForFunction(() =>
      document.body.innerText.includes('quedó enviada'), null, { timeout: 10000 });

    const envio = enviados.find(e => e.p === '/client-portal/threads' && e.m === 'POST');
    assert.ok(envio, 'no se mandó nada a la ruta de abrir solicitud');
    assert.equal(envio.body.subject, 'Necesito el certificado');
    assert.equal(envio.body.body, 'El comprador en destino me lo está pidiendo.');
    assert.equal(String(envio.body.operation_id), '4',
      'la solicitud se mandó sin la operación que elegí');
  } finally { await ctx.close(); }
});

test('un hilo cerrado lo explica en vez de esconder el botón', async () => {
  const { ctx, page } = await abrir();
  try {
    const bandeja = page.locator('[data-testid="mis-comunicaciones"]');
    await bandeja.getByRole('button', { name: /Ver mi expediente/i }).nth(2).click();
    await page.waitForSelector('[data-testid="mi-hilo"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes('Adjunto la copia'), null, { timeout: 10000 });

    const hilo = page.locator('[data-testid="mi-hilo"]');
    assert.equal(await hilo.locator('[data-testid="mi-respuesta"]').count(), 0,
      'deja escribir en un hilo que el servidor no acepta');
    const aviso = await hilo.locator('[data-vacio="1"]').innerText();
    assert.ok(aviso.length > 40 && /cerrada/i.test(aviso),
      `el hilo cerrado no explica nada: «${aviso}»`);
    assert.ok(/solicitud nueva|nueva solicitud/i.test(aviso),
      'no dice qué hacer en su lugar: esconder el botón deja al cliente buscándolo');
  } finally { await ctx.close(); }
});

test('hay UN selector de idioma y cambia todo el portal', async () => {
  const { ctx, page } = await abrir();
  try {
    const sel = page.locator('[data-testid="portal-idioma"]');
    assert.equal(await sel.count(), 1,
      'hay más de un selector de idioma: se cambia uno y la otra mitad del ' +
      'portal se queda en español');

    await sel.selectOption('en');
    await page.waitForFunction(() =>
      document.body.innerText.includes('My communications'), null, { timeout: 8000 });

    const texto = await page.locator('body').innerText();
    assert.ok(texto.includes('My operations'), 'las operaciones no cambiaron de idioma');
    assert.ok(texto.includes('My communications'), 'la bandeja no cambió de idioma');
    assert.ok(texto.includes('GLV notice'), 'el tipo de hilo no cambió de idioma');
    assert.ok(!texto.includes('Mis comunicaciones'), 'quedó texto en español');
  } finally { await ctx.close(); }
});

for (const ancho of [390, 320]) {
  test(`en móvil de ${ancho} no desborda`, async () => {
    const { ctx, page } = await abrir({ ancho, alto: 780 });
    try {
      await page.locator('[data-testid="abrir-solicitud"]').click();
      await page.locator('[data-testid="solicitud-asunto"]').waitFor();
      const desborde = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(desborde <= 1,
        `la pantalla desborda ${desborde}px a lo ancho en ${ancho}`);
    } finally { await ctx.close(); }
  });
}
