"use strict";
// GOS-463 · El saldo de un fondo de caja no sale derivado.
//
// `cj_funds` lleva DOS columnas del mismo saldo: `balance_minor`, que es INTEGER
// y es la verdad, y `balance`, que es REAL y se mueve en el mismo UPDATE para
// que lo que la lea no se quede atrás. Eso es deliberado y está explicado en
// `services/cashDocuments.js`.
//
// LO QUE NADIE HABÍA MEDIDO es que las dos SE SEPARAN. `balance = balance - ?`
// sobre REAL es coma flotante dentro de SQLite, así que acumula error mientras
// el entero no. El propio comentario del servicio cita el caso —300 gastos de
// 0,10 dejan 969,9999999999932 en vez de 970— y nadie lo estaba comprobando.
//
// LA CONSECUENCIA que importa, y es la que esta prueba defiende: un fondo
// VACIADO A CERO deja el entero en 0 y el REAL en 1,88e-14. La pantalla marca un
// fondo vacío con `Number(f.balance) <= 0`, y con ese residuo da FALSO. El
// formateador muestra «$0,00», así que la persona ve cero pesos y ninguna señal
// de que el fondo se acabó: pide un gasto y el servidor se lo niega.
//
// LO QUE NO PASA, dicho porque fue lo primero que sospeché y era FALSO: la
// decisión de si un gasto alcanza no se equivoca. El guardia del servidor
// convierte el REAL con el motor de dinero, y `fromDecimal(969,9999999999932)`
// da los mismos 97000 enteros. La deriva se absorbe al convertir. Acusar al
// guardia habría sido reportar un defecto que no existe.
//
// LO QUE AFIRMA:
//   1. las dos columnas SÍ se separan —si dejaran de hacerlo, esta prueba
//      sobra y hay que borrarla, no aflojarla—;
//   2. la ruta entrega el saldo RECONSTRUIDO desde el entero, sin residuo;
//   3. un fondo vaciado sale en CERO EXACTO, que es lo que la pantalla
//      necesita para marcarlo vacío;
//   4. y una fila sin el entero todavía entrega su REAL tal cual, porque
//      reemplazarlo por cero sería inventar un saldo.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-saldo-463";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;
const cj = require("../services/cashDocuments");
const M = require("../services/money");

let server, base, JEFE;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  JEFE = H.seed("caja463_jefe", "SUPER_ADMIN");
});
after(() => server && server.close());

async function get(ruta) {
  const res = await fetch(`${base}${ruta}`, {
    headers: { Cookie: `glv_token=${JEFE.token}` } });
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* no es JSON */ }
  return { status: res.status, body: json };
}

// Mueve el saldo por el MISMO camino que el módulo: las dos columnas en un solo
// UPDATE, el entero exacto y el REAL en coma flotante.
function gastar(fundId, veces, decimal, menor) {
  for (let i = 0; i < veces; i++) {
    db.prepare(`UPDATE cj_funds
                   SET balance_minor = COALESCE(balance_minor, 0) - ?,
                       balance       = balance - ?
                 WHERE id = ?`).run(menor, decimal, fundId);
  }
}

function abrir(codigo, asignado) {
  const r = cj.abrirFondo({ fundCode: codigo, name: `Fondo ${codigo}`,
    area: "OPERACIONES", holderId: JEFE.id, currency: "COP",
    assignedAmount: asignado, organizationId: H.GLV }, JEFE.id);
  assert.equal(r.ok, true, `no se pudo abrir el fondo: ${JSON.stringify(r)}`);
  return r.id;
}

test("las dos columnas del saldo SÍ se separan", () => {
  // El contrapeso de todo lo demás. Si SQLite dejara de acumular el error, el
  // resto de esta prueba estaría defendiendo contra algo que ya no pasa, y
  // entonces hay que BORRARLA —no aflojarla—, porque una prueba que protege de
  // un defecto inexistente es ruido que esconde al siguiente.
  const id = abrir("SEP-463", 1000);
  gastar(id, 300, 0.10, 10);

  const f = db.prepare("SELECT balance, balance_minor FROM cj_funds WHERE id = ?")
    .get(id);
  assert.equal(f.balance_minor, 97000,
    "el entero tiene que quedar exacto: es la verdad del saldo");
  assert.notEqual(f.balance, 970,
    `el REAL quedó exactamente en 970 (${f.balance}). Si SQLite dejó de ` +
    `acumular el error de coma flotante, esta prueba y el arreglo que defiende ` +
    `ya no hacen falta: bórrelos en vez de aflojarlos.`);
});

test("la ruta entrega el saldo reconstruido desde el entero", async () => {
  const id = abrir("REC-463", 1000);
  gastar(id, 300, 0.10, 10);

  const r = await get("/cash-documents/funds");
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const f = (r.body.funds || []).find(x => x.id === id);
  assert.ok(f, "el fondo no salió en la lista: la prueba no mide nada");
  assert.equal(f.balance, 970,
    `la ruta entregó ${f.balance}. Un saldo derivado se lo hereda cualquier ` +
    `pantalla que lo lea, y hoy son tres: el marcador de vacío, la resta de ` +
    `«cuánto quedaría» y el importe mostrado.`);
  // Y el entero sigue viajando: la pantalla lo necesita para decidir por
  // igualdad sin depender de decimales.
  assert.equal(f.balance_minor, 97000,
    "el entero dejó de viajar en la respuesta: la pantalla se queda sin la " +
    "única cifra con la que puede comparar un saldo por igualdad.");
});

test("un fondo vaciado sale en CERO EXACTO", async () => {
  // Es la consecuencia que de verdad se le ve: con el residuo, la pantalla
  // marca el fondo como NO vacío y la persona ve «$0,00» sin ninguna señal de
  // que se acabó. Pide un gasto y el servidor se lo niega.
  const id = abrir("CERO-463", 10);
  gastar(id, 100, 0.10, 10);

  const crudo = db.prepare("SELECT balance, balance_minor FROM cj_funds WHERE id = ?")
    .get(id);
  assert.equal(crudo.balance_minor, 0, "el fondo tiene que quedar vacío de verdad");
  assert.notEqual(crudo.balance, 0,
    `el REAL quedó en cero exacto (${crudo.balance}): sin residuo no hay nada ` +
    `que arreglar y esta prueba no mide nada.`);

  const r = await get("/cash-documents/funds");
  const f = (r.body.funds || []).find(x => x.id === id);
  assert.equal(f.balance, 0,
    `la ruta entregó ${f.balance} para un fondo vacío. La pantalla lo marca ` +
    `vacío con «balance <= 0», y con ese residuo da falso: un fondo sin un peso ` +
    `no se marca vacío.`);
  assert.equal(Number(f.balance) <= 0, true,
    "la comprobación que hace la pantalla, tal como está escrita, tiene que " +
    "dar verdadera sobre un fondo vacío");
});

test("una fila sin el entero todavía entrega su REAL tal cual", async () => {
  // Reemplazarlo por cero sería INVENTAR un saldo, y un saldo inventado en caja
  // menor es peor que uno con un residuo de 1e-14: el primero no se nota.
  const id = abrir("VIEJO-463", 500);
  db.prepare("UPDATE cj_funds SET balance_minor = NULL, balance = 123.45 WHERE id = ?")
    .run(id);

  const r = await get("/cash-documents/funds");
  const f = (r.body.funds || []).find(x => x.id === id);
  assert.equal(f.balance, 123.45,
    `la ruta cambió el saldo de una fila que todavía no tiene el entero ` +
    `(${f.balance}). Sin el entero, el REAL es lo único que hay.`);
});

test("y la deriva NO cambia la decisión de si un gasto alcanza", () => {
  // Lo primero que sospeché, y era falso. Queda escrito para que nadie —yo el
  // mes que viene incluido— vuelva a reportarlo como defecto: el guardia
  // convierte el REAL con el motor de dinero y la conversión absorbe el
  // residuo. Si alguna vez dejara de absorberlo, esto se pone rojo y entonces
  // sí hay un defecto de verdad en el guardia.
  const derivado = 969.9999999999932;
  assert.equal(M.toMinor(M.fromDecimal(derivado, "COP")), 97000,
    `el motor dejó de absorber la deriva al convertir: ` +
    `fromDecimal(${derivado}) ya no da 97000. Eso sí haría que el guardia de ` +
    `saldo insuficiente decidiera mal.`);
});
