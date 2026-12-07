"use strict";
// HERMES — Facturación electrónica.
//
// La facturación se hace vía un proveedor autorizado por API, no licenciando
// ante la DIAN, así que estas rutas cubren la emisión, la numeración y el
// seguimiento del estado, no la firma.
//
// No existe un estado ANULADA por diseño: un documento emitido no se borra,
// se corrige con una nota crédito que lo referencia.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const fe = require("../services/einvoicing");
const ec = require("../services/entityCreate");

const M = "einvoicing";

router.use(authenticate);

// ─── Resoluciones ────────────────────────────────────────────────────────────
// Alerta al 80 % del rango o a 30 días del vencimiento: quedarse sin
// numeración detiene la facturación de toda la empresa.
router.get("/resolutions", requirePerm(M, "VER"), guard((req, res) => {
  const rows = db.prepare("SELECT * FROM fe_resolutions ORDER BY id DESC").all();
  res.json({ ok: true, resolutions: rows.map(r => {
    const h = fe.resolutionHealth(r.id);
    return { ...r, health: h.ok === false ? null : h };
  })});
}));

// Alta de resolución. Faltaba, y sin resolución no se puede numerar nada.
router.post("/resolutions", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ec.createResolution(req.body, req.user?.id);
  if (r.ok) audit(req, "FE_RESOLUCION_CREADA", "fe_resolutions", r.id,
                  { resolucion: req.body?.resolution_no, prefijo: req.body?.prefix });
  send(res, r);
}));

router.get("/resolutions/:id/health", requirePerm(M, "VER"), guard((req, res) => {
  send(res, fe.resolutionHealth(Number(req.params.id)));
}));

// ─── Documentos ──────────────────────────────────────────────────────────────
router.get("/", requirePerm(M, "VER"), guard((req, res) => {
  const { status, doc_type, client, limit = 50, offset = 0 } = req.query;
  const where = [];
  const args  = [];
  if (status)   { where.push("status = ?");    args.push(status); }
  if (doc_type) { where.push("doc_type = ?");  args.push(doc_type); }
  if (client)   { where.push("client_name LIKE ?"); args.push(`%${client}%`); }

  const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  res.json({ ok: true,
    documents: db.prepare(`SELECT * FROM fe_documents${w} ORDER BY id DESC LIMIT ? OFFSET ?`)
                 .all(...args, Math.min(Number(limit) || 50, 200), Number(offset) || 0),
    total: db.prepare(`SELECT COUNT(*) n FROM fe_documents${w}`).get(...args).n });
}));

router.get("/:id", requirePerm(M, "VER"), guard((req, res) => {
  const doc = db.prepare("SELECT * FROM fe_documents WHERE id = ?").get(Number(req.params.id));
  if (!doc) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  const lines = db.prepare(
    "SELECT * FROM fe_document_lines WHERE document_id = ? ORDER BY sequence").all(doc.id);

  // Defecto 55 · La huella existía y NADIE la comparaba.
  //
  // `payload_hash` está para poder demostrar que lo guardado es lo que se envió.
  // Se calculaba al crear y ahí se quedaba: si el contenido cambiaba —por SQL,
  // por una corrección a mano, por un endpoint futuro— la huella seguía siendo
  // la del contenido viejo y ninguna consulta la comparaba con nada. Era un
  // campo que se llamaba integridad.
  //
  // Recalcular y comparar es la diferencia entre tener integridad y tener el
  // nombre. Se devuelve en la misma consulta que el documento para que nadie
  // tenga que acordarse de preguntar.
  const recalculada = fe.payloadHash({ ...doc, lines });
  const integridad = !doc.payload_hash
    // Sin huella guardada no se puede decir que cuadre NI que no cuadre, y
    // confundir «no sé» con «está bien» es justo lo peligroso: los documentos
    // creados antes de que existiera el campo no tienen huella.
    ? { estado: "SIN_HUELLA", cuadra: null,
        detail: "Este documento no tiene huella guardada, así que no se puede " +
                "verificar. No quiere decir que el contenido esté intacto." }
    // Huella de un algoritmo anterior. La primera versión resumía las líneas
    // calculadas y no era reproducible desde la base: compararla acusaría de
    // alterado a un documento que nadie tocó, y un mecanismo de integridad que
    // acusa en falso se desactiva en una semana.
    : (doc.payload_hash_algo || null) !== fe.ALGO_HUELLA
    ? { estado: "NO_VERIFICABLE", cuadra: null,
        algoritmo_guardado: doc.payload_hash_algo || "v1",
        algoritmo_actual: fe.ALGO_HUELLA,
        detail: "La huella de este documento se calculó con una versión anterior " +
                "que no se puede reproducir desde lo guardado. No se puede " +
                "verificar, y tampoco se le acusa de nada." }
    : doc.payload_hash === recalculada
      ? { estado: "CUADRA", cuadra: true }
      : { estado: "ALTERADO", cuadra: false,
          huella_guardada: doc.payload_hash, huella_actual: recalculada,
          detail: "El contenido guardado NO corresponde a la huella que se " +
                  "calculó al crear el documento: cambió después. Si ya se " +
                  "envió, lo enviado y lo guardado no son lo mismo." };

  res.json({ ok: true, document: doc, lines, integridad,
    events: db.prepare("SELECT * FROM fe_events WHERE document_id = ? ORDER BY id DESC")
              .all(doc.id) });
}));

// Calcular totales sin crear nada: la cotización necesita ver el IVA antes
// de comprometer un número de resolución.
router.post("/preview", requirePerm(M, "VER"), guard((req, res) => {
  send(res, { ok: true, ...fe.computeTotals(req.body?.lines || []) });
}));

router.post("/", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = fe.createDocument({ ...req.body, userId: req.user?.id });
  if (r.ok) audit(req, "FE_DOCUMENTO_CREADO", "fe_documents", r.id,
                  { doc_type: req.body?.docType, total: r.total });
  send(res, r);
}));

// La numeración es transaccional: reserva el consecutivo y lo asigna en la
// misma transacción, o no hace ninguna de las dos.
router.post("/:id/number", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = fe.numberDocument(Number(req.params.id));
  if (r.ok) audit(req, "FE_DOCUMENTO_NUMERADO", "fe_documents", req.params.id,
                  { number: r.number });
  send(res, r);
}));

router.post("/:id/transition", requirePerm(M, "EDITAR"), guard((req, res) => {
  const { toStatus, ...rest } = req.body || {};
  const r = fe.transition(Number(req.params.id), toStatus, rest);
  if (r.ok) audit(req, "FE_TRANSICION", "fe_documents", req.params.id, { to: toStatus });
  send(res, r);
}));

router.post("/:id/files", requirePerm(M, "EDITAR"), guard((req, res) => {
  send(res, fe.storeFiles({ ...req.body, documentId: Number(req.params.id) }));
}));

// ─── Vigilancia ──────────────────────────────────────────────────────────────
// Documentos atascados esperando respuesta del proveedor.
router.get("/monitor/stuck", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, stuck: fe.stuckDocuments(Number(req.query.minutes) || 15) });
}));

module.exports = router;
