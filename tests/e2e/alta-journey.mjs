// Recorrido aislado: registro (correo real a Mailpit) → GLV → activación GOS → correo de activación → contraseña → portal.
// Sin respuestas de negocio simuladas. Datos ficticios (example.invalid). Lo lanza alta-journey.sh.
// Límite conocido: registro-clientes.html publica en Apps Script, no en /registration/*; el tramo de registro usa la API de GOS.
import { execFileSync } from "node:child_process"; import assert from "node:assert/strict";
import { chromium } from "playwright-core";
const GOS = process.env.GOS_URL, MAIL = process.env.MAIL_URL, C = process.env.GOS_CONTAINER;
const out = []; const step = (n) => { out.push(n); console.log("PASS", n); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const db = (js) => JSON.parse(execFileSync("docker", ["exec", C, "node", "-e",
  `const D=require("better-sqlite3");const db=new D("/app/e2e.sqlite");const bcrypt=require("bcryptjs");console.log(JSON.stringify((()=>{${js}})()))`]).toString());
const counts = (glv) => db(`const n=(s,...a)=>db.prepare(s).get(...a).n;return {clients:n("SELECT COUNT(*) n FROM clients WHERE glv_code=?","${glv}"),submissions:n("SELECT COUNT(*) n FROM kyc_submissions WHERE glv_code=?","${glv}"),tasks:n("SELECT COUNT(*) n FROM tasks WHERE title=?","KYC REVIEW — ${glv}"),events:n("SELECT COUNT(*) n FROM audit_log WHERE action='CLIENT_REGISTERED' AND doc_id=?","${glv}")}`);
const post = async (p, body, headers = {}) => { const r = await fetch(GOS + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }; };
async function mailTo(addr, subjectRe, since = 0) {
  for (let i = 0; i < 40; i++) {
    const list = (await (await fetch(MAIL + "/api/v1/messages")).json()).messages || [];
    const m = list.filter(x => x.To.some(t => t.Address === addr) && subjectRe.test(x.Subject)).sort((a, b) => new Date(b.Created) - new Date(a.Created))[since];
    if (m) return (await (await fetch(MAIL + "/api/v1/message/" + m.ID)).json());
    await sleep(500);
  } throw new Error("correo no recibido para " + addr);
}
const mkForm = (n) => ({ email: `cliente${n}@example.invalid`, empresa: `Empresa Ficticia ${n} SAS`, rep: `Rep Ficticio ${n}`, pais: "CO", tel: `+57000000${n}`, nit: `90000000${n}` });

async function register(n) {
  const f = mkForm(n);
  const r1 = await post("/registration/request-code", f); assert.equal(r1.status, 200, JSON.stringify(r1.body));
  const mail = await mailTo(f.email, /./); const code = (mail.Text.match(/\b(\d{6})\b/) || [])[1]; assert.ok(code, "código en el correo");
  const spaced = `${code.slice(0, 3)} ${code.slice(3)} `; // código pegado con espacios
  const ok = await post("/registration/verify-code", { email: f.email, code: spaced });
  assert.equal(ok.status, 201, "confirmación con código con espacios: " + JSON.stringify(ok.body)); assert.match(ok.body.glv_code, /^GLV-CL-\d{4}-\d{6}$/);
  return { f, glv: ok.body.glv_code };
}

// 1. Registro de dos clientes ficticios + reintento de A
const A = await register(1); const B = await register(2); assert.notEqual(A.glv, B.glv); step(`registro A (${A.glv}) y B (${B.glv}) con código con espacios, GLV distintos`);
const again = await post("/registration/request-code", A.f); assert.equal(again.status, 200);
const mail2 = await mailTo(A.f.email, /./, 0); const code2 = mail2.Text.match(/\b(\d{6})\b/)[1];
const dup = await post("/registration/verify-code", { email: A.f.email, code: code2 }); assert.equal(dup.status, 201); assert.equal(dup.body.glv_code, A.glv, "reintento conserva el GLV");
for (const x of [A, B]) assert.deepEqual(counts(x.glv), { clients: 1, submissions: 1, tasks: 1, events: 1 }); step("reintento: exactamente 1 cliente, 1 expediente KYC, 1 tarea, 1 evento por GLV");

// 2. Activación por la ruta autorizada de GOS (usuario interno COMPLIANCE aislado)
const pw = "Interno-" + Math.random().toString(36).slice(2) + "Xz9!";
db(`db.prepare("INSERT INTO users (username,password,role,name,email,active) VALUES ('e2e.compliance',?,'COMPLIANCE','E2E Compliance','e2e.compliance@example.invalid',1)").run(bcrypt.hashSync(${JSON.stringify(pw)},10));return 1`);
const login = await post("/auth/login", { username: "e2e.compliance", password: pw }); assert.equal(login.status, 200);
const cookie = login.headers.get("set-cookie").split(";")[0]; const H = { cookie };
const leads = await (await fetch(GOS + "/clients/leads", { headers: H })).json();
const idOf = (g) => leads.find(l => l.glv_code === g)?.id; assert.ok(idOf(A.glv) && idOf(B.glv), "A y B visibles en GOS Leads/KYC");
assert.equal((await fetch(GOS + "/clients/leads")).status, 401); step("A y B visibles en Leads/KYC con sesión interna; sin sesión 401");
for (const x of [A, B]) {
  const r = await fetch(`${GOS}/clients/${idOf(x.glv)}/kyc-status`, { method: "PATCH", headers: { ...H, "content-type": "application/json" }, body: JSON.stringify({ kyc_status: "ACTIVE_CLIENT" }) });
  const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); assert.equal(j.portal_invitation?.sent, true, "invitación enviada: " + JSON.stringify(j.portal_invitation));
}
step("activación ACTIVE_CLIENT por PATCH /clients/:id/kyc-status con invitación enviada");

// 3. Correo de activación capturado y recorrido de navegador
const linkOf = async (x) => { const m = await mailTo(x.f.email, /contrase|password|reset|acceso/i); const l = (m.Text + " " + m.HTML).match(/https?:\/\/[^\s"'<>]+\/reset-password\?token=[a-f0-9]+/); assert.ok(l, "enlace de activación"); assert.ok(!/password\s*[:=]/i.test(m.Text), "sin contraseña en el correo"); return l[0]; };
const linkA = await linkOf(A), linkB = await linkOf(B); step("correo de activación capturado por cliente, con enlace de un solo uso y sin contraseña");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", args: ["--no-sandbox"] });
const clientPw = "Cliente-" + Math.random().toString(36).slice(2) + "Qw7!";
async function portal(x, link, extra) {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.route("**/*", r => new URL(r.request().url()).origin === GOS ? r.continue() : r.abort());
  await page.goto(link); await page.getByPlaceholder("Nueva contraseña").fill(clientPw); await page.getByPlaceholder("Confirmar contraseña").fill(clientPw);
  await page.getByRole("button", { name: "Actualizar contraseña" }).click(); await page.getByRole("button", { name: "Ir al inicio de sesión" }).click();
  await page.getByPlaceholder("usuario.apellido").fill(x.glv); await page.locator('input[type="password"]').first().fill(clientPw); await page.keyboard.press("Enter");
  await page.getByText(x.f.empresa).first().waitFor({ timeout: 15000 }); await extra?.(page); return { ctx, page };
}
const a = await portal(A, linkA, async (page) => {
  await page.getByLabel("Teléfono").fill("+570009999"); await page.getByLabel("Dirección").fill("Calle Ficticia 1");
  await page.getByRole("button", { name: "Guardar datos" }).click(); await page.getByText("Datos de contacto actualizados.").waitFor();
});
step("A: define contraseña con el enlace, entra con su código GLV y actualiza contacto desde el navegador");
const b = await portal(B, linkB);
assert.ok(!(await b.page.content()).includes("570009999") && !(await b.page.content()).includes(A.f.empresa), "B no ve datos de A"); step("B entra y no ve datos de A");
const rows = db(`return db.prepare("SELECT glv_code,phone,address FROM clients WHERE glv_code IN (?,?) ORDER BY glv_code").all("${A.glv}","${B.glv}")`);
const ra = rows.find(r => r.glv_code === A.glv), rb = rows.find(r => r.glv_code === B.glv); assert.equal(ra.phone, "+570009999"); assert.notEqual(rb.phone, "+570009999"); assert.ok(!rb.address); step("persistencia: el contacto de A cambió y el de B no");
// Aislamiento por API con la sesión de B: /client-portal/me devuelve solo B
const bl = await b.page.evaluate(async () => (await (await fetch("/client-portal/me")).json())); assert.equal(bl.glv_code, B.glv); step("sesión B: /client-portal/me devuelve solo su perfil");
// El token de activación es de un solo uso
const reuse = await post("/auth/reset-password", { token: linkA.split("token=")[1], newPassword: "OtraClave-Larga-123!" }); assert.equal(reuse.status, 400); step("enlace de activación reutilizado → 400");
await browser.close();
console.log(`\nOK ${out.length} pasos · Node ${process.env.NODE_VERSION} · ${GOS}`);
