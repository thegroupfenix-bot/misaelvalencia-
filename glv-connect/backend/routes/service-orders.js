"use strict";
// GOS-67 · Órdenes de servicio, por HTTP.
//
// QUIÉN PUEDE QUÉ
//
// Crear y editar un borrador: nivel 40 o la función de compras. Quien contrata
// un servicio es quien está en la operación —un coordinador de patio que
// necesita una cuadrilla—, y exigirle un nivel alto haría que el servicio se
// contrate por teléfono y se documente después, que es lo que este módulo viene
// a evitar.
//
// Enviar a aprobación: igual. Pedir la autorización no es autorizarla.
//
// APROBAR no está acá: la autorización la responde el motor de autoridad, en
// su propio módulo y con su propia cadena por monto. Lo único que esta ruta hace
// es LEER el resultado y reflejarlo en la orden. Poner un «aprobar» acá sería
// una segunda puerta a lo mismo, y la escalada que cerró GOS-48.
//
// Aceptar el servicio: nivel 65 o la función. Aceptar es lo que habilita el
// pago, y el servicio ya impide que lo acepte quien creó la orden.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { guard, audit, bad } = require("./_helpers");
const so = require("../services/serviceOrders");

router.use(authenticate);

// LAS PUERTAS SON LAS DE COMPRAS, NO LAS DE INVENTARIO
//
// Mi primera versión usó VER_INVENTARIO, CREAR_INVENTARIO y EDITAR_INVENTARIO
// con niveles 40, 40 y 65. En `routes/procurement.js` esos tres verbos son
// nivel 45: habrían quedado TRES verbos con dos puertas distintas cada uno, y
// dos de ellas más permisivas que la original. Eso es la escalada que cerró
// GOS-48, y lo habría cazado `tests/un-verbo-una-puerta.test.js`.
//
// Y además eran los verbos equivocados: una orden de servicio no es inventario.
// No hay nada que entre a bodega, que es justo la diferencia que hace que este
// módulo exista. Los verbos que corresponden son los de COMPRA.
const M = "procurement";
const ver      = requirePermOrLevel(M, "VER",    40);
const crear    = requirePermOrLevel(M, "CREAR",  40);

// ACEPTAR TIENE SU PROPIO VERBO, Y NO ES COSMÉTICA
//
// Aceptar un servicio es lo que habilita el pago, así que no puede compartir
// puerta con editar un borrador. Y no se puede usar `EDITAR` con nivel 65,
// porque `EDITAR` ya guarda la edición de compras con nivel 40: el mismo verbo
// con dos niveles es una escalada.
//
// Así que el verbo se llama por el RECURSO que guarda y queda registrado en
// VERBOS_DE_PUERTA_ALTA, que es lo que manda el detector.
const aceptar  = requirePermOrLevel(M, "ACEPTAR_SERVICIO", 65);

// ─── Lectura ────────────────────────────────────────────────────────────────
//
// Las literales antes de las de parámetro: es la lección de GOS-63, y lo
// vigila `tests/rutas-tapadas.test.js`.

router.get("/catalogs", guard((req, res) => {
  res.json({ ok: true, ...so.catalogos() });
}));

// El total, calculado por el SERVIDOR, antes de guardar.
//
// Existe para que la pantalla muestre la cifra sin reimplementar el cálculo. Un
// total calculado dos veces —una en el navegador y otra acá— es un total que
// algún día va a diferir, y el que la gente cree es el que vio en pantalla.
router.get("/calcular", ver, guard((req, res) => {
  const r = so.calcular({
    priceBasis: req.query.base, quantity: req.query.cantidad,
    unitPrice: req.query.precio, currency: req.query.moneda || "COP" });
  if (!r.ok) return bad(res, r.error, { detail: r.detail });
  res.json(r);
}));

router.get("/", ver, guard((req, res) => {
  res.json({ ok: true, ordenes: so.listar({
    status: req.query.estado, supplier: req.query.proveedor,
    limit: req.query.limit }, req.user) });
}));

router.get("/:id", ver, guard((req, res) => {
  const r = so.una(Number(req.params.id), req.user);
  if (!r.ok) return res.status(404).json({ ok: false, ...r });
  res.json(r);
}));

// ─── Escritura ──────────────────────────────────────────────────────────────

router.post("/", crear, guard((req, res) => {
  const r = so.crear(req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, valid: r.valid });
  audit(req, "ORDEN_SERVICIO_CREADA", "svc_order", r.id,
    { code: r.order_code, total_minor: r.total_minor, currency: r.currency });
  res.status(201).json(r);
}));

router.patch("/:id", crear, guard((req, res) => {
  const r = so.editar(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "NO_EDITABLE" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "ORDEN_SERVICIO_EDITADA", "svc_order", Number(req.params.id),
    { campos: r.cambios });
  res.json(r);
}));

router.post("/:id/aprobacion", crear, guard((req, res) => {
  const r = so.enviarAAprobacion(Number(req.params.id), req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "TRANSICION_INVALIDA" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "ORDEN_SERVICIO_A_APROBACION", "svc_order", Number(req.params.id),
    { request: r.authorization_request_id });
  res.json(r);
}));

// Leer el resultado de la autorización y reflejarlo. No decide nada: consulta
// `authorization_requests`, que es donde vive la verdad.
router.post("/:id/sincronizar-autorizacion", crear, guard((req, res) => {
  const r = so.registrarAprobacion(Number(req.params.id), req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "AUTORIZACION_EN_CURSO" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "ORDEN_SERVICIO_AUTORIZACION", "svc_order", Number(req.params.id),
    { status: r.status });
  res.json(r);
}));

router.post("/:id/aceptar", aceptar, guard((req, res) => {
  const r = so.aceptar(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "TRANSICION_INVALIDA" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "ORDEN_SERVICIO_ACEPTADA", "svc_order", Number(req.params.id),
    { note: (req.body || {}).note,
      actual_quantity: (req.body || {}).actual_quantity ?? null });
  res.json(r);
}));

router.post("/:id/anular", crear, guard((req, res) => {
  const r = so.anular(Number(req.params.id), req.body || {}, req.user);
  if (!r.ok) {
    const code = r.error === "NO_DISPONIBLE" ? 404
               : r.error === "TRANSICION_INVALIDA" ? 409 : 400;
    return res.status(code).json({ ok: false, ...r });
  }
  audit(req, "ORDEN_SERVICIO_ANULADA", "svc_order", Number(req.params.id),
    { reason: (req.body || {}).reason });
  res.json(r);
}));

// Agregar una categoría que no estaba. Sin nivel alto a propósito: si lo
// pidiera, quien contrata se quedaría esperando a que le abran la categoría.
// Entra como PROPUESTO, que es lo que evita que un dato suelto se vuelva
// categoría oficial.
router.post("/catalogs/categoria", crear, guard((req, res) => {
  const r = so.proponerCategoria(req.body || {}, req.user);
  if (!r.ok) return bad(res, r.error, { detail: r.detail, code: r.code });
  audit(req, "ORDEN_SERVICIO_CATEGORIA_PROPUESTA", "svc_categories", null,
    { code: r.code });
  res.json(r);
}));

module.exports = router;
