// PWA browser regression (Chromium headless over CDP; no extra dependencies).
// Run: node tests/pwa-browser.test.mjs   (CHROME_BIN overrides the browser path)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromeBin = process.env.CHROME_BIN || ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(existsSync);
if (!chromeBin) { console.error('SKIP: no Chromium/Chrome found'); process.exit(2); }

const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !existsSync(f) || p.includes('/glv-connect/')) { res.writeHead(404); return res.end(); }
  const ext = path.extname(f);
  res.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[ext] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = spawn(chromeBin, ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0',
  `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'pwa-'))}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let buf = ''; setTimeout(() => rej(new Error('chrome start timeout')), 15000);
  chrome.stderr.on('data', d => { buf += d; const m = buf.match(/ws:\/\/\S+/); if (m) res(m[0]); });
});
const base = wsUrl.replace(/^ws:\/\/([^/]+)\/.*/, 'http://$1');

async function newPage() {
  const t = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  return { send, evaluate, close: () => { ws.close(); } };
}

async function open(url, { w = 1280, h = 800, mobile = false, ua, touch = 0, standalone = false } = {}) {
  const p = await newPage();
  await p.send('Page.enable');
  await p.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  if (ua) await p.send('Emulation.setUserAgentOverride', { userAgent: ua });
  await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'display-mode', value: standalone ? 'standalone' : 'browser' }] });
  // Chromium fires a real beforeinstallprompt on localhost: swallow trusted ones so scenarios are deterministic;
  // standalone is simulated by overriding matchMedia (display-mode emulation is not honoured by matchMedia).
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator,'maxTouchPoints',{get:()=>${touch}});
    window.addEventListener('beforeinstallprompt',e=>{if(e.isTrusted)e.stopImmediatePropagation()},true);
    ${standalone ? "const _mm=window.matchMedia.bind(window);window.matchMedia=q=>{const m=_mm(q);return /display-mode:\\s*standalone/.test(q)?new Proxy(m,{get:(o,k)=>k==='matches'?true:(typeof o[k]==='function'?o[k].bind(o):o[k])}):m};" : ''}` });
  await p.send('Page.navigate', { url: origin + url });
  await new Promise(r => setTimeout(r, 1500));
  return p;
}
const fire = `(()=>{window.__prompted=0;const e=new Event('beforeinstallprompt',{cancelable:true});e.prompt=()=>{window.__prompted++;return Promise.resolve()};e.userChoice=new Promise(()=>{});window.dispatchEvent(e);})()`;
const visible = sel => `(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0})()`;
// Full-screen blockers that are visible: fixed/absolute elements covering >=90% of the viewport.
const overlays = `(()=>[...document.querySelectorAll('body *')].filter(e=>{const s=getComputedStyle(e);if(!['fixed','absolute'].includes(s.position)||s.display==='none'||s.visibility==='hidden'||+s.opacity===0)return false;const r=e.getBoundingClientRect();return r.width>=innerWidth*.9&&r.height>=innerHeight*.9}).map(e=>(e.id||e.className||e.tagName)+''))()`;

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  ipados: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
};
const results = [];
async function scenario(name, fn) {
  try { await fn(); results.push([name, 'PASS']); console.log('  PASS', name); }
  catch (e) { results.push([name, 'FAIL', e.message]); console.log('  FAIL', name, '-', e.message); }
}
const ok = (c, m) => { if (!c) throw new Error(m); };

await scenario('P1 desktop: nav install button visible and uses native prompt on click', async () => {
  const p = await open('/'); await p.evaluate(fire);
  ok(await p.evaluate(visible('#pwa-install-nav-btn')), 'desktop button not visible');
  await p.evaluate(`document.getElementById('pwa-install-nav-btn').click()`);
  ok(await p.evaluate('window.__prompted') === 1, 'prompt() not called on explicit click');
  p.close();
});
await scenario('P2 mobile: install button inside the mobile menu with native prompt', async () => {
  const p = await open('/', { w: 390, h: 800, mobile: true, touch: 5 }); await p.evaluate(fire);
  await p.evaluate(`document.getElementById('navHamburger').click()`);
  ok(await p.evaluate(visible('#mobInstallBtn')), 'mobile menu button not visible');
  await p.evaluate(`document.getElementById('mobInstallBtn').click()`);
  ok(await p.evaluate('window.__prompted') === 1, 'prompt() not called from mobile menu');
  p.close();
});
await scenario('P3 desktop without beforeinstallprompt: brief non-blocking guide available', async () => {
  const p = await open('/');
  ok(await p.evaluate(visible('#pwa-install-nav-btn')), 'no install control/guide when beforeinstallprompt is absent');
  p.close();
});
for (const [k, opts] of [['iphone', { w: 390, h: 800, mobile: true, touch: 5 }], ['ipad', { w: 820, h: 1180, mobile: true, touch: 5 }], ['ipados', { w: 1280, h: 800, touch: 5 }]]) {
  await scenario(`P4 Safari ${k}: install instructions reachable and non-blocking`, async () => {
    const p = await open('/', { ...opts, ua: UA[k] });
    await p.evaluate(`(()=>{const h=document.getElementById('navHamburger');if(h&&getComputedStyle(h).display!=='none')h.click()})()`);
    // Entry: the mobile-menu button when the hamburger is shown (<=768px), else the visible navbar button.
    const entry = (await p.evaluate(visible('#mobIOSBtn'))) ? '#mobIOSBtn' : '#pwa-install-nav-btn';
    ok(await p.evaluate(visible(entry)), 'install entry not available');
    await p.evaluate(`document.querySelector('${entry}').click()`);
    ok(await p.evaluate(`getComputedStyle(document.querySelector('.guide-ios')).display!=='none'`), 'Safari steps not shown');
    ok(await p.evaluate(visible('.ios-guide-dialog')), 'iOS instructions not shown');
    const o = await p.evaluate(overlays); ok(!o.some(x => /ios-?guide/i.test(x)), 'iOS guide is a full-screen overlay: ' + o);
    await p.evaluate(`document.getElementById('iosGuideClose').click()`);
    ok(!(await p.evaluate(visible('.ios-guide-dialog'))), 'guide not closable');
    p.close();
  });
}
await scenario('P4b Safari iPhone con beforeinstallprompt sintético: prompt() nativo y sin guía', async () => {
  const p = await open('/', { w: 390, h: 800, mobile: true, touch: 5, ua: UA.iphone }); await p.evaluate(fire);
  await p.evaluate(`document.getElementById('navHamburger').click()`);
  ok(await p.evaluate(visible('#mobIOSBtn')), '#mobIOSBtn not visible on iPhone');
  await p.evaluate(`document.getElementById('mobIOSBtn').click()`);
  ok(await p.evaluate('window.__prompted') === 1, 'prompt() not called once from #mobIOSBtn');
  ok(!(await p.evaluate(visible('.ios-guide-dialog'))), 'guide shown although native prompt was available');
  p.close();
});
await scenario('P5 installed (standalone): all install controls hidden', async () => {
  for (const o of [{}, { w: 390, h: 800, mobile: true, touch: 5 }]) {
    const p = await open('/', { ...o, standalone: true }); await p.evaluate(fire);
    ok(!(await p.evaluate(visible('#pwa-install-nav-btn'))), 'nav button visible when installed');
    ok(!(await p.evaluate(visible('#mobInstallBtn'))) && !(await p.evaluate(visible('#mobIOSBtn'))), 'mobile install control visible when installed');
    p.close();
  }
});
for (const page of ['/', '/registro-clientes.html']) {
  await scenario(`P6 ${page}: no full-screen PWA modal/overlay at load`, async () => {
    for (const o of [{}, { w: 390, h: 800, mobile: true, touch: 5 }]) {
      const p = await open(page, o); await p.evaluate(fire);
      const found = (await p.evaluate(overlays)).filter(x => /pwa|ios-?guide|install/i.test(x));
      ok(found.length === 0, 'overlay found: ' + found); p.close();
    }
  });
}
await scenario('P7 registro-clientes.html has no PWA install UI nor inset:0 cover', async () => {
  const src = readFileSync(path.join(root, 'registro-clientes.html'), 'utf8');
  ok(!/ios-guide|beforeinstallprompt|pwa-install/i.test(src), 'PWA UI present');
  ok(!/position:\s*fixed[^}]*inset:\s*0/i.test(src), 'fixed inset:0 cover present');
});

chrome.kill(); server.close();
const failed = results.filter(r => r[1] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} browser scenarios passed`);
process.exit(failed.length ? 1 : 0);
