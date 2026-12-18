"use strict";
// GOS-249 · El barrido de cifras, cuarta tanda: seguridad y salud en el
// trabajo, el tope de caja menor, el certificado del lote de carne y la
// vigencia de la cotización.
//
// LO QUE DISTINGUE A ESTA TANDA: casi todo lo que se cerró acá no es dinero,
// es CUMPLIMIENTO. Las cifras de la matriz de peligros deciden si un trabajo se
// puede hacer; los días perdidos de un accidente entran en los indicadores que
// se reportan; los puntos de la autoevaluación son la calificación del sistema
// de gestión; y los kilos del certificado halal o kósher los compara la
// autoridad del país de destino con lo que llega al puerto.
//
// Y DOS TERCIOS DE LO QUE EL MEDIDOR MARCABA NO ERA DEFECTO. Antes de tocar
// nada medí uno por uno: el dictamen veterinario deriva sus cabezas de la lista
// de evaluaciones, la remisión toma su peso del despacho, el acta de recibo y
// el tiquete de báscula ya leen con el lector de cifras, la matriz de riesgos
// exige enteros —así que «1.500» se cae por no ser entero— y la cantidad de una
// cotización exige un número de JavaScript. Seis módulos que no había que
// tocar, y tocarlos habría sido agregar guardas sobre guardas.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-barrido-4";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const fecha = require("../utils/fechaLocal");
const db = H.db;

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("barrido4", "SUPER_ADMIN");
  for (const m of ["sst", "cash-documents", "meat-export", "commercial"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(U.id, m);
  }
});
after(() => server && server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const AMBIGUO = (r, campo) => {
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO", JSON.stringify(r.body));
  if (campo) assert.equal(r.body.field, campo, JSON.stringify(r.body));
};

// ─── La matriz de peligros (GTC 45) ─────────────────────────────────────────

test("la gente expuesta a un peligro no puede ser 1,5", async () => {
  // La matriz de peligros es el documento que se le muestra al ministerio. Una
  // matriz que dice que hay 1,5 personas expuestas a un riesgo alto no se
  // puede presentar a nadie.
  const r = await call("POST", "/sst/hazards", {
    activity: "Limpieza de bodega", hazard_desc: "Polvo de grano",
    nd: 6, ne: 3, nc: 25, exposed_count: "1.500",
  });
  AMBIGUO(r, "exposed_count");
});

test("los niveles de la GTC 45 deciden si un trabajo se puede hacer", async () => {
  // `nd`, `ne` y `nc` son escalas cortas —la deficiencia va de 0 a 10— así que
  // una cifra con separador de miles no tiene lectura posible, y entraba igual.
  const r = await call("POST", "/sst/hazards", {
    activity: "Trabajo en altura", hazard_desc: "Caída", nd: "1.500", ne: 3, nc: 25,
  });
  AMBIGUO(r, "nd");

  // Y la buena entra con su nivel de riesgo calculado: el arreglo no cerró la
  // puerta buena.
  const bien = await call("POST", "/sst/hazards", {
    activity: "Trabajo en altura", hazard_desc: "Caída", nd: 6, ne: 3, nc: 25,
    exposed_count: 4,
  });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const h = db.prepare(
    "SELECT nd, exposed_count e, nr, risk_level FROM sst_hazards WHERE id=?")
    .get(bien.body.id ?? bien.body.data?.id);
  assert.equal(h.nd, 6);
  assert.equal(h.e, 4);
  assert.ok(h.nr > 0, `el nivel de riesgo no se calculó: ${JSON.stringify(h)}`);
});

// ─── El accidente de trabajo ────────────────────────────────────────────────

test("los días perdidos de un accidente entran en los indicadores que se reportan", async () => {
  // Un accidente con 1,5 días perdidos en vez de 1.500 baja la severidad del
  // año entero, y la severidad es uno de los indicadores de la Resolución 0312.
  const r = await call("POST", "/sst/incidents", {
    incident_type: "ACCIDENTE", occurred_at: "2026-12-01T08:00",
    description: "Caída desde plataforma", person_name: "Prueba Prueba",
    lost_days: "1.500",
  });
  AMBIGUO(r, "lost_days");
});

// ─── El plan anual y su presupuesto ─────────────────────────────────────────

test("el presupuesto del plan anual de SST no entra ambiguo", async () => {
  // Es la cifra con la que se demuestra que el sistema de gestión tiene
  // recursos asignados. Un presupuesto de 25 pesos no se puede presentar.
  const r = await call("POST", "/sst/plans", { year: 2027, budget: "25.000.000" });
  AMBIGUO(r, "budget");

  const bien = await call("POST", "/sst/plans", { year: 2028, budget: "25000000" });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const p = db.prepare("SELECT budget b FROM sst_annual_plans WHERE year=2028").get();
  assert.equal(typeof p.b, "number");
  assert.equal(p.b, 25_000_000);
});

// ─── La autoevaluación de los estándares mínimos ────────────────────────────

test("los puntos de la autoevaluación se validan ANTES de escribir los sesenta", async () => {
  // De la suma de estos puntos sale la calificación del sistema de gestión
  // —aceptable, moderadamente aceptable o crítico—. Entraban con
  // `Number(x) || 0`, que convierte cualquier texto en cero: un estándar
  // cumplido se registraba en cero y la calificación bajaba sin avisar.
  const a = await call("POST", "/sst/assessments", { year: 2027 });
  assert.ok([200, 201].includes(a.status), JSON.stringify(a.body));
  const id = a.body.id ?? a.body.data?.id;

  const r = await call("PUT", `/sst/assessments/${id}/items`, {
    items: [
      { standard_code: "1.1.1", max_score: 0.5, obtained: 0.5, complies: "SI" },
      { standard_code: "1.1.2", max_score: "1.500", obtained: 0.5, complies: "SI" },
    ],
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
  assert.equal(r.body.item, 2, `nombró el estándar ${r.body.item}`);

  // Y ninguno de los dos quedó escrito: son sesenta estándares, y un rechazo a
  // mitad de camino dejaría la autoevaluación a medias.
  const n = db.prepare(
    "SELECT COUNT(*) n FROM sst_self_assessment_items WHERE assessment_id=?").get(id).n;
  assert.equal(n, 0, "el rechazo dejó estándares escritos a medias");
});

// ─── El tope de caja menor ──────────────────────────────────────────────────

test("el tope de un gasto de caja menor no entra ambiguo", async () => {
  // Son las tres cifras que deciden qué se puede pagar sin pedir permiso. Un
  // tope de 500.000 tecleado con separador quedaba en 500 y la regla bloqueaba
  // todo; al revés, el monto desde el que se exige autorización leído mil
  // veces mayor deja pasar todo sin autorizar, y eso no se nota hasta la
  // auditoría.
  const r = await call("POST", "/cash-documents/expense-rules",
    { expense_category: "PAPELERIA", currency: "COP", max_amount: "500.000" });
  AMBIGUO(r, "max_amount");

  const bien = await call("POST", "/cash-documents/expense-rules",
    { expense_category: "PAPELERIA", currency: "COP", max_amount: "500000",
      requires_auth_above: 0 });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const g = db.prepare(`SELECT max_amount m, requires_auth_above r
    FROM cj_expense_rules ORDER BY id DESC LIMIT 1`).get();
  assert.equal(typeof g.m, "number");
  assert.equal(g.m, 500_000);
  // El cero es legítimo acá: significa «siempre exige autorización», que es
  // una regla real. Convertirlo en nulo diría «no hay regla».
  assert.equal(g.r, 0, "el cero informado se perdió");
});

// ─── El certificado del lote de carne ───────────────────────────────────────

test("los kilos del certificado halal o kósher no entran ambiguos", () => {
  // El certificado viaja con el embarque y la autoridad del destino compara lo
  // que dice con lo que llega. Un certificado por 1,5 kg cuando llegan 1.500 es
  // una discrepancia documental en el puerto de destino, que es donde cuesta
  // más caro descubrirla.
  const me = require("../services/meatExport");
  const r = me.recordCertificate({ lotCode: "LOTE-AMB", scheme: "HALAL",
    certificateNumber: "H-001", quantityKg: "1.500" }, U.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error, "NUMERO_AMBIGUO");
  assert.equal(r.field, "quantity_kg");
});

// ─── La vigencia de la cotización ───────────────────────────────────────────

test("los días de validez de una cotización no entran ambiguos", async () => {
  // De ellos sale la FECHA de vencimiento: con "1.500" la cotización vencía en
  // día y medio en vez de en quince días, y el cliente la recibía ya vencida.
  const r = await call("POST", "/commercial/quotes", {
    origin_country: "CO", destination_country: "IQ", quantity: 1000,
    incoterm: "CFR", currency: "USD", validity_days: "1.500",
  });
  AMBIGUO(r, "validity_days");

  const bien = await call("POST", "/commercial/quotes", {
    origin_country: "CO", destination_country: "IQ", quantity: 1000,
    incoterm: "CFR", currency: "USD", validity_days: "30",
  });
  assert.ok([200, 201].includes(bien.status), JSON.stringify(bien.body));
  const q = db.prepare(
    "SELECT validity_days d, valid_until v FROM commercial_quotes WHERE id=?")
    .get(bien.body.id ?? bien.body.quote?.id);
  assert.equal(typeof q.d, "number");
  assert.equal(q.d, 30);
  // Y la fecha de vencimiento se corresponde: si los días se guardaran bien y
  // la fecha se calculara con el texto, la cotización diría treinta días y
  // vencería en día y medio.
  const dias = Math.round(
    // GOS-472 · El hoy de la OPERACIÓN, no el de UTC. La vigencia que devuelve
    // el servidor se calcula con la fecha local; restarle el día de UTC daría 29
    // en vez de 30 entre las 19:00 y la medianoche de Bogotá.
    (Date.parse(`${q.v}T12:00:00Z`) - Date.parse(`${fecha.hoy()}T12:00:00Z`))
    / 86_400_000);
  assert.equal(dias, 30, `la fecha de vencimiento está a ${dias} días y dice 30`);
});
