"use strict";
// GOS-39 · DEMÉTER — Soportes de compra a quien no está obligado a facturar.
//
// La diosa de la agricultura y la cosecha, que cuenta lo que da la tierra. Es
// el documento sin el cual la compra de ganado a un productor que no factura
// no es deducible en renta: el costo más grande del negocio, y el que se puede
// perder entero por no tener un papel.
//
// Colombia y Brasil por la misma puerta, porque son el mismo mecanismo: el
// vendedor no puede emitir el documento, así que lo emite el comprador.

const express = require("express");
const multer  = require("multer");
const crypto  = require("node:crypto");
const path    = require("node:path");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { audit, send, guard, ipDeLaPeticion, topeLimite } = require("./_helpers");
const ps = require("../services/purchaseSupport");
const ts = require("../services/tenantScope");
const r2 = require("../storage/r2");

// ─── Los adjuntos: recibos de campo y facturas de terceros ──────────────────
//
// Lo pidió el dueño: «poder tener la opción de cargar archivos en PDF o JPG de
// recibos de campo o facturas de terceros».
//
// EL ARCHIVO NO SE MODIFICA, Y ESA ES LA DECISIÓN QUE IMPORTA
//
// Dejé abierta la pregunta de si se quitan los datos de GPS y fecha de las
// fotos JPG. Al escribir esto se resolvió sola, y en el sentido contrario al
// que esperaba: un recibo de campo es una PRUEBA. Quitarle metadatos cambia el
// archivo, y un archivo alterado —aunque sea para bien— ya no es el que se
// tomó. La huella SHA-256 que se guarda no serviría de nada si lo que se
// guarda no es lo que se recibió.
//
// Así que se conserva tal cual, con su GPS y su fecha. Si alguna vez hay que
// quitarlos, el camino correcto es guardar las dos cosas —el original intacto y
// una copia sin metadatos para compartir— y no mutilar la prueba. Queda dicho
// en la cola de trabajo, pero ya no como pregunta abierta: como decisión con su
// motivo.
const MIMES_ADJUNTO = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic",
]);
const EXT_BLOQUEADAS = new Set([
  ".exe", ".bat", ".cmd", ".sh", ".com", ".scr", ".js", ".vbs", ".ps1",
  ".jar", ".msi", ".dll", ".app",
]);

const subir = multer({
  storage: multer.memoryStorage(),
  // Una foto de recibo desde un celular pesa unos pocos megas. Veinte deja
  // margen de sobra y evita que alguien suba un video por error.
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (EXT_BLOQUEADAS.has(ext)) {
      return cb(new Error(`Extensión no admitida: ${ext}`), false);
    }
    if (!MIMES_ADJUNTO.has(file.mimetype)) {
      return cb(new Error(`Tipo de archivo no admitido: ${file.mimetype}. ` +
                          `Se admiten PDF y fotos.`), false);
    }
    cb(null, true);
  },
});

const KINDS_ADJUNTO = new Set(["RECIBO_CAMPO", "FACTURA_TERCERO", "GTA", "OTRO"]);

const M = "purchase-support";

router.use(authenticate);

// ─── Las reglas de cada jurisdicción ────────────────────────────────────────
//
// La pantalla las necesita para saber qué campos pedir: en Colombia la razón
// de la exención, en Brasil el UF y el CFOP. Pedir los campos de la
// jurisdicción equivocada es la forma más rápida de que nadie llene el
// formulario.
//
// Y devuelve `confirmed`, que es lo que importa de Brasil: las reglas están
// registradas pero PENDIENTES de revisión por un contador local, porque el
// CFOP varía por estado. La pantalla tiene que poder decirlo.
router.get("/rules", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const j = req.query.jurisdiction;
  res.json({ ok: true, jurisdicciones: ps.JURISDICCIONES,
    reglas: j ? ps.reglasDe(j)
              : ps.JURISDICCIONES.flatMap(x => ps.reglasDe(x)) });
}));

// ─── Emitir ─────────────────────────────────────────────────────────────────
//
// Pide CREAR y no solo nivel: emitir un documento soporte es afirmar ante la
// autoridad tributaria que una compra ocurrió y con qué cifras. La función
// `SOPORTE_DE_COMPRA` lo concede sin tener que ascender a nadie a dirección,
// que es justo para lo que se construyó el eje aditivo.
router.post("/", requirePermOrLevel(M, "CREAR", 50), guard((req, res) => {
  const b = req.body || {};
  const alcance = ts.scope(req.user);
  if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });
  const r = ps.emitir({
    jurisdiction: b.jurisdiction,
    // La organización sale de `tenantScope` y NO del cuerpo de la petición.
    //
    // Del cuerpo, cualquiera emitiría un soporte a nombre de otra empresa del
    // grupo, y el consecutivo es por organización.
    //
    // Y sale de `tenantScope.scope()` y no de `req.user.organization_id`, que
    // fue lo primero que escribí: ese campo NO EXISTE en `req.user` —el
    // middleware de autenticación no lo carga— así que el documento quedaba con
    // organización nula y el consecutivo caía en una serie sin dueño. Lo dijo
    // la prueba que escribí para comprobarlo. `scope()` además valida que la
    // organización exista y esté activa, que un campo pelado no haría.
    organizationId: alcance.organizationId,
    supplierName: b.supplier_name, supplierIdType: b.supplier_id_type,
    supplierId: b.supplier_id, supplierCountry: b.supplier_country,
    supplierAddress: b.supplier_address, supplierCity: b.supplier_city,
    exemptionReason: b.exemption_reason, supplierStateReg: b.supplier_state_reg,
    brUf: b.br_uf, brCfop: b.br_cfop,
    issueDate: b.issue_date, currency: b.currency, exchangeRate: b.exchange_rate,
    withholdings: b.withholdings, lines: b.lines,
    operationId: b.operation_id, animalLotId: b.animal_lot_id,
    purchaseOrderRef: b.purchase_order_ref,
    idempotencyKey: b.idempotency_key, userId: req.user?.id,
  });

  if (r.ok && !r.deduplicada) {
    audit(req, "DSC_SOPORTE_EMITIDO", "dsc_documents", r.id,
          { numero: r.doc_number, jurisdiccion: r.jurisdiction, total: r.total });
  }
  send(res, r);
}));

// ─── Consultar ──────────────────────────────────────────────────────────────

router.get("/", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const { state, jurisdiction, operation_id, animal_lot_id,
          limit = 50, offset = 0 } = req.query;
  const alcance = ts.scope(req.user);
  if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });

  // `crossOrg` es una marca explícita del usuario, no algo que se herede de un
  // rol. Quien la tiene puede cruzar la frontera y queda dicho en el alcance.
  // El filtro de organización va LITERAL en el SQL y no dentro de una variable
  // interpolada. Dos razones, y la segunda es la que importa:
  //
  //   1. El detector de fugas lee el texto de la consulta. Con el alcance
  //      escondido en `${w}` no puede verlo, así que no puede protegerlo.
  //   2. Un filtro que se arma por concatenación es un filtro que alguien puede
  //      dejar de concatenar. Escrito en la plantilla, está siempre.
  const extra = [];
  const args  = [alcance.crossOrg ? 1 : 0, alcance.organizationId];
  if (state)         { extra.push("state = ?");          args.push(state); }
  if (jurisdiction)  { extra.push("jurisdiction = ?");   args.push(jurisdiction); }
  if (operation_id)  { extra.push("operation_id = ?");   args.push(Number(operation_id)); }
  if (animal_lot_id) { extra.push("animal_lot_id = ?");  args.push(Number(animal_lot_id)); }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";

  res.json({ ok: true,
    documents: db.prepare(`SELECT * FROM dsc_documents
        WHERE (? = 1 OR organization_id IS ?)${y}
        ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, topeLimite(limit), Number(offset) || 0),
    total: db.prepare(`SELECT COUNT(*) n FROM dsc_documents
        WHERE (? = 1 OR organization_id IS ?)${y}`).get(...args).n });
}));

router.get("/:id", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const alcance = ts.scope(req.user);
  if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });

  // El alcance va DENTRO de la consulta y no como comprobación posterior: un
  // documento fuera del alcance no se lee y después se descarta, no se lee.
  // Y la respuesta es 404 y no 403, porque distinguirlas ya revelaría que
  // existe.
  const d = ps.obtener(Number(req.params.id), alcance);
  if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  res.json({ ok: true, ...d });
}));

// ─── Enviar al proveedor ────────────────────────────────────────────────────
//
// Marca que el documento salió. La transmisión en sí es del proveedor
// tecnológico y todavía no está conectada: cuando lo esté, este endpoint es
// donde se llama a su API.
router.post("/:id/send", requirePermOrLevel(M, "CREAR", 50), guard((req, res) => {
  const alcance = ts.scope(req.user);
  if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });
  const r = ps.transicionar({ documentId: Number(req.params.id), to: "ENVIADO",
                              detail: req.body?.detail, alcance }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "DSC_SOPORTE_ENVIADO", "dsc_documents", req.params.id, {});
  res.json(r);
}));

// La respuesta del proveedor: el CUDS en Colombia, la chave de acesso en
// Brasil. GOS no los genera, los recibe y los guarda.
router.post("/:id/provider-response", requirePermOrLevel(M, "CREAR", 50),
  guard((req, res) => {
    const b = req.body || {};
    const alcance = ts.scope(req.user);
    if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });
    const r = ps.registrarRespuestaDelProveedor({
      documentId: Number(req.params.id), alcance,
      providerCode: b.provider_code, providerDocId: b.provider_doc_id,
      cuds: b.cuds, brAccessKey: b.br_access_key, brNfeNumber: b.br_nfe_number,
      xmlRef: b.xml_ref, accepted: b.accepted === true,
      rejectionReason: b.rejection_reason,
    }, req.user?.id);
    if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
    audit(req, b.accepted ? "DSC_SOPORTE_ACEPTADO" : "DSC_SOPORTE_RECHAZADO",
          "dsc_documents", req.params.id,
          { proveedor: b.provider_code, motivo: b.rejection_reason });
    res.json(r);
  }));

// ─── Anular ─────────────────────────────────────────────────────────────────
//
// Pide ANULAR, que la función `SOPORTE_DE_COMPRA` NO concede. Quien captura
// compras en campo debe poder emitir, y no necesariamente deshacer algo que la
// autoridad ya recibió. Si hace falta concederlo, se concede aparte: es una
// decisión y no un olvido.
router.post("/:id/annul", requirePermOrLevel(M, "ANULAR", 60), guard((req, res) => {
  const alcance = ts.scope(req.user);
  if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });
  const r = ps.anular({ documentId: Number(req.params.id), reason: req.body?.reason,
                        alcance }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "DSC_SOPORTE_ANULADO", "dsc_documents", req.params.id,
        { motivo: req.body?.reason, desde: r.from });
  res.json(r);
}));

// ─── Vista previa de totales ────────────────────────────────────────────────
//
// Calcular sin emitir. Hace falta porque el consecutivo se gasta al emitir, y
// quien está armando la compra necesita ver el total antes de comprometerlo.
router.post("/preview", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  send(res, ps.calcularTotales(req.body?.lines || [], req.body?.currency || "COP"));
}));

// ─── Adjuntar un archivo al documento ───────────────────────────────────────

router.post("/:id/attachments", requirePermOrLevel(M, "CREAR", 50),
  subir.single("file"), guard(async (req, res) => {
    const alcance = ts.scope(req.user);
    if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });

    // El documento tiene que existir y estar en el alcance ANTES de guardar el
    // archivo. Al revés quedaría un archivo huérfano en el almacenamiento por
    // cada intento contra un documento ajeno.
    const d = ps.documentoEnAlcance(Number(req.params.id), alcance);
    if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });

    if (!req.file) {
      return res.status(400).json({ ok: false, error: "ARCHIVO_REQUERIDO",
        detail: "Envíe el archivo en el campo `file`. Se admiten PDF y fotos." });
    }

    const kind = String(req.body?.kind || "OTRO").toUpperCase();
    if (!KINDS_ADJUNTO.has(kind)) {
      return res.status(400).json({ ok: false, error: "TIPO_DE_ADJUNTO_INVALIDO",
        valid: [...KINDS_ADJUNTO] });
    }

    // La huella del ARCHIVO, no del documento. Sirve para demostrar que el
    // adjunto que está hoy es el que se cargó entonces: un adjunto que se puede
    // reemplazar sin que se note no sirve como soporte.
    const sha = crypto.createHash("sha256").update(req.file.buffer).digest("hex");

    // El mismo archivo dos veces en el mismo documento es el doble clic, no dos
    // pruebas. Se devuelve el que ya estaba.
    //
    // LA CONSULTA LLEVA EL ALCANCE, aunque el documento padre ya se comprobó
    // arriba. El detector de fugas marcó estas dos consultas porque la guarda
    // quedaba a más de veinticinco líneas, y la salida fácil era acercarlas.
    //
    // Esto es mejor: una consulta que se acota sola no depende de que la guarda
    // siga estando cerca. El día que alguien agregue una validación en medio y
    // separe las dos cosas, esta consulta sigue acotada.
    const yaEsta = db.prepare(`SELECT a.id, a.file_name FROM dsc_attachments a
      JOIN dsc_documents doc ON doc.id = a.document_id
      WHERE a.document_id = ? AND a.sha256 = ?
        AND (? = 1 OR doc.organization_id IS ?)`)
      .get(d.id, sha, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
    if (yaEsta) {
      return res.json({ ok: true, id: yaEsta.id, sha256: sha, duplicado: true,
        detail: `Este archivo ya estaba adjunto como "${yaEsta.file_name}". ` +
                `El mismo archivo dos veces no son dos pruebas.` });
    }

    const nombre = String(req.file.originalname || "adjunto").slice(0, 200);
    const clave = `purchase-support/${d.jurisdiction}/${d.id}/${sha.slice(0, 16)}` +
                  `${path.extname(nombre).toLowerCase()}`;

    let ref = clave;
    if (r2.isConfigured()) {
      try {
        const subida = await r2.uploadObject(clave, req.file.buffer, req.file.mimetype);
        ref = subida?.key || subida?.url || clave;
      } catch (e) {
        // Si el almacenamiento falla, NO se registra el adjunto. Una fila que
        // apunta a un archivo que no se guardó es peor que no tener la fila:
        // el documento diría tener su respaldo y no lo tendría.
        return res.status(502).json({ ok: false, error: "ALMACENAMIENTO_FALLO",
          detail: `El archivo no se pudo guardar, así que no se registró el ` +
                  `adjunto: ${e.message}` });
      }
    } else {
      // Sin almacenamiento configurado no se inventa una referencia. Se dice.
      return res.status(503).json({ ok: false, error: "ALMACENAMIENTO_NO_CONFIGURADO",
        detail: "No hay almacenamiento de archivos configurado en este entorno, " +
                "así que el adjunto no se puede guardar. Registrar la fila sin el " +
                "archivo haría creer al documento que tiene su respaldo." });
    }

    // El INSERT también se acota: es un `INSERT ... SELECT` que no inserta nada
    // si el documento no está en el alcance. Un `INSERT ... VALUES` confiaría en
    // la comprobación de arriba, y entre esa comprobación y esta línea hay toda
    // la subida del archivo al almacenamiento.
    const info = db.prepare(`INSERT INTO dsc_attachments
        (document_id, kind, file_name, mime_type, size_bytes, storage_ref, sha256, uploaded_by)
      SELECT doc.id, ?, ?, ?, ?, ?, ?, ?
        FROM dsc_documents doc
       WHERE doc.id = ? AND (? = 1 OR doc.organization_id IS ?)`)
      .run(kind, nombre, req.file.mimetype, req.file.size, ref, sha,
           req.user?.id ?? null, d.id,
           alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);

    if (!info.changes) {
      return res.status(404).json({ ok: false, error: "NO_ENCONTRADO",
        detail: "El documento dejó de estar disponible mientras se subía el archivo." });
    }

    audit(req, "DSC_ADJUNTO_CARGADO", "dsc_documents", d.id,
          { tipo: kind, archivo: nombre, sha256: sha });
    res.status(201).json({ ok: true, id: info.lastInsertRowid, sha256: sha, kind });
  }));

module.exports = router;
