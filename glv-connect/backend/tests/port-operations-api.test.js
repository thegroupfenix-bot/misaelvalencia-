"use strict";
// Operación portuaria por HTTP — permisos, reglas de negocio y flujo completo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-port-api";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const portOpsRouter = require("../routes/portOps");

// Tres perfiles distintos para comprobar que el eje de acciones manda.
function seedUser(username, role) {
  db.prepare(`INSERT OR IGNORE INTO users (username, password, role, name, email, active, organization_id)
              VALUES (?,'x',?,?,?,1, (SELECT id FROM organizations WHERE code='GLV'))`).run(username, role, username, `${username}@test.local`);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(username).id;
}
const ADMIN_ID  = seedUser("p_admin",  "SUPER_ADMIN");
const OPER_ID   = seedUser("p_oper",   "LOGISTICS");
const AGENT_ID  = seedUser("p_agente", "AGENTE");
const DIR_ID    = seedUser("p_dir",    "DIRECTOR");

const tok = (id, username, role) =>
  jwt.sign({ id, username, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const ADMIN = tok(ADMIN_ID, "p_admin", "SUPER_ADMIN");
const OPER  = tok(OPER_ID,  "p_oper",  "LOGISTICS");
const AGENT = tok(AGENT_ID, "p_agente","AGENTE");
const DIR   = tok(DIR_ID,   "p_dir",   "DIRECTOR");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/port-ops", portOpsRouter);

let server, base;
before(() => new Promise(r => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* respuesta sin cuerpo */ }
  return { status: res.status, body: json };
}

// ─── Autenticación ───────────────────────────────────────────────────────────

test("sin sesión no se consulta nada", async () => {
  const res = await fetch(`${base}/port-ops/loading-orders`);
  assert.equal(res.status, 401);
});

for (const ruta of ["/loading-orders", "/visits", "/tickets", "/stock",
                    "/warehouse-movements", "/equipment-orders", "/gang-controls"]) {
  test(`sin sesión se rechaza ${ruta}`, async () => {
    const res = await fetch(`${base}/port-ops${ruta}`);
    assert.equal(res.status, 401);
  });
}

// ─── Maestros ────────────────────────────────────────────────────────────────

test("se listan los maestros sembrados", async () => {
  const { status, body } = await call("GET", "/port-ops/masters/scales", ADMIN);
  assert.equal(status, 200);
  assert.ok(body.items.length >= 2);
});

test("un maestro desconocido devuelve 404", async () => {
  const { status } = await call("GET", "/port-ops/masters/inventado", ADMIN);
  assert.equal(status, 404);
});

test("crear transportadora exige NIT y nombre", async () => {
  const { status, body } = await call("POST", "/port-ops/masters/carriers", ADMIN, { name: "Sin NIT" });
  assert.equal(status, 400);
  assert.equal(body.error, "REQUIRED_FIELDS");
});

test("se crea una transportadora", async () => {
  const { status, body } = await call("POST", "/port-ops/masters/carriers", ADMIN,
    { nit: "900123456-1", name: "Transportes del Caribe" });
  assert.equal(status, 200);
  assert.ok(body.id);
});

test("no se repite el NIT de una transportadora", async () => {
  await call("POST", "/port-ops/masters/carriers", ADMIN, { nit: "900999-9", name: "Primera" });
  const { status, body } = await call("POST", "/port-ops/masters/carriers", ADMIN,
    { nit: "900999-9", name: "Repetida" });
  assert.equal(status, 409);
  assert.equal(body.error, "DUPLICATE");
});

test("se crea un vehículo y queda listable", async () => {
  const { status, body } = await call("POST", "/port-ops/masters/vehicles", ADMIN,
    { plate: "WGY123", vehicle_type: "TRACTOCAMION", capacity_kg: 35000, ref_tare_kg: 14500 });
  assert.equal(status, 200);
  const list = await call("GET", "/port-ops/masters/vehicles", ADMIN);
  assert.ok(list.body.items.some(v => v.id === body.id));
});

test("no se repite la placa de un vehículo", async () => {
  await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: "DUP001" });
  const { status } = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: "DUP001" });
  assert.equal(status, 409);
});

// ─── Órdenes de cargue ───────────────────────────────────────────────────────

test("crear orden de cargue exige producto", async () => {
  const { status, body } = await call("POST", "/port-ops/loading-orders", ADMIN, { authorized_kg: 30000 });
  assert.equal(status, 400);
  assert.equal(body.error, "PRODUCT_REQUIRED");
});

test("crear orden de cargue exige cantidad mayor que cero", async () => {
  const { status, body } = await call("POST", "/port-ops/loading-orders", ADMIN,
    { product: "Urea", authorized_kg: 0 });
  assert.equal(status, 400);
  assert.equal(body.error, "AUTHORIZED_KG_REQUIRED");
});

test("la orden nace en borrador con consecutivo", async () => {
  const { status, body } = await call("POST", "/port-ops/loading-orders", ADMIN,
    { product: "Urea granular", authorized_kg: 33000, presentation: "GRANEL" });
  assert.equal(status, 200);
  assert.match(body.order_number, /^OC-/);
  const o = db.prepare("SELECT status FROM loading_orders WHERE id = ?").get(body.id);
  assert.equal(o.status, "BORRADOR");
});

test("quien crea la orden no puede autorizarla aunque tenga el permiso", async () => {
  const c = await call("POST", "/port-ops/loading-orders", DIR, { product: "KCl", authorized_kg: 20000 });
  const a = await call("POST", `/port-ops/loading-orders/${c.body.id}/authorize`, DIR);
  assert.equal(a.status, 403);
  assert.equal(a.body.error, "SELF_APPROVAL_FORBIDDEN");
});

test("sin permiso de aprobar no se llega siquiera a la regla de auto-aprobación", async () => {
  const c = await call("POST", "/port-ops/loading-orders", OPER, { product: "KCl", authorized_kg: 20000 });
  const a = await call("POST", `/port-ops/loading-orders/${c.body.id}/authorize`, OPER);
  assert.equal(a.status, 403);
  assert.match(a.body.error, /Permiso requerido/);
});

test("un director autoriza la orden de otra persona", async () => {
  const c = await call("POST", "/port-ops/loading-orders", OPER, { product: "TSP", authorized_kg: 22000 });
  const a = await call("POST", `/port-ops/loading-orders/${c.body.id}/authorize`, DIR);
  assert.equal(a.status, 200);
  const o = db.prepare("SELECT authorized_by FROM loading_orders WHERE id = ?").get(c.body.id);
  assert.equal(o.authorized_by, DIR_ID);
});

test("otra persona sí autoriza la orden", async () => {
  const c = await call("POST", "/port-ops/loading-orders", OPER, { product: "DAP", authorized_kg: 25000 });
  const a = await call("POST", `/port-ops/loading-orders/${c.body.id}/authorize`, ADMIN);
  assert.equal(a.status, 200);
  const o = db.prepare("SELECT status, authorized_by FROM loading_orders WHERE id = ?").get(c.body.id);
  assert.equal(o.status, "AUTORIZADA");
  assert.equal(o.authorized_by, ADMIN_ID);
});

test("una orden ya autorizada no se vuelve a autorizar", async () => {
  const c = await call("POST", "/port-ops/loading-orders", OPER, { product: "MAP", authorized_kg: 18000 });
  await call("POST", `/port-ops/loading-orders/${c.body.id}/authorize`, ADMIN);
  const again = await call("POST", `/port-ops/loading-orders/${c.body.id}/authorize`, ADMIN);
  assert.equal(again.status, 400);
  assert.equal(again.body.error, "NOT_IN_DRAFT");
});

test("anular una orden exige motivo", async () => {
  const c = await call("POST", "/port-ops/loading-orders", ADMIN, { product: "Urea", authorized_kg: 10000 });
  const { status, body } = await call("POST", `/port-ops/loading-orders/${c.body.id}/annul`, ADMIN, {});
  assert.equal(status, 400);
  assert.equal(body.error, "REASON_REQUIRED");
});

test("la orden anulada conserva el motivo", async () => {
  const c = await call("POST", "/port-ops/loading-orders", ADMIN, { product: "Urea", authorized_kg: 11000 });
  await call("POST", `/port-ops/loading-orders/${c.body.id}/annul`, ADMIN, { reason: "Cliente desistió" });
  const o = db.prepare("SELECT status, annulled_reason FROM loading_orders WHERE id = ?").get(c.body.id);
  assert.equal(o.status, "ANULADA");
  assert.equal(o.annulled_reason, "Cliente desistió");
});

// ─── Visitas ─────────────────────────────────────────────────────────────────

test("no entra un camión con orden sin autorizar", async () => {
  const o = await call("POST", "/port-ops/loading-orders", ADMIN, { product: "Urea", authorized_kg: 30000 });
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `V${Date.now()}` });
  const r = await call("POST", "/port-ops/visits", ADMIN,
    { vehicle_id: v.body.id, loading_order_id: o.body.id });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "ORDER_NOT_AUTHORIZED");
});

test("entra el camión cuando la orden está autorizada", async () => {
  const o = await call("POST", "/port-ops/loading-orders", OPER, { product: "Urea", authorized_kg: 30000 });
  await call("POST", `/port-ops/loading-orders/${o.body.id}/authorize`, ADMIN);
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `W${Date.now()}` });
  const r = await call("POST", "/port-ops/visits", ADMIN,
    { vehicle_id: v.body.id, loading_order_id: o.body.id });
  assert.equal(r.status, 200);
  assert.match(r.body.visit_number, /^VIS-/);
});

test("crear visita exige vehículo", async () => {
  const { status, body } = await call("POST", "/port-ops/visits", ADMIN, {});
  assert.equal(status, 400);
  assert.equal(body.error, "VEHICLE_REQUIRED");
});

test("la visita nace citada y con su evento inicial", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `X${Date.now()}` });
  const r = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const d = await call("GET", `/port-ops/visits/${r.body.id}`, ADMIN);
  assert.equal(d.body.visit.state, "CITADO");
  assert.equal(d.body.events.length, 1);
});

test("el detalle informa qué estados siguen", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `Y${Date.now()}` });
  const r = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const d = await call("GET", `/port-ops/visits/${r.body.id}`, ADMIN);
  assert.ok(d.body.visit.allowed_next.includes("EN_FILA"));
});

test("una transición inválida devuelve 409 con los estados permitidos", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `Z${Date.now()}` });
  const r = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const t = await call("POST", `/port-ops/visits/${r.body.id}/transition`, ADMIN, { to_state: "SALIDO" });
  assert.equal(t.status, 409);
  assert.equal(t.body.error, "INVALID_TRANSITION");
  assert.ok(Array.isArray(t.body.allowed));
});

test("la transición exige el estado destino", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `Q${Date.now()}` });
  const r = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const t = await call("POST", `/port-ops/visits/${r.body.id}/transition`, ADMIN, {});
  assert.equal(t.status, 400);
});

// ─── Tiquetes por HTTP ───────────────────────────────────────────────────────

test("el tiquete rechaza peso inválido", async () => {
  const { status, body } = await call("POST", "/port-ops/tickets", ADMIN,
    { weigh_type: "TARA", weight_kg: 0 });
  assert.equal(status, 400);
  assert.equal(body.error, "INVALID_WEIGHT");
});

test("flujo completo de pesaje por HTTP", async () => {
  const t = await call("POST", "/port-ops/tickets", ADMIN,
    { weigh_type: "TARA", weight_kg: 14500, operation_kind: "CARGUE", product: "Urea granular" });
  assert.equal(t.status, 200);
  const c = await call("POST", `/port-ops/tickets/${t.body.id}/close`, ADMIN,
    { weight_kg: 48200, driver_signed: true });
  assert.equal(c.status, 200);
  assert.equal(c.body.net_kg, 33700);
});

test("anular tiquete por HTTP exige motivo", async () => {
  const t = await call("POST", "/port-ops/tickets", ADMIN, { weigh_type: "TARA", weight_kg: 13000 });
  const a = await call("POST", `/port-ops/tickets/${t.body.id}/annul`, ADMIN, {});
  assert.equal(a.status, 400);
  assert.equal(a.body.error, "REASON_REQUIRED");
});

// ─── Planilla y pase ─────────────────────────────────────────────────────────

test("la planilla exige un tiquete cerrado", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `P${Date.now()}` });
  const vis = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const t = await call("POST", "/port-ops/tickets", ADMIN, { weigh_type: "TARA", weight_kg: 14000 });
  const d = await call("POST", "/port-ops/dispatch-sheets", ADMIN,
    { visit_id: vis.body.id, weight_ticket_id: t.body.id });
  assert.equal(d.status, 400);
  assert.equal(d.body.error, "TICKET_NOT_CLOSED");
});

test("la planilla toma el neto del tiquete cerrado", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `R${Date.now()}` });
  const vis = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const t = await call("POST", "/port-ops/tickets", ADMIN, { weigh_type: "TARA", weight_kg: 15000 });
  await call("POST", `/port-ops/tickets/${t.body.id}/close`, ADMIN, { weight_kg: 49000 });
  const d = await call("POST", "/port-ops/dispatch-sheets", ADMIN,
    { visit_id: vis.body.id, weight_ticket_id: t.body.id });
  assert.equal(d.status, 200);
  const sheet = db.prepare("SELECT net_kg FROM dispatch_sheets WHERE id = ?").get(d.body.id);
  assert.equal(sheet.net_kg, 34000);
});

test("el pase no se emite si la visita no está documentada", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `S${Date.now()}` });
  const vis = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  const p = await call("POST", "/port-ops/exit-passes", ADMIN, { visit_id: vis.body.id });
  assert.equal(p.status, 400);
  assert.equal(p.body.error, "VISIT_NOT_DOCUMENTED");
});

test("el pase se emite tras recorrer el ciclo y avanza la visita", async () => {
  const v = await call("POST", "/port-ops/masters/vehicles", ADMIN, { plate: `T${Date.now()}` });
  const vis = await call("POST", "/port-ops/visits", ADMIN, { vehicle_id: v.body.id });
  for (const s of ["EN_FILA","INGRESADO","TARADO","EN_OPERACION","DESTARADO","DOCUMENTADO"]) {
    const r = await call("POST", `/port-ops/visits/${vis.body.id}/transition`, ADMIN, { to_state: s });
    assert.equal(r.status, 200, `falló al pasar a ${s}`);
  }
  const p = await call("POST", "/port-ops/exit-passes", ADMIN, { visit_id: vis.body.id });
  assert.equal(p.status, 200);
  assert.match(p.body.pass_number, /^PS-/);
  const after = db.prepare("SELECT state FROM truck_visits WHERE id = ?").get(vis.body.id);
  assert.equal(after.state, "PASE_EMITIDO");
});

// ─── Bodega ──────────────────────────────────────────────────────────────────

test("el movimiento de bodega valida el tipo", async () => {
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INVENTADO", qty_kg: 1000 });
  assert.equal(status, 400);
  assert.equal(body.error, "INVALID_MOVEMENT_TYPE");
});

test("el movimiento de bodega exige cantidad", async () => {
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INGRESO", qty_kg: 0 });
  assert.equal(status, 400);
  assert.equal(body.error, "QTY_REQUIRED");
});

test("el saldo de bodega resta las salidas de los ingresos", async () => {
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INGRESO", location_id: loc, product: "Urea SALDO", lot_ref: "L-SALDO", qty_kg: 100000 });
  await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "SALIDA", location_id: loc, product: "Urea SALDO", lot_ref: "L-SALDO", qty_kg: 30000 });
  const s = await call("GET", "/port-ops/stock", ADMIN);
  const row = s.body.stock.find(x => x.lot_ref === "L-SALDO");
  assert.equal(row.balance_kg, 70000);
});

// ─── GOS-101 · EL AJUSTE DE INVENTARIO TIENE QUE DECIR POR QUÉ ──────────────
//
// El AJUSTE era el único movimiento que podía cambiar el inventario sin
// explicarse: el mismo formulario que un ingreso, con las notas opcionales.
//
// Un ajuste sin causa escrita es como se cuadra un inventario que no cuadra, y
// no hace falta mala fe: al cierre faltan 800 kg, alguien registra un AJUSTE y
// el saldo vuelve a cuadrar. El faltante desaparece del sistema sin que nadie
// lo haya decidido, y la merma que el cliente asume —el 2 % de la respuesta 19
// del dueño— deja de poderse medir contra nada.

test("GOS-101: un ajuste sin causa no entra", async () => {
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, product: "Urea AJ", qty_kg: -800 });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "CAUSA_DE_AJUSTE_REQUERIDA");
  assert.deepEqual(body.validas, ["MERMA", "SOBRANTE", "RECLASIFICACION", "OTRO"]);
});

test("GOS-101: un ajuste con causa pero sin motivo tampoco", async () => {
  // La causa clasifica; el motivo es lo que alguien va a leer en seis meses.
  // Una causa sola convierte el ajuste en una estadística: «doce mermas este
  // mes» sin una sola línea de dónde se perdió el peso.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, product: "Urea AJ",
      qty_kg: -800, adjustment_cause: "MERMA" });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "MOTIVO_DE_AJUSTE_REQUERIDO");
});

test("GOS-101: una MERMA que SUMA se rechaza, y dice cuál es la causa correcta", async () => {
  // NO ES UNA REGLA DE NEGOCIO: es lo que significan las palabras. Una merma es
  // peso que se perdió. Y el signo del AJUSTE es lo único que decide en qué
  // dirección se mueve el inventario, porque `/stock` lo suma tal como venga:
  // una merma de +800 AUMENTABA el saldo mientras la causa decía lo contrario.
  //
  // Es la misma clase que el defecto 43 —dos casillas que describen lo mismo y
  // nada obliga a que concuerden—, y acá la contradicción mueve inventario.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, product: "Urea AJ", qty_kg: 800,
      adjustment_cause: "MERMA", notes: "Se perdió en el trasiego" });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "MERMA_NO_SUMA");
  // El mensaje tiene que decir la salida: si el peso apareció, la causa es
  // SOBRANTE. Un rechazo que solo dice «no» se resuelve cambiando el signo, que
  // es el dato verdadero, en vez de la causa, que es el equivocado.
  assert.match(body.detail, /SOBRANTE/);
});

test("GOS-101: un SOBRANTE que RESTA se rechaza igual", async () => {
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, product: "Urea AJ", qty_kg: -800,
      adjustment_cause: "SOBRANTE", notes: "Apareció un lote" });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "SOBRANTE_NO_RESTA");
  assert.match(body.detail, /MERMA/);
});

// ─── GOS-110 · ESTA PRUEBA CAMBIÓ, Y EL MOTIVO IMPORTA ─────────────────────
//
// Decía «la RECLASIFICACION admite los dos signos, a propósito» y comprobaba
// que las dos patas entran por separado. La descripción era correcta y el
// control estaba a medias: nada obligaba a que la segunda pata existiera.
//
// El auditor adversario registró un `+800` solo, con causa y nota, y el saldo
// total subió 800 kilos de carga que nadie recibió. Reclasificar es el mismo
// peso cambiando de clase: el saldo total no se mueve.
//
// Ahora es UNA petición con dos patas atadas por `reclass_group`.
test("GOS-110: una reclasificación escribe las DOS patas y el saldo total no cambia", async () => {
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const antes = db.prepare(`SELECT COALESCE(SUM(CASE
      WHEN movement_type IN ('INGRESO','AJUSTE') THEN qty_kg ELSE -qty_kg END),0) s
    FROM warehouse_movements WHERE location_id = ?`).get(loc).s;

  const r = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, lot_ref: "L-RECLA",
      product: "Urea primera", qty_kg: 1000,
      adjustment_cause: "RECLASIFICACION",
      reclass_to: { product: "Urea segunda" },
      notes: "De primera a segunda por humedad" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.out.qty_kg, -1000, "la pata que resta es la que nadie escribía");
  assert.equal(r.body.in.qty_kg, 1000);
  assert.ok(r.body.reclass_group, "las dos patas quedan atadas por su grupo");

  const despues = db.prepare(`SELECT COALESCE(SUM(CASE
      WHEN movement_type IN ('INGRESO','AJUSTE') THEN qty_kg ELSE -qty_kg END),0) s
    FROM warehouse_movements WHERE location_id = ?`).get(loc).s;
  assert.equal(despues, antes, "el saldo total de la bodega no se movió");

  // Y las dos patas están de verdad en la base, con el mismo grupo.
  const patas = db.prepare(
    "SELECT qty_kg, product FROM warehouse_movements WHERE reclass_group = ? ORDER BY qty_kg")
    .all(r.body.reclass_group);
  assert.equal(patas.length, 2);
  assert.equal(patas[0].product, "Urea primera");
  assert.equal(patas[1].product, "Urea segunda");
});

test("GOS-110: una reclasificación de una sola pata se rechaza", async () => {
  // El hallazgo del auditor, tal como lo ejecutó.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, product: "Urea primera", qty_kg: 800,
      adjustment_cause: "RECLASIFICACION", notes: "Cuadrar el saldo" });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "RECLASIFICACION_SIN_DESTINO");
  assert.match(body.detail, /MERMA/, "dice cuál es la causa correcta si el saldo SÍ cambia");
});

test("GOS-110: un peso que no se puede sumar sin perder precisión se rechaza", async () => {
  // 1e308 kilos entraban. No es un tope de negocio: `/stock` suma estos
  // valores y un sumando así convierte el saldo en infinito.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INGRESO", location_id: loc, product: "Urea", qty_kg: 1e308 });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "PESO_FUERA_DE_RANGO");
});

test("GOS-110: un ingreso normal de miles de toneladas sigue entrando", async () => {
  // La mitad que impide que el guardia de arriba estorbe: un buque de 30.000
  // toneladas es un ingreso legítimo y tiene que entrar.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INGRESO", location_id: loc, product: "Urea granel",
      qty_kg: 30000000 });
  assert.equal(status, 200, JSON.stringify(body));
});

test("GOS-101: el ajuste completo entra, con su causa guardada", async () => {
  // La mitad que más importa: que el control no estorbe donde el dato está
  // bien. Y la causa tiene que QUEDAR guardada, no solo pasar la validación:
  // un informe de «cuánta merma hubo este mes» se responde con esta columna.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "AJUSTE", location_id: loc, product: "Urea AJOK", lot_ref: "L-AJOK",
      qty_kg: -800, adjustment_cause: "merma",
      notes: "Faltante del conteo físico del 30, barrido de bodega" });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.adjustment_cause, "MERMA", "la causa se normaliza a mayúsculas");
  const fila = db.prepare(`SELECT adjustment_cause, notes, qty_kg FROM warehouse_movements
    WHERE movement_number = ?`).get(body.movement_number);
  assert.equal(fila.adjustment_cause, "MERMA");
  assert.match(fila.notes, /conteo físico/);
  assert.equal(fila.qty_kg, -800);
});

test("GOS-101: una causa de ajuste en un movimiento que NO es ajuste se rechaza", async () => {
  // Guardarla dejaría un INGRESO con causa «MERMA» que después nadie sabe leer,
  // y un informe de mermas que suma ingresos.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const { status, body } = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INGRESO", location_id: loc, product: "Urea X", qty_kg: 1000,
      adjustment_cause: "MERMA" });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.error, "CAUSA_SOLO_EN_AJUSTE");
});

test("GOS-101: el INGRESO y la SALIDA siguen sin pedir explicación", async () => {
  // Un ingreso se explica solo —llegó el camión— y exigirle la misma
  // justificación que al ajuste sería estorbar donde no hay riesgo. Esta prueba
  // es la que impide que el control de arriba se extienda por simetría.
  const loc = db.prepare("SELECT id FROM port_locations WHERE code = 'BOD-01'").get().id;
  const r = await call("POST", "/port-ops/warehouse-movements", ADMIN,
    { movement_type: "INGRESO", location_id: loc, product: "Urea LIBRE", qty_kg: 5000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.adjustment_cause, undefined);
});

// ─── Equipos ─────────────────────────────────────────────────────────────────

test("la orden de equipo exige equipo y fecha de turno", async () => {
  const a = await call("POST", "/port-ops/equipment-orders", ADMIN, { shift_date: "2026-12-06" });
  assert.equal(a.body.error, "EQUIPMENT_REQUIRED");
  const eq = db.prepare("SELECT id FROM port_equipment LIMIT 1").get().id;
  const b = await call("POST", "/port-ops/equipment-orders", ADMIN, { equipment_id: eq });
  assert.equal(b.body.error, "SHIFT_DATE_REQUIRED");
});

test("el horómetro no puede retroceder al cerrar", async () => {
  const eq = db.prepare("SELECT id FROM port_equipment LIMIT 1").get().id;
  const o = await call("POST", "/port-ops/equipment-orders", ADMIN,
    { equipment_id: eq, shift_date: "2026-12-06", hourmeter_start: 1000 });
  const c = await call("POST", `/port-ops/equipment-orders/${o.body.id}/close`, ADMIN,
    { hourmeter_end: 900 });
  assert.equal(c.status, 400);
  assert.equal(c.body.error, "HOURMETER_BACKWARDS");
});

test("las horas efectivas descuentan el tiempo muerto", async () => {
  const eq = db.prepare("SELECT id FROM port_equipment LIMIT 1").get().id;
  const o = await call("POST", "/port-ops/equipment-orders", ADMIN,
    { equipment_id: eq, shift_date: "2026-12-06", hourmeter_start: 2000 });
  await call("POST", `/port-ops/equipment-orders/${o.body.id}/downtime`, ADMIN,
    { cause: "LLUVIA", minutes: 90, responsible_party: "NEUTRO" });
  const c = await call("POST", `/port-ops/equipment-orders/${o.body.id}/close`, ADMIN,
    { hourmeter_end: 2008 });
  assert.equal(c.status, 200);
  assert.equal(c.body.downtime_minutes, 90);
  assert.equal(c.body.effective_hours, 6.5);
});

test("el tiempo muerto exige causa y minutos", async () => {
  const eq = db.prepare("SELECT id FROM port_equipment LIMIT 1").get().id;
  const o = await call("POST", "/port-ops/equipment-orders", ADMIN,
    { equipment_id: eq, shift_date: "2026-12-06" });
  const a = await call("POST", `/port-ops/equipment-orders/${o.body.id}/downtime`, ADMIN, { minutes: 30 });
  assert.equal(a.body.error, "CAUSE_REQUIRED");
  const b = await call("POST", `/port-ops/equipment-orders/${o.body.id}/downtime`, ADMIN, { cause: "LLUVIA" });
  assert.equal(b.body.error, "MINUTES_REQUIRED");
});

test("cerrar una orden de equipo ya cerrada no procede", async () => {
  const eq = db.prepare("SELECT id FROM port_equipment LIMIT 1").get().id;
  const o = await call("POST", "/port-ops/equipment-orders", ADMIN,
    { equipment_id: eq, shift_date: "2026-12-06", hourmeter_start: 3000 });
  await call("POST", `/port-ops/equipment-orders/${o.body.id}/close`, ADMIN, { hourmeter_end: 3005 });
  const again = await call("POST", `/port-ops/equipment-orders/${o.body.id}/close`, ADMIN,
    { hourmeter_end: 3010 });
  assert.equal(again.body.error, "NOT_OPEN");
});

test("el cierre actualiza el horómetro del equipo", async () => {
  const eq = db.prepare("SELECT id FROM port_equipment WHERE code = 'MON-01'").get().id;
  const o = await call("POST", "/port-ops/equipment-orders", ADMIN,
    { equipment_id: eq, shift_date: "2026-12-06", hourmeter_start: 500 });
  await call("POST", `/port-ops/equipment-orders/${o.body.id}/close`, ADMIN, { hourmeter_end: 508 });
  assert.equal(db.prepare("SELECT hourmeter FROM port_equipment WHERE id = ?").get(eq).hourmeter, 508);
});

// ─── Cuadrillas ──────────────────────────────────────────────────────────────

test("el control de cuadrilla exige fecha de turno", async () => {
  const { body } = await call("POST", "/port-ops/gang-controls", ADMIN, { foreman_name: "Pedro" });
  assert.equal(body.error, "SHIFT_DATE_REQUIRED");
});

test("se registra un control de cuadrilla con consecutivo", async () => {
  const { status, body } = await call("POST", "/port-ops/gang-controls", ADMIN,
    { shift_date: "2026-12-06", shift: "NOCTURNO", foreman_name: "Pedro Ruiz",
      workers_count: 12, tons_moved: 1800 });
  assert.equal(status, 200);
  assert.match(body.control_number, /^CU-/);
});

// ─── Permisos por acción ─────────────────────────────────────────────────────

test("el super usuario puede autorizar órdenes", async () => {
  const o = await call("POST", "/port-ops/loading-orders", OPER, { product: "Urea", authorized_kg: 5000 });
  const a = await call("POST", `/port-ops/loading-orders/${o.body.id}/authorize`, ADMIN);
  assert.equal(a.status, 200);
});

test("todos los listados responden a un usuario con acceso", async () => {
  for (const r of ["/loading-orders", "/visits", "/tickets", "/dispatch-sheets",
                   "/warehouse-movements", "/stock", "/equipment-orders", "/gang-controls"]) {
    const { status } = await call("GET", `/port-ops${r}`, ADMIN);
    assert.equal(status, 200, `falló ${r}`);
  }
});

// ─── GOS-47 · Dos defectos del auditor de seguridad ─────────────────────────

test("un nombre de maestro heredado de Object no revienta la consulta", async () => {
  // Era `MASTERS[req.params.kind]`. Con `kind = "constructor"` eso devuelve el
  // constructor de Object, que es un valor VERDADERO, así que la guarda
  // `if (!m)` no disparaba y la línea siguiente armaba `SELECT * FROM
  // undefined`: error de SQL y 500 con el rastro en los registros.
  //
  // Un 500 donde correspondía un 404 no es cosmético: le dice a quien prueba
  // que encontró algo, y llena los registros de errores que esconden los de
  // verdad.
  for (const kind of ["constructor", "__proto__", "toString", "hasOwnProperty",
                      "valueOf", "prototype"]) {
    const { status } = await call("GET", `/port-ops/masters/${kind}`, ADMIN);
    assert.equal(status, 404,
      `GET /port-ops/masters/${kind} tiene que ser 404, no ${status}`);

    const post = await call("POST", `/port-ops/masters/${kind}`, ADMIN, { name: "x" });
    assert.equal(post.status, 404,
      `POST /port-ops/masters/${kind} tiene que ser 404, no ${post.status}`);
  }
});

test("la bitácora de un maestro guarda qué campos se tocaron, no los datos del conductor", async () => {
  // `audit(req, ..., req.body)` guardaba el cuerpo COMPLETO. Para el maestro
  // de conductores eso es documento de identidad, nombre, número de licencia y
  // teléfono, en claro, en una tabla que cualquier auditor consulta con
  // buscador.
  //
  // Un conductor no es cliente ni empleado de GLV: es un tercero, y sus datos
  // no viven en la bitácora. Lo que la auditoría necesita es QUÉ se tocó; el
  // valor está en la tabla del maestro, que tiene su propia puerta.
  const r = await call("POST", "/port-ops/masters/drivers", ADMIN, {
    document_id: "CC-99887766",
    name: "Conductor De Prueba",
    license_number: "LIC-SECRETA-123",
    phone: "+57 300 1112233",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const fila = db.prepare(`SELECT details FROM audit_log
    WHERE action = 'PORT_MASTER_CREATE' ORDER BY id DESC LIMIT 1`).get();
  assert.ok(fila, "la creación tiene que dejar rastro");

  const texto = String(fila.details || "");
  for (const dato of ["CC-99887766", "LIC-SECRETA-123", "300 1112233",
                      "Conductor De Prueba"]) {
    assert.ok(!texto.includes(dato),
      `la bitácora guardó un dato personal del conductor: ${dato}`);
  }

  const guardado = JSON.parse(texto);
  assert.deepEqual(guardado.campos.sort(),
    ["document_id", "license_number", "name", "phone"],
    "sí tiene que quedar QUÉ campos se tocaron");
});
