"use strict";
// GOS-191 · El doble clic en «Liquidar» cobraba dos veces.
//
// EL DEFECTO
//
// Liquidar una tarifa portuaria crea un cobro con su consecutivo. La ruta no
// tenía llave de idempotencia, así que dos envíos del mismo formulario —un
// doble clic, o un reintento después de una red lenta— producían DOS
// liquidaciones del mismo movimiento, con dos consecutivos, y dos cobros al
// cliente por lo mismo.
//
// Es el defecto 48-51 de la auditoría de funcionalidad, el de los duplicados
// por doble clic. El sistema ya lo había resuelto en CUATRO módulos —caja
// menor, documento soporte, facturación electrónica y anticipos— y faltaba en
// el quinto. Lo encontré comparando qué módulos de plata usan llave: cuatro de
// cinco es la forma que tiene este defecto de esconderse.
//
// POR QUÉ LA LLAVE LA PONE LA PANTALLA Y NO EL SERVIDOR
//
// La genera el formulario UNA VEZ al abrirse, no en cada clic. Es toda la
// diferencia: dos envíos del mismo formulario traen la misma llave y el
// servidor devuelve la liquidación que ya creó; dos liquidaciones distintas
// traen llaves distintas y son dos cobros. Si el servidor la generara, no
// podría distinguir el doble clic de dos liquidaciones legítimas iguales.
//
// LO QUE ESTE ARCHIVO FIJA
//
// 1 · Dos envíos con la misma llave dan UNA liquidación, y la respuesta lo dice.
// 2 · SIN llave, el comportamiento viejo sigue: dos liquidaciones. No lo
//     cambio, y queda afirmado para que se vea que es deliberado — hay caminos
//     que no son la pantalla, y romperlos para cerrar este defecto sería dañar
//     lo que funciona.
// 3 · La llave NO cruza de empresa: una llave de otra empresa del grupo no
//     devuelve su liquidación ni su total.
// 4 · El consecutivo no se gasta en el envío repetido.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-liquidacion-doble";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("liq_jefe", "SUPER_ADMIN");
const MI_ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
                 .get(JEFE.id).organization_id;

const TARIFA = db.prepare(
  "SELECT id, currency FROM tariffs WHERE status = 'VIGENTE' LIMIT 1").get();

// Una operación de verdad: con fechas, para que el almacenaje entre en el
// cálculo y el total no sea una multiplicación sola.
function operacion(over = {}) {
  return { tariff_id: TARIFA.id, quantity_t: 1250.5, cif_value: 480_000,
           entry_date: "2027-03-01", exit_date: "2027-03-28",
           client_name: "Comercializadora del Caribe SAS",
           operation_ref: "OP-LIQ-1", product: "Urea granulada",
           ...over };
}

const cuantas = () =>
  db.prepare("SELECT COUNT(*) c FROM tariff_settlements").get().c;

describe("La liquidación no cobra dos veces", () => {

test("dos envíos con la misma llave dan UNA liquidación", async () => {
  assert.ok(TARIFA, "hace falta una tarifa vigente sembrada");
  const t = { token: JEFE.token };
  const antes = cuantas();
  const llave = "liq-formulario-abierto-1";

  const uno = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: llave }) });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));
  assert.ok(uno.body.settlement_code);
  assert.ok(Number(uno.body.total) > 0,
    `el total tiene que ser algo, o la igualdad de abajo se cumpliría sola: ` +
    `${JSON.stringify(uno.body)}`);

  const dos = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: llave }) });
  assert.equal(dos.status, 200, JSON.stringify(dos.body));

  assert.equal(dos.body.deduplicado, true,
    `el segundo envío devuelve la liquidación que ya existe: ` +
    `${JSON.stringify(dos.body)}`);
  assert.equal(dos.body.settlement_code, uno.body.settlement_code,
    "y es LA MISMA, con el mismo consecutivo: antes salían dos cobros del " +
    "mismo movimiento");
  assert.equal(dos.body.id, uno.body.id);
  assert.ok(/dos veces/i.test(dos.body.detail),
    `la respuesta dice QUÉ se evitó: "${dos.body.detail}"`);

  assert.equal(cuantas(), antes + 1,
    "una sola fila en la tabla: es la afirmación que importa, porque el cobro " +
    "sale de las filas y no de la respuesta");
});

test("el consecutivo no se gasta en el envío repetido", async () => {
  const t = { token: JEFE.token };
  const llave = "liq-formulario-abierto-2";

  const uno = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: llave, operation_ref: "OP-LIQ-2" }) });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));

  await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: llave, operation_ref: "OP-LIQ-2" }) });

  // La siguiente liquidación de verdad tiene que llevar el consecutivo
  // inmediatamente siguiente. Si el envío repetido hubiera gastado uno,
  // quedaría un hueco en la serie — y un hueco en una serie de cobros es algo
  // que alguien pregunta.
  const otra = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: "liq-formulario-abierto-3",
                              operation_ref: "OP-LIQ-3" }) });
  assert.equal(otra.status, 200, JSON.stringify(otra.body));

  const nUno = Number(String(uno.body.settlement_code).split("-").pop());
  const nOtra = Number(String(otra.body.settlement_code).split("-").pop());
  assert.equal(nOtra, nUno + 1,
    `los consecutivos tienen que ser seguidos: ${uno.body.settlement_code} y ` +
    `luego ${otra.body.settlement_code}. Un hueco en una serie de cobros es ` +
    `algo que alguien pregunta`);
});

test("SIN llave el comportamiento viejo sigue, y es deliberado", async () => {
  const t = { token: JEFE.token };
  const antes = cuantas();

  await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ operation_ref: "OP-SIN-LLAVE" }) });
  await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ operation_ref: "OP-SIN-LLAVE" }) });

  assert.equal(cuantas(), antes + 2,
    "sin llave se crean dos, igual que antes. NO lo cambio: hay caminos que " +
    "no son la pantalla —una carga histórica, un script— y romperlos para " +
    "cerrar este defecto sería dañar lo que funciona. Queda afirmado para que " +
    "se vea que es deliberado y no un olvido");
});

test("la llave NO cruza de empresa", async () => {
  const OTRA = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1")
                 .get(MI_ORG);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");
  const ajeno = H.seed("liq_ajeno", "SUPER_ADMIN", { orgId: OTRA.id });

  const llave = "liq-llave-compartida";
  const mia = await call("POST", "/tariffs/settlements",
    { token: JEFE.token,
      body: operacion({ idempotency_key: llave, operation_ref: "OP-MIA" }) });
  assert.equal(mia.status, 200, JSON.stringify(mia.body));

  // La otra empresa manda la MISMA llave. No puede recibir la liquidación de
  // la primera: le diría su consecutivo, su total y de qué cliente es.
  const suya = await call("POST", "/tariffs/settlements",
    { token: ajeno.token,
      body: operacion({ idempotency_key: llave, operation_ref: "OP-SUYA" }) });

  if (suya.status === 200 && suya.body.deduplicado) {
    assert.fail(
      `la llave cruzó de empresa y devolvió la liquidación ajena: ` +
      `${JSON.stringify(suya.body)}`);
  }

  // Lo que SÍ puede pasar es que el índice único la rechace, porque la llave es
  // única en toda la tabla. Eso es aceptable —no revela nada— y es lo que
  // ocurre: lo que no puede es devolverle el cobro de la otra empresa.
  assert.ok(suya.status >= 400 || suya.body.id !== mia.body.id,
    `${suya.status} ${JSON.stringify(suya.body)}`);
});

test("el total de la liquidación duplicada es el de la original", async () => {
  // La respuesta del envío repetido trae el total guardado, no uno recalculado:
  // si recalculara y la tarifa hubiera cambiado entre los dos clics, el segundo
  // devolvería un total distinto del que quedó cobrado.
  const t = { token: JEFE.token };
  const llave = "liq-total-original";

  const uno = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: llave, operation_ref: "OP-TOT" }) });
  const dos = await call("POST", "/tariffs/settlements",
    { ...t, body: operacion({ idempotency_key: llave, operation_ref: "OP-TOT",
                              quantity_t: 9999 }) });

  assert.equal(dos.body.deduplicado, true, JSON.stringify(dos.body));
  assert.equal(Number(dos.body.total), Number(uno.body.total),
    `el segundo envío trae el total GUARDADO aunque el cuerpo venga con otra ` +
    `cantidad: lo que se cobró es lo primero, y devolver otro número haría ` +
    `creer que el cobro cambió. ${JSON.stringify(dos.body)}`);
  assert.equal(dos.body.currency, uno.body.currency);
});


test("la PANTALLA manda la llave, y la genera una vez por formulario", () => {
  // Esto se afirma por texto porque es una línea de frontend que ninguna
  // prueba de backend ejercita, y el error es silencioso: el servidor seguiría
  // aceptando sin llave y el doble clic volvería a cobrar dos veces sin que
  // nada se pusiera rojo.
  //
  // Es la misma forma que ya usé para el `Content-Type` del archivo en
  // GOS-180: cuando la mitad que importa vive en el navegador, la prueba mira
  // el código del navegador y lo dice.
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "src",
    "components", "Tarifas.jsx"), "utf8");

  assert.ok(/idempotency_key:\s*llave/.test(src),
    "la pantalla tiene que mandar la llave al liquidar");

  // Y la llave se crea en el ESTADO INICIAL —una vez por formulario— no dentro
  // del manejador del clic. Si se generara en el clic, cada clic traería una
  // llave distinta y la guarda no serviría para nada: es el error natural de
  // este cambio.
  assert.ok(/useState\(\s*\(\)\s*=>\s*`liq-/.test(src),
    "la llave va en el estado inicial del formulario, no en el clic: " +
    "generada por clic, dos clics traen dos llaves y el servidor crea dos " +
    "liquidaciones igual");
});

});
