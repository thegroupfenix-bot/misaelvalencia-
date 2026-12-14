"use strict";
// GOS-41 · Soportes de movimiento de dinero: caja, egresos, caja menor y viáticos.
//
// LO QUE EL DUEÑO PIDIÓ
//
//   «Los recibos no solo aplican para transporte, aplican para compras en campo
//    cuando se está de viaje, viáticos de representación. Por eso te dije crear
//    módulos completos contables con todo por área, así quedará todo en el
//    sistema desde el inicio. Que las áreas puedan cargar información es bueno:
//    evita que envíen documentos por mail todo el tiempo, y adicional cargan en
//    tiempo real casi todo.»
//
// CUATRO DOCUMENTOS, UN MÓDULO
//
//   RECIBO_CAJA            entra dinero
//   COMPROBANTE_EGRESO     sale dinero
//   RECIBO_CAJA_MENOR      sale dinero de un fondo de área: la compra en campo
//   LEGALIZACION_VIATICOS  se legaliza un anticipo de viaje
//
// Los cuatro son lo mismo: un movimiento de dinero con su soporte, su
// autorización, sus adjuntos y su área. Lo que cambia es la DIRECCIÓN y si sale
// de un fondo. Cuatro módulos habrían sido la misma lógica copiada cuatro veces,
// y en este sistema ya se vio siete veces lo que pasa con una regla copiada.
//
// LA DIRECCIÓN SE DERIVA DEL TIPO, NO SE CAPTURA
//
// Es la decisión que más importa del esquema. Si la dirección fuera un campo,
// existiría un «recibo de caja» que saca dinero, y nada en el documento diría
// que está al revés: el saldo bajaría y el papel diría ingreso.
//
// LO QUE ESTE ESQUEMA NO DECIDE
//
// Los topes por tipo de gasto, quién autoriza desde qué monto, el valor del
// fondo de cada área y qué pasa con un gasto rechazado son decisiones del
// negocio. Están en una tabla para que se fijen sin tocar código, y NO se
// siembran con valores inventados: una tabla vacía dice «falta decidir», y un
// valor inventado dice «ya está decidido». Las preguntas quedan en
// docs/COLA_DE_TRABAJO.md.

module.exports = function cashDocumentsSchema(db, safeAlter) {

  // ─── Los fondos de caja menor, por área ───────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS cj_funds (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      fund_code       TEXT    NOT NULL,
      name            TEXT    NOT NULL,
      organization_id INTEGER REFERENCES organizations(id),
      area            TEXT,
      -- Quién responde por el fondo. No es quien lo usa: es quien tiene que
      -- cuadrarlo, y en una diferencia es a quien se le pregunta.
      holder_id       INTEGER REFERENCES users(id),
      currency        TEXT    NOT NULL DEFAULT 'COP',

      -- El monto asignado y el saldo. El saldo NO se recalcula sumando los
      -- movimientos en cada consulta: se mantiene, y hay una función que
      -- comprueba que cuadre con la suma. Las dos cosas por separado, porque un
      -- saldo que solo se calcula no se puede comparar con nada.
      assigned_amount REAL    NOT NULL DEFAULT 0,
      balance         REAL    NOT NULL DEFAULT 0,

      active          INTEGER NOT NULL DEFAULT 1,
      opened_at       TEXT    NOT NULL DEFAULT (datetime('now')),
      closed_at       TEXT,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── El documento ───────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS cj_documents (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_number      TEXT    NOT NULL,
      doc_type        TEXT    NOT NULL,
      -- ENTRADA | SALIDA. Se escribe al crear, DERIVADA del tipo, y queda
      -- guardada para que una consulta de saldo no tenga que volver a
      -- derivarla —ni pueda derivarla distinto—.
      direction       TEXT    NOT NULL,

      organization_id INTEGER REFERENCES organizations(id),
      area            TEXT,
      fund_id         INTEGER REFERENCES cj_funds(id),

      -- Con quién es el movimiento. Puede ser un tercero sin registro —el
      -- ganadero al que se le paga en efectivo en la finca— así que el nombre es
      -- texto y el identificador opcional.
      counterparty_name TEXT  NOT NULL,
      counterparty_id   TEXT,

      concept         TEXT    NOT NULL,
      expense_category TEXT,

      doc_date        TEXT    NOT NULL,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      exchange_rate   REAL,
      amount          REAL    NOT NULL,

      payment_method  TEXT,
      bank_account    TEXT,
      reference       TEXT,

      -- A qué se imputa. Sin esto el gasto es un movimiento suelto que nadie
      -- puede atribuir a una operación.
      operation_id    INTEGER REFERENCES operations_spine(id),
      advance_id      INTEGER REFERENCES cj_documents(id),

      state           TEXT    NOT NULL DEFAULT 'BORRADOR',

      -- La autorización. Quién y cuándo, no solo que sí.
      authorized_by   INTEGER REFERENCES users(id),
      authorized_at   TEXT,
      rejected_by     INTEGER REFERENCES users(id),
      rejected_at     TEXT,
      rejection_reason TEXT,

      payload_hash      TEXT,
      payload_hash_algo TEXT,
      idempotency_key TEXT,

      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT,
      annulled_at     TEXT,
      annulled_reason TEXT,
      annulled_by     INTEGER REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS cj_sequences (
      doc_type        TEXT    NOT NULL,
      organization_id INTEGER,
      year            INTEGER NOT NULL,
      last_number     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (doc_type, organization_id, year)
    );

    CREATE TABLE IF NOT EXISTS cj_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES cj_documents(id) ON DELETE CASCADE,
      event_kind  TEXT    NOT NULL,
      from_state  TEXT,
      to_state    TEXT,
      detail      TEXT,
      user_id     INTEGER REFERENCES users(id),
      occurred_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Los adjuntos: la foto del recibo del almuerzo, la factura del hotel, el
    -- recibo de la compra en la finca. Con su huella, por lo mismo que en el
    -- documento soporte: un adjunto que se puede reemplazar sin que se note no
    -- sirve como soporte.
    CREATE TABLE IF NOT EXISTS cj_attachments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES cj_documents(id) ON DELETE CASCADE,
      kind        TEXT    NOT NULL,
      file_name   TEXT    NOT NULL,
      mime_type   TEXT,
      size_bytes  INTEGER,
      storage_ref TEXT    NOT NULL,
      sha256      TEXT    NOT NULL,
      uploaded_by INTEGER REFERENCES users(id),
      uploaded_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- ─── Las reglas del negocio, vacías a propósito ─────────────────────────
    --
    -- Topes por categoría de gasto, desde qué monto hace falta autorización y
    -- de quién. NO se siembra nada: una tabla vacía dice «falta decidir», y un
    -- valor inventado dice «ya está decidido». La diferencia importa el día que
    -- alguien rechace un gasto citando un tope que yo me inventé.
    CREATE TABLE IF NOT EXISTS cj_expense_rules (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id  INTEGER REFERENCES organizations(id),
      expense_category TEXT    NOT NULL,
      currency         TEXT    NOT NULL DEFAULT 'COP',
      max_amount       REAL,
      requires_auth_above REAL,
      requires_attachment INTEGER NOT NULL DEFAULT 1,
      authorizer_role  TEXT,
      note             TEXT,
      active           INTEGER NOT NULL DEFAULT 1,
      created_by       INTEGER REFERENCES users(id),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
    );
  `);

  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cj_numero
             ON cj_documents(doc_type, organization_id, doc_number)`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cj_idem
             ON cj_documents(idempotency_key) WHERE idempotency_key IS NOT NULL`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cj_fondo
             ON cj_funds(fund_code, organization_id)`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_cj_estado ON cj_documents(state, doc_type)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_cj_fondo_mov ON cj_documents(fund_id, state)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_cj_anticipo ON cj_documents(advance_id)");
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cj_regla
             ON cj_expense_rules(organization_id, expense_category, currency)
             WHERE active = 1`);
  } catch { /* ya existen */ }

  // ─── GOS-88 · LOS TOPES DE CAJA MENOR, que el dueño decidió ───────────────
  //
  // > «Caja menor, montos desde 10.000 pesos o 4 dólares hasta 200.000 pesos o
  // >  equivalente en dólares.»                              (respuesta 23)
  //
  // Y el techo es el MISMO umbral de la respuesta 3:
  //
  // > «Las facturas deben revisarse antes de pagar saldos, esto con facturas
  // >  mayores a 200.000 pesos colombianos o equivalente en dólares. Para
  // >  saldos menores deben cargarse y se manejan por caja menor.»
  //
  // O sea una sola frontera con dos lados: por encima va a revisión de
  // contabilidad, por debajo es caja menor. Por eso se siembra UNA vez acá y la
  // factura del proveedor la LEE de acá, en vez de llevar su propia copia.
  //
  // POR QUÉ ESTO NO ES UN NÚMERO INVENTADO, QUE ES LA DIFERENCIA
  //
  // `services/cashDocuments.js` tiene escrito, desde antes que yo llegara, el
  // motivo de que esta tabla estuviera VACÍA: «un valor por omisión diría ya
  // está decidido, y el día que alguien rechace un gasto citando un tope que yo
  // me inventé, el sistema habría decidido una política de la empresa».
  //
  // Tenía razón y por eso estaba vacía. Ahora está decidido, por el dueño, el
  // 2026-12-08, y queda con su fecha: si cambia, se cambia acá y no en el
  // código.
  //
  // LA CATEGORÍA '*' ES EL TOPE GENERAL
  //
  // `expense_category` es obligatoria y el índice único es por
  // (empresa, categoría, moneda). El '*' como comodín es la convención que
  // este sistema ya usa en las claves de permiso para decir «cualquiera», así
  // que no se inventa un significado nuevo. Una categoría concreta con su
  // propio tope lo sobreescribe, que es lo que la tabla ya sabía hacer.
  //
  // EL PISO VA EN LA NOTA Y NO EN UNA COLUMNA
  //
  // La tabla tiene techo (`max_amount`) y umbral de autorización
  // (`requires_auth_above`), pero no piso. El piso de 10.000 COP / 4 USD queda
  // escrito en la nota en vez de agregar una columna que solo este caso usa:
  // cuando haya un segundo caso que lo necesite, la columna se gana su lugar.
  {
    const propias = db.prepare(
      "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id").all();
    const insRegla = db.prepare(`INSERT OR IGNORE INTO cj_expense_rules
      (organization_id, expense_category, currency, max_amount,
       requires_auth_above, requires_attachment, authorizer_role, note)
      VALUES (?,'*',?,?,?,1,?,?)`);

    // Las dos monedas que el dueño nombró. El techo en dólares NO se calcula
    // con una tasa: él dijo «o equivalente en dólares» y convertir 200.000 COP
    // exigiría una TRM que cambia todos los días, así que el techo en dólares
    // es una cifra propia y no una conversión. Inventarle la tasa sería
    // decidir cuánto puede gastar alguien según el dólar de hoy.
    const TOPES = [
      ["COP", 200000, 200000, "JEFE_AREA",
       "Decidido por el dueño el 2026-12-08. Piso: 10.000 COP. Techo: 200.000 COP. " +
       "Por encima del techo la factura va a revisión de contabilidad antes de pagar saldos."],
      ["USD", 50, 50, "JEFE_AREA",
       "CONFIRMADO por el dueño el 2026-12-09: «50 dólares». Deja de ser marcador. " +
       "El techo en dolares NO sale de convertir los 200.000 COP: eso exigiria una TRM " +
       "que cambia a diario y haria que el mismo gasto pasara o no segun el dia. " +
       "Piso: 4 USD, de su respuesta 23."],
    ];

    db.transaction(() => {
      for (const o of propias) {
        for (const [moneda, techo, autoriza, rol, nota] of TOPES) {
          insRegla.run(o.id, moneda, techo, autoriza, rol, nota);
        }
      }
    })();
  }

  // ─── La UVT, que cambia cada año ──────────────────────────────────────────
  //
  // POR QUÉ ES UNA TABLA Y NO UNA CONSTANTE
  //
  // Casi todo límite tributario colombiano se expresa en UVT, y la UVT la fija
  // la DIAN por resolución cada diciembre. Un número en el código queda viejo el
  // 1 de enero y nadie se entera hasta que un cálculo sale mal, porque sigue
  // dando un resultado plausible.
  //
  // Se siembra SOLO el valor en firme. El de 2027 está propuesto en $55.673 y
  // NO se siembra: a la fecha de escribir esto la DIAN publicó el proyecto pero
  // no la resolución definitiva, y sembrar un proyecto como si fuera norma es
  // exactamente la clase de dato que después nadie vuelve a revisar.
  db.exec(`
    CREATE TABLE IF NOT EXISTS cj_uvt (
      year        INTEGER PRIMARY KEY,
      value       REAL    NOT NULL,
      source      TEXT,
      confirmed   INTEGER NOT NULL DEFAULT 0,
      note        TEXT
    );
  `);
  db.prepare(`INSERT OR IGNORE INTO cj_uvt (year, value, source, confirmed, note)
    VALUES (?,?,?,?,?)`).run(2026, 52374, "Resolución DIAN 000238 de 2025", 1,
    "Valor en firme para 2026.");
  db.prepare(`INSERT OR IGNORE INTO cj_uvt (year, value, source, confirmed, note)
    VALUES (?,?,?,?,?)`).run(2027, 55673, "Proyecto de resolución DIAN, nov. 2026", 0,
    "PROPUESTO, no en firme: la DIAN publicó el proyecto y el periodo de " +
    "comentarios cerró el 4 de diciembre de 2026. Hay que confirmar contra la " +
    "resolución definitiva antes de usarlo. Alza del 6,30 % certificada por DANE.");

  // ─── De dónde sale cada regla de gasto ────────────────────────────────────
  //
  // LA DISTINCIÓN QUE ESTA COLUMNA EXISTE PARA MARCAR
  //
  // El dueño pidió «la caja estándar Colombia desde lo mínimo hasta lo máximo
  // recomendado». Hay que decirle una cosa con claridad: NO EXISTE una norma
  // colombiana que fije un mínimo ni un máximo de caja menor. Eso es política
  // interna de cada empresa.
  //
  // Lo que la norma SÍ limita es otra cosa: la DEDUCIBILIDAD de los pagos en
  // efectivo (artículo 771-5 del Estatuto Tributario). Son dos asuntos
  // distintos y confundirlos haría creer que un tope de caja menor es
  // obligatorio cuando es una recomendación, o que una recomendación mía tiene
  // fuerza de norma.
  //
  // Así que cada regla dice de dónde viene: NORMA, RECOMENDACION o EMPRESA. Una
  // regla sembrada por mí no puede parecer una que fijó el dueño ni una que
  // exige la ley.
  safeAlter("ALTER TABLE cj_expense_rules ADD COLUMN origin TEXT NOT NULL DEFAULT 'EMPRESA'");
  safeAlter("ALTER TABLE cj_expense_rules ADD COLUMN max_uvt REAL");

  // Quién debe un gasto que se rechazó por falta de autorización.
  //
  //   «Si no hay gastos autorizados, los paga quien gastó sin autorización
  //    como define la norma.»
  //
  // Queda como una cuenta por cobrar a esa persona, NO como un descuento
  // automático de nómina: en Colombia descontar de un salario exige
  // autorización escrita del trabajador (Código Sustantivo del Trabajo). El
  // sistema registra la deuda y dice que el descuento necesita ese permiso.
  safeAlter("ALTER TABLE cj_documents ADD COLUMN owed_by_user_id INTEGER REFERENCES users(id)");
  safeAlter("ALTER TABLE cj_documents ADD COLUMN owed_amount REAL");
  safeAlter("ALTER TABLE cj_documents ADD COLUMN owed_settled_at TEXT");
  safeAlter("ALTER TABLE cj_documents ADD COLUMN owed_settled_ref TEXT");

  // ─── GOS-338 · El saldo del fondo, en unidades menores enteras ─────────────
  //
  // La tarea 1 del orden establecido es «precisión monetaria: las columnas de
  // dinero en REAL». Antes de migrar nada medí DÓNDE duele de verdad, y el
  // resultado conviene escribirlo porque fue casi todo negativo:
  //
  //   · La contabilidad ya está en enteros y suma con BigInt.
  //   · La factura electrónica, la retención y el certificado suman con el
  //     motor de dinero entero y solo guardan decimales en la frontera.
  //   · Ninguna suma de dinero en todo el backend esquiva ese motor.
  //
  // El único sitio que hace aritmética de dinero FUERA del motor es éste:
  //
  //     UPDATE cj_funds SET balance = balance - ?
  //
  // Eso es coma flotante dentro de SQLite. Demostrado: 300 gastos de 0,10
  // dejan el saldo en 969,9999999999932 en vez de 970, y diez centavos sueltos
  // dan 492,11999999999995 en vez de 492,12. La deriva por operación es de
  // 10⁻¹², así que NO es un problema de plata —harían falta mil millones de
  // gastos para perder un centavo—, y por eso no lo presento como un robo.
  //
  // Lo que sí rompe es la COMPARACIÓN. El saldo nunca se puede comparar por
  // igualdad: la conciliación del fondo usa una tolerancia de medio centavo
  // (`Math.abs(... ) < 0.005`), y esa tolerancia tapa cualquier descuadre real
  // menor que medio centavo. Un fondo de caja menor es el único número del
  // sistema que tiene que coincidir EXACTAMENTE con los billetes de la caja.
  //
  // POR QUÉ ENTEROS EN LA COLUMNA Y NO EL MOTOR EN JAVASCRIPT
  //
  // La forma obvia sería leer el saldo, restar con el motor y escribirlo. Pero
  // `balance = balance - ?` es ATÓMICO en SQL, y leer-y-escribir abre una
  // ventana entre las dos: hoy no es alcanzable —un proceso, better-sqlite3
  // síncrono— y se vuelve alcanzable con PostgreSQL, que es exactamente el
  // error que GOS-48 tuvo que corregir en su segunda pasada.
  //
  // Con la columna en unidades menores, `balance_minor = balance_minor - ?` es
  // aritmética ENTERA dentro de SQLite: exacta y atómica a la vez. No hay que
  // elegir entre las dos cosas.
  //
  // La columna REAL se mantiene al día como espejo para que nada de lo que la
  // lee se rompa, y la conciliación pasa a comparar los enteros SIN tolerancia.
  safeAlter("ALTER TABLE cj_funds ADD COLUMN balance_minor INTEGER");
  safeAlter("ALTER TABLE cj_funds ADD COLUMN assigned_amount_minor INTEGER");

  // Relleno de las filas que ya existen. El factor sale de la moneda y no de un
  // 100 escrito a mano: el peso chileno y el yen no tienen decimales, y un
  // factor fijo pondría el saldo cien veces mayor en esas monedas. Se usa el
  // mismo motor que el resto del sistema.
  //
  // La conversión va por `fromDecimal` + `toMinor` y NO por un `Math.round`
  // sobre un factor calculado acá: el motor ya sabe cuántos decimales tiene
  // cada moneda —el yen y el won no tienen ninguno— y aplica su propio
  // redondeo, el mismo que usa el resto del sistema. Un factor escrito a mano
  // pondría el saldo cien veces mayor en el yen, y redondear distinto que el
  // resto haría que la migración discrepara del cálculo que la sigue.
  //
  // Comprobado: `fromDecimal(969.9999999999932, "COP")` da 97000 centavos y no
  // 96999 — truncar habría perdido un centavo en la propia migración que
  // existe para no perder centavos.
  try {
    const M = require("../../services/money");
    // ALCANCE GLOBAL A PROPOSITO: esto es una MIGRACIÓN de arranque, no una
    // consulta de un usuario. Corre antes de que exista una sesión y su trabajo
    // es rellenar el saldo entero de TODOS los fondos de las tres empresas:
    // acotarla por organización dejaría sin rellenar los de las otras dos, y
    // esos fondos se quedarían conciliando con la tolerancia de medio centavo
    // para siempre sin que nadie sepa por qué. La detectora marcó las dos
    // consultas y tiene razón en marcarlas; la marca es la respuesta, con el
    // motivo, y no un filtro que rompería la migración.
    const pendientes = db.prepare(
      `SELECT id, currency, assigned_amount, balance FROM cj_funds
        WHERE balance_minor IS NULL OR assigned_amount_minor IS NULL`).all();
    if (pendientes.length) {
      // ALCANCE GLOBAL A PROPOSITO: el mismo relleno de arranque. Va por `id`,
      // uno por uno, sobre las filas que la consulta de arriba ya trajo.
      const upd = db.prepare(`UPDATE cj_funds
         SET balance_minor = ?, assigned_amount_minor = ? WHERE id = ?`);
      const tx = db.transaction(() => {
        for (const f of pendientes) {
          const cur = f.currency || M.DEFAULT_CURRENCY;
          upd.run(M.toMinor(M.fromDecimal(Number(f.balance || 0), cur)),
                  M.toMinor(M.fromDecimal(Number(f.assigned_amount || 0), cur)),
                  f.id);
        }
      });
      tx();
      console.log(`[DB] GOS-338 · saldo de ${pendientes.length} fondo(s) de caja ` +
                  `menor pasado a unidades menores enteras.`);
    }
  } catch (e) {
    // Un relleno que falla NO puede tumbar el arranque: el sistema sigue
    // funcionando con la columna REAL, que es lo que usaba hasta ahora. Pero se
    // DICE, porque un relleno silencioso que no corrió deja el saldo entero en
    // nulo y la conciliación exacta no se puede aplicar.
    console.log("[DB] GOS-338 · ATENCIÓN: no se pudo pasar el saldo de los fondos " +
                "a unidades menores: " + e.message);
  }

  // ─── El módulo, sus permisos y dos funciones distintas ────────────────────
  //
  // Son DOS funciones y no una, y la diferencia es el punto del eje aditivo:
  // quien carga un gasto en campo no es quien lo autoriza. Dárselas juntas a
  // una persona sería dejar que se autorice a sí misma, que es exactamente el
  // control que un comprobante de egreso existe para dejar por escrito.
  const cols = new Set(db.prepare("PRAGMA table_info(modules)").all().map(c => c.name));
  const campos = ["code", "name", "icon", "category", "sort_order", "min_level",
                  "description", "mythic_name", "mythic_meaning"].filter(c => cols.has(c));
  const valores = {
    code: "cash-documents", name: "Caja y Egresos", icon: "ti-cash", category: "FINANZAS",
    sort_order: 176, min_level: 40,
    description: "Recibos de caja, comprobantes de egreso, caja menor por area y " +
      "legalizacion de viaticos: el soporte de cada peso que entra y sale",
    mythic_name: "PLUTO",
    mythic_meaning: "Dios de la riqueza guardada, que responde por lo que entra y lo que sale",
  };
  db.prepare(`INSERT OR IGNORE INTO modules (${campos.join(",")})
    VALUES (${campos.map(() => "?").join(",")})`).run(...campos.map(c => valores[c]));

  {
    const insPerm = db.prepare(`INSERT OR IGNORE INTO permissions
      (module_code, resource, action, description) VALUES (?,?,?,?)`);
    for (const [accion, desc] of [
      ["VER",      "Consultar los movimientos de caja"],
      ["CREAR",    "Registrar un recibo o un gasto"],
      ["EDITAR",   "Corregir un documento en borrador"],
      ["APROBAR",  "Autorizar un egreso o una legalizacion"],
      ["ANULAR",   "Anular un documento"],
      ["EXPORTAR", "Exportar los movimientos"],
    ]) insPerm.run("cash-documents", "*", accion, desc);

    const insFn = db.prepare(`INSERT OR IGNORE INTO functions (code,name,description,area)
      VALUES (?,?,?,?)`);
    insFn.run("CARGA_DE_GASTOS", "Cargar gastos y recibos",
      "Registrar recibos de caja, gastos de campo y legalizacion de viaticos. " +
      "NO incluye autorizarlos: quien carga un gasto no es quien lo autoriza.",
      "CONTABILIDAD");
    insFn.run("AUTORIZA_GASTOS", "Autorizar egresos y legalizaciones",
      "Autorizar la salida de dinero y la legalizacion de un anticipo de viaje. " +
      "Se concede aparte de cargar, para que nadie se autorice a si mismo.",
      "CONTABILIDAD");

    const insFp = db.prepare(
      "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
    const pid = (accion) => db.prepare(
      "SELECT id FROM permissions WHERE module_code='cash-documents' AND action=?")
      .get(accion)?.id;

    const carga = db.prepare("SELECT id FROM functions WHERE code='CARGA_DE_GASTOS'").get()?.id;
    if (carga) for (const a of ["VER", "CREAR", "EDITAR"]) {
      const p = pid(a); if (p) insFp.run(carga, p);
    }
    const autoriza = db.prepare("SELECT id FROM functions WHERE code='AUTORIZA_GASTOS'").get()?.id;
    if (autoriza) for (const a of ["VER", "APROBAR"]) {
      const p = pid(a); if (p) insFp.run(autoriza, p);
    }
  }
};
