// ─── GOS-408 · EL PANEL SE QUEDABA BLANCO DENTRO DE UNA CASCARA OSCURA ──────
//
// El Media Center leia sus colores de once literales escritos a mano --valores
// del tema CLARO-- asi que en modo oscuro el panel entero seguia blanco: 1146 x
// 840 pixeles de superficie clara metidos en una aplicacion oscura. Confirmado
// con captura antes de tocar nada.
//
// LA DIVISION DEL AZUL MARINO ES LO QUE HACE CORRECTO EL CAMBIO. `navy` hacia
// dos trabajos: TEXTO --etiquetas, nombres de archivo, cifras: 15 usos-- y FONDO
// de boton con blanco encima --5 usos--. Convertir las superficies a oscuro sin
// separar las dos mitades habria dejado quince etiquetas azul marino sobre
// superficie oscura: el mismo 1,3:1 que GOS-406 cerro, multiplicado por quince.
//
// LO QUE NO SE TOCO, a proposito: los diez tintes de ESTADO --ambar de aviso,
// verde de exito, rojo de error--. Significan lo mismo en los dos temas y llevan
// texto oscuro encima, asi que se leen; cambiarlos cambiaria lo que el usuario
// entiende. Queda la inconsistencia visual, no un problema de legibilidad, y se
// dice en vez de taparse.
//
// Lo que esta prueba defiende:
//   · en OSCURO no queda ninguna superficie clara grande en el panel;
//   · y el titulo se lee --4,5:1 como minimo--, porque una superficie que
//     oscurece sin que el texto la siga es el defecto al reves, y yo lo cometi
//     a mitad de este mismo cambio;
//   · en CLARO el panel SIGUE siendo claro. Es el contrapeso: sin el, pintar
//     todo oscuro siempre dejaria la prueba verde.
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
const RUTAS_DE_API = /^\/(auth|access|media|images|clients|commercial|documents|users|notifications|admin|audit|tasks)\b/;

const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });
let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };

// Area minima para contar como «superficie», no como una pastilla de aviso.
// Medida: el contenedor del defecto eran 1146 x 840 = 962.640 px². Los tintes de
// estado que se conservan a proposito son de 877 x 69 = 60.513 px² hacia abajo.
// 150.000 deja los primeros dentro y los segundos fuera con margen amplio.
const AREA_MINIMA = 150000;

for (const tema of ['dark', 'light']) {
  const ctx = await b.newContext({ colorScheme: tema, viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ id:1, username:'prueba', role:'SUPER_ADMIN', name:'Prueba Ficticia', email:'p@example.invalid', profile_completed:true }) });
    if (p === '/access/my-modules') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ modules:[{code:'media-center',name:'Media Center',icon:'ti-photo'}] }) });
    if (RUTAS_DE_API.test(p)) return route.fulfill({ status:200, contentType:'application/json', body:'[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view="media-center"]', { timeout: 20000 });
  await page.click('[data-view="media-center"]');
  await page.waitForTimeout(900);

  const r = await page.evaluate((AREA) => {
    const num = (s) => (String(s).match(/[\d.]+/g) || []).map(Number);
    const lum = (rgb) => { const c = rgb.map(v => v/255).map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4));
      return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]; };
    const ratio = (a, bb) => { const [x, y] = [lum(a), lum(bb)].sort((p,q)=>q-p); return (x+0.05)/(y+0.05); };
    // Las superficies GRANDES del panel, con su luminancia. Se juzga por
    // luminancia y no por una lista de colores claros escrita a mano: esa lista
    // es la que me dejo pasar `#fef9ee` y otros seis en este mismo cambio.
    // SOLO DENTRO DEL PANEL. Mi primera version recorria `document` entero, y
    // en claro las superficies de la CASCARA ya la satisfacian: el sabotaje que
    // pinta el panel oscuro siempre NO la ponia roja. Una comprobacion que se
    // cumple con elementos que no son los que vino a mirar no defiende nada.
    const raiz = (() => {
      let mejor = null;
      for (const el of document.querySelectorAll('div')) {
        const t = el.textContent || '';
        // Sin distinguir mayusculas: «CATEGORÍAS» se VE en mayusculas por
        // `text-transform`, pero en el DOM esta en minusculas. Buscar lo que se
        // ve dentro de lo que el DOM guarda no encuentra nada.
        if (!t.includes('Media Intelligence Center') || !/categor/i.test(t)) continue;
        mejor = el;   // el ultimo en orden de documento es el mas interno
      }
      return mejor;
    })();
    if (!raiz) return { grandes: [], titulo: null, sinRaiz: true };
    const grandes = [];
    for (const el of [raiz, ...raiz.querySelectorAll('div')]) {
      const v = num(getComputedStyle(el).backgroundColor);
      if (v.length < 3 || (v.length > 3 && v[3] === 0)) continue;
      const bb = el.getBoundingClientRect();
      if (bb.width * bb.height < AREA) continue;
      grandes.push({ L: Number(lum(v.slice(0,3)).toFixed(3)),
                     bg: `rgb(${v.slice(0,3).join(',')})`,
                     area: Math.round(bb.width * bb.height) });
    }
    // El titulo del panel, que es el texto mas grande y el que delata una
    // conversion a medias.
    let titulo = null;
    for (const el of document.querySelectorAll('h1, h2, div, span')) {
      // Por CONTENIDO y no por igualdad: el titulo lleva un emoji delante, asi
      // que `=== '...'` no casaba y las dos comprobaciones salian rojas por un
      // defecto de la prueba, no de la pantalla.
      const t = (el.textContent || '').trim();
      if (!t.includes('Media Intelligence Center')) continue;
      // El MAS INTERNO que lo contiene: el ancestro tambien lo «contiene» y
      // medirlo daria el color de otro elemento.
      if ([...el.querySelectorAll('*')].some(h => (h.textContent || '').includes('Media Intelligence Center'))) continue;
      const cs = getComputedStyle(el);
      let fondo = null;
      for (let n = el; n; n = n.parentElement) {
        const v = num(getComputedStyle(n).backgroundColor);
        if (v.length >= 3 && (v.length < 4 || v[3] === 1)) { fondo = v.slice(0,3); break; }
        if (n === document.documentElement) break;
      }
      if (fondo) titulo = { r: Number(ratio(num(cs.color).slice(0,3), fondo).toFixed(2)),
                            fg: cs.color, bg: `rgb(${fondo.join(',')})` };
      break;
    }
    return { grandes, titulo };
  }, AREA_MINIMA);

  check(!r.sinRaiz, `${tema}: se encontro el panel del Media Center para medirlo`);
  check(r.grandes.length > 0,
    `${tema}: se midieron ${r.grandes.length} superficies grandes — si fueran ` +
    `cero, las comprobaciones de abajo darian verde sin mirar nada`);

  const claras = r.grandes.filter(g => g.L > 0.5);
  if (tema === 'dark') {
    check(claras.length === 0,
      `oscuro: ninguna superficie grande se queda clara ` +
      `(${JSON.stringify(claras.slice(0, 3))})`);
  } else {
    check(claras.length > 0,
      `claro: el panel SIGUE siendo claro — el contrapeso, para que pintar ` +
      `todo oscuro no pase por arreglo (claras: ${claras.length})`);
  }

  check(r.titulo !== null, `${tema}: se encontro el titulo del panel para medirlo`);
  if (r.titulo) check(r.titulo.r >= 4.5,
    `${tema}: el titulo se lee (${r.titulo.r}:1, ${r.titulo.fg} sobre ${r.titulo.bg})`);

  await ctx.close();
}

await b.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
