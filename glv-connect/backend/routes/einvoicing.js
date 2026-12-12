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
const tenant = require("../services/tenantScope");
const cont = require("../services/feContingencia");

// GOS-85 · El alcance por empresa. Misma forma `{ sql, params }` que el resto
// de las rutas.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

const M = "einvoicing";

router.use(authenticate);

// ─── Resoluciones ────────────────────────────────────────────────────────────
// Alerta al 80 % del rango o a 30 días del vencimiento: quedarse sin
// numeración detiene la facturación de toda la empresa.
router.get("/resolutions", requirePerm(M, "VER"), guard((req, res) => {
  // GOS-133 · Acotado por empresa. La resolución es de un NIT, y verla desde
  // otra empresa del grupo era el paso previo a numerar con ella: la pantalla
  // ofrecía las tres y el motor las aceptaba todas.
  //
  // `filterFor` sabe de `fe_resolutions` porque está en `ORG_SCOPED`, y un
  // operador de plataforma sigue viendo las tres, que es lo que su marca
  // significa.
  const fRes = filtro(req);
  const rows = db.prepare(
    `SELECT * FROM fe_resolutions WHERE ${fRes.sql} ORDER BY id DESC`).all(...fRes.params);
  res.json({ ok: true, resolutions: rows.map(r => {
    const h = fe.resolutionHealth(r.id, { organizationId: r.organization_id });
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
  // GOS-133 · Acotado: esta ruta recibe CUALQUIER id, y sin acotar devolvía el
  // estado de la resolución de otra empresa del grupo —su rango, lo consumido y
  // su vencimiento—. La empresa sale del alcance de quien pregunta, no del
  // cuerpo de la petición.
  const alc = tenant.scope(req.user);
  if (!alc.ok) return res.status(403).json({ ok: false, ...alc });
  const salud = fe.resolutionHealth(Number(req.params.id),
    { organizationId: alc.crossOrg ? null : alc.organizationId });
  if (!salud) return res.status(404).json({ ok: false, error: "RESOLUTION_NOT_FOUND" });
  send(res, salud);
}));

// ─── Documentos ──────────────────────────────────────────────────────────────
router.get("/", requirePerm(M, "VER"), guard((req, res) => {
  const { status, doc_type, client, limit = 50, offset = 0 } = req.query;
  // GOS-85 · El listado va acotado por empresa. Antes devolvía las facturas de
  // todas: cliente, NIT, importe y estado de cada una.
  const f = filtro(req);
  const where = [f.sql];
  const args  = [...f.params];
  if (status)   { where.push("status = ?");    args.push(status); }
  if (doc_type) { where.push("doc_type = ?");  args.push(doc_type); }
  if (client)   { where.push("client_name LIKE ?"); args.push(`%${client}%`); }

  // Se llama `whereSql` y no `w`: la detectora estricta exige que el SQL
  // interpole un fragmento cuyo NOMBRE diga que es el filtro.
  const whereSql = ` WHERE ${where.join(" AND ")}`;
  res.json({ ok: true,
    documents: db.prepare(`SELECT * FROM fe_documents${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`)
                 .all(...args, Math.min(Number(limit) || 50, 200), Number(offset) || 0),
    total: db.prepare(`SELECT COUNT(*) n FROM fe_documents${whereSql}`).get(...args).n });
}));

// ─── La máquina de estados, para que la pantalla no la adivine ──────────────
//
// Sin esto el panel tendría que llevar su propia copia de las transiciones
// válidas, y el día que cambie una en el servidor la pantalla ofrecería un botón
// que el servidor rechaza. Un botón que falla enseña que el sistema falla.
//
// Se devuelve también el modo de numeración, porque decide qué botón tiene
// sentido: en modo PROVEEDOR no se ofrece «numerar», se ofrece «registrar el
// número que dio el proveedor».
router.get("/transitions", requirePerm(M, "VER"), guard((_req, res) => {
  res.json({ ok: true, transiciones: fe.STATUS, finales: [...fe.FINAL_STATUSES],
    doc_types: fe.DOC_TYPES, modo_numeracion: fe.MODO_NUMERACION });
}));

// ─── GOS-94 · Contingencia por falla tecnológica (respuesta 17) ──────────────
//
// VAN ANTES DE `GET /:id`, Y NO ES ESTÉTICA.
//
// Las escribí al final del archivo, después de `/monitor/stuck`, y `GET
// /contingencies` devolvía 404: Express prueba las rutas en orden y
// `GET /:id` —declarado arriba— casa con UN segmento cualquiera, así que
// atrapaba «contingencies» como si fuera el número de un documento y
// respondía que no existe tal documento.
//
// `/monitor/stuck` no lo sufre porque tiene dos segmentos, y por eso el error
// no era evidente leyendo el archivo: la ruta vecina funcionaba. Lo encontró
// la prueba de la API al primer intento.
//
// Declarar exige APROBAR y no CREAR a propósito. Una contingencia es la única
// excusa válida para no haber transmitido el mismo día: quien captura facturas
// no debería poder extender su propio plazo. Es la misma lógica con la que la
// autorización de un gasto no la firma quien lo gastó.
router.get("/contingencies", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true,
    contingencies: cont.listar(req.user?.id,
      { soloAbiertas: String(req.query.open || "") === "1" }),
    clases: cont.CLASES, horas_de_plazo: cont.HORAS_DE_PLAZO });
}));

// Lo pendiente con el plazo corriendo. Es la razón de que la contingencia no
// sea un registro que nadie lee: hay que verlo ANTES de que las 48 horas se
// acaben, porque después ya no hay nada que hacer salvo responder por ello.
router.get("/contingencies/pending", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, pendientes: cont.pendientesDelPlazo(req.user?.id) });
}));

router.post("/contingencies", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = cont.declarar({ ...req.body, userId: req.user?.id });
  if (r.ok) audit(req, "FE_CONTINGENCIA_DECLARADA", "fe_contingencies", r.id,
                  { kind: r.kind, started_at: r.started_at });
  send(res, r);
}));

router.post("/contingencies/:id/restore", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = cont.restablecer(Number(req.params.id),
    { ...req.body, userId: req.user?.id });
  if (r.ok) audit(req, "FE_CONTINGENCIA_RESTABLECIDA", "fe_contingencies",
                  req.params.id, { restored_at: r.restored_at, vence: r.vence });
  send(res, r);
}));


router.get("/:id", requirePerm(M, "VER"), guard((req, res) => {
  // GOS-85 · Una factura de otra empresa responde «no existe»: distinguirlo
  // diría qué factura y por cuánto.
  const f = filtro(req);
  const doc = db.prepare(`SELECT * FROM fe_documents WHERE id = ? AND ${f.sql}`)
                .get(Number(req.params.id), ...f.params);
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

  // GOS-134 · El aviso de régimen viaja también al CONSULTAR, y no solo al
  // crear. Un aviso que se muestra una vez, en la respuesta del alta, es un
  // aviso que nadie vuelve a leer: quien abre la factura de Miami tres días
  // después tiene que ver que ese documento no se transmite a la DIAN.
  const avisoRegimen = fe.avisoDeRegimen(doc.organization_id);

  // ─── GOS-207 · SI LA FACTURA TIENE SU XML FIRMADO GUARDADO ───────────────
  //
  // `POST /:id/files` existía sin pantalla, así que el XML firmado —que ES la
  // factura ante la DIAN; el PDF es solo la copia legible— no se podía guardar
  // desde el sistema. Y el detalle no decía si estaba guardado, así que tampoco
  // había forma de saber a qué documentos les falta.
  //
  // NO se devuelve el XML: son cientos de kilobytes por documento y la pantalla
  // no lo muestra. Se devuelve si está, su huella y cuándo, que es lo que se
  // puede mirar y lo que se le responde a quien pregunte si la factura está
  // respaldada.
  const archivos = db.prepare(`SELECT xml_sha256, pdf_ref,
      app_response IS NOT NULL AS tiene_respuesta, stored_at,
      LENGTH(xml_signed) AS xml_bytes
    FROM fe_document_files WHERE document_id = ?`).get(doc.id) || null;

  res.json({ ok: true, document: doc, lines, integridad,
    archivos,
    // Un documento emitido SIN su XML guardado es el caso que hay que ver: la
    // factura existe ante la DIAN y el respaldo no está de este lado.
    sin_xml: !archivos,
    ...(avisoRegimen ? { aviso_regimen: avisoRegimen } : {}),
    events: db.prepare("SELECT * FROM fe_events WHERE document_id = ? ORDER BY id DESC")
              .all(doc.id) });
}));

// Calcular totales sin crear nada: la cotización necesita ver el IVA antes
// de comprometer un número de resolución.
router.post("/preview", requirePerm(M, "VER"), guard((req, res) => {
  // `previsualizar` y no `computeTotals`: el segundo devuelve el total ANTES de
  // retención —el que `createDocument` todavía tiene que reducir— y, llamado sin
  // moneda, redondea con la convención del peso. Para una factura en una moneda
  // de tres decimales eso le quita un dígito al total que se está revisando.
  send(res, fe.previsualizar({
    lines: req.body?.lines || [],
    currency: req.body?.currency || "COP",
    withholdings: req.body?.withholdings ?? 0,
  }));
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

// ─── El número que asignó el PROVEEDOR ──────────────────────────────────────
//
// GOS-43 · Esta ruta NO EXISTÍA, y es el modo que el dueño eligió.
//
//   «No vamos a registrar un programa de facturación, debemos contratar uno que
//    ya esté licenciado ante la DIAN; por eso la API, así nuestros datos migran
//    a su formato para emitir facturas.»
//
// `FE_NUMERACION` viene en PROVEEDOR por omisión justamente por eso, y en ese
// modo `numberDocument` se NIEGA a numerar. O sea que la ruta de numeración
// propia respondía «no, acá no se numera» y la ruta para registrar el número que
// sí se usa no estaba escrita: en el modo de producción no había forma de
// numerar un documento.
//
// Es la misma clase de hueco que las catorce plantillas que exigían firma sin
// tipo firmable: cada pieza bien escrita por separado, y nada las conectaba.
router.post("/:id/provider-number", requirePerm(M, "APROBAR"), guard((req, res) => {
  const b = req.body || {};
  if (!b.full_number) {
    return res.status(400).json({ ok: false, error: "NUMERO_DEL_PROVEEDOR_REQUERIDO",
      detail: "Es el número que devolvió la API del proveedor tecnológico. GOS no " +
              "lo genera: lo registra. Sin él no hay nada que anotar." });
  }
  const r = fe.recordProviderNumber(Number(req.params.id), {
    fullNumber: b.full_number, prefix: b.prefix, consecutive: b.consecutive,
    cufe: b.cufe, user: req.user,
  });
  if (r.ok) {
    audit(req, "FE_NUMERO_DEL_PROVEEDOR", "fe_documents", req.params.id,
          { numero: b.full_number, cufe: b.cufe ? "(registrado)" : null });
  }
  send(res, r);
}));

router.post("/:id/transition", requirePerm(M, "EDITAR"), guard((req, res) => {
  const { toStatus, ...rest } = req.body || {};
  // GOS-85 · El usuario va al final, para que no lo pueda sobrescribir el
  // cuerpo: `rest` sale de `req.body`.
  const r = fe.transition(Number(req.params.id), toStatus,
                          { ...rest, userId: req.user?.id });
  if (r.ok) audit(req, "FE_TRANSICION", "fe_documents", req.params.id, { to: toStatus });
  send(res, r);
}));

router.post("/:id/files", requirePerm(M, "EDITAR"), guard((req, res) => {
  // GOS-85 · Los campos se nombran y la identidad sale de la sesión. Esparcir
  // `req.body` en un servicio que recibe identidad es cómo el cuerpo elegía la
  // empresa con la que se acota, que es el defecto de GOS-80.
  //
  // Esta llamada la encontró la detectora de «filtro puesto y sin alimentar»
  // que GOS-80 dejó: el servicio acotaba y la ruta no le pasaba el usuario.
  const b = req.body || {};
  send(res, fe.storeFiles({
    documentId: Number(req.params.id),
    xmlSigned: b.xmlSigned, pdfRef: b.pdfRef, appResponse: b.appResponse,
    userId: req.user?.id }));
}));

// ─── Vigilancia ──────────────────────────────────────────────────────────────
// Documentos atascados esperando respuesta del proveedor.
router.get("/monitor/stuck", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, stuck: fe.stuckDocuments(Number(req.query.minutes) || 15) });
}));

module.exports = router;
