"use strict";
// GOS-491 · EL COSTEO DE UNA OPERACIÓN, AGNÓSTICO DE MONEDA Y DE PAÍS
//
// Cierra la Tarea 6 de la cola: «costeo de desembarque — cierra la etapa
// COSTOS de la cadena de ocho etapas».
//
// POR QUÉ UNA TABLA NUEVA Y NO EXTENDER `agro_costings`
//
// Esto se midió antes de escribir una línea, porque la respuesta parecía ser
// «ya existe». Y en parte lo es: `agro_costings` guarda costeos con sus
// líneas, y `services/agribusiness.js` tiene la secuencia que exige la DIAN
// —FOB más flete y seguro da el valor en aduana, el arancel sobre ese valor, la
// base del IVA sobre valor más arancel— bien hecha y con los incotérminos bien
// tratados.
//
// Pero `agro_costings` LLEVA EL PAÍS Y LAS MONEDAS EN LOS NOMBRES DE SUS
// COLUMNAS: `fob_usd_t`, `freight_usd_t`, `cif_usd_t`, `trm`, `trm_date`,
// `tariff_pct`, `vat_pct`, `total_cost_cop_t`. Y cuelga de un producto de agro.
//
// Es la estructura correcta para UNA importación a Colombia de un producto de
// agro. Conectarla a las ocho etapas le aplicaría tributos colombianos a una
// exportación desde Brasil o a una operación de Miami, y el número saldría con
// toda la pinta de estar bien, que es la peor forma del error.
//
// ESTO NO ES ESCRIBIR LA REGLA DOS VECES, Y LA DISTINCIÓN IMPORTA
//
// La SECUENCIA TRIBUTARIA se queda donde está, en `agribusiness`, y sigue
// siendo el único sitio donde vive. Lo que se agrega acá es un CONTENEDOR: una
// lista de conceptos, cada uno con su importe, SU moneda y la tasa con que se
// convirtió. Los tributos entran como UNA LÍNEA MÁS, calculados por quien sepa
// de esa jurisdicción. El contenedor no sabe de aranceles y no tiene por qué.
//
// LAS CUATRO REGLAS QUE LA TABLA HACE CUMPLIR
//
//   1. LA PLATA EN UNIDADES MENORES, ENTERA. Nada de `_usd_t` ni `_cop_t`: el
//      importe va en `amount_minor` con su `currency` al lado. Una columna que
//      lleva la moneda en el nombre es una columna que no se puede reusar.
//
//   2. SI LA MONEDA DE LA LÍNEA NO ES LA DEL COSTEO, LA TASA ES OBLIGATORIA, y
//      con su fuente y su fecha. Una conversión sin tasa registrada es un
//      número que nadie puede volver a calcular tres meses después, que es
//      justo cuando lo piden.
//
//   3. EL INCOTÉRMINO DICE QUÉ VIENE INCLUIDO. A un precio CIF no se le suman
//      flete ni seguro: ya los trae. Ese defecto ya se cerró una vez en agro
//      —«un costeo inflado sin un solo aviso, y el precio de venta sale de
//      ahí»— y acá se vuelve a cerrar, en el servicio, con el mismo catálogo.
//
//   4. POR EMPRESA. Un costeo es la estructura de costo con la que se compite:
//      que una empresa del grupo vea el de otra es la fuga que más cuesta.
//
// LO QUE NO DECIDE ESTA TABLA: si una línea se le cobra al cliente o la absorbe
// GLV. Eso es regla del negocio y está preguntado aparte.

module.exports = function operationCosting(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS operation_costings (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      operation_id    INTEGER NOT NULL,     -- operations_spine
      -- La moneda EN LA QUE SE PRESENTA el costeo. Toda línea en otra moneda
      -- se convierte a ésta con una tasa registrada, nunca adivinada.
      currency        TEXT    NOT NULL,
      -- La cantidad y su unidad se COPIAN de la operación al abrir el costeo, y
      -- no se leen en cada cálculo. Si mañana alguien corrige la cantidad de la
      -- operación, el costeo ya emitido no puede cambiar solo: se emitió contra
      -- una cantidad concreta y así se defiende.
      quantity        REAL,
      uom             TEXT,
      incoterm        TEXT,
      status          TEXT    NOT NULL DEFAULT 'BORRADOR',  -- BORRADOR | CERRADO
      closed_at       TEXT,
      closed_by       INTEGER,
      note            TEXT,
      created_by      INTEGER,
      created_at      TEXT    DEFAULT (datetime('now')),
      organization_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS operation_costing_lines (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      costing_id       INTEGER NOT NULL REFERENCES operation_costings(id),
      -- Del catálogo COMPARTIDO con agro (LINE_CATEGORIES): ORIGEN, FLETE,
      -- SEGURO, TRIBUTO, PUERTO, ALMACENAJE, EMPAQUE, MERMA, TRANSPORTE,
      -- FINANCIERO, OTRO. Compartirlo es lo que impide que dos módulos llamen
      -- distinto a lo mismo y después nadie pueda sumar los dos.
      category         TEXT    NOT NULL,
      concept          TEXT    NOT NULL,
      amount_minor     INTEGER NOT NULL,
      currency         TEXT    NOT NULL,
      -- Obligatorias cuando la moneda de la línea no es la del costeo.
      rate             REAL,
      rate_source      TEXT,
      rate_date        TEXT,
      -- El importe ya convertido, calculado por el motor de dinero y guardado
      -- para que el total no dependa de volver a convertir con la tasa de hoy.
      amount_target_minor INTEGER NOT NULL,
      note             TEXT,
      created_by       INTEGER,
      created_at       TEXT    DEFAULT (datetime('now')),
      organization_id  INTEGER
    );

    -- Un costeo abierto por operación: dos costeos vivos de la misma operación
    -- es cómo se termina cotizando contra el que no era.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_opcost_uno_abierto
      ON operation_costings(operation_id)
      WHERE status = 'BORRADOR';

    CREATE INDEX IF NOT EXISTS idx_opcost_operacion
      ON operation_costings(organization_id, operation_id, status);
    CREATE INDEX IF NOT EXISTS idx_opcost_lineas
      ON operation_costing_lines(costing_id, category);
  `);
};
