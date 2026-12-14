"use strict";
// GOS-245 · El reloj del proceso en el módulo de fletamento: tres sitios.
//
// `routes/vessel-charter.js` decidía «hoy» con `new Date()` y
// `new Date().toISOString()`. El servidor corre en UTC y la operación en UTC−5,
// así que desde las 19:00 de Bogotá el proceso ya está en el día siguiente:
//
//   · la alerta de ETA vencida marcaba atrasado un barco que llega HOY, y la
//     torre de control recibía un retraso que no existe;
//   · el contador «ETA vencida» del tablero hacía lo mismo, a la vista de
//     todos, y quien lo mira aprende a no creerle; y
//   · el aviso de laycan próximo daba −1 día para un laycan que empieza hoy, y
//     entonces NO salía, justo el día en que más importa.
//
// POR QUÉ LA PRUEBA ELIGE LA ZONA EN EL MOMENTO
//
// Para distinguir «el día de la operación» de «el día del proceso» hace falta
// un instante en que los dos NO coincidan. Con una zona fija la prueba solo
// mediría durante unas horas del día y pasaría en verde el resto —que es la
// peor clase de prueba, la que se cree cubierta—.
//
// Y HACEN FALTA LAS DOS ZONAS, no una. Lo aprendí saboteando: con el reloj UTC
// devuelto, a la hora en que lo medí se puso roja la prueba de la ETA de AYER y
// NO la de HOY, porque el desfase tenía un solo signo. El signo depende de la
// hora: una zona por detrás de UTC (UTC−11) y una por delante (UTC+14) cubren
// los dos, y cada prueba recorre las dos. Donde la zona coincide con UTC la
// afirmación es trivial y no estorba; donde difiere, mide.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-reloj-fletamento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const { imoUnico } = require("./helpers/imo.js");
const db = H.db;
const fecha = require("../utils/fechaLocal");

const diaUtc = () => new Date().toISOString().slice(0, 10);

// Una por detrás de UTC y una por delante.
const ZONAS = ["Pacific/Pago_Pago", "Pacific/Kiritimati"];
const algunaDifiere = () => ZONAS.some(z => fecha.hoy(z) !== diaUtc());

let server, base, U, zonaPrevia;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("reloj_fix", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(U.id, "vessel-charter");
  zonaPrevia = process.env.GOS_TIMEZONE;
});
after(() => {
  if (zonaPrevia === undefined) delete process.env.GOS_TIMEZONE;
  else process.env.GOS_TIMEZONE = zonaPrevia;
  server && server.close();
});

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

async function viaje() {
  const fx = await call("POST", "/vessel-charter/fixtures",
    { cargo_description: "ganado en pie", loading_port: "Cartagena" });
  assert.equal(fx.status, 201, JSON.stringify(fx.body));
  const v = await call("POST", "/vessel-charter/vessels",
    { imo_number: imoUnico(),
      vessel_name: "M/V Reloj", vessel_type: "REEFER" });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  const vy = await call("POST", "/vessel-charter/voyages",
    { fixture_id: fx.body.id, vessel_id: v.body.id });
  assert.equal(vy.status, 201, JSON.stringify(vy.body));
  return { fixtureId: fx.body.id, voyageId: vy.body.id };
}

const alertasDe = (fixtureId, tipo) => db.prepare(
  "SELECT COUNT(*) AS n FROM charter_alerts WHERE fixture_id=? AND alert_type=?"
).get(fixtureId, tipo).n;

test("alguna de las dos zonas difiere del día UTC, o esta prueba no mide", () => {
  // Sin esto, las pruebas de abajo pasarían por no medir nada.
  assert.ok(algunaDifiere(),
    `ni ${ZONAS.join(" ni ")} difieren del día UTC (${diaUtc()}): ` +
    `la prueba no distinguiría los dos relojes`);
});

test("una ETA de HOY no se marca vencida por el reloj del proceso", async () => {
  for (const z of ZONAS) {
    process.env.GOS_TIMEZONE = z;
    const { fixtureId, voyageId } = await viaje();
    const hoyLocal = fecha.hoy();

    const r = await call("PATCH", `/vessel-charter/voyages/${voyageId}`,
      { pod_eta: hoyLocal, status: "LADEN" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(alertasDe(fixtureId, "ETA_DELAY"), 0,
      `en ${z} el día de la operación es ${hoyLocal} y el del proceso ${diaUtc()}: ` +
      `una ETA de hoy salió como atrasada`);
  }
  const { fixtureId, voyageId } = await viaje();
  const hoyLocal = fecha.hoy();
  await call("PATCH", `/vessel-charter/voyages/${voyageId}`,
    { pod_eta: hoyLocal, status: "LADEN" });
  assert.equal(alertasDe(fixtureId, "ETA_DELAY"), 0);

  // El tablero se comprueba en su PROPIA prueba, no acá: este recorre dos
  // zonas y deja viajes de las dos en la base, así que un contador acumulado
  // mezclaría un «hoy» con el otro. Lo descubrí porque la primera versión
  // falló con tres viajes sembrados y un atraso contado.
});

test("una ETA de AYER sí se marca vencida, o el arreglo apagó la alerta", async () => {
  // La otra mitad. Un arreglo de reloj que deja de avisar siempre «funciona»
  // para la prueba de arriba y no sirve para nada.
  for (const z of ZONAS) {
    process.env.GOS_TIMEZONE = z;
    const { fixtureId, voyageId } = await viaje();
    const ayerLocal = new Date(Date.parse(`${fecha.hoy()}T12:00:00Z`) - 86_400_000)
      .toISOString().slice(0, 10);

    const r = await call("PATCH", `/vessel-charter/voyages/${voyageId}`,
      { pod_eta: ayerLocal, status: "LADEN" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(alertasDe(fixtureId, "ETA_DELAY"), 1,
      `en ${z} una ETA de ${ayerLocal} con el día de la operación en ` +
      `${fecha.hoy()} no avisó`);
  }
});

test("el laycan que empieza HOY sí avisa", async () => {
  process.env.GOS_TIMEZONE = ZONAS.find(z => fecha.hoy(z) !== diaUtc()) || ZONAS[0];
  // Acá el defecto era al contrario: `(new Date(laycan) - new Date())` daba un
  // número negativo pequeño para un laycan de hoy —porque el instante de hoy a
  // las 00:00 ya pasó— y el aviso se perdía el día que más importa.
  const r = await call("POST", "/vessel-charter/fixtures",
    { cargo_description: "ganado en pie", laycan_start: fecha.hoy() });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(alertasDe(r.body.id, "LAYCAN_APPROACHING"), 1,
    `el laycan de hoy (${fecha.hoy()}) no avisó`);
});

test("un laycan lejano no avisa, o el aviso no distingue nada", async () => {
  const lejano = new Date(Date.parse(`${fecha.hoy()}T12:00:00Z`) + 60 * 86_400_000)
    .toISOString().slice(0, 10);
  const r = await call("POST", "/vessel-charter/fixtures",
    { cargo_description: "ganado en pie", laycan_start: lejano });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(alertasDe(r.body.id, "LAYCAN_APPROACHING"), 0,
    `un laycan a 60 días avisó: el aviso de «próximo» no distingue nada`);
});

test("el contador del tablero usa el día de la operación, no el del proceso", async () => {
  // Lo que se afirma NO es un número fijo: es que el tablero cuente lo mismo
  // que contaría usando el día de la operación. Con el reloj UTC el número sale
  // distinto en el momento en que los dos días no coinciden, que es justo
  // cuando el defecto importa.
  const z = ZONAS.find(zz => fecha.hoy(zz) !== diaUtc()) || ZONAS[0];
  process.env.GOS_TIMEZONE = z;

  const { voyageId } = await viaje();
  await call("PATCH", `/vessel-charter/voyages/${voyageId}`,
    { pod_eta: fecha.hoy(), status: "LADEN" });

  const ACTIVOS = ["PENDING","AT_LOAD_PORT","LOADING","LADEN","AT_DISCHARGE_PORT","DISCHARGING"];
  const marcadores = ACTIVOS.map(() => "?").join(",");
  const esperado = db.prepare(
    `SELECT COUNT(*) AS n FROM vessel_voyages
     WHERE pod_eta < ? AND status IN (${marcadores})`).get(fecha.hoy(), ...ACTIVOS).n;
  const conRelojUtc = db.prepare(
    `SELECT COUNT(*) AS n FROM vessel_voyages
     WHERE pod_eta < ? AND status IN (${marcadores})`).get(diaUtc(), ...ACTIVOS).n;

  const t = await call("GET", "/vessel-charter/dashboard/summary");
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.ok("eta_overdue" in t.body,
    `el tablero ya no trae eta_overdue: ${Object.keys(t.body).join(", ")}`);
  assert.equal(t.body.eta_overdue, esperado,
    `el tablero contó ${t.body.eta_overdue} con el día de la operación en ` +
    `${fecha.hoy()} (${z}); con el reloj del proceso habría contado ${conRelojUtc}`);
  // Y la prueba dice si de verdad distinguió algo. Cuando los dos días
  // coinciden no hay nada que distinguir y se deja dicho en vez de fingirlo.
  if (esperado === conRelojUtc) {
    console.error(`[reloj] los dos relojes coinciden en este instante ` +
      `(${fecha.hoy()} = ${diaUtc()}): esta afirmación no distinguió los dos.`);
  }
});
