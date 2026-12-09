"use strict";
// Emisión, archivo y distribución de soportes documentales.

const crypto = require("node:crypto");
const db = require("../db/database");
const consecutivo = require("./consecutivo");
const tenant = require("./tenantScope");

const CHANNELS = ["SISTEMA", "CORREO", "IMPRESO"];

// GOS-64 · El año de la serie sale de `services/consecutivo.js`.
//
// Esta función estaba escrita a mano en once módulos y sacaba el año de
// `new Date().getFullYear()`, que es el reloj del proceso —UTC en producción—.
// El 31 de diciembre despues de las 19:00 de Bogotá eso da el año siguiente, y
// el consecutivo sale en la serie entrante: el primer documento real de enero
// queda 00002 y la serie del año que cierra termina con un hueco.
//
// GOS-52 lo arregló en `animalHealth` y el arreglo llegó a una de once copias.
// El ancho y la serie se conservan tal cual: cambiarlos cambiaría códigos que
// ya están impresos en documentos.
// GOS-131 · La empresa va dentro del código. El soporte documental es el papel
// con el que una empresa defiende una deducción, y una serie compartida deja la
// continuidad de los soportes de una empresa con huecos que los explica la
// actividad de otra.
//
// Este servicio recibe `userId` y no la petición, así que la empresa sale del
// usuario, igual que en `services/entityCreate.js`.
function nextCode(organizationId) {
  return consecutivo.porPrefijoYAnio("SOP", "doc_issuances", "issuance_code", 6,
    { organizationId });
}

function organizacionDeUsuario(userId) {
  if (!userId) return null;
  return tenant.organizationOf({ id: userId })?.organizationId ?? null;
}

function template(docKind) {
  return db.prepare("SELECT * FROM doc_templates WHERE doc_kind = ? AND active = 1").get(docKind);
}

function listTemplates() {
  return db.prepare("SELECT * FROM doc_templates WHERE active = 1 ORDER BY name").all()
    .map(t => ({ ...t,
      copies: JSON.parse(t.copies_json || "[]"),
      areas: JSON.parse(t.areas_json || "[]"),
      signers: JSON.parse(t.signers_json || "[]") }));
}

// El resumen permite demostrar después que el soporte no se alteró.
function contentHash(payload) {
  return crypto.createHash("sha256")
    .update(typeof payload === "string" ? payload : JSON.stringify(payload)).digest("hex");
}

// Emite el soporte: deja la guía en el sistema y lo reporta a las áreas.
function issue({ docKind, docNumber, sourceModule, sourceEntity, sourceId,
                 title, content, fileRef, userId, extraAreas = [] }) {
  // `docKind` se enlaza a una consulta: una lista o un objeto hacen que
  // better-sqlite3 lance "Too few parameter values were provided" y la
  // emisión salía como 500 en lugar de 400.
  if (typeof docKind !== "string" || !docKind) {
    return { ok: false, error: "DOC_KIND_REQUIRED",
             detail: "El tipo de soporte debe venir como texto." };
  }
  if (!Array.isArray(extraAreas)) {
    return { ok: false, error: "EXTRA_AREAS_MUST_BE_ARRAY" };
  }
  const t = template(docKind);
  if (!t) return { ok: false, error: "TEMPLATE_NOT_FOUND", doc_kind: docKind };
  if (typeof title !== "string" || !title) return { ok: false, error: "TITLE_REQUIRED" };
  if (docNumber != null && typeof docNumber !== "string" && typeof docNumber !== "number") {
    return { ok: false, error: "DOC_NUMBER_MUST_BE_SCALAR" };
  }

  const copies = JSON.parse(t.copies_json || "[]");
  const areas = [...new Set([...JSON.parse(t.areas_json || "[]"), ...extraAreas])];
  // Se ESCRIBE y se cuenta, por lo de GOS-128: contar por una columna en nulo
  // es una serie compartida con el nombre de la empresa encima.
  const empresa = organizacionDeUsuario(userId);
  const code = nextCode(empresa);
  const hash = content ? contentHash(content) : null;

  const id = db.transaction(() => {
    const info = db.prepare(`INSERT INTO doc_issuances
      (issuance_code, doc_kind, doc_number, source_module, source_entity, source_id,
       title, copies_json, content_hash, file_ref, issued_by, organization_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(code, docKind, docNumber ?? null,
      sourceModule || t.source_module, sourceEntity ?? null, sourceId ?? null,
      title, JSON.stringify(copies), hash, fileRef ?? null, userId ?? null, empresa);

    const ins = db.prepare(`INSERT OR IGNORE INTO doc_distributions
      (issuance_id, area_code, area_name, channel) VALUES (?,?,?,?)`);
    for (const area of areas) {
      const p = db.prepare("SELECT name FROM mg_processes WHERE code = ?").get(area);
      ins.run(info.lastInsertRowid, area, p?.name ?? area, "SISTEMA");
    }
    return info.lastInsertRowid;
  })();

  return { ok: true, id, issuance_code: code, copies, areas,
           content_hash: hash, retention_years: t.retention_years,
           requires_signature: !!t.requires_signature,
           signers: JSON.parse(t.signers_json || "[]") };
}

// Una reimpresión siempre lleva motivo: un tiquete reimpreso después de una
// disputa necesita explicación.
function reprint({ issuanceId, reason, copies, userId, ip }) {
  if (!reason) return { ok: false, error: "REASON_REQUIRED",
    detail: "Una reimpresión sin motivo no se puede explicar después." };
  const d = db.prepare("SELECT id, status, issuance_code FROM doc_issuances WHERE id = ?").get(issuanceId);
  if (!d) return { ok: false, error: "ISSUANCE_NOT_FOUND" };
  if (d.status === "ANULADO") return { ok: false, error: "ISSUANCE_VOIDED" };

  db.transaction(() => {
    db.prepare(`INSERT INTO doc_reprints (issuance_id, reason, copies, printed_by, ip)
                VALUES (?,?,?,?,?)`).run(issuanceId, reason,
      copies ? JSON.stringify(copies) : null, userId ?? null, ip ?? null);
    db.prepare(`UPDATE doc_issuances SET reprinted_count = reprinted_count + 1,
                last_reprint_at = datetime('now') WHERE id = ?`).run(issuanceId);
  })();
  return { ok: true, issuance_code: d.issuance_code };
}

// Un soporte no se borra: se anula con motivo y queda visible.
function voidIssuance({ issuanceId, reason, userId }) {
  if (!reason) return { ok: false, error: "REASON_REQUIRED" };
  const d = db.prepare("SELECT id, status FROM doc_issuances WHERE id = ?").get(issuanceId);
  if (!d) return { ok: false, error: "ISSUANCE_NOT_FOUND" };
  if (d.status === "ANULADO") return { ok: false, error: "ALREADY_VOIDED" };
  db.prepare(`UPDATE doc_issuances SET status = 'ANULADO', void_reason = ?,
    voided_by = ?, voided_at = datetime('now') WHERE id = ?`).run(reason, userId ?? null, issuanceId);
  return { ok: true };
}

function acknowledge({ issuanceId, areaCode, userId }) {
  const d = db.prepare(
    "SELECT id, status FROM doc_distributions WHERE issuance_id = ? AND area_code = ?")
    .get(issuanceId, areaCode);
  if (!d) return { ok: false, error: "DISTRIBUTION_NOT_FOUND" };
  if (d.status === "ACUSADO") return { ok: false, error: "ALREADY_ACKNOWLEDGED" };
  db.prepare(`UPDATE doc_distributions SET status = 'ACUSADO',
    acknowledged_at = datetime('now'), acknowledged_by = ? WHERE id = ?`).run(userId ?? null, d.id);
  return { ok: true };
}

function getIssuance(issuanceId) {
  const d = db.prepare("SELECT * FROM doc_issuances WHERE id = ?").get(issuanceId);
  if (!d) return null;
  return {
    ...d,
    copies: JSON.parse(d.copies_json || "[]"),
    distributions: db.prepare(
      "SELECT * FROM doc_distributions WHERE issuance_id = ? ORDER BY area_code").all(d.id),
    reprints: db.prepare(
      "SELECT r.*, u.username FROM doc_reprints r LEFT JOIN users u ON u.id = r.printed_by WHERE r.issuance_id = ? ORDER BY r.id DESC").all(d.id),
  };
}

// Soportes de una entidad: todos los papeles de un despacho o una visita.
function issuancesOf(sourceEntity, sourceId) {
  return db.prepare(`SELECT id, issuance_code, doc_kind, doc_number, title, issued_at,
    status, reprinted_count FROM doc_issuances
    WHERE source_entity = ? AND source_id = ? ORDER BY id DESC`).all(sourceEntity, sourceId);
}

// Todos los soportes emitidos, para poder verlos.
//
// GOS-43 · No había forma de listarlos. Se podía abrir uno si ya se sabía su
// número, y `issuancesOf` busca los de una entidad concreta — así que la
// pregunta «¿qué se ha emitido?» no tenía respuesta, y el panel de soportes
// mostraba las plantillas y ningún documento.
//
// Trae si le falta la firma que su plantilla exige, que es la pregunta que de
// verdad importa: un acta de recibo sin firma no prueba que el cliente recibió
// conforme, y eso se descubre el día del reclamo, que es el único día en que ya
// no se puede conseguir.
function listIssuances({ docKind = null, status = null, sinFirma = false,
                         limit = 100, offset = 0 } = {}) {
  const extra = [];
  const args = [];
  if (docKind) { extra.push("i.doc_kind = ?"); args.push(docKind); }
  if (status)  { extra.push("i.status = ?");   args.push(status); }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";
  const soloSinFirma = sinFirma
    ? ` AND t.requires_signature = 1 AND NOT EXISTS (
          SELECT 1 FROM sig_signatures s
           WHERE s.entity_type = 'doc_issuance' AND s.entity_id = i.id
             AND s.revoked_at IS NULL)`
    : "";

  return db.prepare(`SELECT i.id, i.issuance_code, i.doc_kind, i.doc_number, i.title,
        i.issued_at, i.status, i.reprinted_count, i.source_module, i.source_entity,
        i.source_id, t.requires_signature,
        (SELECT COUNT(*) FROM sig_signatures s
          WHERE s.entity_type = 'doc_issuance' AND s.entity_id = i.id
            AND s.revoked_at IS NULL) AS firmas
      FROM doc_issuances i
      LEFT JOIN doc_templates t ON t.doc_kind = i.doc_kind
     WHERE 1 = 1${y}${soloSinFirma}
     ORDER BY i.id DESC LIMIT ? OFFSET ?`)
    .all(...args, Math.min(Number(limit) || 100, 500), Number(offset) || 0);
}

// Lo que un área tiene sin acusar.
function pendingForArea(areaCode) {
  return db.prepare(`SELECT d.area_code, i.id, i.issuance_code, i.doc_kind, i.title,
    i.doc_number, i.issued_at, d.sent_at
    FROM doc_distributions d JOIN doc_issuances i ON i.id = d.issuance_id
    WHERE d.area_code = ? AND d.status = 'ENVIADO' AND i.status != 'ANULADO'
    ORDER BY d.sent_at`).all(areaCode);
}

// Reimpresiones repetidas sobre el mismo soporte: vale la pena mirarlas.
function suspiciousReprints(threshold = 3) {
  return db.prepare(`SELECT i.id, i.issuance_code, i.doc_kind, i.doc_number,
    i.reprinted_count, i.last_reprint_at
    FROM doc_issuances i WHERE i.reprinted_count >= ?
    ORDER BY i.reprinted_count DESC`).all(Number(threshold));
}

module.exports = {
  CHANNELS, nextCode, template, listTemplates, contentHash,
  issue, reprint, voidIssuance, acknowledge, getIssuance,
  issuancesOf, listIssuances, pendingForArea, suspiciousReprints,
};
