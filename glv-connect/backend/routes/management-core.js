"use strict";
// ATENEA — Núcleo de gestión: ISO 9001, auditoría interna e indicadores.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard, topeLimite } = require("./_helpers");
const fecha = require("../utils/fechaLocal");
const mc = require("../services/managementCore");
const ec = require("../services/entityCreate");
// GOS-200 · El alcance por empresa. La lista de auditorías y la de hallazgos
// salían SIN FILTRAR: el panel de una empresa mostraba las auditorías y las no
// conformidades de las otras dos del grupo.
const { filtroDeUsuario } = require("../services/tenantScope");

const M = "management";

router.use(authenticate);

// ─── Documentos del sistema de gestión ───────────────────────────────────────
router.get("/documents", requirePerm(M, "VER"), guard((req, res) => {
  // GOS-139 · El CÓDIGO del proceso, no su id.
  //
  // La tabla de la pantalla muestra una columna «Proceso» y leía
  // `process_code`, que esta ruta no devolvía: la columna salía EN BLANCO. Lo
  // encontró la detectora de campos de tabla el primer día que la tabla de
  // documentos tuvo una fila sembrada.
  //
  // Se arregla en la API y no en la pantalla porque lo que la pantalla pide es
  // lo correcto: `process_id` es un número, y una columna «Proceso» con un 7
  // adentro no le dice nada a nadie.
  res.json({ ok: true, documents: db.prepare(
    `SELECT d.*, p.code AS process_code, p.name AS process_name
       FROM mg_documents d
       LEFT JOIN mg_processes p ON p.id = d.process_id
      ORDER BY d.code`).all() });
}));

router.post("/documents", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createMgDocument(req.body, req.user?.id);
  if (r.ok) audit(req, "MG_DOCUMENTO_CREADO", "mg_documents", r.id, { code: req.body?.code });
  send(res, r);
}));

// ─── GOS-183 · Las versiones de un documento ────────────────────────────────
//
// No existían. La aprobación sí, y la consulta de la vigente también, pero
// nada en el sistema insertaba una versión: el control documental no podía
// arrancar nunca.
//
// Crear pide CREAR y aprobar pide APROBAR, que es la separación que el módulo
// ya tenía escrita en su regla «quien redacta no aprueba». Si crear pidiera
// APROBAR, esa regla quedaría sin nadie a quien aplicarse.
router.get("/documents/:id/versions", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, versions: mc.versionesDe(Number(req.params.id)) });
}));

router.post("/documents/:id/versions", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = mc.crearVersion({
    documentId: Number(req.params.id),
    version: req.body?.version,
    changeReason: req.body?.change_reason,
    fileRef: req.body?.file_ref,
    userId: req.user?.id,
  });
  if (r.ok) audit(req, "MG_VERSION_CREADA", "mg_document_versions", r.id,
                  { documento: r.document_code, version: r.version });
  send(res, r);
}));

router.get("/documents/:id/current", requirePerm(M, "VER"), guard((req, res) => {
  const v = mc.currentVersion(Number(req.params.id));
  if (!v) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, version: v });
}));

// Quien redacta no aprueba: el rol sale del token, no del cuerpo.
router.post("/versions/:id/approve", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = mc.approveVersion({ ...req.body, versionId: Number(req.params.id),
                                userId: req.user?.id, userRole: req.user?.role });
  if (r.ok) audit(req, "MG_VERSION_APROBADA", "mg_document_versions", req.params.id, null);
  send(res, r);
}));

// ─── Auditoría interna ───────────────────────────────────────────────────────
router.get("/audits", requirePerm(M, "VER"), guard((req, res) => {
  const f = filtroDeUsuario(req.user?.id, "a");
  res.json({ ok: true, audits: db.prepare(`SELECT a.* FROM mg_audits a
    WHERE ${f.sql} ORDER BY a.id DESC`).all(...f.params) });
}));

router.post("/audits", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createAudit(req.body, req.user?.id);
  if (r.ok) audit(req, "MG_AUDITORIA_CREADA", "mg_audits", r.id, { code: r.audit_code });
  send(res, r);
}));

router.get("/audits/:id/summary", requirePerm(M, "VER"), guard((req, res) => {
  const r = mc.auditSummary(Number(req.params.id), req.user?.id);
  // 404 y no un resumen vacío: una auditoría de otra empresa tiene que verse
  // como inexistente, no como una auditoría sin nada evaluado.
  if (!r) return res.status(404).json({ ok: false, error: "AUDIT_NOT_FOUND" });
  send(res, r);
}));

router.post("/audits/:id/checklist", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = mc.buildChecklist({ ...req.body, auditId: Number(req.params.id),
                                userId: req.user?.id });
  if (r.ok) audit(req, "MG_LISTA_GENERADA", "mg_audits", req.params.id, null);
  send(res, r);
}));

// ─── GOS-50 · Las listas cerradas las sirve el servidor ─────────────────────
//
// EL DEFECTO, QUE ES EL PEOR DE ESTE LOTE
//
// El desplegable de «Tipo» del formulario de hallazgos estaba escrito a mano en
// `frontend/src/components/ModulePanels.jsx`:
//
//   ["NO_CONFORMIDAD", "OBSERVACION", "OPORTUNIDAD_MEJORA"]
//
// Y la lista del servidor es:
//
//   ["NC_MAYOR", "NC_MENOR", "OBSERVACION", "OPORTUNIDAD", "FORTALEZA"]
//
// DOS DE LAS TRES OPCIONES DE LA PANTALLA NO EXISTEN EN EL SERVIDOR. Y como
// nadie validaba contra la lista —estaba declarada, exportada, sin un solo
// `.includes` en el sistema, y la columna sin CHECK— se guardaban en silencio.
//
// O sea que dos tercios de los hallazgos creados desde la pantalla quedaban sin
// gravedad reconocida: no disparaban la obligación de acción correctiva que una
// NC_MAYOR tiene, y no entraban en ningún conteo de `findingsOverview`, que
// agrupa por esta columna. El hallazgo existía y era invisible para el informe.
//
// Lo descubrí porque mi validación rompió una prueba, busqué el valor en el
// repositorio y apareció en el frontend.
//
// POR QUÉ SE SIRVE Y NO SE CORRIGE LA COPIA
//
// Corregir las tres cadenas del frontend arregla HOY y deja la divergencia
// posible mañana: son dos listas, y dos listas se separan. Es el mismo problema
// que las siete copias de la condición de vigencia.
//
// Sirviéndola, la pantalla no puede ofrecer un valor que el servidor rechace,
// porque no tiene de dónde inventarlo. Y sigue el patrón que este sistema ya
// usa en `routes/clients.js` con `/catalog/countries`.
router.get("/catalogs", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true,
    finding_types: mc.FINDING_TYPES,
    results: mc.RESULTS,
    norms: mc.NORMS,
    norm_labels: mc.NORM_LABEL });
}));

// ─── GOS-50 · Responder la lista de verificación ─────────────────────────────
//
// Estas tres rutas no existían, y sin ellas el módulo generaba la lista de
// verificación de una auditoría y NO HABÍA FORMA DE RESPONDERLA.
//
// `auditSummary` está escrito completo para reportar conformidad, no
// conformidad, observaciones y un porcentaje de cumplimiento por norma. Como
// nadie escribía `mg_audit_items.result`, todo salía siempre «pendiente» y el
// porcentaje siempre `null`. El lector construido, el escritor inexistente: la
// misma clase que los catorce soportes que exigían firma sin tipo firmable y
// que `markRndcResult` sin ruta.
//
// LAS RUTAS VAN ANTES DE `/audits/:id/...`? NO, Y HAY QUE DECIR POR QUÉ
//
// `/audit-items/...` no choca con `/audits/:id` porque el primer segmento es
// distinto, así que el orden no importa acá. Lo anoto porque en este archivo YA
// pasó dos veces que una ruta literal quedara tapada por una con parámetro, y
// `tests/rutas-tapadas.test.js` existe por eso.

// La lista con lo que falta por responder. Es lo que la pantalla necesita para
// mostrar la lista de verificación, y no existía ninguna forma de leerla.
router.get("/audits/:id/items", requirePerm(M, "VER"), guard((req, res) => {
  const auditId = Number(req.params.id);
  if (!mc.auditoriaAcotada(auditId, req.user?.id)) {
    return res.status(404).json({ ok: false, error: "AUDIT_NOT_FOUND" });
  }
  // El total lo cuenta el servicio y ya no esta ruta: la consulta de acá no
  // tenía filtro, y un total sin acotar le dice a una empresa cuánto trabajo
  // tiene la otra.
  res.json({ ok: true,
    pendientes: mc.itemsPendientes(auditId, req.user?.id),
    total: mc.itemsTotales(auditId, req.user?.id) });
}));

// EDITAR y no CREAR: el ítem ya existe, lo creó el generador de la lista. Lo
// que esto hace es responderlo.
router.post("/audit-items/:id/evaluate", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = mc.evaluarItem({
    itemId: Number(req.params.id),
    result: req.body?.result,
    evidenceFound: req.body?.evidence_found ?? null,
    note: req.body?.note ?? null,
  }, req.user.id);
  if (r.ok) {
    // El resultado SÍ entra en la bitácora: es el dictamen de cumplimiento de
    // un requisito, y es lo que un auditor externo va a querer rastrear. No
    // entra la evidencia, que puede nombrar a personas.
    audit(req, "MG_ITEM_EVALUADO", "mg_audit_items", req.params.id,
      { result: r.result, audit_id: r.audit_id });
  }
  send(res, r);
}));

// ─── Hallazgos ───────────────────────────────────────────────────────────────
// GOS-43 · El LISTADO de hallazgos no existía: solo el resumen con los conteos.
//
// O sea que se veía «3 hallazgos vencidos» y no se podía abrir ninguno. Cerrar
// un hallazgo exige causa raíz, acción correctiva y verificación de eficacia, y
// nada de eso se podía ni leer ni escribir desde la pantalla.
//
// Trae lo que FALTA para poder cerrarlo. Es la pregunta que hace quien va a
// cerrarlo, y calcularla acá evita que la pantalla la adivine o que la persona
// lo intente y reciba un error que ya se sabía.
router.get("/findings", requirePerm(M, "VER"), guard((req, res) => {
  const { status, limit = 100 } = req.query;
  const extra = status ? " AND f.status = ?" : "";
  const args = status ? [status] : [];
  const fo = filtroDeUsuario(req.user?.id, "f");
  const filas = db.prepare(`SELECT f.*, u.name AS responsible_name
      FROM mg_findings f LEFT JOIN users u ON u.id = f.responsible_id
     WHERE ${fo.sql}${extra}
     ORDER BY f.status, f.due_date IS NULL, f.due_date, f.id DESC
     LIMIT ?`).all(...fo.params, ...args, topeLimite(limit));

  const hoy = fecha.hoy();
  res.json({ ok: true, findings: filas.map(f => ({
    ...f,
    vencido: f.status !== "CERRADO" && f.due_date &&
             String(f.due_date).slice(0, 10) < hoy,
    falta_para_cerrar: f.status === "CERRADO" ? [] : [
      !f.root_cause && "causa raíz",
      !f.corrective_action && "acción correctiva",
      "verificación de eficacia",
    ].filter(Boolean),
  })) });
}));

router.get("/findings/overview", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, ...mc.findingsOverview(req.user?.id) });
}));

router.post("/findings", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createFinding(req.body, req.user?.id);
  if (r.ok) audit(req, "MG_HALLAZGO_ABIERTO", "mg_findings", r.id,
                  { code: r.finding_code, tipo: req.body?.finding_type });
  send(res, r);
}));

// Un hallazgo no se cierra sin verificación de eficacia: cerrarlo con la
// acción ejecutada pero sin comprobar que sirvió es como no cerrarlo.
router.post("/findings/:id/close", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = mc.closeFinding({ ...req.body, findingId: Number(req.params.id),
                              userId: req.user?.id, userRole: req.user?.role });
  if (r.ok) audit(req, "MG_HALLAZGO_CERRADO", "mg_findings", req.params.id, null);
  send(res, r);
}));

// ─── Indicadores ─────────────────────────────────────────────────────────────
//
// GOS-209 · EL INDICADOR TRAE SU ÚLTIMA MEDICIÓN, y antes no.
//
// `POST /indicators/:id/record` existía sin pantalla, y la pantalla no se podía
// construir: esta consulta devolvía el catálogo —código, nombre, meta,
// periodicidad— y NINGUNA devolvía los valores. Un indicador con su meta y sin
// un valor con el que compararse es un indicador que no indica nada, y desde la
// pantalla no había forma de saber a cuáles les falta.
//
// Es el mismo patrón de GOS-207 y GOS-208: un endpoint de escritura sin la
// lectura que lo acompaña.
router.get("/indicators", requirePerm(M, "VER"), guard((req, res) => {
  const indicadores = db.prepare(
    "SELECT * FROM mg_indicators ORDER BY code").all();
  // La última medición de cada uno, en una sola consulta por indicador. El
  // `MAX(period)` ordena por texto, y eso es correcto porque el período se
  // guarda como AAAA-MM o AAAA: la comparación de cadenas y la de fechas dan
  // el mismo orden en ese formato.
  const ultima = db.prepare(`SELECT period, numerator, denominator, result,
      recorded_at FROM mg_indicator_values
     WHERE indicator_id = ? ORDER BY period DESC LIMIT 1`);

  res.json({ ok: true, indicators: indicadores.map(i => {
    const v = ultima.get(i.id) || null;
    return { ...i, ultima: v,
      // Si cumple la meta lo dice el servidor, con la dirección del indicador:
      // en unos «mejor» es más alto y en otros más bajo, y una pantalla que lo
      // decida por su cuenta se equivoca en la mitad de los casos.
      cumple: v == null || i.target == null ? null
        : (i.direction === "MAYOR_MEJOR" ? v.result >= i.target
                                         : v.result <= i.target),
      // Un indicador sin una sola medición NO es un indicador en cero: es uno
      // que nunca se midió, y la diferencia es la que hace que alguien lo mida.
      sin_medir: v == null };
  }) });
}));

// GOS-209 · La historia del indicador. La auditoría de certificación no
// pregunta por el último valor: pregunta por la tendencia, y pide poder rehacer
// el cálculo —por eso se guardan numerador y denominador, no solo el
// resultado—.
router.get("/indicators/:id(\\d+)/values", requirePerm(M, "VER"), guard((req, res) => {
  const ind = db.prepare("SELECT * FROM mg_indicators WHERE id = ?")
    .get(Number(req.params.id));
  if (!ind) return res.status(404).json({ ok: false, error: "INDICATOR_NOT_FOUND" });
  const valores = db.prepare(`SELECT v.*, u.name AS recorded_name
      FROM mg_indicator_values v LEFT JOIN users u ON u.id = v.recorded_by
     WHERE v.indicator_id = ? ORDER BY v.period DESC LIMIT 60`)
    .all(ind.id);
  res.json({ ok: true, indicator: ind, values: valores,
    sin_medir: valores.length === 0 });
}));

router.post("/indicators/:id/record", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = mc.recordIndicator({ ...req.body, indicatorId: Number(req.params.id),
                                 userId: req.user?.id });
  if (r.ok) audit(req, "MG_INDICADOR_REGISTRADO", "mg_indicator_results", r.id,
                  { period: req.body?.period });
  send(res, r);
}));

// ─── GOS-217 · RIESGOS, PROGRAMA DE AUDITORÍA Y REVISIÓN POR LA DIRECCIÓN ───
//
// Las tres tablas tenían columnas completas y nadie las escribía. La revisión
// por la dirección es un requisito EXPLÍCITO de la norma: sin filas, una
// auditoría de certificación pregunta por ella y no hay qué mostrar.
//
// La ESCALA del riesgo no la decide el sistema —es el método de la organización,
// pregunta 25— así que el nivel se guarda como lo determina quien evalúa y los
// niveles corrientes se SIRVEN como sugerencia.
router.get("/risks", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, risks: mc.riesgos({ userId: req.user?.id }),
    niveles_sugeridos: mc.NIVELES_SUGERIDOS });
}));

router.post("/risks", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = mc.registrarRiesgo({
    code: b.code, processId: b.process_id, norms: b.norms,
    description: b.description, cause: b.cause, consequence: b.consequence,
    probability: b.probability, impact: b.impact,
    inherentLevel: b.inherent_level, existingControls: b.existing_controls,
    residualProb: b.residual_prob, residualImpact: b.residual_impact,
    residualLevel: b.residual_level, treatment: b.treatment,
    ownerId: b.owner_id, reviewDate: b.review_date, userId: req.user?.id });
  if (r.ok) audit(req, "MG_RIESGO_REGISTRADO", "mg_risks", r.id,
                  { code: r.code, nivel: b.inherent_level ?? null });
  send(res, r);
}));

router.get("/audit-programs", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, programs: mc.programas({ userId: req.user?.id }) });
}));

router.post("/audit-programs", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = mc.programaDeAuditoria({ year: b.year, norms: b.norms,
                                     criteria: b.criteria, userId: req.user?.id });
  if (r.ok) audit(req, "MG_PROGRAMA_CREADO", "mg_audit_programs", r.id,
                  { year: r.year });
  send(res, r);
}));

// Aprobar el programa pide APROBAR y no CREAR: es lo que lo vuelve el plan
// contra el que se ejecutan las auditorías del año.
router.post("/audit-programs/:id(\\d+)/approve", requirePerm(M, "APROBAR"),
            guard((req, res) => {
  const r = mc.aprobarPrograma({ programId: Number(req.params.id),
                                 userId: req.user?.id });
  if (r.ok) audit(req, "MG_PROGRAMA_APROBADO", "mg_audit_programs", r.id,
                  { year: r.year });
  send(res, r);
}));

router.get("/management-reviews", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, reviews: mc.revisiones({ userId: req.user?.id }) });
}));

router.post("/management-reviews", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = mc.registrarRevision({
    year: b.year, norms: b.norms, heldAt: b.held_at, attendees: b.attendees,
    inputs: b.inputs, decisions: b.decisions, resources: b.resources,
    userId: req.user?.id });
  if (r.ok) audit(req, "MG_REVISION_REGISTRADA", "mg_management_reviews", r.id,
                  { code: r.review_code, year: b.year });
  send(res, r);
}));

// ─── GOS-216 · LAS CAPACITACIONES ───────────────────────────────────────────
//
// La cobertura se podía consultar y las dos tablas estaban vacías porque nada
// las escribía: el indicador de cobertura de capacitación daba CERO para
// siempre. Faltaban la lista, el alta y la asistencia.
router.get("/trainings", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, trainings: mc.capacitaciones({
    limite: req.query.limit, userId: req.user?.id }) });
}));

router.get("/trainings/:id(\\d+)", requirePerm(M, "VER"), guard((req, res) => {
  const cobertura = mc.trainingCoverage(Number(req.params.id), req.user?.id);
  res.json({ ok: true, cobertura,
    asistentes: mc.asistentesDe(Number(req.params.id), req.user?.id) });
}));

router.post("/trainings", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = mc.crearCapacitacion({
    topic: b.topic, norms: b.norms, mandatory: !!b.mandatory,
    periodicity: b.periodicity, instructor: b.instructor, heldAt: b.held_at,
    durationHours: b.duration_hours, location: b.location,
    userId: req.user?.id });
  if (r.ok) audit(req, "MG_CAPACITACION_CREADA", "mg_trainings", r.id,
                  { code: r.training_code, tema: b.topic });
  send(res, r);
}));

// La asistencia es lo que una auditoría pide de una capacitación: no la lista
// de temas, sino quién fue y si firmó.
router.post("/trainings/:id(\\d+)/attendance", requirePerm(M, "CREAR"),
            guard((req, res) => {
  const b = req.body || {};
  const r = mc.registrarAsistencia({
    trainingId: Number(req.params.id), personName: b.person_name,
    documentId: b.document_id, position: b.position,
    attended: b.attended === undefined ? true : !!b.attended,
    score: b.score, passed: b.passed, signed: !!b.signed,
    signatureRef: b.signature_ref, userId: req.user?.id });
  if (r.ok) audit(req, "MG_ASISTENCIA_REGISTRADA", "mg_training_attendance", r.id,
                  { capacitacion: Number(req.params.id),
                    persona: b.person_name, firmada: !!b.signed });
  send(res, r);
}));

router.get("/trainings/:id(\\d+)/coverage", requirePerm(M, "VER"), guard((req, res) => {
  send(res, mc.trainingCoverage(Number(req.params.id), req.user?.id));
}));

module.exports = router;
