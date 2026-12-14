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
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { audit, send, guard, ipDeLaPeticion, topeLimite } = require("./_helpers");
const ps = require("../services/purchaseSupport");
const { montarAdjuntos } = require("./_adjuntos");
const ts = require("../services/tenantScope");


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

// GOS-180 · Las clases de adjunto, UNA vez: `montarAdjuntos` las valida y el
// detalle las devuelve para que la pantalla las ofrezca. Escritas dos veces, el
// desplegable ofrecería una clase que el servidor rechaza.
//
// La GTA entra porque es un documento real que acompaña el ganado en Brasil y
// hay que poder guardarla, pero como ADJUNTO y no como soporte fiscal: es
// sanitaria.
const CLASES_DE_ADJUNTO = ["RECIBO_CAMPO", "FACTURA_TERCERO", "GTA", "OTRO"];

router.get("/:id", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const alcance = ts.scope(req.user);
  if (!alcance.ok) return res.status(403).json({ ok: false, ...alcance });

  // El alcance va DENTRO de la consulta y no como comprobación posterior: un
  // documento fuera del alcance no se lee y después se descarta, no se lee.
  // Y la respuesta es 404 y no 403, porque distinguirlas ya revelaría que
  // existe.
  const d = ps.obtener(Number(req.params.id), alcance);
  if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  res.json({ ok: true, ...d, attachment_kinds: CLASES_DE_ADJUNTO });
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
  // `previsualizar` y no `calcularTotales`: el segundo devuelve el total ANTES
  // de retención, que es el que `emitir` todavía tiene que reducir. Devolver
  // ese número como «total» mostraba, con retención, más de lo que se iba a
  // emitir.
  send(res, ps.previsualizar({
    lines: req.body?.lines || [],
    currency: req.body?.currency || "COP",
    withholdings: req.body?.withholdings ?? 0,
  }));
}));

// ─── Adjuntar un archivo ────────────────────────────────────────────────────
//
// El endpoint lo monta `routes/_adjuntos.js`, compartido con el módulo de caja.
// Escribí la primera versión acá dentro; cuando caja necesitó lo mismo, copiarla
// habría sido la octava regla duplicada de este sistema, y en las siete
// anteriores siempre se quedó una copia sin el arreglo.
//
// La GTA entra en la lista de tipos porque es un documento real que acompaña el
// ganado en Brasil y hay que poder guardarla — pero como ADJUNTO, no como
// soporte fiscal: es sanitaria.
montarAdjuntos(router, {
  tabla: "dsc_attachments", tablaPadre: "dsc_documents",
  kinds: CLASES_DE_ADJUNTO,
  buscar: (id, alcance) => ps.documentoEnAlcance(id, alcance),
  prefijo: "purchase-support",
  alcanceDe: (req, res) => {
    const a = ts.scope(req.user);
    if (!a.ok) { res.status(403).json({ ok: false, ...a }); return null; }
    return a;
  },
  guard, audit, permiso: requirePermOrLevel(M, "CREAR", 50),
});

module.exports = router;
