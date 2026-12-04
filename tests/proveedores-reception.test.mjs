// Recepción de proveedores (supplier/service/other): Code.gs REAL en vm, datos sintéticos aislados, 100 iteraciones por paso.
// Google (hoja, MailApp, UrlFetchApp) simulado: NO es una prueba con servicios reales.
// Run: node tests/proveedores-reception.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { backend, FIELDS } from './helpers/glv-forms-backend.mjs';

const N = 100, KINDS = ['supplier', 'service', 'other'], results = [];
const otp = (b, to) => [...b.mails].reverse().find((m) => m.to === to && /código de verificación/i.test(m.subject)).body.match(/es: (\d{6})/)[1];
const verify = (b, p, code) => b.submit({ ...p, action: 'verify', verificationCode: code, attemptId: crypto.randomUUID() });
const row = (b) => b.sheets.Proveedores.rows[b.sheets.Proveedores.rows.length - 1];
const setCell = (b, r, c, v) => b.sheets.Proveedores.getRange(r, c).setValue(v);
const ENABLED = { GLV_GOS_BRIDGE: 'ENABLED', GLV_GOS_LIVE_APPROVED: 'YES', GLV_GOS_URL: 'https://gos-test.example.invalid', GLV_GOS_ALLOWED_HOST: 'gos-test.example.invalid', GLV_GOS_BRIDGE_SECRET: 'x'.repeat(40) };

/** Ejecuta fn N veces, cada una con un backend (hoja, correo) nuevo y aislado. */
function step(name, opts, fn) {
  let ok = 0, b;
  for (let i = 0; i < N; i++) {
    b = backend(typeof opts === 'function' ? opts() : opts);
    const kind = KINDS[i % 3];
    fn(b, kind, i);
    ok++;
  }
  results.push([name, N, ok]); console.log(`  PASS ${name}: ${ok}/${N}`);
}
const start = (b, kind, i) => { const f = FIELDS[kind](i); const p = b.request(kind, f); return { f, p, email: p.email }; };

step('1 recepción: solicitud guardada PENDIENTE, sin GLV ni avisos internos', {}, (b, kind, i) => {
  const { p, email } = start(b, kind, i);
  const r = b.submit(p);
  assert.equal(r.ok, true); assert.equal(r.state, 'PENDIENTE'); assert.equal(r.code, undefined);
  const w = row(b);
  assert.equal(w[0], ''); assert.equal(w[15], 'PENDIENTE'); assert.equal(w[1], kind);
  assert.ok(b.mails.filter((m) => m.to === email).length === 1 && b.mails.every((m) => /verificación/.test(m.subject)));
});
step('2 código inválido: no confirma ni asigna GLV', {}, (b, kind, i) => {
  const { p } = start(b, kind, i); b.submit(p);
  const r = verify(b, p, '000000'); assert.equal(r.error, 'INVALID_CODE');
  assert.equal(row(b)[0], ''); assert.equal(row(b)[15], 'PENDIENTE');
});
step('3 código correcto: GLV PRV, VERIFICADO y 3 correos', {}, (b, kind, i) => {
  const { p, email } = start(b, kind, i); b.submit(p);
  const r = verify(b, p, otp(b, email));
  assert.equal(r.ok, true); assert.equal(r.state, 'VERIFICADO'); assert.match(r.code, /^GLV-PRV-\d{4}-\d{6}$/); assert.equal(r.mailStatus, 'SENT');
  assert.equal(b.mails.length, 4); assert.equal(row(b)[8], 'SENT');
});
step('4 doble clic/reintento: mismo GLV, una fila, sin correos nuevos', {}, (b, kind, i) => {
  const { p, email } = start(b, kind, i); b.submit(p); b.submit(p);
  assert.equal(b.mails.length, 1, 'el reenvío del mismo registro no repite el código');
  const code = otp(b, email), r1 = verify(b, p, code), r2 = verify(b, p, code), r3 = b.submit(p);
  assert.equal(r1.code, r2.code); assert.equal(r3.code, r1.code);
  assert.equal(b.sheets.Proveedores.rows.length, 2); assert.equal(b.mails.length, 4);
});
step('5 correo interno fallido: GLV conservado, estado REVIEW visible, sin reenvío ciego', () => ({ failMail: (m) => /contabilidad/.test(m.to) }), (b, kind, i) => {
  const { p, email } = start(b, kind, i); b.submit(p);
  const r = verify(b, p, otp(b, email));
  assert.equal(r.error, 'DELIVERY_REVIEW'); assert.match(r.code, /^GLV-PRV-/);
  assert.equal(row(b)[8], 'REVIEW');
  const rep = b.ctx.pendingRegistrationsReport(); assert.equal(rep.pending, 1); assert.equal(rep.items[0].delivery, 'REVIEW');
  assert.ok(!JSON.stringify(rep).includes('example.invalid'), 'el reporte no contiene datos personales');
  const again = b.submit(p); assert.equal(again.error, 'DELIVERY_REVIEW'); assert.equal(b.mails.length, 1, 'no se reenvía ciegamente');
});
step('6 transporte del código caído y recuperación', {}, (_unused, kind, i) => {
  // El interruptor de fallo es propio de cada iteración, por eso se construye aquí su backend.
  const s = { fail: true }; const bb = backend({ failMail: () => s.fail });
  const { p, email } = start(bb, kind, i);
  assert.equal(bb.submit(p).error, 'VERIFICATION_MAIL'); assert.equal(row(bb)[15], 'PENDIENTE'); assert.equal(row(bb)[0], '');
  s.fail = false; setCell(bb, 2, 20, 0); // transcurre la espera de 60 s
  const r = bb.submit(p); assert.equal(r.state, 'PENDIENTE', 'reintentar el mismo registro reenvía el código');
  const done = verify(bb, p, otp(bb, email)); assert.equal(done.ok, true); assert.equal(bb.sheets.Proveedores.rows.length, 2);
});
step('7 código vencido: CODE_EXPIRED y recuperación con reenvío', {}, (b, kind, i) => {
  const { p, email } = start(b, kind, i); b.submit(p);
  const old = otp(b, email); setCell(b, b.sheets.Proveedores.rows.length, 18, new Date(Date.now() - 1000).toISOString());
  assert.equal(verify(b, p, old).error, 'CODE_EXPIRED');
  setCell(b, b.sheets.Proveedores.rows.length, 20, 0);
  assert.equal(b.submit({ ...p, action: 'resend' }).state, 'PENDIENTE');
  assert.equal(verify(b, p, otp(b, email)).ok, true);
});
step('8 puente GOS: envío autenticado, un solo registro por reintento, estado PENDING si falla y recuperación', () => ({ props: ENABLED, fetchImpl: (u, o, n) => ({ getResponseCode: () => (n === 1 ? 503 : 201), getContentText: () => JSON.stringify({ ok: true, glv_code: JSON.parse(o.payload).glv_code, id: 7 }) }) }), (b, kind, i) => {
  const { p, email } = start(b, kind, i); b.submit(p);
  const r = verify(b, p, otp(b, email));
  assert.equal(r.ok, true, 'el fallo de GOS no bloquea la confirmación');
  assert.equal(row(b)[24], 'PENDING'); assert.equal(b.fetches.length, 1);
  const out = b.ctx.retryPendingGOS_(); assert.equal(out.processed, 1);
  assert.equal(row(b)[24], 'SENT'); assert.equal(b.fetches.length, 2);
  verify(b, p, otp(b, email)); assert.equal(b.fetches.length, 2, 'SENT no se reenvía');
  const c = b.fetches[1]; assert.equal(c.url, 'https://gos-test.example.invalid/suppliers/intake'); assert.equal(c.options.followRedirects, false);
  assert.equal(c.options.headers['X-GLV-Bridge-Key'], ENABLED.GLV_GOS_BRIDGE_SECRET);
  assert.equal(b.fetches[0].options.payload, c.options.payload, 'cuerpo idéntico en cada reintento');
  const body = JSON.parse(c.options.payload); assert.equal(body.glv_code, r.code); assert.equal(body.retry_id, p.retryId); assert.equal(body.kind, kind);
  assert.ok(!c.options.payload.includes(ENABLED.GLV_GOS_BRIDGE_SECRET) && !c.options.payload.includes(otp(b, email)), 'sin secreto ni código en el cuerpo');
  assert.ok(!JSON.stringify(b.sheets['Registro de envíos'].rows).includes(ENABLED.GLV_GOS_BRIDGE_SECRET));
});
step('9 puente GOS cerrado por defecto: sin credencial o apagado, ninguna llamada', () => ({ props: { ...ENABLED, GLV_GOS_BRIDGE_SECRET: 'corta' } }), (b, kind, i) => {
  const { p, email } = start(b, kind, i); b.submit(p);
  assert.equal(verify(b, p, otp(b, email)).ok, true); assert.equal(b.fetches.length, 0);
});

const bad = results.filter(([, n, ok]) => n !== ok);
console.log(`TOTAL pasos=${results.length} iteraciones=${results.reduce((a, r) => a + r[1], 0)} aprobadas=${results.reduce((a, r) => a + r[2], 0)} fallidas=${bad.length}`);
