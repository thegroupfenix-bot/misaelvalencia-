"use strict";
// GOS-236 · La cotización, vista desde la otra empresa.
//
// LO QUE UNA COTIZACIÓN DICE, Y POR QUÉ ES LO MÁS SENSIBLE QUE QUEDABA
//
// Costo base, flete, seguro, costo operativo, **margen objetivo**, precio por
// unidad y **precio mínimo autorizado**. Con el precio mínimo autorizado de otra
// empresa en la mano, cualquiera le gana una licitación por un peso.
//
// `commercial_quotes` NO TENÍA columna de empresa. Es el tercer caso igual
// —documentos, tareas, cotizaciones—: no era «la columna existe y nadie la
// filtra», era que no había con qué filtrar.
//
// La atribución de lo viejo sale del dato en dos pasos: por su DOCUMENTO si
// está vinculada, y si no por QUIEN LA CREÓ. Y lo que no se pueda atribuir no
// se esconde: se ve, se marca y se cuenta.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-cotizaciones-aislamiento";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("CTZ", "Otra del grupo");

let server, base, DE_A, DE_B;

before(async () => {
  const app = H.makeApp();
  ({ server, base } = await H.start(app));
  DE_A = H.seed("ctz_de_a", "SUPER_ADMIN");
  DE_B = H.seed("ctz_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'commercial')")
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

// La cotización se siembra por SQL con las NOT NULL leídas del esquema: lo que
// se mide es el aislamiento, no el camino de cálculo y aprobación.
function cotizacionDe(quien, min) {
  return db.prepare(`INSERT INTO commercial_quotes
    (quote_number, status, quantity, origin_country, destination_country,
     price_per_unit, min_authorized_price, target_margin, created_by, created_at,
     organization_id)
    VALUES (?,'APPROVED',1000,'CO','DZ',?,?,12,?,datetime('now'),
            (SELECT organization_id FROM users WHERE id = ?))`)
    .run(`COT-${quien.username}-${Date.now()}-${Math.random()}`,
         min + 50, min, quien.id, quien.id).lastInsertRowid;
}

test("la cotización de una empresa no aparece en la lista de la otra", () => {
  const mia = cotizacionDe(DE_A, 410);
  return (async () => {
    const propia = await call("GET", "/commercial/quotes", DE_A);
    assert.equal(propia.status, 200, JSON.stringify(propia.body));
    assert.ok(propia.body.some(q => q.id === mia),
      "la dueña la ve, o esta prueba no estaría midiendo el cruce");

    const ajena = await call("GET", "/commercial/quotes", DE_B);
    assert.equal(ajena.status, 200, JSON.stringify(ajena.body));
    assert.ok(!ajena.body.some(q => q.id === mia),
      "la cotización de una empresa del grupo apareció en la lista de otra: " +
      "ahí está su margen y su PRECIO MÍNIMO AUTORIZADO, y con eso cualquiera " +
      "le gana una licitación por un peso");
  })();
});

test("la empresa B no abre la cotización de A por su número", async () => {
  const mia = cotizacionDe(DE_A, 415);

  const propia = await call("GET", `/commercial/quotes/${mia}`, DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.equal(propia.body.min_authorized_price, 415);

  const ajena = await call("GET", `/commercial/quotes/${mia}`, DE_B);
  assert.equal(ajena.status, 404,
    "la cotización ajena se abrió por su número: " + JSON.stringify(ajena.body));
  assert.equal(ajena.body?.min_authorized_price, undefined,
    "y el precio mínimo no puede venir dentro de una respuesta de rechazo");
});

test("acotar no es apagar: cada empresa ve la suya", async () => {
  const deA = cotizacionDe(DE_A, 420);
  const deB = cotizacionDe(DE_B, 500);

  const listaB = await call("GET", "/commercial/quotes", DE_B);
  assert.ok(listaB.body.some(q => q.id === deB),
    "la empresa B perdió sus propias cotizaciones: el filtro acota, no apaga");
  assert.ok(!listaB.body.some(q => q.id === deA));

  const suya = await call("GET", `/commercial/quotes/${deB}`, DE_B);
  assert.equal(suya.status, 200, JSON.stringify(suya.body));
});

test("una cotización sin empresa NO se esconde: se ve y se marca", async () => {
  const huerfana = db.prepare(`INSERT INTO commercial_quotes
    -- La empresa va en NULO DECLARADO y no omitida: la fila SIN atribuir es el
    -- SUJETO de esta prueba, y la detectora de arneses pide que se diga en vez
    -- de parecer un olvido.
    (quote_number, status, quantity, origin_country, destination_country,
     created_at, organization_id)
    VALUES (?,'APPROVED',1,'CO','DZ',datetime('now'),NULL)`)
    .run(`COT-VIEJA-${Date.now()}`).lastInsertRowid;

  const deA = await call("GET", "/commercial/quotes", DE_A);
  const fila = deA.body.find(q => q.id === huerfana);
  assert.ok(fila,
    "la cotización sin empresa desapareció de la lista: esconder lo que no se " +
    "pudo atribuir rompe lo que funciona");
  assert.equal(fila.sin_empresa, true,
    "y tiene que venir MARCADA, o el hueco deja de verse y nunca se cierra");
});

test("un usuario sin empresa no recibe cotizaciones de nadie", async () => {
  const huerfano = H.seed("ctz_sin_org", "SUPER_ADMIN", { orgId: null });
  db.prepare("UPDATE users SET organization_id = NULL WHERE id = ?").run(huerfano.id);
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,'commercial')")
    .run(huerfano.id);

  const r = await call("GET", "/commercial/quotes", huerfano);
  assert.equal(r.status, 403,
    "un usuario cuya empresa no se resuelve está mal configurado: falla " +
    "cerrado, como el resto del sistema. " + JSON.stringify(r.body));
});
