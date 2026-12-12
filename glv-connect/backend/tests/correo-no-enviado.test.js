"use strict";
// ─── GOS-147 · EL CORREO QUE NO SALE DEJA RASTRO ────────────────────────────
//
// LO QUE MEDÍ ANTES DE TOCAR NADA, Y NO ERA UN DEFECTO
//
// De los seis envíos de `utils/email.js`, TRES lanzan error sin SMTP y TRES
// devuelven en silencio. Parecía inconsistencia; no lo es:
//
//   · LANZAN los tres donde el correo ES el mecanismo —código de verificación,
//     restablecimiento de contraseña, asignación de un lead—: sin ese correo la
//     persona no puede registrarse, no puede recuperar su cuenta, o el agente
//     nunca sabe que le asignaron algo;
//   · DEVUELVEN los tres que son una COPIA de cortesía: la operación del
//     negocio ya ocurrió y tumbarla por un correo informativo sería peor.
//
// El reparto está bien y NO se cambia. Esta prueba lo FIJA, para que no se
// "arregle" por parecer desparejo.
//
// EL HUECO DE VERDAD, Y ES EL DE GOS-146 OTRA VEZ
//
// Los tres silenciosos solo dejaban un `console.warn` —uno ni eso— y la consola
// de un servidor desplegado nadie la mira. El dueño no tendría forma de saber
// que sus clientes no reciben confirmaciones.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-correo";
process.env.NODE_ENV = "test";

const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const mailer = require("../utils/email");

// Sin SMTP: es el estado de este entorno y el que hay que medir.
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;

const anotados = () => db.prepare(
  `SELECT details FROM audit_log WHERE action = 'CORREO_NO_ENVIADO' ORDER BY id`)
  .all().map(r => JSON.parse(r.details));

describe("Un correo que no sale queda escrito", () => {

beforeEach(() => {
  db.prepare("DELETE FROM audit_log WHERE action = 'CORREO_NO_ENVIADO'").run();
});

test("GOS-147: los tres envíos de cortesía anotan que no salieron", async () => {
  await mailer.sendDocumentEmail({ id: "CO-GR-GLV-2026-001", type: "SCO" }, { name: "Ana" });
  await mailer.sendRegistrationConfirmation("x@t.co", "GLV-CO-CLI-2026-00001", "Acme", "es");
  await mailer.sendQuoteNotification("x@t.co", "GLV-CO-CLI-2026-00001", "Acme", "SCO", {});

  const d = anotados();
  assert.equal(d.length, 3, `se esperaban tres anotaciones: ${JSON.stringify(d)}`);
  assert.deepEqual(d.map(x => x.tipo).sort(),
    ["AVISO_DE_COTIZACION", "CONFIRMACION_DE_REGISTRO", "DOCUMENTO_GENERADO"]);
  for (const x of d) assert.equal(x.motivo, "SMTP_NO_CONFIGURADO");

  // El rastro dice DE QUÉ era el correo: «no salió un correo» sin más no le
  // sirve a nadie para saber a quién hay que avisarle a mano.
  const doc = d.find(x => x.tipo === "DOCUMENTO_GENERADO");
  assert.equal(doc.documento, "CO-GR-GLV-2026-001");
  assert.equal(doc.tipo_documento, "SCO");
  assert.equal(d.find(x => x.tipo === "AVISO_DE_COTIZACION").formulario, "SCO");
});

test("GOS-147: y NO tumban la operación, que es la mitad que protege lo que funciona", async () => {
  // Sus llamadores usan `.catch(() => {})` a propósito: la operación del
  // negocio ya ocurrió. Si estos envíos empezaran a lanzar, un documento
  // generado respondería error después de haberse generado.
  await assert.doesNotReject(() => mailer.sendDocumentEmail({ id: "X", type: "FCO" }, {}));
  await assert.doesNotReject(() => mailer.sendQuoteNotification("x@t.co", "G", "A", "FCO", {}));
});

test("GOS-147: los tres donde el correo ES el mecanismo SÍ lanzan", async () => {
  // Fija el reparto para que no se "arregle" por parecer desparejo. Sin estos
  // tres errores, alguien se queda esperando un código que no va a llegar y el
  // sistema le dice que ya lo envió.
  await assert.rejects(() => mailer.sendVerificationCode("x@t.co", "123456", "Acme", "es"),
    /SMTP_NOT_CONFIGURED/);
  await assert.rejects(() => mailer.sendPasswordResetEmail({ email: "x@t.co" }, "https://x"),
    /SMTP_NOT_CONFIGURED/);
  await assert.rejects(() => mailer.sendQuoteAssignmentEmail({ email: "x@t.co" }, { email: "a@t.co" }),
    /SMTP_NOT_CONFIGURED/);

  // Y esos NO se anotan acá: su fallo llega al llamador, que ya lo trata. El
  // registro es para los que nadie ve.
  assert.deepEqual(anotados(), []);
});

test("GOS-147: el registro del código de verificación llega al usuario, no al log", () => {
  // La mitad que ya estaba bien, fijada: `routes/registration.js` invalida el
  // código y responde 503 «intente nuevamente». Un código que el sistema dice
  // haber enviado y no envió deja a una persona sin poder registrarse.
  const fuente = require("node:fs")
    .readFileSync(require.resolve("../routes/registration"), "utf8");
  assert.match(fuente, /invalidated=1/,
    "si el correo falla, el código tiene que invalidarse para permitir otro intento");
  assert.match(fuente, /status\(503\)/);
});

});
