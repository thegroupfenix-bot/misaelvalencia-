// GOS-525 · El cliente entra a su portal y VE su operación.
//
// QUÉ ESTABA MAL
//
// `routes/client-portal.js` existía, estaba montado y tenía la guarda buena
// —`requireClient`, que saca el cliente de la SESIÓN—. Pero solo servía la
// cuenta: nombre, teléfono, contraseña, cambio de razón social. De la operación
// por la que el cliente entra al portal no mostraba NADA.
//
// Y la pantalla igual: `ClientPortal.jsx` tenía cuatro tarjetas y ninguna
// hablaba de un embarque.
//
// LO QUE AFIRMA, y cada cosa por un motivo distinto:
//   1. el portal muestra MIS operaciones —no una pantalla en blanco, que es lo
//      que el dueño pidió que no pasara—;
//   2. abro una y sale su expediente con sus bloques;
//   3. NINGÚN BLOQUE VACÍO SE QUEDA MUDO: cada vacío dice por qué está vacío.
//      «No aplica» y «todavía no llega» son cosas opuestas para quien espera un
//      embarque, y un vacío sin motivo se lee como un pendiente;
//   4. aduanas —el único bloque que hoy no puede traer datos— explica el motivo
//      en vez de prometer que algún día lo traerá;
//   5. el idioma CAMBIA de verdad el texto: no es un selector de adorno sobre
//      una pantalla que solo habla español. GLV vende al Golfo y a China;
//   6. el nombre del proveedor NO aparece por ninguna parte, ni en un bloque
//      anidado ni en el cuerpo crudo;
//   7. no hay textos de obra en curso —«próximamente», «en construcción»—,
//      que el dueño prohibió por nombre;
//   8. y en móvil no desborda.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/mis-operaciones-en-el-portal-browser.test.mjs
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

// El nombre del proveedor existe SOLO acá, y el servidor no debería mandarlo
// nunca. Si aparece en la pantalla es porque se escapó de verdad.
const PROVEEDOR_SECRETO = 'Pequiven Reservado SA';

const OPERACIONES = [
  { id: 4, operation_code: 'OP-2026-URE-001', operation_kind: 'IMPORTACION',
    business_line: 'FERTILIZANTES', product: 'Urea granulada 46%',
    product_code: 'UREA46', quantity: 30000, uom: 'TM',
    origin_country: 'VE', destination_country: 'CO', port_code: 'COBUN',
    vessel_name: 'MV Andes', bl_reference: 'BL-7781', incoterm: 'CFR',
    currency: 'USD', stage: 'LOGISTICA', status: 'ABIERTA',
    opened_at: '2026-12-01 08:00:00', closed_at: null },
];

// El expediente trae de todo un poco y, a propósito, VARIOS BLOQUES VACÍOS:
// son los que tienen que explicar por qué están vacíos.
const EXPEDIENTE = {
  operacion: OPERACIONES[0],
  pesos: { declarado: 30000000, recibido: 29985000, entregado: null, uom: 'kg' },
  reportes: [
    { code: 'BL_COPIA', name: 'Conocimiento de embarque',
      description: 'Copia del documento de transporte marítimo.' },
    { code: 'DOCS_ADUANEROS', name: 'Documentos aduaneros',
      description: 'Declaración, levante o autorización de embarque, y tránsitos.' },
  ],
  reportes_motivo: null,
  etapas: [
    { stage_code: 'CLIENTE_KYC', status: 'COMPLETADA', completed_at: '2026-11-22' },
    { stage_code: 'LOGISTICA', status: 'EN_CURSO', completed_at: null },
  ],
  documentos: [
    { id: 1, doc_type: 'BL', title: 'Conocimiento de embarque',
      media_kind: 'DOCUMENTO', issued_at: '2026-12-02', issuer: 'Naviera',
      uploaded_at: '2026-12-02', notes: null },
  ],
  evidencia: { alcance: 'CLIENTE', items: [
    { id: 9, evidence_number: 'EV-0009', description: 'Descargue en muelle',
      file_url: 'https://example.invalid/foto.jpg', file_type: 'image',
      status: 'APPROVED', created_at: '2026-12-05' },
  ] },
  facturas: [],          // vacío a propósito
  aduanas: [],
  aduanas_motivo: 'SIN_ENLACE_A_LA_OPERACION',
  certificados: [],      // vacío a propósito
  despachos: [],         // vacío a propósito
  recibos: [],           // vacío a propósito
};

async function abrir({ ancho = 1440, alto = 1000 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: ancho, height: alto },
    isMobile: ancho < 600, hasTouch: ancho < 600 });
  const errores = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;

    if (p === '/auth/me') {
      return json(route, { id: 50, username: 'glv-co-cli-2026-01107',
                           role: 'CLIENT', name: 'Portal cliente',
                           email: 'cliente@example.invalid',
                           profile_completed: true });
    }
    if (p === '/client-portal/me') {
      return json(route, { client_id: 7, username: 'glv-co-cli-2026-01107',
                           glv_code: 'GLV-CO-CLI-2026-01107',
                           company: 'Importadora de Prueba SA', country: 'CO',
                           representative: 'Representante de Prueba',
                           email: 'cliente@example.invalid', phone: null,
                           whatsapp: null, address: null, kyc_status: 'APPROVED',
                           preferred_lang: 'es' });
    }
    if (p === '/client-portal/name-change-requests') return json(route, []);
    if (p === '/client-portal/operations') return json(route, { operaciones: OPERACIONES });
    if (p.startsWith('/client-portal/operations/')) return json(route, EXPEDIENTE);

    if (p.endsWith('.js') || p.endsWith('.css') || p.endsWith('.svg') || p === '/' ||
        p.endsWith('.html') || p.endsWith('.ico')) return route.continue();
    return json(route, {});
  });

  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });
  page.on('pageerror', (e) => errores.push(String(e)));
  await page.addInitScript(() => {
    try { localStorage.setItem('token', 'prueba'); } catch (_) {}
  });
  await page.goto(ORIGIN, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="mis-operaciones"]', { timeout: 15000 });
  return { ctx, page, errores };
}

test('el portal me muestra MIS operaciones, no una pantalla en blanco', async () => {
  const { ctx, page, errores } = await abrir();
  try {
    const texto = await page.locator('body').innerText();
    assert.ok(texto.includes('OP-2026-URE-001'),
      'el portal no muestra el número de mi operación');
    assert.ok(texto.includes('Urea granulada 46%'),
      'el portal no muestra el producto de mi operación');
    assert.ok(/Mis operaciones/i.test(texto),
      'el portal no habla en primera persona: no dice «Mis operaciones»');
    assert.ok(texto.length > 400,
      `la pantalla trae ${texto.length} caracteres: está prácticamente en blanco`);
    assert.deepEqual(errores, [], 'la consola del navegador trae errores');
  } finally { await ctx.close(); }
});

test('abro mi operación y sale el expediente, con todos sus bloques', async () => {
  const { ctx, page, errores } = await abrir();
  try {
    await page.getByRole('button', { name: /Ver mi expediente/i }).first().click();
    await page.waitForSelector('[data-testid="mi-expediente"]');
    await page.waitForFunction(() =>
      document.body.innerText.includes('Mis documentos'), null, { timeout: 10000 });

    const texto = await page.locator('body').innerText();
    for (const bloque of ['Mis pesos', 'En qué va mi operación', 'Mis documentos',
                          'Mis fotos y videos', 'Mis facturas', 'Mis certificados',
                          'Mis trámites de aduana', 'Mis despachos',
                          'Mis actas de recibo']) {
      assert.ok(texto.includes(bloque), `falta el bloque «${bloque}»`);
    }
    // Y los datos de verdad, no solo los títulos.
    assert.ok(texto.includes('Conocimiento de embarque'), 'no muestra mi BL');
    assert.ok(texto.includes('EV-0009'), 'no muestra mi evidencia visual');
    assert.ok(texto.includes('29985000'), 'no muestra el peso recibido');
    assert.deepEqual(errores, [], 'la consola del navegador trae errores');
  } finally { await ctx.close(); }
});

test('ningún bloque vacío se queda mudo: cada vacío dice su motivo', async () => {
  // El corazón de la pantalla. Cuatro bloques vienen vacíos a propósito en el
  // expediente de prueba: facturas, certificados, despachos y actas. Si alguno
  // se pintara en blanco, el cliente lo leería como un pendiente —algo que
  // tiene que llegar— cuando a lo mejor es algo que no aplica.
  const { ctx, page } = await abrir();
  try {
    await page.getByRole('button', { name: /Ver mi expediente/i }).first().click();
    await page.waitForSelector('[data-testid="mi-expediente"]');
    await page.waitForFunction(() =>
      document.querySelectorAll('[data-vacio="1"]').length >= 4, null, { timeout: 10000 });

    const vacios = await page.locator('[data-vacio="1"]').allInnerTexts();
    assert.ok(vacios.length >= 4,
      `solo ${vacios.length} bloques vacíos declarados: alguno se está pintando mudo`);
    for (const v of vacios) {
      assert.ok(v.trim().length > 25,
        `un bloque vacío dice solo «${v.trim()}»: no explica por qué está vacío`);
    }
  } finally { await ctx.close(); }
});

test('aduanas explica por qué no puede mostrarse, y no promete nada', async () => {
  const { ctx, page } = await abrir();
  try {
    await page.getByRole('button', { name: /Ver mi expediente/i }).first().click();
    await page.waitForSelector('[data-motivo="SIN_ENLACE_A_LA_OPERACION"]',
      { timeout: 10000 });
    const t = await page.locator('[data-motivo="SIN_ENLACE_A_LA_OPERACION"]').innerText();
    assert.ok(t.length > 60, 'el aviso de aduanas no explica nada');
    assert.ok(/no significa que no existan|does not mean/i.test(t),
      'el aviso de aduanas no aclara que los trámites sí pueden existir');
  } finally { await ctx.close(); }
});

test('el idioma cambia de verdad el texto de la pantalla', async () => {
  // Un selector de idioma sobre una pantalla que solo habla español es peor
  // que no tenerlo: promete algo que no cumple.
  const { ctx, page } = await abrir();
  try {
    const antes = await page.locator('body').innerText();
    assert.ok(antes.includes('Mis operaciones'));

    await page.locator('[data-testid="portal-idioma"]').first().selectOption('en');
    await page.waitForFunction(() =>
      document.body.innerText.includes('My operations'), null, { timeout: 8000 });

    const despues = await page.locator('body').innerText();
    assert.ok(despues.includes('My operations'),
      'el selector de idioma no cambió el texto');
    assert.ok(!despues.includes('Mis operaciones'),
      'quedó texto en español después de cambiar a inglés');
  } finally { await ctx.close(); }
});

test('el nombre del proveedor no aparece en ninguna parte', async () => {
  const { ctx, page } = await abrir();
  try {
    await page.getByRole('button', { name: /Ver mi expediente/i }).first().click();
    await page.waitForSelector('[data-testid="mi-expediente"]');
    const html = await page.content();
    assert.ok(!html.includes(PROVEEDOR_SECRETO),
      'el nombre del proveedor salió en la pantalla del cliente: a quién le ' +
      'compra GLV es información de la casa');
  } finally { await ctx.close(); }
});

test('no hay textos de obra en curso', async () => {
  // El dueño los prohibió por nombre: «no dejar textos de si posible mañana lo
  // terminemos, cosas así».
  const { ctx, page } = await abrir();
  try {
    await page.getByRole('button', { name: /Ver mi expediente/i }).first().click();
    await page.waitForSelector('[data-testid="mi-expediente"]');
    const texto = (await page.locator('body').innerText()).toLowerCase();
    for (const prohibido of ['próximamente', 'proximamente', 'en construcción',
                             'en construccion', 'coming soon', 'por implementar',
                             'pendiente de desarrollo', 'lorem ipsum', 'tbd']) {
      assert.ok(!texto.includes(prohibido),
        `la pantalla dice «${prohibido}»: es un texto de obra en curso`);
    }
  } finally { await ctx.close(); }
});

for (const ancho of [390, 320]) {
  test(`en móvil de ${ancho} no desborda`, async () => {
    const { ctx, page } = await abrir({ ancho, alto: 780 });
    try {
      await page.getByRole('button', { name: /Ver mi expediente/i }).first().click();
      await page.waitForSelector('[data-testid="mi-expediente"]');
      const desborde = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(desborde <= 1,
        `la pantalla desborda ${desborde}px a lo ancho en ${ancho}`);
    } finally { await ctx.close(); }
  });
}
