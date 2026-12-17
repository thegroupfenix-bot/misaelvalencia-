// GOS-458 · El aviso pedía registrar la plantilla de la empresa, y no había cómo.
//
// El panel de soportes ya detectaba las plantillas cuya base legal es de otro
// país —GLV tiene tres empresas en tres países y una norma colombiana no
// respalda un documento brasileño— y el texto decía, literal: «registre la
// plantilla de esta empresa con su propia base legal antes de usar estos
// soportes como respaldo ante una autoridad».
//
// `POST /doc-support/templates/:docKind/entity` existía desde GOS-439 y ninguna
// pantalla lo llamaba. Un aviso que le manda al usuario hacer algo que el
// sistema no le deja hacer es peor que no avisar: lo deja creyendo que no
// entendió la instrucción.
//
// LO QUE MÁS CUIDÉ, Y POR QUÉ ES LO QUE SE MIDE ACÁ: las tres listas —copias,
// áreas y firmantes— se guardan como JSON y el formulario las pide separadas por
// coma, porque pedirle a una persona que escriba JSON no es una pantalla. Esa
// conversión es donde vive el error que no se ve: si se mandara el texto crudo,
// el servidor guardaría la cadena «PORTERIA, BODEGA» donde espera una lista, y
// después las áreas saldrían mal sin que nada falle en el momento.
//
// Por eso la prueba comprueba el CUERPO de la petición campo por campo, no que
// el botón haya hecho algo.
//
//   DIST=<build> CHROME_PATH=/opt/pw-browsers/chromium PLAYWRIGHT_CORE=playwright \
//     node --test tests/plantilla-de-empresa-browser.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const DIST = process.env.DIST || '/tmp/glv-dist';

const server = http.createServer((q, r) => {
  let f = path.join(DIST, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    f = path.join(DIST, 'index.html');
  }
  const t = f.endsWith('.js') ? 'text/javascript'
          : f.endsWith('.css') ? 'text/css'
          : f.endsWith('.svg') ? 'image/svg+xml' : 'text/html';
  r.writeHead(200, { 'Content-Type': t });
  r.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'] });

const RUTAS_DE_API = /^\/(auth|commercial|clients|tasks|documents|audit|users|notifications|media|admin|operations|finance|reports|governance|access|control-tower|authority|agro|livestock|sst|tariffs|suppliers|procurement|price-center|vessel-charter|port|port-ops|credentials|data-scope|accounting|calendario|einvoicing|health|api|cash-documents|withholdings|payroll|purchase-support|doc-support|management|meat-export|cargo-intelligence|client-reports|customs|firmas|operations-spine|operations-logistics|visual-evidence|quotes|cotizacion|registration|extracto-contable|images)\b/;

const json = (route, body) => route.fulfill({
  status: 200, contentType: 'application/json', body: JSON.stringify(body) });

// Una plantilla brasileña citando una norma colombiana: el caso exacto que el
// aviso detecta y que esta pantalla viene a arreglar.
const PLANTILLA = {
  doc_kind: 'ACTA_DE_RECIBO', name: 'Acta de recibo',
  legal_basis: 'Decreto 1165 de 2019', legal_basis_country: 'CO',
  pais_entidad: 'BR', base_legal_aplica: false,
  aviso_base_legal: 'La norma citada es de CO y esta empresa emite en BR',
  plantilla_origen: 'GENERAL',
  retention_years: 5, requires_signature: 1, copies: 3,
};

async function abrir() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errores = [];
  const enviados = [];

  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const p = u.pathname;

    if (p === '/auth/me') {
      return json(route, { id: 1, username: 'prueba', role: 'SUPER_ADMIN',
                           name: 'Prueba Ficticia', email: 'p@example.invalid',
                           profile_completed: true });
    }
    if (p === '/access/my-modules') {
      return json(route, { modules: [
        { code: 'doc-support', name: 'Soportes documentales', icon: 'ti-files' },
      ] });
    }
    if (p === '/doc-support/templates') {
      return json(route, { ok: true, templates: [PLANTILLA] });
    }
    if (p === '/doc-support/templates/ACTA_DE_RECIBO/entity') {
      let cuerpo = null;
      try { cuerpo = JSON.parse(route.request().postData() || 'null'); } catch { /* vacío */ }
      enviados.push(cuerpo);
      return json(route, { ok: true, id: 9 });
    }
    if (RUTAS_DE_API.test(p)) return json(route, []);
    return route.continue();
  });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errores.push(String(e.message).slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource|net::ERR_/.test(t)) return;
    errores.push(t.slice(0, 200));
  });

  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle' });
  await page.getByText(/Soportes documentales/i).first().click({ timeout: 15000 });

  return { page, ctx, errores, enviados };
}

test('el aviso de base legal ajena ofrece registrar la plantilla de la empresa', async () => {
  const { page, ctx, errores } = await abrir();
  try {
    // Primero el aviso, que ya existía: si no sale, la prueba estaría midiendo
    // un botón que nadie vería nunca.
    await page.getByText(/base legal que no rige/i).first().waitFor({ timeout: 15000 });

    await page.getByRole('button', { name: /Registrar la de esta empresa/i })
      .first().click({ timeout: 15000 });

    await page.getByText(/Plantilla de esta empresa para ACTA_DE_RECIBO/i)
      .first().waitFor({ timeout: 10000 });

    // El botón arranca deshabilitado: sin norma, registrar la excepción no
    // arregla lo que el aviso señala.
    const registrar = page.getByRole('button', { name: /^Registrar$/i });
    assert.equal(await registrar.isDisabled(), true,
      'el botón estaba habilitado sin escribir la norma. Registrar una ' +
      'excepción sin base legal no resuelve el aviso: lo deja igual con un ' +
      'registro más.');

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('las tres listas se mandan como listas, no como el texto que se escribió', async () => {
  const { page, ctx, errores, enviados } = await abrir();
  try {
    await page.getByRole('button', { name: /Registrar la de esta empresa/i })
      .first().click({ timeout: 15000 });
    await page.getByText(/Plantilla de esta empresa para/i).first()
      .waitFor({ timeout: 10000 });

    await page.getByPlaceholder('Decreto 1165 de 2019, art. 54')
      .fill('Lei 9.784/1999, art. 22');
    // En minúscula a propósito: el país tiene que llegar en mayúscula, porque
    // así es como el servidor lo compara con el país de la entidad.
    await page.getByPlaceholder('CO', { exact: true }).fill('br');
    await page.getByPlaceholder('ORIGINAL, COPIA 1').fill('ORIGINAL, COPIA 1, COPIA 2');
    await page.getByPlaceholder('PORTERIA, BODEGA').fill(' PORTERIA ,BODEGA, ');
    await page.getByPlaceholder('JEFE_DE_AREA').fill('JEFE_DE_AREA');

    await page.getByRole('button', { name: /^Registrar$/i }).click();
    await page.waitForTimeout(700);

    assert.equal(enviados.length, 1,
      `la petición no salió (${enviados.length} llamadas): el botón existe y no ` +
      `hace nada.`);
    const b = enviados[0];

    assert.equal(b.legal_basis, 'Lei 9.784/1999, art. 22');
    assert.equal(b.legal_basis_country, 'BR',
      `el país salió como «${b.legal_basis_country}» y no en mayúscula. El ` +
      `servidor lo compara con el país de la entidad: en minúscula, el aviso ` +
      `volvería a salir aunque la norma ya sea la correcta.`);

    // Lo que esta prueba existe para medir.
    assert.deepEqual(JSON.parse(b.copies_json), ['ORIGINAL', 'COPIA 1', 'COPIA 2'],
      `las copias no llegaron como lista. Si va el texto crudo, el servidor ` +
      `guarda la cadena donde espera una lista y las copias salen mal después, ` +
      `sin que nada falle en el momento.`);
    assert.deepEqual(JSON.parse(b.areas_json), ['PORTERIA', 'BODEGA'],
      `las áreas no llegaron limpias: se escribió « PORTERIA ,BODEGA, » y ` +
      `tienen que llegar sin espacios ni elemento vacío al final, o se crearía ` +
      `un área con nombre en blanco a la que nadie puede acusar recibo.`);
    assert.deepEqual(JSON.parse(b.signers_json), ['JEFE_DE_AREA']);

    assert.deepEqual(errores, [], `la pantalla lanzó errores: ${errores.join(' | ')}`);
  } finally {
    await ctx.close();
  }
});

test('lo que se deja vacío no se manda, para que la general siga rigiendo', async () => {
  // El contrapeso. Mandar una lista vacía donde el usuario no escribió nada
  // BORRARÍA lo que la plantilla general dice para ese campo: la excepción
  // pasaría de «cambio la norma» a «dejo este soporte sin copias ni áreas», y
  // eso no falla, solo deja el documento mal armado.
  const { page, ctx, enviados } = await abrir();
  try {
    await page.getByRole('button', { name: /Registrar la de esta empresa/i })
      .first().click({ timeout: 15000 });
    await page.getByText(/Plantilla de esta empresa para/i).first()
      .waitFor({ timeout: 10000 });

    await page.getByPlaceholder('Decreto 1165 de 2019, art. 54').fill('Lei 9.784/1999');
    await page.getByPlaceholder('CO', { exact: true }).fill('BR');
    await page.getByRole('button', { name: /^Registrar$/i }).click();
    await page.waitForTimeout(700);

    const b = enviados[0] || {};
    for (const campo of ['copies_json', 'areas_json', 'signers_json']) {
      assert.equal(b[campo], null,
        `${campo} salió como ${JSON.stringify(b[campo])} sin que nadie ` +
        `escribiera nada. Una lista vacía BORRA lo que dice la plantilla ` +
        `general: el soporte quedaría sin copias ni áreas y no fallaría nada.`);
    }
  } finally {
    await ctx.close();
  }
});

test.after(async () => { await browser.close(); server.close(); });
