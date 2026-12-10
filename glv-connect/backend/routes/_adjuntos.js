"use strict";
// Adjuntos de documentos: recibos de campo, facturas de terceros, fotos.
//
// Lo pidió el dueño: «poder tener la opción de cargar archivos en PDF o JPG de
// recibos de campo o facturas de terceros».
//
// POR QUÉ ESTO ES UN ARCHIVO COMPARTIDO Y NO DOS ENDPOINTS
//
// Lo escribí primero dentro de `routes/purchase-support.js`. Cuando el módulo de
// caja necesitó lo mismo, copiarlo habría sido la octava regla duplicada de este
// sistema — y en las siete anteriores siempre pasó lo mismo: una de las copias
// se queda sin el arreglo.
//
// Los dos módulos adjuntan lo mismo por el mismo motivo: la foto del recibo que
// soporta un gasto. Lo único que cambia es a qué tabla apunta.
//
// EL ARCHIVO NO SE MODIFICA, Y ESA ES LA DECISIÓN QUE IMPORTA
//
// Dejé abierta la pregunta de si se quitan los datos de GPS y fecha de las fotos
// JPG. Al escribir la carga se resolvió, y en el sentido contrario al que
// esperaba: un recibo de campo es una PRUEBA. Quitarle metadatos cambia el
// archivo, y un archivo alterado —aunque sea para bien— ya no es el que se tomó.
// La huella SHA-256 que se guarda no serviría de nada si lo que se guarda no es
// lo que se recibió.
//
// Se conserva tal cual, con su GPS y su fecha. Si alguna vez hay que quitarlos,
// el camino es guardar las dos cosas —el original intacto y una copia limpia
// para compartir— y no mutilar la prueba.

const multer = require("multer");
const crypto = require("node:crypto");
const path   = require("node:path");
const db     = require("../db/database");
const r2     = require("../storage/r2");

const MIMES_ADJUNTO = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic",
]);

// No es una lista de «lo peligroso»: es que un ejecutable no es un recibo. El
// filtro de tipo ya rechaza todo lo que no sea PDF o foto; esta lista existe
// porque el navegador a veces manda `application/octet-stream` para cualquier
// cosa, y entonces la extensión es lo único que queda.
const EXT_BLOQUEADAS = new Set([
  ".exe", ".bat", ".cmd", ".sh", ".com", ".scr", ".js", ".vbs", ".ps1",
  ".jar", ".msi", ".dll", ".app",
]);

const subir = multer({
  storage: multer.memoryStorage(),
  // Una foto de recibo desde un celular pesa unos pocos megas. Veinte deja
  // margen de sobra y evita que alguien suba un video por error.
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (EXT_BLOQUEADAS.has(ext)) {
      return cb(new Error(`Extensión no admitida: ${ext}`), false);
    }
    if (!MIMES_ADJUNTO.has(file.mimetype)) {
      return cb(new Error(`Tipo de archivo no admitido: ${file.mimetype}. ` +
                          `Se admiten PDF y fotos.`), false);
    }
    cb(null, true);
  },
});

// ─── GOS-124 · EL ARCHIVO RECHAZADO ES UN 400, NO UN 500 ────────────────────
//
// `subir.single("file")` se montaba directo. Cuando el filtro rechaza un
// archivo —un `.exe`, un tipo que no es PDF ni foto, un archivo de más de
// veinte megas— multer LANZA, el error llega al manejador final y el cliente
// recibe:
//
//   500 {"error":"Error interno del servidor","_detail":"Extensión no admitida: .exe"}
//
// Dos cosas mal a la vez. El archivo inválido es del cliente, así que es un
// 400: un 500 dice «el sistema se rompió» de algo que el sistema hizo bien a
// propósito. Y el motivo —que es lo único que sirve para corregir— queda
// enterrado en `_detail` de un error interno, donde ninguna pantalla lo lee.
//
// Lo encontré escribiendo la prueba de los adjuntos de la remisión, y afecta a
// los CUATRO módulos que adjuntan: caja menor y el documento soporte lo tenían
// igual desde el principio. Es el valor de que la lógica esté compartida: se
// arregla una vez.
//
// El límite de tamaño se traduce aparte porque multer le pone su propio código
// —`LIMIT_FILE_SIZE`— y su mensaje en inglés, que no le dice nada a quien sube
// la foto de un recibo desde un celular.
function recibirArchivo(req, res, next) {
  subir.single("file")(req, res, (err) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ ok: false, error: "ARCHIVO_DEMASIADO_GRANDE",
        detail: "El archivo pasa de 20 MB. Una foto de recibo desde un celular " +
                "pesa unos pocos megas: si esto es un video o un escaneo a " +
                "máxima resolución, vuelva a tomarlo o bájele la calidad." });
    }
    return res.status(400).json({ ok: false, error: "ARCHIVO_NO_ADMITIDO",
      detail: err.message });
  });
}

// ─── GOS-125 · EL TIPO SE VERIFICA POR CONTENIDO, NO POR LO QUE DIGA NADIE ──
//
// Esto lo pedía el propio inventario de soportes —«tipo verificado por
// contenido, no por extensión: un .pdf puede ser cualquier cosa; se comprueban
// los bytes iniciales»— y NO estaba hecho. Yo marqué la fila como «tipo
// verificado» en el informe del ciclo anterior, y era mi palabra contra el
// código: el filtro comprobaba `file.mimetype`, que lo declara el NAVEGADOR, y
// la extensión del nombre, que la escribe quien sube.
//
// Las dos son afirmaciones del cliente. Un ejecutable renombrado a `.pdf` y
// enviado como `application/pdf` pasaba las dos y quedaba guardado como soporte
// contable de un gasto.
//
// Los bytes iniciales no los declara nadie: son el archivo. Se comprueban DESPUÉS
// del filtro de multer —ahí ya está el buffer completo en memoria— y no en
// `fileFilter`, que corre antes de tener los bytes.
//
// POR QUÉ ESTA LISTA Y NO UNA LIBRERÍA
//
// Son cinco formatos y sus firmas son estables desde hace veinte años. Una
// dependencia para esto trae su propia superficie de actualización y de
// seguridad a cambio de ahorrar quince líneas que no van a cambiar.
const FIRMAS = [
  { mime: "application/pdf", prueba: (b) => b.subarray(0, 4).toString("latin1") === "%PDF" },
  // JPEG: FF D8 FF. Cubre JFIF, Exif y los de cámara de celular.
  { mime: "image/jpeg", prueba: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  { mime: "image/png",
    prueba: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) },
  // WEBP es un contenedor RIFF: "RIFF" + 4 bytes de tamaño + "WEBP".
  { mime: "image/webp",
    prueba: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" &&
                   b.subarray(8, 12).toString("latin1") === "WEBP" },
  // HEIC es ISO-BMFF: los bytes 4..8 son "ftyp" y la marca que sigue dice el
  // sabor. Se aceptan los que produce un iPhone.
  { mime: "image/heic",
    prueba: (b) => b.subarray(4, 8).toString("latin1") === "ftyp" &&
                   ["heic", "heix", "hevc", "mif1", "msf1"]
                     .includes(b.subarray(8, 12).toString("latin1")) },
];

// Devuelve el tipo que el CONTENIDO dice ser, o null si no es ninguno de los
// admitidos.
function tipoPorContenido(buffer) {
  if (!buffer || buffer.length < 12) return null;
  for (const f of FIRMAS) {
    try { if (f.prueba(buffer)) return f.mime; } catch { /* buffer corto */ }
  }
  return null;
}

// Cuántos adjuntos admite un documento. El inventario lo pedía —«tamaño máximo
// y conteo máximo por documento, o un teléfono con la cámara en máxima
// resolución llena el disco en una semana»— y faltaba el conteo.
//
// Veinte es el número con el que un soporte legítimo no se topa nunca: un gasto
// con veinte fotos distintas no es un gasto, es un álbum. No es un tope de
// negocio: es el que evita que un dedo pegado en el botón llene el
// almacenamiento.
const MAX_ADJUNTOS_POR_DOCUMENTO = 20;

// Monta `POST <ruta>/:id/attachments` sobre un router.
//
//   tabla          la tabla de adjuntos: `dsc_attachments`, `cj_attachments`
//   tablaPadre     la del documento, para el JOIN que acota por organización
//   kinds          los tipos de adjunto que ese documento admite
//   buscar         (id, alcance) -> el documento, o null si no está en alcance
//   prefijo        carpeta en el almacenamiento
//   alcanceDe      (req) -> alcance, o null si ya respondió 403
//   guard, audit   el andamiaje común de rutas
function montarAdjuntos(router, {
  tabla, tablaPadre, kinds, buscar, prefijo, alcanceDe, guard, audit, permiso,
}) {
  const KINDS = new Set(kinds);

  // ─── GOS-181 · LEER LOS ADJUNTOS DE UN DOCUMENTO ──────────────────────────
  //
  // Faltaba, y faltaba de una manera que solo se nota en dos de los cuatro
  // módulos. Caja menor y el documento soporte devuelven sus adjuntos dentro
  // del detalle del documento, así que la pantalla los veía; las actas de
  // recibo y las remisiones NO tienen ruta de detalle —devuelven listas— así
  // que sus adjuntos no se podían ver desde ninguna parte.
  //
  // Una pantalla de subida sin lectura deja a la persona cargando fotos sin
  // poder ver nunca qué cargó, y al sistema sin poder mostrar cuántas van
  // contra el tope de veinte. Por eso la lectura va ACÁ, en el mismo ayudante
  // que monta la subida: los cuatro módulos la tienen de una vez, y uno nuevo
  // la hereda sin que nadie se acuerde de agregarla.
  //
  // Se devuelven las CLASES junto con las filas. Sin ellas la pantalla tendría
  // que escribirlas a mano, y una lista escrita dos veces termina ofreciendo
  // una clase que el servidor rechaza.
  //
  // Lo que NO se devuelve es `storage_ref`: la referencia al archivo en el
  // almacenamiento no la necesita quien lista, y publicarla invita a construir
  // una URL directa que se salte el alcance por empresa. Quien liste ve el
  // nombre, el tipo real, el tamaño y la huella, que es lo que sirve para saber
  // si el soporte está y si es el mismo de siempre.
  router.get("/:id/attachments", permiso, guard((req, res) => {
    const alcance = alcanceDe(req, res);
    if (!alcance) return;

    // El documento se trae ACOTADO antes de leer sus hijas. La tabla de
    // adjuntos no tiene columna de empresa: se acota por su documento, y el
    // documento tiene que venir del alcance, no del parámetro.
    const d = buscar(Number(req.params.id), alcance);
    if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });

    // ALCANCE COMPROBADO ARRIBA: `d` se trajo con `buscar(id, alcance)`, y esta
    // consulta filtra por `d.id`.
    const attachments = db.prepare(
      `SELECT id, kind, file_name, mime_type, size_bytes, sha256, uploaded_at
         FROM ${tabla} WHERE document_id = ? ORDER BY id`).all(d.id);

    res.json({ ok: true, attachments, attachment_kinds: kinds,
               maximo: MAX_ADJUNTOS_POR_DOCUMENTO });
  }));

  router.post("/:id/attachments", permiso, recibirArchivo,
    guard(async (req, res) => {
      const alcance = alcanceDe(req, res);
      if (!alcance) return;

      // El documento tiene que existir y estar en el alcance ANTES de guardar el
      // archivo. Al revés quedaría un archivo huérfano en el almacenamiento por
      // cada intento contra un documento ajeno.
      const d = buscar(Number(req.params.id), alcance);
      if (!d) return res.status(404).json({ ok: false, error: "NO_ENCONTRADO" });

      if (!req.file) {
        return res.status(400).json({ ok: false, error: "ARCHIVO_REQUERIDO",
          detail: "Envíe el archivo en el campo `file`. Se admiten PDF y fotos." });
      }

      const kind = String(req.body?.kind || "OTRO").toUpperCase();
      if (!KINDS.has(kind)) {
        return res.status(400).json({ ok: false, error: "TIPO_DE_ADJUNTO_INVALIDO",
          valid: [...KINDS] });
      }

      // ─── El tipo, por CONTENIDO ─────────────────────────────────────────
      const tipoReal = tipoPorContenido(req.file.buffer);
      if (!tipoReal) {
        return res.status(400).json({ ok: false, error: "CONTENIDO_NO_ES_UN_SOPORTE",
          declarado: req.file.mimetype,
          detail: `El archivo dice ser ${req.file.mimetype}, y su contenido no ` +
                  `es un PDF ni una foto. El tipo que declara el navegador y la ` +
                  `extensión del nombre los escribe quien sube: lo que se ` +
                  `comprueba son los bytes del archivo.` });
      }

      // Y el conteo por documento, antes de subir nada.
      // ALCANCE COMPROBADO ARRIBA: cuenta los adjuntos de `d`, que se trajo con
      // `buscar(Number(req.params.id), alcance)`. La hija no tiene columna de
      // empresa: se acota por su documento, y el documento ya vino acotado.
      const cuantos = db.prepare(
        `SELECT COUNT(*) n FROM ${tabla} WHERE document_id = ?`).get(d.id).n;
      if (cuantos >= MAX_ADJUNTOS_POR_DOCUMENTO) {
        return res.status(400).json({ ok: false, error: "DEMASIADOS_ADJUNTOS",
          maximo: MAX_ADJUNTOS_POR_DOCUMENTO, actuales: cuantos,
          detail: `Este documento ya tiene ${cuantos} adjuntos, que es el ` +
                  `máximo. Un soporte con veinte archivos distintos no es un ` +
                  `soporte: revise si está subiendo lo mismo varias veces.` });
      }

      // La huella del ARCHIVO, no del documento. Sirve para demostrar que el
      // adjunto que está hoy es el que se cargó entonces: un adjunto que se
      // puede reemplazar sin que se note no sirve como soporte.
      const sha = crypto.createHash("sha256").update(req.file.buffer).digest("hex");

      // El mismo archivo dos veces en el mismo documento es el doble clic, no
      // dos pruebas. La consulta lleva su propio filtro de organización aunque
      // el padre ya se comprobó: una consulta que se acota sola no depende de
      // que la guarda siga estando cerca.
      const yaEsta = db.prepare(`SELECT a.id, a.file_name FROM ${tabla} a
        JOIN ${tablaPadre} doc ON doc.id = a.document_id
        WHERE a.document_id = ? AND a.sha256 = ?
          AND (? = 1 OR doc.organization_id IS ?)`)
        .get(d.id, sha, alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);
      if (yaEsta) {
        return res.json({ ok: true, id: yaEsta.id, sha256: sha, duplicado: true,
          detail: `Este archivo ya estaba adjunto como "${yaEsta.file_name}". ` +
                  `El mismo archivo dos veces no son dos pruebas.` });
      }

      const nombre = String(req.file.originalname || "adjunto").slice(0, 200);
      const clave = `${prefijo}/${d.id}/${sha.slice(0, 16)}` +
                    `${path.extname(nombre).toLowerCase()}`;

      if (!r2.isConfigured()) {
        // Sin almacenamiento no se inventa una referencia. Una fila que apunta a
        // un archivo que no se guardó es peor que no tener la fila: el documento
        // diría tener su respaldo y en una revisión alguien iría a buscar un
        // archivo que no existe.
        return res.status(503).json({ ok: false, error: "ALMACENAMIENTO_NO_CONFIGURADO",
          detail: "No hay almacenamiento de archivos configurado en este entorno, " +
                  "así que el adjunto no se puede guardar. Registrar la fila sin el " +
                  "archivo haría creer al documento que tiene su respaldo." });
      }

      let ref;
      try {
        // Se sube con el tipo REAL y no con el declarado: si se guardara el
        // declarado, el almacenamiento serviría el archivo como lo que dijo
        // quien lo subió, que es justo lo que no se cree.
        const subida = await r2.uploadObject(clave, req.file.buffer, tipoReal);
        ref = subida?.key || subida?.url || clave;
      } catch (e) {
        return res.status(502).json({ ok: false, error: "ALMACENAMIENTO_FALLO",
          detail: `El archivo no se pudo guardar, así que no se registró el ` +
                  `adjunto: ${e.message}` });
      }

      // El INSERT también se acota: es un `INSERT ... SELECT` que no inserta
      // nada si el documento no está en el alcance. Entre la comprobación de
      // arriba y esta línea está toda la subida del archivo, así que confiar en
      // ella sería confiar en que nada cambia durante una operación de red.
      const info = db.prepare(`INSERT INTO ${tabla}
          (document_id, kind, file_name, mime_type, size_bytes, storage_ref, sha256, uploaded_by)
        SELECT doc.id, ?, ?, ?, ?, ?, ?, ?
          FROM ${tablaPadre} doc
         WHERE doc.id = ? AND (? = 1 OR doc.organization_id IS ?)`)
        .run(kind, nombre, tipoReal, req.file.size, ref, sha,
             req.user?.id ?? null, d.id,
             alcance.crossOrg ? 1 : 0, alcance.organizationId ?? null);

      if (!info.changes) {
        return res.status(404).json({ ok: false, error: "NO_ENCONTRADO",
          detail: "El documento dejó de estar disponible mientras se subía el archivo." });
      }

      audit(req, "ADJUNTO_CARGADO", tablaPadre, d.id,
            { tipo: kind, archivo: nombre, sha256: sha });
      res.status(201).json({ ok: true, id: info.lastInsertRowid, sha256: sha, kind });
    }));
}

module.exports = { montarAdjuntos, MIMES_ADJUNTO, EXT_BLOQUEADAS, subir,
                   tipoPorContenido, MAX_ADJUNTOS_POR_DOCUMENTO };
