const express = require("express");
const db = require("../db/database");
const { bitacora, guard, cifrasDelCuerpo } = require("./_helpers"); // GOS-47 · escritor único de la bitácora
const fecha = require("../utils/fechaLocal");
const { authenticate } = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL, DIRECTORS } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { sendDocumentEmail } = require("../utils/email");
const pii = require("../utils/piiCrypto");
const { genId } = require("../utils/docId");
const tenant = require("../services/tenantScope");

const router = express.Router();
router.use(authenticate);

// ─── Document status whitelist + valid transitions ────────────────────────────
const ALLOWED_DOC_STATUSES = new Set([
  "Emitido", "Pendiente", "Firmado", "Activo", "Rechazado", "Cancelado", "Archivado",
]);
const DOC_STATUS_TRANSITIONS = {
  "Emitido":   ["Pendiente", "Firmado", "Rechazado", "Cancelado"],
  "Pendiente": ["Firmado", "Rechazado", "Cancelado"],
  "Firmado":   ["Activo", "Cancelado"],
  "Activo":    ["Cancelado"],
  "Rechazado": [],
  "Cancelado": [],
  "Archivado": [],
};

/**
 * Access control:
 * - Directors/managers (level >= 70): any document
 * - AGENTE/lower staff: own documents (agent = username)
 * - CLIENT/SUPPLIER: only documents linked to their linked_client_id
 */
// ─── GOS-232 · EL ALCANCE DE EMPRESA DEL DOCUMENTO COMERCIAL ────────────────
//
// `documents` no tenía columna de empresa, así que no había con qué filtrar:
// cualquier director de cualquier empresa del grupo abría el documento de otra
// por su número, con su cliente, su destino y su valor total.
//
// EL RANGO NO ES LA FRONTERA, otra vez: `canAccessDoc` devolvía «sí» a todo
// nivel 70 o más sin mirar la empresa. El nivel dice cuánto alcanza alguien
// DENTRO de su empresa; la empresa dice hasta dónde llega.
//
// LAS FILAS SIN EMPRESA NO SE ESCONDEN. Un filtro estricto las haría
// desaparecer de todas las listas y eso rompe lo que funciona: alguien buscaría
// un documento que existe y concluiría que se perdió. Se ven, se marcan y se
// cuentan — y las nuevas nacen con su empresa, así que el hueco solo encoge.
//
// Falla cerrado: un usuario cuya empresa no se resuelve está mal configurado.
function filtroDeEmpresa(req) {
  const f = tenant.filterFor(req.user, {});
  if (!f.ok) return { ok: false, error: f.error, detail: f.detail };
  const cruza = (f.sql || "1=1") === "1=1" ? 1 : 0;
  return { ok: true, cruza, idEmpresa: cruza ? null : f.args[0],
    // El nombre de la columna queda A LA VISTA en el texto de la consulta, que
    // es lo que la detectora de fugas puede leer. Y el `IS NULL` es la
    // decisión escrita arriba: lo no atribuido se ve.
    sql: "(? = 1 OR organization_id = ? OR organization_id IS NULL)",
    params: [cruza, cruza ? null : f.args[0]] };
}

// La empresa a la que pertenece un documento nuevo: la de quien lo emite. Un
// operador de plataforma —que cruza empresas— tiene que decir en cuál, porque
// escribirle la suya metería el documento en una empresa que estaba mirando de
// paso.
function empresaDelActor(req) {
  const s = tenant.scope(req.user);
  if (!s.ok) return null;
  if (s.crossOrg) {
    const pedida = Number(req.body?.organization_id);
    return Number.isInteger(pedida) && pedida > 0 ? pedida : (s.organizationId ?? null);
  }
  return s.organizationId ?? null;
}

function esDeOtraEmpresa(doc, req) {
  const f = filtroDeEmpresa(req);
  if (!f.ok) return true;
  if (f.cruza) return false;
  if (doc.organization_id == null) return false;   // no atribuido: no se esconde
  return doc.organization_id !== f.idEmpresa;
}

function canAccessDoc(doc, user) {
  if ((ROLE_LEVEL[user.role] || 0) >= 70) return true;
  if (user.role === "CLIENT" || user.role === "SUPPLIER") {
    return user.linked_client_id != null && doc.client_id === user.linked_client_id;
  }
  return doc.agent === user.username;
}

// ─── Authoritative price table (single source of truth — same as PRICE_TABLE) ─
const PRICE_TABLE = {
  "UAE":                   { port: "Jebel Ali / Port Rashid, Dubai",   price: 5.70, transit: "25–28" },
  "Saudi Arabia (East)":   { port: "Port of Dammam",                   price: 5.80, transit: "27–30" },
  "Saudi Arabia (West)":   { port: "Port of Jeddah",                   price: 5.85, transit: "29–32" },
  "Türkiye (South)":       { port: "Port of Mersin",                   price: 5.95, transit: "20–24" },
  "Türkiye (Northwest)":   { port: "Port of Derince / Istanbul",       price: 6.00, transit: "22–26" },
  "China":                 { port: "Port of Shanghai / Tianjin",       price: 5.65, transit: "32–38" },
};

function lookupDestInfo(destination) {
  if (!destination) return {};
  if (PRICE_TABLE[destination]) return PRICE_TABLE[destination];
  const d = destination.toLowerCase();
  if (d.includes("arab emirate") || d.includes("uae") || d.includes("dubai") || d.includes("abu dhabi")) return PRICE_TABLE["UAE"];
  if (d.includes("saudi") && (d.includes("east") || d.includes("dammam"))) return PRICE_TABLE["Saudi Arabia (East)"];
  if (d.includes("saudi") && (d.includes("west") || d.includes("jeddah"))) return PRICE_TABLE["Saudi Arabia (West)"];
  if (d.includes("saudi")) return PRICE_TABLE["Saudi Arabia (East)"];
  if (d.includes("china")) return PRICE_TABLE["China"];
  if (d.includes("turk") || d.includes("türk")) return PRICE_TABLE["Türkiye (South)"];
  return {};
}

/**
 * Look up authoritative price from pc_products by product name/slug.
 * Returns null if product not found.
 */
function lookupProductPrice(productName) {
  if (!productName) return null;
  try {
    const row = db.prepare(
      "SELECT cif_price, fob_price FROM pc_products WHERE LOWER(name_es) = LOWER(?) OR LOWER(commercial_name) = LOWER(?) LIMIT 1"
    ).get(productName, productName);
    return row ? (row.cif_price || row.fob_price || null) : null;
  } catch { return null; }
}

function parseCommercialData(value) {
  if (!value) return null;
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function toRow(d) {
  return {
    id: d.id,
    type: d.type,
    status: d.status,
    client: d.client,
    clientId: d.client_id,
    clientCountry: d.client_country,
    clientRepresentative: d.client_representative,
    clientEmail: d.client_email,
    clientPhone: d.client_phone,
    agent: d.agent,
    date: d.date,
    destination: d.destination,
    product: d.product,
    headcount: d.headcount,
    avgWeight: d.avg_weight,
    pricePerKg: d.price_per_kg,
    origin: d.origin,
    totalValue: d.total_value,
    paymentMethod: d.payment_method,
    exporter: d.exporter,
    domain: d.domain,
    gaccNote: d.gacc_note,
    parentId: d.parent_id,
    observations: d.observations,
    createdAt: d.created_at,
    paymentOption: d.payment_option,
    docTrigger: d.doc_trigger,
    hasGuarantee: d.has_guarantee,
    guaranteeType: d.guarantee_type,
    guaranteeBank: d.guarantee_bank,
    validityDays: d.validity_days || 15,
    customProductName: d.custom_product_name,
    customProductDesc: d.custom_product_desc,
    customUnit: d.custom_unit,
    fcoConfirmed: d.fco_confirmed,
    clientIdDocB64: pii.isConfigured() ? pii.decrypt(d.client_id_doc_b64) : d.client_id_doc_b64,
    productCategory: d.product_category,
    lang: d.lang,
    commercialData: parseCommercialData(d.commercial_data),
    // GOS-232 · Lo no atribuido se VE marcado. Esconderlo rompería lo que
    // funciona; no marcarlo haría que el hueco deje de verse y nunca se cierre.
    sin_empresa: d.organization_id == null,
  };
}

// GET /documents
router.get("/", (req, res) => {
  const { type } = req.query;
  const level = ROLE_LEVEL[req.user.role] || 0;
  const isClient = req.user.role === "CLIENT" || req.user.role === "SUPPLIER";

  const emp = filtroDeEmpresa(req);
  if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });

  let rows;
  if (isClient) {
    // CLIENT/SUPPLIER: only documents linked to their client record
    const cid = req.user.linked_client_id;
    if (!cid) return res.json([]);
    const sql = type
      ? `SELECT * FROM documents WHERE client_id = ? AND type = ? AND (deleted = 0 OR deleted IS NULL) AND ${emp.sql} ORDER BY date DESC`
      : `SELECT * FROM documents WHERE client_id = ? AND (deleted = 0 OR deleted IS NULL) AND ${emp.sql} ORDER BY date DESC`;
    rows = type ? db.prepare(sql).all(cid, type, ...emp.params)
                : db.prepare(sql).all(cid, ...emp.params);
  } else if (level < 70) {
    // AGENTE / restricted staff: own documents by agent username
    const sql = type
      ? `SELECT * FROM documents WHERE agent = ? AND type = ? AND (deleted = 0 OR deleted IS NULL) AND ${emp.sql} ORDER BY date DESC`
      : `SELECT * FROM documents WHERE agent = ? AND (deleted = 0 OR deleted IS NULL) AND ${emp.sql} ORDER BY date DESC`;
    rows = type ? db.prepare(sql).all(req.user.username, type, ...emp.params)
                : db.prepare(sql).all(req.user.username, ...emp.params);
  } else {
    // Directors and above: all documents
    const sql = type
      ? `SELECT * FROM documents WHERE type = ? AND (deleted = 0 OR deleted IS NULL) AND ${emp.sql} ORDER BY date DESC`
      : `SELECT * FROM documents WHERE (deleted = 0 OR deleted IS NULL) AND ${emp.sql} ORDER BY date DESC`;
    rows = type ? db.prepare(sql).all(type, ...emp.params) : db.prepare(sql).all(...emp.params);
  }
  res.json(rows.map(toRow));
});

// GET /documents/:id
router.get("/:id", (req, res) => {
  const emp = filtroDeEmpresa(req);
  if (!emp.ok) return res.status(403).json({ error: emp.error, detail: emp.detail });
  const doc = db.prepare(`SELECT * FROM documents
    WHERE id = ? AND ${emp.sql}`).get(req.params.id, ...emp.params);
  // 404 y no 403 para lo ajeno: la diferencia entre «existe pero no es suyo» y
  // «no existe» ya dice que existe, y con el número en la mano, de quién es.
  if (!doc) return res.status(404).json({ error: "Documento no encontrado" });
  if (!canAccessDoc(doc, req.user)) {
    return res.status(403).json({ error: "Acceso denegado" });
  }
  res.json(toRow(doc));
});

// POST /documents
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// Este router sirve SCO, FCO y SPA —los tres declaran /documents— y el
// permiso se declara bajo `sco`, que es donde ya estaba. No se renombro
// ningun codigo de modulo: estan referenciados por texto en permissions,
// position_modules, role_modules y user_modules.
// 
// Cambiar el estado de un documento comercial quedo en APROBAR: el nivel
// 75 que ya pedia dice que es una decision, no una edicion.
const crearDoc = requirePermOrLevel("sco", "CREAR", 40);
const cambiarEstado = requirePermOrLevel("sco", "APROBAR", 75);
const anularDoc = requirePermOrLevel("sco", "ANULAR", 40);

// ─── GOS-229 · EL MANEJADOR ASÍNCRONO SIN RED ───────────────────────────────
//
// Este manejador es `async` y no tenía envoltura de error. En Express, un throw
// dentro de un manejador asíncrono NO produce un 500: produce un rechazo que
// nadie atiende, y **la petición queda colgada para siempre**. El cliente gira
// y la persona no recibe ni el documento ni un error.
//
// Eso es lo que escondió los otros dos defectos de este ciclo: la columna
// `currency` que no existía y la serie sin reconciliar hacían fallar la
// inserción, y en vez de un 500 que alguien habría reportado, la pantalla se
// quedaba esperando. Un defecto que no responde es más difícil de encontrar que
// uno que grita.
//
// `guard` es el envoltorio que el resto de los enrutadores ya usa.
router.post("/", crearDoc, guard(async (req, res) => {
  const {
    type, client, clientCountry, clientRepresentative,
    clientEmail, clientPhone, destination, product,
    headcount, avgWeight, origin, paymentMethod,
    observations, parentId,
    payment_option, doc_trigger, has_guarantee, guarantee_type, guarantee_bank,
    validity_days, custom_product_name, custom_product_desc, custom_unit,
    fco_confirmed, client_id_doc_b64,
    commercial_data,
    // client_id may be provided explicitly when agent selects from client list
    client_id: clientIdParam,
  } = req.body;

  const cdData = (typeof commercial_data === "string")
    ? (() => { try { return JSON.parse(commercial_data); } catch { return {}; } })()
    : (commercial_data || {});
  const cdRow0 = cdData?.rows?.[0] || {};
  const requestedCurrency = String(
    req.body?.currency || cdData?.currency || cdRow0?.currency || cdRow0?.pricing?.currency || "USD"
  ).trim().toUpperCase();
  const currency = /^[A-Z]{3}$/.test(requestedCurrency) ? requestedCurrency : "USD";

  const effectiveProduct     = product || cdRow0.category || cdData.category || null;
  const effectiveDestination = destination || cdData.destination || null;

  if (!type || !client || !effectiveProduct || !effectiveDestination) {
    return res.status(400).json({ error: "Faltan campos obligatorios: type, client, product/commercial_data, destination" });
  }
  if (!["SCO", "FCO", "SPA"].includes(type)) {
    return res.status(400).json({ error: "Tipo inválido" });
  }
  if (type === "SPA" && (ROLE_LEVEL[req.user.role] || 0) < 75) {
    return res.status(403).json({ error: "Solo DIRECTOR o superior puede crear SPA" });
  }

  // ─── Resolve client_id ──────────────────────────────────────────────────────
  // Use explicitly passed client_id, or look up by clientEmail, or by company name.
  let resolvedClientId = clientIdParam ? parseInt(clientIdParam, 10) : null;
  if (!resolvedClientId && clientEmail) {
    const cl = db.prepare("SELECT id FROM clients WHERE email = ? AND active = 1 LIMIT 1").get(clientEmail);
    if (cl) resolvedClientId = cl.id;
  }
  if (!resolvedClientId) {
    const cl = db.prepare("SELECT id FROM clients WHERE (name = ? OR company = ?) AND active = 1 LIMIT 1").get(client, client);
    if (cl) resolvedClientId = cl.id;
  }

  // ─── Backend price recalculation — never trust commercial_data totals ───────
  const isChina = effectiveDestination.toLowerCase().includes("china");
  const exporter = isChina ? "GLV Services SAS (Colombia)" : "GLV Global Food Services LLC (Miami, FL)";
  const domain   = isChina ? "glvservicesexp.com" : "glvglobalfoodservices.com";
  const gaccNote = isChina ? "GACC No. YA11000PDY110K805" : null;
  const effectiveOrigin = isChina ? "Colombia" : (origin || "Brazil");

  const destInfo = lookupDestInfo(effectiveDestination);

  // Price hierarchy: PRICE_TABLE (authoritative) → pc_products catalog → null
  const catalogPrice = lookupProductPrice(effectiveProduct || custom_product_name);
  const pricePerKg   = destInfo.price ?? catalogPrice ?? null;

  // Quantity from explicit params only — never from commercial_data.summary
  // ─── GOS-246 · LAS DOS CIFRAS QUE DECIDEN EL VALOR DEL CONTRATO ───────────
  //
  // `parseFloat` NO protege de nada acá: `parseFloat("1.500")` es 1,5. Y de
  // estas dos sale todo lo demás:
  //
  //   totalKg    = cabezas × peso promedio
  //   totalValue = totalKg × precio por kilo
  //
  // Así que un ganado de 1.500 cabezas tecleado «1.500» convierte una oferta
  // de ciento ochenta mil dólares en ciento ochenta. Y el precio por kilo NO
  // viene del cuerpo —sale del catálogo, y eso está bien—, así que el error
  // entra solo por estas dos y se multiplica en el total.
  //
  // Se niega a adivinar en vez de elegir una lectura: el documento comercial es
  // lo que el cliente firma.
  // Los nombres son los que esta ruta usa en su cuerpo (`avgWeight`); el
  // middleware de GOS-121 ya acepta las dos convenciones, así que quien mande
  // `avg_weight` también queda validado.
  const numD = cifrasDelCuerpo(req.body, { headcount: {}, avgWeight: {} });
  if (!numD.ok) return res.status(400).json(numD.error);

  const effectiveAvgWeight  = numD.vals.avgWeight
    ?? (parseFloat(cdRow0.specs?.avgWeight || cdRow0.avgWeight || 0) || null);
  const effectiveHeadcount  = numD.vals.headcount
    ?? (parseFloat(cdRow0.specs?.headCount || cdRow0.quantity || 0) || null);
  const totalKg             = (effectiveHeadcount || 0) * (effectiveAvgWeight || 0);

  // Recalculate total from authoritative price. Do NOT use commercial_data.summary.contractValue.
  const totalValue = (totalKg > 0 && pricePerKg != null) ? totalKg * pricePerKg : null;

  const id     = genId(type, db);
  const status = type === "SPA" ? "Activo" : "Emitido";
  // GOS-246 · La fecha del documento sale del día de la OPERACIÓN, no del reloj
  // del proceso. En UTC, desde las 19:00 de Bogotá, el documento nacía fechado
  // MAÑANA: una oferta comercial con fecha futura, y el consecutivo del día ya
  // gastado. Es el mismo defecto de reloj que el sistema cerró en la
  // facturación y en el fletamento.
  const date   = fecha.hoy();

  // GOS-31 · Si viene la cédula escaneada y no hay clave de cifrado en

  // producción, no se guarda. Guardar el documento de identidad de una

  // persona en claro no se puede deshacer; que el formulario no funcione

  // se arregla con una variable de entorno.

  if (client_id_doc_b64 && pii.bloqueaSinCifrado(res, "la cédula escaneada")) return;


  db.prepare(`
    INSERT INTO documents
      (id, type, status, client, client_id, client_country, client_representative, client_email, client_phone,
       agent, date, destination, product, headcount, avg_weight, price_per_kg, origin,
       total_value, currency, payment_method, exporter, domain, gacc_note, parent_id, observations,
       payment_option, doc_trigger, has_guarantee, guarantee_type, guarantee_bank,
       validity_days, custom_product_name, custom_product_desc, custom_unit,
       fco_confirmed, client_id_doc_b64, commercial_data, organization_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    id, type, status, client, resolvedClientId || null,
    clientCountry || null, clientRepresentative || null,
    clientEmail || null, clientPhone || null,
    req.user.username, date, effectiveDestination, effectiveProduct,
    effectiveHeadcount, effectiveAvgWeight, pricePerKg,
    effectiveOrigin, totalValue, currency, paymentMethod || null,
    exporter, domain, gaccNote, parentId || null, observations || null,
    payment_option || null, doc_trigger || null, has_guarantee ? 1 : 0,
    guarantee_type || null, guarantee_bank || null,
    parseInt(validity_days) || 15,
    custom_product_name || null, custom_product_desc || null, custom_unit || null,
    fco_confirmed ? 1 : 0,
    // GOS-31 · `client_id_doc_b64` es la CÉDULA ESCANEADA del representante.
    // Sin clave de cifrado se guardaba en texto plano, y la guarda que las
    // otras rutas tienen faltaba acá. El bloqueo está arriba, antes de
    // insertar, y solo se activa si de verdad viene un documento: negar la
    // creación de todo documento comercial por una variable de entorno sería
    // peor que el defecto.
    (client_id_doc_b64 && pii.isConfigured()) ? pii.encrypt(client_id_doc_b64) : (client_id_doc_b64 || null),
    commercial_data ? JSON.stringify(commercial_data) : null,
    // GOS-232 · La empresa se ESTAMPA al crear. Un documento que nace sin
    // dueño no se puede acotar después, y es lo que dejó la tabla entera
    // abierta: la columna no existía, así que ninguna fila sabía de quién era.
    empresaDelActor(req)
  );

  bitacora(req, { action: `${type} generado`, username: req.user.username, docId: id, ip: req.ip });

  // La fila es propia por construcción —se acaba de insertar con la empresa del
  // actor— y el filtro va igual: una consulta abierta en medio de un archivo
  // acotado es la que alguien copia para otra cosa.
  const empN = filtroDeEmpresa(req);
  const newDoc = toRow(db.prepare(`SELECT * FROM documents
    WHERE id = ? AND ${empN.ok ? empN.sql : "organization_id IS NULL"}`)
    .get(id, ...(empN.ok ? empN.params : [])));

  sendDocumentEmail(newDoc, req.user).catch(err =>
    console.error("[email] Error enviando notificación:", err.message)
  );

  res.status(201).json(newDoc);
}));

// PATCH /documents/:id/status — DIRECTOR+ (level 75) only
router.patch("/:id/status", cambiarEstado, (req, res) => {
  const { status } = req.body;
  if (!status || typeof status !== "string") {
    return res.status(400).json({ error: "status requerido" });
  }
  if (!ALLOWED_DOC_STATUSES.has(status)) {
    return res.status(400).json({
      error: `Estado inválido: "${status}". Estados permitidos: ${[...ALLOWED_DOC_STATUSES].join(", ")}`,
    });
  }

  // GOS-232 · Acá la fuga era PEOR que leer: sin filtro de empresa, una empresa
  // del grupo podía cambiarle el estado al documento de otra —firmarlo,
  // anularlo— sobre un negocio que no es suyo.
  const empE = filtroDeEmpresa(req);
  if (!empE.ok) return res.status(403).json({ error: empE.error, detail: empE.detail });
  const doc = db.prepare(`SELECT * FROM documents
    WHERE id = ? AND ${empE.sql}`).get(req.params.id, ...empE.params);
  if (!doc) return res.status(404).json({ error: "Documento no encontrado" });

  const current = doc.status || "Emitido";
  const allowed = DOC_STATUS_TRANSITIONS[current] || [];

  if (req.user.role !== "SUPER_ADMIN" && !allowed.includes(status)) {
    return res.status(400).json({
      error: `Transición inválida: "${current}" → "${status}". Transiciones permitidas: ${allowed.join(", ") || "(ninguna — estado terminal)"}`,
    });
  }

  // La escritura deriva su propio filtro y no se apoya en la lectura de arriba:
  // la guarda vecina se borra en un refactor y el UPDATE queda abierto.
  const cambio = db.prepare(`UPDATE documents SET status = ?
    WHERE id = ? AND ${empE.sql}`).run(status, req.params.id, ...empE.params);
  if (!cambio.changes) return res.status(404).json({ error: "Documento no encontrado" });
  bitacora(req, {
    action: `doc_status: ${current} → ${status}`,
    username: req.user.username,
    docId: req.params.id,
    ip: req.ip
  });

  res.json(toRow(db.prepare(`SELECT * FROM documents
    WHERE id = ? AND ${empE.sql}`).get(req.params.id, ...empE.params)));
});

// DELETE /documents/:id — soft delete
router.delete("/:id", anularDoc, (req, res) => {
  const empD = filtroDeEmpresa(req);
  if (!empD.ok) return res.status(403).json({ error: empD.error, detail: empD.detail });
  const doc = db.prepare(`SELECT * FROM documents
    WHERE id = ? AND ${empD.sql}`).get(req.params.id, ...empD.params);
  if (!doc) return res.status(404).json({ error: "Documento no encontrado" });
  if (doc.deleted) return res.status(410).json({ error: "Documento ya eliminado" });

  const isAdmin = (ROLE_LEVEL[req.user.role] || 0) >= 70;
  const isOwner = doc.agent === req.user.username;

  if (!isAdmin && !isOwner) {
    return res.status(403).json({ error: "Acceso denegado" });
  }
  if (!isAdmin && !["Emitido", "Pendiente"].includes(doc.status)) {
    return res.status(403).json({ error: "Solo puede eliminar documentos en estado Emitido o Pendiente" });
  }

  const borrado = db.prepare(`UPDATE documents
    SET deleted = 1, deleted_at = datetime('now'), deleted_by = ?
    WHERE id = ? AND ${empD.sql}`)
    .run(req.user.username, req.params.id, ...empD.params);
  if (!borrado.changes) return res.status(404).json({ error: "Documento no encontrado" });
  bitacora(req, {
    action: `eliminado (soft delete)`,
    username: req.user.username,
    docId: req.params.id,
    ip: req.ip
  });

  res.json({ ok: true, id: req.params.id });
});

module.exports = router;
