"use strict";
// ARIADNA — Centro de Operación.
//
// La columna vertebral que une comercial, compras, inventario, logística,
// aduana, entrega y cierre bajo un identificador común. Sin estas rutas el
// módulo tenía esquema, lógica y pruebas pero nada que lo alcanzara desde la
// aplicación.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { bad, audit, send, guard } = require("./_helpers");
const sp = require("../services/operationSpine");
const mag = require("../services/magnitud");
const cst = require("../services/operationCosting");
const ts = require("../services/tenantScope");

const M = "operations-spine";

router.use(authenticate);

// ─── Panorama ────────────────────────────────────────────────────────────────
// Lo primero que mira el gerente desde el móvil: cuántas operaciones hay en
// cada etapa y cuáles están trabadas.
router.get("/overview", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, operations: sp.overview(req.user?.id) });
}));

// GOS-314 · Los tipos de operación, para que la pantalla no los invente.
//
// `open()` rechaza un tipo que no esté en su lista cerrada. Si la pantalla
// trajera una copia escrita, el día que el servicio agregue un séptimo tipo el
// formulario ofrecería una lista vieja —o peor, ofrecería uno que el servidor
// rechaza, que es enseñar que los botones mienten—.
router.get("/kinds", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, operation_kinds: sp.OPERATION_KINDS });
}));

router.get("/stages", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true,
    stages: db.prepare("SELECT * FROM operation_stage_catalog ORDER BY sequence").all() });
}));

// ─── Listado ─────────────────────────────────────────────────────────────────
router.get("/", requirePerm(M, "VER"), guard((req, res) => {
  const { stage, status, client, limit = 50, offset = 0 } = req.query;
  const where = [];
  const args  = [];
  if (stage)  { where.push("stage = ?");  args.push(stage); }
  if (status) { where.push("status = ?"); args.push(status); }
  if (client) { where.push("client_name LIKE ?"); args.push(`%${client}%`); }

  // El alcance de organización va primero y siempre. Se escribe literal para
  // que el detector de fugas lo vea en el texto de la consulta: si se armara
  // concatenando un fragmento, el detector no podría distinguir una consulta
  // filtrada de una que no lo está.
  const sc = ts.scope(req.user);
  if (!sc.ok) return res.status(403).json({ ok: false, ...sc });

  // El filtro obligatorio va LITERAL en la consulta y solo los filtros
  // opcionales se concatenan. Así el alcance no se puede omitir por descuido,
  // y el detector de fugas lo ve en el texto en lugar de tener que confiar en
  // que una variable lo contiene.
  const extra = where.length ? ` AND ${where.join(" AND ")}` : "";
  const scopeArgs = [sc.crossOrg ? 1 : 0, sc.organizationId ?? null];

  const rows = db.prepare(`SELECT * FROM operations_spine
    WHERE (? = 1 OR organization_id = ?)${extra}
    ORDER BY opened_at DESC LIMIT ? OFFSET ?`)
    .all(...scopeArgs, ...args, Math.min(Number(limit) || 50, 200), Number(offset) || 0);

  const total = db.prepare(`SELECT COUNT(*) n FROM operations_spine
    WHERE (? = 1 OR organization_id = ?)${extra}`)
    .get(...scopeArgs, ...args).n;

  res.json({ ok: true, operations: rows, total });
}));

// ─── Expediente completo ─────────────────────────────────────────────────────
router.get("/:id/dossier", requirePerm(M, "VER"), guard((req, res) => {
  const d = sp.dossier(Number(req.params.id), req.user?.id);
  if (!d) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  res.json({ ok: true, ...d });
}));

// El alcance de organización se verifica ANTES de leer la preparación de la
// etapa. `stageReadiness` lee `operation_evidence` por operation_id sin filtro
// de organización: sin esta guarda, un usuario de otra organización leía la
// evidencia de una operación ajena pidiéndola por id (verificado en vivo en la
// segunda pasada de seguridad, 2026-12-07).
function operationInScope(req, operationId) {
  const sc = ts.scope(req.user);
  if (!sc.ok) return { ok: false, status: 403, body: { ok: false, ...sc } };
  const op = db.prepare(
    "SELECT id FROM operations_spine WHERE id = ? AND (? = 1 OR organization_id = ?)")
    .get(operationId, sc.crossOrg ? 1 : 0, sc.organizationId ?? null);
  // NOT_FOUND, no FORBIDDEN: un 403 confirmaría que la operación existe.
  if (!op) return { ok: false, status: 404, body: { ok: false, error: "NOT_FOUND" } };
  return { ok: true };
}

router.get("/:id/readiness/:stage", requirePerm(M, "VER"), guard((req, res) => {
  const scoped = operationInScope(req, Number(req.params.id));
  if (!scoped.ok) return res.status(scoped.status).json(scoped.body);
  res.json({ ok: true, ...sp.stageReadiness(Number(req.params.id), req.params.stage) });
}));

// ─── Abrir ───────────────────────────────────────────────────────────────────
router.post("/", requirePerm(M, "CREAR"), guard((req, res) => {
  // La organización sale del alcance de quien abre, NO del cuerpo de la
  // petición. Si viniera del cuerpo, cualquiera podría crear una operación
  // dentro de la organización de otro.
  const sc = ts.scope(req.user);
  if (!sc.ok) return res.status(403).json({ ok: false, ...sc });

  // GOS-37 · El aviso de magnitud, defecto 37. Antes de abrir, porque después
  // la propia operación entraría en la historia y subiría la referencia.
  //
  // La comparación es por producto Y por unidad: 15.000 kilos y 15.000
  // toneladas son cantidades muy distintas, y la otra mitad del defecto 37 era
  // justamente una cantidad en kilos con la unidad en toneladas.
  const magnitud = mag.magnitudDeOperacion({
    product: req.body?.product, productCode: req.body?.product_code,
    quantity: req.body?.quantity, uom: req.body?.uom,
    // La historia se compara DENTRO de la organización de quien abre, no
    // contra todo el sistema: las cantidades de otra empresa no son referencia
    // de las nuestras, y además decirlo por el aviso delataría sus volúmenes.
    organizationId: sc.organizationId,
  });

  const r = sp.open({ ...req.body, organizationId: sc.organizationId,
                      userId: req.user?.id });
  if (r.ok) {
    audit(req, "OPERACION_ABIERTA", "operations_spine", r.id,
          { code: r.operation_code, aviso_magnitud: magnitud.aviso?.tipo || null });
  }
  send(res, r.ok
    ? { ...r, warnings: magnitud.aviso ? [magnitud.aviso] : [], magnitud }
    : r);
}));

// ─── Avanzar etapa ───────────────────────────────────────────────────────────
// No avanza si falta una aprobación o una evidencia obligatoria: el servicio
// lo bloquea y aquí sale como 409, no como 400, porque la petición estaba
// bien formada y lo que no se puede es ejecutarla en este estado.
router.post("/:id/advance", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = sp.advance({ operationId: Number(req.params.id), userId: req.user?.id });
  if (r.ok) audit(req, "OPERACION_AVANZADA", "operations_spine", req.params.id,
                  { from: r.from_stage, to: r.to_stage });
  send(res, r);
}));

// ─── Evidencia ───────────────────────────────────────────────────────────────
router.post("/:id/evidence", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = sp.provideEvidence({ ...req.body, operationId: Number(req.params.id),
                                 userId: req.user?.id });
  if (r.ok) audit(req, "EVIDENCIA_APORTADA", "operation_evidence", r.id,
                  { stage: req.body?.stageCode, kind: req.body?.evidenceKind });
  send(res, r);
}));

// ─── Vínculo con lo que produce cada módulo ──────────────────────────────────
router.post("/:id/link", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = sp.link({ ...req.body, operationId: Number(req.params.id), userId: req.user?.id });
  if (r.ok) audit(req, "OPERACION_VINCULADA", "operation_links", r.id,
                  { entity: req.body?.entity, entity_id: req.body?.entityId });
  send(res, r);
}));

// ─── Cerrar ──────────────────────────────────────────────────────────────────
// Quien abre la operación no la cierra: el margen necesita revisión
// independiente. El servicio lo impide y la ruta no lo puede sortear, porque
// el rol sale del token y no del cuerpo de la petición.
router.post("/:id/close", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = sp.close({ operationId: Number(req.params.id),
                       userId: req.user?.id, userRole: req.user?.role });
  if (r.ok) audit(req, "OPERACION_CERRADA", "operations_spine", req.params.id, null);
  send(res, r);
}));

// ─── Bitácora ────────────────────────────────────────────────────────────────
router.get("/:id/log", requirePerm(M, "VER"), guard((req, res) => {
  // La bitácora se lee por operation_id sin filtro de organización en su
  // propia consulta: el alcance se verifica aquí contra la operación padre.
  const scoped = operationInScope(req, Number(req.params.id));
  if (!scoped.ok) return res.status(scoped.status).json(scoped.body);
  // ALCANCE COMPROBADO ARRIBA: `operationInScope(req, id)` ya contestó por el
  // expediente padre, dos líneas más arriba.
  res.json({ ok: true, log: db.prepare(`
    SELECT l.*, u.name AS user_name FROM operation_log l
      LEFT JOIN users u ON u.id = l.user_id
     WHERE l.operation_id = ? ORDER BY l.occurred_at DESC, l.id DESC`)
    .all(Number(req.params.id)) });
}));

// ─── GOS-491 · EL COSTEO DE LA OPERACIÓN ────────────────────────────────────
//
// Cierra la Tarea 6 de la cola. Hasta ahora la etapa COSTOS avanzaba cuando
// alguien marcaba la evidencia como entregada: una casilla, no un costeo.
//
// Las reglas viven en el servicio y el motivo largo de cada una está ahí. Acá
// solo se reciben y se devuelven, con la guarda del módulo.
//
// VER PARA LEER, EDITAR PARA ESCRIBIR. Un costeo es la estructura de costo con
// la que se compite: quien puede consultar un expediente no tiene por qué poder
// cambiarle los números.

// El catálogo de categorías lo sirve el servidor, no lo copia la pantalla:
// una lista escrita dos veces es una lista que se desfasa, y entonces la
// pantalla ofrece una categoría que el servidor rechaza.
router.get("/costeo/catalogos", requirePerm(M, "VER"), guard((_req, res) =>
  send(res, { categorias: cst.LINE_CATEGORIES,
              ya_traen_flete: cst.YA_TRAE_FLETE,
              ya_traen_seguro: cst.YA_TRAE_SEGURO })));

// El costeo DE ESTA OPERACIÓN, para que la pantalla no tenga que adivinar su
// id ni provocar un error para enterarse de que ya existe.
router.get("/:id/costeo", requirePerm(M, "VER"), guard((req, res) => {
  const a = ts.scope(req.user);
  if (!a.ok) return bad(res, a.error, { detail: a.detail });
  const fila = db.prepare(
    `SELECT id FROM operation_costings
      WHERE operation_id = ? AND (? = 1 OR organization_id IS ?)
      ORDER BY CASE WHEN status = 'BORRADOR' THEN 0 ELSE 1 END, id DESC
      LIMIT 1`).get(Number(req.params.id), a.crossOrg ? 1 : 0,
                    a.organizationId ?? null);
  // Que no haya costeo NO es un error: es el estado normal de una operación
  // que todavía no llegó a la etapa de costos.
  if (!fila) return send(res, { ok: true, costing_id: null, costeo: null });
  const r = cst.resumen(fila.id, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  return send(res, { ok: true, costing_id: fila.id, costeo: r });
}));

router.post("/:id/costeo", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = cst.abrir({ operationId: Number(req.params.id),
                        currency: (req.body || {}).currency,
                        note: (req.body || {}).note }, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, costing_id: r.costing_id });
  audit(req, "COSTEO_ABIERTO", "operation_costings", r.costing_id,
    { operation_id: Number(req.params.id), currency: r.currency });
  return send(res, r);
}));

router.post("/costeo/:costingId/lineas", requirePerm(M, "EDITAR"), guard((req, res) => {
  const b = req.body || {};
  const r = cst.agregarLinea({ costingId: Number(req.params.costingId),
    category: b.category, concept: b.concept, amount_minor: b.amount_minor,
    currency: b.currency, rate: b.rate, rate_source: b.rate_source,
    rate_date: b.rate_date, note: b.note }, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, validas: r.validas });
  // EL AVISO DEL DOBLE CONTEO QUEDA EN LA BITÁCORA, no solo en la respuesta:
  // quien revise después tiene que poder ver que el sistema avisó y que alguien
  // siguió igual. Avisar y no dejar rastro es avisarle a nadie.
  audit(req, r.aviso ? "COSTEO_LINEA_CON_AVISO" : "COSTEO_LINEA",
    "operation_costing_lines", r.line_id,
    { category: b.category, aviso: r.aviso || null });
  return send(res, r);
}));

router.get("/costeo/:costingId", requirePerm(M, "VER"), guard((req, res) => {
  const r = cst.resumen(Number(req.params.costingId), req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  return send(res, r);
}));

router.post("/costeo/:costingId/cerrar", requirePerm(M, "EDITAR"), guard((req, res) => {
  const r = cst.cerrar(Number(req.params.costingId), req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, closed_at: r.closed_at });
  audit(req, "COSTEO_CERRADO", "operation_costings", r.costing_id,
    { lineas: r.lineas });
  return send(res, r);
}));

module.exports = router;
