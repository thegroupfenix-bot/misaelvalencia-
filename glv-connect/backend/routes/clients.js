const express = require("express");
const multer  = require("multer");
const crypto  = require("crypto");
const bcrypt  = require("bcryptjs");
const path    = require("path");
const db      = require("../db/database");
const consecutivo = require("../services/consecutivo");
const { ipDeLaPeticion, bitacora, organizacionPropia } = require("./_helpers");
const { authenticate }         = require("../middleware/auth");
const { requireLevel, ROLE_LEVEL } = require("../middleware/rbac");
const { requirePermOrLevel } = require("../services/permissionAccess");
const tenant = require("../services/tenantScope");
const { registrarSilencio } = require("../utils/silencios");
const r2      = require("../storage/r2");
const { generateGlvCode }      = require("../utils/glvCode");
// GOS-63 · Defecto 51: el NIT en una sola forma comparable.
const nit = require("../utils/nit");
const { sendPasswordResetEmail } = require("../utils/email");

function isClientUser(user) {
  return user.role === "CLIENT" || user.role === "SUPPLIER";
}

const router = express.Router();

const { rateLimit } = require("../middleware/rateLimiter");
const pii = require("../utils/piiCrypto");

const kycLimiter = rateLimit(15 * 60 * 1000, 10, "kyc");
const IS_PROD = (process.env.NODE_ENV || "").toLowerCase() === "production";

// ─── Valid KYC status transitions ─────────────────────────────────────────────
const KYC_STATUSES = [
  "PRE_REGISTRATION",
  "UNDER_REVIEW",
  "COMPLIANCE_APPROVED",
  "COMMERCIAL_APPROVED",
  "REJECTED",
  "ACTIVE_CLIENT",
];

const KYC_MAX_BODY_SIZE = 50 * 1024;
const GLV_CODE_REGEX = /^[A-Za-z0-9\-_]{2,50}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ─── Web KYC ingestion (puente Apps Script → GOS) ─────────────────────────────
// Autenticación fail-closed: encabezado X-GLV-Bridge-Key comparado en tiempo constante con KYC_BRIDGE_SECRET
// (>= 32 caracteres, exclusivo de cada entorno). Sin secreto configurado, sin encabezado o con credencial
// inválida → 401 antes de leer o escribir en la base. No existe bypass público.
// Compatibilidad: el único emisor es el puente de Code.gs (gosBridge_), que envía la clave. La función
// sendToERP de registro-clientes.html (llamada directa anónima) no se invoca en ningún flujo.
const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest();
function kycBridgeAuth(req, res, next) {
  const secret = process.env.KYC_BRIDGE_SECRET || "";
  const provided = req.headers["x-glv-bridge-key"];
  const ok = secret.length >= 32 && typeof provided === "string" &&
    crypto.timingSafeEqual(sha256(secret), sha256(provided));
  if (!ok) {
    // ─── GOS-523 · UN RECHAZO QUE NO DEJA RASTRO ES UN CLIENTE PERDIDO ──────
    //
    // El dueño buscó en GOS un cliente registrado en el sitio el 21 de
    // noviembre y no estaba. Lo descubrió UN MES DESPUÉS, porque fue a
    // buscarlo. El 401 estaba bien —es la puerta—; lo que faltaba es que
    // quedara dicho en alguna parte.
    //
    // El MOTIVO se distingue a propósito. «Sin secreto configurado» es un
    // problema del servidor y se arregla poniendo la variable; «clave que no
    // coincide» puede ser el puente desactualizado o alguien golpeando la
    // ruta. Un solo mensaje para los dos obligaría a adivinar cuál es.
    //
    // NO se guarda el cuerpo: todavía no se leyó ni se validó, y puede traer
    // datos personales de alguien que ni siquiera es cliente. Guardar eso sería
    // crear un depósito de datos personales sin consentimiento, alimentado por
    // cualquiera que golpee la ruta.
    try {
      db.prepare(`INSERT INTO kyc_intake_rejections (reason, ip_address, user_agent)
        VALUES (?, ?, ?)`).run(
        secret.length < 32 ? "SIN_SECRETO_CONFIGURADO" : "CLAVE_NO_COINCIDE",
        String(req.ip || "").slice(0, 60),
        String(req.headers["user-agent"] || "").slice(0, 200));
    } catch { /* anotar el rechazo no puede ser lo que tumbe la ruta */ }
    return res.status(401).json({ error: "No autorizado." });
  }
  next();
}
router.post("/kyc", kycLimiter, kycBridgeAuth, (req, res) => {
  try {
    const body = req.body || {};

    const rawSize = JSON.stringify(body).length;
    if (rawSize > KYC_MAX_BODY_SIZE) {
      return res.status(413).json({ error: "Payload excede el tamaño máximo permitido." });
    }

    // GOS-31 · La misma guarda, ahora en un solo sitio. Estas tres rutas la

    // tenían escrita a mano y otras tres no la tenían: tres copias de la

    // misma regla es exactamente cómo apareció esa diferencia.

    if (pii.bloqueaSinCifrado(res, "el KYC del cliente")) return;

    const { glv_code, empresa, email, submission_type } = body;

    if (!glv_code || !empresa || !email) {
      return res.status(400).json({ error: "glv_code, empresa y email son obligatorios." });
    }

    if (!GLV_CODE_REGEX.test(glv_code)) {
      return res.status(400).json({ error: "glv_code contiene caracteres no permitidos." });
    }
    if (typeof empresa !== "string" || empresa.length > 200) {
      return res.status(400).json({ error: "empresa debe ser texto con máximo 200 caracteres." });
    }
    if (!EMAIL_REGEX.test(email) || email.length > 254) {
      return res.status(400).json({ error: "email inválido." });
    }
    if (submission_type && !["CLIENT", "SUPPLIER", "BROKER"].includes(submission_type)) {
      return res.status(400).json({ error: "submission_type inválido." });
    }

    const submType = submission_type || "CLIENT";
    const rawJson  = JSON.stringify(body);
    const encryptedJson = pii.isConfigured() ? pii.encrypt(rawJson) : rawJson;
    const clientIp = ipDeLaPeticion(req);
    const ua       = (req.headers["user-agent"] || "").slice(0, 512);

    const { rep, pais, tel, nit, comercial } = body;

    // Pasos 1–4 en una sola transacción: si cualquier escritura falla,
    // ninguna queda persistida — el registro nunca queda parcialmente creado.
    let clientId;
    let duplicate = false;
    db.transaction(() => {
      // 0. Idempotencia: una reentrega con contenido idéntico al almacenado para este GLV no crea
      //    expediente ni evento de auditoría. kyc_data se cifra con IV aleatorio: se compara el
      //    contenido descifrado, no el texto cifrado. La transacción es IMMEDIATE (bloqueo de
      //    escritura desde el inicio), por lo que la lectura y las escrituras son atómicas también
      //    entre procesos que compartan la misma base.
      const prior = db.prepare("SELECT id, kyc_data FROM clients WHERE glv_code = ?").get(glv_code);
      if (prior && prior.kyc_data) {
        let priorJson = null;
        try {
          priorJson = pii.isConfigured() ? pii.decrypt(prior.kyc_data) : prior.kyc_data;
        } catch (_) { /* no descifrable → se trata como actualización */ }
        if (priorJson === rawJson) {
          duplicate = true;
          clientId = prior.id;
          return;
        }
      }

      // 1. Guardar en kyc_submissions (staging) con datos cifrados
      const sub = db.prepare(`
        INSERT INTO kyc_submissions (submission_type, glv_code, raw_data, ip_address, user_agent, status)
        VALUES (?, ?, ?, ?, ?, 'PENDING')
      `).run(submType, glv_code, encryptedJson, clientIp, ua);
      const submissionId = sub.lastInsertRowid;

      // 2. Upsert de cliente — toda PII (company, representative, email, phone, tax_id, nombre empresa)
      //    se almacena únicamente en kyc_data (cifrado AES-256-GCM). Las columnas individuales y
      //    clients.name quedan libres de PII: name usa el glv_code como identificador técnico.
      const existing = db.prepare("SELECT id FROM clients WHERE glv_code = ?").get(glv_code);
      if (existing) {
        db.prepare(`
          UPDATE clients SET
            name                = ?,
            country             = COALESCE(?, country),
            company             = NULL,
            representative      = NULL,
            email               = NULL,
            phone               = NULL,
            tax_id              = NULL,
            kyc_data            = ?,
            registration_source = 'WEB_KYC',
            kyc_status          = CASE WHEN kyc_status = 'REJECTED' THEN 'PRE_REGISTRATION' ELSE kyc_status END
          WHERE glv_code = ?
        `).run(
          glv_code, pais || null, encryptedJson, glv_code
        );
        clientId = existing.id;
      } else {
        const ins = db.prepare(`
          INSERT INTO clients
            (type, name, country, glv_code, lead_status, kyc_status,
             registration_source, kyc_data, commercial_score, compliance_flag, active)
          VALUES ('buyer', ?, ?, ?, 'UNASSIGNED', 'PRE_REGISTRATION', 'WEB_KYC', ?, 0, 0, 1)
        `).run(
          glv_code, pais || null, glv_code, encryptedJson
        );
        clientId = ins.lastInsertRowid;
      }

      // 3. Marcar submission como procesada — raw_data reemplazado por marcador;
      //    los datos cifrados completos permanecen en clients.kyc_data
      db.prepare(`
        UPDATE kyc_submissions
        SET status = 'PROCESSED', processed_at = datetime('now'), mapped_to_id = ?,
            raw_data = '[CLEARED]'
        WHERE id = ?
      `).run(clientId, submissionId);

      // 4. Audit log
      bitacora(req, {
        action: 'KYC_SUBMITTED',
        username: 'WEB_PORTAL',
        docId: glv_code,
        clientId: clientId,
        ip: clientIp,
        // GOS-47 · Entró por el sitio público de GLV, así que es de GLV.
        organizationId: organizacionPropia()
      });
    }).immediate();

    // 5. Tarea de Compliance — post-commit, no revierte el KYC si falla.
    //    La descripción no incluye PII: los datos están en /clients/:id/kyc-data (Compliance 65+).
    try {
      // Comprobación y creación en una sola transacción IMMEDIATE: en reentrega idéntica la tarea
      // se crea solo si no existe (recupera un fallo previo no fatal) y nunca se duplica, ni con
      // reintentos simultáneos. Una actualización legítima (contenido distinto) siempre crea tarea.
      // Si falla, solo se revierte la tarea: el KYC ya confirmado no se ve afectado.
      const taskTitle = `KYC REVIEW REQUIRED — ${glv_code}`;
      db.transaction(() => {
        if (duplicate && db.prepare("SELECT 1 FROM tasks WHERE title = ? LIMIT 1").get(taskTitle)) return;
        // ALCANCE GLOBAL A PROPOSITO: busca a quién AVISARLE por su cargo, y
        // acotarlo es la PREGUNTA 12 del dueño: si una empresa del grupo no tiene
        // a nadie en ese cargo, el aviso no le llega a nadie, y un aviso que cae
        // en el vacío es peor que no tenerlo porque alguien cree que se envió.
        // Las tres salidas están en docs/PREGUNTAS_ABIERTAS.md. No la decido yo.
        const complianceUser = db.prepare(
          "SELECT id FROM users WHERE role = 'COMPLIANCE' AND active = 1 ORDER BY id LIMIT 1"
        ).get();
        db.prepare(`
          INSERT INTO tasks (title, description, priority, assigned_to, created_by, status)
          VALUES (?, ?, 'high', ?, ?, 'pending')
        `).run(
          taskTitle,
          `Nueva pre-inscripción web recibida. GLV Code: ${glv_code}. Consulte el expediente KYC autorizado.`,
          complianceUser ? complianceUser.id : null,
          complianceUser ? complianceUser.id : null
        );
      }).immediate();
    } catch (taskErr) {
      // Non-fatal: log server-side, record technical audit event (sin PII), and alert via timeline.
      console.error("[POST /clients/kyc] compliance task creation failed (non-fatal):", taskErr.message);
      try {
        bitacora(req, {
          action: "TASK_CREATION_FAILED",
          username: "SYSTEM",
          docId: glv_code,
          clientId: clientId,
          ip: clientIp,
          // GOS-47 · Es la secuela de un KYC que entró por el sitio público de
          // GLV, así que es de GLV. Y esta fila importa más que la mayoría: es
          // el aviso de que la tarea de Compliance NO se creó. Si quedara sin
          // dueño, Compliance no vería el único rastro de lo que le faltó.
          organizationId: organizacionPropia()
        });
        db.prepare(`
          INSERT INTO client_timeline (client_id, event_type, event_description, severity)
          VALUES (?, 'COMPLIANCE_TASK_FAILED', 'Fallo al crear tarea de Compliance tras KYC. Revisar manualmente.', 'WARNING')
        `).run(clientId);
      } catch (alertErr) {
        console.error("[POST /clients/kyc] secondary alert also failed:", alertErr.message);
      }
    }

    return res.status(duplicate ? 200 : 201).json({
      ok: true,
      ...(duplicate ? { duplicate: true } : {}),
      client_id: clientId,
      glv_code,
      kyc_status: "PRE_REGISTRATION",
      lead_status: "UNASSIGNED",
      message: "KYC recibido. Expediente en proceso de revisión.",
    });
  } catch (e) {
    console.error("[POST /clients/kyc]", e.message);
    return res.status(500).json({ error: "Error procesando el registro KYC. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── All remaining routes require authentication ──────────────────────────────
router.use(authenticate);

// ─── GOS-45 · Las dos lecturas de clientes NO tenían ninguna guarda ─────────
//
// Solo `authenticate`. Devolvían `SELECT c.*` de `clients`, que incluye correo,
// teléfono, whatsapp, dirección, NIT y representante — exactamente los datos que
// `/clients/leads` protege con nivel 65 doce líneas más abajo.
//
// LO QUE SE PODÍA HACER
//
// Un MEDIA_MANAGER —nivel 35, el rol interno de menor confianza— pedía
// `GET /clients` y recibía la cartera completa con el contacto de cada cliente.
// Pedía `/clients/leads` y recibía 403 por los mismos datos. La puerta de al
// lado estaba abierta. Lo encontró el auditor de seguridad y lo verifiqué.
//
// LA GUARDA ES DE NIVEL PURO, Y NO DEL EJE DE FUNCIONES
//
// Lo obvio era `requirePermOrLevel("clients", "VER", 40)`. Sería un defecto
// nuevo: `verCli` ya usa `clients.VER` con nivel 65, así que habría DOS puertas
// compartiendo el mismo verbo con niveles distintos — y `canByEither` concede si
// la función existe, sin mirar cuál de las dos se está cruzando. Conceder la
// función para listar clientes abriría de paso la lista de leads de KYC.
//
// Es el patrón exacto que el comentario de este archivo describe veinte líneas
// más abajo y que el auditor encontró activo en ocho archivos de rutas. Así que
// nivel y nada más, que es la disciplina que este archivo ya tenía escrita.
//
// POR QUÉ 40 Y NO 65
//
// Crear un cliente es nivel 40: es trabajo diario de un agente comercial. Quien
// puede crear un cliente tiene que poder listarlos, o el módulo no se puede
// usar. Lo que se cierra es el acceso por debajo de eso.
//
// LO QUE ESTO NO ARREGLA, Y HAY QUE DECIRLO: `clients` no tiene columna de
// organización, así que un nivel 40 de una empresa del grupo sigue viendo la
// cartera de otra. Eso es la Fase 5 del alcance y está en la cola de trabajo.
// EL USUARIO DEL PORTAL PASA, Y NO ES UNA EXCEPCIÓN AL CIERRE
//
// Mi primera versión fue `requireLevel(40)` pelado, y rompió el portal del
// cliente: un rol CLIENT está por debajo de 40 y leía su PROPIA ficha por
// estas dos mismas rutas. Lo cazó `tests/validation-preprod.test.js`, que es
// justo para lo que está.
//
// Los dos manejadores ya acotan al usuario de portal a su registro vinculado
// —uno devuelve solo esa fila, el otro compara `linked_client_id`—, así que lo
// que hay que cerrar es la lectura de la CARTERA COMPLETA por debajo de nivel
// 40, no la lectura de la ficha propia. Son dos cosas distintas que pasaban por
// la misma puerta, y el guardián tiene que distinguirlas.
//
// Se deja pasar al portal acá y el acote queda en el manejador, donde ya
// estaba, en vez de duplicar la regla de vinculación en dos sitios: este
// sistema ya se quemó con siete copias de una condición y el arreglo llegando
// a una.
const soloNivel40 = requireLevel(40);
function verListaCli(req, res, next) {
  if (isClientUser(req.user)) return next();
  return soloNivel40(req, res, next);
}

// ─── GET /clients — list active clients (excludes WEB_KYC leads not yet activated) ──
router.get("/", verListaCli, (req, res) => {
  // CLIENT/SUPPLIER roles can only see their own linked client
  if (isClientUser(req.user)) {
    if (!req.user.linked_client_id) return res.json([]);
    const c = db.prepare("SELECT * FROM clients WHERE id = ?").get(req.user.linked_client_id);
    return res.json(c ? [c] : []);
  }
  const { type } = req.query;
  const fOps = filtroBitacora(req, "o");
  if (!fOps.ok) return res.status(403).json({ error: fOps.error, detail: fOps.detail });
  let q = `
    SELECT
      c.*,
      -- GOS-228 · El conteo es DE LA EMPRESA QUE MIRA. Sin el filtro, la ficha
      -- del cliente le decía a una empresa del grupo cuántas operaciones tiene
      -- la otra con ese mismo cliente, que es volumen de negocio ajeno. El
      -- maestro de clientes es común; el conteo de operaciones no.
      -- El filtro va ESCRITO acá y no interpolado: la detectora lee el texto de
      -- la consulta, y un filtro que llega interpolado le resulta invisible.
      -- Marcó esta subconsulta aunque el filtro estaba, y tiene razón: la
      -- guarda tiene que verse donde está la consulta.
      (SELECT COUNT(*) FROM operations o
        WHERE o.client_id = c.id
          AND (o.organization_id = ? OR ? = 1)) AS operations_count,
      (SELECT COUNT(*) FROM client_documents d WHERE d.client_id = c.id AND d.status != 'DELETED') AS documents_count
    FROM clients c
    WHERE (c.registration_source IS NULL OR c.registration_source = 'MANUAL'
           OR (c.registration_source = 'WEB_KYC' AND c.kyc_status = 'ACTIVE_CLIENT'))`;
  // Los parámetros del filtro van PRIMERO porque su marcador está en la
  // subconsulta del SELECT, antes que cualquier condición del WHERE. El orden
  // no es estético: con los parámetros al final, SQLite los asigna al marcador
  // equivocado y el conteo sale de otra empresa.
  // Dos marcadores por la subconsulta de arriba: el identificador de la empresa
  // y el interruptor del operador de plataforma, que cruza a propósito.
  const params = [fOps.params.length ? fOps.params[0] : null,
                  fOps.params.length ? 0 : 1];
  if (type) { q += " AND c.type = ?"; params.push(type); }
  q += " ORDER BY c.name";
  res.json(db.prepare(q).all(...params));
});

// ─── GET /clients/leads — KYC leads list (COMPLIANCE 65+) ────────────────────
// GOS-24 · Eje aditivo con los niveles conservados tal cual estaban.
// El motivo de la union, en db/schema/permissionAxis.js.
//
// TRES GUARDAS DE ESTE ARCHIVO NO SE MIGRAN, Y ES UNA DECISION, NO OLVIDO.
// 
// El eje de funciones tiene SEIS verbos por modulo —VER, CREAR, EDITAR,
// APROBAR, ANULAR, EXPORTAR— y este modulo usaba CINCO niveles distintos:
// 40, 65, 75, 90 y 100. Los seis verbos ya quedan ocupados por los niveles
// 40 y 65, que son el trabajo diario.
// 
// Si `PATCH /:id/archive` (75) tomara APROBAR, quien reciba la funcion para
// aprobar un KYC —que es nivel 65— podria de paso archivar clientes. Y si
// `POST /catalog/document-types` (90) tomara CREAR, quien pueda crear un
// cliente podria agregar tipos de documento que afectan a TODOS los
// clientes. Eso no es conceder lo justo: es conceder de mas con otro
// nombre.
// 
// Asi que se quedan en el eje de nivel, y con su motivo:
// 
//   PATCH /:id/archive                75   archivar saca al cliente de la
//                                          operacion; es decision de direccion
//   POST /:id/relationships           75   vincular empresas entre si cambia
//   DELETE /:id/relationships/:relId  75   como se consolida el riesgo
//   POST /catalog/document-types      90   afecta a todos los clientes a la vez
//   DELETE /:id                      100   borrado permanente; ver
//                                          docs/ADR-001-client-permanent-delete.md
// 
// LA CAUSA DE FONDO, que no se arregla aqui: la tabla `permissions` tiene una
// columna `resource` que SIEMPRE vale '*'. Esta puesta y nadie la usa. Con
// ella un permiso podria ser `clients.CREAR` sobre el recurso `cliente` y
// otro `clients.CREAR` sobre `catalogo`, y esta limitacion desapareceria.
// Queda en docs/COLA_DE_TRABAJO.md.
// 
// Las comprobaciones de nivel que quedan DENTRO de los handlers tampoco se
// migran: la del archivado por ciclo de vida (75) es la misma decision de
// direccion de arriba, la de subida de documentos distingue al cliente que
// sube lo suyo, y las de notas distinguen al AUTOR de la nota. Autoria no
// es permiso.
const verCli = requirePermOrLevel("clients", "VER", 65);

// ─── GOS-523 · LOS REGISTROS QUE NO ENTRARON, DONDE SE MIRAN ────────────────
//
// Anotar el rechazo no sirve si nadie lo mira: sería otro dato que existe y no
// se ve, que es justo el defecto que este repositorio lleva todo el día
// cerrando. Esta ruta lo pone donde el dueño estaba buscando al cliente que
// faltaba —la pantalla de clientes—, para que la próxima vez se entere el mismo
// día y no un mes después.
//
// `desde` por omisión son 30 días: un rechazo de hace medio año ya no dice nada
// del estado de hoy, y una lista que crece para siempre se deja de mirar.
router.get("/kyc/rechazos", verCli, (req, res) => {
  const dias = Math.min(Math.max(Number(req.query.dias) || 30, 1), 365);
  const desde = new Date(Date.now() - dias * 86400000)
    .toISOString().slice(0, 19).replace("T", " ");

  const filas = db.prepare(`SELECT rejected_at, reason, ip_address
    FROM kyc_intake_rejections WHERE rejected_at >= ?
    ORDER BY rejected_at DESC LIMIT 100`).all(desde);

  const porMotivo = db.prepare(`SELECT reason, COUNT(*) n
    FROM kyc_intake_rejections WHERE rejected_at >= ?
    GROUP BY reason`).all(desde);

  // El consejo va CON el dato. «17 rechazos» no le dice a nadie qué hacer; «el
  // servidor no tiene el secreto configurado» sí.
  const sinSecreto = porMotivo.find(m => m.reason === "SIN_SECRETO_CONFIGURADO");
  const noCoincide = porMotivo.find(m => m.reason === "CLAVE_NO_COINCIDE");
  const consejo =
    sinSecreto ? "El servidor no tiene configurada la variable " +
                 "KYC_BRIDGE_SECRET, o tiene menos de 32 caracteres. Mientras " +
                 "falte, NINGÚN registro del sitio entra a GOS."
  : noCoincide ? "La clave que manda el sitio no coincide con la del servidor. " +
                 "Revise que las dos sean la misma; mientras difieran, ningún " +
                 "registro del sitio entra a GOS."
  : null;

  res.json({ ok: true, dias, total: filas.length, por_motivo: porMotivo,
             consejo, rechazos: filas });
});

// ─── GOS-221 · La bitácora del cliente no cruza de empresa ───────────────────
//
// Dos rutas de este archivo leían `audit_log` filtrando SOLO por cliente, y
// entregan `username`, `action`, la IP y el nombre del actor: la empresa B leía
// quién de la empresa A archivó, reactivó o marcó como duplicado a un cliente,
// cuándo y desde qué dirección. No es un dato comercial: es vigilancia del
// personal ajeno, y sale de la tabla que existe precisamente para que nadie
// pueda negar lo que hizo.
//
// La columna de empresa YA estaba en la fila. `routes/audit.js` la acota desde
// GOS-47; estas dos lecturas, que viven en otro archivo, no heredaron el
// filtro. Es «la regla escrita dos veces y arreglada una sola», ahora entre
// archivos en vez de entre funciones vecinas — así que acá va UNA función para
// las dos, no la condición copiada, que es como nació el defecto.
//
// Las filas viejas (`organization_id` en NULL) quedan fuera, igual que en
// `routes/audit.js` y por el mismo motivo escrito allá: no se pueden atribuir
// hacia atrás sin inventar, y rellenar una bitácora adivinando es falsearla.
//
// Falla cerrado: un usuario cuya empresa no se resuelve está mal configurado,
// no es un administrador del grupo.
// ─── GOS-254 · LA CONDICIÓN SE ESCRIBE EN LA CONSULTA, NO SE INTERPOLA ──────
//
// Esto cerraba bien desde GOS-221 —la bitácora del cliente dejó de cruzar de
// empresa— y era INVISIBLE para la detectora de aislamiento, que lee el texto
// de la consulta y veía `${fb.y}`.
//
// Ahora el ayudante devuelve solo los dos parámetros y cada consulta escribe su
// condición. Es la misma corrección que GOS-251 hizo en el fletamento y GOS-253
// en el cálculo de carga: la repetición del fragmento es el punto, porque es lo
// que hace que el filtro se vea donde se usa.
//
// `cruza` es 1 solo para el operador de plataforma. Cuando el alcance no se
// puede resolver la ruta responde 403 antes de consultar, así que acá no hay
// rama de cierre que inventar.
function filtroBitacora(req) {
  const a = tenant.scope(req.user);
  if (!a.ok) return { ok: false, error: a.error, detail: a.detail };
  return { ok: true, params: [a.crossOrg ? 1 : 0, a.crossOrg ? null : a.organizationId] };
}

// ─── GOS-79 · El cliente que mira SU PROPIO expediente ──────────────────────
//
// EL DEFECTO: PODÍA SUBIR Y NO PODÍA VER
//
// `POST /:id/documents/upload` tenía escrita a mano la excepción del cliente
// propio, así que un cliente SÍ podía subir documentos a su expediente. Pero
// `GET /:id/documents` y `GET /:id/documents/:docId/url` estaban guardadas con
// `verCli` —permiso interno, nivel 65—, que ningún cliente alcanza.
//
// O sea: subía un documento y no lo volvía a ver nunca. Y peor, el portal
// EXIGE el identificador de un documento para pedir el cambio de razón social
// —`POST /client-portal/name-change-requests` lo valida contra
// `client_documents`—, y la única forma de conocer ese identificador era la
// respuesta de la subida. Recargar la página dejaba el trámite imposible.
//
// Un permiso asimétrico —escribir sí, leer no— no es una política: es un
// descuido. Que un cliente lea el documento que él mismo subió a su propio
// expediente no es una decisión de negocio, y por eso no hay que preguntarla.
//
// POR QUÉ ES UNA FUNCIÓN CON NOMBRE Y NO UNA TERCERA COPIA
//
// La excepción estaba escrita a mano en un sitio y hacían falta en tres. Tres
// copias de la misma regla es exactamente cómo apareció la asimetría que esto
// cierra: alguien puso la excepción donde la necesitaba y no donde faltaba.
function esSuPropioExpediente(req) {
  return (req.user.role === "CLIENT" || req.user.role === "SUPPLIER") &&
         Number(req.user.linked_client_id) === Number(req.params.id);
}

// El cliente propio pasa; cualquier otro necesita el permiso interno.
function verCliOPropio(req, res, next) {
  if (esSuPropioExpediente(req)) return next();
  return verCli(req, res, next);
}

// ─── GOS-69 · Las cinco guardas que esperaban la columna `resource` ─────────
//
// La cola de trabajo las anotó como «se quedan en el eje de nivel» por una
// razón concreta: dentro de `clients`, archivar un expediente, vincular
// empresas, agregar tipos de documento al catálogo y el borrado permanente
// comparten el verbo con el alta de un cliente cualquiera. Migrarlas al eje de
// funciones habría concedido de más, porque `clients.CREAR` es uno solo.
//
// Ahora `permissions.resource` se usa de verdad, así que son permisos
// distintos y se pueden conceder uno por uno.
//
// EL NIVEL SE CONSERVA EXACTO, Y ESO ES LO QUE HACE SEGURA LA MIGRACIÓN
//
// 75 para archivar y vincular, 90 para el catálogo, 100 para borrar. Nadie que
// hoy pase por nivel deja de pasar. Y nadie gana nada hoy: las filas de permiso
// existen pero ninguna está concedida, y una puerta por recurso NO la satisface
// un permiso con recurso '*'. Lo que se gana es que a partir de ahora el super
// usuario PUEDE concederlas, que era el pedido original.
const archivarExp  = requirePermOrLevel("clients", "ARCHIVAR", 75,
                                        { resource: "expediente" });
const borrarExp    = requirePermOrLevel("clients", "BORRAR", 100,
                                        { resource: "expediente" });
const crearCatalogo = requirePermOrLevel("clients", "CREAR", 90,
                                         { resource: "catalogo" });
// NOMBRES: `crearRelacion` y no `crearVinculo`.
//
// `crearVinculo` ya existe en este archivo, para `clients.CREAR_EXPEDIENTE`:
// agregar países al expediente de un cliente. Es otra cosa, y reusar el nombre
// daba un `SyntaxError` que me lo dijo de inmediato. La ruta que estas dos
// guardan se llama `/relationships`, así que ese es el nombre.
const crearRelacion = requirePermOrLevel("clients", "CREAR", 75,
                                         { resource: "vinculo" });
const borrarRelacion = requirePermOrLevel("clients", "BORRAR", 75,
                                          { resource: "vinculo" });

const crearCli = requirePermOrLevel("clients", "CREAR", 40);
const crearVinculo = requirePermOrLevel("clients", "CREAR_EXPEDIENTE", 65);
const editarCli = requirePermOrLevel("clients", "EDITAR", 40);
const editarNota = requirePermOrLevel("clients", "EDITAR_EXPEDIENTE", 65);
const anularCli = requirePermOrLevel("clients", "ANULAR", 65);
const aprobarKyc = requirePermOrLevel("clients", "APROBAR", 65);

router.get("/leads", verCli, (req, res) => {
  try {
    const { kyc_status, lead_status, assigned_agent } = req.query;
    let q = `
      SELECT
        c.id, c.glv_code, c.name, c.company, c.country, c.email, c.phone,
        c.representative,
        c.lead_status, c.kyc_status, c.registration_source, c.commercial_score,
        c.compliance_flag, c.created_at, c.last_contact_at,
        c.lifecycle_status, c.lifecycle_reason, c.duplicate_of,
        u.name       AS assigned_agent_name,
        u.username   AS assigned_agent_username,
        rv.name      AS reviewed_by_name
      FROM clients c
      LEFT JOIN users u  ON u.id  = c.assigned_agent
      LEFT JOIN users rv ON rv.id = c.kyc_reviewed_by
      WHERE c.registration_source IS NOT NULL
    `;
    const params = [];
    if (kyc_status)     { q += " AND c.kyc_status = ?";     params.push(kyc_status); }
    if (lead_status)    { q += " AND c.lead_status = ?";    params.push(lead_status); }
    if (assigned_agent) { q += " AND c.assigned_agent = ?"; params.push(assigned_agent); }
    q += " ORDER BY c.created_at DESC LIMIT 500";
    res.json(db.prepare(q).all(...params));
  } catch (e) {
    console.error("[GET /clients/leads]", e.message);
    res.status(500).json({ error: "Error recuperando leads. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── GET /clients/:id — single client ────────────────────────────────────────
// LAS RUTAS LITERALES VAN ANTES DE `/:id`, Y NO ES ESTILO
//
// `GET /:id` se come cualquier ruta de UN segmento declarada después: pedí
// `/clients/nit-duplicados` y Express la resolvió como «el cliente cuyo id es
// "nit-duplicados"», que responde 404. La ruta existía, estaba probada y era
// inalcanzable.
//
// Las de DOS segmentos se salvan por casualidad —`/por-nit/:taxId` y
// `/catalog/...` no coinciden con `/:id`—, y eso es lo que hace al defecto
// difícil de ver: unas funcionan y otras no, sin un patrón evidente.
// ─── GOS-63 · Defecto 51: el mismo NIT en dos clientes distintos ────────────
//
// El cliente YA REGISTRADO con ese NIT, si lo hay. Separado en una función
// porque lo consultan tres sitios —el alta, la edición y la búsqueda previa de
// la pantalla— y escribir la misma consulta tres veces es cómo se desincroniza:
// este repositorio ya pagó eso con siete copias de otra condición.
//
// Los marcados como DUPLICATE no cuentan: ya se resolvieron a favor de otro
// registro, y volver a tropezar con ellos impediría registrar al bueno.
// GOS-136 · Se compara contra TODAS las formas que ese NIT podría tener, no
// solo contra su canónico. El mismo contribuyente se escribe «890.903.938-8»,
// «8909039388» y «890903938», y las tres tienen que encontrarse entre sí.
//
// Recibe el VALOR TECLEADO y no el canónico: las formas se derivan del texto,
// porque el guión es la señal de dónde está el dígito de verificación y el
// canónico ya la perdió.
function clienteConNit(valor, exceptoId = null) {
  const formas = nit.formasComparables(valor);
  if (!formas.length) return null;
  const marcas = formas.map(() => "?").join(",");
  return db.prepare(`
    SELECT id, glv_code, glv_code_permanent, name, company, tax_id,
           lifecycle_status, kyc_status, active
      FROM clients
     WHERE tax_id_norm IN (${marcas})
       AND (lifecycle_status IS NULL OR lifecycle_status != 'DUPLICATE')
       AND (? IS NULL OR id != ?)
     ORDER BY id LIMIT 1`).get(...formas, exceptoId, exceptoId);
}

// La búsqueda por NIT que la auditoría pidió para la pantalla: «en la pantalla,
// búsqueda por NIT antes de dejar crear».
//
// Responde 200 con `encontrado: false` y no 404: no encontrarlo es una
// respuesta legítima a la pregunta, no un error, y un 404 haría que el
// formulario mostrara un fallo donde lo que hay es vía libre.
router.get("/por-nit/:taxId", verCli, (req, res) => {
  const r = nit.revisar(req.params.taxId);
  if (!r.canonico) {
    return res.status(400).json({ ok: false, error: "NIT_VACIO",
      detail: "Escriba el NIT o identificación tributaria." });
  }
  // GOS-136 · El VALOR tecleado, no el canónico: las formas comparables se
  // derivan del texto, donde el guión dice dónde está el dígito.
  const ya = clienteConNit(req.params.taxId);
  res.json({ ok: true, encontrado: !!ya, cliente: ya || null,
             nit_normalizado: r.canonico,
             digito_ok: r.digitoOk ?? null, aviso: r.aviso || null });
});

// Los NITs repetidos que YA están en la base. Es lo que hace falta para
// resolverlos con la acción DUPLICATE que este mismo módulo ya tiene, y lo que
// el arranque pide cuando el índice único no se pudo crear.
router.get("/nit-duplicados", verCli, (req, res) => {
  // ─── GOS-136 · AGRUPA POR CONTRIBUYENTE, NO POR TEXTO DE LA COLUMNA ───────
  //
  // Agrupaba por `tax_id_norm` exacto, así que no veía al mismo contribuyente
  // escrito con y sin su dígito de verificación —«890903938» y «8909039388»—,
  // que es justo la pareja que el hueco de GOS-86b dejó entrar antes de que se
  // cerrara. El informe decía «no hay repetidos» con los repetidos adentro.
  //
  // Ahora se agrupa por la forma SIN dígito, que es la que los dos comparten.
  // Se hace en JavaScript y no en SQL a propósito: la regla de qué formas son
  // el mismo contribuyente vive en `utils/nit.js` y no se reescribe en SQL. Es
  // la misma disciplina de «una sola copia de cada regla» que este repositorio
  // ya pagó siete veces.
  const filas = db.prepare(`
    SELECT id, glv_code, glv_code_permanent, name, company, tax_id, tax_id_norm,
           kyc_status, created_at
      FROM clients
     WHERE tax_id_norm IS NOT NULL
       AND (lifecycle_status IS NULL OR lifecycle_status != 'DUPLICATE')
     ORDER BY id`).all();

  // La clave de agrupación: el cuerpo sin dígito de verificación cuando la fila
  // lo lleva pegado. `formasComparables` ya sabe cuál es, y la más corta es
  // siempre el cuerpo.
  const claveDe = (fila) => {
    const formas = nit.formasComparables(fila.tax_id ?? fila.tax_id_norm);
    if (!formas.length) return fila.tax_id_norm;
    return formas.reduce((a, b) => (b.length < a.length ? b : a));
  };

  const porClave = new Map();
  for (const f of filas) {
    const k = claveDe(f);
    if (!porClave.has(k)) porClave.set(k, []);
    porClave.get(k).push(f);
  }

  const detalle = [...porClave.entries()]
    .filter(([, cs]) => cs.length > 1)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([nitClave, clientes]) => ({
      nit: nitClave, cuantos: clientes.length,
      // Las formas en que está escrito, que es lo que la persona necesita ver
      // para entender por qué dos filas son el mismo contribuyente.
      escrito_como: [...new Set(clientes.map(c => c.tax_id))],
      clientes: clientes.map(({ tax_id_norm, ...resto }) => resto),
    }));

  res.json({ ok: true, grupos: detalle.length, duplicados: detalle,
    nota: detalle.length
      ? "Resuélvalos con la acción DUPLICATE sobre el registro que sobra, " +
        "apuntando al canónico. Mientras haya repetidos, el índice único de la " +
        "base no se puede crear."
      : "No hay NITs repetidos. El índice único de la base protege el maestro." });
});

router.get("/:id", verListaCli, (req, res) => {
  // El acote del portal va ANTES de la consulta, y no después.
  //
  // Estaba después, así que un usuario de portal que pedía ids ajenos recibía
  // 404 para los que no existen y 403 para los que sí: eso le dice cuántos
  // clientes hay y qué ids están ocupados, que es dato de la competencia. Es
  // la misma disciplina que ya se aplicó al aportar evidencia, donde la guarda
  // se subió por encima de la búsqueda para que el código de error no filtrara
  // en qué etapa estaba el expediente.
  if (isClientUser(req.user) && Number(req.user.linked_client_id) !== Number(req.params.id)) {
    return res.status(403).json({ error: "Acceso denegado" });
  }
  const c = db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id);
  if (!c) return res.status(404).json({ error: "Cliente no encontrado" });
  res.json(c);
});

// ─── GET /clients/:id/kyc-data — full KYC expediente (COMPLIANCE 65+) ────────
router.get("/:id/kyc-data", verCli, (req, res) => {
  try {
    const client = db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    const submissions = db.prepare(`
      SELECT id, submission_type, glv_code, submitted_at, status, processed_at, ip_address
      FROM kyc_submissions WHERE mapped_to_id = ? ORDER BY submitted_at DESC
    `).all(req.params.id);

    // GOS-221 · La misma fuga que la historia de ciclo de vida, en la pantalla
    // de KYC: 50 eventos con usuario, acción e IP, sin filtro de empresa.
    const fb = filtroBitacora(req);
    if (!fb.ok) return res.status(403).json({ error: fb.error, detail: fb.detail });
    const auditEvents = db.prepare(`
      SELECT ts, username, action, ip
      FROM audit_log
      WHERE client_id = ? AND (? = 1 OR organization_id = ?)
      ORDER BY ts DESC LIMIT 50
    `).all(req.params.id, ...fb.params);

    // GOS-235 · Las tareas del cliente son DE LA EMPRESA QUE MIRA: el maestro
    // de clientes es común al grupo, pero la agenda sobre ese cliente no. Lo no
    // atribuido se ve, igual que en la lista de tareas.
    const tasks = db.prepare(`
      SELECT t.id, t.title, t.status, t.priority, t.created_at, u.name AS assigned_name
      FROM tasks t
      LEFT JOIN users u ON u.id = t.assigned_to
      WHERE t.title LIKE ?
        AND (t.organization_id = ? OR t.organization_id IS NULL OR ? = 1)
      ORDER BY t.created_at DESC
    `).all(`%${client.glv_code || client.id}%`,
           fb.params.length ? fb.params[0] : null,
           fb.params.length ? 0 : 1);

    let parsedKycData = null;
    if (client.kyc_data) {
      const decrypted = pii.isConfigured() ? pii.decrypt(client.kyc_data) : client.kyc_data;
      try { parsedKycData = JSON.parse(decrypted); } catch (_) {}
    }

    res.json({
      client: { ...client, kyc_data: parsedKycData },
      submissions,
      audit_trail: auditEvents,
      tasks,
    });
  } catch (e) {
    console.error("[GET /clients/:id/kyc-data]", e.message);
    res.status(500).json({ error: "Error accediendo al expediente KYC. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── PATCH /clients/:id/kyc-status (COMPLIANCE 65+) ─────────────────────────
router.patch("/:id/kyc-status", aprobarKyc, async (req, res) => {
  try {
    const { kyc_status, lead_status, assigned_agent, onboarding_notes } = req.body;

    if (kyc_status && !KYC_STATUSES.includes(kyc_status)) {
      return res.status(400).json({
        error: `kyc_status inválido. Valores permitidos: ${KYC_STATUSES.join(", ")}`,
      });
    }

    const client = db.prepare("SELECT id, glv_code, glv_code_permanent, kyc_status FROM clients WHERE id = ?").get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    const updates = [];
    const vals    = [];

    if (kyc_status)        { updates.push("kyc_status = ?");       vals.push(kyc_status); }
    if (lead_status)       { updates.push("lead_status = ?");      vals.push(lead_status); }
    if (assigned_agent !== undefined) {
      updates.push("assigned_agent = ?");
      vals.push(assigned_agent || null);
    }
    if (onboarding_notes)  { updates.push("onboarding_notes = ?"); vals.push(onboarding_notes); }

    if (kyc_status === "COMPLIANCE_APPROVED" || kyc_status === "COMMERCIAL_APPROVED") {
      updates.push("kyc_reviewed_by = ?");
      updates.push("kyc_reviewed_at = datetime('now')");
      vals.push(req.user.id);
    }
    if (kyc_status === "ACTIVE_CLIENT") {
      updates.push("lead_status = 'QUALIFIED'");
      updates.push("active = 1");
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: "Sin campos para actualizar." });
    }

    // Toda la activación (UPDATE cliente + GLV code + audit_log + tarea) en una sola transacción.
    // Si cualquier paso falla, el cliente conserva su estado anterior.
    // El outer db.transaction() garantiza atomicidad completa — cualquier error revierte todo.
    db.transaction(() => {
      if (kyc_status === "ACTIVE_CLIENT" && !client.glv_code_permanent) {
        // Generación atómica del código GLV dentro de la transacción:
        // si hay colisión UNIQUE en glv_code_permanent, el outer transaction revierte
        // tanto el incremento de secuencia como el UPDATE del cliente.
        const nowStr = new Date().toISOString().slice(0, 19).replace("T", " ");
        // GOS-64 · El año de la serie, del día de la OPERACIÓN y no del reloj del
  // proceso. En UTC, el 31 de diciembre después de las 19:00 de Bogotá el
  // reloj ya dice el año entrante: el consecutivo saldría en la serie del año
  // que viene y la que cierra quedaría con un hueco que nadie puede explicar.
  const year   = consecutivo.anioDeLaSerie();
        const seqRow = db.prepare(
          "UPDATE glv_code_sequences SET last_seq = last_seq + 1, updated_at = ? WHERE entity_code = 'GLV-CO' RETURNING last_seq"
        ).get(nowStr);
        if (!seqRow) throw new Error("GLV-CO sequence not found — check glv_code_sequences table");
        updates.push("glv_code_permanent = ?");
        vals.push(`GLV-CO-CLI-${year}-${String(seqRow.last_seq).padStart(5, "0")}`);
        db.prepare(`UPDATE clients SET ${updates.join(", ")} WHERE id = ?`).run(...vals, req.params.id);
      } else {
        db.prepare(`UPDATE clients SET ${updates.join(", ")} WHERE id = ?`).run(...vals, req.params.id);
      }

      const actionMap = {
        UNDER_REVIEW:        "KYC_ASSIGNED",
        COMPLIANCE_APPROVED: "KYC_APPROVED",
        COMMERCIAL_APPROVED: "KYC_APPROVED",
        REJECTED:            "KYC_REJECTED",
        ACTIVE_CLIENT:       "CLIENT_ACTIVATED",
      };
      const action = actionMap[kyc_status] || "KYC_REVIEWED";
      bitacora(req, {
        action: action,
        username: req.user.username,
        docId: client.glv_code,
        clientId: client.id,
        ip: req.ip
      });

      // Auto-task on activation — dentro de la misma transacción
      if (kyc_status === "ACTIVE_CLIENT") {
        // GOS-235 · La tarea hereda la empresa de QUIEN ACTIVA. Antes nacía
        // sin empresa y aparecía en la lista de las tres: la activación de un
        // cliente la hace una empresa concreta, y la tarea de seguimiento es
        // de ella.
        db.prepare(`
          INSERT INTO tasks (title, description, priority, assigned_to, created_by, status, organization_id)
          VALUES (?, ?, 'medium', ?, ?, 'pending',
                  (SELECT organization_id FROM users WHERE id = ?))
        `).run(
          `CLIENT ACTIVATED — ${client.glv_code}`,
          `Cliente activado y listo para operaciones. GLV Code: ${client.glv_code}. Activado por: ${req.user.username}`,
          req.user.id, req.user.id, req.user.id
        );

        // El código GLV es el usuario del portal. Se vincula una única cuenta CLIENT.
        const fullClient = db.prepare("SELECT * FROM clients WHERE id=?").get(client.id);
        let kyc = {};
        try {
          const decrypted = fullClient.kyc_data && (pii.isConfigured() ? pii.decrypt(fullClient.kyc_data) : fullClient.kyc_data);
          kyc = decrypted ? JSON.parse(decrypted) : {};
        } catch (_) {}
        const portalEmail = fullClient.email || kyc.email;
        if (portalEmail) {
          const username = String(fullClient.glv_code || fullClient.glv_code_permanent || "").toLowerCase();
          if (!username) throw new Error("CLIENT_PORTAL_USERNAME_MISSING");
          // ─── GOS-78 · Una cuenta que ya existe NO se re-apunta en silencio ──
          //
          // EL DEFECTO
          //
          // Era `SELECT id FROM users WHERE username=?` y, si había fila,
          // `UPDATE users SET linked_client_id=?, role='CLIENT', email=?`. O
          // sea: si el nombre de usuario ya existía, se le cambiaba el cliente
          // vinculado y el CORREO, sin mirar de quién era esa cuenta.
          //
          // CÓMO SE LLEGA A QUE EXISTA
          //
          // El nombre de usuario sale de `glv_code || glv_code_permanent`, y
          // esos son DOS espacios de nombres distintos sin garantía de
          // unicidad entre ellos:
          //
          //   `glv_code`           lo manda el formulario web en el cuerpo de
          //                        `POST /clients/kyc`, y NO tiene índice único.
          //   `glv_code_permanent` lo acuña esta misma transacción con la
          //                        secuencia, y SÍ tiene índice único.
          //
          // Un `glv_code` del formulario igual a un `glv_code_permanent` ya
          // acuñado —y el formato es predecible— produce el mismo nombre de
          // usuario. Entonces el cliente legítimo PERDÍA su portal y su correo
          // quedaba reemplazado por el del otro expediente: con ese correo se
          // pide el enlace de contraseña, así que es la cuenta entera.
          //
          // No es alcanzable desde fuera: `POST /clients/kyc` exige el secreto
          // del puente, de 32 caracteres o más. Es alcanzable por COLISIÓN
          // entre los dos espacios de nombres, y el daño no lo hace la
          // colisión sino cómo se atendía.
          //
          // LO QUE SE CONSERVA
          //
          // El caso legítimo de esta rama es reactivar al MISMO cliente: su
          // cuenta ya existe y hay que volver a habilitarla. Eso sigue igual.
          // Lo que se detiene es tomar la cuenta de OTRO expediente.
          const existingUser = db.prepare(
            // ALCANCE GLOBAL A PROPOSITO: busca por NOMBRE DE USUARIO, único en todo
        // el sistema. Es resolver una identidad, no recorrer un directorio.
        "SELECT id, role, linked_client_id FROM users WHERE username=?").get(username);
          if (existingUser && existingUser.linked_client_id !== client.id) {
            // Se lanza para que la transacción entera se revierta: el cliente
            // conserva su estado anterior en lugar de quedar activado con una
            // cuenta de portal que no es suya. El mensaje dice qué hacer,
            // porque quien lo recibe es cumplimiento y no un programador.
            throw new Error(
              `CLIENT_PORTAL_USERNAME_EN_USO: el usuario de portal "${username}" ` +
              `ya pertenece a ${existingUser.linked_client_id == null
                ? `una cuenta interna con rol ${existingUser.role}`
                : `el cliente ${existingUser.linked_client_id}`}. ` +
              `El código de este expediente colisiona con uno ya asignado: ` +
              `corrija el código antes de activarlo. No se reasigna la cuenta ` +
              `existente, porque eso le quitaría el portal y el correo a su dueño.`);
          }
          if (existingUser) {
            // ALCANCE COMPROBADO ARRIBA: `existingUser` salió de la búsqueda por
            // NOMBRE DE USUARIO de unas líneas arriba, que es único en todo el
            // sistema. Y la empresa se alinea con la del cliente por lo mismo
            // que en el INSERT de abajo: la cuenta de portal es del cliente.
            db.prepare(`UPDATE users SET linked_client_id=?, role='CLIENT', email=?,
                 active=1, organization_id=COALESCE(organization_id, ?) WHERE id=?`)
              .run(client.id, portalEmail.toLowerCase(),
                   fullClient.organization_id ?? null, existingUser.id);
          } else {
            const temporaryHash = bcrypt.hashSync(crypto.randomBytes(32).toString("hex"), 10);
            // ─── GOS-167 · La cuenta de portal NACE CON LA EMPRESA DEL CLIENTE ──
            //
            // Nacía sin `organization_id`, o sea exactamente el usuario mal
            // configurado que GOS-164 y GOS-166 vinieron cerrando: con el `1=1`
            // de `filtroDeActor` un usuario sin empresa veía listados de las
            // tres, y con las guardas nuevas no puede hacer nada. Las dos
            // respuestas son malas.
            //
            // La empresa sale del CLIENTE —la fila que esta ruta ya trajo— y no
            // de quien provisiona: si saliera del administrador, un
            // administrador que cruza empresas crearía la cuenta del cliente en
            // la empresa equivocada.
            db.prepare(`INSERT INTO users
              (username, password, role, name, email, first_login, profile_completed, linked_client_id, active, organization_id)
              VALUES (?, ?, 'CLIENT', ?, ?, 1, 1, ?, 1, ?)`)
              .run(username, temporaryHash, fullClient.glv_code || username,
                   portalEmail.toLowerCase(), client.id,
                   fullClient.organization_id ?? null);
          }
          bitacora(req, {
            action: "CLIENT_PORTAL_PROVISIONED",
            username: req.user.username,
            docId: fullClient.glv_code,
            clientId: client.id,
            ip: req.ip
          });
        } else {
          // No bloquea la aprobación KYC heredada sin correo. Compliance conserva evidencia para completar el dato.
          bitacora(req, {
            action: "CLIENT_PORTAL_PENDING_EMAIL",
            username: req.user.username,
            docId: fullClient.glv_code,
            clientId: client.id,
            ip: req.ip
          });
        }
      }
    })();

    // La cuenta se crea en la transacción anterior. El correo lleva un enlace de un solo uso
    // para que el cliente defina su propia contraseña, nunca una contraseña temporal.
    let portalInvitation = null;
    if (kyc_status === "ACTIVE_CLIENT") {
      let inviteTokenHash = null;
      try {
        const activated = db.prepare("SELECT id, glv_code FROM clients WHERE id=?").get(req.params.id);
        // ALCANCE COMPROBADO ARRIBA: busca la cuenta de portal DEL CLIENTE que
        // se acaba de traer, por su `linked_client_id`. No es una enumeración
        // del directorio: devuelve la cuenta de UN cliente, y la frontera la da
        // el cliente, que es la fila que el manejador ya trajo.
        const account = db.prepare("SELECT id, username, name, email FROM users WHERE linked_client_id=? AND role='CLIENT' AND active=1").get(activated.id);
        if (account && account.email) {
          const rawToken = crypto.randomBytes(32).toString("hex");
          const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
          inviteTokenHash = tokenHash;
          const now = new Date();
          const expiresAt = new Date(now.getTime() + 60 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
          db.prepare("INSERT INTO password_reset_tokens (token_hash, user_id, created_at, expires_at, created_from_ip) VALUES (?, ?, ?, ?, ?)")
            .run(tokenHash, account.id, now.toISOString().slice(0, 19).replace("T", " "), expiresAt, (req.ip || "").slice(0, 45));
          const origin = (process.env.CLIENT_ORIGIN || "").replace(/\/$/, "");
          if (!origin) throw new Error("CLIENT_ORIGIN_NOT_CONFIGURED");
          await sendPasswordResetEmail(account, `${origin}/reset-password?token=${rawToken}`);
          portalInvitation = { sent: true, username: account.username };
          bitacora(req, {
            action: "CLIENT_PORTAL_INVITATION_SENT",
            username: req.user.username,
            docId: activated.glv_code,
            clientId: activated.id,
            ip: req.ip
          });
        }
      } catch (inviteError) {
        console.error("[CLIENT_PORTAL_INVITATION]", inviteError.message);
        // Invitación PENDIENTE (no enviada): sin SMTP, sin CLIENT_ORIGIN o con fallo de transporte.
        portalInvitation = { sent: false, pending: true };
        try {
          // El enlace nunca llegó al cliente: se invalida para no dejar un token vivo sin entregar.
          if (inviteTokenHash) db.prepare("DELETE FROM password_reset_tokens WHERE token_hash=?").run(inviteTokenHash);
          bitacora(req, {
            action: "CLIENT_PORTAL_INVITATION_PENDING",
            username: req.user.username,
            docId: client.glv_code,
            clientId: client.id,
            ip: req.ip
          });
        } catch (_) {}
      }
    }

    res.json({ ...db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id), portal_invitation: portalInvitation });
  } catch (e) {
    console.error("[PATCH /clients/:id/kyc-status]", e.message);

    // ─── GOS-78 · Un choque de estado no es un fallo del servidor ────────────
    //
    // El 500 genérico dice «inténtelo de nuevo o contacte a soporte», y para
    // estos dos casos eso es justo lo contrario de lo que hay que hacer:
    // reintentar NO va a funcionar nunca, porque lo que falla es el código del
    // expediente y no el servidor.
    //
    // Es 409 y no 400 por la misma razón que el defecto 56: la petición es
    // válida y el documento existe; lo que impide la acción es el estado en
    // que están los datos. Y el detalle viaja, porque quien lo lee es
    // cumplimiento y necesita saber qué corregir.
    // `CLIENT_PORTAL_USERNAME_MISSING` está mapeado pero HOY ES CÓDIGO MUERTO:
    // la activación acuña el código permanente cuando falta, así que después
    // de ese paso el usuario nunca está vacío. Lo descubrí escribiendo la
    // prueba, que esperaba un 409 y recibió un 200. Se conserva el mapeo
    // porque no cuesta nada y queda correcto si la acuñación cambia, pero no
    // es un camino vivo y no hay que leerlo como tal.
    const choques = {
      CLIENT_PORTAL_USERNAME_EN_USO: "CLIENT_PORTAL_USERNAME_EN_USO",
      CLIENT_PORTAL_USERNAME_MISSING: "CLIENT_PORTAL_USERNAME_MISSING",
    };
    const codigo = Object.keys(choques).find(c => e.message.startsWith(c));
    if (codigo) {
      return res.status(409).json({ ok: false, error: codigo,
        detail: codigo === "CLIENT_PORTAL_USERNAME_MISSING"
          ? "Este expediente no tiene código GLV, y el código es el usuario del " +
            "portal. No se puede activar sin él: asígnele el código antes de activarlo."
          : e.message.slice(codigo.length + 2) });
    }

    res.status(500).json({ error: "Error actualizando el estado KYC. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── POST /clients — create client (ERP internal) ────────────────────────────
router.post("/", crearCli, (req, res) => {
  const { type, name, company, country, representative, email, phone, whatsapp, address, tax_id, preferred_lang } = req.body;
  if (!name) return res.status(400).json({ error: "Nombre requerido" });

  // EL NIT, ANTES DE INSERTAR
  //
  // Se RECHAZA y no se avisa. Dos expedientes del mismo contribuyente es el
  // defecto que parte la cartera y el historial en dos, y el KYC se acaba
  // haciendo sobre uno de los dos sin que nadie sepa cuál. No hay lectura
  // legítima de dos clientes con el mismo NIT: el que ya está es el cliente.
  //
  // La respuesta trae el id y el código del que ya existe, que es lo que la
  // persona necesita: no estaba intentando crear un duplicado, estaba
  // intentando encontrar a su cliente.
  const revision = nit.revisar(tax_id, { pais: country });
  if (revision.canonico) {
    const ya = clienteConNit(tax_id);
    if (ya) {
      return res.status(409).json({ ok: false, error: "NIT_YA_REGISTRADO",
        cliente: ya,
        detail: `El NIT ${tax_id} ya está registrado como ${ya.name}` +
                `${ya.company ? ` (${ya.company})` : ""}, código ` +
                `${ya.glv_code_permanent || ya.glv_code || ya.id}. Es el mismo ` +
                `contribuyente: use ese expediente en vez de abrir otro. Si de ` +
                `verdad son dos entidades distintas, revise el NIT.` });
    }
  }

  const r = db.prepare(`
    INSERT INTO clients
      (type, name, company, country, representative, email, phone, whatsapp, address, tax_id, tax_id_norm, preferred_lang, created_by, registration_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL')
  `).run(
    type || "buyer", name, company || null, country || null, representative || null,
    email || null, phone || null, whatsapp || null, address || null,
    tax_id || null, revision.canonico, preferred_lang || "en", req.user.id
  );

  const creado = db.prepare("SELECT * FROM clients WHERE id = ?").get(r.lastInsertRowid);
  // El aviso del dígito de verificación va APARTE del rechazo, y no bloquea:
  // el sistema también registra compradores del exterior, cuyo identificador
  // no es un NIT y no lleva ese dígito. Bloquear por él dejaría sin poder
  // registrar a un comprador de Medio Oriente, que es el negocio que esto hace.
  res.status(201).json(revision.aviso ? { ...creado, aviso: revision.aviso } : creado);
});

// ─── PUT /clients/:id — update client ────────────────────────────────────────
// Defecto 52 · El último que guarda ganaba, sin versión y sin auditoría.
//
// Los campos que se auditan con VALOR y los que solo con NOMBRE.
//
// La bitácora tiene que permitir reconstruir un cambio pisado; eso pide guardar
// el valor anterior. Pero `audit_log` no está cifrada, y nombre, correo,
// teléfono, dirección y NIT son datos personales que el sistema sí cifra en su
// tabla. Volcarlos en la bitácora crearía una SEGUNDA COPIA EN CLARO de
// exactamente lo que se cifró en la primera, y el cifrado de `clients` dejaría
// de servir para nada.
//
// Así que de los campos personales se registra QUÉ cambió y no a qué: queda la
// atribución —quién, cuándo, qué campo— sin una copia nueva del dato. De los
// demás se registra el valor, porque reconstruir «lo pusieron en INACTIVO» o
// «le cambiaron el país» no expone a nadie.
const CLI_CAMPOS_PII = new Set(["name", "company", "representative", "email",
                                "phone", "whatsapp", "address", "tax_id"]);

router.put("/:id", editarCli, (req, res) => {
  const antes = db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id);
  if (!antes) return res.status(404).json({ error: "Cliente no encontrado" });

  const { type, name, company, country, representative, email, phone, whatsapp,
          address, tax_id, preferred_lang, active } = req.body;

  // ─── GOS-444 · ESTA RUTA YA NO TOCA `active` ──────────────────────────────
  //
  // Archivar un expediente lo saca de circulación comercial, y tiene su propia
  // facultad: `PATCH /:id/archive` exige `clients.ARCHIVAR` o nivel 75. Esta
  // ruta exige `clients.EDITAR` o nivel 40, y escribía `active`, así que un
  // AGENTE archivaba a cualquiera mandando un campo más: 35 niveles de brecha.
  //
  // Y DEJABA EL EXPEDIENTE A MEDIO ARCHIVAR. La ruta de archivar pone
  // `active = 0` Y `lead_status = 'ARCHIVED'`; ésta sólo ponía `active = 0`.
  // El cliente quedaba inactivo sin marcar, así que no entraba ni en la lista
  // de activos ni en la de archivados: un expediente que nadie vuelve a mirar.
  //
  // Se RECHAZA en vez de ignorarse: ignorarlo dejaría a la pantalla creyendo
  // que archivó a un cliente que sigue en la lista de activos.
  if (active !== undefined) {
    return res.status(403).json({ ok: false, error: "ARCHIVAR_EXIGE_SU_FACULTAD",
      detail: "Sacar un expediente de circulación —o devolverlo— es una facultad " +
              "aparte de editar su ficha, y deja constancia del motivo. Va por " +
              "PATCH /clients/:id/archive, que exige ARCHIVAR o nivel 75.",
      ruta: `PATCH /clients/${req.params.id}/archive` });
  }

  // LA VERSIÓN OPTIMISTA
  //
  // Quien edita manda la fecha de modificación que leyó. Si no coincide, otro
  // guardó entremedio: se responde 409 con lo que cambió y no se pisa nada.
  //
  // Es OPCIONAL a propósito. Exigirla rompería a todo formulario que hoy no la
  // manda, y el frontend todavía no la envía. Sin ella el comportamiento es el
  // de siempre —el último gana— pero ahora queda auditado, que era «lo primero
  // y barato» que recomendó la auditoría. Cuando el formulario la mande, la
  // protección se activa sola.
  const esperada = req.body.expected_updated_at;
  if (esperada !== undefined && esperada !== null &&
      String(esperada) !== String(antes.updated_at ?? "")) {
    const cambiados = ["type", "name", "company", "country", "representative",
                       "email", "phone", "whatsapp", "address", "tax_id",
                       "preferred_lang", "active"]
      .filter(k => req.body[k] !== undefined &&
                   String(req.body[k] ?? "") !== String(antes[k] ?? ""));
    return res.status(409).json({
      error: "CLIENTE_MODIFICADO",
      updated_at: antes.updated_at,
      expected_updated_at: esperada,
      campos_en_conflicto: cambiados,
      detail: "Otra persona guardó esta ficha después de que usted la abrió. " +
              "Si guarda ahora, su versión pisa la de ella sin que se entere. " +
              "Vuelva a cargar la ficha y repita solo lo que quiera cambiar.",
    });
  }

  // GOS-63 · EL NIT TAMBIÉN SE DEFIENDE AL EDITAR
  //
  // Sin esto el defecto 51 entra por la puerta de atrás: se crea el cliente sin
  // NIT —que el alta permite, porque un comprador del exterior puede no
  // tenerlo— y después se le pone el NIT de otro. El resultado es el mismo que
  // el defecto describe: dos expedientes del mismo contribuyente.
  //
  // Se excluye el propio id: guardar la ficha sin cambiar el NIT no puede
  // chocar consigo misma.
  const revEdit = nit.revisar(tax_id, { pais: country ?? antes.country });
  if (revEdit.canonico && revEdit.canonico !== antes.tax_id_norm) {
    const ya = clienteConNit(tax_id, Number(req.params.id));
    if (ya) {
      return res.status(409).json({ ok: false, error: "NIT_YA_REGISTRADO",
        cliente: ya,
        detail: `Ese NIT ya está registrado como ${ya.name}, código ` +
                `${ya.glv_code_permanent || ya.glv_code || ya.id}. Dos ` +
                `expedientes del mismo contribuyente parten la cartera y el ` +
                `historial en dos. Si este registro es el duplicado, márquelo ` +
                `con la acción DUPLICATE apuntando al ${ya.id}.` });
    }
  }

  const ahora = new Date().toISOString();
  db.prepare(`
    UPDATE clients SET
      type = COALESCE(?, type), name = COALESCE(?, name), company = COALESCE(?, company),
      country = COALESCE(?, country), representative = COALESCE(?, representative),
      email = COALESCE(?, email), phone = COALESCE(?, phone), whatsapp = COALESCE(?, whatsapp),
      address = COALESCE(?, address), tax_id = COALESCE(?, tax_id),
      -- La forma canónica se recalcula con el NIT nuevo. Si no se tocó el NIT,
      -- el valor llega nulo y COALESCE conserva la que había: sin esto, guardar
      -- la ficha sin tocar el NIT dejaría la columna de comparación vacía y el
      -- índice único dejaría de proteger esa fila.
      -- (Sin comillas invertidas en este comentario: van dentro de una
      --  plantilla de JavaScript y la cierran. Es la cuarta vez que me pasa.)
      tax_id_norm = COALESCE(?, tax_id_norm),
      preferred_lang = COALESCE(?, preferred_lang),
      updated_at = ?
    WHERE id = ?
  `).run(
    type||null, name||null, company||null, country||null, representative||null,
    email||null, phone||null, whatsapp||null, address||null, tax_id||null,
    revEdit.canonico || null,
    preferred_lang||null,
    ahora, req.params.id
  );

  const despues = db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id);

  // LA BITÁCORA, QUE NO EXISTÍA
  //
  // `PUT /clients/:id` no escribía una sola línea. Un cambio pisado no dejaba
  // rastro ni para reconstruirlo después: no se sabía quién lo hizo, cuándo, ni
  // qué tocó.
  //
  // Solo se escribe si algo cambió de verdad. Una línea por cada guardado que no
  // cambió nada convierte la bitácora en ruido, y entonces nadie la lee cuando
  // hace falta.
  const diff = {};
  for (const k of Object.keys(despues)) {
    if (k === "updated_at" || String(antes[k] ?? "") === String(despues[k] ?? "")) continue;
    diff[k] = CLI_CAMPOS_PII.has(k)
      ? "(dato personal: cambió, el valor no se copia a la bitácora)"
      : { antes: antes[k], despues: despues[k] };
  }

  if (Object.keys(diff).length) {
    try {
      bitacora(req, {
        action: "CLIENT_UPDATED",
        username: req.user.username,
        docId: antes.glv_code || null,
        clientId: antes.id,
        details: { campos: Object.keys(diff), diff },
        ip: ipDeLaPeticion(req)
      });
    } catch (e) {
      // La bitácora no puede tumbar el guardado, pero tampoco callarse: once
      // módulos pasaron meses sin escribir una línea por un catch silencioso.
      console.error(`[PUT /clients/${req.params.id}] cambio guardado sin auditar: ${e.message}`);
    }
  }

  res.json(despues);
});

// ─── PATCH /clients/:id/archive — archive client (DIRECTOR 75+) ──────────────
router.patch("/:id/archive", archivarExp, (req, res) => {
  try {
    const client = db.prepare("SELECT id, glv_code, kyc_status FROM clients WHERE id = ?").get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    db.prepare("UPDATE clients SET active = 0, lead_status = 'ARCHIVED' WHERE id = ?").run(req.params.id);

    bitacora(req, {
      action: "CLIENT_ARCHIVED",
      username: req.user.username,
      docId: client.glv_code,
      clientId: client.id,
      ip: req.ip
    });

    res.json(db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id));
  } catch (e) {
    console.error("[PATCH /clients/:id/archive]", e.message);
    res.status(500).json({ error: "Error archivando el cliente. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── PATCH /clients/:id/lifecycle — lifecycle transition (COMPLIANCE 65+) ────
const LIFECYCLE_ACTIONS  = ["ARCHIVE", "ON_HOLD", "DUPLICATE", "REACTIVATE"];
const LIFECYCLE_STATUSES = { ARCHIVE: "ARCHIVED", ON_HOLD: "ON_HOLD", DUPLICATE: "DUPLICATE", REACTIVATE: "ACTIVE" };
const LIFECYCLE_AUDITS   = { ARCHIVE: "LIFECYCLE_ARCHIVED", ON_HOLD: "LIFECYCLE_ON_HOLD", DUPLICATE: "LIFECYCLE_DUPLICATE", REACTIVATE: "LIFECYCLE_REACTIVATED" };

router.patch("/:id/lifecycle", editarCli, (req, res) => {
  try {
    const { action, reason, duplicate_of } = req.body;

    if (!LIFECYCLE_ACTIONS.includes(action)) {
      return res.status(400).json({ error: `Acción inválida. Valores: ${LIFECYCLE_ACTIONS.join(", ")}` });
    }
    const userLevel = ROLE_LEVEL[req.user?.role] || 0;
    if (["ARCHIVE", "ON_HOLD"].includes(action) && userLevel < 75) {
      return res.status(403).json({ error: "Se requiere nivel DIRECTOR (75) para archivar o suspender." });
    }
    if (action === "DUPLICATE" && !duplicate_of) {
      return res.status(400).json({ error: "Se requiere duplicate_of (id del registro canónico)." });
    }
    if (action === "REACTIVATE" && userLevel < 75) {
      return res.status(403).json({ error: "Se requiere nivel DIRECTOR (75) para reactivar." });
    }

    const client = db.prepare(
      "SELECT id, glv_code, kyc_status, lifecycle_status FROM clients WHERE id = ?"
    ).get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    if (action === "REACTIVATE" && client.lifecycle_status === "ACTIVE") {
      return res.status(400).json({ error: "El cliente ya está activo." });
    }

    const updates = [
      "lifecycle_status = ?",
      "lifecycle_reason = ?",
      "lifecycle_updated_by = ?",
      "lifecycle_updated_at = datetime('now')",
    ];
    const vals = [LIFECYCLE_STATUSES[action], reason || null, req.user.id];

    if (action === "DUPLICATE") { updates.push("duplicate_of = ?"); vals.push(duplicate_of); }
    updates.push(`active = ${action === "REACTIVATE" ? 1 : 0}`);

    db.prepare(`UPDATE clients SET ${updates.join(", ")} WHERE id = ?`).run(...vals, req.params.id);

    bitacora(req, {
      action: LIFECYCLE_AUDITS[action],
      username: req.user.username,
      docId: client.glv_code,
      clientId: client.id,
      ip: req.ip
    });

    res.json(db.prepare("SELECT * FROM clients WHERE id = ?").get(req.params.id));
  } catch (e) {
    console.error("[PATCH /clients/:id/lifecycle]", e.message);
    res.status(500).json({ error: "Error en la transición de lifecycle. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── GET /clients/:id/lifecycle-history (COMPLIANCE 65+) ─────────────────────
router.get("/:id/lifecycle-history", verCli, (req, res) => {
  try {
    const client = db.prepare(
      "SELECT id, glv_code, lifecycle_status, lifecycle_reason, lifecycle_updated_at, duplicate_of FROM clients WHERE id = ?"
    ).get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    const fb = filtroBitacora(req);
    if (!fb.ok) return res.status(403).json({ error: fb.error, detail: fb.detail });

    const history = db.prepare(`
      SELECT al.ts, al.username, al.action, al.ip, u.name AS actor_name
      FROM audit_log al
      LEFT JOIN users u ON u.username = al.username
      WHERE al.client_id = ? AND al.action LIKE 'LIFECYCLE_%'
        AND (? = 1 OR al.organization_id = ?)
      ORDER BY al.ts DESC LIMIT 100
    `).all(req.params.id, ...fb.params);

    res.json({ client, history });
  } catch (e) {
    console.error("[GET /clients/:id/lifecycle-history]", e.message);
    res.status(500).json({ error: "Error recuperando historial. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── canDeleteClient — referential integrity check ───────────────────────────
// ─── GOS-228 · ACÁ EL ALCANCE GLOBAL ES LA PROTECCIÓN, NO LA FUGA ──────────
//
// Esta función decide si un cliente se puede borrar. Acotarla por empresa
// sería el defecto: si la empresa A tiene cinco operaciones con ese cliente y
// la empresa B pide borrarlo, un conteo acotado a B devolvería CERO y
// autorizaría borrar un cliente que A está usando.
//
// O sea: lo que en una lectura es una fuga, en una guarda de integridad es lo
// que impide el daño. Va global a propósito, y queda escrito para que nadie lo
// «arregle» acotándolo.
function canDeleteClient(clientId) {
  // ALCANCE GLOBAL A PROPOSITO: integridad-referencial-de-todo-el-grupo
  const operations = db.prepare("SELECT COUNT(*) AS n FROM operations WHERE client_id = ?").get(clientId)?.n || 0;
  const documents  = db.prepare("SELECT COUNT(*) AS n FROM client_documents WHERE client_id = ? AND status != 'DELETED'").get(clientId)?.n || 0;
  const tasks      = db.prepare("SELECT COUNT(*) AS n FROM tasks t JOIN operations o ON o.id = t.operation_id WHERE o.client_id = ?").get(clientId)?.n || 0;

  const allowed = operations === 0 && documents === 0 && tasks === 0;
  const reason  = allowed
    ? null
    : "Este cliente posee operaciones, documentos o tareas vinculadas. No puede eliminarse permanentemente. Utilice ARCHIVE.";

  return { allowed, reason, operations, documents, tasks };
}

// ─── DELETE /clients/:id — PERMANENT DELETE (SUPER_ADMIN 100 only) ───────────
router.delete("/:id", borrarExp, (req, res) => {
  try {
    const client = db.prepare("SELECT id, glv_code, active, lead_status FROM clients WHERE id = ?").get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    if (client.active !== 0 && client.lead_status !== "ARCHIVED") {
      return res.status(400).json({ error: "No se puede eliminar un cliente activo. Archive el cliente primero." });
    }

    const integrity = canDeleteClient(req.params.id);
    const { operations, documents, tasks } = integrity;

    // Hard block: operations or documents exist — no role can override
    if (operations > 0 || documents > 0) {
      return res.status(409).json({
        error: `No se puede eliminar el cliente. Operations: ${operations} | Documents: ${documents} | Tasks: ${tasks}`,
        counts: { operations, documents, tasks },
      });
    }

    // Force-delete path: only orphan tasks remain — SUPER_ADMIN may proceed
    const isForce = tasks > 0;
    if (isForce) {
      // ALCANCE GLOBAL A PROPOSITO: limpia-lo-que-va-a-romper
      //
      // Igual que la guarda de arriba: acotar esto por empresa dejaría tareas
      // huérfanas apuntando a operaciones borradas de otra empresa. Si el
      // borrado forzado procede, tiene que limpiar TODO lo que rompe.
      db.prepare(
        "DELETE FROM tasks WHERE operation_id IN (SELECT id FROM operations WHERE client_id = ?)"
      ).run(req.params.id);
    }

    // Unlink KYC submissions — preserve history, clear FK to allow DELETE
    const kycUnlinked = db.prepare(
      "UPDATE kyc_submissions SET mapped_to_id = NULL WHERE mapped_to_id = ?"
    ).run(req.params.id).changes;

    if (kycUnlinked > 0) {
      bitacora(req, {
        action: "CLIENT_UNLINK_KYC",
        username: req.user.username,
        docId: client.glv_code,
        clientId: client.id,
        ip: req.ip
      });
    }

    db.prepare("DELETE FROM clients WHERE id = ?").run(req.params.id);

    const auditAction = isForce ? "CLIENT_FORCE_DELETE" : "CLIENT_PERMANENT_DELETE";
    bitacora(req, {
      action: auditAction,
      username: req.user.username,
      docId: client.glv_code,
      clientId: client.id,
      ip: req.ip
    });

    res.json({ ok: true, deleted_id: Number(req.params.id), glv_code: client.glv_code, force: isForce, kyc_unlinked: kycUnlinked });
  } catch (e) {
    console.error("[DELETE /clients/:id]", e.message);
    res.status(500).json({ error: "Error eliminando el cliente. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── Document upload multer config ───────────────────────────────────────────
const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    const allowed = [
      "image/jpeg", "image/png", "image/webp", "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Tipo de archivo no permitido. Use PDF, imagen o documento Office."));
  },
});

// ─── GET /clients/:id/documents (COMPLIANCE 65+) ─────────────────────────────
router.get("/:id/documents", verCliOPropio, (req, res) => {
  try {
    const docs = db.prepare(`
      SELECT d.*, u.name AS uploaded_by_name
      FROM client_documents d
      LEFT JOIN users u ON u.id = d.uploaded_by
      WHERE d.client_id = ? AND d.status = 'ACTIVE'
      ORDER BY d.uploaded_at DESC
    `).all(req.params.id);
    res.json(docs);
  } catch (e) {
    console.error("[GET /clients/:id/documents]", e.message);
    res.status(500).json({ error: "Error recuperando documentos. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── POST /clients/:id/documents/upload (COMPLIANCE 65+) ─────────────────────
router.post("/:id/documents/upload", (req, res, next) => {
  // GOS-79 · La misma excepción que el listado y la descarga, con su nombre.
  // Estaba escrita a mano solo acá, y por eso el cliente podía subir y no ver.
  if (esSuPropioExpediente(req)) return next();
  if ((ROLE_LEVEL[req.user.role] || 0) < 65) return res.status(403).json({ error: "Acceso denegado" });
  next();
}, docUpload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No se recibió archivo." });

    const client = db.prepare("SELECT id, glv_code FROM clients WHERE id = ?").get(req.params.id);
    if (!client) return res.status(404).json({ error: "Cliente no encontrado" });

    const { document_type, notes } = req.body;
    const ext = path.extname(req.file.originalname).toLowerCase() || "";
    const key = `client-docs/${req.params.id}/${crypto.randomUUID()}${ext}`;

    let url = null;
    try {
      url = await r2.uploadObject(key, req.file.buffer, req.file.mimetype);
    } catch (e) {
      console.warn("[doc-upload] R2 unavailable, record stored without URL:", e.message);
    }

    const ins = db.prepare(`
      INSERT INTO client_documents
        (client_id, document_type, file_name, file_size, mime_type, r2_key, url, uploaded_by, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.params.id, document_type || "OTHER",
      req.file.originalname, req.file.size, req.file.mimetype,
      key, url, req.user.id, notes || null
    );

    bitacora(req, {
      action: "DOCUMENT_UPLOADED",
      username: req.user.username,
      docId: `${document_type || "OTHER"}:${req.file.originalname}`,
      clientId: client.id,
      ip: req.ip
    });

    res.status(201).json(db.prepare(
      "SELECT d.*, u.name AS uploaded_by_name FROM client_documents d LEFT JOIN users u ON u.id = d.uploaded_by WHERE d.id = ?"
    ).get(ins.lastInsertRowid));
  } catch (e) {
    console.error("[POST /clients/:id/documents/upload]", e.message);
    res.status(500).json({ error: "Error subiendo el documento. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── DELETE /clients/:id/documents/:docId (COMPLIANCE 65+) ───────────────────
router.delete("/:id/documents/:docId", anularCli, async (req, res) => {
  try {
    const doc = db.prepare(
      "SELECT * FROM client_documents WHERE id = ? AND client_id = ? AND status = 'ACTIVE'"
    ).get(req.params.docId, req.params.id);
    if (!doc) return res.status(404).json({ error: "Documento no encontrado" });

    db.prepare("UPDATE client_documents SET status = 'DELETED' WHERE id = ?").run(req.params.docId);

    if (doc.r2_key) {
      try { await r2.deleteObject(doc.r2_key); } catch (e) { console.warn("[doc-delete] R2 delete failed:", e.message); }
    }

    bitacora(req, {
      action: "DOCUMENT_DELETED",
      username: req.user.username,
      docId: doc.file_name,
      clientId: parseInt(req.params.id),
      ip: req.ip
    });

    res.json({ ok: true, deleted_id: Number(req.params.docId) });
  } catch (e) {
    console.error("[DELETE /clients/:id/documents/:docId]", e.message);
    res.status(500).json({ error: "Error eliminando el documento. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── GET /clients/:id/documents/:docId/url (COMPLIANCE 65+) ──────────────────
router.get("/:id/documents/:docId/url", verCliOPropio, async (req, res) => {
  try {
    const doc = db.prepare(
      "SELECT * FROM client_documents WHERE id = ? AND client_id = ? AND status = 'ACTIVE'"
    ).get(req.params.docId, req.params.id);
    if (!doc) return res.status(404).json({ error: "Documento no encontrado" });

    let url = doc.url;
    if (doc.r2_key) {
      try { url = await r2.getSignedDownloadUrl(doc.r2_key, 3600); }
      catch (e) {
        // GOS-263 · Acá había `catch (e) {}`. Al fallar la firma, `url` se
        // quedaba en `doc.url`, que para un documento guardado en R2 es nulo:
        // la respuesta salía 200 con `{ url: null }` y la persona veía un
        // enlace que no abre, sin una palabra de por qué.
        registrarSilencio("url_firmada_de_documento", e);
      }
    }
    if (!url) {
      // Falló la firma y no hay enlace alternativo. Se dice, en vez de
      // devolver 200 con nada dentro: un 200 vacío manda a buscar el defecto
      // al navegador, donde no está.
      return res.status(502).json({
        error: "No se pudo generar el enlace de descarga del documento. " +
               "El archivo sigue guardado; vuelva a intentarlo en un momento.",
      });
    }
    res.json({ url, file_name: doc.file_name, mime_type: doc.mime_type });
  } catch (e) {
    console.error("[GET /clients/:id/documents/:docId/url]", e.message);
    res.status(500).json({ error: "Error generando URL del documento. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GOS-06J — Enterprise API Layer
// ═══════════════════════════════════════════════════════════════════════════════

// ─── helpers ──────────────────────────────────────────────────────────────────
function getClientOrFail(id, res) {
  const c = db.prepare("SELECT id FROM clients WHERE id = ?").get(id);
  if (!c) { res.status(404).json({ error: "Cliente no encontrado" }); return null; }
  return c;
}

// ─── CATALOG ROUTES (no client prefix) ────────────────────────────────────────

// GET /clients/catalog/countries — country_catalog
router.get("/catalog/countries", verCli, (_req, res) => {
  res.json(db.prepare("SELECT * FROM country_catalog WHERE active=1 ORDER BY name").all());
});

// GOS-357 · AGREGAR UN PAÍS AL CATÁLOGO, desde la aplicación.
//
// POR QUÉ HACE FALTA
//
// El catálogo se declara a sí mismo «core trading countries»: es PARCIAL a
// propósito, y hasta hoy solo crecía con un cambio de código y un despliegue.
// Medido: no existía una sola ruta para agregar un país.
//
// Eso bloquea dos cosas reales. Panamá —jurisdicción plausible para una sociedad
// del grupo— no está, y tampoco los destinos asiáticos o africanos que mañana
// aparezcan. Y desde GOS-354 cotizar EXIGE que el país esté en el catálogo, así
// que un destino nuevo no se puede cotizar hasta que alguien lo cargue.
//
// Sin esta ruta, la validación de GOS-354 sería una muralla: convertiría «país
// que todavía no cargamos» en «país inválido», y nadie en GLV podría arreglarlo
// sin tocar el código. Una guarda que solo el programador puede destrabar no es
// una guarda, es una dependencia.
//
// Es la misma forma de la respuesta del dueño a P2 —«debemos agregarlos con cada
// operación desde el super administrador, así dejamos abierto esto a agregar
// requisitos según el destino»— aplicada al catálogo de países.
//
// LA REGIÓN SALE DEL VOCABULARIO QUE YA EXISTE, derivada de la tabla y no de una
// lista escrita acá. Dos motivos: una lista a mano se desfasa con el primer país
// de una región nueva, y —el que importa— los perfiles sanitarios resuelven por
// país y caen al perfil base de la UE cuando no encuentran uno propio, así que
// una clave de región inventada rompería esa resolución EN SILENCIO. Quien
// cargue un país de una región que el sistema no conoce tiene que enterarse
// ahora, no el día que un expediente salga con el perfil equivocado.
router.post("/catalog/countries", crearVinculo, (req, res) => {
  const b = req.body || {};
  const code = String(b.code ?? "").trim().toUpperCase();
  const name = String(b.name ?? "").trim();
  const nameEs = String(b.name_es ?? "").trim() || name;
  const region = String(b.region ?? "").trim();
  const subregion = String(b.subregion ?? "").trim();

  // ISO 3166-1 alfa-2: DOS letras. Tres («SDN») es justo lo que hacía esquivable
  // el bloqueo de ruta cerrada, porque la cotización normaliza a dos.
  if (!/^[A-Z]{2}$/.test(code)) {
    return res.status(400).json({
      error: "CODIGO_INVALIDO",
      detail: "El código de país va en ISO 3166-1 alfa-2: dos letras (CO, DZ, " +
        "PA). Con tres letras el mismo país quedaría cargado dos veces y los " +
        "bloqueos de ruta mirarían el código equivocado.",
    });
  }
  if (!name) {
    return res.status(400).json({
      error: "NOMBRE_REQUERIDO",
      detail: "Un país sin nombre no se puede mostrar en una lista ni en un " +
        "documento.",
    });
  }

  const ya = db.prepare("SELECT code, active FROM country_catalog WHERE code = ?")
    .get(code);
  if (ya) {
    // Reactivar NO es crear: si el país existe desactivado, se dice, en vez de
    // pisar su nombre y su región con lo que venga en esta petición.
    return res.status(409).json({
      error: ya.active ? "PAIS_YA_EXISTE" : "PAIS_DESACTIVADO",
      detail: ya.active
        ? `«${code}» ya está en el catálogo.`
        : `«${code}» ya está en el catálogo pero desactivado. Reactívelo en vez ` +
          `de volver a cargarlo, para no perder los expedientes que lo nombran.`,
    });
  }

  const regiones = db.prepare(
    "SELECT DISTINCT region, subregion FROM country_catalog WHERE active = 1").all();
  const conocida = regiones.some(r => r.region === region && r.subregion === subregion);
  if (!conocida) {
    return res.status(400).json({
      error: "REGION_DESCONOCIDA",
      detail: `«${region} / ${subregion}» no es una región del sistema. Los ` +
        `perfiles sanitarios resuelven por país y caen al perfil base de la UE ` +
        `cuando no encuentran uno propio: una región nueva rompería esa ` +
        `resolución sin avisar. Use una de las que ya existen, o pídale al ` +
        `desarrollo que agregue la región con su perfil.`,
      regiones: regiones.map(r => `${r.region} / ${r.subregion}`).sort(),
    });
  }

  db.prepare(`INSERT INTO country_catalog
      (code, name, name_es, region, subregion, latitude, longitude, active)
    VALUES (?,?,?,?,?,?,?,1)`)
    .run(code, name, nameEs, region, subregion,
         // Las coordenadas son opcionales: inventar un centroide aproximado
         // sería un dato falso con apariencia de dato cargado.
         b.latitude ?? null, b.longitude ?? null);

  return res.status(201).json(
    db.prepare("SELECT * FROM country_catalog WHERE code = ?").get(code));
});

// GET /clients/catalog/entity-types
router.get("/catalog/entity-types", verCli, (_req, res) => {
  res.json(db.prepare("SELECT * FROM entity_types WHERE active=1 ORDER BY category,name").all());
});

// GET /clients/catalog/products
router.get("/catalog/products", verCli, (_req, res) => {
  res.json(db.prepare("SELECT * FROM product_catalog WHERE active=1 ORDER BY category,name").all());
});

// GET /clients/catalog/document-categories
router.get("/catalog/document-categories", verCli, (_req, res) => {
  res.json(db.prepare("SELECT * FROM document_categories WHERE active=1 ORDER BY name").all());
});

// GET /clients/catalog/document-types
router.get("/catalog/document-types", verCli, (req, res) => {
  const { category_id } = req.query;
  let q = "SELECT dt.*, dc.code AS category_code, dc.name AS category_name FROM document_type_catalog dt JOIN document_categories dc ON dc.id=dt.category_id WHERE dt.active=1";
  const params = [];
  if (category_id) { q += " AND dt.category_id=?"; params.push(category_id); }
  q += " ORDER BY dc.name, dt.name";
  res.json(db.prepare(q).all(...params));
});

// POST /clients/catalog/document-types (CORPORATE_ADMIN 90+)
router.post("/catalog/document-types", crearCatalogo, (req, res) => {
  const { code, name, category_id, applicable_countries, requires_expiry, description } = req.body;
  if (!code || !name || !category_id) return res.status(400).json({ error: "code, name y category_id son requeridos" });
  try {
    const r = db.prepare(
      "INSERT INTO document_type_catalog (code,name,category_id,applicable_countries,requires_expiry,description,created_by) VALUES (?,?,?,?,?,?,?)"
    ).run(code.toUpperCase(), name, category_id, applicable_countries || null, requires_expiry ? 1 : 0, description || null, req.user.id);
    res.status(201).json(db.prepare("SELECT * FROM document_type_catalog WHERE id=?").get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes("UNIQUE")) return res.status(409).json({ error: "Ya existe un tipo con ese código" });
    res.status(500).json({ error: "Error creando tipo de documento. Inténtelo de nuevo o contacte a soporte." });
  }
});

// ─── COUNTRY INTELLIGENCE (:id/countries) ─────────────────────────────────────

// GET /clients/:id/countries
router.get("/:id/countries", verCli, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const rows = db.prepare(`
    SELECT cc.*, cat.name AS country_name, cat.name_es, cat.region, cat.subregion
    FROM client_countries cc
    JOIN country_catalog cat ON cat.code = cc.country_code
    WHERE cc.client_id = ?
    ORDER BY cc.relationship_type, cat.name
  `).all(req.params.id);
  res.json(rows);
});

// POST /clients/:id/countries
router.post("/:id/countries", crearVinculo, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { country_code, relationship_type, notes } = req.body;
  const VALID_TYPES = ["CONSTITUTION","OPERATES","BUYS","SELLS","INTEREST"];
  if (!country_code || !relationship_type) return res.status(400).json({ error: "country_code y relationship_type son requeridos" });
  if (!VALID_TYPES.includes(relationship_type)) return res.status(400).json({ error: `relationship_type debe ser: ${VALID_TYPES.join("|")}` });
  const catalog = db.prepare("SELECT code FROM country_catalog WHERE code=?").get(country_code);
  if (!catalog) return res.status(400).json({ error: `País no encontrado en catálogo: ${country_code}` });
  try {
    const r = db.prepare(
      "INSERT INTO client_countries (client_id,country_code,relationship_type,notes) VALUES (?,?,?,?)"
    ).run(req.params.id, country_code, relationship_type, notes || null);
    res.status(201).json(db.prepare("SELECT cc.*,cat.name AS country_name,cat.region,cat.subregion FROM client_countries cc JOIN country_catalog cat ON cat.code=cc.country_code WHERE cc.id=?").get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes("UNIQUE")) return res.status(409).json({ error: "Ya existe esa combinación cliente/país/tipo" });
    res.status(500).json({ error: "Error registrando país. Inténtelo de nuevo o contacte a soporte." });
  }
});

// DELETE /clients/:id/countries/:countryRelId
router.delete("/:id/countries/:countryRelId", anularCli, (req, res) => {
  const row = db.prepare("SELECT id FROM client_countries WHERE id=? AND client_id=?").get(req.params.countryRelId, req.params.id);
  if (!row) return res.status(404).json({ error: "Relación no encontrada" });
  db.prepare("DELETE FROM client_countries WHERE id=?").run(req.params.countryRelId);
  res.json({ ok: true });
});

// ─── ENTITY CLASSIFICATION (:id/entity-types) ─────────────────────────────────

// GET /clients/:id/entity-types
router.get("/:id/entity-types", verCli, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  res.json(db.prepare(`
    SELECT cet.id, et.id AS entity_type_id, et.code, et.name, et.category, cet.created_at
    FROM client_entity_types cet
    JOIN entity_types et ON et.id = cet.entity_type_id
    WHERE cet.client_id = ?
    ORDER BY et.category, et.name
  `).all(req.params.id));
});

// POST /clients/:id/entity-types
router.post("/:id/entity-types", crearVinculo, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { entity_type_id } = req.body;
  if (!entity_type_id) return res.status(400).json({ error: "entity_type_id es requerido" });
  const et = db.prepare("SELECT id FROM entity_types WHERE id=? AND active=1").get(entity_type_id);
  if (!et) return res.status(400).json({ error: "Tipo de entidad no válido" });
  try {
    const r = db.prepare("INSERT INTO client_entity_types (client_id,entity_type_id) VALUES (?,?)").run(req.params.id, entity_type_id);
    res.status(201).json(db.prepare("SELECT cet.id, et.id AS entity_type_id, et.code, et.name, et.category, cet.created_at FROM client_entity_types cet JOIN entity_types et ON et.id=cet.entity_type_id WHERE cet.id=?").get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes("UNIQUE")) return res.status(409).json({ error: "El cliente ya tiene ese tipo de entidad" });
    res.status(500).json({ error: "Error registrando tipo de entidad. Inténtelo de nuevo o contacte a soporte." });
  }
});

// DELETE /clients/:id/entity-types/:relId
router.delete("/:id/entity-types/:relId", anularCli, (req, res) => {
  const row = db.prepare("SELECT id FROM client_entity_types WHERE id=? AND client_id=?").get(req.params.relId, req.params.id);
  if (!row) return res.status(404).json({ error: "Relación no encontrada" });
  db.prepare("DELETE FROM client_entity_types WHERE id=?").run(req.params.relId);
  res.json({ ok: true });
});

// ─── PRODUCT INTELLIGENCE (:id/products) ──────────────────────────────────────

// GET /clients/:id/products
router.get("/:id/products", verCli, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  res.json(db.prepare(`
    SELECT cp.id, cp.relationship_type, cp.priority, cp.notes, cp.created_at,
           pc.id AS product_id, pc.code, pc.name, pc.category, pc.subcategory, pc.hs_code, pc.unit
    FROM client_products cp
    JOIN product_catalog pc ON pc.id = cp.product_id
    WHERE cp.client_id = ?
    ORDER BY cp.priority, pc.category, pc.name
  `).all(req.params.id));
});

// POST /clients/:id/products
router.post("/:id/products", crearVinculo, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { product_id, relationship_type, priority, notes } = req.body;
  const VALID_RT = ["INTEREST","BUY","SELL","IMPORT","EXPORT"];
  const VALID_PRI = ["PRIMARY","SECONDARY","OCCASIONAL"];
  if (!product_id || !relationship_type) return res.status(400).json({ error: "product_id y relationship_type son requeridos" });
  if (!VALID_RT.includes(relationship_type)) return res.status(400).json({ error: `relationship_type debe ser: ${VALID_RT.join("|")}` });
  if (priority && !VALID_PRI.includes(priority)) return res.status(400).json({ error: `priority debe ser: ${VALID_PRI.join("|")}` });
  const prod = db.prepare("SELECT id FROM product_catalog WHERE id=? AND active=1").get(product_id);
  if (!prod) return res.status(400).json({ error: "Producto no válido" });
  try {
    const r = db.prepare(
      "INSERT INTO client_products (client_id,product_id,relationship_type,priority,notes) VALUES (?,?,?,?,?)"
    ).run(req.params.id, product_id, relationship_type, priority || "PRIMARY", notes || null);
    res.status(201).json(db.prepare("SELECT cp.*,pc.code,pc.name,pc.category FROM client_products cp JOIN product_catalog pc ON pc.id=cp.product_id WHERE cp.id=?").get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes("UNIQUE")) return res.status(409).json({ error: "Ya existe esa combinación cliente/producto/tipo" });
    res.status(500).json({ error: "Error registrando producto. Inténtelo de nuevo o contacte a soporte." });
  }
});

// DELETE /clients/:id/products/:relId
router.delete("/:id/products/:relId", anularCli, (req, res) => {
  const row = db.prepare("SELECT id FROM client_products WHERE id=? AND client_id=?").get(req.params.relId, req.params.id);
  if (!row) return res.status(404).json({ error: "Relación no encontrada" });
  db.prepare("DELETE FROM client_products WHERE id=?").run(req.params.relId);
  res.json({ ok: true });
});

// ─── CLIENT TIMELINE (:id/timeline) ───────────────────────────────────────────

// GET /clients/:id/timeline
router.get("/:id/timeline", verCli, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { severity, event_type, limit = 100 } = req.query;
  let q = "SELECT ct.*, u.name AS created_by_name FROM client_timeline ct LEFT JOIN users u ON u.id=ct.created_by WHERE ct.client_id=?";
  const params = [req.params.id];
  if (severity)   { q += " AND ct.severity=?";    params.push(severity); }
  if (event_type) { q += " AND ct.event_type=?";  params.push(event_type); }
  q += ` ORDER BY ct.created_at DESC LIMIT ${Math.min(Number(limit) || 100, 500)}`;
  res.json(db.prepare(q).all(...params));
});

// POST /clients/:id/timeline (manual note-type events)
router.post("/:id/timeline", crearVinculo, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { event_type, event_description, severity, metadata } = req.body;
  const VALID_SEV = ["INFO","WARNING","CRITICAL"];
  if (!event_type || !event_description) return res.status(400).json({ error: "event_type y event_description son requeridos" });
  if (severity && !VALID_SEV.includes(severity)) return res.status(400).json({ error: `severity debe ser: ${VALID_SEV.join("|")}` });
  const r = db.prepare(
    "INSERT INTO client_timeline (client_id,event_type,event_description,severity,metadata,created_by) VALUES (?,?,?,?,?,?)"
  ).run(req.params.id, event_type, event_description, severity || "INFO", metadata ? JSON.stringify(metadata) : null, req.user.id);
  res.status(201).json(db.prepare("SELECT * FROM client_timeline WHERE id=?").get(r.lastInsertRowid));
});

// ─── CLIENT RELATIONSHIPS (:id/relationships) ─────────────────────────────────

const REL_TYPES = ["SUPPLIER_OF","BUYER_OF","BROKER_FOR","MANDATE_FOR","BANK_OF","LOGISTICS_PROVIDER_FOR","INSPECTION_PROVIDER_FOR","CERTIFICATION_PROVIDER_FOR"];

// GET /clients/:id/relationships
router.get("/:id/relationships", verCli, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const rows = db.prepare(`
    SELECT cr.id, cr.relationship_type, cr.notes, cr.created_at,
           src.id AS source_id, src.glv_code AS source_code, src.company AS source_company, src.name AS source_name,
           tgt.id AS target_id, tgt.glv_code AS target_code, tgt.company AS target_company, tgt.name AS target_name
    FROM client_relationships cr
    JOIN clients src ON src.id = cr.source_client_id
    JOIN clients tgt ON tgt.id = cr.target_client_id
    WHERE cr.source_client_id = ? OR cr.target_client_id = ?
    ORDER BY cr.created_at DESC
  `).all(req.params.id, req.params.id);
  res.json(rows);
});

// POST /clients/:id/relationships
router.post("/:id/relationships", crearRelacion, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { target_client_id, relationship_type, notes } = req.body;
  if (!target_client_id || !relationship_type) return res.status(400).json({ error: "target_client_id y relationship_type son requeridos" });
  if (!REL_TYPES.includes(relationship_type)) return res.status(400).json({ error: `relationship_type debe ser uno de: ${REL_TYPES.join("|")}` });
  if (Number(target_client_id) === Number(req.params.id)) return res.status(400).json({ error: "Un cliente no puede relacionarse consigo mismo" });
  const target = db.prepare("SELECT id FROM clients WHERE id=?").get(target_client_id);
  if (!target) return res.status(404).json({ error: "Cliente destino no encontrado" });
  try {
    const r = db.prepare(
      "INSERT INTO client_relationships (source_client_id,target_client_id,relationship_type,notes) VALUES (?,?,?,?)"
    ).run(req.params.id, target_client_id, relationship_type, notes || null);
    res.status(201).json(db.prepare("SELECT * FROM client_relationships WHERE id=?").get(r.lastInsertRowid));
  } catch (e) {
    if (e.message.includes("UNIQUE")) return res.status(409).json({ error: "Esa relación ya existe" });
    res.status(500).json({ error: "Error registrando relación. Inténtelo de nuevo o contacte a soporte." });
  }
});

// DELETE /clients/:id/relationships/:relId
router.delete("/:id/relationships/:relId", borrarRelacion, (req, res) => {
  const row = db.prepare("SELECT id FROM client_relationships WHERE id=? AND (source_client_id=? OR target_client_id=?)").get(req.params.relId, req.params.id, req.params.id);
  if (!row) return res.status(404).json({ error: "Relación no encontrada" });
  db.prepare("DELETE FROM client_relationships WHERE id=?").run(req.params.relId);
  res.json({ ok: true });
});

// ─── CLIENT NOTES (:id/notes) ─────────────────────────────────────────────────

// GET /clients/:id/notes
router.get("/:id/notes", verCli, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  res.json(db.prepare(`
    SELECT cn.*, u.name AS created_by_name
    FROM client_notes cn
    LEFT JOIN users u ON u.id = cn.created_by
    WHERE cn.client_id = ?
    ORDER BY cn.pinned DESC, cn.created_at DESC
  `).all(req.params.id));
});

// POST /clients/:id/notes
router.post("/:id/notes", crearVinculo, (req, res) => {
  if (!getClientOrFail(req.params.id, res)) return;
  const { body, pinned } = req.body;
  if (!body?.trim()) return res.status(400).json({ error: "body es requerido" });
  const r = db.prepare(
    "INSERT INTO client_notes (client_id,body,pinned,created_by) VALUES (?,?,?,?)"
  ).run(req.params.id, body.trim(), pinned ? 1 : 0, req.user.id);
  res.status(201).json(db.prepare("SELECT cn.*,u.name AS created_by_name FROM client_notes cn LEFT JOIN users u ON u.id=cn.created_by WHERE cn.id=?").get(r.lastInsertRowid));
});

// PATCH /clients/:id/notes/:noteId
router.patch("/:id/notes/:noteId", editarNota, (req, res) => {
  const row = db.prepare("SELECT id, created_by FROM client_notes WHERE id=? AND client_id=?").get(req.params.noteId, req.params.id);
  if (!row) return res.status(404).json({ error: "Nota no encontrada" });
  const userLevel = ROLE_LEVEL[req.user?.role] || 0;
  if (row.created_by !== req.user.id && userLevel < 90) return res.status(403).json({ error: "Solo el autor o un administrador puede editar esta nota" });
  const { body, pinned } = req.body;
  const updates = [];
  const params = [];
  if (body !== undefined) { updates.push("body=?"); params.push(body.trim()); }
  if (pinned !== undefined) { updates.push("pinned=?"); params.push(pinned ? 1 : 0); }
  if (!updates.length) return res.status(400).json({ error: "Nada que actualizar" });
  updates.push("updated_at=datetime('now')");
  params.push(req.params.noteId);
  db.prepare(`UPDATE client_notes SET ${updates.join(",")} WHERE id=?`).run(...params);
  res.json(db.prepare("SELECT cn.*,u.name AS created_by_name FROM client_notes cn LEFT JOIN users u ON u.id=cn.created_by WHERE cn.id=?").get(req.params.noteId));
});

// DELETE /clients/:id/notes/:noteId
router.delete("/:id/notes/:noteId", anularCli, (req, res) => {
  const row = db.prepare("SELECT id, created_by FROM client_notes WHERE id=? AND client_id=?").get(req.params.noteId, req.params.id);
  if (!row) return res.status(404).json({ error: "Nota no encontrada" });
  const userLevel = ROLE_LEVEL[req.user?.role] || 0;
  if (row.created_by !== req.user.id && userLevel < 90) return res.status(403).json({ error: "Solo el autor o un administrador puede eliminar esta nota" });
  db.prepare("DELETE FROM client_notes WHERE id=?").run(req.params.noteId);
  res.json({ ok: true });
});

module.exports = router;
