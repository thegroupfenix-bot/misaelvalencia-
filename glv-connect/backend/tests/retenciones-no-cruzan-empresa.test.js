"use strict";
// GOS-241 · La retención practicada y la orden de servicio, vistas desde la
// otra empresa.
//
// POR QUÉ ESTE CICLO SALIÓ DISTINTO A LOS CINCO ANTERIORES
//
// Medí cuatro tablas de la lista y **ya filtraban bien**: el módulo de
// retenciones y el de órdenes de servicio se construyeron con alcance desde su
// primer día. No había fuga de conducta.
//
// Eso vale decirlo porque el trabajo de los ciclos anteriores podía dar la
// impresión de que todo el sistema estaba abierto, y no es así: lo que estaba
// abierto eran los módulos viejos, los que nacieron antes de que existiera la
// frontera por empresa.
//
// LO QUE SÍ SE CORRIGIÓ fue la forma: seis escrituras de estado de una orden de
// servicio y una lectura de líneas de certificado se apoyaban en la guarda
// vecina —la lectura acotada de unas líneas arriba—. Funcionaba, y una guarda
// vecina se borra en un refactor sin que nada avise. Ahora cada una deriva su
// propio filtro.
//
// ESTA PRUEBA EXISTE PARA QUE LA AFIRMACIÓN «ya filtraban bien» NO SEA UNA
// LECTURA DEL CÓDIGO. Lo que vale es la conducta: una retención es la plata que
// GLV responde ante la DIAN si no la practica, y una orden de servicio es un
// compromiso de pago.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-retenciones";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;
const so = require("../services/serviceOrders");

const ORG_B = H.makeOrg("RTB", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("rt_de_a", "SUPER_ADMIN");
  DE_B = H.seed("rt_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    for (const m of ["withholdings", "service-orders"]) {
      db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
        .run(u.id, m);
    }
  }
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

function retencionDe(quien, base_minor) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id)
    .organization_id;
  // LAS COLUMNAS REALES, leídas del esquema: `subject_name`, `subject_id`,
  // `source_kind`, `source_id`, `base_amount` y `amount` —no `subject_kind` ni
  // `base_minor`, que inventé—. Novena vez en la sesión; esta vez el esquema me
  // corrigió antes de que la prueba afirmara nada.
  return db.prepare(`INSERT INTO rt_withholdings
    (organization_id, tax_kind, concept_code, subject_name, subject_id,
     subject_id_type, source_kind, source_id, source_number,
     base_amount, rate_pct, amount, currency, doc_date, period_year,
     period_month, created_at)
    VALUES (?,'RETEFUENTE','4001','Transportes del Norte','900123456','NIT',
            'FACTURA_PROVEEDOR',1,'FP-1',?,2.5,?,'COP','2027-02-10',
            2027,2,datetime('now'))`)
    .run(org, base_minor, Math.round(base_minor * 0.025)).lastInsertRowid;
}

test("la retención de una empresa no aparece en la lista de la otra", async () => {
  const mia = retencionDe(DE_A, 2000000000);

  const propia = await call("GET", "/withholdings", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const lista = propia.body.withholdings ?? propia.body.retenciones ?? propia.body;
  assert.ok(Array.isArray(lista) ? lista.some(r => r.id === mia)
                                 : JSON.stringify(propia.body).includes(String(mia)),
    "la dueña la ve, o esta prueba no estaría midiendo el cruce: " +
    JSON.stringify(propia.body).slice(0, 200));

  const ajena = await call("GET", "/withholdings", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  const listaB = ajena.body.withholdings ?? ajena.body.retenciones ?? ajena.body;
  const hay = Array.isArray(listaB) && listaB.some(r => r.id === mia);
  assert.equal(hay, false,
    "la retención practicada por una empresa del grupo apareció en la lista de " +
    "otra: es la plata que esa empresa responde ante la DIAN, con el tercero y " +
    "la base gravable");
});

test("la orden de servicio de una empresa no se abre desde la otra", async () => {
  // Se ejerce el servicio directamente: lo que se mide es el alcance, no la
  // ruta.
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(DE_A.id).organization_id;
  const id = db.prepare(`INSERT INTO svc_orders
    (organization_id, order_code, status, service_category, scope, price_basis,
     supplier_name, quantity, unit_price_minor, total_minor, currency,
     created_by, created_at)
    VALUES (?,?,'BORRADOR','TRANSPORTE','Prueba','FIJO','Proveedor de prueba',
            1,50000000,50000000,'COP',?,datetime('now'))`)
    .run(org, `OS-A-${Date.now()}`, DE_A.id).lastInsertRowid;

  // EL NOMBRE REAL de la función, leído de los exports: `una`, no `obtener`.
  const propia = so.una(id, { id: DE_A.id });
  assert.ok(propia.ok, "la dueña la abre: " + JSON.stringify(propia));

  const ajena = so.una(id, { id: DE_B.id });
  assert.equal(ajena.ok, false,
    "la orden de servicio ajena se abrió: es un compromiso de pago con su " +
    "proveedor, su cantidad y su total");
});

test("la empresa B no puede anular la orden de servicio de A", async () => {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(DE_A.id).organization_id;
  const id = db.prepare(`INSERT INTO svc_orders
    (organization_id, order_code, status, service_category, scope, price_basis,
     supplier_name, quantity, unit_price_minor, total_minor, currency,
     created_by, created_at)
    VALUES (?,?,'APROBADA','TRANSPORTE','Prueba','FIJO','Proveedor de prueba',
            1,50000000,50000000,'COP',?,datetime('now'))`)
    .run(org, `OS-A2-${Date.now()}`, DE_A.id).lastInsertRowid;
  const antes = db.prepare("SELECT status FROM svc_orders WHERE id = ?").get(id).status;

  const r = so.anular(id, { reason: "porque quiero", motivo: "porque quiero" },
    { id: DE_B.id });
  assert.equal(r.ok, false, JSON.stringify(r));

  const despues = db.prepare("SELECT status FROM svc_orders WHERE id = ?").get(id).status;
  assert.equal(despues, antes,
    "la orden ajena CAMBIÓ de estado: no alcanza con devolver error, la " +
    "escritura no puede haber ocurrido");
});

test("acotar no es apagar: cada empresa trabaja con lo suyo", async () => {
  const mia = retencionDe(DE_B, 1000000000);
  const propia = await call("GET", "/withholdings", DE_B);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  const lista = propia.body.withholdings ?? propia.body.retenciones ?? propia.body;
  assert.ok(Array.isArray(lista) ? lista.some(r => r.id === mia)
                                 : JSON.stringify(propia.body).includes(String(mia)),
    "la empresa B perdió sus propias retenciones: el filtro acota, no apaga");
});
