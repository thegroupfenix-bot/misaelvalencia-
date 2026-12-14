"use strict";
// GOS-70 · Fase 5 del alcance en las cuatro tablas de operación portuaria.
//
// EL DEFECTO, MEDIDO
//
// `routes/portOps.js` tenía DIECISIETE de las 63 fugas de alcance heredado: el
// archivo con más de todo el sistema. Las tablas son `loading_orders`,
// `truck_visits`, `weight_tickets` y `warehouse_movements`: la orden de cargue,
// la visita del camión, el tiquete de báscula y el movimiento de bodega. O sea
// el centro del negocio.
//
// Sin alcance, un usuario de una empresa del grupo podía leer y modificar la
// orden de cargue de otra. En un patio compartido eso no es teórico: es la
// autorización con la que un camión carga.
//
// POR QUÉ NO SE ACOTÓ POR EL PADRE, QUE ERA LO OBVIO
//
// Las cuatro tienen `operation_id` y `operations_spine` sí tiene
// `organization_id`. Pero el defecto 17 de la auditoría —«las columnas
// `operation_id` que unen cada módulo con la operación no las escribe nadie»—
// sigue abierto, y `routes/portOps.js` no mencionaba `operation_id` en ninguna
// parte: están todas en nulo.
//
// Así que acotar por el padre no habría protegido NADA si el nulo se deja
// pasar, y habría apagado el módulo entero si el nulo se deniega. Lo comprobé
// antes de construir. De ahí la columna propia.
//
// LO QUE ESTE ARCHIVO PRUEBA, Y ES CONDUCTA Y NO FORMA
//
// El detector estático de fugas ya exige el filtro en cada consulta. Esto
// comprueba que el filtro FUNCIONA: que una empresa no ve ni toca lo de otra.
// Un detector de forma no puede probar eso.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-puerto";

const db = require("../db/database");
const ops = require("../services/portOperations");

let seq = 0;
function organizacion(code, name) {
  const ya = db.prepare("SELECT id FROM organizations WHERE code = ?").get(code);
  if (ya) return ya.id;
  return db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency) VALUES (?,?,?,'CLIENTE','COP')`)
    .run(code, name, `${name} SAS`).lastInsertRowid;
}

function usuario(nombre, org) {
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: "SUPER_ADMIN" };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const GLV   = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const OTRA  = organizacion("PTOX", "Portuaria Otra");
const DE_GLV  = usuario("pt_glv", GLV);
const DE_OTRA = usuario("pt_otra", OTRA);

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/port-ops", require("../routes/portOps"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const ORDEN = { order_type: "CARGUE", client_name: "Molinos SAS", product: "Maíz",
                authorized_kg: 34000, site_code: "SPRB" };

// ─── La orden de cargue ─────────────────────────────────────────────────────

test("la orden de cargue nace con la empresa de quien la crea", async () => {
  const r = await call("POST", "/port-ops/loading-orders", DE_GLV, ORDEN);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fila = db.prepare(
    "SELECT organization_id FROM loading_orders WHERE id = ?").get(r.body.id);
  assert.equal(fila.organization_id, GLV,
    "sin esto la fila nace sin dueño y el filtro la vuelve invisible");
});

test("una empresa NO ve la orden de cargue de otra", async () => {
  const mia = await call("POST", "/port-ops/loading-orders", DE_GLV,
    { ...ORDEN, client_name: "Cliente de GLV" });
  assert.equal(mia.status, 200, JSON.stringify(mia.body));

  const lista = await call("GET", "/port-ops/loading-orders", DE_OTRA);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.ok(!lista.body.orders.some(o => o.id === mia.body.id),
    "la otra empresa no puede ver la orden de cargue de GLV: es la " +
    "autorización con la que un camión carga");
});

test("autorizar la orden de OTRA empresa responde NO EXISTE, no 403", async () => {
  // A propósito: un 403 diría «existe pero no es tuya», y eso revela qué ids de
  // orden existen en las otras empresas del grupo. Es la misma disciplina que
  // el resto del sistema.
  const mia = await call("POST", "/port-ops/loading-orders", DE_GLV, ORDEN);
  const r = await call("POST", `/port-ops/loading-orders/${mia.body.id}/authorize`,
    DE_OTRA);
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(r.body.error, "NOT_FOUND");

  // Y la orden sigue en borrador: no se autorizó.
  const fila = db.prepare("SELECT status FROM loading_orders WHERE id = ?")
    .get(mia.body.id);
  assert.equal(fila.status, "BORRADOR");
});

test("anular la orden de otra empresa tampoco se puede", async () => {
  const mia = await call("POST", "/port-ops/loading-orders", DE_GLV, ORDEN);
  const r = await call("POST", `/port-ops/loading-orders/${mia.body.id}/annul`,
    DE_OTRA, { reason: "me parece que no" });
  assert.equal(r.status, 404);
  const fila = db.prepare("SELECT status FROM loading_orders WHERE id = ?")
    .get(mia.body.id);
  assert.notEqual(fila.status, "ANULADA",
    "si el UPDATE no estuviera acotado, la orden quedaría anulada aunque el " +
    "SELECT hubiera dicho que no existe");
});

// ─── La visita del camión ───────────────────────────────────────────────────

test("la visita nace con su empresa y no se ve desde otra", async () => {
  const veh = db.prepare(
    `INSERT INTO port_vehicles (plate, carrier_id) VALUES ('XYZ999', NULL)`)
    .run().lastInsertRowid;
  const v = await call("POST", "/port-ops/visits", DE_GLV, { vehicle_id: veh });
  assert.equal(v.status, 200, JSON.stringify(v.body));

  const fila = db.prepare("SELECT organization_id FROM truck_visits WHERE id = ?")
    .get(v.body.id);
  assert.equal(fila.organization_id, GLV);

  const ajena = await call("GET", `/port-ops/visits/${v.body.id}`, DE_OTRA);
  assert.equal(ajena.status, 404);

  const propia = await call("GET", `/port-ops/visits/${v.body.id}`, DE_GLV);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
});

// ─── El servicio, que no recibe la petición ─────────────────────────────────

test("el servicio acota por el ID de quien actúa, no por la petición", async () => {
  // `services/portOperations.js` no recibe el objeto del usuario: solo `userId`
  // en las transiciones y `operatorId` en la báscula. Con el id alcanza, y es la
  // razón de que su constructor se llame `filtroDe(userId)` y no
  // `filtro(req)`.
  const veh = db.prepare(
    `INSERT INTO port_vehicles (plate, carrier_id) VALUES ('AAA111', NULL)`)
    .run().lastInsertRowid;
  const v = await call("POST", "/port-ops/visits", DE_GLV, { vehicle_id: veh });
  assert.equal(v.status, 200, JSON.stringify(v.body));

  // Quien es de la otra empresa no puede mover el estado de esta visita.
  const ajena = ops.transition(v.body.id, "EN_FILA", DE_OTRA.id, "intento");
  assert.equal(ajena.ok, false);
  assert.equal(ajena.error, "VISIT_NOT_FOUND",
    "una visita de otra empresa responde «no existe»: distinguirla diría qué " +
    "ids existen en las otras empresas");

  // Y el estado no se movió.
  assert.equal(db.prepare("SELECT state FROM truck_visits WHERE id = ?")
    .get(v.body.id).state, "CITADO");

  // Quien sí es de la empresa, sí.
  const propia = ops.transition(v.body.id, "EN_FILA", DE_GLV.id, "entra");
  assert.equal(propia.ok, true, JSON.stringify(propia));
});

test("el tiquete de báscula nace con la empresa del operador que pesa", () => {
  // Este servicio recibe `operatorId` y de ahí sale la empresa: es el dato que
  // hay, y es el correcto —quien pesa es quien responde por el tiquete—.
  // `port_scales` no tiene `site_code`: mi primera versión se lo inventó y el
  // esquema me corrigió. Es la séptima vez en esta sesión que un arnés de
  // prueba resulta menos realista que el código.
  const escala = db.prepare(
    `INSERT INTO port_scales (code, name, location) VALUES ('B1','Báscula 1','Patio 1')`)
    .run().lastInsertRowid;
  const t = ops.openTicket({ scaleId: escala, weighType: "TARA", weightKg: 15000,
    operatorId: DE_GLV.id, siteCode: "SPRB" });
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.equal(db.prepare("SELECT organization_id FROM weight_tickets WHERE id = ?")
    .get(t.id).organization_id, GLV);

  // Y no se puede cerrar desde la otra empresa.
  const ajeno = ops.closeTicket({ ticketId: t.id, weightKg: 48000,
    operatorId: DE_OTRA.id, driverSigned: 1 });
  assert.equal(ajeno.ok, false);
  assert.equal(ajeno.error, "TICKET_NOT_FOUND");
  assert.equal(db.prepare("SELECT status FROM weight_tickets WHERE id = ?")
    .get(t.id).status, "ABIERTO", "y el tiquete sigue abierto");

  // Desde la propia, sí.
  const propio = ops.closeTicket({ ticketId: t.id, weightKg: 48000,
    operatorId: DE_GLV.id, driverSigned: 1 });
  assert.equal(propio.ok, true, JSON.stringify(propio));
  assert.equal(propio.net_kg, 33000);
});

test("anular un tiquete de otra empresa no se puede", () => {
  const escala = db.prepare("SELECT id FROM port_scales LIMIT 1").get().id;
  const t = ops.openTicket({ scaleId: escala, weighType: "TARA", weightKg: 14000,
    operatorId: DE_GLV.id, siteCode: "SPRB" });
  const ajeno = ops.annulTicket({ ticketId: t.id, reason: "no me gusta",
                                  userId: DE_OTRA.id });
  assert.equal(ajeno.ok, false);
  assert.equal(ajeno.error, "TICKET_NOT_FOUND");
  assert.equal(db.prepare("SELECT status FROM weight_tickets WHERE id = ?")
    .get(t.id).status, "ABIERTO");
});

// ─── El inventario de bodega ────────────────────────────────────────────────

test("el saldo de bodega es POR EMPRESA", async () => {
  // Esta ruta recibía `_req` y mi primera versión le metió el filtro sin crear
  // el alcance: habría reventado con un ReferenceError en la primera petición.
  // Acá se comprueba que responde y que suma solo lo propio.
  const ubi = db.prepare(
    `INSERT INTO port_locations (code, name, regime) VALUES ('B-1','Bodega 1','LIBRE')`)
    .run().lastInsertRowid;

  const mio = await call("POST", "/port-ops/warehouse-movements", DE_GLV, {
    movement_type: "INGRESO", location_id: ubi, product: "Maíz", qty_kg: 10000,
    lot_ref: "L-1" });
  assert.equal(mio.status, 200, JSON.stringify(mio.body));

  const suyo = await call("POST", "/port-ops/warehouse-movements", DE_OTRA, {
    movement_type: "INGRESO", location_id: ubi, product: "Maíz", qty_kg: 7000,
    lot_ref: "L-1" });
  assert.equal(suyo.status, 200, JSON.stringify(suyo.body));

  // Mismo producto, misma ubicación, mismo lote: si el saldo no estuviera
  // acotado, las dos empresas verían 17 000 y el número no sería de ninguna.
  const deGlv = await call("GET", "/port-ops/stock", DE_GLV);
  assert.equal(deGlv.status, 200, JSON.stringify(deGlv.body));
  const filaGlv = deGlv.body.stock.find(s => s.lot_ref === "L-1");
  assert.equal(filaGlv.balance_kg, 10000, "GLV ve lo suyo");

  const deOtra = await call("GET", "/port-ops/stock", DE_OTRA);
  const filaOtra = deOtra.body.stock.find(s => s.lot_ref === "L-1");
  assert.equal(filaOtra.balance_kg, 7000, "la otra ve lo suyo");
});

test("los movimientos de bodega no se cruzan en el listado", async () => {
  const lista = await call("GET", "/port-ops/warehouse-movements", DE_OTRA);
  assert.equal(lista.status, 200);
  for (const m of lista.body.movements) {
    assert.equal(m.organization_id, OTRA,
      `el movimiento ${m.id} es de la empresa ${m.organization_id} y lo está ` +
      `viendo la ${OTRA}`);
  }
});

// ─── Lo que no debe haber pasado ────────────────────────────────────────────

test("ninguna fila de las cuatro tablas quedó sin empresa", () => {
  // El relleno de `db/schema/portTenancy.js` asigna la empresa propia a las
  // filas sin autor, porque dejarlas en nulo las volvería INVISIBLES al filtro
  // —`organization_id = ?` y nada es igual a nulo— y esconder datos que hoy se
  // ven es un daño peor que el que esto viene a evitar.
  for (const tabla of ["loading_orders", "truck_visits", "weight_tickets",
                       "warehouse_movements"]) {
    const sinDueno = db.prepare(
      `SELECT COUNT(*) n FROM ${tabla} WHERE organization_id IS NULL`).get().n;
    assert.equal(sinDueno, 0,
      `${tabla} tiene ${sinDueno} filas sin empresa: son invisibles para todos`);
  }
});

// ─── GOS-71 · La operación que se le reporta al cliente ─────────────────────
//
// `client_operations` tenía ocho consultas sin alcance. De ella cuelgan los
// documentos que el cliente VE y las entregas que se le hacen: si una empresa
// del grupo puede abrir la operación de otra, puede ver los documentos que esa
// otra le muestra a SU cliente.
//
// Se prueba acá y no en un archivo nuevo porque es el mismo arnés —dos
// empresas, dos usuarios— y duplicarlo sería la tercera copia.

const appCR = express();
appCR.use(cookieParser());
appCR.use(express.json());
appCR.use("/client-reports", require("../routes/clientReports"));

let serverCR, baseCR;
before(() => new Promise((listo) => {
  serverCR = http.createServer(appCR);
  serverCR.listen(0, "127.0.0.1", () => {
    baseCR = `http://127.0.0.1:${serverCR.address().port}`;
    listo();
  });
}));
after(() => serverCR.close());

async function callCR(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${baseCR}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// `GRANEL` no es un tipo de carga válido acá: la lista cerrada es
// CARGA_SUELTA, CONTENEDOR y BARCO_COMPLETO. Mi primera versión lo inventó y la
// lista me corrigió, que es justo para lo que está.
const OPERACION_CLIENTE = { client_name: "Molinos SAS", cargo_type: "CARGA_SUELTA",
                            operation_type: "VENTA", product: "Maíz",
                            declared_kg: 34000 };

test("la operación del cliente nace con la empresa de quien la crea", async () => {
  const r = await callCR("POST", "/client-reports/operations", DE_GLV,
                         OPERACION_CLIENTE);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare(
    "SELECT organization_id FROM client_operations WHERE id = ?").get(r.body.id)
    .organization_id, GLV);
});

test("una empresa NO ve la operación de cliente de otra", async () => {
  const mia = await callCR("POST", "/client-reports/operations", DE_GLV,
    { ...OPERACION_CLIENTE, client_name: "Cliente exclusivo de GLV" });
  assert.equal(mia.status, 200, JSON.stringify(mia.body));

  const lista = await callCR("GET", "/client-reports/operations", DE_OTRA);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.ok(!lista.body.operations.some(o => o && o.id === mia.body.id),
    "la otra empresa no puede ver qué clientes tiene GLV ni qué les reporta");
});

test("el resumen de una operación ajena responde NO EXISTE", async () => {
  const mia = await callCR("POST", "/client-reports/operations", DE_GLV,
                           OPERACION_CLIENTE);
  const r = await callCR("GET", `/client-reports/operations/${mia.body.id}`,
                         DE_OTRA);
  assert.equal(r.status, 404, JSON.stringify(r.body));
});

test("no se le cuelga un documento a la operación de otra empresa", async () => {
  // Es el caso que de verdad importa: `operation_documents` es lo que el
  // cliente VE. Colgarle un documento a la operación de otra empresa se lo
  // mostraría a SU cliente.
  const mia = await callCR("POST", "/client-reports/operations", DE_GLV,
                           OPERACION_CLIENTE);
  const r = await callCR("POST",
    `/client-reports/operations/${mia.body.id}/documents`, DE_OTRA,
    { doc_type: "INFORME", title: "Documento intruso" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const cuantos = db.prepare(
    "SELECT COUNT(*) n FROM operation_documents WHERE operation_id = ?")
    .get(mia.body.id).n;
  assert.equal(cuantos, 0, "y no quedó ningún documento colgado");
});

test("el conteo por perfil no suma operaciones de otras empresas", async () => {
  // El tablero decía cuántas operaciones tiene un cliente en TODAS las empresas
  // del grupo.
  const antes = await callCR("GET", "/client-reports/profiles", DE_OTRA);
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  const totalOtra = (antes.body.profiles || [])
    .reduce((s, p) => s + (p.operations_count ?? 0), 0);

  await callCR("POST", "/client-reports/operations", DE_GLV, OPERACION_CLIENTE);

  const despues = await callCR("GET", "/client-reports/profiles", DE_OTRA);
  const totalDespues = (despues.body.profiles || [])
    .reduce((s, p) => s + (p.operations_count ?? 0), 0);
  assert.equal(totalDespues, totalOtra,
    "crear una operación en GLV no puede mover el conteo que ve la otra empresa");
});

test("el resumen acota aunque se le llame con un id suelto", () => {
  // `operationSummary(id, userId)` es la puerta por la que se abrió este
  // agujero en otros módulos: una función que recibe un id y lo cree.
  const cr = require("../services/clientReports");
  const mia = db.prepare(`INSERT INTO client_operations
    (operation_code, client_name, cargo_type, operation_type, status,
     created_by, organization_id)
    VALUES ('CO-X','C','GRANEL','VENTA','ABIERTA',?,?)`)
    .run(DE_GLV.id, GLV).lastInsertRowid;

  assert.ok(cr.operationSummary(mia, DE_GLV.id), "el dueño sí lo ve");
  assert.equal(cr.operationSummary(mia, DE_OTRA.id), null,
    "y la otra empresa no, aunque llame directo al servicio");
});

// ─── GOS-161 · La planilla de despacho cruzaba por los dos lados ────────────
//
// CÓMO LLEGUÉ ACÁ
//
// Quedaban 94 consultas que la detectora estricta da por acotadas SOLO porque
// hay un constructor de filtro a menos de 25 líneas, y la mayoría son hijas
// leídas por el id de su padre ya comprobado, que es legítimo. Las acoté a las
// que reciben el id DIRECTAMENTE de la petición —`req.params`, `req.body`,
// `req.query`— y quedaron dos. Una estaba comprobada arriba. La otra es esta.
//
// LOS DOS DEFECTOS
//
// 1 · LEER · `GET /port-ops/dispatch-sheets` hacía
//
//       SELECT * FROM dispatch_sheets ORDER BY id DESC LIMIT ?
//
//     SIN UN WHERE. No es que el filtro estuviera mal: no había. Cualquiera con
//     permiso de ver el módulo leía las planillas de despacho de las TRES
//     empresas: cliente, producto, kilos, destino, buque y número de BL.
//
// 2 · ESCRIBIR · `POST /dispatch-sheets` exige `visit_id` y lo metía al INSERT
//     tal como venía del cuerpo, sin comprobar de quién es la visita. Así que
//     una empresa colgaba su planilla de la visita de camión de otra. El tiquete
//     de báscula SÍ se comprobaba —dos líneas arriba, con el filtro— y la visita
//     no: media regla, otra vez, y en la misma función.
//
// POR QUÉ SE ACOTA POR LA VISITA
//
// `dispatch_sheets` no tiene columna de empresa. Sus tres llaves foráneas
// —visita, orden de cargue y tiquete— son todas NULABLES en el esquema, así que
// ninguna sirve sola... salvo que la RUTA ya exige la visita:
// `if (!b.visit_id) return bad(res, "VISIT_REQUIRED")`. Toda planilla creada
// por el sistema tiene visita, y `truck_visits` sí tiene la columna.
//
// Lo comprobé antes de elegir el camino: si la visita fuera opcional, acotar
// por ella ESCONDERÍA las planillas sin visita a todo el mundo, y esconder un
// dato es peor que mostrarlo de más, porque nadie puede notar lo que no ve.
//
// Lo que esto NO arregla, y queda nombrado en la cola: la tabla debería tener
// su propia columna de empresa, como las doce que ya la recibieron. Mientras
// no la tenga, el alcance depende de que la ruta siga exigiendo la visita.

const VISITA = async (quien) => {
  const veh = db.prepare(
    `INSERT INTO port_vehicles (plate, carrier_id) VALUES (?, NULL)`)
    .run(`PL-${Math.random().toString(36).slice(2, 8).toUpperCase()}`).lastInsertRowid;
  const v = await call("POST", "/port-ops/visits", quien, { vehicle_id: veh });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return v.body.id;
};

test("la planilla de despacho de una empresa no se lista desde la otra", async () => {
  const mia = await VISITA(DE_GLV);
  const p = await call("POST", "/port-ops/dispatch-sheets", DE_GLV, {
    visit_id: mia, site_code: "SPRB", destination: "DESTINO SOLO DE GLV",
    vessel_name: "BUQUE DE GLV", net_kg: 30000 });
  assert.equal(p.status, 200, JSON.stringify(p.body));

  const mias = await call("GET", "/port-ops/dispatch-sheets", DE_GLV);
  assert.equal(mias.status, 200, JSON.stringify(mias.body));
  assert.ok(mias.body.sheets.some(s => s.sheet_number === p.body.sheet_number),
    "la empresa dueña ve su planilla");

  const ajenas = await call("GET", "/port-ops/dispatch-sheets", DE_OTRA);
  assert.equal(ajenas.status, 200, JSON.stringify(ajenas.body));
  assert.ok(!ajenas.body.sheets.some(s => s.sheet_number === p.body.sheet_number),
    "y la otra NO: la planilla lleva cliente, kilos, destino, buque y BL");
  assert.ok(!JSON.stringify(ajenas.body).includes("DESTINO SOLO DE GLV"),
    "ni el destino se filtra por otra vía");
});

test("no se cuelga una planilla de la visita de otra empresa", async () => {
  const ajena = await VISITA(DE_OTRA);

  const r = await call("POST", "/port-ops/dispatch-sheets", DE_GLV, {
    visit_id: ajena, site_code: "SPRB", destination: "X", net_kg: 1000 });

  assert.notEqual(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare(
    "SELECT COUNT(*) c FROM dispatch_sheets WHERE visit_id = ?").get(ajena).c, 0,
    "la visita de la otra empresa no quedó con una planilla ajena colgada");
});

test("y la planilla con la visita propia sí se crea", async () => {
  // El borde: una prueba que solo mirara los rechazos quedaría verde el día
  // que la ruta deje de crear planillas para nadie.
  const mia = await VISITA(DE_OTRA);
  const r = await call("POST", "/port-ops/dispatch-sheets", DE_OTRA, {
    visit_id: mia, site_code: "SPRB", destination: "Bogotá", net_kg: 25000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(db.prepare("SELECT visit_id FROM dispatch_sheets WHERE id = ?")
    .get(r.body.id).visit_id, mia);
});

// ─── GOS-162 · La planilla y el pase nacen con su empresa ───────────────────
//
// POR QUÉ ESTO Y NO SOLO EL ARREGLO DE GOS-161
//
// En GOS-161 cerré la fuga de la planilla acotándola por la visita del camión,
// y dejé escrito lo que eso NO arreglaba: el alcance dependía de que la ruta
// exigiera la visita —`VISIT_REQUIRED`—, no de la forma de los datos. Las tres
// llaves foráneas de la tabla son NULABLES, así que una planilla sin visita no
// tendría empresa por ningún lado, y el día que alguien quite esa validación la
// fuga vuelve sin que ninguna detectora lo note: la consulta seguiría teniendo
// su JOIN y pareciendo correcta.
//
// Ahora las dos tablas tienen `organization_id` propia, rellenada desde la
// visita para lo que ya existe, y registrada en `ORG_SCOPED` para que las
// detectoras de fuga las vigilen.
//
// Y UN DEFECTO QUE MI PROPIO MARCADOR ESTABA TAPANDO
//
// Al registrar las tablas, la detectora estricta debía marcar los dos INSERT
// por no poner la columna. No los marcó: los dos llevan el marcador
// `ALCANCE COMPROBADO ARRIBA` que yo mismo escribí en GOS-161 por OTRO motivo
// —que la visita ya estaba comprobada—, y ese marcador excusa la consulta
// entera, incluido un problema distinto que apareció después.
//
// Es el riesgo de los marcadores dicho con un caso: una excusa escrita para una
// razón sigue valiendo cuando la razón cambia. Por eso los dos marcadores se
// reemplazaron por la columna de verdad, que no necesita excusa.

test("la planilla de despacho nace con la empresa de quien la emite", async () => {
  const mia = await VISITA(DE_GLV);
  const p = await call("POST", "/port-ops/dispatch-sheets", DE_GLV, {
    visit_id: mia, site_code: "SPRB", destination: "Medellín", net_kg: 28000 });
  assert.equal(p.status, 200, JSON.stringify(p.body));

  assert.equal(db.prepare("SELECT organization_id FROM dispatch_sheets WHERE id = ?")
    .get(p.body.id).organization_id, GLV,
    "la columna propia se escribe al crear: sin eso el alcance seguiría " +
    "dependiendo de que la ruta exija la visita");
});

test("el pase de salida también nace con su empresa", async () => {
  const mia = await VISITA(DE_OTRA);
  // El pase exige la visita DOCUMENTADA: es su propia regla y no se toca.
  db.prepare("UPDATE truck_visits SET state = 'DOCUMENTADO' WHERE id = ?").run(mia);
  const r = await call("POST", "/port-ops/exit-passes", DE_OTRA, {
    visit_id: mia, site_code: "SPRB", guard_name: "Portería 2" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  assert.equal(db.prepare("SELECT organization_id FROM exit_passes WHERE id = ?")
    .get(r.body.id).organization_id, OTRA);
});

test("la lista de planillas se acota por la COLUMNA, no por la visita", async () => {
  // La prueba que distingue este ciclo del anterior: se le quita la visita a la
  // planilla —que es lo que pasaría si alguien retira el `VISIT_REQUIRED`— y la
  // planilla TIENE que seguir siendo de su empresa y seguir sin verse desde la
  // otra. Con el JOIN de GOS-161 esta planilla habría desaparecido para todos,
  // incluida su dueña, que es la otra forma de este defecto.
  const mia = await VISITA(DE_GLV);
  const p = await call("POST", "/port-ops/dispatch-sheets", DE_GLV, {
    visit_id: mia, site_code: "SPRB", destination: "SIN VISITA DE GLV",
    net_kg: 12000 });
  assert.equal(p.status, 200, JSON.stringify(p.body));

  db.prepare("UPDATE dispatch_sheets SET visit_id = NULL WHERE id = ?").run(p.body.id);

  const mias = await call("GET", "/port-ops/dispatch-sheets", DE_GLV);
  assert.ok(mias.body.sheets.some(s => s.sheet_number === p.body.sheet_number),
    "su dueña la sigue viendo aunque la planilla se quede sin visita");

  const ajenas = await call("GET", "/port-ops/dispatch-sheets", DE_OTRA);
  assert.ok(!ajenas.body.sheets.some(s => s.sheet_number === p.body.sheet_number),
    "y la otra empresa sigue sin verla");
});

test("el relleno le da empresa a una planilla vieja desde su visita", () => {
  // Las filas que YA existían no pasaron por la ruta: nacieron sin columna, y
  // el relleno de `tenancyFase5` tiene que haberlas resuelto desde su visita.
  //
  // Se prueba el MECANISMO, no el pasado: se crea una fila sin empresa —como
  // las que había— y se corre el mismo UPDATE de orígenes que el esquema
  // aplica. Si el origen estuviera mal escrito —`PORNOMBRE` en vez de
  // `PORQUIEN`, que es el error que me costó cuatro tablas en la fase 5— esta
  // fila quedaría en nulo y después caería entera en la empresa fundadora,
  // pareciendo migrada.
  const veh = db.prepare(
    `INSERT INTO port_vehicles (plate, carrier_id) VALUES ('RELL01', NULL)`)
    .run().lastInsertRowid;
  // La columna se llama `visit_number`. Escribí `visit_code` de memoria —quinta
  // vez en esta sesión— y el esquema me corrigió. Lo que me salva siempre es
  // que las tablas tienen restricciones.
  const visita = db.prepare(`INSERT INTO truck_visits
    (visit_number, vehicle_id, state, organization_id) VALUES (?,?,'ANUNCIADO',?)`)
    .run(`VIS-RELL-${Date.now()}`, veh, OTRA).lastInsertRowid;

  // `organization_id` va EXPLÍCITA en nulo, y no omitida.
  //
  // La detectora `arnes-realista` prohíbe sembrar una tabla acotada sin su
  // empresa, y atrapó esta prueba. Tiene razón en general: una siembra que
  // OLVIDA la columna crea algo que ninguna alta del sistema produce, y cuatro
  // pruebas taparon un defecto así.
  //
  // Lo que esa detectora pide es que la siembra PIENSE en la columna, y
  // escribirla en nulo es justamente eso: declarar el estado de una fila vieja
  // a propósito. No le agregué una excepción a la detectora, porque una
  // excepción vive lejos del código que la necesita y la próxima persona no la
  // va a encontrar.
  const vieja = db.prepare(`INSERT INTO dispatch_sheets
    (sheet_number, visit_id, dispatcher_id, organization_id)
    VALUES (?,?,?,NULL)`)
    .run(`PL-VIEJA-${Date.now()}`, visita, DE_GLV.id).lastInsertRowid;
  assert.equal(db.prepare("SELECT organization_id FROM dispatch_sheets WHERE id = ?")
    .get(vieja).organization_id, null, "nace sin empresa, como las viejas");

  db.prepare(`UPDATE dispatch_sheets SET organization_id =
    (SELECT p.organization_id FROM truck_visits p WHERE p.id = dispatch_sheets.visit_id)
    WHERE organization_id IS NULL`).run();

  assert.equal(db.prepare("SELECT organization_id FROM dispatch_sheets WHERE id = ?")
    .get(vieja).organization_id, OTRA,
    "la empresa la hereda de SU VISITA, no del usuario que la despachó: la " +
    "visita es de la otra empresa y el despachador es de GLV, así que si " +
    "heredara del usuario el relleno la pondría en la empresa equivocada");
});
