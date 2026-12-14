// ─── GOS-407 · UNA ALARMA QUE NADIE MIDIO, CON «NaN» ADENTRO ────────────────
//
// Lo que cierra: con R2 sin configurar, el Media Center levantaba una alarma de
// DESINCRONIZACION que ningun dato respalda, decia «Archivos en R2 sin indexar:
// NaN» y ofrecia un boton «Sincronizar ahora» que lleva a un 503 «R2 not
// configured». Todo eso JUSTO ENCIMA del cartel que dice que R2 no esta
// configurado: la pantalla se contradecia a si misma en dos centimetros.
//
// La causa, de una linea: `GET /media/reconcile/status` responde
// `{ configured: false }` --SIN `in_sync`-- cuando R2 no esta configurado, y la
// condicion era `!syncStatus.in_sync`. Sobre un campo AUSENTE eso da verdadero.
// Y la resta `r2_objects - db_records` sobre dos campos ausentes da NaN.
//
// `undefined` no es `false`. Un campo que no vino no es un veredicto negativo, y
// tratarlo como tal es como se inventan alarmas. `=== false` es la unica lectura
// que distingue «dijo que no» de «no dijo».
//
// Como aparecio: NO lo encontro una prueba. Lo vi en una CAPTURA que tome para
// otra cosa --el panel se queda blanco en modo oscuro-- y el «NaN» estaba ahi, en
// un recuadro amarillo de alarma. Por eso vale mirar las pantallas con los ojos y
// no solo medirlas.
//
// Lo que esta prueba defiende, y el contrapeso de cada parte:
//   · con R2 SIN configurar no hay alarma y no aparece «NaN» en ningun sitio;
//   · con el servidor diciendo `in_sync: false` la alarma SI sale y trae el
//     numero correcto. Sin esto, silenciar la alarma siempre dejaria la prueba
//     verde, que seria cambiar un defecto por otro peor: una desincronizacion
//     real que nadie ve.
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
const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|images)\b/;

const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });
let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };

// Los dos estados del servidor que importan. El primero es el que produjo el
// defecto; el segundo es el contrapeso.
const CASOS = [
  { nombre: 'R2 sin configurar',
    estado: { configured: false },
    esperaAlarma: false },
  { nombre: 'el servidor dice que NO esta sincronizado',
    estado: { r2_objects: 12, db_records: 5, in_sync: false },
    esperaAlarma: true, sinIndexar: '7' },
];

for (const caso of CASOS) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ id:1, username:'prueba', role:'SUPER_ADMIN', name:'Prueba Ficticia', email:'p@example.invalid', profile_completed:true }) });
    if (p === '/access/my-modules') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ modules:[{code:'dashboard',name:'D',icon:'ti-dashboard'},{code:'media-center',name:'Media Center',icon:'ti-photo'}] }) });
    if (p === '/media/reconcile/status') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify(caso.estado) });
    if (RUTAS_DE_API.test(p)) return route.fulfill({ status:200, contentType:'application/json', body:'[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view="media-center"]', { timeout: 20000 });
  await page.evaluate(() => document.querySelector('[data-view="media-center"]').scrollIntoView({ block:'center' }));
  await page.click('[data-view="media-center"]');
  await page.waitForTimeout(900);

  const txt = await page.evaluate(() => document.body.innerText);
  const hayAlarma = /Desincronizaci[óo]n detectada/i.test(txt);

  check(hayAlarma === caso.esperaAlarma,
    `${caso.nombre}: la alarma ${caso.esperaAlarma ? 'SI' : 'NO'} aparece ` +
    `(aparecio: ${hayAlarma})`);

  // «NaN» no puede salir NUNCA en esta pantalla. Se busca en todo el texto y no
  // solo dentro de la alarma: un numero que no es numero es un defecto donde sea
  // que caiga.
  check(!/\bNaN\b/.test(txt),
    `${caso.nombre}: no aparece «NaN» en ningun sitio de la pantalla`);

  if (caso.esperaAlarma) {
    check(txt.includes(`sin indexar: ${caso.sinIndexar}`) ||
          new RegExp(`sin indexar:\\s*${caso.sinIndexar}\\b`).test(txt),
      `${caso.nombre}: y la cuenta es la correcta (${caso.sinIndexar} = 12 - 5)`);
    check(/Sincronizar ahora/.test(txt),
      `${caso.nombre}: y ofrece sincronizar, que es la accion que corresponde`);
  } else {
    check(!/Sincronizar ahora/.test(txt),
      `${caso.nombre}: y no ofrece sincronizar algo que no se puede sincronizar`);
  }
  await ctx.close();
}

await b.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
