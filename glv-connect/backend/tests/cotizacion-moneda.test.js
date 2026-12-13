"use strict";
// El motor de cotización: la moneda y el redondeo del total.
//
// Tres defectos encontrados leyendo `POST /commercial/quotes/:id/calculate`,
// que es donde sale el precio que se le cobra al cliente y que después se
// convierte en factura electrónica.
//
// 1. LA MONEDA NO SE COMPARABA, Y TAMPOCO SE GUARDABA
//
// Los números salen de la matriz de precios autorizada; la etiqueta de moneda
// la traía la cotización. El UPDATE nunca tocaba `currency`, así que una
// matriz en USD alimentando una cotización en COP producía precios de dólares
// ETIQUETADOS EN PESOS, sin un solo error en el camino.
//
// Un kilo a 4,50 presentado como 4,50 pesos. O 18.000 pesos presentados como
// 18.000 dólares. No es un centavo: es la cotización que se le manda al
// cliente.
//
// No se convierte automáticamente, y eso es a propósito. Convertir exige una
// TRM y una regla de cuál se usa —la del día de la cotización, la del
// embarque, la pactada en el contrato— y eso es decisión del dueño.
//
// 2. EL TOTAL SE GUARDABA CON CUATRO DECIMALES
//
// `(precio × cantidad).toFixed(4)`. Cuatro decimales no son la precisión de
// ninguna moneda que este sistema maneje para un total: el dólar tiene dos, el
// dinar kuwaití tres, el yen cero. Un total con medio centavo no se puede
// facturar.
//
// Y `toFixed` redondea sobre el texto decimal de un doble que ya es inexacto:
// 1,005 × 3 da 3.0149999999999997 en coma flotante, y toFixed(4) lo deja en
// 3,015 cuando en dólares son 3,02.
//
// 3. EL PISO DE PRECIO SE COMPARABA EN FLOTANTES
//
// Un precio exactamente igual al mínimo autorizado podía quedar por debajo
// por un error de representación y bloquear una cotización legítima.

const { test, describe, before } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

process.env.DB_PATH  = ":memory:";
process.env.NODE_ENV = "test";

const app = require("../server");
const db  = require("../db/database");
const M   = require("../services/money");

describe("Cotización — moneda y redondeo", () => {

let director, agente;

function login(username, password = "Admin1234!") {
  return request(app).post("/auth/login").send({ username, password }).then(r => {
    if (r.status !== 200) throw new Error(`Login ${username}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.headers["set-cookie"];
  });
}

before(async () => {
  const bcrypt = require("bcryptjs");
  const hash = bcrypt.hashSync("Admin1234!", 10);
  const ins = db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,first_login,profile_completed, organization_id)
    VALUES (?,?,?,?,?,1,0,1, (SELECT id FROM organizations WHERE code='GLV'))`);
  ins.run("cm_director", hash, "COMMERCIAL_DIRECTOR", "CM Director", "cmdir@test.glv");
  ins.run("cm_agente", hash, "AGENTE", "CM Agente", "cmag@test.glv");
  director = await login("cm_director");
  agente   = await login("cm_agente");
});

// Cada caso usa su propia ruta para no chocar con las matrices de otras
// pruebas: la búsqueda de matriz es por origen, destino e incoterm.
//
// GOS-355 · Los destinos pasaron de `Z1`, `Z2`… a PAÍSES REALES, y el cambio no
// afloja nada.
//
// Cotizar ahora valida que el país exista en `country_catalog`: sin esa
// validación, el bloqueo de una ruta retirada o vencida se esquivaba escribiendo
// el destino distinto —«SDN» en vez de «SD»—, porque la consulta no encontraba
// la ruta cerrada.
//
// `Z1` no es un país. Acá se usaba solo como «un destino que ninguna otra prueba
// toca», y cualquier país real sin matriz sirve igual. Lo que esta prueba deja
// de afirmar, de paso, es que se puede cotizar a un país inventado.
//
// El fondo se AGOTA con error en vez de dar la vuelta: reutilizar un destino
// haría que dos casos compartieran matriz, que es exactamente el choque que el
// comentario de arriba existe para evitar, y el síntoma sería un número
// inexplicable en otra prueba.
const DESTINOS_LIBRES = [
  "VN", "TH", "PH", "ID", "MY", "PK", "IN", "KE", "TZ", "ET",
  "GH", "CI", "SN", "ZA", "NL", "ES", "GB", "CA", "AU", "RU",
];
let rutaSeq = 0;
const nuevaRuta = () => {
  const c = DESTINOS_LIBRES[rutaSeq++];
  if (!c) {
    throw new Error(
      `Se acabaron los destinos libres (${DESTINOS_LIBRES.length}). Agregue más ` +
      `códigos REALES de country_catalog: repetir uno haría que dos casos ` +
      `compartan matriz de precios y el síntoma sería un número inexplicable.`);
  }
  return c;
};

async function sembrarMatriz({ origen, destino, moneda = "USD", base, flete = 0,
                               seguro = 0, operativo = 0, venta, minimo }) {
  const r = await request(app).post("/commercial/price-matrix")
    .set("Cookie", director)
    .send({ origin_country: origen, destination_country: destino, incoterm: "CIF",
            currency: moneda, unit: "kg", base_cost: base, freight_cost: flete,
            insurance_cost: seguro, operational_cost: operativo,
            target_margin: 0.15, valid_from: "2020-01-01" });
  assert.ok([200, 201].includes(r.status), `matriz: ${r.status} ${JSON.stringify(r.body)}`);

  // El precio de venta y el mínimo se fijan directo: la ruta los deriva del
  // margen y aquí hace falta controlarlos al centavo para medir el redondeo.
  db.prepare("UPDATE commercial_price_matrix SET sale_price = ?, min_authorized_price = ? WHERE id = ?")
    .run(venta, minimo ?? 0, r.body.id);
  return r.body.id;
}

async function sembrarRegla({ origen, destino, piso = 0 }) {
  const r = await request(app).post("/commercial/rules")
    .set("Cookie", director)
    .send({ origin_country: origen, destination_country: destino, incoterm: "CIF",
            currency: "USD", min_price_floor: piso, max_discount_pct: 0,
            valid_from: "2020-01-01" });
  assert.ok([200, 201].includes(r.status), `regla: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id;
}

async function sembrarCotizacion({ origen, destino, cantidad, moneda = "USD" }) {
  const r = await request(app).post("/commercial/quotes")
    .set("Cookie", agente)
    .send({ origin_country: origen, destination_country: destino, incoterm: "CIF",
            quantity: cantidad, unit: "kg", currency: moneda, validity_days: 15 });
  assert.ok([200, 201].includes(r.status), `cotización: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id;
}

const calcular = (id) => request(app).post(`/commercial/quotes/${id}/calculate`)
  .set("Cookie", director).send({});

// ─── 1. La moneda ───────────────────────────────────────────────────────────

test("una matriz en USD no calcula una cotización en COP", async () => {
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD", base: 4, venta: 4.5 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 1000, moneda: "COP" });

  const r = await calcular(id);
  assert.equal(r.status, 422,
    `debió rechazar la mezcla de monedas y respondió ${r.status}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.code, "CURRENCY_MISMATCH");
});

test("el rechazo nombra LAS DOS monedas", async () => {
  // Sin las dos, quien lo lea no sabe cuál arreglar: si la cotización está
  // mal creada o si la matriz de esa ruta es la equivocada.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD", base: 4, venta: 4.5 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 10, moneda: "COP" });

  const r = await calcular(id);
  assert.equal(r.body.quote_currency, "COP");
  assert.equal(r.body.matrix_currency, "USD");
  assert.match(r.body.error, /COP/);
  assert.match(r.body.error, /USD/);
});

test("no convierte por su cuenta: dice que falta decidir la tasa", async () => {
  // Convertir exige saber qué TRM y de qué fecha. Inventar una convierte un
  // error visible en una cotización con un número plausible y equivocado.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD", base: 4, venta: 4.5 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 10, moneda: "COP" });

  await calcular(id);
  const q = db.prepare("SELECT * FROM commercial_quotes WHERE id = ?").get(id);
  assert.equal(q.total_value ?? 0, 0,
    "una cotización rechazada no puede quedar con un total calculado");
});

test("al calcular, la moneda queda guardada junto con los números", async () => {
  // Antes el UPDATE no tocaba `currency`, así que la fila podía quedar con
  // cifras de una moneda y la etiqueta de otra.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD", base: 4, venta: 4.5 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 100, moneda: "USD" });

  const r = await calcular(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.currency, "USD");
});

// ─── 2. El total ────────────────────────────────────────────────────────────

test("el total no se guarda con más decimales que la moneda", async () => {
  // El caso concreto: 1,005 × 3 da 3.0149999999999997 en coma flotante.
  // toFixed(4) lo dejaba en 3,015 —medio centavo, no facturable— cuando en
  // dólares son 3,02.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD", base: 1, venta: 1.005 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 3 });

  const r = await calcular(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total_value, 3.02,
    `1,005 × 3 en dólares son 3,02 y quedó ${r.body.total_value}`);

  // Y lo que queda guardado tiene que ser representable en centavos.
  const q = db.prepare("SELECT total_value FROM commercial_quotes WHERE id = ?").get(id);
  assert.equal(Math.round(q.total_value * 100), q.total_value * 100,
    `${q.total_value} no es un número entero de centavos`);
});

test("el total de la cotización coincide con el que calcularía la factura", async () => {
  // Es la razón de usar `lineTotal` y no una multiplicación propia: si la
  // cotización y la factura redondean distinto, el cliente recibe dos
  // números para lo mismo y la diferencia aparece en la conciliación.
  const destino = nuevaRuta();
  const precio = 4.35, cantidad = 100;
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD", base: 4, venta: precio });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad });

  const r = await calcular(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const comoFactura = M.toDecimal(M.lineTotal({
    unitPrice: precio, quantity: cantidad, currency: "USD" }));
  assert.equal(r.body.total_value, comoFactura);
});

test("la suma de los cuatro costos no arrastra el error de cada uno", async () => {
  // Los cuatro son columnas REAL. 0,07 × 4 sumado con `+` da
  // 0.27999999999999997, y ese número se guardaba como el costo unitario.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD",
    base: 0.07, flete: 0.07, seguro: 0.07, operativo: 0.07, venta: 1 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 1 });

  const r = await calcular(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total_cost_per_unit, 0.28,
    `cuatro veces 0,07 son 0,28 y quedó ${r.body.total_cost_per_unit}`);
});

// ─── 3. El piso de precio ───────────────────────────────────────────────────

test("un precio exactamente igual al mínimo autorizado se acepta", async () => {
  // Con comparación en flotantes, la igualdad exacta puede leerse como
  // "menor" por un error de representación y bloquear una cotización
  // legítima. Bloquear de más también es un defecto: manda a un director a
  // autorizar algo que ya estaba autorizado.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD",
    base: 1, venta: 1.15, minimo: 1.15 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 10 });

  const r = await calcular(id);
  assert.equal(r.status, 200,
    `el precio es igual al mínimo y respondió ${r.status}: ${JSON.stringify(r.body)}`);
});

test("un precio por debajo del mínimo sigue bloqueado", async () => {
  // El arreglo anterior no puede haber abierto la puerta: un centavo por
  // debajo del mínimo tiene que seguir exigiendo autorización.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD",
    base: 1, venta: 1.14, minimo: 1.15 });
  await sembrarRegla({ origen: "CO", destino });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 10 });

  const r = await calcular(id);
  assert.equal(r.status, 422, JSON.stringify(r.body));
  assert.ok(r.body.blocked);
});

test("el piso de la regla comercial le gana al de la matriz cuando es mayor", async () => {
  // El mínimo efectivo es el más alto de los dos. Si la regla comercial pone
  // un piso por encima del de la matriz, manda la regla: para eso existe.
  const destino = nuevaRuta();
  await sembrarMatriz({ origen: "CO", destino, moneda: "USD",
    base: 1, venta: 1.20, minimo: 1.00 });
  await sembrarRegla({ origen: "CO", destino, piso: 1.50 });
  const id = await sembrarCotizacion({ origen: "CO", destino, cantidad: 10 });

  const r = await calcular(id);
  assert.equal(r.status, 422,
    `1,20 está por debajo del piso de la regla (1,50) y respondió ${r.status}`);
  assert.equal(r.body.min_authorized_price, 1.5,
    "el mínimo reportado debe ser el efectivo, no el de la matriz");
});

});
