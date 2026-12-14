// ─── GOS-386 · EN TELEFONO LA APLICACION ERA INUSABLE, Y NINGUNA PRUEBA LO VEIA ─
//
// Medido en navegador: a 390px de ancho la barra lateral fija de 230px se
// quedaba con el 59% de la pantalla y al contenido le quedaban 160px. NO HAY
// DESBORDE HORIZONTAL --por eso ninguna prueba de capas ni de pantallas en
// blanco lo detectaba-- pero una columna de 160px no sirve para trabajar: los
// titulos de las tarjetas quedan sin ancho y el texto se parte letra por letra.
//
// La aplicacion pasaba todas las pruebas automaticas y era inusable en un
// telefono. Mismo patron que los botones blancos sobre blanco de GOS-384: lo que
// falla es lo que la persona VE, y eso solo aparece midiendo el pixel.
//
// Lo que esta prueba defiende, y por que cada parte:
//   · en telefono el contenido se queda con casi toda la pantalla --se exige 85%,
//     no 100%, para que un margen o un borde no la pongan roja por un pixel--
//   · en escritorio la barra SIGUE al lado y conserva sus 230px. Sin esta mitad,
//     apilar todo en escritorio tambien pasaria, y eso seria otro defecto
//   · en ninguno de los dos anchos hay desborde horizontal
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const DIST = process.env.DIST || '/tmp/glv-dist';
const tipos = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png' };
const server = http.createServer((req, res) => {
  let f = path.join(DIST, decodeURIComponent(req.url.split('?')[0]));
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  res.writeHead(200, { 'Content-Type': tipos[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };
const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });
for (const w of [390, 1440]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 844 } });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id:1, username:'p', role:'SUPER_ADMIN', name:'Prueba', email:'p@example.invalid', profile_completed:1 }) });
    if (p === '/access/my-modules') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ modules:[{code:'dashboard',name:'Dashboard',icon:'ti-dashboard'},{code:'tareas',name:'Tareas',icon:'ti-checklist'}] }) });
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users)\b/.test(p)) return route.fulfill({ status:200, contentType:'application/json', body:'[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  const m = await page.evaluate(() => {
    const aside = document.querySelector('aside');
    const main = aside?.nextElementSibling;
    return { vw: innerWidth, aside: Math.round(aside?.getBoundingClientRect().width || 0),
             main: Math.round(main?.getBoundingClientRect().width || 0),
             scrollX: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  const telefono = w <= 768;
  check(!m.scrollX, `${w}px: sin desborde horizontal`);
  if (telefono) {
    check(m.main >= m.vw * 0.85,
      `${w}px: el contenido se queda con la pantalla (${m.main}px de ${m.vw}px; ` +
      `con la barra al lado le quedaban 160px, inusable)`);
    check(m.aside >= m.vw * 0.85,
      `${w}px: la barra pasa arriba a lo ancho (${m.aside}px de ${m.vw}px)`);
  } else {
    check(m.aside >= 200 && m.aside <= 260,
      `${w}px: en escritorio la barra conserva su ancho (${m.aside}px)`);
    check(m.main >= m.vw * 0.7,
      `${w}px: y el contenido el resto (${m.main}px de ${m.vw}px)`);
  }
  await ctx.close();
}
await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
