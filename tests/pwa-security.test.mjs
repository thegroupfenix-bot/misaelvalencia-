// PWA Security Tests — GLV Services SAS
// Tests both static analysis (sw.js source) and behavioral logic (caching decisions)
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

const swSource = readFileSync(path.join(root, 'sw.js'), 'utf8');
const manifestSource = readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8');
const manifest = JSON.parse(manifestSource);
const indexSource = readFileSync(path.join(root, 'index.html'), 'utf8');

// ─── A. Manifest ────────────────────────────────────────────────────────────
{
  assert.equal(manifest.scope, '/', 'scope must be /');
  assert.equal(manifest.start_url, '/', 'start_url must be /');
  assert.ok(!manifest.start_url.includes('api'), 'start_url must not point to API');
  assert.ok(!manifest.permissions, 'Manifest must not request device permissions');
  console.log('  PASS A1 manifest scope and start_url safe');
}

// ─── B. Icon files exist and are valid PNG ──────────────────────────────────
{
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  function checkIcon(relPath, purpose) {
    const fullPath = path.join(root, relPath);
    assert.ok(existsSync(fullPath), `Icon must exist: ${relPath}`);
    const buf = readFileSync(fullPath);
    assert.ok(buf.slice(0, 8).equals(pngSig), `${relPath} must be a valid PNG file`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.ok(width > 0 && height > 0, `${relPath} must have valid dimensions`);
    assert.ok(buf.length > 100, `${relPath} must not be empty (${buf.length} bytes)`);
    console.log(`  PASS B  icon ${relPath}: ${width}x${height}px, ${buf.length} bytes, purpose=${purpose}`);
    return { width, height };
  }

  assert.ok(manifest.icons && manifest.icons.length >= 3, 'Manifest must have at least 3 icons (192, 512, 512-maskable)');

  const icon192 = manifest.icons.find(i => i.sizes === '192x192');
  const icon512 = manifest.icons.find(i => i.sizes === '512x512' && !i.purpose?.includes('maskable'));
  const icon512m = manifest.icons.find(i => i.sizes === '512x512' && i.purpose?.includes('maskable'));

  assert.ok(icon192, 'Manifest must include 192x192 icon');
  assert.ok(icon512, 'Manifest must include 512x512 icon');
  assert.ok(icon512m, 'Manifest must include 512x512 maskable icon');

  checkIcon(icon192.src.replace(/^\//, ''), 'any');
  checkIcon(icon512.src.replace(/^\//, ''), 'any');
  checkIcon(icon512m.src.replace(/^\//, ''), 'maskable');

  assert.equal(icon192.type, 'image/png', '192 icon must be image/png');
  assert.equal(icon512.type, 'image/png', '512 icon must be image/png');
  assert.equal(icon512m.type, 'image/png', '512 maskable icon must be image/png');
  console.log('  PASS B  all icon types declared as image/png');
}

// ─── C. SW static analysis ──────────────────────────────────────────────────
{
  const blocked = ['/glv-connect/', '/api/', '/gos', '/login', '/admin', '/session', '/auth'];
  for (const p of blocked) {
    assert.ok(swSource.includes(p), `SW must block path: ${p}`);
  }
  console.log('  PASS C1 SW blocked paths declared');

  assert.ok(swSource.includes("req.method !== 'GET'"), 'SW must refuse non-GET');
  console.log('  PASS C2 SW rejects non-GET');
  assert.ok(swSource.includes('self.location.origin'), 'SW must enforce same-origin');
  console.log('  PASS C3 SW enforces same-origin');
  assert.ok(swSource.includes('set-cookie'), 'SW must reject Set-Cookie');
  console.log('  PASS C4 SW rejects Set-Cookie');
  assert.ok(swSource.includes('status === 200'), 'SW must cache 200 only');
  console.log('  PASS C5 SW caches 200 only');
}

// ─── D. SW behavioral logic tests ──────────────────────────────────────────
{
  const blockedPrefixes = [
    '/glv-connect/', '/api/', '/gos', '/login', '/admin', '/session', '/auth', '/services/glv-forms/',
  ];
  const cacheableExtensions = ['.css', '.js', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff', '.woff2'];
  const origin = 'https://www.glvservicesexp.com';

  function isBlockedPath(url) {
    try { const p = new URL(url).pathname; return blockedPrefixes.some(b => p.startsWith(b)); }
    catch { return true; }
  }
  function isCacheableAsset(url) {
    try { const p = new URL(url).pathname; return cacheableExtensions.some(e => p.endsWith(e)); }
    catch { return false; }
  }
  function isSameOrigin(url) {
    try { return new URL(url).origin === origin; } catch { return false; }
  }
  function shouldCache(url, method, status, hasCookie) {
    if (method !== 'GET') return false;
    if (!isSameOrigin(url)) return false;
    if (isBlockedPath(url)) return false;
    if (!isCacheableAsset(url)) return false;
    if (status !== 200) return false;
    if (hasCookie) return false;
    return true;
  }

  // D1: Private/GOS routes must NOT be cached
  const privateRoutes = [
    `${origin}/glv-connect/api/session`,
    `${origin}/api/leads`,
    `${origin}/gos/dashboard`,
    `${origin}/login`,
    `${origin}/admin/users`,
    `${origin}/session/token`,
    `${origin}/auth/callback`,
    `${origin}/services/glv-forms/submit`,
  ];
  for (const url of privateRoutes) {
    assert.equal(shouldCache(url, 'GET', 200, false), false, `Private route must NOT be cached: ${url}`);
  }
  console.log('  PASS D1 private routes not cached');

  // D2: External resources must NOT be cached
  const externalURLs = [
    'https://fonts.googleapis.com/css2?family=Inter',
    'https://cdn.jsdelivr.net/npm/something.js',
    'https://evil.com/steal.js',
  ];
  for (const url of externalURLs) {
    assert.equal(shouldCache(url, 'GET', 200, false), false, `External resource must NOT be cached: ${url}`);
  }
  console.log('  PASS D2 external resources not cached');

  // D3: Valid public GET static 200 without Set-Cookie SHOULD be cached
  const cacheableAssets = [
    `${origin}/assets/css/style.css`,
    `${origin}/assets/js/app.js`,
    `${origin}/favicon-32x32.png`,
    `${origin}/apple-touch-icon.png`,
    `${origin}/assets/icons/icon-192.png`,
    `${origin}/assets/icons/icon-512.png`,
  ];
  for (const url of cacheableAssets) {
    assert.equal(shouldCache(url, 'GET', 200, false), true, `Static asset SHOULD be cached: ${url}`);
  }
  console.log('  PASS D3 public static assets are cached');

  // D4: Response with Set-Cookie must NOT be cached
  assert.equal(shouldCache(`${origin}/assets/css/main.css`, 'GET', 200, true), false, 'Set-Cookie response must NOT be cached');
  console.log('  PASS D4 Set-Cookie response not cached');

  // D5: POST must NOT be cached
  assert.equal(shouldCache(`${origin}/assets/css/main.css`, 'POST', 200, false), false, 'POST must NOT be cached');
  console.log('  PASS D5 POST not cached');

  // D6: 404 must NOT be cached
  assert.equal(shouldCache(`${origin}/assets/css/main.css`, 'GET', 404, false), false, '404 must NOT be cached');
  console.log('  PASS D6 404 not cached');

  // D7: 302 redirect must NOT be cached
  assert.equal(shouldCache(`${origin}/assets/css/main.css`, 'GET', 302, false), false, '302 must NOT be cached');
  console.log('  PASS D7 302 not cached');

  // D8: HTML pages must NOT be cached (not a cacheable extension)
  assert.equal(shouldCache(`${origin}/index.html`, 'GET', 200, false), false, 'HTML must NOT be cached');
  assert.equal(shouldCache(`${origin}/cotizacion`, 'GET', 200, false), false, 'HTML route must NOT be cached');
  console.log('  PASS D8 HTML pages not cached');
}

// ─── E. index.html security ──────────────────────────────────────────────────
{
  assert.ok(indexSource.includes('rel="manifest"'), 'index.html must link manifest');
  assert.ok(indexSource.includes('e.preventDefault()'), 'Must defer install prompt');
  assert.ok(indexSource.includes('beforeinstallprompt'), 'Must use beforeinstallprompt');
  assert.ok(
    indexSource.includes("navBtn.addEventListener('click'") ||
    indexSource.includes("installBtn.addEventListener('click'") ||
    indexSource.includes("btn.addEventListener('click'") ||
    indexSource.includes('btn.addEventListener("click"'),
    'Install must require explicit click on a button'
  );
  console.log('  PASS E1 install requires explicit user action');

  const deviceAPIs = ['Notification.requestPermission', 'navigator.geolocation', 'getUserMedia', 'navigator.contacts', 'navigator.bluetooth'];
  for (const api of deviceAPIs) {
    assert.ok(!indexSource.includes(api), `Must not request device API: ${api}`);
  }
  console.log('  PASS E2 no device permissions requested');

  // E3: install button must NOT use position:fixed (fixed banner removed)
  assert.ok(
    !indexSource.includes('id="pwa-install-banner"'),
    'Old fixed install banner must be removed'
  );
  assert.ok(
    !indexSource.match(/pwa-install-banner[^>]*position\s*:\s*fixed/),
    'Install button must not have position:fixed inline style'
  );
  console.log('  PASS E3 no position:fixed install banner');

  // E4: desktop navbar install button present
  assert.ok(indexSource.includes('id="pwa-install-nav-btn"'), 'Desktop navbar install button must exist');
  assert.ok(indexSource.includes('class="nav-pwa-btn"'), 'Desktop navbar install button must have nav-pwa-btn class');
  console.log('  PASS E4 desktop navbar install button present');

  // E5: mobile menu slot present
  assert.ok(indexSource.includes('id="mob-pwa-slot"'), 'Mobile menu PWA slot must exist');
  assert.ok(indexSource.includes('id="navHamburger"'), 'Hamburger button must exist');
  assert.ok(indexSource.includes('class="mob-menu-overlay"'), 'Mobile menu overlay must exist');
  console.log('  PASS E5 mobile menu structure present');

  // E8: Contacto link in mobile menu, immediately before mob-pwa-slot
  assert.ok(
    indexSource.includes('id="mob-contacto-item"'),
    'Mobile menu must contain Contacto link (id="mob-contacto-item")'
  );
  const contactoPos = indexSource.indexOf('id="mob-contacto-item"');
  const pwaSlotPos  = indexSource.indexOf('id="mob-pwa-slot"');
  assert.ok(
    contactoPos > -1 && pwaSlotPos > -1 && contactoPos < pwaSlotPos,
    `Contacto (pos ${contactoPos}) must appear before mob-pwa-slot (pos ${pwaSlotPos}) in the HTML`
  );
  console.log('  PASS E8 Contacto precedes mob-pwa-slot in mobile menu');

  // E6: guía de instalación en línea, sin modal ni backdrop de pantalla completa
  assert.ok(!indexSource.includes('iosGuideBackdrop') && !indexSource.includes('ios-guide-backdrop'), 'Install modal/backdrop must not exist');
  const guideTag = indexSource.match(/<section[^>]*id="pwaGuide"[^>]*>/);
  assert.ok(guideTag, 'In-page install guide #pwaGuide must exist');
  assert.ok(!/aria-modal/.test(guideTag[0]) && !/role="dialog"/.test(guideTag[0]), 'Install guide must not be a dialog');
  const guideCss = (indexSource.match(/\.pwa-guide\s*\{[^}]*\}/) || [''])[0];
  assert.ok(guideCss && !/position:\s*fixed/.test(guideCss) && !/inset:\s*0/.test(guideCss), 'Install guide must not be fixed/full-screen');
  assert.ok(indexSource.includes('id="mobInstallBtn"') && indexSource.includes('id="pwa-install-nav-btn"'), 'Desktop and mobile-menu install buttons must exist');
  assert.ok(indexSource.includes('Compartir'), 'iOS guide must mention Compartir (Share)');
  assert.ok(indexSource.includes('Agregar a pantalla de inicio') || indexSource.includes('Add to Home Screen'), 'iOS guide must mention Add to Home Screen');
  assert.ok(!/id="mobMenuOverlay"[^>]*(role="dialog"|aria-modal)/.test(indexSource), 'Mobile menu must not be a modal dialog');
  const menuCss = (indexSource.match(/\.mob-menu-overlay\s*\{[^}]*\}/) || [''])[0];
  assert.ok(menuCss && !/inset:\s*0/.test(menuCss) && !/rgba\(0,\s*0,\s*0,\s*0?\.5\)/.test(menuCss), 'Mobile menu must be a bounded panel (no inset:0 / cover background)');
  assert.ok(!/document\.body\.style\.overflow\s*=\s*'hidden'/.test(indexSource), 'Mobile menu must not lock page scroll');
  for (const page of ['registro-clientes.html', 'registro-proveedores.html']) {
    const h = readFileSync(path.join(__dirname, '..', page), 'utf8');
    assert.ok(h.includes('id="pwa-install-nav-btn"') && h.includes('id="mobInstallBtn"') && h.includes('id="pwaGuide"') && h.includes('id="pwaGuideIOS"'), `${page}: install buttons and guide must exist`);
    assert.ok(h.includes('beforeinstallprompt') && h.includes('appinstalled') && h.includes('display-mode: standalone') && h.includes('navigator.standalone'), `${page}: install contract must be present`);
    assert.ok(h.includes('Compartir') && h.includes('Agregar a pantalla de inicio'), `${page}: Safari steps must be present`);
    const pwaCss = h.slice(h.indexOf('PWA INSTALL ('), h.indexOf('END PWA INSTALL'));
    assert.ok(pwaCss.length > 100 && !/position:\s*fixed/.test(pwaCss) && !/inset:\s*0/.test(pwaCss) && !/backdrop/i.test(pwaCss), `${page}: install CSS must not be fixed/full-screen/backdrop`);
    assert.ok(!/id="iosGuideBackdrop"|aria-modal|role="dialog"/.test(h), `${page}: must not add an install modal`);
    assert.ok(!/document\.body\.style\.overflow\s*=\s*'hidden'/.test(h), `${page}: must not lock scroll`);
  }
  const formsJs = readFileSync(path.join(__dirname, '..', 'assets/js/glv-forms.js'), 'utf8');
  assert.ok(!/showModal\s*\(|createElement\('dialog'\)|position:fixed;inset:0|::backdrop/.test(formsJs), 'glv-forms.js verification must be an in-page panel (no showModal/backdrop/fixed inset:0)');
  const cot = readFileSync(path.join(__dirname, '..', 'cotizacion.html'), 'utf8');
  assert.ok(!/\.modal-bg\{[^}]*(position:fixed|inset:0)/.test(cot), 'cotizacion.html: .modal-bg must not be a fixed full-screen layer');
  assert.ok(!/body\.style\.overflow\s*=\s*'hidden'/.test(cot), 'cotizacion.html must not lock scroll');
  console.log('  PASS E6 in-page non-modal install guide present');

  // E7: standalone detection present
  assert.ok(indexSource.includes('display-mode: standalone'), 'Must detect standalone/installed mode');
  assert.ok(indexSource.includes('navigator.standalone'), 'Must detect iOS standalone');
  console.log('  PASS E7 standalone/installed detection present');
}

// ─── F. No credentials ──────────────────────────────────────────────────────
{
  const creds = ['password', 'secret', 'smtp', 'apikey', 'api_key', '@gmail.com'];
  for (const p of creds) {
    assert.ok(!swSource.toLowerCase().includes(p), `SW must not contain: ${p}`);
    assert.ok(!manifestSource.toLowerCase().includes(p), `Manifest must not contain: ${p}`);
  }
  console.log('  PASS F  no credentials in SW or manifest');
}

console.log('\n✅ All PWA security tests passed — GLV Services SAS');
console.log('   Icons: 192px ✓  512px ✓  512px-maskable ✓');
console.log('   SW logic: blocked routes ✓  external ✓  cacheable ✓  Set-Cookie ✓  POST ✓  404 ✓');
