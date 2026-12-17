// ─── GOS-408 / GOS-409 · PANELES QUE SE QUEDABAN BLANCOS EN MODO OSCURO ─────
//
// GENERAL A PROPOSITO, UNA ENTRADA POR PANEL. Nacio midiendo solo el Media
// Center y al segundo panel --Price Center-- iba a convertirse en una copia con
// otro titulo. Una regla escrita dos veces se arregla una sola: es el defecto
// que este proyecto ya pago varias veces, entre archivos y dentro del mismo. El
// tercer panel es una linea en PANELES, no un archivo nuevo.
//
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

// Un panel por entrada. `ancla` es un texto que solo aparece en ese panel y que
// sirve para encontrar su raiz; `titulo` es el texto grande que delata una
// conversion a medias.
const PANELES = [
  { vista: 'media-center', ancla: /categor/i, titulo: 'Media Intelligence Center',
    modulo: { code:'media-center', name:'Media Center', icon:'ti-photo' },
    // GOS-410 · DEUDA SALDADA. Era 2,86:1 en oscuro --ambar sobre su propio
    // tinte-- y 2,18:1 en claro --el dorado de marca sobre superficie clara--.
    // Las dos eran el mismo defecto: un color haciendo dos trabajos con un solo
    // nombre. Separados en `--gold` y en los `-on-tint`, ahora 5,69:1 y 5,06:1.
    // Sin deuda: el piso vuelve a ser 4,5:1 y no puede volver a bajar.
  },
  { vista: 'price-center', ancla: /categor/i, titulo: 'Global Price Center',
    modulo: { code:'price-center', name:'Price Center', icon:'ti-tag' },
    // GOS-410 · DEUDA SALDADA. Era 4,44:1, el token `--muted` sobre el fondo
    // de pagina: fallaba AA por una centesima en TODA la aplicacion. Con
    // #5d6b7f da 5,06:1. Medido en las 29 vistas: los elementos bajo 4,5:1 en
    // claro pasaron de 81 a 8.
  },

  // ─── GOS-461 · TRES PANELES MÁS, medidos y arreglados ────────────────────
  //
  // Medido con una expresión que busca `background` con un literal CLARO, sobre
  // los 35 archivos de componentes que llevan color a mano: ocho componentes y
  // DIECIOCHO sitios se quedaban claros en oscuro. No «25 de 80», que es la
  // cifra que yo venía repitiendo de una medición vieja que nunca verifiqué.
  //
  // Los tres de acá son los que tienen camino desde el menú, así que son los
  // que se pueden medir con el navegador. Los otros cinco —portal de cliente,
  // dos modales y dos paneles internos— quedan arreglados igual, pero sin
  // entrada acá porque no se llega a ellos por el menú; decirlo es mejor que
  // fingir que están cubiertos.
  { vista: 'gos-leads', ancla: /lead|kyc/i, titulo: 'GOS Leads',
    modulo: { code:'gos-leads', name:'GOS Leads', icon:'ti-users-group' },
    // Eran OCHO sitios: siete chips de código —fondo claro con texto gris, que
    // en oscuro quedan como una pastilla clara dentro de una tarjeta oscura— y
    // la barra de filtros. Los chips pasaron a `--chip-bg`/`--chip-fg`, que
    // existen en el tema justo para esto y que yo no estaba usando.
  },
  { vista: 'tasks', ancla: /tarea|task/i, titulo: 'Tareas',
    modulo: { code:'tasks', name:'Tareas', icon:'ti-checklist' },
    // Un sitio: el chip con el número de operación de cada tarea.
  },
  { vista: 'admin-access', ancla: /cargo|acces/i, titulo: 'Cargos y Accesos',
    modulo: { code:'admin-access', name:'Cargos y Accesos', icon:'ti-lock-cog' },
    // Un sitio: el recuadro de cada cargo, con su borde claro.
  },
];

for (const panel of PANELES) {
for (const tema of ['dark', 'light']) {
  const ctx = await b.newContext({ colorScheme: tema, viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    if (p === '/auth/me') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ id:1, username:'prueba', role:'SUPER_ADMIN', name:'Prueba Ficticia', email:'p@example.invalid', profile_completed:true }) });
    if (p === '/access/my-modules') return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ modules:[panel.modulo] }) });
    if (RUTAS_DE_API.test(p)) return route.fulfill({ status:200, contentType:'application/json', body:'[]' });
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`[data-view="${panel.vista}"]`, { timeout: 20000 });
  await page.click(`[data-view="${panel.vista}"]`);
  await page.waitForTimeout(900);

  const r = await page.evaluate(([AREA, ANCLA, TITULO]) => {
    const ancla = new RegExp(ANCLA, 'i');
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
    const lum = (rgb) => { const c = rgb.map(v => v/255).map(v => v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4));
      return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2]; };
    const ratio = (a, bb) => { const [x, y] = [lum(a), lum(bb)].sort((p,q)=>q-p); return (x+0.05)/(y+0.05); };

    // ── La raiz del panel ────────────────────────────────────────────────────
    // SOLO DENTRO DEL PANEL. La primera version recorria `document` entero, y en
    // claro las superficies de la CASCARA ya satisfacian la comprobacion: el
    // sabotaje que pinta el panel oscuro siempre NO la ponia roja. Una
    // comprobacion que se cumple con elementos que no vino a mirar no defiende
    // nada.
    //
    // El ancla no distingue mayusculas: «CATEGORÍAS» se VE en mayusculas por
    // `text-transform` y en el DOM esta en minusculas. Buscar lo que se ve
    // dentro de lo que el DOM guarda no encuentra nada.
    let raiz = null;
    for (const el of document.querySelectorAll('div')) {
      const t = el.textContent || '';
      if (!t.includes(TITULO) || !ancla.test(t)) continue;
      raiz = el;   // el ultimo en orden de documento es el mas interno
    }
    if (!raiz) return { sinRaiz: true, grandes: [], textos: 0, peor: null, sinFondo: 0 };

    // ── Las superficies grandes, juzgadas por LUMINANCIA ─────────────────────
    // No por una lista de colores claros escrita a mano: esa lista es la que me
    // dejo pasar siete literales en el panel anterior.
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

    // ── El texto del panel, y el PEOR contraste que tenga ────────────────────
    // Esto sustituye a «mide el titulo»: el titulo de un panel puede ir sobre un
    // DEGRADADO --el del Price Center lo lleva-- y entonces `backgroundColor`
    // vale transparente, el calculo sube hasta el fondo de la pagina y da un
    // numero que no corresponde a nada. Ese fue el falso positivo de 1,07:1 que
    // ya me costo un diagnostico entero.
    //
    // Lo que se mide es el peor caso REAL: si un elemento, o cualquiera de sus
    // padres, pinta degradado o imagen, NO SE MIDE y se CUENTA aparte. Decir
    // «no pude medir esto» es honesto; inventar un numero no.
    let peor = null, textos = 0, sinFondo = 0;
    for (const el of raiz.querySelectorAll('*')) {
      const propio = [...el.childNodes].some(n => n.nodeType === 3 && /[\p{L}\p{N}]/u.test(n.textContent || ''));
      if (!propio) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.1) continue;
      const bb = el.getBoundingClientRect();
      if (bb.width < 8 || bb.height < 8) continue;
      let fondo = null, degradado = false;
      for (let n = el; n; n = n.parentElement) {
        if (getComputedStyle(n).backgroundImage !== 'none') { degradado = true; break; }
        const v = num(getComputedStyle(n).backgroundColor);
        if (v.length >= 3 && (v.length < 4 || v[3] === 1)) { fondo = v.slice(0,3); break; }
        if (n === document.documentElement) break;
      }
      if (degradado || !fondo) { sinFondo++; continue; }
      textos++;
      const rr = ratio(num(cs.color).slice(0,3), fondo);
      if (!peor || rr < peor.r) peor = { r: Number(rr.toFixed(2)), fg: cs.color,
        bg: `rgb(${fondo.join(',')})`, txt: (el.textContent || '').trim().slice(0, 30) };
    }
    return { grandes, textos, peor, sinFondo };
  }, [AREA_MINIMA, panel.ancla.source, panel.titulo]);

  check(!r.sinRaiz, `${panel.vista}/${tema}: se encontro el panel para medirlo`);

  // Los dos contrapesos: sin ellos, un panel que no se encontro o del que no se
  // pudo medir nada daria verde comparando nada contra nada. Es como fallo mi
  // tercera version de esta prueba.
  check(r.textos > 0,
    `${panel.vista}/${tema}: se midieron ${r.textos} textos con fondo medible ` +
    `(${r.sinFondo} sobre degradado, no medibles)`);

  // En OSCURO ninguna superficie grande del panel puede quedarse clara. En claro
  // no se exige lo contrario: un panel puede no pintar superficie propia, y
  // exigirselo seria medir como es ESE panel, no como debe ser cualquiera.
  if (tema === 'dark') {
    const claras = r.grandes.filter(g => g.L > 0.5);
    check(claras.length === 0,
      `${panel.vista}/oscuro: ninguna superficie grande se queda clara ` +
      `(${JSON.stringify(claras.slice(0, 3))})`);
  }

  // El peor texto del panel, en los DOS temas. Esta es la comprobacion que hace
  // de contrapeso de verdad: si alguien pinta el panel oscuro SIEMPRE, en claro
  // el texto --que sigue el tema-- queda oscuro sobre oscuro y sale rojo aqui.
  // Comprobado con sabotaje: da 1,13:1.
  // El piso es 4,5:1, o la DEUDA MEDIDA del panel si es peor. El trinquete es de
  // dos vias: no puede empeorar, y si mejora hay que subir el numero, para que la
  // lista siga describiendo la realidad en vez de quedarse vieja.
  const piso = Math.min(4.5, panel.deuda?.[tema] ?? 4.5);
  if (r.peor) {
    check(r.peor.r >= piso,
      `${panel.vista}/${tema}: el peor texto del panel llega al piso ${piso}:1 ` +
      `(${r.peor.r}:1, ${r.peor.fg} sobre ${r.peor.bg}, «${r.peor.txt}»)`);
    if (piso < 4.5) check(r.peor.r <= piso + 0.009,
      `${panel.vista}/${tema}: la deuda sigue siendo ${piso}:1 y ahora mide ` +
      `${r.peor.r}:1 — subala, o quitela si ya llega a 4.5`);
  }

  await ctx.close();
}
}

await b.close(); server.close();
console.log(fallas ? `\n${fallas} FALLAS` : '\nTodo OK');
process.exit(fallas ? 1 : 0);
