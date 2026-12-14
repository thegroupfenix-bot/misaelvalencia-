/**
 * 300 recorridos completos de registro-clientes.html (datos ficticios, almacenamiento aislado por recorrido, correo simulado):
 * formulario (campos reales de la página) → OTP por correo simulado → confirmación → número GLV → 3 correos finales
 * → puente → POST /clients/kyc REAL → un cliente, un expediente, una tarea, un evento. Incluye código inválido/vencido,
 * reenvío, doble clic, validación concurrente, fallo de correo, fallo del puente, falta de clave y permisos.
 * Run: node --test tests/registro-clientes-e2e.test.js   (escribe RESULT_FILE si se define)
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "registro-e2e-test-secret-xyzABCDEF123456";
process.env.NODE_ENV = "test";
process.env.PII_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const SECRET = crypto.randomBytes(24).toString("hex");
process.env.KYC_BRIDGE_SECRET = SECRET;

const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const db = require("../db/database");

const TOTAL = Number(process.env.REGISTRO_JOURNEYS || 300);
const YEAR = new Date().getUTCFullYear();
const VARIANTS = ["normal", "codigo-invalido-y-vencido-con-reenvio", "doble-clic-y-concurrencia", "puente-503-y-recuperacion", "fallo-correo-confirmacion", "sin-clave-y-configuracion-posterior"];
const PROPS = { GLV_GOS_BRIDGE: "ENABLED", GLV_GOS_LIVE_APPROVED: "YES", GLV_GOS_URL: "https://gos-test.example.invalid", GLV_GOS_ALLOWED_HOST: "gos-test.example.invalid" };
const fields = (i) => ({
  k_empresa: `Empresa Ficticia ${i} SA`, k_nit: `900${String(i).padStart(6, "0")}`, k_pais: "Colombia", k_direccion: "Calle Ficticia 1", k_actividad: "Importación",
  k_rep: "Persona Ficticia", k_cargo: "Gerente", k_email: `cliente${i}@example.invalid`, k_tel: "+570000000", k_tipo_comprador: "Importador", k_productos: "Granos",
  k_ciudad: "Bogotá", k_volumen: "100 t", k_web: "https://example.invalid", k_check1: "true", k_check2: "true", k_check3: "true",
});
const count = (sql, ...p) => db.prepare(sql).get(...p).n;
const kycCounts = (glv) => ({
  clients: count("SELECT COUNT(*) n FROM clients WHERE glv_code = ?", glv),
  submissions: count("SELECT COUNT(*) n FROM kyc_submissions WHERE glv_code = ?", glv),
  tasks: count("SELECT COUNT(*) n FROM tasks WHERE title = ?", `KYC REVIEW REQUIRED — ${glv}`),
  events: count("SELECT COUNT(*) n FROM audit_log WHERE action = 'KYC_SUBMITTED' AND doc_id = ?", glv),
});
const otp = (b, from = 0) => { const m = b.mails.slice(from).reverse().find((x) => /Código de verificación/.test(x.subject)); return m && m.body.match(/es: (\d{6})/)[1]; };

// ─── GOS-429 · EL CÓDIGO SE BUSCA DELIMITADO, NO COMO SUBCADENA ─────────────
//
// EL DEFECTO, de esta prueba y no del sistema, medido antes de tocarlo:
//
// La comprobación era `!m.body.includes(code)` — «el correo final no repite el
// código de un solo uso», que es una propiedad REAL y hay que conservarla. Pero
// `includes` acierta también cuando el código aparece DENTRO de otro número.
//
// Capturé un cuerpo real: lleva tres rachas de dígitos —`020004` del
// consecutivo, `900000001` del NIT y `570000000` del teléfono— que contienen
// SEIS subcadenas de seis dígitos: 020004, 900000, 000000, 000001, 570000 y
// 700000. Y el código es de seis dígitos CON ceros a la izquierda (vi `097151`),
// o sea un millón de valores.
//
// Eso da 6 entre un millón por recorrido: ~18 entre diez mil por corrida de 300.
// Con las corridas de hoy, esperar UN fallo es exactamente lo que pasó: la
// puerta 83 salió roja en Asia/Tokyo con 299 de 300, y la misma prueba pasó 20
// veces seguidas en esa zona —6.000 recorridos— sin repetirlo.
//
// POR QUÉ ESTO IMPORTA MÁS QUE EL RECORRIDO QUE FALLÓ: una prueba que acusa de
// FILTRAR UN CÓDIGO DE SEGURIDAD una vez cada tantas corridas enseña a ignorar
// ese rojo. El día que la filtración sea de verdad, nadie va a mirar.
//
// Y DELIMITAR NO BASTA, lo cual descubrió esta misma comprobación en su primera
// versión: en el número GLV —`GLV-CL-2026-020004`— el consecutivo SÍ está
// delimitado por guiones, así que un código igual al consecutivo seguiría
// saltando. Por eso antes de buscar se quita del cuerpo el número GLV, que
// está ahí POR DISEÑO —la línea de arriba de la comprobación exige que esté—.
// Se quita lo conocido y benigno, no la propiedad que se defiende.
//
// LO QUE NO SE AFLOJA: un código suelto en el texto sigue saltando.
const codigoSuelto = (cuerpo, code, glv = null) => {
  const limpio = glv ? cuerpo.split(glv).join(" ") : cuerpo;
  return new RegExp(`(?<!\\d)${code}(?!\\d)`).test(limpio);
};

test("el buscador del código distingue una fuga de una coincidencia", () => {
  // Coincidencia: el código cae DENTRO del NIT o del teléfono. No es fuga.
  assert.equal(codigoSuelto("NIT 900000001 · Tel +570000000", "000000"), false);
  // Coincidencia: el código es igual al consecutivo del número GLV, que va en
  // el correo por diseño. Tampoco es fuga.
  assert.equal(codigoSuelto("Su número es GLV-CL-2026-020004.", "020004",
                            "GLV-CL-2026-020004"), false);
  // Fuga de verdad: el código aparece como su propio valor.
  assert.equal(codigoSuelto("Su código de verificación fue 000000.", "000000"), true);
  assert.equal(codigoSuelto("codigo=097151&otro=1", "097151", "GLV-CL-2026-020004"), true);
});
let ipn = 0;
const ip = () => `10.${(ipn >> 16) & 255}.${(ipn >> 8) & 255}.${++ipn & 255}`;
const post = (body, key = SECRET) => request(app).post("/clients/kyc").set("X-Forwarded-For", ip()).set("X-GLV-Bridge-Key", key).send(body);

test(`${TOTAL} recorridos completos de registro de clientes`, { timeout: 600000 }, async () => {
  const { backend } = await import(pathToFileURL(path.join(__dirname, "../../../tests/helpers/glv-forms-backend.mjs")).href);
  const started = Date.now();
  const stats = Object.fromEntries(VARIANTS.map((v) => [v, { n: 0, ok: 0 }]));
  const failures = [], allCodes = new Set();
  for (let i = 0; i < TOTAL; i++) {
    const variant = VARIANTS[i % VARIANTS.length];
    stats[variant].n++;
    try {
      const start = 20000 + i * 3; // numeración configurada: contador SEQ propio por recorrido (almacenamiento aislado)
      const props = { ...PROPS, [`SEQ_CL_${YEAR}`]: String(start) };
      if (variant !== "sin-clave-y-configuracion-posterior") props.GLV_GOS_BRIDGE_SECRET = SECRET;
      let failMailOnce = false;
      const b = backend({
        props, failMail: (m) => failMailOnce && m.to === `cliente${i}@example.invalid` && /Confirmamos|Bienvenido/.test(m.body) && !(failMailOnce = false),
        fetchImpl: (u, o, k) => (variant === "puente-503-y-recuperacion" && k === 1
          ? { getResponseCode: () => 503, getContentText: () => "{}" }
          : { getResponseCode: () => 201, getContentText: () => JSON.stringify({ ok: true, glv_code: JSON.parse(o.payload).glv_code, client_id: 1 }) }),
      });
      const p = b.request("client", fields(i));
      // 1) formulario → PENDIENTE: sin número, un solo correo (OTP), sin puente
      const first = b.submit(p);
      assert.equal(first.state, "PENDIENTE"); assert.equal(first.code, undefined); assert.equal(b.fetches.length, 0);
      assert.equal(b.mails.length, 1); assert.equal(b.mails[0].to, `cliente${i}@example.invalid`);
      const verify = (code, attemptId = crypto.randomUUID()) => b.submit({ ...p, action: "verify", verificationCode: code, attemptId });
      let code = otp(b), done;
      if (variant === "codigo-invalido-y-vencido-con-reenvio") {
        const wrong = code === "000000" ? "999999" : "000000";
        assert.equal(verify(wrong).error, "INVALID_CODE");
        const row = b.sheets.Clientes.rows[1];
        row[17] = new Date(Date.now() - 1).toISOString();
        assert.equal(verify(code).error, "CODE_EXPIRED");
        assert.equal(b.submit({ ...p, action: "resend" }).error, "RESEND_WAIT");
        row[19] = Date.now() - 61000;
        assert.equal(b.submit({ ...p, action: "resend" }).state, "PENDIENTE");
        code = otp(b); assert.equal(b.mails.length, 2);
        assert.equal(b.fetches.length, 0); assert.equal(b.sheets.Clientes.rows[1][0], "", "sin número hasta confirmar");
      }
      if (variant === "fallo-correo-confirmacion") failMailOnce = true;
      if (variant === "doble-clic-y-concurrencia") {
        const attemptId = crypto.randomUUID();
        // validación concurrente: el cerrojo del script impide la segunda ejecución simultánea
        let inner;
        const orig = b.ctx.MailApp.sendEmail;
        b.ctx.MailApp.sendEmail = (m) => { if (!inner) { inner = b.submit({ ...p, action: "verify", verificationCode: code, attemptId: crypto.randomUUID() }); } return orig(m); };
        done = verify(code, attemptId);
        b.ctx.MailApp.sendEmail = orig;
        assert.equal(inner.error, "BUSY", "segunda validación simultánea rechazada por el cerrojo");
        const dbl = verify(code, attemptId); // doble clic con el mismo intento
        assert.equal(dbl.code, done.code);
      } else done = verify(code);
      if (variant === "fallo-correo-confirmacion") {
        assert.equal(done.ok, false); assert.equal(done.error, "DELIVERY_REVIEW"); assert.ok(done.code, "el número ya está asignado");
        done = verify(code); // reintento: mismo número, sin nuevo número ni nuevo OTP
        assert.equal(b.submit(p).code, done.code);
      } else assert.equal(done.ok, true, JSON.stringify(done));
      assert.equal(b.sheets.Clientes.rows[1][15], "VERIFICADO");
      // 2) número GLV único según numeración configurada
      const seq = Number(done.code.split("-").pop());
      assert.equal(done.code, `GLV-CL-${YEAR}-${String(start + 1).padStart(6, "0")}`); assert.ok(seq === start + 1);
      assert.ok(!allCodes.has(done.code), "número único"); allCodes.add(done.code);
      // 3) correos finales
      const finals = b.mails.filter((m) => !/Código de verificación/.test(m.subject));
      if (variant === "fallo-correo-confirmacion") {
        assert.ok(finals.length >= 2); // interno y contabilidad salieron; el del solicitante quedó en revisión y no se reenvía solo
        assert.ok(!finals.some((m) => m.to === `cliente${i}@example.invalid`), "no se reenvía correo incierto");
      } else {
        assert.equal(finals.length, 3);
        assert.deepEqual(finals.map((m) => m.to).sort(), ["contabilidad@glvservicesexp.com", `cliente${i}@example.invalid`, "serviciosglvsas@gmail.com"].sort());
        finals.forEach((m) => assert.ok(m.body.includes(done.code)));
        finals.forEach((m) => assert.ok(!codigoSuelto(m.body, code, done.code),
          `el correo final repite el código de un solo uso ${code}`));
      }
      // 4) puente → GOS
      const row = () => b.sheets.Clientes.rows[1];
      if (variant === "sin-clave-y-configuracion-posterior") {
        assert.equal(row()[24], "CONFIG_MISSING"); assert.equal(b.fetches.length, 0);
        b.props.set("GLV_GOS_BRIDGE_SECRET", SECRET);
        assert.equal(b.ctx.retryPendingGOS_().processed, 1);
      } else if (variant === "puente-503-y-recuperacion") {
        assert.equal(row()[24], "PENDING"); assert.equal(b.ctx.retryPendingGOS_().processed, 1);
        assert.equal(b.fetches[0].options.payload, b.fetches[1].options.payload, "reintento idéntico");
      } else if (variant === "fallo-correo-confirmacion") {
        if (row()[24] !== "SENT") assert.equal(b.ctx.retryPendingGOS_().processed, 1);
      }
      assert.equal(row()[24], "SENT", variant); assert.equal(row()[15], "VERIFICADO");
      assert.equal(b.ctx.retryPendingGOS_().processed, 0, "lo entregado no se reenvía");
      const calls = b.fetches.length, mailsNow = b.mails.length;
      b.submit(p); b.submit(p);
      assert.equal(b.fetches.length, calls); assert.equal(b.mails.length, mailsNow, "reintentos del formulario no reenvían nada");
      assert.equal(b.sheets.Clientes.rows.length, 2, "una sola fila de registro");
      // 5) receptor GOS real: payload exacto enviado por Code.gs
      const last = b.fetches[b.fetches.length - 1];
      assert.equal(last.url, "https://gos-test.example.invalid/clients/kyc"); assert.equal(last.options.headers["X-GLV-Bridge-Key"], SECRET);
      const body = JSON.parse(last.options.payload);
      assert.equal(body.glv_code, done.code); assert.equal(body.retry_id, p.retryId);
      if (i % 25 === 0) assert.equal((await post(body, "x".repeat(40))).status, 401);
      const r1 = await post(body); assert.equal(r1.status, 201, r1.text);
      const dupes = await Promise.all([post(body), post(body), post(body)]);
      dupes.forEach((r) => { assert.equal(r.status, 200); assert.equal(r.body.duplicate, true); assert.equal(r.body.client_id, r1.body.client_id); });
      assert.deepEqual(kycCounts(done.code), { clients: 1, submissions: 1, tasks: 1, events: 1 });
      stats[variant].ok++;
    } catch (e) { failures.push({ i, variant, error: String(e.message).slice(0, 300) }); }
  }
  const result = { journeys: TOTAL, passed: Object.values(stats).reduce((a, s) => a + s.ok, 0), byVariant: stats, uniqueNumbers: allCodes.size, ms: Date.now() - started, failures: failures.slice(0, 10), failureCount: failures.length };
  console.log("REGISTRO_RESULT " + JSON.stringify(result));
  if (process.env.RESULT_FILE) fs.writeFileSync(process.env.RESULT_FILE, JSON.stringify(result, null, 2));
  assert.equal(failures.length, 0, JSON.stringify(failures.slice(0, 3)));
  assert.equal(allCodes.size, TOTAL);
  assert.equal(count("SELECT COUNT(*) n FROM clients WHERE registration_source = 'WEB_KYC'"), TOTAL);
});

test("permisos: el portal de cliente y roles bajos no ven expedientes KYC; solo compliance 65+ los consulta", async () => {
  const cid = db.prepare("SELECT id FROM clients WHERE registration_source='WEB_KYC' LIMIT 1").get()?.id
    ?? (await post({ glv_code: "GLV-CL-PERM-0001", empresa: "Empresa Ficticia Permisos", email: "perm@example.invalid", pais: "Colombia" })).body.client_id;
  const mk = (u, role, linked = null) => db.prepare("INSERT INTO users (username,password,role,name,email,active,linked_client_id, organization_id) VALUES (?, 'x', ?, ?, ?, 1, ?, (SELECT id FROM organizations WHERE code='GLV'))").run(u, role, u, `${u}@example.invalid`, linked).lastInsertRowid;
  const cookie = (id, u, role) => `glv_token=${jwt.sign({ id, username: u, role }, process.env.JWT_SECRET, { expiresIn: "1h" })}`;
  const get = (url, c) => request(app).get(url).set("X-Forwarded-For", ip()).set("Cookie", c);
  const client = cookie(mk("cli_perm", "CLIENT"), "cli_perm", "CLIENT");
  for (const url of ["/clients/leads", `/clients/${cid}/kyc-data`]) assert.equal((await get(url, client)).status, 403, url);
  assert.equal((await get("/client-portal/me", client)).status, 403, "cliente sin vínculo no accede al portal");
  assert.equal((await request(app).get(`/clients/${cid}/kyc-data`).set("X-Forwarded-For", ip())).status, 401, "sin sesión");
  assert.equal((await request(app).post("/clients/kyc").set("X-Forwarded-For", ip()).send({ glv_code: "GLV-CL-PERM-0002", empresa: "x", email: "a@example.invalid" })).status, 401, "sin clave del puente");
  const compliance = cookie(mk("cmp_perm", "COMMERCIAL_DIRECTOR"), "cmp_perm", "COMMERCIAL_DIRECTOR");
  assert.equal((await get(`/clients/${cid}/kyc-data`, compliance)).status, 200);
  assert.equal((await get("/clients/leads", compliance)).status, 200);
});
