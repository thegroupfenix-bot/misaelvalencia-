import { API_BASE as BASE } from "./apiBase.js";

// Authentication is exclusively via httpOnly cookie set by the server.
// No token is stored in localStorage or sent in headers from the browser.
async function request(method, path, body, signal) {
  // ─── GOS-180 · UN ARCHIVO NO VIAJA COMO JSON ──────────────────────────────
  //
  // Esta función convertía TODO con `JSON.stringify`, así que subir un archivo
  // era imposible desde cualquier pantalla: `JSON.stringify(unFormData)` da
  // `{}` y el servidor recibía una petición sin archivo.
  //
  // El efecto no era cosmético. El pago de un gasto de caja menor se BLOQUEA
  // cuando falta un soporte que la regla exige —`SOPORTES_INCOMPLETOS`— y la
  // única ruta para adjuntarlo pide `multipart/form-data`. O sea que un gasto
  // que exigía soporte no se podía pagar nunca desde la aplicación.
  //
  // Con `FormData` NO se pone `Content-Type`: lo pone el navegador, con el
  // límite entre partes que él mismo genera. Escribirlo a mano produce una
  // petición que el servidor no puede separar, y es el error clásico de este
  // cambio.
  const esArchivo = typeof FormData !== "undefined" && body instanceof FormData;
  const headers = esArchivo ? {} : { "Content-Type": "application/json" };

  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      credentials: "include",
      body: esArchivo ? body
          : body !== undefined ? JSON.stringify(body)
          : undefined,
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("Error de red");
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // ─── GOS-283 · EL MENSAJE ES LA FRASE, NO EL CÓDIGO ────────────────────
    //
    // Antes `message` era `err.error`, que en la mayoría de los endpoints es
    // un CÓDIGO: la pantalla mostraba «DOCUMENTOS_SIN_ASENTAR» o
    // «PERIODO_EN_CURSO» y la frase que explica qué hacer —que el servidor
    // manda en `detail`— se quedaba sin mostrar.
    //
    // Lo encontré al cerrar GOS-283: escribí un aviso que nombra cuántos
    // documentos quedarían fuera del libro, y ese aviso no llegaba a nadie.
    // Alcanza a las 44 pantallas que usan `useAccion`, no solo a ésta.
    //
    // `detail` manda cuando viene; si no, se mantiene exactamente la conducta
    // anterior. El código sigue disponible aparte en `e.error` y el cuerpo
    // entero en `e.body`, así que ninguna pantalla que decida POR CÓDIGO
    // cambia —medido: ninguna compara contra `message`.
    const e = new Error(err.detail || err.error || "Error de red");
    // GOS-330 · LA SALIDA DEL BLOQUEO VIAJA CON EL ERROR.
    //
    // Cuando una credencial vencida bloquea a alguien, el servidor contesta con
    // tres cosas: el código, el motivo y `como_se_levanta` — cómo salir. Lo
    // tercero no llegaba a ninguna pantalla.
    //
    // El propio middleware dice por qué existe ese campo: «un bloqueo que no
    // dice cómo se levanta se resuelve llamando al administrador, y el
    // administrador acaba desactivando el control». Así que tirarlo no deja a
    // alguien sin un dato: termina con el control apagado.
    //
    // Se adjunta al error en vez de concatenarlo al mensaje: así cada pantalla
    // decide cómo mostrarlo —aparte, en otro tono— y el mensaje principal sigue
    // siendo una sola frase.
    if (err.como_se_levanta) e.comoSeLevanta = err.como_se_levanta;
    e.status = res.status;
    // ─── GOS-171 · EL CUERPO DEL ERROR VIAJA CON LA EXCEPCIÓN ──────────────
    //
    // Antes se descartaba: la excepción llevaba solo el mensaje, y todo lo
    // demás que el servidor manda con un «no» se perdía.
    //
    // Eso importa porque varios endpoints contestan con código de error cuando
    // la RESPUESTA es «no», y traen la cifra: el piso del flete devuelve
    // `FREIGHT_BELOW_MINIMUM` con el flete, el mínimo y cuánto falta. Sin el
    // cuerpo, una pantalla solo podía mostrar el nombre del error, que es
    // justamente el dato que no sirve: «no se puede» sin decir cuánto falta.
    //
    // Solo AGREGA información —`message` y `status` siguen igual—, así que
    // ninguna pantalla existente cambia de conducta.
    e.body = err;
    e.error = err.error ?? null;
    throw e;
  }
  return res.json();
}

// ─── GOS-154 · DESCARGAR UN ARCHIVO, QUE NO ES LO MISMO QUE PEDIR JSON ──────
//
// `request` termina en `res.json()`: sirve para todo lo que el sistema pide,
// y para un CSV no sirve —`json()` revienta con el archivo adentro—.
//
// Así que la descarga tiene su propia función, con las dos cosas que un archivo
// necesita y una respuesta JSON no:
//
//   · lee el cuerpo como BLOB, no como texto ni como JSON;
//   · y toma el NOMBRE del `Content-Disposition` que manda el servidor, en vez
//     de inventarlo acá. El servidor ya lo nombra con su fecha, y dos sitios
//     nombrando el mismo archivo es como empiezan a llamarse distinto.
//
// El error sí se lee como JSON: cuando el servidor rechaza, responde JSON, y
// descargar un archivo llamado «error» sería la peor forma de avisar.
export async function descargarArchivo(path, nombrePorOmision = "archivo.csv") {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, { method: "GET", credentials: "include" });
  } catch {
    throw new Error("Error de red");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // GOS-330 · LA FRASE ANTES QUE EL CÓDIGO, igual que en `request()`.
    //
    // Estaba al revés: `err.error` primero, que es una constante en mayúsculas
    // —CREDENCIAL_VENCIDA— donde debería ir la frase que explica qué hacer.
    // GOS-283 arregló el orden en `request()` y esta función hermana no lo
    // heredó: la regla escrita dos veces y arreglada una sola.
    const e = new Error(err.detail || err.error || "No se pudo descargar");
    e.status = res.status;
    throw e;
  }

  const disp = res.headers.get("content-disposition") || "";
  const m = /filename="([^"]+)"/.exec(disp);
  const nombre = m ? m[1] : nombrePorOmision;

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Sin esto el blob se queda en memoria hasta que se recarga la pestaña, y
    // un extracto de cincuenta mil filas no es pequeño.
    URL.revokeObjectURL(url);
  }
  return { ok: true, nombre };
}

export async function apiFetch(path, options = {}) {
  const { method = "GET", body, signal } = options;
  let payload = body;
  // Un `FormData` pasa tal cual: ni se interpreta como JSON ni se toca.
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    return request(method, path, body, signal);
  }
  if (typeof body === "string") {
    try { payload = JSON.parse(body); } catch { throw new Error("Solicitud inválida"); }
  }
  return request(method, path, payload, signal);
}

export const api = {
  // Auth
  login:          (username, password) => request("POST", "/auth/login", { username, password }),
  logout:         () => request("POST", "/auth/logout"),
  me:             () => request("GET", "/auth/me"),
  changePassword: (data) => request("POST", "/auth/change-password", data),
  forgotPassword: (email) => request("POST", "/auth/forgot-password", { email }),
  resetPassword:  (token, newPassword) => request("POST", "/auth/reset-password", { token, newPassword }),

  // Client portal
  getClientPortalProfile: (signal) => request("GET", "/client-portal/me", undefined, signal),
  updateClientContact: (data) => request("PATCH", "/client-portal/contact", data),
  getClientNameRequests: (signal) => request("GET", "/client-portal/name-change-requests", undefined, signal),
  createClientNameRequest: (data) => request("POST", "/client-portal/name-change-requests", data),
  // GOS-525 · Las operaciones del cliente y el expediente de cada una. El id
  // del cliente NO viaja: lo pone el servidor desde la sesión.
  getMisOperaciones: (signal) => request("GET", "/client-portal/operations", undefined, signal),
  getMiExpediente: (id, signal) => request("GET", `/client-portal/operations/${id}`, undefined, signal),
  // GOS-526 · Comunicaciones y solicitudes. Una sola bandeja: solicitud,
  // comunicación y alerta son el mismo hilo visto desde distintos lados.
  getMisHilos: (signal) => request("GET", "/client-portal/threads", undefined, signal),
  getMiHilo: (id, signal) => request("GET", `/client-portal/threads/${id}`, undefined, signal),
  abrirMiSolicitud: (data) => request("POST", "/client-portal/threads", data),
  responderMiHilo: (id, data) => request("POST", `/client-portal/threads/${id}/messages`, data),
  // GOS-526 · El lado de GLV de las mismas conversaciones. Se acotan por
  // EMPRESA y no por cliente: un funcionario es de una empresa, el cliente es
  // del grupo.
  getHilosDeClientes: (signal) => request("GET", "/client-reports/threads", undefined, signal),
  getHiloDeCliente: (id, signal) => request("GET", `/client-reports/threads/${id}`, undefined, signal),
  emitirComunicacion: (data) => request("POST", "/client-reports/threads", data),
  responderHiloDeCliente: (id, data) => request("POST", `/client-reports/threads/${id}/messages`, data),
  cerrarHiloDeCliente: (id) => request("PATCH", `/client-reports/threads/${id}/close`),

  // Documents
  getDocs:      (type) => request("GET", `/documents${type ? `?type=${type}` : ""}`),
  getDoc:       (id)   => request("GET", `/documents/${id}`),
  createDoc:    (data) => request("POST", "/documents", data),
  updateStatus: (id, status) => request("PATCH", `/documents/${id}/status`, { status }),
  deleteDoc:    (id) => request("DELETE", `/documents/${id}`),

  // Audit
  // GOS-158 · `accion` admite VARIAS separadas por coma, y el servidor las
  // busca todas en una consulta. Hace falta porque la misma acción quedó
  // anotada con dos nombres históricos —firmar es `FIRMA_REGISTRADA` por una
  // ruta y `SST_SIGN` por la otra—, y con un solo término ninguna búsqueda
  // traía las dos: quien auditaba las firmas veía la mitad del rastro.
  getAudit: (limit = 200, accion = "") => request("GET",
    `/audit?limit=${limit}${accion ? `&action=${encodeURIComponent(accion)}` : ""}`),

  // Users (legacy list)
  getUsers: () => request("GET", "/users"),
  // ─── GOS-349 · La pantalla de usuarios pasa de solo-leer a operar ──────────
  //
  // `puedoConUsuarios` lo calcula el SERVIDOR con la misma función que guarda
  // las rutas. Deducirlo del rol acá sería adivinar: con el eje aditivo, alguien
  // de nivel bajo con `SEGURIDAD_DE_ACCESOS` concedida sí puede dar de alta.
  puedoConUsuarios: ()       => request("GET",   "/admin/users/puedo"),
  crearUsuario:     (datos)  => request("POST",  "/admin/users", datos),
  activarUsuario:   (id, on) => request("PATCH", `/users/${id}/active`, { active: !!on }),
  eliminarUsuario:  (id)     => request("DELETE", `/admin/users/${id}`),

  // Profile
  getProfile:    () => request("GET", "/profile/me"),
  updateProfile: (data) => request("PUT", "/profile/me", data),

  // Images
  getImages:    () => request("GET", "/images"),
  updateImage:  (key, fileId) => request("PUT", `/images/${key}`, { fileId }),

  // Admin — user management (SUPER_ADMIN, CORPORATE_ADMIN)
  adminGetUsers:    ()          => request("GET",   "/admin/users"),
  adminCreateUser:  (data)      => request("POST",  "/admin/users", data),
  adminUpdateUser:  (id, data)  => request("PATCH", `/admin/users/${id}`, data),
  adminResetPwd:    (id, pwd)   => request("POST",  `/admin/users/${id}/reset-password`, { temporary_password: pwd }),
  adminGetRoles:    ()          => request("GET",   "/admin/roles"),
  adminDeleteUser:  (id)        => request("DELETE", `/admin/users/${id}`),

  // Clients
  getClients:   (type)   => request("GET",  `/clients${type ? `?type=${type}` : ""}`),
  getClient:    (id)     => request("GET",  `/clients/${id}`),
  createClient: (data)   => request("POST", "/clients", data),
  // GOS-63 · Defecto 51: buscar por NIT ANTES de dejar crear otro expediente.
  // No encontrarlo responde 200 con encontrado:false, no 404: es una respuesta
  // a la pregunta, no un error.
  clientePorNit: (taxId) => request("GET", `/clients/por-nit/${encodeURIComponent(taxId)}`),
  updateClient: (id, data) => request("PUT", `/clients/${id}`, data),

  // GOS Leads (KYC pipeline — Sprint 1.5)
  getLeads:            (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/clients/leads${q ? `?${q}` : ""}`); },
  // Módulos, cargos y accesos — /access/*
  getMyModules:        ()            => request("GET",   "/access/my-modules"),
  getAccessModules:    ()            => request("GET",   "/access/modules"),
  getAccessRoles:      ()            => request("GET",   "/access/roles"),
  getPositions:        ()            => request("GET",   "/access/positions"),
  // GOS-504 · Las áreas y sus módulos. «Cada área solo ve lo que se le asigna
  // y corresponde a su área.»
  getAreas:            ()            => request("GET",   "/access/areas"),
  setAreaModules:      (code, mods)  => request("PUT",   `/access/areas/${code}/modules`, { modules: mods }),
  setAreaScope:        (code, modo)  => request("PUT",   `/access/areas/${code}/scope`, { scope_mode: modo }),
  createPosition:      (data)        => request("POST",  "/access/positions", data),
  updatePosition:      (id, data)    => request("PATCH", `/access/positions/${id}`, data),
  deletePosition:      (id)          => request("DELETE",`/access/positions/${id}`),
  setPositionModules:  (id, modules) => request("PUT",   `/access/positions/${id}/modules`, { modules }),
  setRoleModules:      (role, modules) => request("PUT", `/access/roles/${role}/modules`, { modules }),
  getUserEffective:    (id)          => request("GET",   `/access/users/${id}/effective`),
  setUserModules:      (id, grant, revoke) => request("PUT", `/access/users/${id}/modules`, { grant, revoke }),
  setUserPosition:     (id, position_id, apply_default_role) =>
                         request("PATCH", `/access/users/${id}/position`, { position_id, apply_default_role }),

  // Reportes al cliente — /client-reports/*
  getReportCatalog:    (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/client-reports/catalog${q ? `?${q}` : ""}`); },
  getClientProfiles:   ()            => request("GET",  "/client-reports/profiles"),
  createClientProfile: (data)        => request("POST", "/client-reports/profiles", data),
  updateClientProfile: (id, data)    => request("PATCH",`/client-reports/profiles/${id}`, data),
  getProfileReports:   (id)          => request("GET",  `/client-reports/profiles/${id}/reports`),
  setProfileReports:   (id, body)    => request("PUT",  `/client-reports/profiles/${id}/reports`, body),
  getClientOperations: (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/client-reports/operations${q ? `?${q}` : ""}`); },
  getClientOperation:  (id)          => request("GET",  `/client-reports/operations/${id}`),
  createClientOperation:(data)       => request("POST", "/client-reports/operations", data),
  updateClientOperation:(id, data)   => request("PATCH",`/client-reports/operations/${id}`, data),
  addOperationDocument:(id, data)    => request("POST", `/client-reports/operations/${id}/documents`, data),
  setDocumentVisibility:(id, visible)=> request("PATCH",`/client-reports/documents/${id}/visibility`, { visible_to_client: visible }),
  createClientDelivery:(id, data)    => request("POST", `/client-reports/operations/${id}/deliveries`, data),
  getClientView:       (id)          => request("GET",  `/client-reports/operations/${id}/client-view`),

  // Operación portuaria — /port-ops/*
  // GOS-335 · El registro de los catálogos del puerto: qué campos tiene cada
  // uno y cuáles son obligatorios. La pantalla construye el formulario con esto
  // en vez de copiar la lista, que se desfasa el día que el servidor cambie un
  // obligatorio.
  listPortMasterDefs:  ()            => request("GET",  "/port-ops/masters"),
  getPortMasters:      (kind)        => request("GET",  `/port-ops/masters/${kind}`),
  createPortMaster:    (kind, data)  => request("POST", `/port-ops/masters/${kind}`, data),
  updatePortMaster:    (kind, id, d) => request("PATCH",`/port-ops/masters/${kind}/${id}`, d),
  getLoadingOrders:    (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/port-ops/loading-orders${q ? `?${q}` : ""}`); },
  createLoadingOrder:  (data)        => request("POST", "/port-ops/loading-orders", data),
  authorizeLoadingOrder:(id)         => request("POST", `/port-ops/loading-orders/${id}/authorize`),
  annulLoadingOrder:   (id, reason)  => request("POST", `/port-ops/loading-orders/${id}/annul`, { reason }),
  getTruckVisits:      (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/port-ops/visits${q ? `?${q}` : ""}`); },
  getTruckVisit:       (id)          => request("GET",  `/port-ops/visits/${id}`),
  createTruckVisit:    (data)        => request("POST", "/port-ops/visits", data),
  transitionVisit:     (id, to_state, note) => request("POST", `/port-ops/visits/${id}/transition`, { to_state, note }),
  getWeightTickets:    (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/port-ops/tickets${q ? `?${q}` : ""}`); },
  openWeightTicket:    (data)        => request("POST", "/port-ops/tickets", data),
  closeWeightTicket:   (id, data)    => request("POST", `/port-ops/tickets/${id}/close`, data),
  annulWeightTicket:   (id, reason)  => request("POST", `/port-ops/tickets/${id}/annul`, { reason }),
  createDispatchSheet: (data)        => request("POST", "/port-ops/dispatch-sheets", data),
  getDispatchSheets:   ()            => request("GET",  "/port-ops/dispatch-sheets"),
  createExitPass:      (data)        => request("POST", "/port-ops/exit-passes", data),
  getWarehouseMovements:(params = {})=> { const q = new URLSearchParams(params).toString(); return request("GET", `/port-ops/warehouse-movements${q ? `?${q}` : ""}`); },
  createWarehouseMovement:(data)     => request("POST", "/port-ops/warehouse-movements", data),
  getPortStock:        ()            => request("GET",  "/port-ops/stock"),
  getEquipmentOrders:  ()            => request("GET",  "/port-ops/equipment-orders"),
  createEquipmentOrder:(data)        => request("POST", "/port-ops/equipment-orders", data),
  closeEquipmentOrder: (id, data)    => request("POST", `/port-ops/equipment-orders/${id}/close`, data),
  addEquipmentDowntime:(id, data)    => request("POST", `/port-ops/equipment-orders/${id}/downtime`, data),
  getGangControls:     ()            => request("GET",  "/port-ops/gang-controls"),
  createGangControl:   (data)        => request("POST", "/port-ops/gang-controls", data),

  // Seguridad — funciones, segregación de funciones, dimensiones y auditoría
  getFunctions:        ()            => request("GET",  "/access/functions"),
  getPermissions:      ()            => request("GET",  "/access/permissions"),
  setPositionFunctions:(id, functions, reason, accept_risk) =>
                         request("PUT", `/access/positions/${id}/functions`, { functions, reason, accept_risk }),
  setUserFunctions:    (id, body)    => request("PUT",  `/access/users/${id}/functions`, body),
  getSodRisks:         ()            => request("GET",  "/access/sod/risks"),
  getSodViolations:    ()            => request("GET",  "/access/sod/violations"),
  runSodScan:          ()            => request("POST", "/access/sod/scan"),
  simulateSod:         (body)        => request("POST", "/access/sod/simulate", body),
  mitigateSodViolation:(id, body)    => request("POST", `/access/sod/violations/${id}/mitigate`, body),
  getDimensions:       ()            => request("GET",  "/access/dimensions"),
  setUserDimensions:   (id, dimensions) => request("PUT", `/access/users/${id}/dimensions`, { dimensions }),
  getPermissionAudit:  (limit = 200) => request("GET",  `/access/audit?limit=${limit}`),

  // GOS Quote Leads — /quotes/* (advanced pipeline: agent assignment, full columns)
  getQuoteLeads:          (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/quotes/leads${q ? `?${q}` : ""}`); },
  getQuoteLead:           (id)          => request("GET",   `/quotes/leads/${id}`),
  getQuoteAgents:         ()            => request("GET",   "/quotes/agents"),
  assignQuoteLead:        (id, agentId) => request("PATCH", `/quotes/leads/${id}/assign`, { agent_id: agentId }),
  retryQuoteAgentNotice:  (id)          => request("POST",  `/quotes/leads/${id}/notify-agent`),
  // Cotizacion public form leads — /cotizacion/* (simple pipeline: estado only)
  getCotizacionLeads:     (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/cotizacion/leads${q ? `?${q}` : ""}`); },
  updateCotizacionEstado: (id, estado)  => request("PATCH", `/cotizacion/leads/${id}/estado`, { estado }),
  getClientKycData:    (id)          => request("GET",   `/clients/${id}/kyc-data`),
  updateKycStatus:     (id, data)    => request("PATCH", `/clients/${id}/kyc-status`, data),
  archiveClient:       (id)          => request("PATCH", `/clients/${id}/archive`),
  deleteLead:          (id)          => request("DELETE", `/clients/${id}`),
  // GOS-469 · El informe de NIT repetido. La ruta existía desde GOS-63, está
  // probada, y NINGUNA pantalla la llamaba: ni siquiera había función acá.
  nitDuplicados:       ()            => request("GET",   "/clients/nit-duplicados"),
  updateLifecycle:     (id, data)    => request("PATCH", `/clients/${id}/lifecycle`, data),
  getLifecycleHistory: (id)          => request("GET",   `/clients/${id}/lifecycle-history`),

  // Client Documents (GOS-04)
  getClientDocuments:   (id)         => request("GET",    `/clients/${id}/documents`),
  deleteClientDocument: (id, docId)  => request("DELETE", `/clients/${id}/documents/${docId}`),
  getClientDocumentUrl: (id, docId)  => request("GET",    `/clients/${id}/documents/${docId}/url`),
  uploadClientDocument: (id, formData) => {
    return fetch(`${BASE}/clients/${id}/documents/upload`, {
      method: "POST",
      credentials: "include",
      body: formData,
    }).then(async r => {
      const json = await r.json();
      if (!r.ok) throw new Error(json.error || r.statusText);
      return json;
    });
  },

  // Operations
  getOperations:   (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/operations${q ? `?${q}` : ""}`);
  },
  getOperation:    (id)         => request("GET",   `/operations/${id}`),
  createOperation: (data)       => request("POST",  "/operations", data),
  updateOpStatus:  (id, status) => request("PATCH", `/operations/${id}/status`, { status }),

  // Finance (Phase 7)
  getFinanceSummary:   () => request("GET", "/finance/summary"),
  getFinanceInvoices:  () => request("GET", "/finance/invoices"),
  getFinanceByCountry: () => request("GET", "/finance/by-country"),

  // ─── GOS-57 · Documentos comerciales ───────────────────────────────────────
  //
  // Estos siete endpoints existían, estaban probados a fondo y NINGUNA pantalla
  // los llamaba: un motor de dinero completo -validación de línea, pesos,
  // monedas, emisión, anulación- al que no se podía llegar desde la aplicación.
  //
  // La lista de excepciones del detector de paneles lo excusaba diciendo que
  // «los documentos comerciales se crean desde el motor comercial, que es otro
  // panel», y era falso: `grep` de `commercial-document` sobre todo el frontend
  // daba cero.
  getCurrencies:        () => request("GET",  "/finance/currencies"),
  getLegalEntities:     () => request("GET",  "/finance/legal-entities"),
  createLegalEntity:    (d) => request("POST", "/finance/legal-entities", d),
  getCommercialDocs:    () => request("GET",  "/finance/commercial-documents"),
  getCommercialDoc:    (id) => request("GET",  `/finance/commercial-documents/${id}`),
  createCommercialDoc:  (d) => request("POST", "/finance/commercial-documents", d),
  issueCommercialDoc:  (id) => request("POST", `/finance/commercial-documents/${id}/issue`),
  cancelCommercialDoc: (id, reason) =>
    request("POST", `/finance/commercial-documents/${id}/cancel`, { reason }),

  // Tasks / Quality ISO (Phase 8)
  getTasks:   (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/tasks${q ? `?${q}` : ""}`);
  },
  createTask: (data)     => request("POST",   "/tasks", data),
  updateTask: (id, data) => request("PATCH",  `/tasks/${id}`, data),
  deleteTask: (id)       => request("DELETE", `/tasks/${id}`),

  // Price Center
  getPcCategories:       ()           => request("GET",    "/price-center/categories"),
  getPcProducts:         (params = {}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/price-center/products${q ? `?${q}` : ""}`); },
  getPcProduct:          (id)          => request("GET",    `/price-center/products/${id}`),
  getPcBreeds:           (species)     => request("GET",    `/price-center/breeds${species ? `?species=${species}` : ""}`),
  adminCreatePcProduct:    (data)       => request("POST",   "/price-center/products", data),
  adminUpdatePcProduct:    (id, data)   => request("PATCH",  `/price-center/products/${id}`, data),
  adminArchivePcProduct:   (id)         => request("DELETE", `/price-center/products/${id}`),
  adminRestorePcProduct:   (id)         => request("POST",   `/price-center/products/${id}/restore`),
  adminDuplicatePcProduct: (id)         => request("POST",   `/price-center/products/${id}/duplicate`),
  adminBulkPcProducts:     (data)       => request("POST",   "/price-center/products/bulk", data),
  getPcPriceHistory:       (id)         => request("GET",    `/price-center/products/${id}/price-history`),
  adminCreatePcCategory:   (data)       => request("POST",   "/price-center/categories", data),
  adminUpdatePcCategory:   (id, data)   => request("PATCH",  `/price-center/categories/${id}`, data),
  adminCreatePcBreed:      (data)       => request("POST",   "/price-center/breeds", data),

  // ─── Media Center ─────────────────────────────────────────────────────────────
  getMedia:            (params = {}, signal) => {
    const qs = new URLSearchParams(params).toString();
    return request("GET", `/media${qs ? "?" + qs : ""}`, undefined, signal);
  },
  getMediaItem:        (id) => request("GET", `/media/${id}`),
  uploadMedia:         (formData) => {
    return fetch(`${BASE}/media/upload`, {
      method: "POST",
      credentials: "include",
      body: formData,
    }).then(r => r.json());
  },
  updateMedia:         (id, data) => request("PATCH",  `/media/${id}`, data),
  deleteMedia:         (id)       => request("DELETE", `/media/${id}`),
  restoreMedia:        (id)       => request("POST",   `/media/${id}/restore`),
  archiveMedia:        (id)       => request("POST",   `/media/${id}/archive`),
  purgeMedia:          (id)       => request("DELETE", `/media/${id}/purge`),
  getMediaMatch:       (category, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request("GET", `/media/match/${category}${qs ? "?" + qs : ""}`);
  },
  getMediaCategories:   () => request("GET",  "/media/categories"),
  getR2Status:          () => request("GET",  "/media/r2-status"),
  pingR2:               () => request("GET",  "/media/r2-ping"),
  reconcileMedia:       () => request("POST", "/media/reconcile"),
  reconcileMediaStatus: () => request("GET",  "/media/reconcile/status"),
  bindMedia:            (params) => request("POST", "/media/bind", params),

  // ─── GOS-06J Catalogs ────────────────────────────────────────────────────────
  getCatalogCountries:       ()           => request("GET",  "/clients/catalog/countries"),
  getCatalogEntityTypes:     ()           => request("GET",  "/clients/catalog/entity-types"),
  getCatalogProducts:        ()           => request("GET",  "/clients/catalog/products"),
  getCatalogDocCategories:   ()           => request("GET",  "/clients/catalog/document-categories"),
  getCatalogDocTypes:        (params={})  => { const q = new URLSearchParams(params).toString(); return request("GET", `/clients/catalog/document-types${q?"?"+q:""}`); },
  createCatalogDocType:      (data)       => request("POST", "/clients/catalog/document-types", data),

  // ─── GOS-06J Country Intelligence ────────────────────────────────────────────
  getClientCountries:    (id)       => request("GET",    `/clients/${id}/countries`),
  addClientCountry:      (id, data) => request("POST",   `/clients/${id}/countries`, data),
  removeClientCountry:   (id, relId)=> request("DELETE", `/clients/${id}/countries/${relId}`),

  // ─── GOS-06J Entity Types ─────────────────────────────────────────────────────
  getClientEntityTypes:  (id)       => request("GET",    `/clients/${id}/entity-types`),
  addClientEntityType:   (id, data) => request("POST",   `/clients/${id}/entity-types`, data),
  removeClientEntityType:(id, relId)=> request("DELETE", `/clients/${id}/entity-types/${relId}`),

  // ─── GOS-06J Product Intelligence ────────────────────────────────────────────
  getClientProducts:     (id)       => request("GET",    `/clients/${id}/products`),
  addClientProduct:      (id, data) => request("POST",   `/clients/${id}/products`, data),
  removeClientProduct:   (id, relId)=> request("DELETE", `/clients/${id}/products/${relId}`),

  // ─── GOS-06J Timeline ────────────────────────────────────────────────────────
  getClientTimeline:     (id, params={}) => { const q = new URLSearchParams(params).toString(); return request("GET", `/clients/${id}/timeline${q?"?"+q:""}`); },
  addClientTimelineEvent:(id, data)      => request("POST", `/clients/${id}/timeline`, data),

  // ─── GOS-06J Relationships ────────────────────────────────────────────────────
  getClientRelationships:   (id)        => request("GET",    `/clients/${id}/relationships`),
  addClientRelationship:    (id, data)  => request("POST",   `/clients/${id}/relationships`, data),
  removeClientRelationship: (id, relId) => request("DELETE", `/clients/${id}/relationships/${relId}`),

  // ─── GOS-06J Notes ───────────────────────────────────────────────────────────
  getClientNotes:    (id)            => request("GET",    `/clients/${id}/notes`),
  addClientNote:     (id, data)      => request("POST",   `/clients/${id}/notes`, data),
  updateClientNote:  (id, nId, data) => request("PATCH",  `/clients/${id}/notes/${nId}`, data),
  deleteClientNote:  (id, nId)       => request("DELETE", `/clients/${id}/notes/${nId}`),

  // ─── Commercial Workspace ─────────────────────────────────────────────────────
  getCommercialMatrix:      (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/commercial/price-matrix${q?"?"+q:""}`); },
  createCommercialMatrix:   (data)      => request("POST",  "/commercial/price-matrix", data),
  // GOS-326 · Los tipos de operación y la evaluación del margen contra el tipo
  // elegido. El formulario de precios no podía elegir el tipo, así que el
  // servidor caía a VENTA_PRODUCTO y tres de los cuatro tipos quedaban con el
  // mínimo equivocado, en silencio.
  listOperationTerms:       ()          => request("GET",   "/operation-terms"),
  evaluarMargen:            (code, pct) => request("GET",
    `/operation-terms/${encodeURIComponent(code)}/evaluar-margen?margen=${encodeURIComponent(pct)}`),
  updateCommercialMatrix:   (id, data)  => request("PATCH", `/commercial/price-matrix/${id}`, data),
  getCommercialRules:       (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/commercial/rules${q?"?"+q:""}`); },
  createCommercialRule:     (data)      => request("POST",  "/commercial/rules", data),
  updateCommercialRule:     (id, data)  => request("PATCH", `/commercial/rules/${id}`, data),
  getCommercialQuotes:      (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/commercial/quotes${q?"?"+q:""}`); },
  getCommercialQuote:       (id)        => request("GET",   `/commercial/quotes/${id}`),
  createCommercialQuote:    (data)      => request("POST",  "/commercial/quotes", data),
  calculateCommercialQuote: (id)        => request("POST",  `/commercial/quotes/${id}/calculate`),
  submitCommercialQuote:    (id)        => request("POST",  `/commercial/quotes/${id}/submit`),
  approveCommercialQuote:   (id, data)  => request("POST",  `/commercial/quotes/${id}/approve`, data),
  rejectCommercialQuote:    (id, data)  => request("POST",  `/commercial/quotes/${id}/reject`, data),
  linkCommercialDocument:   (id, data)  => request("POST",  `/commercial/quotes/${id}/link-document`, data),

  // ─── Operations & Logistics ───────────────────────────────────────────────────
  getLogisticsProviders:    (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/operations-logistics/providers${q?"?"+q:""}`); },
  createLogisticsProvider:  (data)      => request("POST",  "/operations-logistics/providers", data),
  updateLogisticsProvider:  (id, data)  => request("PATCH", `/operations-logistics/providers/${id}`, data),
  getOpPorts:               ()          => request("GET",   "/operations-logistics/ports"),
  getLogisticsOps:          (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/operations-logistics${q?"?"+q:""}`); },
  getLogisticsOp:           (id)        => request("GET",   `/operations-logistics/${id}`),
  createLogisticsOp:        (data)      => request("POST",  "/operations-logistics", data),
  updateLogisticsOp:        (id, data)  => request("PATCH", `/operations-logistics/${id}`, data),
  changeLogisticsOpStatus:  (id, data)  => request("PATCH", `/operations-logistics/${id}/status`, data),
  upsertLogisticsVoyage:    (id, data)  => request("POST",  `/operations-logistics/${id}/voyage`, data),
  addLogisticsContainer:    (id, data)  => request("POST",  `/operations-logistics/${id}/containers`, data),
  updateLogisticsContainer: (id,cid,d)  => request("PATCH", `/operations-logistics/${id}/containers/${cid}`, d),
  addLogisticsMilestone:    (id, data)  => request("POST",  `/operations-logistics/${id}/milestones`, data),
  updateLogisticsMilestone: (id,mid,d)  => request("PATCH", `/operations-logistics/${id}/milestones/${mid}`, d),
  reportLogisticsIncident:  (id, data)  => request("POST",  `/operations-logistics/${id}/incidents`, data),
  updateLogisticsIncident:  (id,iid,d)  => request("PATCH", `/operations-logistics/${id}/incidents/${iid}`, d),
  assignLogisticsProvider:  (id, data)  => request("POST",  `/operations-logistics/${id}/assignments`, data),
  getLogisticsDashboard:    ()          => request("GET",   "/operations-logistics/dashboard/summary"),

  // ─── Vessel Charter & Chartering Core ─────────────────────────────────────
  // GOS-246 · Los catálogos del módulo salen del ESQUEMA de la base. La
  // pantalla no lleva su propia copia de los tipos de buque: la tenía, y cuando
  // el dueño pidió el buque ganadero el tipo quedó en la base sin forma de
  // elegirlo.
  getCharterCatalogs:      () => request("GET", "/vessel-charter/catalogs"),
  getVessels:              (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/vessel-charter/vessels${q?"?"+q:""}`); },
  getVessel:               (id)        => request("GET",   `/vessel-charter/vessels/${id}`),
  createVessel:            (data)      => request("POST",  "/vessel-charter/vessels", data),
  updateVessel:            (id, data)  => request("PATCH", `/vessel-charter/vessels/${id}`, data),
  getVesselDocuments:      (id)        => request("GET",   `/vessel-charter/vessels/${id}/documents`),
  addVesselDocument:       (id, data)  => request("POST",  `/vessel-charter/vessels/${id}/documents`, data),

  getCharterParties:       (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/vessel-charter/charter-parties${q?"?"+q:""}`); },
  createCharterParty:      (data)      => request("POST",  "/vessel-charter/charter-parties", data),
  updateCharterParty:      (id, data)  => request("PATCH", `/vessel-charter/charter-parties/${id}`, data),

  getFixtures:             (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/vessel-charter/fixtures${q?"?"+q:""}`); },
  getFixture:              (id)        => request("GET",   `/vessel-charter/fixtures/${id}`),
  createFixture:           (data)      => request("POST",  "/vessel-charter/fixtures", data),
  updateFixture:           (id, data)  => request("PATCH", `/vessel-charter/fixtures/${id}`, data),
  saveFixtureVersion:      (id, data)  => request("POST",  `/vessel-charter/fixtures/${id}/versions`, data),
  getFixtureFinancials:    (id)        => request("GET",   `/vessel-charter/fixtures/${id}/financials`),
  addFixtureFinancial:     (id, data)  => request("POST",  `/vessel-charter/fixtures/${id}/financials`, data),

  getVesselVoyages:        (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/vessel-charter/voyages${q?"?"+q:""}`); },
  getVesselVoyage:         (id)        => request("GET",   `/vessel-charter/voyages/${id}`),
  createVesselVoyage:      (data)      => request("POST",  "/vessel-charter/voyages", data),
  updateVesselVoyage:      (id, data)  => request("PATCH", `/vessel-charter/voyages/${id}`, data),
  addSof:                  (id, data)  => request("POST",  `/vessel-charter/voyages/${id}/sof`, data),
  getSof:                  (id)        => request("GET",   `/vessel-charter/voyages/${id}/sof`),
  addLaytimeEvent:         (id, data)  => request("POST",  `/vessel-charter/voyages/${id}/laytime-events`, data),
  getLaytimeEvents:        (id)        => request("GET",   `/vessel-charter/voyages/${id}/laytime-events`),
  calculateLaytime:        (id)        => request("POST",  `/vessel-charter/voyages/${id}/calculate-laytime`),

  getCharterAlerts:        (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/vessel-charter/alerts${q?"?"+q:""}`); },
  acknowledgeAlert:        (id)        => request("PATCH", `/vessel-charter/alerts/${id}/acknowledge`),
  getCharterDashboard:     ()          => request("GET",   "/vessel-charter/dashboard/summary"),

  // ─── Cargo Intelligence ───────────────────────────────────────────────────────
  getCargoEquipmentProfiles: ()               => request("GET",  "/cargo-intelligence/equipment-profiles"),
  getCargoTypes:             ()               => request("GET",  "/cargo-intelligence/cargo-types"),
  getCargoCalculations:      (p={})           => { const q=new URLSearchParams(p).toString(); return request("GET",`/cargo-intelligence/calculations${q?"?"+q:""}`); },
  getCargoCalculation:       (id)             => request("GET",  `/cargo-intelligence/calculations/${id}`),
  createCargoCalculation:    (data)           => request("POST", "/cargo-intelligence/calculations", data),
  updateCargoCalculation:    (id, data)       => request("PUT",  `/cargo-intelligence/calculations/${id}`, data),
  computeCargoCalculation:   (id)             => request("POST", `/cargo-intelligence/calculations/${id}/compute`),
  confirmCargoCalculation:   (id)             => request("POST", `/cargo-intelligence/calculations/${id}/confirm`),
  newCargoVersion:           (id)             => request("POST", `/cargo-intelligence/calculations/${id}/new-version`),
  getCargoCalculationPlacements: (id)         => request("GET",  `/cargo-intelligence/calculations/${id}/placements`),

  // ─── Visual Evidence ────────────────────────────────────────────────────────
  getObservationZones:      (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/visual-evidence/zones${q?"?"+q:""}`); },
  createObservationZone:    (data)      => request("POST",  "/visual-evidence/zones", data),
  updateObservationZone:    (id, data)  => request("PATCH", `/visual-evidence/zones/${id}`, data),
  getEvidenceList:          (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/visual-evidence${q?"?"+q:""}`); },
  getEvidence:              (id)        => request("GET",   `/visual-evidence/${id}`),
  createEvidence:           (data)      => request("POST",  "/visual-evidence", data),
  reviewEvidence:           (id, data)  => request("PATCH", `/visual-evidence/${id}/review`, data),
  getCountEvents:           (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/visual-evidence/count-events${q?"?"+q:""}`); },
  getCountEvent:            (id)        => request("GET",   `/visual-evidence/count-events/${id}`),
  createCountEvent:         (data)      => request("POST",  "/visual-evidence/count-events", data),
  reviewCountEvent:         (id, data)  => request("POST",  `/visual-evidence/count-events/${id}/review`, data),
  linkEvidenceToCount:      (id, data)  => request("POST",  `/visual-evidence/count-events/${id}/link-evidence`, data),
  getDiscrepancies:         (params={}) => { const q=new URLSearchParams(params).toString(); return request("GET", `/visual-evidence/discrepancies${q?"?"+q:""}`); },
  resolveDiscrepancy:       (id, data)  => request("PATCH", `/visual-evidence/discrepancies/${id}/resolve`, data),
  getVeAiProviders:         ()          => request("GET",   "/visual-evidence/ai-providers"),
  getEvidenceDashboard:     ()          => request("GET",   "/visual-evidence/dashboard/summary"),
};
