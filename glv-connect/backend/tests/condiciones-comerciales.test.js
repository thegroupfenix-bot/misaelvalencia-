"use strict";
// Condiciones comerciales por tipo de operación.
//
// DE DÓNDE SALIÓ ESTO
//
// El mínimo autorizado de la matriz de precios estaba escrito como "el costo
// más 1 %". Lo dejé sin tocar y lo puse como pregunta, porque un porcentaje de
// negocio no lo decide el programador. La respuesta del dueño cambió el
// planteamiento entero:
//
//   "venta de producto es el 12 % mínimo, en costo de armado de transporte
//    mínimo el 8 %, en armado de descargue, ensacado y almacenado mínimo el
//    12 %. En venta de productos agregamos el 12 al 15 %. Para protección o
//    reserva mínimo del 3 al 5 %."
//
// Dos cosas que no se veían desde el código:
//
//   1. El 1 % no era bajo: era de OTRA COSA. El mínimo no es un colchón sobre
//      el costo, es el margen del negocio. Un mínimo del 1 % dejaba autorizar
//      cotizaciones muy por debajo de lo que la empresa necesita para operar,
//      y las dejaba pasar sin que nadie firmara.
//   2. No hay UN mínimo: hay uno por tipo de operación.
//
// Y sobre los anticipos:
//
//   "cada operación es única, por lo que debemos agregarla al sistema desde un
//    usuario autorizado; así se fijan porcentajes, anticipos, forma de pago,
//    adicional tiempos de pago, en qué momento."
//
// Esa frase es la que manda, y es la razón de que esto sea una tabla
// configurable y no una lista de constantes: el dueño no quiere que el
// programador fije los porcentajes.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

process.env.DB_PATH  = ":memory:";
process.env.NODE_ENV = "test";

const app = require("../server");
const db  = require("../db/database");
const OT  = require("../services/operationTerms");

describe("Condiciones comerciales por tipo de operación", () => {

let director, agente;
let seq = 0;

before(async () => {
  const bcrypt = require("bcryptjs");
  const hash = bcrypt.hashSync("Admin1234!", 10);
  const ins = db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES (?,?,?,?,?,1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`);
  ins.run("ct_dir", hash, "DIRECTOR", "CT Dir", "ctdir@test.glv");
  ins.run("ct_ag", hash, "AGENTE", "CT Ag", "ctag@test.glv");
  const login = async (u) => {
    const r = await request(app).post("/auth/login").send({ username: u, password: "Admin1234!" });
    assert.equal(r.status, 200, `login ${u}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.headers["set-cookie"];
  };
  director = await login("ct_dir");
  agente   = await login("ct_ag");
});

// ─── Los valores que el dueño dio quedaron sembrados ────────────────────────

test("los cuatro tipos que el dueño nombró están sembrados con sus porcentajes", () => {
  const esperado = {
    VENTA_PRODUCTO:    { margin_min_pct: 12, margin_target_min_pct: 12, margin_target_max_pct: 15 },
    ARMADO_TRANSPORTE: { margin_min_pct: 8 },
    ARMADO_DESCARGUE:  { margin_min_pct: 12, advance_pct: 10 },
    COMPRA:            { advance_pct: 40, advance_pct_with_bl: 40, reserve_pct_with_bl: 10 },
  };
  for (const [code, campos] of Object.entries(esperado)) {
    const t = OT.porCodigo(code);
    assert.ok(t, `falta el tipo ${code}`);
    for (const [campo, valor] of Object.entries(campos)) {
      assert.equal(t[campo], valor, `${code}.${campo} debería ser ${valor} y es ${t[campo]}`);
    }
  }
});

test("la reserva del 3 al 5 % está en todos los tipos", () => {
  // "para protección o reserva mínimo del 3 al 5 %" — no es de un tipo, es de
  // la operación en general.
  for (const t of OT.listar()) {
    assert.equal(t.reserve_min_pct, 3, `${t.code} sin reserva mínima`);
    assert.equal(t.reserve_max_pct, 5, `${t.code} sin reserva máxima`);
  }
});

test("todo se liquida en dólares, como dijo el dueño", () => {
  // "al final se fija en dólares". Se guarda por tipo igual, para el día que
  // uno se liquide en reales: exportan la mayor parte desde Brasil.
  for (const t of OT.listar()) assert.equal(t.settlement_currency, "USD");
});

test("la compra no tiene margen propio, y eso es a propósito", () => {
  // El margen se gana en la VENTA. Si la compra exigiera margen, bloquearía
  // toda compra, porque una compra no tiene precio de venta que lo contenga.
  assert.equal(OT.porCodigo("COMPRA").margin_min_pct, 0);
});

// ─── El mínimo que bloquea ──────────────────────────────────────────────────

test("el margen mínimo de la matriz de precios sale del tipo, no de un 1 % fijo", async () => {
  // Es el cambio concreto: con un costo de 10 y venta de producto al 12 %
  // mínimo, el precio mínimo autorizado es 10 / 0,88 = 11,363636. Antes era
  // 10,10, y entre esos dos números hay doce puntos de margen que la empresa
  // necesita para operar.
  const r = await request(app).post("/commercial/price-matrix").set("Cookie", director)
    .send({ origin_country: "CO", destination_country: `T${++seq}`, incoterm: "CIF",
            currency: "USD", unit: "kg", base_cost: 10, target_margin: 0.15,
            valid_from: "2020-01-01" });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(r.body.min_authorized_price, 11.363636);
  assert.equal(r.body.operation_terms_code, "VENTA_PRODUCTO",
    "por omisión, una entrada de matriz de precios es una venta de producto");
});

test("una entrada de armado de transporte usa el 8 %, no el 12 %", async () => {
  // La prueba de que el mínimo es POR TIPO y no uno solo: 10 / 0,92 =
  // 10,869565. Si saliera 11,363636 estaría usando el de venta para todo.
  const r = await request(app).post("/commercial/price-matrix").set("Cookie", director)
    .send({ origin_country: "CO", destination_country: `T${++seq}`, incoterm: "CIF",
            currency: "USD", unit: "kg", base_cost: 10, target_margin: 0.15,
            operation_terms_code: "ARMADO_TRANSPORTE", valid_from: "2020-01-01" });
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  assert.equal(r.body.min_authorized_price, 10.869565);
});

test("un tipo de operación que no existe no deja crear precios", async () => {
  // No se inventa un mínimo. Dejarla pasar con un mínimo supuesto sería volver
  // al 1 % con otro nombre, y además el error saldría después, desde la
  // pantalla de cotizar, donde nadie podría relacionarlo con esto.
  const r = await request(app).post("/commercial/price-matrix").set("Cookie", director)
    .send({ origin_country: "CO", destination_country: `T${++seq}`, incoterm: "CIF",
            currency: "USD", unit: "kg", base_cost: 10, target_margin: 0.15,
            operation_terms_code: "NO_EXISTE", valid_from: "2020-01-01" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, "TIPO_OPERACION_DESCONOCIDO");
  assert.ok(Array.isArray(r.body.disponibles) && r.body.disponibles.length,
    "el error debe decir cuáles hay, o toca adivinar");
});

// ─── Lo que el agente necesita antes de cotizar ─────────────────────────────

test("el agente puede consultar si su margen alcanza, antes de cotizar", async () => {
  // Existe para que la pantalla avise mientras se escribe el precio, en lugar
  // de dejar que la persona termine la cotización, se la mande al cliente y se
  // entere del bloqueo al guardar.
  const bajo = await request(app)
    .get("/operation-terms/VENTA_PRODUCTO/evaluar-margen?margen=10").set("Cookie", agente);
  assert.equal(bajo.status, 200, JSON.stringify(bajo.body));
  assert.equal(bajo.body.alcanza, false);
  assert.equal(bajo.body.faltante, 2, "faltan dos puntos para el 12 %");

  const bueno = await request(app)
    .get("/operation-terms/VENTA_PRODUCTO/evaluar-margen?margen=14").set("Cookie", agente);
  assert.equal(bueno.body.alcanza, true);
  assert.equal(bueno.body.en_objetivo, true, "14 % está dentro del 12 al 15 %");
});

test("alcanzar el mínimo y estar en el objetivo son cosas distintas", async () => {
  // Alcanzar es no perder. Estar en el objetivo es el negocio que se quería.
  // Confundirlas haría que un margen apenas suficiente se viera como bueno.
  const r = await request(app)
    .get("/operation-terms/VENTA_PRODUCTO/evaluar-margen?margen=16").set("Cookie", agente);
  assert.equal(r.body.alcanza, true);
  assert.equal(r.body.en_objetivo, false, "16 % pasa el techo del objetivo de 15 %");
});

test("el anticipo cambia cuando hay documento de embarque", async () => {
  // "el 40 % aplicando el 10 % de reserva cuando hay BL", dicho por el dueño.
  const sinBl = await request(app)
    .get("/operation-terms/ARMADO_DESCARGUE/condiciones-de-anticipo").set("Cookie", agente);
  assert.equal(sinBl.body.anticipo_pct, 10);
  assert.equal(sinBl.body.reserva_retenida_pct, null);

  const conBl = await request(app)
    .get("/operation-terms/ARMADO_DESCARGUE/condiciones-de-anticipo?bl=1").set("Cookie", agente);
  assert.equal(conBl.body.anticipo_pct, 40);
  assert.equal(conBl.body.reserva_retenida_pct, 10);
});

// ─── Agregar y configurar, que es lo que el dueño pidió ─────────────────────

test("un usuario autorizado agrega un tipo de operación nuevo", async () => {
  // Es la capacidad que pidió: "cada operación es única, por lo que debemos
  // agregarla al sistema desde un usuario autorizado".
  const r = await request(app).post("/operation-terms").set("Cookie", director)
    .send({ code: "ENSACADO_ESPECIAL", name: "Ensacado especial en destino",
            margin_min_pct: 14, margin_target_min_pct: 14, margin_target_max_pct: 18,
            reserve_min_pct: 3, reserve_max_pct: 5, advance_pct: 20,
            payment_method: "Transferencia", payment_term_days: 30,
            payment_trigger: "contra documentos de embarque" });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const t = OT.porCodigo("ENSACADO_ESPECIAL");
  assert.equal(t.margin_min_pct, 14);
  assert.equal(t.seeded, 0, "lo que configura el dueño se distingue de lo sembrado");
});

test("un agente NO puede cambiar el margen mínimo", async () => {
  // Bajar un margen mínimo cambia qué cotizaciones se autorizan solas en toda
  // la empresa. Es decisión de dirección, no de operación.
  const r = await request(app).post("/operation-terms").set("Cookie", agente)
    .send({ code: "NO_DEBERIA", name: "No debería", margin_min_pct: 1 });
  assert.equal(r.status, 403, JSON.stringify(r.body));
});

test("pero el agente SÍ puede leerlas", async () => {
  // Si no pudiera, cotizaría a ciegas y se enteraría del bloqueo después de
  // mandarle el precio al cliente.
  const r = await request(app).get("/operation-terms").set("Cookie", agente);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.terms.length >= 4);
});

test("un plazo de pago sin el momento que lo dispara se rechaza", async () => {
  // Treinta días desde cuándo. Un plazo sin hecho que lo arranque no se puede
  // liquidar, y el dueño pidió expresamente "tiempos de pago, en qué momento".
  const r = await request(app).post("/operation-terms").set("Cookie", director)
    .send({ code: "SIN_MOMENTO", name: "Sin momento", margin_min_pct: 10,
            payment_term_days: 30 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.detail, /payment_trigger|momento/);
});

test("un objetivo por debajo del mínimo se rechaza", async () => {
  // Dejaría una banda que el sistema bloquea entera: se podría cotizar dentro
  // del objetivo y quedar rechazado, que es la peor clase de configuración
  // —parece correcta y no funciona.
  const r = await request(app).post("/operation-terms").set("Cookie", director)
    .send({ code: "INCOHERENTE", name: "Incoherente", margin_min_pct: 12,
            margin_target_min_pct: 8, margin_target_max_pct: 15 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test("un rango invertido se rechaza", async () => {
  const r = await request(app).post("/operation-terms").set("Cookie", director)
    .send({ code: "INVERTIDO", name: "Invertido", margin_min_pct: 10,
            margin_target_min_pct: 20, margin_target_max_pct: 15 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

// ─── El historial, porque cambiar esto cambia qué se autoriza ───────────────

test("bajar un margen mínimo queda con su valor anterior y quién lo hizo", async () => {
  // Hay que poder responder "quién lo bajó y cuándo". Sin eso, un margen que
  // amaneció más bajo no tiene explicación posible.
  const t = OT.porCodigo("ARMADO_TRANSPORTE");
  // Sube el mínimo Y el piso del objetivo. Lo primero sin lo segundo se
  // rechaza, y eso tiene su propia prueba abajo: fue el código corrigiéndome
  // la prueba, no al revés.
  const r = await request(app).patch(`/operation-terms/${t.id}`).set("Cookie", director)
    .send({ margin_min_pct: 9, margin_target_min_pct: 9,
            reason: "Ajuste por alza de fletes 2027" });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const h = OT.historial(t.id);
  const cambio = h.find(x => x.field === "margin_min_pct");
  assert.ok(cambio, "el cambio debe quedar en el historial");
  assert.equal(cambio.old_value, "8");
  assert.equal(cambio.new_value, "9");
  assert.equal(cambio.reason, "Ajuste por alza de fletes 2027");
  assert.ok(cambio.changed_by_name, "y con el nombre de quien lo cambió");
});

test("subir el mínimo sin subir el piso del objetivo se rechaza", async () => {
  // Lo encontró el código, no yo: escribí la prueba del historial subiendo
  // solo el mínimo de armado de transporte del 8 al 9 %, y la validación la
  // rechazó. Tenía razón: el objetivo seguía arrancando en 8, por debajo del
  // nuevo mínimo, así que la banda de negociación habría quedado parcialmente
  // bloqueada —se podría cotizar al 8,5 %, dentro del objetivo, y salir
  // rechazado.
  //
  // El mensaje dice exactamente eso, para que quien configure sepa que tiene
  // que mover los dos y no se quede adivinando qué le falta.
  const t = OT.porCodigo("ARMADO_DESCARGUE");
  const r = await request(app).patch(`/operation-terms/${t.id}`).set("Cookie", director)
    .send({ margin_min_pct: 15 });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.detail, /objetivo/);
  assert.match(r.body.detail, /bloqueado/);
});

test("subir los dos a la vez sí funciona", async () => {
  const t = OT.porCodigo("ARMADO_DESCARGUE");
  const r = await request(app).patch(`/operation-terms/${t.id}`).set("Cookie", director)
    .send({ margin_min_pct: 15, margin_target_min_pct: 15, margin_target_max_pct: 18,
            reason: "Alza de tarifas de puerto" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(OT.porCodigo("ARMADO_DESCARGUE").margin_min_pct, 15);
});

test("el código no se puede cambiar", async () => {
  // Las cotizaciones y el historial lo referencian por texto. Renombrarlo las
  // dejaría apuntando a nada a cambio de que la pantalla se leyera mejor, y
  // para eso está el nombre.
  const t = OT.porCodigo("VENTA_PRODUCTO");
  const r = await request(app).patch(`/operation-terms/${t.id}`).set("Cookie", director)
    .send({ code: "VENTA" });
  assert.ok(r.status >= 400, JSON.stringify(r.body));
});

test("reiniciar el sistema no pisa lo que el dueño configuró", async () => {
  // La siembra usa INSERT OR IGNORE. Si usara REPLACE, cada reinicio
  // devolvería los márgenes a los valores de fábrica y nadie entendería por
  // qué vuelven solos.
  const antes = OT.porCodigo("ARMADO_TRANSPORTE").margin_min_pct;
  require("../db/schema/operationTerms")(db, () => {});
  assert.equal(OT.porCodigo("ARMADO_TRANSPORTE").margin_min_pct, antes,
    "la siembra no puede sobrescribir lo configurado");
});

});
