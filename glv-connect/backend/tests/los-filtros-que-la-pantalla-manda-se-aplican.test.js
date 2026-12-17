"use strict";
// ─── GOS-446 · UN FILTRO QUE LA PANTALLA MANDA Y LA RUTA IGNORA ─────────────
//
// CÓMO APARECIERON ESTOS DOS
//
// Ayer el botón de asignación masiva anunciaba «Agente asignado a N clientes» y
// no asignaba ninguno: mandaba un campo que la ruta no lee. Esta vez busqué ese
// patrón a propósito —los 25 sitios del frontend que mandan claves explícitas—
// y comprobé cada clave contra su ruta. Dos no se leen:
//
//   GET /commercial/quotes?status=…  La bandeja de aprobación pide las
//     PENDING_APPROVAL y recibe TODAS. Quien aprueba cotizaciones ve mezcladas
//     las ya aprobadas y las rechazadas, y la pantalla no vuelve a filtrar:
//     pinta lo que llega.
//
//   GET /operations?client_id=…  La ficha de un cliente pide SUS operaciones y
//     recibe las de todos. Muestra embarques de otro cliente bajo el nombre de
//     éste: no es un dato de más, es un dato ATRIBUIDO A QUIEN NO ES.
//
// Medido antes de tocar nada, con dos clientes y dos cotizaciones sembradas:
//   quotes?status=PENDING_APPROVAL → 2 filas: PENDING_APPROVAL y APPROVED.
//   operations?client_id=1         → 2 filas: del cliente 1 y del 2.
//
// POR QUÉ ESTE DEFECTO ES CALLADO. Una ruta que ignora un filtro responde 200 y
// devuelve datos de verdad: no hay error, no hay pantalla en blanco, no hay
// nada que revisar. Sólo hay más de lo que se pidió, y nadie cuenta las filas
// de una lista para ver si sobra alguna.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-filtros";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, QUIEN, ORG, CLIENTE_UNO, CLIENTE_DOS;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  QUIEN = H.seed("filtros_u", "SUPER_ADMIN");
  for (const m of ["commercial", "operations"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(QUIEN.id, m);
  }
  ORG = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(QUIEN.id).organization_id;

  CLIENTE_UNO = db.prepare("INSERT INTO clients (name) VALUES (?)").run("Cliente UNO").lastInsertRowid;
  CLIENTE_DOS = db.prepare("INSERT INTO clients (name) VALUES (?)").run("Cliente DOS").lastInsertRowid;

  // Las columnas obligatorias salen del ESQUEMA: `quantity`, `origin_country` y
  // `destination_country` son NOT NULL y mi primera siembra las omitió.
  const cotizacion = db.prepare(`INSERT INTO commercial_quotes
    (quote_number, client_id, status, quantity, origin_country, destination_country, organization_id)
    VALUES (?,?,?,100,'CO','CN',?)`);
  cotizacion.run("Q-PENDIENTE", CLIENTE_UNO, "PENDING_APPROVAL", ORG);
  cotizacion.run("Q-APROBADA", CLIENTE_UNO, "APPROVED", ORG);

  const operacion = db.prepare(`INSERT INTO operations
    (type, status, product_category, client_id, organization_id, created_at)
    VALUES ('EXPORTACION','ACTIVA','CARNE',?,?,datetime('now'))`);
  operacion.run(CLIENTE_UNO, ORG);
  operacion.run(CLIENTE_DOS, ORG);
});
after(() => server && server.close());

async function lista(ruta, clave) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  const filas = Array.isArray(json) ? json : (json?.[clave] || json?.data || []);
  return { status: res.status, filas };
}

test("la bandeja de aprobación recibe sólo las cotizaciones pendientes", async () => {
  const todas = await lista("/commercial/quotes", "quotes");
  assert.equal(todas.status, 200, "no se pudo listar las cotizaciones");
  assert.ok(todas.filas.length >= 2,
    `se sembraron dos cotizaciones y sin filtro llegan ${todas.filas.length}: la prueba no mide nada`);

  const pendientes = await lista("/commercial/quotes?status=PENDING_APPROVAL", "quotes");
  assert.equal(pendientes.status, 200, JSON.stringify(pendientes.filas).slice(0, 200));

  const estados = [...new Set(pendientes.filas.map(q => q.status))];
  assert.deepEqual(estados, ["PENDING_APPROVAL"],
    `la bandeja de aprobación recibió estados ${JSON.stringify(estados)}. ` +
    "La pantalla no vuelve a filtrar: pinta lo que llega, así que quien aprueba " +
    "ve mezcladas las ya aprobadas y las rechazadas.");
});

test("la ficha de un cliente recibe sólo las operaciones de ese cliente", async () => {
  const todas = await lista("/operations", "operations");
  assert.equal(todas.status, 200, "no se pudo listar las operaciones");
  assert.ok(todas.filas.length >= 2,
    `se sembraron dos operaciones y sin filtro llegan ${todas.filas.length}: la prueba no mide nada`);

  const suyas = await lista(`/operations?client_id=${CLIENTE_UNO}`, "operations");
  assert.equal(suyas.status, 200, JSON.stringify(suyas.filas).slice(0, 200));

  const ajenas = suyas.filas.filter(o => Number(o.client_id) !== Number(CLIENTE_UNO));
  assert.deepEqual(ajenas.map(o => o.client_id), [],
    `la ficha del cliente ${CLIENTE_UNO} recibió ${ajenas.length} operación(es) de ` +
    "otros clientes. No es un dato de más: es un embarque atribuido a quien no es.");
});

// ACOTAR NO ES APAGAR, las dos veces: sin filtro tiene que seguir llegando todo,
// y el filtro no puede dejar la lista vacía cuando sí hay filas que casan.
test("los filtros no apagan la lista: lo propio sigue llegando", async () => {
  const pendientes = await lista("/commercial/quotes?status=PENDING_APPROVAL", "quotes");
  assert.equal(pendientes.filas.length, 1,
    `se sembró UNA cotización pendiente y llegaron ${pendientes.filas.length}`);

  const suyas = await lista(`/operations?client_id=${CLIENTE_UNO}`, "operations");
  assert.equal(suyas.filas.length, 1,
    `se sembró UNA operación de ese cliente y llegaron ${suyas.filas.length}`);
});

// ── LO QUE MÁS CUIDÉ AL AGREGAR EL FILTRO ──────────────────────────────────
//
// El rol CLIENTE tiene su propia regla: sólo ve las cotizaciones APROBADAS de
// su propio cliente. El filtro nuevo va DESPUÉS de esa regla y no en su lugar,
// así que los dos se exigen juntos.
//
// Si se hubieran compuesto como alternativa, un cliente pidiendo
// `?status=PENDING_APPROVAL` habría visto una cotización que todavía no se le
// ha aprobado —el precio antes de que nadie lo autorice—. Acá recibe vacío.
test("un cliente no usa el filtro de estado para ver lo que no se le aprobó", async () => {
  const cliente = H.seed("filtros_cliente", "CLIENT");
  db.prepare("UPDATE users SET linked_client_id = ? WHERE id = ?").run(CLIENTE_UNO, cliente.id);
  db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
    .run(cliente.id, "commercial");

  const comoCliente = async (ruta) => {
    const res = await fetch(`${base}${ruta}`, {
      method: "GET", signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Cookie: `glv_token=${cliente.token}` },
    });
    const j = await res.json().catch(() => null);
    return Array.isArray(j) ? j : (j?.quotes || []);
  };

  const sinPedirEstado = await comoCliente("/commercial/quotes");
  assert.deepEqual([...new Set(sinPedirEstado.map(q => q.status))], ["APPROVED"],
    "el cliente ve estados que no son APPROVED: su regla propia dejó de aplicarse");

  const pidiendoPendiente = await comoCliente("/commercial/quotes?status=PENDING_APPROVAL");
  assert.deepEqual(pidiendoPendiente, [],
    "un cliente pidió las PENDIENTES y recibió algo: el filtro nuevo aflojó su " +
    "regla en vez de sumarse a ella, y vería un precio que nadie le ha aprobado");
});

// Y el otro tablero, el de aprobadas, que pide el filtro contrario.
test("el tablero de aprobadas recibe sólo las aprobadas", async () => {
  const r = await lista("/commercial/quotes?status=APPROVED", "quotes");
  assert.equal(r.status, 200, JSON.stringify(r.filas).slice(0, 200));
  assert.deepEqual([...new Set(r.filas.map(q => q.status))], ["APPROVED"],
    `el tablero de aprobadas recibió ${JSON.stringify([...new Set(r.filas.map(q => q.status))])}`);
  assert.equal(r.filas.length, 1,
    `se sembró UNA cotización aprobada y llegaron ${r.filas.length}`);
});

// ── EL TERCER CAMPO PERDIDO DEL MISMO BARRIDO ──────────────────────────────
//
// La pantalla manda `{ comment }` al aprobar una cotización y la ruta no lo
// leía: se caía entero. El RECHAZO, en cambio, guarda su motivo en la columna
// `rejection_reason` y en la bitácora. Esa asimetría era el defecto:
// «aprobada sujeta a que confirmen el flete» es parte de la aprobación, y sin
// ella queda un visto bueno sin su condición.
test("el comentario con que se aprueba una cotización no se pierde", async () => {
  const COMENTARIO = "Aprobada sujeta a que el cliente confirme el flete";
  const q = db.prepare(`INSERT INTO commercial_quotes
    (quote_number, client_id, status, quantity, origin_country, destination_country,
     price_per_unit, organization_id)
    VALUES (?,?,?,100,'CO','CN',4200,?)`)
    .run("Q-CON-COMENTARIO", CLIENTE_UNO, "PENDING_APPROVAL", ORG).lastInsertRowid;

  const res = await fetch(`${base}/commercial/quotes/${q}/approve`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
    body: JSON.stringify({ comment: COMENTARIO }),
  });
  assert.equal(res.status, 200, (await res.text()).slice(0, 200));

  const rastro = db.prepare(
    `SELECT detail FROM commercial_quote_audit
      WHERE quote_id = ? AND action = 'APPROVED' ORDER BY id DESC LIMIT 1`).get(q);
  assert.ok(rastro, "la aprobación no dejó rastro en la bitácora de la cotización");
  assert.equal(rastro.detail, COMENTARIO,
    `el comentario de la aprobación quedó como «${rastro.detail}» en vez del que se ` +
    "escribió: un visto bueno sin su condición no dice lo mismo");
});

test("aprobar sin comentario sigue funcionando y no deja basura", async () => {
  // El precio por unidad va porque la ruta de aprobar EXIGE un precio
  // calculado —«recalcule antes de aprobar»—, que es la regla correcta: no se
  // aprueba un precio que nadie calculó. Mi primera siembra lo omitía.
  //
  // Y el comentario va ACÁ ARRIBA y sin comillas invertidas: dentro de la
  // plantilla las comillas la CIERRAN y el archivo deja de analizarse. Este
  // repositorio ya tenía esa trampa escrita en `routes/clients.js`, y caí
  // igual.
  const q = db.prepare(`INSERT INTO commercial_quotes
    (quote_number, client_id, status, quantity, origin_country, destination_country,
     price_per_unit, organization_id)
    VALUES (?,?,?,100,'CO','CN',4200,?)`)
    .run("Q-SIN-COMENTARIO", CLIENTE_UNO, "PENDING_APPROVAL", ORG).lastInsertRowid;

  const res = await fetch(`${base}/commercial/quotes/${q}/approve`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${QUIEN.token}` },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 200, (await res.text()).slice(0, 200));

  const rastro = db.prepare(
    `SELECT detail FROM commercial_quote_audit
      WHERE quote_id = ? AND action = 'APPROVED' ORDER BY id DESC LIMIT 1`).get(q);
  assert.equal(rastro.detail, null,
    `sin comentario el detalle quedó en «${rastro.detail}»: una cadena vacía o un ` +
    "«undefined» escrito en la bitácora es peor que no escribir nada");
});
