"use strict";
// GOS-245 · Defecto 47 en el módulo que mueve las cifras más grandes del
// sistema: el fletamento de buques.
//
// LO MEDIDO ANTES DE TOCAR NADA, por el camino de la API:
//
//   cargo_quantity         "1.500"   se guardó como  1.5
//   demurrage_rate_usd_day "25.000"  se guardó como  25
//   lumpsum_amount         "1,500"   se guardó como el TEXTO "1,500"
//   freight_rate           "abc"     se guardó como el TEXTO "abc"
//
// Las dos primeras son el error de captura más caro del sistema: quien teclea
// en Colombia escribe «25.000» para veinticinco mil, y `Number("25.000")` es
// 25. Una demora de 25.000 dólares/día por diez días de atraso son 250.000
// dólares; el sistema habría reclamado 250.
//
// Las dos últimas son peor de otra manera: SQLite acepta texto en una columna
// REAL por afinidad de tipos, así que la fila queda con una palabra donde va
// una cifra y revienta más tarde, en otra pantalla, lejos de donde se tecleó.
//
// POR QUÉ ESTABA ABIERTO: la regla estaba escrita UNA VEZ y aplicada en UN
// SITIO. El `PATCH /fixtures/:id` validaba sus dos campos de dinero desde
// GOS-25; el alta, con doce campos numéricos, no validaba ninguno.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-cifras-fletamento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const { imoUnico } = require("./helpers/imo.js");
const db = H.db;

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("cif_fix", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(U.id, "vessel-charter");
});
after(() => server && server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const fixtureBase = { cargo_description: "ganado en pie", loading_port: "Cartagena" };

test("el separador de miles NO se lee como decimal en ningún campo del alta", async () => {
  // Doce campos numéricos, uno por uno. El barrido existe porque la forma de
  // este defecto es que se cierra un campo y quedan once.
  const CAMPOS = ["cargo_quantity", "cargo_tolerance_pct", "freight_rate",
    "lumpsum_amount", "commission_pct", "address_commission_pct",
    "loading_rate_mt_day", "discharging_rate_mt_day",
    "demurrage_rate_usd_day", "despatch_rate_usd_day",
    "voyage_cost_usd", "expected_margin_usd"];

  for (const campo of CAMPOS) {
    const r = await call("POST", "/vessel-charter/fixtures", { ...fixtureBase, [campo]: "25.000" });
    assert.equal(r.status, 400, `${campo} aceptó "25.000": ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "NUMERO_AMBIGUO", `${campo}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.field, campo, "el mensaje debe nombrar el campo, o hay que buscarlo a mano");
  }
});

test("una palabra en una columna de cifras no se guarda como palabra", async () => {
  // Esto es lo que SQLite deja pasar por afinidad de tipos, y es la mitad del
  // defecto que no se ve: la fila no se ve mal hasta que algo la suma.
  for (const valor of ["abc", "1,500", "", " "]) {
    const r = await call("POST", "/vessel-charter/fixtures",
      { ...fixtureBase, demurrage_rate_usd_day: valor });
    if (valor === "" || valor === " ") {
      // Vacío significa «no lo informo», que es legítimo: la columna lo admite.
      assert.equal(r.status, 201, `"${valor}" debería entrar como nulo: ${JSON.stringify(r.body)}`);
      const f = db.prepare("SELECT demurrage_rate_usd_day d FROM charter_fixtures WHERE id=?").get(r.body.id);
      assert.equal(f.d, null, `"${valor}" quedó guardado como ${JSON.stringify(f.d)}`);
      continue;
    }
    assert.equal(r.status, 400, `"${valor}" entró: ${JSON.stringify(r.body)}`);
    assert.ok(["NO_ES_NUMERO", "NUMERO_AMBIGUO"].includes(r.body.error), JSON.stringify(r.body));
  }
});

test("la cifra buena se guarda como NÚMERO, no como el texto que llegó", async () => {
  // La validación sola no alcanza: si se acepta la cadena "25000" y se escribe
  // tal cual, la columna REAL recibe texto y el defecto sigue vivo con otra
  // cara. Lo que se afirma acá es el TIPO de lo guardado.
  const r = await call("POST", "/vessel-charter/fixtures", {
    ...fixtureBase, cargo_quantity: "1500", demurrage_rate_usd_day: "25000.50",
    commission_pct: 0, expected_margin_usd: "-12000",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const f = db.prepare(`SELECT cargo_quantity q, demurrage_rate_usd_day d,
    commission_pct c, expected_margin_usd m FROM charter_fixtures WHERE id=?`).get(r.body.id);
  assert.equal(typeof f.q, "number", `cargo_quantity quedó como ${typeof f.q}`);
  assert.equal(f.q, 1500);
  assert.equal(typeof f.d, "number");
  assert.equal(f.d, 25000.5);
  // Un cero informado es un dato: una comisión del 0 % existe, y convertirla en
  // nulo diría «no se informó» sobre algo que sí se informó.
  assert.equal(f.c, 0, "el cero informado se perdió");
  // Y el margen SÍ puede ser negativo: hay fletamentos que se toman a pérdida
  // para no perder el barco de la temporada. Bloquearlo escondería la pérdida.
  assert.equal(f.m, -12000, "el margen negativo se rechazó: eso esconde la pérdida");
});

test("el camino en camelCase no es una puerta de atrás", async () => {
  // `middleware/cuerpoFlexible.js` acepta las dos convenciones (GOS-121). Si la
  // validación leyera solo las claves con guión, un cliente que manda camelCase
  // pasaría por el lado y el arreglo sería la mitad del arreglo.
  const r = await call("POST", "/vessel-charter/fixtures",
    { cargoDescription: "ganado", demurrageRateUsdDay: "25.000" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
});

test("la edición es la puerta de atrás del alta, y también valida", async () => {
  // Se crea bien y se edita mal: si el PATCH no valida, el defecto entra por
  // ahí con el mismo resultado.
  const ok = await call("POST", "/vessel-charter/fixtures",
    { ...fixtureBase, voyage_cost_usd: 300000 });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));

  const mal = await call("PATCH", `/vessel-charter/fixtures/${ok.body.id}`,
    { voyage_cost_usd: "25.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));

  const sigue = db.prepare("SELECT voyage_cost_usd v FROM charter_fixtures WHERE id=?").get(ok.body.id);
  assert.equal(sigue.v, 300000, "el PATCH rechazado alcanzó a escribir");

  // Y la edición buena escribe un número.
  const bien = await call("PATCH", `/vessel-charter/fixtures/${ok.body.id}`,
    { voyage_cost_usd: "250000" });
  assert.equal(bien.status, 200, JSON.stringify(bien.body));
  const v2 = db.prepare("SELECT voyage_cost_usd v FROM charter_fixtures WHERE id=?").get(ok.body.id);
  assert.equal(typeof v2.v, "number");
  assert.equal(v2.v, 250000);
});

test("las horas de laytime, que alimentan la demora, no entran ambiguas", async () => {
  // Es la cadena más cara del módulo: horas usadas menos concedidas, por la
  // tarifa diaria. Entraba cruda por los DOS extremos.
  const fx = await call("POST", "/vessel-charter/fixtures",
    { ...fixtureBase, demurrage_rate_usd_day: 25000 });
  const vessel = await call("POST", "/vessel-charter/vessels",
    { imo_number: imoUnico(), vessel_name: "M/V Prueba",
      vessel_type: "REEFER", dwt: 35000 });
  assert.equal(vessel.status, 201, JSON.stringify(vessel.body));
  const voy = await call("POST", "/vessel-charter/voyages",
    { fixture_id: fx.body.id, vessel_id: vessel.body.id });
  assert.equal(voy.status, 201, JSON.stringify(voy.body));

  const mal = await call("POST", `/vessel-charter/voyages/${voy.body.id}/laytime-events`,
    { port_type: "LOADING", event_type: "NOR_TENDERED", event_time: "2026-03-01T08:00:00Z",
      duration_hours: "1.500" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.field, "duration_hours");

  // Y de paso lo que encontró esta misma prueba al escribirla: un `port_type`
  // fuera del CHECK respondía 500 con el mensaje de la base asomando. Ahora
  // responde 400 con la lista, derivada del propio CHECK.
  const malPuerto = await call("POST", `/vessel-charter/voyages/${voy.body.id}/laytime-events`,
    { port_type: "LOAD", event_type: "NOR_TENDERED", event_time: "2026-03-01T08:00:00Z" });
  assert.equal(malPuerto.status, 400, JSON.stringify(malPuerto.body));
  assert.equal(malPuerto.body.error, "VALOR_FUERA_DE_LISTA");
  assert.deepEqual(malPuerto.body.valid, ["LOADING", "DISCHARGE"],
    "la lista debe venir del esquema, no de una copia a mano del enrutador");

  const bien = await call("POST", `/vessel-charter/voyages/${voy.body.id}/laytime-events`,
    { port_type: "LOADING", event_type: "NOR_TENDERED", event_time: "2026-03-01T08:00:00Z",
      duration_hours: "36.5" });
  assert.equal(bien.status, 201, JSON.stringify(bien.body));
  const ev = db.prepare("SELECT duration_hours h FROM laytime_events WHERE id=?").get(bien.body.id);
  assert.equal(typeof ev.h, "number");
  assert.equal(ev.h, 36.5);
});

test("el porte del buque tampoco, y la edición del buque tampoco", async () => {
  // `dwt` decide cuánta carga cabe y se cotiza contra él: un "35.000" leído
  // como 35 toneladas convierte un granelero en una lancha.
  const mal = await call("POST", "/vessel-charter/vessels",
    { imo_number: "IMO9999991", vessel_name: "M/V Mal", vessel_type: "BULK_CARRIER",
      dwt: "35.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.field, "dwt");

  const ok = await call("POST", "/vessel-charter/vessels",
    { imo_number: "IMO9999992", vessel_name: "M/V Bien", vessel_type: "BULK_CARRIER",
      dwt: "35000" });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const v = db.prepare("SELECT dwt FROM vessels WHERE id=?").get(ok.body.id);
  assert.equal(typeof v.dwt, "number");
  assert.equal(v.dwt, 35000);

  const edit = await call("PATCH", `/vessel-charter/vessels/${ok.body.id}`, { dwt: "35.000" });
  assert.equal(edit.status, 400, JSON.stringify(edit.body));
  assert.equal(db.prepare("SELECT dwt FROM vessels WHERE id=?").get(ok.body.id).dwt, 35000,
    "el PATCH rechazado alcanzó a escribir");
});

test("la partida de plata del fletamento no entra ambigua", async () => {
  const fx = await call("POST", "/vessel-charter/fixtures", fixtureBase);
  const mal = await call("POST", `/vessel-charter/fixtures/${fx.body.id}/financials`,
    { item_type: "FREIGHT", amount: "1.500" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.field, "amount");

  const bien = await call("POST", `/vessel-charter/fixtures/${fx.body.id}/financials`,
    { item_type: "FREIGHT", amount: "1500000" });
  assert.equal(bien.status, 201, JSON.stringify(bien.body));
  const l = db.prepare("SELECT amount FROM voyage_financials WHERE id=?").get(bien.body.id);
  assert.equal(typeof l.amount, "number");
  assert.equal(l.amount, 1500000);
});
