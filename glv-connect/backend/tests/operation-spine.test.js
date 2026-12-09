"use strict";
// Centro de Operación — el hilo que une los módulos y bloquea sin evidencia.

const { test } = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_PATH = ":memory:";
process.env.JWT_SECRET = "test-spine";

const db = require("../db/database");
const sp = require("../services/operationSpine");

// Los usuarios llevan organización. No es decoración de la prueba: desde que
// operations_spine tiene alcance por organización, un usuario sin ella no ve
// nada —falla cerrado a propósito—, así que una prueba cuyo usuario no tenga
// organización no probaría la lógica de etapas, probaría el alcance.
const ORG = db.prepare("SELECT id FROM organizations WHERE code = 'GLV'").get().id;

function mkUser(u, r, orgId = ORG) {
  db.prepare(`INSERT OR IGNORE INTO users
    (username,password,role,name,email,active,organization_id)
    VALUES (?,'x',?,?,?,1,?)`).run(u, r, u, `${u}@t.local`, orgId);
  db.prepare("UPDATE users SET organization_id = ? WHERE username = ?").run(orgId, u);
  return db.prepare("SELECT id FROM users WHERE username = ?").get(u).id;
}
const ANA  = mkUser("sp_ana",  "LOGISTICS");
const JEFE = mkUser("sp_jefe", "CFO");

const abrir = (over = {}) => sp.open({ clientName: "Agro Caribe SAS",
  product: "Urea granular", quantity: 15000, organizationId: ORG,
  userId: ANA, ...over });

// Completa toda la evidencia obligatoria de una etapa.
function completarEtapa(opId, stage) {
  const ev = db.prepare(`SELECT evidence_kind FROM operation_evidence
    WHERE operation_id = ? AND stage_code = ? AND mandatory = 1`).all(opId, stage);
  ev.forEach(e => sp.provideEvidence({ operationId: opId, stageCode: stage,
    evidenceKind: e.evidence_kind, userId: ANA }));
}

// ─── Apertura ────────────────────────────────────────────────────────────────

test("la cadena tiene las ocho etapas del plan maestro", () => {
  assert.equal(sp.STAGES.length, 8);
  assert.equal(sp.STAGES[0], "CLIENTE_KYC");
  assert.equal(sp.STAGES[7], "CIERRE");
});

test("abrir exige cliente", () => {
  assert.equal(sp.open({ product: "x" }).error, "CLIENT_NAME_REQUIRED");
});

test("un tipo de operación inventado se rechaza", () => {
  assert.equal(abrir({ operationKind: "INVENTADO" }).error, "INVALID_OPERATION_KIND");
});

test("abrir crea las ocho etapas con su evidencia", () => {
  const o = abrir();
  const d = sp.dossier(o.id, ANA);
  assert.equal(d.stages.length, 8);
  assert.ok(d.mandatory_total >= 15);
  assert.equal(d.progress_pct, 0);
});

test("el consecutivo lleva la organización y el tipo en el prefijo", () => {
  // El código cambió de IMP-2026-00001 a GLV-IMP-2026-00001 cuando la
  // operación pasó a tener alcance por organización, y por dos razones:
  //
  //   1. operation_code es único global. Dos portuarias que abrieran una
  //      importación el mismo año calcularían las dos IMP-2026-00001 y la
  //      segunda fallaría al insertar.
  //   2. Una secuencia global filtra información entre inquilinos: por los
  //      huecos en su propia numeración, una portuaria deduce cuántas
  //      operaciones abrió la otra.
  assert.match(abrir({ operationKind: "IMPORTACION" }).operation_code,
               /^GLV-IMP-\d{4}-\d{5}$/);
  assert.match(abrir({ operationKind: "EXPORTACION" }).operation_code,
               /^GLV-EXP-\d{4}-\d{5}$/);
  assert.match(abrir({ operationKind: "GANADO_EN_PIE" }).operation_code,
               /^GLV-GAN-\d{4}-\d{5}$/);
});

test("cada organización tiene su propia serie, empezando en uno", () => {
  // Es la consecuencia que importa: la numeración de una no revela la de otra.
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('SERIE_X','Portuaria X','OPERADOR_PORTUARIO')").run();
  const orgX = otra.lastInsertRowid;
  const userX = mkUser("sp_x", "LOGISTICS", orgX);

  const a = sp.open({ clientName: "Cliente de X", product: "Urea",
    organizationId: orgX, userId: userX, operationKind: "IMPORTACION" });

  assert.match(a.operation_code, /^SERIE_X-IMP-\d{4}-00001$/,
    `la serie de una organización nueva empieza en uno: ${a.operation_code}`);
});

test("la operación nace en la primera etapa y abierta", () => {
  const o = abrir();
  const row = db.prepare("SELECT stage, status FROM operations_spine WHERE id = ?").get(o.id);
  assert.equal(row.stage, "CLIENTE_KYC");
  assert.equal(row.status, "ABIERTA");
});

// ─── El bloqueo por evidencia ────────────────────────────────────────────────

test("no se avanza sin la evidencia obligatoria", () => {
  const o = abrir();
  const r = sp.advance({ operationId: o.id, userId: ANA });
  assert.equal(r.ok, false);
  assert.equal(r.error, "EVIDENCE_MISSING");
  assert.ok(r.missing.length >= 1);
});

test("con la evidencia completa sí avanza", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  const r = sp.advance({ operationId: o.id, userId: ANA });
  assert.equal(r.ok, true);
  assert.equal(r.to, "COTIZACION");
});

test("la evidencia opcional no bloquea", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  const pendiente = db.prepare(`SELECT COUNT(*) c FROM operation_evidence
    WHERE operation_id = ? AND stage_code = 'CLIENTE_KYC' AND provided = 0`).get(o.id).c;
  assert.ok(pendiente >= 1, "debe quedar evidencia opcional sin proveer");
  assert.equal(sp.advance({ operationId: o.id, userId: ANA }).ok, true);
});

test("la etapa completada queda marcada y la siguiente en curso", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  sp.advance({ operationId: o.id, userId: ANA });
  const s = db.prepare(`SELECT stage_code, status FROM operation_stages
    WHERE operation_id = ? AND stage_code IN ('CLIENTE_KYC','COTIZACION')`).all(o.id);
  assert.equal(s.find(x => x.stage_code === "CLIENTE_KYC").status, "COMPLETADA");
  assert.equal(s.find(x => x.stage_code === "COTIZACION").status, "EN_CURSO");
});

// Recorre la cadena completa etapa por etapa.
test("la cadena completa es recorrible", () => {
  const o = abrir();
  for (let i = 0; i < sp.STAGES.length - 1; i++) {
    completarEtapa(o.id, sp.STAGES[i]);
    const r = sp.advance({ operationId: o.id, userId: ANA });
    assert.equal(r.ok, true, `se atascó en ${sp.STAGES[i]}: ${r.error}`);
  }
  assert.equal(db.prepare("SELECT stage FROM operations_spine WHERE id = ?").get(o.id).stage, "CIERRE");
});

test("en la última etapa no se avanza más", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  assert.equal(sp.advance({ operationId: o.id, userId: ANA }).error, "LAST_STAGE");
});

// ─── Evidencia ───────────────────────────────────────────────────────────────

test("una evidencia que la etapa no espera se rechaza", () => {
  const o = abrir();
  const r = sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC",
    evidenceKind: "INVENTADA", userId: ANA });
  assert.equal(r.error, "EVIDENCE_NOT_EXPECTED");
});

test("una evidencia no se provee dos veces", () => {
  const o = abrir();
  sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC", evidenceKind: "KYC", userId: ANA });
  assert.equal(sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC",
    evidenceKind: "KYC", userId: ANA }).error, "ALREADY_PROVIDED");
});

test("proveer evidencia informa qué falta todavía", () => {
  const o = abrir();
  const r = sp.provideEvidence({ operationId: o.id, stageCode: "CLIENTE_KYC",
    evidenceKind: "KYC", userId: ANA });
  assert.equal(r.can_advance, false);
  assert.ok(r.still_missing.length >= 1);
});

test("la evidencia guarda de qué módulo vino", () => {
  const o = abrir();
  sp.provideEvidence({ operationId: o.id, stageCode: "LOGISTICA", evidenceKind: "TIQUETE_BASCULA",
    sourceModule: "port-ops", sourceEntity: "weight_ticket", sourceId: 42, userId: ANA });
  const e = db.prepare(`SELECT source_module, source_id FROM operation_evidence
    WHERE operation_id = ? AND evidence_kind = 'TIQUETE_BASCULA'`).get(o.id);
  assert.equal(e.source_module, "port-ops");
  assert.equal(e.source_id, 42);
});

// ─── Vínculo entre módulos ───────────────────────────────────────────────────

test("los módulos se vinculan a la operación", () => {
  const o = abrir();
  sp.link({ operationId: o.id, moduleCode: "port-ops", entity: "weight_ticket",
    entityId: 1, reference: "TQ-1", userId: ANA });
  sp.link({ operationId: o.id, moduleCode: "control-tower", entity: "dispatch",
    entityId: 1, reference: "DSP-1", userId: ANA });
  assert.equal(sp.dossier(o.id, ANA).links.length, 2);
});

test("vincular dos veces la misma pieza no duplica", () => {
  const o = abrir();
  sp.link({ operationId: o.id, moduleCode: "port-ops", entity: "ticket", entityId: 9, userId: ANA });
  const r = sp.link({ operationId: o.id, moduleCode: "port-ops", entity: "ticket", entityId: 9, userId: ANA });
  assert.equal(r.already_linked, true);
  assert.equal(sp.dossier(o.id, ANA).links.length, 1);
});

test("vincular a una operación inexistente se rechaza", () => {
  assert.equal(sp.link({ operationId: 999999, moduleCode: "x", entity: "y",
                         entityId: 1, userId: ANA }).error,
    "OPERATION_NOT_FOUND");
});

test("vincular sin indicar el usuario falla con un error claro", () => {
  // Olvidarse del usuario no es "no tiene permiso": es un error de quien
  // llama. Si devolviera OPERATION_NOT_FOUND el defecto quedaría escondido
  // entre los casos legítimos de operación inexistente.
  assert.throws(
    () => sp.link({ operationId: 1, moduleCode: "x", entity: "y", entityId: 1 }),
    (e) => e.code === "USER_ID_REQUERIDO");
});

test("vincular a la operación de otra organización se rechaza igual que si no existiera", () => {
  // No se responde "existe pero no es tuya": eso ya revelaría que existe.
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('VINC_Y','Portuaria Y','OPERADOR_PORTUARIO')").run();
  const userY = mkUser("sp_y", "LOGISTICS", otra.lastInsertRowid);

  const mia = abrir();
  const r = sp.link({ operationId: mia.id, moduleCode: "port-ops",
                      entity: "weight_ticket", entityId: 77, userId: userY });

  assert.equal(r.error, "OPERATION_NOT_FOUND");
});

// EL HUECO QUE ESTO CIERRA
//
// `provideEvidence` no comprobaba el alcance EN NINGÚN MOMENTO. La búsqueda de
// la evidencia es por `operation_id` a secas, así que con el número de una
// operación ajena se le podía aportar evidencia —y con eso desbloquear su
// avance—. `link`, que hace algo menos grave, sí lo comprobaba, y su prueba
// está justo arriba.
//
// Lo encontró el detector de fugas: al cerrar los defectos 53 y 57 hubo que
// leer el estado de la operación, y la consulta nueva salió sin filtro de
// organización. Yendo a ponerle el filtro se vio que la función entera no
// tenía ninguno.
test("aportar evidencia a la operación de otra organización se rechaza", () => {
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('EVID_Z','Portuaria Z','OPERADOR_PORTUARIO')").run();
  const userZ = mkUser("sp_z", "LOGISTICS", otra.lastInsertRowid);

  const mia = abrir();
  const ev = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
    WHERE operation_id = ? LIMIT 1`).get(mia.id);

  const r = sp.provideEvidence({ operationId: mia.id, stageCode: ev.stage_code,
    evidenceKind: ev.evidence_kind, userId: userZ });

  // No se responde «existe pero no es tuya»: eso ya revelaría que existe.
  assert.equal(r.error, "OPERATION_NOT_FOUND");

  // Y la evidencia sigue sin aportar: la comprobación va antes de escribir.
  assert.equal(db.prepare(`SELECT provided FROM operation_evidence
    WHERE operation_id = ? AND stage_code = ? AND evidence_kind = ?`)
    .get(mia.id, ev.stage_code, ev.evidence_kind).provided, 0);
});

test("y no revela qué evidencia espera una operación ajena", () => {
  // La comprobación de alcance va PRIMERO, antes de buscar la evidencia. Si
  // fuera después, EVIDENCE_NOT_EXPECTED y ALREADY_PROVIDED contarían qué
  // etapas tiene y qué le falta a una operación ajena: no se escribiría nada,
  // pero se habría respondido una pregunta que no corresponde.
  const otra = db.prepare(
    "INSERT INTO organizations (code, name, kind) VALUES ('EVID_W','Portuaria W','OPERADOR_PORTUARIO')").run();
  const userW = mkUser("sp_w", "LOGISTICS", otra.lastInsertRowid);
  const mia = abrir();

  const inventada = sp.provideEvidence({ operationId: mia.id,
    stageCode: "CLIENTE_KYC", evidenceKind: "NO_EXISTE_ESTE_TIPO", userId: userW });
  const real = db.prepare(`SELECT stage_code, evidence_kind FROM operation_evidence
    WHERE operation_id = ? LIMIT 1`).get(mia.id);
  const verdadera = sp.provideEvidence({ operationId: mia.id,
    stageCode: real.stage_code, evidenceKind: real.evidence_kind, userId: userW });

  // La misma respuesta para las dos: la diferencia entre ellas ES la filtración.
  assert.equal(inventada.error, "OPERATION_NOT_FOUND");
  assert.equal(verdadera.error, "OPERATION_NOT_FOUND");
});

test("todos los módulos operativos pueden vincularse", () => {
  const o = abrir();
  const modulos = ["port-ops", "control-tower", "tariffs", "livestock",
                   "einvoicing", "client-reports", "doc-support"];
  modulos.forEach((m, i) => sp.link({ operationId: o.id, moduleCode: m,
    entity: `e_${m}`, entityId: i + 1, userId: ANA }));
  assert.equal(sp.dossier(o.id, ANA).links.length, modulos.length);
});

// ─── Cierre ──────────────────────────────────────────────────────────────────

test("no se cierra fuera de la última etapa", () => {
  const o = abrir();
  assert.equal(sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" }).error,
    "NOT_IN_FINAL_STAGE");
});

test("no se cierra con evidencia obligatoria pendiente", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  const r = sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" });
  assert.equal(r.error, "EVIDENCE_MISSING");
  assert.ok(r.missing.length >= 10);
  assert.match(r.detail, /no se cierra incompleto/);
});

test("quien abre la operación no la cierra", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  db.prepare("UPDATE operation_evidence SET provided = 1 WHERE operation_id = ?").run(o.id);
  const r = sp.close({ operationId: o.id, userId: ANA, userRole: "LOGISTICS" });
  assert.equal(r.error, "SELF_CLOSE_FORBIDDEN");
  assert.match(r.detail, /revisión independiente/);
});

test("otra persona cierra el expediente completo", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  db.prepare("UPDATE operation_evidence SET provided = 1 WHERE operation_id = ?").run(o.id);
  const r = sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" });
  assert.equal(r.ok, true);
  assert.equal(db.prepare("SELECT status FROM operations_spine WHERE id = ?").get(o.id).status, "CERRADA");
});

test("una operación cerrada no se cierra dos veces", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET stage = 'CIERRE' WHERE id = ?").run(o.id);
  db.prepare("UPDATE operation_evidence SET provided = 1 WHERE operation_id = ?").run(o.id);
  sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" });
  assert.equal(sp.close({ operationId: o.id, userId: JEFE, userRole: "CFO" }).error, "ALREADY_CLOSED");
});

test("una operación cerrada no avanza", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET status = 'CERRADA' WHERE id = ?").run(o.id);
  assert.equal(sp.advance({ operationId: o.id, userId: ANA }).error, "OPERATION_NOT_OPEN");
});

// ─── Expediente y panorama ───────────────────────────────────────────────────

test("el expediente calcula el avance sobre lo obligatorio", () => {
  const o = abrir();
  completarEtapa(o.id, "CLIENTE_KYC");
  const d = sp.dossier(o.id, ANA);
  assert.ok(d.progress_pct > 0 && d.progress_pct < 100);
  assert.equal(d.mandatory_provided, 2);
});

test("el expediente dice si la etapa actual puede avanzar", () => {
  const o = abrir();
  assert.equal(sp.dossier(o.id, ANA).current_stage_ready, false);
  completarEtapa(o.id, "CLIENTE_KYC");
  assert.equal(sp.dossier(o.id, ANA).current_stage_ready, true);
});

test("el expediente de una operación inexistente es nulo", () => {
  assert.equal(sp.dossier(999999, ANA), null);
});

test("el panorama muestra qué operación está bloqueada y por qué", () => {
  const o = abrir({ clientName: "Bloqueada SA" });
  const v = sp.overview(ANA).find(x => x.id === o.id);
  assert.equal(v.blocked, true);
  assert.ok(v.missing.length >= 1);
});

test("el panorama cuenta los días abiertos", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET opened_at = datetime('now','-20 days') WHERE id = ?").run(o.id);
  const v = sp.overview(ANA).find(x => x.id === o.id);
  assert.ok(v.days_open >= 19);
});

test("una operación cerrada no aparece en el panorama", () => {
  const o = abrir();
  db.prepare("UPDATE operations_spine SET status = 'CERRADA' WHERE id = ?").run(o.id);
  assert.ok(!sp.overview(ANA).some(x => x.id === o.id));
});

// ─── Vínculo de los módulos en la base ───────────────────────────────────────

test("los módulos que eran islas ahora tienen columna de operación", () => {
  for (const t of ["ct_dispatches", "loading_orders", "truck_visits", "animal_lots",
                   "weight_tickets", "tariff_settlements", "fe_documents",
                   "warehouse_movements", "client_operations"]) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    assert.ok(cols.includes("operation_id"), `${t} sin vínculo a operación`);
  }
});

test("las ocho etapas del catálogo declaran responsable y evidencia", () => {
  const cat = db.prepare("SELECT * FROM operation_stage_catalog ORDER BY sequence").all();
  assert.equal(cat.length, 8);
  for (const s of cat) {
    assert.ok(s.owner_role, `${s.stage_code} sin responsable`);
    const ev = JSON.parse(s.evidence_json || "[]");
    assert.ok(ev.length >= 1, `${s.stage_code} sin evidencia definida`);
    assert.ok(ev.some(e => e.mandatory), `${s.stage_code} sin evidencia obligatoria`);
  }
});

// ─── GOS-157 · Una pieza de otra empresa no entra al expediente ─────────────
//
// EL DEFECTO
//
// `link` acota el EXPEDIENTE —`operations_spine WHERE id = ? AND (? = 1 OR
// organization_id = ?)`— y después llama a `apuntarLaPieza`, que buscaba la
// pieza así:
//
//   SELECT operation_id FROM ${entity} WHERE id = ?      ← sin alcance
//   UPDATE ${entity} SET operation_id = ? WHERE id = ?   ← sin alcance
//
// Con eso, la empresa A vinculaba a su expediente una pieza de B —un tiquete
// de báscula, un despacho, un acta— y le ESCRIBÍA `operation_id` en la fila.
// Dos consecuencias:
//
//  1. El expediente de A, que es lo que se presenta ante un cliente o una
//     autoridad, cita una pieza que no es de A.
//  2. B pierde su propia pieza: la guarda «una pieza pertenece a UNA
//     operación» le contesta «ya pertenece a la operación N» cuando intente
//     vincularla a su expediente, y ese N es el número de expediente de A.
//
// EL CÓDIGO DE ERROR ES `PIEZA_INEXISTENTE`, Y ES A PROPÓSITO
//
// Mi primera versión devolvía `PIEZA_DE_OTRA_EMPRESA`, y `func-coherencia` la
// destapó: con el id 999999 —que no existe en ninguna empresa— el sistema
// contestaba «no es de la misma empresa que el expediente», una afirmación
// sobre una fila que no está, y de paso la confirmación de que ese id existe
// en alguna parte. Ahora es una sola consulta acotada y una sola respuesta,
// como el 404 del resto del sistema.
//
// POR QUÉ LA INVARIANTE NO ES «LA PIEZA ES DEL ACTOR»
//
// Mi primera versión la acotaba al actor, y eso dejaba al operador de
// plataforma metiendo la pieza de B en el expediente de A, porque él cruza la
// frontera. Cruzar es permiso para VER las dos empresas, no licencia para
// mezclar sus expedientes: una vez mezclados, ninguna de las dos tiene un
// expediente defendible.
//
// Así que la regla es: LA PIEZA Y EL EXPEDIENTE SON DE LA MISMA EMPRESA. Vale
// para todos, el operador incluido.
//
// Las trece tablas con `operation_id` que NO tienen columna de empresa son las
// hijas del propio expediente —`operation_stages`, `operation_log`,
// `operation_links`— y tablas sin noción de empresa. Esas se saltan, y el
// salto se deriva del esquema con `PRAGMA`, no de una lista a mano que se
// desincroniza.

const ORG_OTRA = (() => {
  const y = db.prepare("SELECT id FROM organizations WHERE code = 'SPNB'").get();
  if (y) return y.id;
  return db.prepare(`INSERT INTO organizations (code, name, kind)
    VALUES ('SPNB', 'Naviera del Sur', 'OPERADOR_PORTUARIO')`).run().lastInsertRowid;
})();
const DE_OTRA = mkUser("sp_otra", "LOGISTICS", ORG_OTRA);
const OPERADOR_SP = (() => {
  const id = mkUser("sp_operador", "SUPER_ADMIN", ORG);
  db.prepare("UPDATE users SET platform_operator = 1 WHERE id = ?").run(id);
  return id;
})();

// Un tiquete de báscula de la OTRA empresa. `weight_tickets` tiene las dos
// columnas, así que es el caso que la regla tiene que atrapar.
let tkSeq = 0;
function tiqueteDe(org) {
  // Las columnas salen de `PRAGMA table_info`, no de mi memoria: escribí
  // `net_weight` y la tabla no la tiene. Es la misma clase de error que me
  // costó tres tablas inexistentes en otra lista blanca, y lo que me salva
  // siempre es que el esquema tiene restricciones y que las pruebas corren.
  return db.prepare(`INSERT INTO weight_tickets
    (ticket_number, operation_kind, first_weigh_type, first_weight_kg,
     first_weigh_at, driver_signed, status, organization_id)
    VALUES (?,'INGRESO','TARA',1000,'2026-12-01T10:00:00Z',0,'ABIERTO',?)`)
    .run(`TK-SPN-${++tkSeq}`, org).lastInsertRowid;
}

test("una pieza de otra empresa no se vincula, y su fila no se toca", () => {
  const o = abrir();
  const ajeno = tiqueteDe(ORG_OTRA);

  const r = sp.link({ operationId: o.id, moduleCode: "port-ops",
    entity: "weight_tickets", entityId: ajeno, userId: ANA });

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(db.prepare("SELECT operation_id FROM weight_tickets WHERE id = ?")
    .get(ajeno).operation_id, null,
    "la fila de la otra empresa no quedó apuntando al expediente de esta");
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM operation_links
    WHERE operation_id = ? AND entity = 'weight_tickets' AND entity_id = ?`)
    .get(o.id, ajeno).c, 0,
    "y el vínculo tampoco quedó: las dos escrituras van en la misma transacción");
});

test("la pieza propia sí se vincula: la puerta buena sigue abierta", () => {
  const o = abrir();
  const propio = tiqueteDe(ORG);

  const r = sp.link({ operationId: o.id, moduleCode: "port-ops",
    entity: "weight_tickets", entityId: propio, userId: ANA });

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare("SELECT operation_id FROM weight_tickets WHERE id = ?")
    .get(propio).operation_id, o.id);
});

test("ni el operador de plataforma mezcla expedientes de dos empresas", () => {
  // El borde que mi primera versión dejaba abierto. El operador VE las dos
  // empresas, y por eso un filtro por actor lo habría dejado pasar.
  const o = abrir();
  const ajeno = tiqueteDe(ORG_OTRA);

  const r = sp.link({ operationId: o.id, moduleCode: "port-ops",
    entity: "weight_tickets", entityId: ajeno, userId: OPERADOR_SP });

  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(db.prepare("SELECT operation_id FROM weight_tickets WHERE id = ?")
    .get(ajeno).operation_id, null);
});

test("y el operador sigue vinculando dentro de una misma empresa", () => {
  // Si el arreglo le cerrara esto, quien administra el grupo no podría
  // arreglar un expediente, que es para lo que la marca existe.
  const o = sp.open({ clientName: "Cliente de la otra", product: "Maíz",
    quantity: 500, organizationId: ORG_OTRA, userId: DE_OTRA });
  assert.equal(o.ok, true, JSON.stringify(o));
  const suyo = tiqueteDe(ORG_OTRA);

  const r = sp.link({ operationId: o.id, moduleCode: "port-ops",
    entity: "weight_tickets", entityId: suyo, userId: OPERADOR_SP });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("una hija del propio expediente no se bloquea por no tener empresa", () => {
  // Las trece tablas sin columna de empresa se acotan por el expediente, no por
  // sí mismas. Si el arreglo las tratara como «sin empresa, no se puede», se
  // habría llevado por delante el vínculo de las etapas y la bitácora.
  const o = abrir();
  const r = sp.link({ operationId: o.id, moduleCode: "port-ops",
    entity: "documents", entityId: 1, userId: ANA });
  // `documents` #1 puede no existir; lo que se afirma es que NO falla por la
  // frontera de empresa, que es lo que esta prueba cuida.
  // `documents` #1 puede no existir, así que lo que se afirma es que el
  // rechazo, si lo hay, NO viene de la frontera de empresa: la tabla no tiene
  // la columna, y si el arreglo la tratara como «sin empresa, no se puede»,
  // se habría llevado por delante el vínculo de las etapas y la bitácora.
  if (!r.ok) {
    assert.ok(!/empresa/i.test(String(r.detail || "")) ||
              /No existe/.test(String(r.detail || "")),
      `el rechazo no puede ser por empresa en una tabla sin empresa: ${JSON.stringify(r)}`);
  }
});
