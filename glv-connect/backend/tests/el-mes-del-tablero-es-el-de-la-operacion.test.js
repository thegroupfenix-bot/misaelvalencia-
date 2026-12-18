"use strict";
// GOS-474 · El mes por omisión del tablero de SST es el de la OPERACIÓN.
//
// EL DEFECTO: `routes/sst.js` resolvía el período así, en dos sitios —el
// tablero y los indicadores—:
//
//     req.query.period || new Date().toISOString().slice(0, 7)
//
// Eso es el mes en UTC. El último día de cada mes, entre las 19:00 y la
// medianoche de Bogotá, UTC ya es el mes siguiente.
//
// Y NO SALÍA UN NÚMERO RARO, que es lo que lo vuelve grave: `computeIndicators`
// acota la consulta al rango de ese mes, así que salía CERO accidentes, cero
// días perdidos, cero todo. Se leía como un mes perfecto, justo el día del
// cierre mensual, que es el día en que alguien mira el tablero para cerrarlo.
//
// POR QUÉ EL BARRIDO QUE YA EXISTÍA NO LO VIO: `fechas-del-negocio` buscaba
// `slice(0, 10)` —el DÍA— y acá la falta estaba en `slice(0, 7)` —el MES—. Es
// la segunda vez que ese barrido se amplía por lo mismo: su expresión describía
// una escritura del defecto y el defecto tenía otra.
//
// ESTA PRUEBA MIDE LA CONDUCTA, no el texto. El barrido estático dice que
// nadie escriba la forma mala; esta dice que la respuesta traiga el mes
// correcto.
//
// ─── SU LÍMITE, MEDIDO Y DICHO ─────────────────────────────────────────────
//
// NO DISCRIMINA TODOS LOS DÍAS, y lo comprobé: devolví el defecto al código y
// esta prueba siguió VERDE. Hoy el mes local y el de UTC son los dos «2026-12»,
// así que las dos formas dan lo mismo.
//
// Solo se pone roja el último día de cada mes, entre las 19:00 y la medianoche
// de Bogotá. Un día de treinta, cinco horas.
//
// Y no hay forma de forzarlo: la diferencia entre el mes local y el de UTC solo
// existe en el borde del mes, en cualquier zona. Inyectar un reloj falso sería
// probar el reloj falso.
//
// POR ESO LA GUARDA DE VERDAD ES EL BARRIDO ESTÁTICO de
// `fechas-del-negocio`, que sí atrapa la forma el día que alguien la escriba
// —comprobado devolviéndole el defecto al código: lo marca—. Esta prueba es el
// contrapeso: atrapa un arreglo que compile y no funcione, y atrapará una
// regresión el día del cierre mensual, que es justo cuando alguien mira el
// tablero.
//
// Decirlo así, y no presentarla como una guarda diaria, es la diferencia entre
// una prueba que se entiende y una que da falsa tranquilidad.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-mes-474";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const fecha = require("../utils/fechaLocal");
const db = H.db;

let server, base, JEFE;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  JEFE = H.seed("mes474_jefe", "SUPER_ADMIN");
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(JEFE.id, "sst");
});
after(() => server && server.close());

async function get(ruta) {
  const res = await fetch(`${base}${ruta}`, {
    headers: { Cookie: `glv_token=${JEFE.token}` } });
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* no es JSON */ }
  return { status: res.status, body: json };
}

test("el tablero sin período usa el mes de la operación", async () => {
  const r = await get("/sst/dashboard");
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const esperado = fecha.hoy().slice(0, 7);
  assert.equal(r.body.period, esperado,
    `el tablero devolvió el período «${r.body.period}» y el mes de la operación ` +
    `es «${esperado}». Si difieren en uno, está usando el reloj de UTC: el ` +
    `último día del mes eso muestra el mes SIGUIENTE, y como el período acota ` +
    `la consulta, sale cero accidentes y cero días perdidos. Se lee como un mes ` +
    `perfecto el día del cierre.`);
});

test("y los indicadores tampoco salen del mes de UTC", async () => {
  // La misma falta estaba escrita dos veces en el mismo archivo. Arreglar una y
  // dejar la otra es el defecto que este repositorio ya pagó varias veces, así
  // que se comprueban las dos.
  const r = await get("/sst/indicators?workers=10");
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const esperado = fecha.hoy().slice(0, 7);
  // La respuesta de indicadores trae el período adentro; si cambiara de forma,
  // esto falla y hay que mirar, que es lo correcto.
  const periodo = r.body.period ?? r.body.periodo ?? r.body.indicadores?.period;
  assert.ok(periodo,
    `la respuesta de indicadores no trae el período: ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.equal(periodo, esperado,
    `los indicadores devolvieron «${periodo}» y el mes de la operación es ` +
    `«${esperado}».`);
});

test("un período explícito manda sobre el de por omisión", async () => {
  // El contrapeso. Si el arreglo hubiera quedado forzando siempre el mes local,
  // nadie podría consultar un mes cerrado —que es para lo que existe el
  // parámetro— y eso sería peor que el defecto.
  const r = await get("/sst/dashboard?period=2026-03");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.period, "2026-03",
    `pedí marzo y devolvió «${r.body.period}»: el parámetro dejó de mandar, así ` +
    `que no se puede consultar un mes cerrado.`);
});

test("el mes de la operación y el de UTC pueden diferir, y por eso esto importa", () => {
  // Deja medido POR QUÉ existe esta prueba, en vez de afirmarlo en un
  // comentario. Si las dos fechas no pudieran diferir nunca, esta prueba y el
  // arreglo sobrarían y habría que borrarlos.
  //
  // No se afirma que HOY difieran —depende de la hora a la que corra— sino que
  // el mecanismo existe: la zona de la operación no es UTC.
  const zona = fecha.zonaDeOperacion();
  assert.notEqual(zona, "UTC",
    `la zona de la operación es «${zona}». Si de verdad fuera UTC, este arreglo ` +
    `no haría falta: bórrelo en vez de dejarlo.`);

  const diaLocal = fecha.hoy();
  const diaUtc = new Date().toISOString().slice(0, 10);
  // Los dos tienen que ser días válidos; que coincidan o no depende de la hora.
  for (const d of [diaLocal, diaUtc]) {
    assert.match(d, /^\d{4}-\d{2}-\d{2}$/, `«${d}» no es un día`);
  }
});
