// ─── GOS-384 · EL PAR FONDO/TEXTO DEL ACENTO VOLTEA JUNTO, O NO VOLTEA NINGUNO ─
//
// El defecto que cierra, medido y no supuesto: veinte botones de accion escribian
// `background: "#1B2A4A", color: "#fff"` A MANO, el azul de marca con texto
// blanco. En claro eso da 14,22:1 --excelente--. Pero el tema oscuro vuelve el
// acento azul CLARO (#5b8def), y el blanco encima queda en 3,23:1, por debajo
// del minimo legible para texto normal. El fondo volteaba y el texto no, porque
// el texto no era un token: era una constante.
//
// Con `--accent-fg` --blanco en claro, azul marino oscuro en oscuro-- el par
// pasa a 14,22:1 y 5,80:1. Las dos cifras medidas con la formula de luminancia
// relativa, no estimadas a ojo.
//
// POR QUE ESTA PRUEBA ES DE NAVEGADOR Y NO ESTATICA: una prueba que lea el texto
// del archivo solo puede comprobar que el token este escrito. Lo que la persona
// ve es el pixel, y entre el archivo y el pixel hay una cascada de CSS, un tema
// que puede no aplicarse y componentes que pisan estilos. Se mide el color
// COMPUTADO en los dos temas, que es lo unico que no se puede discutir.
//
// Su contrapeso va adentro: primero exige que HAYA botones con fondo que medir.
// Sin eso, una pagina que no monta nada pasaria la prueba con cero fallas, que
// es la forma mas comun de un verde que no significa nada.
// Comprueba EN NAVEGADOR REAL que los botones de accion son legibles en los dos
// temas. No mide el texto del archivo: mide el color COMPUTADO del pixel, que es
// lo unico que ve la persona.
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
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), args: ['--no-sandbox'] });
let fallas = 0;
const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fallas++; };

const lum = (rgb) => { const c = rgb.map(v => v/255).map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4));
  return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p,q)=>q-p); return (x+0.05)/(y+0.05); };
// GOS-413 · El MISMO arreglo que el lector de dentro de la pagina. Este vive
// fuera y se me habia escapado: un lector corregido y su gemelo sin corregir es
// la regla escrita dos veces y arreglada una sola, que es el defecto que esta
// sesion lleva todo el dia encontrando. Si llega un `color(srgb ...)`, los dos
// lo leen igual.
const parse = (s) => {
  const t = String(s);
  if (/^color\(\s*srgb/i.test(t)) {
    const n = (t.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    return n.map(v => Math.round(v * 255));
  }
  return (t.match(/\d+/g) || []).slice(0, 3).map(Number);
};

for (const tema of ['light', 'dark']) {
  const ctx = await browser.newContext({ colorScheme: tema, viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ id: 1, username: 'prueba', role: 'SUPER_ADMIN', name: 'Prueba Ficticia', email: 'p@example.invalid', profile_completed: 1 }) });
    if (p === '/access/my-modules') return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ modules: [{ code: 'dashboard', name: 'Dashboard', icon: 'ti-dashboard' },
        { code: 'comercial', name: 'Comercial', icon: 'ti-briefcase' },
        // GOS-411 · `admin-backups` se agrego porque las dos vistas anteriores
        // NO pintan ningun boton del kit compartido: sabotee el kit --devolvi
        // `#fff` escrito a mano al boton primario-- y este barrido siguio
        // verde. O sea que medir solo los TOKENS no defiende su USO, y el
        // defecto de GOS-411 vivia justamente en el uso. Respaldos pinta un
        // `<Btn variant="primary">` sin necesitar datos.
        { code: 'admin-backups', name: 'Respaldos', icon: 'ti-database' }] }) });
    if (/^\/(auth|commercial|clients|tasks|documents|audit|notifications|media|admin|operations|finance|reports|governance|access|profile|api|users)\b/.test(p))
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  // Se abre la vista que pinta botones del kit, para que el barrido los vea.
  await page.evaluate(() => document.querySelector('[data-view="admin-backups"]')?.scrollIntoView({ block: 'center' }));
  await page.click('[data-view="admin-backups"]', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(600);

  // El fondo EFECTIVO, compuesto sobre sus padres. Mi primera version comparaba
  // el valor crudo e IGNORABA EL CANAL ALFA, asi que un fondo translucido
  // --rgba(255,255,255,.15) sobre la barra de marca-- salia como blanco puro y
  // daba 1,00:1 contra su propio texto blanco. Eso no era un defecto de la app:
  // era una medicion mal hecha. Y la salida NO es saltarse los translucidos
  // --ahi tambien puede haber defectos de verdad-- sino componerlos como el
  // navegador: capa por capa, de la raiz hacia el elemento.
  const peor = await page.evaluate(() => {
    // GOS-413 · Lee TAMBIEN `color(srgb r g b / a)`, que es como el navegador
    // computa un `color-mix`. Sus canales van de 0 a 1 y el lector anterior los
    // trataba como 0-255: 0,95 se volvia 1, y el fondo del cartel de fallo
    // compartido salia como `rgb(1,1,1)` --casi negro-- cuando es rosa claro.
    // Cuatro ciclos reportando ese falso positivo antes de mirarlo.
    const num = (s) => {
      const t = String(s);
      const n = (t.match(/[\d.]+/g) || []).map(Number);
      if (/^color\(\s*srgb/i.test(t)) {
        const a = n.length > 3 ? n[3] : 1;
        return [n[0] * 255, n[1] * 255, n[2] * 255, a];
      }
      return n;
    };
    const fondoEfectivo = (el) => {
      const cadena = [];
      for (let n = el; n && n !== document.documentElement; n = n.parentElement) cadena.push(n);
      cadena.push(document.documentElement);
      let acc = null;
      for (const n of cadena.reverse()) {
        const v = num(getComputedStyle(n).backgroundColor);
        if (v.length < 3) continue;
        const a = v.length > 3 ? v[3] : 1;
        if (a === 0) continue;
        const capa = { r: v[0], g: v[1], b: v[2] };
        acc = (acc === null || a === 1) ? capa : {
          r: capa.r * a + acc.r * (1 - a),
          g: capa.g * a + acc.g * (1 - a),
          b: capa.b * a + acc.b * (1 - a),
        };
      }
      return acc;
    };
    const out = [];
    for (const el of document.querySelectorAll('button, a')) {
      const cs = getComputedStyle(el);
      if (!cs.backgroundColor || cs.backgroundColor === 'rgba(0, 0, 0, 0)') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      const txt = (el.textContent || '').trim();
      if (!txt) continue;
      // Solo se mide donde el color del TEXTO pinta algo. Un boton cuyo contenido
      // es un emoji --las banderas del selector de idioma-- se dibuja con los
      // colores del propio glifo, asi que `color` no afecta un pixel y medirlo
      // da una cifra que no corresponde a nada: salia 3,28:1 sobre un boton que
      // se ve perfectamente. Esto NO es ensanchar la prueba para que pase: es
      // dejar de medir una propiedad que no tiene efecto en ese contenido. Se
      // exige al menos una letra o un digito.
      if (!/[\p{L}\p{N}]/u.test(txt)) continue;
      const f = fondoEfectivo(el);
      if (!f) continue;
      out.push({ bg: `rgb(${Math.round(f.r)}, ${Math.round(f.g)}, ${Math.round(f.b)})`,
                 fg: cs.color, txt: txt.slice(0, 24) });
    }
    return out;
  });

  // EL PAR DE TOKENS, medido en el documento vivo. Esto hace falta porque el
  // barrido de arriba solo ve los botones DE LA VISTA QUE SE CARGO, y los veinte
  // que se convirtieron viven en otras pantallas: saboteé `--accent-fg` a blanco
  // en oscuro y el barrido siguio verde, o sea que no defendia la conversion.
  // Medir el par de tokens si la defiende, porque los veinte dependen de el.
  //
  // GOS-411 · Son DOS pares, no uno. El kit compartido pinta dos botones con
  // fondo que voltea: el primario sobre `--accent` y el de PELIGRO sobre
  // `--danger-fg`. Los dos escribian `#fff` a mano, y en oscuro los dos fondos
  // se vuelven CLAROS: 3,23:1 el primario y 2,77:1 el de peligro --el de borrar
  // y cancelar, el mas consecuente de todos--. Se miden los dos o se arregla uno
  // y el otro vuelve.
  const pares = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const v = (k) => cs.getPropertyValue(k).trim();
    return [
      { nombre: 'primario', bg: v('--accent'),      fg: v('--accent-fg') },
      { nombre: 'peligro',  bg: v('--danger-fg'),   fg: v('--on-danger') },
    ];
  });
  const par = pares[0];
  const hex = (h) => { const v = h.replace('#',''); const f = v.length === 3
    ? v.split('').map(c => c + c).join('') : v;
    return [0,2,4].map(i => parseInt(f.slice(i, i+2), 16)); };
  check(/^#[0-9a-f]{3,8}$/i.test(par.bg) && /^#[0-9a-f]{3,8}$/i.test(par.fg),
    `${tema}: el tema define --accent y --accent-fg (${par.bg} / ${par.fg})`);
  for (const q of pares) {
    check(/^#[0-9a-f]{3,8}$/i.test(q.bg) && /^#[0-9a-f]{3,8}$/i.test(q.fg),
      `${tema}: el tema define el par del boton ${q.nombre} (${q.bg} / ${q.fg})`);
    if (!/^#[0-9a-f]{3,8}$/i.test(q.bg) || !/^#[0-9a-f]{3,8}$/i.test(q.fg)) continue;
    const rr = ratio(hex(q.fg), hex(q.bg));
    check(rr >= 4.5,
      `${tema}: el texto del boton ${q.nombre} sobre su fondo llega a 4.5:1 ` +
      `(${rr.toFixed(2)}:1, ${q.fg} sobre ${q.bg})`);
  }
  // El contrapeso: si los dos pares se leyeran del mismo token, uno de los dos
  // estaria mintiendo. Son botones distintos con fondos distintos.
  check(pares[0].bg !== pares[1].bg,
    `${tema}: los dos botones tienen fondos distintos (${pares[0].bg} / ${pares[1].bg})`);

  const malos = peor.map(x => ({ ...x, r: ratio(parse(x.fg), parse(x.bg)) }))
                    .filter(x => x.r < 4.5);
  check(peor.length > 0, `${tema}: hay botones con fondo que medir (${peor.length})`);
  check(malos.length === 0,
    `${tema}: todos los botones con fondo llegan a 4.5:1` +
    (malos.length ? ` — fallan ${malos.length}: ` + malos.slice(0,4).map(m => `"${m.txt}" ${m.r.toFixed(2)}`).join(', ') : ''));
  await ctx.close();
}
await browser.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
