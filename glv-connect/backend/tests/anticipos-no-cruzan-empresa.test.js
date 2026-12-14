"use strict";
// ─── GOS-432 · EL ANTICIPO DE UN CLIENTE, VISTO DESDE LA OTRA EMPRESA ───────
//
// POR QUÉ ESTA TABLA, Y POR QUÉ EL CASO ES EL QUE ES
//
// `client_advances` es una de las 38 tablas sostenidas sólo por la detectora
// estática. Guarda plata YA RECIBIDA que todavía no se aplicó a ninguna
// factura: cuánto entregó un cliente, cuándo, y con qué comprobante.
//
// MEDIDO, NO SUPUESTO: la tabla `clients` NO tiene columna de empresa y no está
// en el registro de tablas acotadas. El maestro de clientes es COMPARTIDO por
// las tres empresas del grupo, y tiene sentido: el mismo cliente le compra a
// GLV Colombia y a GLV Miami. Lo que es de cada empresa no es el cliente — es
// el anticipo.
//
// Por eso el caso de esta prueba no es «un cliente ajeno» (no existe tal cosa),
// sino EL MISMO CLIENTE CON UN ANTICIPO EN CADA EMPRESA. Es el caso real y el
// más exigente: la empresa B pregunta por un cliente que legítimamente es suyo
// también, y tiene que ver su propio anticipo y sólo el suyo. Un filtro que
// acotara por cliente en vez de por empresa pasaría la prueba fácil —«no veo lo
// del cliente ajeno»— y fallaría ésta.
//
// LA LECTURA ES POR IDENTIFICADOR, sin listado general: no hay lista acotada
// que sirva de red. Si el filtro de empresa falta acá, no falta en ningún otro
// lado — la puerta ES el detalle.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-anticipos";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("ANT", "Otra del grupo");

// Valores distintivos: si alguno aparece del otro lado no hay duda de dónde
// salió. Un «1» o un «100» podrían ser coincidencia.
const CODIGO_A = "ANT-SOLO-A-0001";
const MONTO_A = 777555333;
const SOPORTE_A = "CONSIGNACION-SOLO-DE-LA-A-9931";
const CODIGO_B = "ANT-SOLO-B-0001";
const MONTO_B = 111222444;

let server, base, DE_A, DE_B, CLIENTE;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("ant_de_a", "SUPER_ADMIN");
  DE_B = H.seed("ant_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "finance");
  }

  // UN SOLO cliente, de las dos. El maestro no lleva empresa: comprobado
  // contra el esquema, no recordado.
  CLIENTE = db.prepare("INSERT INTO clients (name) VALUES (?)")
    .run("Cliente que le compra a las dos").lastInsertRowid;

  anticipo(DE_A, CODIGO_A, MONTO_A, SOPORTE_A);
  anticipo(DE_B, CODIGO_B, MONTO_B, "CONSIGNACION-DE-LA-B-0002");
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id).organization_id;
}

// Las columnas salen del ESQUEMA, no de la memoria.
function anticipo(quien, code, monto, soporte) {
  return db.prepare(`INSERT INTO client_advances
    (advance_code, client_id, received_at, amount_minor, currency,
     support_ref, concept, status, organization_id, created_at)
    VALUES (?,?,'2031-04-02',?,'COP',?,'Anticipo del embarque',
            'DISPONIBLE',?,datetime('now'))`)
    .run(code, CLIENTE, monto, soporte, orgDe(quien)).lastInsertRowid;
}

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("cada empresa ve su propio anticipo del mismo cliente, y sólo el suyo", async () => {
  const propia = await call(`/client-advances/client/${CLIENTE}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const vistoPorA = JSON.stringify(propia.body);
  assert.ok(vistoPorA.includes(CODIGO_A),
    `la empresa A no ve su PROPIO anticipo: la prueba no mide lo que cree. ${vistoPorA.slice(0, 200)}`);
  assert.ok(!vistoPorA.includes(CODIGO_B),
    "la empresa A ve el anticipo que la B recibió del mismo cliente");

  const ajena = await call(`/client-advances/client/${CLIENTE}`, DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const vistoPorB = JSON.stringify(ajena.body);
  assert.ok(vistoPorB.includes(CODIGO_B),
    "la empresa B no ve su PROPIO anticipo: el filtro podría estar negando todo");
  assert.ok(!vistoPorB.includes(CODIGO_A),
    "la empresa B ve el anticipo que la A recibió del mismo cliente");
  assert.ok(!vistoPorB.includes(String(MONTO_A)),
    "el monto del anticipo de la A llegó a la B: es plata recibida sin aplicar");
  assert.ok(!vistoPorB.includes(SOPORTE_A),
    "la referencia del comprobante de consignación de la A llegó a la B");
});

// El saldo por cobrar de una factura. La factura sí es de UNA empresa
// (`fe_documents` lleva columna), así que acá el rechazo es el camino correcto.
test("el saldo por cobrar de una factura ajena no se puede pedir", async () => {
  const org = orgDe(DE_A);
  const factura = db.prepare(`INSERT INTO fe_documents
    (organization_id, doc_type, prefix, consecutive, full_number, issue_date,
     client_nit, client_name, currency, subtotal, total, status, created_at)
    VALUES (?,'FACTURA','SOLOA',9931,'SOLOA-9931','2031-04-10',
            '900999888','Cliente que le compra a las dos','COP',
            ?,?,'EMITIDO',datetime('now'))`)
    .run(org, MONTO_A, MONTO_A).lastInsertRowid;

  const propia = await call(`/client-advances/invoice/${factura}`, DE_A);
  assert.equal(propia.status, 200,
    `la empresa A no puede consultar su propia factura: ${JSON.stringify(propia.body).slice(0, 200)}`);

  const ajena = await call(`/client-advances/invoice/${factura}`, DE_B);
  const suyo = JSON.stringify(ajena.body || {});
  assert.ok(!suyo.includes("SOLOA-9931"),
    "la empresa B obtuvo el saldo por cobrar de una factura de la A");
  assert.ok(!suyo.includes(String(MONTO_A)),
    "el total de la factura de la A llegó a la B");
});

// ── EL FILTRO QUE NINGUNA PETICIÓN NORMAL ALCANZA ──────────────────────────
//
// La consulta de abonos de una factura filtra DOS VECES: la factura por su
// empresa, y el anticipo de cada abono por la suya. La segunda no la alcanza
// ninguna petición normal, porque la primera ya rechaza la factura ajena.
//
// MEDIDO: saboteé ese segundo filtro y la prueba siguió verde. Eso no significa
// que sobre — significa que es DEFENSA EN PROFUNDIDAD y que hay que preguntarle
// lo que defiende: «si existiera una fila de aplicación que cruza empresas,
// ¿la dejaría pasar?». Esa fila sólo la crearía un camino de aplicación roto,
// así que se siembra directo en la base, que es el único modo de preguntarlo.
//
// Sin esta prueba, alguien podría borrar ese filtro «porque no hace falta» y
// nada avisaría hasta el día que sí hiciera falta.
test("un abono cruzado no se cuela en el saldo de una factura propia", async () => {
  const factura = db.prepare(`INSERT INTO fe_documents
    (organization_id, doc_type, prefix, consecutive, full_number, issue_date,
     client_nit, client_name, currency, subtotal, total, status, created_at)
    VALUES (?,'FACTURA','SOLOB',8812,'SOLOB-8812','2031-04-11',
            '900999888','Cliente que le compra a las dos','COP',
            ?,?,'EMITIDO',datetime('now'))`)
    .run(orgDe(DE_B), MONTO_B, MONTO_B).lastInsertRowid;

  const propio = db.prepare("SELECT id FROM client_advances WHERE advance_code = ?")
    .get(CODIGO_B).id;
  const ajeno = db.prepare("SELECT id FROM client_advances WHERE advance_code = ?")
    .get(CODIGO_A).id;

  // Un abono legítimo de la B y uno imposible: el anticipo de la A aplicado a
  // la factura de la B.
  for (const anticipo of [propio, ajeno]) {
    db.prepare(`INSERT INTO client_advance_applications
      (advance_id, document_id, amount_minor, applied_at, note)
      VALUES (?,?,1000,'2031-04-12','sembrado por la prueba')`)
      .run(anticipo, factura);
  }

  const r = await call(`/client-advances/invoice/${factura}`, DE_B);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const texto = JSON.stringify(r.body);
  assert.ok(texto.includes(CODIGO_B),
    `la empresa B no ve su PROPIO abono: la prueba no mide lo que cree. ${texto.slice(0, 200)}`);
  assert.ok(!texto.includes(CODIGO_A),
    "el abono de un anticipo de la A se coló en el saldo de una factura de la B");
  assert.ok(!texto.includes(SOPORTE_A),
    "el comprobante de consignación de la A se coló por la vía del abono");
});
