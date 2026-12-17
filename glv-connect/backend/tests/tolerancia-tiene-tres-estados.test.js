"use strict";
// ─── GOS-441 · «NO SE EVALUÓ» NO ES «PASÓ» ──────────────────────────────────
//
// QUÉ ESTABA MAL, MEDIDO POR LA RUTA REAL
//
// Al cerrar un tiquete de báscula, `within_tolerance` tiene TRES estados:
//
//   1     el neto está dentro de la tolerancia pactada
//   0     está fuera
//   null  NO SE EVALUÓ — el pesaje no cuelga de una orden de cargue, o la orden
//         no tiene peso autorizado, o el tiquete no tiene tolerancia
//
// La pantalla preguntaba sólo por `=== 0`. O sea que el `null` caía en el
// `else` y salía en VERDE, con un visto bueno y sin una sola salvedad: un
// pesaje que nunca se comparó contra nada se veía igual que uno que pasó.
//
// Comprobado antes de tocar nada: se cerró un tiquete sin visita y el servidor
// devolvió `within_tolerance: null`, y la pantalla lo anunciaba como éxito.
//
// Y el primer arreglo que escribí era COSMÉTICO: mandaba el tono «warning», y
// el componente de aviso sólo distinguía «error» de todo lo demás, así que lo
// habría pintado verde igual. Por eso el arreglo tocó también ese componente.
//
// ESTA PRUEBA DEFIENDE EL CONTRATO, no la pantalla: que el servidor devuelva
// los tres estados distinguibles. Si alguna vez `null` se convirtiera en 1
// «para simplificar», un pesaje sin comparar volvería a declararse correcto.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-tolerancia";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, QUIEN, ORG, BASCULA;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  QUIEN = H.seed("tol_u", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(QUIEN.id, "port-ops");
  ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?").get(QUIEN.id).organization_id;

  // Dos cosas que dijo el ESQUEMA y no yo: la tabla es `port_scales` —escribí
  // `scales` de memoria— y NO tiene columna de empresa. Tiene sentido: una
  // báscula es un aparato físico del puerto, no un activo de una empresa del
  // grupo. Lo que sí es por empresa es la orden de cargue y la visita.
  BASCULA = db.prepare(
    "INSERT INTO port_scales (code, name, active) VALUES ('B-TOL','Báscula de prueba',1)")
    .run().lastInsertRowid;
});
after(() => server && server.close());

async function post(ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
    body: JSON.stringify(cuerpo),
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// Los tipos de pesaje válidos son TARA y BRUTO, leídos del servicio: escribí
// «ENTRADA» de memoria y respondió INVALID_WEIGH_TYPE.
async function pesar({ visitId = null, tolerancePct = null, tara, bruto }) {
  const abierto = await post("/port-ops/tickets", {
    visit_id: visitId, scale_id: BASCULA, operation_kind: "DESPACHO",
    weigh_type: "TARA", weight_kg: tara, tolerance_pct: tolerancePct,
  });
  assert.equal(abierto.status, 200,
    `no se pudo abrir el tiquete: ${JSON.stringify(abierto.body).slice(0, 200)}`);
  const cerrado = await post(`/port-ops/tickets/${abierto.body.id}/close`,
    { weight_kg: bruto, driver_signed: true });
  assert.equal(cerrado.status, 200,
    `no se pudo cerrar el tiquete: ${JSON.stringify(cerrado.body).slice(0, 200)}`);
  return cerrado.body;
}

// Una visita con su orden de cargue, que es lo único contra lo cual se puede
// comparar un peso.
function visitaCon(autorizados) {
  const orden = db.prepare(`INSERT INTO loading_orders
    (order_number, product, authorized_kg, organization_id)
    VALUES (?, 'GANADO EN PIE', ?, ?)`)
    .run(`OC-${autorizados}`, autorizados, ORG).lastInsertRowid;
  return db.prepare(`INSERT INTO truck_visits
    (visit_number, loading_order_id, organization_id) VALUES (?,?,?)`)
    .run(`VIS-${autorizados}`, orden, ORG).lastInsertRowid;
}

test("sin orden de cargue, el veredicto es NULL y no un aprobado", async () => {
  const r = await pesar({ tara: 12000, bruto: 30000 });
  assert.equal(r.net_kg, 18000, "el neto no es la diferencia de los dos pesajes");
  assert.equal(r.within_tolerance, null,
    `un pesaje sin nada contra qué comparar devolvió ${JSON.stringify(r.within_tolerance)} ` +
    "en vez de null. Si devolviera 1, la pantalla lo declararía correcto sin " +
    "que nadie lo haya comparado con nada.");
});

test("dentro de la tolerancia, el veredicto es 1", async () => {
  // 18.000 autorizados, 18.000 netos, 2 % de tolerancia: dentro con holgura.
  const r = await pesar({ visitId: visitaCon(18000), tolerancePct: 2,
                          tara: 12000, bruto: 30000 });
  assert.equal(r.within_tolerance, 1,
    `un neto igual al autorizado dio ${JSON.stringify(r.within_tolerance)}`);
});

test("fuera de la tolerancia, el veredicto es 0", async () => {
  // 18.000 autorizados contra 15.000 netos: 16,7 % de diferencia, con 2 % de
  // tolerancia. Fuera sin discusión.
  const r = await pesar({ visitId: visitaCon(18001), tolerancePct: 2,
                          tara: 12000, bruto: 27000 });
  assert.equal(r.net_kg, 15000, "el neto no es la diferencia de los dos pesajes");
  assert.equal(r.within_tolerance, 0,
    `un neto 16,7 % por debajo del autorizado dio ${JSON.stringify(r.within_tolerance)}`);
});

// EL TRINQUETE. Los tres estados tienen que ser DISTINGUIBLES entre sí. Si dos
// de ellos colapsaran en el mismo valor, la pantalla no podría separarlos por
// mucho que lo intente.
test("los tres estados son distinguibles entre sí", async () => {
  const sin = await pesar({ tara: 10000, bruto: 28000 });
  const dentro = await pesar({ visitId: visitaCon(18002), tolerancePct: 2,
                               tara: 10000, bruto: 28002 });
  const fuera = await pesar({ visitId: visitaCon(18003), tolerancePct: 2,
                              tara: 10000, bruto: 25000 });

  const vistos = [sin.within_tolerance, dentro.within_tolerance, fuera.within_tolerance];
  assert.equal(new Set(vistos.map(v => JSON.stringify(v))).size, 3,
    `los tres casos no dan tres valores distintos: ${JSON.stringify(vistos)}. ` +
    "Si «no se evaluó» y «dentro» dan lo mismo, la pantalla declara correcto un " +
    "pesaje que nadie comparó.");
});
