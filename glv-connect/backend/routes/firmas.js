"use strict";
// GOS-38 · Firmas por HTTP: firmar en el formato, y mandar a firmar por el ERP.
//
// LO QUE EL DUEÑO PIDIÓ
//
//   «Son documentos en línea, cada usuario tiene su identificador. Al ser en
//    línea debemos facilitar que en la celda de firma aparezca dónde ingresar
//    el identificador o autenticarse ahí mismo, en ese formato en línea. Pero
//    también que el funcionario generador pueda enviarlo al coordinador o jefe
//    en turno vía ERP interna; éste abre el mensaje, que es el formato, y lo
//    firma, el cual vuelve al funcionario firmado y autenticado. Esto debe
//    aplicarse a todo lo que necesite firma de soporte o autorización en el
//    ERP.»
//
// Son dos caminos y están los dos:
//
//   EN EL FORMATO     `POST /firmas/reauth` y después `POST /firmas/firmar`.
//                     La celda de firma pide la contraseña y firma ahí mismo.
//   POR EL ERP        `POST /firmas/pedir` manda el documento al jefe de turno,
//                     le llega a su bandeja, lo firma con
//                     `POST /firmas/solicitudes/:id/firmar`, y el aviso vuelve
//                     al generador.
//
// POR QUÉ ESTO NO VIVE DENTRO DE SST
//
// «Esto debe aplicarse a todo lo que necesite firma de soporte o autorización
// en el ERP», dijo. Si las rutas vivieran en `/sst`, el siguiente módulo que
// necesite firma copiaría el código, y hoy ya se vio siete veces lo que pasa
// con una regla copiada. `/sst/sign` se conserva porque el frontend lo usa, y
// por dentro llama al mismo servicio.

const express = require("express");
const bcrypt  = require("bcryptjs");
const router  = express.Router();
const db      = require("../db/database");
const { authenticate } = require("../middleware/auth");
const { guard, audit, ipDeLaPeticion } = require("./_helpers");
const fm = require("../services/firmas");

router.use(authenticate);

// ─── Autenticarse en la celda de firma ──────────────────────────────────────
//
// La contraseña se comprueba acá y el servidor ANOTA la reautenticación. No
// devuelve ninguna hora para que el cliente la guarde: la primera versión del
// servicio recibía `reauthAt` del cuerpo y cualquiera mandaba la hora actual,
// con lo cual la guarda existía y no guardaba nada.
router.post("/reauth", guard((req, res) => {
  const { password, entity_type, entity_id } = req.body || {};
  if (!password) {
    return res.status(400).json({ ok: false, error: "CONTRASENA_REQUERIDA" });
  }

  const u = db.prepare("SELECT id, password FROM users WHERE id = ? AND active = 1")
              .get(req.user.id);
  if (!u || !bcrypt.compareSync(String(password), u.password)) {
    // Queda en auditoría: alguien escribiendo mal la contraseña al firmar una
    // vez es un dedo; diez veces sobre documentos distintos es otra cosa.
    audit(req, "FIRMA_REAUTENTICACION_FALLIDA", entity_type || null, entity_id || null, null);
    return res.status(401).json({ ok: false, error: "CONTRASENA_INCORRECTA" });
  }

  const r = fm.registrarReauth(req.user.id, {
    ip: ipDeLaPeticion(req),
    // El alcance ata la confirmación a ESTE documento. Sin él, escribir la
    // contraseña para firmar un recibo de caja serviría para firmar un permiso
    // de alturas en los cinco minutos siguientes.
    scopeType: entity_type || null,
    scopeId: entity_id != null ? Number(entity_id) : null,
  });
  res.json({ ok: true, ...r });
}));

// ─── Firmar en el formato ───────────────────────────────────────────────────

router.post("/firmar", guard((req, res) => {
  const b = req.body || {};
  const r = fm.firmar({
    entityType: b.entity_type, entityId: b.entity_id,
    cargo: b.cargo || b.signer_role,
    method: b.method, strokeRef: b.stroke_ref,
    documentHash: b.document_hash, templateVersion: b.template_version,
    onBehalfOfUserId: b.on_behalf_of_user_id,
    onBehalfOfName: b.on_behalf_of_name,
    onBehalfOfDocument: b.on_behalf_of_document,
    latitude: b.latitude, longitude: b.longitude, gpsAccuracy: b.gps_accuracy,
    deviceInfo: b.device_info, ip: ipDeLaPeticion(req),
    exigirCargoVerificado: b.exigir_cargo_verificado === true,
  }, req.user);

  if (!r.ok) return res.status(400).json(r);
  audit(req, "FIRMA_REGISTRADA", b.entity_type, b.entity_id,
        { cargo: b.cargo || b.signer_role, firmante: r.firmante,
          cargo_verificado: r.cargo_verificado, metodo: b.method || "EN_LINEA" });
  res.status(201).json(r);
}));

router.post("/:id/anular", guard((req, res) => {
  const r = fm.anular({ signatureId: Number(req.params.id), reason: req.body?.reason },
                       req.user);
  if (!r.ok) return res.status(r.error === "NO_ENCONTRADA" ? 404 : 400).json(r);
  audit(req, "FIRMA_ANULADA", "sig_signatures", req.params.id,
        { motivo: req.body?.reason });
  res.json(r);
}));

// ─── Leer ───────────────────────────────────────────────────────────────────

router.get("/de/:entityType/:entityId", guard((req, res) => {
  res.json({ ok: true,
    signatures: fm.firmasDe(req.params.entityType, Number(req.params.entityId)) });
}));

// ¿El documento cambió desde que se firmó?
//
// Recibe el documento como lo ve quien pregunta y lo compara contra el resumen
// de cada firma. Es para lo que existe el resumen, y hasta ahora nada lo usaba.
router.post("/integridad/:entityType/:entityId", guard((req, res) => {
  res.json(fm.verificarIntegridad(req.params.entityType,
                                  Number(req.params.entityId),
                                  req.body?.document));
}));

// ─── Mandar a firmar por el ERP ─────────────────────────────────────────────

router.post("/pedir", guard((req, res) => {
  const b = req.body || {};
  const r = fm.pedirFirma({
    entityType: b.entity_type, entityId: b.entity_id,
    requestedRole: b.requested_role, requestedTo: b.requested_to,
    documentHash: b.document_hash, message: b.message, dueAt: b.due_at,
  }, req.user);
  if (!r.ok) return res.status(400).json(r);
  if (!r.duplicada) {
    audit(req, "FIRMA_SOLICITADA", b.entity_type, b.entity_id,
          { para: b.requested_to, cargo: b.requested_role, vence: b.due_at || null });
  }
  res.status(r.duplicada ? 200 : 201).json(r);
}));

// La bandeja de quien pregunta. Sale del token y no de la URL: nadie ve lo que
// le toca firmar a otro.
router.get("/pendientes", guard((req, res) => {
  res.json({ ok: true, pendientes: fm.pendientesDe(req.user.id) });
}));

router.post("/solicitudes/:id/firmar", guard((req, res) => {
  const b = req.body || {};
  const r = fm.firmarSolicitud({
    requestId: Number(req.params.id), documentHash: b.document_hash,
    method: b.method, strokeRef: b.stroke_ref,
    latitude: b.latitude, longitude: b.longitude, gpsAccuracy: b.gps_accuracy,
    deviceInfo: b.device_info, ip: ipDeLaPeticion(req),
  }, req.user);
  if (!r.ok) {
    const estado = r.error === "SOLICITUD_NO_ENCONTRADA" ? 404
                 : r.error === "NO_ES_SU_SOLICITUD" ? 403 : 400;
    return res.status(estado).json(r);
  }
  audit(req, "FIRMA_DE_SOLICITUD", "sig_requests", req.params.id,
        { firmante: r.firmante, cargo_verificado: r.cargo_verificado });
  res.json(r);
}));

router.post("/solicitudes/:id/rechazar", guard((req, res) => {
  const r = fm.rechazarSolicitud({ requestId: Number(req.params.id),
                                   note: req.body?.note }, req.user);
  if (!r.ok) {
    const estado = r.error === "SOLICITUD_NO_ENCONTRADA" ? 404
                 : r.error === "NO_ES_SU_SOLICITUD" ? 403 : 400;
    return res.status(estado).json(r);
  }
  audit(req, "FIRMA_RECHAZADA", "sig_requests", req.params.id,
        { motivo: req.body?.note });
  res.json(r);
}));

// El silencio no firma. Se expone para poder dispararlo desde una tarea
// programada y para poder probarlo, igual que el barrido de TEMIS.
router.post("/barrer-vencidas", guard((req, res) => {
  const r = fm.barrerVencidas({ asOf: req.body?.asOf });
  if (r.vencidas) audit(req, "FIRMAS_VENCIDAS_BARRIDAS", "sig_requests", null, r);
  res.json(r);
}));

module.exports = router;
