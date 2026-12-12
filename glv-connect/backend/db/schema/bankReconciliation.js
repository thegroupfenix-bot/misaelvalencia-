"use strict";
// GOS-224 · P3 · Conciliación bancaria.
//
// Va después de `accounting`: una cuenta bancaria se concilia CONTRA una cuenta
// del catálogo, así que sin catálogo esto no significa nada.
//
// ─── EL ERROR QUE ESTA TABLA EXISTE PARA IMPEDIR ────────────────────────────
//
// En un extracto bancario, un «crédito» es plata que ENTRA a la cuenta. En el
// libro, esa misma plata es un DÉBITO a la cuenta de bancos. Invertirlo es el
// error clásico de la conciliación, y es silencioso: los dos lados tienen
// números y el total hasta puede cuadrar por casualidad.
//
// Por eso la línea del extracto no guarda un importe con signo: guarda
// `direction`, ENTRADA o SALIDA, en palabras. Y el emparejamiento EXIGE que una
// ENTRADA se case con un débito a la cuenta de bancos. Un importe con signo
// habría dejado que el error entre; una palabra no.

module.exports = function bankReconciliationSchema(db) {
  db.exec(`
    -- ─── La cuenta bancaria ────────────────────────────────────────────────
    --
    -- Se concilia contra UNA cuenta del catálogo (gl_account_code). Si dos
    -- cuentas bancarias apuntaran a la misma cuenta contable, el saldo del
    -- libro no se podría atribuir a ninguna de las dos y la conciliación
    -- dejaría de significar algo: por eso es única por empresa.
    CREATE TABLE IF NOT EXISTS acc_bank_accounts (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER REFERENCES organizations(id),
      code            TEXT    NOT NULL,
      name            TEXT    NOT NULL,
      bank_name       TEXT    NOT NULL,
      account_last4   TEXT,
      currency        TEXT    NOT NULL DEFAULT 'COP',
      gl_account_code TEXT    NOT NULL,
      active          INTEGER NOT NULL DEFAULT 1,
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(organization_id, code),
      UNIQUE(organization_id, gl_account_code)
    );

    -- ─── El extracto ───────────────────────────────────────────────────────
    --
    -- Saldo inicial y final SON del extracto, no calculados: la conciliación
    -- consiste precisamente en explicar la diferencia entre lo que dice el
    -- banco y lo que dice el libro. Calcularlos haría que siempre cuadre.
    CREATE TABLE IF NOT EXISTS acc_bank_statements (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id  INTEGER REFERENCES organizations(id),
      bank_account_id  INTEGER NOT NULL REFERENCES acc_bank_accounts(id),
      period_from      TEXT    NOT NULL,
      period_to        TEXT    NOT NULL,
      opening_minor    INTEGER NOT NULL,
      closing_minor    INTEGER NOT NULL,
      currency         TEXT    NOT NULL DEFAULT 'COP',
      status           TEXT    NOT NULL DEFAULT 'ABIERTO',
      closed_by        INTEGER REFERENCES users(id),
      closed_at        TEXT,
      created_by       INTEGER REFERENCES users(id),
      created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(organization_id, bank_account_id, period_from, period_to),
      CHECK(status IN ('ABIERTO','CONCILIADO')),
      CHECK(period_to >= period_from)
    );

    -- ─── Las líneas del extracto ───────────────────────────────────────────
    --
    -- direction en palabras y no un importe con signo: ver la cabecera.
    -- amount_minor es siempre POSITIVO.
    --
    -- matched_line_id apunta a UNA línea de comprobante, y es ÚNICA: dos
    -- líneas del extracto emparejadas con el mismo asiento contarían el mismo
    -- movimiento dos veces, que es exactamente lo que una conciliación
    -- existe para impedir.
    CREATE TABLE IF NOT EXISTS acc_bank_lines (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      statement_id    INTEGER NOT NULL REFERENCES acc_bank_statements(id) ON DELETE CASCADE,
      line_no         INTEGER NOT NULL,
      value_date      TEXT    NOT NULL,
      description     TEXT    NOT NULL,
      reference       TEXT,
      direction       TEXT    NOT NULL,
      amount_minor    INTEGER NOT NULL,
      matched_line_id INTEGER REFERENCES acc_voucher_lines(id),
      matched_by      INTEGER REFERENCES users(id),
      matched_at      TEXT,
      unmatch_reason  TEXT,
      CHECK(direction IN ('ENTRADA','SALIDA')),
      CHECK(amount_minor > 0),
      UNIQUE(statement_id, line_no)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_bank_match_unico
      ON acc_bank_lines(matched_line_id) WHERE matched_line_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_acc_bank_acc_org ON acc_bank_accounts(organization_id, code);
    CREATE INDEX IF NOT EXISTS idx_acc_bank_stm_org ON acc_bank_statements(organization_id, bank_account_id);
    CREATE INDEX IF NOT EXISTS idx_acc_bank_lin_stm ON acc_bank_lines(statement_id, line_no);
  `);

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
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_bk_code_sin_empresa
       ON acc_bank_accounts(code) WHERE organization_id IS NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_bk_gl_sin_empresa
       ON acc_bank_accounts(gl_account_code) WHERE organization_id IS NULL`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_ext_sin_empresa
       ON acc_bank_statements(bank_account_id, period_from, period_to)
     WHERE organization_id IS NULL`,
  ]) (db.safeIndex || ((s) => db.exec(s)))(sql);
};
