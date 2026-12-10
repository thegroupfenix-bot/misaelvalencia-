"use strict";
// GOS-190 · GLV le cobraba a cada transportadora el anticipo completo, aunque
// el conductor ya lo hubiera legalizado.
//
// EL DEFECTO
//
// `ct_advance_settlements` se LEÍA en dos sitios y nadie la escribía nunca:
//
//   · `advanceBalance` calcula `settled_value` y `fully_settled` sumándola, así
//     que TODO anticipo de flete quedaba eternamente pendiente;
//   · `advancesByCarrier` arma el consolidado por transportadora con lo no
//     legalizado y su antigüedad, que es —lo dice el comentario de esa misma
//     función— «una cifra que alguien usa para cobrar».
//
// La plata salía al conductor para combustible y peajes, volvía en facturas, y
// no había forma de registrarlo. El sistema seguía diciendo que la
// transportadora debía todo.
//
// LO QUE ESTE ARCHIVO FIJA
//
// 1 · Legalizar baja el pendiente, y el anticipo completo deja de contar en el
//     consolidado. Las dos mitades, porque la segunda es la que se cobra.
// 2 · NO SE PUEDE LEGALIZAR MÁS DE LO ENTREGADO, y no es una regla de negocio:
//     es aritmética. Un anticipo de un millón legalizado con un millón
//     doscientos no es un anticipo legalizado, es un reembolso de doscientos
//     mil que necesita su propio documento. El rechazo lo dice así.
// 3 · El saldo lo recalcula el servicio: no viaja en el cuerpo. Mandar
//     `fully_settled: true` no legaliza nada.
// 4 · Un anticipo de OTRA empresa no se legaliza. La guarda ya existía para
//     leer el saldo —GOS-73— y la escritura entra por la misma puerta.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-anticipo-flete";
process.env.NODE_ENV = "test";

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

const H = require("./helpers/func-harness");
const db = H.db;
const ct = require("../services/controlTower");

let srv, call;
before(async () => {
  const s = await H.start(H.makeApp());
  srv = s.server; call = H.client(s.base);
});
after(() => srv?.close());

const JEFE = H.seed("ant_jefe", "SUPER_ADMIN");
const MI_ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
                 .get(JEFE.id).organization_id;

let n = 0;
// El anticipo se siembra en la tabla porque lo que se mide es la legalización,
// no el alta. La columna de empresa va puesta: `ct_advances` está acotada, y un
// anticipo sin empresa no se lee desde ninguna sesión —lo aprendí cuando 48
// sitios de prueba sembraban usuarios sin empresa—.
function anticipo({ valor = 1_000_000, moneda = "COP", org = MI_ORG,
                    transportadora = "Transportes del Norte SAS" } = {}) {
  const i = ++n;
  // `freight_value` y `settled_value` son NOT NULL: lo dijo la base al primer
  // intento. Y `settled_value` es una SEGUNDA noción del monto legalizado —la
  // real sale de sumar `ct_advance_settlements`— que NADIE lee: se deja en cero
  // y no se mantiene, porque mantenerla sería crear el segundo sitio que dice
  // lo mismo, que es justo el defecto que este ciclo cierra en la caja menor.
  // Queda anotada en la cola como candidata a borrarse.
  return db.prepare(`INSERT INTO ct_advances
      (advance_code, carrier_name, freight_value, advance_value, settled_value,
       currency, concept, status, disbursed_at, organization_id)
    VALUES (?, ?, ?, ?, 0, ?, 'Combustible y peajes', 'ENTREGADO',
            '2026-12-01', ?)`)
    .run(`ANT-2026-${String(i).padStart(5, "0")}`, transportadora,
         valor * 10, valor, moneda, org).lastInsertRowid;
}

describe("El anticipo de flete se legaliza", () => {

test("antes TODO anticipo quedaba eternamente pendiente", async () => {
  const t = { token: JEFE.token };
  const a = anticipo({ valor: 1_000_000 });

  const antes = await call("GET", `/control-tower/advances/${a}`, t);
  assert.equal(antes.status, 200, JSON.stringify(antes.body));
  assert.equal(antes.body.settled_value, 0);
  assert.equal(antes.body.pending, 1_000_000);
  assert.equal(antes.body.fully_settled, false,
    "era el estado PERMANENTE de todo anticipo: la tabla de legalizaciones se " +
    "leía y nadie la escribía");

  const r = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-ESSO-99831", evidence_type: "FACTURA",
                    value: 600_000, note: "Tanqueo en Barranquilla" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.legalizado, 600_000);
  assert.equal(r.body.pendiente, 400_000);
  assert.equal(r.body.fully_settled, false);

  const despues = await call("GET", `/control-tower/advances/${a}`, t);
  assert.equal(despues.body.settled_value, 600_000,
    "el saldo del anticipo ahora refleja lo legalizado");
  assert.equal(despues.body.pending, 400_000);
});

test("legalizar completo lo saca del consolidado de la transportadora", async () => {
  const t = { token: JEFE.token };
  const transportadora = `Fletes Únicos ${Date.now()}`;
  const a = anticipo({ valor: 500_000, transportadora });

  const antes = ct.advancesByCarrier(JEFE.id)
    .find(x => x.carrier === transportadora);
  assert.ok(antes,
    `la transportadora tiene que aparecer en el consolidado: ` +
    `${JSON.stringify(ct.advancesByCarrier(JEFE.id)).slice(0, 200)}`);

  const r = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-TOTAL-4412", value: 500_000 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.fully_settled, true);
  assert.ok(r.body.aviso,
    "y lo dice: deja de contar como pendiente en el consolidado");

  // LA MITAD QUE SE COBRA. El consolidado es la cifra con la que se le reclama
  // a la transportadora: si el saldo del anticipo bajara y el consolidado no,
  // se seguiría cobrando lo mismo.
  //
  // Se afirma el campo EXACTO —`balance` y `settled_total`— y no con
  // alternativas: mi primera versión escribía `antes.pending ?? antes.balance
  // ?? 0`, y con los dos campos inexistentes eso da 0, así que la comparación
  // «bajó o quedó en cero» se cumplía sola. Es el mismo defecto que ya cometí
  // en la prueba de la nómina: afirmar que algo es mayor que cero sin que haya
  // nada distinto de cero.
  assert.equal(antes.balance, 500_000,
    `el consolidado tiene que empezar con el anticipo completo pendiente: ` +
    `${JSON.stringify(antes)}`);
  assert.equal(antes.settled_total, 0);

  const despues = ct.advancesByCarrier(JEFE.id)
    .find(x => x.carrier === transportadora);
  assert.ok(despues, "la transportadora sigue en el consolidado");
  assert.equal(despues.settled_total, 500_000,
    "lo legalizado entra en el consolidado");
  assert.equal(despues.balance, 0,
    `y el pendiente baja a cero: antes ${antes.balance}. Con la tabla vacía, ` +
    `GLV le cobraba a esta transportadora los 500.000 completos aunque el ` +
    `conductor hubiera traído la factura`);
});

test("no se puede legalizar MÁS de lo entregado", async () => {
  const t = { token: JEFE.token };
  const a = anticipo({ valor: 1_000_000 });

  const uno = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-1", value: 900_000 } });
  assert.equal(uno.status, 200, JSON.stringify(uno.body));

  const dos = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-2", value: 300_000 } });

  assert.equal(dos.status, 400, JSON.stringify(dos.body));
  assert.equal(dos.body.error, "EXCEDE_EL_ANTICIPO");
  assert.ok(/reembolso/i.test(dos.body.detail),
    `el rechazo dice QUÉ es eso que sobra: un anticipo de un millón ` +
    `legalizado con 1.200.000 no es un anticipo legalizado, es un reembolso ` +
    `que necesita su propio documento. "${dos.body.detail}"`);

  // Y el saldo no se movió: un rechazo que deja rastro a medias es peor que el
  // rechazo.
  const saldo = await call("GET", `/control-tower/advances/${a}`, t);
  assert.equal(saldo.body.settled_value, 900_000);
});

test("legalizar exactamente el saldo SÍ se puede", async () => {
  const t = { token: JEFE.token };
  const a = anticipo({ valor: 1_000_000 });

  await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-1", value: 900_000 } });
  const dos = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-2", value: 100_000 } });

  assert.equal(dos.status, 200, JSON.stringify(dos.body));
  assert.equal(dos.body.fully_settled, true,
    "el borde exacto no se rechaza: si se rechazara, ningún anticipo podría " +
    "quedar legalizado por completo y la función no serviría para nada");
  assert.equal(dos.body.pendiente, 0);
});

test("el saldo lo recalcula el servicio, no el cuerpo", async () => {
  const t = { token: JEFE.token };
  const a = anticipo({ valor: 1_000_000 });

  const r = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-1", value: 100_000,
                    fully_settled: true, settled_value: 1_000_000,
                    pending: 0 } });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.legalizado, 100_000,
    "mandar `settled_value` en el cuerpo no legaliza nada: el saldo sale de " +
    "sumar las legalizaciones guardadas");
  assert.equal(r.body.fully_settled, false,
    "y `fully_settled: true` en el cuerpo tampoco: si se pudiera teclear, el " +
    "consolidado con el que se cobra sería una declaración");
});

test("sin soporte no se legaliza", async () => {
  const t = { token: JEFE.token };
  const a = anticipo();

  const r = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { value: 100_000 } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "SOPORTE_REQUERIDO",
    "la referencia del soporte es lo único que después se puede buscar");
});

test("un valor negativo o cero se rechaza, y el rechazo dice qué hacer", async () => {
  const t = { token: JEFE.token };
  const a = anticipo();

  for (const v of [0, -50_000, "mucho"]) {
    const r = await call("POST", `/control-tower/advances/${a}/settlements`,
      { ...t, body: { evidence_ref: "FAC-X", value: v } });
    assert.equal(r.status, 400, `valor ${v}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "VALOR_INVALIDO");
  }

  // Y el rechazo dice cómo corregir una legalización anterior, porque el
  // camino obvio —un valor negativo— es justo el que no se admite.
  const r = await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-X", value: -1 } });
  assert.ok(/anula/i.test(r.body.detail),
    `"${r.body.detail}"`);
});

test("un anticipo de OTRA empresa no se legaliza", async () => {
  const OTRA = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1")
                 .get(MI_ORG);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");

  const ajeno = anticipo({ org: OTRA.id, valor: 800_000 });

  const r = await call("POST", `/control-tower/advances/${ajeno}/settlements`,
    { token: JEFE.token, body: { evidence_ref: "FAC-AJENA", value: 100_000 } });

  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "ANTICIPO_NO_EXISTE",
    "la guarda de empresa ya existía para LEER el saldo —un anticipo ajeno " +
    "respondía «no existe»— y la escritura entra por la misma puerta: " +
    "reusarla es lo que impide que la guarda nueva y la vieja se separen");

  // Y no quedó nada escrito.
  const cuantas = db.prepare(
    "SELECT COUNT(*) c FROM ct_advance_settlements WHERE advance_id = ?")
    .get(ajeno).c;
  assert.equal(cuantas, 0);
});

test("tampoco se LEEN las legalizaciones de un anticipo ajeno", async () => {
  // La escritura ya está probada arriba. Esta es la lectura, y hace falta
  // aparte: la consulta de las legalizaciones cuelga del id del anticipo y su
  // alcance viene de que el anticipo se trajo acotado una consulta antes.
  //
  // Eso es exactamente lo que un marcador en el código promete y no verifica.
  // En GOS-181 quité una guarda para medir, el marcador que yo mismo había
  // escrito encima la excusó ante la detectora, y lo único que lo atrapó fue la
  // prueba de al lado.
  const OTRA = db.prepare("SELECT id FROM organizations WHERE id != ? LIMIT 1")
                 .get(MI_ORG);
  assert.ok(OTRA, "este caso necesita una segunda empresa del grupo");

  const ajeno = anticipo({ org: OTRA.id, valor: 400_000 });
  db.prepare(`INSERT INTO ct_advance_settlements
      (advance_id, evidence_ref, evidence_type, value)
    VALUES (?, 'FAC-DE-LA-OTRA', 'FACTURA', 400000)`).run(ajeno);

  const r = await call("GET", `/control-tower/advances/${ajeno}/settlements`,
                       { token: JEFE.token });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(r.body.error, "ANTICIPO_NO_EXISTE",
    "un anticipo ajeno responde «no existe», como el despacho ajeno: " +
    "distinguir los dos casos ya diría que existe");
  assert.equal(r.body.legalizaciones, undefined,
    "y sobre todo no se asoma la referencia del soporte de la otra empresa");
});

test("las legalizaciones se pueden consultar con su soporte", async () => {
  const t = { token: JEFE.token };
  const a = anticipo({ valor: 700_000 });

  await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "FAC-ESSO-1", value: 300_000,
                    evidence_type: "factura", note: "Tanqueo" } });
  await call("POST", `/control-tower/advances/${a}/settlements`,
    { ...t, body: { evidence_ref: "PEAJE-2211", value: 50_000,
                    evidence_type: "RECIBO" } });

  const r = await call("GET", `/control-tower/advances/${a}/settlements`, t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.legalizaciones.length, 2,
    "guardar sin poder consultar deja a quien legaliza sin poder mostrar nada");
  assert.equal(r.body.settled_value, 350_000);
  assert.equal(r.body.pending, 350_000);

  const factura = r.body.legalizaciones.find(x => x.evidence_ref === "FAC-ESSO-1");
  assert.equal(factura.evidence_type, "FACTURA",
    "el tipo de soporte se normaliza en mayúsculas: «factura» y «FACTURA» no " +
    "pueden ser dos tipos distintos en un informe");
  assert.ok(factura.approved_by_name,
    "y queda quién la aprobó, con nombre: una legalización sin autor no se " +
    "puede defender ante la transportadora");
});

});
