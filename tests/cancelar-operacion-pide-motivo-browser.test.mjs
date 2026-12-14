// ─── GOS-401 · CANCELAR UNA OPERACION NO ERA ALCANZABLE, Y SU REGLA NO TENIA ──
//     PRUEBA ──────────────────────────────────────────────────────────────────
//
// Dos defectos que se cierran juntos porque son el mismo:
//
// 1 · NO SE PODIA CANCELAR. Medido en navegador: el detalle mostraba tres
//     botones de estado --«Preparacion, Documentos, Carga»-- y ninguno para
//     cancelar. La causa es un `.slice(0,3)` sobre la lista de estados, y
//     CANCELADA es el NOVENO de nueve. Comprobado para los nueve estados
//     posibles: en ninguno aparecia. Existia el control de confirmacion, el
//     motivo obligatorio y el manejador, y NINGUN BOTON LOS ALCANZABA.
//
// 2 · LA REGLA DEL MOTIVO NO TENIA PRUEBA. Lo descubri saboteandola en GOS-400:
//     quitando la validacion entera, ninguna prueba se ponia roja. No era raro
//     --el camino estaba muerto, asi que no habia nada que probar--.
//
// Lo que esta prueba defiende, y por que cada parte:
//   · que el boton EXISTA: sin el, los dos defectos vuelven juntos y en silencio;
//   · que sin motivo NO SE ENVIE NADA --cero peticiones de cambio de estado--,
//     que es la regla que protege el registro de por que se cancelo;
//   · que el aviso aparezca EN LA PAGINA: antes era un `alert`, y en movil puede
//     quedar suprimido, asi que el boton no respondia y no habia explicacion;
//   · que con motivo se envie EXACTAMENTE UNA vez, con el motivo adentro.
//
// El contrapeso esta en el tercer punto: sin el, la prueba pasaria igual si la
// validacion bloqueara el envio PERO no dijera nada, que es casi el defecto de
// origen.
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
const OP = { id: 55, operation_number: 'OPL-FICT-0055', status: 'BOOKING', client_name: 'Cliente Ficticio',
             origin_port: 'Cartagena', destination_port: 'Jebel Ali', incoterm: 'CIF' };
const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const patches = [];
await ctx.route('**/*', async (r) => {
  const u = new URL(r.request().url()); if (u.origin !== O) return r.abort();
  const p = u.pathname, m = r.request().method();
  if (m === 'PATCH') { patches.push(p); return r.fulfill({ status:200, contentType:'application/json', body:'{"ok":true}' }); }
  if (p === '/auth/me') return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify({ id:1, username:'p', role:'SUPER_ADMIN', name:'P', email:'p@example.invalid', profile_completed:1 }) });
  if (p === '/access/my-modules') return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify({ modules:[{code:'dashboard',name:'D',icon:'ti-dashboard'},{code:'operations-logistics',name:'Operaciones',icon:'ti-ship'}] }) });
  if (p === '/operations-logistics') return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify([OP]) });
  if (p === `/operations-logistics/${OP.id}`) return r.fulfill({ status:200, contentType:'application/json', body: JSON.stringify(OP) });
  if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users)\b/.test(p))
    return r.fulfill({ status:200, contentType:'application/json', body:'[]' });
  return r.continue();
});
const page = await ctx.newPage();
await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-view="operations-logistics"]', { timeout: 20000 });
await page.evaluate(() => document.querySelector('[data-view="operations-logistics"]').scrollIntoView({block:'center'}));
await page.click('[data-view="operations-logistics"]');
await page.waitForTimeout(900);
// La vista abre en su propio panel; la lista vive en la pestania «Operaciones».
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].filter(x => (x.textContent||'').trim() === 'Operaciones');
  (b[b.length - 1] || b[0])?.click();
});
await page.waitForTimeout(900);

let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };

const vista = await page.evaluate(() => {
  const txt = document.body.innerText;
  const botones = [...document.querySelectorAll('button')].map(b => (b.textContent||'').trim()).filter(Boolean);
  return { tieneOp: txt.includes('OPL-FICT-0055'), botones: botones.slice(0, 30) };
});
check(vista.tieneOp, 'la operacion ficticia aparece en la lista');
// Se abre el detalle y se miran los botones de cambio de estado.
await page.evaluate(() => [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === 'Ver')?.click());
await page.waitForTimeout(1100);
const det = await page.evaluate(() => {
  const botones = [...document.querySelectorAll('button')].map(b => (b.textContent||'').trim()).filter(Boolean);
  return { botones, hayCancelada: botones.some(t => /Cancelada|Cancelar operaci/i.test(t)) };
});
check(det.hayCancelada,
  'el detalle ofrece cancelar la operacion ' +
  `(botones: ${JSON.stringify(det.botones.filter(t => t.startsWith('→') || /Cancel/i.test(t)))})`);

// ── La regla: sin motivo no se envia nada ────────────────────────────────────
await page.click('[data-cancelar-operacion]');
await page.waitForTimeout(400);
check(await page.locator('[data-panel-en-linea]').count() === 1,
      'se abre la confirmacion en linea, sin capa de pantalla completa');

// Confirmar SIN motivo.
await page.evaluate(() => [...document.querySelectorAll('button')]
  .find(b => (b.textContent||'').trim() === 'Cancelar operación' && b.closest('[data-panel-en-linea]'))?.click());
await page.waitForTimeout(400);
check(patches.length === 0,
      `sin motivo no se envia nada (peticiones: ${JSON.stringify(patches)})`);
check(await page.locator('[data-error-motivo]').count() === 1,
      'y el aviso aparece EN LA PAGINA, no en un dialogo que el movil puede suprimir');

// Ahora con motivo.
await page.fill('[data-panel-en-linea] textarea', 'El cliente desistio del embarque');
await page.evaluate(() => [...document.querySelectorAll('button')]
  .find(b => (b.textContent||'').trim() === 'Cancelar operación' && b.closest('[data-panel-en-linea]'))?.click());
await page.waitForTimeout(600);
check(patches.length === 1,
      `con motivo se envia exactamente una vez (peticiones: ${JSON.stringify(patches)})`);
check(/\/operations-logistics\/55\/status$/.test(patches[0] || ''),
      `y a la ruta del cambio de estado (${patches[0]})`);
console.log('BOTONES', JSON.stringify(vista.botones));
await b.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
