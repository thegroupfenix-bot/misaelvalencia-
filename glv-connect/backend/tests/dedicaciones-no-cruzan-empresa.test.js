"use strict";
// ─── GOS-440 · LAS HORAS DEDICADAS A UNA OPERACIÓN NO CRUZAN EMPRESA ────────
//
// POR QUÉ ESTA TABLA, LA ÚLTIMA DEL FRENTE
//
// `pr_operation_dedications` guarda cuántas horas dedicó cada cargo a cada
// operación en un período. Es lo que convierte la nómina en COSTO POR
// OPERACIÓN: sin estas horas, el costo de personal de un embarque es cero.
//
// Si cruzara, el costo de una operación incluiría horas pagadas por otra
// empresa del grupo. No se vería ningún dato ajeno en pantalla: saldría un
// NÚMERO, y los números no dicen de dónde vienen. Un embarque parecería más
// caro o más barato de lo que costó, y con eso se cotiza.
//
// ─── LO QUE MEDÍ ANTES DE ESCRIBIR, Y CAMBIA LO QUE HAY QUE PROBAR ──────────
//
// El registro de una dedicación busca la OPERACIÓN acotada por empresa, pero
// busca el CARGO con `SELECT id FROM positions WHERE id = ?`, sin filtro. Lo
// primero que pensé es que faltaba un filtro. NO FALTA:
//
//   · `positions` NO tiene columna de empresa y no está en el registro de
//     tablas acotadas: el catálogo de cargos es COMPARTIDO por las tres, como
//     el de clientes. El mismo cargo existe en Colombia, Miami y Brasil.
//   · `pr_position_salaries` SÍ está acotada: lo que ese cargo gana en cada
//     empresa es de cada empresa.
//   · `pr_legal_rates` es global, porque la ley es la ley.
//
// O sea: el cargo compartido es seguro PORQUE la plata cuelga del salario, que
// sí está acotado. Un filtro de empresa en la consulta de cargos no habría
// arreglado nada y habría roto el catálogo compartido.
//
// Por eso esta prueba no afirma nada sobre el cargo. Afirma sobre la
// OPERACIÓN, que es la frontera real.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-dedicaciones";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("DED", "Otra del grupo");

const PERIODO = "2031-10";
const HORAS_A = 137;

let server, base, DE_A, DE_B, OP_A, CARGO;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("ded_de_a", "SUPER_ADMIN");
  DE_B = H.seed("ded_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "payroll");
  }

  // El cargo es del catálogo COMPARTIDO: uno solo, de las dos. Medido contra el
  // esquema, no supuesto.
  // `.run()` y NO `db.prepare(...).lastInsertRowid`: eso último es `undefined`
  // —`lastInsertRowid` es del RESULTADO, no de la sentencia preparada— y el
  // cargo quedaba sin id. El servicio respondió CARGO_NO_EXISTE, correctamente.
  //
  // Y de paso dejó ver una trampa: con el cargo sin id, la dedicación nunca se
  // registraba, así que la segunda prueba pasaba EN VACÍO —la empresa B no veía
  // unas horas que no existían—. La primera fue la que destapó las dos.
  CARGO = db.prepare(
    "INSERT INTO positions (code, name, active) VALUES ('OPS-DED','Coordinador de operaciones',1)")
    .run().lastInsertRowid;

  OP_A = operacionDe(DE_A, "OPE-SOLO-A");
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id).organization_id;
}

// Las columnas salen del ESQUEMA. La dedicación mira `operations_spine`, que es
// la vista de la columna vertebral de operación, no la tabla suelta.
// LA TABLA ES `operations_spine`, NO `operations`, y son dos cosas distintas:
// la primera es la columna vertebral de la operación —la que el registro de
// dedicaciones consulta— y la segunda es el expediente comercial. Sembré en la
// equivocada y el servicio respondió OPERACION_NO_EXISTE, que es exactamente lo
// que tenía que responder.
//
// (Antes de eso había escrito `operation_code` en `operations`, que tampoco
// tiene esa columna. Las dos veces lo dijo el esquema, no yo.)
function operacionDe(quien, codigo) {
  return db.prepare(`INSERT INTO operations_spine
    (operation_code, organization_id) VALUES (?,?)`)
    .run(codigo, orgDe(quien)).lastInsertRowid;
}

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

const dedicacion = (operacion, horas) => ({
  operation_id: operacion, position_id: CARGO, period: PERIODO, hours: horas,
});

test("una empresa no registra horas contra la operación de la otra", async () => {
  const propia = await call("POST", "/payroll/dedications", DE_A,
    dedicacion(OP_A, HORAS_A));
  assert.equal(propia.status, 200,
    `la empresa A no pudo registrar horas en su propia operación: ${JSON.stringify(propia.body).slice(0, 250)}`);

  const ajena = await call("POST", "/payroll/dedications", DE_B,
    dedicacion(OP_A, 999));
  assert.notEqual(ajena.status, 200,
    `la empresa B registró horas contra una operación de la A: ${JSON.stringify(ajena.body).slice(0, 250)}`);

  // Y no quedó la fila. Un rechazo que igual escribe es peor que no rechazar,
  // porque el mensaje dice una cosa y la base otra.
  const filas = db.prepare(
    `SELECT organization_id, hours FROM pr_operation_dedications
      WHERE operation_id = ? AND period = ?`).all(OP_A, PERIODO);
  assert.equal(filas.length, 1,
    `se esperaba una sola fila, la de la A; hay ${filas.length}: ${JSON.stringify(filas)}`);
  assert.equal(filas[0].organization_id, orgDe(DE_A),
    "la fila quedó a nombre de la empresa equivocada");
  assert.equal(Number(filas[0].hours), HORAS_A,
    `las horas de la A cambiaron a ${filas[0].hours}: el intento de la B las pisó`);
});

test("el costo por operación de una empresa no se consulta desde la otra", async () => {
  const propio = await call("GET",
    `/payroll/operation-cost?operation_id=${OP_A}&period=${PERIODO}`, DE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
  assert.ok(propio.body?.ok !== false,
    `la empresa A no puede consultar el costo de su propia operación: ${JSON.stringify(propio.body).slice(0, 250)}`);

  const ajeno = await call("GET",
    `/payroll/operation-cost?operation_id=${OP_A}&period=${PERIODO}`, DE_B);
  const texto = JSON.stringify(ajeno.body || {});
  assert.ok(!texto.includes(String(HORAS_A)),
    `las horas que la A dedicó a su operación llegaron a la B: ${texto.slice(0, 250)}`);
});

// Ninguna dedicación puede quedar sin empresa: la columna es NOT NULL en el
// esquema, y una fila sin dueño haría que esas horas no las cargue ninguna de
// las tres —o las cargue la que no fue—.
test("ninguna dedicación queda sin empresa", () => {
  const huerfanas = db.prepare(
    "SELECT COUNT(*) c FROM pr_operation_dedications WHERE organization_id IS NULL").get().c;
  assert.equal(huerfanas, 0,
    "hay horas dedicadas sin empresa: ese costo no lo carga nadie, o lo carga " +
    "la empresa equivocada");
});

// ── EL FILTRO QUE NINGUNA PETICIÓN NORMAL ALCANZA ──────────────────────────
//
// MEDIDO: saboteé el filtro de empresa de la consulta que suma las horas y las
// pruebas de arriba siguieron verdes. No es que sobre — es que el costo
// RECHAZA la operación ajena antes de llegar a esa consulta, así que ninguna
// petición normal la alcanza.
//
// Eso no lo deja sin probar: lo deja probándose de otra manera. La pregunta que
// le corresponde es «si existiera una fila de dedicación que cruza empresas,
// ¿la sumaría?», y esa fila sólo la crearía un camino de registro roto. Se
// siembra directo en la base, que es el único modo de preguntarlo.
//
// Sin esta prueba, alguien podría borrar ese filtro «porque la operación ya se
// valida arriba» y nada avisaría hasta el día que sí hiciera falta.
test("una dedicación cruzada no se suma al costo de una operación propia", async () => {
  const CRUZADAS = 500;
  db.prepare(`INSERT INTO pr_operation_dedications
    (organization_id, operation_id, position_id, period, hours)
    VALUES (?,?,?,?,?)`)
    .run(orgDe(DE_B), OP_A, CARGO, PERIODO, CRUZADAS);

  const r = await call("GET",
    `/payroll/operation-cost?operation_id=${OP_A}&period=${PERIODO}`, DE_A);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const texto = JSON.stringify(r.body);
  assert.ok(texto.includes(String(HORAS_A)),
    `el costo propio dejó de ver sus propias ${HORAS_A} horas: la prueba no mide lo que cree`);
  assert.ok(!texto.includes(String(CRUZADAS)),
    `las ${CRUZADAS} horas que la empresa B tiene colgadas de esta operación se ` +
    "sumaron al costo de la A. El resultado sería un NÚMERO, y los números no " +
    "dicen de dónde vienen.");
});
