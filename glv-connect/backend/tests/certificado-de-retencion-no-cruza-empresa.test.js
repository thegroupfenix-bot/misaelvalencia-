"use strict";
// ─── GOS-432 · EL CERTIFICADO DE RETENCIÓN, VISTO DESDE LA OTRA EMPRESA ─────
//
// POR QUÉ ESTA TABLA Y NO LA VECINA
//
// `tests/retenciones-no-cruzan-empresa.test.js` cubre las RETENCIONES —el
// hecho de haber retenido— y las órdenes de servicio. NO cubre los
// CERTIFICADOS, que son otra tabla y otro documento: lo que el vendedor lleva
// a su declaración de renta. Un certificado lleva el nombre y el NIT del
// tercero, la base y lo retenido en el año. Medido con el contador de
// cobertura: `rt_certificates` figuraba sostenida sólo por la detectora
// estática.
//
// LAS DOS FORMAS: la lista y el DETALLE POR IDENTIFICADOR.
//
// Y UNA TERCERA COSA QUE NO ES AISLAMIENTO SINO SU CONTRAPESO: los CONCEPTOS.
// La tarifa de retención de la ley colombiana no es de ninguna empresa: viene
// sembrada sin empresa y las tres TIENEN que verla. Una empresa puede además
// tener un concepto propio —una tarifa negociada— y ése sí es suyo.
//
// Por eso acá se afirman las dos mitades. Un filtro ingenuo `organization_id =
// ?` pasaría la mitad del aislamiento y ESCONDERÍA LA TARIFA NACIONAL DE TODOS,
// que es peor que la fuga: rompería la retención entera y nadie sabría por qué.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-certificados";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("RTC", "Otra del grupo");

// Valores distintivos: si alguno aparece del otro lado no hay duda de dónde
// salió. Un «1» o un «100» podrían ser coincidencia.
const NUMERO = "RENTA-SOLO-A-0001";
const NIT = "901777666";
const RETENIDO = 17500000;
const BASE = 500000000;
const CONCEPTO_A = "SOLO-A-GANADO";

let server, base, DE_A, DE_B, CERT_A;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("rtc_de_a", "SUPER_ADMIN");
  DE_B = H.seed("rtc_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "finance");
  }

  // Las columnas salen del ESQUEMA, no de la memoria.
  CERT_A = db.prepare(`INSERT INTO rt_certificates
    (cert_number, organization_id, tax_kind, subject_name, subject_id,
     period_year, total_base, total_amount, currency, lines_count, issued_at)
    VALUES (?,?,'RENTA',?,?,2031,?,?,'COP',1,datetime('now'))`)
    .run(NUMERO, orgDe(DE_A), "Ganadero que solo le vende a la A", NIT,
         BASE, RETENIDO).lastInsertRowid;

  // Un concepto PROPIO de la A: una tarifa negociada, no la de la ley.
  db.prepare(`INSERT INTO rt_concepts
    (code, name, tax_kind, organization_id, rate_pct, source, confirmed,
     active, created_at)
    VALUES (?,?,'RENTA',?,3.5,'negociado con el proveedor',1,1,datetime('now'))`)
    .run(CONCEPTO_A, "Tarifa negociada solo por la A", orgDe(DE_A));
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id).organization_id;
}

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("el certificado de retención de una empresa no aparece en la lista de la otra", async () => {
  const propia = await call("/withholdings/certificates", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const vistoPorA = JSON.stringify(propia.body);
  assert.ok(vistoPorA.includes(NUMERO),
    `la empresa A no ve su PROPIO certificado: la prueba no mide lo que cree. ${vistoPorA.slice(0, 200)}`);

  const ajena = await call("/withholdings/certificates", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const vistoPorB = JSON.stringify(ajena.body);
  assert.ok(!vistoPorB.includes(NUMERO),
    "la empresa B ve el certificado de retención de la A");
  assert.ok(!vistoPorB.includes(NIT),
    "el NIT del tercero al que la A le retuvo llegó a la B");
  assert.ok(!vistoPorB.includes(String(RETENIDO)),
    "lo que la A le retuvo a un tercero llegó a la B");
});

// El identificador es un número corrido: adivinarlo no cuesta nada. Si la lista
// acota y el detalle no, el aislamiento sólo esconde el número.
test("el certificado ajeno no se puede abrir por su identificador", async () => {
  const propia = await call(`/withholdings/certificates/${CERT_A}`, DE_A);
  assert.equal(propia.status, 200,
    `la empresa A no puede abrir su propio certificado: ${JSON.stringify(propia.body).slice(0, 200)}`);
  assert.ok(JSON.stringify(propia.body).includes(NUMERO),
    "el detalle propio no trae el número del certificado: la prueba no mide lo que cree");

  const ajena = await call(`/withholdings/certificates/${CERT_A}`, DE_B);
  assert.equal(ajena.status, 404,
    `la empresa B abrió el certificado de la A: ${JSON.stringify(ajena.body).slice(0, 200)}`);
  const suyo = JSON.stringify(ajena.body || {});
  assert.ok(!suyo.includes(NIT) && !suyo.includes(String(RETENIDO)),
    "el cuerpo del rechazo filtró datos del certificado ajeno");
});

// ── EL CONTRAPESO: ACOTAR NO ES APAGAR ─────────────────────────────────────
//
// La tarifa de la ley no es de ninguna empresa. Si esta prueba se pone roja
// porque «ahora cada empresa sólo ve lo suyo», el sistema no quedó más seguro:
// quedó sin tarifas, y la retención se calcularía mal o no se calcularía.
test("la tarifa nacional la ven las dos, la negociada sólo su dueña", async () => {
  const globales = db.prepare(
    "SELECT COUNT(*) c FROM rt_concepts WHERE organization_id IS NULL").get().c;
  assert.ok(globales >= 1,
    "no hay ningún concepto sin empresa sembrado: este contrapeso no mide nada");

  const codigos = (b) => (b?.concepts || b?.conceptos || []).map(c => c.code);

  const a = await call("/withholdings/concepts", DE_A);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const deA = codigos(a.body);
  assert.ok(deA.includes(CONCEPTO_A),
    "la empresa A no ve su propio concepto negociado");
  assert.ok(deA.length > 1,
    "la empresa A no ve la tarifa nacional además de la suya");

  const b = await call("/withholdings/concepts", DE_B);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  const deB = codigos(b.body);
  assert.ok(!deB.includes(CONCEPTO_A),
    "la empresa B ve la tarifa que la A negoció con su proveedor");
  assert.equal(deB.length, globales,
    "la empresa B no ve las tarifas nacionales: acotar apagó lo que es de todos, " +
    "y sin tarifas la retención no se calcula");
});
