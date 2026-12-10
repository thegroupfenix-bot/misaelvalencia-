"use strict";
// Emisión, archivo y distribución de soportes documentales.

const crypto = require("node:crypto");
const db = require("../db/database");
const consecutivo = require("./consecutivo");
const tenant = require("./tenantScope");
// ─── GOS-205 · EL ALCANCE POR EMPRESA, QUE ESTE MÓDULO NO TENÍA ─────────────
//
// `doc_issuances` tiene columna de organización y la emisión la sella. Nada más
// la filtraba: ni la lectura, ni la reimpresión, ni la ANULACIÓN, ni las cuatro
// listas. Anular el soporte de otra empresa le deja una operación sin el papel
// con el que se defiende —y el sistema lo muestra anulado CON MOTIVO, así que
// parece una decisión de ella—. Medido con prueba de conducta antes de tocar
// nada: B anulaba y reimprimía el soporte de A.
const filtroDeUsuario = tenant.filtroDeUsuario;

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

// ─── GOS-135 · LA PLANTILLA DE UNA ENTIDAD ──────────────────────────────────
//
// El dueño: «no una plantilla con el logo cambiado: un documento de Brasil
// lleva otros campos obligatorios que uno de Colombia».
//
// EN QUÉ ME SEPARO DE LA LECTURA LITERAL, Y POR QUÉ
//
// Lo obvio era darle empresa a `doc_templates`. No se puede sin reconstruir la
// tabla —`doc_kind` es UNIQUE, dos filas del mismo tipo no entran— y recrear
// una tabla con catorce filas y varios módulos encima, para llegar al mismo
// resultado, es romper lo que funciona por gusto.
//
// Así que la general se queda y la entidad declara solo LO QUE CAMBIA. Lo que
// no declara, lo hereda. Si no hay excepción, el sistema se comporta igual que
// antes, que es lo que permite soltarlo sin tocar los catorce tipos.
//
// LO QUE NO HACE, Y NO ES UN OLVIDO
//
// No trae los campos obligatorios de Brasil ni los de Miami. No los sé, y
// adivinar los campos obligatorios de un documento fiscal de otro país es peor
// que no tenerlos: el documento saldría pareciendo completo. Lo que el sistema
// hace es DECIRLO —`base_legal_aplica: false`— cuando la base legal de la
// plantilla es de un país que no es el de la entidad que emite.
function plantillaPara(docKind, organizationId = null) {
  const general = template(docKind);
  if (!general) return null;

  const ex = organizationId == null ? null : db.prepare(
    `SELECT * FROM doc_template_overrides
      WHERE doc_kind = ? AND organization_id = ? AND active = 1`).get(docKind, organizationId);

  // Las columnas de la excepción que están en NULO significan «lo que diga la
  // general», que NO es lo mismo que «vacío». Por eso se descartan una por una
  // en vez de hacer `{ ...general, ...ex }`: ese atajo pisaría con nulos todo
  // lo que la excepción no declara, y una plantilla sin copias ni firmantes es
  // un documento que no se puede emitir.
  const t = { ...general };
  if (ex) {
    for (const c of ["name", "copies_json", "areas_json", "retention_years",
                     "requires_signature", "signers_json", "legal_basis",
                     "legal_basis_country"]) {
      if (ex[c] != null) t[c] = ex[c];
    }
  }

  const pais = paisDe(organizationId);
  // `legal_basis_country` nulo significa que la base no es de ningún país en
  // particular —«para qué sirve el papel», no «qué norma lo exige»—, así que
  // aplica en todas partes. Solo se niega cuando la base ES de un país y la
  // entidad está en otro.
  const baseAplica = !t.legal_basis || !t.legal_basis_country || !pais
    ? true
    : String(t.legal_basis_country).toUpperCase() === String(pais).toUpperCase();

  return { ...t,
           plantilla_origen: ex ? "ENTIDAD" : "GENERAL",
           override_id: ex ? ex.id : null,
           pais_entidad: pais,
           base_legal_aplica: baseAplica,
           ...(baseAplica ? {} : { aviso_base_legal:
             `La base legal de esta plantilla es de ${t.legal_basis_country} ` +
             `—«${t.legal_basis}»— y la entidad que emite está en ${pais}, así ` +
             `que NO le aplica. Registre la plantilla de esa entidad antes de ` +
             `usar este soporte como respaldo legal.` }) };
}

function paisDe(organizationId) {
  if (organizationId == null) return null;
  return db.prepare("SELECT country FROM organizations WHERE id = ?")
           .get(organizationId)?.country ?? null;
}

// GOS-135 · El listado se resuelve POR ENTIDAD, igual que la emisión: la
// pantalla tiene que mostrar la plantilla que de verdad se va a usar, no la
// general. Un listado que muestra una cosa y emite otra es peor que no tener
// listado, porque nadie va a dudar de lo que vio.
function listTemplates(organizationId = null) {
  return db.prepare("SELECT doc_kind FROM doc_templates WHERE active = 1 ORDER BY name").all()
    .map(({ doc_kind }) => plantillaPara(doc_kind, organizationId))
    .filter(Boolean)
    .map(t => ({ ...t,
      copies: JSON.parse(t.copies_json || "[]"),
      areas: JSON.parse(t.areas_json || "[]"),
      signers: JSON.parse(t.signers_json || "[]") }));
}

// ─── GOS-135 · Registrar la plantilla de una entidad ────────────────────────
//
// Solo lo que CAMBIA. Un campo ausente se hereda de la general, y mandar `null`
// explícito es lo mismo que no mandarlo: no hay forma de «vaciar» una columna
// heredada, y es a propósito —una plantilla sin copias no se puede emitir, así
// que vaciarlas no es una operación que tenga sentido ofrecer—.
const CAMPOS_EXCEPCION = ["name", "copies_json", "areas_json", "retention_years",
                          "requires_signature", "signers_json", "legal_basis",
                          "legal_basis_country"];

function registrarPlantillaDeEntidad({ docKind, organizationId, cambios = {}, userId = null }) {
  if (typeof docKind !== "string" || !docKind) {
    return { ok: false, error: "DOC_KIND_REQUERIDO" };
  }
  if (!template(docKind)) {
    return { ok: false, error: "PLANTILLA_GENERAL_INEXISTENTE", doc_kind: docKind,
             detail: "La excepción de una entidad se apoya en la plantilla " +
                     "general: lo que no declara, lo hereda. Sin general no hay " +
                     "de dónde heredar." };
  }
  const org = Number(organizationId);
  if (!Number.isInteger(org) || org <= 0) {
    return { ok: false, error: "ORGANIZACION_REQUERIDA",
             detail: "Una excepción de plantilla es DE una entidad: sin entidad " +
                     "sería otra plantilla general." };
  }
  if (!db.prepare("SELECT 1 FROM organizations WHERE id = ?").get(org)) {
    return { ok: false, error: "ORGANIZACION_INEXISTENTE", organization_id: org };
  }

  const dados = CAMPOS_EXCEPCION.filter(c => cambios[c] != null);
  if (!dados.length) {
    return { ok: false, error: "SIN_CAMBIOS",
             detail: "Una excepción que no cambia nada es una fila que hace " +
                     "creer que la entidad tiene plantilla propia cuando no la " +
                     "tiene. Declare al menos un campo.",
             campos: CAMPOS_EXCEPCION };
  }

  // Las listas se guardan como texto JSON, igual que en la general. Si llegan
  // como arreglo se serializan acá: obligar al llamador a mandar texto es cómo
  // se cuela un `[object Object]` en una columna.
  const valor = (c) => {
    const v = cambios[c];
    if (c.endsWith("_json") && typeof v !== "string") return JSON.stringify(v);
    if (c === "requires_signature") return v ? 1 : 0;
    return v;
  };

  const cols = ["doc_kind", "organization_id", ...dados, "created_by"];
  const info = db.prepare(
    `INSERT INTO doc_template_overrides (${cols.join(",")})
     VALUES (${cols.map(() => "?").join(",")})
     ON CONFLICT(doc_kind, organization_id) DO UPDATE SET
       ${dados.map(c => `${c} = excluded.${c}`).join(", ")}, active = 1`)
    .run(docKind, org, ...dados.map(valor), userId ?? null);

  return { ok: true, id: info.lastInsertRowid || null,
           plantilla: plantillaPara(docKind, org) };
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
  // GOS-135 · La plantilla se resuelve POR ENTIDAD. La empresa sale del usuario
  // que emite, igual que el consecutivo: es quien sabe de quién es el documento.
  const empresa = organizacionDeUsuario(userId);
  const t = plantillaPara(docKind, empresa);
  if (!t) return { ok: false, error: "TEMPLATE_NOT_FOUND", doc_kind: docKind };
  if (typeof title !== "string" || !title) return { ok: false, error: "TITLE_REQUIRED" };
  if (docNumber != null && typeof docNumber !== "string" && typeof docNumber !== "number") {
    return { ok: false, error: "DOC_NUMBER_MUST_BE_SCALAR" };
  }

  const copies = JSON.parse(t.copies_json || "[]");
  const areas = [...new Set([...JSON.parse(t.areas_json || "[]"), ...extraAreas])];
  // Se ESCRIBE y se cuenta, por lo de GOS-128: contar por una columna en nulo
  // es una serie compartida con el nombre de la empresa encima.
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

  // De qué plantilla salió el documento viaja con la respuesta, y el aviso de
  // base legal con ella: un aviso que no sale del servicio es un aviso que
  // nadie lee. Es la misma lección de GOS-134.
  return { ok: true, id, issuance_code: code, copies, areas,
           content_hash: hash, retention_years: t.retention_years,
           requires_signature: !!t.requires_signature,
           signers: JSON.parse(t.signers_json || "[]"),
           plantilla_origen: t.plantilla_origen,
           base_legal: t.legal_basis ?? null,
           base_legal_aplica: t.base_legal_aplica,
           ...(t.aviso_base_legal ? { aviso: t.aviso_base_legal } : {}) };
}

// Una reimpresión siempre lleva motivo: un tiquete reimpreso después de una
// disputa necesita explicación.
function reprint({ issuanceId, reason, copies, userId, ip }) {
  if (!reason) return { ok: false, error: "REASON_REQUIRED",
    detail: "Una reimpresión sin motivo no se puede explicar después." };
  const fl = filtroDeUsuario(userId, "i");
  const d = db.prepare(`SELECT i.id, i.status, i.issuance_code FROM doc_issuances i
    WHERE i.id = ? AND ${fl.sql}`).get(issuanceId, ...fl.params);
  if (!d) return { ok: false, error: "ISSUANCE_NOT_FOUND" };
  if (d.status === "ANULADO") return { ok: false, error: "ISSUANCE_VOIDED" };

  db.transaction(() => {
    db.prepare(`INSERT INTO doc_reprints (issuance_id, reason, copies, printed_by, ip)
                VALUES (?,?,?,?,?)`).run(issuanceId, reason,
      copies ? JSON.stringify(copies) : null, userId ?? null, ip ?? null);
    const fu = filtroDeUsuario(userId, "doc_issuances");
    db.prepare(`UPDATE doc_issuances SET reprinted_count = reprinted_count + 1,
                last_reprint_at = datetime('now')
                WHERE id = ? AND ${fu.sql}`).run(issuanceId, ...fu.params);
  })();
  return { ok: true, issuance_code: d.issuance_code };
}

// Un soporte no se borra: se anula con motivo y queda visible.
function voidIssuance({ issuanceId, reason, userId }) {
  if (!reason) return { ok: false, error: "REASON_REQUIRED" };
  const fv = filtroDeUsuario(userId, "i");
  const d = db.prepare(`SELECT i.id, i.status FROM doc_issuances i
    WHERE i.id = ? AND ${fv.sql}`).get(issuanceId, ...fv.params);
  if (!d) return { ok: false, error: "ISSUANCE_NOT_FOUND" };
  if (d.status === "ANULADO") return { ok: false, error: "ALREADY_VOIDED" };
  // El UPDATE deriva su propio filtro: anular es la operación que deja una
  // operación sin su papel, así que no puede depender de que la guarda de
  // arriba siga estando cerca.
  const fu = filtroDeUsuario(userId, "doc_issuances");
  const hecho = db.prepare(`UPDATE doc_issuances SET status = 'ANULADO',
    void_reason = ?, voided_by = ?, voided_at = datetime('now')
    WHERE id = ? AND ${fu.sql}`)
    .run(reason, userId ?? null, issuanceId, ...fu.params);
  if (!hecho.changes) return { ok: false, error: "ISSUANCE_NOT_FOUND" };
  return { ok: true };
}

function acknowledge({ issuanceId, areaCode, userId }) {
  const fa = filtroDeUsuario(userId, "i");
  const d = db.prepare(`SELECT dd.id, dd.status FROM doc_distributions dd
    WHERE dd.issuance_id = ? AND dd.area_code = ? AND EXISTS (
      SELECT 1 FROM doc_issuances i WHERE i.id = dd.issuance_id AND ${fa.sql})`)
    .get(issuanceId, areaCode, ...fa.params);
  if (!d) return { ok: false, error: "DISTRIBUTION_NOT_FOUND" };
  if (d.status === "ACUSADO") return { ok: false, error: "ALREADY_ACKNOWLEDGED" };
  // El acuse también deriva su filtro: la distribución es hija de la emisión, y
  // acusar recibo de un soporte ajeno dejaría registrado que un área de otra
  // empresa lo recibió.
  const fu = filtroDeUsuario(userId, "i");
  const hecho = db.prepare(`UPDATE doc_distributions SET status = 'ACUSADO',
    acknowledged_at = datetime('now'), acknowledged_by = ?
    WHERE id = ? AND EXISTS (
      SELECT 1 FROM doc_issuances i
       WHERE i.id = doc_distributions.issuance_id AND ${fu.sql})`)
    .run(userId ?? null, d.id, ...fu.params);
  if (!hecho.changes) return { ok: false, error: "DISTRIBUTION_NOT_FOUND" };
  return { ok: true };
}

function getIssuance(issuanceId, userId = null) {
  const fg = filtroDeUsuario(userId, "i");
  const d = db.prepare(`SELECT i.* FROM doc_issuances i
    WHERE i.id = ? AND ${fg.sql}`).get(issuanceId, ...fg.params);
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
function issuancesOf(sourceEntity, sourceId, userId = null) {
  const fo = filtroDeUsuario(userId, "i");
  return db.prepare(`SELECT i.id, i.issuance_code, i.doc_kind, i.doc_number, i.title,
    i.issued_at, i.status, i.reprinted_count FROM doc_issuances i
    WHERE i.source_entity = ? AND i.source_id = ? AND ${fo.sql}
    ORDER BY i.id DESC`).all(sourceEntity, sourceId, ...fo.params);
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
                         limit = 100, offset = 0, userId = null } = {}) {
  const fl = filtroDeUsuario(userId, "i");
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
     WHERE ${fl.sql}${y}${soloSinFirma}
     ORDER BY i.id DESC LIMIT ? OFFSET ?`)
    .all(...fl.params, ...args,
         Math.min(Number(limit) || 100, 500), Number(offset) || 0);
}

// Lo que un área tiene sin acusar.
function pendingForArea(areaCode, userId = null) {
  const fp = filtroDeUsuario(userId, "i");
  return db.prepare(`SELECT d.area_code, i.id, i.issuance_code, i.doc_kind, i.title,
    i.doc_number, i.issued_at, d.sent_at
    FROM doc_distributions d JOIN doc_issuances i ON i.id = d.issuance_id
    WHERE d.area_code = ? AND d.status = 'ENVIADO' AND i.status != 'ANULADO'
      AND ${fp.sql}
    ORDER BY d.sent_at`).all(areaCode, ...fp.params);
}

// Reimpresiones repetidas sobre el mismo soporte: vale la pena mirarlas.
function suspiciousReprints(threshold = 3, userId = null) {
  const fs2 = filtroDeUsuario(userId, "i");
  return db.prepare(`SELECT i.id, i.issuance_code, i.doc_kind, i.doc_number,
    i.reprinted_count, i.last_reprint_at
    FROM doc_issuances i WHERE i.reprinted_count >= ? AND ${fs2.sql}
    ORDER BY i.reprinted_count DESC`).all(Number(threshold), ...fs2.params);
}

module.exports = {
  plantillaPara, registrarPlantillaDeEntidad,
  CHANNELS, nextCode, template, listTemplates, contentHash,
  issue, reprint, voidIssuance, acknowledge, getIssuance,
  issuancesOf, listIssuances, pendingForArea, suspiciousReprints,
};
