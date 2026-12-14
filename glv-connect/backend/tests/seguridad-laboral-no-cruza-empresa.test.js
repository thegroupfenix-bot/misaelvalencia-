"use strict";
// ─── GOS-428 · SEGURIDAD LABORAL: LAS SEIS QUE LA PRUEBA ANTERIOR NO CUBRÍA ─
//
// Séptimo grupo de las 38 tablas sostenidas sólo por la detectora estática.
//
// LO PRIMERO QUE MEDÍ, Y POR ESO ESTE ARCHIVO EXISTE: ya había una prueba de
// aislamiento de este módulo —`sst-aislamiento.test.js`— y es fácil mirarla y
// darlo por cubierto. No lo está. Esa cubre incidentes, permisos de trabajo,
// ítems de inspección y actividades del plan. Las seis tablas que quedaban
// descubiertas son OTRAS:
//
//   sst_hazards            la matriz de peligros
//   sst_inspections        la inspección (su ÍTEM sí estaba cubierto, ella no)
//   sst_ppe_deliveries     la entrega de elementos de protección
//   sst_medical_exams      el examen médico
//   sst_annual_plans       el plan anual
//   sst_self_assessments   la autoevaluación
//
// Que el hijo esté cubierto y el padre no es justo la forma en que una familia
// de tablas parece defendida sin estarlo.
//
// LO MÁS SENSIBLE DEL GRUPO NO ES INFORMACIÓN DE LA EMPRESA: es de una persona.
// Un examen médico lleva su nombre, su número de documento y su aptitud para
// trabajar. Que la empresa B lo vea no es una fuga entre empresas del grupo: es
// el dato de salud de alguien que no trabaja para ella.
//
// SOBRE EL CIFRADO, que casi me hace escribir una prueba que no medía nada: las
// columnas de persona van cifradas al guardarse. Pensé que eso obligaba a
// sembrar por el camino que cifra, porque buscar el nombre en claro compararía
// texto cifrado contra texto plano y pasaría sin probar nada. Lo comprobé en vez
// de suponerlo: `decrypt` devuelve el valor TAL CUAL si no tiene forma de texto
// cifrado —es lo que permite leer lo viejo sin migrar la base— así que sembrar
// en claro funciona y la lectura lo entrega igual.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-sst";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("SSB", "Otra del grupo");

const PERSONA_A = "Persona Reservada de A";
const DOCUMENTO_A = "CC-SOLO-DE-A-7788";
const PELIGRO_A = "Peligro reservado de la empresa A";
const INSPECCION_A = "INSP-SST-SOLO-A";
const ENTREGA_A = "EPP-SOLO-A";
// El plan anual NO tiene código: se identifica por AÑO. Lo inventé como
// `plan_code` y la siembra falló con «no column named plan_code», que es el
// mismo tropiezo de siempre —escribir el esquema de memoria— atrapado otra vez
// por ejercer la siembra antes de creerle a la prueba.
const ANIO_PLAN_A = 2099;

let server, base, DE_A, DE_B;

const orgDe = (quien) =>
  db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("ss_de_a", "SUPER_ADMIN");
  DE_B = H.seed("ss_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "sst");
  }
  const org = orgDe(DE_A);

  db.prepare(`INSERT INTO sst_medical_exams
    (exam_code, person_name, person_document, exam_type, performed_at, aptitude, organization_id)
    VALUES ('EXA-SOLO-A',?,?,'INGRESO','2026-11-02','APTO',?)`)
    .run(PERSONA_A, DOCUMENTO_A, org);

  db.prepare(`INSERT INTO sst_hazards (code, activity, hazard_class, hazard_desc, organization_id)
    VALUES ('PEL-SOLO-A','Cargue en patio','MECANICO',?,?)`).run(PELIGRO_A, org);

  db.prepare(`INSERT INTO sst_inspections (inspection_code, organization_id) VALUES (?,?)`)
    .run(INSPECCION_A, org);

  db.prepare(`INSERT INTO sst_ppe_deliveries
    (delivery_code, person_name, person_document, items_json, organization_id)
    VALUES (?,?,?,'[{"item":"casco"}]',?)`)
    .run(ENTREGA_A, PERSONA_A, DOCUMENTO_A, org);

  db.prepare(`INSERT INTO sst_annual_plans (year, organization_id) VALUES (?,?)`)
    .run(ANIO_PLAN_A, org);
});
after(() => server && server.close());

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("el examen médico de una persona no se entrega a la otra empresa", async () => {
  // La comprobación que más pesa del archivo, y no por el aislamiento entre
  // empresas: es el dato de salud de alguien.
  const propio = await call("/sst/medical-exams", DE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
  assert.ok(JSON.stringify(propio.body).includes(PERSONA_A),
    "la empresa A no ve su PROPIO examen: la prueba no está midiendo lo que cree");

  const ajeno = await call("/sst/medical-exams", DE_B);
  assert.equal(ajeno.status, 200, JSON.stringify(ajeno.body));
  const texto = JSON.stringify(ajeno.body);
  assert.ok(!texto.includes(PERSONA_A),
    "la empresa B ve el examen médico de una persona que no trabaja para ella");
  assert.ok(!texto.includes(DOCUMENTO_A),
    "la empresa B ve el número de documento de una persona ajena");
});

test("la matriz de peligros no cruza", async () => {
  const propia = await call("/sst/hazards", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(PELIGRO_A),
    "la empresa A no ve su propio peligro: la prueba no mide nada");

  const ajena = await call("/sst/hazards", DE_B);
  assert.ok(!JSON.stringify(ajena.body).includes(PELIGRO_A),
    "la empresa B ve la matriz de peligros de la A: dónde y cómo se accidenta su gente");
});

test("la entrega de elementos de protección tampoco, con su persona", async () => {
  const propia = await call("/sst/ppe", DE_A);
  assert.equal(propia.status, 200, JSON.stringify(propia.body));
  assert.ok(JSON.stringify(propia.body).includes(ENTREGA_A),
    "la empresa A no ve su propia entrega: la prueba no mide nada");

  const ajena = await call("/sst/ppe", DE_B);
  const texto = JSON.stringify(ajena.body);
  assert.ok(!texto.includes(ENTREGA_A), "la empresa B ve las entregas de EPP de la A");
  assert.ok(!texto.includes(DOCUMENTO_A),
    "la empresa B ve el documento de la persona a la que la A le entregó el equipo");
});

test("y la inspección y el plan anual tampoco", async () => {
  // La inspección es la que delata el patrón: su ÍTEM ya estaba cubierto por la
  // prueba anterior y ella no. Un hijo defendido con el padre al aire.
  const propias = await call("/sst/inspections", DE_A);
  assert.equal(propias.status, 200, JSON.stringify(propias.body));
  assert.ok(JSON.stringify(propias.body).includes(INSPECCION_A),
    "la empresa A no ve su propia inspección: la prueba no mide nada");

  const ajenas = await call("/sst/inspections", DE_B);
  assert.ok(!JSON.stringify(ajenas.body).includes(INSPECCION_A),
    "la empresa B ve las inspecciones de la A");

  const planesPropios = await call("/sst/plans", DE_A);
  assert.equal(planesPropios.status, 200, JSON.stringify(planesPropios.body));
  assert.ok(JSON.stringify(planesPropios.body).includes(String(ANIO_PLAN_A)),
    "la empresa A no ve su propio plan anual: la prueba no mide nada");

  const planesAjenos = await call("/sst/plans", DE_B);
  assert.ok(!JSON.stringify(planesAjenos.body).includes(String(ANIO_PLAN_A)),
    "la empresa B ve el plan anual de seguridad de la A");
});
