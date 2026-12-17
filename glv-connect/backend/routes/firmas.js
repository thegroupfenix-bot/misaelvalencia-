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
const { userCan } = require("../services/permissionAccess");
const { requireLevel } = require("../middleware/rbac");
const { ROLE_LEVEL } = require("../middleware/rbac");
const tenant = require("../services/tenantScope");
const fm = require("../services/firmas");

router.use(authenticate);

// ─── Qué se puede firmar ────────────────────────────────────────────────────
//
// La pantalla necesita saber los tipos para no inventarlos. Es una lista
// estática de nombres de tipo: no revela ningún dato de ningún documento.
router.get("/firmables", guard((req, res) => {
  res.json({ ok: true, metodos: fm.METODOS,
    vigencia_reauth_minutos: fm.REAUTH_VIGENCIA_MS / 60000,
    firmables: Object.keys(fm.FIRMABLES).map(tipo => ({
      tipo, modulo: fm.MODULO_DE[tipo] || null })) });
}));

// ─── En qué calidades puede firmar quien pregunta ───────────────────────────
//
// La pantalla ofrece estas y no un campo de texto libre. Un formato que exige
// cargo comprobado y deja escribir la calidad a mano es un formulario que no se
// puede enviar: la persona tendría que adivinar la cadena exacta que el
// servidor va a aceptar, y el error no le diría cuál es.
//
// Sale del usuario autenticado, nunca de la URL: los cargos de otro no son
// asunto de nadie.
router.get("/mis-cargos", guard((req, res) => {
  res.json({ ok: true, cargos: fm.cargosDe(req.user) });
}));

// ─── El resumen del documento, para poder firmarlo ──────────────────────────
//
// La pantalla pide el resumen y lo devuelve al firmar. No lo calcula ella:
// `services/firmas.js` explica por qué un resumen calculado en el navegador
// daría otro número y no probaría nada.
//
// LEER PARA FIRMAR PIDE EL MISMO PERMISO QUE LEER EN EL MÓDULO
//
// `userCan(user, modulo, "VER")` es exactamente la puerta de `/sst/...`. Sin
// esto, `/firmas` sería una puerta lateral: el módulo cuida sus rutas y la
// pantalla de firmas las dejaría de lado. Con `?documento=1` entrega también
// la fila, y esa es la parte que de verdad necesita el permiso —el resumen por
// sí solo no revela nada, pero pedir dos permisos distintos para la misma
// pantalla solo confundiría a quien lea el código.
router.get("/resumen/:entityType/:entityId", guard((req, res) => {
  const { entityType, entityId } = req.params;
  const modulo = fm.MODULO_DE[entityType];
  if (!modulo) {
    return res.status(400).json({ ok: false, error: "TIPO_NO_FIRMABLE",
      valid: Object.keys(fm.FIRMABLES) });
  }
  if (!userCan(req.user, modulo, "VER")) {
    return res.status(403).json({ ok: false, error: "SIN_ACCESO_AL_MODULO",
      modulo,
      detail: `Para firmar ${entityType} hay que poder verlo en el módulo ` +
              `«${modulo}». Firmar a ciegas no es firmar.` });
  }

  // GOS-157 · El actor va: sin él, el resumen se calculaba sobre la fila de
  // otra empresa.
  const r = fm.resumenDeDocumento(entityType, Number(entityId), req.user);
  if (!r.ok) return res.status(r.error === "DOCUMENTO_NO_EXISTE" ? 404 : 400).json(r);

  res.json({ ok: true, hash: r.hash, modulo: r.modulo,
    documento: req.query.documento === "1" ? r.documento : undefined,
    firmas: fm.firmasDe(entityType, Number(entityId)) });
}));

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

  // ALCANCE GLOBAL A PROPOSITO: el id es el de LA PROPIA SESIÓN, así que la
  // frontera la da el token y no hay empresa que filtrar. Acotar acá exigiría
  // conocer la empresa de quien pregunta para poder leer a quien pregunta.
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
  // GOS-452 · El 403 es distinto del 400 y hay que decirlo con el código, no
  // solo en el texto: «le falta la facultad» y «le falta el motivo» son dos
  // cosas, y una pantalla que las confunda le pedirá al usuario que escriba
  // mejor el motivo cuando lo que le falta es el permiso.
  if (!r.ok) {
    const codigo = r.error === "NO_ENCONTRADA" ? 404
      : (r.error === "FACULTAD_REQUERIDA" || r.error === "TIPO_SIN_MODULO") ? 403
      : 400;
    return res.status(codigo).json(r);
  }
  audit(req, "FIRMA_ANULADA", "sig_signatures", req.params.id,
        { motivo: req.body?.reason });
  res.json(r);
}));

// ─── Leer ───────────────────────────────────────────────────────────────────

// GOS-45 · Esta ruta NO tenía guarda de módulo, y es mía de ayer.
//
// Sesenta y nueve líneas más arriba escribí ocho renglones explicando que sin
// comprobar `userCan(user, modulo, "VER")` la ruta `/resumen` sería «una puerta
// lateral: el módulo cuida sus rutas y la pantalla de firmas las dejaría de
// lado». Y dejé esta sin la comprobación.
//
// LO QUE ENTREGABA
//
// `sig_signatures` tiene `signer_name`, `signer_document`, `signer_position`,
// `latitude`, `longitude`, `gps_accuracy`, `device_info` e `ip`. O sea: nombre,
// CÉDULA y COORDENADAS del puesto de trabajo de un empleado. Un usuario CLIENTE
// —una contraparte externa con cuenta en el portal— pedía
// `/firmas/de/sst_work_permit/1` y los recibía, mientras `/sst/permits` y
// `/firmas/resumen` le respondían 403 en la misma sesión.
//
// Lo encontró el auditor de seguridad, no yo. Yo escribí el comentario que
// explica exactamente el defecto y no lo apliqué al endpoint de al lado.
function exigirModulo(req, res, entityType) {
  const modulo = fm.MODULO_DE[entityType];
  if (!modulo) {
    res.status(400).json({ ok: false, error: "TIPO_NO_FIRMABLE",
      valid: Object.keys(fm.FIRMABLES) });
    return null;
  }
  if (!userCan(req.user, modulo, "VER")) {
    res.status(403).json({ ok: false, error: "SIN_ACCESO_AL_MODULO", modulo,
      detail: `Las firmas de ${entityType} llevan nombre, documento y ubicación ` +
              `de quien firmó. Para verlas hay que poder ver el documento en el ` +
              `módulo «${modulo}».` });
    return null;
  }
  return modulo;
}

router.get("/de/:entityType/:entityId", guard((req, res) => {
  if (!exigirModulo(req, res, req.params.entityType)) return;
  res.json({ ok: true,
    signatures: fm.firmasDe(req.params.entityType, Number(req.params.entityId)) });
}));

// ¿El documento cambió desde que se firmó?
//
// Con `document` en el cuerpo, compara contra el documento que entrega quien
// pregunta: es lo que necesita una pantalla que lo tiene a la vista.
//
// GOS-149 · SIN `document`, LO LEE DE LA BASE, y eso es lo que faltaba. La
// pregunta de una auditoría —«¿el documento GUARDADO sigue correspondiendo a su
// firma?»— no se podía hacer: quien entregaba el documento decidía la
// respuesta. La respuesta dice ahora de dónde salió lo comparado.
router.post("/integridad/:entityType/:entityId", guard((req, res) => {
  // La misma guarda: la respuesta trae el nombre y el cargo de cada firmante
  // desajustado, más los resúmenes firmados.
  if (!exigirModulo(req, res, req.params.entityType)) return;
  res.json(fm.verificarIntegridad(req.params.entityType,
                                  Number(req.params.entityId),
                                  req.body?.document, req.user));
}));

// ─── Mandar a firmar por el ERP ─────────────────────────────────────────────

// ─── A quién se le puede mandar a firmar ────────────────────────────────────
//
// Hace falta porque `/users` pide nivel 75: un operador que arma un permiso de
// trabajo no puede listar usuarios, y sin lista no hay a quién mandárselo. La
// alternativa era que escribiera el número de usuario a mano, lo que termina
// en solicitudes mandadas a la persona equivocada.
//
// LO QUE DEVUELVE Y LO QUE NO
//
// Nombre, cargo y nivel. Ni correo, ni documento, ni teléfono: para elegir a
// quién mandarle un formato no hace falta nada más, y un directorio completo
// accesible a todo el mundo es un problema distinto que nadie pidió.
//
// EL FILTRO ES TÉCNICO Y NO DE NEGOCIO —y la diferencia importa—
//
// Muestra a quien tiene nivel igual o mayor, porque una firma de autorización
// la da alguien de arriba y ofrecer a toda la empresa haría la lista inútil.
// QUIÉN puede firmar QUÉ es una regla de negocio que no me toca inventar: la
// firma la sigue validando `verificarCargo`, y queda la pregunta en
// docs/COLA_DE_TRABAJO.md. Esto es el orden de una lista, no una autorización.
router.get("/destinatarios", guard((req, res) => {
  const mio = ROLE_LEVEL[req.user.role] || 0;
  // ─── GOS-165 · Acotado por empresa ───────────────────────────────────────
  //
  // Esta lista traía a TODA la gente activa de las tres empresas. Dos daños:
  //
  //  1 · Es el directorio del grupo, con nombre, usuario, rol y cargo.
  //  2 · Ofrecía un CALLEJÓN SIN SALIDA: desde GOS-157 el servicio de firma
  //      rechaza un documento de otra empresa, así que elegir a alguien de otra
  //      empresa mandaba una solicitud que nunca se iba a poder firmar.
  //
  // El filtro por NIVEL de rol que ya tenía esta ruta NO sustituye al de
  // empresa, y me costó un verde falso descubrirlo: mi primera prueba pasaba
  // con el defecto puesto porque la persona de la otra empresa quedaba fuera
  // por su nivel, no por su empresa.
  const alc = tenant.scope(req.user);
  if (!alc.ok) {
    return res.status(403).json({ ok: false, error: alc.error, detail: alc.detail });
  }
  const fDest = tenant.filterFor(req.user, { alias: "u" });
  const todos = db.prepare(`SELECT u.id, u.name, u.username, u.role, p.name AS position_name
      FROM users u LEFT JOIN positions p ON p.id = u.position_id
     WHERE u.active = 1 AND u.id != ? AND ${fDest.sql || "1=1"}
     ORDER BY u.name, u.username`).all(req.user.id, ...(fDest.args || []));

  res.json({ ok: true, mi_nivel: mio,
    destinatarios: todos
      .map(u => ({ ...u, nivel: ROLE_LEVEL[u.role] || 0 }))
      .filter(u => u.nivel >= mio)
      .sort((a, b) => b.nivel - a.nivel ||
                      String(a.name || a.username).localeCompare(String(b.name || b.username))) });
}));

// SOLO SE MANDA A FIRMAR LO QUE UNO PODRÍA VER
//
// Esto lo encontré al escribir la bandeja, y es un hueco mío del commit
// anterior. Mandar a firmar no pedía NINGÚN permiso sobre el documento: con un
// tipo y un número, cualquiera con cuenta activa creaba una solicitud sobre un
// permiso de trabajo ajeno, y a partir de ahí el documento quedaba legible
// para dos personas —quien lo mandó y a quien se lo mandó— ninguna de las
// cuales necesitaba tener SST.
//
// Es la misma forma del defecto que arreglé dos veces esta semana: la guarda
// estaba en la puerta del módulo y la ruta nueva entraba por el costado.
router.post("/pedir", guard((req, res) => {
  const b = req.body || {};
  const modulo = fm.MODULO_DE[b.entity_type];
  if (!modulo) {
    return res.status(400).json({ ok: false, error: "TIPO_NO_FIRMABLE",
      valid: Object.keys(fm.FIRMABLES) });
  }
  if (!userCan(req.user, modulo, "VER")) {
    return res.status(403).json({ ok: false, error: "SIN_ACCESO_AL_MODULO",
      modulo,
      detail: `No se manda a firmar un documento que uno no puede ver. ` +
              `Para enviar un ${b.entity_type} hay que tener el módulo «${modulo}».` });
  }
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

// Abrir el formato desde la bandeja.
//
// POR QUÉ ESTA NO PIDE EL MÓDULO Y LA DE ARRIBA SÍ
//
// «Este abre el mensaje, que es el formato, y lo firma», pidió el dueño. El
// jefe en turno a quien se le manda un permiso de trabajo no tiene por qué
// tener SST asignado: justamente se le manda porque es el jefe, no porque
// administre SST. Si esta ruta pidiera el módulo, el camino por el ERP
// fallaría para exactamente la persona para la que se hizo.
//
// Lo que autoriza acá es la solicitud: está dirigida a usted y está pendiente.
// Y por eso tenía que cerrar el agujero de arriba primero —si cualquiera
// pudiera crear solicitudes, esta ruta sería la forma de leer cualquier
// documento del sistema pidiéndose permiso a sí mismo a través de un tercero.
router.get("/solicitudes/:id/documento", guard((req, res) => {
  const s = db.prepare("SELECT * FROM sig_requests WHERE id = ?").get(Number(req.params.id));
  if (!s) return res.status(404).json({ ok: false, error: "SOLICITUD_NO_ENCONTRADA" });
  if (Number(s.requested_to) !== Number(req.user.id) &&
      Number(s.requested_by) !== Number(req.user.id)) {
    return res.status(403).json({ ok: false, error: "NO_ES_SU_SOLICITUD",
      detail: "El formato lo abre quien debe firmarlo o quien lo envió." });
  }

  const r = fm.resumenDeDocumento(s.entity_type, s.entity_id, req.user);
  if (!r.ok) return res.status(404).json(r);

  // El resumen de AHORA y el de cuando se envió, los dos. Si no coinciden, el
  // documento cambió en el camino y `firmarSolicitud` lo va a rechazar: más
  // vale que la pantalla lo diga ANTES de que la persona escriba su contraseña.
  res.json({ ok: true, solicitud: s, documento: r.documento,
    hash: r.hash, hash_al_enviar: s.hash_at_request,
    cambio_desde_el_envio: r.hash !== s.hash_at_request,
    firmas: fm.firmasDe(s.entity_type, s.entity_id) });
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
// El barrido cambia el estado de muchas solicitudes a la vez. Que lo disparara
// cualquier usuario autenticado era un cambio masivo sin permiso.
//
// LA GUARDA ES DE NIVEL PURO, Y NO DEL EJE DE FUNCIONES, A PROPÓSITO
//
// Mi primer intento fue `requirePermOrLevel("sst", "EDITAR", 55)` y estaba mal
// por dos razones. Una: el barrido cubre TODOS los tipos firmables, no solo SST,
// así que pedir un permiso de SST es pedir la llave equivocada. Dos: meterlo en
// el eje de funciones significa que quien reciba `sst.EDITAR` para registrar una
// inspección puede de paso disparar un cambio de estado masivo sobre firmas de
// contabilidad — que es exactamente el patrón de escalada que el auditor
// encontró en ocho archivos de rutas.
//
// Es una tarea de mantenimiento, no una acción de módulo. Nivel y nada más.
router.post("/barrer-vencidas", requireLevel(55), guard((req, res) => {
  const r = fm.barrerVencidas({ asOf: req.body?.asOf });
  if (r.vencidas) audit(req, "FIRMAS_VENCIDAS_BARRIDAS", "sig_requests", null, r);
  res.json(r);
}));

module.exports = router;
