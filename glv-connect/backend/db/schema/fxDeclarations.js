"use strict";
// GOS-68 · Declaración de cambio por exportación de bienes.
//
// POR QUÉ HACE FALTA, Y POR QUÉ SE OLVIDA
//
// Toda exportación de bienes desde Colombia obliga a reintegrar las divisas por
// el mercado cambiario y a declararlo ante el Banco de la República. El
// documento contable lo dice así: «la declaración de cambio no la nombró y es
// obligatoria (…) No es un documento de la DIAN y se olvida justamente por eso».
//
// Y ahí está el valor de este módulo: no en producir un formulario, sino en que
// una exportación sin declaración de cambio NO PASE DESAPERCIBIDA. El formulario
// lo diligencia el banco con los datos; lo que no existe en ninguna parte es la
// lista de exportaciones cuyo reintegro nadie declaró.
//
// LO QUE INVESTIGUÉ Y LO QUE NO PUDE CONFIRMAR
//
// El régimen NO fue eliminado: la Resolución Externa 1 de 2018 de la Junta
// Directiva del Banco de la República sigue siendo la base, y la Circular
// Reglamentaria Externa DCIP-83 la desarrolla exigiendo suministrar «la
// información veraz y completa de los DATOS MÍNIMOS de cada operación de
// cambio, a través de la declaración de cambio».
//
// Numerales cambiarios que encontré para exportación de bienes:
//
//   1044  pago de exportaciones de bienes (divisas)
//   1060  pago de exportaciones de bienes en moneda legal colombiana
//   1061  pago de exportaciones pagadas con tarjeta de crédito internacional
//   1043  reintegro en plazo superior a doce meses, financiado por el exportador
//
// LO QUE NO PUDE CONFIRMAR, Y POR ESO NADA DE ESTO SE AFIRMA COMO NORMA:
//
//   · Cuál versión de la DCIP-83 está vigente hoy. Encontré un compendio
//     «vigente hasta octubre 31 de 2023» y otra versión fechada el 12 de
//     septiembre de 2023, así que hubo una actualización a finales de ese año y
//     las fuentes no dicen cuál rige ahora.
//   · El PLAZO de reintegro. Una fuente da seis meses desde la recepción de las
//     divisas citando la Resolución Externa 8 de 2000 —que pudo ser
//     reemplazada—, y un documento de 2016 habla de cinco días hábiles para
//     presentar el Formulario 2. Son cosas distintas y no pude establecer
//     ninguna de las dos.
//
// POR ESO EL PLAZO NO SE CALCULA Y LOS NUMERALES NACEN SIN CONFIRMAR
//
// Es la misma disciplina que GOS-52 aplicó al plazo del FURAT: el sistema no
// afirma una fecha legal que no puede sostener. Acá:
//
//   · los numerales entran con `source` y `confirmed = 0`, igual que las
//     tarifas de retención, para que una referencia que yo busqué no parezca
//     una norma que alguien verificó;
//   · el plazo de reintegro es CONFIGURABLE y empieza vacío. Sin configurar, el
//     sistema ordena por antigüedad y dice que no hay plazo cargado, en vez de
//     inventar un vencimiento.
//
// Un vencimiento inventado es peor que ninguno: se cumple a destiempo creyendo
// que se cumplió a tiempo.

module.exports = function fxDeclarationsSchema(db, safeAlter) {
  db.exec(`
    -- Los numerales cambiarios, como datos y con su procedencia.
    CREATE TABLE IF NOT EXISTS fx_numerals (
      code        TEXT PRIMARY KEY,
      label       TEXT NOT NULL,
      -- INGRESO: entran divisas. EGRESO: salen. Una exportación es ingreso.
      direction   TEXT NOT NULL CHECK(direction IN ('INGRESO','EGRESO')),
      -- A qué se aplica, en palabras, para que quien elija sepa cuál es el suyo.
      applies_to  TEXT,
      source      TEXT,
      -- 0 = lo encontré yo y nadie lo verificó. Lo pone en 1 quien lo confirme
      -- contra la circular vigente, y queda dicho quién y cuándo.
      confirmed   INTEGER NOT NULL DEFAULT 0,
      confirmed_by INTEGER REFERENCES users(id),
      confirmed_at TEXT,
      note        TEXT,
      active      INTEGER NOT NULL DEFAULT 1
    );

    -- La declaración de cambio de una operación.
    CREATE TABLE IF NOT EXISTS fx_declarations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      declaration_code TEXT NOT NULL UNIQUE,

      -- La operación que la origina. Es lo que permite preguntar «qué
      -- exportaciones no tienen declaración», que es la pregunta del módulo.
      operation_id  INTEGER,
      -- El número de la declaración de exportación (DEX) ante la DIAN. Es el
      -- dato con el que el banco ata el reintegro a la exportación.
      export_declaration TEXT,
      -- Y SU FECHA, que es desde donde se cuenta el plazo de reintegro.
      --
      -- Mi primera versión guardaba el número y no la fecha, y después pedía la
      -- fecha por parámetro para calcular el vencimiento: el dato con el que se
      -- cuenta un plazo legal no puede vivir fuera de la fila.
      export_declaration_date TEXT,

      numeral       TEXT NOT NULL,

      -- El valor reintegrado, en unidades menores ENTERAS. Esta tabla nace así
      -- y no en REAL: de acá sale una cifra que se reporta a una autoridad.
      currency      TEXT NOT NULL,
      amount_minor  INTEGER NOT NULL,

      -- La tasa aplicada y el equivalente en pesos, que es lo que la
      -- contabilidad registra. Se guardan los dos porque el equivalente
      -- recalculado con la tasa de hoy no es el que se declaró.
      exchange_rate REAL,
      amount_cop_minor INTEGER,

      -- Cuándo entraron las divisas y por cuál intermediario del mercado
      -- cambiario. Sin el IMC la declaración no se puede rastrear.
      reintegro_at  TEXT,
      imc_name      TEXT,
      -- El número que el banco devuelve al radicar.
      bank_reference TEXT,

      status        TEXT NOT NULL DEFAULT 'PENDIENTE',

      -- Por qué una exportación NO necesita declaración, cuando ese es el caso.
      -- No es un estado cómodo: exige motivo, porque «no aplica» sin motivo es
      -- indistinguible de «se olvidó».
      exemption_reason TEXT,

      organization_id INTEGER REFERENCES organizations(id),
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_fx_oper   ON fx_declarations(operation_id);
    CREATE INDEX IF NOT EXISTS idx_fx_estado ON fx_declarations(status);
    CREATE INDEX IF NOT EXISTS idx_fx_org    ON fx_declarations(organization_id);

    -- El plazo de reintegro, configurable y SIN valor por omisión.
    --
    -- Una sola fila por organización. Empieza vacía a propósito: no pude
    -- establecer el plazo vigente, y un plazo inventado haría que el sistema
    -- marcara vencimientos falsos o dejara pasar los verdaderos.
    CREATE TABLE IF NOT EXISTS fx_settings (
      organization_id INTEGER PRIMARY KEY REFERENCES organizations(id),
      -- Días para reintegrar, contados desde la fecha de la declaración de
      -- exportación. Nulo = no configurado.
      reintegro_days  INTEGER,
      -- De dónde sale ese plazo. Obligatorio si hay plazo: un vencimiento sin
      -- norma que lo sostenga no se puede defender.
      source          TEXT,
      set_by          INTEGER REFERENCES users(id),
      set_at          TEXT
    );
  `);

  // La siembra de numerales: lo que encontré, con su fuente, SIN confirmar.
  const ins = db.prepare(`INSERT OR IGNORE INTO fx_numerals
    (code, label, direction, applies_to, source, confirmed, note)
    VALUES (?,?,?,?,?,0,?)`);

  const FUENTE = "Circular Reglamentaria Externa DCIP-83 del Banco de la " +
    "República (compendios 2016-2023) y Resolución Externa 1 de 2018";
  const AVISO = "Referencia encontrada en documentos del Banco de la República " +
    "de 2016 a 2023. NO verificada contra la circular vigente: hubo una " +
    "actualización a finales de 2023 y no se pudo establecer cuál rige hoy. " +
    "Confírmelo con su contador o con el intermediario del mercado cambiario " +
    "antes de usarlo en una declaración.";

  for (const [c, l, d, a] of [
    ["1044", "Pago de exportaciones de bienes", "INGRESO",
     "Reintegro de divisas por una exportación de bienes, pagada en divisas"],
    ["1060", "Pago de exportaciones de bienes en moneda legal colombiana", "INGRESO",
     "El comprador del exterior paga en pesos colombianos"],
    ["1061", "Pago de exportaciones de bienes con tarjeta de crédito internacional",
     "INGRESO", "El pago llega por tarjeta de crédito internacional"],
    ["1043", "Reintegro por exportaciones de bienes en plazo superior a doce meses",
     "INGRESO",
     "El exportador financió al comprador y el reintegro ocurre después de doce " +
     "meses contados desde la declaración de exportación definitiva"],
  ]) ins.run(c, l, d, a, FUENTE, AVISO);
};
