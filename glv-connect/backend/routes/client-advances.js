"use strict";
// GOS-291 · Las rutas del anticipo del cliente
//
// Va bajo el módulo `finance` y no bajo uno nuevo, y el motivo importa: crear
// un módulo nuevo lo deja SIN CONCEDER a todo el mundo hasta que alguien lo
// asigne, y entonces la pantalla aparece en blanco para quien debería usarla.
// Ese defecto ya se pagó diez veces en este proyecto.
//
// Registrar un anticipo y abonarlo exigen CREAR; revertir un abono exige
// APROBAR, porque cambia lo que un cliente debe y eso no es trabajo de captura.

const express = require("express");
const router  = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePerm }  = require("../services/permissionAccess");
const { audit, send, guard } = require("./_helpers");
const ca = require("../services/clientAdvances");

const M = "finance";

router.use(authenticate);

// Registrar un anticipo recibido del cliente.
router.post("/", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ca.registrarAnticipo(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "ANTICIPO_CLIENTE_REGISTRADO", "client_advances", r.id,
                  { codigo: r.advance_code, cliente: r.client_id,
                    monto_minor: r.amount_minor, moneda: r.currency,
                    soporte: req.body?.support_ref ?? null });
  send(res, r);
}));

// Abonar un anticipo a una factura. La factura NO cambia de total.
router.post("/apply", requirePerm(M, "CREAR"), guard((req, res) => {
  const r = ca.abonarAFactura(req.body || {}, req.user?.id);
  if (r.ok) audit(req, "ANTICIPO_CLIENTE_ABONADO", "client_advance_applications", r.id,
                  { anticipo: r.advance_id, factura: r.document_id,
                    monto_minor: r.amount_minor, moneda: r.currency });
  send(res, r);
}));

// Revertir un abono. Exige motivo escrito y queda con autor y fecha.
router.post("/applications/:id/reverse", requirePerm(M, "APROBAR"), guard((req, res) => {
  const r = ca.revertirAbono(req.params.id, { reason: req.body?.reason }, req.user?.id);
  // El motivo va EN LA AUDITORÍA además de en la fila: revertir un abono cambia
  // lo que un cliente debe, y es lo que alguien tendrá que explicar después.
  if (r.ok) audit(req, "ANTICIPO_CLIENTE_ABONO_REVERTIDO",
                  "client_advance_applications", r.id,
                  { anticipo: r.advance_id, motivo: r.reverse_reason });
  send(res, r);
}));

// Qué tiene anticipado un cliente y cuánto le queda sin aplicar.
router.get("/client/:clientId", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ca.anticiposDelCliente(req.params.clientId, req.user?.id));
}));

// Qué falta por cobrar de una factura, con los abonos que la tocaron.
router.get("/invoice/:documentId", requirePerm(M, "VER"), guard((req, res) => {
  send(res, ca.porCobrarDeLaFactura(req.params.documentId, req.user?.id));
}));

module.exports = router;
