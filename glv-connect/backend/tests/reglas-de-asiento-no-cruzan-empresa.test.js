"use strict";
// ─── GOS-438 · LAS REGLAS DE ASIENTO NO CRUZAN EMPRESA ──────────────────────
//
// POR QUÉ ESTA TABLA
//
// `acc_posting_rules` decide A QUÉ CUENTA se asienta cada cosa: qué cuenta
// recibe el subtotal de una factura, cuál el IVA, cuál la retención. Es el
// mapa entre la operación y la contabilidad.
//
// Lo que pasa si cruza no es que se vea un dato ajeno: es que **una empresa
// asiente con el plan de cuentas de otra**. El comprobante quedaría cuadrado y
// apuntando a cuentas que no son suyas, y eso no se descubre mirando el
// comprobante —cuadra— sino cuando el balance no coincide con nada.
//
// Cada empresa del grupo arma su catálogo como su contador declare, así que la
// cuenta «1105» de una no tiene por qué ser la misma cosa que la de otra.
//
// LO QUE ESTA PRUEBA NO HACE: no lee el código ni cuenta filtros. Siembra en la
// empresa A, pregunta y escribe como la empresa B, y mira lo que vuelve.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-reglas-asiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("REG", "Otra del grupo");

// La cuenta es distintiva: si este código aparece del otro lado no hay duda de
// dónde salió.
const CUENTA_A = "11050999";
const CUENTA_B = "11050111";
const ORIGEN = "DOCUMENTO_SOPORTE";
const PAPEL = "SUBTOTAL";

let server, base, DE_A, DE_B;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("reg_de_a", "SUPER_ADMIN");
  DE_B = H.seed("reg_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "accounting");
  }

  // Cada empresa necesita la cuenta en SU catálogo: la regla apunta a un código
  // de cuenta, y el catálogo también está acotado por empresa.
  cuenta(DE_A, CUENTA_A, "Caja de la A");
  cuenta(DE_B, CUENTA_B, "Caja de la B");
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id).organization_id;
}

// Las columnas salen del ESQUEMA, no de la memoria.
function cuenta(quien, code, name) {
  db.prepare(`INSERT INTO acc_accounts
    (organization_id, code, name, account_class, nature, level, postable, active, created_at)
    VALUES (?,?,?,?,'DEBITO',4,1,1,datetime('now'))`)
    .run(orgDe(quien), code, name, Number(code[0]));
}

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const regla = (cuentaCodigo) => ({
  source_kind: ORIGEN, line_role: PAPEL, account_code: cuentaCodigo,
  side: "DEBITO", active: 1,
  justification: "Regla sembrada por la prueba de aislamiento",
});

test("la regla de asiento de una empresa no aparece en la lista de la otra", async () => {
  const puesta = await call("POST", "/accounting/posting-rules", DE_A, regla(CUENTA_A));
  assert.equal(puesta.status, 200,
    `la empresa A no pudo guardar su propia regla: ${JSON.stringify(puesta.body).slice(0, 250)}`);

  const propia = await call("GET", "/accounting/posting-rules", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(CUENTA_A),
    `la empresa A no ve su PROPIA regla: la prueba no mide lo que cree. ${JSON.stringify(propia.body).slice(0, 250)}`);

  const ajena = await call("GET", "/accounting/posting-rules", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!JSON.stringify(ajena.body).includes(CUENTA_A),
    "la empresa B ve a qué cuenta asienta la A: ese mapa es el que decide " +
    "dónde cae cada peso en la contabilidad");
});

// ── LA MITAD QUE PESA MÁS QUE LEER ─────────────────────────────────────────
//
// El guardado REEMPLAZA la regla que ya exista para el mismo origen y papel. Si
// ese reemplazo no estuviera acotado, la empresa B al guardar SU regla
// pisaría la de la A —mismo origen, mismo papel— y a partir de ahí la A
// asentaría a una cuenta que no eligió. No se vería ningún dato ajeno: se
// asentaría mal, en silencio.
test("al guardar su regla, una empresa no pisa la de la otra", async () => {
  const antes = db.prepare(
    `SELECT account_code FROM acc_posting_rules
      WHERE organization_id = ? AND source_kind = ? AND line_role = ?`)
    .get(orgDe(DE_A), ORIGEN, PAPEL);
  assert.equal(antes?.account_code, CUENTA_A,
    "la regla de la A no quedó sembrada: la prueba no mide nada");

  const suya = await call("POST", "/accounting/posting-rules", DE_B, regla(CUENTA_B));
  assert.equal(suya.status, 200,
    `la empresa B no pudo guardar la suya: acotar no es apagar. ${JSON.stringify(suya.body).slice(0, 250)}`);

  const despues = db.prepare(
    `SELECT account_code FROM acc_posting_rules
      WHERE organization_id = ? AND source_kind = ? AND line_role = ?`)
    .get(orgDe(DE_A), ORIGEN, PAPEL);
  assert.equal(despues?.account_code, CUENTA_A,
    `la empresa B pisó la regla de la A: ahora la A asienta a ${despues?.account_code}, ` +
    "que no es la cuenta que eligió. El comprobante seguiría cuadrando.");

  // Y las dos reglas conviven, una por empresa.
  const filas = db.prepare(
    `SELECT organization_id, account_code FROM acc_posting_rules
      WHERE source_kind = ? AND line_role = ? ORDER BY organization_id`)
    .all(ORIGEN, PAPEL);
  assert.equal(filas.length, 2,
    `se esperaba una regla por empresa; hay ${filas.length}: ${JSON.stringify(filas)}`);
});

// Una regla sin empresa no se puede atribuir a ninguna de las tres, y la
// columna es NOT NULL en el esquema. Esto lo deja afirmado por conducta.
test("ninguna regla queda sin empresa", () => {
  const huerfanas = db.prepare(
    "SELECT COUNT(*) c FROM acc_posting_rules WHERE organization_id IS NULL").get().c;
  assert.equal(huerfanas, 0,
    "hay reglas de asiento sin empresa: un asiento guiado por una regla sin " +
    "dueño no se puede defender ante ningún revisor");
});
