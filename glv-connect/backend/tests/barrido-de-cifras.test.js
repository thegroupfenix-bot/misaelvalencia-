"use strict";
// GOS-246 · El barrido de cifras, primera tanda: cinco módulos.
//
// EL DEFECTO, UNA SOLA VEZ Y PARA TODOS
//
// Quien teclea cifras en Colombia escribe «25.000» para veinticinco mil, y
// `Number("25.000")` es 25. `parseFloat` tampoco ayuda: da lo mismo. Y lo que no
// se puede leer como número, SQLite lo guarda TAL CUAL en una columna REAL por
// afinidad de tipos, así que la fila queda con una palabra donde va una cifra y
// revienta más tarde, en otra pantalla, lejos de donde se tecleó.
//
// LOS CINCO DE ESTA TANDA, ELEGIDOS POR LO QUE CUESTAN
//
//   1 · el CONTEO de inventario —cabezas, bultos, toneladas—, donde el error se
//       multiplica tres veces: la cifra, la diferencia calculada sobre las
//       cadenas, y la severidad que sale de esa diferencia;
//   2 · el DOCUMENTO COMERCIAL, donde cabezas × peso × precio es el valor que
//       el cliente firma;
//   3 · la OPERACIÓN, de cuyo valor de contrato salen el anticipo y la cartera;
//   4 · el VGM del CONTENEDOR, que es un peso que se declara por ley (SOLAS) y
//       con el que la terminal estiba el buque; y
//   5 · las MEDICIONES del permiso de trabajo, donde el H2S y el CO se miden en
//       partes por millón y no se comprobaban en absoluto.
//
// Lo que se afirma en cada uno es lo mismo: lo ambiguo se rechaza nombrando el
// campo, y lo bueno se guarda como NÚMERO. Validar sin convertir deja la mitad
// del defecto vivo.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-barrido-cifras";
process.env.PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString("hex");

const H = require("./helpers/func-harness");
const db = H.db;

let server, base, U;

before(async () => {
  ({ server, base } = await H.start(H.makeApp()));
  U = H.seed("barrido_cifras", "SUPER_ADMIN");
  for (const m of ["visual-evidence", "documents", "operations", "operations-logistics", "sst"]) {
    db.prepare("INSERT OR IGNORE INTO user_modules (user_id, module_code) VALUES (?,?)")
      .run(U.id, m);
  }
});
after(() => server && server.close());

async function call(metodo, ruta, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo, signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${U.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── 1 · El conteo de inventario ────────────────────────────────────────────

test("el conteo de 1.500 cabezas no se guarda como 1,5", async () => {
  const r = await call("POST", "/visual-evidence/count-events",
    { count_type: "MANUAL", expected_count: "1.500", actual_count: "1.200" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
  assert.ok(["expected_count", "actual_count"].includes(r.body.field), JSON.stringify(r.body));
});

test("la diferencia del conteo se calcula sobre números, y la severidad sale bien", async () => {
  // ACÁ ESTABA LO PEOR, y es lo que esta prueba defiende:
  //
  //   `"1.500" - "1.200"` daba 0,3 en vez de 300, y la severidad sale del valor
  //   absoluto de esa diferencia —ALTA desde 10—, así que un faltante de 300
  //   cabezas quedaba archivado como una discrepancia BAJA de 0,3.
  //
  // Un faltante de 300 cabezas es un reclamo al transportador o al armador.
  const r = await call("POST", "/visual-evidence/count-events",
    { count_type: "MANUAL", expected_count: 1500, actual_count: 1200 });
  assert.equal(r.status, 201, JSON.stringify(r.body));

  const ev = db.prepare(
    "SELECT expected_count e, actual_count a FROM count_events WHERE id=?").get(r.body.count_event.id);
  assert.equal(typeof ev.e, "number");
  assert.equal(ev.e, 1500);
  assert.equal(ev.a, 1200);

  const d = db.prepare(
    "SELECT difference, severity FROM count_discrepancies WHERE count_event_id=?")
    .get(r.body.count_event.id);
  assert.ok(d, "no se registró la discrepancia de un faltante de 300 cabezas");
  assert.equal(d.difference, -300,
    `la diferencia salió ${d.difference}: la resta se hizo sobre lo que llegó, no sobre el número`);
  assert.equal(d.severity, "HIGH",
    "un faltante de 300 cabezas quedó como severidad baja");
});

// ─── 2 · El documento comercial ─────────────────────────────────────────────

test("el documento comercial no acepta cabezas ni peso ambiguos", async () => {
  const cuerpo = {
    type: "SCO", client: "Cliente de prueba", destination: "Umm Qasr",
    product: "Bovinos en pie", headcount: "1.500", avgWeight: 420,
  };
  const r = await call("POST", "/documents", cuerpo);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "NUMERO_AMBIGUO");
  assert.equal(r.body.field, "headcount");

  const conPeso = await call("POST", "/documents", { ...cuerpo, headcount: 1500, avgWeight: "1.500" });
  assert.equal(conPeso.status, 400, JSON.stringify(conPeso.body));
  assert.equal(conPeso.body.field, "avgWeight");
});

test("el documento comercial guarda cabezas y peso como números", async () => {
  const r = await call("POST", "/documents", {
    type: "SCO", client: "Cliente de prueba", destination: "Umm Qasr",
    product: "Bovinos en pie", headcount: 1500, avgWeight: 420,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = db.prepare("SELECT headcount h, avg_weight p, date FROM documents WHERE id=?")
    .get(r.body.id ?? r.body.document?.id);
  assert.equal(typeof d.h, "number");
  assert.equal(d.h, 1500);
  assert.equal(d.p, 420);

  // Y la fecha del documento es el día de la OPERACIÓN, no el del proceso: en
  // UTC, desde las 19:00 de Bogotá, el documento nacía fechado MAÑANA.
  const fecha = require("../utils/fechaLocal");
  assert.equal(d.date, fecha.hoy(),
    `el documento quedó fechado ${d.date} y el día de la operación es ${fecha.hoy()}`);
});

// ─── 3 · La operación ───────────────────────────────────────────────────────

test("el valor del contrato no entra ambiguo, ni por el resumen anidado", async () => {
  const r = await call("POST", "/operations",
    { product_category: "GANADO", contract_value: "2.400.000", currency: "USD" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.field, "contract_value");

  // El mismo valor, metido en el objeto anidado del resumen comercial. El
  // middleware que acepta las dos convenciones solo toca el primer nivel, así
  // que si solo se validara arriba, esto entraría por el lado.
  const anidado = await call("POST", "/operations",
    { product_category: "GANADO", commercial_data: { summary: { contractValue: "2.400.000" } } });
  assert.equal(anidado.status, 400, JSON.stringify(anidado.body));
  assert.equal(anidado.body.field, "contractValue");
});

test("el valor del contrato bueno se guarda como número", async () => {
  const r = await call("POST", "/operations", {
    product_category: "GANADO", currency: "USD",
    shipment_qty: 1500, unit_price: "2.5", contract_value: "2400000",
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const o = db.prepare(
    "SELECT contract_value c, shipment_qty q, unit_price u FROM operations WHERE id=?")
    .get(r.body.id ?? r.body.operation?.id);
  assert.equal(typeof o.c, "number");
  assert.equal(o.c, 2_400_000);
  assert.equal(o.q, 1500);
  assert.equal(o.u, 2.5);
});

// ─── 4 · El VGM del contenedor ──────────────────────────────────────────────

test("el VGM, que se declara por ley, no entra ambiguo", async () => {
  const op = await call("POST", "/operations-logistics",
    { source_type: "MANUAL", origin_country: "CO", destination_country: "IQ",
      product_name: "Bovinos en pie" });
  assert.ok([200, 201].includes(op.status), JSON.stringify(op.body));
  const opId = op.body.id ?? op.body.op?.id;

  const mal = await call("POST", `/operations-logistics/${opId}/containers`,
    { container_number: "MSCU1234567", vgm_kg: "28.000" });
  assert.equal(mal.status, 400, JSON.stringify(mal.body));
  assert.equal(mal.body.field, "vgm_kg");

  const bien = await call("POST", `/operations-logistics/${opId}/containers`,
    { container_number: "MSCU1234567", gross_weight_kg: "27500", vgm_kg: "28000" });
  assert.equal(bien.status, 201, JSON.stringify(bien.body));
  const c = db.prepare("SELECT vgm_kg v, gross_weight_kg g FROM logistics_containers WHERE id=?")
    .get(bien.body.id);
  assert.equal(typeof c.v, "number");
  assert.equal(c.v, 28000);
  assert.equal(c.g, 27500);
});

// ─── 5 · Las mediciones del permiso de trabajo ──────────────────────────────

test("una medición ambigua no firma un permiso de trabajo", async () => {
  // El H2S y el CO se miden en PARTES POR MILLÓN y sus cifras peligrosas están
  // en los cientos y los miles. 1.500 ppm de H2S mata en segundos; guardado
  // como 1,5 ppm se lee como aire limpio. Y estas dos columnas NO SE
  // COMPROBABAN EN ABSOLUTO: el validador miraba el oxígeno y el LEL del
  // espacio confinado, y nada más.
  const r = await call("POST", "/sst/permits", {
    permit_type: "ESPACIO_CONFINADO", task: "Limpieza de tanque", atmosphere_o2: 20.9,
    atmosphere_h2s: "1.500", rescue_plan: "Plan de rescate con trípode",
    valid_from: "2026-12-11T06:00", valid_until: "2026-12-11T18:00",
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok((r.body.errors || []).includes("H2S_MEASUREMENT_AMBIGUOUS"),
    `el permiso no rechazó el H2S ambiguo: ${JSON.stringify(r.body)}`);
});

test("las mediciones se comprueban en TODOS los tipos de permiso", async () => {
  // Antes se miraban solo las del tipo que las exige, y eso deja dos agujeros:
  // las que ningún tipo exige no se comprobaban nunca, y una medición cargada
  // en un permiso de otro tipo entraba cruda y se MOSTRABA igual.
  const r = await call("POST", "/sst/permits", {
    permit_type: "TRABAJO_CALIENTE", task: "Soldadura en bodega",
    hot_work_guard: "Vigía con extintor", atmosphere_co: "1.200",
    valid_from: "2026-12-11T06:00", valid_until: "2026-12-11T18:00",
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok((r.body.errors || []).includes("CO_MEASUREMENT_AMBIGUOUS"), JSON.stringify(r.body));
});

test("el permiso bueno se emite y guarda sus mediciones como números", async () => {
  const r = await call("POST", "/sst/permits", {
    permit_type: "ESPACIO_CONFINADO", task: "Limpieza de tanque",
    atmosphere_o2: "20.9", atmosphere_lel: "0", atmosphere_h2s: "5", atmosphere_co: "25",
    rescue_plan: "Plan de rescate con trípode",
    valid_from: "2026-12-11T06:00", valid_until: "2026-12-11T18:00",
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  const id = r.body.id ?? r.body.data?.id;
  const p = db.prepare(`SELECT atmosphere_o2 o, atmosphere_lel l, atmosphere_h2s h,
    atmosphere_co c FROM sst_work_permits WHERE id=?`).get(id);
  for (const [k, v] of Object.entries({ o: 20.9, l: 0, h: 5, c: 25 })) {
    assert.equal(typeof p[k], "number", `${k} quedó como ${typeof p[k]}: ${JSON.stringify(p[k])}`);
    assert.equal(p[k], v);
  }
});

test("una medición con coma decimal sigue rechazándose, y ahora dice cómo escribirla", async () => {
  // Esto ya lo defendía `medicionIlegible` desde el defecto 29. Queda fijado
  // para que el lector nuevo no afloje lo que ya estaba cerrado.
  const r = await call("POST", "/sst/permits", {
    permit_type: "ESPACIO_CONFINADO", task: "Limpieza de tanque", atmosphere_o2: "20,9",
    rescue_plan: "Plan de rescate con trípode",
    valid_from: "2026-12-11T06:00", valid_until: "2026-12-11T18:00",
  });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.ok((r.body.errors || []).some(e => /OXYGEN_MEASUREMENT_(AMBIGUOUS|UNREADABLE)/.test(e)),
    JSON.stringify(r.body));
});
