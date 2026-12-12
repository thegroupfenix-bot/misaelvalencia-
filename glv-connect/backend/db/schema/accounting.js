"use strict";
// GOS-223 · P3 · EL LIBRO PROPIO. Catálogo de cuentas, períodos y comprobante
// de diario.
//
// POR QUÉ ESTO EXISTE, Y POR QUÉ NO EXISTÍA ANTES
//
// Hasta hoy GOS decía, escrito en `services/extractoContable.js`: «NO es un
// libro, ni un asiento, ni una partida doble: no hay plan de cuentas en GOS y
// no me corresponde inventarle uno». Esa frase era correcta mientras la
// respuesta del dueño fuera «la contabilidad vive afuera».
//
// El dueño contestó P3: **no hay programa contable, trabajan en Excel, y
// quieren programa propio para todo el grupo**. Entonces GOS es el libro, y el
// plan de cuentas deja de ser una invención mía para ser un dato que el
// contador configura. La diferencia es exactamente ésa: el sistema trae la
// ESTRUCTURA —que es norma— y el contador trae SUS cuentas.
//
// ─── LO QUE SE SIEMBRA Y LO QUE NO ──────────────────────────────────────────
//
// Se siembran las NUEVE CLASES del PUC colombiano (Decreto 2650 de 1993), que
// son estructura estable y citable, con su naturaleza. NO se siembra el detalle
// de cuentas y subcuentas: cada empresa del grupo usa las suyas, Brasil tiene
// otro plano de contas y Miami otro marco. Sembrarle 300 cuentas que nadie
// pidió es peor que no sembrar: el contador no sabría cuáles son suyas.
//
// ─── EL CATÁLOGO ES POR EMPRESA, DESDE SU NACIMIENTO ────────────────────────
//
// Tres empresas en tres países con tres marcos contables. Un catálogo
// compartido haría que la cuenta 1105 significara una cosa en Colombia y otra
// en Brasil, y el balance de una empresa sumaría cuentas de otra. La columna va
// desde el primer día y la tabla entra al registro de alcance: separar ahora es
// reversible, unir después no.

module.exports = function accountingSchema(db) {
  db.exec(`
    -- ─── Catálogo de cuentas ───────────────────────────────────────────────
    --
    -- La columna level es el número de dígitos del código, que es como el PUC
    -- define la jerarquía: 1 clase, 2 grupo, 4 cuenta, 6 subcuenta. Y postable
    -- dice si se puede imputar: imputar a un total de grupo es como un balance
    -- de prueba deja de cuadrar sin que nadie vea dónde.
    CREATE TABLE IF NOT EXISTS acc_accounts (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER REFERENCES organizations(id),
      code            TEXT    NOT NULL,
      name            TEXT    NOT NULL,
      account_class   TEXT    NOT NULL,
      nature          TEXT    NOT NULL DEFAULT 'DEBITO',
      level           INTEGER NOT NULL,
      parent_code     TEXT,
      postable        INTEGER NOT NULL DEFAULT 0,
      requires_third_party INTEGER NOT NULL DEFAULT 0,
      requires_cost_center INTEGER NOT NULL DEFAULT 0,
      currency        TEXT,
      legal_basis     TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(organization_id, code),
      CHECK(nature IN ('DEBITO','CREDITO')),
      CHECK(level > 0)
    );

    -- ─── Períodos contables ────────────────────────────────────────────────
    --
    -- El período CERRADO es lo que impide que alguien toque un mes ya
    -- declarado. Sin esto, una corrección de hoy cambia el impuesto que se
    -- pagó en marzo y la declaración deja de poder defenderse.
    CREATE TABLE IF NOT EXISTS acc_periods (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER REFERENCES organizations(id),
      year            INTEGER NOT NULL,
      month           INTEGER NOT NULL,
      status          TEXT    NOT NULL DEFAULT 'ABIERTO',
      closed_by       INTEGER REFERENCES users(id),
      closed_at       TEXT,
      reopened_by     INTEGER REFERENCES users(id),
      reopened_at     TEXT,
      reopen_reason   TEXT,
      UNIQUE(organization_id, year, month),
      CHECK(status IN ('ABIERTO','CERRADO')),
      CHECK(month BETWEEN 1 AND 12)
    );

    -- ─── Comprobante de diario ─────────────────────────────────────────────
    --
    -- BORRADOR mientras se teclea; CONTABILIZADO cuando entra al libro. Lo que
    -- está en borrador NO afecta ningún saldo, y por eso un borrador puede
    -- estar descuadrado: se está escribiendo. Lo que no puede es
    -- CONTABILIZARSE descuadrado.
    --
    -- Un comprobante contabilizado NO se edita ni se borra: se reversa con
    -- otro. Editar un asiento ya contabilizado es borrar el rastro de lo que
    -- decía el libro cuando se declaró.
    CREATE TABLE IF NOT EXISTS acc_vouchers (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER REFERENCES organizations(id),
      voucher_code    TEXT,
      voucher_type    TEXT    NOT NULL DEFAULT 'DIARIO',
      voucher_date    TEXT    NOT NULL,
      description     TEXT    NOT NULL,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      status          TEXT    NOT NULL DEFAULT 'BORRADOR',
      source_kind     TEXT,
      source_id       INTEGER,
      reverses_id     INTEGER REFERENCES acc_vouchers(id),
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      posted_by       INTEGER REFERENCES users(id),
      posted_at       TEXT,
      voided_by       INTEGER REFERENCES users(id),
      voided_at       TEXT,
      void_reason     TEXT,
      CHECK(status IN ('BORRADOR','CONTABILIZADO','ANULADO'))
    );

    -- Los importes van en UNIDADES MENORES, enteras, como todo el dinero de
    -- GOS: un centavo en coma flotante se pierde al sumar mil filas, y un
    -- balance que no cuadra por un centavo no se puede firmar.
    --
    -- Débito Y crédito en la misma línea es el error que hace cuadrar un
    -- asiento que está mal, así que el CHECK exige exactamente uno de los dos.
    CREATE TABLE IF NOT EXISTS acc_voucher_lines (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_id      INTEGER NOT NULL REFERENCES acc_vouchers(id) ON DELETE CASCADE,
      line_no         INTEGER NOT NULL,
      account_code    TEXT    NOT NULL,
      debit_minor     INTEGER NOT NULL DEFAULT 0,
      credit_minor    INTEGER NOT NULL DEFAULT 0,
      third_party_kind TEXT,
      third_party_id  INTEGER,
      cost_center     TEXT,
      notes           TEXT,
      CHECK(debit_minor >= 0 AND credit_minor >= 0),
      CHECK((debit_minor = 0) != (credit_minor = 0))
    );

    CREATE INDEX IF NOT EXISTS idx_acc_acc_org   ON acc_accounts(organization_id, code);
    CREATE INDEX IF NOT EXISTS idx_acc_per_org   ON acc_periods(organization_id, year, month);
    CREATE INDEX IF NOT EXISTS idx_acc_vou_org   ON acc_vouchers(organization_id, voucher_date);
    CREATE INDEX IF NOT EXISTS idx_acc_vou_stat  ON acc_vouchers(organization_id, status);
    CREATE INDEX IF NOT EXISTS idx_acc_lin_vou   ON acc_voucher_lines(voucher_id, line_no);
    CREATE INDEX IF NOT EXISTS idx_acc_lin_acc   ON acc_voucher_lines(account_code);

    -- ─── GOS-266 · LAS REGLAS DE CONTABILIZACIÓN ───────────────────────────
    --
    -- EL HUECO QUE ESTA TABLA CIERRA, Y EL QUE NO
    --
    -- Nada en la aplicación creaba un comprobante: la factura que GOS emite no
    -- producía su asiento, ni la nómina, ni la caja menor. El libro existía y
    -- había que teclearlo aparte, o sea dos trabajos de digitación que van a
    -- discrepar.
    --
    -- Lo que NO hace esta tabla es decidir qué cuenta mueve cada documento.
    -- Eso lo decide el contador —es la pregunta P29— y el sistema no lo puede
    -- inventar: una cuenta equivocada produce un balance que parece correcto y
    -- está mal, que es el peor resultado posible.
    --
    -- Así que acá vive la regla que ALGUIEN CONFIGURÓ, y el motor la aplica.
    -- Sin regla, el motor SE NIEGA y dice cuál falta. No adivina.
    --
    -- «justification» es NOT NULL a propósito: es lo que se le responde a un
    -- revisor que pregunta por qué el flete de exportación va a esa cuenta y
    -- no a otra. Una regla sin motivo escrito es una cuenta que nadie puede
    -- defender seis meses después.
    CREATE TABLE IF NOT EXISTS acc_posting_rules (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      source_kind     TEXT    NOT NULL,
      line_role       TEXT    NOT NULL,
      account_code    TEXT    NOT NULL,
      side            TEXT    NOT NULL,
      active          INTEGER NOT NULL DEFAULT 1,
      justification   TEXT    NOT NULL,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_by      INTEGER REFERENCES users(id),
      updated_at      TEXT,
      -- Un papel de un documento mueve UNA cuenta. Dos reglas para el mismo
      -- papel es la forma en que el asiento deja de ser reproducible: el mismo
      -- documento daría asientos distintos según cuál regla se leyera primero.
      UNIQUE(organization_id, source_kind, line_role),
      CHECK(side IN ('DEBITO','CREDITO'))
    );

    CREATE INDEX IF NOT EXISTS idx_acc_rule_src
      ON acc_posting_rules(organization_id, source_kind, active);
  `);

  // ─── GOS-265 · UN DOCUMENTO SE CONTABILIZA UNA VEZ ────────────────────────
  //
  // EL DEFECTO: `acc_vouchers` guardaba `source_kind` y `source_id` —de qué
  // documento salió el asiento— y NADA impedía que el mismo documento
  // produjera dos asientos. Dos clics en «contabilizar» sobre la misma
  // factura la cuentan dos veces en el estado de resultados, y el balance que
  // se firma declara una venta que no existió. Es la misma clase que el doble
  // clic de la factura electrónica (defecto 48), un piso más abajo: ahí se
  // gastaban dos consecutivos de la DIAN, acá se duplica la utilidad.
  //
  // POR QUÉ EL ÍNDICE LLEVA TRES CONDICIONES Y NO UNA
  //
  // Un índice único simple sobre (empresa, tipo, id) ROMPERÍA LOS REVERSOS:
  // `reversar` copia a propósito el enlace al documento de origen, así que el
  // asiento de reverso choca con el que reversa. Un arreglo que impide
  // corregir un asiento mal contabilizado es peor que el defecto.
  //
  //   · `reverses_id IS NULL`   — el reverso no compite con su original.
  //   · `status <> 'ANULADO'`   — anulado el asiento equivocado, el documento
  //                               se puede volver a contabilizar. SQLite
  //                               reevalúa el predicado al actualizar, así que
  //                               la fila sale del índice al anularse.
  //   · ambos campos no nulos   — los asientos tecleados a mano no tienen
  //                               documento de origen y no se estorban.
  (db.safeIndex || ((sql) => db.exec(sql)))(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_vou_origen
       ON acc_vouchers(organization_id, source_kind, source_id)
     WHERE source_kind IS NOT NULL AND source_id IS NOT NULL
       AND reverses_id IS NULL AND status <> 'ANULADO'`);

  // ─── GOS-273 · EL AGUJERO DE «NULL NO ES IGUAL A NULL» ────────────────────
  //
  // EN SQLITE, DOS NULL NO CHOCAN DENTRO DE UN UNIQUE. Así que
  // `UNIQUE(organization_id, ...)` con la empresa NULLABLE no protege nada en
  // cuanto una fila llega sin empresa: dos filas con la misma clave y empresa
  // nula entran las dos.
  //
  // Lo medí y es reproducible: metí dos cuentas bancarias con la MISMA cuenta
  // contable y empresa nula, y entraron las dos. Eso rompe en silencio la
  // garantía en la que me apoyé en GOS-270 —«una cuenta contable pertenece a
  // UNA sola cuenta bancaria», de donde sale el lado del banco en el asiento
  // del extracto—. Con dos, el asiento iría contra una cuenta elegida al azar.
  //
  // El servicio nunca escribe NULL: `alcance()` exige empresa. Pero «nunca
  // debería pasar» es exactamente de lo que trata esta sesión.
  //
  // POR QUÉ UN ÍNDICE PARCIAL Y NO `NOT NULL`
  //
  // Poner NOT NULL en SQLite exige RECONSTRUIR la tabla, y estas pueden tener
  // datos en el servidor del dueño. El índice parcial cierra el agujero sin
  // tocar una fila y se puede revertir. Lo que NO hago es dejarlo abierto
  // porque el servicio «no debería» escribir NULL.
  for (const sql of [
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_acc_sin_empresa
       ON acc_accounts(code) WHERE organization_id IS NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_per_sin_empresa
       ON acc_periods(year, month) WHERE organization_id IS NULL`,
  ]) (db.safeIndex || ((s) => db.exec(s)))(sql);
};
