"use strict";
// ─── GOS-439 · LA PLANTILLA DE UNA EMPRESA NO SE LE APLICA A LA OTRA ────────
//
// POR QUÉ ESTA TABLA
//
// `doc_template_overrides` guarda lo que CADA EMPRESA cambia de una plantilla
// general: a cuántas copias sale el documento, qué áreas lo firman, cuántos
// años se conserva. Era de las últimas sostenidas sólo por la detectora
// estática.
//
// Si cruzara, el documento de una empresa saldría impreso con las copias y los
// firmantes que configuró otra. No es un dato que se filtra: es un PAPEL MAL
// HECHO, que se descubre cuando a alguien le falta su copia o cuando firma
// quien no debía.
//
// LO QUE ESTE MÓDULO HACE BIEN Y CONVIENE NO ROMPER. Dos cosas, las dos
// comprobadas acá:
//
//   1. La excepción se guarda para la empresa DE QUIEN LA REGISTRA, no para la
//      que venga en el cuerpo de la petición. Si viniera del cuerpo, cualquiera
//      le cambiaría la plantilla a otra empresa del grupo.
//
//   2. Las columnas en NULO de la excepción significan «lo que diga la
//      general», que NO es «vacío». Por eso se descartan una por una en vez de
//      hacer `{...general, ...excepción}`: ese atajo pisaría con nulos todo lo
//      que la excepción no declara, y una plantilla sin copias ni firmantes es
//      un documento que no se puede emitir.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-plantillas";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("PLT", "Otra del grupo");

// El tipo de documento sale del CATÁLOGO sembrado, no de la memoria: la
// plantilla general tiene que existir o el registro se rechaza.
const TIPO = "PLANILLA_DESPACHO";
const NOMBRE_A = "Planilla que solo la A usa";
const AÑOS_A = 17;

let server, base, DE_A, DE_B;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("plt_de_a", "SUPER_ADMIN");
  DE_B = H.seed("plt_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "doc-support");
  }
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(quien.id).organization_id;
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

const deTipo = (cuerpo) =>
  (cuerpo?.templates || cuerpo?.plantillas || []).find(t => t.doc_kind === TIPO);

test("la plantilla que una empresa personaliza no se le aplica a la otra", async () => {
  const general = deTipo((await call("GET", "/doc-support/templates", DE_B)).body);
  assert.ok(general, `el catálogo no trae ${TIPO}: la prueba no mide nada`);
  const nombreGeneral = general.name;

  const puesta = await call("POST", `/doc-support/templates/${TIPO}/entity`, DE_A,
    { name: NOMBRE_A, retention_years: AÑOS_A });
  assert.equal(puesta.status, 200,
    `la empresa A no pudo personalizar su plantilla: ${JSON.stringify(puesta.body).slice(0, 250)}`);

  const propia = deTipo((await call("GET", "/doc-support/templates", DE_A)).body);
  assert.equal(propia?.name, NOMBRE_A,
    `la empresa A no ve su PROPIA personalización: la prueba no mide lo que cree. ${JSON.stringify(propia).slice(0, 250)}`);
  assert.equal(Number(propia?.retention_years), AÑOS_A,
    "la personalización se guardó pero no se aplica al leer");

  const ajena = deTipo((await call("GET", "/doc-support/templates", DE_B)).body);
  assert.ok(ajena, "la empresa B dejó de ver la plantilla general: acotar no es apagar");
  assert.notEqual(ajena.name, NOMBRE_A,
    "la empresa B recibe la plantilla que personalizó la A: su documento saldría " +
    "con las copias y los firmantes de otra empresa");
  assert.equal(ajena.name, nombreGeneral,
    `la empresa B tiene que seguir viendo la general: ve «${ajena.name}»`);
});

// La excepción se guarda para la empresa de QUIEN LA REGISTRA. Si el cuerpo de
// la petición pudiera decirlo, cualquiera le cambiaría la plantilla a otra
// empresa del grupo, y el papel de esa otra empresa saldría mal sin que nadie
// de allá tocara nada.
test("el cuerpo de la petición no decide para qué empresa es la plantilla", async () => {
  const otra = orgDe(DE_B);
  const r = await call("POST", `/doc-support/templates/${TIPO}/entity`, DE_A,
    { name: "Plantilla puesta por la otra empresa", organization_id: otra });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const filas = db.prepare(
    `SELECT organization_id, name FROM doc_template_overrides
      WHERE doc_kind = ? AND active = 1`).all(TIPO);
  assert.ok(filas.every(f => f.organization_id !== otra),
    `quedó una excepción a nombre de la empresa ajena: ${JSON.stringify(filas)}`);

  const ajena = deTipo((await call("GET", "/doc-support/templates", DE_B)).body);
  assert.notEqual(ajena?.name, "Plantilla puesta por la otra empresa",
    "la empresa A le cambió la plantilla a la B mandando organization_id en el cuerpo");
});

// EL CONTRAPESO QUE PROTEGE EL ATAJO QUE NO SE TOMÓ. Una excepción que sólo
// declara el nombre NO puede dejar sin copias ni sin firmantes al documento: lo
// que no declara lo pone la general. Si alguien «simplifica» a
// `{...general, ...excepción}`, esto se pone rojo.
test("lo que la excepción no declara lo sigue poniendo la plantilla general", async () => {
  const general = db.prepare(
    "SELECT * FROM doc_templates WHERE doc_kind = ? AND active = 1").get(TIPO);
  assert.ok(general?.copies_json, `la general de ${TIPO} no trae copias: el contrapeso no mide nada`);

  await call("POST", `/doc-support/templates/${TIPO}/entity`, DE_A, { name: NOMBRE_A });

  const propia = deTipo((await call("GET", "/doc-support/templates", DE_A)).body);
  assert.equal(propia?.name, NOMBRE_A, "la personalización no quedó");
  assert.ok(propia?.copies_json,
    "la plantilla de la A quedó SIN COPIAS: la excepción pisó con nulos lo que " +
    "no declara, y un documento sin copias no se puede emitir");
  assert.equal(propia.copies_json, general.copies_json,
    "las copias de la A no son las de la general, y la excepción no las declaró");
});
