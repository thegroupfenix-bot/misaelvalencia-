const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const bcrypt = require("bcryptjs");

// ─── GOS-261 · DÓNDE VIVE LA BASE, Y POR QUÉ EL AVISO DEJA DE NOMBRAR UNA
//     PLATAFORMA CONCRETA ────────────────────────────────────────────────────
//
// Se prefiere `/data` sobre la ruta local del contenedor, y `/data` tiene que
// ser un VOLUMEN PERSISTENTE. Si no lo es, cada despliegue borra la base.
//
// El texto decía «cree un Volumen de Railway». El sistema se va a un servidor
// propio, así que esa instrucción manda a quien instale al sitio equivocado: en
// un servidor Linux no hay ningún panel donde crear eso, hay un disco que se
// monta. El aviso ahora dice QUÉ hace falta —que `/data` persista— y deja el
// cómo a quien administre, que es quien sabe si eso es un volumen, una
// partición o un montaje de red.
// Fallback: local path for development.
const VOLUME_PATH = "/data/glvconnect.sqlite";
const LOCAL_PATH  = process.env.DB_PATH || path.join(__dirname, "glvconnect.sqlite");
const DB_PATH = fs.existsSync("/data") ? VOLUME_PATH : LOCAL_PATH;

console.log(`[DB] path: ${DB_PATH}`);
if (!fs.existsSync("/data")) {
  console.warn("[DB] WARNING: /data volume not found — database is EPHEMERAL and will be lost on redeploy.");
  console.warn("[DB] ACTION REQUIRED: mount a persistent disk at /data (a volume, a partition or a network mount). "
    + "Without it the database lives inside the container and every redeploy wipes it.");
}

// ─── GOS-394 · QUE `/data` EXISTA NO SIGNIFICA QUE ESTE MONTADO ──────────────
//
// El defecto que cierra: la comprobación de arriba pregunta si `/data` EXISTE.
// Un `mkdir /data` la deja contenta, y la base sigue siendo efímera. En un
// servidor Linux eso es exactamente lo que pasa cuando alguien crea la carpeta
// antes de montar el disco, o cuando el montaje falla en el arranque y el
// sistema sigue adelante: la carpeta queda, vacía, y el aviso se calla.
//
// Es el mismo error que esta sesión viene corrigiendo en otras guardas: medir un
// INDICIO (la carpeta está) en vez de la cosa (el disco persiste). Y aquí el
// precio es el más caro de todos: perder la base entera en el primer despliegue
// del servidor propio, sin un solo aviso previo.
//
// CÓMO SE MIDE, sin dependencias: un punto de montaje tiene un identificador de
// dispositivo distinto al de su directorio padre. Es el mismo criterio que usa
// `mountpoint`. Si `/data` y `/` comparten dispositivo, `/data` NO es un montaje
// aparte: es una carpeta dentro del sistema de archivos raíz.
//
// POR QUÉ ES UN AVISO Y NO UN ERROR: hay servidores donde `/` ES el disco
// persistente, y ahí tener los datos en la raíz es correcto. El sistema no puede
// saberlo desde adentro. Así que dice lo que midió y lo que no puede saber, en
// vez de bloquear un arranque legítimo o de callar un caso peligroso.
if (fs.existsSync("/data")) {
  try {
    const dRaiz = fs.statSync("/").dev;
    const dDatos = fs.statSync("/data").dev;
    if (dRaiz === dDatos) {
      console.warn("[DB] WARNING: /data exists but shares a filesystem with / — it is NOT a separate mount.");
      console.warn("[DB] CHECK: if / is not a persistent disk, the database is EPHEMERAL despite /data existing. "
        + "Verify with `mountpoint /data` or `findmnt /data` on the host.");
    }
  } catch (e) {
    // No poder medirlo no se traga: un arranque que no pudo comprobar la
    // persistencia tiene que decirlo, porque el silencio se lee como «está bien».
    console.warn(`[DB] WARNING: could not verify whether /data is a mount point (${e.message}).`);
  }
}

const db = new Database(DB_PATH);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = OFF"); // OFF during migrations, re-enabled below

// ─── Base tables ─────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS audit_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ts        TEXT    NOT NULL DEFAULT (datetime('now')),
    username  TEXT    NOT NULL,
    action    TEXT    NOT NULL,
    doc_id    TEXT,
    ip        TEXT
  );
`);

// ─── Users table — v2 with 15 roles ──────────────────────────────────────────
{
  const cols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  if (!cols.includes("preferred_lang")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS users_v2 (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT    NOT NULL UNIQUE,
        password      TEXT    NOT NULL,
        role          TEXT    NOT NULL DEFAULT 'AGENTE',
        name          TEXT    NOT NULL,
        email         TEXT    NOT NULL,
        department    TEXT,
        position      TEXT,
        country       TEXT,
        preferred_lang TEXT   NOT NULL DEFAULT 'es',
        first_login   INTEGER NOT NULL DEFAULT 1,
        created_by    INTEGER,
        active        INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
      );
    `);
    const existing = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (existing) {
      db.prepare(`
        INSERT OR IGNORE INTO users_v2 (id, username, password, role, name, email, active, created_at)
        SELECT id, username, password,
          CASE role WHEN 'DIRECTIVO' THEN 'DIRECTOR' ELSE role END,
          name, email, active, created_at
        FROM users
      `).run();
      db.exec("DROP TABLE users; ALTER TABLE users_v2 RENAME TO users;");
    } else {
      db.exec("ALTER TABLE users_v2 RENAME TO users;");
    }
    console.log("✓ Users table migrated to v2 (15 roles, extended profile)");
  }
}

// ─── Documents table ──────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS documents (
    id                  TEXT    PRIMARY KEY,
    type                TEXT    NOT NULL CHECK(type IN ('SCO','FCO','SPA')),
    status              TEXT    NOT NULL,
    client              TEXT    NOT NULL,
    client_country      TEXT,
    client_representative TEXT,
    client_email        TEXT,
    client_phone        TEXT,
    agent               TEXT    NOT NULL,
    date                TEXT    NOT NULL,
    destination         TEXT    NOT NULL,
    product             TEXT    NOT NULL,
    product_category    TEXT,
    product_specs       TEXT,
    headcount           REAL,
    avg_weight          REAL,
    price_per_kg        REAL,
    origin              TEXT,
    total_value         REAL,
    payment_method      TEXT,
    exporter            TEXT,
    domain              TEXT,
    gacc_note           TEXT,
    parent_id           TEXT    REFERENCES documents(id),
    observations        TEXT,
    operation_id        TEXT    REFERENCES operations(id),
    lang                TEXT    NOT NULL DEFAULT 'es',
    created_at          TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// ─── Agent profiles ───────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_profiles (
    user_id       INTEGER PRIMARY KEY REFERENCES users(id),
    cargo         TEXT,
    phone         TEXT,
    whatsapp      TEXT,
    country       TEXT,
    languages     TEXT,
    signature_b64 TEXT,
    photo_b64     TEXT,
    reg_number    TEXT,
    completed     INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// ─── Image library ────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS image_library (
    key        TEXT PRIMARY KEY,
    file_id    TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- GOS-141 · Quién la cargó. Ver la nota completa junto al ALTER, más abajo:
    -- acá va para las bases nuevas y el ALTER es para las que ya existen.
    uploaded_by INTEGER REFERENCES users(id)
  );
`);


// ─── Clients / Counterparties ─────────────────────────────────────────────────
//
// GOS-485 · ESTA TABLA NO LLEVA `organization_id`, Y ANTES DE AGREGARLA LEA ESTO
//
// No es un olvido de la Fase 5. Medido contra el código: el maestro de clientes
// es DEL GRUPO, y lo que CADA EMPRESA hizo con ese cliente sí va acotado.
//
//   · `GET /clients` lista todos los clientes, sin filtro de empresa, pero su
//     `operations_count` cuenta solo las operaciones de quien pregunta.
//   · La bitácora del cliente sí se acota (GOS-221, y GOS-254 volvió a escribir
//     la condición en cada consulta para que se vea donde se usa).
//   · Las cotizaciones, las operaciones, los anticipos y la historia del
//     cliente tienen su propia columna de empresa y su prueba de conducta.
//
// Y tiene sentido comercial: un comprador en Arabia Saudita es comprador DEL
// GRUPO, no de una de las tres empresas. Un expediente de debida diligencia por
// comprador es además mejor práctica que tres expedientes divergentes del mismo
// comprador — por eso `client_documents` tampoco lleva la columna.
//
// AGREGARLE LA COLUMNA PARTIRÍA EL MAESTRO EN TRES y obligaría a cada empresa a
// volver a pedirle al mismo comprador su cámara de comercio y su pasaporte. Eso
// no se hace por simetría con las otras 85 tablas.
//
// LO QUE NO ESTÁ DECIDIDO, Y ES DEL DUEÑO, NO MÍO: si las tres empresas DEBEN
// verse los clientes entre sí. Hoy se ven. Está preguntado como P69 en
// `docs/PREGUNTAS_ABIERTAS.md`, con lo que cambiaría en cada caso. Mientras no
// conteste, esto se queda como está: es lo que el sistema hace hoy y lo que la
// operación supone.
db.exec(`
  CREATE TABLE IF NOT EXISTS clients (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    type          TEXT    NOT NULL DEFAULT 'buyer',
    name          TEXT    NOT NULL,
    company       TEXT,
    country       TEXT,
    representative TEXT,
    email         TEXT,
    phone         TEXT,
    whatsapp      TEXT,
    address       TEXT,
    tax_id        TEXT,
    preferred_lang TEXT   DEFAULT 'en',
    active        INTEGER NOT NULL DEFAULT 1,
    created_by    INTEGER REFERENCES users(id),
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// ─── Operations ────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS operations (
    id                TEXT    PRIMARY KEY,
    type              TEXT    NOT NULL DEFAULT 'export',
    status            TEXT    NOT NULL DEFAULT 'active',
    product_category  TEXT    NOT NULL,
    product_detail    TEXT,
    commercial_data   TEXT,
    origin_country    TEXT,
    destination_country TEXT,
    incoterm          TEXT    DEFAULT 'CFR',
    currency          TEXT    NOT NULL DEFAULT 'USD',
    shipment_qty      REAL,
    unit_type         TEXT,
    unit_price        REAL,
    shipment_value    REAL,
    monthly_value     REAL,
    contract_value    REAL,
    delivery_frequency TEXT,
    num_shipments     INTEGER,
    contract_duration TEXT,
    client_id         INTEGER REFERENCES clients(id),
    assigned_agent    INTEGER REFERENCES users(id),
    created_by        INTEGER REFERENCES users(id),
    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// ─── Tasks (Phase 8 — ISO/Compliance) ────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT    NOT NULL,
    description TEXT,
    status      TEXT    NOT NULL DEFAULT 'pending',
    priority    TEXT    NOT NULL DEFAULT 'medium',
    assigned_to INTEGER REFERENCES users(id),
    created_by  INTEGER REFERENCES users(id),
    deadline    TEXT,
    evidence    TEXT,
    approved_by INTEGER REFERENCES users(id),
    operation_id TEXT   REFERENCES operations(id),
    doc_id      TEXT    REFERENCES documents(id),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

db.pragma("foreign_keys = ON");

// ─── ALTER TABLE: add new columns safely ──────────────────────────────────────
// ─── GOS-262 · `safeAlter` deja de tapar dos cosas distintas ────────────────
//
// Esto era `try { db.exec(sql); } catch (_) {}`, y lo usan los 16 módulos de
// esquema para sus 134 `ALTER TABLE`. El nombre lo justificaba: añadir una
// columna que ya existe es inocuo y no hay que gritarlo.
//
// EL PROBLEMA es que «la columna ya existe» y «esa tabla no existe todavía»
// llegaban por el mismo camino y se tragaban con el mismo silencio. Lo
// segundo NO es inocuo: significa que el ALTER corre antes de que la tabla
// esté creada, la columna nunca se agrega, y el código que la consulta falla
// mucho más tarde, lejos, con un mensaje que no apunta acá. Es el mecanismo
// exacto por el que se escondió el defecto (b) de la sección 5.2 del
// expediente, y la trampa de orden que este archivo documenta tres veces.
//
// Ahora: «duplicate column name» sigue en silencio, porque de verdad es
// inocuo. CUALQUIER OTRO error se registra y queda en una lista que se puede
// leer desde fuera —`db.alteracionesRechazadas`—, y la prueba
// `tests/alter-silencioso.test.js` afirma que en una base nueva esa lista
// queda VACÍA. Eso es lo que convierte el arreglo en una garantía: no basta
// con que el mensaje exista si nadie lo lee.
const alteracionesRechazadas = [];
const safeAlter = (sql) => {
  try { db.exec(sql); }
  catch (e) {
    const msg = String(e?.message || e);
    if (/duplicate column name/i.test(msg)) return;   // la única inocua
    alteracionesRechazadas.push({ sql, error: msg });
    console.error(`[DB] ALTER RECHAZADO — la columna NO se agregó: ${msg}`);
    console.error(`[DB]   SQL: ${sql}`);
  }
};

// Para los índices. Con `IF NOT EXISTS` un índice que ya está no lanza nada,
// así que acá CUALQUIER excepción es real, y una en particular es grave: un
// índice UNIQUE sobre datos que ya tienen repetidos falla, y entonces la
// unicidad deja de estar garantizada por la base sin que nadie se entere.
// Eso es lo que pasa con el código permanente de cliente y con la clave de
// idempotencia de la factura electrónica.
const safeIndex = (sql) => {
  try { db.exec(sql); }
  catch (e) {
    const msg = String(e?.message || e);
    alteracionesRechazadas.push({ sql, error: msg });
    console.error(`[DB] INDICE RECHAZADO — lo que garantizaba NO está garantizado: ${msg}`);
    console.error(`[DB]   SQL: ${sql}`);
  }
};

// Para los rellenos de datos de arranque. Un UPDATE de migración que falla en
// silencio deja filas a medio migrar y el sistema las lee como si estuvieran.
const safeRelleno = (nombre, fn) => {
  try { return fn(); }
  catch (e) {
    const msg = String(e?.message || e);
    alteracionesRechazadas.push({ sql: `relleno: ${nombre}`, error: msg });
    console.error(`[DB] RELLENO FALLIDO «${nombre}» — filas a medio migrar: ${msg}`);
  }
};

// Se cuelgan de `db` —como `db.getMigrationStatus`— porque los módulos de
// esquema reciben `(db, safeAlter)` y añadirles un tercer argumento posicional
// que solo uno usa es la clase de firma que se desordena sola.
db.alteracionesRechazadas = alteracionesRechazadas;
db.safeAlter = safeAlter;
db.safeIndex = safeIndex;

// ─── GOS-222 · P1 · La baja de las tablas duplicadas en desuso ──────────────
//
// El dueño autorizó borrarlas. El motivo de cada una, y la guarda que impide
// que esto borre datos en un servidor que no es el de esta sesión, están
// escritos en `db/bajaDeTablas.js`, que existe aparte para que la guarda tenga
// prueba: `tests/baja-de-tablas-duplicadas.test.js`.
require("./bajaDeTablas").darDeBajaDuplicadas(db);

// ─── GOS-141 · QUIÉN SUBIÓ CADA IMAGEN ──────────────────────────────────────
//
// Este ALTER va ACÁ y no junto al CREATE: `safeAlter` se define en la línea de
// arriba, y escribirlo antes revienta con «Cannot access 'safeAlter' before
// initialization». Es la trampa de orden que este archivo documenta tres veces
// y que volví a cometer hace un minuto.
//
// La decisión del dueño, en su respuesta 9: «esta galería solo algunos perfiles
// deben tener acceso. El resto solo recibir las imágenes en los documentos que
// emiten, pero la galería solo quien la carga y el super usuario».
//
// Para aplicarla hace falta saber QUIÉN la cargó, y la tabla no lo guardaba:
// solo la clave, el id del archivo y cuándo se cambió. Sin esta columna la
// regla no se puede escribir, y de ahí venía el «hay que determinar lo mejor».
//
// LO QUE PASA CON LAS FILAS QUE YA ESTÁN
//
// Quedan sin autor, y entonces las ve SOLO el superusuario. No se las atribuyo
// a nadie: inventarle un dueño a una imagen para que alguien la siga viendo es
// exactamente la clase de suposición que después nadie puede deshacer.
safeAlter("ALTER TABLE image_library ADD COLUMN uploaded_by INTEGER REFERENCES users(id)");


// documents extras
safeAlter("ALTER TABLE documents ADD COLUMN custom_product_name TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN custom_product_desc TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN custom_unit TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN payment_option TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN doc_trigger TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN has_guarantee INTEGER DEFAULT 0");
safeAlter("ALTER TABLE documents ADD COLUMN guarantee_type TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN guarantee_bank TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN validity_days INTEGER DEFAULT 15");
safeAlter("ALTER TABLE documents ADD COLUMN client_id_doc_b64 TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN fco_confirmed INTEGER DEFAULT 0");
safeAlter("ALTER TABLE documents ADD COLUMN product_category TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN product_specs TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN operation_id TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN lang TEXT DEFAULT 'es'");
safeAlter("ALTER TABLE documents ADD COLUMN commercial_data TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN deleted INTEGER DEFAULT 0");
safeAlter("ALTER TABLE documents ADD COLUMN deleted_at TEXT");
safeAlter("ALTER TABLE documents ADD COLUMN deleted_by TEXT");

// ─── GOS-229 · LA MONEDA DEL DOCUMENTO COMERCIAL, que no existía ────────────
//
// `POST /documents` inserta `currency` desde que el documento maneja moneda, y
// la columna NO ESTABA EN NINGUNA PARTE. O sea: crear un SCO, un FCO o un SPA
// fallaba con error de SQL y devolvía 500. Los tres documentos comerciales del
// negocio no se podían emitir.
//
// Lo encontré al escribir una prueba de aislamiento para documentos: la prueba
// creaba uno por la ruta —como lo haría una persona— y el servidor respondió
// con «table documents has no column named currency». Ninguna prueba ejercitaba
// esa ruta, así que el defecto llevaba ahí sin que nada fallara.
//
// Las filas viejas quedan en NULO y NO se les inventa una moneda: un valor con
// la moneda adivinada es peor que un valor sin moneda, porque el segundo se ve
// y el primero se cree.
safeAlter("ALTER TABLE documents ADD COLUMN currency TEXT");



// operations extras
safeAlter("ALTER TABLE operations ADD COLUMN counterpart_name TEXT");
safeAlter("ALTER TABLE operations ADD COLUMN product_name TEXT");
safeAlter("ALTER TABLE operations ADD COLUMN notes TEXT");

// users extras
safeAlter("ALTER TABLE users ADD COLUMN profile_completed INTEGER NOT NULL DEFAULT 0");
safeAlter("ALTER TABLE users ADD COLUMN password_changed INTEGER NOT NULL DEFAULT 0");

// Mark non-agent users as profile_completed (they don't need agent profiles)
safeRelleno("usuarios no-agente con perfil completo", () => {
  db.prepare(`
    UPDATE users SET profile_completed = 1
    WHERE profile_completed = 0
    AND role NOT IN ('AGENTE','LOGISTICS','CLIENT','SUPPLIER')
  `).run();
});

// Mark users who already changed password and have a complete agent profile
safeRelleno("agentes con perfil ya completado", () => {
  db.prepare(`
    UPDATE users SET profile_completed = 1
    WHERE first_login = 0
    AND id IN (SELECT user_id FROM agent_profiles WHERE completed = 1)
  `).run();
});

// agent_profiles extras
safeAlter("ALTER TABLE agent_profiles ADD COLUMN whatsapp TEXT");

// ─── Phase 0: user–client linkage + permanent GLV code ────────────────────────
safeAlter("ALTER TABLE users ADD COLUMN linked_client_id INTEGER REFERENCES clients(id)");
safeAlter("ALTER TABLE clients ADD COLUMN glv_code_permanent TEXT");
safeIndex("CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_glv_code_perm ON clients(glv_code_permanent) WHERE glv_code_permanent IS NOT NULL");

// ─── clients GOS / KYC extension (Sprint 1) ──────────────────────────────────
safeAlter("ALTER TABLE clients ADD COLUMN glv_code TEXT");

// ─── GOS-78 · `glv_code` no tenía índice único, y es el usuario del portal ───
//
// `glv_code_permanent` lo tiene desde la Phase 0 de arriba. `glv_code` no, y de
// los dos es el que llega del FORMULARIO WEB en el cuerpo de
// `POST /clients/kyc`. El usuario del portal del cliente sale de
// `glv_code || glv_code_permanent`, así que dos expedientes con el mismo
// `glv_code` producen el mismo usuario de portal.
//
// POR QUÉ SE CREA CONDICIONADO Y NO A SECAS
//
// Si una base que ya está en uso tuviera códigos repetidos, un
// `CREATE UNIQUE INDEX` a secas haría que la aplicación NO ARRANQUE, y dejar
// el sistema caído es peor que el defecto que esto cierra. Así que primero se
// mide: si hay repetidos no se crea el índice y se dice cuáles, para que
// alguien los corrija y el índice entre en el arranque siguiente.
//
// El `WHERE ... IS NOT NULL` es necesario: un cliente creado desde la pantalla
// interna —`POST /clients`— no recibe `glv_code`, así que hay y habrá muchos
// nulos legítimos, y en SQLite varios nulos no violan un índice único de todas
// formas. Se escribe explícito para que se lea la intención.
try {
  const repetidos = db.prepare(`
    SELECT glv_code, COUNT(*) n FROM clients
     WHERE glv_code IS NOT NULL AND glv_code != ''
     GROUP BY glv_code HAVING n > 1`).all();
  if (repetidos.length) {
    console.error(
      `[DB] AVISO: ${repetidos.length} código(s) glv_code repetido(s) en clients, ` +
      `así que NO se creó el índice único. Dos expedientes con el mismo código ` +
      `producen el mismo usuario de portal. Códigos: ` +
      repetidos.map(r => `${r.glv_code} (${r.n})`).join(", "));
  } else {
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_glv_code " +
            "ON clients(glv_code) WHERE glv_code IS NOT NULL AND glv_code != ''");
  }
} catch (e) {
  console.error(`[DB] AVISO: no se pudo crear idx_clients_glv_code: ${e.message}`);
}

safeAlter("ALTER TABLE clients ADD COLUMN lead_status TEXT DEFAULT 'UNASSIGNED'");
safeAlter("ALTER TABLE clients ADD COLUMN kyc_status TEXT DEFAULT 'PRE_REGISTRATION'");
safeAlter("ALTER TABLE clients ADD COLUMN registration_source TEXT DEFAULT 'MANUAL'");
safeAlter("ALTER TABLE clients ADD COLUMN kyc_data TEXT");
safeAlter("ALTER TABLE clients ADD COLUMN commercial_score REAL DEFAULT 0");
safeAlter("ALTER TABLE clients ADD COLUMN compliance_flag INTEGER DEFAULT 0");
safeAlter("ALTER TABLE clients ADD COLUMN assigned_agent INTEGER");
safeAlter("ALTER TABLE clients ADD COLUMN kyc_reviewed_by INTEGER");
safeAlter("ALTER TABLE clients ADD COLUMN kyc_reviewed_at TEXT");
safeAlter("ALTER TABLE clients ADD COLUMN last_contact_at TEXT");
safeAlter("ALTER TABLE clients ADD COLUMN onboarding_notes TEXT");

// ─── audit_log client tracking (Sprint 1) ────────────────────────────────────
safeAlter("ALTER TABLE audit_log ADD COLUMN client_id INTEGER");

// ─── audit_log: las columnas que los módulos nuevos escriben ─────────────────
//
// Defecto encontrado en la segunda pasada de la auditoría de funcionalidad.
// `routes/_helpers.js` tiene un `audit()` que todos los módulos nuevos usan
// —columna vertebral, torre de control, facturación, ganado, gestión, agro,
// puerto, SST, tarifas, carne, soportes— y escribe en
// `(action, entity, entity_id, user_id, details, ip)`. Cuatro de esas seis
// columnas no existían en esta tabla.
//
// La inserción fallaba SIEMPRE, y `audit()` la envuelve en un try/catch
// silencioso con el comentario «la auditoría nunca bloquea una operación».
// Lo que no bloqueaba tampoco registraba: once módulos llevaban sin escribir
// una sola línea de bitácora y la pantalla de auditoría los mostraba vacíos
// sin que nada indicara por qué. Un rastro que no existe es peor que no
// tenerlo, porque se cuenta con él.
safeAlter("ALTER TABLE audit_log ADD COLUMN entity TEXT");
safeAlter("ALTER TABLE audit_log ADD COLUMN entity_id TEXT");
safeAlter("ALTER TABLE audit_log ADD COLUMN user_id INTEGER");
safeAlter("ALTER TABLE audit_log ADD COLUMN details TEXT");

// GOS-47 · La bitácora de auditoría también tiene dueño.
//
// EL DEFECTO
//
// `GET /audit` devolvía `SELECT * FROM audit_log` sin ninguna condición de
// organización, así que un usuario de nivel 65 de una empresa del grupo leía
// y FILTRABA el rastro de las otras: quién creó qué cliente, a quién se le
// concedió qué permiso, qué documento se anuló y cuándo. Es el inventario de
// la operación ajena, y venía con buscador.
//
// La tabla no tenía la columna, así que la detectora de aislamiento no podía
// verla: su regla es «las tablas con alcance llevan organization_id en el
// SQL», y una tabla sin la columna nunca entra a la lista. El punto ciego es
// la ausencia de la columna, no la consulta.
//
// POR QUÉ LAS FILAS VIEJAS QUEDAN EN NULL Y SOLO LAS VE EL OPERADOR
//
// Lo que ya está escrito no se puede atribuir hacia atrás sin inventar: el
// `username` no dice de qué empresa era la operación, y un usuario puede
// haber cambiado de organización. Rellenarlas adivinando sería falsear una
// bitácora, que es justo lo que una bitácora no puede permitirse.
//
// Así que quedan en NULL y las ve solo quien está marcado como operador de
// plataforma, que es el único que ya podía cruzar la frontera. Es la opción
// honesta: no se pierden, no se falsean y no se filtran.
safeAlter("ALTER TABLE audit_log ADD COLUMN organization_id INTEGER");
safeAlter("CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log(organization_id, ts DESC)");

// ─── clients lifecycle (GOS-03) ───────────────────────────────────────────────
safeAlter("ALTER TABLE clients ADD COLUMN lifecycle_status TEXT DEFAULT 'ACTIVE'");
safeAlter("ALTER TABLE clients ADD COLUMN lifecycle_reason TEXT");
safeAlter("ALTER TABLE clients ADD COLUMN lifecycle_updated_by INTEGER");
safeAlter("ALTER TABLE clients ADD COLUMN lifecycle_updated_at TEXT");
safeAlter("ALTER TABLE clients ADD COLUMN duplicate_of INTEGER");

// ─── GOS-63 · Defecto 51: el mismo NIT en dos clientes distintos ─────────────
//
// El comercial no encuentra al cliente buscando por nombre —está escrito
// «S.A.S.» y él busca «SAS»— y lo crea de nuevo. Desde ahí hay dos expedientes,
// dos carteras y dos historiales del mismo contribuyente, y el KYC se hace
// sobre uno de los dos.
//
// POR QUÉ UNA COLUMNA NORMALIZADA Y NO UN ÍNDICE SOBRE `tax_id`
//
// La auditoría recomendó «índice único sobre `tax_id` cuando no es nulo». Eso
// no habría servido, por la misma razón por la que el defecto existe: el mismo
// dato se escribe de formas distintas.
//
//   890480181-1   890.480.181-1   8904801811   890480181 - 1
//
// Son el mismo contribuyente y un índice sobre el texto las deja pasar todas.
// El índice va sobre la forma canónica —solo los dígitos— en una columna
// aparte. Lo que la persona escribió se conserva tal cual, porque es lo que
// aparece en los documentos.
safeAlter("ALTER TABLE clients ADD COLUMN tax_id_norm TEXT");

// Rellenar lo que ya está. `replace` anidado quita puntos, guiones y espacios:
// SQLite no tiene expresiones regulares, y son los tres separadores con que se
// escribe un NIT.
db.exec(`
  UPDATE clients
     SET tax_id_norm = NULLIF(
           replace(replace(replace(replace(tax_id, '.', ''), '-', ''), ' ', ''), '/', ''), '')
   WHERE tax_id IS NOT NULL AND tax_id_norm IS NULL;
`);

// EL ÍNDICE ÚNICO, PERO SIN TUMBAR EL ARRANQUE
//
// La auditoría anotó el defecto en vez de repararlo justamente por esto:
// «antes de ponerlo hay que limpiar los duplicados que ya existan». Si la base
// trae dos clientes con el mismo NIT, `CREATE UNIQUE INDEX` falla, y un
// esquema que falla al arrancar deja el sistema entero sin levantar.
//
// Así que se INTENTA. Si hay duplicados, el índice no se crea, el sistema
// arranca igual y queda el aviso con los NITs repetidos, que es lo que alguien
// necesita para resolverlos con la acción DUPLICATE que ya existe. La
// protección de aplicación —en `routes/clients.js`— funciona de todos modos y
// no depende del índice.
//
// El índice es PARCIAL: solo donde hay NIT. Un cliente del exterior puede no
// tener identificador tributario, y dos nulos no son un duplicado.
try {
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_tax_id_norm
             ON clients(tax_id_norm)
           WHERE tax_id_norm IS NOT NULL AND lifecycle_status != 'DUPLICATE';`);
} catch (e) {
  const repetidos = db.prepare(`
    SELECT tax_id_norm, COUNT(*) n, GROUP_CONCAT(id) ids
      FROM clients
     WHERE tax_id_norm IS NOT NULL
       AND (lifecycle_status IS NULL OR lifecycle_status != 'DUPLICATE')
     GROUP BY tax_id_norm HAVING COUNT(*) > 1`).all();
  console.error(
    `[DB] El índice único de NIT de clientes NO se creó: hay ${repetidos.length} ` +
    `NIT repetidos en la base. El sistema arranca igual y la validación de ` +
    `aplicación sigue impidiendo nuevos duplicados, pero los que ya están hay ` +
    `que resolverlos con la acción DUPLICATE (GET /clients/nit-duplicados los ` +
    `lista). Repetidos: ` +
    repetidos.map(r => `${r.tax_id_norm} (ids ${r.ids})`).join("; "));
}

// ─── Email verification codes for public registration ────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS registration_codes (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    email           TEXT    NOT NULL,
    code_hash       TEXT    NOT NULL,
    expires_at      TEXT    NOT NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    resend_count    INTEGER NOT NULL DEFAULT 0,
    pending_data    TEXT    NOT NULL,
    used            INTEGER NOT NULL DEFAULT 0,
    invalidated     INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_reg_codes_email ON registration_codes(email);
`);

// ─── Quote & supplier leads from public forms ────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS cotizacion_leads (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    glv_code      TEXT    NOT NULL UNIQUE,
    form_type     TEXT    NOT NULL,
    nombre        TEXT,
    empresa       TEXT,
    email         TEXT    NOT NULL,
    telefono      TEXT,
    pais          TEXT,
    division      TEXT,
    agente        TEXT,
    campos_json   TEXT    NOT NULL DEFAULT '{}',
    estado        TEXT    NOT NULL DEFAULT 'NUEVO',
    ip            TEXT,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cotizacion_leads_email  ON cotizacion_leads(email);
  CREATE INDEX IF NOT EXISTS idx_cotizacion_leads_estado ON cotizacion_leads(estado);
`);

// ─── Client legal-name change workflow ────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS client_name_change_requests (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id            INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    requested_name       TEXT    NOT NULL,
    reason               TEXT,
    evidence_document_id INTEGER REFERENCES client_documents(id),
    status               TEXT    NOT NULL DEFAULT 'PENDING',
    reviewed_by          INTEGER REFERENCES users(id),
    review_notes         TEXT,
    created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
    reviewed_at          TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_client_name_change_client ON client_name_change_requests(client_id, status);
`);

// ─── GOS-185 · EL NOMBRE ANTERIOR DEL CLIENTE ───────────────────────────────
//
// Aprobar un cambio de nombre sobrescribía `clients.company` y el KYC cifrado,
// y el nombre con el que el cliente estaba registrado hasta ese momento no
// quedaba en ninguna parte: la solicitud guarda el nombre PEDIDO, no el que
// había, y la bitácora registra la acción y el id pero no los nombres.
//
// En un expediente de conocimiento del cliente eso pesa: con quién se contrató
// antes es parte del expediente, y sin el nombre anterior no se puede explicar
// una factura vieja que dice otra razón social, ni revisar al cliente contra una
// lista por el nombre que usaba.
//
// Se guarda en la solicitud, que es donde está el rastro de quién aprobó y
// cuándo: así el antes, el después, el autor y la fecha viven en la misma fila.
safeAlter("ALTER TABLE client_name_change_requests ADD COLUMN previous_name TEXT");

// ─── KYC staging table (Sprint 1) ────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS kyc_submissions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_type TEXT    NOT NULL DEFAULT 'CLIENT',
    glv_code        TEXT,
    raw_data        TEXT    NOT NULL,
    submitted_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    ip_address      TEXT,
    user_agent      TEXT,
    status          TEXT    NOT NULL DEFAULT 'PENDING',
    processed_at    TEXT,
    mapped_to_id    INTEGER REFERENCES clients(id)
  );
`);

// ─── GOS-523 · LOS REGISTROS RECHAZADOS DEJAN RASTRO ────────────────────────
//
// EL CASO REAL QUE TRAE ESTA TABLA A EXISTIR
//
// El dueño buscó en GOS un cliente que se había registrado en el sitio el 21 de
// noviembre —GLV-CL-2026-000007, PROIMEX— y no estaba. Lo descubrió UN MES
// DESPUÉS, por casualidad, porque fue a buscarlo.
//
// La ruta de entrada exige un secreto de puente de 32 caracteres en una
// cabecera. Sin secreto configurado, o con uno que no coincide, responde 401 y
// descarta el registro ANTES de tocar la base. Eso está bien: es la puerta.
//
// Lo que estaba mal es que el rechazo NO QUEDABA EN NINGUNA PARTE. El sitio
// cree que lo envió, GOS nunca lo recibió, y nadie se entera. Un formulario que
// el cliente llenó —con su NIT, su representante, sus productos— desaparece sin
// que exista una sola fila que diga que pasó.
//
// Es el mismo defecto de GOS-511 y GOS-513 en otro módulo: la ausencia de algo
// presentada como si no hubiera pasado nada.
//
// QUÉ GUARDA, Y QUÉ NO
//
// NO guarda el cuerpo. En el momento del rechazo todavía no se ha leído ni
// validado, y puede traer datos personales de alguien que ni siquiera es
// cliente: almacenarlos sería crear un depósito de PII sin consentimiento,
// alimentado por cualquiera que golpee la ruta.
//
// Guarda lo que permite DARSE CUENTA —cuándo, desde dónde y por qué se
// rechazó—, que es lo único que faltaba para que el dueño no perdiera un mes.
db.exec(`
  CREATE TABLE IF NOT EXISTS kyc_intake_rejections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    rejected_at TEXT    NOT NULL DEFAULT (datetime('now')),
    reason      TEXT    NOT NULL,
    ip_address  TEXT,
    user_agent  TEXT
  );
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_kyc_rej_fecha
         ON kyc_intake_rejections(rejected_at)`);

// ─── Client Documents table (GOS-04) ─────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS client_documents (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id     INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    document_type TEXT    NOT NULL DEFAULT 'OTHER',
    file_name     TEXT    NOT NULL,
    file_size     INTEGER DEFAULT 0,
    mime_type     TEXT,
    r2_key        TEXT,
    url           TEXT,
    uploaded_by   INTEGER REFERENCES users(id),
    uploaded_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    status        TEXT    NOT NULL DEFAULT 'ACTIVE',
    notes         TEXT,
    version       INTEGER NOT NULL DEFAULT 1
  );
`);

// ─── GOS-06A: Country Catalog + Client Countries ──────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS country_catalog (
    code      TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    name_es   TEXT,
    region    TEXT NOT NULL,
    subregion TEXT NOT NULL,
    latitude  REAL,
    longitude REAL,
    active    INTEGER NOT NULL DEFAULT 1
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS client_countries (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id         INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    country_code      TEXT    NOT NULL REFERENCES country_catalog(code),
    relationship_type TEXT    NOT NULL,
    notes             TEXT,
    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(client_id, country_code, relationship_type)
  );
  CREATE INDEX IF NOT EXISTS idx_cc_client  ON client_countries(client_id);
  CREATE INDEX IF NOT EXISTS idx_cc_country ON client_countries(country_code);
  CREATE INDEX IF NOT EXISTS idx_cc_role    ON client_countries(relationship_type);
`);

// ─── GOS-06B: Entity Classification ──────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS entity_types (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    code     TEXT    NOT NULL UNIQUE,
    name     TEXT    NOT NULL,
    category TEXT    NOT NULL,
    active   INTEGER NOT NULL DEFAULT 1
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS client_entity_types (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id      INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    entity_type_id INTEGER NOT NULL REFERENCES entity_types(id),
    created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(client_id, entity_type_id)
  );
`);

// ─── GOS-06C: Product Intelligence ───────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS product_catalog (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    category    TEXT    NOT NULL,
    subcategory TEXT,
    hs_code     TEXT,
    unit        TEXT,
    active      INTEGER NOT NULL DEFAULT 1
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS client_products (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id         INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    product_id        INTEGER NOT NULL REFERENCES product_catalog(id),
    relationship_type TEXT    NOT NULL,
    priority          TEXT    NOT NULL DEFAULT 'PRIMARY',
    notes             TEXT,
    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(client_id, product_id, relationship_type)
  );
`);

// ─── GOS-06D: Document Compliance Engine ─────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS document_categories (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    code   TEXT    NOT NULL UNIQUE,
    name   TEXT    NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS document_type_catalog (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    code                 TEXT    NOT NULL UNIQUE,
    name                 TEXT    NOT NULL,
    category_id          INTEGER NOT NULL REFERENCES document_categories(id),
    applicable_countries TEXT,
    requires_expiry      INTEGER DEFAULT 0,
    description          TEXT,
    created_by           INTEGER REFERENCES users(id),
    active               INTEGER NOT NULL DEFAULT 1
  );
`);
safeAlter("ALTER TABLE client_documents ADD COLUMN catalog_id       INTEGER REFERENCES document_type_catalog(id)");
safeAlter("ALTER TABLE client_documents ADD COLUMN issue_date       TEXT");
safeAlter("ALTER TABLE client_documents ADD COLUMN expiry_date      TEXT");
safeAlter("ALTER TABLE client_documents ADD COLUMN country_code     TEXT");
safeAlter("ALTER TABLE client_documents ADD COLUMN is_mandatory     INTEGER DEFAULT 0");
safeAlter("ALTER TABLE client_documents ADD COLUMN observations     TEXT");
safeAlter("ALTER TABLE client_documents ADD COLUMN revision         INTEGER NOT NULL DEFAULT 1");
safeAlter("ALTER TABLE client_documents ADD COLUMN previous_doc_id  INTEGER REFERENCES client_documents(id)");

// ─── GOS-06E: Client Timeline ─────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS client_timeline (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id         INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    event_type        TEXT    NOT NULL,
    event_description TEXT,
    severity          TEXT    NOT NULL DEFAULT 'INFO',
    metadata          TEXT,
    created_by        INTEGER REFERENCES users(id),
    created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_timeline_client ON client_timeline(client_id);
  CREATE INDEX IF NOT EXISTS idx_timeline_type   ON client_timeline(event_type);
`);

// ─── GOS-06F: Client 360 + Organizational Structure ──────────────────────────
safeAlter("ALTER TABLE clients ADD COLUMN client_stage       TEXT DEFAULT 'LEAD'");
safeAlter("ALTER TABLE clients ADD COLUMN parent_client_id   INTEGER REFERENCES clients(id)");
safeAlter("ALTER TABLE clients ADD COLUMN annual_value_potential REAL");
safeAlter("ALTER TABLE clients ADD COLUMN priority_level     TEXT DEFAULT 'MEDIUM'");
safeAlter("ALTER TABLE clients ADD COLUMN risk_score         REAL DEFAULT 0");
safeAlter("ALTER TABLE clients ADD COLUMN risk_level         TEXT DEFAULT 'LOW'");
safeAlter("ALTER TABLE clients ADD COLUMN compliance_score   REAL DEFAULT 0");

// Defecto 52 · La ficha de cliente no tenía fecha de última modificación.
//
// Dos comerciales abren la misma ficha con la pantalla cargada desde antes. El
// COALESCE por campo salva lo que el segundo no tocó —eso está bien pensado—
// pero lo que AMBOS tocaron se queda con el valor del segundo y el primero no se
// entera. La petición no llevaba versión, así que el servidor no podía
// distinguir «quiero cambiarlo a esto» de «no sabía que ya había cambiado».
//
// `updated_at` es la versión: quien edita manda la que leyó y el servidor
// compara. No hace falta un contador aparte.
safeAlter("ALTER TABLE clients ADD COLUMN updated_at TEXT");

// ─── GOS-06J: Client Notes ────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS client_notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    body       TEXT    NOT NULL,
    pinned     INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_notes_client ON client_notes(client_id);
`);

// dam_status: ACTIVE | ARCHIVED | DELETED
// tags_json, category, subcategory, country_origin, product_relation already exist

// ─── GOS-06G: Client Relationships ────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS client_relationships (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    source_client_id  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    target_client_id  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    relationship_type TEXT    NOT NULL,
    notes             TEXT,
    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    CHECK(source_client_id != target_client_id),
    UNIQUE(source_client_id, target_client_id, relationship_type)
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS role_permissions (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    role    TEXT NOT NULL,
    module  TEXT NOT NULL,
    action  TEXT NOT NULL,
    UNIQUE(role, module, action)
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS role_groups (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
  );
`);


// ─── GOS-06 Analytics: indexes + views ───────────────────────────────────────
db.exec(`CREATE INDEX IF NOT EXISTS idx_op_client   ON operations(client_id);`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_op_product  ON operations(product_category);`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_op_origin   ON operations(origin_country);`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_op_dest     ON operations(destination_country);`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_op_status   ON operations(status);`);
db.exec(`
  CREATE VIEW IF NOT EXISTS v_trade_by_country_product AS
  SELECT
    o.destination_country AS country,
    cc.region, cc.subregion,
    o.product_category,
    COUNT(*)                    AS operations,
    COUNT(DISTINCT o.client_id) AS clients,
    SUM(o.shipment_value)       AS total_value,
    o.currency
  FROM operations o
  LEFT JOIN country_catalog cc ON cc.code = o.destination_country
  WHERE o.status != 'cancelled'
  GROUP BY o.destination_country, o.product_category, o.currency;
`);
db.exec(`
  CREATE VIEW IF NOT EXISTS v_kyc_pipeline AS
  SELECT kyc_status, lifecycle_status,
    COUNT(*) AS total,
    COUNT(CASE WHEN compliance_flag=1 THEN 1 END) AS flagged
  FROM clients GROUP BY kyc_status, lifecycle_status;
`);

// ─── Media Assets table ──────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS media_assets (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    filename          TEXT NOT NULL,
    original_name     TEXT NOT NULL,
    mime_type         TEXT NOT NULL,
    extension         TEXT,
    category          TEXT DEFAULT 'general',
    subcategory       TEXT,
    country_origin    TEXT,
    product_relation  TEXT,
    operation_relation TEXT,
    document_relation TEXT,
    uploaded_by       TEXT NOT NULL,
    upload_date       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
    file_size         INTEGER,
    image_width       INTEGER,
    image_height      INTEGER,
    public_url        TEXT,
    thumbnail_url     TEXT,
    storage_provider  TEXT DEFAULT 'r2',
    checksum_hash     TEXT,
    r2_key            TEXT,
    thumbnail_key     TEXT,
    metadata_json     TEXT DEFAULT '{}',
    tags_json         TEXT DEFAULT '[]',
    status            TEXT DEFAULT 'active',
    visibility        TEXT DEFAULT 'internal',
    archived          INTEGER DEFAULT 0,
    audit_reference   TEXT
  );
`);

// ─── GOS-07A: media_assets DAM metadata fields ────────────────────────────────
//
// GOS-262 · ESTOS CUATRO ALTER ESTABAN 70 LÍNEAS MÁS ARRIBA, ANTES DEL CREATE.
//
// En una base NUEVA fallaban con «no such table: media_assets», el `safeAlter`
// de entonces se los tragaba en silencio, y las cuatro columnas NO QUEDABAN —
// porque el CREATE de arriba tampoco las declara—. Consecuencia medida:
// `DELETE /media/:id` y `POST /media/:id/restore` escriben `dam_status`, así
// que BORRAR UNA IMAGEN devolvía 500 en cualquier instalación nueva. En la de
// esta sesión funcionaba porque la tabla venía de antes.
//
// Es el defecto (b) de la sección 5.2 del expediente, vivo, y lo encontró el
// propio arreglo de `safeAlter` en su primer arranque. Van DESPUÉS del CREATE,
// que es la trampa de orden que este archivo documenta tres veces.
safeAlter("ALTER TABLE media_assets ADD COLUMN language    TEXT");
safeAlter("ALTER TABLE media_assets ADD COLUMN author_id   INTEGER REFERENCES users(id)");
safeAlter("ALTER TABLE media_assets ADD COLUMN dam_version TEXT DEFAULT '1.0'");
safeAlter("ALTER TABLE media_assets ADD COLUMN dam_status  TEXT DEFAULT 'ACTIVE'");

// ─── Product Master & Media Resolver (Phase 3B) ──────────────────────────────
// Resolves PDF imagery at the PRODUCT level (e.g. CATTLE vs SHEEP) instead of
// the CATEGORY level (e.g. LIVE_ANIMALS), which previously caused cross-product
// image bleed (a BOVINE operation could render OVINE imagery).
db.exec(`
  CREATE TABLE IF NOT EXISTS product_master (
    product_code TEXT PRIMARY KEY,
    category     TEXT NOT NULL,
    name_es      TEXT,
    name_en      TEXT,
    active       INTEGER NOT NULL DEFAULT 1
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS media_profiles (
    product_code        TEXT PRIMARY KEY REFERENCES product_master(product_code),
    main_asset_id        INTEGER REFERENCES media_assets(id),
    secondary_asset_ids  TEXT DEFAULT '[]',
    branding_asset_id    INTEGER REFERENCES media_assets(id),
    updated_at           TEXT DEFAULT (datetime('now')),
    updated_by           TEXT
  );
`);

// ─── Price Center tables ──────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS pc_categories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    slug       TEXT NOT NULL UNIQUE,
    name_es    TEXT NOT NULL,
    name_en    TEXT NOT NULL,
    icon       TEXT DEFAULT 'ti-package',
    color      TEXT DEFAULT '#1B2A4A',
    parent_slug TEXT,
    sort_order INTEGER DEFAULT 0,
    active     INTEGER DEFAULT 1
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS pc_products (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    category_slug     TEXT NOT NULL,
    name_es           TEXT NOT NULL,
    name_en           TEXT,
    commercial_name   TEXT,
    subcategory       TEXT,
    origin_countries  TEXT DEFAULT '[]',
    fob_price         REAL,
    cif_price         REAL,
    incoterms         TEXT DEFAULT '["FOB","CFR","CIF"]',
    moq               TEXT,
    packaging         TEXT,
    units_per_box     INTEGER,
    net_weight        REAL,
    gross_weight      REAL,
    shelf_life        TEXT,
    hs_code           TEXT,
    container_capacity REAL,
    image_url         TEXT,
    images            TEXT DEFAULT '[]',
    certifications    TEXT DEFAULT '[]',
    availability      TEXT DEFAULT 'available',
    export_notes      TEXT,
    price_updated_at  TEXT DEFAULT (datetime('now')),
    supplier_name     TEXT,
    ports             TEXT DEFAULT '[]',
    reefer_required   INTEGER DEFAULT 0,
    frozen_required   INTEGER DEFAULT 0,
    cargo_type        TEXT DEFAULT 'Dry Cargo',
    pallet_config     TEXT,
    loading_config    TEXT,
    market_segments   TEXT DEFAULT '[]',
    specs             TEXT DEFAULT '{}',
    active            INTEGER DEFAULT 1,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS pc_breeds (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    species          TEXT NOT NULL,
    name             TEXT NOT NULL,
    name_en          TEXT,
    origin_countries TEXT DEFAULT '[]',
    avg_weight_kg    REAL,
    weight_range     TEXT,
    cargo_type       TEXT DEFAULT 'Live Animals',
    notes            TEXT,
    active           INTEGER DEFAULT 1
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS pc_price_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id  INTEGER NOT NULL,
    field       TEXT NOT NULL,
    old_value   REAL,
    new_value   REAL,
    changed_by  TEXT NOT NULL,
    reason      TEXT,
    ts          TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// ─── Phase 0 / Fix: atomic document ID sequences ─────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS doc_id_sequences (
    type     TEXT PRIMARY KEY,
    last_seq INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO doc_id_sequences(type, last_seq) VALUES ('SCO', 0);
  INSERT OR IGNORE INTO doc_id_sequences(type, last_seq) VALUES ('FCO', 0);
  INSERT OR IGNORE INTO doc_id_sequences(type, last_seq) VALUES ('SPA', 0);
`);


// documents: FK to clients for proper portal access control
safeAlter("ALTER TABLE documents ADD COLUMN client_id INTEGER REFERENCES clients(id)");

// ─── Commercial documents foundation ───────────────────────────────────────
// These records are intentionally separate from `documents`: SCO/FCO/SPA are
// working documents, while a proforma or commercial invoice needs line-level
// traceability and an immutable issued version.  They are NOT fiscal documents.
db.exec(`
  CREATE TABLE IF NOT EXISTS legal_entities (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    legal_name      TEXT NOT NULL,
    country_code    TEXT NOT NULL,
    tax_id          TEXT,
    address         TEXT,
    active          INTEGER NOT NULL DEFAULT 1,
    created_by      INTEGER NOT NULL REFERENCES users(id),
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(legal_name, country_code)
  );

  CREATE TABLE IF NOT EXISTS commercial_documents (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    document_number     TEXT NOT NULL UNIQUE,
    document_type       TEXT NOT NULL CHECK(document_type IN ('PROFORMA','COMMERCIAL_INVOICE')),
    lifecycle_status    TEXT NOT NULL DEFAULT 'DRAFT' CHECK(lifecycle_status IN ('DRAFT','ISSUED','CANCELLED')),
    fiscal_status       TEXT NOT NULL DEFAULT 'NON_FISCAL' CHECK(fiscal_status = 'NON_FISCAL'),
    legal_entity_id     INTEGER NOT NULL REFERENCES legal_entities(id),
    client_id           INTEGER NOT NULL REFERENCES clients(id),
    operation_id        TEXT REFERENCES operations(id),
    language            TEXT NOT NULL DEFAULT 'es' CHECK(language IN ('es','en')),
    currency_code       TEXT NOT NULL CHECK(length(currency_code) = 3),
    incoterm            TEXT,
    origin_country      TEXT,
    destination_country TEXT,
    payment_terms       TEXT,
    issue_date          TEXT NOT NULL,
    due_date            TEXT,
    subtotal_minor      INTEGER NOT NULL DEFAULT 0,
    freight_minor       INTEGER NOT NULL DEFAULT 0,
    insurance_minor     INTEGER NOT NULL DEFAULT 0,
    total_minor         INTEGER NOT NULL DEFAULT 0,
    version             INTEGER NOT NULL DEFAULT 1,
    created_by          INTEGER NOT NULL REFERENCES users(id),
    issued_by           INTEGER REFERENCES users(id),
    issued_at           TEXT,
    cancelled_by        INTEGER REFERENCES users(id),
    cancelled_at        TEXT,
    cancel_reason       TEXT,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS commercial_document_lines (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    commercial_document_id INTEGER NOT NULL REFERENCES commercial_documents(id) ON DELETE CASCADE,
    line_no               INTEGER NOT NULL,
    description           TEXT NOT NULL,
    quantity              TEXT NOT NULL,
    unit                  TEXT NOT NULL,
    unit_price_minor      INTEGER NOT NULL,
    line_total_minor      INTEGER NOT NULL,
    hs_code               TEXT,
    country_of_origin     TEXT,
    packages              INTEGER,
    gross_weight_kg       TEXT,
    net_weight_kg         TEXT,
    UNIQUE(commercial_document_id, line_no)
  );

  INSERT OR IGNORE INTO doc_id_sequences(type, last_seq) VALUES ('PROFORMA', 0);
  INSERT OR IGNORE INTO doc_id_sequences(type, last_seq) VALUES ('COMMERCIAL_INVOICE', 0);
  CREATE INDEX IF NOT EXISTS idx_commercial_documents_client ON commercial_documents(client_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_commercial_documents_operation ON commercial_documents(operation_id, created_at DESC);
`);

// ─── GOS-95 · LA PROFORMA DEL DUEÑO: SEDE, Y DATOS DEL PROYECTO ──────────────
//
// > «Necesitamos un generador de factura proforma para cada sede, es
// >  obligatorio el generador de facturas proforma en español, inglés, así no
// >  emitimos factura final para los anticipos: emitimos proforma. Adicional
// >  debe permitir agregar información del proyecto: textos, cifras, valores.»
//                                                            (respuesta 17)
//
// LO QUE MEDÍ ANTES DE ESCRIBIR UNA LÍNEA
//
// El módulo ya existía: `commercial_documents` tiene PROFORMA, tiene `language`
// con 'es' y 'en', y tiene `legal_entity_id` para la sede. Tres cuartas partes
// de la respuesta estaban hechas antes de que él la escribiera.
//
// Y estaba INSERVIBLE. `legal_entities` arranca VACÍA y `legal_entity_id` es
// NOT NULL: en una instalación nueva no se puede emitir NINGUNA proforma hasta
// que alguien cree una sede llamando a la API a mano. «Obligatorio el generador
// para cada sede» y no había ni una sede.
//
// Peor que eso: las tres empresas del grupo YA existen, en `organizations`
// —GLV Services SAS, GLV Global Food Services LLC, GLV Global Food Services
// Brasil Ltda—. Había dos nociones de «la empresa» viviendo en paralelo, y la
// que la proforma usaba era la que estaba vacía. Dos listas de lo mismo que
// nadie sincroniza acaban distintas, y entonces la proforma sale con una razón
// social que no es la de la empresa que factura.
//
// Así que la sede deja de ser una lista aparte: se enlaza con la empresa del
// grupo y se siembra desde ella. Más abajo, después de `schema/tenancy`, que es
// donde `organizations` existe.
safeAlter("ALTER TABLE legal_entities ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");
// Distingue lo sembrado de lo que alguien creó a mano. No lo protege: lo hace
// legible. Es la misma convención de `operation_terms`.
safeAlter("ALTER TABLE legal_entities ADD COLUMN seeded INTEGER NOT NULL DEFAULT 0");

// ─── GOS-127 · LA IDENTIDAD DE LA EMPRESA QUE EMITE ─────────────────────────
//
// Primera viñeta del diseño corporativo que pidió el dueño:
//
// > «Entidad emisora con razón social, NIT, dirección, teléfono, régimen
// >  tributario y resolución de la DIAN propia.»
//
// De las seis, `legal_entities` tenía TRES: razón social, NIT y dirección.
// Faltaban teléfono, régimen tributario y resolución, que son justo las que
// hacen falta para que un documento salga completo ante la DIAN.
//
// Y la segunda viñeta, la ZONA: «cada zona puede tener su puerto, su moneda de
// trabajo y su juego de plantillas».
//
// LO QUE SE SIEMBRA Y LO QUE NO, Y ES LA DECISIÓN QUE IMPORTA
//
// La moneda de trabajo y la ciudad se derivan de la empresa del grupo —
// `organizations.base_currency` y `country`— porque ya están dichas ahí y
// duplicar el dato es cómo se consigue que las dos copias se desfasen.
//
// El TELÉFONO, el RÉGIMEN TRIBUTARIO y la RESOLUCIÓN DE LA DIAN quedan en NULO
// a propósito. No los sé, y un membrete con un teléfono inventado o un régimen
// equivocado es peor que uno incompleto: el incompleto se nota y se corrige, el
// inventado se imprime y se manda al cliente. El sistema DICE qué falta —ver
// `services/finance` y la pantalla de sedes— en vez de rellenarlo.
for (const ddl of [
  "ALTER TABLE legal_entities ADD COLUMN phone TEXT",
  "ALTER TABLE legal_entities ADD COLUMN email TEXT",
  "ALTER TABLE legal_entities ADD COLUMN city TEXT",
  // El régimen tributario del emisor. En Colombia decide qué leyendas lleva la
  // factura; en Brasil, el régimen de la nota fiscal.
  "ALTER TABLE legal_entities ADD COLUMN tax_regime TEXT",
  // La resolución de facturación propia. Es un texto y no una llave a
  // `fe_resolutions` a propósito: esa tabla es de las resoluciones de la DIAN
  // para Colombia, y una sede de Miami o de Brasil tiene su propio documento
  // habilitante con otra forma. Lo que el membrete necesita es la línea que se
  // imprime.
  "ALTER TABLE legal_entities ADD COLUMN billing_authorization TEXT",
  // ─── La zona ──────────────────────────────────────────────────────────────
  "ALTER TABLE legal_entities ADD COLUMN zone_code TEXT",
  "ALTER TABLE legal_entities ADD COLUMN port_code TEXT",
  "ALTER TABLE legal_entities ADD COLUMN working_currency TEXT",
]) safeAlter(ddl);

// La siembra de la zona y la moneda va MÁS ABAJO, después de que las sedes
// existan. Ver la nota en su sitio.


// El nombre del proyecto, que es el «textos» más usado: va en la cabecera
// porque encabeza el documento, no es una fila más de una lista.
safeAlter("ALTER TABLE commercial_documents ADD COLUMN project_name TEXT");

// ─── GOS-127 · EL MEMBRETE DEL DOCUMENTO EMITIDO NO CAMBIA ──────────────────
//
// Cuarta viñeta del diseño corporativo, y la que el dueño escribió con más
// precisión:
//
// > «Lo emitido no cambia cuando cambia la plantilla. Es la misma regla que ya
// >  rige en el tarifario portuario: toda liquidación guarda copia de la tarifa
// >  con que se calculó. Si se rediseña el membrete, los documentos de hace un
// >  año tienen que seguir viéndose como salieron.»
//
// Hoy el documento guarda `legal_entity_id` y el membrete se LEE de la sede en
// el momento de imprimir. Así que corregir la dirección o el teléfono de una
// sede reescribe el membrete de todas las facturas que esa sede emitió, incluidas
// las de hace un año que el cliente ya tiene en PDF con otros datos.
//
// Y no es cosmética: la dirección y la resolución de facturación del emisor son
// parte del documento ante la DIAN. Si lo guardado no coincide con lo que se
// transmitió, el soporte de esa factura dice algo distinto de la factura.
//
// Así que al EMITIR se guarda la foto del membrete. En borrador no: un borrador
// todavía se va a emitir con lo que la sede diga ese día.
for (const ddl of [
  "ALTER TABLE commercial_documents ADD COLUMN issuer_legal_name TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_tax_id TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_address TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_city TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_phone TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_email TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_tax_regime TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_billing_authorization TEXT",
  "ALTER TABLE commercial_documents ADD COLUMN issuer_zone_code TEXT",
]) safeAlter(ddl);

// ─── GOS-96 · «ASÍ NO EMITIMOS FACTURA FINAL PARA LOS ANTICIPOS» ─────────────
//
// Es la frase de la respuesta 17 que explica PARA QUÉ pidió el generador, y la
// que faltaba: el documento no distinguía un anticipo de una venta, así que
// nada impedía emitir una FACTURA COMERCIAL por el anticipo, que es justo lo
// que él no quiere.
//
// LO QUE MEDÍ, Y LO QUE NO ME INVENTO
//
// No existe en el sistema ningún registro del anticipo que el CLIENTE paga.
// `operation_terms.advance_pct` es el porcentaje NEGOCIADO —un parámetro del
// tipo de negocio— y `ct_advances` es dinero que GLV le adelanta al
// transportador: lo contrario. Así que el anticipo del cliente no tiene hoy
// más huella que el documento con que se le pide, y ese documento es esto.
//
// Por eso la columna es el PROPÓSITO del documento y no un vínculo con una
// tabla de anticipos que no existe. Inventar la tabla sería decidir yo cómo se
// liquida un anticipo contra la factura final, y eso no lo dijo nadie: queda
// preguntado en docs/PREGUNTAS_ABIERTAS.md.
//
//   VENTA     el documento normal. Es el valor por omisión, para que ningún
//             documento ya emitido cambie de significado con esta migración.
//   ANTICIPO  se pide un anticipo. SOLO puede ser PROFORMA, y eso lo hace
//             cumplir el servicio.
//   SALDO     el saldo después de un anticipo. Existe porque sin él un
//             anticipo partiría la venta en dos documentos que nadie puede
//             distinguir, y el cobro del saldo parecería una venta nueva.
safeAlter("ALTER TABLE commercial_documents ADD COLUMN purpose TEXT NOT NULL DEFAULT 'VENTA'");

// ─── «Textos, cifras, valores»: una lista abierta y no tres columnas ─────────
//
// La respuesta dice «debe permitir AGREGAR información del proyecto». Agregar
// es la palabra: tres columnas fijas —un texto, una cifra, un valor— serían
// tres y el día que hagan falta cuatro habría que migrar la tabla, y mientras
// tanto alguien mete dos datos en el mismo campo separados por una barra.
//
// Las tres CLASES sí son las tres que él nombró, y cada una se guarda en su
// tipo en vez de todo como texto:
//
//   TEXTO   descripción, alcance, observaciones del proyecto.
//   CIFRA   una cantidad que no es dinero: toneladas, contenedores, días.
//   VALOR   dinero, en unidades menores y con su moneda, como el resto de este
//           módulo. Guardarlo como texto sería el defecto que el motor de
//           dinero existe para evitar.
db.exec(`
  CREATE TABLE IF NOT EXISTS commercial_document_project_fields (
    id                     INTEGER PRIMARY KEY AUTOINCREMENT,
    commercial_document_id INTEGER NOT NULL
                           REFERENCES commercial_documents(id) ON DELETE CASCADE,
    field_no               INTEGER NOT NULL,
    label                  TEXT    NOT NULL,
    kind                   TEXT    NOT NULL
                           CHECK (kind IN ('TEXTO','CIFRA','VALOR')),
    text_value             TEXT,
    number_value           TEXT,
    amount_minor           INTEGER,
    currency_code          TEXT,
    UNIQUE(commercial_document_id, field_no)
  );
  CREATE INDEX IF NOT EXISTS idx_cdpf_doc
    ON commercial_document_project_fields(commercial_document_id, field_no);
`);

// ─── Phase 0: login rate-limiting + password reset + GLV code sequences ───────
db.exec(`
  CREATE TABLE IF NOT EXISTS login_attempts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    identifier    TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    locked_until  TEXT,
    last_attempt  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_login_attempts_identifier ON login_attempts(identifier);
`);

// ─── GOS-418 · El limitador de peticiones, para cuando haya VARIOS procesos ──
//
// El limitador de `middleware/rateLimiter.js` guarda sus marcas de tiempo en un
// `Map` del proceso. Con UN proceso funciona; con varios, cada uno cuenta sus
// propios intentos y un tope de 4 se vuelve 4 por proceso. Es la consecuencia
// que la decisión 4 de la puesta en marcha nombra, y es trabajo que se puede
// hacer ANTES de que esa decisión se tome.
//
// Esta tabla es el almacén compartido, y se construye con el mismo mecanismo
// que `login_attempts` --una tabla-- porque es el que este repositorio ya eligió
// para exactamente este problema en el acceso, y ya está probado. Introducir
// Redis para esto seria un servicio mas que mantener a cambio de nada.
//
// `bucket` distingue limitadores: hay SIETE y dos comparten ventana y tope
// --KYC y cotización pública, ambos 15 min / 10--, así que derivar la clave de
// los números los fundiría en uno solo. El nombre es obligatorio por eso.
db.exec(`
  CREATE TABLE IF NOT EXISTS rate_limit_hits (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    bucket  TEXT    NOT NULL,
    ip      TEXT    NOT NULL,
    at_ms   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_rate_limit_hits ON rate_limit_hits(bucket, ip, at_ms);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash      TEXT NOT NULL UNIQUE,
    user_id         INTEGER NOT NULL REFERENCES users(id),
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at      TEXT NOT NULL,
    used_at         TEXT,
    created_from_ip TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_prt_token ON password_reset_tokens(token_hash);
  CREATE INDEX IF NOT EXISTS idx_prt_user  ON password_reset_tokens(user_id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS glv_code_sequences (
    entity_code TEXT PRIMARY KEY,
    last_seq    INTEGER NOT NULL DEFAULT 0,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  INSERT OR IGNORE INTO glv_code_sequences(entity_code, last_seq) VALUES ('GLV-CO', 0);
  INSERT OR IGNORE INTO glv_code_sequences(entity_code, last_seq) VALUES ('GLV-US', 0);
  INSERT OR IGNORE INTO glv_code_sequences(entity_code, last_seq) VALUES ('GLV-BR', 0);
`);

// ─── GOS-524 · EL PISO DE LA SERIE COLOMBIANA, PEDIDO POR EL DUEÑO ──────────
//
// «GLV-CO-CLI-2026-01107 es el que quiero que quede registrado para el cliente
// SOCIEDAD COMERCIALIZADORA PROIMEX S.A.»
//
// La serie estaba en cero, así que el primer cliente aprobado habría salido
// 00001. Se sube el piso a 1106 para que el SIGUIENTE sea 01107.
//
// POR QUÉ ES UN PISO Y NO UNA ASIGNACIÓN
//
// Asignarle el número a un cliente concreto desde la siembra sería escribir en
// la base de producción desde el código, a ciegas: acá no está ese cliente —la
// base de este contenedor es efímera— y el día que alguien corra esto contra
// otra base le pondría el número a quien no es.
//
// El piso es honesto: dice desde dónde cuenta la serie, y QUIÉN se lleva el
// 01107 lo decide quien apruebe primero. Queda dicho al dueño que apruebe a
// PROIMEX antes que a nadie más.
//
// `MAX` y no asignación directa: si la serie ya pasó de 1106 —porque el
// servidor lleva tiempo andando— bajarla repartiría códigos YA USADOS, y
// `glv_code_permanent` es único: el alta siguiente fallaría. Un piso solo
// empuja hacia arriba.
db.prepare(`UPDATE glv_code_sequences SET last_seq = MAX(last_seq, 1106)
  WHERE entity_code = 'GLV-CO'`).run();

// ─── Migration: clear plaintext PII from clients inserted via WEB_KYC ────────
// PII fields (company, representative, email, phone, tax_id) must reside only in
// clients.kyc_data (AES-256-GCM). Rows that already have kyc_data (encrypted backup)
// are safe to clear; rows without kyc_data are legacy and remain untouched to avoid
// data loss — they should be reviewed manually.
{
  // Add tracking column first (idempotent — ALTER TABLE is a no-op if column exists)
  safeAlter("ALTER TABLE clients ADD COLUMN pii_cleared_at TEXT");
  const updated = db.prepare(`
    UPDATE clients
    SET company        = NULL,
        representative = NULL,
        email          = NULL,
        phone          = NULL,
        tax_id         = NULL,
        pii_cleared_at = datetime('now')
    WHERE registration_source = 'WEB_KYC'
      AND kyc_data IS NOT NULL
      AND pii_cleared_at IS NULL
  `).run();
  if (updated.changes > 0) {
    console.log(`[DB] PII migration: cleared plaintext PII from ${updated.changes} WEB_KYC client record(s).`);
  }
}

// ─── Migration: clear PII from clients.name for WEB_KYC records ──────────────
// clients.name previously stored comercial || empresa (company name = PII).
// It must now store only the GLV code (technical identifier, not derived from KYC data).
// Tracked separately from pii_cleared_at so records already migrated by the prior
// migration are also handled.
{
  safeAlter("ALTER TABLE clients ADD COLUMN name_pii_cleared_at TEXT");
  const nameUpdated = db.prepare(`
    UPDATE clients
    SET name               = COALESCE(glv_code, name),
        name_pii_cleared_at = datetime('now')
    WHERE registration_source = 'WEB_KYC'
      AND kyc_data IS NOT NULL
      AND name_pii_cleared_at IS NULL
  `).run();
  if (nameUpdated.changes > 0) {
    console.log(`[DB] PII migration (name): replaced empresa in clients.name with glv_code for ${nameUpdated.changes} WEB_KYC record(s).`);
  }
}

// ─── Seed default users ───────────────────────────────────────────────────────
function seedPriceCenter() {
  const catCount = db.prepare("SELECT COUNT(*) AS c FROM pc_categories").get().c;
  if (catCount > 0) return;

  const insertCat = db.prepare(
    "INSERT INTO pc_categories (slug, name_es, name_en, icon, color, parent_slug, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );

  db.transaction(() => {
    insertCat.run("fresh-fruits",       "Frutas Frescas",                "Fresh Fruits",              "ti-plant",         "#059669", null,           1);
    insertCat.run("colombia-exotic",    "Frutas Exóticas Colombianas",   "Colombian Exotic Fruits",   "ti-leaf",          "#be185d", "fresh-fruits", 2);
    insertCat.run("brazil-fruits",      "Frutas Tropicales Brasil",      "Brazil Tropical Fruits",    "ti-sun",           "#d97706", "fresh-fruits", 3);
    insertCat.run("peru-fruits",        "Frutas de Exportación Perú",    "Peru Export Fruits",        "ti-sun-2",         "#b45309", "fresh-fruits", 4);
    insertCat.run("chile-fruits",       "Frutas Premium Chile",          "Chile Premium Fruits",      "ti-snowflake",     "#0369a1", "fresh-fruits", 5);
    insertCat.run("fruit-pulps",        "Pulpas de Fruta",               "Fruit Pulps",               "ti-droplet",       "#7c3aed", null,           6);
    insertCat.run("grains-legumes",     "Granos y Legumbres",            "Grains & Legumes",          "ti-grain",         "#d97706", null,           7);
    insertCat.run("sugar-oils",         "Azúcar y Aceites",              "Sugar & Oils",              "ti-droplet-half-2","#ca8a04", null,           8);
    insertCat.run("coconut-products",   "Productos de Coco",             "Coconut Products",          "ti-plant-2",       "#15803d", null,           9);
    insertCat.run("meat-beef",          "Carne de Res",                  "Beef",                      "ti-meat",          "#2563eb", null,           10);
    insertCat.run("meat-lamb",          "Cordero y Ovino Congelado",     "Lamb & Mutton",             "ti-paw",           "#7c2d12", null,           11);
    insertCat.run("meat-pork",          "Carne de Cerdo Congelada",      "Pork",                      "ti-building",      "#f43f5e", null,           12);
    insertCat.run("meat-poultry",       "Aves de Corral",                "Poultry",                   "ti-feather",       "#ca8a04", null,           13);
    insertCat.run("canned-products",    "Productos en Conserva",         "Canned Products",           "ti-package",       "#9333ea", null,           14);
    insertCat.run("live-animals",       "Animales Vivos",                "Live Animals",              "ti-paw",           "#059669", null,           15);
  })();

  const ip = db.prepare(`
    INSERT INTO pc_products
    (category_slug, name_es, name_en, commercial_name, origin_countries, fob_price, cif_price,
     incoterms, moq, packaging, hs_code, container_capacity, certifications, availability,
     price_updated_at, ports, reefer_required, frozen_required, cargo_type, market_segments, shelf_life, export_notes, specs)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.transaction(() => {
    // ── Colombia Exotic Fruits ──────────────────────────────────────────────────
    ip.run("colombia-exotic","Aguacate Hass","Hass Avocado","Aguacate Hass Colombiano",'["Colombia"]',0.95,1.45,'["FOB","CFR","CIF","DDP"]',"5 MT","Caja 4kg / Caja 10kg","0804.40.00",18,'["GlobalG.A.P.","Rainforest Alliance","BPA"]','["Buenaventura","Cartagena"]',1,0,"Refrigerated Cargo",'["Premium Industrial","General B2B","Retail Distribution"]',"30 días en cadena de frío","Calibres 12, 14, 16, 20. Color Hass certificado. Empaque bajo norma NTC 1251.",'{"calibers":"12,14,16,20","brix":"min 10°","dry_matter":"min 21%"}');
    ip.run("colombia-exotic","Borojó","Borojó","Borojó Premium Colombia",'["Colombia"]',2.80,3.60,'["FOB","CFR","CIF"]',"500 KG","Bolsa 1kg IQF / Balde 5kg Pulpa","0810.90.90",15,'["INVIMA","Cert. Fitosanitario ICA"]','["Buenaventura","Turbo"]',0,0,"Refrigerated Cargo",'["General B2B","Food Service","Institutional"]',"12 meses pulpa congelada","Borojó del Chocó. Alto contenido energético. Usado en bebidas funcionales y medicina natural.",'{"presentation":"Fresco / IQF / Pulpa","region":"Chocó, Nariño"}');
    ip.run("colombia-exotic","Uchuva","Cape Gooseberry / Physalis","Uchuva Exportación Colombia",'["Colombia"]',3.20,4.20,'["FOB","CFR","CIF","DDP"]',"300 KG","Caja 250g con cáliz / Bandeja 150g","0810.90.30",12,'["GlobalG.A.P.","Orgánico EU","BRC"]','["Bogotá (Aéreo)","Buenaventura"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution","Food Service"]',"15 días fresco / 12 meses IQF","Con o sin cáliz. Calibre M, L, XL. Principal destino: Europa, Canadá.",'{"caliber":"M, L, XL","presentation":"con_caliz / sin_caliz"}');
    ip.run("colombia-exotic","Gulupa","Purple Granadilla","Gulupa Premium Export",'["Colombia"]',3.80,4.80,'["FOB","CFR","CIF"]',"300 KG","Caja 4kg / Caja 10kg","0810.90.40",12,'["GlobalG.A.P.","Orgánico EU"]','["Bogotá (Aéreo)","Buenaventura"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution"]',"21 días fresco","Gulupa colombiana de exportación. Alta demanda en Europa. Grado A y Extra.",'{"grades":"A, Extra","brix":"min 14°"}');
    ip.run("colombia-exotic","Pitahaya Amarilla","Yellow Dragon Fruit","Pitahaya Amarilla Colombia",'["Colombia"]',5.20,6.80,'["FOB","CFR","CIF","DDP"]',"200 KG","Caja 3kg / Caja 5kg","0810.90.50",12,'["GlobalG.A.P.","Orgánico","ICA Fitosanitario"]','["Bogotá (Aéreo)","Buenaventura"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution","Food Service"]',"14 días fresco","Selenicerus megalanthus. Producto premium de exportación. Principal competidor Ecuador.",'{"pulp_color":"Blanca","rind":"Amarilla","brix":"min 15°"}');
    ip.run("colombia-exotic","Pitahaya Roja","Red Dragon Fruit","Pitahaya Roja Colombia",'["Colombia","Vietnam"]',4.50,5.80,'["FOB","CFR","CIF"]',"300 KG","Caja 5kg / Caja 10kg","0810.90.51",12,'["GlobalG.A.P.","ICA"]','["Bogotá (Aéreo)","Buenaventura"]',1,0,"Refrigerated Cargo",'["General B2B","Retail Distribution"]',"10 días fresco","Hylocereus undatus. Alta demanda en Asia y Europa. Color rojo intenso.",'{"pulp_color":"Blanca con puntos negros","brix":"min 11°"}');
    ip.run("colombia-exotic","Maracuyá","Passion Fruit","Maracuyá Colombia Exportación",'["Colombia","Brasil","Ecuador"]',1.40,2.00,'["FOB","CFR","CIF"]',"1 MT","Caja 10kg / Bolsa IQF","0810.90.10",15,'["INVIMA","ICA Fitosanitario","BPA"]','["Buenaventura","Cartagena","Barranquilla"]',0,0,"Refrigerated Cargo",'["General B2B","Food Service","Institutional"]',"30 días fresco / 12 meses pulpa","Colombia mayor exportador regional. Destinos: UE, EE.UU., Oriente Medio.",'{"brix":"min 12°","presentation":"Fresco / Pulpa IQF"}');
    ip.run("colombia-exotic","Lulo","Lulo / Naranjilla","Lulo Colombiano Exportación",'["Colombia"]',2.20,3.00,'["FOB","CFR","CIF"]',"300 KG","Caja 5kg / Bolsa IQF","0810.90.20",15,'["ICA Fitosanitario","INVIMA"]','["Bogotá (Aéreo)","Buenaventura"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Food Service"]',"7 días fresco / 12 meses IQF","Solanum quitoense. Uso principal en jugos naturales y refrescos.",'{"brix":"min 7°","acidez":"alta"}');
    ip.run("colombia-exotic","Guanábana","Soursop","Guanábana Colombia",'["Colombia","Brasil","México"]',2.50,3.30,'["FOB","CFR","CIF"]',"500 KG","Caja 5kg / Pulpa IQF","0810.90.60",15,'["ICA","INVIMA"]','["Buenaventura","Cartagena"]',1,0,"Refrigerated Cargo",'["General B2B","Food Service","Institutional"]',"7 días fresco / 12 meses pulpa","Alta demanda en mercados Halal y naturales. Propiedades medicinales reconocidas.",'{"presentation":"Fresco / Pulpa congelada"}');
    ip.run("colombia-exotic","Feijoa","Feijoa / Guavasteen","Feijoa Colombia",'["Colombia"]',1.80,2.50,'["FOB","CFR","CIF"]',"300 KG","Caja 5kg","0810.90.70",15,'["ICA","BPA"]','["Bogotá (Aéreo)"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution"]',"14 días fresco","Acca sellowiana. Cultivo andino colombiano. Sabor único entre fresa y guayaba.",'{"region":"Cundinamarca, Boyacá"}');
    ip.run("colombia-exotic","Curuba","Curuba / Banana Passion Fruit","Curuba Colombia",'["Colombia"]',2.00,2.80,'["FOB","CFR","CIF"]',"200 KG","Caja 5kg / Pulpa","0810.90.80",15,'["ICA"]','["Bogotá (Aéreo)"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Food Service"]',"10 días fresco","Passiflora tripartita. Alto contenido vitamínico. Uso en jugos y repostería.",'{}');
    ip.run("colombia-exotic","Mango Tommy Atkins","Mango","Mango Colombia Exportación",'["Colombia","Brasil","Perú"]',0.80,1.20,'["FOB","CFR","CIF","DDP"]',"2 MT","Caja 4kg / Caja 8kg","0804.50.00",18,'["GlobalG.A.P.","ICA Fitosanitario"]','["Buenaventura","Cartagena","Barranquilla"]',1,0,"Refrigerated Cargo",'["General B2B","Retail Distribution","Food Service"]',"21 días en cadena de frío","Variedad Tommy Atkins y Keitt. Temporada noviembre-marzo Colombia.",'{"varieties":"Tommy Atkins, Keitt, Kent","brix":"min 10°"}');
    ip.run("colombia-exotic","Chontaduro","Chontaduro / Peach Palm","Chontaduro Colombiano",'["Colombia","Brasil"]',1.60,2.20,'["FOB","CFR","CIF"]',"300 KG","Caja 5kg / Cocido al vacío","0802.90.10",15,'["ICA","INVIMA"]','["Buenaventura","Turbo"]',1,0,"Refrigerated Cargo",'["General B2B","Food Service"]',"7 días fresco / 30 días cocido","Bactris gasipaes. Alto valor proteico. Principal demanda en Colombia, Brasil y mercados latinos.",'{"presentation":"Fresco / Cocido vacuum"}');
    ip.run("colombia-exotic","Granadilla","Granadilla / Sweet Passion Fruit","Granadilla Colombiana",'["Colombia","Ecuador"]',1.90,2.60,'["FOB","CFR","CIF"]',"300 KG","Caja 5kg","0810.90.15",12,'["GlobalG.A.P.","ICA"]','["Bogotá (Aéreo)","Buenaventura"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution"]',"21 días fresco","Passiflora ligularis. Principal destino Alemania y Países Bajos.",'{"brix":"min 13°"}');
    ip.run("colombia-exotic","Banano Cavendish","Cavendish Banana","Banano Exportación Colombia",'["Colombia","Ecuador","Costa Rica"]',0.28,0.45,'["FOB","CFR","CIF","DDP"]',"20 MT","Caja 18.14kg estándar","0803.90.10",20,'["GlobalG.A.P.","Rainforest Alliance","Fairtrade","GLOBALG.A.P."]','["Santa Marta","Barranquilla","Buenaventura"]',1,0,"Refrigerated Cargo",'["General B2B","Retail Distribution","Institutional"]',"21 días en tránsito","Calibre 13+. Dorado o verde según destino.",'{"caliber":"13+","crown":"8cm min","color":"verde exportacion"}');
    ip.run("colombia-exotic","Limón Tahití","Tahiti Lime","Limón Tahití Colombia",'["Colombia","Brasil","México"]',0.55,0.85,'["FOB","CFR","CIF"]',"2 MT","Malla 5kg / Caja 20kg","0805.50.20",18,'["GlobalG.A.P.","ICA"]','["Buenaventura","Cartagena"]',0,0,"Refrigerated Cargo",'["General B2B","Food Service","Retail Distribution"]',"30 días fresco","Citrus latifolia. Sin semilla. Principal destino EE.UU., UE.",'{"juiciness":"min 42%","brix":"min 7°"}');

    // ── Brazil Fruits ──────────────────────────────────────────────────────────
    ip.run("brazil-fruits","Açaí","Açaí Berry","Açaí Premium Brasil",'["Brazil"]',3.50,4.80,'["FOB","CFR","CIF"]',"1 MT","Bolsa IQF 1kg / Balde 10kg","0810.90.95",15,'["MAPA","SIF"]','["Belém","Santarém","Manaus"]',0,1,"Frozen Cargo",'["Premium Industrial","Food Service","Retail Distribution"]',"18 meses congelado","Euterpe oleracea. Pulpa congelada grado A. Alta demanda global en segmento health.",'{"solidos":"min 8%","ph":"3.5-4.0"}');
    ip.run("brazil-fruits","Papaya","Papaya","Papaya Formosa / Solo Brasil",'["Brazil"]',0.60,0.95,'["FOB","CFR","CIF"]',"3 MT","Caja 8kg / Caja 15kg","0807.20.00",18,'["MAPA","GlobalG.A.P."]','["Santos","Vitória","Recife"]',1,0,"Refrigerated Cargo",'["General B2B","Food Service"]',"14 días fresco","Variedades Formosa y Solo. Temporada todo el año.",'{"varieties":"Formosa, Solo","brix":"min 11°"}');
    ip.run("brazil-fruits","Coco Verde","Fresh Coconut","Coco Verde Brasil",'["Brazil"]',0.45,0.75,'["FOB","CFR","CIF"]',"5 MT","Unitario / Palet","0801.11.00",null,'["MAPA"]','["Santos","Fortaleza","Recife"]',1,0,"Refrigerated Cargo",'["General B2B","Food Service","Retail Distribution"]',"45 días fresco","500ml agua mínimo. Variedades Anão Verde y Anão Amarelo.",'{"agua_ml":"min 500","presentation":"verde_fresco"}');

    // ── Peru Fruits ────────────────────────────────────────────────────────────
    ip.run("peru-fruits","Aguacate Hass Perú","Hass Avocado Peru","Aguacate Hass Perú",'["Peru"]',0.88,1.38,'["FOB","CFR","CIF","DDP"]',"5 MT","Caja 4kg / Caja 10kg","0804.40.00",18,'["GlobalG.A.P.","Rainforest Alliance"]','["Paita","Callao","Salaverry"]',1,0,"Refrigerated Cargo",'["Premium Industrial","General B2B","Retail Distribution"]',"30 días en cadena de frío","Principal exportador mundial. Temporada febrero-mayo.",'{"calibers":"12,14,16,20","dry_matter":"min 21%"}');
    ip.run("peru-fruits","Arándano Perú","Blueberry Peru","Blueberry Premium Perú",'["Peru"]',2.80,3.80,'["FOB","CFR","CIF","DDP"]',"1 MT","Caja 1.8kg / Flat","0810.40.00",12,'["GlobalG.A.P.","BRC","SQF"]','["Paita","Callao"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution"]',"21 días fresco","Variedades Biloxi y Ventura. Temporada agosto-enero. Alta demanda Asia.",'{"brix":"min 10°","caliber":"12mm+"}');
    ip.run("peru-fruits","Uva Red Globe","Red Globe Grape","Uva Red Globe Perú",'["Peru","Chile"]',2.20,3.20,'["FOB","CFR","CIF","DDP"]',"2 MT","Caja 8.2kg","0806.10.00",18,'["GlobalG.A.P.","USDA"]','["Paita","Callao","Ilo"]',1,0,"Refrigerated Cargo",'["Premium Industrial","General B2B","Retail Distribution"]',"30 días fresco","Uva de mesa sin semilla. Principales destinos: China, EE.UU., UE.",'{"berry_size":"22mm+","color":"rojo intenso"}');

    // ── Chile Premium Fruits ───────────────────────────────────────────────────
    ip.run("chile-fruits","Cereza Premium Chile","Premium Cherry","Cereza Bing / Sweet Premium Chile",'["Chile"]',5.80,7.20,'["FOB","CFR","CIF","DDP"]',"1 MT","Caja 5kg / Caja 8.2kg","0809.20.00",15,'["GlobalG.A.P.","USDA","SAG"]','["San Antonio","Valparaíso","San Vicente"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution"]',"30 días en frío","Variedades Bing, Lapins, Regina. Temporada noviembre-enero. Principal destino: China.",'{"caliber":"26mm+","color":"rojo/negro","brix":"min 16°"}');
    ip.run("chile-fruits","Arándano Chile","Blueberry Chile","Blueberry Premium Chile",'["Chile"]',2.50,3.50,'["FOB","CFR","CIF","DDP"]',"1 MT","Caja 1.8kg / Flat","0810.40.00",12,'["GlobalG.A.P.","BRC","Primus"]','["San Antonio","Valparaíso"]',1,0,"Refrigerated Cargo",'["Premium Industrial","Retail Distribution"]',"21 días fresco","Temporada octubre-marzo. Variedades Biloxi y Duke.",'{"caliber":"12mm+","brix":"min 11°"}');

    // ── Fruit Pulps ────────────────────────────────────────────────────────────
    ip.run("fruit-pulps","Pulpa de Maracuyá IQF","Passion Fruit Pulp","Pulpa Maracuyá IQF Colombia/Brasil",'["Colombia","Brazil"]',1.80,2.40,'["FOB","CFR","CIF"]',"1 MT","Bolsa 1kg IQF / Balde 5kg","2009.89.10",15,'["INVIMA","SIF","HACCP","Halal"]','["Buenaventura","Santos"]',0,1,"Frozen Cargo",'["Food Service","Institutional","General B2B"]',"18 meses -18°C","Aséptica o IQF. Brix min 12°. Alta demanda industria de bebidas.",'{"brix":"min 12°","ph":"2.8-3.5","solidos":"min 8%"}');
    ip.run("fruit-pulps","Pulpa de Açaí","Açaí Pulp","Pulpa Açaí Premium Brasil",'["Brazil"]',3.80,5.00,'["FOB","CFR","CIF"]',"1 MT","Bolsa 100g / Balde 10kg","2009.89.20",15,'["MAPA","SIF","HACCP","Orgánico"]','["Belém","Manaus"]',0,1,"Frozen Cargo",'["Premium Industrial","Retail Distribution","Food Service"]',"18 meses -18°C","Grados A1 (fino) y A2 (medio). Alta demanda EE.UU., UE, Japón.",'{"solidos":"A1:8-14%, A2:6-8%","ph":"3.5-4.0"}');
    ip.run("fruit-pulps","Pulpa de Mango","Mango Pulp","Pulpa de Mango IQF",'["Colombia","Brazil","Peru"]',0.90,1.30,'["FOB","CFR","CIF"]',"2 MT","Bolsa 1kg / Balde 5kg / IBC","2009.89.30",15,'["HACCP","BRC","Halal","Kosher"]','["Buenaventura","Santos","Callao"]',0,1,"Frozen Cargo",'["Food Service","Institutional","General B2B"]',"18 meses -18°C","Variedades Tommy Atkins y Alphonso. Brix min 13°. Alto volumen industria.",'{"brix":"min 13°","varieties":"Tommy, Alphonso, Kent"}');
    ip.run("fruit-pulps","Pulpa de Guanábana","Soursop Pulp","Pulpa Guanábana IQF",'["Colombia","Brazil"]',2.80,3.60,'["FOB","CFR","CIF"]',"500 KG","Bolsa 1kg / Balde 5kg","2009.89.40",15,'["INVIMA","SIF","HACCP"]','["Buenaventura","Santos"]',0,1,"Frozen Cargo",'["Food Service","General B2B"]',"18 meses -18°C","Annona muricata. Alta demanda mercados Halal y Asia.",'{"solidos":"min 6%","ph":"3.5-4.0"}');
    ip.run("fruit-pulps","Pulpa de Lulo","Lulo Pulp","Pulpa Lulo Colombia",'["Colombia"]',2.50,3.20,'["FOB","CFR","CIF"]',"300 KG","Bolsa 1kg / Balde 5kg","2009.89.50",15,'["INVIMA","ICA"]','["Bogotá (Aéreo)","Buenaventura"]',0,1,"Frozen Cargo",'["Food Service","Premium Industrial"]',"12 meses -18°C","Producto colombiano exclusivo. Brix 6-8°. Uso principal en cócteles y jugos.",'{"brix":"6-8°","acidez":"alta"}');
    ip.run("fruit-pulps","Pulpa de Borojó","Borojó Pulp","Pulpa Borojó Premium",'["Colombia"]',3.20,4.20,'["FOB","CFR","CIF"]',"200 KG","Bolsa 1kg / Balde 5kg","2009.89.60",15,'["ICA","INVIMA"]','["Buenaventura","Turbo"]',0,1,"Frozen Cargo",'["Premium Industrial","Food Service"]',"12 meses -18°C","Borojoa patinoi. Alto contenido energético y proteico. Demanda mercados naturales.",'{"proteina":"6g/100g","energia":"alta"}');
    ip.run("fruit-pulps","Pulpa de Fresa","Strawberry Pulp","Pulpa Fresa IQF",'["Colombia","Chile","Mexico"]',2.00,2.70,'["FOB","CFR","CIF"]',"1 MT","Bolsa 1kg / Balde 5kg","2009.89.70",15,'["HACCP","BRC","GlobalG.A.P."]','["Buenaventura","Callao","Manzanillo"]',0,1,"Frozen Cargo",'["Food Service","General B2B","Institutional"]',"18 meses -18°C","Variedades Chandler y Festival. Brix min 7°.",'{"brix":"min 7°","color":"rojo intenso"}');
    ip.run("fruit-pulps","Pulpa de Tamarindo","Tamarind Pulp","Pulpa Tamarindo",'["Colombia","India","Thailand"]',1.50,2.10,'["FOB","CFR","CIF"]',"1 MT","Bloque 1kg / Balde 5kg","2009.89.80",15,'["HACCP","Halal","Kosher"]','["Cartagena","Buenaventura"]',0,1,"Frozen Cargo",'["Food Service","General B2B"]',"18 meses -18°C","Tamarindus indica. Alta demanda industria de salsas y bebidas.",'{"acidez":"alta","solidos":"min 12%"}');
    ip.run("fruit-pulps","Pulpa de Piña","Pineapple Pulp","Pulpa Piña IQF",'["Colombia","Costa Rica","Brazil"]',0.80,1.20,'["FOB","CFR","CIF"]',"2 MT","Bolsa 1kg / Balde 5kg","2009.41.00",15,'["HACCP","USDA","Halal"]','["Buenaventura","Cartagena","Santos"]',0,1,"Frozen Cargo",'["Food Service","Institutional","General B2B"]',"18 meses -18°C","Variedades MD2 y Cayena Lisa. Brix min 12°.",'{"brix":"min 12°","varieties":"MD2, Cayena"}');
    ip.run("fruit-pulps","Pulpa de Mora","Mora Pulp (Andean Blackberry)","Pulpa Mora Colombia",'["Colombia"]',2.20,2.90,'["FOB","CFR","CIF"]',"300 KG","Bolsa 1kg / Balde 5kg","2009.89.90",15,'["ICA","INVIMA"]','["Bogotá (Aéreo)","Buenaventura"]',0,1,"Frozen Cargo",'["Food Service","Premium Industrial"]',"12 meses -18°C","Rubus glaucus. Producto andino exclusivo. Alto antioxidante.",'{"brix":"6-8°","anthocyanins":"alta"}');

    // ── Grains & Legumes ───────────────────────────────────────────────────────
    ip.run("grains-legumes","Soja GMO","Soybeans GMO","Soja en Grano GMO Brasil",'["Brazil","Argentina","Paraguay"]',350,390,'["FOB","CFR","CIF"]',"1000 MT","Granel / Big Bag 1MT","1201.90.00",27,'["MAPA","ABIOVE","CAS"]','["Santos","Paranaguá","Buenos Aires","Rosario"]',0,0,"Dry Cargo",'["General B2B","Institutional"]',"6 meses en silo seco","Proteína min 35%. Humedad max 14%. GMO. Embarque mínimo 1 contenedor.",'{"protein":"min 35%","moisture":"max 14%","gmostatus":"GMO","oil":"min 18%"}');
    ip.run("grains-legumes","Soja Non-GMO","Soybeans Non-GMO","Soja No-OGM Brasil/Argentina",'["Brazil","Argentina"]',380,425,'["FOB","CFR","CIF"]',"500 MT","Granel / Big Bag / Bolsa 50kg","1201.90.00",27,'["MAPA","IP Certificate","Non-GMO Verified"]','["Santos","Paranaguá","Buenos Aires"]',0,0,"Dry Cargo",'["Premium Industrial","Retail Distribution"]',"6 meses","IP Certified Non-GMO. Premium vs GMO approx +8-12%.",'{"protein":"min 36%","moisture":"max 13.5%","gmostatus":"Non-GMO IP","segregated":"sí"}');
    ip.run("grains-legumes","Maíz Amarillo","Yellow Corn","Maíz Amarillo No. 2 Brasil",'["Brazil","Argentina","USA","Paraguay"]',218,252,'["FOB","CFR","CIF"]',"1000 MT","Granel / Contenedor","1005.90.10",27,'["MAPA","USDA"]','["Santos","Paranaguá","Buenos Aires","New Orleans"]',0,0,"Dry Cargo",'["General B2B","Institutional"]',"3 meses seco","US No. 2 / CBOT standard. Humedad max 14.5%. Proteína min 8%.",'{"protein":"min 8%","moisture":"max 14.5%","grade":"US No.2"}');
    ip.run("grains-legumes","Arroz Blanco","White Rice","Arroz Blanco 5% India/Vietnam",'["India","Vietnam","Thailand","Pakistan"]',380,420,'["FOB","CFR","CIF"]',"100 MT","Saco 50kg / Big Bag","1006.30.10",27,'["HACCP","FSSAI","Halal"]','["Mundra","Kakinada","Ho Chi Minh","Bangkok"]',0,0,"Dry Cargo",'["General B2B","Institutional","Food Service"]',"12 meses en bodega seca","5% broken. Long grain. IR64 / IRRI-6 standard.",'{"broken":"5%","moisture":"max 14%","variety":"Long Grain"}');
    ip.run("grains-legumes","Arroz Parboiled","Parboiled Rice","Arroz Parboiled 100% Brasil",'["Brazil","India"]',390,432,'["FOB","CFR","CIF"]',"100 MT","Saco 50kg / Big Bag 1MT","1006.30.20",27,'["MAPA","SIF","HACCP","Halal"]','["Santos","Paranaguá","Mundra"]',0,0,"Dry Cargo",'["General B2B","Institutional","Food Service"]',"12 meses","Parboiled tipo II. Broken max 5%. Alta demanda Brasil, África, Oriente Medio.",'{"broken":"max 5%","moisture":"max 14%","type":"Parboiled II"}');
    ip.run("grains-legumes","Garbanzo Kabuli","Kabuli Chickpeas","Garbanzo Kabuli Argentina/Australia",'["Argentina","Australia","Canada","Turkey"]',700,750,'["FOB","CFR","CIF"]',"25 MT","Saco 50kg / Big Bag","0713.20.00",25,'["SENASA","DAFF","USDA","Halal","Kosher"]','["Buenos Aires","Port Adelaide","Montreal","Mersin"]',0,0,"Dry Cargo",'["General B2B","Food Service","Institutional"]',"12 meses seco","Calibre 8-9mm. Pureza min 98%. Humedad max 12%. Alta demanda Oriente Medio.",'{"caliber":"8-9mm","purity":"min 98%","moisture":"max 12%"}');
    ip.run("grains-legumes","Lenteja Roja","Red Lentils","Lenteja Roja Descascarada Canadá",'["Canada","Australia","Turkey"]',580,625,'["FOB","CFR","CIF"]',"25 MT","Saco 25kg / Big Bag","0713.40.00",25,'["CFIA","DAFF","Halal","Kosher"]','["Vancouver","Port Adelaide","Mersin"]',0,0,"Dry Cargo",'["General B2B","Food Service","Institutional"]',"18 meses seco","Split. Pureza min 99%. Humedad max 13%. Alta demanda Oriente Medio y Asia.",'{"type":"Split","purity":"min 99%","moisture":"max 13%"}');
    ip.run("grains-legumes","Frijol Negro","Black Beans","Frijol Negro Brasil/Bolivia",'["Brazil","Bolivia","Argentina"]',650,700,'["FOB","CFR","CIF"]',"25 MT","Saco 50kg / Big Bag","0713.33.90",25,'["MAPA","Halal"]','["Santos","Paranaguá","Buenos Aires"]',0,0,"Dry Cargo",'["General B2B","Food Service","Institutional"]',"12 meses","Humedad max 14%. Pureza min 97%. Broken max 5%.",'{"moisture":"max 14%","purity":"min 97%","broken":"max 5%"}');
    ip.run("grains-legumes","Frijol Rojo Kidney","Red Kidney Beans","Frijol Kidney América",'["Argentina","Bolivia","China","USA"]',680,730,'["FOB","CFR","CIF"]',"25 MT","Saco 50kg / Big Bag","0713.33.10",25,'["SENASA","Halal","Kosher"]','["Buenos Aires","Santos","Shanghai","New Orleans"]',0,0,"Dry Cargo",'["General B2B","Food Service","Retail Distribution"]',"12 meses","Light red o Dark red kidney. Pureza min 97%.",'{"type":"Light Red / Dark Red","purity":"min 97%"}');
    ip.run("grains-legumes","Frijol Pinto","Pinto Beans","Frijol Pinto USA/Argentina",'["USA","Argentina","Canada"]',620,668,'["FOB","CFR","CIF"]',"25 MT","Saco 50kg / Big Bag","0713.33.20",25,'["USDA","SENASA","Halal"]','["Portland","Seattle","Buenos Aires"]',0,0,"Dry Cargo",'["General B2B","Food Service"]',"12 meses","US No.1. Pureza min 98%.",'{"grade":"US No.1","purity":"min 98%"}');
    ip.run("grains-legumes","Garbanzo Verde Mung","Green Mung Beans","Frijol Mungo / Mung Bean",'["India","China","Myanmar","Australia"]',680,730,'["FOB","CFR","CIF"]',"25 MT","Saco 50kg / Big Bag","0713.31.00",25,'["FSSAI","Halal","Kosher"]','["Mundra","Kakinada","Shanghai","Melbourne"]',0,0,"Dry Cargo",'["General B2B","Food Service","Institutional"]',"18 meses","FAQ standard. Humedad max 13%.",'{"moisture":"max 13%","grade":"FAQ"}');

    // ── Sugar & Oils ───────────────────────────────────────────────────────────
    ip.run("sugar-oils","Azúcar IC-45","IC45 Sugar","Azúcar Blanco IC-45 Brasil",'["Brazil"]',380,420,'["FOB","CFR","CIF"]',"1000 MT","Bolsa PP 50kg / Big Bag / Granel","1701.99.00",27,'["MAPA","ISO","Halal","Kosher"]','["Santos","Paranaguá","Maceió"]',0,0,"Dry Cargo",'["General B2B","Food Service","Institutional"]',"24 meses seco","ICUMSA 45. Polarización min 99.8°S. Humedad max 0.04%.",'{"icumsa":"45","polarization":"min 99.8°S","moisture":"max 0.04%"}');
    ip.run("sugar-oils","Aceite de Soja","Soybean Oil","Aceite de Soja Degomado Brasil",'["Brazil","Argentina"]',850,920,'["FOB","CFR","CIF"]',"100 MT","IBC 1000L / Flexitank / Granel cisterna","1507.90.00",20,'["MAPA","ANVISA","Halal","Kosher"]','["Santos","Paranaguá","Buenos Aires"]',0,0,"ISO Tank",'["General B2B","Food Service","Institutional"]',"12 meses","Degomado. FFA max 0.1%. Humedad max 0.05%. Principal sustituto aceite palm.",'{"ffa":"max 0.1%","moisture":"max 0.05%","peroxide":"max 2"}');
    ip.run("sugar-oils","Aceite de Palma","Palm Oil","Aceite de Palma RBD Colombia/Malaysia",'["Colombia","Malaysia","Indonesia"]',780,850,'["FOB","CFR","CIF"]',"100 MT","IBC 1000L / Flexitank / Cisterna","1511.90.00",20,'["Halal","RSPO","ISO"]','["Buenaventura","Port Klang","Belawan"]',0,0,"ISO Tank",'["General B2B","Food Service","Institutional"]',"18 meses","RBD (Refined Bleached Deodorized). FFA max 0.1%. RSPO disponible.",'{"grade":"RBD","ffa":"max 0.1%","iodine":"50-55"}');
    ip.run("sugar-oils","Aceite de Girasol","Sunflower Oil","Aceite Girasol Refinado Argentina",'["Argentina","Ukraine","Russia"]',820,890,'["FOB","CFR","CIF"]',"100 MT","IBC / Flexitank","1512.19.00",20,'["SENASA","Halal","HACCP"]','["Buenos Aires","Rosario","Odessa"]',0,0,"ISO Tank",'["General B2B","Food Service"]',"12 meses","Alto oleico o estándar. FFA max 0.2%.",'{"type":"Alto Oleico / Estándar","ffa":"max 0.2%"}');

    // ── Coconut Products ───────────────────────────────────────────────────────
    ip.run("coconut-products","Agua de Coco","Coconut Water","Agua de Coco Natural Brasil",'["Brazil","Philippines","Thailand"]',1.20,1.65,'["FOB","CFR","CIF"]',"500 L","Caja 330ml×24 / Bag-in-box 10L / Granel","2202.99.00",null,'["MAPA","ANVISA","HACCP","Organic","Halal"]','["Santos","Recife","Manila","Bangkok"]',1,0,"Refrigerated Cargo",'["Retail Distribution","Food Service","General B2B"]',"12 meses aséptico","Sin azúcar añadida. HPP o aséptico. Alta demanda mercados fitness.",'{"sugar":"natural only","processing":"HPP / Aseptic"}');
    ip.run("coconut-products","Leche de Coco","Coconut Milk","Leche de Coco Premium",'["Philippines","Thailand","Malaysia"]',1.80,2.30,'["FOB","CFR","CIF"]',"500 L","Lata 400ml / Tetra Pak 1L","2106.90.10",null,'["HACCP","Halal","Kosher","BRC"]','["Manila","Bangkok","Port Klang"]',0,0,"Dry Cargo",'["Food Service","Retail Distribution","Institutional"]',"24 meses","Grasa mínima 17% (full fat) o 7% (light). Producción Thai Premium.",'{"fat":"17% full fat / 7% light","coconut_extract":"min 50%"}');
    ip.run("coconut-products","Aceite de Coco VCO","Coconut Oil VCO","Aceite de Coco Virgen Prensado en Frío",'["Philippines","Sri Lanka","Thailand"]',2.20,2.80,'["FOB","CFR","CIF"]',"500 KG","Bidón 25kg / IBC / Saco 50kg","1513.11.00",null,'["Organic","Halal","Kosher","USDA Organic"]','["Manila","Colombo","Bangkok"]',0,0,"Dry Cargo",'["Premium Industrial","Retail Distribution"]',"24 meses","VCO (Virgin Coconut Oil) cold-pressed. FFA max 0.5%.",'{"type":"VCO cold-pressed","ffa":"max 0.5%","lauric":"min 49%"}');
    ip.run("coconut-products","Harina de Coco","Coconut Flour","Harina de Coco Deshidratada",'["Philippines","Sri Lanka","India"]',1.40,1.90,'["FOB","CFR","CIF"]',"500 KG","Saco 25kg / Big Bag","1106.20.00",null,'["Organic","Halal","Gluten-Free","HACCP"]','["Manila","Colombo","Mundra"]',0,0,"Dry Cargo",'["Food Service","Retail Distribution","Premium Industrial"]',"18 meses","Humedad max 12%. Gluten-free certificado. Demanda mercados paleo y keto.",'{"moisture":"max 12%","fiber":"min 38%","fat":"max 12%"}');
    ip.run("coconut-products","Coco Deshidratado","Desiccated Coconut","Coco Rallado Deshidratado",'["Philippines","Sri Lanka","Malaysia"]',1.20,1.65,'["FOB","CFR","CIF"]',"500 KG","Saco 25kg / Big Bag","0804.99.00",null,'["HACCP","Halal","Kosher","BRC"]','["Manila","Colombo","Port Klang"]',0,0,"Dry Cargo",'["Food Service","General B2B","Institutional"]',"12 meses","Medium, Fine, Long Thread. Humedad max 3%.",'{"cuts":"Medium/Fine/Long Thread","moisture":"max 3%"}');

    // ── Beef ──────────────────────────────────────────────────────────────────
    ip.run("meat-beef","Cortes de Res Congelados","Frozen Beef Cuts","Cortes Bovinos Congelados Brasil/Uruguay",'["Brazil","Uruguay","Argentina"]',5.10,6.30,'["FOB","CFR","CIF"]',"5 MT","Cartón Cryovac 25-30kg","0202.30.00",25,'["MAPA","INAC","SENASA","Halal","SIF"]','["Santos","Montevideo","Buenos Aires","Fortaleza"]',0,1,"Frozen Cargo",'["General B2B","Food Service","Institutional"]',"24 meses -18°C","Cortes disponibles: Chuck, Brisket, Shin, Topside, Silverside, Rump. Halal disponible.",'{"temp":"-18°C","packaging":"Cryovac","halal":"disponible"}');
    ip.run("meat-beef","Carne Halal Bovino","Halal Beef","Carne Bovina Halal Uruguay/Brasil",'["Uruguay","Brazil"]',5.60,6.90,'["FOB","CFR","CIF","DDP"]',"5 MT","Cartón Cryovac / Vacuum","0202.30.00",25,'["Halal Internacional","MAPA","INAC","SIF"]','["Montevideo","Santos","Paranaguá"]',0,1,"Frozen Cargo",'["General B2B","Institutional","Food Service"]',"24 meses -18°C","Certificación Halal verificada. Alta demanda Oriente Medio, Sudeste Asiático.",'{"certification":"Halal Internacional","halal_slaughter":"sí"}');
    ip.run("meat-beef","Carcasa Bovina","Beef Carcass","Carcasa Bovina Entera Halal",'["Uruguay","Brazil","Argentina"]',4.20,5.30,'["FOB","CFR","CIF"]',"10 MT","Colgado / Caja","0201.20.00",25,'["MAPA","INAC","Halal","SENASA"]','["Montevideo","Buenos Aires","Santos"]',0,1,"Frozen Cargo",'["General B2B","Institutional"]',"18 meses -18°C","Carcasas enteras o medias. Peso promedio 200-280 kg. Clasificación EUROP.",'{"weight":"200-280kg","classification":"EUROP"}');

    // ── Lamb & Mutton ─────────────────────────────────────────────────────────
    ip.run("meat-lamb","Cortes de Cordero Congelado","Frozen Lamb Cuts","Cortes Ovinos Congelados Australia/NZ",'["Australia","New Zealand","Uruguay"]',6.20,7.60,'["FOB","CFR","CIF","DDP"]',"2 MT","Cartón Vacuum 20-25kg","0204.43.00",25,'["DAFF","MPI","INAC","Halal","Kosher"]','["Melbourne","Auckland","Montevideo","Fremantle"]',0,1,"Frozen Cargo",'["Premium Industrial","General B2B","Food Service"]',"24 meses -18°C","Leg, Shoulder, Rack, Loin. Halal y Kosher disponibles. Alta demanda Oriente Medio.",'{"cuts":"Leg, Shoulder, Rack, Loin, Shank","halal":"disponible","kosher":"disponible"}');
    ip.run("meat-lamb","Cordero Entero Congelado","Frozen Whole Lamb","Cordero Entero / Carcasa Ovina",'["Australia","New Zealand","Uruguay"]',5.80,7.20,'["FOB","CFR","CIF"]',"2 MT","Individual por pieza / Caja","0204.41.00",25,'["DAFF","MPI","INAC","Halal"]','["Melbourne","Auckland","Montevideo"]',0,1,"Frozen Cargo",'["General B2B","Institutional","Food Service"]',"24 meses -18°C","Peso 18-26 kg. Ideal para mercados Halal del Oriente Medio.",'{"weight":"18-26kg","presentation":"carcasa entera / media carcasa"}');
    ip.run("meat-lamb","Cordero Vivo Exportación","Live Sheep Export","Ovejas y Corderos Exportación en Pie",'["Australia","Brazil","Uruguay"]',5.20,null,'["FOB"]',"500 cabezas","En pie / Transporte Vivo","0104.10.00",null,'["DAFF","MAPA","INAC","SENASA"]','["Portland (AU)","Santos","Montevideo"]',0,0,"Live Animals",'["General B2B","Institutional"]',"Entrega inmediata","Precio por KG peso vivo. Sujeto a cuarentena y cert. veterinario.",'{"price_basis":"KG peso vivo","quarantine":"requerida","vet_cert":"MAPA/SENASA/INAC"}');

    // ── Pork ──────────────────────────────────────────────────────────────────
    ip.run("meat-pork","Cortes de Cerdo Congelados","Frozen Pork Cuts","Cortes Porcinos Brasil/USA",'["Brazil","USA","Spain"]',3.20,4.10,'["FOB","CFR","CIF"]',"5 MT","Cartón Master 25-30kg","0203.29.00",25,'["MAPA","USDA","HACCP","Halal"]','["Santos","Paranaguá","New Orleans","Barcelona"]',0,1,"Frozen Cargo",'["General B2B","Food Service","Institutional"]',"24 meses -18°C","Boston Butt, Ham, Belly, Shoulder, Ribs. Halal disponible.",'{"cuts":"Boston Butt, Ham, Belly, Shoulder, Ribs","halal":"disponible"}');

    // ── Poultry ───────────────────────────────────────────────────────────────
    ip.run("meat-poultry","Pollo Entero Congelado","Whole Frozen Chicken","Pollo Entero Congelado Brasil",'["Brazil","USA","Poland"]',1.35,1.72,'["FOB","CFR","CIF","DDP"]',"10 MT","Cartón 10-12kg / Master 20kg","0207.12.00",25,'["MAPA","SIF","USDA","Halal","Kosher"]','["Santos","Paranaguá","Fortaleza","New Orleans"]',0,1,"Frozen Cargo",'["General B2B","Institutional","Food Service"]',"24 meses -18°C","Clasificación A. Peso 1.2-2.2 kg. Halal disponible. Brasil principal exportador mundial.",'{"weight":"1.2-2.2kg","halal":"disponible","grade":"A"}');
    ip.run("meat-poultry","Patas de Pollo","Chicken Paws","Patas de Pollo Congeladas Brasil",'["Brazil","USA"]',1.10,1.45,'["FOB","CFR","CIF","DDP"]',"10 MT","Cartón 15kg / Master 20kg","0207.14.91",25,'["MAPA","SIF","USDA","GACC"]','["Santos","Paranaguá","New Orleans"]',0,1,"Frozen Cargo",'["General B2B","Institutional"]',"24 meses -18°C","Alta demanda China. GACC registrado. Clean paws.",'{"clean":"sí","gacc":"registrado","main_market":"China"}');
    ip.run("meat-poultry","Pechuga de Pollo","Chicken Breast","Pechuga Pollo IQF Congelada",'["Brazil","Poland","Ukraine"]',2.80,3.50,'["FOB","CFR","CIF"]',"5 MT","Bolsa IQF 10kg / Cartón","0207.14.10",25,'["MAPA","SIF","HACCP","Halal"]','["Santos","Paranaguá","Gdańsk"]',0,1,"Frozen Cargo",'["General B2B","Food Service","Institutional"]',"24 meses -18°C","Sin hueso, sin piel. IQF individual. Peso unitario 150-250g.",'{"boneless":"sí","skinless":"sí","weight":"150-250g/pieza"}');
    ip.run("meat-poultry","Cuartos Traseros","Leg Quarters","Leg Quarters Pollo Brasil/USA",'["Brazil","USA"]',1.40,1.80,'["FOB","CFR","CIF","DDP"]',"10 MT","Cartón Master 20kg","0207.14.60",25,'["MAPA","SIF","USDA","Halal","GACC"]','["Santos","Paranaguá","New Orleans"]',0,1,"Frozen Cargo",'["General B2B","Institutional"]',"24 meses -18°C","Con hueso. Alta demanda Cuba, Angola, Georgia.",'{"bone":"con hueso","halal":"disponible","gacc":"registrado"}');
    ip.run("meat-poultry","Alas de Pollo","Chicken Wings","Alas de Pollo Congeladas",'["Brazil","USA"]',2.20,2.80,'["FOB","CFR","CIF"]',"5 MT","Cartón 10-15kg","0207.14.70",25,'["MAPA","SIF","USDA","Halal"]','["Santos","Paranaguá","New Orleans"]',0,1,"Frozen Cargo",'["General B2B","Food Service","Retail Distribution"]',"24 meses -18°C","Mid-joint o completa. Alta demanda EE.UU., Vietnam.",'{"type":"mid-joint / complete","halal":"disponible"}');

    // ── Canned Products ───────────────────────────────────────────────────────
    ip.run("canned-products","Corned Beef Enlatado","Canned Corned Beef","Corned Beef Halal Brasil/Dinamarca",'["Brazil","Denmark","Argentina"]',3.80,4.60,'["FOB","CFR","CIF","DDP"]',"500 cajas","Lata 340g×12 / Lata 2.72kg×6","1602.50.31",20,'["MAPA","SIF","Halal","HACCP","BRC"]','["Santos","Copenhagen","Buenos Aires"]',0,0,"Dry Cargo",'["General B2B","Institutional","Food Service"]',"36 meses","Min 90% carne bovina. Halal disponible. Alta demanda África y Oriente Medio.",'{"beef_pct":"min 90%","can_sizes":"340g, 2.72kg","halal":"disponible"}');
    ip.run("canned-products","Pollo en Lata","Canned Chicken","Pollo Enlatado en Agua/Caldo",'["Brazil","Thailand","China"]',2.50,3.20,'["FOB","CFR","CIF"]',"500 cajas","Lata 400g×12 / Lata 1.36kg×6","1602.32.11",20,'["MAPA","HACCP","Halal","BRC"]','["Santos","Bangkok","Shanghai"]',0,0,"Dry Cargo",'["General B2B","Institutional","Food Service"]',"36 meses","Pechuga en agua o caldo. Halal disponible.",'{"presentation":"Agua / Caldo","halal":"disponible"}');

    // ── Live Animals ──────────────────────────────────────────────────────────
    ip.run("live-animals","Ovinos Dorper (Brasil)","Dorper Sheep (Brazil)","Ovinos Dorper Exportación Brasil",'["Brazil"]',5.20,null,'["FOB"]',"500 cabezas","En pie — Transporte marítimo especial","0104.10.10",null,'["MAPA","SIF","Halal","Zoosanitario"]','["Santos","Vitória","Fortaleza"]',0,0,"Live Animals",'["General B2B","Institutional"]',"Entrega según cuarentena","Peso vivo 38-55 kg. Cuarentena 30-45 días. Cert. SGS + zoosanitario MAPA requerido.",'{"weight_range":"38-55 kg/cabeza","quarantine":"30-45 días","gender":"mixto/hembras/machos"}');
    ip.run("live-animals","Ovinos Santa Inês (Brasil)","Santa Inês Sheep (Brazil)","Ovinos Santa Inês Brasil",'["Brazil"]',4.80,null,'["FOB"]',"500 cabezas","En pie — Transporte marítimo","0104.10.10",null,'["MAPA","Zoosanitario","SGS"]','["Santos","Fortaleza","Recife"]',0,0,"Live Animals",'["General B2B","Institutional"]',"Según cuarentena","Raza rústica. Peso 35-50 kg. Alta resistencia. No requiere esquila.",'{"weight_range":"35-50 kg","breed_type":"rústica","wool":"no requiere esquila"}');
    ip.run("live-animals","Bovinos Nelore (Brasil)","Nelore Cattle (Brazil)","Ganado Bovino Nelore Brasil",'["Brazil"]',3.20,null,'["FOB"]',"100 cabezas","En pie — Transporte marítimo especial","0102.29.00",null,'["MAPA","ADAPEC","Halal","SGS"]','["Santos","Vitória","Belem","Fortaleza"]',0,0,"Live Animals",'["General B2B","Institutional"]',"Según cuarentena","Peso vivo 350-500 kg. Cuarentena 21-45 días. Certificación MAPA requerida.",'{"weight_range":"350-500 kg/cabeza","breed_notes":"Zebu adaptado trópico"}');
    ip.run("live-animals","Ovinos Dorper (Australia)","Dorper Sheep (Australia)","Ovinos Dorper Premium Australia",'["Australia"]',5.80,null,'["FOB"]',"1000 cabezas","En pie — Livestock Vessel","0104.10.10",null,'["DAFF","Australian Livestock Export","Halal"]','["Portland (VIC)","Fremantle"]',0,0,"Live Animals",'["Premium Industrial","General B2B"]',"Según protocolo DAFF","Estándares ESCAS aplicados. Peso 40-60 kg. Alta calidad genética.",'{"weight_range":"40-60 kg","escas":"aplicado","genetic_quality":"superior"}');
  })();

  // ── Breed seed ──────────────────────────────────────────────────────────────────
  const breedCount = db.prepare("SELECT COUNT(*) AS c FROM pc_breeds").get().c;
  if (breedCount > 0) return;

  const ib = db.prepare(
    "INSERT INTO pc_breeds (species, name, name_en, origin_countries, avg_weight_kg, weight_range, cargo_type, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );

  db.transaction(() => {
    // SHEEP
    ib.run("SHEEP","Dorper","Dorper",'["Brazil","South Africa","Australia","New Zealand"]',47,"38-55 kg","Live Animals","Raza de doble propósito. Alta tasa de crecimiento. Sin necesidad de esquila.");
    ib.run("SHEEP","White Dorper","White Dorper",'["Brazil","South Africa"]',44,"36-52 kg","Live Animals","Variante blanca del Dorper. Excelente rendimiento cárnico.");
    ib.run("SHEEP","Santa Inês","Santa Inês",'["Brazil"]',42,"35-50 kg","Live Animals","Raza brasileña rústica. Resistente a calor. Sin esquila.");
    ib.run("SHEEP","Texel","Texel",'["Brazil","Uruguay","Argentina","Netherlands"]',80,"60-100 kg","Live Animals","Alta musculatura. Carne magra de calidad. Excelente para cruzamiento.");
    ib.run("SHEEP","Merino","Merino",'["Australia","New Zealand","Uruguay","Argentina","South Africa"]',65,"50-80 kg","Live Animals","Doble propósito lana/carne. Alta calidad de fibra.");
    ib.run("SHEEP","Corriedale","Corriedale",'["Uruguay","Argentina","New Zealand"]',70,"55-85 kg","Live Animals","Doble propósito. Alta producción lana y carne.");
    ib.run("SHEEP","Suffolk","Suffolk",'["Australia","New Zealand","USA"]',90,"70-110 kg","Live Animals","Alta tasa de crecimiento. Excelente conversión alimentaria.");
    ib.run("SHEEP","Hampshire Down","Hampshire Down",'["Australia","New Zealand"]',85,"65-100 kg","Live Animals","Buena producción cárnica. Temperamento dócil.");
    ib.run("SHEEP","Dohne Merino","Dohne Merino",'["South Africa","Australia"]',72,"55-90 kg","Live Animals","Cruza Merino x German Mutton Merino. Doble propósito mejorado.");
    ib.run("SHEEP","Île-de-France","Île-de-France",'["Brazil","France"]',95,"75-115 kg","Live Animals","Alta producción cárnica. Buen rendimiento en canal.");
    // GOATS
    ib.run("GOATS","Boer","Boer",'["South Africa","Australia","Brazil","New Zealand"]',95,"70-120 kg","Live Animals","Principal raza cárnica caprina del mundo. Rápido crecimiento.");
    ib.run("GOATS","Anglo Nubian","Anglo Nubian",'["Brazil","South Africa","USA"]',65,"50-80 kg","Live Animals","Doble propósito leche/carne. Orejas largas características.");
    ib.run("GOATS","Saanen","Saanen",'["Brazil","Chile","Switzerland"]',70,"55-85 kg","Live Animals","Alta producción láctea. Carne de calidad.");
    ib.run("GOATS","Kalahari Red","Kalahari Red",'["South Africa","Australia"]',80,"65-100 kg","Live Animals","Excelente adaptación a climas áridos. Alta producción cárnica.");
    // CATTLE
    ib.run("CATTLE","Nelore","Nelore",'["Brazil"]',450,"350-550 kg","Live Animals","Raza Zebu dominante en Brasil. Resistente a calor y parásitos.");
    ib.run("CATTLE","Angus","Aberdeen Angus",'["Brazil","Uruguay","Argentina","USA","Australia"]',520,"400-650 kg","Live Animals","Carne premium marmorizada. Alta demanda mercados premium.");
    ib.run("CATTLE","Brahman","Brahman",'["Brazil","Colombia","USA","Australia"]',480,"380-580 kg","Live Animals","Adaptado a zonas tropicales. Alta resistencia calor y humedad.");
    ib.run("CATTLE","Brangus","Brangus",'["Brazil","Argentina","USA"]',500,"400-600 kg","Live Animals","Cruza Brahman×Angus. Adaptación tropical con calidad cárnica.");
    ib.run("CATTLE","Hereford","Hereford",'["Uruguay","Argentina","Brazil","Australia"]',550,"430-680 kg","Live Animals","Excelente producción cárnica. Alta eficiencia alimentaria.");
    ib.run("CATTLE","Braford","Braford",'["Brazil","Australia"]',480,"380-580 kg","Live Animals","Cruza Brahman×Hereford. Rusticidad y calidad cárnica combinadas.");
    ib.run("CATTLE","Gyr","Gyr",'["Brazil"]',420,"330-520 kg","Live Animals","Zebu de alta producción láctea. Base para cruza Girolando.");
    ib.run("CATTLE","Girolando","Girolando",'["Brazil"]',440,"350-540 kg","Live Animals","Cruza Gyr×Holstein. Ideal zonas tropicales. Doble propósito.");
  })();

  console.log("✓ Price Center seed completed");
}

function generateBootstrapPassword() {
  return require("crypto").randomBytes(16).toString("base64url");
}

function seedUsers() {
  const count = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
  if (count > 0) return;

  // GOS-31 · `NODE_ENV` se compara NORMALIZADO, como en los otros siete sitios.
  //
  // Esta línea era la única del sistema que comparaba sin pasar a minúsculas.
  // Con `NODE_ENV=Production` —que es como lo escribe medio mundo— el servidor
  // arrancaba en modo producción y esta siembra creía que NO lo era:
  //
  //   · no exigía SEED_ADMIN_PASSWORD
  //   · generaba la contraseña del super administrador al azar
  //   · y no la imprimía nunca, solo avisaba de que la había generado
  //
  // Instalación nueva sin acceso de administrador, reparable solo a mano en la
  // base. Y la mayúscula no es un error raro: es la diferencia entre que el
  // sistema arranque seguro o inservible, decidida por una letra.
  const isProduction = (process.env.NODE_ENV || "").toLowerCase() === "production";
  if (isProduction && !process.env.SEED_ADMIN_PASSWORD) {
    throw new Error("SEED_ADMIN_PASSWORD is required for an empty production database");
  }

  const isGenerated = !process.env.SEED_ADMIN_PASSWORD;
  const bootstrapPassword = process.env.SEED_ADMIN_PASSWORD || generateBootstrapPassword();
  if (isGenerated) {
    console.warn("[DB] Development bootstrap password generated. Set SEED_ADMIN_PASSWORD before production use.");
  }

  // ─── GOS-259 · LAS SIETE CUENTAS CON CONTRASEÑA IRRECUPERABLE ─────────────
  //
  // `seedPassword` se genera acá, se comparte entre SIETE usuarios y NO se
  // imprime, no se guarda y no se devuelve a nadie. Las siete quedan activas y
  // con rol real: cinco agentes comerciales, el departamento jurídico y el
  // financiero.
  //
  // No es una fuga —son 16 bytes al azar, nadie las adivina—. Es otra cosa:
  // siete cuentas que EXISTEN, están ACTIVAS, tienen rol, y nadie puede entrar
  // a ellas. En una instalación nueva eso es trabajo del primer día que nadie
  // sabe que tiene pendiente.
  //
  // LO QUE NO HAGO, Y POR QUÉ
  //
  // El expediente de migración (7.4) dice que hay que decidir entre limpiarlas
  // o restablecerlas. Es decisión del dueño, no mía: `juridico` y
  // `contabilidad` son cuentas de ÁREA que la empresa probablemente quiere, y
  // los cinco agentes son los usuarios que el sistema tiene hoy. Borrarlas o
  // desactivarlas por mi cuenta sería decidir quién trabaja mañana.
  //
  // Tampoco imprimo la contraseña: una contraseña compartida por siete cuentas
  // en el registro de arranque es peor que una irrecuperable.
  //
  // LO QUE SÍ HAGO: decirlo, fuerte y con la cuenta exacta, en el único momento
  // en que es verdad y es accionable —cuando la siembra corre, o sea en una
  // base vacía—. Un aviso en el arranque es el mismo trato que ya recibe el
  // volumen de datos sin montar y las filas sin empresa.
  const seedPassword = generateBootstrapPassword();

  const users = [
    { username: "agent.rodriguez", password: seedPassword,      role: "AGENTE",       name: "Carlos Rodríguez",         email: "c.rodriguez@glvservicesexp.com",    department: "Comercial", position: "Agente Internacional Sr." },
    { username: "agent.silva",     password: seedPassword,      role: "AGENTE",       name: "Ana Silva",                email: "a.silva@glvservicesexp.com",        department: "Comercial", position: "Agente Internacional" },
    { username: "agent.park",      password: seedPassword,      role: "AGENTE",       name: "Ji-hoon Park",             email: "j.park@glvservicesexp.com",         department: "Comercial", position: "Agente Asia-Pacífico" },
    { username: "agent.osei",      password: seedPassword,      role: "AGENTE",       name: "Kwame Osei",               email: "k.osei@glvservicesexp.com",         department: "Comercial", position: "Agente Región África" },
    { username: "agent.lima",      password: seedPassword,      role: "AGENTE",       name: "Valentina Lima",           email: "v.lima@glvservicesexp.com",         department: "Comercial", position: "Agente LATAM" },
    { username: "mvalencia",       password: bootstrapPassword, role: "SUPER_ADMIN",  name: "Misael Valencia Barahona", email: "mvalencia@glvglobalfoodservices.com", department: "Dirección", position: "CEO / Super Admin", first_login: isGenerated ? 1 : 0 },
    { username: "juridico",        password: seedPassword,      role: "COMPLIANCE",   name: "Departamento Jurídico",    email: "juridico@glvservicesexp.com",       department: "Legal" },
    { username: "contabilidad",    password: seedPassword,      role: "ACCOUNTING",   name: "Departamento Financiero",  email: "contabilidad@glvservicesexp.com",   department: "Finanzas" },
  ];

  const insert = db.prepare(
    "INSERT INTO users (username, password, role, name, email, department, position, first_login, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)"
  );

  const seedAll = db.transaction(() => {
    for (const u of users) {
      const hash = bcrypt.hashSync(u.password, 10);
      insert.run(u.username, hash, u.role, u.name, u.email, u.department || null, u.position || null, u.first_login !== undefined ? u.first_login : 1);
    }
  });
  seedAll();

  // GOS-259 · El aviso, con la cuenta exacta y qué hacer.
  const irrecuperables = users.filter(u => u.password === seedPassword);
  console.warn(`[DB] GOS-259 · ATENCIÓN: se sembraron ${irrecuperables.length} cuentas ` +
    `ACTIVAS con una contraseña aleatoria que NO se imprime y nadie puede recuperar: ` +
    irrecuperables.map(u => `${u.username} (${u.role})`).join(", ") + ".");
  console.warn(`[DB] GOS-259 · ACCIÓN: antes de operar, un administrador tiene que ` +
    `restablecerle la contraseña a cada una, o desactivar las que no se vayan a usar. ` +
    `Hasta entonces existen, aparecen en las listas y nadie puede entrar a ellas.`);

  // Seed sample documents
  const seedDocs = db.prepare(`
    INSERT OR IGNORE INTO documents
      (id, type, status, client, agent, date, destination, product, headcount, avg_weight, price_per_kg, origin, total_value, parent_id, product_category)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const seedAudit = db.prepare(
    "INSERT INTO audit_log (ts, username, action, doc_id, ip) VALUES (?, ?, ?, ?, ?)"
  );

  db.transaction(() => {
    seedDocs.run("SCO-GLV-2026-001","SCO","Emitido","Al-Masraf Trading LLC","agent.rodriguez","2026-04-10","UAE","Ovinos (Animales Vivos)",70000,45,5.70,"Brazil",17955000,null,"LIVE_ANIMALS");
    seedDocs.run("FCO-GLV-2026-001","FCO","Firmado","Al-Masraf Trading LLC","agent.rodriguez","2026-04-18","UAE","Ovinos (Animales Vivos)",70000,45,5.70,"Brazil",17955000,"SCO-GLV-2026-001","LIVE_ANIMALS");
    seedDocs.run("SCO-GLV-2026-002","SCO","Emitido","Global Grain Partners","agent.silva","2026-04-22","Saudi Arabia (East)","Soja en Grano",null,null,null,"Brazil",3200000,null,"COMMODITIES");
    seedDocs.run("SPA-GLV-2026-001","SPA","Activo","Al-Masraf Trading LLC","mvalencia","2026-05-01","UAE","Ovinos (Animales Vivos)",70000,45,5.70,"Brazil",17955000,"FCO-GLV-2026-001","LIVE_ANIMALS");

    seedAudit.run("2026-04-10 09:15","agent.rodriguez","SCO generado","SCO-GLV-2026-001","186.84.12.44");
    seedAudit.run("2026-04-18 14:32","agent.rodriguez","FCO generado","FCO-GLV-2026-001","186.84.12.44");
    seedAudit.run("2026-04-22 11:08","agent.silva","SCO generado","SCO-GLV-2026-002","200.21.88.10");
    seedAudit.run("2026-05-01 16:45","mvalencia","SPA generado","SPA-GLV-2026-001","192.168.1.5");
  })();
}

seedUsers();

// ─── GOS-419 · EL AVISO DE LAS SIETE CUENTAS, EN CADA ARRANQUE ───────────────
//
// EL DEFECTO, y es de los avisos, no del código: el aviso de GOS-259 sonaba
// DENTRO de `seedUsers()`, o sea una sola vez, en el primer arranque de una base
// vacía. Si nadie estaba mirando el registro en ese minuto —y en una instalación
// nueva nadie lo está— la advertencia se perdía para siempre, y las cuentas
// seguían ahí: activas, con rol, y sin que nadie pueda entrar a ellas.
//
// Un aviso que suena una sola vez, en el momento en que nadie mira, es casi lo
// mismo que no tenerlo. Ahora se comprueba en CADA arranque.
//
// POR QUÉ SE PREGUNTA POR NOMBRE Y NO POR UNA CONDICIÓN GENERAL
//
// «Cuenta activa que nunca entró y nunca cambió su contraseña» describe también
// a un usuario recién creado que todavía no ha entrado, que es lo NORMAL. Un
// aviso que suena en operación normal se ignora en una semana, y entonces no
// avisa de nada. Los siete nombres ya están escritos arriba, así que se
// pregunta por ellos: sin almacenamiento nuevo y sin falsos positivos.
//
// SE CALLA SOLO. En cuanto a una cuenta le restablecen la contraseña
// —`password_changed`— o alguien entra con ella —`last_login`—, deja de contar.
// Cuando no queda ninguna, no imprime nada.
//
// LO QUE SIGUE SIN HACER, y es decisión del dueño: NO las desactiva ni las
// borra. `juridico` y `contabilidad` son cuentas de ÁREA que la empresa
// probablemente quiere, y los cinco agentes son los usuarios de hoy.
// Desactivarlas por mi cuenta sería decidir quién trabaja mañana.
function avisarCuentasSinDueno() {
  const NOMBRES = ["agent.rodriguez", "agent.silva", "agent.park", "agent.osei",
                   "agent.lima", "juridico", "contabilidad"];
  try {
    const marcas = NOMBRES.map(() => "?").join(",");
    const pendientes = db.prepare(
      `SELECT username, role FROM users
        WHERE username IN (${marcas})
          AND active = 1
          AND COALESCE(password_changed, 0) = 0
          AND last_login IS NULL
        ORDER BY username`).all(...NOMBRES);
    if (pendientes.length === 0) return;
    console.warn(`[DB] GOS-259 · ATENCIÓN: ${pendientes.length} cuenta(s) ACTIVAS ` +
      `con la contraseña de siembra, que NO se imprime y nadie puede recuperar: ` +
      pendientes.map(u => `${u.username} (${u.role})`).join(", ") + ".");
    console.warn(`[DB] GOS-259 · ACCIÓN: un administrador tiene que restablecerle la ` +
      `contraseña a cada una, o desactivar las que no se vayan a usar. Hasta entonces ` +
      `existen, aparecen en las listas y nadie puede entrar a ellas. Este aviso ` +
      `desaparece solo cuando ya no quede ninguna.`);
  } catch (err) {
    // Si la consulta falla —una columna que no se agregó, por ejemplo— se dice.
    // Un aviso que se cae en silencio deja de avisar sin que nadie lo note, que
    // es el mismo defecto que este cambio vino a cerrar.
    console.warn(`[DB] GOS-259 · no se pudo comprobar el estado de las cuentas ` +
      `sembradas: ${err.message}`);
  }
}
// La LLAMADA no va aqui: `last_login` se agrega mas abajo --linea ~3079-- y en
// este punto la consulta falla con «no such column». Lo dijo el manejador de
// error en el primer intento, que para eso esta: un aviso que se cae en
// silencio deja de avisar sin que nadie lo note.
seedPriceCenter();
seedGos06Catalogs();

// ─── Commercial Engine tables ─────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS commercial_price_matrix (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id           INTEGER REFERENCES pc_products(id),
    product_code         TEXT,
    origin_country       TEXT    NOT NULL,
    destination_country  TEXT    NOT NULL,
    incoterm             TEXT    NOT NULL DEFAULT 'CIF',
    currency             TEXT    NOT NULL DEFAULT 'USD',
    unit                 TEXT    NOT NULL DEFAULT 'kg',
    base_cost            REAL    NOT NULL,
    freight_cost         REAL    NOT NULL DEFAULT 0,
    insurance_cost       REAL    NOT NULL DEFAULT 0,
    operational_cost     REAL    NOT NULL DEFAULT 0,
    target_margin        REAL    NOT NULL DEFAULT 0.15,
    min_authorized_price REAL    NOT NULL,
    sale_price           REAL    NOT NULL,
    valid_from           TEXT    NOT NULL,
    valid_until          TEXT,
    status               TEXT    NOT NULL DEFAULT 'ACTIVE',
    created_by           TEXT,
    created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cpm_route ON commercial_price_matrix(origin_country, destination_country, incoterm);
  CREATE INDEX IF NOT EXISTS idx_cpm_product ON commercial_price_matrix(product_id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS commercial_rules (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id        INTEGER REFERENCES pc_products(id),
    product_code      TEXT,
    origin_country    TEXT,
    destination_country TEXT,
    incoterm          TEXT,
    min_volume        REAL,
    min_volume_unit   TEXT    NOT NULL DEFAULT 'kg',
    currency          TEXT    NOT NULL DEFAULT 'USD',
    min_price_floor   REAL,
    max_discount_pct  REAL    NOT NULL DEFAULT 0,
    valid_from        TEXT    NOT NULL,
    valid_until       TEXT,
    status            TEXT    NOT NULL DEFAULT 'ACTIVE',
    notes             TEXT,
    created_by        TEXT,
    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS commercial_quotes (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    quote_number         TEXT    NOT NULL UNIQUE,
    status               TEXT    NOT NULL DEFAULT 'DRAFT',
    price_locked         INTEGER NOT NULL DEFAULT 0,
    product_id           INTEGER REFERENCES pc_products(id),
    product_code         TEXT,
    product_name_es      TEXT,
    quantity             REAL    NOT NULL,
    unit                 TEXT    NOT NULL DEFAULT 'kg',
    origin_country       TEXT    NOT NULL,
    destination_country  TEXT    NOT NULL,
    incoterm             TEXT    NOT NULL DEFAULT 'CIF',
    currency             TEXT    NOT NULL DEFAULT 'USD',
    client_id            INTEGER REFERENCES clients(id),
    payment_conditions   TEXT,
    validity_days        INTEGER NOT NULL DEFAULT 15,
    valid_until          TEXT,
    base_cost            REAL,
    freight_cost         REAL,
    insurance_cost       REAL,
    operational_cost     REAL,
    total_cost_per_unit  REAL,
    target_margin        REAL,
    price_per_unit       REAL,
    total_value          REAL,
    min_authorized_price REAL,
    matrix_id            INTEGER REFERENCES commercial_price_matrix(id),
    rule_id              INTEGER REFERENCES commercial_rules(id),
    doc_id               TEXT    REFERENCES documents(id),
    internal_notes       TEXT,
    calculated_by        TEXT,
    calculated_at        TEXT,
    submitted_by         TEXT,
    submitted_at         TEXT,
    approved_by          TEXT,
    approved_at          TEXT,
    rejected_by          TEXT,
    rejected_at          TEXT,
    rejection_reason     TEXT,
    created_by           TEXT,
    created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cq_client ON commercial_quotes(client_id);
  CREATE INDEX IF NOT EXISTS idx_cq_status ON commercial_quotes(status);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS commercial_quote_audit (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    quote_id    INTEGER NOT NULL REFERENCES commercial_quotes(id),
    action      TEXT    NOT NULL,
    actor       TEXT    NOT NULL,
    actor_role  TEXT,
    before_json TEXT,
    after_json  TEXT,
    result      TEXT    NOT NULL DEFAULT 'OK',
    detail      TEXT,
    ts          TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cqa_quote ON commercial_quote_audit(quote_id);
`);

// Add QUOTE sequence to doc_id_sequences (idempotent)
db.exec("INSERT OR IGNORE INTO doc_id_sequences(type, last_seq) VALUES ('QUOTE', 0)");

// Add quote_id FK to documents (idempotent)
safeAlter("ALTER TABLE documents ADD COLUMN quote_id INTEGER REFERENCES commercial_quotes(id)");

// ─── Operations & Logistics Core ─────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_providers (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    type          TEXT    NOT NULL CHECK(type IN ('NAVIERA','FREIGHT_OPERATOR','PORT_AGENT','LOGISTICS_PROVIDER')),
    country       TEXT,
    contact_name  TEXT,
    contact_email TEXT,
    contact_phone TEXT,
    scac_code     TEXT,
    imo_registered INTEGER DEFAULT 0,
    notes         TEXT,
    status        TEXT    DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','INACTIVE')),
    created_at    TEXT    DEFAULT (datetime('now')),
    updated_at    TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS op_ports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    country    TEXT    NOT NULL,
    locode     TEXT    UNIQUE,
    type       TEXT    DEFAULT 'SEA' CHECK(type IN ('SEA','AIR','LAND','RIVER')),
    timezone   TEXT,
    status     TEXT    DEFAULT 'ACTIVE',
    created_at TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_ops (
    id                       INTEGER PRIMARY KEY AUTOINCREMENT,
    operation_number         TEXT    UNIQUE NOT NULL,
    status                   TEXT    NOT NULL DEFAULT 'PREPARACION' CHECK(status IN (
      'PREPARACION','DOCUMENTOS','BOOKING','CARGA',
      'EN_TRANSITO','ARRIBO','NACIONALIZACION','ENTREGA',
      'CERRADA','CANCELADA'
    )),
    quote_id                 INTEGER REFERENCES commercial_quotes(id),
    doc_id                   TEXT    REFERENCES documents(id),
    source_type              TEXT    CHECK(source_type IN ('QUOTE','SCO','FCO','SPA','MANUAL')),
    client_id                INTEGER REFERENCES clients(id),
    product_code             TEXT,
    product_name             TEXT,
    quantity                 REAL,
    unit                     TEXT,
    incoterm                 TEXT,
    origin_country           TEXT,
    destination_country      TEXT,
    currency                 TEXT    DEFAULT 'USD',
    responsible_username     TEXT,
    estimated_start_date     TEXT,
    actual_start_date        TEXT,
    estimated_delivery_date  TEXT,
    actual_delivery_date     TEXT,
    closed_at                TEXT,
    cancelled_at             TEXT,
    cancellation_reason      TEXT,
    created_by               TEXT,
    created_at               TEXT    DEFAULT (datetime('now')),
    updated_at               TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_lops_status ON logistics_ops(status);
  CREATE INDEX IF NOT EXISTS idx_lops_client ON logistics_ops(client_id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_voyages (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id            INTEGER NOT NULL REFERENCES logistics_ops(id),
    naviera_id       INTEGER REFERENCES logistics_providers(id),
    vessel_name      TEXT,
    imo_number       TEXT,
    voyage_number    TEXT,
    booking_number   TEXT,
    booking_date     TEXT,
    pol_port_id      INTEGER REFERENCES op_ports(id),
    pod_port_id      INTEGER REFERENCES op_ports(id),
    etd              TEXT,
    atd              TEXT,
    eta              TEXT,
    ata              TEXT,
    bl_number        TEXT,
    bl_type          TEXT CHECK(bl_type IN ('ORIGINAL','TELEX_RELEASE','SEA_WAYBILL')),
    bl_date          TEXT,
    freight_agent_id INTEGER REFERENCES logistics_providers(id),
    port_agent_id    INTEGER REFERENCES logistics_providers(id),
    notes            TEXT,
    created_by       TEXT,
    created_at       TEXT DEFAULT (datetime('now')),
    updated_at       TEXT DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_containers (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id               INTEGER NOT NULL REFERENCES logistics_ops(id),
    voyage_id           INTEGER REFERENCES logistics_voyages(id),
    container_number    TEXT    NOT NULL,
    container_type      TEXT,
    seal_number         TEXT,
    gross_weight_kg     REAL,
    vgm_kg              REAL,
    vgm_date            TEXT,
    vgm_method          TEXT,
    inspection_required INTEGER DEFAULT 0,
    inspection_date     TEXT,
    inspection_result   TEXT,
    inspection_agency   TEXT,
    notes               TEXT,
    created_at          TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_milestones (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id                INTEGER NOT NULL REFERENCES logistics_ops(id),
    milestone_key        TEXT    NOT NULL,
    milestone_label      TEXT    NOT NULL,
    planned_date         TEXT,
    actual_date          TEXT,
    responsible_username TEXT,
    evidence_note        TEXT,
    delay_days           INTEGER,
    alert_triggered      INTEGER DEFAULT 0,
    status               TEXT    DEFAULT 'PENDING' CHECK(status IN ('PENDING','COMPLETED','OVERDUE','SKIPPED')),
    created_at           TEXT    DEFAULT (datetime('now')),
    updated_at           TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_incidents (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id       INTEGER NOT NULL REFERENCES logistics_ops(id),
    type        TEXT    NOT NULL,
    severity    TEXT    DEFAULT 'MEDIUM' CHECK(severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    description TEXT    NOT NULL,
    reported_by TEXT,
    reported_at TEXT    DEFAULT (datetime('now')),
    resolved_at TEXT,
    resolution  TEXT,
    status      TEXT    DEFAULT 'OPEN' CHECK(status IN ('OPEN','IN_PROGRESS','RESOLVED','CLOSED'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_audit (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id        INTEGER NOT NULL REFERENCES logistics_ops(id),
    action       TEXT    NOT NULL,
    actor        TEXT    NOT NULL,
    role         TEXT,
    before_state TEXT,
    after_state  TEXT,
    detail       TEXT,
    created_at   TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_assignments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id       INTEGER NOT NULL REFERENCES logistics_ops(id),
    provider_id INTEGER NOT NULL REFERENCES logistics_providers(id),
    role        TEXT    NOT NULL CHECK(role IN ('NAVIERA','FREIGHT_OPERATOR','PORT_AGENT','LOGISTICS_PROVIDER','INSPECTOR')),
    assigned_by TEXT,
    assigned_at TEXT    DEFAULT (datetime('now')),
    notes       TEXT
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_task_templates (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger_status    TEXT    NOT NULL,
    title             TEXT    NOT NULL,
    description       TEXT,
    area              TEXT,
    default_due_days  INTEGER DEFAULT 3,
    requires_evidence INTEGER DEFAULT 0,
    active            INTEGER DEFAULT 1
  );

  INSERT OR IGNORE INTO logistics_task_templates (trigger_status, title, description, area, default_due_days, requires_evidence) VALUES
  ('BOOKING','Confirmar booking con naviera','Obtener número de booking y fechas ETD/ETA confirmadas','LOGISTICA',2,0),
  ('BOOKING','Emitir instrucciones de embarque','Enviar shipping instructions a la naviera/agente','DOCUMENTACION',3,0),
  ('CARGA','Coordinar retiro de contenedores vacíos','Programar retiro en depósito/patio','LOGISTICA',2,0),
  ('CARGA','Verificar VGM','Confirmar peso verificado VGM según SOLAS','LOGISTICA',1,1),
  ('CARGA','Documentos de exportación','Coordinar DUA, factura, packing list, certificados','DOCUMENTACION',3,1),
  ('EN_TRANSITO','Solicitar BL Draft','Revisar y aprobar borrador de BL','DOCUMENTACION',2,0),
  ('EN_TRANSITO','Coordinar seguro de carga','Emitir o verificar póliza de seguro activa','FINANZAS',2,1),
  ('ARRIBO','Notificar arribo al cliente','Enviar aviso de arribo con ETA actualizado','COMERCIAL',1,0),
  ('ARRIBO','Coordinar agente portuario','Instruir agente para recepción y almacenaje','LOGISTICA',2,0),
  ('NACIONALIZACION','Presentar documentos de importación','DUA importación, BL, factura, certificados','ADUANA',2,1),
  ('ENTREGA','Coordinar transporte de última milla','Programar transporte desde depósito a destino final','LOGISTICA',1,0),
  ('ENTREGA','Confirmar entrega con cliente','Obtener conformidad firmada de recepción','COMERCIAL',1,1),
  ('CERRADA','Cierre financiero de operación','Liquidar gastos, confirmar facturación final','FINANZAS',5,0),
  ('CERRADA','Archivo de documentos originales','Digitalizar y archivar expediente completo','DOCUMENTACION',7,1);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS logistics_op_tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id       INTEGER NOT NULL REFERENCES logistics_ops(id),
    task_id     INTEGER NOT NULL REFERENCES tasks(id),
    template_id INTEGER REFERENCES logistics_task_templates(id),
    created_at  TEXT    DEFAULT (datetime('now'))
  );
`);

// Default ports seed
db.exec(`
  INSERT OR IGNORE INTO op_ports (name, country, locode, type) VALUES
  ('Puerto de Buenos Aires','AR','ARBUE','SEA'),
  ('Puerto de Rosario','AR','ARROS','SEA'),
  ('Puerto de Shanghai','CN','CNSGH','SEA'),
  ('Puerto de Rotterdam','NL','NLRTM','SEA'),
  ('Puerto de Santos','BR','BRSSZ','SEA'),
  ('Puerto de Callao','PE','PECLL','SEA'),
  ('Puerto de Valparaíso','CL','CLVAP','SEA'),
  ('Puerto de Cartagena','CO','COCTG','SEA'),
  ('Puerto de Hamburgo','DE','DEHAM','SEA'),
  ('Puerto de Algeciras','ES','ESALG','SEA'),
  ('Jebel Ali Port','AE','AEJEA','SEA'),
  ('King Abdulaziz Port','SA','SAJED','SEA');
`);

// ─── GOS-522 · LOS PUERTOS DE VENEZUELA, EGIPTO Y BRASIL ────────────────────
//
// Pedidos por el dueño: «los puertos de Venezuela, Egipto, Brasil, todos».
// Preguntado si cargaba los principales o construía primero la pantalla de
// alta, contestó: cargue los principales.
//
// NO SON «TODOS», Y ESO SE DICE
//
// Son los comerciales principales de cada país. Brasil solo tiene del orden de
// cuarenta puertos públicos; cargar la lista completa de los tres países de
// memoria sería inventar códigos, y un código de puerto equivocado viaja en un
// conocimiento de embarque.
//
// POR QUÉ NACEN «SIN VERIFICAR»
//
// Los códigos son UN/LOCODE y salen de mi conocimiento del estándar, no de la
// lista oficial descargada. La columna `verified` —el mismo patrón que
// `reg_density_rules` y `reg_journey_limits` ya usan— deja dicho que NADIE los
// confirmó contra el texto oficial. Un dato cargado de memoria que se ve igual
// que uno confirmado es exactamente cómo un error entra a un documento real.
//
// Los doce que ya existían también quedan «sin verificar», y con razón: dos se
// ven mal. Santos estaba como BRSST y el estándar es BRSSZ —corregido abajo,
// sin riesgo porque no hay ni un viaje que referencie un puerto—; y
// «King Abdulaziz Port» lleva SAJED, que es Jeddah: el King Abdulaziz está en
// Dammam (SADMM). Ese NO se toca, porque no sé cuál de los dos quiso decir
// quien lo sembró, y cambiar el nombre o el código son cosas distintas.
safeAlter("ALTER TABLE op_ports ADD COLUMN verified INTEGER NOT NULL DEFAULT 0");

// ─── Santos: el estándar es BRSSZ, y la corrección TIENE que ser idempotente ─
//
// Mi primera versión era un `UPDATE … WHERE locode='BRSST'` a secas, y TUMBABA
// EL SERVIDOR EN EL SEGUNDO ARRANQUE. La siembra de arriba volvía a insertar
// BRSST —ya no existía, así que `INSERT OR IGNORE` lo creaba de nuevo— y el
// `UPDATE` chocaba contra el único de BRSSZ.
//
// La siembra ya trae el código correcto, así que una base nueva nunca ve BRSST.
// Lo de abajo es solo para las bases que YA lo tienen: si además existe el
// nuevo, el viejo es un duplicado y se borra; si no, se renombra.
db.prepare(`DELETE FROM op_ports WHERE locode = 'BRSST'
  AND EXISTS (SELECT 1 FROM op_ports WHERE locode = 'BRSSZ')`).run();
db.prepare("UPDATE op_ports SET locode = 'BRSSZ' WHERE locode = 'BRSST'").run();

db.exec(`
  INSERT OR IGNORE INTO op_ports (name, country, locode, type) VALUES
  -- Venezuela
  ('Puerto de La Guaira','VE','VELAG','SEA'),
  ('Puerto Cabello','VE','VEPBL','SEA'),
  ('Puerto de Maracaibo','VE','VEMAR','SEA'),
  ('Puerto La Cruz','VE','VEPLC','SEA'),
  ('Puerto de Guanta','VE','VEGUT','SEA'),
  ('Puerto Ordaz','VE','VEPZO','RIVER'),
  -- Egipto
  ('Puerto de Alejandría','EG','EGALY','SEA'),
  ('Puerto Saíd','EG','EGPSD','SEA'),
  ('Puerto de Damieta','EG','EGDAM','SEA'),
  ('Puerto de Suez','EG','EGSUZ','SEA'),
  ('Ain Sokhna','EG','EGSOK','SEA'),
  ('El Dekheila','EG','EGEDK','SEA'),
  -- Brasil
  ('Puerto de Paranaguá','BR','BRPNG','SEA'),
  ('Puerto de Rio Grande','BR','BRRIG','SEA'),
  ('Puerto de Río de Janeiro','BR','BRRIO','SEA'),
  ('Puerto de Vitória','BR','BRVIX','SEA'),
  ('Puerto de Salvador','BR','BRSSA','SEA'),
  ('Puerto de Suape','BR','BRSUA','SEA'),
  ('Puerto de São Luís (Itaqui)','BR','BRSLZ','SEA'),
  ('Puerto de Fortaleza','BR','BRFOR','SEA'),
  ('Puerto de Pecém','BR','BRPEC','SEA'),
  ('Puerto de Itajaí','BR','BRITJ','SEA'),
  ('Puerto de São Francisco do Sul','BR','BRSFS','SEA'),
  ('Puerto de Manaos','BR','BRMAO','RIVER');
`);

// ─── GOS-522c · TRES SIEMBRAS QUE CRECÍAN EN CADA REINICIO ──────────────────
//
// Lo encontró la prueba `la-siembra-sobrevive-al-reinicio`, escrita para
// atrapar un defecto MÍO —la corrección de Santos tumbaba el servidor en el
// segundo arranque— y que de paso destapó éste, que ya existía: la base crecía
// VEINTIDÓS FILAS EN CADA ARRANQUE.
//
//   logistics_task_templates  +14
//   charter_parties            +7
//   rt_concepts                +1
//
// Las tres usan `INSERT OR IGNORE`, y ahí está el engaño: OR IGNORE solo salta
// la fila cuando CHOCA CONTRA UNA RESTRICCIÓN ÚNICA. Sin índice único no hay
// contra qué chocar, así que inserta de nuevo, calladamente, cada vez.
//
// La peor de las tres es la de plantillas de tareas: duplicadas, una operación
// recibiría su lista de tareas dos veces, luego tres, luego cuatro. No es que
// la base engorde: es que el trabajo se multiplica solo.
//
// Primero se borran los duplicados que ya haya —se conserva el de menor id, que
// es el original— y después se crea el índice. En ese orden, porque crear el
// índice sobre una tabla con duplicados falla y tumbaría el arranque.
for (const [tabla, llave] of [
  ["logistics_task_templates", "trigger_status, title"],
  ["charter_parties",          "name, type"],
  ["rt_concepts",              "code, organization_id"],
]) {
  try {
    db.prepare(`DELETE FROM ${tabla} WHERE id NOT IN (
      SELECT MIN(id) FROM ${tabla} GROUP BY ${llave})`).run();
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${tabla}_unico
             ON ${tabla}(${llave})`);
  } catch (e) {
    // Una siembra que no se puede desduplicar no debe impedir que el servidor
    // arranque: se queda como estaba y se arregla en el arranque siguiente.
    //
    // «No existe la tabla» NO se avisa, y no es por comodidad: dos de las tres
    // se crean MÁS ABAJO en este mismo archivo, así que en el PRIMER arranque
    // todavía no están. Ahí no hay nada que desduplicar —la tabla nace vacía— y
    // desde el segundo arranque el índice se crea antes de que la siembra
    // vuelva a insertar. Avisarlo sería alarmar por lo que funciona, y un aviso
    // que sale siempre se aprende a ignorar.
    if (!/no such table/i.test(e.message)) {
      console.warn(`[siembra] no se pudo hacer única ${tabla}: ${e.message}`);
    }
  }
}

// Add logistics_op_id to tasks (idempotent)
safeAlter("ALTER TABLE tasks ADD COLUMN logistics_op_id INTEGER REFERENCES logistics_ops(id)");


// ─── Vessel Charter & Chartering Core ────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS vessels (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    imo_number              TEXT    UNIQUE NOT NULL,
    vessel_name             TEXT    NOT NULL,
    vessel_type             TEXT    NOT NULL CHECK(vessel_type IN ('BULK_CARRIER','CONTAINER','TANKER','GENERAL_CARGO','REEFER','RORO','LPG','LNG','OFFSHORE','OTHER')),
    flag                    TEXT,
    year_built              INTEGER,
    dwt                     REAL,
    grt                     REAL,
    nrt                     REAL,
    loa                     REAL,
    beam                    REAL,
    draft_max               REAL,
    holds_count             INTEGER,
    hatches_count           INTEGER,
    grain_capacity          REAL,
    bale_capacity           REAL,
    teu_capacity            INTEGER,
    classification_society  TEXT,
    class_expiry            TEXT,
    p_and_i_club            TEXT,
    p_and_i_expiry          TEXT,
    status                  TEXT    DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','INACTIVE','SCRAPPED','LAID_UP')),
    notes                   TEXT,
    created_by              TEXT,
    created_at              TEXT    DEFAULT (datetime('now')),
    updated_at              TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_vessels_imo ON vessels(imo_number);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS vessel_documents (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    vessel_id         INTEGER NOT NULL REFERENCES vessels(id),
    doc_type          TEXT    NOT NULL,
    doc_number        TEXT,
    issued_date       TEXT,
    expiry_date       TEXT,
    issuing_authority TEXT,
    file_ref          TEXT,
    status            TEXT    DEFAULT 'VALID' CHECK(status IN ('VALID','EXPIRED','PENDING_RENEWAL')),
    created_at        TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS charter_parties (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    type          TEXT    NOT NULL CHECK(type IN ('SHIPOWNER','OPERATOR','BROKER','P_AND_I','INSPECTOR','OTHER')),
    country       TEXT,
    contact_name  TEXT,
    contact_email TEXT,
    contact_phone TEXT,
    address       TEXT,
    status        TEXT    DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','INACTIVE')),
    created_at    TEXT    DEFAULT (datetime('now')),
    updated_at    TEXT    DEFAULT (datetime('now'))
  );
  INSERT OR IGNORE INTO charter_parties (name, type, country) VALUES
  ('Maersk Line','SHIPOWNER','DK'),
  ('MSC Mediterranean Shipping','SHIPOWNER','CH'),
  ('Cargill Ocean Transportation','OPERATOR','US'),
  ('Clarksons Platou','BROKER','GB'),
  ('Simpson Spence Young','BROKER','GB'),
  ('The Standard Club','P_AND_I','GB'),
  ('London P&I Club','P_AND_I','GB');
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS charter_fixtures (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_number          TEXT    UNIQUE NOT NULL,
    operation_id            INTEGER REFERENCES logistics_ops(id),
    vessel_id               INTEGER REFERENCES vessels(id),
    shipowner_id            INTEGER REFERENCES charter_parties(id),
    operator_id             INTEGER REFERENCES charter_parties(id),
    broker_id               INTEGER REFERENCES charter_parties(id),
    cargo_description       TEXT,
    cargo_quantity          REAL,
    cargo_unit              TEXT,
    cargo_tolerance_pct     REAL,
    freight_type            TEXT    CHECK(freight_type IN ('RATE_PER_MT','FLAT_RATE','LUMPSUM','RATE_PER_DAY','WORLDSCALE','COA')),
    freight_rate            REAL,
    freight_currency        TEXT    DEFAULT 'USD',
    lumpsum_amount          REAL,
    commission_pct          REAL,
    address_commission_pct  REAL,
    laycan_start            TEXT,
    laycan_end              TEXT,
    cancelling_date         TEXT,
    loading_port            TEXT,
    discharge_port          TEXT,
    loading_rate_mt_day     REAL,
    discharging_rate_mt_day REAL,
    laytime_type            TEXT    CHECK(laytime_type IN ('SHINC','SHEX','SHEX_UU','SHEX_EIU','WWD','FHEX','FHINC','PWWD','WIBON','WIPON','WCCON')),
    demurrage_rate_usd_day  REAL,
    despatch_rate_usd_day   REAL,
    despatch_on             TEXT    CHECK(despatch_on IN ('ALL_TIME_SAVED','WORKING_TIME_SAVED')),
    recap_text              TEXT,
    cp_version              INTEGER DEFAULT 1,
    cp_signed_date          TEXT,
    cp_form                 TEXT,
    voyage_cost_usd         REAL,
    expected_margin_usd     REAL,
    actual_margin_usd       REAL,
    status                  TEXT    DEFAULT 'INQUIRY' CHECK(status IN ('INQUIRY','PRE_FIXTURE','PREFIXTURE','FIXED','SIGNED','CANCELLED','COMPLETED')),
    created_by              TEXT,
    created_at              TEXT    DEFAULT (datetime('now')),
    updated_at              TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cf_status ON charter_fixtures(status);
  CREATE INDEX IF NOT EXISTS idx_cf_vessel ON charter_fixtures(vessel_id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS charter_fixture_versions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_id  INTEGER NOT NULL REFERENCES charter_fixtures(id),
    version     INTEGER NOT NULL,
    recap_text  TEXT,
    changed_by  TEXT,
    changed_at  TEXT    DEFAULT (datetime('now')),
    change_note TEXT
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS vessel_voyages (
    id                          INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_id                  INTEGER NOT NULL REFERENCES charter_fixtures(id),
    operation_id                INTEGER REFERENCES logistics_ops(id),
    vessel_id                   INTEGER NOT NULL REFERENCES vessels(id),
    pol_port                    TEXT,
    pol_etd                     TEXT,
    pol_atd                     TEXT,
    pod_port                    TEXT,
    pod_eta                     TEXT,
    pod_ata                     TEXT,
    nor_tendered_at             TEXT,
    nor_accepted_at             TEXT,
    berthed_at                  TEXT,
    commenced_loading_at        TEXT,
    completed_loading_at        TEXT,
    sailed_at                   TEXT,
    nor_discharge_tendered_at   TEXT,
    berthed_discharge_at        TEXT,
    commenced_discharge_at      TEXT,
    completed_discharge_at      TEXT,
    draft_survey_loading        REAL,
    draft_survey_discharge      REAL,
    bl_date                     TEXT,
    bl_quantity                 REAL,
    master_name                 TEXT,
    status                      TEXT    DEFAULT 'PENDING' CHECK(status IN ('PENDING','AT_LOAD_PORT','LOADING','LADEN','AT_DISCHARGE_PORT','DISCHARGING','COMPLETED','CANCELLED')),
    created_at                  TEXT    DEFAULT (datetime('now')),
    updated_at                  TEXT    DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_vv_fixture ON vessel_voyages(fixture_id);
  CREATE INDEX IF NOT EXISTS idx_vv_status  ON vessel_voyages(status);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS laytime_events (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    voyage_id        INTEGER NOT NULL REFERENCES vessel_voyages(id),
    port_type        TEXT    NOT NULL CHECK(port_type IN ('LOADING','DISCHARGE')),
    event_type       TEXT    NOT NULL,
    event_time       TEXT    NOT NULL,
    duration_hours   REAL,
    is_excluded      INTEGER DEFAULT 0,
    exclusion_reason TEXT,
    notes            TEXT,
    created_by       TEXT,
    created_at       TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS laytime_calculations (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    voyage_id         INTEGER NOT NULL REFERENCES vessel_voyages(id),
    port_type         TEXT    NOT NULL CHECK(port_type IN ('LOADING','DISCHARGE')),
    allowed_hours     REAL,
    used_hours        REAL,
    excluded_hours    REAL    DEFAULT 0,
    net_hours         REAL,
    balance_hours     REAL,
    demurrage_amount  REAL    DEFAULT 0,
    despatch_amount   REAL    DEFAULT 0,
    calculation_date  TEXT    DEFAULT (datetime('now')),
    notes             TEXT
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS statements_of_facts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    voyage_id   INTEGER NOT NULL REFERENCES vessel_voyages(id),
    port_type   TEXT    NOT NULL CHECK(port_type IN ('LOADING','DISCHARGE')),
    sof_text    TEXT,
    agent_name  TEXT,
    signed_by   TEXT,
    signed_date TEXT,
    created_by  TEXT,
    created_at  TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS voyage_financials (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_id       INTEGER NOT NULL REFERENCES charter_fixtures(id),
    voyage_id        INTEGER REFERENCES vessel_voyages(id),
    item_type        TEXT    NOT NULL,
    description      TEXT,
    amount           REAL,
    currency         TEXT    DEFAULT 'USD',
    direction        TEXT    CHECK(direction IN ('INCOME','EXPENSE')),
    due_date         TEXT,
    paid_date        TEXT,
    status           TEXT    DEFAULT 'PENDING' CHECK(status IN ('PENDING','INVOICED','PAID','DISPUTED')),
    counterparty_id  INTEGER REFERENCES charter_parties(id),
    created_by       TEXT,
    created_at       TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS charter_alerts (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_id        INTEGER REFERENCES charter_fixtures(id),
    voyage_id         INTEGER REFERENCES vessel_voyages(id),
    vessel_id         INTEGER REFERENCES vessels(id),
    alert_type        TEXT    NOT NULL,
    severity          TEXT    DEFAULT 'MEDIUM' CHECK(severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    message           TEXT    NOT NULL,
    acknowledged      INTEGER DEFAULT 0,
    acknowledged_by   TEXT,
    acknowledged_at   TEXT,
    created_at        TEXT    DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS charter_audit (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_id   INTEGER REFERENCES charter_fixtures(id),
    voyage_id    INTEGER REFERENCES vessel_voyages(id),
    action       TEXT    NOT NULL,
    actor        TEXT    NOT NULL,
    role         TEXT,
    before_state TEXT,
    after_state  TEXT,
    detail       TEXT,
    created_at   TEXT    DEFAULT (datetime('now'))
  );
`);

// ─── Cargo Intelligence ───────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS cargo_equipment_profiles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    type        TEXT NOT NULL CHECK(type IN ('container','truck','bulk')),
    int_length_m  REAL NOT NULL,
    int_width_m   REAL NOT NULL,
    int_height_m  REAL NOT NULL,
    max_weight_kg REAL NOT NULL,
    tare_kg       REAL NOT NULL DEFAULT 0,
    is_reefer     INTEGER NOT NULL DEFAULT 0,
    notes       TEXT,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cargo_types (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    category    TEXT NOT NULL CHECK(category IN ('packaged','bulk')),
    notes       TEXT,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cargo_calculations (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    reference           TEXT NOT NULL,
    logistics_op_id     INTEGER REFERENCES logistics_ops(id),
    charter_fixture_id  INTEGER,
    mode                TEXT NOT NULL CHECK(mode IN ('container','bulk')),
    status              TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','CONFIRMED','SUPERSEDED')),
    version             INTEGER NOT NULL DEFAULT 1,
    parent_id           INTEGER REFERENCES cargo_calculations(id),
    total_cbm           REAL,
    total_weight_kg     REAL,
    equipment_count     INTEGER,
    stowage_factor      REAL,
    notes               TEXT,
    created_by          INTEGER NOT NULL REFERENCES users(id),
    client_id           INTEGER REFERENCES clients(id),
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    confirmed_at        TEXT,
    confirmed_by        INTEGER REFERENCES users(id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cargo_lines (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    calculation_id        INTEGER NOT NULL REFERENCES cargo_calculations(id) ON DELETE CASCADE,
    cargo_type_id         INTEGER NOT NULL REFERENCES cargo_types(id),
    description           TEXT,
    quantity              INTEGER NOT NULL DEFAULT 1,
    length_m              REAL NOT NULL,
    width_m               REAL NOT NULL,
    height_m              REAL NOT NULL,
    weight_kg             REAL NOT NULL,
    stackable             INTEGER NOT NULL DEFAULT 0,
    sort_order            INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cargo_placements (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    calculation_id        INTEGER NOT NULL REFERENCES cargo_calculations(id) ON DELETE CASCADE,
    equipment_profile_id  INTEGER NOT NULL REFERENCES cargo_equipment_profiles(id),
    equipment_index       INTEGER NOT NULL DEFAULT 1,
    cargo_line_id         INTEGER NOT NULL REFERENCES cargo_lines(id),
    piece_index           INTEGER NOT NULL DEFAULT 1,
    x_m                   REAL NOT NULL,
    y_m                   REAL NOT NULL,
    z_m                   REAL NOT NULL,
    rotated               INTEGER NOT NULL DEFAULT 0,
    created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cargo_audit (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    calculation_id  INTEGER NOT NULL REFERENCES cargo_calculations(id),
    action          TEXT NOT NULL,
    actor_id        INTEGER NOT NULL REFERENCES users(id),
    delta_json      TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// Seed equipment profiles (idempotent)
(function seedEquipmentProfiles() {
  const count = db.prepare("SELECT COUNT(*) AS c FROM cargo_equipment_profiles").get();
  if (count.c > 0) return;
  const profiles = [
    { code:"20GP",      name:"20' General Purpose",   type:"container", l:5.90, w:2.35, h:2.39, max:28000, tare:2200 },
    { code:"40GP",      name:"40' General Purpose",   type:"container", l:12.03,w:2.35, h:2.39, max:26500, tare:3720 },
    { code:"40HC",      name:"40' High Cube",          type:"container", l:12.03,w:2.35, h:2.69, max:26460, tare:3940 },
    { code:"REEFER_20", name:"20' Reefer",             type:"container", l:5.44, w:2.27, h:2.27, max:27400, tare:2800, reefer:1 },
    { code:"REEFER_40", name:"40' Reefer HC",          type:"container", l:11.56,w:2.27, h:2.50, max:27700, tare:4800, reefer:1 },
    { code:"OT_20",     name:"20' Open Top",           type:"container", l:5.89, w:2.35, h:2.35, max:28180, tare:2200 },
    { code:"OT_40",     name:"40' Open Top",           type:"container", l:12.03,w:2.35, h:2.35, max:26730, tare:3900 },
    { code:"FR_20",     name:"20' Flat Rack",          type:"container", l:5.64, w:2.23, h:2.14, max:30480, tare:2360 },
    { code:"FR_40",     name:"40' Flat Rack",          type:"container", l:12.10,w:2.13, h:1.98, max:40000, tare:5000 },
    { code:"TRUCK_STD", name:"Truck Standard",         type:"truck",     l:13.60,w:2.48, h:2.70, max:24000, tare:8000 },
    { code:"BULK_HOLD", name:"Vessel Bulk Hold",       type:"bulk",      l:30.0, w:20.0, h:15.0, max:60000, tare:0 },
  ];
  const ins = db.prepare(
    "INSERT INTO cargo_equipment_profiles (code,name,type,int_length_m,int_width_m,int_height_m,max_weight_kg,tare_kg,is_reefer) VALUES (?,?,?,?,?,?,?,?,?)"
  );
  profiles.forEach(p => ins.run(p.code, p.name, p.type, p.l, p.w, p.h, p.max, p.tare, p.reefer||0));
})();

// Seed cargo types (idempotent)
(function seedCargoTypes() {
  const count = db.prepare("SELECT COUNT(*) AS c FROM cargo_types").get();
  if (count.c > 0) return;
  const types = [
    { code:"BOX",          name:"Box/Carton",       cat:"packaged" },
    { code:"PALLET",       name:"Pallet",           cat:"packaged" },
    { code:"BIGBAG",       name:"Big Bag / FIBC",   cat:"packaged" },
    { code:"DRUM",         name:"Drum / Barrel",    cat:"packaged" },
    { code:"CYLINDER",     name:"Gas Cylinder",     cat:"packaged" },
    { code:"ROLL",         name:"Roll / Reel",      cat:"packaged" },
    { code:"TUBE",         name:"Tube / Pipe",      cat:"packaged" },
    { code:"EQUIPMENT",    name:"Heavy Equipment",  cat:"packaged" },
    { code:"IRREGULAR",    name:"Irregular Shape",  cat:"packaged" },
    { code:"BULK_GRAIN",   name:"Bulk Grain",       cat:"bulk"     },
    { code:"BULK_LIQUID",  name:"Bulk Liquid",      cat:"bulk"     },
    { code:"BULK_MINERAL", name:"Bulk Mineral",     cat:"bulk"     },
  ];
  const ins = db.prepare(
    "INSERT INTO cargo_types (code,name,category) VALUES (?,?,?)"
  );
  types.forEach(t => ins.run(t.code, t.name, t.cat));
})();


db.exec(`
  CREATE TABLE IF NOT EXISTS observation_zones (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL,
    description   TEXT,
    location      TEXT,
    operation_id  TEXT    REFERENCES logistics_ops(operation_number),
    zone_type     TEXT    NOT NULL DEFAULT 'GENERAL' CHECK(zone_type IN ('LOADING','UNLOADING','STORAGE','INSPECTION','QUARANTINE','GENERAL')),
    status        TEXT    NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','INACTIVE')),
    created_by    TEXT    NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_oz_operation ON observation_zones(operation_id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS visual_evidence (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    evidence_number  TEXT    NOT NULL UNIQUE,
    zone_id          INTEGER REFERENCES observation_zones(id),
    operation_id     TEXT    REFERENCES logistics_ops(operation_number),
    client_id        INTEGER REFERENCES clients(id),
    source           TEXT    NOT NULL DEFAULT 'MANUAL' CHECK(source IN ('MANUAL','CAMERA','AI_DETECTOR')),
    visibility       TEXT    NOT NULL DEFAULT 'INTERNAL' CHECK(visibility IN ('INTERNAL','CLIENT_VISIBLE')),
    status           TEXT    NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','REVIEWED','APPROVED','REJECTED','ARCHIVED')),
    description      TEXT,
    file_url         TEXT,
    file_type        TEXT,
    metadata_json    TEXT    DEFAULT '{}',
    submitted_by     TEXT    NOT NULL,
    reviewed_by      TEXT,
    reviewed_at      TEXT,
    review_notes     TEXT,
    created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ve_operation  ON visual_evidence(operation_id);
  CREATE INDEX IF NOT EXISTS idx_ve_client     ON visual_evidence(client_id);
  CREATE INDEX IF NOT EXISTS idx_ve_status     ON visual_evidence(status);
  CREATE INDEX IF NOT EXISTS idx_ve_visibility ON visual_evidence(visibility);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS count_events (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    event_number         TEXT    NOT NULL UNIQUE,
    zone_id              INTEGER REFERENCES observation_zones(id),
    operation_id         TEXT    REFERENCES logistics_ops(operation_number),
    client_id            INTEGER REFERENCES clients(id),
    status               TEXT    NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','REVIEWED','CLOSED','DISPUTED')),
    count_type           TEXT    NOT NULL DEFAULT 'MANUAL' CHECK(count_type IN ('MANUAL','CAMERA_ASSISTED','AI_ASSISTED')),
    expected_count       INTEGER,
    actual_count         INTEGER,
    difference           INTEGER GENERATED ALWAYS AS (actual_count - expected_count) VIRTUAL,
    requires_review      INTEGER NOT NULL DEFAULT 0,
    responsible_username TEXT,
    notes                TEXT,
    reviewed_by          TEXT,
    reviewed_at          TEXT,
    review_notes         TEXT,
    approved             INTEGER NOT NULL DEFAULT 0,
    approved_by          TEXT,
    approved_at          TEXT,
    created_by           TEXT    NOT NULL,
    created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ce_operation ON count_events(operation_id);
  CREATE INDEX IF NOT EXISTS idx_ce_status    ON count_events(status);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS count_evidence_links (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    count_event_id INTEGER NOT NULL REFERENCES count_events(id) ON DELETE CASCADE,
    evidence_id    INTEGER NOT NULL REFERENCES visual_evidence(id) ON DELETE CASCADE,
    linked_by      TEXT    NOT NULL,
    linked_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(count_event_id, evidence_id)
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS count_discrepancies (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    count_event_id INTEGER NOT NULL REFERENCES count_events(id),
    operation_id   TEXT    REFERENCES logistics_ops(operation_number),
    difference     INTEGER NOT NULL,
    severity       TEXT    NOT NULL DEFAULT 'LOW' CHECK(severity IN ('LOW','MEDIUM','HIGH')),
    status         TEXT    NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','EXPLAINED','RESOLVED')),
    resolution     TEXT,
    resolved_by    TEXT,
    resolved_at    TEXT,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_cd_count_event ON count_discrepancies(count_event_id);
  CREATE INDEX IF NOT EXISTS idx_cd_status      ON count_discrepancies(status);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS ve_ai_providers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE,
    provider    TEXT    NOT NULL,
    model       TEXT,
    endpoint    TEXT,
    enabled     INTEGER NOT NULL DEFAULT 0,
    use_case    TEXT    NOT NULL DEFAULT 'COUNT' CHECK(use_case IN ('COUNT','DETECTION','CLASSIFICATION','ALL')),
    notes       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  INSERT OR IGNORE INTO ve_ai_providers (name, provider, model, enabled, use_case, notes)
    VALUES ('GLV-Vision-Count', 'INTERNAL', 'disabled', 0, 'COUNT', 'Placeholder. AI layer disabled by default. Requires manual activation and compliance review.');
  INSERT OR IGNORE INTO ve_ai_providers (name, provider, model, enabled, use_case, notes)
    VALUES ('GLV-Vision-Detect', 'INTERNAL', 'disabled', 0, 'DETECTION', 'Placeholder. AI layer disabled by default.');
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS ve_audit (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    evidence_id    INTEGER REFERENCES visual_evidence(id),
    count_event_id INTEGER REFERENCES count_events(id),
    action         TEXT    NOT NULL,
    actor          TEXT    NOT NULL,
    role           TEXT,
    detail         TEXT,
    ts             TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_vea_evidence    ON ve_audit(evidence_id);
  CREATE INDEX IF NOT EXISTS idx_vea_count_event ON ve_audit(count_event_id);
`);

// ─── getMigrationStatus ───────────────────────────────────────────────────────
function getMigrationStatus() {
  const checkTable = (table) => {
    // ALCANCE GLOBAL A PROPOSITO: pregunta si la TABLA existe, no por sus filas.
    // No devuelve ningún dato: solo verdadero o falso sobre el esquema.
    try { db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get(); return true; } catch (_) { return false; }
  };
  const checkColumn = (table, col) => {
    try { return db.prepare(`PRAGMA table_info(${table})`).all().some(r => r.name === col); } catch (_) { return false; }
  };
  const checkSeq = (type) => {
    try { return !!db.prepare("SELECT 1 FROM doc_id_sequences WHERE type = ?").get(type); } catch (_) { return false; }
  };
  return {
    login_attempts:             checkTable("login_attempts"),
    password_reset_tokens:      checkTable("password_reset_tokens"),
    glv_code_sequences:         checkTable("glv_code_sequences"),
    doc_id_sequences:           checkTable("doc_id_sequences"),
    users_linked_client_id:     checkColumn("users", "linked_client_id"),
    clients_glv_code_permanent: checkColumn("clients", "glv_code_permanent"),
    clients_kyc_status:         checkColumn("clients", "kyc_status"),
    documents_commercial_data:  checkColumn("documents", "commercial_data"),
    documents_client_id:        checkColumn("documents", "client_id"),
    commercial_price_matrix:    checkTable("commercial_price_matrix"),
    commercial_rules:           checkTable("commercial_rules"),
    commercial_quotes:          checkTable("commercial_quotes"),
    commercial_quote_audit:     checkTable("commercial_quote_audit"),
    commercial_quotes_doc_id:   checkColumn("commercial_quotes", "doc_id"),
    documents_quote_id:         checkColumn("documents", "quote_id"),
    doc_id_sequences_quote:     checkSeq("QUOTE"),
    logistics_providers:        checkTable("logistics_providers"),
    logistics_ops:               checkTable("logistics_ops"),
    logistics_voyages:           checkTable("logistics_voyages"),
    logistics_containers:        checkTable("logistics_containers"),
    logistics_milestones:        checkTable("logistics_milestones"),
    logistics_incidents:         checkTable("logistics_incidents"),
    logistics_audit:             checkTable("logistics_audit"),
  };
}
db.getMigrationStatus = getMigrationStatus;

module.exports = db;

function seedGos06Catalogs() {
  // Entity types
  const entityTypes = [
    ["BUYER","Buyer","TRADE"],["SUPPLIER","Supplier","TRADE"],["BROKER","Broker","TRADE"],
    ["MANDATE","Mandate","TRADE"],["AGENT","Agent","TRADE"],["DISTRIBUTOR","Distributor","TRADE"],
    ["WHOLESALER","Wholesaler","TRADE"],["RETAILER","Retailer","TRADE"],["PROCESSOR","Processor","TRADE"],
    ["MANUFACTURER","Manufacturer","TRADE"],["EXPORTER","Exporter","TRADE"],["IMPORTER","Importer","TRADE"],
    ["GOVERNMENT","Government","GOVERNMENT"],["STATE_COMPANY","State Company","GOVERNMENT"],
    ["FINANCIAL_INSTITUTION","Financial Institution","FINANCE"],
    ["SHIPPING_LINE","Shipping Line","LOGISTICS"],["LOGISTICS_PROVIDER","Logistics Provider","LOGISTICS"],
    ["CUSTOMS_BROKER","Customs Broker","LOGISTICS"],["INSPECTION_COMPANY","Inspection Company","REGULATORY"],
    ["CERTIFICATION_BODY","Certification Body","REGULATORY"],
  ];
  const insET = db.prepare("INSERT OR IGNORE INTO entity_types (code,name,category) VALUES (?,?,?)");
  db.transaction(() => entityTypes.forEach(r => insET.run(...r)))();

  // Document categories
  const docCats = [
    ["GOVERNMENT","Government"],["BANKING","Banking"],["COMMERCIAL","Commercial"],
    ["REGULATORY","Regulatory"],["CUSTOMS","Customs"],["LOGISTICS","Logistics"],
    ["INSPECTION","Inspection"],["CERTIFICATION","Certification"],["CUSTOM","Custom"],
  ];
  const insDC = db.prepare("INSERT OR IGNORE INTO document_categories (code,name) VALUES (?,?)");
  db.transaction(() => docCats.forEach(r => insDC.run(...r)))();

  // Document type catalog
  const govId  = db.prepare("SELECT id FROM document_categories WHERE code='GOVERNMENT'").get()?.id;
  const bankId = db.prepare("SELECT id FROM document_categories WHERE code='BANKING'").get()?.id;
  const comId  = db.prepare("SELECT id FROM document_categories WHERE code='COMMERCIAL'").get()?.id;
  const regId  = db.prepare("SELECT id FROM document_categories WHERE code='REGULATORY'").get()?.id;
  const cusId  = db.prepare("SELECT id FROM document_categories WHERE code='CUSTOM'").get()?.id;
  const certId = db.prepare("SELECT id FROM document_categories WHERE code='CERTIFICATION'").get()?.id;
  if (govId) {
    const insDT = db.prepare("INSERT OR IGNORE INTO document_type_catalog (code,name,category_id,requires_expiry) VALUES (?,?,?,?)");
    db.transaction(() => [
      ["BUSINESS_LICENSE","Business License",govId,1],
      ["TAX_REGISTRATION","Tax Registration",govId,1],
      ["PASSPORT","Passport",govId,1],
      ["GOVERNMENT_REGISTRATION","Government Registration",govId,1],
      ["CUSTOMS_REGISTRATION","Customs Registration",govId,1],
      ["IMPORT_LICENSE","Import License",regId,1],
      ["EXPORT_LICENSE","Export License",regId,1],
      ["FDA_REGISTRATION","FDA Registration",regId,1],
      ["AQSIQ_REGISTRATION","AQSIQ Registration",regId,1],
      ["BANK_REFERENCE","Bank Reference Letter",bankId,0],
      ["BANK_CERTIFICATE","Bank Certificate",bankId,0],
      ["CHAMBER_OF_COMMERCE","Chamber of Commerce",comId,1],
      ["POWER_OF_ATTORNEY","Power of Attorney",comId,0],
      ["KYC_FORM","KYC Form",comId,0],
      ["SIGNED_CONTRACT","Signed Contract",comId,0],
      ["HALAL_CERTIFICATE","Halal Certificate",certId,1],
      ["HEALTH_CERTIFICATE","Health Certificate",certId,1],
      ["SCO","SCO",comId,0],["FCO","FCO",comId,0],["SPA","SPA",comId,0],
      ["OTHER","Other",cusId,0],
    ].forEach(r => insDT.run(...r)))();
  }

  // Product catalog seed
  const insProd = db.prepare("INSERT OR IGNORE INTO product_catalog (code,name,category,unit) VALUES (?,?,?,?)");
  db.transaction(() => [
    ["CATTLE","Cattle / Bovine","LIVESTOCK","HEAD"],
    ["SHEEP_LAMB","Sheep & Lamb","LIVESTOCK","HEAD"],
    ["GOAT","Goat","LIVESTOCK","HEAD"],
    ["CAMEL","Camel","LIVESTOCK","HEAD"],
    ["BUFFALO","Buffalo","LIVESTOCK","HEAD"],
    ["POULTRY_LIVE","Live Poultry","POULTRY","HEAD"],
    ["POULTRY_FROZEN","Frozen Poultry","POULTRY","MT"],
    ["BEEF_FROZEN","Frozen Beef","MEAT","MT"],
    ["LAMB_FROZEN","Frozen Lamb","MEAT","MT"],
    ["SOYBEAN","Soybean","GRAINS","MT"],
    ["CORN","Corn / Maize","GRAINS","MT"],
    ["WHEAT","Wheat","GRAINS","MT"],
    ["RICE","Rice","GRAINS","MT"],
    ["SORGHUM","Sorghum","GRAINS","MT"],
    ["SOYBEAN_OIL","Soybean Oil","OILS","MT"],
    ["SUNFLOWER_OIL","Sunflower Oil","OILS","MT"],
    ["PALM_OIL","Palm Oil","OILS","MT"],
    ["OLIVE_OIL","Olive Oil","OILS","MT"],
    ["MILK_POWDER","Milk Powder","DAIRY","MT"],
    ["BUTTER","Butter","DAIRY","MT"],
    ["CHEESE","Cheese","DAIRY","MT"],
    ["SUGAR","Sugar","COMMODITIES","MT"],
    ["COFFEE","Coffee","COMMODITIES","MT"],
    ["COCOA","Cocoa","COMMODITIES","MT"],
    ["FISH_FROZEN","Frozen Fish","SEAFOOD","MT"],
    ["SHRIMP","Shrimp","SEAFOOD","MT"],
  ].forEach(r => insProd.run(...r)))();

  // Alcance real del catálogo, según el propietario de la operación.
  //
  // Esto va en el código a propósito. La desactivación de las aves vivas se
  // había hecho con un UPDATE directo sobre la base, así que producción la
  // conservaba pero un despliegue en una base nueva volvía a habilitarlas.
  // Un dato de alcance pertenece al código, no a una base concreta.
  //
  // En pie se comercializan bovinos, bufalinos y ovinos; los caprinos quedan
  // cargados para una operación futura. El camello no está en el negocio, y el
  // pollo y el cerdo se exportan como carne, no vivos.
  db.transaction(() => {
    const off = db.prepare("UPDATE product_catalog SET active = 0 WHERE code = ?");
    ["POULTRY_LIVE", "CAMEL"].forEach(c => off.run(c));

    // El bufalino sí está en el negocio, en pie y en carne.
    db.prepare("UPDATE product_catalog SET active = 1 WHERE code = 'BUFFALO'").run();
  })();

  // Product Master seed — product-level codes used by the Media Resolver.
  // These mirror the `product` keys already produced by CommercialEngine.jsx
  // (PRODUCT_CATEGORIES[category].products) so no new field is required on
  // commercial_data rows — productCode = the existing row.product value.
  const insPM = db.prepare("INSERT OR IGNORE INTO product_master (product_code,category,name_es,name_en) VALUES (?,?,?,?)");
  db.transaction(() => [
    ["CATTLE","LIVE_ANIMALS","Bovinos","Cattle (Bovine)"],
    ["SHEEP","LIVE_ANIMALS","Ovinos","Sheep (Ovine)"],
    ["GOAT","LIVE_ANIMALS","Caprinos","Goat (Caprine)"],
    ["PALM_OIL","OILS","Aceite de Palma","Palm Oil"],
    ["SOYBEAN_OIL","OILS","Aceite de Soja","Soybean Oil"],
    ["SUNFLOWER_OIL","OILS","Aceite de Girasol","Sunflower Oil"],
    ["CORN_OIL","OILS","Aceite de Maíz","Corn Oil"],
    ["SOYBEANS","COMMODITIES","Soja en Grano","Soybeans"],
    ["CORN","COMMODITIES","Maíz Amarillo","Corn"],
    ["WHEAT","COMMODITIES","Trigo","Wheat"],
    ["OATS","COMMODITIES","Avena","Oats"],
    ["RICE","COMMODITIES","Arroz","Rice"],
    ["SUGAR","COMMODITIES","Azúcar Blanca","Sugar"],
  ].forEach(r => insPM.run(...r)))();

  // MEDIA_MANAGER permissions
  const insRP = db.prepare("INSERT OR IGNORE INTO role_permissions (role,module,action) VALUES (?,?,?)");
  db.transaction(() => [
    ["MEDIA_MANAGER","media","VIEW"],
    ["MEDIA_MANAGER","media","UPLOAD"],
    ["MEDIA_MANAGER","media","EDIT"],
    ["MEDIA_MANAGER","media","DELETE"],
    ["MEDIA_MANAGER","media","RESTORE"],
    ["MEDIA_MANAGER","media","EXPORT"],
    ["MEDIA_MANAGER","media","ARCHIVE"],
  ].forEach(r => insRP.run(...r)))();

  // Role groups seed
  const insRG = db.prepare("INSERT OR IGNORE INTO role_groups (code,name) VALUES (?,?)");
  db.transaction(() => [
    ["COMPLIANCE_TEAM","Compliance Team"],["OPERATIONS_TEAM","Operations Team"],
    ["FINANCE_TEAM","Finance Team"],["MANAGEMENT_TEAM","Management Team"],
  ].forEach(r => insRG.run(...r)))();

  // Country catalog seed (core trading countries for GLV)
  //
  // GOS-354 · LOS ONCE MIEMBROS DE LA LIGA ÁRABE QUE FALTABAN.
  //
  // El dueño pidió «toda la zona MENA, Argelia, China, los del golfo pérsico» y,
  // en la nota de la cola, «el fuerte es algunos países árabes y TODOS los
  // árabes». Medido: de los 22 miembros de la Liga Árabe el catálogo tenía 11, y
  // ARGELIA —que él nombró por su nombre— no estaba. El golfo sí estaba completo
  // (AE, BH, KW, OM, QA, SA) y China también.
  //
  // Esto es dato de REFERENCIA, no cifra sanitaria: un código ISO, un nombre y
  // una región. Lo que ningún país nuevo trae es un solo requisito sanitario, y
  // por eso su expediente sigue diciendo que nadie los cargó. Cargar el país no
  // finge que la ruta esté habilitada: para eso hace falta que una persona la
  // confirme, que es lo que GOS-352 y GOS-353 hacen cumplir.
  //
  // Las REGIONES salen del vocabulario que ya existe y no se inventa ninguna: la
  // nota advierte que los perfiles sanitarios resuelven por país y caen al
  // perfil base de la UE cuando no encuentran uno propio, así que una clave
  // nueva rompería esa resolución en silencio.
  //
  // ISRAEL queda FUERA a propósito, y lo digo en vez de decidirlo: es el único
  // país de MENA que no entra, porque Turquía e Irán ya estaban. Listar un
  // destino en el catálogo de una exportadora de ganado en pie a mercados halal
  // no es una decisión técnica, y no me toca tomarla por el dueño.
  //
  // Las coordenadas son centroides de país, igual que las 50 filas que ya
  // estaban. Dejarlas nulas habría hecho que estos once se comporten distinto de
  // los demás en cualquier pantalla que las use.
  const insCC = db.prepare("INSERT OR IGNORE INTO country_catalog (code,name,name_es,region,subregion,latitude,longitude) VALUES (?,?,?,?,?,?,?)");
  db.transaction(() => [
    ["AE","United Arab Emirates","Emiratos Árabes Unidos","Middle East","Gulf Region",23.42,53.85],
    ["SA","Saudi Arabia","Arabia Saudita","Middle East","Gulf Region",23.89,45.08],
    ["EG","Egypt","Egipto","Africa","North Africa",26.82,30.80],
    ["CN","China","China","Asia","East Asia",35.86,104.20],
    ["NG","Nigeria","Nigeria","Africa","West Africa",9.08,8.68],
    ["BR","Brazil","Brasil","Americas","South America",-14.24,-51.93],
    ["AR","Argentina","Argentina","Americas","South America",-38.42,-63.62],
    ["AU","Australia","Australia","Oceania","Australasia",-25.27,133.78],
    ["US","United States","Estados Unidos","Americas","North America",37.09,-95.71],
    ["MX","Mexico","México","Americas","North America",23.63,-102.55],
    ["TR","Turkey","Turquía","Europe","South Europe",38.96,35.24],
    ["MA","Morocco","Marruecos","Africa","North Africa",31.79,-7.09],
    ["SN","Senegal","Senegal","Africa","West Africa",14.50,-14.45],
    ["CI","Côte d'Ivoire","Costa de Marfil","Africa","West Africa",7.54,-5.55],
    ["GH","Ghana","Ghana","Africa","West Africa",7.95,-1.02],
    ["KE","Kenya","Kenia","Africa","East Africa",-0.02,37.91],
    ["ZA","South Africa","Sudáfrica","Africa","Southern Africa",-30.56,22.94],
    ["ET","Ethiopia","Etiopía","Africa","East Africa",9.15,40.49],
    ["TZ","Tanzania","Tanzania","Africa","East Africa",-6.37,34.89],
    ["TH","Thailand","Tailandia","Asia","Southeast Asia",15.87,100.99],
    ["IN","India","India","Asia","South Asia",20.59,78.96],
    ["PK","Pakistan","Pakistán","Asia","South Asia",30.38,69.35],
    ["ID","Indonesia","Indonesia","Asia","Southeast Asia",-0.79,113.92],
    ["MY","Malaysia","Malasia","Asia","Southeast Asia",4.21,101.98],
    ["VN","Vietnam","Vietnam","Asia","Southeast Asia",14.06,108.28],
    ["DE","Germany","Alemania","Europe","Western Europe",51.17,10.45],
    ["FR","France","Francia","Europe","Western Europe",46.23,2.21],
    ["ES","Spain","España","Europe","Southern Europe",40.46,-3.75],
    ["GB","United Kingdom","Reino Unido","Europe","Northern Europe",55.38,-3.44],
    ["NL","Netherlands","Países Bajos","Europe","Western Europe",52.13,5.29],
    ["IT","Italy","Italia","Europe","Southern Europe",41.87,12.57],
    ["RU","Russia","Rusia","Europe","Eastern Europe",61.52,105.32],
    ["UA","Ukraine","Ucrania","Europe","Eastern Europe",48.38,31.17],
    ["IQ","Iraq","Irak","Middle East","Middle East",33.22,43.68],
    ["IR","Iran","Irán","Middle East","Middle East",32.43,53.69],
    ["JO","Jordan","Jordania","Middle East","Middle East",30.59,36.24],
    ["LB","Lebanon","Líbano","Middle East","Middle East",33.85,35.86],
    ["KW","Kuwait","Kuwait","Middle East","Gulf Region",29.31,47.48],
    ["QA","Qatar","Catar","Middle East","Gulf Region",25.35,51.18],
    ["BH","Bahrain","Baréin","Middle East","Gulf Region",26.00,50.55],
    ["OM","Oman","Omán","Middle East","Gulf Region",21.47,55.97],
    ["PH","Philippines","Filipinas","Asia","Southeast Asia",12.88,121.77],
    ["CO","Colombia","Colombia","Americas","South America",4.57,-74.30],
    ["CL","Chile","Chile","Americas","South America",-35.68,-71.54],
    ["PE","Peru","Perú","Americas","South America",-9.19,-75.02],
    ["UY","Uruguay","Uruguay","Americas","South America",-32.52,-55.77],
    // GOS-518 · Venezuela, pedida por el dueño: «si agrega Venezuela tendremos
    // a Pequiven como proveedor». Entra con la MISMA región y subregión que sus
    // vecinos —Americas / South America—, que es lo que el comentario de arriba
    // exige: una clave de región inventada rompería en silencio la resolución
    // del perfil sanitario.
    //
    // Lo que esto NO le da: perfil sanitario propio. Como los otros 56 países
    // sin perfil, Venezuela resuelve contra el reglamento base europeo, y desde
    // GOS-513 la pantalla lo anuncia en rojo en vez de hacerlo pasar por reglas
    // venezolanas. Cargar los requisitos reales es norma y es dato del dueño.
    ["VE","Venezuela","Venezuela","Americas","South America",6.42,-66.59],
    ["PY","Paraguay","Paraguay","Americas","South America",-23.44,-58.44],
    ["BO","Bolivia","Bolivia","Americas","South America",-16.29,-63.59],
    ["EC","Ecuador","Ecuador","Americas","South America",-1.83,-78.18],
    ["CA","Canada","Canadá","Americas","North America",56.13,-106.35],
      // ── GOS-354 · Liga Árabe: los once que faltaban ──────────────────────
    ["DZ","Algeria","Argelia","Africa","North Africa",28.03,1.66],
    ["TN","Tunisia","Túnez","Africa","North Africa",33.89,9.54],
    ["LY","Libya","Libia","Africa","North Africa",26.34,17.23],
    ["SD","Sudan","Sudán","Africa","North Africa",12.86,30.22],
    ["MR","Mauritania","Mauritania","Africa","West Africa",21.01,-10.94],
    ["SO","Somalia","Somalia","Africa","East Africa",5.15,46.20],
    ["DJ","Djibouti","Yibuti","Africa","East Africa",11.83,42.59],
    ["KM","Comoros","Comoras","Africa","East Africa",-11.88,43.87],
    ["YE","Yemen","Yemen","Middle East","Middle East",15.55,48.52],
    ["SY","Syria","Siria","Middle East","Middle East",34.80,38.99],
    ["PS","Palestine","Palestina","Middle East","Middle East",31.95,35.23],
].forEach(r => insCC.run(...r)))();
}

// ─── GOS-07: Módulos, Cargos y Accesos ───────────────────────────────────────
// Registro canónico de módulos + asignación por rol, cargo o usuario.
// Resolución en cascada con fallback a min_level: si nada está configurado,
// el comportamiento es idéntico al anterior (cero ruptura).
db.exec(`
  CREATE TABLE IF NOT EXISTS modules (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    icon        TEXT,
    category    TEXT    NOT NULL DEFAULT 'GENERAL',
    sort_order  INTEGER NOT NULL DEFAULT 100,
    min_level   INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    active      INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS positions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    code         TEXT    NOT NULL UNIQUE,
    name         TEXT    NOT NULL,
    description  TEXT,
    default_role TEXT,
    area         TEXT,
    active       INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS position_modules (
    position_id INTEGER NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
    module_code TEXT    NOT NULL,
    PRIMARY KEY(position_id, module_code)
  );

  CREATE TABLE IF NOT EXISTS role_modules (
    role        TEXT NOT NULL,
    module_code TEXT NOT NULL,
    PRIMARY KEY(role, module_code)
  );

  CREATE TABLE IF NOT EXISTS user_modules (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_code TEXT    NOT NULL,
    granted     INTEGER NOT NULL DEFAULT 1,
    granted_by  INTEGER REFERENCES users(id),
    granted_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY(user_id, module_code)
  );

  CREATE INDEX IF NOT EXISTS idx_position_modules_pos ON position_modules(position_id);
  CREATE INDEX IF NOT EXISTS idx_role_modules_role    ON role_modules(role);
  CREATE INDEX IF NOT EXISTS idx_user_modules_user    ON user_modules(user_id);
`);

safeAlter("ALTER TABLE users ADD COLUMN position_id INTEGER REFERENCES positions(id)");
safeAlter("ALTER TABLE users ADD COLUMN phone TEXT");
safeAlter("ALTER TABLE users ADD COLUMN last_login TEXT");

// GOS-419 · Aqui, y no junto a la siembra: las dos columnas que la comprobacion
// necesita --`password_changed` y `last_login`-- se agregan por `safeAlter`, y
// la segunda es esta misma linea de arriba.
avisarCuentasSinDueno();

// Registro de módulos — min_level replica el acceso actual del sidebar.
{
  const insMod = db.prepare(`INSERT OR IGNORE INTO modules
    (code, name, icon, category, sort_order, min_level, description) VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => [
    ["dashboard","Dashboard","ti-dashboard","CORE",10,0,"Panel principal con indicadores"],
    ["operations","Operaciones","ti-briefcase","CORE",20,0,"Operaciones generales"],
    ["clients","Clientes","ti-building","COMERCIAL",30,0,"Directorio de clientes"],
    ["gos-leads","GOS Leads / KYC","ti-users-group","COMERCIAL",40,65,"Pipeline de leads y verificación KYC"],
    ["quote-leads","Leads de cotización","ti-file-invoice","COMERCIAL",50,65,"Solicitudes del formulario público"],
    ["sco","SCO","ti-file-description","DOCUMENTOS",60,0,"Sales Contract Offer"],
    ["fco","FCO","ti-file-check","DOCUMENTOS",70,0,"Full Corporate Offer"],
    ["spa","SPA / Contratos","ti-file-certificate","DOCUMENTOS",80,75,"Sale and Purchase Agreement"],
    ["price-center","Price Center","ti-database","COMERCIAL",90,0,"Centro de precios de productos"],
    ["media-center","Media Center","ti-photo","MEDIA",100,0,"Gestión de activos digitales"],
    ["tasks","Tareas & Calidad","ti-checklist","CORE",110,0,"Gestión de tareas y control de calidad"],
    ["commercial","Comercial","ti-chart-bar","COMERCIAL",120,0,"Documentos y cotizaciones comerciales"],
    ["operations-logistics","Operaciones Logísticas","ti-ship","OPERACIONES",130,20,"Seguimiento de operaciones logísticas"],
    ["vessel-charter","Buques","ti-anchor","OPERACIONES",140,20,"Fletamento y gestión de buques"],
    ["cargo-intelligence","Carga","ti-package","OPERACIONES",150,20,"Cálculo de carga y estiba"],
    ["visual-evidence","Evidencia","ti-eye","OPERACIONES",160,20,"Evidencia visual y conteo"],
    ["finance","Finanzas","ti-currency-dollar","FINANZAS",170,60,"Gestión financiera"],
    ["procurement","Compras e Inventario","ti-shopping-cart","OPERACIONES",180,45,"Compras, órdenes e inventario"],
    ["customs","Aduanas","ti-file-invoice","OPERACIONES",190,45,"Gestión aduanera"],
    ["audit","Auditoría","ti-shield","GOBIERNO",200,55,"Registro de auditoría del sistema"],
    ["usuarios","Usuarios","ti-users","ADMIN",210,75,"Directorio de usuarios"],
    ["admin-users","Gestión Usuarios","ti-user-cog","ADMIN",220,90,"Alta y administración de funcionarios"],
    ["admin-access","Cargos y Accesos","ti-lock-cog","ADMIN",225,90,"Definir cargos y asignar módulos"],
    ["admin-images","Imágenes Drive","ti-photo","ADMIN",230,90,"Gestión de imágenes corporativas"],
  ].forEach(r => insMod.run(...r)))();

  // Cargos base de la organización — editables desde la interfaz.
  const insPos = db.prepare(`INSERT OR IGNORE INTO positions
    (code, name, description, default_role, area) VALUES (?,?,?,?,?)`);
  db.transaction(() => [
    ["GERENTE_GENERAL","Gerente General","Dirección ejecutiva de la compañía","SUPER_ADMIN","DIRECCION"],
    ["DIRECTOR_COMERCIAL","Director Comercial","Lidera el área comercial y de ventas","COMMERCIAL_DIRECTOR","COMERCIAL"],
    ["GERENTE_COMERCIAL","Gerente Comercial","Gestión de cuentas y negociación","COMMERCIAL_MANAGER","COMERCIAL"],
    ["AGENTE_COMERCIAL","Agente Comercial","Atención de leads y cotizaciones","COMMERCIAL_AGENT","COMERCIAL"],
    ["DIRECTOR_OPERACIONES","Director de Operaciones","Lidera operaciones portuarias y logísticas","DIRECTOR","OPERACIONES"],
    ["JEFE_OPERACIONES_PORTUARIAS","Jefe de Operaciones Portuarias","Coordina descargue, almacenamiento y despacho","LOGISTICS","OPERACIONES"],
    ["COORDINADOR_LOGISTICO","Coordinador Logístico","Seguimiento de embarques y transporte","LOGISTICS","OPERACIONES"],
    ["CFO","Director Financiero","Dirección financiera y tesorería","CFO","FINANZAS"],
    ["CONTADOR","Contador","Registro contable y conciliaciones","ACCOUNTING","FINANZAS"],
    ["TESORERO","Tesorero","Gestión de pagos y flujo de caja","TREASURY","FINANZAS"],
    ["ANALISTA_COMERCIO_EXTERIOR","Analista de Comercio Exterior","Documentación aduanera e importaciones","LOGISTICS","OPERACIONES"],
    ["OFICIAL_CUMPLIMIENTO","Oficial de Cumplimiento","Verificación KYC y debida diligencia","COMPLIANCE","CUMPLIMIENTO"],
    ["AUDITOR_INTERNO","Auditor Interno","Auditoría de procesos y controles","AUDIT","CUMPLIMIENTO"],
    ["GESTOR_CONTENIDO","Gestor de Contenido","Administración de activos digitales","MEDIA_MANAGER","MEDIA"],
    // ─── GOS-91 · RECURSOS HUMANOS Y SEGURIDAD ──────────────────────────────
    //
    // El dueño: «Sí, crea las áreas de recursos humanos y seguridad.»
    //
    // POR QUÉ HACÍAN FALTA
    //
    // Su respuesta 23 pide informe a esas dos áreas cuando un gasto de caja
    // menor se rechaza por falta de autorización. GOS-90 dejó el informe
    // construido y DICIENDO que no llegaba a nadie, porque el catálogo tenía
    // DIRECCION, COMERCIAL, OPERACIONES, FINANZAS, CUMPLIMIENTO, MEDIA y
    // SANIDAD, y ninguna de las dos.
    //
    // Un área existe en este sistema cuando algún CARGO la declara: `area` es
    // una columna de `positions`, no una tabla. Así que crear el área es crear
    // su cargo.
    //
    // ─── EL NIVEL DEL ROL ES UNA CONCESIÓN, Y POR ESO VA CONSERVADOR ────────
    //
    // `default_role` decide qué puede hacer quien ocupe el cargo, porque
    // `requirePermOrLevel(módulo, acción, N)` deja pasar por nivel. Poner
    // DIRECTOR —75— le abriría de entrada casi todas las puertas del sistema a
    // dos funciones que todavía no tienen módulos propios, y otorgar de más es
    // un defecto, no una comodidad.
    //
    // Y hay un detalle que lo vuelve innecesario: `jefesDelArea` elige el nivel
    // MÁS ALTO DENTRO DE SU ÁREA, no un nivel absoluto. Así que el informe le
    // llega al jefe de recursos humanos aunque su nivel sea bajo: es el más
    // alto de su área porque es el único.
    //
    // Entonces el nivel se elige por lo que cada uno NECESITA HOY:
    //
    //   Recursos Humanos  DIRECTIVO (75). Es el único de los dos que sí
    //                     necesita nivel: el directorio de usuarios —el módulo
    //                     `usuarios`— está en 75, y administrar a la gente es
    //                     su trabajo. Sin eso el cargo no podría hacer lo
    //                     único que ya tiene módulo.
    //
    //   Seguridad         AGENTE (40). Su trabajo en este sistema es verificar
    //                     —estudio de seguridad del despacho, control BASC— y
    //                     recibir el informe disciplinario. Nada de eso exige
    //                     nivel alto, y lo que haga falta se concede por el eje
    //                     de FUNCIONES, que es para lo que existe: así queda
    //                     escrito qué se le dio y por qué, en vez de venir
    //                     regalado con el cargo.
    //
    // Los dos son cargos BASE y el propio comentario de esta siembra lo dice:
    // «editables desde la interfaz». Si el dueño quiere otro nivel, se cambia
    // ahí sin tocar código.
    ["DIRECTOR_RECURSOS_HUMANOS","Director de Recursos Humanos",
     "Administración del personal, descargos y novedades laborales",
     "DIRECTIVO","RECURSOS_HUMANOS"],
    ["ANALISTA_RECURSOS_HUMANOS","Analista de Recursos Humanos",
     "Hojas de vida, contratos y soportes del personal",
     "AGENTE","RECURSOS_HUMANOS"],
    ["JEFE_SEGURIDAD","Jefe de Seguridad",
     "Estudio de seguridad, control de acceso y BASC",
     "AGENTE","SEGURIDAD"],
  ].forEach(r => insPos.run(...r)))();
}

// ─── GOS-08: Eje de acciones, funciones y vigencias ──────────────────────────
// Un permiso es módulo × recurso × acción. Las funciones agrupan permisos y son
// lo que se asigna a un cargo — no módulos sueltos. Sin el eje de acción no se
// puede separar "registra" de "aprueba", y sin eso no hay segregación de funciones.
db.exec(`
  CREATE TABLE IF NOT EXISTS permissions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    module_code TEXT    NOT NULL,
    resource    TEXT    NOT NULL DEFAULT '*',
    action      TEXT    NOT NULL,
    description TEXT,
    UNIQUE(module_code, resource, action)
  );

  CREATE TABLE IF NOT EXISTS functions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT,
    area        TEXT,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS function_permissions (
    function_id   INTEGER NOT NULL REFERENCES functions(id) ON DELETE CASCADE,
    permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY(function_id, permission_id)
  );

  CREATE TABLE IF NOT EXISTS position_functions (
    position_id INTEGER NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
    function_id INTEGER NOT NULL REFERENCES functions(id) ON DELETE CASCADE,
    valid_from  TEXT,
    valid_until TEXT,
    PRIMARY KEY(position_id, function_id)
  );

  -- Excepción por usuario. Siempre lleva motivo y vencimiento: un permiso sin
  -- fecha de caducidad solo crece y nunca se revisa.
  CREATE TABLE IF NOT EXISTS user_functions (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    function_id INTEGER NOT NULL REFERENCES functions(id) ON DELETE CASCADE,
    granted     INTEGER NOT NULL DEFAULT 1,
    -- GOS-45 · SIN el default de reloj que tenía, y a propósito.
    --
    -- Ese default era datetime now, o sea UTC. La columna hermana valid_until
    -- la escribe quien concede como fecha del calendario de la operación, y
    -- las dos se comparan contra el mismo día. Entre las 19:00 y la medianoche
    -- de Bogotá el reloj del servidor ya decía mañana, así que una concesión
    -- no servía y, peor, una REVOCACIÓN de acceso tardaba cinco horas en
    -- morder. Nota: en este archivo el SQL va dentro de una plantilla de
    -- JavaScript, así que estos comentarios no pueden llevar comillas
    -- invertidas ni paréntesis de llamada.
    --
    -- SQLite no conoce zonas horarias, así que ningún default puede ser
    -- correcto acá: la escribe quien concede, en routes/access.js. Queda
    -- NOT NULL sin default para que omitirla falle fuerte y de una, en vez de
    -- guardar en silencio una fecha del calendario equivocado.
    --
    -- En las bases que ya existen el default viejo sigue puesto, porque un
    -- CREATE TABLE IF NOT EXISTS no lo cambia y reconstruir la tabla de
    -- permisos para quitar un default arriesga las concesiones vivas. Por eso
    -- la LECTURA también se defiende: fechaLocal.diaDeVigenciaSql corre al
    -- día de la operación cualquier valor que traiga hora.
    valid_from  TEXT    NOT NULL,
    valid_until TEXT,
    reason      TEXT,
    granted_by  INTEGER REFERENCES users(id),
    granted_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY(user_id, function_id)
  );

  CREATE INDEX IF NOT EXISTS idx_permissions_module   ON permissions(module_code);
  CREATE INDEX IF NOT EXISTS idx_func_perms_function  ON function_permissions(function_id);
  CREATE INDEX IF NOT EXISTS idx_pos_funcs_position   ON position_functions(position_id);
  CREATE INDEX IF NOT EXISTS idx_user_funcs_user      ON user_functions(user_id);
`);

// Vigencia en las asignaciones de módulo que ya existían.
safeAlter("ALTER TABLE position_modules ADD COLUMN valid_from TEXT");
safeAlter("ALTER TABLE position_modules ADD COLUMN valid_until TEXT");
safeAlter("ALTER TABLE role_modules     ADD COLUMN valid_from TEXT");
safeAlter("ALTER TABLE role_modules     ADD COLUMN valid_until TEXT");
safeAlter("ALTER TABLE user_modules     ADD COLUMN valid_until TEXT");
safeAlter("ALTER TABLE user_modules     ADD COLUMN reason TEXT");

// Permisos por módulo. Cada módulo declara qué acciones tienen sentido en él.
{
  const ACTIONS = {
    VER:      "Consultar",
    CREAR:    "Registrar nuevos",
    EDITAR:   "Modificar existentes",
    APROBAR:  "Aprobar o autorizar",
    ANULAR:   "Anular o eliminar",
    EXPORTAR: "Exportar o descargar",
  };
  const RWX  = ["VER", "CREAR", "EDITAR", "EXPORTAR"];
  const FULL = ["VER", "CREAR", "EDITAR", "APROBAR", "ANULAR", "EXPORTAR"];

  const MODULE_ACTIONS = {
    "dashboard": ["VER"],
    "operations": FULL,
    "clients": FULL,
    "gos-leads": FULL,
    "quote-leads": FULL,
    "sco": FULL,
    "fco": FULL,
    "spa": FULL,
    // ANULAR agregado en GOS-24. `DELETE /price-center/products/:id` archiva
    // un producto, y archivar no es editarlo: lo saca de toda cotización que
    // se haga desde ese momento. La acción existía en la ruta y no en la
    // tabla, así que ninguna función podía concederla y el borrado quedaba
    // reservado a los dos administradores en silencio: la unión de ejes
    // degeneraba a solo-nivel sin avisar.
    "price-center": [...RWX, "ANULAR"],
    "media-center": ["VER", "CREAR", "EDITAR", "ANULAR", "EXPORTAR"],
    "tasks": FULL,
    "commercial": FULL,
    "operations-logistics": FULL,
    "vessel-charter": FULL,
    // APROBAR agregado en GOS-24: `POST /calculations/:id/confirm` confirma
    // un cálculo de estiba, y confirmar es aprobar —de ahí sale cómo se carga
    // el buque—. La acción se usaba en la ruta y no existía en la tabla.
    "cargo-intelligence": [...RWX, "APROBAR"],
    // APROBAR agregado en GOS-24: revisar una evidencia y resolver una
    // discrepancia de conteo son decisiones, no ediciones. Quien cuenta no es
    // quien declara que el conteo está bien.
    "visual-evidence": ["VER", "CREAR", "EDITAR", "APROBAR", "ANULAR", "EXPORTAR"],
    "finance": FULL,
    "procurement": FULL,
    "customs": FULL,
    "audit": ["VER", "EXPORTAR"],
    "usuarios": ["VER", "EXPORTAR"],
    "admin-users": ["VER", "CREAR", "EDITAR", "ANULAR"],
    "admin-access": ["VER", "CREAR", "EDITAR", "APROBAR"],
    "admin-images": RWX,
  };

  // ─── GOS-48 · Verbos propios para las puertas altas ──────────────────────
  //
  // EL DEFECTO (GRAVE 3 del auditor de seguridad)
  //
  // Quince verbos del sistema los usaban DOS O MÁS puertas con niveles
  // distintos, y `canByEither` concede si la función trae el verbo, sin mirar
  // cuál de las puertas se está cruzando. Así que conceder la función para la
  // puerta baja abría la alta.
  //
  // Lo que eso abría de verdad, comprobado contra el sembrado de funciones:
  //
  //   CONSULTA_GENERAL      "Ver tablero, clientes y documentos sin modificar"
  //     -> clients.VER, y con eso el EXPEDIENTE KYC completo (nivel 65):
  //        documentos de identidad, historia de ciclo de vida, notas.
  //
  //   COMERCIAL_REGISTRO    "Crear y editar leads, cotizaciones y documentos"
  //     -> commercial.CREAR y EDITAR, y con eso la MATRIZ DE PRECIOS
  //        (nivel 70), que fija el precio mínimo autorizado de toda
  //        cotización. Un auxiliar comercial podía mover el piso de precio.
  //
  //   COMPRAS_SOLICITUD     "Crear solicitudes de compra"
  //     -> procurement.CREAR, y con eso EMITIR una orden de compra (45) y
  //        crear bodegas (65). Quien pide no debe poder ordenar: este sistema
  //        tiene un motor de segregación de funciones entero para eso.
  //
  //   OPERACION_REGISTRO    "Registrar operaciones, buques, carga y evidencia"
  //     -> vessel-charter.VER, y con eso los FINANCIEROS de una fijación
  //        (nivel 60); y visual-evidence.VER, y con eso la configuración de
  //        proveedores de IA (nivel 80).
  //
  //   FINANZAS_REGISTRO     "Registrar documentos y soportes contables"
  //     -> finance.CREAR, y con eso crear ENTES JURÍDICOS (nivel 70).
  //
  // LA CORRECCIÓN, Y POR QUÉ ASÍ Y NO QUITANDO EL EJE
  //
  // Lo rápido era quitarle el eje de funciones a las puertas altas y dejarlas
  // de nivel puro, como se hizo en `clients.js` y `firmas.js`. Acá no sirve:
  // devolvería el problema que GOS-24 resolvió, que es tener que subirle el
  // nivel de rol a alguien —y arrastrar con eso todo lo demás que el nivel
  // concede— para darle una capacidad puntual.
  //
  // Así que cada puerta tiene su propio verbo, y la concesión es independiente.
  // El nombre del verbo sale del RECURSO que la puerta guarda, que es lo que
  // los nombres de las constantes ya decían informalmente: `verIA`, `verInv`,
  // `crear70`. Es decisión técnica, no de negocio: no cambia quién puede qué,
  // solo deja de confundir dos puertas distintas.
  //
  // LA PUERTA MÁS BAJA CONSERVA EL VERBO SIMPLE
  //
  // A propósito: así ninguna concesión que hoy existe pierde nada de lo que
  // su función declara. Lo único que se cierra es la escalada, que es el
  // defecto. Y nadie que tuviera acceso POR NIVEL pierde acceso: el nivel
  // sigue igual en las dos puertas.
  const VERBOS_DE_PUERTA_ALTA = {
    clients: [
      ["CREAR_EXPEDIENTE",  "Agregar países, productos, notas y bitácora al expediente del cliente"],
      ["EDITAR_EXPEDIENTE", "Editar las notas del expediente del cliente"],
    ],
    commercial: [
      ["VER_TARIFA",   "Ver la matriz de precios y las reglas comerciales"],
      ["CREAR_TARIFA", "Crear entradas de la matriz de precios y reglas comerciales"],
    ],
    finance: [
      ["VER_CONSOLIDADO", "Ver el consolidado financiero, las facturas y el corte por país"],
      ["CREAR_ENTE",      "Crear entes jurídicos"],
    ],
    // GOS-61/62 · Dos puertas altas que compartían el verbo `management.APROBAR`
    // con otra de nivel 65. Dos puertas con el mismo verbo y niveles distintos
    // son una escalada: `canByEither` concede si la función trae el verbo y no
    // sabe cuál puerta se está cruzando, así que conceder la función para la
    // baja abre la alta. Lo cazó `tests/un-verbo-una-puerta.test.js`, que es la
    // tercera vez que ese trinquete me corrige.
    management: [
      ["EDITAR_CALENDARIO", "Cargar excepciones al calendario de festivos, que mueven todos los plazos legales en días hábiles"],
    ],
    procurement: [
      // GOS-67 · Aceptar un servicio es lo que habilita su pago, así que no
      // comparte puerta con editar un borrador. No puede ser `EDITAR` con otro
      // nivel: el mismo verbo con dos niveles es una escalada.
      ["ACEPTAR_SERVICIO",  "Dar conformidad a un servicio prestado, que es lo que habilita su pago"],
      ["VER_INVENTARIO",    "Ver bodegas, ítems, kárdex y existencias"],
      ["CREAR_INVENTARIO",  "Emitir órdenes de compra y crear ítems de inventario"],
      ["EDITAR_INVENTARIO", "Registrar entradas de mercancía y movimientos de bodega"],
      ["CREAR_BODEGA",      "Crear bodegas"],
      ["VER_EVENTOS",       "Ver la bitácora de eventos de compras e inventario"],
    ],
    "quote-leads": [
      ["VER_LEADS",         "Ver la lista de solicitudes de cotización"],
      ["VER_DETALLE",       "Ver el detalle de una solicitud y la lista de agentes"],
      ["EDITAR_ASIGNACION", "Asignar un agente a una solicitud de cotización"],
    ],
    "vessel-charter": [
      ["VER_FLETAMENTO",   "Ver contratos de fletamento, fijaciones, alertas y tablero"],
      ["VER_LAYTIME",      "Ver los eventos de laytime de un viaje"],
      ["VER_DOCUMENTOS",   "Ver los documentos de un buque"],
      ["VER_FINANCIERO",   "Ver los financieros de una fijación"],
      ["CREAR_BUQUE",      "Registrar buques, documentos de buque, contratos y viajes"],
      ["CREAR_FINANCIERO", "Crear versiones y financieros de una fijación"],
      ["EDITAR_VIAJE",     "Editar un viaje y calcular su laytime"],
      ["EDITAR_BUQUE",     "Editar buques y contratos de fletamento"],
      ["EDITAR_FIJACION",  "Editar una fijación"],
    ],
    "visual-evidence": [
      ["VER_IA", "Ver la configuración de proveedores de inteligencia artificial"],
    ],
  };

  const insPerm = db.prepare(
    "INSERT OR IGNORE INTO permissions (module_code, resource, action, description) VALUES (?,'*',?,?)");
  db.transaction(() => {
    for (const [mod, actions] of Object.entries(MODULE_ACTIONS)) {
      for (const a of actions) insPerm.run(mod, a, ACTIONS[a]);
    }
    // GOS-48 · Los verbos propios de las puertas altas traen su propia
    // descripción, que dice el recurso: es lo que el super usuario lee en la
    // pantalla de accesos para saber qué está concediendo.
    for (const [mod, verbos] of Object.entries(VERBOS_DE_PUERTA_ALTA)) {
      for (const [a, desc] of verbos) insPerm.run(mod, a, desc);
    }

    // ─── GOS-69 · Los permisos POR RECURSO ────────────────────────────────
    //
    // La columna `resource` existía con '*' en las 245 filas y nadie la leía.
    // Ahora el resolvedor la usa, y estas son las primeras filas que la
    // estrenan.
    //
    // POR QUÉ ESTAS CINCO Y NO OTRAS
    //
    // Son exactamente las guardas que la cola de trabajo anotó como «se quedan
    // en el eje de nivel» porque migrarlas habría concedido de más: dentro de
    // `clients`, archivar un expediente, vincular empresas entre sí, agregar
    // tipos de documento al catálogo y el borrado permanente comparten el verbo
    // con el alta de un cliente cualquiera.
    //
    // Con recurso son permisos distintos, así que se pueden conceder uno por
    // uno sin abrir el resto.
    //
    // ESTO NO CAMBIA QUIÉN PUEDE QUÉ HOY
    //
    // Las filas se crean pero NADIE las tiene concedidas, y una puerta por
    // recurso no la satisface un permiso '*' —ver `clave()` en
    // services/permissionAccess.js—. Así que esas cinco guardas siguen
    // decidiendo por el nivel exactamente como decidían. Lo que se gana es que
    // ahora SE PUEDEN conceder.
    const insRecurso = db.prepare(
      `INSERT OR IGNORE INTO permissions (module_code, resource, action, description)
       VALUES (?,?,?,?)`);
    for (const [mod, recurso, accion, desc] of [
      ["clients", "expediente", "ARCHIVAR",
       "Archivar o poner en espera el expediente de un cliente"],
      ["clients", "expediente", "BORRAR",
       "Borrado permanente del expediente de un cliente (tiene ADR propio)"],
      ["clients", "catalogo", "CREAR",
       "Agregar tipos de documento al catálogo de clientes, que afecta a todos"],
      ["clients", "vinculo", "CREAR",
       "Vincular dos empresas entre sí en el maestro de clientes"],
      ["clients", "vinculo", "BORRAR",
       "Deshacer el vínculo entre dos empresas"],
    ]) insRecurso.run(mod, recurso, accion, desc);
  })();

  // Funciones base — agrupadores reutilizables que se asignan a los cargos.
  const insFn = db.prepare(
    "INSERT OR IGNORE INTO functions (code, name, description, area) VALUES (?,?,?,?)");
  db.transaction(() => [
    ["CONSULTA_GENERAL","Consulta general","Ver tablero, clientes y documentos sin modificar","GENERAL"],
    ["COMERCIAL_REGISTRO","Registro comercial","Crear y editar leads, cotizaciones y documentos comerciales","COMERCIAL"],
    ["COMERCIAL_APROBACION","Aprobación comercial","Aprobar cotizaciones y documentos comerciales","COMERCIAL"],
    ["CLIENTES_ALTA","Alta de clientes","Registrar y editar clientes","COMERCIAL"],
    ["CLIENTES_APROBACION_KYC","Aprobación KYC","Aprobar la verificación de clientes","CUMPLIMIENTO"],
    ["OPERACION_REGISTRO","Registro operativo","Registrar operaciones, buques, carga y evidencia","OPERACIONES"],
    ["OPERACION_APROBACION","Aprobación operativa","Aprobar y cerrar operaciones","OPERACIONES"],
    ["INVENTARIO_MOVIMIENTO","Movimiento de inventario","Registrar entradas y salidas de bodega","OPERACIONES"],
    ["INVENTARIO_AJUSTE","Ajuste de inventario","Ajustar saldos de inventario","OPERACIONES"],
    ["COMPRAS_SOLICITUD","Solicitud de compra","Crear solicitudes de compra","OPERACIONES"],
    ["COMPRAS_APROBACION","Aprobación de compras","Aprobar órdenes de compra","FINANZAS"],
    ["PROVEEDORES_ALTA","Alta de proveedores","Registrar y editar proveedores","OPERACIONES"],
    ["FINANZAS_REGISTRO","Registro contable","Registrar documentos y soportes contables","FINANZAS"],
    ["FINANZAS_APROBACION","Aprobación financiera","Aprobar pagos y documentos financieros","FINANZAS"],
    ["ADUANAS_GESTION","Gestión aduanera","Gestionar trámites y documentos de aduana","OPERACIONES"],
    ["AUDITORIA_CONSULTA","Consulta de auditoría","Ver el registro de auditoría del sistema","CUMPLIMIENTO"],
    ["MEDIA_GESTION","Gestión de contenido","Administrar activos digitales","MEDIA"],
    ["ADMIN_USUARIOS","Administración de usuarios","Crear funcionarios y asignarles cargo","ADMIN"],
    // GOS-349 · Respuesta del dueño: «o mejor créame un usuario de seguridad que
    // tenga la facultad de agregar y eliminar usuarios, para asignar a una
    // persona que solo active y desactive SIN QUITARLE PODERES AL SUPERUSUARIO;
    // puede ser de recursos humanos o del área de seguridad.»
    //
    // Es una FUNCIÓN y no un rol nuevo justamente por esa frase: una función se
    // concede a una persona y no le quita nada a nadie. Un rol habría que
    // insertarlo en la escala de niveles, y eso reparte poder en sitios que él
    // no pidió tocar.
    ["SEGURIDAD_DE_ACCESOS","Seguridad de accesos","Dar de alta a una persona y activarla o desactivarla, sin administrar el resto del sistema","CUMPLIMIENTO"],
    ["ADMIN_ACCESOS","Administración de accesos","Definir cargos, funciones y permisos","ADMIN"],
  ].forEach(r => insFn.run(...r)))();

  // Permisos de cada función.
  const fnId   = (c) => db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const permId = (m, a) => db.prepare("SELECT id FROM permissions WHERE module_code=? AND action=?").get(m, a)?.id;
  const insFP  = db.prepare("INSERT OR IGNORE INTO function_permissions (function_id, permission_id) VALUES (?,?)");

  const GRANTS = {
    CONSULTA_GENERAL:        [["dashboard","VER"],["clients","VER"],["sco","VER"],["fco","VER"],["price-center","VER"]],
    // GOS-48 · Se le quitó `commercial.EDITAR`, y es a propósito.
    //
    // Ese verbo tiene UNA sola puerta en todo el sistema: `PATCH /price-matrix/:id`
    // y `PATCH /rules/:id`, de nivel 70. La descripción de esta función dice
    // «crear y editar leads, cotizaciones y documentos comerciales» y no
    // menciona la matriz de precios. Concederlo dejaba a un auxiliar comercial
    // de nivel 40 cambiando el precio mínimo autorizado de toda cotización.
    //
    // No es una escalada por verbo compartido como las otras catorce: es una
    // concesión que simplemente no correspondía. Pasó a `CONDICIONES_COMERCIALES`,
    // que es la función cuyo nombre sí lo cubre.
    //
    // A quien tenga esta función y nivel 70 o más no le cambia nada: el nivel
    // sigue abriendo la puerta.
    COMERCIAL_REGISTRO:      [["commercial","VER"],["commercial","CREAR"],["quote-leads","VER"],["quote-leads","CREAR"],["quote-leads","EDITAR"],["gos-leads","VER"],["gos-leads","CREAR"],["gos-leads","EDITAR"],["sco","CREAR"],["sco","EDITAR"],["fco","CREAR"],["fco","EDITAR"]],
    COMERCIAL_APROBACION:    [["commercial","APROBAR"],["sco","APROBAR"],["fco","APROBAR"],["spa","APROBAR"],["quote-leads","APROBAR"]],
    CLIENTES_ALTA:           [["clients","VER"],["clients","CREAR"],["clients","EDITAR"]],
    CLIENTES_APROBACION_KYC: [["clients","APROBAR"],["gos-leads","APROBAR"]],
    OPERACION_REGISTRO:      [["operations","VER"],["operations","CREAR"],["operations","EDITAR"],["operations-logistics","VER"],["operations-logistics","CREAR"],["operations-logistics","EDITAR"],["vessel-charter","VER"],["vessel-charter","CREAR"],["vessel-charter","EDITAR"],["cargo-intelligence","VER"],["cargo-intelligence","CREAR"],["visual-evidence","VER"],["visual-evidence","CREAR"]],
    OPERACION_APROBACION:    [["operations","APROBAR"],["operations-logistics","APROBAR"],["vessel-charter","APROBAR"]],
    INVENTARIO_MOVIMIENTO:   [["procurement","VER"],["procurement","CREAR"],["procurement","EDITAR"]],
    INVENTARIO_AJUSTE:       [["procurement","APROBAR"],["procurement","ANULAR"]],
    COMPRAS_SOLICITUD:       [["procurement","VER"],["procurement","CREAR"]],
    COMPRAS_APROBACION:      [["procurement","APROBAR"]],
    PROVEEDORES_ALTA:        [["procurement","VER"],["procurement","CREAR"],["procurement","EDITAR"]],
    FINANZAS_REGISTRO:       [["finance","VER"],["finance","CREAR"],["finance","EDITAR"],["finance","EXPORTAR"]],
    FINANZAS_APROBACION:     [["finance","APROBAR"],["finance","ANULAR"]],
    ADUANAS_GESTION:         [["customs","VER"],["customs","CREAR"],["customs","EDITAR"],["customs","EXPORTAR"]],
    AUDITORIA_CONSULTA:      [["audit","VER"],["audit","EXPORTAR"]],
    MEDIA_GESTION:           [["media-center","VER"],["media-center","CREAR"],["media-center","EDITAR"],["media-center","ANULAR"],["media-center","EXPORTAR"]],
    ADMIN_USUARIOS:          [["admin-users","VER"],["admin-users","CREAR"],["admin-users","EDITAR"],["usuarios","VER"]],
    // SIN `EDITAR`, y es la mitad del diseño: editar un usuario permite
    // cambiarle el ROL, así que quien solo debe activar y desactivar podría
    // ascenderse a sí mismo o ascender a otro. Ésa es la diferencia entre
    // «seguridad de accesos» y «administración de usuarios», y es lo que hace
    // que las dos funciones existan por separado en vez de una sola más cómoda.
    SEGURIDAD_DE_ACCESOS:    [["admin-users","VER"],["admin-users","CREAR"],["admin-users","ANULAR"],["usuarios","VER"]],
    ADMIN_ACCESOS:           [["admin-access","VER"],["admin-access","CREAR"],["admin-access","EDITAR"],["admin-access","APROBAR"]],
  };
  // ─── GOS-48 · Qué recibe cada función de los verbos nuevos ───────────────
  //
  // LA REGLA QUE SEGUÍ, Y POR QUÉ
  //
  // Una función recibe un verbo de puerta alta solo si su PROPIA DESCRIPCIÓN
  // —la que está escrita arriba, en el sembrado de funciones— cubre ese
  // recurso. Donde la descripción no lo dice, no se concede, y la puerta queda
  // accesible solo por nivel, que es exactamente como estaba DISEÑADA.
  //
  // Eso no le quita acceso a nadie que lo tuviera legítimamente: quien pasaba
  // por nivel sigue pasando por nivel. Lo único que se cierra es la escalada.
  //
  // Y donde dudé, no concedí. Conceder de menos lo arregla una línea cuando el
  // dueño lo pida; conceder de más es el defecto que estoy cerrando. Las
  // preguntas quedan al final de este bloque.
  const GRANTS_PUERTA_ALTA = {
    // "Aprobación KYC: aprobar la verificación de clientes". No se puede
    // aprobar lo que no se puede leer: el expediente es el insumo de esa
    // decisión. No es un supuesto, es una necesidad de la propia función.
    CLIENTES_APROBACION_KYC: [["clients", "CREAR_EXPEDIENTE"],
                              ["clients", "EDITAR_EXPEDIENTE"]],

    // "Configurar condiciones comerciales" ES la matriz de precios y las
    // reglas, así que esos verbos le pertenecen por nombre. La concesión NO va
    // acá: esa función se crea en `db/schema/operationTerms.js`, que se carga
    // unas ochocientas líneas después, así que acá `fnId` devolvería
    // `undefined` y la concesión se saltaría EN SILENCIO. Está en ese archivo,
    // junto a la función.

    // "Movimiento de inventario: registrar entradas y salidas de bodega". El
    // inventario es su materia. NO recibe CREAR_BODEGA: crear una bodega no es
    // moverla, y es la decisión de dónde se guarda la carga.
    INVENTARIO_MOVIMIENTO:   [["procurement", "VER_INVENTARIO"],
                              ["procurement", "EDITAR_INVENTARIO"]],

    // "Ajuste de inventario" ya tiene APROBAR y ANULAR; ver el kárdex y las
    // existencias es el insumo de cualquier ajuste.
    INVENTARIO_AJUSTE:       [["procurement", "VER_INVENTARIO"],
                              ["procurement", "VER_EVENTOS"]],

    // "Aprobación de compras: aprobar órdenes de compra". Emitir la orden y
    // ver su bitácora son parte de eso. Es justo lo que COMPRAS_SOLICITUD
    // —"crear solicitudes"— NO debe poder hacer: quien pide no ordena.
    COMPRAS_APROBACION:      [["procurement", "CREAR_INVENTARIO"],
                              ["procurement", "VER_INVENTARIO"],
                              ["procurement", "VER_EVENTOS"]],

    // "Crear y editar leads, cotizaciones y documentos comerciales". Los leads
    // están nombrados, así que la lista, el detalle y la asignación le
    // pertenecen.
    COMERCIAL_REGISTRO:      [["quote-leads", "VER_LEADS"],
                              ["quote-leads", "VER_DETALLE"],
                              ["quote-leads", "EDITAR_ASIGNACION"]],

    // "Registrar operaciones, buques, carga y evidencia". Buques está
    // nombrado, así que el buque, sus documentos, el viaje y el laytime le
    // pertenecen. NO recibe nada de FIJACIÓN ni de FINANCIERO: el dinero de un
    // fletamento no está en su descripción, y es lo que la puerta de nivel 60
    // guarda a propósito.
    OPERACION_REGISTRO:      [["vessel-charter", "VER_FLETAMENTO"],
                              ["vessel-charter", "VER_LAYTIME"],
                              ["vessel-charter", "VER_DOCUMENTOS"],
                              ["vessel-charter", "CREAR_BUQUE"],
                              ["vessel-charter", "EDITAR_VIAJE"],
                              ["vessel-charter", "EDITAR_BUQUE"]],

    // "Aprobar y cerrar operaciones" ya fija el contrato (APROBAR, nivel 70),
    // así que editar la fijación y ver sus financieros le corresponden.
    OPERACION_APROBACION:    [["vessel-charter", "VER_FINANCIERO"],
                              ["vessel-charter", "CREAR_FINANCIERO"],
                              ["vessel-charter", "EDITAR_FIJACION"]],

    // "Aprobación financiera: aprobar pagos y documentos financieros". Ver el
    // consolidado y las facturas es el insumo de esa aprobación.
    FINANZAS_APROBACION:     [["finance", "VER_CONSOLIDADO"]],
  };

  // LO QUE A PROPÓSITO NO RECIBE NINGUNA FUNCIÓN, Y HAY QUE PREGUNTARLE AL
  // DUEÑO SI DEBERÍA:
  //
  //   finance.CREAR_ENTE         crear un ente jurídico. Es constituir la
  //                              figura con la que se factura; no hay función
  //                              cuyo nombre lo cubra. Queda en nivel 70.
  //   procurement.CREAR_BODEGA   crear una bodega. Queda en nivel 65.
  //   visual-evidence.VER_IA     configuración de proveedores de IA. Queda en
  //                              nivel 80, que es donde estaba pensada.
  //
  // Las tres siguen alcanzables por nivel, igual que antes. Lo que ya no pasa
  // es que una función de registro las abra de refilón.
  db.transaction(() => {
    for (const [fn, perms] of Object.entries(GRANTS)) {
      const f = fnId(fn);
      if (!f) continue;
      for (const [m, a] of perms) { const p = permId(m, a); if (p) insFP.run(f, p); }
    }
    for (const [fn, perms] of Object.entries(GRANTS_PUERTA_ALTA)) {
      const f = fnId(fn);
      if (!f) continue;
      for (const [m, a] of perms) { const p = permId(m, a); if (p) insFP.run(f, p); }
    }
  })();
}

// ─── GOS-09: Segregación de funciones, dimensiones y auditoría de permisos ───
db.exec(`
  -- Un riesgo SoD es la combinación de dos funciones que no deben convivir.
  -- Un riesgo de acción crítica se dispara con una sola función.
  CREATE TABLE IF NOT EXISTS sod_risks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT,
    level       TEXT    NOT NULL DEFAULT 'ALTO',
    risk_type   TEXT    NOT NULL DEFAULT 'SOD',
    active      INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS sod_risk_functions (
    risk_id     INTEGER NOT NULL REFERENCES sod_risks(id) ON DELETE CASCADE,
    function_id INTEGER NOT NULL REFERENCES functions(id) ON DELETE CASCADE,
    side        TEXT    NOT NULL DEFAULT 'A',
    PRIMARY KEY(risk_id, function_id)
  );

  CREATE TABLE IF NOT EXISTS sod_violations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    risk_id     INTEGER NOT NULL REFERENCES sod_risks(id) ON DELETE CASCADE,
    detected_at TEXT    NOT NULL DEFAULT (datetime('now')),
    origin      TEXT,
    status      TEXT    NOT NULL DEFAULT 'ABIERTA',
    UNIQUE(user_id, risk_id)
  );

  -- Un riesgo que no se puede eliminar se acepta con control compensatorio
  -- y dueño nombrado. Nunca se ignora en silencio.
  CREATE TABLE IF NOT EXISTS sod_mitigations (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    violation_id   INTEGER NOT NULL REFERENCES sod_violations(id) ON DELETE CASCADE,
    control_desc   TEXT    NOT NULL,
    owner_id       INTEGER REFERENCES users(id),
    periodicity    TEXT,
    expires_at     TEXT,
    approved_by    INTEGER REFERENCES users(id),
    approved_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Dimensiones organizacionales: empresa, puerto, bodega, línea de negocio.
  CREATE TABLE IF NOT EXISTS dimensions (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    dim_type  TEXT    NOT NULL,
    code      TEXT    NOT NULL,
    name      TEXT    NOT NULL,
    parent_id INTEGER REFERENCES dimensions(id),
    active    INTEGER NOT NULL DEFAULT 1,
    UNIQUE(dim_type, code)
  );

  CREATE TABLE IF NOT EXISTS user_dimensions (
    user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dimension_id        INTEGER NOT NULL REFERENCES dimensions(id) ON DELETE CASCADE,
    include_descendants INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(user_id, dimension_id)
  );

  -- Toda modificación de permisos queda registrada con motivo.
  CREATE TABLE IF NOT EXISTS permission_audit (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id     INTEGER REFERENCES users(id),
    target_type  TEXT    NOT NULL,
    target_id    TEXT    NOT NULL,
    object_type  TEXT    NOT NULL,
    object_ref   TEXT,
    action       TEXT    NOT NULL,
    old_value    TEXT,
    new_value    TEXT,
    reason       TEXT,
    sod_note     TEXT,
    ip           TEXT,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );


  CREATE INDEX IF NOT EXISTS idx_sod_viol_user    ON sod_violations(user_id);
  CREATE INDEX IF NOT EXISTS idx_user_dims_user   ON user_dimensions(user_id);
  CREATE INDEX IF NOT EXISTS idx_permaudit_target ON permission_audit(target_type, target_id);
`);

// Riesgos de segregación propios de una importadora con operación portuaria.
{
  const insRisk = db.prepare(
    "INSERT OR IGNORE INTO sod_risks (code, name, description, level, risk_type) VALUES (?,?,?,?,?)");
  const RISKS = [
    ["SOD_PROV_PAGO","Crear proveedor y aprobar pagos","Permite inventar un proveedor y autorizarle pagos a sí mismo.","CRITICO","SOD",["PROVEEDORES_ALTA","FINANZAS_APROBACION"]],
    ["SOD_PROV_FACTURA","Crear proveedor y registrar facturas","Permite crear un proveedor ficticio y cargarle facturas.","ALTO","SOD",["PROVEEDORES_ALTA","FINANZAS_REGISTRO"]],
    ["SOD_RECIBE_AJUSTA","Recibir mercancía y ajustar inventario","Permite ocultar faltantes ajustando el saldo que uno mismo recibió.","CRITICO","SOD",["INVENTARIO_MOVIMIENTO","INVENTARIO_AJUSTE"]],
    ["SOD_CLIENTE_KYC","Crear cliente y aprobar su verificación","Permite dar de alta un cliente y aprobarle el KYC sin revisión independiente.","ALTO","SOD",["CLIENTES_ALTA","CLIENTES_APROBACION_KYC"]],
    ["SOD_COTIZA_APRUEBA","Cotizar y aprobar la cotización","Permite fijar precios y autorizarlos sin control comercial.","ALTO","SOD",["COMERCIAL_REGISTRO","COMERCIAL_APROBACION"]],
    ["SOD_COMPRA_APRUEBA","Solicitar y aprobar compras","Permite ordenar compras sin autorización de un tercero.","CRITICO","SOD",["COMPRAS_SOLICITUD","COMPRAS_APROBACION"]],
    ["SOD_REGISTRA_APRUEBA_FIN","Registrar y aprobar documentos financieros","Permite registrar un pago y aprobarlo sin segunda firma.","CRITICO","SOD",["FINANZAS_REGISTRO","FINANZAS_APROBACION"]],
    ["SOD_OPERA_APRUEBA","Registrar y aprobar operaciones","Permite cerrar la propia operación sin revisión.","MEDIO","SOD",["OPERACION_REGISTRO","OPERACION_APROBACION"]],
    ["SOD_USUARIOS_ACCESOS","Crear usuarios y definir sus permisos","Permite crear una cuenta y auto-asignarle cualquier acceso.","CRITICO","SOD",["ADMIN_USUARIOS","ADMIN_ACCESOS"]],
    ["CRIT_AJUSTE_INVENTARIO","Ajuste de inventario","Acción sensible: modifica saldos sin contrapartida documental.","ALTO","ACCION_CRITICA",["INVENTARIO_AJUSTE"]],
    ["CRIT_ADMIN_ACCESOS","Administración de accesos","Acción sensible: define quién puede hacer qué en todo el sistema.","ALTO","ACCION_CRITICA",["ADMIN_ACCESOS"]],
  ];
  const insRF = db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id, function_id, side) VALUES (?,?,?)");
  const fnId  = (c) => db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  db.transaction(() => {
    for (const [code, name, desc, level, type, fns] of RISKS) {
      insRisk.run(code, name, desc, level, type);
      const rid = db.prepare("SELECT id FROM sod_risks WHERE code=?").get(code)?.id;
      if (!rid) continue;
      fns.forEach((f, i) => { const id = fnId(f); if (id) insRF.run(rid, id, i === 0 ? "A" : "B"); });
    }
  })();

  // Dimensiones base: líneas de negocio y puertos de operación.
  const insDim = db.prepare("INSERT OR IGNORE INTO dimensions (dim_type, code, name) VALUES (?,?,?)");
  db.transaction(() => [
    ["LINEA_NEGOCIO","FERTILIZANTES","Fertilizantes"],
    ["LINEA_NEGOCIO","GRANOS","Granos"],
    ["LINEA_NEGOCIO","CARNES","Carnes"],
    ["LINEA_NEGOCIO","POLLO","Pollo"],
    ["PUERTO","SPRB","Barranquilla — SPRB"],
    ["PUERTO","CTG","Cartagena"],
    ["PUERTO","SMR","Santa Marta"],
    ["PUERTO","BUN","Buenaventura"],
    ["SEDE","BOG","Bogotá D.C."],
    ["SEDE","BAQ","Barranquilla"],
  ].forEach(r => insDim.run(...r)))();
}

// Módulo de seguridad en el catálogo.
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('admin-security','Seguridad','ti-shield-lock','ADMIN',227,90,
          'Segregación de funciones, matriz de riesgos y auditoría de permisos')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code, resource, action, description) VALUES (?,'*',?,?)");
  [["VER","Consultar"],["EDITAR","Modificar"],["APROBAR","Aceptar riesgos"],["EXPORTAR","Exportar"]]
    .forEach(([a, d]) => p.run("admin-security", a, d));
  const f = db.prepare("SELECT id FROM functions WHERE code='ADMIN_ACCESOS'").get();
  if (f) {
    const ins = db.prepare("INSERT OR IGNORE INTO function_permissions (function_id, permission_id) VALUES (?,?)");
    db.prepare("SELECT id FROM permissions WHERE module_code='admin-security'").all()
      .forEach(x => ins.run(f.id, x.id));
  }
}

// ─── GOS-10: Operación portuaria ─────────────────────────────────────────────
require("./schema/portOperations")(db, safeAlter);

// Módulo de operación portuaria en el catálogo, con sus permisos y funciones.
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('port-ops','Operación Portuaria','ti-crane','OPERACIONES',135,45,
          'Órdenes de cargue, ciclo del camión, báscula, bodega, equipos y cuadrillas')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code, resource, action, description) VALUES ('port-ops','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar"],["EDITAR","Modificar y pesar"],
   ["APROBAR","Autorizar órdenes de cargue"],["ANULAR","Anular comprobantes"],["EXPORTAR","Exportar"]]
    .forEach(([a,d]) => p.run(a,d));

  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["PORTUARIA_BASCULA","Operación de báscula","Pesar camiones y emitir tiquetes","OPERACIONES"],
   ["PORTUARIA_DESPACHO","Despacho portuario","Emitir planillas y pases de salida","OPERACIONES"],
   ["PORTUARIA_AUTORIZA","Autorización de cargue","Autorizar órdenes de cargue","OPERACIONES"],
   ["PORTUARIA_EQUIPOS","Equipos y cuadrillas","Registrar uso de equipos y cuadrillas","OPERACIONES"],
  ].forEach(r => insFn.run(...r));

  const fid = c => db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid = a => db.prepare("SELECT id FROM permissions WHERE module_code='port-ops' AND action=?").get(a)?.id;
  const ins = db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  const GR = {
    PORTUARIA_BASCULA:  ["VER","CREAR","EDITAR"],
    PORTUARIA_DESPACHO: ["VER","CREAR","EDITAR","EXPORTAR"],
    PORTUARIA_AUTORIZA: ["VER","APROBAR","ANULAR"],
    PORTUARIA_EQUIPOS:  ["VER","CREAR","EDITAR"],
  };
  for (const [f, acts] of Object.entries(GR)) {
    const f_ = fid(f); if (!f_) continue;
    acts.forEach(a => { const p_ = pid(a); if (p_) ins.run(f_, p_); });
  }

  // Pesar y autorizar órdenes no deben convivir: quien pesa no autoriza lo que pesa.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_PESA_AUTORIZA','Pesar y autorizar órdenes de cargue',
            'Permite autorizar una orden y luego pesarla uno mismo sin control.','ALTO','SOD')`).run();
  const rid = db.prepare("SELECT id FROM sod_risks WHERE code='SOD_PESA_AUTORIZA'").get()?.id;
  const insRF = db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if (rid) { const a=fid("PORTUARIA_BASCULA"), b=fid("PORTUARIA_AUTORIZA");
             if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B"); }
}

// ─── GOS-11: Reportes al cliente ─────────────────────────────────────────────
require("./schema/clientReports")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('client-reports','Reportes al Cliente','ti-report','COMERCIAL',95,40,
          'Qué recibe cada cliente según tipo de carga y de operación')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('client-reports','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar operaciones y documentos"],["EDITAR","Modificar"],
   ["APROBAR","Autorizar entrega al cliente"],["ANULAR","Anular"],["EXPORTAR","Entregar al cliente"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  insFn.run("CLIENTE_REPORTES","Reportes al cliente","Preparar y entregar reportes al cliente","COMERCIAL");
  insFn.run("CLIENTE_REPORTES_APRUEBA","Aprobación de entrega","Autorizar qué se le entrega al cliente","COMERCIAL");
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='client-reports' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  ({CLIENTE_REPORTES:["VER","CREAR","EDITAR"],CLIENTE_REPORTES_APRUEBA:["VER","APROBAR","EXPORTAR"]},
   Object.entries({CLIENTE_REPORTES:["VER","CREAR","EDITAR"],CLIENTE_REPORTES_APRUEBA:["VER","APROBAR","EXPORTAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});}));
}

// ─── GOS-12: Núcleo común de sistema de gestión ──────────────────────────────
require("./schema/managementCore")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('management','Sistema de Gestión','ti-certificate','GOBIERNO',196,50,
          'Documentos, auditorías, hallazgos, capacitación e indicadores para SST, ISO 9001 y BASC')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('management','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar"],["EDITAR","Modificar"],
   ["APROBAR","Aprobar documentos y cerrar hallazgos"],["ANULAR","Anular"],["EXPORTAR","Exportar e imprimir"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["GESTION_REGISTRO","Registro de gestión","Registrar documentos, hallazgos y capacitación","CUMPLIMIENTO"],
   ["GESTION_AUDITORIA","Auditoría interna","Planificar y ejecutar auditorías internas","CUMPLIMIENTO"],
   ["GESTION_APROBACION","Aprobación de gestión","Aprobar documentos y cerrar hallazgos","CUMPLIMIENTO"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='management' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({
    GESTION_REGISTRO:  ["VER","CREAR","EDITAR"],
    GESTION_AUDITORIA: ["VER","CREAR","EDITAR","EXPORTAR"],
    GESTION_APROBACION:["VER","APROBAR","ANULAR","EXPORTAR"],
  }).forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});

  // Quien ejecuta la auditoría no debe cerrar sus propios hallazgos.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_AUDITA_CIERRA','Auditar y cerrar hallazgos',
            'Permite levantar un hallazgo y darlo por cerrado sin verificación independiente.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_AUDITA_CIERRA'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("GESTION_AUDITORIA"),b=fid("GESTION_APROBACION");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-13: Seguridad y Salud en el Trabajo ─────────────────────────────────
require("./schema/occupationalSafety")(db, safeAlter);
// ─── GOS-102 · Nómina y costo de personal ────────────────────────────────────
//
// `min_level` 60 y no 40: el salario de los cargos de una empresa es de los
// datos más sensibles que hay, y la pantalla de nómina los muestra todos
// juntos. Un nivel bajo acá no abre una pantalla, abre la tabla de salarios.
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('payroll','Nómina y costo de personal','ti-users-group','FINANZAS',198,60,
          'Salario por cargo, parafiscales y prestaciones de Colombia, Brasil y Estados Unidos, y costo de personal por empresa y por operación')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('payroll','*',?,?)");
  [["VER","Consultar costos y tarifas"],["EDITAR","Registrar dedicación a operaciones"],
   ["APROBAR","Fijar salarios y corregir tarifas legales"],["EXPORTAR","Exportar costos"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  // Dos funciones y no una, y es la separación que importa: CONSULTAR el costo
  // de personal lo necesita quien costea una operación; FIJAR un salario es
  // una decisión de la empresa. Juntarlas en una sola función le daría a quien
  // costea la llave para cambiar salarios.
  [["NOMINA_CONSULTA","Consulta de costo de personal",
    "Ver el costo de un cargo, de la empresa y de una operación","FINANZAS"],
   ["NOMINA_SALARIOS","Salarios y tarifas legales",
    "Fijar el salario de cada cargo y corregir las tarifas de ley","FINANZAS"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='payroll' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({
    NOMINA_CONSULTA: ["VER","EDITAR","EXPORTAR"],
    NOMINA_SALARIOS: ["VER","APROBAR","EXPORTAR"],
  }).forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});
}

db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('sst','Seguridad y Salud','ti-shield-heart','GOBIERNO',197,40,
          'Matriz de peligros, permisos de trabajo, inspecciones, accidentes y plan anual')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('sst','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar"],["EDITAR","Modificar"],
   ["APROBAR","Autorizar permisos de trabajo"],["ANULAR","Anular"],["EXPORTAR","Imprimir formatos"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["SST_REGISTRO","Registro de SST","Registrar inspecciones, entregas y accidentes","CUMPLIMIENTO"],
   ["SST_PERMISOS","Autorización de permisos","Emitir y cerrar permisos de trabajo de alto riesgo","CUMPLIMIENTO"],
   ["SST_COORDINACION","Coordinación de SST","Matriz de peligros, plan anual y autoevaluación","CUMPLIMIENTO"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='sst' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({
    SST_REGISTRO:     ["VER","CREAR","EDITAR","EXPORTAR"],
    SST_PERMISOS:     ["VER","APROBAR","EXPORTAR"],
    SST_COORDINACION: ["VER","CREAR","EDITAR","ANULAR","EXPORTAR"],
  }).forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});

  // Quien ejecuta el trabajo de alto riesgo no debe autorizarse el permiso.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_EJECUTA_AUTORIZA_PERMISO','Registrar y autorizar permisos de alto riesgo',
            'Permite autorizarse a sí mismo un trabajo en alturas o espacio confinado.','CRITICO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_EJECUTA_AUTORIZA_PERMISO'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("SST_REGISTRO"),b=fid("SST_PERMISOS");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-14: Agronegocios ────────────────────────────────────────────────────
require("./schema/agribusiness")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('agro','Agronegocios','ti-plant','COMERCIAL',85,40,
          'Catálogo de fertilizantes, costeo CIF y FOB, granel y ensacado')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('agro','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar productos y costeos"],["EDITAR","Modificar"],
   ["APROBAR","Aprobar costeo y precio de venta"],["ANULAR","Anular"],["EXPORTAR","Exportar"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["AGRO_CATALOGO","Catálogo de productos","Mantener fertilizantes y especificaciones","COMERCIAL"],
   ["AGRO_COSTEO","Costeo de importación","Calcular costo y precio de venta","COMERCIAL"],
   ["AGRO_APRUEBA_PRECIO","Aprobación de precio","Autorizar el precio de venta","COMERCIAL"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='agro' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({AGRO_CATALOGO:["VER","CREAR","EDITAR"],AGRO_COSTEO:["VER","CREAR","EDITAR","EXPORTAR"],
    AGRO_APRUEBA_PRECIO:["VER","APROBAR","ANULAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_COSTEA_APRUEBA_PRECIO','Costear y aprobar el precio de venta',
            'Permite fijar el margen y autorizarlo sin control comercial.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_COSTEA_APRUEBA_PRECIO'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("AGRO_COSTEO"),b=fid("AGRO_APRUEBA_PRECIO");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-15: Tarifario portuario ─────────────────────────────────────────────
require("./schema/portTariffs")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('tariffs','Tarifario Portuario','ti-receipt','OPERACIONES',136,45,
          'Tarifas por tonelada y escalonadas, con liquidación por operación')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('tariffs','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar tarifas y liquidaciones"],["EDITAR","Modificar"],
   ["APROBAR","Aprobar tarifas y liquidaciones"],["ANULAR","Anular"],["EXPORTAR","Exportar"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["TARIFA_REGISTRO","Registro de tarifas","Cargar tarifas y liquidar operaciones","OPERACIONES"],
   ["TARIFA_APRUEBA","Aprobación de tarifas","Aprobar tarifas y liquidaciones","FINANZAS"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='tariffs' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({TARIFA_REGISTRO:["VER","CREAR","EDITAR","EXPORTAR"],TARIFA_APRUEBA:["VER","APROBAR","ANULAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_LIQUIDA_APRUEBA','Liquidar y aprobar la liquidación',
            'Permite calcular un cobro al cliente y autorizarlo sin revisión.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_LIQUIDA_APRUEBA'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("TARIFA_REGISTRO"),b=fid("TARIFA_APRUEBA");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-16: Facturación electrónica ─────────────────────────────────────────
require("./schema/einvoicing")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('einvoicing','Facturación Electrónica','ti-file-invoice','FINANZAS',172,50,
          'Emisión por proveedor tecnológico, numeración y conservación de documentos')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('einvoicing','*',?,?)");
  [["VER","Consultar"],["CREAR","Preparar documentos"],["EDITAR","Modificar borradores"],
   ["APROBAR","Numerar y emitir ante la DIAN"],["ANULAR","Descartar borradores"],["EXPORTAR","Descargar XML y representación"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["FE_PREPARA","Preparación de facturas","Crear documentos en borrador","FINANZAS"],
   ["FE_EMITE","Emisión electrónica","Numerar y emitir ante la DIAN","FINANZAS"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='einvoicing' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({FE_PREPARA:["VER","CREAR","EDITAR","ANULAR"],FE_EMITE:["VER","APROBAR","EXPORTAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_PREPARA_EMITE_FE','Preparar y emitir facturas electrónicas',
            'Permite crear una factura y emitirla ante la DIAN sin revisión.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_PREPARA_EMITE_FE'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("FE_PREPARA"),b=fid("FE_EMITE");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-17: Torre de Control ────────────────────────────────────────────────
require("./schema/controlTower")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('control-tower','Torre de Control','ti-radar','OPERACIONES',137,40,
          'Despachos en ruta, seguridad, novedades de entrega y anticipos')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('control-tower','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar despachos y eventos"],["EDITAR","Actualizar estado"],
   ["APROBAR","Aprobar anticipos y estudios de seguridad"],["ANULAR","Anular"],["EXPORTAR","Exportar e imprimir"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["TC_DESPACHO","Despacho de transporte","Crear y seguir despachos","OPERACIONES"],
   ["TC_SEGURIDAD","Seguridad en ruta","Atender alertas y estudios de seguridad","CUMPLIMIENTO"],
   ["TC_ANTICIPOS","Aprobación de anticipos","Aprobar y legalizar anticipos de transporte","FINANZAS"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='control-tower' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({TC_DESPACHO:["VER","CREAR","EDITAR","EXPORTAR"],
                  TC_SEGURIDAD:["VER","APROBAR","EDITAR"],
                  TC_ANTICIPOS:["VER","APROBAR","ANULAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_DESPACHA_APRUEBA_ANTICIPO','Despachar y aprobar el anticipo',
            'Permite crear un despacho y autorizarse el anticipo de transporte.','CRITICO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_DESPACHA_APRUEBA_ANTICIPO'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("TC_DESPACHO"),b=fid("TC_ANTICIPOS");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-18: Soportes documentales ───────────────────────────────────────────
require("./schema/documentSupport")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description)
  VALUES ('doc-support','Soportes','ti-files','GOBIERNO',198,40,
          'Emisión de comprobantes con original y copias, archivo y distribución a las áreas')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('doc-support','*',?,?)");
  [["VER","Consultar"],["CREAR","Emitir soportes"],["EDITAR","Acusar recibo"],
   ["ANULAR","Anular soportes"],["EXPORTAR","Imprimir y reimprimir"]].forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  insFn.run("SOPORTES_EMITE","Emisión de soportes","Emitir e imprimir comprobantes","OPERACIONES");
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  const f=fid("SOPORTES_EMITE");
  if(f) db.prepare("SELECT id FROM permissions WHERE module_code='doc-support'").all().forEach(x=>ins.run(f,x.id));
}

// ─── GOS-19: Sanidad animal y operación de animales vivos ────────────────────
require("./schema/animalHealth")(db, safeAlter);

// Nombre mitológico de cada módulo. No es adorno: un nombre corto y memorable
// se dice mejor en radio y en la operación que "módulo de operación portuaria".
safeAlter("ALTER TABLE modules ADD COLUMN mythic_name TEXT");
safeAlter("ALTER TABLE modules ADD COLUMN mythic_meaning TEXT");
{
  const m = db.prepare("UPDATE modules SET mythic_name = ?, mythic_meaning = ? WHERE code = ?");
  [
    ["port-ops",      "POSEIDÓN", "Dios del mar y de los puertos"],
    ["control-tower", "ARGOS",    "El vigía de cien ojos que todo lo veía"],
    ["agro",          "DEMÉTER",  "Diosa de la agricultura y la cosecha"],
    ["tariffs",       "CRONOS",   "Señor del tiempo, que mide lo que cuesta cada día"],
    ["client-reports","IRIS",     "Mensajera de los dioses entre mundos"],
    ["einvoicing",    "HERMES",   "Dios del comercio y los mensajes"],
    ["management",    "ATENEA",   "Diosa de la estrategia y el buen gobierno"],
    ["sst",           "HIGEA",    "Diosa de la salud y la prevención"],
    ["admin-security","ÉGIDA",    "El escudo de Zeus, que protege a quien lo porta"],
    ["admin-access",  "JANO",     "Dios de las puertas y los accesos"],
    ["doc-support",   "CLÍO",     "Musa de la historia, que guarda memoria de todo"],
    ["finance",       "PLUTO",    "Dios de la riqueza"],
    ["audit",         "NÉMESIS",  "Diosa que mide y corrige lo que se desvía"],
    ["clients",       "HESTIA",   "Diosa del hogar y de quienes se reciben en él"],
    ["commercial",    "MERCURIO", "Dios del intercambio y la negociación"],
    ["vessel-charter","NEPTUNO",  "Señor de las naves y las travesías"],
    ["procurement",   "VULCANO",  "Forjador y proveedor de lo necesario"],
    ["customs",       "TERMINUS", "Guardián de las fronteras y los límites"],
  ].forEach(([code, name, meaning]) => m.run(name, meaning, code));
}

// Módulo de animales vivos.
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description, mythic_name, mythic_meaning)
  VALUES ('livestock','Animales Vivos','ti-cow','OPERACIONES',138,40,
          'Lotes, sanidad, certificados, cuarentena y bienestar animal',
          'PALES','Deidad protectora de los rebaños y los pastores')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('livestock','*',?,?)");
  [["VER","Consultar"],["CREAR","Registrar lotes y animales"],["EDITAR","Actualizar"],
   ["APROBAR","Certificar aptitud y emitir certificados"],["ANULAR","Anular"],["EXPORTAR","Exportar e imprimir"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["GANADO_REGISTRO","Registro de ganado","Registrar lotes, animales y eventos","OPERACIONES"],
   ["GANADO_VETERINARIA","Certificación veterinaria","Inspeccionar y certificar aptitud","SANIDAD"],
   ["GANADO_MANEJO","Manejo y bienestar","Alistamiento, cargue y bienestar animal","OPERACIONES"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='livestock' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({GANADO_REGISTRO:["VER","CREAR","EDITAR"],
                  GANADO_VETERINARIA:["VER","APROBAR","EXPORTAR"],
                  GANADO_MANEJO:["VER","CREAR","EDITAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});

  // Quien registra el lote no certifica su aptitud: el dictamen veterinario
  // debe ser independiente de quien tiene prisa por embarcar.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_REGISTRA_CERTIFICA_GANADO','Registrar lote y certificar su aptitud',
            'Permite declarar aptos animales del propio lote sin dictamen independiente.','CRITICO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_REGISTRA_CERTIFICA_GANADO'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("GANADO_REGISTRO"),b=fid("GANADO_VETERINARIA");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}

  // Cargos del área de sanidad y operación en tierra.
  const insPos = db.prepare(`INSERT OR IGNORE INTO positions (code,name,description,default_role,area) VALUES (?,?,?,?,?)`);
  [["MEDICO_VETERINARIO","Médico Veterinario","Dictamina aptitud, certifica sanidad y acompaña el embarque","VETERINARIO","SANIDAD"],
   ["VETERINARIO_OFICIAL","Veterinario Oficial de Enlace","Interlocutor con la autoridad sanitaria del país","VETERINARIO","SANIDAD"],
   ["ZOOTECNISTA","Zootecnista","Nutrición, densidad de carga y bienestar durante el viaje","ZOOTECNISTA","SANIDAD"],
   ["JEFE_OPERACION_TIERRA","Jefe de Operación en Tierra","Dirige corrales, alistamiento, cargue y despacho","JEFE_OPERACION_TIERRA","OPERACIONES"],
   ["COORDINADOR_CUARENTENA","Coordinador de Cuarentena","Controla la cuarentena de pre-embarque y sus registros","VETERINARIO","SANIDAD"],
   ["ENCARGADO_BIENESTAR","Encargado de Bienestar Animal","Vela por el trato y las condiciones de los animales","ZOOTECNISTA","SANIDAD"],
  ].forEach(r => insPos.run(...r));
}

// ─── GOS-20: Columna vertebral de la operación ───────────────────────────────
require("./schema/operationSpine")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description, mythic_name, mythic_meaning)
  VALUES ('operations-spine','Centro de Operación','ti-sitemap','CORE',15,40,
          'Une comercial, compras, logística, aduana, entrega y cierre bajo un identificador común',
          'ARIADNA','La del hilo que guía por el laberinto')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('operations-spine','*',?,?)");
  [["VER","Consultar"],["CREAR","Abrir operaciones"],["EDITAR","Avanzar etapas"],
   ["APROBAR","Aprobar etapas y cerrar"],["ANULAR","Anular"],["EXPORTAR","Exportar expediente"]]
    .forEach(([a,d]) => p.run(a,d));
  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["OPERACION_GESTION","Gestión de operación","Abrir y avanzar operaciones","OPERACIONES"],
   ["OPERACION_CIERRE","Cierre de operación","Aprobar etapas y cerrar el expediente","DIRECCION"],
  ].forEach(r => insFn.run(...r));
  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='operations-spine' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({OPERACION_GESTION:["VER","CREAR","EDITAR"],OPERACION_CIERRE:["VER","APROBAR","ANULAR","EXPORTAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_GESTIONA_CIERRA_OPERACION','Gestionar y cerrar la propia operación',
            'Permite avanzar etapas y cerrar el expediente sin revisión del margen.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_GESTIONA_CIERRA_OPERACION'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("OPERACION_GESTION"),b=fid("OPERACION_CIERRE");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-21 · Exportación de carnes y certificación por destino ──────────────
// HÉRCULES: su décimo trabajo fue llevar los rebaños de Gerión de un extremo
// del mundo al otro cruzando el mar. Es, literalmente, este negocio.
require("./schema/meatExport")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description, mythic_name, mythic_meaning)
  VALUES ('meat-export','Exportación de Carnes','ti-meat','COMERCIAL',26,40,
          'Cortes de bovino, cordero, cerdo y pollo con certificación halal, kosher y registro GACC según destino',
          'HÉRCULES','El de los doce trabajos, que llevó los rebaños de Gerión de un extremo del mundo al otro')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('meat-export','*',?,?)");
  [["VER","Consultar catálogo y certificados"],["CREAR","Registrar certificados y plantas"],
   ["EDITAR","Corregir certificados y registros"],["APROBAR","Liberar embarque certificado"],
   ["ANULAR","Anular certificados"],["EXPORTAR","Exportar catálogo y expediente de certificación"]]
    .forEach(([a,d]) => p.run(a,d));

  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["CARNE_CATALOGO","Catálogo de carnes","Mantener cortes, presentaciones y subpartidas","COMERCIAL"],
   ["CARNE_CERTIFICACION","Carga de certificación","Registrar certificados de lote y registros de planta","CALIDAD"],
   ["CARNE_LIBERACION","Liberación de embarque","Aprobar que el embarque cumple la certificación del destino","DIRECCION"],
  ].forEach(r => insFn.run(...r));

  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='meat-export' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({CARNE_CATALOGO:["VER","CREAR","EDITAR","EXPORTAR"],
                  CARNE_CERTIFICACION:["VER","CREAR","EDITAR"],
                  CARNE_LIBERACION:["VER","APROBAR","ANULAR","EXPORTAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});

  // Quien carga el certificado no debería ser quien libera el embarque: si es
  // la misma persona, nadie verifica que el certificado sea auténtico y que
  // la certificadora esté aceptada por el destino. Es el control que evita
  // que un contenedor llegue a Yeda con un halal que allá no vale.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_CERTIFICA_Y_LIBERA','Cargar la certificación y liberar el embarque',
            'Permite registrar el certificado halal, kosher o el registro de planta y aprobar el embarque sin verificación independiente.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_CERTIFICA_Y_LIBERA'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("CARNE_CERTIFICACION"),b=fid("CARNE_LIBERACION");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}

// ─── GOS-22 · Multi-organización ─────────────────────────────────────────────
// La base para alquilar módulos a terceros. Va al final a propósito: necesita
// que la tabla `modules` ya esté sembrada para poder conceder sus módulos a la
// organización propia.
require("./schema/tenancy")(db, safeAlter);

// ─── GOS-23 · Autoridad y cadena de autorización ─────────────────────────────
// TEMIS: la que pesa lo que corresponde a cada quien. Quién puede AUTORIZAR,
// que no es lo mismo que quién puede HACER.
require("./schema/authority")(db, safeAlter);

// ─── GOS-24 · Los dos módulos que no se podían conceder por función ──────────
//
// `admin-images` y `tasks` tenían permisos declarados y ninguna función que
// los agrupara. Un módulo así solo se puede conceder por el camino del nivel
// de rol, nunca por el eje de acciones: el super usuario abre la pantalla de
// Cargos y Accesos y no tiene nada que marcar.
//
// `admin-images` pedía nivel 90 además, así que para que alguien de comercial
// pudiera subir la foto de un producto había que hacerlo administrador
// corporativo del ERP. Conceder de más por no poder conceder lo justo es
// exactamente cómo se termina con todo el mundo siendo administrador.
//
// Esto NO le concede nada a nadie: crea los nombres asignables. A quién se le
// asignan es decisión del dueño, no mía.
{
  const insFn = db.prepare(
    "INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["IMAGENES_CARGA", "Cargar imágenes de producto",
    "Subir y reemplazar las imágenes del catálogo sin administrar el ERP", "MEDIA"],
   ["IMAGENES_CONSULTA", "Consultar imágenes",
    "Ver y exportar el repositorio de imágenes", "MEDIA"],
   ["TAREAS_GESTIONA", "Gestionar tareas",
    "Crear, asignar y actualizar tareas de calidad", "CALIDAD"],
   ["TAREAS_CIERRA", "Cerrar tareas",
    "Dar por cerrada o anular una tarea; es la responsabilidad, no la ejecución", "CALIDAD"],
  ].forEach(r => insFn.run(...r));

  const fid = c => db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid = (m, a) => db.prepare(
    "SELECT id FROM permissions WHERE module_code=? AND action=?").get(m, a)?.id;
  const insFp = db.prepare(
    "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");

  // Cargar imágenes no incluye EXPORTAR: bajarse el repositorio entero es
  // otra cosa que subir una foto, y conviene poder dar una sin la otra.
  const mapa = {
    IMAGENES_CARGA:    ["admin-images", ["VER", "CREAR", "EDITAR"]],
    IMAGENES_CONSULTA: ["admin-images", ["VER", "EXPORTAR"]],
    TAREAS_GESTIONA:   ["tasks", ["VER", "CREAR", "EDITAR"]],
    // Cerrar lleva VER porque no se puede cerrar lo que no se ve, y lleva
    // ANULAR porque anular una tarea es la otra cara de cerrarla.
    TAREAS_CIERRA:     ["tasks", ["VER", "APROBAR", "ANULAR"]],
  };
  for (const [fn, [mod, acts]] of Object.entries(mapa)) {
    const f = fid(fn);
    if (!f) continue;
    for (const a of acts) { const p = pid(mod, a); if (p) insFp.run(f, p); }
  }

  // Quien ejecuta una tarea de calidad no es quien declara que quedó bien.
  // Es la misma regla que ya rige en aduanas para los requisitos.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_GESTIONA_Y_CIERRA_TAREA','Gestionar y cerrar la misma tarea',
            'Permite ejecutar una tarea de calidad y declarar uno mismo que quedó conforme.',
            'MEDIO','SOD')`).run();
  const rid = db.prepare(
    "SELECT id FROM sod_risks WHERE code='SOD_GESTIONA_Y_CIERRA_TAREA'").get()?.id;
  if (rid) {
    const insRF = db.prepare(
      "INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
    const a = fid("TAREAS_GESTIONA"), b = fid("TAREAS_CIERRA");
    if (a) insRF.run(rid, a, "A");
    if (b) insRF.run(rid, b, "B");
  }
}

// ─── GOS-24 · Medición de la transición entre los dos ejes de permiso ────────
// Catorce archivos de ruta deciden por función y veinticuatro por nivel de
// rol. En los segundos, conceder una función adicional no surtía efecto. La
// tabla mide cuál de los dos ejes decide cada petición, porque cerrar la
// puerta del nivel le quita el acceso a roles concretos y eso no se adivina.
require("./schema/permissionAxis")(db, safeAlter);

// ─── GOS-27 · Condiciones comerciales por tipo de operación ──────────────────
// El mínimo autorizado estaba como "costo + 1 %" en el código. El dueño
// corrigió: el mínimo es el MARGEN del negocio y va del 8 al 12 % según qué se
// esté armando, más anticipos, reserva y tiempos de pago por tipo. Y pidió
// poder agregar tipos nuevos sin que nadie toque código, así que es una tabla.
require("./schema/operationTerms")(db, safeAlter);

// ─── GOS-34 · Alcance de datos: de quién son los registros que alguien ve ────
// Tres preguntas que el nivel 70 decidía juntas y son distintas: ver las
// facturas de otros, ver las operaciones de otros, y saltarse la máquina de
// estados. El dueño confirmó que se separan. Las dos primeras son alcance de
// datos y van acá; la tercera es autoridad y ya existe en TEMIS.
require("./schema/dataScope")(db, safeAlter);

// ─── GOS-39 · Documento soporte de compra a no obligados a facturar ─────────
// El primero de los módulos contables, y el que más cuesta no tener: sin él la
// compra de ganado a un productor que no factura NO ES DEDUCIBLE en renta.
//
// Colombia y Brasil son el mismo mecanismo —lo emite el comprador porque el
// vendedor no puede— así que la jurisdicción es una columna y no un módulo. El
// dueño avisó de las compras en Brasil antes de que se escribiera una línea.
require("./schema/purchaseSupport")(db, safeAlter);

// ─── GOS-41 · Soportes de movimiento de dinero ─────────────────────────────
// Recibos de caja, comprobantes de egreso, caja menor por área y legalización
// de viáticos. Los cuatro son el mismo objeto con dirección distinta, así que
// van en un módulo: «crear módulos completos contables con todo por área»,
// dijo el dueño, «evita que envíen documentos por mail todo el tiempo».
require("./schema/cashDocuments")(db, safeAlter);

// ─── GOS-44 · Retenciones y sus certificados ────────────────────────────────
// Un monto único de retención no puede producir un certificado: el certificado
// necesita QUÉ retención, sobre QUÉ BASE y a QUÉ TARIFA. Y con un monto único
// el sistema no distingue «no había que retener» de «se olvidó» — y si GLV es
// agente retenedor y no retiene, GLV responde por esa plata.
require("./schema/withholdings")(db, safeAlter);
// GOS-62 · Credenciales profesionales. Va DESPUÉS de `tenancy` porque su
// columna de organización referencia `organizations`, y esa tabla se crea allí:
// un archivo de esquema que se carga antes no puede declarar la llave foránea.
// Es la trampa que SST ya me enseñó.
require("./schema/credentials")(db, safeAlter);
// GOS-66 · El acta de recibo. Va DESPUÉS de `tenancy` por su columna de
// organización, y después de `controlTower` por la llave a `ct_dispatches`.
require("./schema/receptions")(db, safeAlter);
// ─── GOS-123 · La remisión: el documento que viaja CON la carga ─────────────
// Va DESPUÉS de `receptions` porque le agrega dos columnas a `ct_receptions`, y
// después de `controlTower` por la llave a `ct_dispatches`. El motivo de que la
// remisión exista —el acta comparaba contra lo PLANEADO y no contra lo
// entregado— está en el propio archivo de esquema.
require("./schema/remissions")(db, safeAlter);
// GOS-67 · Órdenes de servicio. Después de `tenancy` por su columna de
// organización.
require("./schema/serviceOrders")(db, safeAlter);
// GOS-68 · Declaración de cambio por exportación. Después de `tenancy`.
require("./schema/fxDeclarations")(db, safeAlter);
// GOS-70/71 · Fase 5 del alcance: le pone columna propia a las tablas que lo
// heredaban. Va acá y no en el esquema de cada módulo porque su llave foránea
// apunta a `organizations`, que se crea en `schema/tenancy.js` más arriba.
//
// Es UNA lista y no un archivo por módulo: la migración es idéntica para toda
// tabla que hereda el alcance, y copiarla por módulo es el defecto que este
// repositorio ya pagó tres veces.
require("./schema/tenancyFase5")(db, safeAlter);

// ─── GOS-108 · El inventario de insumos y las compras ───────────────────────
// Su esquema vivía dentro de `routes/procurement.js`, así que las tablas no
// existían hasta que alguien cargaba la ruta. Va DESPUÉS de `tenancy` porque
// la bodega, el artículo y el movimiento llevan ahora columna de organización
// que referencia `organizations`.
require("./schema/procurementInventory")(db, safeAlter);

// ─── GOS-109 · El documento comercial es de una empresa ─────────────────────
//
// La segunda fuga que midió el auditor de seguridad, y con escritura: la OTRA
// empresa del grupo LEÍA la proforma y la factura comercial, las EMITÍA y las
// ANULABA. 200 en las tres.
//
// Mismo punto ciego que el inventario: `commercial_documents` no tenía la
// columna, así que no estaba en `ORG_SCOPED` ni en `GLOBAL_TABLES` y ninguna
// de las tres detectoras de alcance la miraba.
//
// Va acá —y no en el CREATE de más arriba— porque la tabla ya existe en las
// instalaciones desplegadas y un CREATE TABLE IF NOT EXISTS con una columna
// más no la agrega: la salta en silencio.
safeAlter("ALTER TABLE commercial_documents ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");
// La siembra va a la empresa FUNDADORA, igual que el inventario y por el mismo
// motivo: toda factura que existe se emitió operando como GLV Services SAS, y
// el dueño lo confirmó al contestar que las facturas que ya existen son de
// Colombia y no de la de Miami. Dejarlas en nulo las haría invisibles para
// todos, que es perder la facturación en vez de acotarla.
//
// ALCANCE GLOBAL A PROPOSITO: es la siembra de la columna de alcance. Acotarla
// sería circular —busca justamente las filas que no tienen empresa— y corre
// una sola vez, sin usuario que pregunte.
{
  const fundadora = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get()?.id ?? null;
  if (fundadora != null) {
    db.prepare("UPDATE commercial_documents SET organization_id = ? WHERE organization_id IS NULL")
      .run(fundadora);
  }
}

// ─── GOS-95 · Las sedes de la proforma SON las empresas del grupo ────────────
//
// Va acá y no junto a la tabla porque `organizations` se crea en
// `schema/tenancy.js`, más arriba. El orden importa y por eso queda dicho.
//
// Sin esta siembra el generador de proformas es inservible en una instalación
// nueva: `legal_entity_id` es NOT NULL y la lista de sedes está vacía.
//
// `created_by` es NOT NULL y una sede sembrada NO TIENE AUTOR HUMANO. Se
// atribuye al SUPER_ADMIN de menor id —que es la cuenta que instala el
// sistema—, y la fila queda marcada `seeded = 1` para que nadie la confunda
// con una que alguien escribió. Si todavía no hay ningún SUPER_ADMIN no se
// siembra nada: inventar un autor sería peor que esperar al siguiente arranque.
(() => {
  const dueno = db.prepare(
    "SELECT id FROM users WHERE role = 'SUPER_ADMIN' ORDER BY id LIMIT 1").get();
  if (!dueno) return;
  const empresas = db.prepare(`SELECT id, legal_name, country, tax_id
    FROM organizations WHERE kind = 'PROPIA' AND status = 'ACTIVA' ORDER BY id`).all();

  const ins = db.prepare(`INSERT OR IGNORE INTO legal_entities
    (legal_name, country_code, tax_id, organization_id, seeded, created_by)
    VALUES (?,?,?,?,1,?)`);
  // Si la fila ya existía —creada a mano antes de este cambio con el mismo
  // nombre y país— se ENLAZA en lugar de duplicarse. Duplicar dejaría dos
  // sedes idénticas en el desplegable y nadie sabría cuál usar.
  const enlazar = db.prepare(`UPDATE legal_entities SET organization_id = ?
    WHERE legal_name = ? AND country_code = ? AND organization_id IS NULL`);

  for (const e of empresas) {
    if (!e.legal_name || !e.country) continue;
    const pais = String(e.country).toUpperCase();
    ins.run(e.legal_name, pais, e.tax_id ?? null, e.id, dueno.id);
    enlazar.run(e.id, e.legal_name, pais);
  }
})();

// ─── GOS-102 · Nómina y costo de un empleado ─────────────────────────────────
//
// Va DESPUÉS de `tenancy` y de la siembra de cargos: sus llaves foráneas
// apuntan a `organizations`, a `positions` y a `operations_spine`, y una
// siembra que corre antes de que exista la tabla padre no falla: inserta nada y
// nadie se entera.
require("./schema/payroll")(db, safeAlter);

// ─── GOS-86 · El proveedor como ente aparte ──────────────────────────────────
//
// Va DESPUÉS de `tenancyFase5` y no por orden de módulo: su llave foránea
// apunta a `organizations` —nace con la columna de empresa, no la hereda— y
// también a `supplier_applications`, que hoy se crea dentro de
// `routes/suppliers.js`. Cargarlo antes de que esa tabla exista haría que la
// llave foránea apunte a nada.
//
// Lo mismo con `glv_code_sequences`, de donde sale su consecutivo.
require("./schema/suppliers")(db, safeAlter);

// GOS-88 · La factura del proveedor. Después de `suppliers`, que referencia.
require("./schema/supplierInvoices")(db, safeAlter);
// ─── GOS-223 · P3 · EL LIBRO PROPIO ────────────────────────────────────────
// El dueño contestó que no hay programa contable —trabajan en Excel— y que
// quiere programa propio para el grupo. Hasta hoy GOS decía por escrito que no
// llevaba libro ni plan de cuentas, y era correcto mientras la respuesta fuera
// «la contabilidad vive afuera». Va DESPUÉS de `tenancy` por su columna de
// organización: el catálogo es POR EMPRESA, tres países, tres marcos.
require("./schema/accounting")(db, safeAlter);
// GOS-224 · P3 · Conciliación bancaria. DESPUÉS de `accounting`: una cuenta
// bancaria se concilia contra una cuenta del catálogo, así que sin catálogo
// esto no significa nada.
require("./schema/bankReconciliation")(db, safeAlter);

// ─── GOS-271 · Tres módulos que vivían dentro de archivos de ruta ───────────
//
// `governance`, `customs` y `quoteLeads` creaban sus tablas al requerir
// `routes/governance.js`, `routes/customs.js` y `routes/quotes.js`. Una tabla
// que nace en una ruta solo existe si la ruta se monta: ningún módulo de
// esquema puede apuntarle una llave foránea, el orden de creación pasa a
// depender del orden en que se montan las rutas, y una prueba que no monta esa
// ruta corre contra una base sin la tabla.
//
// Van DESPUÉS de `operations`, `users` y `tasks`, que es a donde apuntan sus
// llaves foráneas.
require("./schema/governance")(db, safeAlter);
require("./schema/customs")(db, safeAlter);
require("./schema/quoteLeads")(db, safeAlter);
require("./schema/clientAdvances")(db, safeAlter);
require("./schema/operationCosting")(db);
require("./schema/spaLegal")(db);
require("./schema/spaEntregas")(db);
require("./schema/importCosting")(db);
require("./schema/areaModules")(db);
require("./schema/spaExcesos")(db);
require("./schema/toleranciasMerma")(db);
// GOS-526 · Va después de `clients`, `users`, `organizations` y
// `operations_spine`, que son las cuatro tablas a las que le apunta llaves.
require("./schema/comunicacionesDelCliente")(db, safeAlter);
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description, mythic_name, mythic_meaning)
  VALUES ('accounting','Contabilidad','ti-book','ADMIN',17,65,
          'Catálogo de cuentas por empresa, comprobante de diario con partida doble, cierre de período y balance de prueba',
          'LOGOS','La cuenta que se puede rendir')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('accounting','*',?,?)");
  [["VER","Consultar catálogo, comprobantes y balance"],
   ["CREAR","Crear cuentas y comprobantes en borrador"],
   ["EDITAR","Corregir un comprobante en borrador"],
   ["APROBAR","Contabilizar, reversar y cerrar o reabrir períodos"],
   ["ANULAR","Anular un comprobante en borrador"],
   ["EXPORTAR","Exportar el libro y el balance"]].forEach(([a,d]) => p.run(a,d));

  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["CONTABILIDAD_REGISTRA","Registrar en contabilidad","Crear cuentas y comprobantes en borrador","ADMINISTRACION"],
   ["CONTABILIDAD_CONTABILIZA","Contabilizar y cerrar","Meter asientos al libro, reversar y cerrar períodos","DIRECCION"],
  ].forEach(r => insFn.run(...r));

  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='accounting' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({CONTABILIDAD_REGISTRA:["VER","CREAR","EDITAR","ANULAR"],
                  CONTABILIDAD_CONTABILIZA:["VER","APROBAR","EXPORTAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});

  // Quien teclea el asiento no debería ser quien lo mete al libro ni quien
  // cierra el mes: con las dos cosas, una persona sola puede registrar algo y
  // candar el período antes de que nadie lo revise.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_REGISTRA_Y_CONTABILIZA','Registrar y contabilizar en el libro',
            'Permite teclear un asiento, meterlo al libro y cerrar el período sin que nadie más lo revise.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_REGISTRA_Y_CONTABILIZA'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("CONTABILIDAD_REGISTRA"),b=fid("CONTABILIDAD_CONTABILIZA");
    if(a) insRF.run(rid,a,'A'); if(b) insRF.run(rid,b,'B');}
}
db.prepare(`INSERT OR IGNORE INTO modules (code, name, icon, category, sort_order, min_level, description, mythic_name, mythic_meaning)
  VALUES ('authority','Autorizaciones','ti-gavel','CORE',16,40,
          'Autoridad por área, cadena de aprobación con escalamiento y solicitudes que nacen fuera del sistema',
          'TEMIS','La que pesa lo que corresponde a cada quien')`).run();
{
  const p = db.prepare("INSERT OR IGNORE INTO permissions (module_code,resource,action,description) VALUES ('authority','*',?,?)");
  [["VER","Consultar autorizaciones y autoridades"],["CREAR","Solicitar autorización"],
   ["EDITAR","Adjuntar soportes y corregir borradores"],["APROBAR","Decidir sobre una solicitud"],
   ["ANULAR","Anular una solicitud"],["EXPORTAR","Exportar el expediente de autorización"]]
    .forEach(([a,d]) => p.run(a,d));

  const insFn = db.prepare("INSERT OR IGNORE INTO functions (code,name,description,area) VALUES (?,?,?,?)");
  [["AUTORIZACION_SOLICITA","Solicitar autorización","Crear y enviar solicitudes de autorización","OPERACIONES"],
   ["AUTORIZACION_DECIDE","Decidir autorizaciones","Aprobar o rechazar solicitudes según su autoridad","DIRECCION"],
   ["AUTORIDAD_ADMIN","Administrar autoridades","Conceder, revocar y delegar autoridad","DIRECCION"],
  ].forEach(r => insFn.run(...r));

  const fid=c=>db.prepare("SELECT id FROM functions WHERE code=?").get(c)?.id;
  const pid=a=>db.prepare("SELECT id FROM permissions WHERE module_code='authority' AND action=?").get(a)?.id;
  const ins=db.prepare("INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
  Object.entries({AUTORIZACION_SOLICITA:["VER","CREAR","EDITAR"],
                  AUTORIZACION_DECIDE:["VER","APROBAR"],
                  AUTORIDAD_ADMIN:["VER","CREAR","EDITAR","ANULAR","EXPORTAR"]})
    .forEach(([f,acts])=>{const f_=fid(f); if(!f_)return; acts.forEach(a=>{const p_=pid(a); if(p_) ins.run(f_,p_);});});

  // Quien administra quién autoriza no debería ser quien autoriza: podría
  // concederse la autoridad que le falta justo antes de usarla.
  db.prepare(`INSERT OR IGNORE INTO sod_risks (code,name,description,level,risk_type)
    VALUES ('SOD_ADMINISTRA_Y_DECIDE_AUTORIDAD','Administrar autoridades y decidir con ellas',
            'Permite concederse la autoridad que falta y usarla de inmediato sobre la misma solicitud.','ALTO','SOD')`).run();
  const rid=db.prepare("SELECT id FROM sod_risks WHERE code='SOD_ADMINISTRA_Y_DECIDE_AUTORIDAD'").get()?.id;
  const insRF=db.prepare("INSERT OR IGNORE INTO sod_risk_functions (risk_id,function_id,side) VALUES (?,?,?)");
  if(rid){const a=fid("AUTORIDAD_ADMIN"),b=fid("AUTORIZACION_DECIDE");
          if(a) insRF.run(rid,a,"A"); if(b) insRF.run(rid,b,"B");}
}


// ─── GOS-127 · La zona y la moneda de cada sede, DESPUÉS de sembrarlas ──────
//
// Este bloque estaba junto a los ALTER de `legal_entities`, mil líneas más
// arriba, y la siembra de las tres sedes ocurre ACÁ. Así que corría sobre una
// tabla vacía y las dos columnas quedaban en nulo: lo vi al consultar las tres
// sedes y encontrarlas sin zona ni moneda.
//
// Es la trampa de orden que este archivo documenta tres veces —«un archivo de
// esquema que se carga antes no puede declarar la llave foránea»— cometida por
// mí con una siembra en vez de una llave.
//
// La moneda y la ciudad se derivan de la empresa del grupo —`base_currency` y
// `country`— porque ya están dichas ahí y duplicar el dato es cómo se consigue
// que las dos copias se desfasen. Solo donde están en nulo: si alguien las
// corrigió a mano, su valor manda.
//
// ALCANCE GLOBAL A PROPOSITO: es la siembra de la identidad de las sedes.
// Acotarla sería circular —recorre las empresas— y corre una sola vez, sin
// usuario que pregunte.
try {
  const sedes = db.prepare(`SELECT e.id, o.base_currency, o.country
    FROM legal_entities e JOIN organizations o ON o.id = e.organization_id
    WHERE e.working_currency IS NULL OR e.zone_code IS NULL`).all();
  const fijar = db.prepare(`UPDATE legal_entities
    SET working_currency = COALESCE(working_currency, ?),
        zone_code = COALESCE(zone_code, ?)
    WHERE id = ?`);
  for (const sede of sedes) {
    // La zona por omisión es el PAÍS de la empresa: es la única agrupación que
    // el sistema sabe hoy, y el dueño habló de «empresa de zona». Si una
    // empresa opera dos zonas, se corrige por la API y esto no lo vuelve a
    // tocar.
    fijar.run(sede.base_currency ?? null, sede.country ?? null, sede.id);
  }
} catch (_) { /* si falla, el arranque sigue: la identidad se completa por la API */ }

// ─── La organización propia recibe todos los módulos ─────────────────────────
//
// Va al FINAL a propósito, cuando ya están registrados todos. Estaba dentro
// de schema/tenancy.js y concedía solo los módulos existentes hasta ese punto
// del arranque, así que el último módulo registrado quedaba fuera.
//
// El defecto era traicionero: se corregía solo en el segundo arranque, porque
// la siembra vuelve a correr. Fallaba en una instalación nueva y funcionaba en
// la de desarrollo, que ya había arrancado decenas de veces.
{
  // ─── GOS-87 · A TODAS las empresas del grupo, no a una ─────────────────────
  //
  // Esto decía `WHERE kind = 'PROPIA'` con un `.get()` y SIN `ORDER BY`: con
  // una sola empresa daba igual, y con tres habría concedido los módulos a la
  // que SQLite devolviera primero, dejando a las otras dos sin un solo módulo.
  //
  // El síntoma habría sido «el sistema no funciona para Brasil», que es
  // exactamente la clase de defecto que cuesta un día encontrar: los usuarios
  // existen, el permiso existe, y el módulo está apagado para su empresa.
  //
  // Lo encontré midiendo ANTES de crear las empresas, buscando cuántos sitios
  // asumían que había una sola. Eran ocho; siete ya traían `ORDER BY` y por
  // eso eran deterministas aunque incompletos. Este no.
  const propias = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id").all();
  if (propias.length) {
    const insM = db.prepare(`INSERT OR IGNORE INTO organization_modules
      (organization_id, module_code, status) VALUES (?,?,'ACTIVO')`);
    const modulos = db.prepare("SELECT code FROM modules").all();
    db.transaction(() => {
      for (const o of propias) for (const m of modulos) insM.run(o.id, m.code);
    })();
  }
}

// ─── La ruta HTTP que sirve a cada módulo ────────────────────────────────────
//
// El código del módulo y la ruta que lo atiende no siempre coinciden, y eso
// hacía imposible saber por inspección si un módulo estaba conectado:
// `admin-users` se sirve desde `/admin`, `media-center` desde `/media`, y
// `sco`, `fco` y `spa` comparten `/documents`. Un informe de estado los
// contaba como "sin ruta" cuando funcionan perfectamente.
//
// Se DECLARA la ruta en lugar de renombrar los códigos. Renombrarlos sería
// más limpio de leer y rompería `permissions`, `position_modules`,
// `role_modules` y `user_modules`, que los referencian por texto: el precio
// de la limpieza sería que alguien perdiera sus accesos.
//
// `route_path` en NULL significa que el módulo no tiene API propia —el
// tablero inicial, por ejemplo—, que es distinto de que le falte.
safeAlter("ALTER TABLE modules ADD COLUMN route_path TEXT");
{
  const set = db.prepare("UPDATE modules SET route_path = ? WHERE code = ?");
  const RUTAS = {
    // Sirven desde una ruta con otro nombre.
    "admin-users":   "/admin",
    "admin-access":  "/access",
    "admin-security":"/access",
    "admin-images":  "/images",
    "media-center":  "/media",
    "usuarios":      "/users",
    "gos-leads":     "/clients",
    "quote-leads":   "/quotes",
    // Los tres documentos comerciales comparten router.
    "sco":           "/documents",
    "fco":           "/documents",
    "spa":           "/documents",
    // Sin API propia: se arma con lo que exponen los demás.
    "dashboard":     null,
  };

  db.transaction(() => {
    // Por omisión, la ruta tiene el nombre del módulo.
    db.prepare("UPDATE modules SET route_path = '/' || code WHERE route_path IS NULL").run();
    for (const [code, ruta] of Object.entries(RUTAS)) set.run(ruta, code);
  })();
}

// ─── GOS-229 · LA SERIE SE RECONCILIA CON LO QUE YA EXISTE ──────────────────
//
// EL DEFECTO: la serie arranca en 0 y los documentos sembrados ya ocupan los
// primeros números. El primer SCO que alguien creara pedía el 001, que ya
// existía, y la inserción fallaba con «UNIQUE constraint failed:
// documents.id». O sea: el primer documento comercial de la instalación NO SE
// PODÍA EMITIR, y el siguiente tampoco, porque la serie no avanza cuando la
// inserción falla.
//
// Es la misma familia del defecto que este repositorio ya cerró en
// `operations`: una numeración que no sabe qué números están ocupados.
//
// LA RECONCILIACIÓN: al arrancar, cada serie se lleva al mayor número que YA
// está usado por un documento de su tipo. Se hace con MAX y no se baja nunca,
// así que es idempotente y no puede retroceder una serie en uso.
//
// VA AL FINAL DEL ARCHIVO A PROPÓSITO: mi primera versión la puso junto a la
// creación de la tabla, que corre ANTES de que se siembren los documentos, así
// que reconciliaba contra una tabla vacía y dejaba la serie en cero. El efecto
// era idéntico a no haber hecho nada, y lo vi porque la inserción siguió
// fallando con la misma colisión.
//
// Se toma el sufijo de CUALQUIER año, no solo del actual, porque la serie es
// continua por diseño —`doc_id_sequences` no tiene columna de año— y bajarla al
// empezar un año nuevo volvería a producir colisiones con lo del año anterior.
{
  const sincronizar = db.prepare(`UPDATE doc_id_sequences
    SET last_seq = MAX(last_seq, COALESCE((
      SELECT MAX(CAST(substr(d.id, length(d.id) - 2) AS INTEGER))
        FROM documents d
       WHERE d.type = doc_id_sequences.type
         AND d.id GLOB '*-[0-9][0-9][0-9]'
    ), 0))
    WHERE type = ?`);
  for (const t of ["SCO", "FCO", "SPA"]) {
    try { sincronizar.run(t); } catch (e) {
      console.error(`[DB] no se pudo reconciliar la serie de ${t}: ${e.message}`);
    }
  }
}

// ─── GOS-232 · LA EMPRESA DEL DOCUMENTO COMERCIAL ───────────────────────────
//
// `documents` NO TENÍA columna de empresa. No era «la columna existe y nadie la
// filtra» —el caso de `operations`—: era que no había con qué filtrar, así que
// cualquier director de cualquier empresa del grupo abría el documento de otra
// por su número, con su cliente, su destino y su valor total.
//
// VA AL FINAL DEL ARCHIVO, Y LA SEGUNDA VEZ QUE LO APRENDO
//
// Mi primera versión puso esto junto al ALTER de la columna, que corre ANTES de
// que `operations` reciba la suya, así que falló con «no such column:
// o.organization_id». Es el MISMO error de orden que cometí dos ciclos atrás
// con la reconciliación de la serie de documentos, y que ya estaba escrito ahí
// mismo: una migración que depende de otra tiene que correr después.
//
// Y LA COLUMNA TAMBIÉN SE AGREGA ACÁ, por lo mismo: su llave foránea apunta a
// `organizations`, que se crea en el esquema de tenencia más abajo. Arriba,
// `safeAlter` se tragaba el fallo en silencio —para eso existe, para el «ya
// existe esa columna»— y la migración no ocurría sin que nada lo dijera. Acá el
// ALTER se hace a la vista y un fallo que NO sea «columna duplicada» se reporta.
//
// LA ATRIBUCIÓN DE LO VIEJO, EN DOS PASOS Y SIN ADIVINAR
//
//   1. Por su OPERACIÓN, cuando la tiene: la operación ya sabe de qué empresa
//      es, así que es el dato más fuerte.
//   2. Si no, por el AGENTE que lo creó: una persona pertenece a una empresa,
//      así que esto es una derivación del dato y no una suposición.
//
// Medí la base de esta sesión antes de decidir: 4 documentos y NINGUNO con
// operación, así que el paso 1 solo no alcanzaba y el paso 2 es el que hace el
// trabajo. En el servidor del grupo la proporción puede ser otra, y por eso van
// los dos.
//
// LO QUE NO SE HACE: ESCONDER LO QUE NO SE PUDO ATRIBUIR
//
// Un filtro estricto haría desaparecer de todas las listas las filas que
// queden en nulo, y eso rompe lo que funciona: alguien buscaría un documento
// que existe y concluiría que se perdió. Se quedan visibles, MARCADAS, y se
// cuentan en el arranque. Así el hueco se ve y solo puede encoger — las filas
// nuevas nacen con su empresa, así que no puede crecer.

{
  try {
    db.exec("ALTER TABLE documents ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");
  } catch (e) {
    if (!/duplicate column/i.test(e.message)) {
      console.error(`[DB] GOS-232 · no se pudo agregar la columna de empresa a ` +
                    `documents: ${e.message}`);
    }
  }
  try {
    const porOperacion = db.prepare(`UPDATE documents SET organization_id = (
        SELECT o.organization_id FROM operations o WHERE o.id = documents.operation_id)
      WHERE organization_id IS NULL AND operation_id IS NOT NULL
        AND (SELECT o.organization_id FROM operations o
              WHERE o.id = documents.operation_id) IS NOT NULL`).run().changes;

    const porAgente = db.prepare(`UPDATE documents SET organization_id = (
        SELECT u.organization_id FROM users u WHERE u.username = documents.agent)
      WHERE organization_id IS NULL AND agent IS NOT NULL
        AND (SELECT u.organization_id FROM users u
              WHERE u.username = documents.agent) IS NOT NULL`).run().changes;

    const sinAtribuir = db.prepare(
      "SELECT COUNT(*) AS c FROM documents WHERE organization_id IS NULL").get().c;

    if (porOperacion || porAgente) {
      console.log(`[DB] GOS-232 · documentos atribuidos: ${porOperacion} por su ` +
                  `operación, ${porAgente} por su agente.`);
    }
    if (sinAtribuir > 0) {
      console.warn(`[DB] GOS-232 · quedan ${sinAtribuir} documento(s) SIN empresa. ` +
        `NO se esconden —seguirían invisibles para todos— y aparecen marcados ` +
        `en la lista. Asígneles agente o operación para cerrarlos.`);
    }
  } catch (e) {
    console.error(`[DB] GOS-232 · no se pudo atribuir documentos: ${e.message}`);
  }
}

// ─── GOS-234 · LA EMPRESA DE LA TAREA ───────────────────────────────────────
//
// `tasks` no tenía columna de empresa. Cuelga de la operación y del documento,
// y las dos la tienen ya —`operations` desde siempre, `documents` desde
// GOS-232—, así que la atribución de lo viejo sale del dato en tres pasos y sin
// adivinar: por su OPERACIÓN, si no por su DOCUMENTO, y si no por QUIEN LA
// CREÓ, que pertenece a una empresa.
//
// VA AL FINAL, Y ES LA TERCERA VEZ QUE LO ESCRIBO: esto depende de que
// `documents.organization_id` ya exista y esté atribuida, y esa migración
// también vive acá abajo. Una migración que depende de otra corre después.
//
// Lo que no se pueda atribuir NO se esconde: se ve, se marca y se cuenta. Una
// tarea que desaparece de la lista es una tarea que nadie hace.
try {
  db.exec("ALTER TABLE tasks ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) {
    console.error(`[DB] GOS-234 · no se pudo agregar la columna de empresa a ` +
                  `tasks: ${e.message}`);
  }
}
try {
  const porOperacion = db.prepare(`UPDATE tasks SET organization_id = (
      SELECT o.organization_id FROM operations o WHERE o.id = tasks.operation_id)
    WHERE organization_id IS NULL AND operation_id IS NOT NULL
      AND (SELECT o.organization_id FROM operations o
            WHERE o.id = tasks.operation_id) IS NOT NULL`).run().changes;

  const porDocumento = db.prepare(`UPDATE tasks SET organization_id = (
      SELECT d.organization_id FROM documents d WHERE d.id = tasks.doc_id)
    WHERE organization_id IS NULL AND doc_id IS NOT NULL
      AND (SELECT d.organization_id FROM documents d
            WHERE d.id = tasks.doc_id) IS NOT NULL`).run().changes;

  const porCreador = db.prepare(`UPDATE tasks SET organization_id = (
      SELECT u.organization_id FROM users u WHERE u.id = tasks.created_by)
    WHERE organization_id IS NULL AND created_by IS NOT NULL
      AND (SELECT u.organization_id FROM users u
            WHERE u.id = tasks.created_by) IS NOT NULL`).run().changes;

  const sinAtribuir = db.prepare(
    "SELECT COUNT(*) AS c FROM tasks WHERE organization_id IS NULL").get().c;

  if (porOperacion || porDocumento || porCreador) {
    console.log(`[DB] GOS-234 · tareas atribuidas: ${porOperacion} por su ` +
      `operación, ${porDocumento} por su documento, ${porCreador} por su creador.`);
  }
  if (sinAtribuir > 0) {
    console.warn(`[DB] GOS-234 · quedan ${sinAtribuir} tarea(s) SIN empresa. NO ` +
      `se esconden —una tarea que desaparece es una tarea que nadie hace— y ` +
      `aparecen marcadas en la lista.`);
  }
} catch (e) {
  console.error(`[DB] GOS-234 · no se pudo atribuir tareas: ${e.message}`);
}

// ─── GOS-236 · LA EMPRESA DE LA COTIZACIÓN ──────────────────────────────────
//
// Tercer caso idéntico —documentos, tareas, cotizaciones—: `commercial_quotes`
// no tenía columna de empresa, así que no había con qué filtrar.
//
// Y es lo más sensible que quedaba: costo base, flete, seguro, costo operativo,
// margen objetivo, precio por unidad y PRECIO MÍNIMO AUTORIZADO. Con el mínimo
// autorizado de otra empresa en la mano, cualquiera le gana una licitación por
// un peso.
//
// Atribución de lo viejo en dos pasos, del dato y sin adivinar: por su
// DOCUMENTO si está vinculada —el documento ya tiene empresa desde GOS-232— y
// si no, por QUIEN LA CREÓ.
//
// Va al final, después de la atribución de documentos, de la que depende.
try {
  db.exec("ALTER TABLE commercial_quotes ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");
} catch (e) {
  if (!/duplicate column/i.test(e.message)) {
    console.error(`[DB] GOS-236 · no se pudo agregar la columna de empresa a ` +
                  `commercial_quotes: ${e.message}`);
  }
}
try {
  const porDocumento = db.prepare(`UPDATE commercial_quotes SET organization_id = (
      SELECT d.organization_id FROM documents d WHERE d.id = commercial_quotes.doc_id)
    WHERE organization_id IS NULL AND doc_id IS NOT NULL
      AND (SELECT d.organization_id FROM documents d
            WHERE d.id = commercial_quotes.doc_id) IS NOT NULL`).run().changes;

  const porCreador = db.prepare(`UPDATE commercial_quotes SET organization_id = (
      SELECT u.organization_id FROM users u WHERE u.id = commercial_quotes.created_by)
    WHERE organization_id IS NULL AND created_by IS NOT NULL
      AND (SELECT u.organization_id FROM users u
            WHERE u.id = commercial_quotes.created_by) IS NOT NULL`).run().changes;

  const sinAtribuir = db.prepare(
    "SELECT COUNT(*) AS c FROM commercial_quotes WHERE organization_id IS NULL").get().c;

  if (porDocumento || porCreador) {
    console.log(`[DB] GOS-236 · cotizaciones atribuidas: ${porDocumento} por su ` +
                `documento, ${porCreador} por su creador.`);
  }
  if (sinAtribuir > 0) {
    console.warn(`[DB] GOS-236 · quedan ${sinAtribuir} cotización(es) SIN empresa. ` +
      `NO se esconden y aparecen marcadas en la lista.`);
  }
} catch (e) {
  console.error(`[DB] GOS-236 · no se pudo atribuir cotizaciones: ${e.message}`);
}

// ─── GOS-246 · El buque ganadero entra al catálogo de tipos (respuesta P31) ──
//
// VA AL FINAL DEL ARCHIVO, y no es un detalle de orden: reconstruye la tabla
// `vessels`, así que tiene que correr cuando la tabla y sus cuatro hijas ya
// existen. La misma lección que este archivo me ha cobrado tres veces —una
// migración que depende de otra puesta arriba corre contra una tabla vacía o
// inexistente, y `safeAlter` se traga el fallo sin decir nada—.
try {
  require("./schema/tiposDeBuque").agregarTiposDeBuque(db, (m) => console.log(`[DB] ${m}`));
} catch (e) {
  console.error(`[DB] GOS-246 · no se pudo agregar el tipo de buque ganadero: ${e.message}`);
}

// ─── GOS-252 · LA EMPRESA DEL CÁLCULO DE CARGA ───────────────────────────────
//
// `cargo_calculations` no tenía columna de empresa, y el registro de
// `logistics_ops` en la detectora de fugas lo destapó: diez consultas sin
// filtro en un módulo entero.
//
// LO QUE GUARDA, PARA QUE SE ENTIENDA QUÉ ESTABA ABIERTO: las piezas de la
// carga con sus dimensiones y pesos, y el PLAN DE ESTIBA que sale de ellas
// —cuántas caben en el contenedor y cómo se reparten—. Más el vínculo con la
// operación logística y con el fletamento.
//
// POR QUÉ COLUMNA PROPIA Y NO DERIVARLA DEL PADRE: `logistics_op_id` es
// OPCIONAL, porque se calcula ANTES de que exista la operación —es el cálculo
// con el que se cotiza—. Derivar por un padre que puede no estar dejaría sin
// empresa justamente los cálculos de la etapa comercial.
//
// VA AL FINAL DEL ARCHIVO, como las demás que dependen de otras tablas: la
// atribución lee `logistics_ops`, `charter_fixtures` y `users`.
try {
  const cols = db.prepare("PRAGMA table_info(cargo_calculations)").all().map(c => c.name);
  if (!cols.includes("organization_id")) {
    db.exec("ALTER TABLE cargo_calculations ADD COLUMN organization_id INTEGER REFERENCES organizations(id)");
  }

  // Tres pasos, del vínculo más fuerte al más débil. El mismo orden que usaron
  // los documentos y las tareas: primero el padre que la define, después el
  // otro padre, y de último quien la creó.
  const porOperacion = db.prepare(`UPDATE cargo_calculations SET organization_id = (
      SELECT o.organization_id FROM logistics_ops o WHERE o.id = cargo_calculations.logistics_op_id)
    WHERE organization_id IS NULL AND logistics_op_id IS NOT NULL
      AND (SELECT o.organization_id FROM logistics_ops o
            WHERE o.id = cargo_calculations.logistics_op_id) IS NOT NULL`).run().changes;

  const porFletamento = db.prepare(`UPDATE cargo_calculations SET organization_id = (
      SELECT cf.organization_id FROM charter_fixtures cf WHERE cf.id = cargo_calculations.charter_fixture_id)
    WHERE organization_id IS NULL AND charter_fixture_id IS NOT NULL
      AND (SELECT cf.organization_id FROM charter_fixtures cf
            WHERE cf.id = cargo_calculations.charter_fixture_id) IS NOT NULL`).run().changes;

  const porCreador = db.prepare(`UPDATE cargo_calculations SET organization_id = (
      SELECT u.organization_id FROM users u WHERE u.id = cargo_calculations.created_by)
    WHERE organization_id IS NULL AND created_by IS NOT NULL
      AND (SELECT u.organization_id FROM users u
            WHERE u.id = cargo_calculations.created_by) IS NOT NULL`).run().changes;

  const sinAtribuir = db.prepare(
    "SELECT COUNT(*) AS c FROM cargo_calculations WHERE organization_id IS NULL").get().c;

  if (porOperacion || porFletamento || porCreador) {
    console.log(`[DB] GOS-252 · cálculos de carga atribuidos: ${porOperacion} por su ` +
                `operación, ${porFletamento} por su fletamento, ${porCreador} por su creador.`);
  }
  if (sinAtribuir > 0) {
    // NO se esconden: la lista los muestra marcados. Una fila que desaparece
    // de la lista es trabajo que nadie va a terminar.
    console.warn(`[DB] GOS-252 · quedan ${sinAtribuir} cálculo(s) de carga SIN empresa. ` +
      `Aparecen marcados en la lista, no escondidos.`);
  }
} catch (e) {
  console.error(`[DB] GOS-252 · no se pudo atribuir cálculos de carga: ${e.message}`);
}
