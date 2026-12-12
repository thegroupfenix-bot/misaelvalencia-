const express = require("express");
const multer = require("multer");
const crypto = require("crypto");
const path = require("path");
const db = require("../db/database");
const { authenticate } = require("../middleware/auth");
const r2 = require("../storage/r2");
const classifier = require("../ai/classifier");
const fs = require("fs");

// sharp is lazy-loaded to avoid crashing the server if native bindings fail
let _sharp = null;
function getSharp() {
  if (!_sharp) _sharp = require("sharp");
  return _sharp;
}

const { ROLE_LEVEL, requirePermission } = require("../middleware/rbac");
const { topeLimite, corrimiento, bitacora, guard } = require("./_helpers");

const router = express.Router();
router.use(authenticate);

// Legacy admin check kept for existing admin-only routes (reconcile, debug, r2-raw)
const ADMIN_ROLES = new Set(["SUPER_ADMIN", "CORPORATE_ADMIN", "DIRECTOR", "DIRECTIVO"]);
function requireAdmin(req, res, next) {
  if (!ADMIN_ROLES.has(req.user?.role))
    return res.status(403).json({ error: "Acceso restringido" });
  next();
}

// Media access: MEDIA_MANAGER or level >= 40 (AGENTE+)
// ─── GOS-53 · La función MEDIA_GESTION por fin abre algo ────────────────────
//
// EL DEFECTO
//
// `MEDIA_GESTION` —«Gestión de contenido: administrar activos digitales»—
// concede los cinco verbos de `media-center`, y NINGUNA ruta exigía ninguno:
// estas dos guardas miran el rol y el nivel. El super usuario la concedía, la
// pantalla decía «concedida», y no abría nada. Comprobado por el auditor:
//
//   userCan(media-center, VER)   = true
//   GET /media/  ->  HTTP 403 {"error":"Acceso al Media Center denegado"}
//
// El servicio concedía y la petición negaba.
//
// POR QUÉ NO SE PUEDE TRADUCIR A UN NIVEL, QUE ES LA TRAMPA DE ESTE CASO
//
// `MEDIA_MANAGER` es nivel 35, o sea POR DEBAJO del 40 que la propia guarda
// admite. La regla de verdad es «el rol MEDIA_MANAGER, O nivel 40 o más», y son
// dos condiciones que ningún nivel solo expresa:
//
//   con nivel 40  -> MEDIA_MANAGER (35) PIERDE el Media Center, que es
//                    literalmente el rol que existe para administrarlo
//   con nivel 35  -> entran todos los roles de 35 a 40 que hoy no entran
//
// Las dos son daños. `canByEither` acepta una lista de roles o un nivel, pero no
// las dos a la vez, así que la unión se compone acá: pasa quien tenga la función
// O quien pasaba antes, con la regla heredada intacta.
//
// Se conserva el mensaje de error de cada guarda tal como estaba: hay clientes
// y pruebas que lo leen.
const { canByEither } = require("../services/permissionAccess");

// El rol va primero y aparte; el resto lo resuelve `canByEither` con el NIVEL
// REAL de cada guarda. Así la medición del eje —`permission_axis_usage`, que el
// esquema llama «el insumo para decidir qué se rompe al cerrar la puerta del
// nivel»— registra la regla verdadera y no un número inventado. Mi primera
// versión pasaba un nivel 999 para neutralizar la rama heredada: funcionaba y
// dejaba la medición diciendo «nivel>=999», que no es la regla de nadie.
function requireMediaAccess(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "No autenticado" });
  // MEDIA_MANAGER es nivel 35, por debajo del 40: no lo cubre ningún nivel.
  if (req.user.role === "MEDIA_MANAGER") return next();
  if (canByEither(req.user, "media-center", "VER", 40).ok) return next();
  return res.status(403).json({ error: "Acceso al Media Center denegado" });
}

// Media write: MEDIA_MANAGER or level >= 65 (COMPLIANCE+) or SUPER_ADMIN
//
// UN SOLO VERBO PARA TODA ESCRITURA, Y HAY QUE DECIRLO
//
// Esta guarda cubre altas, ediciones, anulaciones y exportaciones con un solo
// `EDITAR`. Es el olor que GOS-48 cerró en quince verbos: un verbo que gobierna
// escrituras de distinto peso. Acá no lo separo porque `requireMediaWrite` está
// montada en muchos endpoints y partirla es una migración aparte, no un efecto
// colateral de arreglar la función. Queda anotado como trabajo pendiente.
function requireMediaWrite(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "No autenticado" });
  if (req.user.role === "SUPER_ADMIN" || req.user.role === "MEDIA_MANAGER") return next();
  if (canByEither(req.user, "media-center", "EDITAR", 65).ok) return next();
  return res.status(403).json({ error: "Se requiere permiso de Media Manager o Compliance+" });
}

// Audit helper
function mediaAudit(req, action, entityId) {
  try {
    bitacora(req, {
      action: action,
      username: req.user?.username,
      docId: String(entityId ?? ""),
      clientId: null,
      ip: req.ip
    });
  } catch { /* audit never breaks the main operation */ }
}

/**
 * validateUploadSecurity(buffer, mimetype, originalname)
 * Checks magic bytes, blocks executables, and scans SVGs for XSS patterns.
 * @returns {{ ok: boolean, reason: string|null }}
 */
function validateUploadSecurity(buffer, mimetype, originalname) {
  if (!buffer || buffer.length < 4) return { ok: true, reason: null };

  const b0 = buffer[0], b1 = buffer[1], b2 = buffer[2], b3 = buffer[3];

  // Block Windows executables (MZ) and Linux ELF binaries
  if (b0 === 0x4D && b1 === 0x5A) return { ok: false, reason: "Executable file detected (MZ header)" };
  if (b0 === 0x7F && b1 === 0x45 && b2 === 0x4C && b3 === 0x46) return { ok: false, reason: "Executable file detected (ELF header)" };

  const ext = path.extname(originalname).toLowerCase();

  if (mimetype === "image/svg+xml" || ext === ".svg") {
    // GOS-46 · Se escanea el ARCHIVO COMPLETO, no los primeros 4096 bytes.
    //
    // Miraba `buffer.slice(0, 4096)`. Comprobado contra el código tal como
    // estaba: un comentario de relleno de 4200 caracteres y el guion detrás
    // devolvía `{ok: true}`. Lo mismo con un `onload=`.
    //
    // ESTO ES EL CONTROL SECUNDARIO Y HAY QUE SABERLO
    //
    // Una lista negra sobre SVG no se puede ganar: entidades XML, CDATA,
    // `<use href="data:...">`, `<foreignObject>`, atributos con saltos de
    // línea en medio. Escanear todo el archivo cierra lo que se conoce, no la
    // clase. La clase la cierra `aplicarCabecerasDeArchivo`, que le quita al
    // archivo la capacidad de ejecutarse pase lo que pase con su contenido.
    //
    // Se mantiene igual porque rechazar en la puerta es mejor que servir algo
    // neutralizado: lo segundo depende de que el navegador respete la CSP, y
    // además un SVG con un guion adentro es casi siempre un ataque y vale
    // avisarlo a quien lo subió.
    const texto = buffer.toString("utf8");
    if (/<script/i.test(texto))         return { ok: false, reason: "SVG contains <script> tag" };
    if (/javascript:/i.test(texto))     return { ok: false, reason: "SVG contains javascript: URI" };
    // `[\s/]` y no solo `\s`: los navegadores aceptan `<svg/onload=x>` con la
    // barra como separador de atributo, así que exigir espacio dejaría pasar
    // justo la variante que se usa para evadir filtros.
    if (/[\s/]on\w+\s*=/i.test(texto))  return { ok: false, reason: "SVG contains inline event handler" };
    // `<foreignObject>` mete HTML dentro del SVG, que es el camino corto para
    // todo lo anterior sin usar ninguna de las tres palabras de arriba.
    if (/<foreignObject/i.test(texto))  return { ok: false, reason: "SVG contains <foreignObject>" };
    // Una entidad o una referencia externa: la puerta de XXE y de traer el
    // guion de otro archivo.
    if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(texto)) return { ok: false, reason: "SVG declares XML entities" };
    return { ok: true, reason: null };
  }

  if (mimetype === "image/jpeg" || ext === ".jpg" || ext === ".jpeg") {
    if (!(b0 === 0xFF && b1 === 0xD8 && b2 === 0xFF)) return { ok: false, reason: "File does not match JPEG magic bytes" };
  } else if (mimetype === "image/png" || ext === ".png") {
    if (!(b0 === 0x89 && b1 === 0x50 && b2 === 0x4E && b3 === 0x47)) return { ok: false, reason: "File does not match PNG magic bytes" };
  } else if (mimetype === "image/gif" || ext === ".gif") {
    if (!(b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38)) return { ok: false, reason: "File does not match GIF magic bytes" };
  } else if (mimetype === "image/webp" || ext === ".webp") {
    // RIFF....WEBP: bytes 0-3 = RIFF, bytes 8-11 = WEBP
    if (buffer.length >= 12) {
      const riff = buffer.slice(0, 4).toString("ascii");
      const webp = buffer.slice(8, 12).toString("ascii");
      if (riff !== "RIFF" || webp !== "WEBP") return { ok: false, reason: "File does not match WebP magic bytes" };
    }
  } else if (mimetype === "application/pdf" || ext === ".pdf") {
    if (!(b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46)) return { ok: false, reason: "File does not match PDF magic bytes" };
  }

  return { ok: true, reason: null };
}

// ─── GOS-46 · Servir un archivo subido sin que pueda ejecutarse ─────────────
//
// Esto es el control PRINCIPAL del hallazgo bloqueante, y el escaneo del
// contenido es el secundario. El orden importa y vale explicarlo:
//
// El escaneo buscaba `<script`, `javascript:` y `on\w+=` en los primeros 4096
// bytes de un SVG. Dos problemas:
//
//   1. 4096 bytes. Un comentario de relleno y el guion detrás pasaba.
//      Comprobado: `<svg><!-- 4200 caracteres --><script>...</script></svg>`
//      devolvía `{ok: true}`.
//   2. Aunque se escanee el archivo completo, una lista negra sobre SVG es una
//      carrera que se pierde: entidades XML, CDATA, `<use href="data:...">`,
//      `<foreignObject>`, atributos con espacios o saltos de línea en medio.
//      Alargar la lista no cierra la clase.
//
// Lo que SÍ cierra la clase es quitarle al archivo la capacidad de ejecutarse,
// pase lo que pase con su contenido:
//
//   nosniff      el navegador no adivina el tipo. Sin esto, un archivo servido
//                como binario pero que PARECE HTML se interpreta como HTML.
//   CSP sandbox  un documento servido con `default-src 'none'; sandbox` no
//                ejecuta guion, no carga nada y no tiene origen propio. Un SVG
//                así se sigue viendo como imagen y no corre código.
//   frame-ancestors  nadie lo mete en un marco para engañar a un usuario.
//   Disposition  lo que no es imagen ni PDF se descarga en vez de mostrarse.
//
// Con esas cuatro, un SVG o un HTML malicioso que se cuele por el filtro de
// subida sigue siendo inofensivo. Es defensa en profundidad de verdad: no dos
// listas negras, sino un control que no depende de adivinar el ataque.

// Tipos que el navegador puede MOSTRAR sin peligro cuando además va con
// nosniff y la CSP de sandbox. El SVG entra porque la CSP lo neutraliza; sin
// la CSP no debería estar acá.
const TIPOS_MOSTRABLES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml",
  "application/pdf",
  "video/mp4", "video/quicktime",
]);

function aplicarCabecerasDeArchivo(res, tipoDeclarado, nombre = null) {
  const limpio = String(tipoDeclarado || "").split(";")[0].trim().toLowerCase();
  const mostrable = TIPOS_MOSTRABLES.has(limpio);

  res.setHeader("Content-Type", mostrable ? limpio : "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; " +
    "sandbox; frame-ancestors 'none'");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");

  // El nombre va entre comillas y sin saltos de línea: un nombre de archivo con
  // CR o LF adentro partiría la cabecera en dos e inyectaría las que quisiera.
  const seguro = nombre
    ? String(nombre).replace(/[\r\n"\\]/g, "_").slice(0, 120)
    : null;
  const disp = mostrable ? "inline" : "attachment";
  res.setHeader("Content-Disposition",
    seguro ? `${disp}; filename="${seguro}"` : disp);
}

// GOS-46 · Lo que el negocio sube de verdad, y nada más.
//
// Salió de las categorías que el propio Media Center declara más abajo —fotos
// de producto, certificados halal y sanitarios, documentos de operación,
// logos y plantillas de marca, video de cargue— y de los tipos que el filtro
// viejo ya aceptaba a propósito (.psd, .ai para diseño; .zip para entregas).
//
// Si falta uno, se agrega acá con su motivo. Es una línea de trabajo; un
// archivo ejecutándose en el origen de la aplicación es robo de sesión.
const EXTENSIONES_PERMITIDAS = new Set([
  // Imagen
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg",
  // Documento
  ".pdf",
  // Video de operación (cargue, inspección)
  ".mp4", ".mov",
  // Diseño y entregas
  ".psd", ".ai", ".zip",
]);

// Se conserva la lista negra ADEMÁS de la blanca, y no es redundancia inútil:
// si algún día alguien amplía la blanca sin pensarlo, estas siguen cerradas.
// Cuesta una línea y cubre el error humano más probable.
const BLOCKED_EXTENSIONS = new Set([
  ".exe",".dll",".bat",".cmd",".scr",".vbs",".js",".mjs",".msi",".com",".pif",
  ".jar",".sh",".ps1",
  // Las que faltaban y por las que entraba el ataque:
  ".html",".htm",".xhtml",".xht",".shtml",".svgz",".xml",".xsl",".xslt",
  ".phtml",".php",".asp",".aspx",".jsp",".cgi",
]);

// Allowed mime types — GOS-07A: images, docs, video, design, archives
const ALLOWED_MIMES = new Set([
  "image/jpeg","image/png","image/webp","image/gif","image/svg+xml",
  "application/pdf",
  "video/mp4","video/quicktime",
  "application/zip","application/x-zip-compressed","application/x-zip",
  "application/postscript",
  "image/vnd.adobe.photoshop","image/x-photoshop","application/x-photoshop",
  "application/octet-stream",
]);

// multer: memory storage, 50MB limit (expanded for video/zip)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  // GOS-46 · El filtro pasa de lista negra a lista BLANCA de extensiones.
  //
  // EL DEFECTO
  //
  // Eran dos listas independientes: una negra de extensiones y una blanca de
  // tipos MIME. Y la blanca contenía `application/octet-stream`, que es «un
  // binario cualquiera»: un comodín. Como la lista negra no tenía `.html`, el
  // resultado era que esto pasaba el filtro completo:
  //
  //   pagina.html   declarado application/octet-stream   -> PASA
  //   x.xhtml       declarado application/octet-stream   -> PASA
  //   logo.svgz     declarado application/octet-stream   -> PASA
  //   x.mjs         declarado application/octet-stream   -> PASA
  //
  // Comprobado contra el código tal como estaba. Con el proxy reflejando el
  // Content-Type del almacenamiento, un `.html` subido así se servía como HTML
  // desde el origen de la aplicación. No hacía falta ningún truco con SVG.
  //
  // POR QUÉ LISTA BLANCA Y NO UNA LISTA NEGRA MÁS LARGA
  //
  // Agregar `.html`, `.htm`, `.xhtml`, `.svgz`, `.mjs` cerraría estos cinco y
  // dejaría abiertos los que no se me ocurran hoy. Una lista negra tiene que
  // acertar en todo; una blanca solo tiene que nombrar lo que el negocio sube.
  // El que falta se nota al primer intento y se agrega; el que sobra en una
  // lista negra no se nota nunca.
  //
  // El tipo MIME lo declara el navegador y no se puede creer, así que se exige
  // que la EXTENSIÓN esté permitida. El contenido real lo comprueba
  // `validateUploadSecurity` con los bytes, y las cabeceras de
  // `aplicarCabecerasDeArchivo` lo neutralizan al servirlo.
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ext) {
      return cb(new Error("El archivo tiene que traer extensión"), false);
    }
    if (BLOCKED_EXTENSIONS.has(ext)) {
      return cb(new Error(`Extensión bloqueada: ${ext}`), false);
    }
    if (!EXTENSIONES_PERMITIDAS.has(ext)) {
      return cb(new Error(
        `Extensión no permitida: ${ext}. Permitidas: ` +
        [...EXTENSIONES_PERMITIDAS].join(" ")), false);
    }
    cb(null, true);
  },
});

const MEDIA_CATEGORIES = {
  "products/fruits": ["products/fruits/colombia","products/fruits/brazil","products/fruits/peru","products/fruits/chile"],
  "products/live-animals": ["livestock/sheep","livestock/cattle","livestock/goats"],
  "products/meat": ["products/frozen","products/meat"],
  "products/grains": ["products/grains"],
  "products/oils": ["products/oils"],
  "operations": ["operations/inspection","operations/loading","operations/certificates","operations/audit"],
  "certificates": ["certificates/halal","certificates/sgs","certificates/health","certificates/origin"],
  "branding": ["branding/logos","branding/templates"],
  "corporate": ["corporate"],
};

function buildR2Key(category, filename) {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const safe = category.replace(/[^a-z0-9/_-]/g, "-").replace(/\/+/g, "/");
  return `${safe}/${year}/${month}/${filename}`;
}

function sanitizeFilename(original) {
  const ext = path.extname(original).toLowerCase();
  const base = path.basename(original, ext)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "-")
    .replace(/-+/g, "-")
    .substring(0, 60);
  const uid = crypto.randomBytes(4).toString("hex");
  return `${base}-${uid}${ext}`;
}

// Rewrite any stored private S3 URL to the public domain
function fixUrl(url) {
  return r2.rewriteToPublicUrl(url);
}

function serializeAsset(r) {
  return {
    ...r,
    public_url: fixUrl(r.public_url),
    thumbnail_url: fixUrl(r.thumbnail_url),
    tags: JSON.parse(r.tags_json || "[]"),
    metadata: JSON.parse(r.metadata_json || "{}"),
  };
}

// ─── GOS-297 · LA GALERÍA SE ACOTA A QUIEN LA CARGÓ ─────────────────────────
//
// LO QUE SE MIDIÓ
//
// `media_assets` tiene `uploaded_by` y `visibility` desde el principio, y
// **ninguna consulta de este archivo las usaba para filtrar nada**: cualquiera
// con acceso al Media Center veía todo lo que cargó cualquiera. Son dos
// columnas del patrón de GOS-92 —puestas y sin leer— y son justamente las que
// la respuesta 9 del dueño necesita.
//
// LA RESPUESTA 9, ENTERA
//
//   «Esta galería solo ALGUNOS PERFILES deben tener acceso. El resto solo
//    recibir las imágenes en los documentos que emiten, pero la galería solo
//    quien la carga y el super usuario. Determina lo mejor.»
//
// Son dos mitades y hay que cumplir las dos. La primera ya estaba: el acceso al
// módulo exige el rol de medios o la función, no cualquier autenticado. La
// segunda no: faltaba acotar POR AUTOR.
//
// CÓMO SE COMPONEN SIN ROMPER UN TRABAJO REAL
//
// Medido antes de tocar: `PerfilDeImagenes` arma el perfil de imágenes de un
// producto ELIGIENDO del catálogo. Acotar por autor a secas dejaría a esa
// pantalla sin candidatas —y el perfil de imágenes es justamente lo que pone
// las imágenes DENTRO de los documentos, que es la otra mitad de la respuesta—.
//
// Así que el autor acota a quien entra por el NIVEL genérico, y el perfil de
// medios —el «algunos perfiles» de la respuesta— sigue viendo la biblioteca
// entera. Es la lectura que cumple las dos mitades; queda preguntado en P45
// para que el dueño la confirme o la corrija, no asumida en silencio.
//
// EL AUTOR SE COMPARA POR NOMBRE DE USUARIO, Y ME COSTÓ UN DEFECTO PROPIO
//
// `uploaded_by` es TEXT NOT NULL y guarda `req.user.username` —lo escribe así
// la carga, en cuatro sitios—. Mi primera versión de este filtro comparaba
// contra `req.user.id`, y eso en producción **no casa con nada**: la galería
// habría salido VACÍA para todo el que no sea perfil de medios, que es el
// defecto de pantalla en blanco en su peor forma, porque parece una regla
// aplicada.
//
// Mi propia prueba pasó porque sembré el id en esa columna: la siembra y la
// aserción compartieron el mismo malentendido. Lo cazó la restricción NOT NULL
// al obligarme a mirar el tipo de la columna.
//
// Y por eso NO hay filas sin autor: la columna no admite nulo. La nota de
// GOS-141 sobre imágenes huérfanas es de la OTRA biblioteca, donde la columna
// se agregó después.
function veTodaLaBiblioteca(user) {
  return user?.role === "SUPER_ADMIN" || user?.role === "MEDIA_MANAGER";
}

// GET /media — list assets (includes deleted when ?include_deleted=1, MEDIA_MANAGER+ only)
router.get("/", requireMediaAccess, (req, res) => {
  const { category, country, product, search, archived = 0, limit = 100, offset = 0 } = req.query;
  const todas = veTodaLaBiblioteca(req.user);
  // El filtro de autor va EN la consulta y falla cerrado por los PARÁMETROS, no
  // cambiando el texto: la detectora de fugas lee el texto de la sentencia.
  let base = "SELECT * FROM media_assets WHERE status != 'deleted' AND archived = ?"
    + " AND (? = 1 OR uploaded_by IS ?)";
  const filterParams = [+archived, todas ? 1 : 0,
    todas ? null : (req.user?.username ?? null)];
  if (category)  { base += " AND category LIKE ?"; filterParams.push(`${category}%`); }
  if (country)   { base += " AND country_origin = ?"; filterParams.push(country); }
  if (product)   { base += " AND product_relation = ?"; filterParams.push(product); }
  if (search)    { base += " AND (original_name LIKE ? OR tags_json LIKE ? OR subcategory LIKE ?)"; filterParams.push(`%${search}%`,`%${search}%`,`%${search}%`); }
  // `+limit` de "abc" es NaN, y un NaN en el LIMIT de SQLite sale como 500
  // con "datatype mismatch". Un parámetro de URL malo se corrige, no se
  // convierte en un error del servidor.
  const rows = db.prepare(base + " ORDER BY upload_date DESC LIMIT ? OFFSET ?")
    .all(...filterParams, topeLimite(limit, { porDefecto: 100 }), corrimiento(offset))
    .map(serializeAsset);
  const total = db.prepare(base.replace("SELECT *", "SELECT COUNT(*) AS c")).get(...filterParams).c;
  // La respuesta DICE su alcance y por qué puede salir vacía. Una galería en
  // blanco sin explicación es indistinguible de una galería rota, y es el
  // defecto que este proyecto ya pagó diez veces.
  res.json({ assets: rows, total, alcance: todas ? "TODAS" : "PROPIAS",
    ...(rows.length || todas ? {} : { aviso:
      "La galería muestra solo las imágenes que usted cargó. Las que cargó otra " +
      "persona no se listan acá, y las imágenes de los documentos que usted " +
      "emite no dependen de esta pantalla." }) });
});

// GET /media/categories — folder structure
router.get("/categories", (_req, res) => res.json(MEDIA_CATEGORIES));

// GET /media/debug-categories — returns distinct category values stored in DB (admin only)
// Used to diagnose filter mismatches without querying SQLite directly.
router.get("/debug-categories", requireAdmin, (_req, res) => {
  const rows = db.prepare(
    "SELECT category, COUNT(*) AS count FROM media_assets WHERE status != 'deleted' GROUP BY category ORDER BY count DESC"
  ).all();
  const sample = db.prepare(
    "SELECT id, r2_key, category, original_name FROM media_assets WHERE status != 'deleted' ORDER BY id DESC LIMIT 10"
  ).all();
  res.json({ distinct_categories: rows, recent_sample: sample });
});

// NOTE: all static-path routes MUST be declared before /:id — Express matches in order

// GET /media/health/media-center — admin health dashboard for the media centre
router.get("/health/media-center", requireAdmin, async (_req, res) => {
  const t0 = Date.now();
  try {
    // 1. DB asset stats
    const total_assets   = db.prepare("SELECT COUNT(*) AS c FROM media_assets WHERE status != 'deleted'").get().c;
    const by_category    = db.prepare("SELECT category, COUNT(*) AS count FROM media_assets WHERE status != 'deleted' GROUP BY category ORDER BY count DESC").all();
    const missing_thumbnails = db.prepare("SELECT COUNT(*) AS c FROM media_assets WHERE status != 'deleted' AND (thumbnail_url IS NULL OR thumbnail_url = '')").get().c;
    const recent_uploads = db.prepare("SELECT id, original_name, category, upload_date, storage_provider FROM media_assets WHERE status != 'deleted' ORDER BY id DESC LIMIT 5").all();

    // 2. DB file info
    const DB_PATH_LOCAL = fs.existsSync("/data") ? "/data/glvconnect.sqlite" : (process.env.DB_PATH || path.join(__dirname, "../db/glvconnect.sqlite"));
    let db_size_bytes = 0;
    try { db_size_bytes = fs.statSync(DB_PATH_LOCAL).size; } catch { /* ignore */ }

    // 3. R2 info
    const r2Info = { configured: r2.isConfigured(), mode: r2.authMode() };

    // 4. Backup stats (lazy import — backup service may not be loaded yet)
    let backupStats = null;
    try {
      const backupSvc = require("../services/backup");
      backupStats = await backupSvc.getBackupStats();
      backupStats.last_backup = backupSvc.lastBackupResult;
    } catch (e) {
      backupStats = { error: e.message };
    }

    // 5. System info
    const system = {
      uptime_seconds: Math.floor(process.uptime()),
      node_version:   process.version,
      memory_rss:     process.memoryUsage().rss,
    };

    const response_ms = Date.now() - t0;
    res.json({
      ok: true,
      timestamp:    new Date().toISOString(),
      response_ms,
      db: {
        path:        DB_PATH_LOCAL,
        size_bytes:  db_size_bytes,
        persistent:  fs.existsSync("/data"),
      },
      r2: r2Info,
      assets: {
        total_assets,
        by_category,
        missing_thumbnails,
        recent_uploads,
      },
      backups: backupStats,
      system,
    });
  } catch (err) {
    console.error("[health/media-center] Error:", err.message);
    res.status(500).json({ ok: false, error: err.message, response_ms: Date.now() - t0 });
  }
});

router.get("/r2-status", (_req, res) => {
  res.json({
    configured: r2.isConfigured(),
    auth_mode: r2.authMode(),
    bucket: r2.R2_BUCKET_NAME,
    ai_classification: classifier.isEnabled(),
  });
});

// GET /media/r2-ping  — must be BEFORE /:id
router.get("/r2-ping", requireAdmin, async (_req, res) => {
  if (!r2.isConfigured()) return res.status(503).json({ ok: false, error: "R2 not configured" });
  try {
    const result = await r2.ping();
    res.json({ ...result, ai_classification: classifier.isEnabled() });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

// GET /media/r2-raw-list — diagnostic: shows raw CF API response to confirm field names
router.get("/r2-raw-list", requireAdmin, async (_req, res) => {
  if (!r2.isConfigured()) return res.status(503).json({ error: "R2 not configured" });
  const mode = r2.authMode();
  if (mode !== "token") return res.json({ mode, note: "only available in token mode" });
  try {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.R2_API_TOKEN;
    const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${r2.R2_BUCKET_NAME}/objects`;

    // Flat listing — no delimiter
    const flatRes = await fetch(`${base}?limit=10`, { headers: { Authorization: `Bearer ${token}` } });
    const flatBody = await flatRes.json().catch(() => ({}));

    // Delimiter listing — with /
    const delimRes = await fetch(`${base}?limit=10&delimiter=%2F`, { headers: { Authorization: `Bearer ${token}` } });
    const delimBody = await delimRes.json().catch(() => ({}));

    res.json({
      flat: { status: flatRes.status, result_keys: Object.keys(flatBody.result || {}), body: flatBody },
      delimited: { status: delimRes.status, result_keys: Object.keys(delimBody.result || {}), body: delimBody },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /media/r2-traverse-test — deep traversal diagnostic
// Probes 8 specific API call variants and returns raw response shapes as JSON.
// Run from console: fetch('/media/r2-traverse-test', {headers:{Authorization:'Bearer '+localStorage.getItem('glv_token')}}).then(r=>r.json()).then(d=>console.log(JSON.stringify(d,null,2)))
router.get("/r2-traverse-test", requireAdmin, async (_req, res) => {
  if (!r2.isConfigured()) return res.status(503).json({ error: "R2 not configured" });
  if (r2.authMode() !== "token") return res.json({ note: "only available in token mode" });
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.R2_API_TOKEN;
  const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${r2.R2_BUCKET_NAME}/objects`;

  async function probe(params) {
    const url = `${base}?${new URLSearchParams(params)}`;
    try {
      const r2res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const body = await r2res.json().catch(() => ({}));
      const result = body.result || body;
      const objects  = result?.objects  || (Array.isArray(result) ? result : []);
      const prefixes = result?.delimitedPrefixes || result?.commonPrefixes || result?.prefixes || [];
      return {
        http_status:      r2res.status,
        ok:               r2res.ok,
        body_keys:        Object.keys(body),
        result_keys:      Object.keys(result || {}),
        objects_count:    objects.length,
        prefixes_count:   prefixes.length,
        first_obj:        objects[0] || null,
        first_obj_fields: objects[0] ? Object.keys(objects[0]) : [],
        first_prefix:     prefixes[0] || null,
        is_truncated:     result?.is_truncated,
        truncated:        result?.truncated,
        cursor:           result?.cursor,
        result_info:      body?.result_info || null,
      };
    } catch (e) {
      return { error: e.message };
    }
  }

  const results = {};
  // Baseline: confirmed working in previous session
  results.A_root_nodelim_limit10   = await probe({ limit: "10" });
  // What listObjects actually sends now (limit=1000, no delimiter)
  results.B_root_nodelim_limit1000 = await probe({ limit: "1000" });
  // Root with delimiter (old approach — shows top-level folder grouping)
  results.C_root_delim_limit10     = await probe({ limit: "10", delimiter: "/" });
  // Sub-prefix: products/ (no delimiter, small limit — expected: all live-animal files)
  results.D_products_nodelim       = await probe({ limit: "10", prefix: "products/" });
  // Sub-prefix: products/ WITH delimiter (expected: delimitedPrefixes: ["products/live-animals/"])
  results.E_products_delim         = await probe({ limit: "10", prefix: "products/", delimiter: "/" });
  // Deeper: products/live-animals/ (no delimiter — expected: all files under this path)
  results.F_live_animals_nodelim   = await probe({ limit: "10", prefix: "products/live-animals/" });
  // Leaf level: products/live-animals/2026/05/ (expected: actual image files)
  results.G_leaf_nodelim           = await probe({ limit: "10", prefix: "products/live-animals/2026/05/" });
  // Leaf with delimiter (control — should return the files, not sub-prefixes)
  results.H_leaf_delim             = await probe({ limit: "10", prefix: "products/live-animals/2026/05/", delimiter: "/" });

  res.json({ bucket: r2.R2_BUCKET_NAME, tests: results });
});

// ─── Media Auto-Binding Engine ───────────────────────────────────────────────
// NOTE: both /bind and /bind-preview are static-path routes and MUST appear
// before the /:id wildcard route below.

const { bindMedia, validateProductAssetMatch,
        validarPerfilDeProducto } = require("../services/mediaBinding");

// POST /media/bind — smart media binding for SCO/FCO document generation
// Body: { category, productCode, origin, tags[], limit }  (all optional; limit defaults to 6)
// productCode (e.g. "CATTLE") resolves an explicit MediaProfile first; category
// scoring is only consulted as a fallback — see services/mediaBinding.js.
router.post("/bind", requireMediaAccess, (req, res) => {
  try {
    const { category, productCode, origin, tags = [], limit = 6 } = req.body || {};
    const result = bindMedia(db, { category, productCode, origin, tags: Array.isArray(tags) ? tags : [], limit: Number(limit) || 6 });
    res.json(result);
  } catch (err) {
    console.error("[POST /media/bind] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /media/bind-preview — same as POST /bind but via query params (easy testing)
// Query: ?category=LIVE_ANIMALS&productCode=CATTLE&origin=Brazil&limit=6
router.get("/bind-preview", requireMediaAccess, (req, res) => {
  try {
    const { category, productCode, origin, limit = 6 } = req.query;
    const result = bindMedia(db, { category, productCode, origin, tags: [], limit: Number(limit) || 6 });
    res.json(result);
  } catch (err) {
    console.error("[GET /media/bind-preview] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Product Master & Media Resolver admin endpoints (Phase 3B) ─────────────
// NOTE: must stay above the GET /:id wildcard route below.

// GET /media/products-report — administration report (Step 6):
// products without a media profile, products on category fallback, and
// products fully migrated to an explicit product-level image.
router.get("/products-report", requireMediaAccess, (req, res) => {
  try {
    const products = db.prepare(
      "SELECT product_code, category, name_es, name_en FROM product_master WHERE active = 1 ORDER BY category, product_code"
    ).all();
    const profiles = db.prepare("SELECT * FROM media_profiles").all();
    const profileMap = new Map(profiles.map(p => [p.product_code, p]));

    const withoutProfile = [];
    const usingFallback = [];
    const fullyMigrated = [];
    // Phase 3D — administrative report: Product / Media Status / Profile Count / Fallback Used
    const report = [];

    for (const p of products) {
      const profile = profileMap.get(p.product_code);

      if (!profile || !profile.main_asset_id) {
        withoutProfile.push(p);
        report.push({
          product: p.product_code,
          category: p.category,
          mediaStatus: "NO_MEDIA",
          profileCount: 0,
          fallbackUsed: true,
        });
        continue;
      }

      const asset = db.prepare("SELECT id, status, archived FROM media_assets WHERE id = ?").get(profile.main_asset_id);
      if (!asset || asset.status !== "active" || asset.archived) {
        usingFallback.push({ ...p, reason: "main_asset_id references a missing/inactive/archived asset" });
        report.push({
          product: p.product_code,
          category: p.category,
          mediaStatus: "FALLBACK_ONLY",
          profileCount: 0,
          fallbackUsed: true,
        });
        continue;
      }

      let secondaryIds = [];
      try { secondaryIds = JSON.parse(profile.secondary_asset_ids || "[]"); } catch (_) { secondaryIds = []; }
      const profileCount = 1 + secondaryIds.length + (profile.branding_asset_id ? 1 : 0);
      const mediaStatus = secondaryIds.length > 0 && profile.branding_asset_id ? "FULLY_CONFIGURED" : "PARTIAL";

      fullyMigrated.push(p);
      report.push({
        product: p.product_code,
        category: p.category,
        mediaStatus,
        profileCount,
        fallbackUsed: false,
      });
    }

    res.json({
      report,
      withoutProfile,
      usingFallback,
      fullyMigrated,
      summary: {
        total: products.length,
        withoutProfile: withoutProfile.length,
        usingFallback: usingFallback.length,
        fullyMigrated: fullyMigrated.length,
      },
    });
  } catch (err) {
    console.error("[GET /media/products-report] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /media/product-profiles/:productCode — fetch the current MediaProfile for a product
router.get("/product-profiles/:productCode", requireMediaAccess, (req, res) => {
  const profile = db.prepare("SELECT * FROM media_profiles WHERE product_code = ?").get(req.params.productCode);
  res.json(profile || null);
});

// POST /media/product-profiles/:productCode — assign explicit imagery to a product (curation)
// Body: { mainAssetId, secondaryAssetIds: [], brandingAssetId }
// Rejects mainAssetId if it fails the sibling-product keyword check (Step 5).
router.post("/product-profiles/:productCode", requireMediaWrite, (req, res) => {
  try {
    const { productCode } = req.params;
    const { mainAssetId, secondaryAssetIds = [], brandingAssetId } = req.body || {};

    const product = db.prepare("SELECT * FROM product_master WHERE product_code = ?").get(productCode);
    if (!product) return res.status(404).json({ error: "Producto no encontrado en Product Master" });

    // GOS-184 · Se comprueban las TRES, no solo la principal. Antes la galería
    // admitía la foto de un producto hermano y el número de un activo borrado
    // —que en pantalla es una imagen rota— mientras la principal quedaba
    // vigilada.
    const v = validarPerfilDeProducto(db, productCode,
      { mainAssetId, secondaryAssetIds, brandingAssetId });
    if (!v.ok) {
      for (const p of v.problemas) {
        console.warn(`[media-bind] rejected ${productCode} ${p.papel}: ${p.detail}`);
      }
      return res.status(409).json({ ok: false, error: "PERFIL_INVALIDO",
        problemas: v.problemas,
        detail: v.problemas.map(p => `${p.papel}: ${p.detail}`).join(" · ") });
    }

    db.prepare(`
      INSERT INTO media_profiles (product_code, main_asset_id, secondary_asset_ids, branding_asset_id, updated_at, updated_by)
      VALUES (?, ?, ?, ?, datetime('now'), ?)
      ON CONFLICT(product_code) DO UPDATE SET
        main_asset_id       = excluded.main_asset_id,
        secondary_asset_ids = excluded.secondary_asset_ids,
        branding_asset_id   = excluded.branding_asset_id,
        updated_at          = excluded.updated_at,
        updated_by          = excluded.updated_by
    `).run(
      productCode,
      mainAssetId || null,
      JSON.stringify(Array.isArray(secondaryAssetIds) ? secondaryAssetIds : []),
      brandingAssetId || null,
      req.user?.username || "system"
    );

    res.json({ ok: true, product_code: productCode,
               ...(v.aviso ? { aviso: v.aviso } : {}) });
  } catch (err) {
    console.error("[POST /media/product-profiles/:productCode] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /media/proxy — server-side proxy for R2 public URLs (bypasses browser CORS for PDF base64)
// Query: ?url=<encoded_r2_url>
router.get("/proxy", requireMediaAccess, guard(async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).json({ error: "url query param required" });
  let target;
  try {
    target = new URL(decodeURIComponent(url));
  } catch {
    return res.status(400).json({ error: "Invalid url encoding" });
  }
  // GOS-46 · El permiso de host sale de `r2.hostsPublicos()`, que lo deriva de
  // la misma configuración con la que el sistema ARMA sus URLs.
  //
  // Antes decía:
  //
  //   const isR2Host = target.hostname.endsWith(".r2.dev") ||
  //                    target.hostname.endsWith(".r2.cloudflarestorage.com");
  //
  // Esos sufijos son de Cloudflare, no de GLV. Cualquiera abre un bucket ahí,
  // sube `pagina.html` y pide `/media/proxy?url=https://suyo.r2.dev/pagina.html`:
  // el servidor se lo traía y lo servía desde el origen de la aplicación con el
  // Content-Type que el atacante pusiera. Robo de sesión sin subir nada a GLV.
  const permitidos = r2.hostsPublicos();
  if (permitidos.size === 0) {
    // Falla cerrado. Sin almacenamiento configurado no hay nada legítimo que
    // traer, y dejarlo abierto convierte el proxy en un traedor de lo que sea.
    return res.status(503).json({ error: "STORAGE_NOT_CONFIGURED" });
  }
  const hostPermitido = target.protocol === "https:" && permitidos.has(target.hostname);
  if (!hostPermitido) {
    console.warn("[proxy] Host no permitido:", target.hostname);
    return res.status(403).json({ error: "URL not from allowed domain",
      detail: "El proxy solo trae archivos del almacenamiento configurado de " +
              "este sistema. Un sufijo compartido como .r2.dev no basta: " +
              "cualquiera puede tener un bucket ahí." });
  }
  // GOS-262 · Acá había `console.log("[proxy] Fetching R2 asset:", hostname)`,
  // una escritura sincrónica por CADA imagen servida —el camino más caliente
  // del sistema— y el único dato que traía era el hostname, que es siempre el
  // mismo. Costo por petición, cero información. El registro estructurado de
  // `middleware/requestLogger.js` ya deja la ruta, el estado y la duración.
  try {
    const https = require("https");
    const upstreamRequest = https.get(target, { timeout: 10000 }, (upstream) => {
      if (upstream.statusCode !== 200) {
        upstream.resume();
        res.status(upstream.statusCode || 502).json({ error: "Upstream error" });
        return;
      }
      // GOS-46 · El Content-Type NO se refleja: se traduce contra una lista.
      //
      // EL DEFECTO
      //
      // Decía `upstream.headers["content-type"]` y lo pasaba tal cual. Quien
      // controlara el archivo controlaba con qué tipo lo servía el ORIGEN DE LA
      // APLICACIÓN, donde vive la cookie de sesión. `text/html` o
      // `image/svg+xml` ahí es ejecución de guion con la sesión de quien abra:
      // el atacante le lee la cartera de clientes, concede permisos, lo que el
      // nivel de la víctima alcance.
      //
      // Un tipo que no esté en la lista no se bloquea: se sirve como binario
      // para descargar. Bloquearlo rompería un archivo legítimo con un tipo
      // raro, y lo que hay que quitar no es el archivo, es su capacidad de
      // ejecutarse.
      aplicarCabecerasDeArchivo(res, upstream.headers["content-type"]);
      res.setHeader("Cache-Control", "private, max-age=3600");
      upstream.pipe(res);
    });
    upstreamRequest.on("timeout", () => upstreamRequest.destroy(new Error("Upstream timeout")));
    upstreamRequest.on("error", (err) => {
      console.error("[GET /media/proxy] fetch error:", err.message);
      res.status(502).json({ error: "Failed to fetch upstream" });
    });
  } catch (err) {
    console.error("[GET /media/proxy] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
}));

// GET /media/:id
// ─── GOS-298 · EL DETALLE SE ACOTA IGUAL QUE LA LISTA ───────────────────────
//
// GOS-297 acotó la LISTA a quien cargó cada imagen, y dejó esta abierta: leía
// por id a secas, así que la regla se saltaba **adivinando un número**. Es el
// mismo patrón de «dos puertas al mismo cuarto» que el propio GOS-297 encontró
// entre las dos bibliotecas, ahora dentro del mismo módulo.
//
// 404 Y NO 403: decir «no tiene permiso» ya revela que esa imagen existe, y
// quién la cargó. Es la convención del resto del sistema.
//
// LO QUE SIGUE ABIERTO A PROPÓSITO, Y POR QUÉ
//
// `GET /bind-preview` elige imágenes por categoría y producto para ponerlas
// DENTRO de los documentos. Ésa es literalmente la otra mitad de la respuesta 9
// del dueño —«el resto solo recibir las imágenes en los documentos que
// emiten»—, así que acotarla por autor rompería lo que él pidió que funcionara.
//
// `GET /proxy` recibe una URL, no un id: no lista ni busca nada de la galería,
// y tiene sus propias guardas de host.
//
// Las ESCRITURAS —`PATCH`, `DELETE`, archivar, restaurar— siguen gobernadas por
// `requireMediaWrite`. La respuesta 9 habla de quién VE la galería; quién la
// edita es otra pregunta y no se decide de rebote acá.
router.get("/:id", requireMediaAccess, (req, res) => {
  const todas = veTodaLaBiblioteca(req.user);
  // El filtro va EN la consulta y falla cerrado por los PARÁMETROS, no
  // cambiando el texto de la sentencia.
  const row = db.prepare(
    "SELECT * FROM media_assets WHERE id = ? AND (? = 1 OR uploaded_by IS ?)")
    .get(req.params.id, todas ? 1 : 0,
         todas ? null : (req.user?.username ?? null));
  if (!row) return res.status(404).json({ error: "No encontrado" });
  res.json(serializeAsset(row));
});

// Flat allowlist of valid upload category prefixes derived from MEDIA_CATEGORIES
const ALLOWED_CATEGORY_PREFIXES = new Set([
  "general",
  ...Object.keys(MEDIA_CATEGORIES),
  ...Object.values(MEDIA_CATEGORIES).flat(),
]);

function isCategoryAllowed(cat) {
  if (!cat) return true; // defaults to "general"
  const normalized = cat.replace(/\/+$/, "");
  if (ALLOWED_CATEGORY_PREFIXES.has(normalized)) return true;
  // allow sublevel paths that start with a known prefix
  for (const prefix of ALLOWED_CATEGORY_PREFIXES) {
    if (normalized.startsWith(prefix + "/")) return true;
  }
  return false;
}

// POST /media/upload — single or multiple files (up to 50)
router.post("/upload", requireMediaWrite, upload.array("files", 50), guard(async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: "Sin archivos" });

  let { category = "general", subcategory, country_origin, product_relation,
        operation_relation, document_relation, tags } = req.body;

  if (!isCategoryAllowed(category)) {
    return res.status(400).json({ error: `Categoría no permitida: "${category}"` });
  }

  const tagsArr = tags ? (typeof tags === "string" ? JSON.parse(tags) : tags) : [];
  const uploaded = [];

  for (const file of req.files) {
    // A) Magic bytes + SVG security validation
    const secCheck = validateUploadSecurity(file.buffer, file.mimetype, file.originalname);
    if (!secCheck.ok) {
      uploaded.push({ error: `Security validation failed: ${secCheck.reason}`, originalname: file.originalname });
      continue;
    }

    try {
      const checksum = crypto.createHash("sha256").update(file.buffer).digest("hex");

      // B) Duplicate detection — full record returned
      const existing = db.prepare("SELECT id, r2_key, public_url FROM media_assets WHERE checksum_hash = ? AND status != 'deleted'").get(checksum);
      if (existing) {
        uploaded.push({ duplicate: true, existing_id: existing.id, existing_url: fixUrl(existing.public_url), originalname: file.originalname });
        continue;
      }

      // AI classification (runs in parallel with image processing — non-blocking)
      let aiResult = null;
      const aiPromise = classifier.classifyImage(file.buffer, file.mimetype).then(r => { aiResult = r; }).catch(() => {});

      const isImage = file.mimetype.startsWith("image/");
      let thumbUrl = null;
      let thumbKey = null;
      let width = null;
      let height = null;
      let uploadBuffer = file.buffer;

      if (isImage && !r2.isConfigured()) {
        await aiPromise;
        const record = db.prepare(`
          INSERT INTO media_assets (filename,original_name,mime_type,extension,category,subcategory,
            country_origin,product_relation,operation_relation,document_relation,uploaded_by,
            file_size,checksum_hash,r2_key,tags_json,metadata_json,status,storage_provider)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(sanitizeFilename(file.originalname), file.originalname, file.mimetype,
          path.extname(file.originalname).slice(1),
          aiResult?.category || category, aiResult?.subcategory || subcategory || null,
          aiResult?.country_origin || country_origin || null,
          aiResult?.product_relation || product_relation || null,
          operation_relation||null, document_relation||null, req.user.username,
          file.size, checksum, "pending",
          JSON.stringify([...new Set([...(aiResult?.tags||[]), ...tagsArr])]),
          "{}", "pending", "r2");
        uploaded.push({ id: record.lastInsertRowid, pending: true, message: "R2 not configured" });
        continue;
      }

      if (isImage) {
        const sharp = getSharp();
        const meta = await sharp(file.buffer).metadata();
        width = meta.width; height = meta.height;
        if (file.size > 2 * 1024 * 1024) {
          uploadBuffer = await sharp(file.buffer).resize({ width: 2400, withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
        }
        const thumbBuffer = await sharp(file.buffer).resize({ width: 400, height: 300, fit: "cover" }).webp({ quality: 75 }).toBuffer();

        // Wait for AI before building the final key so we can use the smart name
        await aiPromise;

        const effectiveCategory = aiResult?.category || category;
        const smartBase = aiResult?.smart_name
          ? `${aiResult.smart_name.substring(0, 60)}-${crypto.randomBytes(4).toString("hex")}`
          : null;
        const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
        const filename = smartBase ? `${smartBase}${ext}` : sanitizeFilename(file.originalname);
        const r2Key = buildR2Key(effectiveCategory, filename);

        thumbKey = `thumbnails/${r2Key.replace(/\.[^.]+$/, ".webp")}`;
        thumbUrl = await r2.uploadObject(thumbKey, thumbBuffer, "image/webp");

        const publicUrl = await r2.uploadObject(r2Key, uploadBuffer, file.mimetype);
        const mergedTags = [...new Set([...(aiResult?.tags || []), ...tagsArr])];

        const record = db.prepare(`
          INSERT INTO media_assets (filename,original_name,mime_type,extension,category,subcategory,
            country_origin,product_relation,operation_relation,document_relation,uploaded_by,
            file_size,image_width,image_height,public_url,thumbnail_url,checksum_hash,r2_key,
            thumbnail_key,tags_json,metadata_json,status,storage_provider)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(filename, file.originalname, file.mimetype, path.extname(filename).slice(1),
          effectiveCategory,
          aiResult?.subcategory || subcategory || null,
          aiResult?.country_origin || country_origin || null,
          aiResult?.product_relation || product_relation || null,
          operation_relation||null, document_relation||null, req.user.username,
          file.size, width, height, publicUrl, thumbUrl, checksum, r2Key,
          thumbKey, JSON.stringify(mergedTags),
          JSON.stringify({ ai_classified: !!aiResult, ai_confidence: aiResult?.confidence }),
          "active", "r2");

        mediaAudit(req, "UPLOAD_MEDIA", record.lastInsertRowid);

        uploaded.push({
          id: record.lastInsertRowid,
          filename,
          public_url: fixUrl(publicUrl),
          thumbnail_url: fixUrl(thumbUrl),
          ai_classified: !!aiResult,
          ai_category: aiResult?.category,
          ai_tags: aiResult?.tags,
        });
        continue;
      }

      // Non-image (PDF, etc.)
      await aiPromise;
      const filename = sanitizeFilename(file.originalname);
      const r2Key = buildR2Key(category, filename);
      const publicUrl = await r2.uploadObject(r2Key, uploadBuffer, file.mimetype);

      const record = db.prepare(`
        INSERT INTO media_assets (filename,original_name,mime_type,extension,category,subcategory,
          country_origin,product_relation,operation_relation,document_relation,uploaded_by,
          file_size,public_url,checksum_hash,r2_key,tags_json,metadata_json,status,storage_provider)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(filename, file.originalname, file.mimetype, path.extname(filename).slice(1),
        category, subcategory||null, country_origin||null, product_relation||null,
        operation_relation||null, document_relation||null, req.user.username,
        file.size, publicUrl, checksum, r2Key,
        JSON.stringify(tagsArr), "{}", "active", "r2");

      mediaAudit(req, "UPLOAD_MEDIA", record.lastInsertRowid);

      uploaded.push({ id: record.lastInsertRowid, filename, public_url: fixUrl(publicUrl) });
    } catch (err) {
      console.error("Upload error:", err.message);
      uploaded.push({ error: err.message, originalname: file.originalname });
    }
  }

  res.status(201).json({ uploaded });
}));

// PATCH /media/:id — update metadata/tags/relations
router.patch("/:id", requireMediaWrite, (req, res) => {
  // Sin esta comprobación el UPDATE no afecta ninguna fila, el SELECT final
  // devuelve undefined y `serializeAsset` revienta al leer `public_url`: un
  // 500 donde corresponde un 404.
  const existe = db.prepare("SELECT id FROM media_assets WHERE id = ?").get(req.params.id);
  if (!existe) return res.status(404).json({ error: "Activo no encontrado" });

  const { category, subcategory, country_origin, product_relation, operation_relation,
          document_relation, tags, visibility, language, author_id, dam_version } = req.body;
  const sets = ["updated_at = datetime('now')"]; const params = [];
  if (category !== undefined)           { sets.push("category = ?");          params.push(category); }
  if (subcategory !== undefined)        { sets.push("subcategory = ?");        params.push(subcategory); }
  if (country_origin !== undefined)     { sets.push("country_origin = ?");     params.push(country_origin); }
  if (product_relation !== undefined)   { sets.push("product_relation = ?");   params.push(product_relation); }
  if (operation_relation !== undefined) { sets.push("operation_relation = ?"); params.push(operation_relation); }
  if (document_relation !== undefined)  { sets.push("document_relation = ?");  params.push(document_relation); }
  if (tags !== undefined)               { sets.push("tags_json = ?");          params.push(JSON.stringify(tags)); }
  if (visibility !== undefined)         { sets.push("visibility = ?");         params.push(visibility); }
  if (language !== undefined)           { sets.push("language = ?");           params.push(language); }
  if (author_id !== undefined)          { sets.push("author_id = ?");          params.push(author_id); }
  if (dam_version !== undefined)        { sets.push("dam_version = ?");        params.push(dam_version); }
  params.push(req.params.id);
  db.prepare(`UPDATE media_assets SET ${sets.join(",")} WHERE id = ?`).run(...params);
  mediaAudit(req, "UPDATE_MEDIA", req.params.id);
  res.json(serializeAsset(db.prepare("SELECT * FROM media_assets WHERE id = ?").get(req.params.id)));
});

// DELETE /media/:id — SOFT DELETE only (file stays in R2, recoverable)
router.delete("/:id", requireMediaWrite, (req, res) => {
  const row = db.prepare("SELECT id, r2_key, status FROM media_assets WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "No encontrado" });
  if (row.status === "deleted") return res.status(409).json({ error: "El archivo ya está eliminado" });
  db.prepare("UPDATE media_assets SET status = 'deleted', dam_status = 'DELETED' WHERE id = ?").run(req.params.id);
  mediaAudit(req, "DELETE_MEDIA", req.params.id);
  res.json({ ok: true });
});

// POST /media/:id/restore — restore soft-deleted asset (MEDIA_MANAGER or COMPLIANCE+)
router.post("/:id/restore", requireMediaWrite, (req, res) => {
  const row = db.prepare("SELECT id, status FROM media_assets WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "No encontrado" });
  if (row.status !== "deleted") return res.status(409).json({ error: "El archivo no está eliminado" });
  db.prepare("UPDATE media_assets SET status = 'active', dam_status = 'ACTIVE' WHERE id = ?").run(req.params.id);
  mediaAudit(req, "RESTORE_MEDIA", req.params.id);
  res.json({ ok: true, restored_id: Number(req.params.id) });
});

// POST /media/:id/archive — archive/unarchive (toggle)
router.post("/:id/archive", requireMediaWrite, (req, res) => {
  const row = db.prepare("SELECT id, archived FROM media_assets WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "No encontrado" });
  const newArchived = row.archived ? 0 : 1;
  db.prepare("UPDATE media_assets SET archived = ?, dam_status = ? WHERE id = ?")
    .run(newArchived, newArchived ? "ARCHIVED" : "ACTIVE", req.params.id);
  mediaAudit(req, newArchived ? "ARCHIVE_MEDIA" : "UNARCHIVE_MEDIA", req.params.id);
  res.json({ ok: true, archived: !!newArchived });
});

// DELETE /media/:id/purge — HARD DELETE from R2 (SUPER_ADMIN only)
router.delete("/:id/purge", requireAdmin, guard(async (req, res) => {
  const row = db.prepare("SELECT id, r2_key, thumbnail_key, status FROM media_assets WHERE id = ?").get(req.params.id);
  if (!row) return res.status(404).json({ error: "No encontrado" });
  if (row.status !== "deleted") return res.status(409).json({ error: "El archivo debe estar en papelera antes de purgar. Use DELETE primero." });
  try {
    if (row.r2_key && r2.isConfigured())       await r2.deleteObject(row.r2_key);
    if (row.thumbnail_key && r2.isConfigured()) await r2.deleteObject(row.thumbnail_key);
  } catch (e) { console.warn("[purge] R2 delete warning:", e.message); }
  db.prepare("DELETE FROM media_assets WHERE id = ?").run(req.params.id);
  mediaAudit(req, "PURGE_MEDIA", req.params.id);
  res.json({ ok: true, purged_id: Number(req.params.id) });
}));

// ─── GOS-299 · LA TERCERA PUERTA A LA MISMA GALERÍA ─────────────────────────
//
// GOS-297 acotó la lista, GOS-298 el detalle, y ésta seguía abierta: leía la
// biblioteca entera por categoría, sin mirar quién cargó cada imagen. Tres
// puertas al mismo cuarto, cerradas de a una por ciclo, y es mi propio arreglo
// el que quedaba incompleto las dos veces.
//
// SU COMENTARIO DECÍA «smart matching for SCO/FCO», Y NO ES VERDAD
//
// Si alimentara los documentos quedaría abierta, como `bind-preview`: ésa es la
// otra mitad de la respuesta 9 del dueño. Lo medí en vez de creerle al
// comentario: su ÚNICO consumidor es `MediaCenterModal`, que es un SELECTOR
// —el usuario elige una imagen— y que además **está exportado y nadie lo
// importa**. O sea que esta ruta no alimenta ningún documento: es una puerta de
// la galería cuyo único usuario es código muerto.
//
// Se acota en vez de borrarse. Borrar una ruta que alguien puede estar por
// cablear es una decisión sobre el producto; cerrarla es la regla que el dueño
// ya dio. El selector muerto queda nombrado en la cola de trabajo, no borrado
// de rebote.
router.get("/match/:category", requireMediaAccess, (req, res) => {
  const { country, limit = 6 } = req.query;
  const todas = veTodaLaBiblioteca(req.user);
  // El filtro va EN la consulta y falla cerrado por los PARÁMETROS.
  let sql = "SELECT * FROM media_assets WHERE status = 'active' AND archived = 0"
    + " AND (? = 1 OR uploaded_by IS ?)";
  const params = [todas ? 1 : 0, todas ? null : (req.user?.username ?? null)];
  const catMap = {
    "LIVE_ANIMALS": "products/live-animals", "LIVESTOCK": "products/live-animals",
    "FROZEN_MEAT": "products/meat", "FROZEN_POULTRY": "products/meat",
    "CANNED_MEAT": "products/meat",
    "COLOMBIAN_EXOTIC_FRUITS": "products/fruits/colombia",
    "FRUIT_PRODUCTS": "products/fruits",
    "COMMODITIES": "products/grains", "BEANS": "products/grains",
    "LENTILS": "products/grains", "CHICKPEAS": "products/grains",
    "OILS": "products/oils",
  };
  const mediaCat = catMap[req.params.category] || "products";
  sql += " AND category LIKE ?"; params.push(`${mediaCat}%`);
  if (country) { sql += " AND (country_origin = ? OR country_origin IS NULL)"; params.push(country); }
  sql += " ORDER BY upload_date DESC LIMIT ?"; params.push(topeLimite(limit, { porDefecto: 6 }));
  const rows = db.prepare(sql).all(...params).map(serializeAsset);
  res.json(rows);
});

// GET /media/reconcile/status — R2 object count vs DB record count
router.get("/reconcile/status", requireAdmin, async (_req, res) => {
  if (!r2.isConfigured()) return res.json({ configured: false });
  try {
    const [r2Count, dbCount] = await Promise.all([
      r2.listObjects("", 20000).then(arr =>
        arr.filter(o => !o.key.startsWith("thumbnails/") && !o.key.endsWith("/")).length
      ),
      Promise.resolve(db.prepare("SELECT COUNT(*) AS c FROM media_assets WHERE status != 'deleted'").get().c),
    ]);
    res.json({ r2_objects: r2Count, db_records: dbCount, in_sync: r2Count <= dbCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /media/reconcile — scan ALL R2 objects (full cursor pagination), restore missing DB records
// GOS-71 · `_req` PASÓ A `req`, Y NO ERA COSMÉTICO
//
// Este manejador se declaraba `(_req, res)` y su cuerpo llama
// `bitacora(req, { ... username: req.user.username, ip: req.ip })`. `req` no
// existía ahí: lanzaba `ReferenceError`.
//
// Y el efecto no era un 500, que se habría notado. La llamada está dentro de un
// `try { } catch { /* audit failures must not break reconcile */ }`, así que el
// error se lo tragaba el catch: `/media/reconcile` RESTAURA registros de medios
// —una acción administrativa que toca el inventario de archivos— y NUNCA dejaba
// rastro en la bitácora. En silencio.
//
// Lo encontró el detector de `_req` que escribí en este mismo commit después de
// que ese defecto me mordiera seis veces a mí. No era mío.
router.post("/reconcile", requireAdmin, guard(async (req, res) => {
  if (!r2.isConfigured()) return res.status(503).json({ error: "R2 not configured" });

  const MIME_MAP = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
    webp: "image/webp", gif: "image/gif", svg: "image/svg+xml",
    pdf: "application/pdf",
  };

  function categoryFromKey(key) {
    const parts = key.split("/");
    const yearIdx = parts.findIndex(p => /^\d{4}$/.test(p));
    if (yearIdx > 0) return parts.slice(0, yearIdx).join("/");
    return parts.slice(0, -1).join("/") || "general";
  }

  try {
    console.log("[reconcile] Starting — listing all R2 objects with full cursor pagination...");
    const allObjects = await r2.listObjects("", 20000);
    console.log(`[reconcile] listObjects returned ${allObjects.length} total objects`);

    const mainAssets = allObjects.filter(o => !o.key.startsWith("thumbnails/") && !o.key.endsWith("/"));
    const thumbIndex = new Set(allObjects.filter(o => o.key.startsWith("thumbnails/")).map(o => o.key));
    console.log(`[reconcile] R2 total=${allObjects.length} main=${mainAssets.length} thumbs=${thumbIndex.size}`);

    // Sample first 3 keys for visibility in the server logs
    mainAssets.slice(0, 3).forEach((o, i) =>
      console.log(`[reconcile] sample[${i}] key="${o.key}" size=${o.size}`)
    );

    const existingKeys = new Set(
      db.prepare("SELECT r2_key FROM media_assets WHERE r2_key IS NOT NULL AND status != 'deleted'").all().map(r => r.r2_key)
    );
    console.log(`[reconcile] DB existing r2_key count: ${existingKeys.size}`);

    const insert = db.prepare(`
      INSERT INTO media_assets
        (filename, original_name, mime_type, extension, category, uploaded_by,
         file_size, public_url, thumbnail_url, r2_key, thumbnail_key,
         tags_json, metadata_json, status, storage_provider, upload_date, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);

    const toInsert = [];
    let skippedDuplicate = 0;
    for (const obj of mainAssets) {
      if (existingKeys.has(obj.key)) { skippedDuplicate++; continue; }
      const filename  = obj.key.split("/").pop();
      const ext       = (filename.split(".").pop() || "").toLowerCase();
      const mimeType  = MIME_MAP[ext] || "application/octet-stream";
      const category  = categoryFromKey(obj.key);
      const publicUrl = r2.buildPublicUrl(obj.key);
      const thumbKey  = `thumbnails/${obj.key.replace(/\.[^.]+$/, ".webp")}`;
      const thumbUrl  = thumbIndex.has(thumbKey) ? r2.buildPublicUrl(thumbKey) : null;
      const uploadedAt = (obj.uploaded || new Date().toISOString()).slice(0, 19).replace("T", " ");
      toInsert.push([
        filename, filename, mimeType, ext, category, "reconcile",
        obj.size || 0, publicUrl, thumbUrl, obj.key,
        thumbUrl ? thumbKey : null,
        "[]", JSON.stringify({ reconciled: true, reconciled_at: new Date().toISOString() }),
        "active", "r2", uploadedAt, new Date().toISOString().slice(0, 19).replace("T", " "),
      ]);
    }

    console.log(`[reconcile] to_insert=${toInsert.length} skipped_duplicate=${skippedDuplicate}`);

    if (toInsert.length > 0) {
      try {
        db.transaction(() => { toInsert.forEach(row => insert.run(...row)); })();
        console.log(`[reconcile] DB transaction committed — ${toInsert.length} rows inserted`);
      } catch (dbErr) {
        console.error(`[reconcile] DB transaction failed: ${dbErr.message}`);
        throw dbErr;
      }
    } else {
      console.log("[reconcile] Nothing to insert — all scanned objects already indexed or mainAssets empty");
    }

    const totalInDb = db.prepare("SELECT COUNT(*) AS c FROM media_assets WHERE status != 'deleted'").get().c;
    console.log(`[reconcile] Done. scanned=${mainAssets.length} restored=${toInsert.length} skipped=${skippedDuplicate} totalInDb=${totalInDb}`);
    // D) Audit log for reconcile
    try {
      bitacora(req, {
        action: `media_reconcile:restored=${toInsert.length}`,
        username: req.user.username,
        docId: null,
        ip: req.ip
      });
    } catch { /* audit failures must not break reconcile */ }
    res.json({
      ok: true,
      scanned: mainAssets.length,
      already_indexed: skippedDuplicate,
      restored: toInsert.length,
      total_in_db: totalInDb,
    });
  } catch (err) {
    console.error("[reconcile] Error:", err.message, err.stack);
    res.status(500).json({ ok: false, error: err.message });
  }
}));

module.exports = router;
