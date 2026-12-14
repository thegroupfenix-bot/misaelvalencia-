"use strict";
/**
 * Recepción de solicitudes de proveedor (supplier/service/other) enviadas por el puente Apps Script.
 *  - POST /suppliers/intake        (puente; X-GLV-Bridge-Key, fail-closed con SUPPLIER_BRIDGE_SECRET >= 32 caracteres)
 *  - GET  /suppliers/applications  (COMPLIANCE 65+; sin datos personales del formulario)
 * Registrar una solicitud NO aprueba, activa ni crea un usuario/proveedor: queda en PENDING_REVIEW.
 * Idempotente por glv_code y retry_id: contenido idéntico → 200 duplicate; contenido distinto → 409.
 */
const express = require("express");
const { registrarSilencio } = require("../utils/silencios");
const crypto = require("crypto");
const db = require("../db/database");
const { ipDeLaPeticion, bitacora, organizacionPropia } = require("./_helpers");
const pii = require("../utils/piiCrypto");
const { authenticate } = require("../middleware/auth");
const { requireLevel } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const { rateLimit } = require("../middleware/rateLimiter");
// GOS-215 · La vigencia de un documento se mide con el día de la OPERACIÓN, no
// con el reloj del servidor: a las 19:00 de Bogotá el servidor ya está en el día
// siguiente y una póliza vencería medio día antes de tiempo. Es el mismo motivo
// por el que once fechas del sistema se migraron en GOS-195.
const fechaLocal = require("../utils/fechaLocal");

const router = express.Router();
const limiter = rateLimit(15 * 60 * 1000, 60, "proveedores");
const IS_PROD = (process.env.NODE_ENV || "").toLowerCase() === "production";
const KINDS = ["supplier", "service", "other"];
const MAX_BODY = 50 * 1024;

// GOS-86 · La tabla `supplier_applications` se creaba acá, con un `db.exec` al
// requerir este archivo. Pasó a `db/schema/suppliers.js`, con la definición
// idéntica, por una razón que se midió y no por orden:
//
// Un DDL en un archivo de ruta solo corre si la ruta se monta, así que el
// esquema dependía del enrutamiento. La llave foránea de
// `suppliers.application_id` apuntaba entonces a una tabla inexistente —con
// `foreign_keys` en 1— y toda alta que la llevara reventaba con «no such
// table», un error que no dice nada de su causa.

const sha = (v) => crypto.createHash("sha256").update(String(v)).digest();
function bridgeAuth(req, res, next) {
  const secret = process.env.SUPPLIER_BRIDGE_SECRET || "";
  const provided = req.headers["x-glv-bridge-key"];
  const ok = secret.length >= 32 && typeof provided === "string" && crypto.timingSafeEqual(sha(secret), sha(provided));
  if (!ok) return res.status(401).json({ error: "No autorizado." });
  next();
}

router.post("/intake", limiter, bridgeAuth, (req, res) => {
  try {
    const b = req.body || {};
    const raw = JSON.stringify(b);
    if (raw.length > MAX_BODY) return res.status(413).json({ error: "Payload excede el tamaño máximo permitido." });
    // GOS-31 · La misma guarda, ahora en un solo sitio. Tres rutas la tenían
    // escrita a mano y otras tres no la tenían —entre ellas la del formulario
    // público y la de la cédula escaneada—: tres copias de la misma regla es
    // exactamente cómo apareció esa diferencia.
    if (pii.bloqueaSinCifrado(res, "la postulación de proveedor")) return;
    const { glv_code, retry_id, kind, empresa, email } = b;
    const pais = typeof b.pais === "string" ? b.pais : "";
    if (!/^GLV-PRV-\d{4}-\d{6}$/.test(glv_code || "") || !/^[a-f0-9-]{36}$/.test(retry_id || "") || !KINDS.includes(kind)
      || typeof empresa !== "string" || !empresa.trim() || typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !b.form || typeof b.form !== "object") {
      return res.status(400).json({ error: "Solicitud inválida." });
    }
    const hash = crypto.createHash("sha256").update(raw).digest("hex");
    const ip = ipDeLaPeticion(req);
    let out;
    db.transaction(() => {
      const prior = db.prepare("SELECT id, payload_hash, retry_id FROM supplier_applications WHERE glv_code = ? OR retry_id = ?").get(glv_code, retry_id);
      if (prior) {
        if (prior.payload_hash !== hash) { out = { status: 409, body: { error: "Conflicto: el GLV o el identificador ya existen con otro contenido." } }; return; }
        db.prepare("UPDATE supplier_applications SET last_seen_at = datetime('now'), receipts = receipts + 1 WHERE id = ?").run(prior.id);
        out = { status: 200, body: { ok: true, duplicate: true, id: prior.id, glv_code, status: "PENDING_REVIEW" } };
        return;
      }
      const data = pii.isConfigured() ? pii.encrypt(raw) : raw;
      const id = db.prepare(`INSERT INTO supplier_applications (glv_code, retry_id, kind, company, email, country, payload_hash, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(glv_code, retry_id, kind, empresa.trim().slice(0, 200), email.toLowerCase(), pais.slice(0, 100), hash, data).lastInsertRowid;
      bitacora(req, {
        action: 'SUPPLIER_APPLICATION_RECEIVED',
        username: 'WEB_PORTAL',
        docId: glv_code,
        ip: ip,
        // GOS-47 · Entró por el sitio público de GLV, así que es de GLV.
        organizationId: organizacionPropia()
      });
      // ALCANCE GLOBAL A PROPOSITO: busca a quién AVISARLE por su cargo, y
      // acotarlo es la PREGUNTA 12 del dueño: si una empresa del grupo no tiene
      // a nadie en ese cargo, el aviso no le llega a nadie, y un aviso que cae
      // en el vacío es peor que no tenerlo porque alguien cree que se envió.
      // Las tres salidas están en docs/PREGUNTAS_ABIERTAS.md. No la decido yo.
      const user = db.prepare("SELECT id FROM users WHERE role = 'COMPLIANCE' AND active = 1 ORDER BY id LIMIT 1").get();
      // GOS-287 · LA TAREA SE ESTAMPA CON LA EMPRESA DE QUIEN LA VA A ATENDER.
      //
      // `tasks` está registrada como tabla acotada, así que una tarea con
      // empresa NULA no la ve NINGUNA consulta acotada —medido: ni su propio
      // destinatario—. O sea que esta tarea de aviso caía en el vacío, que es
      // exactamente lo que el comentario de arriba teme, por otro motivo del que
      // describe.
      //
      // Se deduce del DESTINATARIO, no se inventa: la tarea es de la empresa de
      // quien tiene que hacerla. Eso no decide la PREGUNTA 12 —a quién avisarle
      // por cargo sigue abierto— ni cambia a quién se le asigna.
      //
      // Si no hay destinatario, la tarea queda sin empresa y por tanto invisible.
      // Eso no se puede resolver acá sin inventar una empresa, así que se CUENTA
      // en vez de perderse: `silencios` lo suma y la prueba del arranque exige
      // que la lista esté vacía tras operaciones reales.
      if (!user) registrarSilencio("tarea de aviso sin destinatario (routes/suppliers.js)",
        "no hay el responsable de cumplimiento activo: la tarea queda sin empresa y no la ve ninguna consulta acotada");
      db.prepare(`INSERT INTO tasks
          (title, description, priority, assigned_to, created_by, status, organization_id)
        VALUES (?, ?, 'medium', ?, ?, 'pending',
                (SELECT organization_id FROM users WHERE id = ?))`)
        .run(`SUPPLIER REVIEW REQUIRED — ${glv_code}`, `Solicitud de proveedor recibida (${kind}). Pendiente de revisión; no implica aprobación.`, user ? user.id : null, user ? user.id : null, user ? user.id : null);
      out = { status: 201, body: { ok: true, id, glv_code, status: "PENDING_REVIEW" } };
    }).immediate();
    return res.status(out.status).json(out.body);
  } catch (e) {
    console.error("[POST /suppliers/intake]", e.message);
    return res.status(500).json({ error: "Error interno." });
  }
});

// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// Las postulaciones de proveedor viven bajo el modulo de clientes, que es
// donde esta su permiso declarado. No se renombro nada.
const verPostul = requirePermOrLevel("clients", "VER", 65);

router.get("/applications", authenticate, verPostul, (req, res) => {
  try {
    // GOS-332 · LA LISTA TRAE LA VERDAD DERIVADA, no solo la columna quieta.
    //
    // `status` nace en PENDING_REVIEW y nada lo mueve —eso está decidido y
    // documentado abajo, en el detalle—, así que la pantalla mostraba una
    // columna que nunca cambia. Tanto, que la propia pantalla lo confesaba en
    // su texto: «esta columna no se mueve».
    //
    // `ya_procesada` sale de si existe un proveedor ligado a la postulación, que
    // es el dato que no miente. Se calcula ACÁ y no en la pantalla: una pantalla
    // que deduzca esto por su cuenta se desincroniza del detalle, que ya lo
    // resolvía así.
    // Y EL FILTRO DE EMPRESA VA DENTRO DE LA SUBCONSULTA.
    //
    // Mi primera versión no lo puso, y la detectora de fugas lo marcó con la
    // línea exacta. Tenía razón, y el daño era de los dos lados: la empresa B
    // habría visto «proveedor creado» por un alta de la empresa A, y —peor— se
    // le habría ESCONDIDO el botón de dar de alta su propio proveedor, porque la
    // postulación figuraba ya procesada.
    //
    // El detalle ya lo resolvía así, con `filtro(req, "s")`. La regla estaba
    // escrita una vez y yo escribí la segunda sin mirarla: el defecto que más
    // veces he cerrado en este repositorio, cometido por mí.
    const fp = filtro(req, "s");
    res.json(db.prepare(`SELECT a.id, a.glv_code, a.kind, a.company, a.country,
        a.status, a.received_at, a.last_seen_at, a.receipts,
        EXISTS (SELECT 1 FROM suppliers s
                 WHERE s.application_id = a.id AND ${fp.sql})
          AS ya_procesada
      FROM supplier_applications a
      ORDER BY a.received_at DESC LIMIT 500`).all(...fp.params));
  } catch (e) {
    console.error("[GET /suppliers/applications]", e.message);
    res.status(500).json({ error: "Error recuperando solicitudes." });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// GOS-86 · EL PROVEEDOR COMO ENTE APARTE
// ═══════════════════════════════════════════════════════════════════════════
//
// Estas rutas existen porque el detector de «probado e inalcanzable» me cazó:
// construí el servicio y veinte pruebas, y NADA en la aplicación lo llamaba.
// Es la clase de defecto que más veces apareció en este proyecto —la cola del
// RNDC era de solo escritura por esto— y estaba a punto de cometerla yo.
//
// POR QUÉ VAN BAJO EL PERMISO DE `procurement` Y NO DE `clients`
//
// Las postulaciones de arriba viven bajo `clients`, con la nota de que no se
// renombró nada. Para el proveedor como ENTE eso ya no sirve: significaría que
// quien ve clientes ve proveedores, y el dueño los separó justamente porque
// uno tiene cuentas por cobrar y el otro por pagar.
//
// `procurement` es quien trata con proveedores, y su respuesta 11 lo dice:
// «debe auditarse por compras o el área que emitió la orden de servicio».
const sp = require("../services/suppliers");
const tenant = require("../services/tenantScope");
const { send, guard } = require("./_helpers");

// NOTA DE UBICACIÓN: este bloque va DESPUÉS del `require` de `_helpers`, y no
// es casual. Lo escribí arriba, junto a las otras rutas de postulaciones, y el
// módulo REVENTABA al cargarse: «Cannot access 'guard' before initialization».
// `node --check` pasaba —la sintaxis estaba bien— y el servidor no arrancaba.
// Comprobar la sintaxis no es comprobar la carga.
// ─── GOS-188 · VER LO QUE EL PROVEEDOR ESCRIBIÓ ─────────────────────────────
//
// La postulación entra por el puente del sitio web, se guarda cifrada y CREA
// UNA TAREA que dice «SUPPLIER REVIEW REQUIRED». O sea que el sistema le pide a
// alguien que revise una postulación, y no había dónde revisarla: `GET
// /applications` devuelve el resumen —empresa, país, estado— y NO el contenido,
// así que ni con la lista a la vista se podía ver el NIT, el teléfono o la
// dirección que el proveedor escribió. Había que volver a pedírselos.
//
// Esta ruta devuelve el contenido, descifrado, con la misma guarda de cifrado
// que el puente usa al guardarlo: si el entorno no tiene cifrado configurado,
// no se sirve dato personal.
//
// EL ESTADO SE DERIVA, NO SE COPIA
//
// `supplier_applications.status` nace en PENDING_REVIEW y nada lo mueve nunca:
// una postulación sigue «pendiente» incluso después de que el proveedor quedó
// creado. No le agrego un camino para moverlo —qué estados son legítimos es una
// decisión del dueño, la pregunta 18— y en cambio la respuesta dice si YA
// EXISTE un proveedor creado desde esta postulación, leyendo
// `suppliers.application_id`, que es el dato de verdad.
//
// Dos sitios que dicen lo mismo se desincronizan, y entre una columna de estado
// que nadie mueve y la existencia real del proveedor, el que no miente es el
// segundo.
router.get("/applications/:id(\\d+)", authenticate, verPostul, guard((req, res) => {
  if (pii.bloqueaSinCifrado(res, "la postulación de proveedor")) return;

  const a = db.prepare(`SELECT id, glv_code, kind, company, email, country,
      status, received_at, last_seen_at, receipts, data
    FROM supplier_applications WHERE id = ?`).get(Number(req.params.id));
  if (!a) return res.status(404).json({ ok: false, error: "NO_ENCONTRADA" });

  // `pii.decrypt` devuelve el valor tal cual si no tiene forma de texto
  // cifrado, así que sirve igual para las filas guardadas sin cifrado.
  let contenido = null, ilegible = null;
  try {
    contenido = JSON.parse(pii.decrypt(a.data));
  } catch (e) {
    // Un contenido que no se puede leer NO se esconde: se dice. Devolver la
    // postulación sin su contenido y sin avisar haría creer que el proveedor
    // no escribió nada.
    ilegible = "El contenido de la postulación no se pudo leer. Puede estar " +
               "cifrado con una llave distinta de la del entorno actual.";
  }

  // ─── EL PROVEEDOR, ACOTADO POR EMPRESA ─────────────────────────────────
  //
  // La detectora de fugas me lo marcó: `suppliers` está acotada y mi primera
  // versión preguntaba sin filtro, así que quien revisa en una empresa veía el
  // nombre y el código del proveedor que OTRA empresa del grupo creó.
  //
  // Y acotarlo tiene una consecuencia que conviene decir en voz alta: si la
  // empresa de al lado ya dio de alta a este postulante, acá va a decir que
  // todavía no hay proveedor, y alguien puede darlo de alta otra vez. Entre
  // mostrar el proveedor de otra empresa y arriesgar un duplicado DENTRO de
  // cada empresa, el aislamiento manda: la postulación es del grupo, el
  // proveedor es de una empresa.
  //
  // Por eso la respuesta dice `ya_procesada` y no «ya existe»: la pregunta que
  // contesta es si EN SU EMPRESA ya se procesó.
  const fp = filtro(req, "s");
  const proveedor = db.prepare(`SELECT s.id, s.supplier_code, s.legal_name,
      s.activation FROM suppliers s
    WHERE s.application_id = ? AND ${fp.sql}`).get(a.id, ...fp.params);

  const { data, ...resumen } = a;
  res.json({ ok: true, application: resumen, contenido,
             ...(ilegible ? { ilegible } : {}),
             // El estado REAL: existe o no existe el proveedor.
             proveedor: proveedor || null,
             ya_procesada: !!proveedor });
}));


const verProv    = requirePermOrLevel("procurement", "VER",     40);
const crearProv  = requirePermOrLevel("procurement", "CREAR",   40);
// Activar, suspender y rechazar NO es editar: decide si un tercero puede
// facturarnos y cobrarnos. Va con el verbo de aprobación, que es nivel 65.
const activarProv = requirePermOrLevel("procurement", "APROBAR", 65);

// El alcance por empresa. Se llama `filtro` y no `filtroProv`: todas las
// rutas del sistema usan ese nombre, y la detectora de alcance heredado lo
// reconoce como señal. Mi primera versión lo llamó distinto y las dos consultas
// del expediente —documentos y eventos— aparecieron como deuda teniendo el
// filtro del padre puesto. Un tercer nombre para lo mismo es el defecto que
// GOS-74 cerró unificando `filtroDe` y `filtroDeUsuario`.
function filtro(req, alias = "") {
  const f = tenant.filterFor(req.user, alias ? { alias } : {});
  return { sql: f.sql || "1=1", params: f.args || [] };
}

// ─── GOS-164 · La guarda que va ANTES del filtro ────────────────────────────
//
// El `1=1` de arriba es la convención del sistema y está razonada en
// `tenantScope.filtroDeActor`: ante una llamada SIN actor no se devuelve vacío,
// porque eso convertiría un defecto de llamada en datos desaparecidos.
//
// Pero cuando el actor EXISTE y está mal configurado —un usuario con
// `organization_id` nulo, que `scope()` llama USUARIO_SIN_ORGANIZACION— el
// `1=1` lo dejaba ver el listado de proveedores de las TRES empresas. Lo medí:
// el comentario de abajo decía «acotado por empresa» y para ese usuario no lo
// estaba.
//
// Es la misma guarda que `sst.js` y `portOps.js` ya tenían. De cuatro routers
// que mi grep señaló como sospechosos, la prueba de conducta mostró que solo
// este lo era: un grep de «¿aparece la palabra?» no prueba que la guarda corra
// en el manejador que importa.
function alcance(req, res) {
  const a = tenant.scope(req.user);
  if (!a.ok) {
    res.status(403).json({ ok: false, error: a.error, detail: a.detail });
    return null;
  }
  return a;
}

// ─── GET /suppliers — el listado, acotado por empresa ──────────────────────
router.get("/", authenticate, verProv, guard((req, res) => {
  if (!alcance(req, res)) return;
  const f = filtro(req);
  const where = [f.sql];
  const args = [...f.params];
  if (req.query.kind)       { where.push("supplier_kind = ?"); args.push(req.query.kind); }
  if (req.query.activation) { where.push("activation = ?");    args.push(req.query.activation); }
  const whereSql = ` WHERE ${where.join(" AND ")}`;

  res.json({ ok: true,
    suppliers: db.prepare(`SELECT id, supplier_code, supplier_kind, activation,
        legal_name, trade_name, tax_id, country, email, phone, ciiu_codes,
        activated_at, created_at
      FROM suppliers${whereSql} ORDER BY id DESC LIMIT 200`).all(...args),
    tipos: sp.TIPOS, estados: Object.keys(sp.ACTIVACION) });
}));

// ─── GET /suppliers/:id — el expediente ────────────────────────────────────
router.get("/:id(\\d+)", authenticate, verProv, guard((req, res) => {
  const f = filtro(req);
  const prov = db.prepare(`SELECT * FROM suppliers WHERE id = ? AND ${f.sql}`)
    .get(Number(req.params.id), ...f.params);
  // Un proveedor de otra empresa responde «no existe»: distinguirlo diría con
  // quién trabaja la otra empresa del grupo.
  if (!prov) return res.status(404).json({ ok: false, error: "PROVEEDOR_NO_EXISTE" });

  res.json({ ok: true, proveedor: prov,
    acceso_portal: sp.accesoAlPortal(prov),
    // ─── GOS-215 · EL DOCUMENTO DICE SI ESTÁ VENCIDO ───────────────────────
    //
    // Esta consulta existía y la lista salía SIEMPRE VACÍA: nada escribía
    // `supplier_documents`. El expediente del proveedor mostraba un apartado
    // de documentos que no se podía llenar.
    //
    // La vigencia se compara con el día de la OPERACIÓN —`fechaLocal.hoy()`—
    // y no con el reloj del servidor: a las 19:00 de Bogotá el servidor ya
    // está en el día siguiente, y una póliza vencería medio día antes de
    // tiempo.
    documentos: db.prepare(`SELECT id, document_type, file_name, valid_until,
        status, url, uploaded_at FROM supplier_documents
      WHERE supplier_id = ? AND status = 'ACTIVE' ORDER BY uploaded_at DESC`)
      .all(prov.id)
      .map(d => ({ ...d,
        // Sin fecha de vigencia no se puede decir que esté vencido NI que esté
        // vigente: un documento sin vencimiento declarado no es uno que no
        // vence. Son dos cosas distintas y se distinguen.
        vencido: d.valid_until ? String(d.valid_until).slice(0, 10) < fechaLocal.hoy()
                               : null })),
    // La historia del expediente: es lo que sostiene un cruce de cuentas, que
    // el dueño pidió explícitamente.
    eventos: db.prepare(`SELECT event_kind, detail, visible_to_supplier, occurred_at
      FROM supplier_events WHERE supplier_id = ? ORDER BY id DESC LIMIT 100`).all(prov.id) });
}));

// ─── GOS-215 · LOS DOCUMENTOS DEL PROVEEDOR ─────────────────────────────────
//
// `supplier_documents` tenía tabla con todo —tipo, nombre del archivo, URL,
// VIGENCIA, estado y motivo de anulación— y NADIE la escribía. El expediente
// del proveedor ya mostraba un apartado de documentos, así que la lista salía
// siempre vacía: el alta de proveedores existe y sus documentos no se podían
// guardar.
//
// EL CATÁLOGO DE TIPOS NO LO CIERRO YO, y está escrito en el esquema desde que
// la tabla se creó: «qué documentos exige la activación SIGUE PREGUNTADO. El
// dueño nombró la factura; lo normal es además certificado bancario, RUT,
// cámara de comercio, póliza y hoja de vida. NO los doy por supuestos». Así que
// el tipo entra libre, en mayúsculas, y la pantalla ofrece los corrientes como
// SUGERENCIA y no como lista cerrada.
//
// Y UN DOCUMENTO VENCIDO AVISA, NO BLOQUEA. El dueño dijo de la orden de
// servicio «si está vencida no la procesarán» (respuesta 11), pero eso es su
// propio documento; que una póliza vencida del proveedor impida pagarle es otra
// decisión y es suya. Queda como pregunta 24, con el aviso funcionando.
router.post("/:id(\\d+)/documents", authenticate, crearProv, guard((req, res) => {
  const f = filtro(req);
  const prov = db.prepare(`SELECT id, supplier_code FROM suppliers
    WHERE id = ? AND ${f.sql}`).get(Number(req.params.id), ...f.params);
  if (!prov) return res.status(404).json({ ok: false, error: "PROVEEDOR_NO_EXISTE" });

  const b = req.body || {};
  const tipo = String(b.document_type || "").trim().toUpperCase();
  if (!tipo) {
    return res.status(400).json({ ok: false, error: "TIPO_REQUERIDO",
      detail: "Sin tipo, el documento no se puede pedir ni exigir: queda como " +
              "un archivo suelto en el expediente." });
  }
  const archivo = String(b.file_name || "").trim();
  if (!archivo) {
    return res.status(400).json({ ok: false, error: "ARCHIVO_REQUERIDO",
      detail: "El nombre del archivo es con lo que alguien lo encuentra después." });
  }
  // La vigencia es opcional —no todo documento vence— pero si viene, tiene que
  // ser una fecha de verdad: un «2026-13-45» se guardaría y la comparación de
  // vencimiento diría cualquier cosa.
  let hasta = null;
  if (b.valid_until !== undefined && b.valid_until !== null
      && String(b.valid_until).trim() !== "") {
    const d = fechaLocal.leerDia(b.valid_until, { campo: "valid_until" });
    if (!d.ok) return res.status(400).json({ ok: false, ...d });
    hasta = d.dia;
  }

  // EL INSERT SE ACOTA SOLO: `INSERT … SELECT … FROM suppliers` que no inserta
  // nada si el proveedor no está en el alcance de quien carga. La guarda de
  // arriba ya lo comprobó, y las dos detectoras de alcance lo pidieron igual
  // —es la convención que este repositorio pagó con GOS-193—: el alcance no
  // puede depender de que una guarda siga estando cerca, porque un comentario
  // de más la aleja.
  const fi = filtro(req, "s");
  const info = db.prepare(`INSERT INTO supplier_documents
      (supplier_id, document_type, file_name, file_size, mime_type, r2_key, url,
       valid_until, status, uploaded_by)
    SELECT s.id, ?,?,?,?,?,?,?, 'ACTIVE', ?
      FROM suppliers s WHERE s.id = ? AND ${fi.sql}`)
    .run(tipo, archivo,
         b.file_size != null ? Number(b.file_size) : null,
         b.mime_type ?? null, b.r2_key ?? null, b.url ?? null, hasta,
         req.user?.id ?? null, prov.id, ...fi.params);
  // Puede no insertar NADA si el proveedor dejó de estar en el alcance entre la
  // guarda y esta línea. Decirlo es la diferencia entre «se cargó» y una
  // respuesta que miente.
  if (!info.changes) {
    return res.status(404).json({ ok: false, error: "PROVEEDOR_NO_EXISTE" });
  }

  // El cuarto argumento es un OBJETO —`{ userId }`—, no el id suelto: pasarlo
  // suelto dejaría el evento sin autor y sin que nada falle, porque el valor
  // por omisión es null. Lo leí de la firma antes de compilar.
  sp.registrarEvento(prov.id, "DOCUMENTO_CARGADO",
    `${tipo}: ${archivo}${hasta ? ` (vigente hasta ${hasta})` : ""}`,
    { userId: req.user?.id ?? null });
  bitacora(req, { action: "PROVEEDOR_DOCUMENTO_CARGADO",
    username: req.user.username, docId: prov.supplier_code, ip: req.ip || "" });

  const vencido = hasta ? hasta < fechaLocal.hoy() : null;
  res.json({ ok: true, id: info.lastInsertRowid, document_type: tipo,
    valid_until: hasta, vencido,
    // Cargar un documento ya vencido es un caso real —se sube el que había
    // mientras llega el nuevo— y se dice en vez de rechazarlo: rechazarlo
    // dejaría el expediente sin el documento que sí existe.
    ...(vencido ? { aviso: `Este documento ya está vencido (${hasta}). Queda ` +
                           `cargado y marcado como vencido en el expediente.` } : {}) });
}));

// Un documento no se borra: se anula con motivo y queda. Un soporte que
// desaparece es un problema en una revisión, y es lo que el esquema ya decía.
router.patch("/documents/:docId(\\d+)/anular", authenticate, activarProv,
             guard((req, res) => {
  const motivo = String((req.body || {}).reason || "").trim();
  if (!motivo) {
    return res.status(400).json({ ok: false, error: "MOTIVO_REQUERIDO",
      detail: "Un documento que desaparece sin motivo deja sin explicar los " +
              "pagos que se hicieron con él de soporte." });
  }
  // El documento se alcanza SOLO a través de su proveedor, y el proveedor va
  // acotado por empresa en la misma consulta: el id del documento viene de la
  // petición y no se puede confiar en él.
  const f = filtro(req, "s");
  const doc = db.prepare(`SELECT d.id, d.status, d.document_type, s.id AS supplier_id
      FROM supplier_documents d JOIN suppliers s ON s.id = d.supplier_id
     WHERE d.id = ? AND ${f.sql}`).get(Number(req.params.docId), ...f.params);
  if (!doc) return res.status(404).json({ ok: false, error: "DOCUMENTO_NO_EXISTE" });
  if (doc.status === "VOID") {
    return res.status(409).json({ ok: false, error: "YA_ANULADO" });
  }

  db.prepare(`UPDATE supplier_documents SET status = 'VOID', void_reason = ?
    WHERE id = ? AND EXISTS (
      SELECT 1 FROM suppliers s WHERE s.id = supplier_documents.supplier_id
        AND ${f.sql})`)
    .run(motivo, doc.id, ...f.params);
  sp.registrarEvento(doc.supplier_id, "DOCUMENTO_ANULADO",
    `${doc.document_type}: ${motivo}`, { userId: req.user?.id ?? null });
  res.json({ ok: true, id: doc.id, status: "VOID" });
}));

// ─── POST /suppliers — registrar ───────────────────────────────────────────
router.post("/", authenticate, crearProv, guard((req, res) => {
  const r = sp.registrar(req.body || {}, req.user?.id);
  if (r.ok) {
    bitacora(req, { action: "PROVEEDOR_REGISTRADO", username: req.user.username,
      docId: r.supplier_code, ip: req.ip || "" });
  }
  send(res, r);
}));

// ─── PATCH /suppliers/:id/activacion — mover el estado ─────────────────────
//
// El estado decide si un tercero puede facturarnos, así que va con el verbo de
// aprobación y no con el de editar.
router.patch("/:id(\\d+)/activacion", authenticate, activarProv, guard((req, res) => {
  const b = req.body || {};
  const r = sp.cambiarActivacion({
    supplierId: Number(req.params.id),
    hasta: b.activation,
    nota: b.nota ?? b.note ?? null,
    // La identidad sale de la sesión y va al final, para que el cuerpo no la
    // pueda sobrescribir: es la lección de GOS-80.
    userId: req.user?.id,
  });
  if (r.ok) {
    bitacora(req, { action: `PROVEEDOR_${r.to}`, username: req.user.username,
      docId: r.supplier_code, ip: req.ip || "" });
  }
  send(res, r);
}));

// ─── POST /suppliers/:id/portal — habilitar el acceso ──────────────────────
//
// El usuario ES su código, que es regla permanente del dueño. La contraseña la
// define el proveedor con un enlace de un solo uso: nunca se envía una
// temporal.
router.post("/:id(\\d+)/portal", authenticate, activarProv, guard((req, res) => {
  const r = sp.provisionarPortal({
    supplierId: Number(req.params.id),
    userId: req.user?.id,
  });
  if (r.ok) {
    bitacora(req, { action: "PROVEEDOR_PORTAL_HABILITADO", username: req.user.username,
      docId: r.supplier_code, ip: req.ip || "" });
  }
  send(res, r);
}));

// ═══════════════════════════════════════════════════════════════════════════
// GOS-88 · LA FACTURA DEL PROVEEDOR
// ═══════════════════════════════════════════════════════════════════════════
//
// Las dos reglas con dientes de la respuesta 3: sin orden no hay pago, y el
// umbral de 200.000 decide si va a revisión de contabilidad o a caja menor.
const si = require("../services/supplierInvoices");

// Recibir una factura no es aprobarla: entra en RECIBIDA. Por eso basta el
// verbo de crear y no el de aprobar.
router.post("/:id(\\d+)/invoices", authenticate, crearProv, guard((req, res) => {
  const r = si.recibir({ ...(req.body || {}), supplier_id: Number(req.params.id) },
                       req.user?.id);
  if (r.ok) {
    bitacora(req, { action: "PROVEEDOR_FACTURA_RECIBIDA", username: req.user.username,
      docId: String(r.id), ip: req.ip || "" });
  }
  send(res, r);
}));

router.get("/:id(\\d+)/invoices", authenticate, verProv, guard((req, res) => {
  const f = filtro(req);
  // GOS-152 · Cuántas constancias de evento tributario tiene cada factura.
  //
  // Va en ESTA consulta y no en una por factura: la pantalla abre una a la vez,
  // y un `useDatos` por factura abierta obliga a un gancho condicional —que
  // React no admite— o a una petición por cada clic. El conteo cuesta un
  // subselect y responde la pregunta que importa en la lista: cuáles no tienen
  // ninguna.
  res.json({ ok: true, invoices: db.prepare(
    `SELECT i.id, i.supplier_number, i.issue_date, i.currency, i.total_minor,
            i.route, i.state, i.order_kind, i.order_id, i.order_valid_until,
            i.created_at,
            (SELECT COUNT(*) FROM si_tax_events e WHERE e.invoice_id = i.id)
              AS constancias_tributarias
       FROM supplier_invoices i
      WHERE i.supplier_id = ? AND ${f.sql.replace(/\borganization_id\b/g, "i.organization_id")}
      ORDER BY i.id DESC LIMIT 200`).all(Number(req.params.id), ...f.params),
    estados: Object.keys(si.ESTADOS) });
}));

// Aprobar o rechazar una factura mueve plata, así que va con el verbo de
// aprobación —nivel 65— y no con el de editar.
router.patch("/invoices/:invoiceId(\\d+)/estado", authenticate, activarProv,
  guard((req, res) => {
    const b = req.body || {};
    const r = si.cambiarEstado({
      invoiceId: Number(req.params.invoiceId),
      hasta: b.state,
      nota: b.nota ?? b.note ?? null,
      // La identidad sale de la sesión y va al final: el cuerpo no la
      // sobrescribe. Es la lección de GOS-80.
      userId: req.user?.id,
    });
    if (r.ok) {
      bitacora(req, { action: `PROVEEDOR_FACTURA_${r.to}`, username: req.user.username,
        docId: String(req.params.invoiceId), ip: req.ip || "" });
    }
    send(res, r);
  }));

// ─── GOS-89 · Registrar el pago, que es lo que dispara los avisos ──────────
//
// Es un endpoint aparte y no un estado más en el PATCH de arriba, porque pagar
// no es solo mover un estado: resuelve destinatarios y puede fallar en
// resolverlos. Mezclarlo escondería que el aviso al jefe del área pudo no
// llegar a nadie.
router.post("/invoices/:invoiceId(\\d+)/pago", authenticate, activarProv,
  guard((req, res) => {
    const b = req.body || {};
    const r = si.registrarPago({
      invoiceId: Number(req.params.invoiceId),
      soporte: b.soporte ?? b.support ?? null,
      userId: req.user?.id,
    });
    if (r.ok) {
      bitacora(req, { action: "PROVEEDOR_FACTURA_PAGADA", username: req.user.username,
        docId: String(req.params.invoiceId), ip: req.ip || "" });
    }
    send(res, r);
  }));

// ─── GOS-151 · LAS CONSTANCIAS DE EVENTOS TRIBUTARIOS ───────────────────────
//
// Lo que pidió el dueño en su C6: GOS guarda el ESTADO de los eventos que
// alguien gestiona a mano en la plataforma externa, para sostener la
// deducibilidad. No llama a ninguna plataforma, y RADIAN queda fuera.
//
// La ruta específica va ANTES de cualquier paramétrica del mismo prefijo: es la
// trampa que este repositorio documenta y que ya dejó un endpoint inalcanzable.
router.post("/invoices/:invoiceId(\\d+)/eventos-tributarios", authenticate, activarProv,
  guard((req, res) => {
    const b = req.body || {};
    const r = si.registrarEventoTributario({
      invoiceId: Number(req.params.invoiceId),
      // Los dos nombres, por la convención doble del cuerpo que ya tiene el
      // sistema: quien captura desde la pantalla manda uno y una integración
      // podría mandar el otro.
      eventType: b.event_type ?? b.eventType ?? null,
      externalRef: b.external_ref ?? b.externalRef ?? null,
      eventDate: b.event_date ?? b.eventDate ?? null,
      note: b.note ?? b.nota ?? null,
      userId: req.user?.id,
    });
    if (r.ok) {
      bitacora(req, { action: "PROVEEDOR_EVENTO_TRIBUTARIO",
        username: req.user.username, docId: String(req.params.invoiceId),
        details: { tipo: r.event_type, referencia: r.external_ref,
                   fecha: r.event_date },
        ip: req.ip || "" });
    }
    send(res, r);
  }));

router.get("/invoices/:invoiceId(\\d+)/eventos-tributarios", authenticate, verProv,
  guard((req, res) => {
    send(res, si.eventosTributariosDe(Number(req.params.invoiceId), req.user?.id));
  }));

module.exports = router;
