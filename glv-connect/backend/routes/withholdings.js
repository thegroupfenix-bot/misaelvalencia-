"use strict";
// GOS-44 · NÉMESIS — Retenciones y certificados.
//
// La que da a cada uno lo que le corresponde, sin más y sin menos.
//
// Tres permisos distintos, y la separación importa:
//   CREAR     registrar una retención practicada.
//   APROBAR   emitir el certificado. Es afirmar ante un tercero Y ante la DIAN
//             que la retención se practicó, y el vendedor lo usa en su
//             declaración de renta.
//   ANULAR    deshacer, con motivo.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { audit, send, guard, topeLimite, cifrasDelCuerpo } = require("./_helpers");
const rt = require("../services/withholdings");
const ts = require("../services/tenantScope");

const M = "withholdings";

router.use(authenticate);

const conAlcance = (req, res) => {
  const a = ts.scope(req.user);
  if (!a.ok) { res.status(403).json({ ok: false, ...a }); return null; }
  return a;
};

// ─── Los conceptos y sus tarifas ────────────────────────────────────────────
//
// La pantalla los necesita para no inventar una tarifa, y sobre todo para
// MOSTRAR si están confirmados. A la fecha el régimen colombiano está en
// disputa: el concepto de compra de ganado viene sembrado inactivo y sin
// confirmar, con la fuente y el estado del litigio en su nota.
router.get("/concepts", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const lista = rt.conceptos(a.organizationId);
  const activos = lista.filter(c => c.active);
  res.json({ ok: true, concepts: lista, tipos: rt.TIPOS,
    ...(activos.length === 0 ? {
      aviso: "No hay ningún concepto de retención ACTIVO. Mientras no haya, el " +
             "sistema no puede calcular retenciones ni decir que falte alguna: no " +
             "dice que todo esté bien, dice que no se puede saber. Las tarifas " +
             "colombianas están en disputa a la fecha —ver la nota de cada " +
             "concepto— así que esto se confirma con un contador antes de activar.",
    } : {}) });
}));

// Activar o corregir un concepto pide APROBAR y nivel alto: es fijar la tarifa
// con la que se va a retener plata de un tercero.
// GOS-317 · Los tipos de retención, para que la pantalla no los invente.
//
// La ruta de abajo rechaza un tipo fuera de la lista del servicio. Una copia
// escrita en la pantalla se desfasaría el día que el servicio agregue uno, y el
// formulario ofrecería algo que el servidor rechaza.
//
// Va ANTES de las rutas paramétricas, igual que `/missing`: hay una prueba que
// barre los archivos de rutas para que una ruta literal no quede atrapada por
// un `/:id` declarado más arriba. Ya pasó con `/contingencies`.
router.get("/concept-kinds", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  res.json({ ok: true, concept_kinds: rt.TIPOS });
}));

router.post("/concepts", requirePermOrLevel(M, "APROBAR", 70), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  if (!b.code || !b.name) {
    return res.status(400).json({ ok: false, error: "CODIGO_Y_NOMBRE_REQUERIDOS" });
  }
  if (!rt.TIPOS.includes(b.tax_kind || "RENTA")) {
    return res.status(400).json({ ok: false, error: "TIPO_INVALIDO", valid: rt.TIPOS });
  }
  // ─── GOS-248 · LA TARIFA DEL CONCEPTO, QUE GOBIERNA TODAS LAS RETENCIONES ─
  //
  // `rate_pct` no es una cifra de un documento: es la tarifa con la que se
  // calcula CADA retención que use este concepto. Una tarifa de 2,5 % tecleada
  // «2.500» se guardaba como 2.500 por ciento, y una de 1.500 pesos de base
  // mínima como 1,5.
  //
  // Lo que cuesta: una retención practicada por menos de lo que manda la ley
  // la responde GLV ante la DIAN, con sanción; y una practicada por más se le
  // descontó de más a un tercero. El servicio que PRACTICA la retención ya lee
  // su base con el lector de cifras —eso se cerró antes—, pero la tarifa venía
  // de acá sin mirar.
  //
  // La ruta ya exige nivel 70 y permiso de APROBAR, con el motivo escrito
  // arriba: fijar esta tarifa es decidir cuánta plata se le retiene a un
  // tercero. La guarda de la cifra es la otra mitad de eso.
  const numRC = cifrasDelCuerpo(b, {
    rate_pct: {}, min_base_uvt: {}, min_base_amount: {},
  });
  if (!numRC.ok) return res.status(400).json({ ok: false, ...numRC.error });
  const info = db.prepare(`INSERT INTO rt_concepts
      (code, name, tax_kind, organization_id, rate_pct, min_base_uvt,
       min_base_amount, source, confirmed, note, valid_from, valid_until,
       active, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(b.code, b.name, b.tax_kind || "RENTA", a.organizationId,
         numRC.vals.rate_pct, numRC.vals.min_base_uvt, numRC.vals.min_base_amount,
         b.source ?? null,
         // `confirmed` lo pone quien lo registra y queda a su nombre en la
         // bitadora: confirmar una tarifa es decir «esto lo revisé».
         b.confirmed === true ? 1 : 0, b.note ?? null,
         b.valid_from ?? null, b.valid_until ?? null,
         b.active === false ? 0 : 1, req.user?.id);
  audit(req, "RT_CONCEPTO", "rt_concepts", info.lastInsertRowid,
        { code: b.code, tarifa: b.rate_pct, confirmado: b.confirmed === true });
  res.status(201).json({ ok: true, id: info.lastInsertRowid });
}));

// ─── La retención que se olvidó ─────────────────────────────────────────────
//
// Es la consulta que cuesta plata no tener: si GLV es agente retenedor y no
// retiene, GLV responde ante la DIAN —el vendedor ya cobró el total—.
//
// Va ANTES de las rutas paramétricas. Hay una prueba que barre los archivos de
// rutas buscando literales tapadas por `/:id`, y ya me atrapó dos veces.
router.get("/missing", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = rt.faltantes({ organizationId: a.organizationId,
    conceptCode: req.query.concept || undefined,
    taxKind: req.query.tax_kind || undefined,
    year: req.query.year ? Number(req.query.year) : null, alcance: a });
  if (r.faltantes?.length) {
    audit(req, "RT_FALTANTES_REVISADAS", "rt_withholdings", null,
          { cuantas: r.faltantes.length, concepto: r.concept_code });
  }
  res.json(r);
}));

// ─── Registrar una retención practicada ─────────────────────────────────────

router.post("/", requirePermOrLevel(M, "CREAR", 50), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  const r = rt.registrar({
    organizationId: a.organizationId,
    conceptCode: b.concept_code, taxKind: b.tax_kind,
    subjectName: b.subject_name, subjectIdType: b.subject_id_type,
    subjectId: b.subject_id,
    sourceKind: b.source_kind, sourceId: b.source_id, sourceNumber: b.source_number,
    docDate: b.doc_date, currency: b.currency,
    baseAmount: b.base_amount, ratePct: b.rate_pct, amount: b.amount,
    userId: req.user?.id, alcance: a,
  });
  if (r.ok) audit(req, "RT_RETENCION", "rt_withholdings", r.id,
                  { concepto: b.concept_code, base: r.base_amount, monto: r.amount });
  send(res, r);
}));

router.get("/", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const { subject_id, tax_kind, year, sin_certificar, limit = 100 } = req.query;
  const extra = [];
  const args = [a.crossOrg ? 1 : 0, a.organizationId];
  if (subject_id) { extra.push("w.subject_id = ?"); args.push(subject_id); }
  if (tax_kind)   { extra.push("w.tax_kind = ?");   args.push(tax_kind); }
  if (year)       { extra.push("w.period_year = ?"); args.push(Number(year)); }
  if (sin_certificar === "1") {
    extra.push("NOT EXISTS (SELECT 1 FROM rt_certificate_lines l WHERE l.withholding_id = w.id)");
  }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";

  res.json({ ok: true,
    withholdings: db.prepare(`SELECT w.*,
          (SELECT c.cert_number FROM rt_certificate_lines l
             JOIN rt_certificates c ON c.id = l.certificate_id
            WHERE l.withholding_id = w.id) AS certificado
        FROM rt_withholdings w
       WHERE (? = 1 OR w.organization_id IS ?)${y}
       ORDER BY w.doc_date DESC, w.id DESC LIMIT ?`)
      .all(...args, topeLimite(limit)) });
}));

// ─── Los certificados ───────────────────────────────────────────────────────

router.get("/certificates", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  res.json({ ok: true,
    certificates: db.prepare(`SELECT * FROM rt_certificates
        WHERE (? = 1 OR organization_id IS ?)
        ORDER BY id DESC LIMIT ?`)
      .all(a.crossOrg ? 1 : 0, a.organizationId, topeLimite(req.query.limit || 100)) });
}));

// Emitir pide APROBAR: el certificado es lo que el vendedor usa en su
// declaración de renta, así que emitirlo es afirmar ante un tercero y ante la
// DIAN que la retención se practicó.
router.post("/certificates", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  const r = rt.certificar({ organizationId: a.organizationId,
    subjectId: b.subject_id, taxKind: b.tax_kind, year: b.year, month: b.month,
    userId: req.user?.id, alcance: a });
  if (r.ok) audit(req, "RT_CERTIFICADO_EMITIDO", "rt_certificates", r.id,
                  { numero: r.cert_number, sujeto: b.subject_id, total: r.total_amount });
  send(res, r);
}));

router.get("/certificates/:id", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const c = rt.obtenerCertificado(Number(req.params.id), a);
  if (!c) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  res.json({ ok: true, ...c });
}));

router.post("/certificates/:id/annul", requirePermOrLevel(M, "ANULAR", 60),
  guard((req, res) => {
    const a = conAlcance(req, res); if (!a) return;
    if (!req.body?.reason?.trim()) {
      return res.status(400).json({ ok: false, error: "MOTIVO_REQUERIDO",
        detail: "Un certificado de retención lo está usando el vendedor en su " +
                "declaración: anularlo sin decir por qué deja a todo el mundo sin " +
                "saber qué pasó con esa plata." });
    }
    const c = rt.obtenerCertificado(Number(req.params.id), a);
    if (!c) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
    if (c.certificate.annulled_at) {
      return res.status(409).json({ ok: false, error: "YA_ANULADO" });
    }
    db.prepare(`UPDATE rt_certificates SET annulled_at = datetime('now'),
        annulled_reason = ?, annulled_by = ?
      WHERE id = ? AND organization_id IS ?`)
      .run(req.body.reason.trim(), req.user?.id, Number(req.params.id),
           c.certificate.organization_id);
    audit(req, "RT_CERTIFICADO_ANULADO", "rt_certificates", req.params.id,
          { motivo: req.body.reason });
    // Las retenciones vuelven a quedar sin certificar: la línea del certificado
    // anulado ya no cuenta, así que se pueden volver a certificar en uno nuevo.
    // GOS-206 · El borrado se acota SOLO por el certificado padre. El id ya
    // vino de una lectura acotada, pero esto BORRA filas: que un borrado
    // dependa de que la guarda siga estando cerca es exactamente lo que el
    // detector existe para no permitir.
    db.prepare(`DELETE FROM rt_certificate_lines
       WHERE certificate_id = ? AND EXISTS (
         SELECT 1 FROM rt_certificates c
          WHERE c.id = rt_certificate_lines.certificate_id
            AND c.organization_id IS ?)`)
      .run(Number(req.params.id), c.certificate.organization_id);
    res.json({ ok: true, id: Number(req.params.id),
      detail: "Anulado. Las retenciones quedaron sin certificar y se pueden " +
              "incluir en un certificado nuevo." });
  }));

router.post("/:id/annul", requirePermOrLevel(M, "ANULAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = rt.anularRetencion({ withholdingId: Number(req.params.id),
    reason: req.body?.reason, alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADA" ? 404 : 409).json(r);
  audit(req, "RT_RETENCION_ANULADA", "rt_withholdings", req.params.id,
        { motivo: req.body?.reason, certificado: r.certificado_afectado });
  res.json(r);
}));

module.exports = router;
