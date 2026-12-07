"use strict";
// GOS-41 · PLUTO — Caja y egresos.
//
//   «Crear módulos completos contables con todo por área, así quedará todo en el
//    sistema desde el inicio. Que las áreas puedan cargar información es bueno:
//    evita que envíen documentos por mail todo el tiempo.»
//
// Recibos de caja, comprobantes de egreso, caja menor por área y legalización de
// viáticos. Los cuatro por la misma puerta, porque son el mismo objeto con
// dirección distinta.
//
// DOS PERMISOS DISTINTOS, Y ESA ES LA FORMA DEL MÓDULO
//
// Cargar un gasto pide CREAR; autorizarlo pide APROBAR. Son funciones separadas
// —`CARGA_DE_GASTOS` y `AUTORIZA_GASTOS`— para que quien registra un gasto en
// campo no sea quien lo firma. Y aun teniendo las dos concedidas, el servicio
// impide autorizar lo propio: el permiso dice qué puede hacer una persona, no
// si puede hacerlo consigo misma.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { audit, send, guard, topeLimite } = require("./_helpers");
const cj = require("../services/cashDocuments");
const { montarAdjuntos } = require("./_adjuntos");
const ts = require("../services/tenantScope");

const M = "cash-documents";

router.use(authenticate);

// El alcance se resuelve una vez por petición y se pasa al servicio. No se
// vuelve a derivar dentro de cada función: dos derivaciones del mismo alcance
// pueden diferir, y la que difiera es la que deja pasar algo.
const conAlcance = (req, res) => {
  const a = ts.scope(req.user);
  if (!a.ok) { res.status(403).json({ ok: false, ...a }); return null; }
  return a;
};

// ─── Qué se puede registrar ─────────────────────────────────────────────────
//
// La pantalla necesita los tipos y su dirección para no inventarlos, y sobre
// todo para no PEDIR la dirección: la deriva el servidor del tipo.
router.get("/types", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  res.json({ ok: true,
    tipos: Object.entries(cj.TIPOS).map(([tipo, t]) => ({ tipo, ...t })),
    transiciones: cj.TRANSICIONES });
}));

// ─── Los fondos de caja menor ───────────────────────────────────────────────

router.get("/funds", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  res.json({ ok: true,
    funds: db.prepare(`SELECT f.*, u.name AS holder_name FROM cj_funds f
        LEFT JOIN users u ON u.id = f.holder_id
       WHERE (? = 1 OR f.organization_id IS ?)
       ORDER BY f.active DESC, f.fund_code`)
      .all(a.crossOrg ? 1 : 0, a.organizationId) });
}));

// Abrir un fondo es entregar plata, así que pide APROBAR y no CREAR: no es
// cargar un gasto, es decidir cuánto efectivo queda en manos de un área.
router.post("/funds", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  const r = cj.abrirFondo({ fundCode: b.fund_code, name: b.name, area: b.area,
    holderId: b.holder_id, currency: b.currency, assignedAmount: b.assigned_amount,
    organizationId: a.organizationId, userId: req.user?.id });
  if (r.ok) audit(req, "CJ_FONDO_ABIERTO", "cj_funds", r.id,
                  { codigo: b.fund_code, monto: b.assigned_amount });
  send(res, r);
}));

// ¿El saldo guardado cuadra con la suma de los movimientos?
//
// Se expone como consulta porque es el control que hace útil tener el saldo
// guardado: dos números que deberían coincidir delatan un movimiento perdido o
// aplicado dos veces, y uno solo no delata nada.
router.get("/funds/:id/verify", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.verificarFondo(Number(req.params.id), a);
  if (!r.ok) return res.status(404).json(r);
  if (!r.cuadra) {
    audit(req, "CJ_FONDO_DESCUADRADO", "cj_funds", req.params.id,
          { guardado: r.balance_guardado, calculado: r.balance_calculado });
  }
  res.json(r);
}));

// ─── Los documentos ─────────────────────────────────────────────────────────

router.post("/", requirePermOrLevel(M, "CREAR", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  const r = cj.crear({
    docType: b.doc_type,
    organizationId: a.organizationId,
    // `direction` NO se lee del cuerpo. La deriva el servicio del tipo: si fuera
    // un campo, existiría un «recibo de caja» que saca dinero y nada en el
    // documento diría que está al revés.
    area: b.area, fundId: b.fund_id,
    counterpartyName: b.counterparty_name, counterpartyId: b.counterparty_id,
    concept: b.concept, expenseCategory: b.expense_category,
    docDate: b.doc_date, currency: b.currency, exchangeRate: b.exchange_rate,
    amount: b.amount, paymentMethod: b.payment_method, bankAccount: b.bank_account,
    reference: b.reference, operationId: b.operation_id, advanceId: b.advance_id,
    idempotencyKey: b.idempotency_key, userId: req.user?.id, alcance: a,
  });
  if (r.ok && !r.deduplicado) {
    audit(req, "CJ_DOCUMENTO_CREADO", "cj_documents", r.id,
          { tipo: b.doc_type, numero: r.doc_number, monto: r.amount });
  }
  send(res, r);
}));

router.get("/", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const { doc_type, state, fund_id, area, limit = 50, offset = 0 } = req.query;

  // El filtro de organización va LITERAL en la plantilla y no dentro de una
  // variable interpolada: un filtro que se arma por concatenación es un filtro
  // que alguien puede dejar de concatenar.
  const extra = [];
  const args = [a.crossOrg ? 1 : 0, a.organizationId];
  if (doc_type) { extra.push("doc_type = ?"); args.push(doc_type); }
  if (state)    { extra.push("state = ?");    args.push(state); }
  if (fund_id)  { extra.push("fund_id = ?");  args.push(Number(fund_id)); }
  if (area)     { extra.push("area = ?");     args.push(area); }
  const y = extra.length ? ` AND ${extra.join(" AND ")}` : "";

  res.json({ ok: true,
    documents: db.prepare(`SELECT * FROM cj_documents
        WHERE (? = 1 OR organization_id IS ?)${y}
        ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, topeLimite(limit), Number(offset) || 0),
    total: db.prepare(`SELECT COUNT(*) n FROM cj_documents
        WHERE (? = 1 OR organization_id IS ?)${y}`).get(...args).n });
}));

// LAS RUTAS ESPECÍFICAS VAN ANTES DE LA PARAMÉTRICA, Y NO ES ESTILO
//
// Las escribí al final y el módulo quedó con `/expense-rules` INALCANZABLE:
// Express compara en orden, así que `/:id` la capturaba primero, `Number(
// "expense-rules")` daba NaN y la respuesta era 404. La consulta de topes no
// existía para nadie.
//
// Lo dijo la prueba de la consulta de reglas. En producción habría sido una
// pantalla que no carga sin motivo visible, porque el 404 no distingue «no hay
// esa ruta» de «no existe ese documento».
// ─── Las reglas de gasto ────────────────────────────────────────────────────
//
// Están vacías a propósito: los topes por categoría son decisión del negocio.
// Se exponen para que se fijen sin tocar código, y la respuesta dice cuántas
// hay —cero— para que la pantalla no finja que existen.
router.get("/expense-rules", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const reglas = db.prepare(`SELECT * FROM cj_expense_rules
      WHERE (? = 1 OR organization_id IS ?) AND active = 1
      ORDER BY expense_category`).all(a.crossOrg ? 1 : 0, a.organizationId);
  res.json({ ok: true, reglas,
    ...(reglas.length === 0 ? {
      aviso: "No hay topes de gasto registrados. Los gastos entran sin " +
             "comprobarse contra ninguno: los topes por categoría, desde qué " +
             "monto hace falta autorización y de quién son decisiones de la " +
             "empresa y están pendientes de fijar.",
    } : {}) });
}));

router.post("/expense-rules", requirePermOrLevel(M, "APROBAR", 70), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const b = req.body || {};
  if (!b.expense_category) {
    return res.status(400).json({ ok: false, error: "CATEGORIA_REQUERIDA" });
  }
  try {
    const info = db.prepare(`INSERT INTO cj_expense_rules
      (organization_id, expense_category, currency, max_amount, requires_auth_above,
       requires_attachment, authorizer_role, note, created_by)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(a.organizationId, b.expense_category, b.currency || "COP",
           b.max_amount ?? null, b.requires_auth_above ?? null,
           b.requires_attachment === false ? 0 : 1, b.authorizer_role ?? null,
           b.note ?? null, req.user?.id);
    audit(req, "CJ_REGLA_DE_GASTO", "cj_expense_rules", info.lastInsertRowid, b);
    res.status(201).json({ ok: true, id: info.lastInsertRowid });
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) {
      return res.status(409).json({ ok: false, error: "REGLA_YA_EXISTE",
        detail: `Ya hay una regla activa para ${b.expense_category} en ` +
                `${b.currency || "COP"}. Desactive la anterior antes de crear otra: ` +
                `dos topes para la misma categoría dejarían al azar cuál se aplica.` });
    }
    throw e;
  }
}));

router.get("/:id", requirePermOrLevel(M, "VER", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const d = cj.obtener(Number(req.params.id), a);
  if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });
  res.json({ ok: true, ...d });
}));

// ─── Presentar, autorizar, rechazar, pagar ──────────────────────────────────

router.post("/:id/present", requirePermOrLevel(M, "CREAR", 40), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.transicionar({ documentId: Number(req.params.id), to: "PRESENTADO",
                              alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_PRESENTADO", "cj_documents", req.params.id, {});
  res.json(r);
}));

// Autorizar pide APROBAR, que la función de carga NO concede. Y el servicio
// comprueba además que no sea el propio: el permiso dice qué puede hacer una
// persona, no si puede hacerlo consigo misma.
router.post("/:id/authorize", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.autorizar({ documentId: Number(req.params.id), alcance: a },
                          req.user?.id, req.user?.role);
  if (!r.ok) {
    return res.status(r.error === "NO_ENCONTRADO" ? 404
                    : r.error === "NO_SE_AUTORIZA_A_SI_MISMO" ? 403 : 409).json(r);
  }
  audit(req, "CJ_AUTORIZADO", "cj_documents", req.params.id, {});
  res.json(r);
}));

router.post("/:id/reject", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.rechazar({ documentId: Number(req.params.id), reason: req.body?.reason,
                          alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_RECHAZADO", "cj_documents", req.params.id,
        { motivo: req.body?.reason, devuelto: r.devuelto_al_fondo });
  res.json(r);
}));

router.post("/:id/pay", requirePermOrLevel(M, "APROBAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.transicionar({ documentId: Number(req.params.id), to: "PAGADO",
                              detail: req.body?.reference, alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_PAGADO", "cj_documents", req.params.id, { ref: req.body?.reference });
  res.json(r);
}));

router.post("/:id/annul", requirePermOrLevel(M, "ANULAR", 60), guard((req, res) => {
  const a = conAlcance(req, res); if (!a) return;
  const r = cj.anular({ documentId: Number(req.params.id), reason: req.body?.reason,
                        alcance: a }, req.user?.id);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADO" ? 404 : 409).json(r);
  audit(req, "CJ_ANULADO", "cj_documents", req.params.id,
        { motivo: req.body?.reason, desde: r.from });
  res.json(r);
}));

// ─── Adjuntar un archivo ────────────────────────────────────────────────────
//
// La foto del recibo del almuerzo, la factura del hotel, el recibo de la compra
// en la finca. El endpoint es el MISMO que usa el documento soporte de compra
// —`routes/_adjuntos.js`— y no una copia: los dos módulos adjuntan lo mismo por
// el mismo motivo, y lo único que cambia es a qué tabla apunta.
//
// Se monta con permiso de CREAR y no de APROBAR: subir el recibo del almuerzo es
// parte de cargar el gasto, no de autorizarlo.
montarAdjuntos(router, {
  tabla: "cj_attachments", tablaPadre: "cj_documents",
  kinds: ["RECIBO", "FACTURA_TERCERO", "TIQUETE", "FOTO", "OTRO"],
  buscar: (id, alcance) => cj.documentoEnAlcance(id, alcance),
  prefijo: "cash-documents",
  alcanceDe: conAlcance,
  guard, audit, permiso: requirePermOrLevel(M, "CREAR", 40),
});

module.exports = router;
