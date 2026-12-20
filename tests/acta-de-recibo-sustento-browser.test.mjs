// ─── GOS-509b · LA PANTALLA DEL ACTA PIDE EL SUSTENTO DEL 5 % ───────────────
//
// DE DÓNDE SALE, Y ES LA RESPUESTA DEL DUEÑO A LA P70
//
//   «Para que la merma no genere sanción aduanera, debe justificarse
//    técnicamente por la naturaleza del producto y certificarse mediante el
//    pesaje en básculas portuarias autorizadas o inspección de calados.»
//
// POR QUÉ ESTA PRUEBA EXISTE: agregué los dos campos al servidor y NINGUNA
// pantalla los ofrecía. Es el defecto que llevo todo el día atrapando en otros
// sitios y que esta vez cometí yo; lo encontré comprobándolo a propósito en
// vez de esperar a que lo señalara una detectora.
//
// Y la pantalla del acta no tenía NINGUNA prueba de navegador. Para algo que
// sustenta una defensa ante la DIAN, eso había que cerrarlo.
//
// LO QUE DEFIENDE, Y NO ES «QUE SE VEA»:
//
//   1. Que los campos aparezcan EN PUERTO, que es donde la tolerancia de
//      aduana aplica.
//   2. Que NO aparezcan en los demás lugares. Dos campos que nadie llena en
//      cada acta de bodega enseñan a saltarse el formulario, y esa costumbre
//      se lleva por delante los campos que sí importan.
//   3. Que lo elegido VIAJE en la petición. Un desplegable que no manda nada
//      es peor que no tenerlo: parece que se registró y no se registró.

import { test, after } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIST = process.env.DIST;
assert.ok(DIST && fs.existsSync(path.join(DIST, 'index.html')),
  'Hace falta DIST=<carpeta compilada>');

const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    f = path.join(DIST, 'index.html');
  }
  const t = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css'
          : f.endsWith('.woff2') ? 'font/woff2' : 'text/html';
  r.writeHead(200, { 'Content-Type': t });
  r.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const O = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME_PATH });

const PENDIENTE = {
  id: 77, code: 'DSP-GLV-2026-0077', cargo_measure: 'PESO',
  planned_kg: 30000, cargo_unit_name: 'toneladas',
  client_name: 'Comprador del Golfo', product: 'Urea granulada',
};

const LUGARES = ['TRANSPORTE', 'BODEGA_CLIENTE', 'PUERTO', 'BODEGA_PROPIA'];
const RESPONSABLE = { TRANSPORTE: 'TRANSPORTADORA', BODEGA_CLIENTE: 'CLIENTE',
                      PUERTO: null, BODEGA_PROPIA: null };

// La respuesta del dueño a la P70, tal como el servicio la sirve: en el puerto
// hay porcentaje de ley y exige soporte; en tierra NO hay porcentaje de ley.
const TOLERANCIAS = {
  PUERTO: { etapa: 'PUERTO_ADUANA', ok: true,
    nombre: 'Descargue de buque y control aduanero', pct: 5,
    pct_min: null, pct_max: null, aplicable: true, por_que_no: null,
    fundamento: 'Decreto 1165 de 2019 y normas reglamentarias. Para mercancia ' +
      'a granel la DIAN admite hasta el 5 % de diferencia de peso.',
    exige_soporte: 'Pesaje en bascula portuaria autorizada o inspeccion de ' +
      'calados (draft survey), y justificacion tecnica de la merma.',
    nota: 'Estar dentro del 5 % no basta por si solo.' },
  TRANSPORTE: { etapa: 'TERRESTRE', ok: true,
    nombre: 'Trayecto terrestre', pct: null, pct_min: 0.2, pct_max: 0.5,
    aplicable: false,
    por_que_no: 'El Codigo de Comercio no fija un numero: se pacta en el ' +
      'contrato de transporte o en la poliza.',
    fundamento: 'Codigo de Comercio, articulos 1010 a 1035.',
    exige_soporte: 'Tiquetes de bascula certificada en origen y destino.',
    nota: null },
  BODEGA_CLIENTE: null,
  BODEGA_PROPIA: null,
};

// GOS-511 · `abrir` recibe el despacho para poder probar el caso SIN cantidad
// declarada, que es donde la pantalla inventaba un sobrante.
async function abrir({ pendiente = null, ancho = 1420, alto = 1100,
                       lugares = LUGARES, responsable = RESPONSABLE } = {}) {
  // Sin sombrear el de afuera: una `const` del mismo nombre en el cuerpo deja
  // el valor por omisión en zona muerta temporal, que es un fallo que depende
  // del motor.
  const despacho = pendiente ?? PENDIENTE;
  const ctx = await b.newContext({ viewport: { width: ancho, height: alto } });
  const enviado = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== O) return route.abort();
    const p = u.pathname;
    const json = (x, s = 200) => route.fulfill({ status: s,
      contentType: 'application/json', body: JSON.stringify(x) });

    if (p === '/auth/me') {
      return json({ id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                    name: 'Prueba Ficticia', email: 'p@example.invalid',
                    profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json({ ok: true, modules: [
        { code: 'control-tower', name: 'Torre de Control', icon: 'ti-radar' }] });
    }
    // GOS-514 · Los lugares, los responsables y la tolerancia de cada uno.
    // `lugares` es parametrizable para poder probar que el CONJUNTO sale del
    // servidor y no de la copia local de la pantalla.
    if (p === '/receptions/lugares') {
      return json({ ok: true, lugares, responsable,
                    tolerancias: TOLERANCIAS });
    }
    if (p === '/receptions/sin-acta') return json({ ok: true, despachos: [despacho] });
    if (p === '/receptions' && route.request().method() === 'POST') {
      enviado.push(JSON.parse(route.request().postData() || '{}'));
      return json({ ok: true, id: 1, code: 'REC-1' });
    }
    if (p === '/receptions') return json({ ok: true, actas: [] });
    if (/^\/(auth|access|documents|reports|procurement|operations|clients|tasks|audit|users|notifications|media|admin|finance|governance|commercial|receptions|control-tower|ct)\b/.test(p)) {
      return json([]);
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  await page.goto(O + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-view]', { timeout: 20000 });
  await page.click('[data-view="control-tower"]', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  // El formulario se abre con el botón del despacho pendiente, no pulsando
  // su código: lo comprobé en el componente en vez de suponerlo, después de
  // que tres pruebas se agotaran esperando un formulario que nunca se abrió.
  await page.getByRole('button', { name: /Registrar acta/i })
    .first().click({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  return { ctx, page, enviado };
}

test('en PUERTO pide con qué se pesó y por qué', async () => {
  const { ctx, page } = await abrir();
  // Se elige el lugar: PUERTO.
  const lugar = page.locator('select').first();
  await lugar.waitFor({ timeout: 15000 });
  await lugar.selectOption('PUERTO').catch(() => {});
  await page.waitForTimeout(300);

  const metodo = page.locator('[data-metodo-pesaje]');
  await metodo.waitFor({ timeout: 10000 });
  assert.ok(await metodo.isVisible(), 'en puerto tiene que pedir el método');
  assert.ok(await page.locator('[data-justificacion]').isVisible(),
    'y la justificación técnica de la merma');

  // Y DICE por qué lo pide. Un campo sin motivo se deja vacío.
  const texto = (await page.textContent('body')) || '';
  assert.match(texto, /1165/, 'tiene que citar la norma que lo exige');
  assert.match(texto, /no basta/i,
    'y decir que estar dentro del 5 % no basta, que es el punto');
  await ctx.close();
});

test('en los demás lugares NO los pide', async () => {
  // El contrapeso, y no es cosmético: dos campos que nadie llena en cada acta
  // de bodega enseñan a saltarse el formulario, y esa costumbre se lleva por
  // delante los campos que sí importan.
  const { ctx, page } = await abrir();
  const lugar = page.locator('select').first();
  await lugar.waitFor({ timeout: 15000 });
  await lugar.selectOption('BODEGA_PROPIA').catch(() => {});
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-metodo-pesaje]').count(), 0,
    'en bodega la tolerancia de aduana no aplica, así que no se pide su sustento');
  await ctx.close();
});

test('lo elegido VIAJA en la petición', async () => {
  // Un desplegable que no manda nada es PEOR que no tenerlo: parece que se
  // registró el sustento y no se registró. Es el mismo defecto que el servidor
  // tuvo ayer --validaba el método y después lo tiraba-- visto desde la otra
  // punta.
  const { ctx, page, enviado } = await abrir();
  const lugar = page.locator('select').first();
  await lugar.waitFor({ timeout: 15000 });
  await lugar.selectOption('PUERTO').catch(() => {});
  await page.waitForTimeout(300);

  await page.locator('[data-metodo-pesaje]').selectOption('DRAFT_SURVEY');
  await page.locator('[data-justificacion]').fill('Higroscopicidad de la urea');
  // El peso recibido, que es lo que habilita el botón de enviar.
  await page.locator('[data-kg-recibido]').fill('29850');
  // Por el ANCLA y no por el texto: el botón que ABRE el formulario dice lo
  // mismo que el que lo envía, y buscar por texto daba el equivocado.
  await page.locator('[data-enviar-acta]').click({ timeout: 10000 });
  await page.waitForTimeout(500);

  if (enviado.length) {
    assert.equal(enviado[0].weighing_method, 'DRAFT_SURVEY');
    assert.match(enviado[0].technical_justification, /Higroscopicidad/);
  } else {
    // El botón exige también el peso recibido; si no se llegó a enviar, lo que
    // esta prueba puede afirmar es lo de arriba. Se dice en vez de callarlo:
    // una prueba que no llegó a medir no puede pasar en silencio.
    assert.fail('el formulario no llegó a enviarse: revise los campos obligatorios');
  }
  await ctx.close();
});

// ─── GOS-514b · TARJETAS DE PUERTO Y TRANSPORTE EN 1440, 390 Y 320 PX ────────
//
// Se comprueba en escritorio y en los dos anchos de teléfono que cada tarjeta
// muestre su cifra, su fundamento, su soporte y su aviso; que el responsable
// sea el que SIRVE la API (los valores del servidor son distintos a propósito
// de la copia local de la pantalla); que el select y los controles se vean y
// se accionen; que nada se desplace en horizontal y que no haya modal, dialog,
// bloqueo de scroll ni overlay fixed/sticky de pantalla completa.
const RESPONSABLE_API = { TRANSPORTE: 'TRANSPORTADORA-API',
                          BODEGA_CLIENTE: 'CLIENTE-API',
                          PUERTO: 'AGENTE-PORTUARIO-API', BODEGA_PROPIA: null };

async function medirPantalla(page, ancho, nombre) {
  const util = async (sel, que) => {
    const el = page.locator(sel).first();
    await el.scrollIntoViewIfNeeded();
    assert.ok(await el.isVisible(), `${que} no es visible a ${ancho} px (${nombre})`);
    const r = await el.evaluate((n) => {
      const b = n.getBoundingClientRect();
      const cx = Math.min(Math.max(b.left + b.width / 2, 0), innerWidth - 1);
      const cy = Math.min(Math.max(b.top + b.height / 2, 0), innerHeight - 1);
      const top = document.elementFromPoint(cx, cy);
      return { left: b.left, right: b.right, w: b.width, h: b.height, iw: innerWidth,
               libre: !!top && (n === top || n.contains(top) || top.contains(n)) };
    });
    assert.ok(r.w > 0 && r.h > 0, `${que} mide cero a ${ancho} px`);
    assert.ok(r.left >= -0.5 && r.right <= r.iw + 0.5,
      `${que} se sale del ancho a ${ancho} px (${r.left}..${r.right} de ${r.iw})`);
    assert.ok(r.libre, `${que} está tapado a ${ancho} px`);
  };
  await util('[data-lugar]', 'el select de lugar');
  await util('[data-tolerancia-del-lugar]', 'la tarjeta de tolerancia');
  await util('[data-responsable]', 'el responsable');
  await util('[data-kg-recibido]', 'el campo de kg');
  await util('[data-enviar-acta]', 'el botón de enviar');

  const desb = await page.evaluate(() => {
    const m = document.querySelector('main');
    const f = (n) => n ? n.scrollWidth - n.clientWidth : null;
    return { html: f(document.documentElement), body: f(document.body),
             main: f(m), hayMain: !!m };
  });
  assert.ok(desb.hayMain, 'no hay <main>');
  assert.ok(desb.html <= 1, `document se desplaza ${desb.html}px a ${ancho} px`);
  assert.ok(desb.body <= 1, `body se desplaza ${desb.body}px a ${ancho} px`);
  assert.ok(desb.main <= 1, `main se desplaza ${desb.main}px a ${ancho} px`);

  const r = await page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const cubre = [...document.querySelectorAll('body *')].filter((n) => {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (cs.position !== 'fixed' && cs.position !== 'sticky') return false;
      const b = n.getBoundingClientRect();
      return b.width >= vw * 0.95 && b.height >= vh * 0.95;
    }).map((n) => n.tagName + '.' + String(n.className).slice(0, 40));
    const bloqueo = (n) => { const cs = getComputedStyle(n);
      return cs.overflow === 'hidden' || cs.overflowY === 'hidden' || cs.position === 'fixed'; };
    return {
      dialogos: document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]').length,
      cubre, bloqueoHtml: bloqueo(document.documentElement),
      bloqueoBody: bloqueo(document.body),
      clase: document.body.className + ' ' + document.documentElement.className };
  });
  assert.equal(r.dialogos, 0, `apareció un modal/dialog a ${ancho} px`);
  assert.deepEqual(r.cubre, [], `overlay de pantalla completa a ${ancho} px`);
  assert.equal(r.bloqueoHtml, false, 'html bloquea el scroll');
  assert.equal(r.bloqueoBody, false, 'body bloquea el scroll');
  assert.ok(!/modal-open|no-scroll|scroll-lock/i.test(r.clase), `clase de bloqueo: ${r.clase}`);
}

for (const ancho of [1440, 390, 320]) {
  test(`${ancho} px: tarjeta de PUERTO completa, responsable de la API y sin capas`, async () => {
    const { page, ctx } = await abrir({ ancho, alto: ancho >= 1000 ? 1000 : 800,
                                        responsable: RESPONSABLE_API });
    try {
      const sel = page.locator('[data-lugar]');
      await sel.waitFor({ timeout: 15000 });
      assert.ok(await sel.isEnabled(), 'el select de lugar no es accionable');
      await sel.selectOption('PUERTO');
      await page.locator('[data-tolerancia-del-lugar]').waitFor({ timeout: 10000 });
      await page.locator('[data-kg-recibido]').fill('29850');
      await page.waitForTimeout(300);

      const t = await page.locator('[data-tolerancia-del-lugar]').innerText();
      assert.ok(/5 %/.test(t), `falta el porcentaje: ${t.slice(0, 120)}`);
      assert.ok(/Decreto 1165/.test(t), 'falta el fundamento');
      assert.ok(/Exige:/.test(t) && /calados/i.test(t), 'falta el soporte exigido');
      assert.ok(/no basta/i.test(t), 'falta el aviso aplicable');
      assert.equal(await page.locator('[data-responsable]').innerText(),
        'AGENTE-PORTUARIO-API', 'el responsable no es el que sirve la API');
      await medirPantalla(page, ancho, 'PUERTO');
    } finally { await ctx.close(); }
  });

  test(`${ancho} px: tarjeta de TRANSPORTE completa, responsable de la API y sin capas`, async () => {
    const { page, ctx } = await abrir({ ancho, alto: ancho >= 1000 ? 1000 : 800,
                                        responsable: RESPONSABLE_API });
    try {
      const sel = page.locator('[data-lugar]');
      await sel.waitFor({ timeout: 15000 });
      assert.ok(await sel.isEnabled(), 'el select de lugar no es accionable');
      await sel.selectOption('TRANSPORTE');
      await page.locator('[data-tolerancia-del-lugar]').waitFor({ timeout: 10000 });
      await page.locator('[data-kg-recibido]').fill('29850');
      await page.waitForTimeout(300);

      const t = await page.locator('[data-tolerancia-del-lugar]').innerText();
      assert.ok(/se pacta/i.test(t), 'no dice que se pacta');
      assert.ok(/0[.,]2/.test(t) && /0[.,]5/.test(t), 'falta el rango de uso');
      assert.ok(/C[óo]digo de Comercio/i.test(t), 'falta el fundamento');
      assert.ok(/Exige:/.test(t) && /b[aá]scula/i.test(t), 'falta el soporte exigido');
      assert.ok(/No se aplica sola:/.test(t), 'falta el aviso aplicable');
      assert.equal(await page.locator('[data-responsable]').innerText(),
        'TRANSPORTADORA-API', 'el responsable no es el que sirve la API');
      await medirPantalla(page, ancho, 'TRANSPORTE');
    } finally { await ctx.close(); }
  });
}

test('CONTRAPRUEBA: si el servidor cambia el responsable, la pantalla lo sigue', async () => {
  // La copia local dice «la transportadora» / «el cliente». Si la pantalla la
  // usara primero, ningún cambio del servidor se vería.
  for (const [lugar, valor] of [['TRANSPORTE', 'EL CONSIGNATARIO'],
                                ['BODEGA_CLIENTE', 'EL ASEGURADOR']]) {
    const { page, ctx } = await abrir({
      responsable: { ...RESPONSABLE_API, [lugar]: valor } });
    try {
      await page.locator('[data-lugar]').selectOption(lugar, { timeout: 15000 });
      await page.locator('[data-responsable]').waitFor({ timeout: 10000 });
      const mostrado = await page.locator('[data-responsable]').innerText();
      assert.equal(mostrado, valor, `${lugar}: mostró «${mostrado}» y no lo del servidor`);
      assert.notEqual(mostrado, 'la transportadora');
      assert.notEqual(mostrado, 'el cliente');
    } finally { await ctx.close(); }
  }
});

after(async () => { await b.close(); server.close(); });

// ─── GOS-511 · LA PANTALLA INVENTABA UN SOBRANTE ────────────────────────────
//
// Nada obliga a declarar la cantidad del despacho. La pantalla hacía
// `Number(d.planned_kg)` y `Number(null)` NO es NaN: es CERO. Así que restaba
// contra cero y mostraba «sobran 30000000 kg» en un despacho de 30.000
// toneladas sin cantidad declarada —un sobrante que no existe, en el número
// que decide el reclamo, justo encima del botón de enviar el acta—.
//
// Y el mismo nulo se imprimía como «null kg» en la ficha del despacho y en la
// lista de actas ya levantadas, que es la que se consulta después para
// sostener un reclamo.
const SIN_CANTIDAD = {
  id: 78, code: 'DSP-GLV-2026-0078', cargo_measure: 'PESO',
  planned_kg: null, cargo_unit_name: 'toneladas',
  client_name: 'Comprador del Golfo', product: 'Urea granulada',
};

test('sin cantidad declarada NO escribe «null kg»', async () => {
  const { ctx, page } = await abrir({ pendiente: SIN_CANTIDAD });
  try {
    const texto = await page.locator('body').innerText();
    assert.ok(!/null\s*kg/i.test(texto),
      'la pantalla sigue imprimiendo «null kg» donde va la cantidad despachada');
    assert.equal(await page.locator('[data-sin-cantidad-despachada]').count(), 1,
      'no dice que la cantidad del despacho no está declarada');
  } finally { await ctx.close(); }
});

test('sin cantidad declarada NO inventa un sobrante', async () => {
  const { ctx, page } = await abrir({ pendiente: SIN_CANTIDAD });
  try {
    await page.locator('[data-kg-recibido]').fill('30000000', { timeout: 15000 });
    await page.waitForTimeout(300);

    const texto = await page.locator('body').innerText();
    assert.ok(!/sobran/i.test(texto),
      'sigue mostrando un sobrante contra una cantidad que no existe');
    assert.ok(!/llegó completo/i.test(texto),
      'dice que llegó completo sin tener contra qué compararlo');
    assert.equal(await page.locator('[data-sin-base-de-comparacion]').count(), 1,
      'no avisa que lo recibido no se comparó contra nada');
    assert.ok(/tolerancia de merma/i.test(texto),
      'no dice que la tolerancia no se puede invocar sin base');
  } finally { await ctx.close(); }
});

test('CON cantidad declarada la diferencia se sigue mostrando', async () => {
  // La contraprueba del cambio de arriba: lo que no podía romperse.
  // 30.000 kg planeados, llegan 28.500: faltan 1.500.
  const { ctx, page } = await abrir();
  try {
    await page.locator('[data-kg-recibido]').fill('28500', { timeout: 15000 });
    await page.waitForTimeout(300);

    const texto = await page.locator('body').innerText();
    assert.ok(/faltan\s*1500/i.test(texto),
      `dejó de mostrar la diferencia con cantidad declarada: ${texto.slice(0, 300)}`);
    assert.equal(await page.locator('[data-sin-base-de-comparacion]').count(), 0,
      'avisa «sin comparar» en un despacho que SÍ tiene cantidad');
  } finally { await ctx.close(); }
});

// ─── GOS-511 · EN TELÉFONO: 320 px y 390 px ─────────────────────────────────
//
// El cambio toca ActaDeRecibo y el Kit compartido (Chip, Field, Empty y Fallo
// ahora reenvían atributos). Se comprueba, en los dos anchos de teléfono, que:
//   · el aviso «sin comparar», los campos y el botón de enviar se VEN y se
//     pueden ACCIONAR (dentro del ancho, y nada encima que tape el clic);
//   · ni documentElement, ni body, ni main se desplazan en horizontal;
//   · no aparece modal, dialog, bloqueo de scroll ni overlay de pantalla
//     completa.
for (const ancho of [320, 390]) {
  test(`móvil ${ancho}: aviso «sin comparar», campos y botón se ven y se accionan`, async () => {
    const { ctx, page, enviado } = await abrir({ pendiente: SIN_CANTIDAD, ancho, alto: 800 });
    try {
      const kg = page.locator('[data-kg-recibido]');
      await kg.waitFor({ timeout: 15000 });
      // El botón exige lugar y peso: sin lugar queda deshabilitado por diseño.
      await page.locator('select').first().selectOption('BODEGA_PROPIA');
      await kg.fill('29850');
      await page.waitForTimeout(300);

      const util = async (sel, nombre) => {
        const el = page.locator(sel).first();
        await el.scrollIntoViewIfNeeded();
        assert.ok(await el.isVisible(), `${nombre} no es visible a ${ancho} px`);
        const r = await el.evaluate((n) => {
          const b = n.getBoundingClientRect();
          const cx = Math.min(Math.max(b.left + b.width / 2, 0), innerWidth - 1);
          const cy = Math.min(Math.max(b.top + b.height / 2, 0), innerHeight - 1);
          const top = document.elementFromPoint(cx, cy);
          return { left: b.left, right: b.right, w: b.width, h: b.height,
                   iw: innerWidth, libre: !!top && (n === top || n.contains(top) || top.contains(n)) };
        });
        assert.ok(r.w > 0 && r.h > 0, `${nombre} mide cero a ${ancho} px`);
        assert.ok(r.left >= -0.5 && r.right <= r.iw + 0.5,
          `${nombre} se sale del ancho (${r.left}..${r.right} de ${r.iw})`);
        assert.ok(r.libre, `${nombre} está tapado por otro elemento a ${ancho} px`);
        return r;
      };

      await util('[data-sin-base-de-comparacion]', 'el aviso «sin comparar»');
      await util('[data-kg-recibido]', 'el campo de kg recibidos');
      await util('[data-enviar-acta]', 'el botón de enviar');
      assert.ok(await page.locator('[data-enviar-acta]').isEnabled(),
        'el botón de enviar no está habilitado con el peso recibido lleno');

      // Accionable de verdad: el clic llega y el acta sale.
      await page.locator('[data-enviar-acta]').click({ timeout: 10000 });
      await page.waitForTimeout(400);
      assert.equal(enviado.length, 1, `el clic a ${ancho} px no envió el acta`);

      // Sin desplazamiento horizontal en los tres contenedores.
      const desb = await page.evaluate(() => {
        const m = document.querySelector('main');
        const f = (n) => n ? n.scrollWidth - n.clientWidth : null;
        return { html: f(document.documentElement), body: f(document.body), main: f(m), hayMain: !!m };
      });
      assert.ok(desb.hayMain, 'no hay <main>');
      assert.ok(desb.html <= 1, `documentElement se desplaza ${desb.html}px a ${ancho} px`);
      assert.ok(desb.body <= 1, `body se desplaza ${desb.body}px a ${ancho} px`);
      assert.ok(desb.main <= 1, `main se desplaza ${desb.main}px a ${ancho} px`);
    } finally { await ctx.close(); }
  });

  test(`móvil ${ancho}: sin modal, dialog, bloqueo de scroll ni overlay`, async () => {
    const { ctx, page } = await abrir({ pendiente: SIN_CANTIDAD, ancho, alto: 800 });
    try {
      await page.locator('[data-kg-recibido]').fill('29850', { timeout: 15000 });
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => {
        const vw = innerWidth, vh = innerHeight;
        const cubre = [...document.querySelectorAll('body *')].filter((n) => {
          const cs = getComputedStyle(n);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          if (cs.position !== 'fixed' && cs.position !== 'sticky') return false;
          const b = n.getBoundingClientRect();
          return b.width >= vw * 0.95 && b.height >= vh * 0.95;
        }).map((n) => n.tagName + '.' + String(n.className).slice(0, 40));
        const bloqueo = (n) => {
          const cs = getComputedStyle(n);
          return cs.overflow === 'hidden' || cs.overflowY === 'hidden' || cs.position === 'fixed';
        };
        return {
          dialogos: document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]').length,
          cubre,
          bloqueoHtml: bloqueo(document.documentElement),
          bloqueoBody: bloqueo(document.body),
          clase: document.body.className + ' ' + document.documentElement.className,
        };
      });
      assert.equal(r.dialogos, 0, 'apareció un modal/dialog');
      assert.deepEqual(r.cubre, [], 'hay un overlay de pantalla completa');
      assert.equal(r.bloqueoHtml, false, 'html bloquea el scroll');
      assert.equal(r.bloqueoBody, false, 'body bloquea el scroll');
      assert.ok(!/modal-open|no-scroll|scroll-lock/i.test(r.clase), `clase de bloqueo: ${r.clase}`);
    } finally { await ctx.close(); }
  });
}

// ─── GOS-514 · CONTRA QUÉ SE MIDE LA MERMA, DICHO AL ELEGIR EL LUGAR ─────────
//
// `GET /receptions/lugares` existía y ninguna pantalla la llamaba. Servía tres
// cosas: los lugares —que la pantalla llevaba escritos a mano—, quién responde
// por un faltante —también duplicado— y la tolerancia de merma de cada lugar,
// que no se mostraba en ninguna parte.
//
// Lo tercero es la respuesta del dueño a la P70 y es lo que decide si un acta
// sirve de soporte: en el puerto la DIAN admite hasta el 5 % del Decreto 1165
// PERO exige báscula autorizada o calados más justificación técnica; en el
// trayecto terrestre no hay porcentaje de ley y se pacta. Enterarse de eso
// después de firmar es enterarse tarde.
async function abrirEnLugar(lugar, extra = {}) {
  const r = await abrir(extra);
  await r.page.locator('[data-lugar]').selectOption(lugar, { timeout: 15000 });
  await r.page.waitForTimeout(400);
  return r;
}

test('en PUERTO dice el 5 %, de dónde sale y qué exige', async () => {
  const { page, ctx } = await abrirEnLugar('PUERTO');
  try {
    await page.locator('[data-tolerancia-del-lugar]').waitFor({ timeout: 10000 });
    const t = await page.locator('[data-tolerancia-del-lugar]').innerText();

    assert.ok(/5 %/.test(t), `no muestra el porcentaje: ${t.slice(0, 160)}`);
    assert.ok(/Decreto 1165/.test(t), 'no dice de qué norma sale el 5 %');
    assert.ok(/draft survey|calados/i.test(t),
      'no dice qué soporte exige la DIAN para invocarlo');
    assert.ok(/no basta/i.test(t),
      'no advierte que estar dentro del 5 % no basta por sí solo');
  } finally { await ctx.close(); }
});

test('en TRANSPORTE dice que NO hay porcentaje de ley', async () => {
  // La diferencia entre las dos etapas es el punto: un rango de uso no es una
  // tolerancia de norma, y presentarlos igual haría creer que el 0,2–0,5 % es
  // exigible como el 5 %.
  const { page, ctx } = await abrirEnLugar('TRANSPORTE');
  try {
    await page.locator('[data-tolerancia-del-lugar]').waitFor({ timeout: 10000 });
    const t = await page.locator('[data-tolerancia-del-lugar]').innerText();

    assert.ok(/se pacta/i.test(t), `no dice que se pacta: ${t.slice(0, 160)}`);
    assert.ok(/0[.,]2/.test(t) && /0[.,]5/.test(t),
      'no muestra el rango de uso normal');
    assert.ok(/C[óo]digo de Comercio/i.test(t),
      'no cita el Código de Comercio');
    assert.ok(!/5 %(?!\s*no)/.test(t.replace(/0[.,][25] %/g, '')),
      'muestra el 5 % del puerto en un trayecto terrestre');
  } finally { await ctx.close(); }
});

test('el conjunto de lugares sale del SERVIDOR, no de la copia local',
  async () => {
    // Un lugar que el servidor agregue tiene que aparecer aunque la pantalla no
    // tenga etiqueta para él: sale con su código, que es feo pero existe. Antes
    // no aparecía del todo, que es el defecto que esto cierra.
    const { page, ctx } = await abrir({
      lugares: ['TRANSPORTE', 'PUERTO', 'ZONA_FRANCA'] });
    try {
      const valores = await page.locator('[data-lugar] option')
        .evaluateAll((os) => os.map((o) => o.value));
      assert.ok(valores.includes('ZONA_FRANCA'),
        `no ofrece el lugar nuevo del servidor: ${valores.join(', ')}`);
      assert.ok(!valores.includes('BODEGA_CLIENTE'),
        'sigue ofreciendo un lugar que el servidor ya no sirve');
    } finally { await ctx.close(); }
  });
