"use strict";
// ─── GOS-94 · LA CONTINGENCIA DE FACTURACIÓN ELECTRÓNICA ─────────────────────
//
// > «Generación y transmisión inmediata: el mismo día en que ocurre la venta o
// >  la prestación. Excepción por contingencia: SOLO CON FALLA TECNOLÓGICA
// >  COMPROBADA, 48 horas calendario después de restablecido el servicio.»
//                                                            (respuesta 17)
//
// ─── LA DECISIÓN QUE CONVIENE EXPLICAR: ESTO AVISA, NO BLOQUEA ───────────────
//
// La lectura cómoda de «transmisión el mismo día» sería: pasado ese día, no
// dejar transmitir. Eso sería un defecto grave, y en la dirección contraria a
// la que parece.
//
// Una factura emitida y no transmitida es una obligación VIVA. Si el sistema se
// niega a transmitirla porque ya es tarde, la obligación no desaparece: queda
// incumplida para siempre, y encima sin rastro de que alguien intentó
// cumplirla. Transmitir tarde es una falta; no transmitir nunca es la misma
// falta más la imposibilidad de corregirla.
//
// Así que acá la regla se aplica como la aplica la norma: el deber es
// transmitir el mismo día, y lo que el sistema hace cuando eso no pasó es
// DEJAR TRANSMITIR Y DEJAR CONSTANCIA —qué día se emitió, cuántos días tarde
// va, y si había contingencia que lo justifique—. La constancia es lo que
// permite responder cuando pregunten; el bloqueo solo escondería el problema
// hasta que lo pregunte alguien de afuera.
//
// Es la diferencia entre un control y una traba, y la escribo porque el dueño
// pidió lo primero.

const db = require("../db/database");
const fecha = require("../utils/fechaLocal");
const { filtroDeUsuario, organizacionFundadora } = require("./tenantScope");

// Las 48 horas de la respuesta. Calendario, no hábiles: lo dijo el dueño y
// coincide con la norma.
const HORAS_DE_PLAZO = 48;
const MS_DE_PLAZO = HORAS_DE_PLAZO * 3600 * 1000;

const CLASES = ["PROVEEDOR", "DIAN", "PROPIA"];

// ─── EL RELOJ: UNA SOLA CONVENCIÓN, Y POR QUÉ ────────────────────────────────
//
// `fecha.ahora()` da la hora de pared de la OPERACIÓN —"2026-12-08 14:30:00" en
// Bogotá— y `fecha.instanteDe` lee ese texto COMO SI FUERA UTC. Las dos cosas
// juntas serían un error de cinco horas si se mezclaran con `Date.now()`.
//
// No se mezclan: los dos extremos del plazo se producen por el mismo camino
// —texto de hora local, leído con la misma función— así que el desfase es el
// mismo en los dos y se cancela al restar. Lo que NUNCA puede entrar acá es
// `Date.now()`, y por eso el instante de «ahora» tiene su propia función con el
// motivo escrito al lado, en vez de estar escrito tres veces.
//
// Es el mismo defecto que ya pagamos en las fechas de emisión: durante las
// cinco primeras horas del día UTC, el servidor cree que es mañana.
const ahoraMs = () => fecha.instanteDe(fecha.ahora());

// El plazo de una contingencia ya restablecida. Devuelve nulo mientras la falla
// sigue abierta: el reloj no ha empezado, que es la mitad de la respuesta que
// más fácil se pierde al implementarla.
function plazoDe(c) {
  if (!c || !c.restored_at) return null;
  const t = fecha.instanteDe(c.restored_at);
  if (Number.isNaN(t)) return null;
  return { vence_ms: t + MS_DE_PLAZO,
           vence: new Date(t + MS_DE_PLAZO).toISOString().slice(0, 19).replace("T", " ") };
}

function organizacionDe(userId) {
  const u = userId
    ? db.prepare("SELECT organization_id FROM users WHERE id = ?").get(userId)
    : null;
  return u?.organization_id ?? organizacionFundadora();
}

// ─── Declarar la falla ───────────────────────────────────────────────────────
function declarar({ kind = "PROVEEDOR", providerId = null, startedAt = null,
                    evidence, evidenceRef = null, notes = null, userId = null } = {}) {
  if (!CLASES.includes(kind)) {
    return { ok: false, error: "CLASE_INVALIDA", validas: CLASES };
  }
  // «Comprobada». Es la única palabra de la respuesta que se puede traducir a
  // una comprobación, y sin ella la contingencia es un botón para borrar el
  // incumplimiento de haber transmitido tarde.
  if (!evidence || !String(evidence).trim()) {
    return { ok: false, error: "EVIDENCIA_REQUERIDA",
             detail: "La contingencia vale «solo con falla tecnológica COMPROBADA». " +
                     "Describa la falla y de dónde sale la prueba: el caso que " +
                     "abrió el proveedor, el aviso de la DIAN, el correo. Sin eso " +
                     "no es una excepción, es una afirmación." };
  }
  const inicio = startedAt ? String(startedAt).trim() : fecha.ahora();
  if (Number.isNaN(fecha.instanteDe(inicio))) {
    return { ok: false, error: "INICIO_INVALIDO",
             detail: `No se puede leer "${startedAt}" como fecha y hora de inicio ` +
                     `(AAAA-MM-DD HH:MM:SS).` };
  }
  // Una falla que empieza en el futuro no empezó. Se compara con el reloj de la
  // operación por la misma razón que todo lo demás de este archivo.
  if (fecha.instanteDe(inicio) > ahoraMs() + 60000) {
    return { ok: false, error: "INICIO_EN_EL_FUTURO", inicio, ahora: fecha.ahora(),
             detail: "La falla no puede empezar después de ahora: una contingencia " +
                     "se declara sobre algo que ya está pasando." };
  }

  const organizationId = organizacionDe(userId);

  // Una sola contingencia abierta por empresa y clase. Dos abiertas a la vez
  // harían ambiguo cuál cubre qué, y la pregunta «¿había contingencia?» tiene
  // que tener una sola respuesta.
  const abierta = db.prepare(`SELECT id, started_at FROM fe_contingencies
    WHERE organization_id = ? AND kind = ? AND restored_at IS NULL`)
    .get(organizationId, kind);
  if (abierta) {
    return { ok: false, error: "YA_HAY_CONTINGENCIA_ABIERTA", id: abierta.id,
             desde: abierta.started_at,
             detail: `Ya hay una contingencia de ${kind} abierta desde ` +
                     `${abierta.started_at}. Registre el restablecimiento de esa ` +
                     `antes de declarar otra, o amplíe sus notas: dos abiertas a la ` +
                     `vez dejan sin respuesta única la pregunta de cuál cubre qué.` };
  }

  const info = db.prepare(`INSERT INTO fe_contingencies
    (organization_id, kind, provider_id, started_at, evidence, evidence_ref,
     declared_by, notes)
    VALUES (?,?,?,?,?,?,?,?)`).run(organizationId, kind, providerId ?? null,
    inicio, String(evidence).trim(), evidenceRef ?? null, userId ?? null, notes ?? null);

  return { ok: true, id: Number(info.lastInsertRowid), kind, started_at: inicio,
           detail: "Contingencia declarada. El plazo de las 48 horas NO empieza " +
                   "ahora: empieza cuando registre el restablecimiento del servicio." };
}

// ─── Registrar el restablecimiento: acá arranca el reloj ─────────────────────
function restablecer(id, { restoredAt = null, notes = null, userId = null } = {}) {
  const f = filtroDeUsuario(userId);
  const c = db.prepare(
    `SELECT * FROM fe_contingencies WHERE id = ? AND ${f.sql}`).get(Number(id), ...f.params);
  if (!c) return { ok: false, error: "CONTINGENCIA_NO_ENCONTRADA" };
  if (c.restored_at) {
    return { ok: false, error: "YA_RESTABLECIDA", restored_at: c.restored_at,
             detail: `Esta contingencia ya quedó restablecida el ${c.restored_at}. ` +
                     `Mover ese instante cambiaría el plazo de todas las facturas ` +
                     `que se amparan en ella.` };
  }
  const fin = restoredAt ? String(restoredAt).trim() : fecha.ahora();
  if (Number.isNaN(fecha.instanteDe(fin))) {
    return { ok: false, error: "RESTABLECIMIENTO_INVALIDO",
             detail: `No se puede leer "${restoredAt}" como fecha y hora ` +
                     `(AAAA-MM-DD HH:MM:SS).` };
  }
  if (fecha.instanteDe(fin) < fecha.instanteDe(c.started_at)) {
    return { ok: false, error: "RESTABLECIMIENTO_ANTES_DEL_INICIO",
             started_at: c.started_at, restored_at: fin,
             detail: "El servicio no puede restablecerse antes de haberse caído." };
  }

  const f2 = filtroDeUsuario(userId);
  db.prepare(`UPDATE fe_contingencies SET restored_at = ?, restored_by = ?,
    notes = COALESCE(?, notes) WHERE id = ? AND ${f2.sql}`)
    .run(fin, userId ?? null, notes, Number(id), ...f2.params);

  const p = plazoDe({ ...c, restored_at: fin });
  return { ok: true, id: Number(id), restored_at: fin, vence: p?.vence,
           detail: `Servicio restablecido el ${fin}. A partir de ahí corren las ` +
                   `${HORAS_DE_PLAZO} horas calendario: hasta ${p?.vence} para ` +
                   `transmitir lo que quedó pendiente.` };
}

// ─── ¿Había contingencia que cubra este día? ─────────────────────────────────
//
// Devuelve la contingencia que cubre el día de emisión del documento, si la
// hay. «Cubre» quiere decir que empezó el mismo día o antes, y que o sigue
// abierta o se restableció después de ese día.
//
// Se busca por EMPRESA y nunca globalmente: una falla en el proveedor de GLV
// Services SAS no excusa a la de Miami, que responde ante otra autoridad.
function cubriendo(diaDeEmision, organizationId) {
  if (!organizationId) return null;
  const dia = String(diaDeEmision).slice(0, 10);
  return db.prepare(`SELECT * FROM fe_contingencies
    WHERE organization_id = ?
      AND substr(started_at, 1, 10) <= ?
      AND (restored_at IS NULL OR substr(restored_at, 1, 10) >= ?)
    ORDER BY started_at DESC LIMIT 1`).get(organizationId, dia, dia) ?? null;
}

// ─── El dictamen sobre una transmisión ───────────────────────────────────────
//
// Esto NO decide si se transmite: decide qué se deja escrito. Lo llama
// `einvoicing.transition` al pasar a ENVIANDO.
//
//   A_TIEMPO               se emitió hoy. Es el caso normal.
//   EN_CONTINGENCIA        se emitió antes, hay falla comprobada y sigue
//                          abierta: el plazo no ha empezado.
//   DENTRO_DEL_PLAZO       hay falla comprobada, ya restablecida, y estamos
//                          dentro de las 48 horas.
//   FUERA_DEL_PLAZO        hubo contingencia, pero las 48 horas se pasaron.
//   TARDE_SIN_CONTINGENCIA no se transmitió el mismo día y nadie declaró falla
//                          alguna. Es el incumplimiento desnudo, y es el que
//                          más importa que quede escrito.
function dictamen({ issueDate, organizationId }) {
  const dia = String(issueDate).slice(0, 10);
  const diasTarde = fecha.diasEntre(dia, fecha.hoy());
  if (diasTarde <= 0) {
    return { estado: "A_TIEMPO", dias_tarde: 0, a_tiempo: true };
  }

  const c = cubriendo(dia, organizationId);
  if (!c) {
    return { estado: "TARDE_SIN_CONTINGENCIA", dias_tarde: diasTarde, a_tiempo: false,
             detail: `La factura se emitió el ${dia} y se transmite ${diasTarde} ` +
                     `día(s) después. La transmisión debe ser el mismo día, y no ` +
                     `hay ninguna contingencia declarada que cubra esa fecha. Se ` +
                     `transmite —no transmitirla sería peor— y queda registrado.` };
  }
  if (!c.restored_at) {
    return { estado: "EN_CONTINGENCIA", dias_tarde: diasTarde, a_tiempo: true,
             contingencia_id: c.id, clase: c.kind, desde: c.started_at,
             detail: `Amparada en la contingencia #${c.id} (${c.kind}) abierta desde ` +
                     `${c.started_at}. El plazo de las ${HORAS_DE_PLAZO} horas ` +
                     `empezará cuando se registre el restablecimiento.` };
  }
  const p = plazoDe(c);
  const dentro = p && ahoraMs() <= p.vence_ms;
  return dentro
    ? { estado: "DENTRO_DEL_PLAZO", dias_tarde: diasTarde, a_tiempo: true,
        contingencia_id: c.id, clase: c.kind, vence: p.vence,
        detail: `Amparada en la contingencia #${c.id} (${c.kind}), restablecida el ` +
                `${c.restored_at}. Hay plazo hasta ${p.vence}.` }
    : { estado: "FUERA_DEL_PLAZO", dias_tarde: diasTarde, a_tiempo: false,
        contingencia_id: c.id, clase: c.kind, vence: p?.vence,
        detail: `Hubo contingencia #${c.id} (${c.kind}), restablecida el ` +
                `${c.restored_at}, pero las ${HORAS_DE_PLAZO} horas vencieron el ` +
                `${p?.vence}. La transmisión queda fuera de la excepción.` };
}

// ─── Lo que hace falta mirar: lo pendiente con el plazo corriendo ────────────
//
// Una contingencia sin esto sería un registro que nadie lee. El valor está en
// que alguien vea, ANTES de que las 48 horas se acaben, qué quedó sin
// transmitir — porque pasado ese punto ya no hay nada que hacer salvo
// responder por ello.
function pendientesDelPlazo(userId = null) {
  const f = filtroDeUsuario(userId);
  const cs = db.prepare(`SELECT * FROM fe_contingencies
    WHERE ${f.sql} AND restored_at IS NOT NULL`).all(...f.params);

  const ahora = ahoraMs();
  return cs.map(c => {
    const p = plazoDe(c);
    if (!p) return null;
    const horas = (p.vence_ms - ahora) / 3600000;
    // Los documentos emitidos dentro de la ventana que todavía no llegaron a
    // estar enviados. BORRADOR entra: un borrador emitido con fecha de la
    // ventana es exactamente lo que hay que transmitir antes de que el plazo
    // se acabe.
    const fd = filtroDeUsuario(userId, "d");
    const docs = db.prepare(`SELECT d.id, d.full_number, d.issue_date, d.status, d.total
      FROM fe_documents d
      WHERE ${fd.sql}
        AND d.issue_date >= substr(?, 1, 10) AND d.issue_date <= substr(?, 1, 10)
        AND d.status IN ('BORRADOR','NUMERADO','ERROR_TRANSPORTE')
      ORDER BY d.issue_date`)
      .all(...fd.params, c.started_at, c.restored_at);
    if (!docs.length) return null;
    return {
      contingencia_id: c.id, clase: c.kind, organization_id: c.organization_id,
      restored_at: c.restored_at, vence: p.vence,
      horas_restantes: Math.round(horas * 10) / 10,
      vencido: horas < 0,
      documentos: docs,
      detail: horas < 0
        ? `Las ${HORAS_DE_PLAZO} horas de la contingencia #${c.id} vencieron el ` +
          `${p.vence} y quedan ${docs.length} documento(s) sin transmitir.`
        : `Quedan ${docs.length} documento(s) sin transmitir y el plazo de la ` +
          `contingencia #${c.id} vence el ${p.vence}.`,
    };
  }).filter(Boolean);
}

function listar(userId = null, { soloAbiertas = false } = {}) {
  const f = filtroDeUsuario(userId);
  const filas = db.prepare(`SELECT * FROM fe_contingencies
    WHERE ${f.sql} ${soloAbiertas ? "AND restored_at IS NULL" : ""}
    ORDER BY started_at DESC`).all(...f.params);
  return filas.map(c => ({ ...c, plazo: plazoDe(c) }));
}

module.exports = {
  CLASES, HORAS_DE_PLAZO,
  declarar, restablecer, cubriendo, dictamen, pendientesDelPlazo, listar, plazoDe,
};
