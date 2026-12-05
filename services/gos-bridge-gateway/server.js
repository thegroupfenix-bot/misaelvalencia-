'use strict';
// Gateway mínimo para staging: expone por HTTPS SOLO las rutas del puente autenticado de GOS.
// No tiene lógica de negocio ni guarda claves: reenvía el encabezado X-GLV-Bridge-Key tal cual y GOS valida la clave.
// Cualquier otra ruta/método (panel, /auth, /clients/leads, etc.) responde 404 sin llegar a GOS.
const http = require('node:http');

const ROUTES = new Set(['/quotes/intake', '/clients/kyc', '/suppliers/intake']);
const MAX_BODY = 256 * 1024;
const KEY_MIN = 32;

function createGateway({ upstream, timeoutMs = 15000 }) {
  const target = new URL(upstream);
  if (!/^https?:$/.test(target.protocol) || target.pathname !== '/' || target.search || target.username) throw new Error('UPSTREAM_INVALID');
  const lib = target.protocol === 'https:' ? require('node:https') : http;
  const reply = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  return http.createServer((req, res) => {
    const path = (req.url || '').split('?')[0];
    if (req.method === 'GET' && path === '/health') return reply(res, 200, { ok: true, service: 'gos-bridge-gateway' });
    if (!ROUTES.has(path) || req.method !== 'POST' || (req.url || '').includes('?')) return reply(res, 404, { error: 'not_found' });
    const key = req.headers['x-glv-bridge-key'];
    if (typeof key !== 'string' || key.length < KEY_MIN) return reply(res, 401, { error: 'bridge_key_required' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reply(res, 415, { error: 'json_required' });
    const chunks = []; let size = 0; let aborted = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { aborted = true; reply(res, 413, { error: 'too_large' }); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (aborted) return;
      const body = Buffer.concat(chunks);
      const headers = { 'content-type': 'application/json', 'content-length': body.length, 'x-glv-bridge-key': key };
      if (req.headers['x-forwarded-for']) headers['x-forwarded-for'] = req.headers['x-forwarded-for'];
      const up = lib.request({ hostname: target.hostname, port: target.port || undefined, path, method: 'POST', headers, timeout: timeoutMs }, (ur) => {
        const out = []; ur.on('data', (c) => out.push(c));
        ur.on('end', () => { res.writeHead(ur.statusCode, { 'content-type': ur.headers['content-type'] || 'application/json', 'cache-control': 'no-store' }); res.end(Buffer.concat(out)); });
      });
      up.on('timeout', () => up.destroy(new Error('timeout')));
      up.on('error', () => { if (!res.headersSent) reply(res, 502, { error: 'upstream_unavailable' }); });
      up.end(body);
    });
  });
}
module.exports = { createGateway, ROUTES };

if (require.main === module) {
  const upstream = process.env.GOS_UPSTREAM_URL;
  if (!upstream) { console.error('GOS_UPSTREAM_URL requerido (URL privada de GOS, solo origen)'); process.exit(1); }
  createGateway({ upstream }).listen(Number(process.env.PORT || 8080), () => console.log('gos-bridge-gateway listo'));
}
