// ─── GOS-404 · EL ULTIMO DIALOGO NATIVO, Y ERA EL QUE ASUMIA UN PLAZO LEGAL ───
//
// Lo que cierra: el boton «Servicio restablecido» de la contingencia de
// facturacion se confirmaba con `window.confirm`.
//
// Por que ese, de todos, era el peor sitio para un cuadro nativo: pulsarlo
// arranca el plazo de 48 horas calendario para transmitir TODAS las facturas
// amparadas en la contingencia, y despues no se puede mover. En movil varios
// navegadores suprimen el cuadro nativo --y `confirm` devuelve false--, asi que
// el boton «no hace nada» sin una sola explicacion; y en escritorio, un cuadro
// nativo no es parte del documento, de modo que la confirmacion de un plazo
// legal era un control que NINGUNA prueba podia verificar.
//
// Dos cosas que esta conversion NO cambia, a proposito, y la prueba lo fija:
//   · el TEXTO, palabra por palabra, incluida la frase «no se puede cambiar
//     después». Reescribirlo seria cambiar lo que la persona lee al asumir el
//     plazo.
//   · la FUERZA: un clic. El componente permite exigir que se teclee un codigo
//     exacto, y endurecer un control que el dueno no pidio endurecer es decidir
//     por el.
//
// Lo que defiende cada comprobacion:
//   · que el boton siga existiendo --sin el, no hay nada que confirmar--;
//   · que la confirmacion se dibuje EN LA PAGINA y FUERA de la tabla: dentro
//     quedaria en un contenedor con desplazamiento horizontal propio --GOS-388--
//     y en telefono se iria fuera de la pantalla, que es el defecto que GOS-390
//     cerro en la vista comercial;
//   · que el texto este completo, que es lo unico que hace que la persona sepa
//     lo que esta asumiendo;
//   · que CANCELAR no envie nada --el contrapeso: sin el, la prueba pasaria
//     igual si el boton arrancara el plazo de una vez--;
//   · que confirmar envie EXACTAMENTE UNA peticion, a la ruta del
//     restablecimiento de ESA contingencia.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const DIST = process.env.DIST || '/tmp/glv-dist';
const T = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png' };
const server = http.createServer((q, s) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  s.writeHead(200, { 'Content-Type': T[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const O = `http://127.0.0.1:${server.address().port}`;

const CONT = { id: 77, kind: 'PROVEEDOR', started_at: '2026-12-13T10:00:00Z',
               evidence: 'Caida del proveedor tecnologico, ticket 4412' };

const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const posts = [];
// Si el cuadro NATIVO volviera, aceptarlo aqui haria pasar la prueba sin que
// nada lo note. Se registra y se RECHAZA: un dialogo nativo es una falla.
const nativos = [];
ctx.on('dialog', d => { nativos.push(d.type()); d.dismiss().catch(() => {}); });
await ctx.route('**/*', async (r) => {
  const u = new URL(r.request().url()); if (u.origin !== O) return r.abort();
  const p = u.pathname, m = r.request().method();
  if (m === 'POST') { posts.push(p); return r.fulfill({ status:200, contentType:'application/json', body:'{"ok":true}' }); }
  if (p === '/auth/me') return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify({ id:1, username:'p', role:'SUPER_ADMIN', name:'P', email:'p@example.invalid', profile_completed:1 }) });
  if (p === '/access/my-modules') return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify({ modules:[{code:'dashboard',name:'D',icon:'ti-dashboard'},{code:'einvoicing',name:'Facturación electrónica',icon:'ti-receipt'}] }) });
  if (p === '/einvoicing/contingencies' && u.searchParams.get('open') === '1')
    return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify({ contingencies: [CONT], clases: ['PROVEEDOR','DIAN','PROPIA'] }) });
  if (p === '/einvoicing/contingencies/pending')
    return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify({ pendientes: [] }) });
  if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users|einvoicing)\b/.test(p))
    return r.fulfill({ status:200, contentType:'application/json', body:'[]' });
  return r.continue();
});
const page = await ctx.newPage();
await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-view="einvoicing"]', { timeout: 20000 });
await page.evaluate(() => document.querySelector('[data-view="einvoicing"]').scrollIntoView({block:'center'}));
await page.click('[data-view="einvoicing"]');
await page.waitForTimeout(1200);

let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };

check(await page.locator('[data-pedir-restablecer]').count() === 1,
      'el boton de restablecer la contingencia existe y es alcanzable');

// ── Abrir la confirmacion ────────────────────────────────────────────────────
await page.click('[data-pedir-restablecer]');
await page.waitForTimeout(500);

check(nativos.length === 0,
      `no se abrio ningun cuadro nativo (vistos: ${JSON.stringify(nativos)})`);
check(await page.locator('[data-confirmacion-en-linea]').count() === 1,
      'la confirmacion se dibuja en la pagina');
check(posts.length === 0,
      `abrir la confirmacion todavia NO arranca el plazo (peticiones: ${JSON.stringify(posts)})`);

// Fuera de la tabla: dentro quedaria en un contenedor con desplazamiento propio.
const fuera = await page.evaluate(() => {
  const c = document.querySelector('[data-confirmacion-en-linea]');
  return c ? !c.closest('table') : null;
});
check(fuera === true,
      'y FUERA de la tabla, que en telefono se desplaza dentro de su propio contenedor');

// El texto, completo. Es lo unico que hace que la persona sepa que asume.
const texto = await page.evaluate(() =>
  document.querySelector('[data-confirmacion-en-linea]')?.innerText || '');
check(/¿El servicio ya responde\?/.test(texto), 'la pregunta se conserva palabra por palabra');
check(/48 horas calendario/.test(texto), 'y dice cuanto dura el plazo que arranca');
check(/no se puede cambiar después/.test(texto),
      `y que no se puede cambiar despues (texto: ${JSON.stringify(texto.slice(0, 200))})`);

// ── El contrapeso: cancelar no arranca nada ──────────────────────────────────
await page.evaluate(() => [...document.querySelectorAll('[data-confirmacion-en-linea] button')]
  .find(b => /cancelar/i.test(b.textContent || ''))?.click());
await page.waitForTimeout(400);
check(posts.length === 0,
      `cancelar no envia nada (peticiones: ${JSON.stringify(posts)})`);
check(await page.locator('[data-confirmacion-en-linea]').count() === 0,
      'y la confirmacion se cierra');

// ── Confirmar: exactamente una peticion, a la ruta de ESA contingencia ───────
await page.click('[data-pedir-restablecer]');
await page.waitForTimeout(400);
await page.evaluate(() => [...document.querySelectorAll('[data-confirmacion-en-linea] button')]
  .find(b => (b.textContent || '').trim() === 'Servicio restablecido')?.click());
await page.waitForTimeout(800);
check(posts.length === 1,
      `confirmar envia exactamente una vez (peticiones: ${JSON.stringify(posts)})`);
check(posts[0] === `/einvoicing/contingencies/${CONT.id}/restore`,
      `y a la ruta del restablecimiento de esa contingencia (${posts[0]})`);

await b.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
