"use strict";
// GOS-74 · El lote de animales, acotado por empresa.
//
// QUÉ CUELGA DEL LOTE
//
//   el dictamen veterinario de aptitud, que es lo que deja embarcar;
//   la mortalidad, que es la cifra con la que una autoridad sanitaria decide
//   si vuelve a autorizar una ruta.
//
// POR QUÉ COLUMNA PROPIA Y NO POR EL PADRE
//
// La detectora de alcance heredado contaba `animal_lots` como hija de
// `operations_spine`. Al ir a acotarla por el padre salió que la tabla NI
// SIQUIERA TIENE `operation_id`: la herencia venía por otro camino y no había
// padre a quien preguntarle de qué empresa es un lote. Tiene `created_by`, así
// que es el caso de siempre de la Fase 5.

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-lotes";

const { test } = require("node:test");
const assert = require("node:assert/strict");

const db = require("../db/database");
const ah = require("../services/animalHealth");
const ec = require("../services/entityCreate");

let seq = 0;
function organizacion(code) {
  return db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES (?,?,?,'PROPIA','COP')`)
    .run(code, `Empresa ${code}`, `${code} SAS`).lastInsertRowid;
}

function usuario(nombre, org) {
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x','SUPER_ADMIN',?,?,1,?)`)
    .run(`${nombre}_${++seq}`, nombre, `${nombre}${seq}@t.glv`, org)
    .lastInsertRowid;
}

const ORG_A = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
const ORG_B = organizacion("HNA74");
const ANA  = usuario("l74_ana",  ORG_A);
const BETO = usuario("l74_beto", ORG_B);

function lote(quienId, { cabezas = 120 } = {}) {
  const r = ec.createLot({
    species_code: "BOV_NOVILLO", head_count: cabezas, avg_weight_kg: 410,
    origin_country: "CO", destination_country: "EG",
    operation_kind: "EXPORTACION",
  }, quienId);
  assert.ok(r.ok, JSON.stringify(r));
  return r.id;
}

// ─── La columna ─────────────────────────────────────────────────────────────

test("el lote nace con la empresa de quien lo crea", () => {
  const id = lote(BETO);
  assert.equal(db.prepare("SELECT organization_id FROM animal_lots WHERE id = ?")
    .get(id).organization_id, ORG_B);
});

// ─── La mortalidad ──────────────────────────────────────────────────────────

test("la mortalidad de un lote de otra empresa responde que no existe", () => {
  const id = lote(BETO, { cabezas: 200 });
  assert.equal(ah.mortalityRate(id, ANA), null);

  // Y para su dueña sigue funcionando: acotar no es apagar.
  const suya = ah.mortalityRate(id, BETO);
  assert.equal(suya.head_shipped, 200);
  assert.equal(suya.deaths_total, 0);
});

// ─── El dictamen veterinario ────────────────────────────────────────────────

test("no se cuelga un dictamen veterinario del lote de otra empresa", () => {
  // Es el peor resultado posible de esta fuga: el lote embarcaría con un
  // dictamen que su veterinario nunca emitió.
  const id = lote(BETO, { cabezas: 10 });
  const antes = db.prepare("SELECT COUNT(*) c FROM vet_inspections WHERE lot_id = ?")
    .get(id).c;

  const r = ah.assessFitness({
    lotId: id, userId: ANA, inspectionKind: "PRE_EMBARQUE",
    assessments: [{ tag_number: "T1", decision: "APTO" }],
  });

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM vet_inspections WHERE lot_id = ?")
    .get(id).c, antes, "quedó un dictamen colgado del lote ajeno");
});

test("su propio veterinario sí dictamina", () => {
  const id = lote(BETO, { cabezas: 10 });
  const r = ah.assessFitness({
    lotId: id, userId: BETO, inspectionKind: "PRE_EMBARQUE",
    assessments: [{ tag_number: "T1", decision: "APTO" }],
  });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM vet_inspections WHERE lot_id = ?")
    .get(id).c, 1);
});

// ─── El código del lote es global, a propósito ──────────────────────────────

test("un código de lote ya usado se rechaza aunque sea de otra empresa", () => {
  // `lot_code` tiene UNIQUE a nivel de tabla, así que la pregunta es global
  // por construcción: acotarla por empresa haría que el INSERT reventara
  // contra el índice con un error de base de datos en vez de un
  // `CODIGO_EN_USO`. Lo que la respuesta NO dice es de quién es el lote.
  const r1 = ec.createLot({ lot_code: "LOT-COMPARTIDO-74", species_code: "BOV_NOVILLO",
    head_count: 5, avg_weight_kg: 400 }, BETO);
  assert.ok(r1.ok, JSON.stringify(r1));

  const r2 = ec.createLot({ lot_code: "LOT-COMPARTIDO-74", species_code: "BOV_NOVILLO",
    head_count: 5, avg_weight_kg: 400 }, ANA);
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "CODIGO_EN_USO");
  // Y no se filtra nada del lote ajeno: solo que el código está tomado.
  assert.deepEqual(Object.keys(r2).sort(), ["code", "error", "ok"]);
});
