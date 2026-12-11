"use strict";
// GOS-244 · La evidencia visual, los conteos y el tablero, vistos desde la otra
// empresa.
//
// QUÉ GUARDAN ESTAS TABLAS, PARA QUE SE ENTIENDA QUÉ SE CERRÓ
//
// `visual_evidence` son las FOTOS de la operación con el enlace a su archivo:
// el patio, la bodega, la bodega del buque, el precinto del contenedor.
// `count_events` es el conteo: cuánto se esperaba, cuánto se contó de verdad y
// quién respondía por él. Las dos son la PRUEBA de lo que pasó.
//
// Lo peor de lo que se cerró en los tres ciclos de este frente no era mirar:
// era FIRMAR. Revisar y aprobar el conteo de otra empresa deja su inventario
// aprobado por alguien que no es de esa empresa, y ese conteo aprobado es lo
// que después sustenta un faltante, un reclamo al transportador o un ajuste
// contable.
//
// LO QUE ESTA PRUEBA AGREGA, Y POR QUÉ NO BASTABA LA DETECTORA
//
// La detectora de aislamiento lee el TEXTO de la consulta. Dice que el filtro
// está escrito; no dice que gobierne. Un filtro bien escrito sobre la columna
// equivocada, o con los parámetros en el orden equivocado, pasa la detectora y
// deja la fuga abierta —ya me pasó en GOS-233, y lo que lo atrapó fue una
// prueba de conducta, no la detectora—.
//
// Acá se mide la conducta por el camino de la API: lista, detalle, aprobación y
// los cuatro contadores del tablero.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-evidencia";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("VEB", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("ve_de_a", "SUPER_ADMIN");
  DE_B = H.seed("ve_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "visual-evidence");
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

// La siembra va por SQL a propósito: lo que se mide es la LECTURA acotada, y
// sembrar por la API haría que un defecto de escritura se confundiera con uno
// de lectura.
function evidenciaDe(quien, descripcion) {
  const r = db.prepare(
    `INSERT INTO visual_evidence (evidence_number,description,status,submitted_by,organization_id)
     VALUES (?,?,?,?,?)`
  ).run(`EV-${Math.random().toString(36).slice(2, 10)}`, descripcion, "PENDING",
        quien.username, orgDe(quien));
  return r.lastInsertRowid;
}

function conteoDe(quien, esperado, contado) {
  const r = db.prepare(
    `INSERT INTO count_events (event_number,status,count_type,expected_count,actual_count,created_by,organization_id)
     VALUES (?,?,?,?,?,?,?)`
  ).run(`CNT-${Math.random().toString(36).slice(2, 10)}`, "PENDING", "MANUAL",
        esperado, contado, quien.username, orgDe(quien));
  return r.lastInsertRowid;
}

function discrepanciaDe(conteoId, diferencia) {
  return db.prepare(
    `INSERT INTO count_discrepancies (count_event_id,difference,severity,status)
     VALUES (?,?,?,?)`
  ).run(conteoId, diferencia, "HIGH", "OPEN").lastInsertRowid;
}

test("la lista de evidencia no trae las fotos de la otra empresa", async () => {
  const mia = evidenciaDe(DE_A, "precinto del contenedor de A");
  const suya = evidenciaDe(DE_B, "precinto del contenedor de B");

  const r = await call("GET", "/visual-evidence", DE_A);
  assert.equal(r.status, 200);
  const ids = (r.body.evidence || []).map(e => e.id);
  assert.ok(ids.includes(mia), "no veo mi propia evidencia: el filtro cerró de más");
  assert.ok(!ids.includes(suya), "veo la evidencia de la otra empresa");
});

test("el detalle de una evidencia ajena responde 404, no 403", async () => {
  const suya = evidenciaDe(DE_B, "foto de bodega de B");
  const r = await call("GET", `/visual-evidence/${suya}`, DE_A);
  assert.equal(r.status, 404,
    "un 403 ya diría que la fila existe; la diferencia entre 403 y 404 es información");
});

test("la lista de conteos no trae los conteos de la otra empresa", async () => {
  const mio  = conteoDe(DE_A, 100, 100);
  const suyo = conteoDe(DE_B, 500, 440);

  const r = await call("GET", "/visual-evidence/count-events", DE_A);
  assert.equal(r.status, 200);
  const ids = (r.body.count_events || []).map(c => c.id);
  assert.ok(ids.includes(mio), "no veo mi propio conteo");
  assert.ok(!ids.includes(suyo), "veo el conteo de la otra empresa: cuánto esperaba y cuánto le faltó");
});

test("no se puede APROBAR el conteo de la otra empresa", async () => {
  const suyo = conteoDe(DE_B, 300, 280);

  const r = await call("POST", `/visual-evidence/count-events/${suyo}/review`, DE_A,
    { approved: true, explanation: "visto bueno de quien no es de esa empresa" });
  assert.equal(r.status, 404);

  const fila = db.prepare("SELECT approved, approved_by FROM count_events WHERE id = ?").get(suyo);
  assert.equal(fila.approved, 0,
    "el conteo ajeno quedó aprobado: eso es firmarle el inventario a otra empresa");
  assert.equal(fila.approved_by, null);
});

test("los contadores del tablero cuentan lo propio y nada más", async () => {
  // El tablero es la forma más silenciosa de la fuga: no muestra una fila, y
  // sin embargo dice cuánto se mueve la otra empresa y cuánto le falla.
  const mio  = conteoDe(DE_A, 10, 7);
  const suyo = conteoDe(DE_B, 10, 3);
  discrepanciaDe(mio, -3);
  discrepanciaDe(suyo, -7);
  evidenciaDe(DE_A, "una foto más de A");

  const [tA, tB] = await Promise.all([
    call("GET", "/visual-evidence/dashboard/summary", DE_A),
    call("GET", "/visual-evidence/dashboard/summary", DE_B),
  ]);
  assert.equal(tA.status, 200);
  assert.equal(tB.status, 200);

  const suma = (xs) => (xs || []).reduce((t, x) => t + x.count, 0);

  // Lo que afirma la prueba no es un número: es que los dos tableros sumen
  // DISTINTO y que ninguno sume el total del grupo. Un contador global haría
  // que los dos dieran lo mismo.
  const evA = suma(tA.body.evidence_by_status), evB = suma(tB.body.evidence_by_status);
  const cA  = suma(tA.body.count_events_by_status), cB = suma(tB.body.count_events_by_status);
  assert.ok(evA > 0 && evB > 0, "un tablero en cero no mide nada");
  assert.ok(cA > 0 && cB > 0);

  const evTotal = db.prepare("SELECT COUNT(*) n FROM visual_evidence").get().n;
  const cTotal  = db.prepare("SELECT COUNT(*) n FROM count_events").get().n;
  assert.equal(evA + evB, evTotal, "las dos partes deben sumar el total, sin repetir ni perder");
  assert.equal(cA + cB, cTotal);
  assert.ok(evA < evTotal, "el tablero de A trae la evidencia del grupo entero");
  assert.ok(cB < cTotal, "el tablero de B trae los conteos del grupo entero");

  // Las discrepancias abiertas NO tienen columna de empresa: cuelgan del
  // conteo. Es la parte del tablero que se deriva del padre, así que es la que
  // más fácil se rompe en un refactor.
  const dTotal = db.prepare("SELECT COUNT(*) n FROM count_discrepancies WHERE status='OPEN'").get().n;
  assert.ok(tA.body.open_discrepancies >= 1);
  assert.ok(tB.body.open_discrepancies >= 1);
  assert.equal(tA.body.open_discrepancies + tB.body.open_discrepancies, dTotal,
    "las discrepancias abiertas no se reparten entre las dos empresas: alguna se cuenta dos veces o ninguna");
  assert.ok(tA.body.open_discrepancies < dTotal,
    "A ve las discrepancias abiertas de B: la derivación por el conteo padre no está gobernando");
});

test("enlazar evidencia ajena a un conteo propio no deja nada escrito", async () => {
  const mio  = conteoDe(DE_A, 50, 50);
  const suya = evidenciaDe(DE_B, "foto de B que se quiere colgar de un conteo de A");

  const r = await call("POST", `/visual-evidence/count-events/${mio}/link-evidence`, DE_A,
    { evidence_id: suya });
  assert.equal(r.status, 404);

  const n = db.prepare(
    "SELECT COUNT(*) n FROM count_evidence_links WHERE count_event_id = ? AND evidence_id = ?"
  ).get(mio, suya).n;
  assert.equal(n, 0,
    "el enlace quedó escrito: la prueba de una empresa sustentaría el conteo de otra");
});
