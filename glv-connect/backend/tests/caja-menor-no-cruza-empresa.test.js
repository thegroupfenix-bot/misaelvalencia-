"use strict";
// ─── GOS-424 · LA CAJA MENOR DE UNA EMPRESA, VISTA DESDE LA OTRA ────────────
//
// Tercera de las 38 tablas que estaban sostenidas sólo por la detectora
// estática. Caja menor es dinero que sale todos los días y en efectivo: quién
// cobró, por qué concepto, cuánto, y quién debe.
//
// Se miran CUATRO cosas, y la última es la que no se ve:
//   · los documentos de una empresa no aparecen en la lista de la otra;
//   · lo ADEUDADO tampoco —dice qué persona le debe plata a la empresa—;
//   · las reglas de gasto tampoco: dicen a partir de qué monto se exige
//     autorización, que es información de control interno;
//   · y el CONSECUTIVO no se comparte. Esa es la sutil: si las dos empresas
//     tiraran del mismo contador, el primer documento de una saldría numerado
//     con el total de la otra. Dos daños a la vez —la numeración deja de ser
//     continua para cada empresa, y el número delata cuántos documentos lleva
//     la vecina—.
//
// LO QUE SE MIDIÓ ANTES DE ESCRIBIR, en un guion suelto, y evitó dos ciclos:
//   · `created_by` apunta a `users.id` y NO es un texto: sembrarlo con el
//     nombre de quien siembra revienta con clave externa. Un error de siembra
//     disfrazado de fallo del sistema cuesta el ciclo entero.
//   · la empresa A ya tiene DOS reglas de gasto sembradas, así que una
//     comprobación que contara reglas daría un número que no significa nada.
//     Esta busca una categoría propia.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-caja";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
// La fecha sale del MISMO ayudante que usa el sistema, no escrita a mano: caja
// menor rechaza un movimiento con fecha futura --«la plata ya se movió o no hay
// nada que registrar»-- y mi primera versión usaba 2027, que hoy es futuro.
// Una fecha fija en una prueba es una prueba que se rompe sola algún día.
const fecha = require("../utils/fechaLocal");
const db = H.db;

const ORG_B = H.makeOrg("CJB", "Otra del grupo");

// Valores que no se parecen a nada más del sistema: si aparecen en la respuesta
// de la otra empresa, aparecen por fuga y no por coincidencia.
const CONCEPTO_A = "Papeleria reservada de la empresa A";
const MONTO_A = 123_456_00;
const CATEGORIA_A = "CATEGORIA_SOLO_DE_A";

let server, base, DE_A, DE_B;

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("cj_de_a", "SUPER_ADMIN");
  DE_B = H.seed("cj_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "cash-documents");
  }

  // `created_by` es un identificador de persona, no un nombre. Ver la nota de
  // arriba: la primera versión reventó con SQLITE_CONSTRAINT_FOREIGNKEY.
  db.prepare(`INSERT INTO cj_documents
    (doc_number, doc_type, direction, organization_id, counterparty_name, concept,
     doc_date, currency, amount, state, created_by, created_at)
    VALUES ('CJ-SEMBRADO-A','COMPROBANTE_EGRESO','SALIDA',?,'Papeleria del Norte',?,
            '2026-01-15','COP',?,'AUTORIZADO',?,datetime('now'))`)
    .run(orgDe(DE_A), CONCEPTO_A, MONTO_A, DE_A.id);

  db.prepare(`INSERT INTO cj_expense_rules
    (organization_id, expense_category, currency, max_amount, requires_attachment,
     active, created_at, origin)
    VALUES (?,?,'COP',999999,1,1,datetime('now'),'MANUAL')`)
    .run(orgDe(DE_A), CATEGORIA_A);
});
after(() => server && server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("un documento de caja menor no aparece en la lista de la otra empresa", async () => {
  const propia = await call("GET", "/cash-documents", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(CONCEPTO_A),
    "la empresa A no ve su PROPIO documento: la prueba no está midiendo lo que cree");

  const ajena = await call("GET", "/cash-documents", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const texto = JSON.stringify(ajena.body);
  assert.ok(!texto.includes(CONCEPTO_A),
    "la empresa B ve los documentos de caja menor de la A: quién cobró y por qué");
  assert.ok(!texto.includes(String(MONTO_A)),
    "la empresa B ve el importe de un gasto de la A");
});

test("las reglas de gasto de una empresa no las ve la otra", async () => {
  // Una regla dice a partir de qué monto hay que pedir autorización. Saber el
  // umbral de otra empresa es saber hasta dónde se puede gastar sin que nadie
  // firme, que es información de control interno.
  const propias = await call("GET", "/cash-documents/expense-rules", DE_A);
  assert.equal(propias.status, 200, JSON.stringify(propias.body));
  assert.ok(JSON.stringify(propias.body).includes(CATEGORIA_A),
    "la empresa A no ve su propia regla: la prueba no mide nada");

  const ajenas = await call("GET", "/cash-documents/expense-rules", DE_B);
  assert.equal(ajenas.status, 200, JSON.stringify(ajenas.body));
  assert.ok(!JSON.stringify(ajenas.body).includes(CATEGORIA_A),
    "la empresa B ve las reglas de gasto de la A");
});

test("y el consecutivo no se comparte entre empresas", async () => {
  // La comprobación que no se ve a ojo. Si las dos empresas tiraran del mismo
  // contador, el primer documento de B saldría numerado con el total de A: la
  // numeración deja de ser continua para cada una, y el número delata cuántos
  // documentos lleva la vecina.
  const cuerpo = (concepto) => ({
    // Los tipos válidos los dice el propio servicio: RECIBO_CAJA,
    // COMPROBANTE_EGRESO, RECIBO_CAJA_MENOR y LEGALIZACION_VIATICOS. Mi primera
    // versión usó «EGRESO» y la creación devolvió 400 nombrando los cuatro.
    //
    // Y vale anotar lo que eso destapó: la SIEMBRA directa con «EGRESO» sí
    // entró, porque la validación del tipo vive en el servicio y no en un CHECK
    // de la tabla. Para esta prueba da igual —lo que mide es el aislamiento—
    // pero por eso la siembra de arriba usa también un tipo real: una prueba
    // que siembra lo que el sistema no aceptaría mide un estado que no existe.
    doc_type: "COMPROBANTE_EGRESO", direction: "SALIDA",
    counterparty_name: "Proveedor de prueba", concept: concepto,
    doc_date: fecha.hoy(), currency: "COP", amount: 50_000_00,
    payment_method: "EFECTIVO",
  });

  const a1 = await call("POST", "/cash-documents", DE_A, cuerpo("Primero de A"));
  // Crear devuelve 200, no 201: lo dice la respuesta real.
  assert.equal(a1.status, 200, JSON.stringify(a1.body));
  const a2 = await call("POST", "/cash-documents", DE_A, cuerpo("Segundo de A"));
  assert.equal(a2.status, 200, JSON.stringify(a2.body));

  const b1 = await call("POST", "/cash-documents", DE_B, cuerpo("Primero de B"));
  assert.equal(b1.status, 200, JSON.stringify(b1.body));

  const num = (r) => String(r.body?.doc_number ?? r.body?.document?.doc_number ?? "");
  assert.match(num(a1), /\d{6}$/, `el documento de A no trae número: ${JSON.stringify(a1.body)}`);

  const nA2 = Number(num(a2).slice(-6));
  const nB1 = Number(num(b1).slice(-6));
  assert.equal(nA2, Number(num(a1).slice(-6)) + 1,
    "la empresa A no está numerando de forma continua: la prueba no mide nada");
  assert.equal(nB1, 1,
    `el primer documento de la empresa B salió con el número ${nB1}. Las dos ` +
    `empresas están tirando del mismo contador: la numeración de cada una deja ` +
    `de ser continua y el número dice cuántos documentos lleva la otra.`);
});
