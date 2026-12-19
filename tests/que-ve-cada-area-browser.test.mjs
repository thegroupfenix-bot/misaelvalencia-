// ─── GOS-504 · LA PANTALLA DE «QUÉ VE CADA ÁREA» ────────────────────────────
//
//   «Cada funcionario ve lo suyo nada más, cada área solo ve lo que se le
//    asigna y corresponde a su área.»
//
// POR QUÉ HAY PANTALLA Y NO SOLO RUTAS: porque hoy mismo una detectora de
// este repositorio —«la deuda de endpoints sin pantalla no crece»— se puso
// roja con otras dos rutas que agregué sin dónde usarlas. Una función que
// nadie puede ejecutar no es media función: es cero.
//
// LO QUE ESTA PRUEBA DEFIENDE, Y NO ES «QUE SE VEA»:
//
//   1. Que diga A CUÁNTA GENTE le afecta cada área. Marcar una casilla acá
//      le cambia los accesos a personas reales, y sin el número al lado se
//      configura a ciegas.
//   2. Que un área SIN módulos se vea distinta de una configurada. Si las dos
//      se vieran igual, nadie sabría qué falta por hacer.
//   3. Que guardar mande EXACTAMENTE lo marcado, ni de más ni de menos.
//   4. Que si la consulta falla LO DIGA, en vez de dibujar cero áreas —que se
//      leería como «no hay áreas» y es la mentira más fácil de esta pantalla—.

import { test, after } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIST = process.env.DIST;
assert.ok(DIST && fs.existsSync(path.join(DIST, 'index.html')),
  'Hace falta DIST=<carpeta compilada>');

const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    f = path.join(DIST, 'index.html');
  }
  const t = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css'
          : f.endsWith('.woff2') ? 'font/woff2' : 'text/html';
  r.writeHead(200, { 'Content-Type': t });
  r.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const O = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });

const AREAS = [
  { code: 'OPERACIONES', name: 'Operaciones y Logística', scope_mode: 'ADITIVO',
    active: 1, cargos: 5, personas: 3, modules: ['operations', 'logistics'] },
  { code: 'FINANZAS', name: 'Finanzas y Contabilidad', scope_mode: 'ACOTADO',
    active: 1, cargos: 3, personas: 2, modules: ['accounting'] },
  { code: 'SEGURIDAD', name: 'Seguridad y Salud en el Trabajo', scope_mode: 'ADITIVO',
    active: 1, cargos: 1, personas: 1, modules: [] },
];
const MODULOS = [
  { code: 'operations', name: 'Operaciones' },
  { code: 'logistics', name: 'Logística' },
  { code: 'accounting', name: 'Contabilidad' },
  { code: 'agro', name: 'Agro' },
];

async function abrir({ fallaAreas = false } = {}) {
  const ctx = await b.newContext({ viewport: { width: 1420, height: 1000 } });
  const enviado = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    const json = (body, s = 200) => route.fulfill({ status: s,
      contentType: 'application/json', body: JSON.stringify(body) });

    if (p === '/auth/me') {
      return json({ id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                    name: 'Prueba Ficticia', email: 'p@example.invalid',
                    profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json({ ok: true, modules: [
        { code: 'admin-access', name: 'Cargos y Accesos', icon: 'ti-key' }] });
    }
    if (p === '/access/areas') {
      return fallaAreas ? json({ error: 'la base no responde' }, 500)
                        : json({ ok: true, areas: AREAS });
    }
    if (p === '/access/modules') return json({ ok: true, modules: MODULOS });
    if (/^\/access\/areas\/[A-Z_]+\/modules$/.test(p) && route.request().method() === 'PUT') {
      enviado.push({ ruta: p, cuerpo: JSON.parse(route.request().postData() || '{}') });
      return json({ ok: true });
    }
    if (/^\/(auth|access|documents|reports|procurement|operations|clients|tasks|audit|users|notifications|media|admin|finance|governance|commercial)\b/.test(p)) {
      return json([]);
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  await page.click('[data-view="admin-access"]', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: /Qué ve cada área/i })
    .first().click({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(500);
  return { ctx, page, enviado };
}

test('la pantalla dice a cuánta gente le afecta cada área', async () => {
  const { ctx, page } = await abrir();
  const ops = page.locator('[data-area="OPERACIONES"]');
  await ops.waitFor({ timeout: 15000 });
  const txt = (await ops.textContent()) || '';
  // Sin estos dos números se configura a ciegas: no se sabe si marcar una
  // casilla le cambia los accesos a una persona o a quince.
  assert.match(txt, /5 cargos/, `el área tiene que decir cuántos cargos agrupa: «${txt.slice(0, 160)}»`);
  assert.match(txt, /3 personas activas/, 'y a cuántas personas activas afecta');
  await ctx.close();
});

test('un área sin configurar se distingue de una configurada', async () => {
  const { ctx, page } = await abrir();
  const sin = await page.locator('[data-area-modulos="SEGURIDAD"]').textContent();
  const con = await page.locator('[data-area-modulos="OPERACIONES"]').textContent();
  assert.match(sin, /sin configurar/i,
    'un área sin módulos tiene que decirlo: si no, nadie sabe qué falta');
  assert.match(con, /2 m[oó]dulos/i, 'y una configurada tiene que decir cuántos');
  assert.notEqual(sin.trim(), con.trim());
  await ctx.close();
});

test('el modo acotado se ve marcado y explicado donde se decide', async () => {
  const { ctx, page } = await abrir();
  // FINANZAS viene en ACOTADO: la casilla tiene que reflejarlo.
  assert.equal(await page.locator('[data-area-acotada="FINANZAS"]').isChecked(), true);
  assert.equal(await page.locator('[data-area-acotada="OPERACIONES"]').isChecked(), false);

  // Y el área vacía tiene que ADVERTIR que acotarla no hace nada, porque si
  // no, marcarla parece no funcionar y se repite el intento.
  const seg = (await page.locator('[data-area="SEGURIDAD"]').textContent()) || '';
  assert.match(seg, /sin m[oó]dulos no tiene efecto/i);
  await ctx.close();
});

test('guardar manda exactamente lo marcado', async () => {
  const { ctx, page, enviado } = await abrir();
  await page.click('[data-abrir-area="SEGURIDAD"]');
  await page.waitForTimeout(250);
  // Se marca uno concreto y se guarda.
  await page.getByText('Agro', { exact: true }).click();
  await page.click('[data-guardar-area="SEGURIDAD"]');
  await page.waitForTimeout(400);

  assert.equal(enviado.length, 1, 'tiene que haber mandado exactamente una vez');
  assert.match(enviado[0].ruta, /SEGURIDAD/);
  assert.deepEqual(enviado[0].cuerpo.modules, ['agro'],
    'manda lo marcado, ni de más ni de menos');
  await ctx.close();
});

test('si la consulta falla lo dice, y no dibuja cero áreas', async () => {
  // La mentira más fácil de esta pantalla: una lista vacía se lee como «no
  // hay áreas configurables», y entonces nadie vuelve a entrar a configurar.
  const { ctx, page } = await abrir({ fallaAreas: true });
  const caja = page.locator('[data-areas="error"]');
  await caja.waitFor({ timeout: 15000 });
  const txt = (await caja.textContent()) || '';
  assert.match(txt, /no significa que no haya/i);
  assert.match(txt, /la base no responde/,
    'y repite lo que dijo el servidor, que es lo que se copia para reportar');
  await ctx.close();
});

// EL NAVEGADOR SE CIERRA EN `after`, NO AL FINAL DEL MÓDULO.
//
// La primera versión hacía `await b.close()` acá abajo, y las cinco pruebas
// fallaron con «Target page, context or browser has been closed»: `node
// --test` ejecuta las pruebas DESPUÉS de que el cuerpo del módulo termina, así
// que el navegador ya estaba cerrado cuando la primera intentó abrir una
// pestaña. El síntoma --las cinco fallando igual, en milisegundos-- es el
// mismo que tendría una pantalla rota, y por eso vale anotarlo: un fallo
// uniforme casi nunca es el defecto que uno fue a buscar.
after(async () => { await b.close(); server.close(); });
