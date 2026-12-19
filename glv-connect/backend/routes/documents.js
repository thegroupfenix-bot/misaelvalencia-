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
const spaLegal = require("../services/spaLegal");
const spaEntregas = require("../services/spaEntregas");
const spaExcesos = require("../services/spaExcesos");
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
// ─── GOS-339 · LA GUARDIA MIRA EL TIPO DEL DOCUMENTO ────────────────────────
//
// Las tres guardias de escritura pedían `sco`.<acción> para CUALQUIER tipo, y
// el tipo viaja en el cuerpo de la petición. `sco`, `fco` y `spa` son tres
// módulos registrados, cada uno con sus seis permisos —VER, CREAR, EDITAR,
// APROBAR, ANULAR, EXPORTAR—, así que el sistema ofrece una llave por tipo y
// la cerradura era siempre la misma.
//
// Las dos direcciones del defecto, y la segunda es la grave:
//
//   1 · `fco.CREAR` y `spa.CREAR` NO HACÍAN NADA. Quien los concedía creía que
//       habilitaba la confirmación de venta, y el servidor seguía pidiendo
//       `sco.CREAR`. Una llave que no abre nada es peor que no tenerla: quien
//       la recibe cree que puede, y quien la concede cree que concedió.
//
//   2 · `sco.CREAR` CREABA LOS TRES. Con la confirmación de pedido concedida
//       se podía emitir un FCO —confirmación de venta en firme— y un SPA
//       —el contrato—, que nadie le concedió. Es exactamente el salto de un
//       área a otra que la auditoría ilógica busca: la llave de la puerta
//       chica abría las tres.
//
// Lo que NO se afloja: el SPA conserva además su piso de nivel 75, que ya
// estaba. Las dos puertas conviven —el eje aditivo y el nivel— y quitar una
// porque la otra existe es lo que convirtió esto en un defecto.
const MODULO_DE_TIPO = { SCO: "sco", FCO: "fco", SPA: "spa" };

// El tipo de un documento que ya existe se lee de la BASE y no del cuerpo: si
// viniera del cliente, cualquiera podría declarar «este es un SCO» para que le
// pidieran la llave que sí tiene. Va acotado por empresa, porque el id llega en
// la URL.
// Devuelve `NO_ESTA` cuando no hay fila: eso NO es «un tipo que no sé
// clasificar», es «no existe o no es de esta empresa», y se responde 404 igual
// que lo haría el manejador. Confundir los dos casos hacía que el documento de
// otra empresa contestara 400 en vez de 404 —lo cazaron las tres pruebas de
// aislamiento de documentos—, y un 400 ahí es peor que inútil: dice «tu
// petición está mal formada» sobre una petición bien formada contra un
// documento ajeno, y de paso la distingue de una contra un id inexistente.
const NO_ESTA = Symbol("documento no encontrado");

function tipoGuardado(req) {
  const emp = filtroDeEmpresa(req);
  if (!emp.ok) return NO_ESTA;
  // El id va TAL CUAL y no por `Number()`. El de un documento comercial es
  // TEXTO —`SCO-GLV-2026-003`, el consecutivo con su empresa y su año— y
  // `Number("SCO-GLV-2026-003")` es NaN, así que la consulta no encontraba
  // NINGÚN documento y la guardia respondía 404 sobre los propios. Lo cazó la
  // prueba de aislamiento de documentos al exigir que la dueña SÍ pueda tocar
  // el suyo: «acotar no es apagar».
  const row = db.prepare(
    `SELECT type FROM documents WHERE id = ? AND ${emp.sql}`)
    .get(req.params.id, ...emp.params);
  return row ? row.type : NO_ESTA;
}

// Fabrica una guardia que decide el módulo EN LA PETICIÓN, no al cargar el
// archivo. `legacy` es el piso de nivel que cada acción ya tenía y se conserva.
//
// ─── POR QUÉ LAS TRES GUARDIAS SE FABRICAN CON EL NOMBRE LITERAL ────────────
//
// La primera versión llamaba `requirePermOrLevel(modulo, action, legacy)` con
// el módulo en una VARIABLE, dentro del manejador. Funcionaba, y dejaba ciegas
// a las detectoras del repositorio: `funciones-que-abren-algo` recolecta los
// permisos exigidos leyendo el TEXTO de las rutas, y un nombre que solo existe
// en tiempo de petición no aparece en ningún texto.
//
// Es la segunda vez en el día que una detectora se queda ciega ante algo que
// escribí yo —la otra fue la de fugas ante un `LEFT JOIN`—, y acá sí se puede
// arreglar sin ensanchar nada: se fabrica UNA guardia por tipo, al cargar el
// archivo, con el nombre del módulo escrito como literal. La conducta es
// idéntica —el manejador sigue eligiendo por el tipo de la petición— y los tres
// permisos vuelven a ser visibles para quien lea el archivo, detectora
// incluida.
//
// Un código que se deja auditar vale más que uno que solo funciona.
function guardiaPorTipo(action, legacy, deDonde, porModulo) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "No autenticado" });
    const crudo = deDonde(req);
    // 404 y no 403: decir «no tiene permiso» ya revela que el documento existe
    // y de quién es. Es la convención del repositorio.
    if (crudo === NO_ESTA) {
      return res.status(404).json({ error: "NOT_FOUND",
        detail: "No existe, o no es de esta empresa." });
    }
    const tipo = String(crudo ?? "").toUpperCase();
    const modulo = MODULO_DE_TIPO[tipo];
    if (!modulo) {
      // Un tipo que no está en el mapa NO se deja pasar con la llave de otro:
      // sin módulo no hay permiso que comprobar, y dejarlo pasar sería abrir
      // la puerta justo en el caso que no se supo clasificar. El 400 del tipo
      // inválido lo da el manejador; acá solo se niega la llave.
      return res.status(400).json({
        error: "TIPO_DESCONOCIDO",
        detail: `No se puede comprobar el permiso sin saber el tipo del ` +
                `documento. Los tipos son: ${Object.keys(MODULO_DE_TIPO).join(", ")}.`,
        valid: Object.keys(MODULO_DE_TIPO) });
    }
    return porModulo[modulo](req, res, next);
  };
}

// Los nueve permisos, escritos. El piso de nivel de cada acción es el que ya
// tenía antes de este cambio: CREAR 40, APROBAR 75, ANULAR 40.
const CREAR_POR_MODULO = {
  sco: requirePermOrLevel("sco", "CREAR", 40),
  fco: requirePermOrLevel("fco", "CREAR", 40),
  spa: requirePermOrLevel("spa", "CREAR", 40),
};
const APROBAR_POR_MODULO = {
  sco: requirePermOrLevel("sco", "APROBAR", 75),
  fco: requirePermOrLevel("fco", "APROBAR", 75),
  spa: requirePermOrLevel("spa", "APROBAR", 75),
};
const ANULAR_POR_MODULO = {
  sco: requirePermOrLevel("sco", "ANULAR", 40),
  fco: requirePermOrLevel("fco", "ANULAR", 40),
  spa: requirePermOrLevel("spa", "ANULAR", 40),
};

const crearDoc = guardiaPorTipo("CREAR", 40, (req) => req.body?.type, CREAR_POR_MODULO);
const cambiarEstado = guardiaPorTipo("APROBAR", 75, tipoGuardado, APROBAR_POR_MODULO);
const anularDoc = guardiaPorTipo("ANULAR", 40, tipoGuardado, ANULAR_POR_MODULO);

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
  // ─── GOS-493 · UN CONTRATO NO NACE ACTIVO ────────────────────────────────
  //
  // Esta línea decía `type === "SPA" ? "Activo" : "Emitido"`. Un SCO y un FCO
  // nacían «Emitido» y tenían que recorrer la máquina —Emitido, Pendiente,
  // Firmado, Activo—; EL CONTRATO SE SALTABA LA MÁQUINA ENTERA y quedaba activo
  // en el instante en que alguien lo creaba.
  //
  // El dueño lo dijo con énfasis y repetido: «en la parte legal SIEMPRE el
  // abogado deberá revisar el contrato SIEMPRE deberá hacerlo... Eso debe
  // quedar claro». Un contrato que nace activo sin que nadie lo haya leído es
  // exactamente lo contrario.
  //
  // Nace «Pendiente»: existe, está registrado, se puede consultar y ajustar, y
  // NO obliga a nadie todavía.
  const status = type === "SPA" ? "Pendiente" : "Emitido";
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

  // ─── GOS-341 · La excepción del superusuario queda ANOTADA ────────────────
  //
  // La máquina de transiciones SÍ se aplica —`Rechazado` y `Archivado` son
  // terminales, `Activo` solo va a `Cancelado`— y el superusuario la salta. Eso
  // es coherente con la respuesta 16 del dueño y se queda.
  //
  // Lo que estaba mal: la línea de bitácora salía `doc_status: Cancelado →
  // Activo`, EXACTAMENTE igual que una transición legítima. O sea que resucitar
  // un documento cancelado —el caso que el dueño describió como «despachar un
  // camión, borrarlo y volver a ingresar el producto»— se lee en el registro
  // como un cambio de estado cualquiera.
  //
  // Ahora la línea lo dice y la respuesta también. No se bloquea: se nombra.
  const fueraDeLaMaquina = !allowed.includes(status);
  if (req.user.role !== "SUPER_ADMIN" && fueraDeLaMaquina) {
    return res.status(400).json({
      error: `Transición inválida: "${current}" → "${status}". Transiciones permitidas: ${allowed.join(", ") || "(ninguna — estado terminal)"}`,
    });
  }
  // ─── GOS-493 · ACTIVAR UN CONTRATO EXIGE LA REVISIÓN LEGAL ───────────────
  //
  // «Siempre el abogado deberá revisar el contrato siempre deberá hacerlo.»
  //
  // Y la revisión aprueba UNAS CONDICIONES, no un número de documento: si el
  // contrato se ajustó después de revisarlo —«hay detalles que se ajustan»— la
  // revisión queda vencida y hay que volver a revisar. Eso lo decide la huella
  // de las condiciones, no la fecha.
  //
  // ESTO SÍ BLOQUEA, CUANDO CASI TODO LO DEMÁS AVISA. En esta sesión la regla
  // ha sido avisar y no bloquear mientras el dueño no dé la regla: la
  // credencial vencida avisa, el halal avisa, el destino sin datos avisa. Acá
  // la dio, con énfasis y dos veces.
  //
  // Y NO LO SALTA EL SUPERUSUARIO. La excepción de GOS-341 existe para que la
  // máquina de estados no deje un expediente trabado; ésta es una regla del
  // NEGOCIO que el dueño pidió sin excepciones. Un superusuario que se la salta
  // la convierte en un consejo.
  if (String(doc.type || "").toUpperCase() === "SPA" && status === "Activo") {
    const rev = spaLegal.revisionVigente(req.params.id, req.user);
    if (!rev.ok) {
      return res.status(403).json({ ok: false, error: rev.error, detail: rev.detail });
    }
    if (!rev.habilita) {
      return res.status(409).json({
        ok: false, error: "SIN_REVISION_LEGAL", motivo: rev.motivo,
        detail: rev.detalle,
        como_se_levanta: "El área jurídica tiene que revisar el contrato y " +
                         "dejarlo CONFORME. Si ya lo revisó y después se le " +
                         "ajustó algo, hay que volver a revisarlo: lo que el " +
                         "abogado leyó ya no es lo que dice el contrato.",
      });
    }
  }

  const marcaTransicion = fueraDeLaMaquina ? {
    transicion_fuera_de_la_maquina: true,
    transiciones_permitidas: allowed,
    aviso_transicion:
      `"${current}" → "${status}" no es una transición permitida y pasó por la ` +
      `excepción del superusuario. Queda anotado: sin esto, resucitar un ` +
      `documento cancelado se lee en el registro igual que un cambio de estado ` +
      `cualquiera.`,
  } : {};

  // La escritura deriva su propio filtro y no se apoya en la lectura de arriba:
  // la guarda vecina se borra en un refactor y el UPDATE queda abierto.
  const cambio = db.prepare(`UPDATE documents SET status = ?
    WHERE id = ? AND ${empE.sql}`).run(status, req.params.id, ...empE.params);
  if (!cambio.changes) return res.status(404).json({ error: "Documento no encontrado" });
  bitacora(req, {
    // La marca va EN el texto de la acción y no en un campo aparte: la bitácora
    // se lee como una lista de líneas, y un campo que la pantalla no muestra no
    // le dice nada a quien revisa.
    action: `doc_status: ${current} → ${status}` +
            (fueraDeLaMaquina ? " · FUERA DE LA MAQUINA (llave de superusuario)" : ""),
    username: req.user.username,
    docId: req.params.id,
    ip: req.ip
  });

  res.json({ ...toRow(db.prepare(`SELECT * FROM documents
    WHERE id = ? AND ${empE.sql}`).get(req.params.id, ...empE.params)),
    ...marcaTransicion });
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

// ─── GOS-493 · LA REVISIÓN LEGAL DEL CONTRATO ───────────────────────────────
//
// «Siempre el abogado deberá revisar el contrato siempre deberá hacerlo, hay
// detalles que se ajustan no siempre son las mismas condiciones.»
//
// La facultad `spa.REVISION_LEGAL` es PROPIA y no la de aprobar comercialmente:
// si fueran la misma, quien cierra el negocio se autorizaría a sí mismo el
// contrato y «el abogado debe revisar» no significaría nada. A quién se le da
// esa facultad es decisión del dueño.

router.post("/:id/revision-legal", guard((req, res) => {
  const b = req.body || {};
  const r = spaLegal.registrar({ documentId: req.params.id,
    veredicto: b.veredicto, observaciones: b.observaciones }, req.user);
  if (!r.ok) {
    const codigo = r.error === "PERMISO_INSUFICIENTE" ? 403
                 : r.error === "DOCUMENTO_NO_ENCONTRADO" ? 404 : 400;
    return res.status(codigo).json({ ok: false, error: r.error,
      detail: r.detail, validos: r.validos, tipo: r.tipo });
  }
  // QUEDA EN LA BITÁCORA. El rastro de quién revisó y qué dijo es justamente
  // lo que hay que poder mostrar después, y es la mitad del valor de esto.
  bitacora(req, r.veredicto === "CONFORME"
    ? "CONTRATO_REVISION_LEGAL_CONFORME" : "CONTRATO_REVISION_LEGAL_OBSERVADO",
    "spa_revisiones_legales", r.revision_id,
    { document_id: req.params.id, veredicto: r.veredicto });
  return res.json(r);
}));

// El estado de la revisión, para que la pantalla no tenga que provocar un 409
// para enterarse de que falta.
router.get("/:id/revision-legal", guard((req, res) => {
  const r = spaLegal.revisionVigente(req.params.id, req.user);
  if (!r.ok) {
    return res.status(r.error === "DOCUMENTO_NO_ENCONTRADO" ? 404 : 403)
      .json({ ok: false, error: r.error, detail: r.detail });
  }
  const h = spaLegal.historial(req.params.id, req.user);
  return res.json({ ...r, historial: h.ok ? h.revisiones : [] });
}));

// ─── GOS-494 · LAS ENTREGAS DEL CONTRATO Y SU SALDO ─────────────────────────
//
// «Vendemos sí por contrato una sola entrega y por varias entregas.»
//
// El contrato existía como documento y NADA decía cuántas de esas cabezas ya
// salieron. La cifra que decide si hay que salir a comprar —cuánto queda por
// despachar— vivía en la cabeza de alguien.
//
// Una entrega sola no es un caso distinto: es un contrato con un embarque.

router.get("/:id/entregas", guard((req, res) => {
  const s = spaEntregas.saldo(req.params.id, req.user);
  if (!s.ok) {
    return res.status(s.error === "CONTRATO_NO_ENCONTRADO" ? 404 : 403)
      .json({ ok: false, error: s.error, detail: s.detail });
  }
  const l = spaEntregas.lista(req.params.id, req.user);
  return res.json({ ...s, entregas: l.ok ? l.entregas : [] });
}));

router.post("/:id/entregas", requirePermOrLevel("spa", "CREAR", 40), guard((req, res) => {
  const b = req.body || {};
  const r = spaEntregas.imputar({ documentId: req.params.id,
    cantidad: b.cantidad, fecha: b.fecha, operationId: b.operation_id,
    nota: b.nota }, req.user);
  if (!r.ok) {
    const codigo = r.error === "CONTRATO_NO_ENCONTRADO" ? 404 : 400;
    return res.status(codigo).json({ ok: false, error: r.error,
      detail: r.detail, tipo: r.tipo });
  }
  // EL AVISO QUEDA EN LA BITÁCORA, no solo en la respuesta. Quien revise
  // después tiene que poder ver que el sistema avisó de un exceso y que
  // alguien siguió igual: avisar sin dejar rastro es avisarle a nadie.
  bitacora(req, r.aviso ? "CONTRATO_ENTREGA_CON_AVISO" : "CONTRATO_ENTREGA",
    "spa_entregas", r.entrega_id,
    { document_id: req.params.id, cantidad: b.cantidad, aviso: r.aviso || null });
  return res.json(r);
}));

// ─── GOS-505b · LAS NOVEDADES POR EXCESO, Y CÓMO SE HABILITAN ──────────────
//
//   «Avisa, genera la novedad y bloquea hasta habilitación del funcionario
//    que agregue y tenga esa facultad.»  (P72)
//
// Sin estas dos rutas el bloqueo no tiene salida, y un bloqueo sin salida es
// peor que no bloquear: detiene la operación y no da forma de seguir. Es el
// mismo defecto que una detectora de este repositorio ya me señaló hoy con
// otras rutas, en sentido contrario.
//
// VER las novedades pide lo mismo que ver el contrato. RESOLVERLAS no pide un
// permiso más alto acá, y es deliberado: quien decide no es el permiso del
// módulo sino la FACULTAD concedida, y eso lo comprueba el servicio. Poner
// además un nivel mínimo acá daría dos puertas para la misma decisión, y la
// que primero se desactualiza es la que sobra.
router.get("/:id/excesos", guard((req, res) => {
  const a = tenant.scope(req.user);
  if (!a.ok) return res.status(403).json({ ok: false, error: a.error, detail: a.detail });
  const lista = spaExcesos.listar(req.params.id,
    { ok: true, orgId: a.organizationId, cruza: a.crossOrg ? 1 : 0 });
  return res.json({ ok: true, excesos: lista });
}));

router.post("/excesos/:novedadId/resolver", guard((req, res) => {
  const a = tenant.scope(req.user);
  if (!a.ok) return res.status(403).json({ ok: false, error: a.error, detail: a.detail });
  const b = req.body || {};
  const r = spaExcesos.resolver({
    novedadId: req.params.novedadId,
    decision: String(b.decision || "").toUpperCase(),
    motivo: b.motivo,
    user: req.user,
    alcance: { ok: true, orgId: a.organizationId, cruza: a.crossOrg ? 1 : 0 },
  });
  if (!r.ok) {
    const codigo = r.error === "NOVEDAD_NO_ENCONTRADA" ? 404
                 : r.error === "SIN_FACULTAD_PARA_HABILITAR" ? 403 : 400;
    return res.status(codigo).json(r);
  }
  // QUEDA EN LA BITÁCORA, no solo en la tabla. Habilitar un exceso es la
  // clase de decisión que alguien va a querer reconstruir dentro de un año.
  bitacora(req, `CONTRATO_EXCESO_${r.estado}`, "spa_excesos", r.novedad_id,
    { facultad: r.facultad, motivo: b.motivo });
  return res.json(r);
}));

router.post("/entregas/:entregaId/anular", requirePermOrLevel("spa", "ANULAR", 40),
  guard((req, res) => {
    const r = spaEntregas.anular(req.params.entregaId,
      (req.body || {}).motivo, req.user);
    if (!r.ok) {
      const codigo = r.error === "ENTREGA_NO_ENCONTRADA" ? 404 : 400;
      return res.status(codigo).json({ ok: false, error: r.error,
        detail: r.detail, anulada_en: r.anulada_en });
    }
    bitacora(req, "CONTRATO_ENTREGA_ANULADA", "spa_entregas", r.entrega_id,
      { motivo: (req.body || {}).motivo });
    return res.json(r);
  }));

module.exports = router;
