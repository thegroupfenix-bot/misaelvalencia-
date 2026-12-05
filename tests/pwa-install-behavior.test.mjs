// PWA install behavior — runs the REAL inline install script of index.html in a simulated DOM (node:vm).
// The DOM mirrors the current markup: static #pwa-install-nav-btn, #mobInstallBtn inside #mob-pwa-slot,
// and an in-flow #pwaGuide (generic / iOS steps) toggled with the `hidden` attribute (no dynamic hints).
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const pwaScript = scripts.find(s => s.includes('GLV PWA Install'));
assert.ok(pwaScript, 'PWA install script must exist in index.html');

const UA = {
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
  ipados: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
};
const platforms = {
  desktop: { ua: UA.desktop },
  iphone: { ua: UA.iphone, platform: 'iPhone', touch: 5 },
  'iPadOS MacIntel': { ua: UA.ipados, platform: 'MacIntel', touch: 5 },
};

function makeEnv({ ua, platform = 'Win32', touch = 0, standalone = false, iosStandalone = false }) {
  const byId = new Map(); const docListeners = []; const winListeners = {}; const timers = [];
  const mk = (id, hidden = false) => {
    const el = {
      id, hidden, listeners: {}, attrs: {}, _classes: new Set(), style: {},
      classList: { add: c => el._classes.add(c), remove: c => el._classes.delete(c), contains: c => el._classes.has(c) },
      setAttribute(k, v) { el.attrs[k] = v; },
      addEventListener(t, f) { (el.listeners[t] ||= []).push(f); },
      contains: n => n === el,
      click() { (el.listeners.click || []).slice().forEach(f => f({ target: el })); },
    };
    byId.set(id, el); return el;
  };
  const navBtn = mk('pwa-install-nav-btn'), mobBtn = mk('mobInstallBtn'), mobSlot = mk('mob-pwa-slot');
  const guide = mk('pwaGuide', true), guideIOS = mk('pwaGuideIOS', true), guideGeneric = mk('pwaGuideGeneric', true);
  const ham = mk('navHamburger'), menu = mk('mobMenuOverlay'), mobClose = mk('mobMenuClose'), iosClose = mk('iosGuideClose');
  mobSlot.contains = n => n === mobSlot || n === mobBtn;
  menu.contains = n => n === menu || n === mobBtn || n === mobClose;
  const document = {
    body: { style: {} },
    getElementById: id => byId.get(id) || null,
    addEventListener(t, f) { docListeners.push({ t, f }); },
  };
  const win = {
    matchMedia: () => ({ matches: standalone }),
    addEventListener(t, f) { (winListeners[t] ||= []).push(f); },
    navigator: { userAgent: ua, platform, maxTouchPoints: touch, standalone: iosStandalone, serviceWorker: { register: () => ({ catch() {} }) } },
  };
  win.window = win;
  const ctx = vm.createContext({ window: win, document, navigator: win.navigator, console, setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout() {} });
  vm.runInContext(pwaScript, ctx);
  return {
    navBtn, mobBtn, mobSlot, guide, guideIOS, guideGeneric, ham, menu, mobClose, iosClose, document, docListeners, timers,
    fire: (t, ev = {}) => (winListeners[t] || []).forEach(f => f(ev)),
    hasHandler: t => (winListeners[t] || []).length > 0,
    key: k => docListeners.filter(l => l.t === 'keydown').forEach(l => l.f({ key: k })),
    outsideClick: () => docListeners.filter(l => l.t === 'click').forEach(l => l.f({ target: document.body })),
    controlsHidden: () => navBtn.hidden && mobBtn.hidden && mobSlot.hidden,
    controlsVisible: () => !navBtn.hidden && !mobBtn.hidden && !mobSlot.hidden,
  };
}
const settle = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
const fakePrompt = (outcome) => ({ prompted: 0, prompt() { this.prompted++; }, userChoice: Promise.resolve({ outcome }), preventDefault() {} });
const assertInstalled = (e, label) => {
  assert.ok(e.controlsHidden(), `${label}: desktop + mobile controls hidden`);
  assert.equal(e.guide.hidden, true, `${label}: guide closed`);
};

// 1. appinstalled: controls hidden, guide closed, later clicks open nothing
for (const [name, cfg] of Object.entries(platforms)) {
  const e = makeEnv(cfg);
  assert.ok(e.hasHandler('appinstalled'), `${name}: appinstalled registered`);
  assert.ok(e.controlsVisible(), `${name}: controls visible before install`);
  e.fire('appinstalled');
  assertInstalled(e, `${name} appinstalled`);
  e.navBtn.click(); e.mobBtn.click();
  assert.equal(e.guide.hidden, true, `${name}: clicks after install open no guide`);
  console.log(`  PASS 1 ${name}: appinstalled hides controls`);
}

// 2. guide open (no native prompt) is closed by appinstalled
for (const [name, cfg] of Object.entries(platforms)) {
  const e = makeEnv(cfg);
  e.navBtn.click();
  assert.equal(e.guide.hidden, false, `${name}: guide opens on click`);
  e.fire('appinstalled');
  assertInstalled(e, `${name} guide-open appinstalled`);
  console.log(`  PASS 2 ${name}: open guide closed on appinstalled`);
}

// 3. already standalone (display-mode or iOS navigator.standalone): controls hidden, events do not restore them
for (const [name, cfg] of Object.entries(platforms)) {
  for (const mode of [{ standalone: true }, { iosStandalone: true }]) {
    const e = makeEnv({ ...cfg, ...mode });
    assertInstalled(e, `${name} standalone`);
    e.fire('beforeinstallprompt', fakePrompt('accepted'));
    e.navBtn.click(); e.mobBtn.click();
    assertInstalled(e, `${name} standalone after events`);
  }
  console.log(`  PASS 3 ${name}: standalone start is clean`);
}

// 4. desktop: visible buttons, guide without event (generic, non-blocking), native prompt on explicit click only
{
  const e = makeEnv(platforms.desktop);
  assert.ok(e.controlsVisible(), 'desktop button + mobile-menu button present');
  e.navBtn.click();
  assert.equal(e.guide.hidden, false);
  assert.equal(e.guideGeneric.hidden, false, 'generic guide without native prompt');
  assert.equal(e.guideIOS.hidden, true, 'no Safari steps on desktop Chrome');
  assert.equal(e.document.body.style.overflow, undefined, 'no scroll lock');
  e.iosClose.click(); assert.equal(e.guide.hidden, true, 'guide closable');
  e.navBtn.click(); e.key('Escape'); assert.equal(e.guide.hidden, true, 'Escape closes guide');
  // beforeinstallprompt is deferred: nothing is prompted until explicit click
  const p = fakePrompt('dismissed'); e.fire('beforeinstallprompt', p);
  assert.equal(p.prompted, 0, 'no automatic prompt');
  e.navBtn.click(); assert.equal(p.prompted, 1, 'native prompt on explicit click');
  assert.equal(e.guide.hidden, true, 'no guide while prompt is shown');
  await settle();
  assert.equal(e.guide.hidden, false, 'guide after dismissed prompt');
  assert.ok(!e.navBtn.hidden, 'button stays after rejection');
  e.iosClose.click();
  // consumed event: next click shows the guide, not a second prompt
  e.navBtn.click(); assert.equal(p.prompted, 1, 'prompt event used only once'); assert.equal(e.guide.hidden, false);
  // accepted via mobile button → installed UI
  const p2 = fakePrompt('accepted'); e.fire('beforeinstallprompt', p2);
  e.mobBtn.click(); assert.equal(p2.prompted, 1); await settle();
  assertInstalled(e, 'desktop accepted via mobile button');
  console.log('  PASS 4 desktop: buttons, guide, native prompt, reject/consume, accept');
}

// 5. iPhone / iPad / iPadOS desktop mode: Safari instructions
for (const name of ['iphone', 'iPadOS MacIntel']) {
  const e = makeEnv(platforms[name]);
  e.navBtn.click();
  assert.equal(e.guide.hidden, false, `${name}: guide shown`);
  assert.equal(e.guideIOS.hidden, false, `${name}: Safari steps shown`);
  assert.equal(e.guideGeneric.hidden, true, `${name}: no Chrome message`);
  e.iosClose.click();
  e.mobBtn.click(); assert.equal(e.guideIOS.hidden, false, `${name}: Safari steps from mobile menu`);
  console.log(`  PASS 5 ${name}: Safari guide, non-blocking`);
}
{
  // Safari steps text in the markup
  const g = html.slice(html.indexOf('id="pwaGuide"'), html.indexOf('<!-- ─── HERO'));
  assert.ok(/Safari/.test(g) && /Compartir/.test(g) && /Agregar a pantalla de inicio/.test(g), 'Safari instructions in markup');
  console.log('  PASS 5 markup: Safari Compartir → Agregar a pantalla de inicio');
}

// 6. mobile menu: toggle, close button, Escape, outside click; install button reachable and closes menu; no scroll lock
for (const [name, cfg] of Object.entries(platforms)) {
  const e = makeEnv(cfg);
  const open = () => e.menu._classes.has('open');
  assert.ok(!open(), `${name}: closed initially`);
  e.ham.click(); assert.ok(open() && e.ham.attrs['aria-expanded'] === 'true', `${name}: hamburger opens`);
  assert.equal(e.document.body.style.overflow, undefined, `${name}: no scroll lock`);
  e.ham.click(); assert.ok(!open() && e.ham.attrs['aria-expanded'] === 'false', `${name}: toggles closed`);
  e.ham.click(); e.mobClose.click(); assert.ok(!open(), `${name}: close button`);
  e.ham.click(); e.key('Escape'); assert.ok(!open(), `${name}: Escape`);
  e.ham.click(); e.outsideClick(); assert.ok(!open(), `${name}: outside click`);
  e.ham.click(); e.mobBtn.click();
  assert.ok(!open(), `${name}: menu closes after pressing the install button`);
  assert.equal(e.guide.hidden, false, `${name}: guide opened from menu`);
  console.log(`  PASS 6 ${name}: mobile menu open/close and install access`);
}

// 7. static: no fullscreen install modal / overlay / backdrop / scroll lock in every page with install UI or forms
const pages = ['index.html', 'cotizacion.html', 'registro-proveedores.html', 'registro-clientes.html', 'estructura-corporativa.html', 'portal-clientes.html'];
for (const f of pages) {
  const src = read(f);
  const inline = [...src.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  assert.ok(!/<dialog|showModal\(|aria-modal\s*=\s*["']?true|role\s*=\s*["']?(?:alert)?dialog|iosGuideBackdrop|pwa-install-banner/i.test(src), `${f}: no modal/backdrop markers`);
  const css = [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const body = rule[2], sel = rule[1].trim();
    const fixed = /position\s*:\s*fixed/.test(body);
    assert.ok(!(fixed && /inset\s*:\s*0\s*;?/.test(body)), `${f}: fixed inset:0 "${sel}"`);
    assert.ok(!(fixed && /top\s*:\s*0/.test(body) && /left\s*:\s*0/.test(body) && /(?:width\s*:\s*100(?:vw|%)|right\s*:\s*0)/.test(body) && /(?:height\s*:\s*100(?:vh|%)|bottom\s*:\s*0)/.test(body)), `${f}: fixed full-screen cover "${sel}"`);
    assert.ok(!(fixed && /background[^;]*rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0?\.[4-9]\d*\)/.test(body)), `${f}: fixed dark backdrop "${sel}"`);
    if (/pwa-guide|mob-menu-overlay|nav-pwa|mob-pwa/.test(sel)) assert.ok(!/100vw|100vh|100dvh\s*;/.test(body.replace(/calc\([^)]*\)/g, '')), `${f}: install/menu rule "${sel}" is not full-viewport`);
  }
  assert.ok(!/document\.body\.style\.overflow\s*=\s*['"]hidden/.test(inline), `${f}: no body scroll lock`);
  console.log(`  PASS 7 ${f}: no fullscreen install modal/overlay`);
}

// 8. pages with install UI keep the same contract (button, in-flow guide, deferred prompt, installed cleanup, Safari text)
for (const f of ['index.html', 'cotizacion.html', 'estructura-corporativa.html']) {
  const src = read(f);
  for (const needle of ['pwa-install-nav-btn', 'mobInstallBtn', 'pwaGuide', 'beforeinstallprompt', 'appinstalled', 'Safari']) assert.ok(src.includes(needle), `${f}: ${needle}`);
  assert.ok(/\.pwa-guide\s*\{[^}]*position\s*:\s*relative/.test(src) || !/\.pwa-guide\s*\{[^}]*position\s*:\s*fixed/.test(src), `${f}: guide is in flow`);
  console.log(`  PASS 8 ${f}: install contract present`);
}
// registro-proveedores / registro-clientes carry no install UI of their own: they must not add install overlays (covered by 7)
console.log('\n✅ PWA install behavior tests passed');
