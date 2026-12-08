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
