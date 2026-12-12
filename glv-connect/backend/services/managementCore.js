"use strict";
// Reglas del sistema de gestión.
//
// Lo que estas reglas protegen es la defensa ante un auditor: un documento
// aprobado por quien lo escribió, o un hallazgo cerrado sin verificar que la
// acción sirvió, son observaciones seguras en cualquiera de las tres normas.

const db = require("../db/database");
const consecutivo = require("./consecutivo");
const cifras = require("../utils/cifras");
const fecha = require("../utils/fechaLocal");
const listas = require("../utils/listas");
// ─── GOS-200 · EL ALCANCE POR EMPRESA, QUE ESTE MÓDULO NO TENÍA ─────────────
//
// `mg_audits` y `mg_findings` TIENEN columna de organización y la alta la
// sella. Lo que no filtraba era la lectura ni la escritura: con el número de
// una auditoría ajena se podía leer su porcentaje de cumplimiento, responderle
// los ítems y REGENERARLE la lista de verificación, que borra los que están
// sin responder.
//
// El detector de fugas no lo veía porque ninguna de las dos tablas estaba en
// `ORG_SCOPED`, que es el registro con el que decide qué vigilar. En este ciclo
// entran las dos, y por eso cada consulta de acá deriva su filtro AL LADO.
const tenant = require("./tenantScope");
const filtroDeUsuario = tenant.filtroDeUsuario;

const NORMS = ["SGSST", "ISO9001", "BASC"];
const NORM_LABEL = {
  SGSST:   "Seguridad y Salud en el Trabajo",
  ISO9001: "Calidad ISO 9001",
  BASC:    "Seguridad BASC",
};
const FINDING_TYPES = ["NC_MAYOR", "NC_MENOR", "OBSERVACION", "OPORTUNIDAD", "FORTALEZA"];
const RESULTS = ["CONFORME", "NO_CONFORME", "OBSERVACION", "NO_APLICA"];

function parseNorms(value) {
  return String(value || "").split(",").map(s => s.trim()).filter(Boolean);
}

function validNorms(value) {
  const list = parseNorms(value);
  const bad = list.filter(n => !NORMS.includes(n));
  return { ok: bad.length === 0, bad, list };
}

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
// ─── GOS-130 · Y acá había otro, con el mismo problema ──────────────────────
//
// Sin llamador de producción: los códigos de auditoría interna (`AUD-…`) y de
// hallazgo (`HAL-…`) los emite `services/entityCreate.js`, con ancho 5. Este
// ayudante usaba ancho 4, así que ni el formato coincidía con el de los
// documentos reales. Lo único que lo invocaba era una prueba suya, que se va
// con él: una prueba de código que nadie usa no defiende nada.

// ─── Documentos ──────────────────────────────────────────────────────────────

// Aprobar una versión la deja vigente y retira la anterior. Quien la preparó
// no puede aprobarla: es el control que piden las tres normas.
// ─── GOS-183 · CREAR Y LISTAR VERSIONES, QUE NO EXISTÍA ─────────────────────
//
// `mg_document_versions` tenía tabla, tenía aprobación —con su regla de que
// quien redacta no aprueba— y tenía la consulta de «cuál es la vigente». Lo que
// NO existía en ninguna parte del sistema era un INSERT: lo busqué en servicios,
// rutas y siembra, y no hay uno solo.
//
// O sea que el control de documentos estaba estructuralmente muerto: nunca
// podía haber una versión que aprobar, y `/documents/:id/current` respondía 404
// para siempre. En un sistema de gestión documental eso no es una pantalla que
// falta: es la mitad del módulo.
//
// Lo que NO decido yo, y queda como pregunta:
//
//   · EL ESQUEMA DE NUMERACIÓN. La versión se teclea. No la genero —«1.0»,
//     «A», «01»— porque el control documental de GLV puede usar letras, y una
//     numeración inventada por mí quedaría en cada procedimiento firmado. La
//     base impide la repetida con su clave única.
//   · SI EL MOTIVO DEL CAMBIO ES OBLIGATORIO. La columna admite nulo. Una
//     versión sin motivo escrito es justo lo que un auditor pregunta, así que
//     la pantalla lo pide y avisa si falta, pero no lo bloqueo: exigirlo es una
//     regla del dueño, no mía.
function crearVersion({ documentId, version, changeReason, fileRef, userId }) {
  const doc = db.prepare("SELECT id, code FROM mg_documents WHERE id = ?").get(documentId);
  if (!doc) return { ok: false, error: "DOCUMENT_NOT_FOUND" };

  const v = String(version ?? "").trim();
  if (!v) {
    return { ok: false, error: "VERSION_REQUERIDA",
             detail: "La versión necesita su identificador —1.0, A, 01—, el que " +
                     "use el control documental de GLV. No se genera solo." };
  }

  const repetida = db.prepare(
    "SELECT id, status FROM mg_document_versions WHERE document_id = ? AND version = ?")
    .get(documentId, v);
  if (repetida) {
    return { ok: false, error: "VERSION_EN_USO", version: v, state: repetida.status,
             detail: `El documento ${doc.code} ya tiene una versión "${v}" y está ` +
                     `${repetida.status}. Dos versiones con el mismo nombre dejan ` +
                     `el historial sin poder decir cuál rigió cuándo.` };
  }

  // Nace en BORRADOR, siempre. Nacer VIGENTE se saltaría la aprobación, que es
  // donde vive la regla de que quien redacta no aprueba.
  const info = db.prepare(`INSERT INTO mg_document_versions
      (document_id, version, status, change_reason, file_ref, prepared_by)
    VALUES (?, ?, 'BORRADOR', ?, ?, ?)`)
    .run(documentId, v, changeReason || null, fileRef || null, userId ?? null);

  return { ok: true, id: info.lastInsertRowid, document_code: doc.code, version: v,
           status: "BORRADOR",
           ...(changeReason ? {} : { aviso:
             "La versión quedó sin motivo del cambio. Es lo primero que " +
             "pregunta una auditoría documental: por qué dejó de servir la " +
             "anterior." }) };
}

// Las versiones de un documento, de la más nueva a la más vieja, con el nombre
// de quien preparó y de quien aprobó. Sin esta consulta la pantalla no puede
// ofrecer QUÉ aprobar: era el otro lado del mismo hueco.
function versionesDe(documentId) {
  return db.prepare(`SELECT dv.*, p.name AS prepared_by_name, a.name AS approved_by_name
       FROM mg_document_versions dv
       LEFT JOIN users p ON p.id = dv.prepared_by
       LEFT JOIN users a ON a.id = dv.approved_by
      WHERE dv.document_id = ?
      ORDER BY dv.id DESC`).all(documentId);
}

function approveVersion({ versionId, userId, userRole, validFrom, validUntil }) {
  const v = db.prepare(`SELECT dv.*, d.code AS doc_code FROM mg_document_versions dv
                        JOIN mg_documents d ON d.id = dv.document_id WHERE dv.id = ?`).get(versionId);
  if (!v) return { ok: false, error: "VERSION_NOT_FOUND" };
  if (v.status === "VIGENTE") return { ok: false, error: "ALREADY_CURRENT" };
  if (v.status === "OBSOLETA") return { ok: false, error: "VERSION_OBSOLETE" };
  if (v.prepared_by && v.prepared_by === userId && userRole !== "SUPER_ADMIN") {
    return { ok: false, error: "SELF_APPROVAL_FORBIDDEN",
             detail: "Quien prepara un documento no puede aprobarlo." };
  }

  db.transaction(() => {
    // GOS-45 · Las dos fechas de vigencia salen del día de la OPERACIÓN y no
    // del reloj del servidor, que es UTC. Entre las 19:00 y la medianoche de
    // Bogotá la versión nueva de un procedimiento quedaba vigente «desde
    // mañana» y por lo tanto no regía, y la anterior quedaba obsoleta con
    // fecha de mañana: cinco horas con dos versiones del mismo documento sin
    // ninguna en pie. En un sistema de gestión documental eso es un hallazgo
    // de auditoría.
    //
    // `approved_at` sí se queda con el reloj en UTC: es un sello de auditoría,
    // como todos los `*_at` del sistema, y lo que importa de él es el orden.
    const dia = fecha.hoy();
    db.prepare(`UPDATE mg_document_versions SET status = 'OBSOLETA', valid_until = ?
                WHERE document_id = ? AND status = 'VIGENTE'`).run(dia, v.document_id);
    db.prepare(`UPDATE mg_document_versions SET status = 'VIGENTE', approved_by = ?,
                approved_at = datetime('now'), valid_from = ?, valid_until = ?
                WHERE id = ?`).run(userId, validFrom || dia, validUntil || null, versionId);
  })();
  return { ok: true, document_code: v.doc_code, version: v.version };
}

function currentVersion(documentId) {
  return db.prepare(
    "SELECT * FROM mg_document_versions WHERE document_id = ? AND status = 'VIGENTE'").get(documentId);
}

// ─── Auditorías ──────────────────────────────────────────────────────────────

// Arma la lista de verificación con los requisitos de las normas del alcance.
// Un recorrido por proceso califica requisitos de varias normas a la vez.
function buildChecklist({ auditId, processIds = [], userId = null }) {
  // El filtro va ACÁ y no en una comprobación previa del enrutador: lo que
  // sigue BORRA los ítems sin responder, así que una auditoría ajena no puede
  // llegar ni a leerse.
  const fa = filtroDeUsuario(userId, "a");
  const a = db.prepare(`SELECT a.id, a.norms FROM mg_audits a
    WHERE a.id = ? AND ${fa.sql}`).get(auditId, ...fa.params);
  if (!a) return { ok: false, error: "AUDIT_NOT_FOUND" };

  const norms = parseNorms(a.norms);
  if (!norms.length) return { ok: false, error: "AUDIT_HAS_NO_NORMS" };

  const marks = norms.map(() => "?").join(",");
  const reqs = db.prepare(
    `SELECT id, norm, clause, title FROM mg_requirements
     WHERE active = 1 AND norm IN (${marks}) ORDER BY norm, clause`).all(...norms);

  const targets = processIds.length ? processIds : [null];
  const ins = db.prepare(`INSERT INTO mg_audit_items
    (audit_id, requirement_id, process_id, question) VALUES (?,?,?,?)`);

  let created = 0;
  db.transaction(() => {
    db.prepare("DELETE FROM mg_audit_items WHERE audit_id = ? AND evaluated_at IS NULL").run(auditId);
    for (const pid of targets) {
      for (const r of reqs) {
        const exists = db.prepare(`SELECT 1 FROM mg_audit_items
          WHERE audit_id = ? AND requirement_id = ? AND (process_id IS ? OR process_id = ?)`)
          .get(auditId, r.id, pid, pid);
        if (exists) continue;
        ins.run(auditId, r.id, pid, `${r.norm} ${r.clause} — ${r.title}`);
        created++;
      }
    }
  })();
  return { ok: true, created, requirements: reqs.length, processes: targets.length };
}

// Resumen de la auditoría por norma: así se ve de un vistazo cómo quedó cada una.
function auditSummary(auditId, userId = null) {
  const fa = filtroDeUsuario(userId, "a");
  const a = db.prepare(`SELECT a.* FROM mg_audits a
    WHERE a.id = ? AND ${fa.sql}`).get(auditId, ...fa.params);
  if (!a) return null;

  const rows = db.prepare(`SELECT r.norm, i.result, COUNT(*) n
    FROM mg_audit_items i LEFT JOIN mg_requirements r ON r.id = i.requirement_id
    WHERE i.audit_id = ? GROUP BY r.norm, i.result`).all(auditId);

  const byNorm = {};
  for (const n of parseNorms(a.norms)) {
    byNorm[n] = { label: NORM_LABEL[n] || n, total: 0, CONFORME: 0, NO_CONFORME: 0,
                  OBSERVACION: 0, NO_APLICA: 0, pendiente: 0 };
  }
  for (const r of rows) {
    const slot = byNorm[r.norm];
    if (!slot) continue;
    slot.total += r.n;
    if (r.result) slot[r.result] = (slot[r.result] || 0) + r.n;
    else slot.pendiente += r.n;
  }
  for (const n of Object.values(byNorm)) {
    const evaluados = n.total - n.pendiente - n.NO_APLICA;
    n.cumplimiento_pct = evaluados > 0 ? Number((n.CONFORME / evaluados * 100).toFixed(1)) : null;
  }

  return {
    ...a,
    norms_list: parseNorms(a.norms),
    by_norm: byNorm,
    // Los hallazgos llevan su propio filtro aunque la auditoría ya esté
    // acotada: son otra tabla con columna de empresa, y un conteo que se apoya
    // en el alcance del vecino es el defecto que GOS-193 ya cerró en otro
    // módulo.
    findings: (() => {
      const ff = filtroDeUsuario(userId, "f");
      return db.prepare(`SELECT COUNT(*) c FROM mg_findings f
        WHERE f.audit_id = ? AND ${ff.sql}`).get(auditId, ...ff.params).c;
    })(),
    open_findings: (() => {
      const ff = filtroDeUsuario(userId, "f");
      return db.prepare(`SELECT COUNT(*) c FROM mg_findings f
        WHERE f.audit_id = ? AND f.status != 'CERRADO' AND ${ff.sql}`)
        .get(auditId, ...ff.params).c;
    })(),
  };
}

// ─── GOS-50 · Responder la lista de verificación ─────────────────────────────
//
// EL DEFECTO
//
// `buildChecklist` generaba los ítems y `auditSummary` está escrito completo
// para reportar CONFORME, NO_CONFORME, OBSERVACION, NO_APLICA, los pendientes y
// un porcentaje de cumplimiento por norma. Pero NADIE escribía
// `mg_audit_items.result`: `grep` sobre rutas y servicios no daba un solo
// UPDATE de esa tabla.
//
// Así que todo ítem quedaba `pendiente` para siempre y `cumplimiento_pct` era
// `null` invariablemente. Seis columnas sin escritor: `result`,
// `evidence_found`, `note`, `evaluated_at`, `evaluated_by` y `evidence_asked`.
//
// En otras palabras: el módulo generaba la lista de verificación de una
// auditoría y no había forma de RESPONDERLA. La razón de ser de este módulo es
// demostrarle a un auditor externo que los requisitos se cumplen, y el
// cumplimiento no se podía registrar.
//
// Es la clase que se repitió todo el proyecto: el lector completo y bien
// escrito, el escritor inexistente. La misma forma que `evaluateIssue`
// calculando un plazo de reclamo que no se guardaba, que `markRndcResult` sin
// ruta, y que los catorce soportes que exigían firma sin tipo firmable.
//
// POR QUÉ `NO_CONFORME` AVISA Y NO CREA EL HALLAZGO SOLO
//
// Una no conformidad de auditoría tiene que quedar como hallazgo con acción
// correctiva: eso lo pide la norma. Pero crear el hallazgo automáticamente es
// una decisión de diseño que nadie me pidió —quién queda responsable, con qué
// plazo, con qué descripción— y un hallazgo creado por la máquina sin
// responsable es un hallazgo que nadie cierra.
//
// Así que se devuelve el aviso con el `audit_id` para que la pantalla lo
// prellene, y la persona lo levanta. Es la misma disciplina del resto del
// sistema: el aviso obliga a decidir, no decide.
function evaluarItem({ itemId, result, evidenceFound = null, note = null }, userId = null) {
  // El ítem no tiene columna de empresa: es hijo de su auditoría, así que se
  // acota POR ELLA en la misma consulta. Un `EXISTS` y no un `JOIN` suelto,
  // para que no haya forma de leer el ítem sin la auditoría al lado.
  const fi = filtroDeUsuario(userId, "a");
  const item = db.prepare(`SELECT i.* FROM mg_audit_items i
    WHERE i.id = ? AND EXISTS (
      SELECT 1 FROM mg_audits a WHERE a.id = i.audit_id AND ${fi.sql})`)
    .get(itemId, ...fi.params);
  if (!item) return { ok: false, error: "ITEM_NO_EXISTE", item_id: itemId };

  const r = listas.valorDeLista(result, RESULTS, "result", { requerido: true });
  if (!r.ok) return r;

  const fs2 = filtroDeUsuario(userId, "a");
  const auditoria = db.prepare(`SELECT a.id, a.status FROM mg_audits a
    WHERE a.id = ? AND ${fs2.sql}`).get(item.audit_id, ...fs2.params);
  if (auditoria?.status === "CERRADA") {
    return { ok: false, error: "AUDITORIA_CERRADA",
             detail: "La auditoría ya está cerrada. Un resultado que cambia " +
                     "después del cierre deja el informe firmado diciendo otra " +
                     "cosa que el sistema." };
  }

  // NO_CONFORME exige decir qué se buscó y no se encontró. Una no conformidad
  // sin evidencia de qué falló no se puede corregir ni discutir.
  if (r.value === "NO_CONFORME" && !evidenceFound && !note) {
    return { ok: false, error: "EVIDENCIA_REQUERIDA",
             detail: "Una no conformidad tiene que decir qué se buscó y qué se " +
                     "encontró, o queda sin con qué sustentarla ante el auditado." };
  }

  // El UPDATE se acota SOLO: el ítem es hijo de su auditoría y el filtro se
  // deriva al lado, no veinte líneas arriba. Es la convención que este
  // repositorio pagó con GOS-193: el alcance no puede depender de que una
  // guarda siga estando cerca, porque un comentario de más la aleja.
  const fu = filtroDeUsuario(userId, "a");
  const hecho = db.prepare(`UPDATE mg_audit_items
     SET result = ?, evidence_found = ?, note = ?,
         evaluated_at = ?, evaluated_by = ?
   WHERE id = ? AND EXISTS (
     SELECT 1 FROM mg_audits a
      WHERE a.id = mg_audit_items.audit_id AND ${fu.sql})`)
    .run(r.value, evidenceFound, note, fecha.ahora(), userId, itemId, ...fu.params);
  // Puede no cambiar NADA si el ítem dejó de estar en el alcance entre la
  // lectura y esta línea. Decirlo es la diferencia entre «se guardó» y una
  // respuesta que miente.
  if (!hecho.changes) return { ok: false, error: "ITEM_NO_EXISTE", item_id: itemId };

  const salida = { ok: true, id: itemId, result: r.value, audit_id: item.audit_id };

  if (r.value === "NO_CONFORME") {
    salida.aviso = "No conformidad registrada. Tiene que quedar como hallazgo " +
                   "con responsable, plazo y verificación de eficacia; el " +
                   "resultado del ítem por sí solo no obliga a nadie a nada.";
    salida.levantar_hallazgo = { audit_id: item.audit_id,
                                 requirement_id: item.requirement_id,
                                 finding_type: "NC_MENOR" };
  }
  return salida;
}

// Lo que falta por responder de una auditoría, para que la pantalla lo muestre
// y quien la cierre sepa qué queda. No bloquea el cierre: eso es una regla que
// no me dieron, y avisar es lo que deja decidir.
function itemsPendientes(auditId, userId = null) {
  const fa = filtroDeUsuario(userId, "a");
  return db.prepare(`SELECT i.id, i.question, r.norm, r.clause
     FROM mg_audit_items i
     LEFT JOIN mg_requirements r ON r.id = i.requirement_id
    WHERE i.audit_id = ? AND i.result IS NULL AND EXISTS (
      SELECT 1 FROM mg_audits a WHERE a.id = i.audit_id AND ${fa.sql})
    ORDER BY r.norm, r.clause`).all(auditId, ...fa.params);
}

// GOS-200 · ¿Existe esta auditoría PARA QUIEN PREGUNTA? Las rutas la necesitan
// para contestar 404 en vez de una lista vacía: un cero presentado como
// respuesta válida dice «esta auditoría no tiene nada pendiente», y lo que pasa
// es que es de otra empresa. Las dos cosas se ven igual en la pantalla y se
// arreglan distinto.
function auditoriaAcotada(auditId, userId = null) {
  const fa = filtroDeUsuario(userId, "a");
  return db.prepare(`SELECT a.id, a.status FROM mg_audits a
    WHERE a.id = ? AND ${fa.sql}`).get(auditId, ...fa.params) || null;
}

// GOS-200 · Cuántos ítems tiene una auditoría, acotada. La ruta lo contaba con
// su propia consulta sin filtro, y un total que no se acota le dice a una
// empresa cuánto trabajo tiene la otra.
function itemsTotales(auditId, userId = null) {
  const fa = filtroDeUsuario(userId, "a");
  return db.prepare(`SELECT COUNT(*) c FROM mg_audit_items i
    WHERE i.audit_id = ? AND EXISTS (
      SELECT 1 FROM mg_audits a WHERE a.id = i.audit_id AND ${fa.sql})`)
    .get(auditId, ...fa.params).c;
}

// ─── Hallazgos ───────────────────────────────────────────────────────────────

// Un hallazgo no se cierra sin causa raíz, acción y verificación de eficacia.
// Y quien lo levantó no lo verifica: eso lo pide ISO 9001 y lo revisa BASC.
function closeFinding({ findingId, userId, userRole, effectivenessCheck }) {
  const ff = filtroDeUsuario(userId, "f");
  const f = db.prepare(`SELECT f.* FROM mg_findings f
    WHERE f.id = ? AND ${ff.sql}`).get(findingId, ...ff.params);
  if (!f) return { ok: false, error: "FINDING_NOT_FOUND" };
  if (f.status === "CERRADO") return { ok: false, error: "ALREADY_CLOSED" };

  const missing = [];
  if (!f.root_cause)        missing.push("root_cause");
  if (!f.corrective_action) missing.push("corrective_action");
  if (!effectivenessCheck)  missing.push("effectiveness_check");
  if (missing.length) {
    return { ok: false, error: "INCOMPLETE_FINDING", missing,
             detail: "Falta causa raíz, acción correctiva o verificación de eficacia." };
  }
  if (f.created_by && f.created_by === userId && userRole !== "SUPER_ADMIN") {
    return { ok: false, error: "SELF_VERIFICATION_FORBIDDEN",
             detail: "Quien levanta un hallazgo no verifica su propio cierre." };
  }

  // Mismo motivo que el ítem: el filtro se deriva acá, pegado a la escritura.
  const fc = filtroDeUsuario(userId, "mg_findings");
  const cerrado = db.prepare(`UPDATE mg_findings
     SET status = 'CERRADO', effectiveness_check = ?,
         verified_by = ?, verified_at = datetime('now'),
         closed_at = datetime('now')
   WHERE id = ? AND ${fc.sql}`)
    .run(effectivenessCheck, userId, findingId, ...fc.params);
  if (!cerrado.changes) return { ok: false, error: "FINDING_NOT_FOUND" };
  return { ok: true, finding_code: f.finding_code };
}

function findingsOverview(userId = null) {
  const ff = filtroDeUsuario(userId, "f");
  const rows = db.prepare(`SELECT f.norms, f.finding_type, f.status, f.due_date,
                                  f.closed_at
                           FROM mg_findings f WHERE ${ff.sql}`).all(...ff.params);
  const today = fecha.hoy();
  const out = { total: rows.length, abiertos: 0, cerrados: 0, vencidos: 0,
                por_tipo: {}, por_norma: {} };
  for (const r of rows) {
    if (r.status === "CERRADO") out.cerrados++;
    else {
      out.abiertos++;
      if (r.due_date && r.due_date < today) out.vencidos++;
    }
    out.por_tipo[r.finding_type] = (out.por_tipo[r.finding_type] || 0) + 1;
    for (const n of parseNorms(r.norms)) {
      out.por_norma[n] = (out.por_norma[n] || 0) + 1;
    }
  }
  return out;
}

// ─── Indicadores ─────────────────────────────────────────────────────────────

// Se guarda numerador y denominador porque la auditoría pide rehacer el cálculo.
function recordIndicator({ indicatorId, period, numerator, denominator, note, userId }) {
  const ind = db.prepare("SELECT * FROM mg_indicators WHERE id = ?").get(indicatorId);
  if (!ind) return { ok: false, error: "INDICATOR_NOT_FOUND" };
  if (!/^\d{4}(-\d{2})?$/.test(String(period || ""))) {
    return { ok: false, error: "INVALID_PERIOD", detail: "Use AAAA-MM o AAAA." };
  }
  const num = Number(numerator);
  const den = denominator === undefined || denominator === null ? null : Number(denominator);
  if (!Number.isFinite(num)) return { ok: false, error: "NUMERATOR_REQUIRED" };
  if (den !== null && den === 0) return { ok: false, error: "DENOMINATOR_ZERO" };

  const result = den === null ? num : Number((num / den * 100).toFixed(4));

  db.prepare(`INSERT INTO mg_indicator_values (indicator_id, period, numerator, denominator, result, note, recorded_by)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(indicator_id, period) DO UPDATE SET
      numerator = excluded.numerator, denominator = excluded.denominator,
      result = excluded.result, note = excluded.note,
      recorded_by = excluded.recorded_by, recorded_at = datetime('now')`)
    .run(indicatorId, period, num, den, result, note ?? null, userId ?? null);

  const meets = ind.target == null ? null
    : (ind.direction === "MAYOR_MEJOR" ? result >= ind.target : result <= ind.target);
  return { ok: true, result, target: ind.target, meets_target: meets };
}

// ─── Capacitación ────────────────────────────────────────────────────────────

// ─── GOS-217 · EL RIESGO, EL PROGRAMA DE AUDITORÍA Y LA REVISIÓN POR LA
// ─── DIRECCIÓN: las tres piezas que una certificación pide primero ──────────
//
// Las tres tablas tenían columnas completas y nadie las escribía:
//
//   `mg_risks`             la matriz de riesgos por proceso
//   `mg_audit_programs`    el programa ANUAL que planea las auditorías
//   `mg_management_reviews` la revisión por la dirección
//
// Un sistema de gestión sin riesgos registrados no tiene de qué hablar en su
// revisión; las auditorías se podían registrar una por una y el programa que
// las planea no; y la revisión por la dirección es un requisito EXPLÍCITO de la
// norma —sin filas, una auditoría de certificación pregunta por ella y no hay
// qué mostrar—.
//
// LO QUE NO DECIDO YO, Y ES LO IMPORTANTE DEL RIESGO
//
// La ESCALA no está definida en ninguna parte del sistema: ni el rango de
// probabilidad e impacto ni los umbrales que convierten un producto en BAJO,
// MEDIO, ALTO o EXTREMO. Eso es el método de la organización y de la norma que
// lo exija, no mío: un riesgo clasificado con una escala inventada se trata con
// la urgencia equivocada. Así que el nivel se GUARDA como lo determina quien
// evalúa, y es la pregunta 25.
//
// Lo que sí se comprueba es la COHERENCIA, que no depende de la escala:
// un control no puede EMPEORAR el riesgo, y no hay riesgo residual sin
// controles declarados.
const NIVELES_SUGERIDOS = ["BAJO", "MEDIO", "ALTO", "EXTREMO"];

function registrarRiesgo({ code, processId, norms = "", description, cause,
                           consequence, probability, impact, inherentLevel,
                           existingControls, residualProb, residualImpact,
                           residualLevel, treatment, ownerId, reviewDate,
                           userId = null } = {}) {
  const desc = String(description ?? "").trim();
  if (!desc) {
    return { ok: false, error: "DESCRIPCION_REQUERIDA",
             detail: "Un riesgo sin describir no se puede tratar ni discutir." };
  }
  const normas = validNorms(norms);
  if (!normas.ok) {
    return { ok: false, error: "NORMA_INVALIDA", bad: normas.bad, valid: NORMS,
             detail: `No reconozco: ${normas.bad.join(", ")}.` };
  }

  const num = (v) => v == null || String(v).trim() === "" ? null : Number(v);
  const p = num(probability), i = num(impact);
  const rp = num(residualProb), ri = num(residualImpact);
  for (const [campo, valor] of [["probability", p], ["impact", i],
                                ["residual_prob", rp], ["residual_impact", ri]]) {
    if (valor !== null && (!Number.isInteger(valor) || valor < 1)) {
      return { ok: false, error: "VALOR_INVALIDO", field: campo,
               raw: String(valor),
               detail: "La probabilidad y el impacto son enteros desde 1. La " +
                       "ESCALA la define la organización; el sistema no la " +
                       "inventa." };
    }
  }

  // Coherencia, que no depende de la escala: un control no puede EMPEORAR el
  // riesgo. Si el residual es mayor que el inherente, o la evaluación está mal
  // o los «controles» no son controles.
  if (p !== null && rp !== null && rp > p) {
    return { ok: false, error: "RESIDUAL_PEOR_QUE_INHERENTE", field: "residual_prob",
             detail: `La probabilidad residual (${rp}) no puede ser mayor que la ` +
                     `inherente (${p}): un control no empeora el riesgo.` };
  }
  if (i !== null && ri !== null && ri > i) {
    return { ok: false, error: "RESIDUAL_PEOR_QUE_INHERENTE", field: "residual_impact",
             detail: `El impacto residual (${ri}) no puede ser mayor que el ` +
                     `inherente (${i}).` };
  }
  // Y no hay residual sin controles: un residual más bajo que el inherente
  // AFIRMA que algo lo mitiga. Sin controles declarados, esa mejora no se puede
  // auditar y es la que un certificador pide primero.
  const controles = String(existingControls ?? "").trim();
  if (!controles && (rp !== null || ri !== null)) {
    return { ok: false, error: "RESIDUAL_SIN_CONTROLES",
             detail: "Un riesgo residual afirma que algo mitiga el inherente. " +
                     "Sin controles declarados no hay qué auditar." };
  }

  const codigo = String(code ?? "").trim().toUpperCase()
    || consecutivo.porPrefijoYAnio("RSG", "mg_risks", "code", 4,
         { organizationId: tenant.organizationOf({ id: userId })?.organizationId ?? null });

  // La empresa se ESCRIBE además de numerar por ella: contar por una columna
  // que nadie llena es contar filas en nulo (GOS-128).
  const empresaRiesgo = tenant.organizationOf({ id: userId })?.organizationId ?? null;
  const info = db.prepare(`INSERT INTO mg_risks
      (code, process_id, norms, description, cause, consequence, probability,
       impact, inherent_level, existing_controls, residual_prob, residual_impact,
       residual_level, treatment, owner_id, review_date, active, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`)
    .run(codigo, processId ?? null, normas.list.join(","), desc,
         cause ?? null, consequence ?? null, p, i,
         inherentLevel ? String(inherentLevel).trim().toUpperCase() : null,
         controles || null, rp, ri,
         residualLevel ? String(residualLevel).trim().toUpperCase() : null,
         treatment ?? null, ownerId ?? null, reviewDate ?? null, empresaRiesgo);

  const avisos = [];
  if (!inherentLevel) {
    avisos.push("El riesgo quedó SIN NIVEL inherente: la escala la define la " +
                "organización y el sistema no la inventa, así que hasta que " +
                "alguien lo clasifique no se puede priorizar.");
  }
  if (!ownerId) {
    avisos.push("Y sin dueño: un riesgo que no es de nadie no se trata.");
  }
  return { ok: true, id: info.lastInsertRowid, code: codigo,
           ...(avisos.length ? { aviso: avisos.join(" ") } : {}) };
}

function riesgos({ soloActivos = true, userId = null } = {}) {
  const f = filtroDeUsuario(userId, "r");
  return db.prepare(`SELECT r.*, u.name AS owner_name, p.name AS process_name
      FROM mg_risks r
      LEFT JOIN users u ON u.id = r.owner_id
      LEFT JOIN mg_processes p ON p.id = r.process_id
     WHERE ${f.sql}${soloActivos ? " AND r.active = 1" : ""}
     ORDER BY r.code`).all(...f.params)
    .map(r => ({ ...r,
      // Lo que falta para que el riesgo esté tratado, calculado en un solo
      // sitio: es la pregunta que hace quien responde por el sistema.
      falta: [
        !r.inherent_level && "clasificar el nivel inherente",
        !r.existing_controls && "declarar los controles",
        !r.owner_id && "asignar un dueño",
        !r.treatment && "definir el tratamiento",
      ].filter(Boolean) }));
}

// ─── El programa anual de auditorías ────────────────────────────────────────
//
// Es el que PLANEA las auditorías del año. Las auditorías se podían registrar
// una por una sin programa, así que el sistema tenía ejecución sin plan — y la
// norma pide el plan.
function programaDeAuditoria({ year, norms = "", criteria, userId = null } = {}) {
  const anio = Number(year);
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) {
    return { ok: false, error: "ANIO_INVALIDO", raw: String(year) };
  }
  const normas = validNorms(norms);
  if (!normas.ok) {
    return { ok: false, error: "NORMA_INVALIDA", bad: normas.bad, valid: NORMS };
  }
  const ya = db.prepare("SELECT id, status FROM mg_audit_programs WHERE year = ?")
    .get(anio);
  if (ya) {
    return { ok: false, error: "ANIO_YA_TIENE_PROGRAMA", id: ya.id,
             status: ya.status,
             detail: `${anio} ya tiene programa. Dos programas del mismo año ` +
                     `dejarían sin saber cuál es el vigente.` };
  }
  const info = db.prepare(`INSERT INTO mg_audit_programs
      (year, norms, criteria, status) VALUES (?,?,?, 'BORRADOR')`)
    .run(anio, normas.list.join(","), criteria ?? null);
  return { ok: true, id: info.lastInsertRowid, year: anio, status: "BORRADOR",
           aviso: "Queda en BORRADOR: un programa sin aprobar no sustenta las " +
                  "auditorías que se ejecuten contra él." };
}

function aprobarPrograma({ programId, userId = null } = {}) {
  const p = db.prepare("SELECT id, year, status FROM mg_audit_programs WHERE id = ?")
    .get(programId);
  if (!p) return { ok: false, error: "PROGRAMA_NO_EXISTE" };
  if (p.status === "APROBADO") {
    return { ok: false, error: "YA_APROBADO", year: p.year };
  }
  db.prepare(`UPDATE mg_audit_programs SET status = 'APROBADO',
    approved_by = ?, approved_at = datetime('now') WHERE id = ?`)
    .run(userId, p.id);
  return { ok: true, id: p.id, year: p.year, status: "APROBADO" };
}

function programas({ userId = null } = {}) {
  // El conteo de auditorías va ACOTADO aunque el programa sea del grupo: sin el
  // filtro, el programa diría «cinco auditorías» contando las de las otras dos
  // empresas, y eso es una cifra de cumplimiento equivocada —el mismo defecto
  // del tablero ejecutivo de GOS-204, en pequeño—. Lo marcó el detector de
  // fugas.
  const f = filtroDeUsuario(userId, "a");
  return db.prepare(`SELECT g.*, u.name AS approved_name,
      (SELECT COUNT(*) FROM mg_audits a
        WHERE a.program_id = g.id AND ${f.sql}) AS auditorias
    FROM mg_audit_programs g LEFT JOIN users u ON u.id = g.approved_by
    ORDER BY g.year DESC`).all(...f.params);
}

// ─── La revisión por la dirección ───────────────────────────────────────────
//
// Requisito EXPLÍCITO de la norma. Sin filas, una auditoría de certificación
// pregunta por ella y no hay qué mostrar.
function registrarRevision({ year, norms = "", heldAt, attendees, inputs,
                             decisions, resources, userId = null } = {}) {
  const anio = Number(year);
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100) {
    return { ok: false, error: "ANIO_INVALIDO", raw: String(year) };
  }
  const normas = validNorms(norms);
  if (!normas.ok) {
    return { ok: false, error: "NORMA_INVALIDA", bad: normas.bad, valid: NORMS };
  }
  // Las ENTRADAS y las DECISIONES son lo que la norma pide de una revisión: sin
  // entradas no se revisó nada, y sin decisiones la reunión no decidió nada.
  // Una revisión registrada sin las dos es una fila que no sirve de evidencia.
  if (!String(inputs ?? "").trim()) {
    return { ok: false, error: "ENTRADAS_REQUERIDAS",
             detail: "Sin entradas no se revisó nada: la norma pide sobre qué " +
                     "información decidió la dirección." };
  }
  if (!String(decisions ?? "").trim()) {
    return { ok: false, error: "DECISIONES_REQUERIDAS",
             detail: "Una revisión sin decisiones es una reunión, y lo que la " +
                     "norma pide es qué se decidió." };
  }

  let cuando = null;
  if (heldAt !== undefined && heldAt !== null && String(heldAt).trim() !== "") {
    const d = fecha.leerDia(heldAt, { campo: "held_at" });
    if (!d.ok) return d;
    cuando = d.dia;
  }

  const code = consecutivo.porPrefijoYAnio("RVD", "mg_management_reviews",
    "review_code", 3,
    { organizationId: tenant.organizationOf({ id: userId })?.organizationId ?? null });

  const empresaRevision = tenant.organizationOf({ id: userId })?.organizationId ?? null;
  const info = db.prepare(`INSERT INTO mg_management_reviews
      (review_code, year, norms, held_at, attendees, inputs, decisions,
       resources, status, created_by, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(code, anio, normas.list.join(","), cuando, attendees ?? null,
         String(inputs).trim(), String(decisions).trim(), resources ?? null,
         cuando ? "REALIZADA" : "PLANIFICADA", userId, empresaRevision);

  return { ok: true, id: info.lastInsertRowid, review_code: code,
           status: cuando ? "REALIZADA" : "PLANIFICADA",
           ...(attendees ? {} : { aviso:
             "Sin asistentes registrados: una revisión por la dirección sin " +
             "quiénes estuvieron no demuestra que la dirección participó." }) };
}

function revisiones({ userId = null } = {}) {
  const f = filtroDeUsuario(userId, "r");
  return db.prepare(`SELECT r.*, u.name AS created_name
    FROM mg_management_reviews r LEFT JOIN users u ON u.id = r.created_by
   WHERE ${f.sql}
   ORDER BY r.year DESC, r.id DESC`).all(...f.params);
}

// ─── GOS-216 · LA CAPACITACIÓN Y QUIÉN ASISTIÓ ──────────────────────────────
//
// `mg_trainings` y `mg_training_attendance` tenían tabla y nadie las escribía,
// y `trainingCoverage` —que está justo abajo— calcula la COBERTURA sobre la
// segunda. O sea: el indicador de cobertura de capacitación daba **cero para
// siempre**, y la pantalla de indicadores que construí en GOS-209 lo iba a
// mostrar en amarillo sin que nadie pudiera arreglarlo.
//
// Lo que una auditoría de certificación pide de una capacitación no es la lista
// de temas: es **la asistencia firmada**. Por eso la asistencia es una tabla
// aparte, con quién, si asistió, si aprobó y si firmó.
//
// LO QUE NO DECIDO YO: con cuánta nota se aprueba. `passed` llega como dato y
// no se deduce de `score`, porque el umbral es de cada curso y de la norma que
// lo exija, no mío. Si algún día hay umbral, se configura.
function crearCapacitacion({ topic, norms = "", mandatory = false, periodicity,
                             instructor, heldAt, durationHours, location,
                             userId = null } = {}) {
  const tema = String(topic ?? "").trim();
  if (!tema) {
    return { ok: false, error: "TEMA_REQUERIDO",
             detail: "Una capacitación sin tema no se puede exigir ni demostrar." };
  }
  // Las normas se validan contra la lista del sistema: una capacitación que dice
  // cubrir una norma inventada no cubre nada en la revisión.
  //
  // `validNorms` devuelve `{ ok, bad, list }` —no `value`, que es lo que yo
  // había escrito de memoria—. Devolverlo tal cual habría dado un rechazo SIN
  // código de error, y la pantalla habría mostrado un fallo sin nombre.
  // GOS-250 · Las HORAS de la capacitación. Entran en el indicador de horas de
  // formación por trabajador, que es uno de los que se reportan, y en la
  // constancia que se le da a la persona. Una capacitación de 1.500 minutos
  // tecleada en horas como «1.500» quedaba en 1,5 horas.
  const horas = cifras.leerCifra(durationHours, "duration_hours", { permitirCero: true });
  if (!horas.ok) return { ok: false, ...horas };
  const normas = validNorms(norms);
  if (!normas.ok) {
    return { ok: false, error: "NORMA_INVALIDA", bad: normas.bad, valid: NORMS,
             detail: `No reconozco: ${normas.bad.join(", ")}.` };
  }

  let cuando = null;
  if (heldAt !== undefined && heldAt !== null && String(heldAt).trim() !== "") {
    const d = fecha.leerDia(heldAt, { campo: "held_at" });
    if (!d.ok) return d;
    cuando = d.dia;
  }

  // PLANIFICADA mientras no tenga fecha; REALIZADA cuando la tiene. El estado
  // no se recibe: se deriva del hecho, porque una capacitación «realizada» sin
  // fecha es una afirmación que no se puede auditar.
  const estado = cuando ? "REALIZADA" : "PLANIFICADA";
  // La serie es POR EMPRESA, como todas las de este sistema: el trinquete de
  // consecutivos marcó mi primera versión, que numeraba compartido. Y la
  // empresa se ESCRIBE además en la fila: contar por una columna que nadie
  // llena es contar filas en nulo, que es el defecto de GOS-128.
  const empresa = tenant.organizationOf({ id: userId })?.organizationId ?? null;
  const code = consecutivo.porPrefijoYAnio("CAP", "mg_trainings",
    "training_code", 4, { organizationId: empresa });

  const info = db.prepare(`INSERT INTO mg_trainings
      (training_code, topic, norms, mandatory, periodicity, instructor, held_at,
       duration_hours, location, status, created_by, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(code, tema, normas.list.join(","), mandatory ? 1 : 0,
         periodicity ? String(periodicity).trim() : null,
         instructor ? String(instructor).trim() : null, cuando,
         horas.value,
         location ? String(location).trim() : null, estado, userId, empresa);

  return { ok: true, id: info.lastInsertRowid, training_code: code,
           status: estado, norms: normas.list.join(","),
           // Una capacitación sin asistentes no tiene cobertura, y eso NO es
           // cobertura cero: es que todavía no se registró a nadie. Se dice al
           // crearla para que no se lea como un curso al que nadie fue.
           aviso: "Queda sin asistentes: la cobertura no se puede calcular " +
                  "hasta que se registre a quién se convocó." };
}

function registrarAsistencia({ trainingId, personName, documentId, position,
                               attended = true, score, passed, signed = false,
                               signatureRef, userId = null } = {}) {
  const ft = filtroDeUsuario(userId, "t");
  const t = db.prepare(`SELECT t.id, t.topic FROM mg_trainings t
    WHERE t.id = ? AND ${ft.sql}`).get(trainingId, ...ft.params);
  if (!t) return { ok: false, error: "CAPACITACION_NO_EXISTE" };
  // GOS-250 · El puntaje de la evaluación de la capacitación. Es la evidencia
  // de que la persona aprobó, y lo que se le muestra a un auditor cuando
  // pregunta si el trabajador está formado para la tarea.
  const punt = cifras.leerCifra(score, "score", { permitirCero: true });
  if (!punt.ok) return { ok: false, ...punt };

  const persona = String(personName ?? "").trim();
  if (!persona) {
    return { ok: false, error: "PERSONA_REQUERIDA",
             detail: "Una asistencia sin nombre no demuestra que alguien fue." };
  }
  // No se puede aprobar quien no asistió: es la contradicción que una auditoría
  // encuentra primero, y guardarla dejaría la cobertura diciendo algo imposible.
  if (passed && !attended) {
    return { ok: false, error: "APROBO_SIN_ASISTIR",
             detail: `${persona} no asistió, así que no puede quedar aprobado. ` +
                     `Si asistió, marque la asistencia.` };
  }
  if (signed && !attended) {
    return { ok: false, error: "FIRMO_SIN_ASISTIR",
             detail: `La firma de asistencia es de quien asistió: ${persona} ` +
                     `está marcado como ausente.` };
  }

  // El INSERT se acota solo contra su capacitación: la asistencia no tiene
  // columna de empresa porque es hija, y el alcance no puede depender de que la
  // guarda de arriba siga estando cerca.
  const fa = filtroDeUsuario(userId, "t");
  const info = db.prepare(`INSERT INTO mg_training_attendance
      (training_id, person_name, document_id, position, user_id, attended,
       score, passed, signed, signature_ref)
    SELECT t.id, ?,?,?,?,?,?,?,?,?
      FROM mg_trainings t WHERE t.id = ? AND ${fa.sql}`)
    .run(persona, documentId ?? null,
         position ? String(position).trim() : null, userId,
         attended ? 1 : 0,
         punt.value,
         passed == null ? null : (passed ? 1 : 0),
         signed ? 1 : 0, signatureRef ?? null, t.id, ...fa.params);
  if (!info.changes) return { ok: false, error: "CAPACITACION_NO_EXISTE" };

  const cobertura = trainingCoverage(t.id, userId);
  return { ok: true, id: info.lastInsertRowid, cobertura,
           // Una asistencia sin firma es la que una auditoría devuelve: se dice
           // en el momento, no cuando llega el auditor.
           ...(attended && !signed
             ? { aviso: "Asistió y NO está firmada. Una asistencia sin firma es " +
                        "la que una auditoría de certificación no acepta." }
             : {}) };
}

// Las capacitaciones con su cobertura, que es lo que la pantalla necesita para
// mostrar a cuáles les falta gente por registrar.
function capacitaciones({ limite = 100, userId = null } = {}) {
  const f = filtroDeUsuario(userId, "t");
  return db.prepare(`SELECT t.* FROM mg_trainings t WHERE ${f.sql}
    ORDER BY t.held_at IS NULL DESC, t.held_at DESC, t.id DESC LIMIT ?`)
    .all(...f.params, Math.min(Number(limite) || 100, 500))
    .map(t => ({ ...t, cobertura: trainingCoverage(t.id, userId) }));
}

function asistentesDe(trainingId, userId = null) {
  const f = filtroDeUsuario(userId, "t");
  return db.prepare(`SELECT a.* FROM mg_training_attendance a
    WHERE a.training_id = ? AND EXISTS (
      SELECT 1 FROM mg_trainings t WHERE t.id = a.training_id AND ${f.sql})
    ORDER BY a.person_name`).all(trainingId, ...f.params);
}

function trainingCoverage(trainingId, userId = null) {
  const f = filtroDeUsuario(userId, "t");
  const rows = db.prepare(`SELECT a.attended, a.passed, a.signed
    FROM mg_training_attendance a
   WHERE a.training_id = ? AND EXISTS (
     SELECT 1 FROM mg_trainings t WHERE t.id = a.training_id AND ${f.sql})`)
    .all(trainingId, ...f.params);
  if (!rows.length) return { convocados: 0, asistieron: 0, cobertura_pct: null, firmados: 0 };
  const asistieron = rows.filter(r => r.attended).length;
  return {
    convocados: rows.length,
    asistieron,
    cobertura_pct: Number((asistieron / rows.length * 100).toFixed(1)),
    firmados: rows.filter(r => r.signed).length,
    aprobados: rows.filter(r => r.passed).length,
  };
}

module.exports = {
  NORMS, NORM_LABEL, FINDING_TYPES, RESULTS,
  parseNorms, validNorms,
  approveVersion, currentVersion, crearVersion, versionesDe,
  buildChecklist, auditSummary,
  closeFinding, findingsOverview, itemsTotales, auditoriaAcotada,
  recordIndicator, trainingCoverage,
  crearCapacitacion, registrarAsistencia, capacitaciones, asistentesDe,
  NIVELES_SUGERIDOS, registrarRiesgo, riesgos,
  programaDeAuditoria, aprobarPrograma, programas,
  registrarRevision, revisiones,
  evaluarItem, itemsPendientes,
};
