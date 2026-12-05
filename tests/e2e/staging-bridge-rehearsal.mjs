// Ensayo remoto controlado (staging): UNA cotización ficticia y su reintento a través del gateway HTTPS limitado.
// Uso: GOS_GATEWAY_URL=https://<gateway-staging> GLV_GOS_BRIDGE_SECRET=<clave de staging> node tests/e2e/staging-bridge-rehearsal.mjs
// Rechaza hosts de producción y no imprime la clave. Una sola solicitud + un reintento; nunca en bucle.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const base = process.env.GOS_GATEWAY_URL, key = process.env.GLV_GOS_BRIDGE_SECRET;
if (!base || !key) { console.error('BLOQUEADO: faltan GOS_GATEWAY_URL y/o GLV_GOS_BRIDGE_SECRET (staging).'); process.exit(2); }
const u = new URL(base);
if (u.protocol !== 'https:' || /glvservicesexp\.com$/.test(u.hostname) || key.length < 32) { console.error('RECHAZADO: se exige HTTPS, host que no sea de producción y clave >= 32.'); process.exit(2); }
const seq = Number(process.env.REHEARSAL_SEQ || 900000 + Math.floor(Math.random() * 90000));
const body = JSON.stringify({ glv_code: `GLV-COT-${new Date().getUTCFullYear()}-${String(seq).padStart(6, '0')}`, retry_id: crypto.randomUUID(), kind: 'quote', source: 'ensayo-staging', empresa: 'PRUEBA TÉCNICA Empresa Ficticia SA', email: 'prueba@example.invalid', contacto: 'Persona Ficticia', tel: '', pais: 'Colombia', destino: 'Puerto Ficticio', producto: 'Producto ficticio', cantidad: '1', resumen: 'Ensayo controlado', utm: {}, form: { gn_n: 'Persona Ficticia' } });
const send = async (path, k = key) => { const r = await fetch(u.origin + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-glv-bridge-key': k }, body }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const panel = await fetch(u.origin + '/clients/leads'); assert.equal(panel.status, 404, 'el panel/API interna no debe ser alcanzable por el gateway');
assert.ok([401, 403].includes((await send('/quotes/intake', 'x'.repeat(40))).status), 'clave incorrecta debe rechazarse');
const a = await send('/quotes/intake'); assert.equal(a.status, 201, JSON.stringify(a.body));
const b = await send('/quotes/intake'); assert.equal(b.status, 200); assert.equal(b.body.duplicate, true);
console.log('OK', JSON.stringify({ host: u.hostname, glv: JSON.parse(body).glv_code, creado: 201, reintento: 'duplicate' }));
