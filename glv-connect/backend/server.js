require("dotenv").config();

const BUILD_TS = new Date().toISOString(); // set once at process start — visible in /health

// Catch any unhandled async/sync crash — log it so the platform shows it in the deploy logs
process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED REJECTION:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION:", err.message, err.stack);
});

// ── Startup security guards ──────────────────────────────────────────────────
const _IS_PROD_BOOT = (process.env.NODE_ENV || "").toLowerCase() === "production";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim() === "") {
  if (_IS_PROD_BOOT) {
    console.error("FATAL: JWT_SECRET is not set. Refusing to start in production.");
    console.error("ACTION: Set a strong JWT_SECRET (≥32 random hex characters) in the server environment.");
    process.exit(1);
  }
  const crypto = require("crypto");
  process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
  console.warn("⚠️  WARNING: JWT_SECRET not set — generated an ephemeral secret (dev/test only).");
  console.warn("⚠️  ACTION REQUIRED: Set JWT_SECRET in the server environment to persist sessions across restarts.");
} else if (_IS_PROD_BOOT && process.env.JWT_SECRET.length < 32) {
  console.error(`FATAL: JWT_SECRET is too short (${process.env.JWT_SECRET.length} chars; minimum 32). Refusing to start in production.`);
  console.error("ACTION: Replace JWT_SECRET with a strong value in the server environment.");
  process.exit(1);
}

require("./db/database"); // run migrations + seed on startup

const express      = require("express");
const cors         = require("cors");
const cookieParser = require("cookie-parser");
const path         = require("path");
const fs           = require("fs");
const { apiLimiter, adminLimiter } = require("./middleware/rateLimiter");
const { requestLogger } = require("./middleware/requestLogger");

const authRouter        = require("./routes/auth");
const registrationRouter = require("./routes/registration");
const quotationRouter    = require("./routes/quotation");
const clientPortalRouter = require("./routes/client-portal");
const documentsRouter   = require("./routes/documents");
const auditRouter       = require("./routes/audit");
const usersRouter       = require("./routes/users");
const profileRouter     = require("./routes/profile");
const imagesRouter      = require("./routes/images");
const adminRouter       = require("./routes/admin");
const clientsRouter     = require("./routes/clients");
const operationsRouter  = require("./routes/operations");
const financeRouter     = require("./routes/finance");
const tasksRouter       = require("./routes/tasks");
const priceCenterRouter = require("./routes/price-center");
const mediaRouter       = require("./routes/media");
const backupRouter      = require("./routes/backup");
const commercialRouter  = require("./routes/commercial");
const opsLogisticsRouter = require("./routes/operations-logistics");
const vesselCharterRouter = require("./routes/vessel-charter");
const cargoIntelRouter    = require("./routes/cargo-intelligence");
const visualEvidRouter    = require("./routes/visual-evidence");
const governanceRouter    = require("./routes/governance");
const procurementRouter   = require("./routes/procurement");
const reportsRouter       = require("./routes/reports");
const customsRouter       = require("./routes/customs");
const accessRouter        = require("./routes/access");
const portOpsRouter       = require("./routes/portOps");
const clientReportsRouter = require("./routes/clientReports");
const sstRouter           = require("./routes/sst");
const tariffsRouter       = require("./routes/tariffs");
// Los ocho módulos que tenían esquema, lógica y pruebas pero ninguna ruta,
// así que no se podían usar desde la aplicación.
const spineRouter         = require("./routes/operations-spine");
const meatExportRouter    = require("./routes/meat-export");
const einvoicingRouter    = require("./routes/einvoicing");
const payrollRouter       = require("./routes/payroll");
const controlTowerRouter  = require("./routes/control-tower");
const docSupportRouter    = require("./routes/doc-support");
// GOS-223 · P3 · El libro propio: catálogo, períodos, comprobante de diario.
const accountingRouter    = require("./routes/accounting");
const bankReconRouter     = require("./routes/bank-reconciliation");
const mgmtCoreRouter      = require("./routes/management-core");
const agroRouter          = require("./routes/agro");
const livestockRouter     = require("./routes/livestock");
const authorityRouter     = require("./routes/authority");

const app = express();

// Registro de peticiones, para confirmar que Express recibe tráfico.
//
// Silenciado bajo el corredor de pruebas, y no por pulcritud de la salida.
// `node --test` ejecuta cada archivo en un proceso hijo que le devuelve los
// resultados como marcos serializados con V8 **por stdout** —de ahí el valor
// "child-v8" de NODE_TEST_CONTEXT—. Un console.log de la aplicación escribe
// en ese mismo flujo, así que cientos de líneas de petición se intercalan con
// los marcos y el corredor acaba leyendo un trozo que no puede deserializar:
//
//   Unable to deserialize cloned data due to invalid or unsupported version.
//
// El síntoma es desconcertante porque no tiene relación con el contenido de la
// prueba: todas las subpruebas pasan y el archivo entero se reporta como
// fallido. Veintidós archivos de prueba importan este módulo, así que el suite
// cambiaba de resultado entre corridas —entre cinco y diez archivos caídos al
// azar— y no servía como control de nada.
const UNDER_TEST_RUNNER = !!process.env.NODE_TEST_CONTEXT;

// GOS-262 · El registro de peticiones, medido (expediente 7.5)
//
// Lo que había era `console.log("→ " + método + " " + ruta)` al LLEGAR la
// petición, sin condicionar a producción. Dos defectos distintos:
//
//   1. COSTO. Una escritura sincrónica a stdout por petición, siempre, sin
//      forma de apagarla. En un servidor propio detrás de un proxy inverso
//      que ya lleva su propio registro de acceso, es trabajo repetido y
//      disco que crece sin techo.
//   2. Y EL PEOR: no decía qué pasó. La línea anunciaba la llegada y nunca
//      el resultado. Un registro sin estado ni duración no sirve para
//      diagnosticar el 500 que se está buscando —el único motivo por el que
//      alguien lo lee— y cuesta exactamente lo mismo que uno que sí sirve.
//
// Así que no lo borré: lo cambié por el registrador estructurado que ya
// existía en `middleware/requestLogger.js` y que NINGUNA parte del sistema
// usaba. Escribe una línea JSON al TERMINAR la petición, con estado,
// duración, id de petición y de quién y de qué empresa venía.
//
// `LOG_PETICIONES=off` lo apaga entero. Bajo el corredor de pruebas es "off"
// a la fuerza, por el motivo de arriba, que no es pulcritud sino corrupción
// del canal del corredor.
const MODO_REGISTRO = UNDER_TEST_RUNNER
  ? "off"
  : String(process.env.LOG_PETICIONES || "json").trim().toLowerCase();

if (MODO_REGISTRO !== "off") {
  app.use(requestLogger);
}

const IS_PRODUCTION = (process.env.NODE_ENV || "").toLowerCase() === "production";

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || process.env.CLIENT_ORIGIN || "")
  .split(",")
  .map(o => o.trim())
  .filter(Boolean);

const { validateAndNormalizeOrigins, makeOriginChecker } = require("./utils/corsOrigin");

let VALIDATED_ORIGINS;
try {
  VALIDATED_ORIGINS = validateAndNormalizeOrigins(ALLOWED_ORIGINS, IS_PRODUCTION);
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  console.error("ACTION: Fix ALLOWED_ORIGINS in the server environment (https: URLs only, no paths or wildcards).");
  process.exit(1);
}

const isAllowedOrigin = makeOriginChecker(VALIDATED_ORIGINS, IS_PRODUCTION);

if (IS_PRODUCTION && VALIDATED_ORIGINS.length === 0) {
  console.warn("⚠️  WARNING: ALLOWED_ORIGINS not set in production — all cross-origin requests will be rejected.");
  console.warn("⚠️  ACTION REQUIRED: Set ALLOWED_ORIGINS=https://app.glvglobalfoodservices.com in the server environment.");
}

console.log(`[CORS] mode=${IS_PRODUCTION ? "PRODUCTION" : "DEVELOPMENT"}`);
console.log(`[CORS] explicit origins: ${VALIDATED_ORIGINS.length ? VALIDATED_ORIGINS.join(", ") : "(none)"}`);
if (!IS_PRODUCTION) {
  console.log("[CORS] auto-allowed in dev: localhost, 127.0.0.1, *.up.railway.app");
}

// ─── GOS-527 · UN ORIGEN DESCONOCIDO NO PUEDE TUMBAR TODA LA APLICACIÓN ──────
//
// QUÉ PASABA, Y ES EL DEFECTO QUE DEJABA EL DOMINIO NUEVO EN BLANCO
//
// Acá iba `cb(new Error(...))`. El paquete `cors` pasa ese error a `next(err)`,
// así que subía al manejador global y CUALQUIER petición que trajera un
// `Origin` fuera de la lista respondía 500 —archivos estáticos incluidos—.
//
// Y Vite emite las etiquetas del bundle CON `crossorigin`:
//
//   <script type="module" crossorigin src="/assets/index-….js">
//   <link rel="stylesheet" crossorigin href="/assets/index-….css">
//
// Ese atributo hace que el navegador pida el archivo en modo CORS y mande
// `Origin` AUNQUE SEA DEL MISMO ORIGEN. Resultado en `gos.glvservicesexp.com`,
// que no estaba en la lista: el HTML llegaba con 200, el bundle y la hoja de
// estilos con 500, y la pantalla quedaba en blanco sin un solo mensaje. Por eso
// `curl` veía la app —curl no manda `Origin`— y el navegador no.
//
// POR QUÉ `cb(null, false)` Y NO AGREGAR EL DOMINIO A LA LISTA
//
// Agregar el dominio hace falta igual, pero no arregla la causa: el día que
// aparezca el cuarto dominio, o que alguien incruste la app, vuelve a pasar lo
// mismo. Con `cb(null, false)` la respuesta sale NORMAL y sin las cabeceras de
// CORS, que es lo que el navegador espera de un origen no permitido: él decide
// si bloquea la LECTURA. Una respuesta del mismo origen no pasa por esa
// comprobación, así que el bundle carga.
//
// MEDIDO, NO RAZONADO: con el mismo middleware y una página con
// `<script crossorigin>` del mismo origen, `cb(new Error())` da 500 en el
// bundle y deja `#root` vacío; `cb(null, false)` da 200 y la aplicación
// arranca, CON EL DOMINIO FUERA DE LA LISTA.
app.use(cors({
  origin(origin, cb) {
    if (isAllowedOrigin(origin)) {
      cb(null, true);
    } else {
      console.warn(`[CORS] Blocked origin: ${origin}`);
      // Sin cabeceras de CORS, no con un error: el error convertía un origen
      // desconocido en un 500 de toda la aplicación.
      cb(null, false);
    }
  },
  credentials: true,
}));
app.use(express.json({ limit: "10mb" }));
// GOS-121 · Las dos convenciones del cuerpo, aceptadas las dos. Va JUSTO
// despues de `express.json` —antes no hay cuerpo que normalizar— y antes de
// cualquier router, para que ningun modulo quede fuera. El motivo completo,
// en middleware/cuerpoFlexible.js.
app.use(require("./middleware/cuerpoFlexible").cuerpoFlexible);
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser());
app.set("trust proxy", 1);

// ─── GOS-46 · Cabeceras de seguridad ────────────────────────────────────────
//
// No había ninguna en todo el servidor: ni `nosniff`, ni CSP, ni protección de
// marco. Lo encontró el auditor de seguridad y lo verifiqué.
//
// POR QUÉ A MANO Y NO CON `helmet`
//
// `helmet` es lo normal y haría esto en una línea. Son cinco cabeceras, y
// escribirlas acá deja a la vista QUÉ se puso y por qué, que es lo que alguien
// va a necesitar leer el día que una de ellas rompa una pantalla. Una
// dependencia más también es una decisión que no me toca tomar sola; si el
// dueño la prefiere, el cambio es de cinco líneas.
//
// POR QUÉ NO HAY CSP ESTRICTA PARA LA APLICACIÓN, Y HAY QUE DECIRLO
//
// Una CSP sobre la aplicación de una sola página es lo que de verdad cerraría
// el XSS reflejado, pero una CSP mal puesta deja la pantalla en blanco sin
// decir por qué, y este sistema ya tuvo cuatro defectos de pantalla en blanco.
// Ponerla a ciegas sería romper lo que funciona.
//
// Lo que sí está cerrado es el camino por donde el ataque entraba de verdad:
// el archivo subido, que se sirve con `default-src 'none'; sandbox` en
// `routes/media.js`. Eso es específico, verificable y no rompe nada.
//
// La CSP de la aplicación queda como trabajo aparte: hay que inventariar de
// dónde carga guion y estilo el frontend, montarla primero en modo de solo
// reporte y leer lo que reporta. Es media jornada, no cinco líneas.
app.use((_req, res, next) => {
  // El navegador no adivina el tipo del contenido. Es la cabecera que impide
  // que algo servido como binario se interprete como HTML.
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Nadie mete esta aplicación en un marco: ni para engañar a un usuario con
  // clics encima de otra pantalla, ni para leerla desde otro sitio.
  res.setHeader("X-Frame-Options", "DENY");
  // La URL de esta aplicación lleva ids de cliente y de operación en la ruta.
  // Sin esto se van en el `Referer` a cualquier sitio al que alguien haga clic.
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Ni cámara, ni micrófono, ni ubicación: esta aplicación no usa ninguno, y
  // declararlo quita la vía por si un guion ajeno llega a correr.
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

// Health check first — before all other routes
// ─── GOS-260 · `/health` DEJA DE SER RECONOCIMIENTO GRATUITO ────────────────
//
// EL DEFECTO, medido en el expediente de migración (7.6)
//
// Este endpoint es público —tiene que serlo, la plataforma lo usa para saber si
// el proceso está vivo— y devolvía:
//
//   · cuántos USUARIOS tiene la base,
//   · cuántos activos de medios hay, y
//   · el estado de TODAS las migraciones del esquema.
//
// Eso no es salud: es un inventario del sistema para cualquiera que pida una
// URL sin credenciales. El número de usuarios dice el tamaño de la empresa; el
// estado de las migraciones dice qué versión corre y por tanto qué defectos
// conocidos tiene. Y el `catch` devolvía `e.message`, o sea el mensaje de error
// de la base de datos, que suele incluir rutas y nombres de tabla.
//
// LA SEPARACIÓN, QUE ES LA QUE PEDÍA EL EXPEDIENTE
//
// `/health` queda con lo que una comprobación de salud necesita y nada más:
// que el proceso responde, con qué versión se construyó y la hora. Nada de eso
// sirve para reconocer el sistema, y la plataforma sigue funcionando igual.
//
// El detalle se va a `/health/detail`, detrás de autenticación y de nivel de
// dirección: quien lo necesita para diagnosticar ya tiene cuenta.
app.get("/health", (_req, res) => {
  res.json({ ok: true, ts: new Date().toISOString(), build: BUILD_TS });
});

// El detalle, para quien diagnostica. Nivel 75 —dirección— y autenticado: es
// información del sistema, no de la operación.
//
// `authenticate` y `requireLevel` se requieren acá mismo y no arriba a
// propósito: este archivo monta los enrutadores y no tenía ninguna ruta
// autenticada propia, así que importarlos arriba haría creer que las hay más.
app.get("/health/detail",
  require("./middleware/auth").authenticate,
  require("./middleware/rbac").requireLevel(75),
  (_req, res) => {
    let dbInfo = {};
    try {
      const db = require("./db/database");
      const mediaCount = db.prepare("SELECT COUNT(*) AS c FROM media_assets WHERE status != 'deleted'").get().c;
      const userCount  = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
      dbInfo = { media_assets: mediaCount, users: userCount };
      try { dbInfo.migrations = db.getMigrationStatus(); } catch (_) {}
    } catch (e) { dbInfo = { error: e.message }; }
    res.json({ ok: true, ts: new Date().toISOString(), build: BUILD_TS, db: dbInfo });
  });

// API routes
app.use(apiLimiter);
app.use("/auth",         authRouter);
app.use("/registration",  registrationRouter);
app.use("/cotizacion",    quotationRouter);
app.use("/client-portal", clientPortalRouter);
app.use("/documents",    documentsRouter);
app.use("/audit",        auditRouter);
app.use("/users",        usersRouter);
app.use("/profile",      profileRouter);
app.use("/images",       imagesRouter);
app.use("/admin",        adminLimiter, adminRouter);
app.use("/clients",      clientsRouter);
app.use("/suppliers",    require("./routes/suppliers"));
app.use("/quotes",       require("./routes/quotes"));
app.use("/client-advances", require("./routes/client-advances"));
app.use("/operations",   operationsRouter);
app.use("/finance",      financeRouter);
app.use("/tasks",        tasksRouter);
app.use("/price-center", priceCenterRouter);
app.use("/media",        mediaRouter);
app.use("/backup",       backupRouter);
app.use("/commercial",            commercialRouter);
app.use("/operations-logistics",  opsLogisticsRouter);
app.use("/vessel-charter",        vesselCharterRouter);
app.use("/cargo-intelligence",    cargoIntelRouter);
app.use("/visual-evidence",       visualEvidRouter);
app.use("/governance",         governanceRouter);
app.use("/procurement",        procurementRouter);
app.use("/reports",            reportsRouter);
app.use("/customs",            customsRouter);
app.use("/access",             accessRouter);
app.use("/port-ops",           portOpsRouter);
app.use("/client-reports",     clientReportsRouter);
app.use("/sst",                sstRouter);
app.use("/tariffs",            tariffsRouter);
app.use("/operations-spine",   spineRouter);
app.use("/meat-export",        meatExportRouter);
app.use("/einvoicing",         einvoicingRouter);
app.use("/payroll",            payrollRouter);
app.use("/control-tower",      controlTowerRouter);
app.use("/doc-support",        docSupportRouter);
app.use("/accounting",         accountingRouter);
// La conciliación es parte del libro —el permiso de las dos es el del módulo
// `accounting`, no el prefijo— y va en su propia ruta: dos enrutadores sobre
// el MISMO prefijo no se pueden representar en el arnés compartido, que es un
// mapa de ruta a archivo, y entonces estas rutas se habrían quedado sin que
// ninguna prueba las alcance. Conformarse a la herramienta sale más barato que
// ensancharla para una preferencia de URL.
app.use("/bank-reconciliation", bankReconRouter);
app.use("/management",         mgmtCoreRouter);
app.use("/agro",               agroRouter);
app.use("/livestock",          livestockRouter);
app.use("/authority",          authorityRouter);
// GOS-27 · Condiciones comerciales por tipo de operación: margen mínimo,
// anticipos, reserva y tiempos de pago, configurables por el dueño.
app.use("/operation-terms", require("./routes/operation-terms"));
// GOS-34 · Alcance de datos: quién ve los registros de otros.
app.use("/data-scope", require("./routes/data-scope"));
// GOS-38 · Firmas: en el formato o mandadas al jefe de turno por el ERP.
// Van en su propia ruta y no dentro de /sst porque el dueño pidió que se
// apliquen «a todo lo que necesite firma de soporte o autorización en el ERP».
app.use("/firmas", require("./routes/firmas"));

// GOS-39 · DEMÉTER — el documento sin el cual la compra de ganado a un
// productor que no factura no es deducible. Colombia y Brasil por la misma
// puerta: son el mismo mecanismo.
app.use("/purchase-support", require("./routes/purchase-support"));

// GOS-41 · PLUTO — el soporte de cada peso que entra y sale: recibos de caja,
// comprobantes de egreso, caja menor por área y legalización de viáticos.
app.use("/cash-documents", require("./routes/cash-documents"));

// GOS-44 · NÉMESIS — retenciones con su base y su tarifa, y los certificados
// que el vendedor usa en su declaración. Un monto único no produce un
// certificado, y no permite ver la retención que se olvidó.
app.use("/withholdings", require("./routes/withholdings"));
// GOS-61 · Calendario de festivos de Colombia: la lista para resaltarlos en
// pantalla y el cálculo de plazos en días hábiles.
app.use("/calendario", require("./routes/calendario"));
// GOS-62 · Credenciales profesionales: la tarjeta con la que alguien firma un
// dictamen, y los certificados que acreditan por qué es la persona indicada.
app.use("/credentials", require("./routes/credentials"));
// GOS-66 · El acta de recibo: cuánto llegó, quién lo recibió y dónde. De la
// diferencia contra lo despachado sale la novedad, por la vía que ya existe.
app.use("/receptions", require("./routes/receptions"));
// GOS-153 · El extracto para el programa contable (respuesta C6 del dueño).
app.use("/extracto-contable", require("./routes/extracto-contable"));
// GOS-123 · La remisión: el documento que viaja CON la carga.
app.use("/remissions", require("./routes/remissions"));
// GOS-67 · Órdenes de servicio: el compromiso de contratar un servicio, con su
// base de precio, su autorización por monto y su conformidad antes del pago.
app.use("/service-orders", require("./routes/service-orders"));
// GOS-68 · Declaración de cambio por exportación. El valor del módulo es la
// lista de exportaciones cuyo reintegro nadie declaró: «es obligatoria y se
// olvida».
app.use("/fx-declarations", require("./routes/fx-declarations"));

// Serve React frontend
const DIST = path.join(__dirname, "public");
const indexHtml = path.join(DIST, "index.html");

// Pre-load index.html into memory — avoids file-stream issues behind a reverse proxy
const indexBuffer = fs.existsSync(indexHtml) ? fs.readFileSync(indexHtml) : null;

// ─── GOS-32 · Una ruta de API mal escrita responde 404, no el HTML del SPA ──
//
// EL DEFECTO
//
// El `app.get("*")` del SPA está registrado después de los routers y antes de
// cualquier 404, así que CUALQUIER GET que no coincida con una ruta real
// devolvía 200 con el index.html.
//
// Medido por el auditor con `public/index.html` presente, como en producción:
//
//   GET  /sst/annual-plans    ->  200 text/html   <!doctype html>…
//   GET  /sst/plans           ->  200 application/json
//   POST /ruta/que/no/existe  ->  404
//
// O sea: las ESCRITURAS fallaban con un 404 honesto y las LECTURAS no fallaban
// nunca. `api.js` hace `res.json()` sin try/catch cuando `res.ok`, así que el
// panel mostraba "No se pudo cargar — Unexpected token '<'". Un error de
// sintaxis de JavaScript en lugar de "esa ruta no existe".
//
// Y lo peor: el entorno de pruebas arranca SIN `public/index.html`, así que
// recorre la otra rama y responde JSON. El camino de producción nunca se
// ejercitaba. Por eso 2267 pruebas no vieron una ruta inexistente que el
// frontend llamaba todos los días.
//
// CÓMO SE DISTINGUE UNA RUTA DE API DE UNA DEL SPA
//
// Por el primer segmento. Si coincide con un prefijo que el servidor monta,
// era una llamada de API y merece un 404 de API. Si no, es una ruta del
// navegador —/clientes, /operaciones— y le toca el index.html, que es
// justamente para lo que existe el catch-all.
//
// Se extrae de los `app.use` ya registrados en lugar de mantener una lista a
// mano: una lista a mano se desincroniza, y este archivo ya tuvo siete copias
// de otra tabla por esa misma razón.
const PREFIJOS_API = new Set(
  app._router.stack
    .filter(capa => capa.name === "router" && capa.regexp)
    .map(capa => {
      const m = String(capa.regexp).match(/\^\\\/([a-z0-9-]+)/i);
      return m ? m[1] : null;
    })
    .filter(Boolean));

function esLlamadaDeApi(req) {
  const primero = req.path.split("/")[1];
  return !!primero && PREFIJOS_API.has(primero);
}

if (indexBuffer) {
  console.log(`Frontend cargado en memoria: ${indexBuffer.length} bytes`);
  // Static assets (JS, CSS, images) — stream from disk with index: false so / falls through
  app.use(express.static(DIST, { dotfiles: "ignore", fallthrough: true, index: false }));
  // SPA catch-all — serve from memory buffer, no file streaming
  // index.html must never be cached: static assets use content-hashed filenames so they can be.
  app.get("*", (req, res) => {
    // GOS-32 · Si el primer segmento es un prefijo de API, la ruta no existe y
    // se dice así. Devolver el index.html hacía que el frontend reventara con
    // un error de sintaxis en lugar de un 404 legible.
    if (esLlamadaDeApi(req)) {
      return res.status(404).json({ error: "Ruta no encontrada", path: req.path });
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": indexBuffer.length,
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Pragma": "no-cache",
      "Expires": "0",
    });
    res.end(indexBuffer);
  });
} else {
  console.warn(`WARNING: Frontend build not found at ${DIST} — serving API only`);
  app.get("*", (_req, res) => res.status(200).json({ ok: true, api: "GLV-Connect", hint: "Frontend not built" }));
}

// GOS-32 · El 404 de API, para cualquier método.
//
// El catch-all del SPA solo cubre GET, así que un POST, PATCH o DELETE a una
// ruta mal escrita caía en el 404 por omisión de Express, que responde HTML.
// El frontend hace `res.json()` y revienta con un error de sintaxis igual que
// en las lecturas, solo que por otro camino.
app.use((req, res, next) => {
  if (res.headersSent) return next();
  if (esLlamadaDeApi(req)) {
    return res.status(404).json({ error: "Ruta no encontrada",
                                  method: req.method, path: req.path });
  }
  next();
});

app.use((err, _req, res, _next) => {
  console.error("Server error:", err.message);
  if (!res.headersSent) res.status(500).json({ error: "Error interno del servidor" });
});

// Only bind to a port when run directly — supertest creates its own server
if (require.main === module) {
  const PORT = process.env.PORT || 8080;
  app.listen(Number(PORT), "0.0.0.0", () => {
    console.log(`GLV-Connect API en puerto ${PORT}`);
    // GOS-261 · Decía «defaulting to 3001» y el valor por omisión real es 8080,
    // tres líneas arriba. Un mensaje de arranque que miente sobre el puerto es
    // lo primero que se lee cuando el primer arranque no responde.
    console.log(`PORT env: ${process.env.PORT ?? "(not set, defaulting to 8080)"}`);
    console.log(`Frontend: ${fs.existsSync(indexHtml) ? indexHtml : "NO ENCONTRADO"}`);
    console.log(`NODE_ENV: ${process.env.NODE_ENV || "development"}`);
    console.log(`BUILD_TS: ${BUILD_TS}`);
    try { governanceRouter.sweepOverdueTasks(); } catch (e) { console.error("[governance] initial sweep error:", e.message); }
    setInterval(() => { try { governanceRouter.sweepOverdueTasks(); } catch (e) { console.error("[governance] sweep error:", e.message); } }, 60 * 60 * 1000);

    // ─── GOS-104 · Las alertas de credencial por vencer · respuesta 18 ──────
    //
    // > «Enviar alertas antes de vencimiento, bloquear al veterinario el día
    // >  de vencimiento.»
    //
    // VA ACÁ PORQUE LA DETECTORA ME LO EXIGIÓ, Y CON RAZÓN.
    //
    // Escribí el barrido, lo probé en verde con cinco pruebas, y
    // `tests/servicio-sin-camino.test.js` lo marcó: «exportada y probada, y
    // NADA en la aplicación la llama». Era la SEGUNDA vez en esta misma función
    // que caía en que el avisador no avisaba —la primera fue que la consulta
    // devolvía vacío sin usuario— y las dos las encontró la suite, no yo.
    //
    // Sin esto, el bloqueo del día del vencimiento habría llegado sin una sola
    // alerta previa: justo la mitad de la respuesta 18 que el dueño pidió para
    // que nadie se quedara bloqueado de golpe.
    //
    // Cada hito avisa una sola vez por credencial, así que correrlo cada hora
    // no llena la bandeja: el barrido es idempotente por construcción. Y corre
    // UNA VEZ AL ARRANCAR, además del intervalo, porque un reinicio a las
    // 00:05 no debe esperar una hora para avisar de lo que vence hoy.
    const credencialesSvc = require("./services/credentials");
    const barrerCredenciales = () => {
      try {
        const r = credencialesSvc.avisarVencimientos({});
        if (r.avisados.length) {
          console.log(`[credenciales] ${r.avisados.length} aviso(s) de vencimiento`);
        }
      } catch (e) { console.error("[credenciales] sweep error:", e.message); }
    };
    barrerCredenciales();
    setInterval(barrerCredenciales, 60 * 60 * 1000);
  });
}

module.exports = app;

// ─── Tareas de arranque del servidor real ────────────────────────────────────
//
// Van dentro del guardia a propósito. Estaban fuera, de modo que cualquier
// prueba que importara la app las programaba, y disparaban 5 y 15 segundos
// después —ya terminada la prueba— haciendo trabajo asíncrono contra R2 y la
// base de datos.
//
// Eso producía el error "A resource generated asynchronous activity after the
// test ended", que a su vez corrompía la comunicación entre el corredor de
// pruebas y sus procesos hijos ("Unable to deserialize cloned data") y hacía
// fallar archivos de prueba completos, al azar y sin relación con su
// contenido. Nueve archivos de prueba requieren este módulo, así que el suite
// cambiaba de resultado entre corridas y no servía como control.
//
// Un programador de respaldos y una reconciliación de medios son tareas del
// servidor en ejecución. Una prueba que importa la app no tiene por qué
// ejecutarlas.
if (require.main === module) {

// Start backup scheduler (only if R2 configured) — 5s after start
setTimeout(() => {
  const backup = require("./services/backup");
  const r2 = require("./storage/r2");
  if (r2.isConfigured()) {
    backup.scheduleDailyBackup();
    console.log("[server] Daily backup scheduler started");
  } else {
    console.log("[server] Backup scheduler skipped — R2 not configured");
  }
}, 5000);

// Auto-reconcile R2 media 15s after startup — restores orphaned assets after any DB reset
setTimeout(async () => {
  const r2 = require("./storage/r2");
  const db = require("./db/database");
  if (!r2.isConfigured()) {
    console.log("[startup-reconcile] R2 not configured — skipping auto-reconcile.");
    return;
  }
  try {
    console.log("[startup-reconcile] Starting automatic R2 media reconciliation...");
    const allObjects = await r2.listObjects("", 20000);
    const mainAssets = allObjects.filter(
      o => !o.key.startsWith("thumbnails/") && !o.key.endsWith("/")
    );
    const existingKeys = new Set(
      db.prepare("SELECT r2_key FROM media_assets WHERE r2_key IS NOT NULL AND status != 'deleted'").all().map(r => r.r2_key)
    );
    const missing = mainAssets.filter(o => !existingKeys.has(o.key));
    if (missing.length === 0) {
      console.log(`[startup-reconcile] All ${mainAssets.length} R2 objects already indexed. Nothing to restore.`);
      return;
    }
    console.log(`[startup-reconcile] Found ${missing.length} orphaned R2 objects — restoring...`);
    const MIME_MAP = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", mp4: "video/mp4", pdf: "application/pdf" };
    const insert = db.prepare(`
      INSERT INTO media_assets
        (filename, original_name, mime_type, extension, category, uploaded_by,
         file_size, public_url, r2_key, tags_json, metadata_json,
         status, storage_provider, upload_date, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    const insertMany = db.transaction((rows) => {
      for (const o of rows) {
        const parts = o.key.split("/");
        const filename = parts[parts.length - 1];
        const ext = (filename.split(".").pop() || "").toLowerCase();
        const yearIdx = parts.findIndex(p => /^\d{4}$/.test(p));
        const category = yearIdx > 0
          ? parts.slice(0, yearIdx).join("/")
          : parts.slice(0, -1).join("/") || "general";
        const mime = MIME_MAP[ext] || "application/octet-stream";
        const publicUrl = r2.buildPublicUrl(o.key);
        const uploadedAt = (o.uploaded || now).slice(0, 19).replace("T", " ");
        insert.run(
          filename, filename, mime, ext, category, "reconcile",
          o.size || 0, publicUrl, o.key,
          "[]", JSON.stringify({ reconciled: true }),
          "active", "r2", uploadedAt, now
        );
      }
    });
    insertMany(missing);
    console.log(`[startup-reconcile] Done. Restored ${missing.length} assets. Total R2 objects scanned: ${mainAssets.length}.`);
  } catch (e) {
    console.warn("[startup-reconcile] Error during auto-reconcile:", e.message);
  }
}, 15000);

} // fin de las tareas de arranque
