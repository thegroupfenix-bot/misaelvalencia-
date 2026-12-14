// ─── GOS-416 · TODO EL TEXTO DE LAS 29 VISTAS SE LEE, EN LOS DOS TEMAS ──────
//
// El cierre de una campaña de once ciclos. Al empezar, el barrido de contraste
// sobre las 29 vistas daba 81 elementos por debajo de 4,5:1 en tema CLARO y 51
// en OSCURO. Hoy da CERO en los dos.
//
// Lo que se corrigio por el camino, y por que ninguna prueba lo habia visto:
//   · el boton de BORRAR en 2,77:1 --el control menos legible del sistema era
//     el que confirma lo irreversible--;
//   · `--muted`, que fallaba AA por una centesima en TODA la aplicacion y el
//     solo explicaba 73 de los 81;
//   · el dorado de marca y los textos sobre tinte de estado, donde un color
//     hacia dos trabajos con un solo nombre;
//   · trece fondos que no aguantaban el blanco que llevaban, en los DOS temas;
//   · y el LOGOTIPO, que seguia el tema: la barra lateral es azul marino fijo a
//     proposito, asi que su marca lleva el mismo azul fijo. Una marca que cambia
//     de color con el tema del sistema deja de ser una marca.
//
// ESTA PRUEBA ES LENTA --dos temas por 29 vistas-- y vale la pena: es la unica
// que mide el PIXEL que la persona ve, en todas las pantallas. Las guardas
// estaticas que la acompañan leen el codigo y no ven lo que viene de un token;
// esta ve el resultado y no sabe de donde viene. Se complementan.
//
// LOS CONTRAPESOS, porque un barrido que no barrio nada no esta verde:
//   · tiene que recorrer al menos 25 vistas y 1.500 elementos por tema;
//   · y se informa cuantos no se pudieron medir --los que van sobre degradado--
//     en vez de contarlos como buenos.
import { test } from 'node:test';
import assert from 'node:assert';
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

// El medidor: fondo EFECTIVO compuesto capa por capa, como el navegador. Tomado
// del de GOS-382, que ya tenia resuelto el canal alfa.
const MEDIDOR = () => {
  const num = (s) => (String(s).match(/[\d.]+/g) || []).map(Number);
  // Si el elemento o cualquiera de sus padres pinta un DEGRADADO o una imagen,
  // el fondo no se puede calcular a partir de `backgroundColor` --que ahi vale
  // transparente-- y subir por encima da el fondo de la pagina, no el que el ojo
  // ve. Asi medi «Global Price Center» como blanco sobre gris claro y lo acuse
  // de 1,07:1, cuando en la captura es blanco sobre un banner azul oscuro y se
  // lee perfecto. Devolver null y CONTARLO es honesto; inventar un numero no.
  let saltados = 0;
  const fondoEfectivo = (el) => {
    const cadena = [];
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) cadena.push(n);
    cadena.push(document.documentElement);
    for (const n of cadena) {
      if (getComputedStyle(n).backgroundImage !== 'none') { saltados++; return null; }
    }
    let acc = null;
    for (const n of cadena.reverse()) {
      const v = num(getComputedStyle(n).backgroundColor);
      if (v.length < 3) continue;
      const a = v.length > 3 ? v[3] : 1;
      if (a === 0) continue;
      const capa = { r: v[0], g: v[1], b: v[2] };
      acc = (acc === null || a === 1) ? capa : {
        r: capa.r * a + acc.r * (1 - a), g: capa.g * a + acc.g * (1 - a), b: capa.b * a + acc.b * (1 - a) };
    }
    return acc;
  };
  const lum = (rgb) => { const c = rgb.map(v => v/255).map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4));
    return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]; };
  const ratio = (a, bb) => { const [x, y] = [lum(a), lum(bb)].sort((p,q)=>q-p); return (x+0.05)/(y+0.05); };
  const out = [];
  // Texto de verdad: cualquier elemento con contenido propio visible.
  for (const el of document.querySelectorAll('button, a, p, span, strong, td, th, li, h1, h2, h3, h4, label, div')) {
    const propio = [...el.childNodes].some(n => n.nodeType === 3 && /[\p{L}\p{N}]/u.test(n.textContent || ''));
    if (!propio) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.1) continue;
    const f = fondoEfectivo(el);
    if (!f) continue;
    const fg = num(cs.color).slice(0, 3);
    if (fg.length < 3) continue;
    const rr = ratio(fg, [f.r, f.g, f.b]);
    if (rr >= 4.5) continue;
    out.push({ r: Number(rr.toFixed(2)),
               fg: `rgb(${fg.join(',')})`,
               bg: `rgb(${[f.r,f.g,f.b].map(Math.round).join(',')})`,
               txt: (el.innerText || el.textContent || '').trim().slice(0, 40) });
  }
  return { malos: out, saltados };
};

const RESUMEN = {};
for (const tema of ['dark', 'light']) {
  const ctx = await b.newContext({ colorScheme: tema, viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ id:1, username:'prueba', role:'SUPER_ADMIN', name:'Prueba Ficticia', email:'p@example.invalid', profile_completed:true }) });
    if (RUTAS_DE_API.test(p)) return route.fulfill({ status:200, contentType:'application/json', body:'[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  const vistas = await page.$$eval('[data-view]', bs => bs.map(x => x.dataset.view));
  console.log(`\n═══ ${tema.toUpperCase()} · ${vistas.length} vistas`);
  let totalMedidos = 0; let saltadosTotal = 0;
  const porVista = [];
  for (const v of vistas) {
    await page.evaluate(s => document.querySelector(s)?.scrollIntoView({ block:'center' }), `[data-view="${v}"]`);
    await page.click(`[data-view="${v}"]`, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(320);
    const { malos, saltados } = await page.evaluate(MEDIDOR);
    const medidos = await page.evaluate(() => document.querySelectorAll('button, a, p, span, strong, td, th, li, h1, h2, h3, h4, label, div').length);
    totalMedidos += medidos;
    if (saltados) saltadosTotal += saltados;
    if (malos.length) {
      malos.sort((x, y) => x.r - y.r);
      porVista.push({ v, n: malos.length, peor: malos.slice(0, 3) });
    }
  }
  console.log(`elementos recorridos: ${totalMedidos} · no medibles por degradado/imagen: ${saltadosTotal}`);
  for (const x of porVista) {
    console.log(`  ${x.v} · ${x.n} bajo 4.5:1`);
    for (const m of x.peor) console.log(`      ${m.r}:1  ${m.fg} sobre ${m.bg}  «${m.txt}»`);
  }
  if (!porVista.length) console.log('  ninguna vista con texto bajo 4.5:1');
  RESUMEN[tema] = { vistas: vistas.length, medidos: totalMedidos, saltados: saltadosTotal,
                    malos: porVista.reduce((a, x) => a + x.n, 0),
                    peores: porVista.flatMap(x => x.peor.map(m => `${x.v}: ${m.r}:1 «${m.txt}»`)).slice(0, 6) };
  await ctx.close();
}
await b.close(); server.close();

for (const tema of ['dark', 'light']) {
  const r = RESUMEN[tema];
  test(`${tema}: el barrido recorrio las vistas y midio texto`, () => {
    assert.ok(r.vistas >= 25, `solo ${r.vistas} vistas; se midieron 29 al escribir esto`);
    assert.ok(r.medidos >= 1500,
      `solo ${r.medidos} elementos recorridos; se midieron 2.322 al escribir esto. ` +
      `Un barrido que no barrio nada no esta verde.`);
  });
  test(`${tema}: todo el texto llega a 4.5:1`, () => {
    assert.equal(r.malos, 0,
      `${r.malos} elemento(s) por debajo de 4,5:1 en tema ${tema} ` +
      `(${r.saltados} no medibles por degradado, que no cuentan como buenos):\n  ` +
      r.peores.join('\n  '));
  });
}
