"use strict";
// GOS-88 · La factura del proveedor, y sus dos reglas duras.
//
// LO QUE EL DUEÑO DECIDIÓ, LITERAL (respuesta 3)
//
// > «Toda factura debe tener una orden de compra o servicio emitida. Sin esta
// >  no se hacen pagos, despacho, soportes de la norma. Esto debe ser
// >  concurrente.»
//
// > «Las facturas deben revisarse antes de pagar saldos, esto con facturas
// >  mayores a 200.000 pesos colombianos o equivalente en dólares. Para saldos
// >  menores deben cargarse y se manejan por caja menor.»
//
// Y de la respuesta 11, que es la que explica POR QUÉ la vigencia importa:
//
// > «Siempre debe anexar la orden de servicio vigente. Si está vencida no la
// >  procesarán. Cuenta de cobro con orden de servicio vencida debe solicitar
// >  orden actualizada, así evitamos que nos envíen facturas dobles por el
// >  mismo servicio.»
//
// O sea que la vigencia de la orden no es burocracia: es lo que impide que el
// mismo servicio se cobre dos veces.

module.exports = function supplierInvoicesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS supplier_invoices (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,

      supplier_id     INTEGER NOT NULL REFERENCES suppliers(id),

      -- El número que trae la factura del proveedor, que es SU consecutivo y
      -- no el nuestro. Único por proveedor: el mismo número del mismo
      -- proveedor es la misma factura, y es la primera defensa contra el
      -- cobro doble que el dueño nombró.
      supplier_number TEXT    NOT NULL,
      issue_date      TEXT    NOT NULL,

      -- ─── El dinero, en unidades menores enteras ──────────────────────────
      --
      -- Toda cifra de dinero de este sistema pasa por services/money.js. Es la
      -- clase de defecto que se cerró cuatro veces en esta sesión: la
      -- retención, la tarifa portuaria, el total de la factura electrónica y
      -- el costeo de agro, todos por calcular dinero fuera del motor.
      currency        TEXT    NOT NULL,
      subtotal_minor  INTEGER NOT NULL DEFAULT 0,
      taxes_minor     INTEGER NOT NULL DEFAULT 0,
      -- Las deducciones que el dueño nombró en la respuesta 2.
      deductions_minor INTEGER NOT NULL DEFAULT 0,
      total_minor     INTEGER NOT NULL,

      -- ─── LA ORDEN, QUE ES OBLIGATORIA ────────────────────────────────────
      --
      -- «Sin esta no se hacen pagos, despacho, soportes de la norma.»
      --
      -- Son dos tipos porque el sistema tiene dos cosas distintas: la orden de
      -- COMPRA trae mercancía y se cierra cuando llega; la orden de SERVICIO
      -- no trae mercancía y se cierra cuando alguien acepta que se prestó.
      -- Una factura cuelga de una o de la otra, nunca de ninguna.
      --
      -- No hay llave foránea a las dos a la vez —SQLite no lo permite— así que
      -- la comprobación va en el servicio, con prueba.
      order_kind      TEXT    NOT NULL
                              CHECK (order_kind IN ('COMPRA','SERVICIO')),
      order_id        INTEGER NOT NULL,
      -- La vigencia de la orden AL MOMENTO de recibir la factura, copiada acá.
      -- No se consulta la orden después: si la orden se renueva, esta factura
      -- siguió siendo válida contra la vigencia que tenía cuando entró, y eso
      -- es lo que una auditoría necesita saber.
      order_valid_until TEXT,

      -- ─── El camino: revisión o caja menor ────────────────────────────────
      --
      -- Lo decide el monto contra el techo de cj_expense_rules, que es la
      -- MISMA frontera de la caja menor y no una copia. El valor queda escrito
      -- en la fila para que una auditoría vea por qué fue por donde fue, sin
      -- tener que reconstruir el techo que había ese día.
      route           TEXT    NOT NULL
                              CHECK (route IN ('REVISION_CONTABILIDAD','CAJA_MENOR')),
      route_threshold_minor INTEGER,

      state           TEXT    NOT NULL DEFAULT 'RECIBIDA'
                              CHECK (state IN
                                ('RECIBIDA','EN_REVISION','APROBADA','PAGADA','RECHAZADA')),
      state_note      TEXT,

      -- El área que originó el gasto: es a su jefe a quien contabilidad le
      -- confirma el pago, según la respuesta 3.
      area_code       TEXT,

      organization_id INTEGER REFERENCES organizations(id),
      created_by      INTEGER REFERENCES users(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at      TEXT
    );

    -- ─── GOS-151 · EL ESTADO DE LOS EVENTOS TRIBUTARIOS ────────────────────
    --
    -- Es la pieza que pidió el dueño en su respuesta C6, con sus palabras:
    --
    --   «para las compras a crédito, el ERP solo almacenará los estados de los
    --    eventos tributarios que se gestionen de forma manual en la plataforma
    --    externa para asegurar la deducibilidad de impuestos, omitiendo
    --    completamente cualquier desarrollo relacionado con RADIAN o
    --    negociación de facturas»
    --
    -- Así que esto es UN REGISTRO DE ESTADOS, no un libro y no una
    -- integración. El evento lo gestiona una persona en la plataforma externa;
    -- acá queda constancia de que lo hizo, con qué referencia y cuándo, que es
    -- lo que sostiene la deducción si alguien la revisa.
    --
    -- NADA DE RADIAN. El dueño lo excluyó expresamente y no hay ni una columna
    -- que apunte a eso.
    --
    -- POR QUÉ EL TIPO DE EVENTO ES TEXTO Y NO UNA LISTA MÍA
    --
    -- Inventar el catálogo de eventos tributarios sería inventarle una
    -- taxonomía fiscal al negocio: cada nombre que yo pusiera parecería
    -- oficial. El tipo lo escribe quien registra —es quien acaba de hacer el
    -- trámite— y lo que SÍ se exige es la REFERENCIA EXTERNA, que es la prueba
    -- de que el trámite existe. Es la misma forma que el dueño aprobó para la
    -- clase de riesgo de la ARL: campo libre con justificación obligatoria.
    CREATE TABLE IF NOT EXISTS si_tax_events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id      INTEGER NOT NULL REFERENCES supplier_invoices(id) ON DELETE CASCADE,
      event_type      TEXT    NOT NULL,
      -- El acuse, el número o el consecutivo que devolvió la plataforma
      -- externa. Sin esto el registro es una afirmación sin respaldo.
      external_ref    TEXT    NOT NULL,
      event_date      TEXT    NOT NULL,
      note            TEXT,
      registered_by   INTEGER REFERENCES users(id),
      organization_id INTEGER REFERENCES organizations(id),
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      -- El mismo evento con la misma referencia no se registra dos veces: dos
      -- constancias del mismo trámite hacen dudar de las dos.
      UNIQUE(invoice_id, event_type, external_ref)
    );

    CREATE INDEX IF NOT EXISTS idx_sitax_inv ON si_tax_events(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_sitax_org ON si_tax_events(organization_id);

    CREATE INDEX IF NOT EXISTS idx_sinv_org   ON supplier_invoices(organization_id);
    CREATE INDEX IF NOT EXISTS idx_sinv_prov  ON supplier_invoices(supplier_id, state);
    CREATE INDEX IF NOT EXISTS idx_sinv_orden ON supplier_invoices(order_kind, order_id);
  `);

  // El mismo número del mismo proveedor es la misma factura. Es la defensa
  // contra el cobro doble, y va en la base y no solo en el servicio: una
  // comprobación que solo vive en el código se salta con una carga de datos.
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sinv_numero
               ON supplier_invoices(supplier_id, supplier_number)`);
  } catch (e) {
    console.error(`[DB] AVISO: no se pudo crear idx_sinv_numero: ${e.message}`);
  }
};
