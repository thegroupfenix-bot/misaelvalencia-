"use strict";
// ─── GOS-421 · EL LIBRO DE UNA EMPRESA, VISTO DESDE LA OTRA ─────────────────
//
// POR QUÉ ESTE GRUPO Y NO OTRO
//
// Medido hoy: de las 85 tablas con columna de empresa, las 85 están vigiladas
// por la detectora estática, pero sólo 47 tienen una prueba de CONDUCTA. Las
// otras 38 están sostenidas por una detectora que lee el TEXTO de la consulta
// y comprueba que lleve el filtro.
//
// Eso no es lo mismo que estar cerrado. Una consulta puede llevar el filtro y
// aun así entregar lo ajeno: filtrando por la columna equivocada, filtrando una
// tabla y no la que une, o aplicándolo a la lectura y no al detalle. Las dos
// fugas reales de los últimos ciclos —el costeo de agro y la bitácora del
// cliente— tenían la columna llena y la consulta sin filtrar.
//
// De las 38, este ciclo toma las contables porque son las que más cuestan: el
// catálogo de cuentas, los períodos, los comprobantes y el balance de prueba
// son LOS LIBROS. Una fuga ahí no es un dato suelto: es la contabilidad entera
// de una empresa del grupo leída por otra.
//
// LO QUE ESTA PRUEBA NO HACE: no lee el código ni cuenta filtros. Siembra en la
// empresa A, pregunta como la empresa B y mira lo que vuelve. Si algún día una
// de estas lecturas deja de acotar, acá se pone roja aunque el texto de la
// consulta siga teniendo la palabra `organization_id`.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-contabilidad";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("CTB", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("ct_de_a", "SUPER_ADMIN");
  DE_B = H.seed("ct_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "accounting");
  }
});
after(() => server && server.close());

async function call(metodo, ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

// Las columnas salen del ESQUEMA, no de la memoria. Escribí nombres de columna
// inventados nueve veces en esta sesión; cuando la siembra falla con error de
// SQL la prueba no mide nada, y cuando no falla puede estar midiendo otra cosa.
function cuentaDe(quien, code, name) {
  return db.prepare(`INSERT INTO acc_accounts
    (organization_id, code, name, account_class, nature, level, postable, active, created_at)
    VALUES (?,?,?,?,'DEBITO',4,1,1,datetime('now'))`)
    .run(orgDe(quien), code, name, Number(code[0])).lastInsertRowid;
}

function periodoDe(quien, year, month) {
  return db.prepare(
    "INSERT INTO acc_periods (organization_id, year, month, status) VALUES (?,?,?,'ABIERTO')")
    .run(orgDe(quien), year, month).lastInsertRowid;
}

function comprobanteDe(quien, descripcion) {
  return db.prepare(`INSERT INTO acc_vouchers
    (organization_id, voucher_type, voucher_date, description, currency, status, created_at)
    VALUES (?,'DIARIO','2027-03-15',?,'COP','BORRADOR',datetime('now'))`)
    .run(orgDe(quien), descripcion).lastInsertRowid;
}

const lista = (b) => Array.isArray(b) ? b
  : Array.isArray(b?.accounts) ? b.accounts
  : Array.isArray(b?.cuentas) ? b.cuentas
  : Array.isArray(b?.periods) ? b.periods
  : Array.isArray(b?.periodos) ? b.periodos
  : Array.isArray(b?.vouchers) ? b.vouchers
  : Array.isArray(b?.comprobantes) ? b.comprobantes
  : Array.isArray(b?.data) ? b.data
  : Array.isArray(b?.rows) ? b.rows : null;

test("el catálogo de cuentas de una empresa no aparece en el de la otra", async () => {
  const CODIGO = "11050501";
  cuentaDe(DE_A, CODIGO, "Caja de la empresa A");

  const propia = await call("GET", "/accounting/accounts", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const mias = lista(propia.body);
  assert.ok(mias, `la respuesta no trae lista reconocible: ${JSON.stringify(propia.body).slice(0, 200)}`);
  assert.ok(mias.some(c => c.code === CODIGO),
    "la empresa A no ve su PROPIA cuenta: la prueba no está midiendo lo que cree");

  const ajena = await call("GET", "/accounting/accounts", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const suyas = lista(ajena.body) || [];
  assert.ok(!suyas.some(c => c.code === CODIGO),
    "la empresa B ve el catálogo de cuentas de la A. El plan de cuentas dice " +
    "cómo está organizada la contabilidad de una empresa.");
});

test("los períodos contables tampoco cruzan", async () => {
  periodoDe(DE_A, 2031, 7);

  const propios = lista((await call("GET", "/accounting/periods?year=2031", DE_A)).body) || [];
  assert.ok(propios.some(p => p.year === 2031 && p.month === 7),
    "la empresa A no ve su propio período: la prueba no mide nada");

  const ajenos = lista((await call("GET", "/accounting/periods?year=2031", DE_B)).body) || [];
  assert.ok(!ajenos.some(p => p.year === 2031 && p.month === 7),
    "la empresa B ve los períodos de la A. Un período dice qué meses tiene " +
    "cerrados otra empresa, que es información de su cierre contable.");
});

test("los comprobantes de diario no cruzan", async () => {
  const DESC = "Asiento reservado de la empresa A";
  comprobanteDe(DE_A, DESC);

  const propios = lista((await call("GET", "/accounting/vouchers", DE_A)).body) || [];
  assert.ok(propios.some(v => v.description === DESC),
    "la empresa A no ve su propio comprobante: la prueba no mide nada");

  const ajenos = lista((await call("GET", "/accounting/vouchers", DE_B)).body) || [];
  assert.ok(!ajenos.some(v => v.description === DESC),
    "la empresa B ve los comprobantes de diario de la A. Eso es el libro diario " +
    "entero: cada movimiento, con su descripción.");
});

// El balance SOLO suma comprobantes CONTABILIZADOS y con líneas. La primera
// versión de la prueba de abajo sembraba un comprobante en BORRADOR y sin
// líneas, así que el balance salía vacío con filtro y sin filtro: afirmaba «no
// aparece la cuenta ajena» contra la NADA.
//
// Lo delató el sabotaje, no la lectura: quité el filtro de empresa del balance
// y la prueba siguió VERDE. Una comprobación que no se pone roja cuando el
// defecto está puesto no defiende nada, por bien redactada que esté.
function asientoContabilizadoDe(quien, codigoCuenta, montoMinor) {
  const org = orgDe(quien);
  const v = db.prepare(`INSERT INTO acc_vouchers
    (organization_id, voucher_type, voucher_date, description, currency, status, created_at)
    VALUES (?,'DIARIO','2027-03-20','Asiento contabilizado de prueba','COP','CONTABILIZADO',datetime('now'))`)
    .run(org).lastInsertRowid;
  // Partida doble: un débito y un crédito por el mismo valor. Un asiento que no
  // cuadra lo rechazaría el propio libro, y entonces la prueba mediría el
  // rechazo en vez del aislamiento.
  db.prepare(`INSERT INTO acc_voucher_lines
    (voucher_id, line_no, account_code, debit_minor, credit_minor) VALUES (?,1,?,?,0)`)
    .run(v, codigoCuenta, montoMinor);
  db.prepare(`INSERT INTO acc_voucher_lines
    (voucher_id, line_no, account_code, debit_minor, credit_minor) VALUES (?,2,?,0,?)`)
    .run(v, codigoCuenta, montoMinor);
  return v;
}

test("y el balance de prueba no suma las cuentas de la otra empresa", async () => {
  // La mitad que más importa: una lista se revisa a ojo, pero un TOTAL que
  // incluye lo ajeno no se nota —sale un número, y los números no dicen de
  // dónde vienen—.
  const CODIGO = "11050502";
  const MONTO = 777_777_00;
  cuentaDe(DE_A, CODIGO, "Otra caja de la empresa A");
  asientoContabilizadoDe(DE_A, CODIGO, MONTO);

  // Primero, que la empresa A SÍ lo vea: sin esto, lo de abajo pasaría aunque
  // el balance estuviera roto para todo el mundo.
  const propio = await call("GET", "/accounting/trial-balance?from=2027-03-01&to=2027-03-31", DE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
  assert.ok(JSON.stringify(propio.body).includes(CODIGO),
    "la empresa A no ve su propia cuenta en SU balance: la prueba no mide nada");

  const ajeno = await call("GET", "/accounting/trial-balance?from=2027-03-01&to=2027-03-31", DE_B);
  assert.equal(ajeno.status, 200, JSON.stringify(ajeno.body));
  const texto = JSON.stringify(ajeno.body);
  assert.ok(!texto.includes(CODIGO),
    "el balance de prueba de la empresa B nombra una cuenta de la A. Un total " +
    "que incluye lo ajeno no se descubre mirando: sale un número y ya.");
  assert.ok(!texto.includes(String(MONTO)),
    "el balance de la empresa B trae el importe del asiento de la A");
});
