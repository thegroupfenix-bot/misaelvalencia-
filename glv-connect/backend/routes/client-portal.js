"use strict";

const express = require("express");
const db = require("../db/database");
const { bitacora } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const pii = require("../utils/piiCrypto");
const { authenticate } = require("../middleware/auth");
const portal = require("../services/portalDelCliente");
const hilos = require("../services/hilosDelCliente");

const router = express.Router();
router.use(authenticate);

function requireClient(req, res) {
  if (req.user.role !== "CLIENT" || !req.user.linked_client_id) {
    res.status(403).json({ error: "Acceso exclusivo para clientes activos." });
    return null;
  }
  const client = db.prepare("SELECT * FROM clients WHERE id = ? AND active = 1").get(req.user.linked_client_id);
  if (!client) {
    res.status(404).json({ error: "Cuenta de cliente no vinculada o inactiva." });
    return null;
  }
  return client;
}

function clientData(client) {
  let kyc = {};
  try {
    if (client.kyc_data) kyc = JSON.parse(pii.isConfigured() ? pii.decrypt(client.kyc_data) : client.kyc_data);
  } catch (_) {}
  return kyc;
}

function publicProfile(client, user) {
  const kyc = clientData(client);
  return {
    client_id: client.id,
    username: client.glv_code || user.username,
    glv_code: client.glv_code,
    company: client.company || kyc.empresa || client.name,
    country: client.country || kyc.pais || null,
    representative: client.representative || kyc.rep || null,
    email: user.email || client.email || kyc.email || null,
    phone: client.phone || kyc.tel || null,
    whatsapp: client.whatsapp || null,
    address: client.address || null,
    kyc_status: client.kyc_status,
    // GOS-525 · El idioma con el que el portal le habla. La columna existía y
    // no salía, así que la pantalla no tenía con qué elegir idioma y le hablaba
    // en español a un comprador del Golfo.
    preferred_lang: client.preferred_lang || null,
  };
}

// GET /client-portal/me
router.get("/me", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  // ALCANCE GLOBAL A PROPOSITO: el id es el de LA PROPIA SESIÓN, así que la
  // frontera la da el token y no hay empresa que filtrar. Acotar acá exigiría
  // conocer la empresa de quien pregunta para poder leer a quien pregunta.
  const user = db.prepare("SELECT id, username, email FROM users WHERE id = ?").get(req.user.id);
  res.json(publicProfile(client, user));
});

// PATCH /client-portal/contact
router.patch("/contact", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  // GOS-31 · El propio cliente edita su KYC acá. Sin clave de cifrado no se
  // guarda en claro: tres rutas ya se protegían así y ésta no.
  if (pii.bloqueaSinCifrado(res, "el KYC que edita el cliente")) return;
  const { email, phone, whatsapp, address } = req.body || {};
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email))) {
    return res.status(400).json({ error: "Ingrese un correo válido." });
  }
  for (const value of [phone, whatsapp]) {
    if (value != null && String(value).length > 40) return res.status(400).json({ error: "El número telefónico es demasiado largo." });
  }
  if (address != null && String(address).length > 500) return res.status(400).json({ error: "La dirección supera el máximo permitido." });

  const emailNorm = String(email).trim().toLowerCase();
  const kyc = clientData(client);
  kyc.email = emailNorm;
  if (phone != null) kyc.tel = String(phone).trim();

  const encrypted = pii.isConfigured() ? pii.encrypt(JSON.stringify(kyc)) : JSON.stringify(kyc);
  db.transaction(() => {
    db.prepare("UPDATE clients SET email=?, phone=?, whatsapp=?, address=?, kyc_data=? WHERE id=?")
      .run(emailNorm, phone ? String(phone).trim() : null, whatsapp ? String(whatsapp).trim() : null, address ? String(address).trim() : null, encrypted, client.id);
    // ALCANCE GLOBAL A PROPOSITO: el id es el de LA PROPIA SESIÓN, así que la
  // frontera la da el token y no hay empresa que filtrar. Acotar acá exigiría
  // conocer la empresa de quien pregunta para poder leer a quien pregunta.
  db.prepare("UPDATE users SET email=? WHERE id=?").run(emailNorm, req.user.id);
    bitacora(req, {
      action: "CLIENT_CONTACT_UPDATED",
      username: req.user.username,
      docId: client.glv_code,
      clientId: client.id,
      ip: req.ip
    });
  })();

  const updated = db.prepare("SELECT * FROM clients WHERE id=?").get(client.id);
  // ALCANCE GLOBAL A PROPOSITO: el id es el de LA PROPIA SESIÓN, así que la
  // frontera la da el token y no hay empresa que filtrar. Acotar acá exigiría
  // conocer la empresa de quien pregunta para poder leer a quien pregunta.
  const user = db.prepare("SELECT id, username, email FROM users WHERE id=?").get(req.user.id);
  res.json(publicProfile(updated, user));
});

// ─── GOS-525 · LAS OPERACIONES DEL CLIENTE Y SU EXPEDIENTE ───────────────────
//
// El dueño las pidió así: «sus operaciones, contratos, BL o documento
// equivalente si lo hay —no es obligatorio—, lista de empaque, certificados de
// SGS o similar, fotografías, videos, facturas, recibos, soportes, descargue
// confirmado, toneladas, documentos de aduanas, ICA, INVIMA […] NO verá otros
// clientes, otras operaciones de otros clientes, información de la empresa».
//
// POR QUÉ VAN EN ESTE ARCHIVO Y NO EN UNO NUEVO
//
// Estuve a punto de escribir un portal aparte. `routes/client-portal.js` ya
// existe, ya está montado y ya tiene la única guarda que importa:
// `requireClient`, que exige rol CLIENT y devuelve el cliente de la SESIÓN. Un
// portal nuevo habría significado una segunda guarda que algún día se
// desalinea de esta —y el día que se desalinean, el que queda flojo es el que
// muestra de más—.
//
// El id del cliente NO se acepta por parámetro ni por cuerpo en ninguna de las
// dos rutas: sale del token. Un `client_id` que el cliente pueda escribir es,
// tarde o temprano, el client_id de otro.

// GET /client-portal/operations
router.get("/operations", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  res.json({ operaciones: portal.misOperaciones(client.id) });
});

// GET /client-portal/operations/:id
router.get("/operations/:id", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  const exp = portal.expediente(client.id, req.params.id);
  // 404 y no 403: un 403 ya confirmaría que esa operación existe, y la
  // existencia de la operación de otro cliente también es información suya.
  if (!exp) return res.status(404).json({ error: "Operación no encontrada." });
  res.json(exp);
});

// ─── GOS-526 · MIS COMUNICACIONES Y SOLICITUDES ──────────────────────────────
//
// El dueño: «verá comunicaciones que se hayan emitido […] un módulo para generar
// comunicaciones y solicitudes […] el cliente podrá enviar solicitudes por el
// portal».
//
// Una bandeja sola, no tres: solicitud, comunicación y alerta son el mismo hilo
// visto desde distintos lados. El servicio lo explica.
//
// El `client_id` sale del token en las cuatro rutas. No hay una sola en la que
// el cliente pueda nombrar de qué cliente quiere ver los hilos.

// GET /client-portal/threads
router.get("/threads", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  res.json({ hilos: hilos.misHilos(client.id) });
});

// GET /client-portal/threads/:id
router.get("/threads/:id", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  const h = hilos.hilo(client.id, req.params.id);
  // 404 y no 403, igual que las operaciones: un 403 confirmaría que ese hilo
  // existe, y adentro hay texto escrito a mano de otro cliente.
  if (!h) return res.status(404).json({ error: "Conversación no encontrada." });
  res.json(h);
});

// POST /client-portal/threads
router.post("/threads", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  const b = req.body || {};
  const r = hilos.abrirSolicitud({
    clientId: client.id, userId: req.user.id,
    subject: b.subject, body: b.body, operationId: b.operation_id ?? null,
  });
  if (!r.ok) return res.status(400).json({ error: r.error });
  // `bitacora` recibe un OBJETO, no argumentos sueltos. Lo escribí posicional
  // y no fallaba: el helper lee `campos.action`, que en una cadena es
  // `undefined`, y se devuelve sin escribir. O sea que la bitácora quedaba
  // muda sin un solo error. Es el mismo silencio que esta sesión viene
  // cerrando en otras partes.
  bitacora(req, {
    action: "CLIENT_THREAD_OPEN", entity: "client_thread", entityId: r.id,
    clientId: client.id, ip: req.ip,
    details: JSON.stringify({ thread_code: r.thread_code,
                              operation_id: b.operation_id ?? null }),
  });
  res.status(201).json({ id: r.id, thread_code: r.thread_code });
});

// POST /client-portal/threads/:id/messages
router.post("/threads/:id/messages", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  const r = hilos.responderDelCliente({
    clientId: client.id, userId: req.user.id,
    threadId: req.params.id, body: (req.body || {}).body,
  });
  // El hilo que no es suyo responde 404 y no 400, por lo mismo de arriba.
  if (!r.ok) {
    return r.error === "THREAD_NOT_FOUND"
      ? res.status(404).json({ error: "Conversación no encontrada." })
      : res.status(400).json({ error: r.error });
  }
  bitacora(req, {
    action: "CLIENT_THREAD_REPLY", entity: "client_thread",
    entityId: Number(req.params.id), clientId: client.id, ip: req.ip,
  });
  res.status(201).json({ ok: true });
});

// GET /client-portal/name-change-requests
router.get("/name-change-requests", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  const rows = db.prepare(`SELECT id, requested_name, reason, evidence_document_id, status, created_at, reviewed_at, review_notes
    FROM client_name_change_requests WHERE client_id=? ORDER BY created_at DESC`).all(client.id);
  res.json(rows);
});

// POST /client-portal/name-change-requests
router.post("/name-change-requests", (req, res) => {
  const client = requireClient(req, res);
  if (!client) return;
  const { requested_name, reason, evidence_document_id } = req.body || {};
  const name = String(requested_name || "").trim();
  if (name.length < 2 || name.length > 200) return res.status(400).json({ error: "La razón social debe tener entre 2 y 200 caracteres." });
  if (!evidence_document_id) return res.status(400).json({ error: "Adjunte el certificado de Cámara de Comercio o documento comercial vigente." });

  const doc = db.prepare("SELECT id FROM client_documents WHERE id=? AND client_id=? AND status='ACTIVE'").get(evidence_document_id, client.id);
  if (!doc) return res.status(400).json({ error: "El documento adjunto no pertenece a esta cuenta." });

  const existing = db.prepare("SELECT id FROM client_name_change_requests WHERE client_id=? AND status='PENDING'").get(client.id);
  if (existing) return res.status(409).json({ error: "Ya existe una solicitud de cambio de razón social en revisión." });

  const ins = db.prepare(`INSERT INTO client_name_change_requests
    (client_id, requested_name, reason, evidence_document_id, status)
    VALUES (?, ?, ?, ?, 'PENDING')`).run(client.id, name, String(reason || "").trim() || null, evidence_document_id);

  bitacora(req, {
    action: "CLIENT_NAME_CHANGE_REQUESTED",
    username: req.user.username,
    docId: client.glv_code,
    clientId: client.id,
    ip: req.ip
  });
  res.status(201).json(db.prepare("SELECT * FROM client_name_change_requests WHERE id=?").get(ins.lastInsertRowid));
});


// GET /client-portal/admin/name-change-requests
router.get("/admin/name-change-requests", (req, res) => {
  const allowed = new Set(["SUPER_ADMIN", "CORPORATE_ADMIN", "DIRECTOR", "DIRECTIVO", "COMPLIANCE"]);
  if (!allowed.has(req.user.role)) return res.status(403).json({ error: "Acceso denegado." });
  const rows = db.prepare(`SELECT r.*, c.glv_code, c.company, c.name AS current_name, d.file_name
    FROM client_name_change_requests r
    JOIN clients c ON c.id=r.client_id
    LEFT JOIN client_documents d ON d.id=r.evidence_document_id
    WHERE r.status='PENDING' ORDER BY r.created_at ASC`).all();
  res.json(rows);
});

// PATCH /client-portal/admin/name-change-requests/:id/review
router.patch("/admin/name-change-requests/:id/review", (req, res) => {
  if (pii.bloqueaSinCifrado(res, "el KYC del cliente")) return;
  const allowed = new Set(["SUPER_ADMIN", "CORPORATE_ADMIN", "DIRECTOR", "DIRECTIVO", "COMPLIANCE"]);
  if (!allowed.has(req.user.role)) return res.status(403).json({ error: "Acceso denegado." });
  const { status, review_notes } = req.body || {};
  if (!["APPROVED", "REJECTED"].includes(status)) return res.status(400).json({ error: "Estado inválido." });
  const request = db.prepare("SELECT * FROM client_name_change_requests WHERE id=? AND status='PENDING'").get(req.params.id);
  if (!request) return res.status(404).json({ error: "Solicitud pendiente no encontrada." });

  // GOS-185 · El nombre que el cliente tenía ANTES, guardado antes de
  // sobrescribirlo. Se lee fuera de la transacción a propósito: es el estado de
  // partida, y leerlo después del UPDATE devolvería el nuevo.
  const anterior = db.prepare("SELECT company FROM clients WHERE id=?")
                     .get(request.client_id)?.company ?? null;

  db.transaction(() => {
    db.prepare(`UPDATE client_name_change_requests SET status=?, reviewed_by=?,
                review_notes=?, reviewed_at=datetime('now'), previous_name=?
                WHERE id=?`)
      .run(status, req.user.id, String(review_notes || "").trim() || null,
           anterior, request.id);
    if (status === "APPROVED") {
      const client = db.prepare("SELECT * FROM clients WHERE id=?").get(request.client_id);
      const kyc = clientData(client);
      kyc.empresa = request.requested_name;
      const encrypted = pii.isConfigured() ? pii.encrypt(JSON.stringify(kyc)) : JSON.stringify(kyc);
      db.prepare("UPDATE clients SET company=?, kyc_data=? WHERE id=?").run(request.requested_name, encrypted, client.id);
    }
    bitacora(req, {
      action: status === "APPROVED" ? "CLIENT_NAME_CHANGE_APPROVED" : "CLIENT_NAME_CHANGE_REJECTED",
      username: req.user.username,
      docId: String(request.id),
      clientId: request.client_id,
      ip: req.ip
    });
  })();
  res.json(db.prepare("SELECT * FROM client_name_change_requests WHERE id=?").get(request.id));
});

module.exports = router;
