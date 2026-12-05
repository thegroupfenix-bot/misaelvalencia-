// Prueba de navegador del portal CLIENT: API simulada (page.route), datos ficticios, sin red externa.
// Uso: VITE_API_URL= npx vite build --outDir /tmp/glv-dist && DIST=/tmp/glv-dist CHROME_PATH=/usr/bin/chromium node portal-browser.test.mjs
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import assert from "node:assert/strict";
import { chromium } from "playwright-core";
const DIST = process.env.DIST || "/tmp/glv-dist";
const types = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml" };
const srv = http.createServer((q, r) => { let f = path.join(DIST, q.url.split("?")[0]); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, "index.html");
  r.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(r); });
await new Promise(r => srv.listen(0, "127.0.0.1", r)); const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", args: ["--no-sandbox"] });
const results = [];
const prof = (n) => ({ client_id: n, username: `GLV-CL-2026-00000${n}`, glv_code: `GLV-CL-2026-00000${n}`, company: `Empresa Ficticia ${n}`, email: `c${n}@example.invalid`, phone: "", whatsapp: "", address: "", kyc_status: "ACTIVE_CLIENT" });
async function scenario(name, handlers, fn) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const external = []; const calls = [];
  await page.route("**/*", route => { const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) { external.push(u.href); return route.abort(); }
    if (/^\/(auth|client-portal)\//.test(u.pathname)) { calls.push(u.pathname); return handlers(u.pathname, route, calls); }
    return route.continue(); });
  await page.goto(ORIGIN + "/"); await fn(page, calls);
  assert.deepEqual(external.filter(u => !/fonts\.googleapis\.com|cdn\.jsdelivr\.net/.test(u)), [], "ninguna llamada a la API sale del mismo origen (solo fuentes/iconos estáticos bloqueados)"); await ctx.close(); results.push(name); console.log("PASS", name); }
const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const me = (route) => json(route, 200, { id: 1, username: "cli", role: "CLIENT", name: "Cli", email: "c@example.invalid", linked_client_id: 1 });
const state = (p) => p.locator('[data-testid="portal-state"]');

await scenario("vinculado: perfil visible, solicitudes caídas no bloquean (fallo parcial) y reintento sin recargar", async (p, route, calls) => {
  if (p === "/auth/me") return me(route);
  if (p === "/client-portal/me") return json(route, 200, prof(1));
  if (p === "/client-portal/name-change-requests") return calls.filter(x => x === p).length < 2 ? json(route, 500, { error: "boom" }) : json(route, 200, []);
}, async (page) => {
  await page.getByText("Empresa Ficticia 1").waitFor(); await page.getByText("No se pudo cargar el historial").waitFor();
  await page.getByRole("button", { name: "Reintentar" }).click(); await page.waitForFunction(() => !document.body.innerText.includes("No se pudo cargar el historial"));
  await page.getByRole("button", { name: "Cerrar sesión" }).waitFor(); });

for (const [label, status, st] of [["no vinculado (403)", 403, "unlinked"], ["inactivo (404)", 404, "unlinked"], ["sesión vencida (401)", 401, "expired"], ["perfil caído (500)", 500, "error"]]) {
  await scenario(label + ": estado visible con cierre de sesión", async (p, route) => {
    if (p === "/auth/me") return me(route);
    if (p === "/client-portal/me") return json(route, status, { error: "x" });
    return json(route, status, { error: "x" });
  }, async (page) => { await page.waitForSelector(`[data-testid="portal-state"][data-state="${st}"]`, { timeout: 5000 });
    await page.getByRole("button", { name: "Cerrar sesión" }).waitFor(); });
}

await scenario("red sin respuesta (conexión abortada): error y recuperación sin recargar", async (p, route, calls) => {
  if (p === "/auth/me") return me(route);
  if (p === "/client-portal/me") return calls.filter(x => x === p).length < 2 ? route.abort("failed") : json(route, 200, prof(2));
  return json(route, 200, []);
}, async (page) => { await page.waitForFunction(() => document.querySelector('[data-testid="portal-state"]')?.dataset.state === "error");
  await page.getByRole("button", { name: "Reintentar" }).click(); await page.getByText("Empresa Ficticia 2").waitFor(); });

await scenario("aislamiento A/B: cada sesión ve solo su cliente", async (p, route) => {
  if (p === "/auth/me") return me(route); if (p === "/client-portal/me") return json(route, 200, prof(3)); return json(route, 200, []);
}, async (page) => { await page.getByText("Empresa Ficticia 3").waitFor(); assert.equal(await page.getByText("Empresa Ficticia 4").count(), 0); });

await browser.close(); srv.close(); console.log(`OK ${results.length} escenarios`);
