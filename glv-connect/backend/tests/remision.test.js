"use strict";
// ─── GOS-123 · LA REMISIÓN, Y EL NÚMERO CONTRA EL QUE SE RECLAMA ────────────
//
// Es la mitad que faltaba del punto 6 del inventario de soportes: el acta de
// recibo estaba hecha desde GOS-66 y la remisión no existía.
//
// EL HUECO QUE CIERRA, Y ES DE PLATA
//
// El acta comparaba lo recibido contra `planned_kg`: lo PLANEADO. Y lo planeado
// no es lo que salió. Las dos direcciones cuestan:
//
//   se planean 32.000, la báscula da 31.400 —el camión no cargó más— y llegan
//   31.400: contra el plan hay un faltante de 600 kg que se le reclama a un
//   transportador que entregó todo lo que recibió;
//
//   se planean 30.000, se cargan 32.000 y llegan 31.400: contra el plan SOBRAN
//   1.400 y el faltante real de 600 no lo ve nadie.
//
// Las dos están medidas acá abajo.

const { test, before, after, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-remision";
process.env.NODE_ENV = "test";

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server;
  call = H.client(s.base);
});
after(() => srv && srv.close());

const ADMIN = H.seed("rem_admin", "SUPER_ADMIN");

let seq = 0;

// El despacho que la remisión necesita. Se siembra con COLUMNAS EXPLÍCITAS y no
// armando el INSERT con `Object.keys`, por dos razones y ninguna es estética:
//
//   `ct_dispatches` tiene alcance de empresa desde GOS-72 y una fila sin
//   empresa es invisible para toda consulta acotada: el arnés quedaría
//   probando que no hay despachos;
//
//   y la detectora de arneses irreales comprueba que el INSERT NOMBRE
//   `organization_id`. Con el nombre de la columna escondido dentro de un
//   `Object.keys(cols)` no lo puede ver, y tiene razón en no poder: la columna
//   podría desaparecer del objeto y nada avisaría. Mi primera versión intentó
//   contentarla con una variable señuelo, que es apagar la detectora en vez de
//   escribir el arnés como el sistema escribe.
function despacho(over = {}) {
  const organization_id = db.prepare(
    "SELECT organization_id FROM users WHERE id = ?").get(ADMIN.id).organization_id;
  const d = { dispatch_code: `DSP-REM-${++seq}`, state: "CREADO",
    carrier_name: "Transportes Remisión", vehicle_plate: "REM100",
    driver_name: "Luis Díaz", driver_document: "79123456",
    client_name: "Cliente Remisión", product: "Urea granular",
    origin: "Cartagena", destination: "Bogotá",
    cargo_measure: "PESO", planned_kg: 32000, planned_units: null,
    net_kg: null, lot_ref: null, seal_numbers: null, ...over };
  return db.prepare(`INSERT INTO ct_dispatches
    (dispatch_code, state, carrier_name, vehicle_plate, driver_name, driver_document,
     client_name, product, origin, destination, cargo_measure, planned_kg,
     planned_units, net_kg, lot_ref, seal_numbers, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    d.dispatch_code, d.state, d.carrier_name, d.vehicle_plate, d.driver_name,
    d.driver_document, d.client_name, d.product, d.origin, d.destination,
    d.cargo_measure, d.planned_kg, d.planned_units, d.net_kg, d.lot_ref,
    d.seal_numbers, organization_id).lastInsertRowid;
}

const emitir = (dispatchId, body = {}) => call("POST", "/remissions",
  { token: ADMIN.token, body: { dispatch_id: dispatchId, ...body } });

describe("La remisión", () => {

// ─── 1 · SE DERIVA DEL DESPACHO, NO SE TECLEA ───────────────────────────────

test("toma el peso de la BÁSCULA cuando el despacho ya se pesó", async () => {
  const id = despacho({ planned_kg: 32000, net_kg: 31400 });
  const r = await emitir(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.quantity_source, "PESAJE");
  assert.equal(r.body.net_kg, 31400,
    "lo que viaja es el neto de la báscula, no lo planeado");
  // GOS-126 · El código lleva la EMPRESA: `REM-GLV-2026-00001`. Dos empresas
  // del grupo no comparten numeración, y el código dice cuál lo emitió sin
  // tener que ir a buscar la fila.
  assert.match(r.body.remission_code, /^REM-[A-Z]+-\d{4}-\d{5}$/,
    `el código tiene que llevar la empresa: ${r.body.remission_code}`);
});

test("copia la carga y el vehículo del despacho, sin pedirlos", async () => {
  const id = despacho({ net_kg: 30000, lot_ref: "L-REM-9", seal_numbers: "S-1,S-2" });
  const r = await emitir(id);
  const fila = db.prepare("SELECT * FROM ct_remissions WHERE id = ?").get(r.body.id);
  assert.equal(fila.product, "Urea granular");
  assert.equal(fila.vehicle_plate, "REM100");
  assert.equal(fila.driver_name, "Luis Díaz");
  assert.equal(fila.lot_ref, "L-REM-9");
  assert.equal(fila.seal_numbers, "S-1,S-2");
  assert.equal(fila.client_name, "Cliente Remisión");
});

test("si no hay pesaje la emite del PLAN, y lo DICE", async () => {
  // Hay operaciones donde el papel sale antes de la báscula, así que no se
  // bloquea. Lo que no puede es callarlo: contra un plan el reclamo vuelve a
  // comparar contra algo que nadie entregó.
  const id = despacho({ planned_kg: 32000 });
  const r = await emitir(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.quantity_source, "PLAN");
  assert.ok(r.body.avisos.some(a => /PLAN/.test(a) && /nadie entregó/.test(a)));
});

test("un despacho sin peso ni unidades no produce remisión", async () => {
  const id = despacho({ planned_kg: null, planned_units: null });
  const r = await emitir(id);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "DESPACHO_SIN_CANTIDAD");
});

test("la cantidad es una FOTO: cambiar el despacho no cambia el papel", async () => {
  // Un documento que cambia después de firmado no es un documento.
  const id = despacho({ net_kg: 31400 });
  const r = await emitir(id);
  db.prepare("UPDATE ct_dispatches SET net_kg = 25000 WHERE id = ?").run(id);
  const fila = db.prepare("SELECT net_kg FROM ct_remissions WHERE id = ?").get(r.body.id);
  assert.equal(fila.net_kg, 31400);
});

// ─── 2 · UNA SOLA VIVA, Y LA FIRMA ──────────────────────────────────────────

test("dos remisiones vivas del mismo despacho no se permiten", async () => {
  const id = despacho({ net_kg: 31400 });
  const primera = await emitir(id);
  assert.equal(primera.status, 200);
  const segunda = await emitir(id);
  assert.equal(segunda.status, 400, JSON.stringify(segunda.body));
  assert.equal(segunda.body.error, "YA_TIENE_REMISION");
  assert.equal(segunda.body.remission_code, primera.body.remission_code,
    "dice cuál es la que ya existe, que es lo que hace falta para decidir");
});

test("anulada la primera, se puede emitir otra", async () => {
  const id = despacho({ net_kg: 31400 });
  const primera = await emitir(id);
  const anul = await call("POST", `/remissions/${primera.body.id}/anular`,
    { token: ADMIN.token, body: { reason: "el camión cambió de placa" } });
  assert.equal(anul.status, 200, JSON.stringify(anul.body));
  const segunda = await emitir(id);
  assert.equal(segunda.status, 200, JSON.stringify(segunda.body));
});

test("anular sin motivo se rechaza", async () => {
  const id = despacho({ net_kg: 31400 });
  const r = await emitir(id);
  const anul = await call("POST", `/remissions/${r.body.id}/anular`,
    { token: ADMIN.token, body: {} });
  assert.equal(anul.status, 400);
  assert.equal(anul.body.error, "MOTIVO_REQUERIDO");
});

test("la firma necesita nombre Y documento", async () => {
  const id = despacho({ net_kg: 31400 });
  const r = await emitir(id);
  const soloNombre = await call("POST", `/remissions/${r.body.id}/firmar`,
    { token: ADMIN.token, body: { received_by_name: "Luis Díaz" } });
  assert.equal(soloNombre.status, 400);
  assert.equal(soloNombre.body.error, "FIRMA_INCOMPLETA");

  const completa = await call("POST", `/remissions/${r.body.id}/firmar`,
    { token: ADMIN.token,
      body: { received_by_name: "Luis Díaz", received_by_document: "79123456" } });
  assert.equal(completa.status, 200, JSON.stringify(completa.body));
  const fila = db.prepare("SELECT * FROM ct_remissions WHERE id = ?").get(r.body.id);
  assert.ok(fila.signed_at, "queda la fecha de la firma");
});

test("sin firma la remisión lo advierte al emitirse", async () => {
  const id = despacho({ net_kg: 31400 });
  const r = await emitir(id);
  assert.ok(r.body.avisos.some(a => /prueba que alguien escribió/.test(a)));
});

// ─── 3 · LO QUE DE VERDAD IMPORTA: CONTRA QUÉ SE RECLAMA ────────────────────

// El acta responde 201, no 200: la ruta de receptions CREA un recurso. Lo
// escribí esperando 200 y las tres pruebas de comparación fallaron con el
// cuerpo CORRECTO dentro del mensaje de error, que es la forma más clara de
// descubrir que lo equivocado era mi expectativa y no el sistema.
const acta = (dispatchId, kg) => call("POST", "/receptions", { token: ADMIN.token,
  body: { dispatch_id: dispatchId, place: "BODEGA_CLIENTE", received_kg: kg } });
const CREADO = 201;

test("con remisión, el faltante se mide contra lo ENTREGADO", async () => {
  // El caso que costaba plata: se planean 32.000, la báscula da 31.400 —el
  // camión no cargó más— y llegan 31.400. Contra el plan había un faltante de
  // 600 kg reclamado a un transportador que entregó todo lo que recibió.
  const id = despacho({ planned_kg: 32000, net_kg: 31400 });
  const rem = await emitir(id);
  assert.equal(rem.body.net_kg, 31400);

  const a = await acta(id, 31400);
  assert.equal(a.status, CREADO, JSON.stringify(a.body));
  assert.equal(a.body.comparado_contra, "REMISION");
  assert.equal(a.body.despachado_kg, 31400, "se compara contra la remisión");
  assert.equal(a.body.diferencia_kg, 0, "y no hay faltante, porque no lo hubo");
  assert.equal(a.body.hay_diferencia, false);
  assert.equal(a.body.remission_code, rem.body.remission_code);
});

test("y el faltante REAL sí aparece, aunque el plan dijera otra cosa", async () => {
  // La otra dirección: se planean 30.000, se cargan 32.000 y llegan 31.400.
  // Contra el plan SOBRABAN 1.400 y el faltante real de 600 no lo veía nadie.
  const id = despacho({ planned_kg: 30000, net_kg: 32000 });
  await emitir(id);
  const a = await acta(id, 31400);
  assert.equal(a.status, CREADO, JSON.stringify(a.body));
  assert.equal(a.body.despachado_kg, 32000);
  assert.equal(a.body.diferencia_kg, 600);
  assert.equal(a.body.falta, true, "faltan 600 kg, y contra el plan habrían sobrado 1.400");
});

test("sin remisión se compara contra el plan, y el acta lo DICE", async () => {
  const id = despacho({ planned_kg: 32000, net_kg: 31400 });
  const a = await acta(id, 31400);
  assert.equal(a.status, CREADO, JSON.stringify(a.body));
  assert.equal(a.body.comparado_contra, "PLAN");
  assert.equal(a.body.despachado_kg, 32000);
  assert.equal(a.body.diferencia_kg, 600);
  assert.match(a.body.aviso_comparacion, /no prueba/,
    "el acta avisa de que un faltante medido contra un plan es más débil");
});

test("el acta GUARDA contra qué se comparó, y no lo vuelve a deducir", async () => {
  // Si la remisión se anula mañana, el acta tiene que seguir diciendo la cifra
  // contra la que se levantó. Un acta que cambia de número porque alguien
  // reemitió el papel no sirve en un reclamo.
  const id = despacho({ planned_kg: 32000, net_kg: 31400 });
  const rem = await emitir(id);
  const a = await acta(id, 31400);
  assert.equal(a.body.comparado_contra, "REMISION");

  await call("POST", `/remissions/${rem.body.id}/anular`,
    { token: ADMIN.token, body: { reason: "se anuló después del descargue" } });

  const leida = await call("GET", `/receptions/despacho/${id}`, { token: ADMIN.token });
  assert.equal(leida.body.acta.comparado_contra, "REMISION");
  assert.equal(leida.body.acta.despachado_kg, 31400,
    "sigue diciendo la cifra contra la que se levantó");
});

// ─── 4 · ALCANCE Y CONSULTA ─────────────────────────────────────────────────

test("la remisión de otra empresa no se ve ni se emite", async () => {
  const otraOrg = db.prepare(`INSERT INTO organizations (code,name,kind,status,base_currency)
    VALUES ('REMB','Empresa B remisión','PROPIA','ACTIVA','USD')`).run().lastInsertRowid;
  const deB = H.seed("rem_b", "SUPER_ADMIN", { orgId: otraOrg });

  const id = despacho({ net_kg: 31400 });
  const mia = await emitir(id);
  assert.equal(mia.status, 200);

  const intento = await call("POST", "/remissions",
    { token: deB.token, body: { dispatch_id: id } });
  assert.equal(intento.status, 404, JSON.stringify(intento.body));
  assert.equal(intento.body.error, "DESPACHO_NO_DISPONIBLE");

  const lista = await call("GET", "/remissions", { token: deB.token });
  assert.ok(!lista.body.remissions.some(r => r.id === mia.body.id));
});

test("las remisiones de un despacho se consultan, y se sabe cuál está viva", async () => {
  const id = despacho({ net_kg: 31400 });
  const primera = await emitir(id);
  await call("POST", `/remissions/${primera.body.id}/anular`,
    { token: ADMIN.token, body: { reason: "error de placa" } });
  const segunda = await emitir(id);

  const r = await call("GET", `/remissions/despacho/${id}`, { token: ADMIN.token });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 2, "las dos quedan en la historia");
  assert.equal(r.body.viva.id, segunda.body.id, "y se sabe cuál vale hoy");
});

});
