// GOS-346 · Ninguna pantalla de GOS sale en blanco, comprobado EN NAVEGADOR.
//
// DE DÓNDE SALIÓ
//
// El dueño lo pidió dos veces, con estas palabras: «necesito que verifiquen de
// que no vayan a haber pantallas en blanco, de que todo funcione como debe
// ser». Y ya pasó dos veces de verdad: diez módulos con menú y pantalla vacía,
// y después una pantalla que leía un campo con otro nombre y por eso el botón
// de emitir no aparecía nunca.
//
// Hasta ahora eso se medía LEYENDO EL CÓDIGO: que cada vista declarada tuviera
// su render. Eso prueba que el render existe, no que pinte algo. Al cablear las
// ocho pruebas de navegador a la puerta (GOS-343) quedó a la vista el hueco: las
// ocho cubren las páginas PÚBLICAS y NINGUNA abre la aplicación de GOS, que es
// justo donde el dueño señaló el problema.
//
// QUÉ MIDE, Y POR QUÉ ASÍ
//
// Abre el frontend REAL compilado, con la sesión simulada en `/auth/me` y la API
// devolviendo LISTA VACÍA a todo lo demás. Ese es el caso MÁS DURO a propósito:
// una pantalla en blanco aparece precisamente cuando no hay datos. Una prueba
// que sembrara datos bonitos no mediría lo que el dueño pidió.
//
// Después recorre el menú ítem por ítem —pulsando, como una persona— y de cada
// vista exige tres cosas:
//
//   1 · que el área principal tenga ALTO y TEXTO. Cero de alto es la pantalla en
//       blanco literal.
//   2 · que no haya reventado en la consola. Un error de JavaScript deja el
//       render a medias y lo que queda arriba parece una pantalla normal.
//   3 · que lo que diga no sea solo el cartel de «en construcción», salvo en las
//       vistas que de verdad no tienen panel todavía — y ésas se nombran.
//
// LOS ÍTEMS SE LEEN DEL DOM, NO DE UNA LISTA ESCRITA ACÁ
//
// `App.jsx` tiene `VISTAS_CON_PANEL`, y copiarla acá sería comparar el código
// contra una copia del código: el día que se desfase, la prueba mediría lo
// desactualizada que está la copia. Se leen los `[data-view]` que el menú pinta
// de verdad para el rol de la sesión.
//
// Uso: (cd glv-connect/frontend && VITE_API_URL= npx vite build --outDir /tmp/glv-dist)
//      DIST=/tmp/glv-dist CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//      node --test tests/app-sin-pantallas-en-blanco-browser.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const DIST = process.env.DIST || '/tmp/glv-dist';
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// Las vistas que HOY no tienen panel y muestran el cartel a propósito. El cartel
// es la decisión correcta —«esto todavía no está construido» no es «el sistema
// está roto»— pero cada una va NOMBRADA: una lista por conteo dejaría que
// mañana otra se apague sin que nada avise.
const SIN_PANEL_A_PROPOSITO = new Set([]);

// ─── GOS-348 · EL BARRIDO VA POR ROL, NO SOLO POR SUPERADMINISTRADOR ─────────
//
// El barrido original usaba SUPER_ADMIN, que ve los 29 módulos. Pero quien hace
// el trabajo diario NO es superadministrador, y los paneles que solo abre un rol
// estrecho no los miraba nadie: son justamente donde vivieron las pantallas
// vacías de las dos auditorías anteriores.
//
// Los pisos están MEDIDOS hoy, uno por uno, y van como piso y no como cifra
// exacta: agregar un módulo a un rol no debe romper la prueba, perderlo sí.
//
//   SUPER_ADMIN 29 · CORPORATE_ADMIN 29 · COMPLIANCE 21 · ACCOUNTING 19
//   TREASURY 19 · LOGISTICS 18 · AGENTE 15 · MEDIA_MANAGER 4
//
// Se barren CUATRO y no los ocho: cada uno abre un navegador y recorre su menú
// entero, así que ocho multiplicarían el tiempo de la puerta sin medir mucho más
// —CORPORATE_ADMIN ve lo mismo que SUPER_ADMIN, y TREASURY casi lo de
// ACCOUNTING—. Se eligen los que cubren conjuntos DISTINTOS de módulos.
const ROLES = [
  { rol: 'SUPER_ADMIN', piso: 29 },
  { rol: 'COMPLIANCE', piso: 21 },
  { rol: 'LOGISTICS', piso: 18 },
  { rol: 'AGENTE', piso: 15 },
];

// GOS-347 · `images` se agregó porque FALTABA: la pantalla de imágenes pide
// `/images`, ese camino caía al servidor de archivos, recibía index.html y
// reventaba al interpretarlo como JSON. Era hueco DEL ARNÉS y no de la
// aplicación —comprobado— y una prueba que acusa por su propia omisión es peor
// que no tenerla.
//
// Los prefijos de la API, tomados del arnés de
// `comercial-confirmacion-en-linea-browser`, que ya los tenía medidos.
const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|port-ops|credentials|data-scope|accounting|calendario|einvoicing|health|api|cash-documents|withholdings|payroll|purchase-support|doc-support|management|meat-export|cargo-intelligence|client-reports|customs|firmas|operations-spine|operations-logistics|visual-evidence|quotes|cotizacion|registration|extracto-contable|images)\b/;

async function abrir(rol = 'SUPER_ADMIN') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errores = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;
    // SUPER_ADMIN para que el menú muestre TODOS los módulos: con un rol
    // estrecho la prueba diría verde habiendo recorrido cuatro pantallas.
    if (p === '/auth/me') {
      // `profile_completed` va en true a propósito. Sin él, los roles de agente
      // —AGENTE, LOGISTICS— caen en la pantalla de «completa tu perfil», que es
      // el portón de primer acceso funcionando BIEN, y el barrido recorrería
      // CERO vistas creyendo que no encontró problemas. Lo medí: con el portón
      // puesto el menú trae 0 ítems para esos dos roles.
      //
      // Es el mismo riesgo que el piso de abajo: un barrido que no barrió nada
      // no está verde.
      return json(route, { id: 1, username: 'prueba', role: rol,
                           name: 'Prueba Ficticia', email: 'p@example.invalid',
                           profile_completed: true });
    }
    // La regla va al revés de como la escribí primero, y el motivo vale: mi
    // primera versión continuaba solo lo que TENÍA EXTENSIÓN y devolvía `[]` a
    // todo lo demás. `/` no tiene extensión, así que el navegador recibió `[]`
    // COMO PÁGINA y lo pintó tal cual. La prueba quedó esperando un menú que no
    // podía existir.
    //
    // Ahora se simula solo lo que es API —por prefijo conocido— y lo demás
    // sigue al servidor de archivos. Un filtro por lo que NO es se equivoca con
    // el primer caso que no se le ocurrió a quien lo escribió.
    if (RUTAS_DE_API.test(p)) return json(route, []);
    return route.continue();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Un recurso que no carga no es un render roto, y el ruteo de arriba aborta
    // todo lo externo a propósito.
    if (/Failed to load resource|net::ERR_/.test(t)) return;
    errores.push('console: ' + t.slice(0, 200));
  });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  return { page, ctx, errores };
}

for (const { rol, piso } of ROLES) test(
    `ninguna pantalla del menú sale en blanco con la API vacía · ${rol}`, async () => {
  const { page, ctx, errores } = await abrir(rol);
  try {
    const vistas = await page.$$eval('[data-view]', (bs) => bs.map((b) => b.dataset.view));
    // El piso es POR ROL y está medido. Un barrido que no barrió nada no está
    // verde: sin esto, un rol cuyo menú quedara vacío —por el portón de perfil,
    // por un cambio en la matriz de accesos— reportaría «cero problemas».
    assert.ok(vistas.length >= piso,
      `con el rol ${rol} el menú trajo ${vistas.length} ítems y el piso medido ` +
      `es ${piso}. O el rol perdió módulos, o el arnés dejó de abrir el menú. ` +
      `En cualquiera de los dos casos este barrido no midió lo que dice medir.`);

    const enBlanco = [];
    const rotas = [];
    const soloCartel = [];
    let desmontada = null;
    let anterior = '(ninguna)';
    let errorPrevio = '';

    for (const v of vistas) {
      const yaHabia = errores.length;

      // ─── LA APLICACIÓN SE DESMONTA: eso se REPORTA, no se muere en un clic ──
      //
      // Si el menú desapareció, la aplicación entera se cayó en la vista
      // anterior. Sin esta comprobación la prueba moría con «waiting for
      // locator» en la vista SIGUIENTE, que es un mensaje que señala a la
      // inocente: perdí un buen rato buscando el defecto en `audit` cuando
      // `audit` solo era la que venía después.
      if (await page.locator('[data-view]').count() === 0) {
        // ─── EL MENSAJE NO CULPA A UNA VISTA, PORQUE NO PUEDE PROBARLO ─────
        //
        // Antes decía «se DESMONTÓ tras X» nombrando la última vista completada,
        // y ESO ME COSTÓ UN CICLO ENTERO: construí un diagnóstico de «caída de
        // secuencia» sobre esa atribución, con cinco variables descartadas,
        // cuando el culpable real reventaba SOLO y yo nunca lo había probado
        // aislado. El mensaje señalaba a la vecina y yo le creí.
        //
        // La comprobación corre entre dos vistas, así que lo único que el
        // detector SABE es que la caída ocurrió entre la última completada y la
        // que iba a abrirse. Nombra las dos y dice cómo averiguar cuál: abrirlas
        // SUELTAS. Un mensaje que afirma más de lo que midió manda a buscar al
        // sitio equivocado, y eso cuesta tiempo real.
        const ultimo = errores.length ? errores[errores.length - 1] : errorPrevio;
        desmontada = `la aplicación se DESMONTÓ entre «${anterior}» y «${v}» ` +
                     `(el menú quedó en cero ítems). ` +
                     `${ultimo || 'sin error en la consola'}. ` +
                     `CUÁL de las dos: ábralas SUELTAS, una por una — no deduzca ` +
                     `la culpable de este orden, que es lo que me hizo perder un ` +
                     `ciclo buscando en la vista equivocada.`;
        break;
      }
      if (process.env.GOS_DIAG) console.error(`  -> ${v}`);
      // Se DESPLAZA antes de pulsar. El menú trae 29 ítems y no caben en la
      // altura de la ventana: los últimos quedan bajo el pliegue y el clic
      // expiraba en `audit` —no porque el ítem faltara, sino porque no era
      // alcanzable—. Lo comprobé antes de tocar nada: el menú es estable en 29
      // y `audit` está ahí desde que carga.
      // El desplazamiento se hace en la PÁGINA y de forma determinista, no con
      // `scrollIntoViewIfNeeded`: ése reintenta mientras el elemento se mueva y
      // expiraba en `audit` sin que hubiera nada roto.
      //
      // Comprobado antes de cambiarlo, para no tapar un defecto de verdad: la
      // página SÍ desplaza —`documentElement.scrollHeight` 1321 contra 900 de
      // ventana— y tras desplazar, `audit` queda a 472 px y el último ítem a
      // 682. O sea que los 29 ítems SON alcanzables en una pantalla de portátil;
      // lo que fallaba era el arnés, no el menú.
      await page.evaluate((sel) => {
        const b = document.querySelector(sel);
        if (b) b.scrollIntoView({ block: 'center' });
      }, `[data-view="${v}"]`);
      await page.click(`[data-view="${v}"]`, { timeout: 10000 });
      // El panel monta y pide sus datos; se le da tiempo a que falle si va a
      // fallar, que es lo que esta prueba busca.
      await page.waitForTimeout(350);

      const estado = await page.evaluate(() => {
        const main = document.querySelector('main');
        if (!main) return { sinMain: true };
        const r = main.getBoundingClientRect();
        return { alto: Math.round(r.height),
                 texto: (main.innerText || '').trim().length,
                 cartel: /en construcci|todavía no está construido/i.test(main.innerText || '') };
      });

      if (estado.sinMain) { enBlanco.push(`${v} — no hay <main>`); continue; }
      if (estado.alto < 40 || estado.texto < 10) {
        enBlanco.push(`${v} — alto ${estado.alto}px, ${estado.texto} caracteres`);
      }
      if (errores.length > yaHabia) rotas.push(`${v} — ${errores[yaHabia]}`);
      anterior = v;
      errorPrevio = errores.length ? errores[errores.length - 1] : '';
      if (estado.cartel && !SIN_PANEL_A_PROPOSITO.has(v)) {
        soloCartel.push(`${v} — muestra «en construcción» y no está en la lista`);
      }
    }

    assert.equal(desmontada, null,
      'La aplicación COMPLETA se cayó al recorrer el menú. No es una pantalla ' +
      'en blanco: es el menú entero desaparecido, y la persona tiene que ' +
      'recargar.\n\n  ' + desmontada);

    assert.deepEqual(enBlanco, [],
      'Estas vistas del menú NO PINTAN NADA. Es la pantalla en blanco literal: ' +
      'el módulo aparece en el menú, se pulsa y no hay nada que leer.\n\n  ' +
      enBlanco.join('\n  '));

    assert.deepEqual(rotas, [],
      'Estas vistas REVENTARON en la consola. Un error de JavaScript deja el ' +
      'render a medias, y lo que queda arriba puede parecer una pantalla ' +
      'normal: es peor que la pantalla en blanco, porque no se nota.\n\n  ' +
      rotas.join('\n  '));

    assert.deepEqual(soloCartel, [],
      'Estas vistas muestran el cartel de «en construcción» y no están en ' +
      'SIN_PANEL_A_PROPOSITO. O les falta el panel —y entonces se nombran acá ' +
      'con su motivo— o su panel existe y no se está montando, que es el ' +
      'defecto de los diez módulos de la primera auditoría.\n\n  ' +
      soloCartel.join('\n  '));
  } finally { await ctx.close(); }
});

test('la prueba reconoce una pantalla en blanco cuando la hay', async () => {
  // El piso de esta prueba: si el detector no sabe reconocer el caso que viene a
  // buscar, su verde no significa nada. Se vacía el `<main>` a mano y se
  // comprueba que la medición lo vería.
  const { page, ctx } = await abrir();
  try {
    const antes = await page.evaluate(() => {
      const m = document.querySelector('main');
      return { alto: Math.round(m.getBoundingClientRect().height),
               texto: (m.innerText || '').trim().length };
    });
    assert.ok(antes.alto >= 40 && antes.texto >= 10,
      `la pantalla inicial ya salía vacía: ${JSON.stringify(antes)}`);

    const despues = await page.evaluate(() => {
      const m = document.querySelector('main');
      m.replaceChildren();
      m.style.height = '0px';
      return { alto: Math.round(m.getBoundingClientRect().height),
               texto: (m.innerText || '').trim().length };
    });
    assert.ok(despues.alto < 40 || despues.texto < 10,
      `con el <main> vaciado la medición TIENE que verlo: ${JSON.stringify(despues)}`);
  } finally { await ctx.close(); }
});

test.after(async () => { await browser.close(); server.close(); });
