"use strict";
// GOS-252 · Las dos fugas que encontró el registro de `logistics_ops`.
//
// 1 · EL PLAN DE ESTIBA, Y «EL RANGO NO ES LA FRONTERA» POR QUINTA VEZ
//
// `cargo_calculations` no tenía columna de empresa, y su guarda abría con
// `if (roleLevel(user.role) >= 65) return true`. Así que un director comercial
// de CUALQUIERA de las tres empresas entraba a cualquier cálculo, y la lista
// hacía lo mismo: con nivel 65 devolvía todos los cálculos de todas.
//
// Lo que se veía con eso: las piezas de la carga con sus dimensiones y pesos, y
// el plan de estiba que sale de ellas. O sea qué está embarcando la otra
// empresa, cuánto, en qué equipo y cómo lo acomoda.
//
// Es la misma forma que ya apareció en operaciones (nivel 70), documentos (70),
// tareas (65) y logística (40/65). El nivel dice hasta dónde llega alguien
// DENTRO de su empresa; la empresa dice hasta dónde llega.
//
// 2 · EL TABLERO DEL MÓDULO LOGÍSTICO, TERCER TABLERO CON LA MISMA FORMA
//
// Seis contadores y dos listas sin filtro: cuántas operaciones tiene la otra
// empresa en el agua, cuántas atrasadas, cuántos contenedores mueve, y el
// NÚMERO de su operación con el buque y la fecha en que zarpa o llega. El de
// fletamento se cerró en GOS-240 y el de evidencia visual en GOS-244.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-carga-logistica";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("CLB", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  // Nivel 65 a propósito: es el que cruzaba. Con un nivel bajo la prueba
  // pasaría por la rama de abajo y no mediría la fuga.
  DE_A = H.seed("cl_de_a", "COMMERCIAL_DIRECTOR");
  DE_B = H.seed("cl_de_b", "COMMERCIAL_DIRECTOR", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    for (const m of ["cargo-intelligence", "operations-logistics"]) {
      db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
        .run(u.id, m);
    }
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

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

const tipoDeCarga = () => db.prepare("SELECT id FROM cargo_types LIMIT 1").get()?.id ?? null;

// La siembra va por la API, porque lo que se mide es que el alta estampe la
// empresa: sembrar por SQL la pondría a mano y el defecto quedaría tapado.
async function calculoDe(quien, ref) {
  const r = await call("POST", "/cargo-intelligence/calculations", quien, {
    reference: ref, mode: "container",
    lines: [{ cargo_type_id: tipoDeCarga(), description: "Caja", quantity: 10,
              length_m: 1.2, width_m: 0.8, height_m: 1, weight_kg: 500 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
}

function operacionDe(quien, numero) {
  return db.prepare(`INSERT INTO logistics_ops
    (operation_number, status, source_type, origin_country, destination_country,
     product_name, created_by, organization_id)
    VALUES (?,'EN_TRANSITO','MANUAL','CO','IQ','Bovinos en pie',?,?)`)
    .run(numero, quien.username, orgDe(quien)).lastInsertRowid;
}

// ─── El cálculo de carga ────────────────────────────────────────────────────

test("el alta del cálculo estampa la empresa de quien lo crea", async () => {
  const id = await calculoDe(DE_A, `CI-A-${Date.now()}`);
  const c = db.prepare("SELECT organization_id o FROM cargo_calculations WHERE id=?").get(id);
  assert.equal(c.o, orgDe(DE_A), "el cálculo nació sin empresa o con la equivocada");
});

test("un director de nivel 65 NO ve el plan de estiba de la otra empresa", async () => {
  const mio  = await calculoDe(DE_A, `CI-A2-${Date.now()}`);
  const suyo = await calculoDe(DE_B, `CI-B-${Date.now()}`);

  const r = await call("GET", "/cargo-intelligence/calculations", DE_A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = (Array.isArray(r.body) ? r.body : r.body.calculations || []).map(c => c.id);
  assert.ok(ids.includes(mio), "no veo mi propio cálculo: el filtro cerró de más");
  assert.ok(!ids.includes(suyo),
    "con nivel 65 se ve el cálculo de la otra empresa: el rango no es la frontera");
});

test("el detalle de un cálculo ajeno responde 404, no 403", async () => {
  const suyo = await calculoDe(DE_B, `CI-B2-${Date.now()}`);
  const r = await call("GET", `/cargo-intelligence/calculations/${suyo}`, DE_A);
  assert.equal(r.status, 404,
    "un 403 ya diría que ese cálculo existe; la diferencia es información");
});

test("no se confirma ni se recalcula el plan de estiba de la otra empresa", async () => {
  const suyo = await calculoDe(DE_B, `CI-B3-${Date.now()}`);

  const comp = await call("POST", `/cargo-intelligence/calculations/${suyo}/compute`, DE_A, {});
  assert.equal(comp.status, 404, JSON.stringify(comp.body));

  const conf = await call("POST", `/cargo-intelligence/calculations/${suyo}/confirm`, DE_A, {});
  assert.equal(conf.status, 404, JSON.stringify(conf.body));

  const fila = db.prepare("SELECT status FROM cargo_calculations WHERE id=?").get(suyo);
  assert.equal(fila.status, "DRAFT",
    "el cálculo ajeno cambió de estado: confirmar es aprobar el plan con el que se embarca");
});

test("un cálculo no se puede colgar de la operación de otra empresa", async () => {
  // Sin esto la misma fila pertenecería a dos empresas según por dónde se la
  // mire: la columna diría una y el padre otra.
  const opDeB = operacionDe(DE_B, `OPL-B-${Date.now()}`);
  const r = await call("POST", "/cargo-intelligence/calculations", DE_A, {
    reference: `CI-CRUZA-${Date.now()}`, mode: "container", logistics_op_id: opDeB,
    lines: [{ cargo_type_id: tipoDeCarga(), description: "Caja", quantity: 1,
              length_m: 1, width_m: 1, height_m: 1, weight_kg: 100 }],
  });
  assert.equal(r.status, 404, JSON.stringify(r.body));
});

// ─── El tablero del módulo logístico ────────────────────────────────────────

test("el tablero logístico cuenta las operaciones propias y nada más", async () => {
  operacionDe(DE_A, `OPL-A1-${Date.now()}`);
  operacionDe(DE_B, `OPL-B1-${Date.now()}`);
  operacionDe(DE_B, `OPL-B2-${Date.now()}`);

  const [tA, tB] = await Promise.all([
    call("GET", "/operations-logistics/dashboard/summary", DE_A),
    call("GET", "/operations-logistics/dashboard/summary", DE_B),
  ]);
  assert.equal(tA.status, 200, JSON.stringify(tA.body));
  assert.equal(tB.status, 200, JSON.stringify(tB.body));

  const total = db.prepare(
    `SELECT COUNT(*) n FROM logistics_ops WHERE status='EN_TRANSITO'`).get().n;
  assert.ok(tA.body.active_operations >= 1 && tB.body.active_operations >= 1,
    `un tablero en cero no mide nada: ${tA.body.active_operations} y ${tB.body.active_operations}`);
  assert.ok(tA.body.active_operations < total,
    `el tablero de A cuenta ${tA.body.active_operations} de ${total}: está contando las del grupo`);
  assert.ok(tB.body.active_operations < total);
});

test("las listas de zarpes y arribos no nombran la operación de la otra empresa", async () => {
  // Es la parte que más dice: el número de la operación ajena, con el nombre
  // del buque y la fecha. Con eso se sabe qué embarca el vecino y cuándo.
  const numeroB = `OPL-B3-${Date.now()}`;
  const opB = operacionDe(DE_B, numeroB);
  db.prepare(`INSERT INTO logistics_voyages (op_id, vessel_name, etd, eta)
    VALUES (?,?,date('now','+3 days'),date('now','+20 days'))`).run(opB, "MV Ajeno");
  db.prepare("UPDATE logistics_ops SET status='BOOKING' WHERE id=?").run(opB);

  const t = await call("GET", "/operations-logistics/dashboard/summary", DE_A);
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const textos = JSON.stringify([t.body.upcoming_etd, t.body.upcoming_eta]);
  assert.ok(!textos.includes(numeroB),
    `la lista de zarpes nombra la operación ${numeroB} de la otra empresa: ${textos}`);
  assert.ok(!textos.includes("MV Ajeno"),
    "la lista nombra el buque de la otra empresa");
});

// ─── Los satélites de la operación ──────────────────────────────────────────

test("no se le cuelga un contenedor a la operación de otra empresa", async () => {
  const numeroB = `OPL-B4-${Date.now()}`;
  const opB = operacionDe(DE_B, numeroB);
  const r = await call("POST", `/operations-logistics/${opB}/containers`, DE_A,
    { container_number: "MSCU7654321", vgm_kg: 28000 });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  assert.equal(db.prepare(
    "SELECT COUNT(*) n FROM logistics_containers WHERE op_id=?").get(opB).n, 0);
});

test("el VGM de la EDICIÓN tampoco entra ambiguo, que es lo que mi barrido se dejó", async () => {
  // En GOS-246 cerré el VGM del alta y no toqué la edición, que es la puerta de
  // atrás del alta y que yo mismo cerré en otros cuatro módulos del mismo
  // barrido.
  const opA = operacionDe(DE_A, `OPL-A2-${Date.now()}`);
  const alta = await call("POST", `/operations-logistics/${opA}/containers`, DE_A,
    { container_number: "MSCU1111111", vgm_kg: 27000 });
  assert.equal(alta.status, 201, JSON.stringify(alta.body));

  const mal = await call("PATCH", `/operations-logistics/${opA}/containers/${alta.body.id}`,
    DE_A, { vgm_kg: "28.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.error, "NUMERO_AMBIGUO");
  assert.equal(mal.body.field, "vgm_kg");

  const sigue = db.prepare("SELECT vgm_kg v FROM logistics_containers WHERE id=?").get(alta.body.id);
  assert.equal(sigue.v, 27000, "el rechazo alcanzó a escribir");
});

// ─── Las zonas de observación, y la corrección de un marcador mío ───────────

test("una zona con operación se ve solo en su empresa; una sin operación, en todas", async () => {
  // En GOS-244 dejé el contador de zonas global y escribí el motivo: «la tabla
  // no tiene columna de empresa». La primera mitad era cierta; la segunda me
  // faltó mirarla: hay clave externa declarada a la operación. Así que una zona
  // CON operación sí tiene dueño.
  const numeroB = `OPL-B5-${Date.now()}`;
  operacionDe(DE_B, numeroB);
  const zonaDeB = await call("POST", "/visual-evidence/zones", DE_B,
    { name: "Patio de B", operation_id: numeroB, zone_type: "GENERAL" });
  assert.equal(zonaDeB.status, 201, JSON.stringify(zonaDeB.body));

  const compartida = await call("POST", "/visual-evidence/zones", DE_A,
    { name: "Muelle 3", zone_type: "GENERAL" });
  assert.equal(compartida.status, 201, JSON.stringify(compartida.body));

  const r = await call("GET", "/visual-evidence/zones", DE_A);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const nombres = (r.body.zones || []).map(z => z.name);
  assert.ok(!nombres.includes("Patio de B"),
    "se ve la zona que la otra empresa montó para una operación suya");
  assert.ok(nombres.includes("Muelle 3"),
    "la zona SIN operación dejó de verse: ésas son las que de verdad se comparten, " +
    "y esconderlas era justo lo que yo temía al dejar el alcance global");
});

test("no se monta una zona para la operación de otra empresa", async () => {
  const numeroB = `OPL-B6-${Date.now()}`;
  operacionDe(DE_B, numeroB);
  const r = await call("POST", "/visual-evidence/zones", DE_A,
    { name: "Zona cruzada", operation_id: numeroB });
  assert.equal(r.status, 404, JSON.stringify(r.body));
});
