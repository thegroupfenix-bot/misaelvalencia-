// GOS-475 · El tablero de seguridad se ve, y lo vencido se ve primero.
//
// `GET /sst/dashboard` existía y ninguna pantalla la llamaba. El servidor
// calculaba frecuencia, severidad, avance del plan anual, permisos abiertos y
// vencidos, exámenes vencidos y peligros no aceptables — y eso no salía a
// ninguna parte.
//
// LO QUE AFIRMA, y cada cosa por lo que esconde si falla:
//   1. lo VENCIDO va arriba de todo: un permiso de trabajo vencido es alguien
//      haciendo una tarea que ya no está autorizada, y debajo de los
//      indicadores del mes no lo ve nadie;
//   2. sin el número de trabajadores NO inventa los indicadores, y dice por
//      qué: son tasas por cada cien trabajadores y el sistema no puede saber
//      cuántos hubo —un contratista cuenta y no tiene usuario—;
//   3. pero muestra el RESTO igual: los vencimientos no dependen de ese
//      denominador, y son lo que hay que mirar hoy;
//   4. cada indicador muestra SU CUENTA —numerador y denominador— porque una
//      tasa sin eso no se puede verificar, y es lo primero que pregunta una
//      inspección;
//   5. lo ejecutado SIN EVIDENCIA del plan anual se muestra aparte: el
//      servicio no lo cuenta como avance, y esconderlo haría ver un plan más
//      adelantado de lo que está.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/tablero-sst-browser.test.mjs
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

// Un permiso VENCIDO y uno por vencer: con uno solo no se distingue «muestra lo
// vencido» de «muestra todo en el bloque de vencidos».
const BASE = {
  ok: true,
  period: '2026-12',
  indicadores: null,
  vencimientos: {
    permisos_abiertos: [
      { permit_number: 'PT-0041', permit_type: 'ALTURAS',
        task: 'Cambio de lámina en techo de bodega 3',
        valid_until: '2026-12-15', vencido: true },
      { permit_number: 'PT-0042', permit_type: 'ESPACIO_CONFINADO',
        task: 'Limpieza de silo', valid_until: '2026-12-28', vencido: false },
    ],
    examenes: [
      { exam_code: 'EM-0100', person_name: 'Operario de Prueba',
        exam_type: 'PERIODICO', valid_until: '2026-11-30', vencido: true },
    ],
  },
  permisos_abiertos: 2,
  permisos_vencidos: 1,
  examenes_vencidos: 1,
  plan: { id: 1, year: 2026, total: 20, programadas: 20, ejecutadas: 12,
          avance_pct: 55, sin_evidencia: 3 },
  peligros_no_aceptables: 2,
  accidentes_mes: 1,
};

const CON_INDICADORES = {
  ...BASE,
  indicadores: {
    ok: true, period: '2026-12', workers: 40,
    frecuencia: { numerator: 1, denominator: 40, result: 2.5 },
    severidad: { numerator: 12, denominator: 40, result: 30 },
    accidentes: 1, dias_perdidos: 12, dias_cargados: 0,
  },
};

async function abrir() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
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
        { code: 'sst', name: 'Seguridad y Salud', icon: 'ti-first-aid-kit' },
      ] });
    }
    if (p === '/sst/dashboard') {
      pedidos.push(u.search);
      // Con `workers` el servidor devuelve los indicadores; sin él, null. La
      // prueba imita eso para comprobar que la pantalla PIDE de nuevo.
      return json(route, u.searchParams.get('workers') ? CON_INDICADORES : BASE);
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
  await page.getByText(/Seguridad y Salud/i).first().click({ timeout: 15000 });
  await page.getByText(/Tablero de seguridad y salud/i).first()
    .waitFor({ timeout: 15000 });

  return { page, ctx, errores, pedidos };
}

test('lo vencido se ve, y se ve ARRIBA de los indicadores', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    const vencido = page.getByText(/vencido\(s\) · esto es de hoy/i).first();
    await vencido.waitFor({ timeout: 10000 });
    const yVencido = (await vencido.boundingBox())?.y ?? Infinity;

    const indicadores = page.getByText(/Frecuencia y severidad/i).first();
    const yIndicadores = (await indicadores.boundingBox())?.y ?? -Infinity;

    assert.ok(yVencido < yIndicadores,
      `lo vencido salió a ${yVencido}px y los indicadores a ${yIndicadores}px: ` +
      `quedó debajo. Un permiso de trabajo vencido es alguien haciendo una ` +
      `tarea que ya no está autorizada, y debajo de los indicadores del mes no ` +
      `lo ve nadie.`);

    // El permiso vencido con su tarea: sin la tarea, saber que «PT-0041» venció
    // no dice qué hay que ir a parar.
    assert.ok(await page.getByText(/Cambio de lámina/).count() > 0,
      'falta la tarea del permiso vencido');
    assert.ok(await page.getByText('Operario de Prueba').count() > 0,
      'falta la persona del examen vencido');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('solo lo VENCIDO entra al bloque rojo, no lo que está por vencer', async () => {
  // Hay un permiso vencido y uno vigente. Si los dos entraran, el bloque diría
  // que hay tres vencidos cuando son dos —un permiso y un examen—, y el de la
  // limpieza del silo no lo está. Un aviso que exagera se deja de leer, y
  // entonces el día que señale algo real tampoco se lee.
  const { page, ctx } = await abrir();
  try {
    await page.getByText(/2 vencido\(s\) · esto es de hoy/i).first()
      .waitFor({ timeout: 10000 });

    // Y el permiso que todavía vale NO está en ese bloque. Se lee el texto del
    // bloque entero en vez de buscar en toda la página: «Limpieza de silo»
    // podría aparecer legítimamente en otra parte.
    const texto = await page.evaluate(() => {
      const marca = [...document.querySelectorAll('*')]
        .find(e => /esto es de hoy/i.test(e.textContent || '')
                && e.children.length === 0);
      let caja = marca;
      for (let i = 0; i < 6 && caja; i++) caja = caja.parentElement;
      return caja?.textContent || '';
    });
    assert.ok(texto.includes('PT-0041'),
      'el bloque de vencidos no contiene el permiso vencido: no estoy leyendo ' +
      'el bloque correcto y las demás afirmaciones de esta prueba no valen.');
    assert.ok(!texto.includes('Limpieza de silo'),
      'el permiso que todavía NO vence entró al bloque de vencidos.');
  } finally {
    await ctx.close();
  }
});

test('sin trabajadores no inventa los indicadores, y dice por qué', async () => {
  const { page, ctx } = await abrir();
  try {
    await page.getByText(/tasas por cada cien trabajadores/i).first()
      .waitFor({ timeout: 10000 });
    assert.ok(await page.getByText(/ninguna inspección aceptaría/i).count() > 0,
      'no explica por qué no se inventa el denominador');

    // Y el resto SÍ se ve: los vencimientos no dependen de ese número.
    assert.ok(await page.getByText('PT-0041').count() > 0,
      'sin trabajadores se dejó de mostrar lo vencido, que no depende de ese dato');
  } finally {
    await ctx.close();
  }
});

test('con trabajadores pide de nuevo y muestra la cuenta de cada tasa', async () => {
  const { page, ctx, pedidos } = await abrir();
  try {
    const antes = pedidos.length;
    await page.getByRole('spinbutton').fill('40');
    await page.getByRole('button', { name: /^Aplicar$/i }).click();
    await page.waitForTimeout(700);

    assert.ok(pedidos.length > antes,
      'aplicar no volvió a pedir: los indicadores los calcula el servidor');
    assert.match(pedidos[pedidos.length - 1], /workers=40/,
      `el último pedido fue «${pedidos[pedidos.length - 1]}»: el dato no viajó`);

    // La CUENTA, no solo el resultado: una tasa sin numerador ni denominador no
    // se puede verificar, y es lo primero que pregunta una inspección.
    await page.getByText('1 / 40 × 100').first().waitFor({ timeout: 10000 });
    await page.getByText('12 / 40 × 100').first().waitFor({ timeout: 10000 });
  } finally {
    await ctx.close();
  }
});

test('lo ejecutado sin evidencia del plan se muestra aparte', async () => {
  // El servicio solo cuenta como avance lo que tiene evidencia, justamente
  // porque es lo que revisa la inspección. Esconder las tres sin evidencia
  // haría ver un plan más adelantado de lo que está.
  const { page, ctx } = await abrir();
  try {
    await page.getByText(/3 ejecutada\(s\) sin evidencia/i).first()
      .waitFor({ timeout: 10000 });
    assert.ok(await page.getByText(/55% de avance/).count() > 0,
      'falta el avance que el servidor sí reconoce');
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
