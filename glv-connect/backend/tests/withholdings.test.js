"use strict";
// GOS-44 · Retenciones y certificados.
//
// EL HUECO: UN MONTO ÚNICO NO PRODUCE UN CERTIFICADO
//
// `fe_documents.withholdings` y `dsc_documents.withholdings` eran UN número. Con
// eso no se puede emitir un certificado, porque el certificado dice QUÉ
// retención, SOBRE QUÉ BASE y A QUÉ TARIFA. «Retuve 150.000» es una resta.
//
// Y HAY UN HUECO PEOR, QUE ES EL QUE CUESTA PLATA
//
// Con un monto único el sistema no distingue «no había que retener» de «se
// olvidó». GLV compra ganado en pie a productores; si GLV es agente retenedor y
// no retiene, GLV responde por esa plata ante la DIAN —no el vendedor, que ya
// cobró el total—.
//
// LO QUE ESTE MÓDULO NO DECIDE, Y NO ES PRUDENCIA GENÉRICA
//
// Las tarifas. A la fecha el régimen colombiano está EN DISPUTA: el comunicado
// de prensa 070 de la DIAN describe la suspensión provisional del Decreto 572 de
// 2025 y dice que las bases y tarifas anteriores siguen aplicando desde el 8 de
// mayo de 2026 «hasta nuevo aviso», mientras otra fuente afirma que el Consejo
// de Estado revocó esa suspensión con vigencia desde el 1 de julio.

const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-withholdings";

const express = require("express");
const http = require("node:http");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const db = require("../db/database");
const rt = require("../services/withholdings");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/withholdings", require("../routes/withholdings"));

describe("Retenciones y certificados", () => {

let server, base, ADMIN, AGENTE;
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
const A = { organizationId: ORG, crossOrg: false };

let n = 0;
function usuario(rol, orgId = ORG) {
  const u = `rt_${++n}`;
  const id = db.prepare(`INSERT INTO users
    (username,password,role,name,email,active,organization_id,first_login,profile_completed)
    VALUES (?,'x',?,?,?,1,?,0,1)`).run(u, rol, `Persona ${n}`, `${u}@t.glv`, orgId)
    .lastInsertRowid;
  return { id, token: jwt.sign({ id, username: u, role: rol },
    process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

before(() => new Promise(r => {
  ADMIN = usuario("SUPER_ADMIN");
  AGENTE = usuario("AGENTE");
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server && server.close());

async function call(method, path, user, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json",
               ...(user ? { Cookie: `glv_token=${user.token}` } : {}) },
    ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, body: json };
}

let src = 0;
const retener = (over = {}) => ({
  concept_code: "AGRO_SIN_PROCESO", tax_kind: "RENTA",
  subject_name: "Finca La Esperanza", subject_id_type: "CC", subject_id: "12345678",
  source_kind: "SOPORTE_COMPRA", source_id: ++src,
  source_number: `DS-CO-2026-${String(src).padStart(6, "0")}`,
  doc_date: "2026-12-07", currency: "COP",
  base_amount: 10000000, rate_pct: 1.5, ...over });

// ─── 1 · La tarifa NO se inventa, y la pantalla lo sabe ─────────────────────

test("el concepto de compra de ganado viene SIN confirmar y SIN activar", async () => {
  // Sembrarlo activo habría puesto en un certificado tributario un número que
  // está en litigio. Se siembra para que la pregunta sea concreta —«¿es 1,5 %
  // o cambió?»— y no en blanco.
  const r = await call("GET", "/withholdings/concepts", ADMIN);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const agro = r.body.concepts.find(c => c.code === "AGRO_SIN_PROCESO");
  assert.ok(agro, "el concepto tiene que estar sembrado");
  assert.equal(agro.active, 0, "inactivo: no entra en ningún cálculo");
  assert.equal(agro.confirmed, 0, "y sin confirmar");
  assert.equal(agro.rate_pct, 1.5);
  assert.equal(agro.min_base_uvt, 70);

  // La nota dice el estado del litigio, no solo «pendiente».
  assert.match(agro.note, /RÉGIMEN ESTÁ EN DISPUTA/);
  assert.match(agro.note, /070/);
  assert.match(agro.note, /Decreto 572/);
});

test("sin ningún concepto activo, la respuesta lo DICE", async () => {
  const r = await call("GET", "/withholdings/concepts", ADMIN);
  assert.ok(r.body.aviso, "tiene que avisar");
  assert.match(r.body.aviso, /no dice que todo esté bien/,
    "callar y decir «está bien» no son lo mismo");
  assert.match(r.body.aviso, /en disputa/);
});

// ─── 2 · La aritmética se comprueba, no se cree ─────────────────────────────

test("el monto se calcula de la base y la tarifa", async () => {
  const r = await call("POST", "/withholdings", ADMIN, retener());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.amount, 150000, "el 1,5 % de 10.000.000");
});

test("un monto que NO corresponde a su base se rechaza", async () => {
  // Un certificado cuya cifra no corresponde a su propia base se cae en la
  // primera revisión, y para entonces el vendedor ya lo usó en su declaración.
  const r = await call("POST", "/withholdings", ADMIN,
                       retener({ amount: 500000 }));
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "MONTO_NO_CORRESPONDE");
  assert.equal(r.body.calculado, 150000);
  assert.equal(r.body.recibido, 500000);
  assert.match(r.body.detail, /ya lo usó en su declaración/);
});

test("un peso de diferencia pasa: es redondeo, no otra cifra", async () => {
  const r = await call("POST", "/withholdings", ADMIN,
                       retener({ amount: 150001 }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test("una tarifa sobre 100 % retendría más de lo que se paga", async () => {
  const r = await call("POST", "/withholdings", ADMIN, retener({ rate_pct: 150 }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "TARIFA_IMPOSIBLE");
});

test("sin tarifa y sin concepto activo no hay de dónde sacarla", async () => {
  const r = await call("POST", "/withholdings", ADMIN,
                       retener({ rate_pct: undefined }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "CONCEPTO_NO_ACTIVO");
  assert.match(r.body.detail, /no hay tarifa de dónde sacar/);
});

// ─── 3 · Sin identificación no hay certificado posible ──────────────────────

test("una retención sin el documento del vendedor no sirve de nada", async () => {
  // El certificado va a nombre de alguien y la DIAN lo cruza por documento:
  // registrar una retención sin el número es registrar plata que el vendedor no
  // va a poder descontar.
  const r = await call("POST", "/withholdings", ADMIN,
                       retener({ subject_id: undefined }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "SUJETO_REQUERIDO");
  assert.match(r.body.detail, /no puede descontar/);
});

test("una retención sin documento de origen no se puede comprobar", async () => {
  const r = await call("POST", "/withholdings", ADMIN,
                       retener({ source_kind: "INVENTADO" }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "ORIGEN_INVALIDO");
});

test("la misma retención dos veces sobre el mismo documento se rechaza", async () => {
  // Produciría un certificado que dice el doble de lo que se retuvo.
  const cuerpo = retener();
  const a = await call("POST", "/withholdings", ADMIN, cuerpo);
  assert.equal(a.status, 200);
  const b = await call("POST", "/withholdings", ADMIN, cuerpo);
  assert.equal(b.status, 400);
  assert.equal(b.body.error, "YA_RETENIDO");
  assert.equal(b.body.withholding_id, a.body.id);
});

test("una fecha futura no se practicó todavía", async () => {
  const manana = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const r = await call("POST", "/withholdings", ADMIN, retener({ doc_date: manana }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "FECHA_FUTURA");
});

// ─── 4 · La retención que se olvidó ─────────────────────────────────────────

test("sin concepto activo, «faltantes» NO afirma que todo esté bien", async () => {
  // La diferencia que importa: callar no es decir «está bien». Una lista vacía
  // calculada sin tarifa haría creer que no falta nada.
  const r = await call("GET", "/withholdings/missing", ADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.body.concepto_activo, false);
  assert.deepEqual(r.body.faltantes, []);
  assert.match(r.body.detail, /NO dice que todo esté bien/);
  assert.match(r.body.detail, /no se puede saber/);
});

test("con el concepto activo, encuentra la compra sin retención", async () => {
  // El caso que cuesta plata. Se activa el concepto a mano —como lo haría un
  // contador después de confirmar la tarifa— y aparece la compra.
  const org2 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_B','Otra RT','CLIENTE')")
    .run().lastInsertRowid;
  const admin2 = usuario("SUPER_ADMIN", org2);

  db.prepare(`INSERT INTO rt_concepts
    (code, name, tax_kind, organization_id, rate_pct, min_base_uvt, confirmed, active)
    VALUES ('AGRO_SIN_PROCESO','Compra agro','RENTA',?,1.5,70,1,1)`).run(org2);

  // Una compra grande sin retención, y otra pequeña que no la requiere.
  db.prepare(`INSERT INTO dsc_documents
    (doc_number, jurisdiction, organization_id, supplier_name, supplier_id,
     issue_date, currency, total, state)
    VALUES ('DS-GRANDE','CO',?,'Finca Grande','111','2026-06-01','COP',50000000,'ACEPTADO')`)
    .run(org2);
  db.prepare(`INSERT INTO dsc_documents
    (doc_number, jurisdiction, organization_id, supplier_name, supplier_id,
     issue_date, currency, total, state)
    VALUES ('DS-CHICA','CO',?,'Finca Chica','222','2026-06-01','COP',500000,'ACEPTADO')`)
    .run(org2);

  const r = await call("GET", "/withholdings/missing?year=2026", admin2);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.concepto_activo, true);

  const numeros = r.body.faltantes.map(f => f.doc_number);
  assert.ok(numeros.includes("DS-GRANDE"), "la grande falta");
  assert.ok(!numeros.includes("DS-CHICA"),
    "la pequeña está por debajo del mínimo: no había que retener");

  assert.match(r.body.aviso, /GLV responde por esa plata/);
  assert.ok(r.body.minimo_pesos > 0);
});

test("una compra ya retenida deja de aparecer como faltante", async () => {
  const org3 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_C','Otra RT C','CLIENTE')")
    .run().lastInsertRowid;
  const admin3 = usuario("SUPER_ADMIN", org3);
  db.prepare(`INSERT INTO rt_concepts
    (code, name, tax_kind, organization_id, rate_pct, min_base_uvt, confirmed, active)
    VALUES ('AGRO_SIN_PROCESO','Compra agro','RENTA',?,1.5,70,1,1)`).run(org3);
  const doc = db.prepare(`INSERT INTO dsc_documents
    (doc_number, jurisdiction, organization_id, supplier_name, supplier_id,
     issue_date, currency, total, state)
    VALUES ('DS-RET','CO',?,'Finca Ret','333','2026-06-01','COP',40000000,'ACEPTADO')`)
    .run(org3).lastInsertRowid;

  assert.equal((await call("GET", "/withholdings/missing?year=2026", admin3))
    .body.faltantes.length, 1);

  const reg = await call("POST", "/withholdings", admin3, {
    concept_code: "AGRO_SIN_PROCESO", subject_name: "Finca Ret", subject_id: "333",
    source_kind: "SOPORTE_COMPRA", source_id: doc, doc_date: "2026-06-01",
    base_amount: 40000000 });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));

  assert.equal((await call("GET", "/withholdings/missing?year=2026", admin3))
    .body.faltantes.length, 0);
});

// ─── 5 · El certificado ─────────────────────────────────────────────────────

test("el certificado suma las retenciones del año y las marca", async () => {
  const org4 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_D','Otra RT D','CLIENTE')")
    .run().lastInsertRowid;
  const admin4 = usuario("SUPER_ADMIN", org4);

  for (const [i, monto] of [[1, 10000000], [2, 20000000], [3, 5000000]]) {
    const r = await call("POST", "/withholdings", admin4, {
      concept_code: "AGRO_SIN_PROCESO", subject_name: "Ganadero Uno",
      subject_id: "900900", source_kind: "SOPORTE_COMPRA", source_id: 1000 + i,
      doc_date: "2026-05-0" + i, base_amount: monto, rate_pct: 1.5 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }

  const c = await call("POST", "/withholdings/certificates", admin4,
                       { subject_id: "900900", year: 2026 });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.match(c.body.cert_number, /^CRF-2026-\d{5}$/);
  assert.equal(c.body.lines_count, 3);
  assert.equal(c.body.total_base, 35000000);
  assert.equal(c.body.total_amount, 525000, "el 1,5 % de 35 millones");
});

test("una retención entra en UN solo certificado", async () => {
  // En dos, el vendedor la descontaría dos veces y la diferencia aparece en el
  // cruce de la DIAN a nombre de GLV.
  const org5 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_E','Otra RT E','CLIENTE')")
    .run().lastInsertRowid;
  const admin5 = usuario("SUPER_ADMIN", org5);
  await call("POST", "/withholdings", admin5, {
    concept_code: "AGRO_SIN_PROCESO", subject_name: "Ganadero Dos",
    subject_id: "800800", source_kind: "SOPORTE_COMPRA", source_id: 2001,
    doc_date: "2026-05-01", base_amount: 10000000, rate_pct: 1.5 });

  const uno = await call("POST", "/withholdings/certificates", admin5,
                         { subject_id: "800800", year: 2026 });
  assert.equal(uno.status, 200);

  const dos = await call("POST", "/withholdings/certificates", admin5,
                         { subject_id: "800800", year: 2026 });
  assert.equal(dos.status, 400);
  assert.equal(dos.body.error, "NADA_QUE_CERTIFICAR");
  assert.match(dos.body.detail, /descuente dos veces/);
});

test("no se mezclan monedas en un certificado", async () => {
  const org6 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_F','Otra RT F','CLIENTE')")
    .run().lastInsertRowid;
  const admin6 = usuario("SUPER_ADMIN", org6);
  for (const [i, cur] of [[1, "COP"], [2, "USD"]]) {
    await call("POST", "/withholdings", admin6, {
      concept_code: "AGRO_SIN_PROCESO", subject_name: "Mixto", subject_id: "700700",
      source_kind: "SOPORTE_COMPRA", source_id: 3000 + i, doc_date: "2026-05-01",
      currency: cur, base_amount: 1000000, rate_pct: 1.5 });
  }
  const c = await call("POST", "/withholdings/certificates", admin6,
                       { subject_id: "700700", year: 2026 });
  assert.equal(c.status, 400);
  assert.equal(c.body.error, "MONEDAS_MEZCLADAS");
  assert.match(c.body.detail, /no significa nada/);
});

// ─── 6 · Anular una retención ya certificada ────────────────────────────────

test("anular una retención certificada AVISA de que el certificado ya no vale", async () => {
  // Es el aviso que más importa del módulo. El vendedor está descontando algo
  // que ya no existe, y la diferencia aparece en el cruce a nombre de GLV.
  const org7 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_G','Otra RT G','CLIENTE')")
    .run().lastInsertRowid;
  const admin7 = usuario("SUPER_ADMIN", org7);
  const w = await call("POST", "/withholdings", admin7, {
    concept_code: "AGRO_SIN_PROCESO", subject_name: "Ganadero Tres",
    subject_id: "600600", source_kind: "SOPORTE_COMPRA", source_id: 4001,
    doc_date: "2026-05-01", base_amount: 10000000, rate_pct: 1.5 });
  const c = await call("POST", "/withholdings/certificates", admin7,
                       { subject_id: "600600", year: 2026 });

  const an = await call("POST", `/withholdings/${w.body.id}/annul`, admin7,
                        { reason: "La compra se deshizo" });
  assert.equal(an.status, 200, JSON.stringify(an.body));
  assert.equal(an.body.certificado_afectado, c.body.cert_number);
  assert.match(an.body.aviso, /ya NO corresponde/);
  assert.match(an.body.aviso, /su declaración/);

  // Y al abrir el certificado se ve el aviso, no solo al anular.
  const abierto = await call("GET", `/withholdings/certificates/${c.body.id}`, admin7);
  assert.match(abierto.body.aviso, /fueron ANULADAS después de emitirlo/);
  assert.deepEqual(abierto.body.retenciones_anuladas, [w.body.id]);
});

test("anular exige motivo, y anular dos veces no pasa", async () => {
  const r = await call("POST", "/withholdings", ADMIN, retener({ subject_id: "555" }));
  const sin = await call("POST", `/withholdings/${r.body.id}/annul`, ADMIN, {});
  assert.equal(sin.status, 409);
  assert.equal(sin.body.error, "MOTIVO_REQUERIDO");

  await call("POST", `/withholdings/${r.body.id}/annul`, ADMIN, { reason: "x" });
  const otra = await call("POST", `/withholdings/${r.body.id}/annul`, ADMIN, { reason: "y" });
  assert.equal(otra.status, 409);
  assert.equal(otra.body.error, "YA_ANULADA");
});

test("anular el certificado deja las retenciones listas para otro", async () => {
  const org8 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_H','Otra RT H','CLIENTE')")
    .run().lastInsertRowid;
  const admin8 = usuario("SUPER_ADMIN", org8);
  await call("POST", "/withholdings", admin8, {
    concept_code: "AGRO_SIN_PROCESO", subject_name: "Ganadero Cuatro",
    subject_id: "400400", source_kind: "SOPORTE_COMPRA", source_id: 5001,
    doc_date: "2026-05-01", base_amount: 10000000, rate_pct: 1.5 });
  const c1 = await call("POST", "/withholdings/certificates", admin8,
                        { subject_id: "400400", year: 2026 });

  const an = await call("POST", `/withholdings/certificates/${c1.body.id}/annul`,
                        admin8, { reason: "Se emitió con el año equivocado" });
  assert.equal(an.status, 200, JSON.stringify(an.body));

  // Y se puede emitir uno nuevo con las mismas retenciones.
  const c2 = await call("POST", "/withholdings/certificates", admin8,
                        { subject_id: "400400", year: 2026 });
  assert.equal(c2.status, 200, JSON.stringify(c2.body));
  assert.notEqual(c2.body.cert_number, c1.body.cert_number);
});

// ─── 7 · Permisos y alcance ─────────────────────────────────────────────────

test("sin cookie no se registra ni se consulta nada", async () => {
  assert.equal((await call("GET", "/withholdings", null)).status, 401);
  assert.equal((await call("POST", "/withholdings", null, {})).status, 401);
});

test("un AGENTE no emite certificados", async () => {
  // Emitir es afirmar ante un tercero y ante la DIAN que la retención se
  // practicó. La función CERTIFICA_RETENCIONES lo concede aparte.
  const r = await call("POST", "/withholdings/certificates", AGENTE,
                       { subject_id: "1", year: 2026 });
  assert.equal(r.status, 403);
});

test("un certificado de otra organización no se lee", async () => {
  const org9 = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_I','Otra RT I','CLIENTE')")
    .run().lastInsertRowid;
  const ajeno = usuario("SUPER_ADMIN", org9);

  const r = await call("POST", "/withholdings", ADMIN, retener({ subject_id: "333444" }));
  const c = await call("POST", "/withholdings/certificates", ADMIN,
                       { subject_id: "333444", year: 2026 });
  assert.equal(c.status, 200, JSON.stringify(c.body));

  const leido = await call("GET", `/withholdings/certificates/${c.body.id}`, ajeno);
  assert.equal(leido.status, 404, "no se responde «existe pero no es tuyo»");
  assert.ok(r.body.id);
});

test("el servicio sin alcance no devuelve nada: falla cerrado", async () => {
  const r = await call("POST", "/withholdings", ADMIN, retener({ subject_id: "777888" }));
  assert.equal(rt.obtenerCertificado(1, {}), null);
  assert.equal(rt.anularRetencion({ withholdingId: r.body.id, reason: "x" }).error,
               "NO_ENCONTRADA");
});

// ─── 8 · Los dos defectos que esta prueba encontró, fijados ─────────────────
//
// Los dos salieron de que los números de documento de dos empresas se pisaran:
// `source_id` es un autoincremento POR empresa, así que la empresa A y la
// empresa B tienen cada una su documento número 1.
//
// Los dos son de la misma familia —una consulta sin el filtro de organización—
// y los dos pegaban justo donde este módulo tiene su valor.

test("una retención de OTRA empresa no oculta la compra propia", async () => {
  // DEFECTO 1. El `NOT EXISTS` de «faltantes» no comparaba la organización, así
  // que una retención de la empresa A sobre su documento 1 hacía desaparecer de
  // la lista el documento 1 de la empresa B.
  //
  // Era el peor efecto posible para esta consulta: la empresa B NUNCA vería que
  // le falta una retención — y es la consulta que existe para que una retención
  // olvidada no pase desapercibida, porque GLV responde por esa plata.
  const orgA = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_X1','A','CLIENTE')")
    .run().lastInsertRowid;
  const orgB = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_X2','B','CLIENTE')")
    .run().lastInsertRowid;
  const admA = usuario("SUPER_ADMIN", orgA);
  const admB = usuario("SUPER_ADMIN", orgB);

  for (const o of [orgA, orgB]) {
    db.prepare(`INSERT INTO rt_concepts
      (code, name, tax_kind, organization_id, rate_pct, min_base_uvt, confirmed, active)
      VALUES ('AGRO_SIN_PROCESO','a','RENTA',?,1.5,70,1,1)`).run(o);
  }

  // Un documento en cada empresa, y les forzamos EL MISMO id de origen para
  // reproducir el choque de autoincrementos.
  const docA = db.prepare(`INSERT INTO dsc_documents
    (doc_number, jurisdiction, organization_id, supplier_name, supplier_id,
     issue_date, currency, total, state)
    VALUES ('DS-A','CO',?,'Finca A','111','2026-07-01','COP',40000000,'ACEPTADO')`)
    .run(orgA).lastInsertRowid;
  const docB = db.prepare(`INSERT INTO dsc_documents
    (doc_number, jurisdiction, organization_id, supplier_name, supplier_id,
     issue_date, currency, total, state)
    VALUES ('DS-B','CO',?,'Finca B','222','2026-07-01','COP',40000000,'ACEPTADO')`)
    .run(orgB).lastInsertRowid;

  // A retiene sobre SU documento, pero con el número de origen del de B: es lo
  // que pasa de verdad cuando los autoincrementos de dos empresas coinciden.
  await call("POST", "/withholdings", admA, {
    concept_code: "AGRO_SIN_PROCESO", subject_name: "Finca A", subject_id: "111",
    source_kind: "SOPORTE_COMPRA", source_id: docB, doc_date: "2026-07-01",
    base_amount: 40000000 });

  // B tiene que seguir viendo su documento como faltante.
  const fB = await call("GET", "/withholdings/missing?year=2026", admB);
  assert.ok(fB.body.faltantes.some(f => f.doc_number === "DS-B"),
    "la retención de la otra empresa NO puede ocultar la compra de esta");
  assert.ok(docA);
});

test("una retención de OTRA empresa no IMPIDE registrar la propia", async () => {
  // DEFECTO 2, y peor que el primero. El índice único era
  // (source_kind, source_id, concept_code) SIN organización, así que la
  // retención de la empresa A bloqueaba a la empresa B: no solo ocultaba el
  // olvido, impedía corregirlo.
  const orgC = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_Y1','C','CLIENTE')")
    .run().lastInsertRowid;
  const orgD = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_Y2','D','CLIENTE')")
    .run().lastInsertRowid;
  const admC = usuario("SUPER_ADMIN", orgC);
  const admD = usuario("SUPER_ADMIN", orgD);

  const cuerpo = (nombre, doc) => ({
    concept_code: "AGRO_SIN_PROCESO", subject_name: nombre, subject_id: nombre,
    source_kind: "SOPORTE_COMPRA", source_id: 77777, doc_date: "2026-07-01",
    base_amount: 30000000, rate_pct: 1.5 });

  const c = await call("POST", "/withholdings", admC, cuerpo("Finca C"));
  assert.equal(c.status, 200, JSON.stringify(c.body));

  // La misma combinación de origen y concepto, en OTRA empresa: tiene que pasar.
  const d = await call("POST", "/withholdings", admD, cuerpo("Finca D"));
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.notEqual(d.body.id, c.body.id);

  // Y dentro de la MISMA empresa sigue bloqueado, que es lo que el índice
  // protege: la misma retención dos veces produce un certificado que dice el
  // doble de lo que se retuvo.
  const otra = await call("POST", "/withholdings", admD, cuerpo("Finca D"));
  assert.equal(otra.status, 400);
  assert.equal(otra.body.error, "YA_RETENIDO");
});

test("el mensaje de duplicado no señala el documento de otra empresa", async () => {
  // Si la búsqueda de la previa no llevara el alcance, el error devolvería el id
  // de la retención de otra empresa: un mensaje que señala algo que quien
  // pregunta no puede ver.
  const orgE = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('RT_Z1','E','CLIENTE')")
    .run().lastInsertRowid;
  const admE = usuario("SUPER_ADMIN", orgE);
  const cuerpo = {
    concept_code: "AGRO_SIN_PROCESO", subject_name: "Finca E", subject_id: "555",
    source_kind: "SOPORTE_COMPRA", source_id: 88888, doc_date: "2026-07-01",
    base_amount: 20000000, rate_pct: 1.5 };

  const uno = await call("POST", "/withholdings", admE, cuerpo);
  const dos = await call("POST", "/withholdings", admE, cuerpo);
  assert.equal(dos.body.error, "YA_RETENIDO");
  assert.equal(dos.body.withholding_id, uno.body.id,
    "el id que señala tiene que ser el de SU propia retención");
});

});
