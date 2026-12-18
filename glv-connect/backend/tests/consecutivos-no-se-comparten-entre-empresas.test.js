"use strict";
// ─── GOS-437 · LOS CONTADORES DE NUMERACIÓN NO SE COMPARTEN ENTRE EMPRESAS ─
//
// POR QUÉ ESTA TABLA, Y POR QUÉ ESTA FORMA DE PRUEBA
//
// `dsc_sequences` y `rt_sequences` son los contadores que numeran el documento
// soporte en adquisiciones a no obligados a facturar y el certificado de
// retención. Hasta hoy estaban cubiertas SÓLO por
// una afirmación estática —«los contadores de numeración no están declarados
// globales», en `lo-declarado-global-no-guarda-dato-de-empresa`—, que comprueba
// una DECLARACIÓN, no lo que el sistema hace.
//
// QUE DOS EMPRESAS EMITAN EL MISMO NÚMERO ES CORRECTO, y conviene decirlo para
// que nadie «arregle» esto después: cada empresa del grupo es un contribuyente
// distinto, con su propio NIT, y la DIAN identifica un certificado por NIT MÁS
// número. Lo que no puede pasar es que compartan el CONTADOR, porque entonces
// una empresa saltaría números según lo que emita la otra, y una serie con
// huecos es lo que un revisor pregunta primero.
//
// La diferencia no es académica. Si el contador se compartiera entre las
// empresas del grupo, dos de ellas emitirían documentos soporte con el MISMO
// número en el mismo año. Es un documento tributario: el número es su
// identidad ante la DIAN, y dos con el mismo número no se pueden defender.
//
// No hay ruta que LEA la tabla —el contador es interno—, así que el
// aislamiento no se prueba leyendo: se prueba EMITIENDO en las dos empresas y
// mirando los números que salen. Es el mismo criterio del consecutivo de caja
// menor en `caja-menor-no-cruza-empresa`.
//
// LO QUE ESTA PRUEBA NO HACE: no lee el código ni cuenta filtros.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-consecutivo-dsc";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const fecha = require("../utils/fechaLocal");
const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("SEQ", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("seq_de_a", "SUPER_ADMIN");
  DE_B = H.seed("seq_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    for (const m of ["purchase-support", "finance"]) {
      db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
        .run(u.id, m);
    }
  }
});
after(() => server && server.close());

// La fecha es la de HOY y no una fija: el servicio rechaza una fecha futura, y
// una fecha quemada en el código convierte la prueba en una bomba de tiempo que
// se pone roja sola el día que el calendario la pase.
//
// ─── GOS-472 · PERO TIENE QUE SER EL HOY DE LA OPERACIÓN, NO EL DE UTC ──────
//
// Decía `new Date().toISOString().slice(0, 10)`, que es la fecha en UTC. El
// servicio valida contra `fechaLocal.hoy()`, que es la de Bogotá —UTC menos
// cinco—. Entre las 19:00 y la medianoche de Bogotá, UTC ya es el día
// siguiente: la prueba mandaba la fecha de MAÑANA y el servidor la rechazaba,
// con razón, con FECHA_FUTURA.
//
// O sea que esta prueba estaba ROJA CINCO HORAS CADA DÍA desde que se escribió,
// y las demás corridas cayeron en las otras diecinueve. La encontró un ciclo que
// disparó a la 01:00 UTC —las 20:00 de Bogotá—.
//
// Es el mismo defecto que `vigencia-reloj-de-operacion` vigila en el SQL, con
// otra cara: ahí es `date('now')`, acá es `toISOString()`. La regla es una sola:
// la fecha de la operación sale de `utils/fechaLocal`, nunca del reloj de UTC.
const hoy = () => fecha.hoy();

// Los nombres de los campos salen del ENRUTADOR, no de la memoria: la primera
// versión de este cuerpo usaba `provider_name` y `amount_minor`, que no
// existen, y el servicio respondió 400 tres veces seguidas.
const cuerpo = (documento) => ({
  jurisdiction: "CO",
  supplier_name: "Campesino sin obligación de facturar",
  supplier_id: documento,
  supplier_id_type: "CC",
  supplier_country: "CO",
  exemption_reason: "No obligado a facturar (art. 616-2 ET)",
  issue_date: hoy(),
  currency: "COP",
  lines: [{ description: "Compra de ganado en pie", quantity: 1,
            unit_price_minor: 500000000 }],
});

async function emitir(quien, documento) {
  const res = await fetch(`${base}/purchase-support/`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: JSON.stringify(cuerpo(documento)),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// El número que sale del documento soporte: `DS-CO-2026-000001`. El consecutivo
// es el último tramo.
const consecutivo = (numero) => Number(String(numero).split("-").pop());

test("el consecutivo del documento soporte no se comparte entre empresas", async () => {
  const a1 = await emitir(DE_A, "1098765432");
  assert.equal(a1.status, 200, JSON.stringify(a1.body));
  assert.ok(a1.body?.doc_number,
    `la emisión no devolvió número: la prueba no mide nada. ${JSON.stringify(a1.body).slice(0, 250)}`);
  assert.equal(consecutivo(a1.body.doc_number), 1,
    `el primer documento de la empresa A no salió con el 1: ${a1.body.doc_number}`);

  const a2 = await emitir(DE_A, "1098765433");
  assert.equal(a2.status, 200, JSON.stringify(a2.body));
  assert.equal(consecutivo(a2.body.doc_number), 2,
    `el segundo de la empresa A no avanzó a 2: ${a2.body.doc_number}. Si no avanza, ` +
    "la mitad de abajo no prueba aislamiento: probaría que el contador no cuenta");

  // LA AFIRMACIÓN QUE IMPORTA. Si el contador fuera compartido, éste saldría
  // con el 3.
  const b1 = await emitir(DE_B, "1098765432");
  assert.equal(b1.status, 200, JSON.stringify(b1.body));
  assert.equal(consecutivo(b1.body.doc_number), 1,
    `el PRIMER documento de la empresa B salió con el ${consecutivo(b1.body.doc_number)}: ` +
    "está contando sobre la serie de la A. Dos empresas con el mismo número en " +
    "un documento tributario no se pueden defender ante la DIAN.");
});

// El contrapeso del otro lado: que las dos series existan de verdad y por
// separado. Sin esto, un contador que devolviera siempre 1 pasaría la prueba de
// arriba a medias.
test("cada empresa tiene su propia fila de contador", () => {
  const filas = db.prepare(
    `SELECT organization_id, last_number FROM dsc_sequences
      WHERE jurisdiction = 'CO' ORDER BY organization_id`).all();
  assert.equal(filas.length, 2,
    `se esperaban dos series, una por empresa; hay ${filas.length}: ${JSON.stringify(filas)}`);
  assert.ok(filas.every(f => f.organization_id != null),
    "hay una serie sin empresa: un documento numerado en una serie sin dueño " +
    "no se puede atribuir a ninguna de las tres");
  const porEmpresa = Object.fromEntries(filas.map(f => [f.organization_id, f.last_number]));
  const valores = Object.values(porEmpresa);
  assert.ok(valores.includes(2) && valores.includes(1),
    `las dos series no avanzaron por separado: ${JSON.stringify(porEmpresa)}`);
});

// ── EL OTRO CONTADOR: EL CERTIFICADO DE RETENCIÓN ──────────────────────────
//
// Es otro servicio y otro camino, así que un defecto en uno no lo atraparía la
// prueba del otro.
//
// LA CADENA ES LARGA A PROPÓSITO, y la medí antes de escribirla: una retención
// NO se puede registrar suelta, tiene que salir de un documento real —factura,
// soporte de compra o caja—. Así que para certificar hay que emitir primero el
// soporte, registrar la retención sobre él, y recién ahí certificar. Esa regla
// es correcta y es la razón de que esta prueba tenga tres pasos.
async function cadenaHastaCertificado(quien, documento) {
  const soporte = await emitir(quien, documento);
  assert.equal(soporte.status, 200, `el soporte no salió: ${JSON.stringify(soporte.body).slice(0, 200)}`);

  const concepto = db.prepare(
    "SELECT code FROM rt_concepts WHERE organization_id IS NULL LIMIT 1").get();
  assert.ok(concepto, "no hay concepto de retención sembrado sin empresa: la cadena no arranca");

  const r = await fetch(`${base}/withholdings/`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: JSON.stringify({
      concept_code: concepto.code, tax_kind: "RENTA",
      subject_name: "Ganadero", subject_id: documento, subject_id_type: "NIT",
      source_kind: "SOPORTE_COMPRA", source_id: soporte.body.id,
      source_number: soporte.body.doc_number,
      doc_date: hoy(), currency: "COP", base_amount: 500000000, rate_pct: 3.5,
    }),
  });
  assert.equal(r.status, 200, `la retención no quedó: ${(await r.text()).slice(0, 200)}`);

  const c = await fetch(`${base}/withholdings/certificates`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: JSON.stringify({ subject_id: documento, tax_kind: "RENTA",
                           year: Number(hoy().slice(0, 4)) }),
  });
  const cuerpoCert = await c.json().catch(() => null);
  assert.equal(c.status, 200, `el certificado no salió: ${JSON.stringify(cuerpoCert).slice(0, 200)}`);
  return cuerpoCert;
}

test("el consecutivo del certificado de retención tampoco se comparte", async () => {
  const a = await cadenaHastaCertificado(DE_A, "901777666");
  assert.ok(a?.cert_number, `el certificado de A no trae número: ${JSON.stringify(a).slice(0, 200)}`);
  assert.equal(consecutivo(a.cert_number), 1,
    `el primer certificado de la empresa A no salió con el 1: ${a.cert_number}`);

  const b = await cadenaHastaCertificado(DE_B, "901777667");
  assert.equal(consecutivo(b.cert_number), 1,
    `el PRIMER certificado de la empresa B salió con el ${consecutivo(b.cert_number)}: ` +
    "está contando sobre la serie de la A");

  const filas = db.prepare(
    `SELECT organization_id, last_number FROM rt_sequences
      WHERE tax_kind = 'RENTA' ORDER BY organization_id`).all();
  assert.equal(filas.length, 2,
    `se esperaban dos series de retención, una por empresa: ${JSON.stringify(filas)}`);
  assert.ok(filas.every(f => f.organization_id != null),
    "hay una serie de certificados sin empresa: ese certificado no se puede atribuir");
});
