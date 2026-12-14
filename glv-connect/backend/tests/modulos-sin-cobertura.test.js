"use strict";
// Aduanas, compras y centro de precios: treinta y siete endpoints que no
// tenían una sola prueba HTTP.
//
// CÓMO SE ENCONTRARON
//
// La medición de cobertura por módulo que hice antes buscaba el CÓDIGO del
// módulo en los archivos de prueba. Las pruebas nombran la RUTA, así que la
// medición daba falsos negativos y ya me había hecho reportar de más una vez.
//
// Hecha bien —código Y ruta declarada en `modules.route_path`— ningún módulo
// está en cero. Pero tres quedaron con una sola mención, y al abrirla resultó
// que no era una prueba: `customs` y `procurement` solo aparecían en
// authority.test.js como NOMBRES DE ALCANCE de autoridad. Ninguna prueba
// tocaba sus rutas. `price-center` tampoco.
//
// Es la diferencia entre "aparece en una prueba" y "está probado", y es la
// razón por la que la cobertura medida por texto engaña: mide menciones.
//
// LO QUE SE ENCONTRÓ AL MIRARLOS
//
// Los tres autenticaban, así que no había ningún endpoint abierto. Pero los
// tres decidían permisos por NIVEL DE ROL y no por el eje de funciones, de
// modo que conceder una función de aduanas, de compras o de precios no abría
// nada. Están migrados a `requirePermOrLevel`, que concede por cualquiera de
// los dos ejes para no quitarle acceso a nadie.
//
// Estas pruebas fijan las dos cosas: que nadie perdió lo que tenía, y que
// conceder una función ahora SÍ surte efecto en estos tres módulos.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-sincobertura";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");

const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

function usuario(username, role, positionId = null) {
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,position_id,organization_id)
              VALUES (?,'x',?,?,?,1,?,?)`)
    .run(username, role, username, `${username}@t.local`, positionId, ORG);
  return db.prepare("SELECT id, username, role FROM users WHERE username = ?").get(username);
}
const tok = (u) => jwt.sign({ id: u.id, username: u.username, role: u.role },
                            process.env.JWT_SECRET, { expiresIn: "1h" });

// Un cargo que lleva una función con las acciones de un módulo. Es lo que
// hace el super usuario desde la pantalla de Cargos y Accesos.
function cargoConAcciones(codigo, moduleCode, acciones) {
  const fn = db.prepare(
    "INSERT INTO functions (code,name,description,area) VALUES (?,?,'','OPERACIONES')")
    .run(`F_${codigo}`, `Función ${codigo}`).lastInsertRowid;
  const insFp = db.prepare(
    "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  for (const a of acciones) {
    const p = db.prepare("SELECT id FROM permissions WHERE module_code=? AND action=?")
                .get(moduleCode, a);
    assert.ok(p, `falta el permiso ${moduleCode}.${a}`);
    insFp.run(fn, p.id);
  }
  const pos = db.prepare("INSERT INTO positions (code,name,active) VALUES (?,?,1)")
                .run(codigo, `Cargo ${codigo}`).lastInsertRowid;
  db.prepare("INSERT INTO position_functions (position_id,function_id) VALUES (?,?)").run(pos, fn);
  db.prepare("INSERT OR IGNORE INTO position_modules (position_id,module_code) VALUES (?,?)")
    .run(pos, moduleCode);
  return pos;
}

let server, base;
let aduanero, aduaneroFn, compradorFn, preciosFn, agente, compliance, admin;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/customs", require("../routes/customs"));
app.use("/procurement", require("../routes/procurement"));
app.use("/price-center", require("../routes/price-center"));

before(() => new Promise(done => {
  // AGENTE es nivel 40: pasa la puerta de compras (40) y no la de aduanas
  // (45) ni la de inventario (45). Sirve para distinguir las tres.
  agente     = usuario("sc_agente", "AGENTE");
  aduanero   = usuario("sc_logistics", "LOGISTICS");        // nivel 45
  compliance = usuario("sc_compliance", "COMPLIANCE");      // nivel 65
  admin      = usuario("sc_admin", "CORPORATE_ADMIN");      // nivel 90

  // Tres funcionarios de nivel 40 con funciones concedidas por cargo. Por
  // nivel no entrarían a nada de esto; por función, sí.
  aduaneroFn  = usuario("sc_adu_fn", "AGENTE",
    cargoConAcciones("P_ADUANAS", "customs", ["VER", "CREAR", "EDITAR", "APROBAR"]));
  // GOS-48 · Este cargo recibe los verbos de INVENTARIO, no los simples.
  //
  // POR QUÉ CAMBIÓ, Y QUÉ SIGUE AFIRMANDO IGUAL
  //
  // Antes decía ["VER","CREAR","EDITAR","APROBAR"] y eso abría la puerta de
  // inventario, porque `procurement.VER` lo compartían la puerta de compras
  // (nivel 40) y la de inventario (nivel 45). Esa es la escalada que GOS-48
  // cerró: la función «Solicitud de compra», cuya descripción dice «crear
  // solicitudes de compra», abría de refilón EMITIR una orden y crear bodegas.
  // Quien pide no ordena, y este sistema tiene un motor de segregación de
  // funciones entero para eso.
  //
  // Lo que esta prueba vigila NO cambia: un usuario de nivel 40 tiene que
  // poder llegar a la puerta de 45 por la función, sin que nadie le suba el
  // nivel de rol. Eso es para lo que se construyó el eje aditivo y sigue
  // valiendo. Lo único que cambió es que ahora hay que conceder el verbo del
  // recurso que se quiere abrir, en vez de uno que abre dos.
  compradorFn = usuario("sc_com_fn", "AGENTE",
    cargoConAcciones("P_INVENT", "procurement",
      ["VER", "CREAR", "EDITAR", "APROBAR",
       "VER_INVENTARIO", "CREAR_INVENTARIO", "EDITAR_INVENTARIO"]));
  preciosFn   = usuario("sc_pre_fn", "AGENTE",
    cargoConAcciones("P_PRECIOS", "price-center", ["VER", "CREAR", "EDITAR"]));

  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
}));
after(() => server.close());

async function call(method, path, { user, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json",
               ...(user ? { Cookie: `glv_token=${tok(user)}` } : {}) },
    // GET y HEAD no llevan cuerpo: fetch lanza en lugar de enviarlo, y la
    // prueba moría antes de medir el 401 que venía a comprobar.
    ...(body !== undefined && !["GET", "HEAD"].includes(method)
          ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

// ════════ ADUANAS ════════════════════════════════════════════════════════════

test("aduanas: sin cookie no responde nada", async () => {
  for (const [m, p] of [["GET", "/customs/cases"], ["POST", "/customs/cases"],
                        ["GET", "/customs/overview"]]) {
    const r = await call(m, p, { body: {} });
    assert.equal(r.status, 401, `${m} ${p} respondió ${r.status} sin autenticar`);
  }
});

test("aduanas: el nivel 45 conserva su acceso", async () => {
  // No regresión: LOGISTICS trabajaba expedientes aduaneros por nivel y
  // sigue pudiendo, sin que nadie le configure ninguna función.
  const r = await call("GET", "/customs/cases", { user: aduanero });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("aduanas: el nivel 40 sigue sin entrar", async () => {
  const r = await call("GET", "/customs/cases", { user: agente });
  assert.equal(r.status, 403);
});

test("aduanas: la función concedida abre el expediente a nivel 40", async () => {
  // La capacidad que no funcionaba. Mismo rol que el anterior, mismo nivel;
  // la única diferencia es el cargo con la función.
  const r = await call("GET", "/customs/cases", { user: aduaneroFn });
  assert.equal(r.status, 200,
    `la función concede customs.VER y respondió ${r.status}: ${JSON.stringify(r.body)}`);
});

test("aduanas: la dirección del expediente es obligatoria y acotada", async () => {
  const sin = await call("POST", "/customs/cases", { user: aduanero, body: {} });
  assert.equal(sin.status, 400);
  const mala = await call("POST", "/customs/cases",
    { user: aduanero, body: { direction: "reexportacion" } });
  assert.equal(mala.status, 400,
    "una dirección que no es import/export/transit no puede entrar a la base");
});

test("aduanas: quien responde por un requisito no lo aprueba", async () => {
  // La regla que separa hacer de autorizar, y la que más cuesta cuando falta:
  // el responsable de conseguir el documento no puede declarar él mismo que
  // el documento está bien.
  const caso = await call("POST", "/customs/cases",
    { user: aduanero, body: { direction: "export" } });
  assert.equal(caso.status, 201, JSON.stringify(caso.body));

  const req1 = await call("POST", `/customs/cases/${caso.body.id}/requirements`,
    { user: aduanero, body: { title: "Certificado zoosanitario",
                              responsible_id: compliance.id } });
  assert.equal(req1.status, 201, JSON.stringify(req1.body));

  const propio = await call("PATCH", `/customs/requirements/${req1.body.id}`,
    { user: compliance, body: { status: "approved" } });
  assert.equal(propio.status, 403,
    "el responsable aprobó su propio requisito");
  assert.match(propio.body.error, /propio/);
});

test("aduanas: aprobar un requisito también funciona por función", async () => {
  // Antes esta comprobación estaba escrita dentro del handler mirando solo
  // ROLE_LEVEL, así que quedaba fuera del eje de funciones por el único
  // motivo de estar en otro sitio del archivo.
  const caso = await call("POST", "/customs/cases",
    { user: aduaneroFn, body: { direction: "import" } });
  const req1 = await call("POST", `/customs/cases/${caso.body.id}/requirements`,
    { user: aduaneroFn, body: { title: "Factura comercial" } });

  const r = await call("PATCH", `/customs/requirements/${req1.body.id}`,
    { user: aduaneroFn, body: { status: "approved" } });
  assert.equal(r.status, 200,
    `la función concede customs.APROBAR y respondió ${r.status}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.status, "approved");
  assert.ok(r.body.completed_at, "aprobar debe fechar el cierre del requisito");
});

test("aduanas: un estado de requisito inventado se rechaza", async () => {
  const caso = await call("POST", "/customs/cases", { user: aduanero, body: { direction: "transit" } });
  const req1 = await call("POST", `/customs/cases/${caso.body.id}/requirements`,
    { user: aduanero, body: { title: "Permiso de tránsito" } });
  const r = await call("PATCH", `/customs/requirements/${req1.body.id}`,
    { user: aduanero, body: { status: "casi_listo" } });
  assert.equal(r.status, 400);
});

// ════════ COMPRAS E INVENTARIO ═══════════════════════════════════════════════

test("compras: sin cookie no responde nada", async () => {
  for (const [m, p] of [["GET", "/procurement/requests"], ["POST", "/procurement/requests"],
                        ["GET", "/procurement/stock"], ["GET", "/procurement/warehouses"]]) {
    const r = await call(m, p, { body: {} });
    assert.equal(r.status, 401, `${m} ${p} respondió ${r.status} sin autenticar`);
  }
});

test("compras: el nivel 40 conserva el acceso a solicitudes", async () => {
  const r = await call("GET", "/procurement/requests", { user: agente });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("inventario: el nivel 40 sigue fuera y la función lo deja entrar", async () => {
  // La puerta de inventario era 45 y se conserva en 45.
  assert.equal((await call("GET", "/procurement/stock", { user: agente })).status, 403);
  const r = await call("GET", "/procurement/stock", { user: compradorFn });
  assert.equal(r.status, 200,
    `la función concede procurement.VER y respondió ${r.status}: ${JSON.stringify(r.body)}`);
});

test("compras: COMPLIANCE conserva la aprobación de solicitudes", async () => {
  // LA prueba de no regresión del lote. COMPLIANCE es nivel 65 y el eje de
  // funciones deriva APROBAR del nivel 70, así que una migración directa se
  // lo habría quitado sin que nadie lo pidiera.
  const sol = await call("POST", "/procurement/requests", { user: agente, body: {
    title: "Insumos de frío para contenedor",
    items: [{ description: "Termoregistradores", quantity: 4, unit: "UN" }],
  }});
  assert.equal(sol.status, 201, JSON.stringify(sol.body));
  assert.equal((await call("POST", `/procurement/requests/${sol.body.id}/submit`,
    { user: agente, body: {} })).status, 200);

  const r = await call("POST", `/procurement/requests/${sol.body.id}/approve`,
    { user: compliance, body: { decision: "approved" } });
  assert.equal(r.status, 200,
    `COMPLIANCE aprueba compras hoy y respondió ${r.status}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.status, "approved");
});

test("compras: el solicitante no aprueba su propia solicitud", async () => {
  // Vale incluso para quien tenga la función de aprobar: autorizar lo propio
  // no es una cuestión de permiso sino de separación de funciones.
  const sol = await call("POST", "/procurement/requests", { user: compradorFn, body: {
    title: "Repuestos de bomba",
    items: [{ description: "Sello mecánico", quantity: 2, unit: "UN" }],
  }});
  await call("POST", `/procurement/requests/${sol.body.id}/submit`,
    { user: compradorFn, body: {} });
  const r = await call("POST", `/procurement/requests/${sol.body.id}/approve`,
    { user: compradorFn, body: { decision: "approved" } });
  assert.equal(r.status, 403, "aprobó su propia solicitud");
});

test("compras: una solicitud en borrador no se puede aprobar", async () => {
  // El orden importa: aprobar algo que nadie envió deja sin rastro quién
  // decidió presentarlo.
  const sol = await call("POST", "/procurement/requests", { user: agente, body: {
    title: "Papelería", items: [{ description: "Resmas", quantity: 10, unit: "UN" }],
  }});
  const r = await call("POST", `/procurement/requests/${sol.body.id}/approve`,
    { user: compliance, body: { decision: "approved" } });
  assert.equal(r.status, 409);
});

test("compras: una decisión que no es aprobar ni rechazar se rechaza", async () => {
  const sol = await call("POST", "/procurement/requests", { user: agente, body: {
    title: "Guantes", items: [{ description: "Nitrilo", quantity: 50, unit: "CJ" }],
  }});
  await call("POST", `/procurement/requests/${sol.body.id}/submit`, { user: agente, body: {} });
  const r = await call("POST", `/procurement/requests/${sol.body.id}/approve`,
    { user: compliance, body: { decision: "tal_vez" } });
  assert.equal(r.status, 400);
});

test("compras: una solicitud sin ítems o con cantidad cero no se guarda", async () => {
  // Una solicitud de compra de cero unidades pasa por todo el flujo de
  // aprobación y no compra nada: ocupa la firma de un jefe para nada.
  assert.equal((await call("POST", "/procurement/requests",
    { user: agente, body: { title: "Sin nada", items: [] } })).status, 400);
  assert.equal((await call("POST", "/procurement/requests",
    { user: agente, body: { title: "Cantidad cero",
      items: [{ description: "Caja", quantity: 0, unit: "UN" }] } })).status, 400);
  assert.equal((await call("POST", "/procurement/requests",
    { user: agente, body: { title: "Cantidad negativa",
      items: [{ description: "Caja", quantity: -5, unit: "UN" }] } })).status, 400);
});

test("inventario: no se puede recibir más de lo que la orden pidió", async () => {
  // Recibir de más infla el inventario contra una orden que no lo respalda.
  // El descuadre aparece semanas después en un conteo físico, cuando ya no
  // se sabe de dónde salió.
  const bod = await call("POST", "/procurement/warehouses",
    { user: admin, body: { code: "BOD-SC", name: "Bodega de prueba" } });
  assert.equal(bod.status, 201, JSON.stringify(bod.body));

  const orden = await call("POST", "/procurement/orders", { user: compradorFn, body: {
    supplier_name: "Proveedor de prueba", currency: "USD",
    items: [{ description: "Cajas plásticas", quantity: 10, unit: "UN", unit_cost: 5 }],
  }});
  assert.equal(orden.status, 201, JSON.stringify(orden.body));
  assert.equal((await call("POST", `/procurement/orders/${orden.body.id}/issue`,
    { user: compliance, body: {} })).status, 200);

  const linea = db.prepare("SELECT id FROM purchase_order_items WHERE purchase_order_id=?")
                  .get(orden.body.id);
  const r = await call("POST", `/procurement/orders/${orden.body.id}/receipts`,
    { user: compradorFn, body: { warehouse_id: bod.body.id,
      items: [{ purchase_order_item_id: linea.id, quantity: 11 }] } });
  assert.equal(r.status, 400, "recibió 11 contra una orden de 10");
});

test("inventario: recibir en una bodega inexistente no deja movimiento colgado", async () => {
  const orden = await call("POST", "/procurement/orders", { user: compradorFn, body: {
    supplier_name: "Proveedor dos", currency: "USD",
    items: [{ description: "Estibas", quantity: 3, unit: "UN", unit_cost: 20 }],
  }});
  await call("POST", `/procurement/orders/${orden.body.id}/issue`, { user: compliance, body: {} });
  const linea = db.prepare("SELECT id FROM purchase_order_items WHERE purchase_order_id=?")
                  .get(orden.body.id);

  const antes = db.prepare("SELECT COUNT(*) n FROM inventory_movements").get().n;
  const r = await call("POST", `/procurement/orders/${orden.body.id}/receipts`,
    { user: compradorFn, body: { warehouse_id: 987654,
      items: [{ purchase_order_item_id: linea.id, quantity: 3 }] } });
  assert.ok(r.status >= 400, `aceptó una bodega inexistente (${r.status})`);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM inventory_movements").get().n, antes,
    "la transacción debe revertir el movimiento completo");
});

// ════════ CENTRO DE PRECIOS ══════════════════════════════════════════════════

test("precios: sin cookie no responde nada", async () => {
  for (const [m, p] of [["GET", "/price-center/products"], ["POST", "/price-center/products"],
                        ["GET", "/price-center/categories"]]) {
    const r = await call(m, p, { body: {} });
    assert.equal(r.status, 401, `${m} ${p} respondió ${r.status} sin autenticar`);
  }
});

test("precios: el administrador conserva la escritura", async () => {
  // No regresión: la lista de administradores era la única puerta y sigue
  // abriendo, sin que nadie le configure funciones.
  const r = await call("POST", "/price-center/products", { user: admin, body: {
    category_slug: "live-animals", name_es: "Novillo en pie — prueba", unit: "KG",
  }});
  assert.ok([200, 201].includes(r.status), `respondió ${r.status}: ${JSON.stringify(r.body)}`);
});

test("precios: quien no es administrador ni tiene función no escribe", async () => {
  const r = await call("POST", "/price-center/products",
    { user: agente, body: { category_slug: "live-animals",
                            name_es: "No debería entrar", unit: "KG" } });
  assert.equal(r.status, 403);
});

test("precios: la función concedida permite escribir sin ser administrador", async () => {
  // Es el caso del analista de precios: tiene que poder actualizar el
  // catálogo sin que haya que hacerlo administrador corporativo del ERP
  // para lograrlo. Conceder de más por no poder conceder lo justo es cómo
  // se termina con todo el mundo siendo administrador.
  const r = await call("POST", "/price-center/products", { user: preciosFn, body: {
    category_slug: "meat-lamb", name_es: "Cordero carcasa — prueba", unit: "KG",
  }});
  assert.ok([200, 201].includes(r.status),
    `la función concede price-center.CREAR y respondió ${r.status}: ${JSON.stringify(r.body)}`);
});

test("precios: el eje quedó medido para los tres módulos", async () => {
  // La tabla de medición es lo que permitirá decidir algún día si la puerta
  // del nivel se puede cerrar. Si no se está llenando, esa decisión se
  // tomaría a ciegas y es mejor saberlo ahora.
  const filas = db.prepare(
    `SELECT DISTINCT module_code FROM permission_axis_usage
      WHERE module_code IN ('customs','procurement','price-center')`).all();
  assert.deepEqual(filas.map(f => f.module_code).sort(),
    ["customs", "price-center", "procurement"],
    "los tres módulos migrados deben estar registrando por cuál eje se decide");
});
