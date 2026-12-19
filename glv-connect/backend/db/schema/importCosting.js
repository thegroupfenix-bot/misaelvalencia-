"use strict";
// GOS-503 · EL COSTO REAL DE NACIONALIZAR UNA IMPORTACIÓN
//
// DE DÓNDE SALE, Y ES UNA FRASE DEL DUEÑO
//
//   «Todo va por acá, por GOS. Todo es todo. Inauguraremos este sistema con
//    esa importación de urea.»
//
// LO QUE FALTABA, MEDIDO
//
// La mercancía entraba a inventario al precio de la ORDEN DE COMPRA. Nada
// más: ni flete marítimo, ni seguro, ni arancel, ni gastos de puerto, ni
// transporte interno, ni ensacado.
//
// En una importación eso no es un redondeo. Para 30.000 toneladas de urea,
// el costo por tonelada que el sistema cree es entre un 15 % y un 30 % menor
// que el real, y sobre ese número se calcula el margen de todo lo que se
// venda después. El sistema no diría «no sé»: diría un número, y el número
// estaría mal.
//
// LO QUE NO SE INVENTA ACÁ, Y ES LA MITAD DEL DISEÑO
//
// Esta tabla NO trae ninguna tarifa. Ni el arancel de la urea, ni la prima de
// seguro, ni la TRM. Todas son datos que escribe quien hace la importación,
// porque todas cambian por partida arancelaria, por acuerdo comercial, por
// póliza y por día. Una tarifa sembrada «de ejemplo» es exactamente cómo un
// sistema entrega una cifra que parece correcta y no lo es.
//
// Lo que sí aporta el sistema es el ORDEN en que se aplican, que no es
// opinable: lo fija la norma aduanera y ya vive en `services/agribusiness.js`
// --FOB más flete más seguro da el valor en aduana; el arancel se liquida
// sobre ese valor; la base del IVA es el valor en aduana más el arancel--.
// Ese motor ya existía y estaba sin conectar a compras: esta tabla es el
// cable que faltaba, no un cálculo nuevo.
//
// POR QUÉ UNA TABLA APARTE Y NO COLUMNAS EN `purchase_orders`
//
// Porque la inmensa mayoría de las órdenes son compras locales que no
// nacionalizan nada, y catorce columnas vacías en la tabla que se lee en cada
// listado es peso muerto. Además, que la fila EXISTA es la señal de «esta
// orden es una importación»: no hace falta una bandera aparte que alguien
// pueda dejar desincronizada.
//
// EL FOB NO SE GUARDA ACÁ. Sale de la línea de la orden --`unit_cost`-- y
// copiarlo sería tener el mismo precio en dos sitios que se desincronizan.

module.exports = function (db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS import_costings (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_order_id    INTEGER NOT NULL UNIQUE
                           REFERENCES purchase_orders(id) ON DELETE CASCADE,

      -- Qué trae incluido el precio del proveedor. Decide si hay que sumar
      -- flete y seguro o si ya están dentro: sumarlos a un precio CIF los
      -- contaría dos veces.
      incoterm             TEXT    NOT NULL DEFAULT 'CIF',

      -- En dólares por tonelada, como se cotiza un flete marítimo a granel.
      freight_usd_t        REAL    NOT NULL DEFAULT 0,
      -- La prima del seguro va en PORCENTAJE del valor, no en dólares: así la
      -- cotizan las pólizas de transporte y así la liquida la aduana.
      insurance_pct        REAL    NOT NULL DEFAULT 0,

      -- La tasa de cambio con la que se pasa a pesos. Va EN LA FILA y no se
      -- busca al vuelo a propósito: recalcular un costeo de diciembre con la
      -- tasa de marzo daría otro número, y entonces el costo de la operación
      -- no se puede defender ante nadie. Es un dato, no una constante.
      trm                  REAL,

      tariff_pct           REAL    NOT NULL DEFAULT 0,
      vat_pct              REAL    NOT NULL DEFAULT 0,
      -- El IVA de una importación suele ser descontable, así que para el
      -- COSTO no cuenta. Se guarda la decisión, no se asume.
      vat_excluded         INTEGER NOT NULL DEFAULT 1 CHECK(vat_excluded IN (0,1)),

      -- Todo lo de puerto adentro, en pesos por tonelada.
      port_cost_cop_t      REAL    NOT NULL DEFAULT 0,
      storage_cop_t        REAL    NOT NULL DEFAULT 0,
      packaging_cop_t      REAL    NOT NULL DEFAULT 0,
      inland_freight_cop_t REAL    NOT NULL DEFAULT 0,
      financial_cop_t      REAL    NOT NULL DEFAULT 0,
      overhead_cop_t       REAL    NOT NULL DEFAULT 0,

      -- La merma a granel. El porcentaje sale del contrato o de la norma y es
      -- la P70, sin contestar: por eso arranca en cero y no en un valor
      -- «típico» inventado por mí.
      shrinkage_pct        REAL    NOT NULL DEFAULT 0,

      notes                TEXT,
      created_by           INTEGER REFERENCES users(id),
      updated_by           INTEGER REFERENCES users(id),
      created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at           TEXT,
      organization_id      INTEGER REFERENCES organizations(id)
    );
    CREATE INDEX IF NOT EXISTS ix_import_costings_po
      ON import_costings(purchase_order_id);
    CREATE INDEX IF NOT EXISTS ix_import_costings_org
      ON import_costings(organization_id);
  `);
};
