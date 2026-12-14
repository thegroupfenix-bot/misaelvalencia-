"use strict";
// GOS-67 · Órdenes de servicio.
//
// POR QUÉ NO ES UNA ORDEN DE COMPRA CON OTRO NOMBRE
//
// El documento contable lo plantea así: «compras ya tiene orden de compra; los
// servicios no». Y la diferencia no es de nombre:
//
//   Una orden de COMPRA se cierra cuando llega la mercancía: hay cantidades que
//   contar y una entrada a bodega.
//
//   Una orden de SERVICIO se cierra cuando alguien ACEPTA que el servicio se
//   prestó. No hay nada que contar. Lo que hay es un alcance y una conformidad.
//
// LO QUE ESTAS PRUEBAS PROTEGEN, EN ORDEN DE IMPORTANCIA
//
//   1. El total lo calcula el SERVIDOR y la base de precio es obligatoria.
//      «$50 000» no significa nada sin «por tonelada».
//   2. Una orden aprobada NO se edita.
//   3. Quien creó la orden no puede aceptar el servicio.
//   4. Lo realmente prestado no reescribe lo autorizado.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-ordenes-servicio";

const db = require("../db/database");
const so = require("../services/serviceOrders");

let seq = 0;
function usuario(nombre, rol, { org = null } = {}) {
  const oid = org ?? db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, oid)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const COORDINADOR = usuario("os_coord", "SUPER_ADMIN");
const OTRO        = usuario("os_otro", "SUPER_ADMIN");
const OPERARIO    = usuario("os_oper", "OPERADOR");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/service-orders", require("../routes/service-orders"));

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

const ORDEN_BASE = {
  supplier_name: "Cuadrillas del Caribe SAS",
  supplier_tax_id: "890.903.938-8",
  service_category: "CUADRILLA",
  scope: "Cuadrilla de ocho hombres para descargue de 680 sacos en bodega 3",
  price_basis: "TURNO", quantity: 3, unit_price: "450.000", currency: "COP",
};

// ─── El cálculo ─────────────────────────────────────────────────────────────

test("el total lo calcula el servidor con la base de precio", () => {
  // Tres turnos a 450 000 son 1 350 000. Y «450.000» se lee como cuatrocientos
  // cincuenta mil porque la MONEDA desambigua: el peso usa el punto como
  // separador de miles. Es la diferencia con una cantidad, donde no hay moneda
  // con la que decidir y se rechaza.
  const r = so.calcular({ priceBasis: "TURNO", quantity: 3,
                          unitPrice: "450.000", currency: "COP" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.total, 1350000);
  assert.equal(r.unit_price, 450000);
  assert.equal(r.total_minor, 135000000, "en unidades menores enteras");
});

test("la base FIJO no lleva cantidad, y las demás la exigen", () => {
  // «$50 000» no significa nada sin «por tonelada»: la misma cifra puede ser
  // quinientos mil o cinco millones según la base.
  assert.equal(so.calcular({ priceBasis: "FIJO", unitPrice: 2500000,
                             currency: "COP" }).total, 2500000);
  assert.equal(so.calcular({ priceBasis: "FIJO", quantity: 3, unitPrice: 100,
                             currency: "COP" }).error, "CANTIDAD_NO_APLICA");
  assert.equal(so.calcular({ priceBasis: "HORA", unitPrice: 100,
                             currency: "COP" }).error, "CANTIDAD_REQUERIDA");
});

test("una cantidad ambigua se rechaza: no hay moneda con la que decidir", () => {
  // «2.500» toneladas puede ser dos mil quinientas o dos y media. Es el defecto
  // 44/47 de la auditoría.
  const r = so.calcular({ priceBasis: "TONELADA", quantity: "2.500",
                          unitPrice: 1000, currency: "COP" });
  assert.equal(r.error, "CANTIDAD_AMBIGUA");
  assert.match(r.detail, /sin puntos ni comas/);
});

test("una base de precio inventada se rechaza con un código usable", () => {
  const r = so.calcular({ priceBasis: "POR_ANTOJO", quantity: 1,
                          unitPrice: 100, currency: "COP" });
  assert.equal(r.error, "BASE_DE_PRECIO_NO_VALIDO",
    "el código no puede llevar espacios: ningún cliente puede comparar " +
    "«BASE DE PRECIO_NO_VALIDO», y así salía antes de que GOS-67 le pusiera " +
    "un slug al campo en utils/listas.js");
  assert.deepEqual(r.valid, so.BASES);
});

// ─── El ciclo por HTTP ──────────────────────────────────────────────────────

test("una orden nace en BORRADOR y lo dice", async () => {
  const r = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, "BORRADOR");
  assert.equal(r.body.total, 1350000);
  assert.match(r.body.aviso, /Un borrador no compromete a nadie/);
});

test("el alcance es obligatorio: la categoría sola no dice nada", async () => {
  const r = await call("POST", "/service-orders", COORDINADOR,
    { ...ORDEN_BASE, scope: "cuadrilla" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "ALCANCE_REQUERIDO");
  assert.match(r.body.detail, /conformidad no tiene contra qué firmarse/);
});

test("el periodo invertido se rechaza, como las fechas del reclamo", async () => {
  // Es el defecto 34 en otra forma: dos fechas juntas en el formulario se
  // intercambian, y acá el periodo decide cuántos turnos se facturan.
  const r = await call("POST", "/service-orders", COORDINADOR,
    { ...ORDEN_BASE, service_from: "2026-12-10", service_to: "2026-12-05" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "PERIODO_INVERTIDO");
  assert.match(r.body.detail, /están juntas en el formulario/);
});

test("el NIT del proveedor se guarda normalizado", async () => {
  // El mismo proveedor escrito de dos formas es dos proveedores, y eso parte el
  // historial de compras en dos. Es la lección de GOS-63.
  const r = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  const fila = db.prepare(
    "SELECT supplier_tax_id, supplier_tax_id_norm FROM svc_orders WHERE id = ?")
    .get(r.body.id);
  assert.equal(fila.supplier_tax_id, "890.903.938-8", "se conserva lo tecleado");
  // GOS-136 · La forma de comparación es el CUERPO, sin el dígito de
  // verificación, porque el valor lo traía separado: es el arreglo del hueco
  // que partía en dos al mismo contribuyente escrito con y sin su dígito.
  assert.equal(fila.supplier_tax_id_norm, "890903938", "y se compara normalizado");
});

test("un borrador se edita y el total se RECALCULA completo", async () => {
  const a = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  const r = await call("PATCH", `/service-orders/${a.body.id}`, COORDINADOR,
    { quantity: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 2250000, "cinco turnos a 450 000");

  // El total nunca queda a medias entre lo viejo y lo nuevo: si se toca una
  // pieza del precio, se recalcula todo.
  const fila = db.prepare(
    "SELECT quantity, unit_price_minor, total_minor FROM svc_orders WHERE id = ?")
    .get(a.body.id);
  assert.equal(fila.quantity, 5);
  assert.equal(fila.total_minor, 225000000);
});

// ─── La autorización va por el motor que ya existe ──────────────────────────

test("sin nadie con autoridad sobre el monto, lo DICE en vez de aprobar sola",
  async () => {
    // El motor de autoridad ya responde esto: «falta a quién pedírselo». Lo que
    // importa es que la orden NO se apruebe sola ni se quede en un limbo.
    const a = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
    const r = await call("POST", `/service-orders/${a.body.id}/aprobacion`,
      COORDINADOR);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "SIN_QUIEN_AUTORICE");
    assert.match(r.body.detail, /autoridad|conceder/i);

    // Y la orden sigue en BORRADOR: no se movió a un estado que no puede salir.
    const fila = db.prepare("SELECT status FROM svc_orders WHERE id = ?")
      .get(a.body.id);
    assert.equal(fila.status, "BORRADOR");
  });

test("con autoridad concedida, la orden entra en aprobación", async () => {
  const jefe = usuario("os_jefe", "SUPER_ADMIN");
  const g = require("../services/authority").grantAuthority({
    // El alcance tiene que ser concreto: una autoridad «de todo» es lo que
    // vuelve inútil el control, y el motor lo rechaza. «procurement» es el
    // alcance que usa la orden cuando no tiene centro de costo.
    userId: jefe.id, authorityCode: "APROBADOR_AREA", scope: "procurement",
    limitMinor: 500000000, currency: "COP", grantedBy: COORDINADOR.id });
  assert.equal(g.ok, true, JSON.stringify(g));

  const a = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  const r = await call("POST", `/service-orders/${a.body.id}/aprobacion`,
    COORDINADOR);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "EN_APROBACION");
  assert.ok(r.body.authorization_request_id,
    "la solicitud la crea el motor de autoridad, no este módulo");
  assert.match(r.body.aviso, /una intención, no un compromiso/);
});

test("una orden en aprobación NO se edita", async () => {
  // Es la clase de los defectos 53, 54 y 56: escrituras sobre algo cerrado.
  const a = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  await call("POST", `/service-orders/${a.body.id}/aprobacion`, COORDINADOR);
  const r = await call("PATCH", `/service-orders/${a.body.id}`, COORDINADOR,
    { unit_price: 1 });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "NO_EDITABLE");
  assert.match(r.body.detail, /dejaría la autorización sin corresponder/);
});

test("no se puede aceptar un servicio de una orden que nadie aprobó", async () => {
  const a = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  const r = await call("POST", `/service-orders/${a.body.id}/aceptar`, OTRO,
    { note: "se prestó completo" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "TRANSICION_INVALIDA");
  assert.match(r.body.detail, /solo puede pasar a/);
});

// ─── La conformidad ─────────────────────────────────────────────────────────

// Una orden ya aprobada, por el camino completo.
async function ordenAprobada(extra = {}) {
  const a = await call("POST", "/service-orders", COORDINADOR,
    { ...ORDEN_BASE, ...extra });
  await call("POST", `/service-orders/${a.body.id}/aprobacion`, COORDINADOR);
  // Se aprueba la solicitud por el motor, no a mano sobre la orden.
  const fila = db.prepare(
    "SELECT authorization_request_id FROM svc_orders WHERE id = ?").get(a.body.id);
  db.prepare("UPDATE authorization_requests SET status = 'APROBADA' WHERE id = ?")
    .run(fila.authorization_request_id);
  const s = await call("POST",
    `/service-orders/${a.body.id}/sincronizar-autorizacion`, COORDINADOR);
  assert.equal(s.body.status, "APROBADA", JSON.stringify(s.body));
  return a.body.id;
}

test("QUIEN CREÓ LA ORDEN NO PUEDE ACEPTAR EL SERVICIO", async () => {
  // Aceptar es lo que habilita el pago. Si la misma persona contrata y acepta,
  // el servicio puede no haberse prestado y nadie lo sabría. Es el mismo
  // control que las normas de gestión piden para aprobar un procedimiento, y
  // la misma lección de GOS-62 con las credenciales.
  const id = await ordenAprobada();
  const r = await call("POST", `/service-orders/${id}/aceptar`, COORDINADOR,
    { note: "yo mismo verifiqué que se prestó" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "NO_SE_AUTOACEPTA");
  assert.match(r.body.detail, /nadie comprobó que el servicio se prestara/);
});

test("la conformidad exige decir QUÉ se verificó", async () => {
  const id = await ordenAprobada();
  const r = await call("POST", `/service-orders/${id}/aceptar`, OTRO, {});
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CONSTANCIA_REQUERIDA");
  assert.match(r.body.detail, /es el soporte con el que se paga/);
});

test("aceptada, la orden queda PRESTADA con quién y cuándo", async () => {
  const id = await ordenAprobada();
  const r = await call("POST", `/service-orders/${id}/aceptar`, OTRO,
    { note: "descargue completo de 680 sacos en bodega 3, turno de la tarde" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "PRESTADA");

  const fila = db.prepare(
    "SELECT accepted_by, accepted_at, acceptance_note FROM svc_orders WHERE id = ?")
    .get(id);
  assert.equal(fila.accepted_by, OTRO.id);
  assert.ok(fila.accepted_at);
  assert.match(fila.acceptance_note, /680 sacos/);
});

test("lo prestado por encima de lo autorizado NO reescribe el total aprobado",
  async () => {
    // Un servicio por turnos contratado por 3 que tomó 5 se paga por 5. Pero
    // reescribir el total aprobado dejaría una orden autorizada por una cifra y
    // pagada por otra, sin rastro de la diferencia.
    const id = await ordenAprobada();
    const r = await call("POST", `/service-orders/${id}/aceptar`, OTRO,
      { note: "tomó cinco turnos por lluvia", actual_quantity: 5 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total_autorizado, 1350000);
    assert.equal(r.body.total_prestado, 2250000);
    assert.match(r.body.aviso, /EXCEDE/);
    assert.match(r.body.aviso, /Pagar por encima de lo autorizado sin eso es un pago sin soporte/);

    // El total autorizado, intacto.
    const fila = db.prepare(
      "SELECT total_minor, actual_total_minor FROM svc_orders WHERE id = ?").get(id);
    assert.equal(fila.total_minor, 135000000, "lo autorizado no se toca");
    assert.equal(fila.actual_total_minor, 225000000, "lo prestado va aparte");
  });

test("lo prestado por DEBAJO también se dice", async () => {
  const id = await ordenAprobada();
  const r = await call("POST", `/service-orders/${id}/aceptar`, OTRO,
    { note: "solo hicieron falta dos turnos", actual_quantity: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total_prestado, 900000);
  assert.match(r.body.aviso, /queda por debajo/);
});

test("una orden a precio FIJO no admite cantidad prestada", async () => {
  const id = await ordenAprobada({ price_basis: "FIJO", quantity: undefined,
                                   unit_price: 2500000 });
  const r = await call("POST", `/service-orders/${id}/aceptar`, OTRO,
    { note: "inspección realizada", actual_quantity: 2 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CANTIDAD_NO_APLICA");
});

// ─── Anular ─────────────────────────────────────────────────────────────────

test("anular exige motivo, y anular una ya aceptada lo advierte", async () => {
  const id = await ordenAprobada();
  await call("POST", `/service-orders/${id}/aceptar`, OTRO,
    { note: "se prestó completo y se verificó" });

  const sinMotivo = await call("POST", `/service-orders/${id}/anular`,
    COORDINADOR, {});
  assert.equal(sinMotivo.status, 400);
  assert.equal(sinMotivo.body.error, "MOTIVO_REQUERIDO");

  const r = await call("POST", `/service-orders/${id}/anular`, COORDINADOR,
    { reason: "el proveedor facturó por otra razón social" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.aviso, /ya ACEPTADA/);
  assert.match(r.body.aviso, /no devuelve el dinero/);
});

test("de ANULADA no se sale", async () => {
  const a = await call("POST", "/service-orders", COORDINADOR, ORDEN_BASE);
  await call("POST", `/service-orders/${a.body.id}/anular`, COORDINADOR,
    { reason: "se contrató a otro proveedor" });
  const r = await call("POST", `/service-orders/${a.body.id}/aprobacion`,
    COORDINADOR);
  assert.equal(r.status, 409);
  assert.match(r.body.detail, /estado final/);
});

// ─── Permisos y fronteras ───────────────────────────────────────────────────

test("un operario no crea órdenes de servicio", async () => {
  const r = await call("POST", "/service-orders", OPERARIO, ORDEN_BASE);
  assert.ok(r.status === 403 || r.status === 401, `dio ${r.status}`);
});

test("un operario no acepta un servicio: aceptar habilita el pago", async () => {
  const id = await ordenAprobada();
  const r = await call("POST", `/service-orders/${id}/aceptar`, OPERARIO,
    { note: "yo digo que se prestó" });
  assert.ok(r.status === 403 || r.status === 401, `dio ${r.status}`);
});

test("una orden de otra empresa del grupo no se ve ni se toca", async () => {
  const otraOrg = db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES ('OSX','Otra','Otra SAS','CLIENTE','COP')`).run().lastInsertRowid;
  const ajeno = usuario("os_ajeno", "SUPER_ADMIN", { org: otraOrg });

  const a = await call("POST", "/service-orders", ajeno, ORDEN_BASE);
  assert.equal(a.status, 201, JSON.stringify(a.body));

  const vista = await call("GET", `/service-orders/${a.body.id}`, COORDINADOR);
  assert.equal(vista.status, 404);
  assert.equal(vista.body.error, "NO_DISPONIBLE");
  // Y no se distingue «no existe» de «es de otra empresa».
  assert.match(vista.body.detail, /no existe o no es de su organización/);

  const lista = await call("GET", "/service-orders", COORDINADOR);
  assert.ok(!lista.body.ordenes.some(o => o.id === a.body.id));
});

// ─── El menú que crece ──────────────────────────────────────────────────────

test("se puede agregar una categoría, y entra marcada", async () => {
  const r = await call("POST", "/service-orders/catalogs/categoria", COORDINADOR,
    { code: "buzo comercial", label: "Buceo comercial e inspección de casco",
      default_basis: "HORA" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.code, "BUZO_COMERCIAL");
  assert.equal(r.body.status, "PROPUESTO");

  // Y se puede usar ya: si no, quien contrata se queda esperando.
  const uso = await call("POST", "/service-orders", COORDINADOR,
    { ...ORDEN_BASE, service_category: "BUZO_COMERCIAL",
      price_basis: "HORA", quantity: 6, unit_price: 320000 });
  assert.equal(uso.status, 201, JSON.stringify(uso.body));
  assert.equal(uso.body.total, 1920000);
});

test("el catálogo trae la base habitual de cada categoría", async () => {
  const r = await call("GET", "/service-orders/catalogs", COORDINADOR);
  assert.equal(r.status, 200);
  const cuadrilla = r.body.categories.find(c => c.code === "CUADRILLA");
  assert.equal(cuadrilla.default_basis, "TURNO");
  assert.deepEqual(r.body.bases, so.BASES);
  assert.deepEqual(r.body.sin_cantidad, ["FIJO"]);
});

test("el total se puede consultar antes de guardar, y lo calcula el servidor",
  async () => {
    // Existe para que la pantalla no reimplemente el cálculo: un total
    // calculado dos veces es un total que algún día va a diferir, y el que la
    // gente cree es el que vio en pantalla.
    const r = await call("GET",
      "/service-orders/calcular?base=TONELADA&cantidad=680&precio=1.200&moneda=COP",
      COORDINADOR);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 816000);
    assert.equal(r.body.unit_price, 1200);
  });
