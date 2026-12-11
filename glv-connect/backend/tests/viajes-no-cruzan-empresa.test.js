"use strict";
// GOS-239 · El viaje del buque y su plata, vistos desde la otra empresa.
//
// SIGUE A GOS-238 POR EL CAMINO QUE ESA MEDICIÓN ABRIÓ: `charter_fixtures`
// quedó cerrada, y registrarla marcó 25 consultas de sus satélites, 43 de ellas
// del viaje.
//
// LO QUE UN VIAJE Y SUS FINANCIEROS DICEN
//
// Puertos, fechas, estado del buque, el acta de hechos, los eventos de laytime
// y el **cálculo de demora** — que es plata que se cobra o se paga— más los
// financieros del viaje: cada partida con su importe, su moneda y su
// contraparte.
//
// Ninguna de esas tablas tiene columna de empresa: **cuelgan del fixture**, que
// sí la tiene. Así que el alcance se deriva por el padre, y acotar la LECTURA
// DEL VIAJE cierra la cadena entera, porque el acta, los eventos y los cálculos
// se piden por el número del viaje ya leído.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-viajes";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("VYB", "Otra del grupo");

let server, base, DE_A, DE_B, BUQUE;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("vy_de_a", "SUPER_ADMIN");
  DE_B = H.seed("vy_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'vessel-charter')")
      .run(u.id);
  }
  // `vessel_type` también es NOT NULL: leído del esquema en vez de a tientas.
  BUQUE = db.prepare(`INSERT INTO vessels (vessel_name, imo_number, vessel_type)
    VALUES (?,?,'BULK_CARRIER')`)
    .run("MV Prueba", `IMO${Date.now() % 1e7}`).lastInsertRowid;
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

function viajeDe(quien) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id)
    .organization_id;
  const fix = db.prepare(`INSERT INTO charter_fixtures
    (fixture_number, status, loading_port, freight_rate, demurrage_rate_usd_day,
     organization_id, created_at)
    VALUES (?,'FIXED','Cartagena',38.5,12000,?,datetime('now'))`)
    .run(`FIXV-${quien.username}-${Date.now()}-${Math.random()}`, org).lastInsertRowid;
  // `vessel_voyages` no tiene `voyage_number`: lo identifica su fixture y su
  // buque. Y el estado va de una lista cerrada por CHECK —`LADEN`, no
  // «EN_RUTA»—. Las dos cosas las leí del esquema DESPUÉS de inventarlas, que
  // es el orden equivocado y la octava vez en la sesión.
  const vv = db.prepare(`INSERT INTO vessel_voyages
    (fixture_id, vessel_id, pol_port, status)
    VALUES (?,?,'Cartagena','LADEN')`)
    .run(fix, BUQUE).lastInsertRowid;
  return { fixture: fix, viaje: vv };
}

test("el viaje de una empresa no aparece en la lista de la otra", async () => {
  const { viaje } = viajeDe(DE_A);

  const propia = await call("GET", "/vessel-charter/voyages", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(propia.body.some(v => v.id === viaje),
    "la dueña lo ve, o esta prueba no estaría midiendo el cruce");

  const ajena = await call("GET", "/vessel-charter/voyages", DE_B);
  assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
  assert.ok(!ajena.body.some(v => v.id === viaje),
    "el viaje de una empresa del grupo apareció en la lista de otra");
});

test("la empresa B no abre el viaje de A, ni su cálculo de demora", async () => {
  const { viaje } = viajeDe(DE_A);

  const propia = await call("GET", `/vessel-charter/voyages/${viaje}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));

  const ajena = await call("GET", `/vessel-charter/voyages/${viaje}`, DE_B);
  assert.equal(ajena.status, 404,
    "el viaje ajeno se abrió por su número, y con él la tarifa de demora de " +
    "su fixture: " + JSON.stringify(ajena.body));
  assert.equal(ajena.body?.demurrage_rate_usd_day, undefined,
    "la tarifa de demora no puede venir dentro de una respuesta de rechazo");
});

test("la empresa B no puede modificar el viaje de A", async () => {
  const { viaje } = viajeDe(DE_A);
  const antes = db.prepare("SELECT status FROM vessel_voyages WHERE id = ?").get(viaje);

  const r = await call("PATCH", `/vessel-charter/voyages/${viaje}`, DE_B,
    { status: "CANCELLED" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare("SELECT status FROM vessel_voyages WHERE id = ?").get(viaje);
  assert.deepEqual(despues, antes,
    "el viaje ajeno CAMBIÓ: no alcanza con responder error, la escritura no " +
    "puede haber ocurrido");
});

test("la empresa B no puede cargarle eventos de laytime al viaje de A", async () => {
  // Los eventos de laytime son lo que alimenta el cálculo de demora, o sea
  // plata que se cobra o se paga. Cargarle un evento al viaje de otra empresa
  // le cambia la cuenta.
  const { viaje } = viajeDe(DE_A);
  const antes = db.prepare("SELECT COUNT(*) AS c FROM laytime_events WHERE voyage_id = ?")
    .get(viaje).c;

  const r = await call("POST", `/vessel-charter/voyages/${viaje}/laytime-events`, DE_B,
    { port_type: "LOADING", event_type: "NOR_TENDERED", event_time: "2027-01-05 08:00:00" });
  assert.equal(r.status, 404, JSON.stringify(r.body));

  const despues = db.prepare("SELECT COUNT(*) AS c FROM laytime_events WHERE voyage_id = ?")
    .get(viaje).c;
  assert.equal(despues, antes,
    "se le cargó un evento de laytime al viaje ajeno: eso cambia su cálculo " +
    "de demora, que es plata");
});

test("acotar no es apagar: cada empresa ve y toca el suyo", async () => {
  const deA = viajeDe(DE_A);
  const deB = viajeDe(DE_B);

  const listaB = await call("GET", "/vessel-charter/voyages", DE_B);
  assert.ok(listaB.body.some(v => v.id === deB.viaje),
    "la empresa B perdió sus propios viajes: el filtro acota, no apaga");
  assert.ok(!listaB.body.some(v => v.id === deA.viaje));

  const suyo = await call("GET", `/vessel-charter/voyages/${deB.viaje}`, DE_B);
  assert.equal(suyo.status, 200, JSON.stringify(suyo.body));
});
