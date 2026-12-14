"use strict";
// GOS-27 · Condiciones comerciales por tipo de operación.
//
// LO QUE EL DUEÑO CORRIGIÓ
//
// El mínimo autorizado de la matriz de precios estaba escrito en el código
// como "el costo más 1 %". Pregunté si ese 1 % era el que quería y la
// respuesta cambió el planteamiento entero:
//
//   "venta de producto es el 12 % mínimo, en costo de armado de transporte
//    mínimo el 8 %, en armado de descargue, ensacado y almacenado mínimo el
//    12 %, más los costos de operación. Esos debemos fijarlos según cada
//    cotización de contratistas para cada operación; al final se fija en
//    dólares. En venta de productos agregamos el 12 al 15 %. Para protección
//    o reserva mínimo del 3 al 5 %."
//
// Dos cosas de ahí:
//
//   1. El 1 % no era bajo: era de otra cosa. El mínimo no es un colchón sobre
//      el costo, es el MARGEN del negocio, y va del 8 % al 12 % según qué se
//      esté armando. Un mínimo del 1 % dejaba autorizar cotizaciones muy por
//      debajo de lo que la empresa necesita para operar.
//   2. No hay UN mínimo: hay uno por tipo de operación. Un número fijo en el
//      código no podía representar eso.
//
// Y SOBRE LOS ANTICIPOS, QUE ERA LA OTRA PREGUNTA
//
//   "los valores de anticipo dejemos fijos para no tener variables, empecemos
//    con el 10 al 40 %, pero se divide por tipos de operación: en compra
//    mínimo el 40 %, en armado de descargue el 10 %, y el 40 % aplicando el
//    10 % de reserva cuando hay BL. Pero nos estamos complicando con esto:
//    podemos dejar un espacio para agregar operaciones y agregar condiciones
//    de ésta. Cada operación es única, por lo que debemos agregarla al sistema
//    desde un usuario autorizado; así se fijan porcentajes, anticipos, forma
//    de pago, adicional tiempos de pago, en qué momento."
//
// Esa última frase es la que manda, y es la razón de que esto sea una tabla y
// no una lista de constantes: el dueño no quiere que el programador decida los
// porcentajes. Quiere poder agregar un tipo de operación nuevo y fijarle sus
// condiciones sin que nadie toque código.
//
// LOS VALORES SEMBRADOS SON UN PUNTO DE PARTIDA, NO UNA REGLA
//
// Se siembran los cuatro tipos que nombró con los porcentajes que dio. Están
// marcados `seeded = 1` para que se distingan de los que él configure después,
// y son editables: si mañana el margen de transporte sube al 10 %, se cambia
// en la pantalla y no en un commit.
//
// POR QUÉ LOS RANGOS SON DOS COLUMNAS Y NO UNA
//
// "del 12 al 15 %" y "del 3 al 5 %" son rangos de verdad, no una imprecisión
// al hablar: el margen objetivo se negocia dentro de una banda. Guardar solo
// el piso perdería el techo, y guardar un promedio perdería los dos. El
// mínimo —que es el que bloquea— es su propia columna aparte, porque es el que
// el sistema tiene que hacer cumplir.

module.exports = function operationTermsSchema(db, safeAlter) {
  db.exec(`
    -- Un tipo de operación con sus condiciones comerciales. El usuario
    -- autorizado agrega los que necesite; el sistema no limita la lista.
    CREATE TABLE IF NOT EXISTS operation_terms (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      code                TEXT    NOT NULL UNIQUE,
      name                TEXT    NOT NULL,
      description         TEXT,

      -- ─── Margen ─────────────────────────────────────────────────────────
      -- El mínimo es el que BLOQUEA: por debajo de él una cotización no se
      -- autoriza sola. Los dos de objetivo son la banda de negociación.
      margin_min_pct      REAL    NOT NULL,
      margin_target_min_pct REAL,
      margin_target_max_pct REAL,

      -- ─── Reserva o protección ───────────────────────────────────────────
      -- Lo que se retiene para cubrir lo que aparezca en la operación.
      reserve_min_pct     REAL,
      reserve_max_pct     REAL,

      -- ─── Anticipo ───────────────────────────────────────────────────────
      advance_pct         REAL,
      -- "el 40 % aplicando el 10 % de reserva cuando hay BL": con documento de
      -- embarque el anticipo cambia, y la reserva que se retiene también. Son
      -- columnas aparte porque la condición es distinta, no un caso del mismo
      -- número.
      advance_pct_with_bl REAL,
      reserve_pct_with_bl REAL,

      -- ─── Pago ───────────────────────────────────────────────────────────
      payment_method      TEXT,
      -- "tiempos de pago, en qué momento": los días son el plazo y el momento
      -- es el hecho que lo dispara —contra documentos, contra descargue,
      -- contra entrega—. Un plazo sin hecho que lo arranque no se puede
      -- liquidar: 30 días desde cuándo.
      payment_term_days   INTEGER,
      payment_trigger     TEXT,

      -- Se fija en dólares al final, dijo el dueño. Se guarda por tipo porque
      -- el día que un tipo se liquide en reales esto ya lo contempla.
      settlement_currency TEXT    NOT NULL DEFAULT 'USD',

      active              INTEGER NOT NULL DEFAULT 1,
      -- Distingue lo sembrado de lo que configuró el dueño. No lo protege: lo
      -- sembrado también se edita. Solo deja ver de dónde salió cada número.
      seeded              INTEGER NOT NULL DEFAULT 0,
      notes               TEXT,
      created_by          INTEGER REFERENCES users(id),
      updated_by          INTEGER REFERENCES users(id),
      created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Toda modificación de una condición comercial queda con su valor
    -- anterior. Cambiar un margen mínimo cambia qué cotizaciones se autorizan
    -- solas, así que hay que poder responder "quién lo bajó y cuándo".
    CREATE TABLE IF NOT EXISTS operation_terms_history (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      terms_id       INTEGER NOT NULL REFERENCES operation_terms(id),
      field          TEXT    NOT NULL,
      old_value      TEXT,
      new_value      TEXT,
      changed_by     INTEGER REFERENCES users(id),
      changed_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      reason         TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_opterms_activo ON operation_terms(active, code);
    CREATE INDEX IF NOT EXISTS idx_opterms_hist   ON operation_terms_history(terms_id, changed_at);
  `);

  // La matriz de precios dice de qué tipo de operación es cada entrada, para
  // saber qué margen mínimo le aplica. Por omisión, venta de producto: es lo
  // que una entrada de matriz de precios es, salvo que se diga otra cosa.
  safeAlter("ALTER TABLE commercial_price_matrix ADD COLUMN operation_terms_code TEXT " +
            "NOT NULL DEFAULT 'VENTA_PRODUCTO'");

  // ─── GOS-377 · DE QUE EMPRESA ES CADA PRECIO ──────────────────────────────
  //
  // La matriz guarda `base_cost`, `target_margin`, `min_authorized_price` y
  // `sale_price`: la estructura de costo y EL PISO POR DEBAJO DEL CUAL NO SE
  // VENDE. Sin columna de empresa, las nueve consultas que la tocan veian las
  // filas de las tres, y la peor no es la pantalla sino el calculo de la
  // cotizacion: tomaba la entrada mas especifica sin mirar de quien era, asi
  // que una cotizacion de Miami podia quedar gobernada por el piso de Colombia.
  safeAlter("ALTER TABLE commercial_price_matrix ADD COLUMN organization_id INTEGER " +
            "REFERENCES organizations(id)");

  // Atribucion de lo que ya existe, DERIVADA DEL DATO y no supuesta: cada fila
  // guarda en `created_by` el nombre de usuario de quien la creo, y ese usuario
  // tiene empresa. Solo lo que no se puede derivar --creador desconocido o
  // borrado-- cae a la fundadora, y eso queda dicho acá en vez de escondido.
  //
  // ALCANCE GLOBAL A PROPOSITO: es la siembra de la columna de alcance. Acotarla
  // por empresa seria circular --busca justamente las filas sin empresa-- y
  // corre una sola vez, sin usuario que preguntar.
  // Y la tabla hermana, por el mismo motivo y en el mismo ciclo: `commercial_rules`
  // guarda `min_price_floor` y `max_discount_pct`, o sea el descuento maximo
  // autorizado. El calculo de la cotizacion EXIGE una regla vigente y la buscaba
  // sin mirar de quien era: sin esto, la cotizacion de una empresa quedaba
  // autorizada por el descuento maximo de otra. Separarlas en dos ciclos habria
  // dejado media cadena cerrada, y es la misma decision --que precio se autoriza--.
  safeAlter("ALTER TABLE commercial_rules ADD COLUMN organization_id INTEGER " +
            "REFERENCES organizations(id)");

  {
    for (const t of ["commercial_price_matrix", "commercial_rules"]) {
      db.prepare(`UPDATE ${t}
                     SET organization_id = (SELECT u.organization_id FROM users u
                                             WHERE u.username = ${t}.created_by)
                   WHERE organization_id IS NULL
                     AND created_by IS NOT NULL`).run();
    }

    const fundadora = db.prepare(
      "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1")
      .get()?.id ?? null;
    if (fundadora != null) {
      for (const t of ["commercial_price_matrix", "commercial_rules"]) {
        db.prepare(`UPDATE ${t} SET organization_id = ? WHERE organization_id IS NULL`)
          .run(fundadora);
      }
    }
  }

  // La función que concede configurar estas condiciones. Existe para que el
  // dueño pueda dársela a quien corresponda sin tener que ascenderlo a
  // dirección, que es justo para lo que se construyó el eje aditivo: conceder
  // lo justo en lugar de conceder de más.
  db.prepare(`INSERT OR IGNORE INTO functions (code,name,description,area)
    VALUES ('CONDICIONES_COMERCIALES','Configurar condiciones comerciales',
            'Fijar margen mínimo, anticipos, reserva y tiempos de pago por tipo de operación',
            'DIRECCION')`).run();
  {
    const f = db.prepare("SELECT id FROM functions WHERE code='CONDICIONES_COMERCIALES'").get()?.id;
    const insFp = db.prepare(
      "INSERT OR IGNORE INTO function_permissions (function_id,permission_id) VALUES (?,?)");
    if (f) {
      // GOS-48 · Se agregan los verbos de la MATRIZ DE PRECIOS.
      //
      // «Configurar condiciones comerciales» es exactamente eso: la matriz y
      // las reglas. Antes esos endpoints —nivel 70— los abría de refilón
      // `COMERCIAL_REGISTRO`, cuya descripción dice «crear y editar leads,
      // cotizaciones y documentos comerciales» y no menciona la matriz. Un
      // auxiliar comercial podía mover el precio mínimo autorizado de toda
      // cotización del sistema.
      //
      // La concesión va ACÁ y no en el bloque de GRANTS de `db/database.js`
      // porque esta función se crea en este archivo, que se carga unas
      // ochocientas líneas después: allá `fnId` habría devuelto `undefined` y
      // la concesión se habría saltado EN SILENCIO, que es el peor resultado
      // posible —parecería concedida y no lo estaría—.
      for (const accion of ["VER", "APROBAR", "EDITAR",
                            "VER_TARIFA", "CREAR_TARIFA"]) {
        const pid = db.prepare(
          "SELECT id FROM permissions WHERE module_code='commercial' AND action=?").get(accion)?.id;
        if (pid) insFp.run(f, pid);
      }
    }
  }

  // ─── Siembra: los cuatro tipos que el dueño nombró ────────────────────────
  //
  // `INSERT OR IGNORE` para que una instalación que ya los tenga editados no
  // los pierda al reiniciar. Es la diferencia entre sembrar y sobrescribir.
  const ins = db.prepare(`
    INSERT OR IGNORE INTO operation_terms
      (code, name, description, margin_min_pct, margin_target_min_pct,
       margin_target_max_pct, reserve_min_pct, reserve_max_pct, advance_pct,
       advance_pct_with_bl, reserve_pct_with_bl, payment_method,
       payment_term_days, payment_trigger, settlement_currency, seeded, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`);

  [
    ["VENTA_PRODUCTO", "Venta de producto",
     "Venta de mercancía al cliente final. El margen objetivo se negocia entre el 12 y el 15 %.",
     12, 12, 15, 3, 5, null, null, null, null, null, null, "USD",
     "Mínimo del 12 % indicado por el dueño. El objetivo del 12 al 15 % es la banda de negociación."],

    ["COMPRA", "Compra a proveedor",
     "Compra de mercancía. El anticipo mínimo es del 40 %.",
     // La compra no tiene margen propio: el margen se gana en la venta. Se
     // deja en 0 para que no bloquee nada, y queda dicho aquí por qué.
     0, null, null, 3, 5, 40, 40, 10, null, null, null, "USD",
     "Anticipo mínimo del 40 % indicado por el dueño. Con BL, el 40 % retiene el 10 % de reserva. Sin margen propio: el margen se gana en la venta."],

    ["ARMADO_TRANSPORTE", "Armado de transporte",
     "Costo de armar el transporte de la operación. Se cotiza con contratistas y se fija en dólares.",
     8, 8, null, 3, 5, null, null, null, null, null, null, "USD",
     "Mínimo del 8 % indicado por el dueño. Los costos se fijan por operación según cotización de contratistas."],

    ["ARMADO_DESCARGUE", "Armado de descargue, ensacado y almacenado",
     "Descargue, ensacado y almacenamiento. Se cotiza con contratistas y se fija en dólares.",
     12, 12, null, 3, 5, 10, 40, 10, null, null, null, "USD",
     "Mínimo del 12 % y anticipo del 10 % indicados por el dueño. Con BL, el 40 % retiene el 10 % de reserva."],
  ].forEach(r => ins.run(...r));
};
