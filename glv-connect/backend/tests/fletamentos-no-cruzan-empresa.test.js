"use strict";
// GOS-238 · El fletamento, visto desde la otra empresa.
//
// LO QUE UN FIXTURE DICE
//
// Buque, puerto de carga, ventana de laycan, **tarifa de flete**, demora y
// despacho. Es el contrato con el que se mueve un barco entero: quien conoce la
// tarifa de flete de otra empresa conoce su costo de transporte, y con eso su
// margen.
//
// `charter_fixtures` TIENE columna de empresa y **ninguna lectura la filtraba**
// —es el caso de `operations`, no el de documentos—: la columna estaba llena
// todo el tiempo y no decidía nada. Y la puerta es el nivel 40, que es casi
// cualquiera del área comercial.
//
// Esta prueba mide CONDUCTA: ejerce las rutas con el token de cada empresa.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-fletamentos";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("FLB", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("fl_de_a", "SUPER_ADMIN");
  DE_B = H.seed("fl_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'vessel-charter')")
      .run(u.id);
  }
});
after(() => server && server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// La siembra va por SQL con las columnas leídas del esquema: lo que se mide es
// el aislamiento, no el camino de alta de un fletamento.
function fixtureDe(quien, tarifa) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id)
    .organization_id;
  return db.prepare(`INSERT INTO charter_fixtures
    (fixture_number, status, loading_port, freight_rate, organization_id, created_at)
    VALUES (?,'FIXED','Cartagena',?,?,datetime('now'))`)
    .run(`FIX-${quien.username}-${Date.now()}-${Math.random()}`, tarifa, org)
    .lastInsertRowid;
}

test("el fletamento de una empresa no aparece en la lista de la otra", async () => {
  const mio = fixtureDe(DE_A, 38.5);

  const propia = await call("GET", "/vessel-charter/fixtures", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.some(f => f.id === mio),
    "la dueña lo ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/vessel-charter/fixtures", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.some(f => f.id === mio),
    "el fletamento de una empresa del grupo apareció en la lista de otra: ahí " +
    "está su TARIFA DE FLETE, y con eso se conoce su costo de transporte");
});

test("la empresa B no abre el fletamento de A por su número", async () => {
  const mio = fixtureDe(DE_A, 41.25);

  const propia = await call("GET", `/vessel-charter/fixtures/${mio}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));

  const ajena = await call("GET", `/vessel-charter/fixtures/${mio}`, DE_B);
  assert.equal(ajena.status, 404,
    "el fletamento ajeno se abrió por su número: " + JSON.stringify(ajena.body));
  assert.equal(ajena.body?.freight_rate, undefined,
    "y la tarifa no puede venir dentro de una respuesta de rechazo");
});

test("la empresa B no puede modificar el fletamento de A", async () => {
  const mio = fixtureDe(DE_A, 44);
  const antes = db.prepare("SELECT freight_rate, status FROM charter_fixtures WHERE id = ?")
    .get(mio);

  const r = await call("PATCH", `/vessel-charter/fixtures/${mio}`, DE_B,
    { freight_rate: 1, status: "CANCELLED" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare("SELECT freight_rate, status FROM charter_fixtures WHERE id = ?")
    .get(mio);
  assert.deepEqual(despues, antes,
    "el fletamento ajeno CAMBIÓ: no alcanza con responder error, la escritura " +
    "no puede haber ocurrido");
});

test("acotar no es apagar: cada empresa ve el suyo", async () => {
  const deA = fixtureDe(DE_A, 50);
  const deB = fixtureDe(DE_B, 60);

  const listaB = await call("GET", "/vessel-charter/fixtures", DE_B);
  assert.ok(listaB.body.some(f => f.id === deB),
    "la empresa B perdió sus propios fletamentos: el filtro acota, no apaga");
  assert.ok(!listaB.body.some(f => f.id === deA));

  const suyo = await call("GET", `/vessel-charter/fixtures/${deB}`, DE_B);
  assert.equal(suyo.status, 200, JSON.stringify(suyo.body));
});

test("la empresa B no puede meterle una partida de plata al fletamento de A", async () => {
  // GOS-240 · De las rutas que tomaban el número del fixture de la petición sin
  // comprobarlo, ésta era la cara: una partida de `voyage_financials` lleva
  // importe, moneda y contraparte. Meterle una al fletamento de otra empresa es
  // escribirle plata en su cuenta.
  const mio = fixtureDe(DE_A, 39);
  const antes = db.prepare(
    "SELECT COUNT(*) AS c FROM voyage_financials WHERE fixture_id = ?").get(mio).c;

  const r = await call("POST", `/vessel-charter/fixtures/${mio}/financials`, DE_B,
    { item_type: "DEMURRAGE", amount: 99999, currency: "USD", direction: "RECEIVABLE" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare(
    "SELECT COUNT(*) AS c FROM voyage_financials WHERE fixture_id = ?").get(mio).c;
  assert.equal(despues, antes,
    "se le metió una partida de plata al fletamento ajeno: no alcanza con " +
    "responder error, la escritura no puede haber ocurrido");

  // Y los financieros ajenos tampoco se leen.
  const lectura = await call("GET", `/vessel-charter/fixtures/${mio}/financials`, DE_B);
  assert.equal(lectura.status, 404, JSON.stringify(lectura.body));
});

test("la empresa B no puede APAGARLE una alerta a A", async () => {
  // Reconocer una alerta ajena no es leer de más: la marca como vista, así que
  // quien tenía que actuar DEJA DE VERLA.
  const mio = fixtureDe(DE_A, 40);
  const alerta = db.prepare(`INSERT INTO charter_alerts
    (fixture_id, alert_type, severity, message, acknowledged)
    VALUES (?,'LAYCAN_VENCE','HIGH','La ventana de laycan vence mañana',0)`)
    .run(mio).lastInsertRowid;

  const r = await call("PATCH", `/vessel-charter/alerts/${alerta}/acknowledge`, DE_B);
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const fila = db.prepare("SELECT acknowledged FROM charter_alerts WHERE id = ?").get(alerta);
  assert.equal(fila.acknowledged, 0,
    "la alerta ajena quedó marcada como vista: a su dueño le desapareció el " +
    "aviso y nadie va a actuar");

  // La lista de la otra empresa tampoco la trae.
  const lista = await call("GET", "/vessel-charter/alerts", DE_B);
  assert.equal(lista.status, 200, JSON.stringify(lista.body));
  assert.ok(!lista.body.some(a2 => a2.id === alerta),
    "la alerta del fletamento ajeno apareció en la lista de la otra empresa");
});

test("un usuario sin empresa no recibe fletamentos de nadie", async () => {
  const huerfano = H.seed("fl_sin_org", "SUPER_ADMIN");
  db.prepare("UPDATE users SET organization_id = NULL WHERE id = ?").run(huerfano.id);
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'vessel-charter')")
    .run(huerfano.id);

  const r = await call("GET", "/vessel-charter/fixtures", huerfano);
  assert.equal(r.status, 403,
    "un usuario cuya empresa no se resuelve está mal configurado: falla " +
    "cerrado, como el resto del sistema. " + JSON.stringify(r.body));
});
