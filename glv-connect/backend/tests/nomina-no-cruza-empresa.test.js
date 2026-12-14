"use strict";
// ─── GOS-423 · LA ESCALA SALARIAL DE UNA EMPRESA, VISTA DESDE LA OTRA ───────
//
// POR QUÉ NÓMINA, DE LAS 38 QUE QUEDABAN
//
// Medido: de las 85 tablas con columna de empresa, 47 tienen prueba de conducta
// y 38 se apoyan sólo en la detectora estática, la que lee el TEXTO de la
// consulta y comprueba que lleve el filtro. Eso no es lo mismo que estar
// cerrado: las dos fugas REALES de los últimos ciclos tenían la columna llena y
// la consulta sin filtrar.
//
// De esas 38, `pr_position_salaries` es la que guarda el dato más sensible del
// sistema: cuánto gana cada cargo. Una fuga no es un dato suelto, es la escala
// salarial completa de una empresa del grupo leída por otra.
//
// LO QUE SE MIDIÓ ANTES DE ESCRIBIR ESTA PRUEBA, y es la mitad del trabajo:
//
// La primera siembra daba un total de CERO con y sin filtro, así que cualquier
// afirmación sobre «no aparece lo ajeno» habría pasado contra la nada. La causa:
// el salario se sembraba con vigencia `2027-01-01` y el costo se calcula para
// HOY, así que ningún salario estaba en vigor. Es el mismo defecto que cometí
// en el balance de prueba una hora antes, encontrado esta vez ANTES de escribir
// la prueba porque ejercí la siembra en un guion suelto.
//
// Para que el total NO sea cero hacen falta TRES cosas a la vez, y las tres
// están abajo: un cargo del catálogo —que es compartido entre empresas—, un
// salario de ese cargo EN ESA EMPRESA y vigente hoy, y una persona ACTIVA de
// esa empresa asignada al cargo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-nomina";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

const ORG_B = H.makeOrg("NMB", "Otra del grupo");

// El salario de la empresa A. Un número que no se parece a ningún otro del
// sistema, para poder buscarlo literalmente en la respuesta de la otra empresa:
// si aparece, aparece por fuga y no por coincidencia.
const SALARIO_A_MINOR = 4_444_444_00;

let server, base, DE_A, DE_B, CARGO;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  DE_A = H.seed("nm_de_a", "SUPER_ADMIN");
  DE_B = H.seed("nm_de_b", "SUPER_ADMIN", { orgId: ORG_B });
  for (const u of [DE_A, DE_B]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(u.id, "payroll");
  }

  // El catálogo de cargos es COMPARTIDO por las tres empresas —no tiene columna
  // de empresa— y eso es a propósito: «Gerente General» es el mismo cargo en
  // Colombia y en Miami. Lo que NO se comparte es cuánto se le paga.
  CARGO = db.prepare("SELECT id, code FROM positions WHERE active = 1 ORDER BY id LIMIT 1").get();

  // Vigencia en el pasado: el costo se calcula para HOY y un salario que empieza
  // mañana no cuenta. Ver la nota de arriba.
  db.prepare(`INSERT INTO pr_position_salaries
    (organization_id, position_id, monthly_minor, currency, risk_class,
     risk_justification, nonsalary_minor, valid_from, created_at)
    VALUES (?,?,?,'COP','I','Trabajo de oficina',0,'2020-01-01',datetime('now'))`)
    .run(orgDe(DE_A), CARGO.id, SALARIO_A_MINOR);

  // Y una persona activa de A en ese cargo, para que el total tenga a quién
  // contar.
  db.prepare(`INSERT INTO users (username,password,role,name,email,active,organization_id,position_id)
    VALUES ('nm_persona_a','x','AGENTE','Persona de A','pa@example.invalid',1,?,?)`)
    .run(orgDe(DE_A), CARGO.id);
});
after(() => server && server.close());

function orgDe(quien) {
  return db.prepare("SELECT organization_id FROM users WHERE id = ?").get(quien.id).organization_id;
}

async function call(ruta, quien) {
  const res = await fetch(`${base}${ruta}`, {
    method: "GET", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

test("el salario que fijó una empresa no aparece en el catálogo de cargos de la otra", async () => {
  const propio = await call("/payroll/positions", DE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
  assert.ok(JSON.stringify(propio.body).includes(String(SALARIO_A_MINOR)),
    "la empresa A no ve su PROPIO salario: la prueba no está midiendo lo que cree");

  const ajeno = await call("/payroll/positions", DE_B);
  assert.equal(ajeno.status, 200, JSON.stringify(ajeno.body));
  assert.ok(!JSON.stringify(ajeno.body).includes(String(SALARIO_A_MINOR)),
    "la empresa B ve lo que la A le paga a ese cargo. La escala salarial es el " +
    "dato más sensible del sistema: dice lo que gana cada persona.");
});

test("y el costo de empresa de una no suma la nómina de la otra", async () => {
  // La comprobación que más importa de las cuatro, y la razón es la misma que
  // en el balance de prueba: una LISTA ajena se nota a ojo, pero un TOTAL que
  // incluye lo ajeno no. Sale un número, y los números no dicen de dónde vienen.
  const propio = await call("/payroll/company-cost", DE_A);
  assert.equal(propio.status, 200, JSON.stringify(propio.body));
  assert.ok(propio.body.total_minor > 0,
    `el costo de la empresa A salió en ${propio.body.total_minor}: la siembra no ` +
    `está produciendo un total, así que lo de abajo no probaría nada`);
  assert.equal(propio.body.headcount, 1,
    "la empresa A no está contando a su propia persona");

  const ajeno = await call("/payroll/company-cost", DE_B);
  assert.equal(ajeno.status, 200, JSON.stringify(ajeno.body));
  // El `headcount` de la respuesta SOLO suma los cargos CON salario, y eso me
  // engañó: saboteé el filtro del conteo de personas y esta prueba siguió
  // verde. Con el filtro roto, la persona de A cae en el cargo SIN salario de
  // B, que no entra en ese campo —y la fuga es real igual: B sabría cuánta
  // gente tiene A en cada cargo—.
  //
  // Así que se suma TODO lo que la respuesta reporta como gente: los cargos con
  // salario, los que no lo tienen y las vacantes.
  const genteQueReportaB =
    (ajeno.body.positions || []).reduce((a2, c) => a2 + (c.headcount || 0), 0) +
    (ajeno.body.positions_without_salary || []).reduce((a2, c) => a2 + (c.headcount || 0), 0);
  assert.equal(genteQueReportaB, 0,
    `la empresa B reporta ${genteQueReportaB} persona(s) en sus cargos y no ` +
    `tiene ninguna: está contando a la gente de la empresa A. Aunque el total ` +
    `salga en cero por falta de salario, eso ya dice cuánta gente tiene la otra ` +
    `empresa en cada cargo.`);
  assert.equal(ajeno.body.headcount, 0,
    "la empresa B está contando personas que no son suyas");
  assert.equal(ajeno.body.total_minor, 0,
    `el costo de empresa de B es ${ajeno.body.total_minor} y no tiene a nadie ` +
    `en nómina: está sumando lo de la empresa A`);
  assert.ok(!JSON.stringify(ajeno.body).includes(String(SALARIO_A_MINOR)),
    "la respuesta de la empresa B trae el salario de la A");
});

test("y lo que una empresa no ve, tampoco lo ve por el detalle del cargo", async () => {
  // Una fuga clásica: la LISTA acota y el DETALLE no, porque el detalle se
  // escribió después y se apoyó en que «ya se filtró arriba». Esa guarda vecina
  // se borra en un refactor sin que nada avise.
  const ajeno = await call(`/payroll/positions?position_id=${CARGO.id}`, DE_B);
  assert.equal(ajeno.status, 200, JSON.stringify(ajeno.body));
  assert.ok(!JSON.stringify(ajeno.body).includes(String(SALARIO_A_MINOR)),
    "pidiendo el cargo por su identificador, la empresa B recibe el salario de la A");
});
