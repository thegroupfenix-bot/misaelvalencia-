"use strict";
// DEMÉTER — Agronegocios: fertilizantes, costeo CIF/FOB, ensacado y granel.

const express = require("express");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const ag = require("../services/agribusiness");
const ec = require("../services/entityCreate");
const mag = require("../services/magnitud");
const tenant = require("../services/tenantScope");

const M = "agro";

router.use(authenticate);

// ─── Productos ───────────────────────────────────────────────────────────────
router.get("/products", requirePerm(M, "VER"), guard((req, res) => {
  const { type } = req.query;
  const w = type ? " AND product_type = ?" : "";
  res.json({ ok: true, products: db.prepare(
    `SELECT * FROM agro_products WHERE active = 1${w} ORDER BY commercial_name`)
    .all(...(type ? [type] : [])) });
}));

router.get("/presentations", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, presentations: db.prepare(
    "SELECT * FROM agro_presentations ORDER BY id").all() });
}));

// ─── Valor en aduana ─────────────────────────────────────────────────────────
// El incoterm dice qué trae ya incluido el precio del proveedor, y por eso
// determina qué falta sumar. Sumar el seguro a un precio CIF lo cuenta dos
// veces: el servicio lo deriva del incoterm en lugar de confiar en la
// bandera que llegue.
router.post("/cif", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ag.toCif(req.body || {}));
}));

// ─── Costeo completo ─────────────────────────────────────────────────────────
// Del precio cotizado al precio de venta por tonelada, con tributos, puerto,
// almacenaje, empaque, merma, transporte interno y financiero.
router.post("/costing", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ag.computeCosting(req.body || {}));
}));

// Guardar un costeo. Faltaba: se podía calcular y el resultado se perdía, así
// que la etapa COSTOS de la cadena no tenía de dónde sacar el dato.
router.post("/costings", requirePerm(M, "CREAR"), guard((req, res) => {
  // Se recalcula aquí en lugar de confiar en lo que mande el cliente: un
  // costeo guardado con cifras que no salen del motor no se puede auditar.
  const calculo = ag.computeCosting(req.body || {});
  if (calculo.ok === false) return send(res, calculo);

  // ─── GOS-37 · El aviso de magnitud, defecto 37 ───────────────────────────
  //
  // Se calcula ANTES de guardar, porque después el propio registro entraría en
  // la historia y se compararía consigo mismo: un error de 15.000 toneladas
  // subiría la referencia y se avisaría menos de lo que debe.
  //
  // Avisa, NO bloquea. El dueño pidió avisar, y 15.000 toneladas es un
  // granelero completo: bloquearlo detendría la operación por un dato
  // correcto.
  const magnitud = mag.magnitudDeCosteo({
    productId: req.body?.product_id ?? null,
    quantityT: req.body?.quantity_t,
    // GOS-220 · La referencia del aviso sale de la historia de ESTA empresa.
    organizationId: tenant.scope(req.user)?.organizationId ?? null,
  });

  const r = ec.saveCosting(req.body, req.user?.id, calculo);
  if (r.ok) {
    audit(req, "AGRO_COSTEO_GUARDADO", "agro_costings", r.id,
          { code: r.costing_code,
            // El aviso queda en auditoría cuando salta: si alguien guardó un
            // costeo con una cantidad rara y la aprobó de todos modos, eso
            // tiene que poder verse después.
            aviso_magnitud: magnitud.aviso?.tipo || null });
  }
  send(res, r.ok
    ? { ...r, costing: calculo, warnings: magnitud.aviso ? [magnitud.aviso] : [],
        magnitud }
    : r);
}));

// ─── GOS-220 · El costeo no cruza de empresa ─────────────────────────────────
//
// La escritura estampaba la empresa desde GOS-130 y NINGUNA de las dos lecturas
// la filtraba: la columna estaba llena y no decidía nada, que es la peor de las
// dos formas de este defecto porque parece resuelto.
//
// Lo que se leía no es un dato operativo: FOB, flete, seguro, tributos, puerto,
// merma, margen y precio de venta por tonelada son la estructura de costo con
// la que se compite. Otra empresa del grupo conocía el margen de la vecina con
// solo pedirle el número a la ruta.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  // Falla cerrado, igual que en `routes/procurement.js`: en una ruta no hay
  // llamada interna, hay una petición con su usuario, y un usuario cuya empresa
  // no se resuelve está mal configurado —no es administrador del grupo—.
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  return { ok: true, sql: f.sql || "1=1", params: f.args || [] };
}

router.get("/costings", requirePerm(M, "VER"), guard((req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ ok: false, error: f.error, detail: f.detail });
  res.json({ ok: true, costings: db.prepare(
    `SELECT * FROM agro_costings WHERE ${f.sql} ORDER BY id DESC LIMIT 100`)
    .all(...f.params) });
}));

router.get("/costings/:id", requirePerm(M, "VER"), guard((req, res) => {
  const f = filtro(req);
  if (!f.ok) return res.status(403).json({ ok: false, error: f.error, detail: f.detail });
  const c = db.prepare(`SELECT * FROM agro_costings WHERE id = ? AND ${f.sql}`)
    .get(Number(req.params.id), ...f.params);
  // 404 y no 403: un número que no es de esta empresa no debe distinguirse de
  // uno que no existe, porque la diferencia ya dice que existe y de quién.
  if (!c) return res.status(404).json({ ok: false, error: "NOT_FOUND" });
  // El desglose se acota por el costeo YA acotado arriba; aun así el filtro va
  // acá dentro, por el padre, porque la guarda vecina se borra en un refactor y
  // la consulta queda abierta sin que nada avise. Negar la cabecera y entregar
  // el desglose sería negar el nombre del secreto y dar el secreto.
  const fc = filtro(req, "c");
  res.json({ ok: true, costing: c, lines: db.prepare(
    `SELECT l.* FROM agro_costing_lines l
     JOIN agro_costings c ON c.id = l.costing_id
     WHERE l.costing_id = ? AND ${fc.sql} ORDER BY l.id`)
    .all(c.id, ...fc.params) });
}));

// ─── Ensacado y granel ───────────────────────────────────────────────────────
// Ensacar cuesta y el costo va sobre la tonelada, no sobre el bulto.
router.post("/price-by-presentation", requirePerm(M, "VER"), guard((req, res) => {
  // GOS-289 · El id viaja explícito: con él, el servicio lee los kilos del
  // catálogo en vez de creerle al cuerpo de la petición.
  const b = req.body || {};
  send(res, ag.priceByPresentation({
    pricePerTonne: b.pricePerTonne,
    presentation: b.presentation,
    presentationId: b.presentation_id ?? b.presentationId ?? b.presentation?.id ?? null,
  }));
}));

// ─── Especificaciones ────────────────────────────────────────────────────────
// Un análisis fuera de especificación es un rechazo en puerto, no una
// observación.
router.post("/check-specs", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ag.checkSpecs(req.body || {}));
}));

// ─── GOS-196 · El índice de precios: se leía y nadie lo escribía ────────────
//
// Esta consulta devolvía una lista vacía para siempre. Registrar pide CREAR y
// consultar pide VER, igual que en el resto del módulo.
router.get("/price-index", requirePerm(M, "VER"), guard((req, res) => {
  res.json({ ok: true, index: db.prepare(
    `SELECT p.*, pr.commercial_name AS product_name, pr.code AS product_code
       FROM agro_price_index p
       LEFT JOIN agro_products pr ON pr.id = p.product_id
      ORDER BY p.quoted_at DESC, p.id DESC LIMIT 200`).all() });
}));

router.post("/price-index", requirePerm(M, "CREAR"), guard((req, res) => {
  const b = req.body || {};
  const r = ag.registrarCotizacion({
    indexName: b.index_name, productId: b.product_id, incoterm: b.incoterm,
    port: b.port, value: b.value, currency: b.currency, unit: b.unit,
    quotedAt: b.quoted_at, source: b.source });
  if (r.ok) audit(req, "AGRO_COTIZACION_REGISTRADA", "agro_price_index", r.id,
                  { indice: r.index_name, fecha: r.quoted_at, valor: r.value });
  send(res, r);
}));

module.exports = router;
