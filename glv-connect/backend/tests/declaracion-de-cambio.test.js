"use strict";
// GOS-68 · Declaración de cambio por exportación de bienes.
//
// POR QUÉ ESTE MÓDULO EXISTE
//
// Toda exportación de bienes desde Colombia obliga a reintegrar las divisas por
// el mercado cambiario y a declararlo ante el Banco de la República. El
// documento contable lo dice así: «es obligatoria y se olvida (…) No es un
// documento de la DIAN y se olvida justamente por eso».
//
// Así que el valor del módulo no es producir un formulario —ese lo diligencia
// el banco con los datos— sino la LISTA de exportaciones cuyo reintegro nadie
// declaró.
//
// LO QUE ESTAS PRUEBAS PROTEGEN, Y ES SOBRE TODO UNA COSA
//
// QUE EL SISTEMA NO AFIRME UN PLAZO QUE NO PUEDE SOSTENER.
//
// Investigando no pude establecer el plazo vigente de reintegro: una fuente da
// seis meses desde la recepción de las divisas citando la Resolución Externa 8
// de 2000 —que pudo ser reemplazada— y un documento de 2016 habla de cinco días
// hábiles para presentar el formulario. Son cosas distintas.
//
// Un vencimiento inventado es peor que ninguno: se cumple a destiempo creyendo
// que se cumplió a tiempo. Es la misma disciplina que GOS-52 aplicó al plazo del
// FURAT, y la que GOS-61 pudo levantar solo cuando existió el calendario.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

process.env.DB_PATH = process.env.DB_PATH || ":memory:";
process.env.JWT_SECRET = process.env.JWT_SECRET || "prueba-cambio";

const db = require("../db/database");
const fx = require("../services/fxDeclarations");

let seq = 0;
function usuario(nombre, rol, { org = null } = {}) {
  const oid = org ?? db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const id = db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES (?,'x',?,?,?,1,?)`)
    .run(`${nombre}_${++seq}`, rol, nombre, `${nombre}${seq}@t.glv`, oid)
    .lastInsertRowid;
  const u = { id, username: `${nombre}_${seq}`, role: rol };
  return { ...u, token: jwt.sign(u, process.env.JWT_SECRET, { expiresIn: "1h" }) };
}

const FINANZAS = usuario("fx_fin", "SUPER_ADMIN");
const OPERARIO = usuario("fx_oper", "OPERADOR");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use("/fx-declarations", require("../routes/fx-declarations"));

let server, base;
before(() => new Promise((listo) => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => {
    base = `http://127.0.0.1:${server.address().port}`;
    listo();
  });
}));
after(() => server.close());

async function call(metodo, ruta, quien, cuerpo) {
  const res = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json", Cookie: `glv_token=${quien.token}` },
    body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
  });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── LOS NUMERALES NACEN SIN CONFIRMAR ──────────────────────────────────────

test("los cuatro numerales están cargados y NINGUNO confirmado", async () => {
  // Es lo que distingue una referencia que yo busqué de una norma que alguien
  // verificó. Las fuentes que encontré son de 2016 a 2023, hubo una
  // actualización a finales de 2023 y no se pudo establecer cuál rige hoy.
  const r = await call("GET", "/fx-declarations/catalogs", FINANZAS);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const codigos = r.body.numerals.map(n => n.code).sort();
  assert.deepEqual(codigos, ["1043", "1044", "1060", "1061"]);
  assert.equal(r.body.numerals_sin_confirmar, 4,
    "si alguno naciera confirmado, el sistema estaría afirmando una norma que " +
    "nadie verificó");
  for (const n of r.body.numerals) {
    assert.equal(n.confirmed, 0);
    assert.ok(n.source, "cada uno tiene que decir de dónde salió");
    assert.match(n.note, /NO verificada|no se pudo establecer/i);
  }
});

test("confirmar un numeral exige decir contra QUÉ", async () => {
  const sinFuente = await call("POST",
    "/fx-declarations/numerales/1044/confirmar", FINANZAS, {});
  assert.equal(sinFuente.status, 400);
  assert.equal(sinFuente.body.error, "FUENTE_REQUERIDA");
  assert.match(sinFuente.body.detail, /apariencia de verificado/);

  const ok = await call("POST", "/fx-declarations/numerales/1044/confirmar",
    FINANZAS, { source: "DCIP-83 vigente desde noviembre de 2023, capítulo 3" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  // Y no se confirma dos veces: la segunda reescribiría quién respondió.
  const otra = await call("POST", "/fx-declarations/numerales/1044/confirmar",
    FINANZAS, { source: "otra vez" });
  assert.equal(otra.status, 409);
  assert.equal(otra.body.error, "YA_CONFIRMADO");
});

// ─── EL PLAZO NO SE INVENTA ─────────────────────────────────────────────────

test("sin plazo configurado, NO se afirma ninguna fecha de vencimiento", async () => {
  // ESTA ES LA PRUEBA QUE IMPORTA DE TODO EL ARCHIVO
  //
  // No pude establecer el plazo vigente. Un vencimiento inventado es peor que
  // ninguno: se cumple a destiempo creyendo que se cumplió a tiempo.
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: "125000.50", numeral: "1044",
    export_declaration: "DEX-2026-0001",
    export_declaration_date: "2026-11-10" });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.vence_el, null,
    "sin plazo cargado no puede salir una fecha de vencimiento");
  assert.match(a.body.plazo_nota, /no afirma ninguna fecha/);
  // Y la nota dice POR QUÉ, con las dos fuentes que se contradicen.
  assert.match(a.body.plazo_nota, /seis meses/);
  assert.match(a.body.plazo_nota, /no coinciden ni en la cantidad de días/);
  // EL TEXTO NO PUEDE PROMETER DÍAS HÁBILES
  //
  // Mi primera versión decía «otra fuente da cinco días HÁBILES», y lo marcó
  // `tests/plazos-habiles.test.js`: un módulo que promete días hábiles en un
  // mensaje y hace cuentas de fechas tiene que usar el calendario de festivos,
  // o los está contando a mano. Tenía razón en la forma aunque yo citara una
  // fuente: el lector no distingue «el sistema le promete días hábiles» de
  // «una fuente habla de días hábiles».
  assert.ok(!/d[íi]as h[áa]biles/i.test(a.body.plazo_nota),
    "la nota no puede nombrar días hábiles: este módulo no los calcula y " +
    "nombrarlos haría leer que podría");
});

test("el plazo exige fuente: un vencimiento sin norma no se defiende", async () => {
  const sinFuente = await call("POST", "/fx-declarations/plazo", FINANZAS,
    { days: 180 });
  assert.equal(sinFuente.status, 400);
  assert.equal(sinFuente.body.error, "FUENTE_REQUERIDA");
  assert.match(sinFuente.body.detail, /el sistema no pudo establecerlo por su cuenta/);

  const ok = await call("POST", "/fx-declarations/plazo", FINANZAS,
    { days: 180, source: "DCIP-83, confirmado con el IMC el 2026-12-08" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.reintegro_days, 180);
});

test("con plazo cargado, el vencimiento se calcula desde la fecha del DEX", async () => {
  // El plazo se cuenta desde la declaración de exportación, no desde que
  // alguien creó el registro en el sistema.
  const r = await call("GET", "/fx-declarations/pendientes", FINANZAS);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.plazo_dias, 180);

  const dela = r.body.pendientes.find(p => p.export_declaration === "DEX-2026-0001");
  assert.ok(dela, "la declaración abierta tiene que estar pendiente");
  assert.equal(dela.vence_el, "2027-05-09", "10 de noviembre más 180 días");
  assert.equal(dela.vencido, false);
  assert.ok(dela.dias_para_vencer > 0);
});

test("con plazo pero SIN fecha de DEX, tampoco se afirma un vencimiento", async () => {
  // Las dos cosas, o ninguna fecha. Es la diferencia entre «no se sabe» y
  // «todavía hay tiempo».
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: 9000, numeral: "1044" });
  assert.equal(a.status, 201, JSON.stringify(a.body));

  const r = await call("GET", "/fx-declarations/pendientes", FINANZAS);
  const mia = r.body.pendientes.find(p => p.id === a.body.id);
  assert.equal(mia.vence_el, null);
  assert.match(mia.vencimiento_nota, /Falta la fecha de la declaración de exportación/);
});

test("el plazo se cuenta en días CORRIDOS, y se dice por qué", () => {
  // No se usan hábiles porque no se pudo establecer que el plazo cambiario lo
  // sea, y contarlos hábiles movería el vencimiento A FAVOR del exportador, que
  // es el lado peligroso.
  //
  // Es la decisión inversa a GOS-61: allá el plazo del FURAT sí es en días
  // hábiles porque la norma lo dice y el calendario existe. Acá la norma no se
  // pudo establecer.
  const alc = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const v = fx.vencimiento(alc, "2026-11-10");
  assert.equal(v.vence_el, "2027-05-09");
  assert.match(v.plazo_nota, /CORRIDOS/);
  assert.match(v.plazo_nota, /el más conservador/);
  assert.ok(!/h[áa]biles/i.test(v.plazo_nota),
    "tampoco acá: nombrar la otra clase de día haría leer que el sistema " +
    "podría calcularla");
});

// ─── Declarar ───────────────────────────────────────────────────────────────

test("declarar exige el intermediario del mercado cambiario", async () => {
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: 40000, numeral: "1044",
    export_declaration: "DEX-2026-0002", export_declaration_date: "2026-11-01" });
  const r = await call("POST", `/fx-declarations/${a.body.id}/declarar`, FINANZAS,
    { reintegro_at: "2026-12-01" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "IMC_REQUERIDO");
  assert.match(r.body.detail, /no se puede rastrear/);
});

test("un reintegro con fecha FUTURA se rechaza", async () => {
  // Un reintegro que no ha ocurrido no se declara, y una fecha hacia adelante
  // hace que todo plazo parezca cumplido. Es el mismo cuidado que las fechas de
  // un reclamo —defecto 34—.
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: 40000, numeral: "1044" });
  const r = await call("POST", `/fx-declarations/${a.body.id}/declarar`, FINANZAS,
    { reintegro_at: "2099-01-01", imc_name: "Bancolombia" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "FECHA_FUTURA");
});

test("la tasa se lee bien y el equivalente en pesos se CONVIERTE", async () => {
  // «3.950,25» son tres mil novecientos cincuenta con veinticinco, no 3,95:
  // `parseRate` lo lee con la convención del peso. Y el equivalente se obtiene
  // CONVIRTIENDO, no multiplicando: multiplicar deja el resultado en la moneda
  // original e ignora la diferencia de exponentes.
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: "125000.50", numeral: "1044",
    export_declaration: "DEX-2026-0003", export_declaration_date: "2026-11-05" });
  const r = await call("POST", `/fx-declarations/${a.body.id}/declarar`, FINANZAS,
    { reintegro_at: "2026-12-01", imc_name: "Bancolombia",
      exchange_rate: "3.950,25", bank_reference: "BC-77231" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.exchange_rate, 3950.25);
  assert.equal(r.body.amount_cop, 493783225.13,
    "125 000,50 × 3 950,25 = 493 783 225,125, redondeado a 493 783 225,13");
});

test("declarar sin la referencia del banco se permite pero AVISA", async () => {
  // Es lo único que prueba que la declaración se presentó. No se bloquea porque
  // el número llega después de radicar.
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: 1000, numeral: "1044" });
  const r = await call("POST", `/fx-declarations/${a.body.id}/declarar`, FINANZAS,
    { reintegro_at: "2026-12-01", imc_name: "Davivienda" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.aviso, /lo único que prueba que la declaración se presentó/);
});

test("una declarada sale de pendientes", async () => {
  const antes = await call("GET", "/fx-declarations/pendientes", FINANZAS);
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "EUR", amount: 7000, numeral: "1044" });
  await call("POST", `/fx-declarations/${a.body.id}/declarar`, FINANZAS,
    { reintegro_at: "2026-12-02", imc_name: "BBVA" });
  const despues = await call("GET", "/fx-declarations/pendientes", FINANZAS);
  assert.ok(!despues.body.pendientes.some(p => p.id === a.body.id));
  void antes;
});

// ─── «No aplica» exige motivo ───────────────────────────────────────────────

test("«no aplica» SIN motivo se rechaza: salvaría la lista de pendientes a costa de vaciarla",
  async () => {
    // Sin motivo, «no aplica» es indistinguible de «se olvidó», y la lista
    // dejaría de servir en cuanto alguien la limpiara marcando todo.
    const a = await call("POST", "/fx-declarations", FINANZAS, {
      currency: "USD", amount: 500, numeral: "1044" });
    const r = await call("POST", `/fx-declarations/${a.body.id}/no-aplica`,
      FINANZAS, {});
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "MOTIVO_REQUERIDO");
    assert.match(r.body.detail, /no se distingue de «se olvidó»/);

    const ok = await call("POST", `/fx-declarations/${a.body.id}/no-aplica`,
      FINANZAS, { reason: "la venta se facturó a un cliente domiciliado en Colombia" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const fila = db.prepare(
      "SELECT status, exemption_reason FROM fx_declarations WHERE id = ?")
      .get(a.body.id);
    assert.equal(fila.status, "NO_APLICA");
    assert.match(fila.exemption_reason, /domiciliado en Colombia/);
  });

test("una exención equivocada se puede deshacer, con motivo", async () => {
  const a = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: 500, numeral: "1044" });
  await call("POST", `/fx-declarations/${a.body.id}/no-aplica`, FINANZAS,
    { reason: "se creyó que era venta nacional" });
  const r = await call("POST", `/fx-declarations/${a.body.id}/reabrir`, FINANZAS,
    { reason: "el cliente resultó domiciliado en Panamá: sí hay exportación" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "PENDIENTE");

  // El motivo de la exención anterior NO se borra: el régimen cambiario lo
  // revisa la autoridad años después.
  const fila = db.prepare(
    "SELECT exemption_reason FROM fx_declarations WHERE id = ?").get(a.body.id);
  assert.match(fila.exemption_reason, /se creyó que era venta nacional/);
  assert.match(fila.exemption_reason, /REABIERTA/);
});

// ─── Lo que falta en los datos mínimos, dicho ───────────────────────────────

test("abrir sin numeral y sin DEX se permite pero dice qué falta", async () => {
  // Los datos mínimos los exige la norma; el registro se abre igual porque al
  // exportar todavía no se conocen todos, y perder la obligación por eso sería
  // volver al problema que el módulo resuelve.
  const r = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: 3000 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.aviso, /SIN numeral cambiario/);
  assert.match(r.body.aviso, /declaración de exportación \(DEX\)/);
});

test("un monto que no se entiende se rechaza", async () => {
  const r = await call("POST", "/fx-declarations", FINANZAS, {
    currency: "USD", amount: "no es un número" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "MONTO_INVALIDO");
});

test("un monto en cero o negativo se rechaza", async () => {
  for (const amount of [0, -5]) {
    const r = await call("POST", "/fx-declarations", FINANZAS,
      { currency: "USD", amount });
    assert.equal(r.body.error, "MONTO_INVALIDO", `con ${amount}`);
  }
});

// ─── Permisos y fronteras ───────────────────────────────────────────────────

test("un operario no abre ni declara", async () => {
  const a = await call("POST", "/fx-declarations", OPERARIO,
    { currency: "USD", amount: 100, numeral: "1044" });
  assert.ok(a.status === 403 || a.status === 401, `dio ${a.status}`);
});

test("fijar el plazo y confirmar un numeral piden la puerta alta", async () => {
  // Las dos cosas afirman algo sobre la NORMA, no sobre una operación: un plazo
  // mal cargado mueve todos los vencimientos.
  const medio = usuario("fx_medio", "AGENTE");
  const p = await call("POST", "/fx-declarations/plazo", medio,
    { days: 30, source: "me lo dijeron" });
  assert.ok(p.status === 403 || p.status === 401, `plazo dio ${p.status}`);
  const n = await call("POST", "/fx-declarations/numerales/1060/confirmar", medio,
    { source: "me lo dijeron también" });
  assert.ok(n.status === 403 || n.status === 401, `numeral dio ${n.status}`);
});

test("una declaración de otra empresa del grupo no se ve ni se toca", async () => {
  const otraOrg = db.prepare(`INSERT INTO organizations
    (code, name, legal_name, kind, base_currency)
    VALUES ('FXX','Otra','Otra SAS','CLIENTE','COP')`).run().lastInsertRowid;
  const ajeno = usuario("fx_ajeno", "SUPER_ADMIN", { org: otraOrg });

  const a = await call("POST", "/fx-declarations", ajeno,
    { currency: "USD", amount: 8000, numeral: "1044" });
  assert.equal(a.status, 201, JSON.stringify(a.body));

  const r = await call("POST", `/fx-declarations/${a.body.id}/declarar`, FINANZAS,
    { reintegro_at: "2026-12-01", imc_name: "Bancolombia" });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, "NO_DISPONIBLE");
  assert.match(r.body.detail, /no existe o no es de su organización/);

  const pend = await call("GET", "/fx-declarations/pendientes", FINANZAS);
  assert.ok(!pend.body.pendientes.some(p => p.id === a.body.id));
});

test("el plazo es POR EMPRESA: el de GLV no es el de otra", async () => {
  // `fx_settings` tiene una fila por organización. Si fuera global, cargar el
  // plazo de una empresa movería los vencimientos de todas.
  const otraOrg = db.prepare("SELECT id FROM organizations WHERE code='FXX'").get().id;
  const ajeno = usuario("fx_ajeno2", "SUPER_ADMIN", { org: otraOrg });
  const suyo = await call("GET", "/fx-declarations/catalogs", ajeno);
  assert.equal(suyo.body.reintegro_days, null,
    "la otra empresa no heredó el plazo que cargó GLV");
  const deGlv = await call("GET", "/fx-declarations/catalogs", FINANZAS);
  assert.equal(deGlv.body.reintegro_days, 180);
});
