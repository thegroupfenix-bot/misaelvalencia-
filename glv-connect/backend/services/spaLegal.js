"use strict";
// GOS-493 · LA REVISIÓN LEGAL DEL CONTRATO · las reglas
//
// El motivo largo está en `db/schema/spaLegal.js`. Lo que importa acá:
//
//   1. UN CONTRATO NO SE ACTIVA SIN REVISIÓN LEGAL CONFORME. Lo pidió el dueño
//      con énfasis: «siempre el abogado deberá revisar el contrato siempre
//      deberá hacerlo... Eso debe quedar claro».
//
//   2. LA REVISIÓN APRUEBA UNAS CONDICIONES, NO UN NÚMERO. Si el contrato se
//      ajusta después —«hay detalles que se ajustan, no siempre son las mismas
//      condiciones»— la revisión queda VENCIDA y hay que volver a revisar.
//
//   3. UNA OBSERVACIÓN SIN TEXTO ES UN RECHAZO SIN MOTIVO. Se exige decir qué.
//
//   4. ACOTADO POR EMPRESA.

const crypto = require("node:crypto");
const db = require("../db/database");
const tenant = require("./tenantScope");
const { canByEither } = require("./permissionAccess");

const ALGO_HUELLA = "v1";
const VEREDICTOS = ["CONFORME", "CON_OBSERVACIONES"];

// ─── QUÉ ENTRA EN LA HUELLA, Y POR QUÉ CADA COSA ────────────────────────────
//
// Las condiciones que un abogado revisa de un contrato de venta: quién compra,
// qué, cuánto, a qué precio, por cuánto valor, con qué forma de pago, con qué
// garantía, a qué destino y por cuánto tiempo vale.
//
// Lo que NO entra: el estado, las fechas de creación y las marcas de borrado.
// Que el contrato pase de Pendiente a Activo no es un cambio de CONDICIONES, y
// meterlo en la huella haría que la revisión se venciera por su propio efecto.
//
// Los números se normalizan antes de resumir: `1000` y `1000.0` son el mismo
// precio, y una huella que los distinga vence revisiones por nada.
const num = (v) => (v === null || v === undefined || v === "") ? null : Number(v);

function huellaDe(doc) {
  return crypto.createHash("sha256").update(JSON.stringify({
    v: ALGO_HUELLA,
    cliente: doc.client ?? null,
    cliente_id: doc.client_id ?? null,
    producto: doc.product ?? null,
    especificaciones: doc.product_specs ?? null,
    cabezas: num(doc.headcount),
    peso: num(doc.avg_weight),
    precio: num(doc.price_per_kg),
    total: num(doc.total_value),
    moneda: doc.currency ?? null,
    origen: doc.origin ?? null,
    destino: doc.destination ?? null,
    pago: doc.payment_method ?? null,
    opcion_pago: doc.payment_option ?? null,
    garantia: doc.has_guarantee ?? null,
    tipo_garantia: doc.guarantee_type ?? null,
    banco_garantia: doc.guarantee_bank ?? null,
    vigencia: num(doc.validity_days),
    observaciones: doc.observations ?? null,
  })).digest("hex");
}

function alcance(user) {
  const a = tenant.scope(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  return { ok: true, cruza: a.crossOrg ? 1 : 0, orgId: a.organizationId ?? null };
}

const documentoEnAlcance = (id, a) => db.prepare(
  `SELECT * FROM documents
    WHERE id = ? AND (? = 1 OR organization_id IS ?)`).get(String(id), a.cruza, a.orgId);

// ─── La revisión vigente ────────────────────────────────────────────────────
//
// «Vigente» significa dos cosas a la vez: que es la ÚLTIMA, y que su huella
// todavía coincide con las condiciones de hoy. Una revisión conforme sobre un
// contrato que después se ajustó NO habilita nada, y eso es lo que la frase
// «hay detalles que se ajustan» exige.
function revisionVigente(documentId, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  const doc = documentoEnAlcance(documentId, a);
  if (!doc) return { ok: false, error: "DOCUMENTO_NO_ENCONTRADO" };

  const ultima = db.prepare(
    `SELECT * FROM spa_revisiones_legales
      WHERE document_id = ? AND (? = 1 OR organization_id IS ?)
      ORDER BY id DESC LIMIT 1`).get(String(documentId), a.cruza, a.orgId);

  if (!ultima) {
    return { ok: true, hay: false, habilita: false,
             motivo: "SIN_REVISION",
             detalle: "Este contrato no lo ha revisado el área jurídica. " +
                      "Un contrato se activa después de que el abogado lo " +
                      "revise, no antes." };
  }

  const actual = huellaDe(doc);
  const vencida = ultima.huella !== actual;

  if (vencida) {
    return { ok: true, hay: true, revision: ultima, habilita: false,
             motivo: "REVISION_VENCIDA",
             detalle: `El área jurídica revisó este contrato el ` +
                      `${ultima.revisado_en}, y DESPUÉS se le ajustaron las ` +
                      `condiciones. Lo que el abogado leyó ya no es lo que dice ` +
                      `el contrato, así que hay que volver a revisarlo.` };
  }
  if (ultima.veredicto !== "CONFORME") {
    return { ok: true, hay: true, revision: ultima, habilita: false,
             motivo: "CON_OBSERVACIONES",
             detalle: `El área jurídica dejó observaciones: ` +
                      `${ultima.observaciones || "(sin texto)"}` };
  }
  return { ok: true, hay: true, revision: ultima, habilita: true };
}

// ─── Registrar una revisión ─────────────────────────────────────────────────

function registrar({ documentId, veredicto, observaciones }, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };

  // LA FACULTAD DEL ABOGADO ES PROPIA, no la de aprobar comercialmente. Si
  // fueran la misma, quien cierra el negocio se autorizaría a sí mismo el
  // contrato, y entonces «el abogado debe revisar» no significa nada.
  // EL NIVEL DE RESPALDO ES 65, QUE ES EL DE COMPLIANCE.
  //
  // Mi primera versión puso 75 y DEJABA FUERA AL ABOGADO: el usuario `juridico`
  // del sistema tiene rol COMPLIANCE, que es 65. Con 75 la revisión legal solo
  // la habrían podido hacer la dirección y el CFO —es decir, los mismos que
  // cierran el negocio—, que es exactamente lo que esta separación existe para
  // impedir. Un agente (40) sigue fuera.
  //
  // El control FINO es la facultad `spa.REVISION_LEGAL`; el nivel es solo el
  // respaldo para cuando no hay permisos configurados. A quién se le da la
  // facultad es decisión del dueño.
  const puerta = canByEither(user, "spa", "REVISION_LEGAL", 65);
  if (!puerta.ok) {
    return { ok: false, error: "PERMISO_INSUFICIENTE",
             detail: `Revisar legalmente un contrato requiere spa.REVISION_LEGAL ` +
                     `o ${puerta.regla}. Es una facultad aparte de la de aprobar ` +
                     `comercialmente, a propósito.` };
  }

  const doc = documentoEnAlcance(documentId, a);
  if (!doc) return { ok: false, error: "DOCUMENTO_NO_ENCONTRADO" };
  if (String(doc.type || "").toUpperCase() !== "SPA") {
    return { ok: false, error: "NO_ES_UN_CONTRATO", tipo: doc.type,
             detail: "La revisión legal es del contrato (SPA). Una oferta no " +
                     "obliga a nada todavía." };
  }

  const v = String(veredicto ?? "").trim().toUpperCase();
  if (!VEREDICTOS.includes(v)) {
    return { ok: false, error: "VEREDICTO_DESCONOCIDO", validos: VEREDICTOS };
  }
  const obs = String(observaciones ?? "").trim();
  if (v === "CON_OBSERVACIONES" && obs.length < 5) {
    return { ok: false, error: "OBSERVACIONES_REQUERIDAS",
             detail: "Diga cuáles. Una observación sin texto es un rechazo sin " +
                     "motivo, y quien tiene que corregir el contrato se queda " +
                     "sin saber qué corregir." };
  }

  const info = db.prepare(`INSERT INTO spa_revisiones_legales
      (document_id, veredicto, observaciones, huella, revisado_por, organization_id)
    VALUES (?,?,?,?,?,?)`)
    .run(String(documentId), v, obs || null, huellaDe(doc),
         user?.id ?? null, doc.organization_id ?? null);

  return { ok: true, revision_id: info.lastInsertRowid, veredicto: v,
           habilita: v === "CONFORME" };
}

// ─── El historial, porque el rastro es el punto ─────────────────────────────

function historial(documentId, user) {
  const a = alcance(user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  const doc = documentoEnAlcance(documentId, a);
  if (!doc) return { ok: false, error: "DOCUMENTO_NO_ENCONTRADO" };
  const filas = db.prepare(
    `SELECT r.*, u.name AS revisor
       FROM spa_revisiones_legales r
       LEFT JOIN users u ON u.id = r.revisado_por
      WHERE r.document_id = ? AND (? = 1 OR r.organization_id IS ?)
      ORDER BY r.id DESC`).all(String(documentId), a.cruza, a.orgId);
  const actual = huellaDe(doc);
  // Cada revisión dice si todavía corresponde a las condiciones de hoy. Sin
  // eso, el historial muestra tres «CONFORME» y nadie sabe cuál vale.
  return { ok: true, revisiones: filas.map(r => ({ ...r, vigente: r.huella === actual })) };
}

module.exports = { registrar, revisionVigente, historial, huellaDe, VEREDICTOS };
