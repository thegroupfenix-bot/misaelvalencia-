// ─── GOS-493 · LA PANTALLA DE LA REVISIÓN LEGAL ES LA SALIDA DEL BLOQUEO ────
//
// POR QUÉ ESTA PRUEBA EXISTE, Y ES DISTINTO DE LAS DEMÁS
//
// El contrato dejó de nacer «Activo» —nacía activo sin que ningún abogado lo
// viera— y ahora no se activa sin revisión legal conforme. Ese bloqueo lo puse
// yo, a pedido del dueño.
//
// **ESTA PANTALLA ES LA ÚNICA SALIDA DE ESE BLOQUEO.** Si está rota, ningún
// contrato se puede activar y la operación se para. Medido antes de escribirla:
// NINGUNA pantalla llamaba a `updateStatus`, porque como los contratos nacían
// activos nunca hizo falta activar uno.
//
// Una pantalla así no se publica sin prueba. No por simetría con las demás:
// porque el día que falle, lo que se cae no es una gráfica, es la facturación.
//
// LO QUE DEFIENDE
//
//   1. CONTROL POSITIVO · la pantalla carga y dice en qué estado está la
//      revisión.
//   2. SIN REVISIÓN LO DICE Y NO PARECE UN ERROR. Que falte es el estado normal
//      de un contrato recién hecho.
//   3. EL BOTÓN DE ACTIVAR NO APARECE SIN REVISIÓN CONFORME. Un botón que
//      siempre falla es peor que no tenerlo.
//   4. CON REVISIÓN CONFORME, EL BOTÓN APARECE Y LLAMA A LA RUTA CORRECTA. Es
//      la salida del bloqueo: si esto no funciona, no hay forma de activar nada.
//   5. LA REVISIÓN VENCIDA SE DISTINGUE DE LA QUE FALTA, y nombra qué pasó: si
//      no, parece que el sistema perdió la revisión.
//   6. EL FALLO DE LA CARGA SE CUENTA. Un 500 que se vea como «sin revisión»
//      haría pedirle al abogado que revise algo ya revisado.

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

// La lista explícita, no un comodín: un comodín casa también con
// `/assets/index.js` y el navegador recibe JSON donde espera un módulo. Ya me
// pasó con la prueba del costeo y el error no se parece en nada a la causa.
const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|port-ops|credentials|data-scope|accounting|calendario|einvoicing|health|api|cash-documents|withholdings|payroll|purchase-support|doc-support|management|meat-export|cargo-intelligence|client-reports|customs|firmas|operations-spine|operations-logistics|visual-evidence|quotes|cotizacion|registration|extracto-contable|images)\b/;

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body) });

const ESTADOS = {
  sin: { ok: true, hay: false, habilita: false, motivo: 'SIN_REVISION',
    detalle: 'Este contrato no lo ha revisado el área jurídica. Un contrato se activa después de que el abogado lo revise, no antes.',
    historial: [] },
  conforme: { ok: true, hay: true, habilita: true,
    revision: { id: 1, veredicto: 'CONFORME', revisado_en: '2026-12-18 10:00' },
    historial: [{ id: 1, veredicto: 'CONFORME', revisado_en: '2026-12-18 10:00',
                  revisor: 'Jurídica', vigente: true }] },
  vencida: { ok: true, hay: true, habilita: false, motivo: 'REVISION_VENCIDA',
    detalle: 'El área jurídica revisó este contrato el 2026-12-18 10:00, y DESPUÉS se le ajustaron las condiciones. Lo que el abogado leyó ya no es lo que dice el contrato, así que hay que volver a revisarlo.',
    historial: [{ id: 1, veredicto: 'CONFORME', revisado_en: '2026-12-18 10:00',
                  revisor: 'Jurídica', vigente: false }] },
};

async function abrir({ estado = 'sin', fallaCarga = false, rol = 'SUPER_ADMIN' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  const errores = [];
  const pedidos = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    const m = route.request().method();

    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'prueba', role: rol,
                           name: 'Prueba', email: 'p@example.invalid',
                           profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json(route, { modules: [{ code: 'spa', name: 'SPA / Contratos', icon: 'ti-file' }] });
    }
    if (p === '/documents' && m === 'GET') {
      return json(route, [{ id: 'SPA-GLV-2026-001', type: 'SPA', status: 'Pendiente',
        client: 'Comprador del Golfo', product: 'Bovino en pie', agent: 'prueba',
        date: '2026-12-18', destination: 'SA', totalValue: 945000, currency: 'USD' }]);
    }
    if (/\/documents\/.+\/revision-legal$/.test(p)) {
      pedidos.push(`${m} ${p}`);
      if (fallaCarga && m === 'GET') {
        return json(route, { error: 'la base no responde' }, 500);
      }
      if (m === 'POST') return json(route, { ok: true, habilita: true });
      return json(route, ESTADOS[estado]);
    }
    if (/\/documents\/.+\/status$/.test(p)) {
      pedidos.push(`${m} ${p}`);
      return json(route, { ok: true, status: 'Activo' });
    }
    if (RUTAS_DE_API.test(p)) return json(route, []);
    return route.continue();
  });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('console', (m2) => {
    if (m2.type() !== 'error') return;
    const t = m2.text();
    if (/Failed to load resource|net::ERR_/.test(t)) return;
    errores.push(t.slice(0, 200));
  });

  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.getByText(/SPA|Contratos/i).first().click({ timeout: 15000 });
  await page.locator('[data-revision-legal]').first().waitFor({ timeout: 15000 });
  return { page, ctx, errores, pedidos };
}

// ─── 1 y 2 · CARGA, Y QUE FALTE NO ES UN ERROR ─────────────────────────────

test('sin revisión lo dice, y no parece un error', async () => {
  const { page, ctx, errores } = await abrir({ estado: 'sin' });
  try {
    const panel = page.locator('[data-revision-legal]').first();
    const txt = await panel.innerText();
    assert.match(txt, /Sin revisión legal/i,
      `el control positivo falló: ${txt.slice(0, 200)}`);
    assert.match(txt, /se activa después de que el abogado/i,
      'no explica el estado: que falte la revisión es lo normal en un contrato ' +
      'recién hecho, y hay que decirlo así');
    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 3 · SIN REVISIÓN NO HAY BOTÓN DE ACTIVAR ──────────────────────────────

test('sin revisión conforme no aparece el botón de activar', async () => {
  const { page, ctx } = await abrir({ estado: 'sin' });
  try {
    const panel = page.locator('[data-revision-legal]').first();
    assert.equal(await panel.locator('[data-accion="activar"]').count(), 0,
      'ofreció activar un contrato que nadie revisó: un botón que siempre ' +
      'falla es peor que no tenerlo');
    // Y el de revisar SÍ está, para quien puede: sin eso no hay salida.
    assert.equal(await panel.locator('[data-accion="revisar"]').count(), 1,
      'no hay forma de registrar la revisión: el bloqueo se quedaría sin salida');
  } finally { await ctx.close(); }
});

// ─── 4 · LA SALIDA DEL BLOQUEO FUNCIONA ────────────────────────────────────

test('con revisión conforme, activar llama a la ruta correcta', async () => {
  // ES LA PRUEBA QUE MÁS IMPORTA DE ESTE ARCHIVO. Si esto no funciona, el
  // bloqueo que introduje no tiene salida y ningún contrato se puede activar.
  const { page, ctx, pedidos, errores } = await abrir({ estado: 'conforme' });
  try {
    const panel = page.locator('[data-revision-legal]').first();
    const activar = panel.locator('[data-accion="activar"]');
    assert.equal(await activar.count(), 1,
      'con la revisión conforme tiene que aparecer el botón de activar');

    await activar.click();
    await page.waitForTimeout(600);
    assert.ok(pedidos.some(p => /^PATCH \/documents\/.+\/status$/.test(p)),
      `no llamó a la ruta de activación: ${JSON.stringify(pedidos)}`);
    assert.deepEqual(errores, [], `errores al activar: ${errores.join(' | ')}`);
  } finally { await ctx.close(); }
});

// ─── 5 · LA VENCIDA SE DISTINGUE DE LA QUE FALTA ───────────────────────────

test('una revisión vencida nombra qué pasó, y no ofrece activar', async () => {
  const { page, ctx } = await abrir({ estado: 'vencida' });
  try {
    const panel = page.locator('[data-revision-legal]').first();
    const txt = await panel.innerText();
    assert.match(txt, /vencida/i, `no dice que está vencida: ${txt.slice(0, 200)}`);
    assert.match(txt, /ajustaron las condiciones|volver a revisarlo/i,
      'no dice POR QUÉ se venció: sin eso parece que el sistema perdió la revisión');
    assert.equal(await panel.locator('[data-accion="activar"]').count(), 0,
      'ofreció activar con una revisión vencida');
    // El historial marca que esa revisión ya no corresponde.
    assert.match(txt, /condiciones ya ajustadas/i,
      'el historial no distingue cuál revisión sigue valiendo');
  } finally { await ctx.close(); }
});

// ─── 6 · EL FALLO DE LA CARGA SE CUENTA ────────────────────────────────────

test('si la consulta falla lo dice, y no se lee como «sin revisión»', async () => {
  const { page, ctx } = await abrir({ fallaCarga: true });
  try {
    const panel = page.locator('[data-revision-legal]').first();
    const fallo = panel.locator('[data-fallo-revision]');
    assert.equal(await fallo.count(), 1,
      'se tragó el error: un 500 que se ve como «sin revisión» hace pedirle al ' +
      'abogado que revise algo que ya revisó');
    assert.match(await fallo.innerText(), /no significa que el contrato no esté revisado/i,
      'el aviso tiene que decir qué NO se puede concluir del fallo');
  } finally { await ctx.close(); }
});

test.after(async () => { await browser.close(); server.close(); });
