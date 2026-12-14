// ─── GOS-406 · LA PESTAÑA SELECCIONADA ERA LA MENOS LEGIBLE EN MODO OSCURO ───
//
// Cinco barras de pestañas pintaban la pestaña ACTIVA con el azul marino de la
// marca escrito a mano, `#1B2A4A`, mientras las inactivas usaban un token que sí
// voltea. En modo oscuro eso da 1,3:1 contra el fondo de la pagina --invisible-- y
// el resultado es al reves de lo que la barra quiere decir: la pestania en la que
// usted ESTA parado es la unica que no se lee.
//
// Confirmado con captura antes de tocar nada, no solo con el numero: en Finanzas,
// «Resumen General» se veia claramente mas apagado que «Operaciones», «Por Pais» y
// las demas.
//
// La causa es de una linea: `#1B2A4A` es LITERALMENTE el valor claro de
// `--accent`, que en oscuro ya vale `#5b8def`. Escribirlo a mano congela el valor
// de un tema. Con el token: 5,80:1 en oscuro, y en claro no cambia un pixel,
// porque es el mismo color.
//
// Los 23 usos del mismo azul en `GlvPDF.jsx` NO se tocaron, a proposito: ese es el
// documento IMPRESO, azul marino sobre papel blanco, y ahi esta bien. Un reemplazo
// a ciegas de las 119 apariciones habria despintado los PDF.
//
// Lo que esta prueba defiende: que la pestania activa se LEA en oscuro. No fija el
// color --el dueno puede cambiar la marca-- sino que el contraste alcance 4,5:1,
// que es lo unico que importa aqui.
//
// POR QUE NO HAY UN TRINQUETE DE CONTRASTE GENERAL: lo intente. El barrido de las
// 29 vistas me dio tres candidatos peores que este y DOS ERAN FALSOS POSITIVOS:
// un banner con degradado --`backgroundColor` vale transparente, asi que el
// medidor sube hasta el fondo de la pagina y mide blanco sobre gris claro, cuando
// el ojo ve blanco sobre azul oscuro-- y un cartel de error que la captura muestra
// perfectamente legible. Un detector que acierta uno de cada tres, puesto como
// guarda, se desactiva en una semana. Se defiende lo medido y confirmado.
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
const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|port-ops|credentials|data-scope|accounting|calendario|einvoicing|health|api|cash-documents|withholdings|payroll|purchase-support|doc-support|management|meat-export|cargo-intelligence|client-reports|customs|firmas|operations-spine|operations-logistics|visual-evidence|quotes|cotizacion|registration|extracto-contable|images)\b/;

const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });
let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };

// Las cinco barras que se corrigieron, cada una en su vista. Se miden TODAS: la
// regla estaba escrita cinco veces y arreglarla en una sola es el defecto que
// este proyecto ya pago varias veces.
// Las barras ALCANZABLES con la API vacia. Las otras tres --la ficha del
// cliente, el detalle de un lead y la de accesos-- viven dentro de paneles que
// solo se abren cuando hay un registro seleccionado, asi que con `[]` en todas
// las rutas no se pintan. Esto se dice en vez de taparlo: la medicion de
// navegador cubre DOS de las cinco, y las cinco quedan cubiertas por la guarda
// estatica de mas abajo, que es mas debil y por eso no reemplaza a esta.
const BARRAS = [
  { vista: 'finance' },
  { vista: 'operations-logistics' },
];

// Los cinco archivos que se corrigieron. `GlvPDF.jsx` NO esta y no debe estar:
// sus 23 usos del mismo azul son el documento IMPRESO --azul marino sobre papel
// blanco-- y ahi es correcto.
//
// El numero es la DEUDA MEDIDA que queda en cada archivo tras quitar el literal
// de la pestania activa: son usos del azul como FONDO de boton o barra --otro
// caso, mas leve, porque ahi el texto va en blanco encima-- que no se tocaron en
// este ciclo. El trinquete solo deja que bajen. Exigir cero afirmaria un trabajo
// que no hice.
const PANTALLAS = {
  'FinanceView.jsx':          2,
  'AccessControlPanel.jsx':   2,
  'ClientDetailPage.jsx':     1,
  'GosLeadsPanel.jsx':        1,
  'OperationsLogistics.jsx':  7,
};

for (const tema of ['dark', 'light']) {
  const ctx = await b.newContext({ colorScheme: tema, viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    if (u.pathname === '/auth/me') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ id:1, username:'prueba', role:'SUPER_ADMIN', name:'Prueba Ficticia', email:'p@example.invalid', profile_completed:true }) });
    if (RUTAS_DE_API.test(u.pathname)) return route.fulfill({ status:200, contentType:'application/json', body:'[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });

  for (const { vista } of BARRAS) {
    if (await page.locator(`[data-view="${vista}"]`).count() === 0) {
      check(false, `${tema}: la vista «${vista}» no esta en el menu — el barrido no midio lo que dice medir`);
      continue;
    }
    await page.evaluate(s => document.querySelector(s)?.scrollIntoView({ block:'center' }), `[data-view="${vista}"]`);
    await page.click(`[data-view="${vista}"]`, { timeout: 10000 });
    await page.waitForTimeout(400);

    const r = await page.evaluate(() => {
      const num = (s) => (String(s).match(/[\d.]+/g) || []).map(Number);
      const lum = (rgb) => { const c = rgb.map(v => v/255).map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4));
        return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]; };
      const ratio = (a, bb) => { const [x, y] = [lum(a), lum(bb)].sort((p,q)=>q-p); return (x+0.05)/(y+0.05); };
      const fondo = (el) => {
        for (let n = el; n; n = n.parentElement) {
          const v = num(getComputedStyle(n).backgroundColor);
          if (v.length >= 3 && (v.length < 4 || v[3] === 1)) return v.slice(0, 3);
          if (n === document.documentElement) break;
        }
        return num(getComputedStyle(document.body).backgroundColor).slice(0, 3);
      };
      // La pestania ACTIVA es la que lleva el subrayado de 2px con color propio.
      // Se la busca por eso y no por su texto: el texto cambia con el idioma.
      let peor = null;
      for (const el of document.querySelectorAll('button')) {
        const cs = getComputedStyle(el);
        if (!/^2px/.test(cs.borderBottomWidth === '2px' ? '2px' : '')) continue;
        const bc = num(cs.borderBottomColor);
        if (bc.length > 3 && bc[3] === 0) continue;           // transparente: inactiva
        const txt = (el.textContent || '').trim();
        if (!/[\p{L}\p{N}]/u.test(txt)) continue;
        const rr = ratio(num(cs.color).slice(0, 3), fondo(el));
        if (!peor || rr < peor.r) peor = { r: Number(rr.toFixed(2)), txt: txt.slice(0, 30), fg: cs.color };
      }
      return peor;
    });

    if (!r) { check(false, `${tema}/${vista}: no se encontro ninguna pestania activa — el medidor no midio nada`); continue; }
    check(r.r >= 4.5,
      `${tema}/${vista}: la pestania activa «${r.txt}» se lee (${r.r}:1, ${r.fg})`);
  }
  await ctx.close();
}
await b.close(); server.close();

// ── La guarda estatica, para las cinco ───────────────────────────────────────
// Es mas debil que medir el contraste en el navegador --dice que el literal no
// esta, no que se lea-- pero cubre las tres barras que el arnes no alcanza, y
// un literal que vuelve es exactamente como volveria el defecto.
const { readFile } = await import('node:fs/promises');
const DIRC = new URL('../glv-connect/frontend/src/components/', import.meta.url);
for (const [f, deuda] of Object.entries(PANTALLAS)) {
  const t = await readFile(new URL(f, DIRC), 'utf8');
  const sinComentarios = t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const literales = (sinComentarios.match(/#1B2A4A/gi) || []).length;
  check(literales <= deuda,
    `${f}: ${literales} literal(es) #1B2A4A, la deuda medida es ${deuda}. Ese ` +
    `valor es el del tema CLARO: escrito a mano se congela, y en oscuro la ` +
    `pestania activa quedaba en 1,3:1. Use var(--accent).`);
  // El contrapeso que hace que la deuda solo pueda encoger: sin el, un archivo
  // ya limpio se quedaria en la lista para siempre y la lista dejaria de
  // describir la realidad, que es como se desfasan estas guardas.
  check(literales >= deuda,
    `${f}: bajo a ${literales} literal(es) y la deuda dice ${deuda}. Bajela a ` +
    `${literales} para que no vuelva a crecer por la puerta de atras.`);
}
// Si la lista se vaciara o el directorio cambiara de sitio, los `check` de
// arriba darian verde sin haber leido un solo archivo.
check(Object.keys(PANTALLAS).length === 5,
  `se revisaron ${Object.keys(PANTALLAS).length} pantallas, se esperaban 5`);

console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
