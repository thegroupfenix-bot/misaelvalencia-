"use strict";
// Operación portuaria — pesaje, ciclo del camión, consecutivos y reglas de negocio.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-port-ops";

const db  = require("../db/database");
const ops = require("../services/portOperations");

// ─── Cálculo del neto ────────────────────────────────────────────────────────

test("neto en cargue: entra vacío y sale lleno", () => {
  assert.equal(ops.computeNet({ first_weigh_type: "TARA", first_weight_kg: 14500, second_weight_kg: 48200 }), 33700);
});

test("neto en descargue: entra lleno y sale vacío", () => {
  assert.equal(ops.computeNet({ first_weigh_type: "BRUTO", first_weight_kg: 48200, second_weight_kg: 14500 }), 33700);
});

test("neto es el mismo sin importar el orden del pesaje", () => {
  const cargue    = ops.computeNet({ first_weigh_type: "TARA",  first_weight_kg: 15000, second_weight_kg: 50000 });
  const descargue = ops.computeNet({ first_weigh_type: "BRUTO", first_weight_kg: 50000, second_weight_kg: 15000 });
  assert.equal(cargue, descargue);
});

test("sin segundo pesaje el neto es nulo", () => {
  assert.equal(ops.computeNet({ first_weigh_type: "TARA", first_weight_kg: 14500, second_weight_kg: null }), null);
});

test("el neto conserva decimales de la báscula", () => {
  assert.equal(ops.computeNet({ first_weigh_type: "TARA", first_weight_kg: 14500.5, second_weight_kg: 48200.25 }), 33699.75);
});

// Recorre un rango de pesos reales de camiones colombianos.
for (const tara of [8000, 12000, 14500, 16000, 18500]) {
  for (const carga of [10000, 20000, 30000, 34000]) {
    test(`neto correcto con tara ${tara} y carga ${carga}`, () => {
      assert.equal(ops.computeNet({ first_weigh_type: "TARA", first_weight_kg: tara,
        second_weight_kg: tara + carga }), carga);
    });
  }
}

// ─── Máquina de estados ──────────────────────────────────────────────────────

test("el camión no entra sin pasar por la fila", () => {
  assert.equal(ops.canTransition("CITADO", "INGRESADO"), false);
});

test("no se documenta sin haber destarado", () => {
  assert.equal(ops.canTransition("TARADO", "DOCUMENTADO"), false);
});

test("no se emite pase sin documentar", () => {
  assert.equal(ops.canTransition("DESTARADO", "PASE_EMITIDO"), false);
});

test("un estado final no admite más transiciones", () => {
  assert.deepEqual(ops.TRANSITIONS.CUMPLIDO, []);
  assert.deepEqual(ops.TRANSITIONS.RECHAZADO, []);
  assert.deepEqual(ops.TRANSITIONS.ANULADO, []);
});

test("el repesaje vuelve a destarado", () => {
  assert.equal(ops.canTransition("DESTARADO", "REPESAJE"), true);
  assert.equal(ops.canTransition("REPESAJE", "DESTARADO"), true);
});

// El recorrido completo del ciclo debe ser transitable paso a paso.
const CICLO = ["CITADO","EN_FILA","INGRESADO","TARADO","EN_OPERACION",
               "DESTARADO","DOCUMENTADO","PASE_EMITIDO","SALIDO","CUMPLIDO"];
for (let i = 0; i < CICLO.length - 1; i++) {
  test(`ciclo transitable: ${CICLO[i]} → ${CICLO[i + 1]}`, () => {
    assert.equal(ops.canTransition(CICLO[i], CICLO[i + 1]), true);
  });
}

// Ningún estado puede saltar dos pasos adelante.
for (let i = 0; i < CICLO.length - 2; i++) {
  test(`no se salta de ${CICLO[i]} a ${CICLO[i + 2]}`, () => {
    assert.equal(ops.canTransition(CICLO[i], CICLO[i + 2]), false);
  });
}

// ─── Consecutivos ────────────────────────────────────────────────────────────

test("los consecutivos avanzan de uno en uno", () => {
  const a = ops.nextNumber("TIQUETE", "BITCO");
  const b = ops.nextNumber("TIQUETE", "BITCO");
  const na = Number(a.split("-").pop());
  const nb = Number(b.split("-").pop());
  assert.equal(nb, na + 1);
});

test("el consecutivo lleva prefijo, sede y año", () => {
  const n = ops.nextNumber("ORDEN_CARGUE", "SPRB");
  assert.match(n, /^OC-SPRB-\d{4}-\d{5}$/);
});

// Las sedes de estas pruebas son terminales REALES del registro.
//
// Antes eran códigos inventados —«SEDE_A», «T1», «X1»— y pasaban, porque
// `nextNumber` aceptaba cualquier cadena: `INSERT OR IGNORE` creaba la serie en
// el momento. Esa comodidad era el defecto que el dueño señaló al recordar que
// hay varias sociedades portuarias: un código mal tecleado arrancaba una serie
// nueva en 1, y quedaban dos documentos 00001 de los cuales uno nombra un
// puerto que nadie registró.
test("cada sede lleva su propia numeración", () => {
  const a = ops.nextNumber("PLANILLA", "SPRB");
  const b = ops.nextNumber("PLANILLA", "MONOMEROS");
  assert.equal(Number(a.split("-").pop()), Number(b.split("-").pop()));
});

test("cada tipo de documento lleva su propia numeración", () => {
  const t = ops.nextNumber("TIQUETE", "RIOGRANDE");
  const p = ops.nextNumber("PASE", "RIOGRANDE");
  assert.ok(t.startsWith("TQ-"));
  assert.ok(p.startsWith("PS-"));
});

// ─── Tiquetes ────────────────────────────────────────────────────────────────

test("abrir tiquete rechaza peso cero o negativo", () => {
  assert.equal(ops.openTicket({ weighType: "TARA", weightKg: 0 }).error, "INVALID_WEIGHT");
  assert.equal(ops.openTicket({ weighType: "TARA", weightKg: -100 }).error, "INVALID_WEIGHT");
});

test("abrir tiquete rechaza un tipo de pesaje inválido", () => {
  assert.equal(ops.openTicket({ weighType: "PESO", weightKg: 14000 }).error, "INVALID_WEIGH_TYPE");
});

test("abrir y cerrar un tiquete calcula el neto", () => {
  const o = ops.openTicket({ weighType: "TARA", weightKg: 14000, operationKind: "CARGUE",
    product: "Urea granular", siteCode: "SPRB" });
  assert.equal(o.ok, true);
  const c = ops.closeTicket({ ticketId: o.id, weightKg: 47000 });
  assert.equal(c.ok, true);
  assert.equal(c.net_kg, 33000);
});

test("un tiquete cerrado no se cierra dos veces", () => {
  const o = ops.openTicket({ weighType: "TARA", weightKg: 13000, siteCode: "SPRB" });
  ops.closeTicket({ ticketId: o.id, weightKg: 45000 });
  const again = ops.closeTicket({ ticketId: o.id, weightKg: 46000 });
  assert.equal(again.ok, false);
  assert.equal(again.error, "TICKET_NOT_OPEN");
});

test("no se cierra un tiquete con bruto menor que la tara", () => {
  const o = ops.openTicket({ weighType: "TARA", weightKg: 20000, siteCode: "SPRB" });
  const c = ops.closeTicket({ ticketId: o.id, weightKg: 15000 });
  assert.equal(c.ok, false);
  assert.equal(c.error, "INVALID_NET");
});

test("anular un tiquete exige motivo", () => {
  const o = ops.openTicket({ weighType: "TARA", weightKg: 12000, siteCode: "SPRB" });
  assert.equal(ops.annulTicket({ ticketId: o.id }).error, "REASON_REQUIRED");
  const a = ops.annulTicket({ ticketId: o.id, reason: "Error de digitación" });
  assert.equal(a.ok, true);
});

test("un tiquete anulado no se anula de nuevo", () => {
  const o = ops.openTicket({ weighType: "TARA", weightKg: 12500, siteCode: "SPRB" });
  ops.annulTicket({ ticketId: o.id, reason: "primera" });
  assert.equal(ops.annulTicket({ ticketId: o.id, reason: "segunda" }).error, "ALREADY_ANNULLED");
});

test("el tiquete anulado conserva su motivo y queda registrado", () => {
  const o = ops.openTicket({ weighType: "TARA", weightKg: 11000, siteCode: "SPRB" });
  ops.annulTicket({ ticketId: o.id, reason: "Báscula descalibrada" });
  const t = db.prepare("SELECT status, annulled_reason FROM weight_tickets WHERE id = ?").get(o.id);
  assert.equal(t.status, "ANULADO");
  assert.equal(t.annulled_reason, "Báscula descalibrada");
});

test("cerrar un tiquete inexistente devuelve error claro", () => {
  assert.equal(ops.closeTicket({ ticketId: 999999, weightKg: 40000 }).error, "TICKET_NOT_FOUND");
});

// ─── Transición sobre datos reales ───────────────────────────────────────────

// ─── GOS-82 · La visita nace con su EMPRESA, y se transiciona CON usuario ───
//
// Estas pruebas sembraban la visita sin `organization_id` y llamaban
// `ops.transition(id, estado, null)`, o sea con el usuario en nulo. Eso deja
// el filtro de empresa en `1=1` —conducta documentada para las llamadas
// internas— así que pasaban, y medían bien la máquina de estados, pero por un
// camino que producción NO recorre: `routes/portOps.js` pasa `req.user.id`.
//
// Una prueba que ejercita un camino que el sistema no usa no protege ese
// camino. Y acá importa doble, porque GOS-74 hizo que el evento se deshaga si
// el UPDATE filtrado no toca ninguna fila: sin usuario, esa guarda nunca se
// ejercitaba.
const OPERARIO = (() => {
  const org = db.prepare("SELECT id FROM organizations WHERE code='GLV'").get().id;
  const ya = db.prepare("SELECT id FROM users WHERE username='po_operario'").get();
  if (ya) return ya.id;
  return db.prepare(`INSERT INTO users
    (username, password, role, name, email, active, organization_id)
    VALUES ('po_operario','x','SUPER_ADMIN','po_operario','po@t.glv',1,?)`)
    .run(org).lastInsertRowid;
})();

function visitaDe(columnas, valores = []) {
  const org = db.prepare("SELECT organization_id FROM users WHERE id = ?")
    .get(OPERARIO)?.organization_id ?? null;
  return db.prepare(`INSERT INTO truck_visits (${columnas}, organization_id)
    VALUES (${[...valores, org].map(() => "?").join(",")})`)
    .run(...valores, org).lastInsertRowid;
}

test("la transición registra el evento y marca la hora", () => {
  const id = visitaDe("visit_number, vehicle_id, state",
                      [ops.nextNumber("VISITA", "SPRB"), null, "CITADO"]);
  const r = ops.transition(id, "EN_FILA", OPERARIO, "llegó a fila");
  assert.equal(r.ok, true);
  const row = db.prepare("SELECT state, arrival_at FROM truck_visits WHERE id = ?").get(id);
  assert.equal(row.state, "EN_FILA");
  assert.ok(row.arrival_at, "debe quedar la hora de llegada");
  const ev = db.prepare("SELECT * FROM truck_visit_events WHERE visit_id = ?").all(id);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].to_state, "EN_FILA");
});

test("una transición inválida no cambia el estado", () => {
  const id = visitaDe("visit_number, state",
                      [ops.nextNumber("VISITA", "SPRB"), "CITADO"]);
  const r = ops.transition(id, "SALIDO", OPERARIO);
  assert.equal(r.ok, false);
  assert.equal(r.error, "INVALID_TRANSITION");
  assert.equal(db.prepare("SELECT state FROM truck_visits WHERE id = ?").get(id).state, "CITADO");
});

test("transicionar una visita inexistente devuelve error", () => {
  assert.equal(ops.transition(999999, "EN_FILA", OPERARIO).error, "VISIT_NOT_FOUND");
});

// ─── Tiempos del ciclo ───────────────────────────────────────────────────────

test("los tiempos del ciclo se calculan en minutos", () => {
  const t = ops.visitTimings({
    arrival_at:  "2026-12-06 08:00:00", gate_in_at:  "2026-12-06 08:30:00",
    first_weigh_at: "2026-12-06 08:45:00", op_start_at: "2026-12-06 09:00:00",
    second_weigh_at: "2026-12-06 10:30:00", documents_at: "2026-12-06 10:45:00",
    pass_at: "2026-12-06 10:50:00", gate_out_at: "2026-12-06 11:00:00",
  });
  assert.equal(t.espera_externa, 30);
  assert.equal(t.porteria_a_tara, 15);
  assert.equal(t.operacion, 90);
  assert.equal(t.total_en_sitio, 150);
});

test("los tiempos faltantes quedan nulos, no en cero", () => {
  const t = ops.visitTimings({ arrival_at: "2026-12-06 08:00:00" });
  assert.equal(t.espera_externa, null);
  assert.equal(t.total_en_sitio, null);
});

// ─── Semillas ────────────────────────────────────────────────────────────────

test("el módulo trae básculas, ubicaciones y equipos listos para usar", () => {
  assert.ok(db.prepare("SELECT COUNT(*) c FROM port_scales").get().c >= 2);
  assert.ok(db.prepare("SELECT COUNT(*) c FROM port_locations").get().c >= 5);
  assert.ok(db.prepare("SELECT COUNT(*) c FROM port_equipment").get().c >= 5);
});

test("la zona franca queda marcada con su régimen aduanero", () => {
  const zf = db.prepare("SELECT regime FROM port_locations WHERE code = 'ZF-01'").get();
  assert.equal(zf.regime, "ZF");
});

// ─── El sitio tiene que existir ─────────────────────────────────────────────
//
// Lo señaló el dueño: «Recuerda que en Colombia hay varios puertos y sociedades
// portuarias: Cartagena, Santa Marta, Buenaventura. En Brasil también. En todo
// el mundo existen muchos puertos.»
//
// El consecutivo ya era por sitio y eso estaba bien. Lo que estaba mal eran dos
// cosas: que el sitio tuviera un valor por omisión —un tiquete de Cartagena sin
// sitio salía «TQ-SPRB-…», mintiendo sobre dónde se pesó— y que cualquier
// cadena valiera como sitio.

test("un sitio que no está en el registro no numera nada", () => {
  const r = ops.nextNumber("TIQUETE", "CTG");
  assert.equal(r.ok, false);
  assert.equal(r.error, "SITIO_NO_REGISTRADO");
  assert.equal(r.site_code, "CTG");

  // El mensaje dice qué sitios SÍ existen. Sin eso, quien captura no tiene de
  // dónde sacar el código correcto y va a probar otra cosa inventada.
  assert.ok(r.registrados.includes("SPRB"));
  assert.match(r.detail, /dos documentos 00001|serie nueva/);

  // Y no dejó la serie creada: era lo que hacía `INSERT OR IGNORE` antes de
  // comprobar nada.
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM port_doc_sequences
    WHERE site_code = 'CTG'`).get().n, 0);
});

test("un tiquete no se abre en un sitio que no existe", () => {
  // La guarda tiene que llegar hasta el documento, no quedarse en el
  // consecutivo: antes `openTicket` numeraba igual y el tiquete quedaba creado.
  const antes = db.prepare("SELECT COUNT(*) n FROM weight_tickets").get().n;
  const r = ops.openTicket({ weighType: "TARA", weightKg: 14000, siteCode: "BUENAVENTURA" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "SITIO_NO_REGISTRADO");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM weight_tickets").get().n, antes,
    "y no se creó el tiquete");
});

test("el puerto por omisión se sigue aceptando: no se rompió el caso de hoy", () => {
  // Hoy la operación es en un solo puerto y los formularios no mandan el sitio.
  // Exigirlo habría trabado todo. El valor por omisión se queda —configurable
  // con GOS_PUERTO_POR_OMISION, no una cadena enterrada en una firma— y lo que
  // se cierra es el código inventado.
  const n = ops.nextNumber("TIQUETE");
  assert.equal(typeof n, "string");
  assert.match(n, /^TQ-SPRB-\d{4}-\d{5}$/);
});

test("el registro de terminales solo conoce Barranquilla, y eso queda dicho", () => {
  // No es una afirmación de que esté bien: es la medida del trabajo que falta.
  // El dueño nombró Cartagena, Santa Marta y Buenaventura, y las sociedades
  // portuarias de cada una —con su operador, sus servicios y sus límites de
  // nave— son datos del negocio que no me toca inventar: una terminal a la que
  // yo le atribuya ensacado terminaría citada en una oferta.
  //
  // Queda en docs/COLA_DE_TRABAJO.md. Esta prueba falla el día que se agreguen,
  // y ese día hay que venir a leer el comentario y actualizarla.
  const puertos = db.prepare(
    "SELECT DISTINCT port_code FROM port_terminals WHERE active = 1").all().map(r => r.port_code);
  assert.deepEqual(puertos, ["BAQ"],
    "si esto falla es porque se registraron terminales de otro puerto: " +
    "actualice la prueba y quite la nota de la cola de trabajo");
});
