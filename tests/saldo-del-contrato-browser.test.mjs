// ─── GOS-494 · EL SALDO DEL CONTRATO SE VE ──────────────────────────────────
//
// «Vendemos sí por contrato una sola entrega y por varias entregas.»
//
// El contrato existía como documento y nada decía cuántas de esas cabezas ya
// salieron. La cifra que decide si hay que salir a comprar —cuánto queda por
// despachar— vivía en la cabeza de alguien o en un Excel aparte.
//
// LO QUE DEFIENDE
//
//   1. CONTROL POSITIVO · el saldo se ve, con lo contratado, lo entregado y lo
//      que queda.
//   2. EL EXCESO SE VE COMO INFORMACIÓN, no como un error de la pantalla. Un
//      saldo negativo es un dato; qué hacer con él lo decide el negocio.
//   3. SIN CANTIDAD CONTRATADA SE DICE POR QUÉ no hay saldo. Un cero se lee
//      como «ya se entregó todo».
//   4. LA ENTREGA ANULADA SE VE, TACHADA Y CON SU MOTIVO. Se anula, no se
//      borra: el rastro de que hubo una entrega y por qué se quitó es lo que
//      hay que poder mostrar.
//   5. EL FALLO DE LA CARGA SE CUENTA. Un 500 que se vea como «saldo cero»
//      haría creer que el contrato está cumplido.
//   6. SIN NADA DESPACHADO LO DICE, en vez de una lista vacía.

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

const CASOS = {
  normal: { ok: true, contratado: 5000, entregado: 2900, unidad: 'cabezas',
    restante: 2100, pct: 58, excedido: false, sin_saldo: null,
    entregas: [
      { id: 1, fecha: '2026-11-10', cantidad: 800, unidad: 'cabezas', nota: 'Primer buque' },
      { id: 2, fecha: '2026-12-01', cantidad: 1200, unidad: 'cabezas', nota: null },
      { id: 3, fecha: '2026-12-15', cantidad: 900, unidad: 'cabezas', nota: null },
    ] },
  excedido: { ok: true, contratado: 1000, entregado: 1200, unidad: 'cabezas',
    restante: -200, pct: 120, excedido: true, sin_saldo: null,
    entregas: [{ id: 1, fecha: '2026-12-01', cantidad: 1200, unidad: 'cabezas' }] },
  sinCantidad: { ok: true, contratado: null, entregado: 300, unidad: 'cabezas',
    restante: null, pct: null, excedido: false,
    sin_saldo: 'El contrato no declara una cantidad mayor que cero, así que no hay contra qué restar lo entregado. Lo despachado sí se ve.',
    entregas: [{ id: 1, fecha: '2026-12-01', cantidad: 300, unidad: 'cabezas' }] },
  conAnulada: { ok: true, contratado: 1000, entregado: 400, unidad: 'cabezas',
    restante: 600, pct: 40, excedido: false, sin_saldo: null,
    entregas: [
      { id: 1, fecha: '2026-12-01', cantidad: 400, unidad: 'cabezas' },
      { id: 2, fecha: '2026-12-02', cantidad: 500, unidad: 'cabezas',
        anulada_en: '2026-12-03 09:00', anulada_motivo: 'El embarque no salió.' },
    ] },
  vacio: { ok: true, contratado: 5000, entregado: 0, unidad: 'cabezas',
    restante: 5000, pct: 0, excedido: false, sin_saldo: null, entregas: [] },
};

async function abrir({ caso = 'normal', falla = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  const errores = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                           name: 'Prueba', email: 'p@example.invalid',
                           profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json(route, { modules: [{ code: 'spa', name: 'SPA / Contratos', icon: 'ti-file' }] });
    }
    if (p === '/documents' && route.request().method() === 'GET') {
      return json(route, [{ id: 'SPA-GLV-2026-001', type: 'SPA', status: 'Activo',
        client: 'Comprador del Golfo', product: 'Bovino en pie', agent: 'prueba',
        date: '2026-12-18', destination: 'SA' }]);
    }
    if (/\/documents\/.+\/entregas$/.test(p)) {
      if (falla) return json(route, { error: 'la base no responde' }, 500);
      return json(route, CASOS[caso]);
    }
    if (/\/documents\/.+\/revision-legal$/.test(p)) {
      return json(route, { ok: true, hay: true, habilita: true, historial: [] });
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
  await page.getByText(/SPA|Contratos/i).first().click({ timeout: 15000 });
  await page.locator('[data-saldo-contrato]').first().waitFor({ timeout: 15000 });
  return { page, ctx, errores };
}

// ─── 1 · CONTROL POSITIVO ──────────────────────────────────────────────────

test('el saldo se ve: lo contratado, lo entregado y lo que queda', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const panel = page.locator('[data-saldo-contrato]').first();
    assert.equal((await panel.locator('[data-restante]').innerText()).trim(), '2100',
      'el control positivo falló: no se ve cuánto queda por despachar');
    const txt = await panel.innerText();
    assert.match(txt, /2900 de 5000/, `faltan las cifras: ${txt.slice(0, 200)}`);
    assert.match(txt, /cabezas/, 'falta la unidad: un número sin unidad no es nada');
    assert.match(txt, /Primer buque/, 'falta la lista de entregas');
    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 2 · EL EXCESO ES INFORMACIÓN ──────────────────────────────────────────

test('pasarse se ve como información, no como un error', async () => {
  const { page, ctx, errores } = await abrir({ caso: 'excedido' });
  try {
    const panel = page.locator('[data-saldo-contrato]').first();
    assert.equal(await panel.locator('[data-excedido]').count(), 1,
      'no marca el exceso');
    assert.equal((await panel.locator('[data-restante]').innerText()).trim(), '-200',
      'el saldo negativo es el dato: esconderlo sería peor que mostrarlo');
    assert.deepEqual(errores, [], `un exceso no puede romper la pantalla: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 3 · SIN CANTIDAD CONTRATADA ───────────────────────────────────────────

test('sin cantidad contratada dice por qué, en vez de pintar un cero', async () => {
  const { page, ctx } = await abrir({ caso: 'sinCantidad' });
  try {
    const panel = page.locator('[data-saldo-contrato]').first();
    assert.equal(await panel.locator('[data-sin-saldo]').count(), 1);
    assert.equal(await panel.locator('[data-restante]').count(), 0,
      'pintó un saldo sobre una cantidad que nadie declaró');
    const txt = await panel.innerText();
    assert.match(txt, /no declara una cantidad/);
    assert.match(txt, /300/, 'lo despachado sí se tiene que ver');
  } finally { await ctx.close(); }
});

// ─── 4 · LA ANULADA SE VE, CON SU MOTIVO ───────────────────────────────────

test('la entrega anulada se ve tachada y con el motivo', async () => {
  const { page, ctx } = await abrir({ caso: 'conAnulada' });
  try {
    const txt = await page.locator('[data-saldo-contrato]').first().innerText();
    assert.match(txt, /El embarque no salió/,
      `no muestra el motivo de la anulación: ${txt.slice(0, 250)}`);
    assert.match(txt, /500/,
      'la entrega anulada desapareció: se anula, no se borra, y el rastro es ' +
      'justamente lo que hay que poder mostrar');
    // Y el saldo NO la cuenta.
    assert.equal((await page.locator('[data-restante]').first().innerText()).trim(),
      '600');
  } finally { await ctx.close(); }
});

// ─── 5 y 6 · EL FALLO Y EL VACÍO SE CUENTAN ────────────────────────────────

test('si la consulta falla lo dice, y no se lee como «saldo cero»', async () => {
  const { page, ctx } = await abrir({ falla: true });
  try {
    const fallo = page.locator('[data-fallo-saldo]');
    assert.equal(await fallo.count(), 1, 'se tragó el error');
    assert.match(await fallo.innerText(), /no significa que el contrato esté cumplido/i,
      'el aviso tiene que decir qué NO se puede concluir del fallo');
  } finally { await ctx.close(); }
});

test('sin nada despachado lo dice, en vez de una lista vacía', async () => {
  const { page, ctx } = await abrir({ caso: 'vacio' });
  try {
    const txt = await page.locator('[data-saldo-contrato]').first().innerText();
    assert.match(txt, /Todavía no se ha despachado/);
    assert.equal((await page.locator('[data-restante]').first().innerText()).trim(),
      '5000', 'el saldo completo sí se tiene que ver');
  } finally { await ctx.close(); }
});

test.after(async () => { await browser.close(); server.close(); });
