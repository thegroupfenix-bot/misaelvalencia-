// GOS-471 · La auditoría de accesos se ve, y un 403 en una mitad no rompe la otra.
//
// Dos rutas que existían desde GOS-51 y que ninguna pantalla llamaba. Sus
// propios comentarios dicen qué se perdía:
//
//   `/access/eje-permisos`         · «el insumo se acumulaba y no se podía leer
//                                     sin abrir la base a mano. Que es lo mismo
//                                     que no recogerlo».
//   `/access/negaciones-de-alcance`· «el registro se acumulaba y no se podía
//                                     consultar, que es lo mismo que no tenerlo».
//
// Una sesión anterior construyó las rutas EXACTAMENTE para arreglar «el dato se
// acumula y nadie lo ve», y después no construyó la pantalla.
//
// LO QUE AFIRMA:
//   1. el eje se ve, y lo que depende SOLO DEL NIVEL sale aparte y arriba —es
//      la lista de lo que se rompe al cerrar esa puerta, y mezclada entre cien
//      filas no sirve—;
//   2. cada veredicto se explica en palabras, no solo con su código;
//   3. las negaciones se ven, con quién, desde qué empresa y contra cuál;
//   4. un 403 en UNA mitad deja la otra funcionando —tienen guardas distintas:
//      nivel 75 una, operador de plataforma la otra—;
//   5. y un 403 no se pinta como error, porque no lo es: es la puerta haciendo
//      su trabajo, y mostrarlo en rojo enseña a ignorar los rojos.
//
// La 4 es la que más cuidé. Hoy NINGÚN usuario es operador de plataforma
// —medido, cero de ocho, es la pregunta P58—, así que esa mitad responde 403
// siempre. Si las dos se pidieran juntas, el eje de permisos tampoco se vería.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/auditoria-de-accesos-browser.test.mjs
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

// Una fila de cada veredicto: con una sola no se distingue «muestra el aparte»
// de «muestra todo en el aparte».
const EJE = {
  ok: true,
  filas: [
    { module_code: 'clients', action: 'ANULAR', legacy_rule: 'nivel>=65',
      role: 'DIRECTOR', decided_by: 'SOLO_LEGADO', hits: 12,
      first_seen: '2026-12-01', last_seen: '2026-12-17' },
    { module_code: 'sst', action: 'APROBAR', legacy_rule: 'nivel>=55',
      role: 'LOGISTICS', decided_by: 'SOLO_FUNCION', hits: 4,
      first_seen: '2026-12-02', last_seen: '2026-12-16' },
    { module_code: 'finance', action: 'VER', legacy_rule: 'nivel>=60',
      role: 'CFO', decided_by: 'AMBOS', hits: 90,
      first_seen: '2026-11-20', last_seen: '2026-12-17' },
  ],
  soloLegado: [
    { module_code: 'clients', action: 'ANULAR', legacy_rule: 'nivel>=65',
      role: 'DIRECTOR', decided_by: 'SOLO_LEGADO', hits: 12 },
  ],
  soloFuncion: [],
  migrables: ['finance.VER'],
};

const NEGACIONES = {
  ok: true,
  negaciones: [
    { id: 3, user_id: 7, username: 'operario.turno', user_org_id: 1,
      target_org_id: 2, entity: 'clients', entity_id: 44,
      reason: 'ORGANIZACION_AJENA', ip: '10.0.0.5',
      occurred_at: '2026-12-17T14:20:00' },
  ],
};

async function abrir({ eje = 200, alcance = 200 } = {}) {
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
    if (p === '/access/eje-permisos') {
      return eje === 200 ? json(route, EJE)
        : json(route, { error: 'Nivel requerido' }, eje);
    }
    if (p === '/access/negaciones-de-alcance') {
      return alcance === 200 ? json(route, NEGACIONES)
        : json(route, { error: 'Operador de plataforma requerido' }, alcance);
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
  await page.getByText(/Cargos y Accesos/i).first().click({ timeout: 15000 });
  await page.getByRole('button', { name: /Auditoría de accesos/i })
    .first().click({ timeout: 15000 });

  return { page, ctx, errores };
}

test('el eje se ve y lo que depende solo del nivel sale aparte y arriba', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    await page.getByText(/qué decide cada puerta/i).first().waitFor({ timeout: 15000 });

    // El aparte: es la lista de lo que se rompe al cerrar la puerta del nivel.
    const aparte = page.getByText(/se rompe si se cierra la puerta del nivel/i).first();
    await aparte.waitFor({ timeout: 10000 });
    const yAparte = (await aparte.boundingBox())?.y ?? Infinity;

    // Y va ARRIBA de la tabla completa: mezclado entre cien filas no sirve.
    const tabla = page.getByText(/Qué significa/i).first();
    const yTabla = (await tabla.boundingBox())?.y ?? -Infinity;
    assert.ok(yAparte < yTabla,
      `el aparte salió a ${yAparte}px y la tabla a ${yTabla}px: quedó debajo. ` +
      `La lista de lo que se rompe es la única que hay que mirar antes de ` +
      `cerrar el eje, y debajo de cien filas no la mira nadie.`);

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('cada veredicto se explica en palabras, no solo con su código', async () => {
  // «SOLO_LEGADO» no le dice nada a quien no escribió el sistema. Sin la
  // explicación, la tabla es un volcado de la base con otro tipo de letra.
  const { page, ctx } = await abrir();
  try {
    await page.getByText(/qué decide cada puerta/i).first().waitFor({ timeout: 15000 });
    await page.getByText(/si se cierra la puerta del nivel, esto se rompe/i)
      .first().waitFor({ timeout: 10000 });
    await page.getByText(/el nivel ya no interviene/i).first()
      .waitFor({ timeout: 10000 });
    await page.getByText(/las dos vías coinciden/i).first()
      .waitFor({ timeout: 10000 });
  } finally {
    await ctx.close();
  }
});

test('las negaciones se ven con quién y contra qué empresa', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    await page.getByRole('button', { name: /Cruces entre empresas/i })
      .click({ timeout: 15000 });
    await page.getByText(/la frontera haciendo su trabajo/i).first()
      .waitFor({ timeout: 10000 });

    assert.ok(await page.getByText('operario.turno').count() > 0,
      'falta quién lo intentó: sin eso la lista no sirve para ver un patrón');
    assert.ok(await page.getByText(/ORGANIZACION_AJENA/i).count() > 0,
      'falta el motivo que da el servidor');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('un 403 en las negaciones deja el eje funcionando', async () => {
  // Es el caso de HOY: ningún usuario es operador de plataforma —cero de ocho,
  // la pregunta P58— así que esa mitad responde 403 siempre. Si las dos se
  // pidieran juntas, el eje tampoco se vería.
  const { page, ctx, errores } = await abrir({ alcance: 403 });
  try {
    await page.getByText(/qué decide cada puerta/i).first().waitFor({ timeout: 15000 });
    assert.ok(await page.getByText(/se rompe si se cierra la puerta del nivel/i).count() > 0,
      'el eje dejó de verse porque la OTRA mitad respondió 403');

    await page.getByRole('button', { name: /Cruces entre empresas/i }).click();
    await page.getByText(/operador de plataforma/i).first().waitFor({ timeout: 10000 });

    assert.deepEqual(errores, [],
      `un 403 esperado lanzó errores a la consola: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('un 403 no se pinta como error', async () => {
  // No lo es: es la puerta haciendo su trabajo. Pintarlo en rojo enseña a
  // ignorar los rojos, y el día que haya uno de verdad tampoco se mira.
  const { page, ctx } = await abrir({ eje: 403, alcance: 403 });
  try {
    await page.getByText(/nivel de dirección/i).first().waitFor({ timeout: 15000 });
    assert.equal(await page.getByText(/No se pudo leer el eje/i).count(), 0,
      'un 403 se pintó como fallo de lectura');
    assert.ok(await page.getByText(/no es un error/i).count() > 0,
      'la pantalla no dice que un 403 acá es normal');
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
