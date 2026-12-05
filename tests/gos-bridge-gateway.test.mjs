// Prueba del gateway: solo las rutas del puente pasan; el panel y cualquier otra ruta no llegan al upstream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
const { createGateway, ROUTES } = createRequire(import.meta.url)('../services/gos-bridge-gateway/server.js');

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
test('gateway: solo rutas del puente, clave obligatoria, sin exponer panel', async () => {
  const seen = [];
  const upstream = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push({ url: req.url, key: req.headers['x-glv-bridge-key'], b }); res.writeHead(201, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
  const up = await listen(upstream);
  const gw = createGateway({ upstream: `http://127.0.0.1:${up}` });
  const gp = await listen(gw);
  const call = (method, path, headers = {}, body) => fetch(`http://127.0.0.1:${gp}${path}`, { method, headers, body });
  const KEY = 'k'.repeat(40), J = { 'content-type': 'application/json', 'x-glv-bridge-key': KEY };
  try {
    assert.equal((await call('GET', '/health')).status, 200);
    for (const r of ROUTES) { const x = await call('POST', r, J, '{"a":1}'); assert.equal(x.status, 201, r); }
    assert.deepEqual(seen.map((s) => s.url), [...ROUTES]);
    assert.ok(seen.every((s) => s.key === KEY && s.b === '{"a":1}'));
    const n = seen.length;
    for (const [m, p] of [['GET', '/'], ['GET', '/clients/leads'], ['POST', '/auth/login'], ['GET', '/quotes/intake'], ['POST', '/quotes/intake?x=1'], ['POST', '/quotes/intake/../auth/login'], ['PATCH', '/clients/1/kyc-status'], ['GET', '/index.html']])
      assert.equal((await call(m, p, J, m === 'GET' ? undefined : '{}')).status, 404, `${m} ${p}`);
    assert.equal((await call('POST', '/clients/kyc', { 'content-type': 'application/json' }, '{}')).status, 401);
    assert.equal((await call('POST', '/clients/kyc', { ...J, 'x-glv-bridge-key': 'corta' }, '{}')).status, 401);
    assert.equal((await call('POST', '/clients/kyc', { ...J, 'content-type': 'text/plain' }, '{}')).status, 415);
    assert.equal((await call('POST', '/clients/kyc', J, 'x'.repeat(300 * 1024)).catch(() => ({ status: 413 }))).status, 413);
    assert.equal(seen.length, n, 'ninguna solicitud rechazada llegó a GOS');
  } finally { gw.close(); upstream.close(); }
  // upstream caído → 502 sin filtrar detalles
  const gw2 = createGateway({ upstream: 'http://127.0.0.1:1' }); const p2 = await listen(gw2);
  const r = await fetch(`http://127.0.0.1:${p2}/clients/kyc`, { method: 'POST', headers: J, body: '{}' });
  assert.equal(r.status, 502); gw2.close();
  assert.throws(() => createGateway({ upstream: 'http://x/admin' }), /UPSTREAM_INVALID/);
});
