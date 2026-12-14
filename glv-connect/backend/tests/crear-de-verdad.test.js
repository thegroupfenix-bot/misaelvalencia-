"use strict";
// GOS-231 · Crear de verdad: el camino feliz de cada alta.
//
// EL HUECO QUE ESTA PRUEBA LLENA, Y CÓMO SE DESCUBRIÓ
//
// Ya existía un barrido que manda `{}` a TODAS las rutas de escritura y exige
// que ninguna devuelva 500. Pasaba en verde mientras los tres documentos
// comerciales del negocio no se podían emitir (GOS-229).
//
// La razón es simple y vale escribirla: con un cuerpo vacío la ruta responde
// **400 antes de llegar al motor**. O sea, el barrido medía el camino del
// RECHAZO, que estaba perfecto, y nunca el del éxito.
//
// **Una ruta puede validar impecablemente y ser incapaz de hacer su trabajo.**
// Eso es lo que pasó: la validación funcionaba, y la inserción fallaba por una
// columna que no existía y por una serie que entregaba un número ya usado.
//
// ─── CÓMO SE MIDE ACÁ ───────────────────────────────────────────────────────
//
// Cada alta se ejerce con un cuerpo VÁLIDO —leído del contrato de su ruta, no
// inventado— y se exige que responda 2xx. Lo que se caza es el 500 y la falta
// de respuesta; un 400 acá también es un fallo, porque significa que el cuerpo
// que el contrato pide no alcanza para crear.
//
// ─── LA LISTA ES PARCIAL A PROPÓSITO, Y SOLO PUEDE CRECER ───────────────────
//
// No se puede adivinar un cuerpo válido para doscientas rutas: un cuerpo
// inventado produciría un 400 y la prueba acusaría a la ruta de algo que es
// culpa del cuerpo. Así que acá están las altas que una persona usa a diario, y
// la regla es que la lista CRECE: cada vez que alguien toque un alta que no
// esté, se agrega.
//
// El tiempo límite de cada llamada es parte de la medición: el defecto que esto
// viene a cazar no devolvía error, dejaba la petición esperando.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-crear-de-verdad";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let base, server, call, ADMIN;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  call = H.client(base);
  ADMIN = H.seed("crear_admin", "SUPER_ADMIN");
});
after(() => server && server.close());

// El corte es parte de la prueba: sin él, una regresión del manejador sin red
// dejaría la suite ESPERANDO en vez de fallar, y una suite que espera es peor
// que una que falla.
async function crear(method, path, body) {
  const corte = AbortSignal.timeout(10000);
  const res = await fetch(`${base}${path}`, {
    method, signal: corte,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${ADMIN.token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// Un cliente de verdad, que varias altas necesitan como prerrequisito.
let CLIENTE;
before(() => {
  CLIENTE = db.prepare(`INSERT INTO clients
    (type, name, company, tax_id, email, glv_code, active, created_at)
    VALUES ('EMPRESA',?,?,?,?,?,1,datetime('now'))`)
    .run("Comprador de prueba", "Comprador de prueba SAS",
         `900${Date.now() % 1e6}`, `cdv${Date.now()}@t.glv`, `CLI-CDV-${Date.now()}`)
    .lastInsertRowid;
});

// ─── LAS ALTAS ──────────────────────────────────────────────────────────────
//
// Cada entrada: qué se crea, con qué cuerpo, y de dónde salió el contrato.

test("POST /documents · un SCO se emite", async () => {
  // El contrato: type, client, product (o commercial_data) y destination son
  // obligatorios; el resto es opcional. Leído del propio enrutador.
  const r = await crear("POST", "/documents", {
    type: "SCO", client: "Comprador de prueba", destination: "Jebel Ali",
    product: "Ovinos (Animales Vivos)", product_category: "LIVE_ANIMALS",
    price_per_kg: 5.7, total_value: 17955000, currency: "USD",
    date: "2027-02-10",
  });
  assert.equal(r.status, 201,
    "emitir un SCO es el alta más usada del negocio: " + JSON.stringify(r.body));
  assert.ok(r.body.id);
});

test("POST /operations · una operación se crea", async () => {
  const r = await crear("POST", "/operations", {
    product_category: "AGRO", product_detail: "Urea granulada",
    origin_country: "CO", destination_country: "DZ", incoterm: "CIF",
    currency: "USD", shipment_qty: 25000, unit_type: "TM", unit_price: 410,
    contract_value: 123000000, num_shipments: 12, client_id: CLIENTE,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(r.body.id, "la operación salió sin código");
});

test("POST /clients · un cliente se crea", async () => {
  const r = await crear("POST", "/clients", {
    type: "EMPRESA", name: "Nuevo Comprador LLC", company: "Nuevo Comprador LLC",
    tax_id: `901${Date.now() % 1e6}`, email: `nc${Date.now()}@t.glv`,
    country: "AE",
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
});

test("POST /livestock/lots · un lote se crea", async () => {
  const especie = db.prepare(
    "SELECT code FROM animal_species WHERE active = 1 LIMIT 1").get().code;
  const r = await crear("POST", "/livestock/lots", {
    species_code: especie, head_count: 500, avg_weight_kg: 45,
    origin_country: "CO", destination_country: "DZ",
    client_name: "Comprador de prueba", operation_kind: "EXPORTACION",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.id ?? r.body.lot_id, "el lote salió sin número");
});

test("POST /accounting/vouchers · un comprobante de diario se guarda", async () => {
  // Hace falta catálogo: se siembran las clases y dos cuentas imputables.
  assert.ok((await crear("POST", "/accounting/accounts/seed")).status === 200);
  for (const c of [{ code: "11", name: "Disponible" },
                   { code: "1105", name: "Caja" },
                   { code: "41", name: "Operacionales" },
                   { code: "4135", name: "Servicio de transporte" }]) {
    const r = await crear("POST", "/accounting/accounts", c);
    assert.equal(r.status, 200, `${c.code}: ${JSON.stringify(r.body)}`);
  }
  const r = await crear("POST", "/accounting/vouchers", {
    voucher_date: "2027-02-10", description: "Cobro de flete",
    lines: [{ account_code: "1105", debit: "1000000" },
            { account_code: "4135", credit: "1000000" }],
    post: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "CONTABILIZADO");
});

test("POST /cash-documents/funds · un fondo de caja menor se crea", async () => {
  const r = await crear("POST", "/cash-documents/funds", {
    fund_code: `CDV-${Date.now()}`, name: "Fondo de prueba", currency: "COP",
    assigned_amount: 2000000, holder_id: ADMIN.id, area: "OPERACIONES",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("POST /suppliers · un proveedor se crea", async () => {
  const r = await crear("POST", "/suppliers", {
    legal_name: "Transportes del Norte SAS", tax_id: `902${Date.now() % 1e6}`,
    supplier_kind: "RECURRENTE", country: "CO",
    email: `prov${Date.now()}@t.glv`,
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
});

test("POST /tasks · una tarea se crea", async () => {
  // EL CONTRATO REAL, leído del enrutador: la prioridad va en minúsculas
  // —`low`, `medium`, `high`, `critical`— y el módulo es obligatorio y de una
  // lista cerrada. Mi primera versión mandaba «MEDIA» y la ruta la rechazó.
  const r = await crear("POST", "/tasks", {
    title: "Revisar el expediente del lote",
    description: "Prueba del camino feliz",
    module: "operations", priority: "medium", assigned_to: ADMIN.id,
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
});

test("un rechazo de tarea NOMBRA los valores válidos", async () => {
  // Al escribir la prueba de arriba mandé «MEDIA» y la ruta respondió
  // «Prioridad inválida: MEDIA» sin decir cuáles valen, así que tuve que ir a
  // leer el código. Lo que a mí me costó una lectura, a quien integra le cuesta
  // una llamada a soporte: el enrutador sabe la lista y no la decía.
  const p = await crear("POST", "/tasks", {
    title: "x", module: "operations", priority: "MEDIA" });
  assert.equal(p.status, 400);
  assert.deepEqual(p.body.valid, ["low", "medium", "high", "critical"],
    "el rechazo tiene que traer los válidos: " + JSON.stringify(p.body));

  const m = await crear("POST", "/tasks", {
    title: "x", module: "lo_que_sea", priority: "medium" });
  assert.equal(m.status, 400);
  assert.ok(Array.isArray(m.body.valid) && m.body.valid.includes("operations"),
    "y el de módulo también: " + JSON.stringify(m.body));
});

// ─── El resguardo contra esta prueba misma ──────────────────────────────────

test("esta prueba ejerce altas de verdad y no solo rechazos", () => {
  // Si alguien «arreglara» una de las de arriba aflojando la afirmación a
  // «cualquier respuesta sirve», la prueba volvería a medir lo que el barrido
  // de cuerpo vacío ya medía, y el hueco se reabriría sin que nada avise.
  const fuente = require("node:fs").readFileSync(__filename, "utf8");
  const altas = (fuente.match(/await crear\("POST"/g) || []).length;
  assert.ok(altas >= 8,
    `esta prueba ejerce ${altas} altas. Si el número bajó, se quitó cobertura ` +
    `del camino feliz, que es exactamente el hueco por el que pasó GOS-229.`);
  const laxas = fuente.match(/assert\.ok\(r\.status\b[^)]*>=\s*200[^)]*\)/g) || [];
  assert.deepEqual(laxas, [],
    "hay afirmaciones que aceptan cualquier respuesta 2xx abierta: eso vuelve " +
    "la prueba a medir «no se cayó» en vez de «creó»");
});
