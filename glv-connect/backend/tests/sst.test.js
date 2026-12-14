"use strict";
// Seguridad y Salud en el Trabajo — cálculos legales y controles de vida.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-sst";

const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const db = require("../db/database");
const sst = require("../services/occupationalSafety");
const router = require("../routes/sst");

// GOS-56 · Los usuarios de prueba llevan organización, como los de verdad.
//
// POR QUÉ HIZO FALTA
//
// Al acotar las tablas de SST por empresa, `tenant.scope` empezó a fallar
// cerrado para estos usuarios: no tenían `organization_id`. Y fallar cerrado es
// lo correcto —un usuario sin organización no es un administrador, está mal
// configurado, y el servicio lo dice con esas palabras—.
//
// El arnés era menos realista que el código: el alta real de un usuario pasa
// por `routes/admin.js`, que sí asigna la organización, y la migración de
// `db/schema/tenancy.js` le pone la propia a todo usuario que no la tenga. Un
// usuario sin empresa no existe en producción.
//
// Es la segunda vez que me pasa lo mismo en esta sesión: `mkDispatch` creaba
// despachos sin dueño, algo que `entityCreate` nunca produce.
function mkUser(u, r) {
  const org = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;
  db.prepare(`INSERT OR IGNORE INTO users
                (username,password,role,name,email,active,organization_id)
              VALUES (?,'x',?,?,?,1,?)`).run(u, r, u, `${u}@t.local`, org);
  db.prepare("UPDATE users SET organization_id = ? WHERE username = ? AND organization_id IS NULL")
    .run(org, u);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}
const ADMIN_ID = mkUser("sst_admin", "SUPER_ADMIN");
const OPER_ID  = mkUser("sst_oper",  "LOGISTICS");
const tok = (id, u, r) => jwt.sign({ id, username: u, role: r }, process.env.JWT_SECRET, { expiresIn: "1h" });
const ADMIN = tok(ADMIN_ID, "sst_admin", "SUPER_ADMIN");
const OPER  = tok(OPER_ID,  "sst_oper",  "LOGISTICS");
// GOS-56 · Estas pruebas llaman al servicio directamente, así que tienen que
// pasar el usuario igual que lo hace la ruta: desde que las tablas de SST se
// acotan por empresa, un cálculo sin usuario devuelve vacío —falla cerrado— y
// eso es correcto. Lo que estas pruebas miden es la ARITMÉTICA del indicador,
// no el alcance, así que el usuario va como dato del montaje.
const QUIEN = { id: ADMIN_ID, username: "sst_admin", role: "SUPER_ADMIN" };


const app = express();
app.use(express.json()); app.use(cookieParser());
app.use("/sst", router);
let server, base;
before(() => new Promise(r => {
  server = http.createServer(app);
  server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; r(); });
}));
after(() => server.close());

async function call(method, path, token, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Cookie: `glv_token=${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
}

// ─── GTC 45 ──────────────────────────────────────────────────────────────────

test("el nivel de riesgo es probabilidad por consecuencia", () => {
  const r = sst.gtc45({ nd: 6, ne: 3, nc: 25 });
  assert.equal(r.np, 18);
  assert.equal(r.nr, 450);
});

test("un riesgo de 600 o más es no aceptable", () => {
  assert.equal(sst.gtc45({ nd: 10, ne: 4, nc: 100 }).risk_level, "I");
  assert.equal(sst.gtc45({ nd: 10, ne: 3, nc: 25 }).acceptability, "NO_ACEPTABLE");
});

test("los cuatro niveles se asignan en sus rangos", () => {
  assert.equal(sst.gtc45({ nd: 10, ne: 4, nc: 100 }).risk_level, "I");
  assert.equal(sst.gtc45({ nd: 6,  ne: 3, nc: 25  }).risk_level, "II");
  assert.equal(sst.gtc45({ nd: 2,  ne: 3, nc: 10  }).risk_level, "III");
  assert.equal(sst.gtc45({ nd: 2,  ne: 1, nc: 10  }).risk_level, "IV");
});

test("sin los tres factores no se calcula el riesgo", () => {
  assert.equal(sst.gtc45({ nd: 6, ne: 3 }), null);
  assert.equal(sst.gtc45({ nd: "x", ne: 3, nc: 25 }), null);
});

// Recorre combinaciones reales de la escala GTC 45.
for (const nd of [0, 2, 6, 10]) {
  for (const ne of [1, 2, 3, 4]) {
    for (const nc of [10, 25, 60, 100]) {
      test(`GTC45 coherente con ND${nd} NE${ne} NC${nc}`, () => {
        const r = sst.gtc45({ nd, ne, nc });
        assert.equal(r.nr, nd * ne * nc);
        assert.ok(["I", "II", "III", "IV"].includes(r.risk_level));
      });
    }
  }
}

// ─── Permisos de trabajo: controles de vida ──────────────────────────────────

test("un espacio confinado exige medir el oxígeno", () => {
  const e = sst.validatePermit({ permit_type: "ESPACIO_CONFINADO", task: "Limpieza",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00", rescue_plan: "Brigada" });
  assert.ok(e.includes("OXYGEN_MEASUREMENT_REQUIRED"));
});

test("el oxígeno fuera del rango seguro bloquea el permiso", () => {
  for (const o2 of [15, 17, 19.4, 23.6, 25]) {
    const e = sst.validatePermit({ permit_type: "ESPACIO_CONFINADO", task: "x",
      valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00",
      atmosphere_o2: o2, rescue_plan: "Brigada" });
    assert.ok(e.includes("OXYGEN_OUT_OF_RANGE"), `oxígeno ${o2} debió bloquearse`);
  }
});

test("el oxígeno dentro del rango pasa", () => {
  for (const o2 of [19.5, 20.9, 23.5]) {
    const e = sst.validatePermit({ permit_type: "ESPACIO_CONFINADO", task: "x",
      valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00",
      atmosphere_o2: o2, rescue_plan: "Brigada" });
    assert.ok(!e.includes("OXYGEN_OUT_OF_RANGE"), `oxígeno ${o2} no debió bloquearse`);
  }
});

test("un límite de explosividad alto bloquea el permiso", () => {
  const e = sst.validatePermit({ permit_type: "ESPACIO_CONFINADO", task: "x",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00",
    atmosphere_o2: 20.9, atmosphere_lel: 12, rescue_plan: "Brigada" });
  assert.ok(e.includes("LEL_TOO_HIGH"));
});

test("un espacio confinado sin plan de rescate no se autoriza", () => {
  const e = sst.validatePermit({ permit_type: "ESPACIO_CONFINADO", task: "x",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00", atmosphere_o2: 20.9 });
  assert.ok(e.includes("RESCUE_PLAN_REQUIRED"));
});

test("un trabajo en alturas exige altura y plan de rescate", () => {
  const e = sst.validatePermit({ permit_type: "ALTURAS", task: "x",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  assert.ok(e.includes("HEIGHT_REQUIRED"));
  assert.ok(e.includes("RESCUE_PLAN_REQUIRED"));
});

test("por debajo de metro y medio no es trabajo en alturas", () => {
  const e = sst.validatePermit({ permit_type: "ALTURAS", task: "x",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00",
    height_meters: 1.2, rescue_plan: "x" });
  assert.ok(e.includes("HEIGHT_BELOW_THRESHOLD"));
});

test("el trabajo en caliente exige vigilante contra incendio", () => {
  const e = sst.validatePermit({ permit_type: "TRABAJO_CALIENTE", task: "Soldadura",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  assert.ok(e.includes("FIRE_GUARD_REQUIRED"));
});

test("un tipo de permiso inventado se rechaza", () => {
  assert.ok(sst.validatePermit({ permit_type: "INVENTADO", task: "x",
    valid_from: "a", valid_until: "b" }).includes("INVALID_PERMIT_TYPE"));
});

test("la vigencia debe terminar después de empezar", () => {
  const e = sst.validatePermit({ permit_type: "TRABAJO_CALIENTE", task: "x",
    valid_from: "2026-12-06 17:00", valid_until: "2026-12-06 08:00", hot_work_guard: "Juan" });
  assert.ok(e.includes("INVALID_VALIDITY_RANGE"));
});

test("un permiso correcto no arroja errores", () => {
  assert.equal(sst.validatePermit({ permit_type: "ESPACIO_CONFINADO", task: "Limpieza de bodega",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00",
    atmosphere_o2: 20.9, atmosphere_lel: 0, rescue_plan: "Brigada en sitio" }).length, 0);
});

test("un permiso vencido se reporta como vencido", () => {
  assert.equal(sst.permitStatus({ status: "ABIERTO", valid_until: "2020-01-01 17:00" }), "VENCIDO");
});

test("un permiso anulado no se reporta vencido", () => {
  assert.equal(sst.permitStatus({ status: "ANULADO", valid_until: "2020-01-01 17:00" }), "ANULADO");
});

// ─── Permisos por HTTP ───────────────────────────────────────────────────────

test("sin sesión no se emite un permiso", async () => {
  const res = await fetch(`${base}/sst/permits`, { method: "POST" });
  assert.equal(res.status, 401);
});

test("emitir un permiso exige nivel de aprobación", async () => {
  const r = await call("POST", "/sst/permits", OPER, { permit_type: "TRABAJO_CALIENTE",
    task: "x", valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00",
    hot_work_guard: "Juan" });
  assert.equal(r.status, 403);
});

test("el permiso inválido devuelve la lista de errores", async () => {
  const r = await call("POST", "/sst/permits", ADMIN, { permit_type: "ESPACIO_CONFINADO",
    task: "Limpieza", valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "PERMIT_INVALID");
  assert.ok(r.body.errors.includes("OXYGEN_MEASUREMENT_REQUIRED"));
});

test("un permiso válido se emite con consecutivo", async () => {
  const r = await call("POST", "/sst/permits", ADMIN, { permit_type: "ALTURAS",
    task: "Inspección de arrume", height_meters: 4, rescue_plan: "Brigada",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  assert.equal(r.status, 200);
  // GOS-126 · El código lleva la EMPRESA —`PT-GLV-2026-0001`— porque dos
  // empresas del grupo no comparten numeración, y el código dice cuál lo
  // emitió sin tener que ir a buscar la fila.
  assert.match(r.body.permit_number, /^PT-[A-Z]+-\d{4}-\d{4}$/,
    `el consecutivo tiene que llevar la empresa: ${r.body.permit_number}`);
});

test("un permiso cerrado no se cierra dos veces", async () => {
  const p = await call("POST", "/sst/permits", ADMIN, { permit_type: "TRABAJO_CALIENTE",
    task: "Soldadura", hot_work_guard: "Pedro",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  await call("POST", `/sst/permits/${p.body.id}/close`, ADMIN);
  const again = await call("POST", `/sst/permits/${p.body.id}/close`, ADMIN);
  assert.equal(again.body.error, "NOT_OPEN");
});

test("anular un permiso exige motivo", async () => {
  const p = await call("POST", "/sst/permits", ADMIN, { permit_type: "TRABAJO_CALIENTE",
    task: "x", hot_work_guard: "Ana",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  const r = await call("POST", `/sst/permits/${p.body.id}/cancel`, ADMIN, {});
  assert.equal(r.body.error, "REASON_REQUIRED");
});

// Defecto 56 · Un permiso CERRADO no se anula.
//
// `cancel` no miraba el estado. Un permiso cerrado —el trabajo se hizo y se
// firmó la constancia— pasaba a ANULADO, que es el estado de lo que NUNCA se
// ejecutó, y conservaba su `closed_at`: quedaba anulado y cerrado a la vez.
//
// Lo que desaparece con eso es el registro de que el trabajo se hizo, que es
// justo el papel que se presenta en una investigación de accidente.
test("un permiso CERRADO no se puede anular: borraría el registro del trabajo", async () => {
  const p = await call("POST", "/sst/permits", ADMIN, { permit_type: "TRABAJO_CALIENTE",
    task: "Soldadura en tanque", hot_work_guard: "Luisa",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  await call("POST", `/sst/permits/${p.body.id}/close`, ADMIN);

  const r = await call("POST", `/sst/permits/${p.body.id}/cancel`, ADMIN,
    { reason: "Me equivoqué" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "PERMISO_CERRADO");
  assert.match(r.body.detail, /investigaci/i,
    "el mensaje tiene que decir qué se pierde, o parece una traba arbitraria");

  // Y el permiso sigue CERRADO, no en un estado mixto.
  const fila = db.prepare(
    "SELECT status, closed_at, cancel_reason FROM sst_work_permits WHERE id = ?")
    .get(p.body.id);
  assert.equal(fila.status, "CERRADO");
  assert.ok(fila.closed_at, "conserva la constancia de que el trabajo se hizo");
  assert.equal(fila.cancel_reason, null, "y no quedó un motivo de anulación suelto");
});

test("un permiso ABIERTO sí se anula, con motivo", async () => {
  // La otra mitad: la guarda nueva no puede haber trabado el caso legítimo. Un
  // permiso que se emitió y el trabajo no se hizo es exactamente lo que ANULADO
  // significa.
  const p = await call("POST", "/sst/permits", ADMIN, { permit_type: "TRABAJO_CALIENTE",
    task: "Soldadura", hot_work_guard: "Ana",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  const r = await call("POST", `/sst/permits/${p.body.id}/cancel`, ADMIN,
    { reason: "Se suspendió la maniobra" });
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT status FROM sst_work_permits WHERE id = ?")
    .get(p.body.id).status, "ANULADO");
});

test("un permiso ya anulado no se anula otra vez", async () => {
  const p = await call("POST", "/sst/permits", ADMIN, { permit_type: "TRABAJO_CALIENTE",
    task: "x", hot_work_guard: "Ana",
    valid_from: "2026-12-06 08:00", valid_until: "2026-12-06 17:00" });
  await call("POST", `/sst/permits/${p.body.id}/cancel`, ADMIN, { reason: "Primera" });
  const r = await call("POST", `/sst/permits/${p.body.id}/cancel`, ADMIN, { reason: "Segunda" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "YA_ANULADO");
  // Y el motivo original no se sobreescribe: el segundo intento no reescribe la
  // historia del primero.
  assert.equal(db.prepare("SELECT cancel_reason FROM sst_work_permits WHERE id = ?")
    .get(p.body.id).cancel_reason, "Primera");
});

// ─── Matriz de peligros ──────────────────────────────────────────────────────

test("los peligros de la operación portuaria vienen sembrados", async () => {
  const { body } = await call("GET", "/sst/hazards", ADMIN);
  assert.ok(body.hazards.length >= 10);
  assert.ok(body.hazards.some(h => /espacio confinado/i.test(h.hazard_desc)));
});

test("crear un peligro calcula su nivel de riesgo", async () => {
  const r = await call("POST", "/sst/hazards", ADMIN, { activity: "Prueba",
    hazard_desc: "Peligro de prueba", hazard_class: "FISICO", nd: 10, ne: 4, nc: 100 });
  assert.equal(r.status, 200);
  assert.equal(r.body.nr, 4000);
  assert.equal(r.body.risk_level, "I");
});

test("crear un peligro exige actividad y descripción", async () => {
  assert.equal((await call("POST", "/sst/hazards", ADMIN, { hazard_desc: "x" })).body.error,
    "ACTIVITY_REQUIRED");
  assert.equal((await call("POST", "/sst/hazards", ADMIN, { activity: "x" })).body.error,
    "HAZARD_DESC_REQUIRED");
});

// ─── Elementos de protección ─────────────────────────────────────────────────

test("la entrega de elementos exige persona, documento y elementos", async () => {
  assert.equal((await call("POST", "/sst/ppe", ADMIN, { person_document: "1" })).body.error,
    "PERSON_NAME_REQUIRED");
  assert.equal((await call("POST", "/sst/ppe", ADMIN, { person_name: "Ana" })).body.error,
    "PERSON_DOCUMENT_REQUIRED");
  assert.equal((await call("POST", "/sst/ppe", ADMIN,
    { person_name: "Ana", person_document: "1", items: [] })).body.error, "ITEMS_REQUIRED");
});

test("la entrega queda registrada con sus elementos", async () => {
  const r = await call("POST", "/sst/ppe", ADMIN, { person_name: "Ana Ruiz",
    person_document: "1098765", position: "Operaria de bodega",
    items: [{ tipo: "Casco", talla: "U" }, { tipo: "Botas", talla: "38" }] });
  assert.equal(r.status, 200);
  assert.match(r.body.delivery_code, /^EPP-/);
  const list = await call("GET", "/sst/ppe", ADMIN);
  const d = list.body.deliveries.find(x => x.id === r.body.id);
  assert.equal(d.items.length, 2);
});

// ─── Accidentes ──────────────────────────────────────────────────────────────

test("el accidente exige fecha y descripción", async () => {
  assert.equal((await call("POST", "/sst/incidents", ADMIN, { description: "x" })).body.error,
    "OCCURRED_AT_REQUIRED");
  assert.equal((await call("POST", "/sst/incidents", ADMIN,
    { occurred_at: "2026-12-01 10:00" })).body.error, "DESCRIPTION_REQUIRED");
});

test("un tipo de evento inventado se rechaza", async () => {
  const r = await call("POST", "/sst/incidents", ADMIN, { occurred_at: "2026-12-01 10:00",
    description: "x", incident_type: "INVENTADO" });
  assert.equal(r.body.error, "INVALID_INCIDENT_TYPE");
});

test("el reporte avisa del plazo ante la aseguradora, con la fecha", async () => {
  const r = await call("POST", "/sst/incidents", ADMIN, { occurred_at: "2026-12-01 10:00",
    description: "Golpe en bodega", incident_type: "ACCIDENTE" });
  assert.equal(r.status, 200);
  // GOS-61 · Antes acá bastaba con que el aviso dijera «2 días hábiles» y
  // dejaba la cuenta al lector, que es justo la cuenta que se hace mal cuando
  // hay un festivo en medio. Ahora tiene que decir la FECHA.
  //
  // El 1 de diciembre de 2026 es martes: dos hábiles son el 2 y el 3.
  assert.equal(r.body.vence_el, "2026-12-03");
  assert.match(r.body.aviso, /vence el 2026-12-03/);
  assert.match(r.body.aviso, /dos días hábiles/);
});

test("la investigación exige causas inmediatas, básicas y acciones", async () => {
  const i = await call("POST", "/sst/incidents", ADMIN, { occurred_at: "2026-12-01 10:00",
    description: "x", incident_type: "ACCIDENTE" });
  const r = await call("PATCH", `/sst/incidents/${i.body.id}/investigate`, ADMIN,
    { immediate_causes: "a" });
  assert.equal(r.body.error, "BASIC_CAUSES_REQUIRED");
});

test("la investigación completa cambia el estado", async () => {
  const i = await call("POST", "/sst/incidents", ADMIN, { occurred_at: "2026-12-01 10:00",
    description: "x", incident_type: "ACCIDENTE" });
  const r = await call("PATCH", `/sst/incidents/${i.body.id}/investigate`, ADMIN,
    { immediate_causes: "Piso húmedo", basic_causes: "Falta de señalización",
      actions: "Instalar señalización y drenaje" });
  assert.equal(r.status, 200);
  const row = db.prepare("SELECT status, investigated_at FROM sst_incidents WHERE id = ?").get(i.body.id);
  assert.equal(row.status, "INVESTIGADO");
  assert.ok(row.investigated_at);
});

// ─── Indicadores obligatorios ────────────────────────────────────────────────

test("la frecuencia es accidentes sobre trabajadores por cien", () => {
  const code = `IND-${Date.now()}`;
  db.prepare(`INSERT INTO sst_incidents (incident_code, incident_type, occurred_at, description, organization_id)
              VALUES (?,'ACCIDENTE','2026-07-15 09:00','prueba', (SELECT id FROM organizations WHERE code = 'GLV'))`).run(code);
  const r = sst.computeIndicators({ period: "2026-07", workers: 100 }, QUIEN);
  assert.equal(r.ok, true);
  assert.equal(r.frecuencia.denominator, 100);
  assert.ok(r.frecuencia.result > 0);
});

test("la severidad suma días perdidos y días cargados", () => {
  db.prepare(`INSERT INTO sst_incidents (incident_code, incident_type, occurred_at, description, lost_days, charged_days, organization_id)
              VALUES (?,'ACCIDENTE','2026-08-10 09:00','prueba',10,5, (SELECT id FROM organizations WHERE code = 'GLV'))`).run(`SEV-${Date.now()}`);
  const r = sst.computeIndicators({ period: "2026-08", workers: 50 }, QUIEN);
  assert.equal(r.severidad.numerator, 15);
  assert.equal(r.severidad.result, 30);
});

test("un incidente no cuenta como accidente en los indicadores", () => {
  db.prepare(`INSERT INTO sst_incidents (incident_code, incident_type, occurred_at, description, organization_id)
              VALUES (?,'INCIDENTE','2026-09-10 09:00','casi accidente', (SELECT id FROM organizations WHERE code = 'GLV'))`).run(`INC-${Date.now()}`);
  assert.equal(sst.computeIndicators({ period: "2026-09", workers: 50 }, QUIEN).accidentes, 0);
});

test("los indicadores exigen período válido y trabajadores", () => {
  assert.equal(sst.computeIndicators({ period: "jul", workers: 10 }, QUIEN).error, "INVALID_PERIOD");
  assert.equal(sst.computeIndicators({ period: "2026-07", workers: 0 }, QUIEN).error, "WORKERS_REQUIRED");
});

test("la ruta de indicadores exige el número de trabajadores", async () => {
  const r = await call("GET", "/sst/indicators?period=2026-07", ADMIN);
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "WORKERS_REQUIRED");
});

// ─── Plan anual ──────────────────────────────────────────────────────────────

test("una actividad sin evidencia no cuenta para el avance", async () => {
  const p = await call("POST", "/sst/plans", ADMIN, { year: 2031 });
  await call("POST", `/sst/plans/${p.body.id}/activities`, ADMIN,
    { description: "Capacitación en alturas", planned_date: "2031-01-01", weight: 2 });
  const r = await call("POST", `/sst/plans/${p.body.id}/activities`, ADMIN,
    { description: "Simulacro", planned_date: "2031-01-01", weight: 1 });
  // Marcar ejecutada sin evidencia directamente en la base, saltando la ruta.
  db.prepare("UPDATE sst_plan_activities SET status='EJECUTADA' WHERE id = ?").run(r.body.id);
  const prog = sst.planProgress(p.body.id, "2031-06-01", QUIEN);
  assert.equal(prog.ejecutadas, 0);
  assert.equal(prog.sin_evidencia, 1);
});

test("la ruta rechaza ejecutar sin evidencia", async () => {
  const p = await call("POST", "/sst/plans", ADMIN, { year: 2032 });
  const a = await call("POST", `/sst/plans/${p.body.id}/activities`, ADMIN,
    { description: "x", planned_date: "2032-01-01" });
  const r = await call("POST", `/sst/activities/${a.body.id}/execute`, ADMIN, {});
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "EVIDENCE_REQUIRED");
});

test("el avance pondera por peso", async () => {
  const p = await call("POST", "/sst/plans", ADMIN, { year: 2033 });
  const a1 = await call("POST", `/sst/plans/${p.body.id}/activities`, ADMIN,
    { description: "Pesada", planned_date: "2033-01-01", weight: 3 });
  await call("POST", `/sst/plans/${p.body.id}/activities`, ADMIN,
    { description: "Liviana", planned_date: "2033-01-01", weight: 1 });
  await call("POST", `/sst/activities/${a1.body.id}/execute`, ADMIN, { evidence_ref: "acta.pdf" });
  // 3 de 4 unidades de peso = 75 %
  assert.equal(sst.planProgress(p.body.id, "2033-06-01", QUIEN).avance_pct, 75);
});

test("una fase de mejora inválida se rechaza", async () => {
  const p = await call("POST", "/sst/plans", ADMIN, { year: 2034 });
  const r = await call("POST", `/sst/plans/${p.body.id}/activities`, ADMIN,
    { description: "x", phva: "INVENTADA" });
  assert.equal(r.body.error, "INVALID_PHVA");
});

test("no se crean dos planes del mismo año", async () => {
  await call("POST", "/sst/plans", ADMIN, { year: 2035 });
  assert.equal((await call("POST", "/sst/plans", ADMIN, { year: 2035 })).status, 409);
});

// ─── Autoevaluación ──────────────────────────────────────────────────────────

test("una calificación de 85 o menos obliga plan de mejoramiento", async () => {
  const a = await call("POST", "/sst/assessments", ADMIN, { year: 2041 });
  await call("PUT", `/sst/assessments/${a.body.id}/items`, ADMIN, { items: [
    { standard_code: "1.1.1", standard_name: "Responsable del sistema", max_score: 50, obtained: 40, complies: "SI" },
    { standard_code: "1.1.2", standard_name: "Responsabilidades", max_score: 50, obtained: 40, complies: "SI" },
  ]});
  const s = sst.assessmentScore(a.body.id, QUIEN);
  assert.equal(s.total, 80);
  assert.equal(s.rating, "MODERADAMENTE_ACEPTABLE");
  assert.equal(s.requires_improvement_plan, true);
});

test("una calificación de 86 o más es aceptable", async () => {
  const a = await call("POST", "/sst/assessments", ADMIN, { year: 2042 });
  await call("PUT", `/sst/assessments/${a.body.id}/items`, ADMIN, { items: [
    { standard_code: "1.1.1", standard_name: "x", max_score: 100, obtained: 90, complies: "SI" },
  ]});
  const s = sst.assessmentScore(a.body.id, QUIEN);
  assert.equal(s.rating, "ACEPTABLE");
  assert.equal(s.requires_improvement_plan, false);
});

test("menos de 61 es calificación crítica", async () => {
  const a = await call("POST", "/sst/assessments", ADMIN, { year: 2043 });
  await call("PUT", `/sst/assessments/${a.body.id}/items`, ADMIN, { items: [
    { standard_code: "1.1.1", standard_name: "x", max_score: 100, obtained: 45, complies: "NO" },
  ]});
  assert.equal(sst.assessmentScore(a.body.id, QUIEN).rating, "CRITICO");
});

test("reenviar los ítems actualiza sin duplicar", async () => {
  const a = await call("POST", "/sst/assessments", ADMIN, { year: 2044 });
  const items = [{ standard_code: "2.1.1", standard_name: "x", max_score: 100, obtained: 50, complies: "NO" }];
  await call("PUT", `/sst/assessments/${a.body.id}/items`, ADMIN, { items });
  items[0].obtained = 90; items[0].complies = "SI";
  await call("PUT", `/sst/assessments/${a.body.id}/items`, ADMIN, { items });
  const rows = db.prepare(
    "SELECT COUNT(*) c FROM sst_self_assessment_items WHERE assessment_id = ?").get(a.body.id).c;
  assert.equal(rows, 1);
  assert.equal(sst.assessmentScore(a.body.id, QUIEN).total, 90);
});

// ─── Dato sensible ───────────────────────────────────────────────────────────

test("el examen médico no acepta diagnóstico", async () => {
  const r = await call("POST", "/sst/medical-exams", ADMIN, { person_name: "Ana",
    person_document: "123", exam_type: "INGRESO", performed_at: "2026-12-01",
    diagnosis: "Hipertensión" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "DIAGNOSIS_NOT_ALLOWED");
});

test("el examen médico guarda aptitud y restricciones, no diagnóstico", async () => {
  const r = await call("POST", "/sst/medical-exams", ADMIN, { person_name: "Luis Pérez",
    person_document: "456", exam_type: "PERIODICO", performed_at: "2026-12-01",
    valid_until: "2027-12-01", aptitude: "APTO", restrictions: "Sin trabajo en alturas" });
  assert.equal(r.status, 200);
  const cols = db.prepare("PRAGMA table_info(sst_medical_exams)").all().map(c => c.name);
  assert.ok(!cols.includes("diagnosis"), "la tabla no debe tener columna de diagnóstico");
});

test("el tipo de examen se valida", async () => {
  const r = await call("POST", "/sst/medical-exams", ADMIN, { person_name: "x",
    person_document: "1", exam_type: "INVENTADO", performed_at: "2026-12-01" });
  assert.equal(r.body.error, "INVALID_EXAM_TYPE");
});

// ─── Firma electrónica ───────────────────────────────────────────────────────

// ─── GOS-51 · Estas dos pruebas ejercitaban el firmante MUERTO ──────────────
//
// Llamaban a `sst.signDocument`, que era el firmante viejo: recibía
// `signerName` y `signerRole` tal como venían del cuerpo de la petición. Ese
// era el defecto que GOS-38 cerró —cualquiera firmaba un permiso de alturas con
// el nombre de otro— y la función se quedó exportada, sin ruta, y con estas dos
// pruebas manteniéndola «viva».
//
// Código muerto con el defecto adentro y probado en verde: la peor combinación,
// porque parece sano. Lo encontró `tests/servicio-sin-camino.test.js`.
//
// Se borró la función. Lo que estas dos pruebas afirmaban se afirma ahora sobre
// el firmante REAL, que es el que la ruta usa, y de paso se comprueba lo que la
// versión vieja NO podía comprobar: que el nombre no se pueda mandar.

test("el firmante real exige el resumen del documento", async () => {
  // Sin resumen la firma no detecta alteración: se podría firmar y editar
  // después. La tabla cita la Ley 527 y el Decreto 2364 justamente por esto.
  const d = await call("POST", "/sst/ppe", ADMIN, {
    person_name: "Para firmar", person_document: "CC-firma-1",
    items: [{ item: "Casco", quantity: 1 }] });
  assert.equal(d.status, 200, JSON.stringify(d.body));

  const r = await call("POST", "/sst/sign", ADMIN, {
    entity_type: "sst_ppe_delivery", entity_id: d.body.id, signer_role: "TRABAJADOR" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "RESUMEN_REQUERIDO");
});

test("el nombre del firmante NO se puede mandar en la petición", async () => {
  // Esto es lo que la prueba vieja no podía afirmar, porque el firmante viejo
  // tomaba el nombre del cuerpo. Mandarlo ahora se ignora y lo que queda
  // guardado es la identidad del usuario autenticado.
  const d = await call("POST", "/sst/ppe", ADMIN, {
    person_name: "Para firmar 2", person_document: "CC-firma-2",
    items: [{ item: "Botas", quantity: 1 }] });

  const r = await call("POST", "/sst/sign", ADMIN, {
    entity_type: "sst_ppe_delivery", entity_id: d.body.id,
    signer_role: "TRABAJADOR", document_hash: "h-nombre-ajeno",
    signer_name: "Rosa Díaz", signerName: "Rosa Díaz" });

  // Puede fallar por falta de reautenticación —que es otra guarda, con su
  // propia prueba más abajo— pero en ningún caso puede guardar «Rosa Díaz».
  const guardado = db.prepare(
    `SELECT signer_name FROM sig_signatures
      WHERE entity_type = 'sst_ppe_delivery' AND entity_id = ?`).get(d.body.id);
  if (guardado) {
    assert.notEqual(guardado.signer_name, "Rosa Díaz",
      "el nombre del firmante sale de la base por el id del usuario autenticado");
  } else {
    assert.equal(r.status, 400, "o no firmó, pero no con el nombre de otra persona");
  }
});

// GOS-38 · Estas dos pruebas afirmaban que el NOMBRE DEL FIRMANTE venía del
// cuerpo de la petición: mandaban `signer_name: "Rosa Díaz"` y comprobaban que
// se guardara así. Eso ERA el defecto: cualquiera firmaba con el nombre de
// otro, y en un permiso de alturas eso es la firma que separa a alguien de
// subirse a un andamio.
//
// Ahora el nombre se lee de la base por el id del usuario autenticado, y
// firmar exige volver a escribir la contraseña.
// La reautenticación la REGISTRA el servidor cuando comprueba la contraseña, y
// `firmar` la consulta. La primera versión de estas pruebas mandaba
// `reauth_at` en el cuerpo, igual que el servicio lo recibía de ahí —y eso era
// el agujero: cualquiera mandaba la hora actual y la guarda no guardaba nada.
//
// Acá se registra llamando al servicio, que es lo mismo que hace
// `POST /firmas/reauth` después de verificar la contraseña. Este archivo monta
// solo el router de SST, así que no puede llamar esa ruta por HTTP.
const fm = require("../services/firmas");
const autenticar = (scopeType = null, scopeId = null) =>
  fm.registrarReauth(ADMIN_ID, { scopeType, scopeId });

test("la firma guarda la identidad REAL, la hora y la ubicación", async () => {
  const d = await call("POST", "/sst/ppe", ADMIN, { person_name: "Rosa",
    person_document: "999", items: [{ tipo: "Guantes" }] });
  autenticar();
  const r = await call("POST", "/sst/sign", ADMIN, { entity_type: "sst_ppe_delivery",
    entity_id: d.body.id, signer_role: "TRABAJADOR",
    // Se manda un nombre falso a propósito: tiene que ignorarse.
    signer_name: "Rosa Díaz Falsa",
    document_hash: "abc123", latitude: 10.96, longitude: -74.79 });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const sigs = sst.signaturesOf("sst_ppe_delivery", d.body.id);
  assert.equal(sigs.length, 1);
  assert.notEqual(sigs[0].signer_name, "Rosa Díaz Falsa",
    "el nombre del cuerpo NO puede llegar a la firma");
  assert.ok(sigs[0].signed_at);
  assert.equal(sigs[0].latitude, 10.96);
});

test("sin volver a autenticarse no se firma", async () => {
  // Es lo que distingue una firma de un clic: una sesión abierta en un
  // computador de patio la usa cualquiera que pase.
  const d = await call("POST", "/sst/ppe", ADMIN, { person_name: "Ana",
    person_document: "777", items: [{ tipo: "Botas" }] });
  // SIN registrar la reautenticación a propósito: es lo que esta prueba mide.
  db.prepare("DELETE FROM sig_reauth WHERE user_id = ?").run(ADMIN_ID);
  const r = await call("POST", "/sst/sign", ADMIN, { entity_type: "sst_ppe_delivery",
    entity_id: d.body.id, signer_role: "TRABAJADOR", document_hash: "h-sin-reauth" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "REAUTENTICACION_REQUERIDA");
});

test("mandar la hora en el cuerpo NO vale como reautenticarse", async () => {
  // El agujero que tenía mi primera versión: `reauth_at` llegaba en el cuerpo
  // y cualquiera mandaba la hora actual. La guarda existía y no guardaba nada.
  //
  // Lo encontré al escribir la ruta de reautenticación: cuando tuve que
  // decidir de dónde salía ese campo, se vio que no salía de ninguna parte.
  const d = await call("POST", "/sst/ppe", ADMIN, { person_name: "Luis",
    person_document: "666", items: [{ tipo: "Gafas" }] });
  db.prepare("DELETE FROM sig_reauth WHERE user_id = ?").run(ADMIN_ID);
  const r = await call("POST", "/sst/sign", ADMIN, { entity_type: "sst_ppe_delivery",
    entity_id: d.body.id, signer_role: "TRABAJADOR", document_hash: "h-vieja",
    reauth_at: new Date().toISOString() });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "REAUTENTICACION_REQUERIDA");
});

test("una reautenticación vencida en el servidor tampoco sirve", async () => {
  const d = await call("POST", "/sst/ppe", ADMIN, { person_name: "Marta",
    person_document: "555", items: [{ tipo: "Tapabocas" }] });
  autenticar();
  // Se envejece la fila del SERVIDOR, que es donde vive de verdad.
  db.prepare("UPDATE sig_reauth SET at = ? WHERE user_id = ?")
    .run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), ADMIN_ID);

  const r = await call("POST", "/sst/sign", ADMIN, { entity_type: "sst_ppe_delivery",
    entity_id: d.body.id, signer_role: "TRABAJADOR", document_hash: "h-vencida" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "REAUTENTICACION_REQUERIDA");
});

test("un permiso de trabajo EXIGE que el cargo esté verificado", async () => {
  // En un permiso de alturas la firma es lo único que separa a alguien de
  // subirse a un andamio, así que ahí no basta con marcar el cargo como no
  // verificado: se rechaza. Los demás formatos sí admiten un cargo que el
  // sistema no conoce —un contratista, un testigo— y ahí queda marcado.
  autenticar();
  const r = await call("POST", "/sst/sign", ADMIN, { entity_type: "sst_work_permit",
    entity_id: 1, signer_role: "INTERVENTOR_EXTERNO_QUE_NO_EXISTE",
    document_hash: "h-permiso" });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.error, "CARGO_NO_VERIFICADO");
  assert.ok(Array.isArray(r.body.sus_cargos),
    "el error tiene que decir qué cargos SÍ tiene, o no se puede corregir");
});

test("firmar marca la entrega como firmada", async () => {
  const d = await call("POST", "/sst/ppe", ADMIN, { person_name: "Carlos",
    person_document: "888", items: [{ tipo: "Casco" }] });
  autenticar();
  await call("POST", "/sst/sign", ADMIN, { entity_type: "sst_ppe_delivery",
    entity_id: d.body.id, signer_role: "TRABAJADOR",
    document_hash: "h2" });
  assert.equal(db.prepare("SELECT signed FROM sst_ppe_deliveries WHERE id = ?").get(d.body.id).signed, 1);
});

// ─── Tablero ─────────────────────────────────────────────────────────────────

test("el tablero responde y cuenta peligros no aceptables", async () => {
  const r = await call("GET", "/sst/dashboard", ADMIN);
  assert.equal(r.status, 200);
  assert.ok(typeof r.body.peligros_no_aceptables === "number");
});

test("el tablero calcula indicadores si se dan los trabajadores", async () => {
  const r = await call("GET", "/sst/dashboard?period=2026-07&workers=100", ADMIN);
  assert.equal(r.body.indicadores.ok, true);
});
