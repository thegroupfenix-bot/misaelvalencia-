"use strict";
// GOS-67 · La orden de servicio.
//
// POR QUÉ NO ES UNA ORDEN DE COMPRA CON OTRO NOMBRE
//
// El documento contable dice: «compras ya tiene orden de compra; los servicios
// no». Y la diferencia no es de nombre:
//
//   Una orden de COMPRA se cierra cuando llega la mercancía: hay cantidades que
//   contar, una entrada a bodega y un movimiento de inventario.
//
//   Una orden de SERVICIO se cierra cuando alguien acepta que el servicio se
//   prestó. No hay nada que contar ni nada que entre a bodega. Lo que hay es un
//   alcance, un periodo y una conformidad.
//
// Meter un servicio en `purchase_order_items` obligaría a inventarle una
// cantidad y una unidad —«1 servicio»— y a que el flujo de recepción de
// mercancía no aplicara nunca. Eso es lo que convierte un módulo en algo que
// nadie usa.
//
// LA BASE DEL PRECIO ES EL DATO QUE SE PIERDE Y EL QUE MÁS CUESTA
//
// Un servicio se contrata por hora, por tonelada, por turno, por viaje o a
// precio fijo. «$50 000» no significa nada sin «por tonelada»: la misma cifra
// puede ser quinientos mil o cinco millones según la base, y es la discusión
// que se tiene con el proveedor al facturar.
//
// Así que la base es obligatoria, la cantidad también cuando la base no es
// precio fijo, y el total LO CALCULA EL SERVIDOR. Nunca se guarda un total que
// venga del formulario: es la lección de la captura cruzada.
//
// EL IMPORTE VA EN UNIDADES MENORES ENTERAS
//
// A diferencia de las 106 columnas REAL que este sistema arrastra, esta tabla
// nace con el importe en enteros. No por simetría: porque de acá sale un
// compromiso de pago y una solicitud de autorización con techo por monto, y el
// motor de autoridad compara en unidades menores enteras.

module.exports = function serviceOrdersSchema(db, safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS svc_orders (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code    TEXT    NOT NULL UNIQUE,

      -- A quién se le contrata. El NIT en su forma canónica, igual que en el
      -- maestro de clientes: el mismo proveedor escrito de dos formas es dos
      -- proveedores, y eso parte el historial de compras en dos.
      supplier_name TEXT    NOT NULL,
      supplier_tax_id TEXT,
      supplier_tax_id_norm TEXT,

      -- Qué servicio. La categoría la valida el servicio contra una tabla, no
      -- un CHECK: un CHECK obliga a migrar la base para agregar un servicio
      -- nuevo, y el dueño pidió menús a los que se les pueda agregar.
      service_category TEXT NOT NULL,
      -- El alcance en palabras. Es lo que se compara contra lo que se prestó, y
      -- sin esto la conformidad no tiene contra qué firmarse.
      scope         TEXT    NOT NULL,

      -- Cómo se cobra: HORA, TONELADA, TURNO, VIAJE, UNIDAD, FIJO.
      price_basis   TEXT    NOT NULL,
      -- Cuántas unidades de esa base. Nula solo si la base es FIJO.
      quantity      REAL,
      -- El precio de UNA unidad de la base, en unidades menores enteras.
      unit_price_minor INTEGER NOT NULL,
      currency      TEXT    NOT NULL DEFAULT 'COP',
      -- El total, CALCULADO por el servidor. Se guarda porque es el compromiso
      -- que se autorizó: recalcularlo al leer haría que un cambio de precio
      -- cambiara el pasado.
      total_minor   INTEGER NOT NULL,

      -- Cuándo se presta. Un servicio por turnos tiene periodo; uno puntual
      -- tiene un solo día.
      service_from  TEXT,
      service_to    TEXT,

      cost_center   TEXT,
      operation_id  INTEGER,

      status        TEXT    NOT NULL DEFAULT 'BORRADOR',

      -- La autorización, por el motor que ya existe. No se inventa un umbral
      -- acá: authority.createRequest con la cadena GASTO ya compara el monto
      -- contra el techo de cada autoridad.
      authorization_request_id INTEGER,
      approved_by   INTEGER REFERENCES users(id),
      approved_at   TEXT,

      -- La conformidad: el equivalente de la entrada de mercancía. Sin esto,
      -- pagar un servicio que nadie aceptó es dinero que sale sin soporte.
      accepted_by   INTEGER REFERENCES users(id),
      accepted_at   TEXT,
      acceptance_note TEXT,
      -- Lo realmente prestado, si difiere de lo contratado. Un servicio por
      -- horas que se contrató por 8 y tomó 11 se paga por 11, y eso hay que
      -- poder decirlo sin reescribir la orden autorizada.
      actual_quantity REAL,
      actual_total_minor INTEGER,

      cancelled_at  TEXT,
      cancelled_by  INTEGER REFERENCES users(id),
      cancellation_reason TEXT,

      organization_id INTEGER REFERENCES organizations(id),
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_svc_estado ON svc_orders(status);
    CREATE INDEX IF NOT EXISTS idx_svc_org    ON svc_orders(organization_id);
    CREATE INDEX IF NOT EXISTS idx_svc_prov   ON svc_orders(supplier_tax_id_norm);
    CREATE INDEX IF NOT EXISTS idx_svc_oper   ON svc_orders(operation_id);

    -- Las categorías de servicio, como DATOS y no como código.
    --
    -- Es la misma forma que el dueño pidió para los gastos y que GOS-62 usó para
    -- las credenciales: se puede agregar desde la pantalla y lo nuevo entra
    -- marcado como PROPUESTO, usable desde ya pero sin volverse categoría
    -- oficial por sí solo.
    CREATE TABLE IF NOT EXISTS svc_categories (
      code        TEXT PRIMARY KEY,
      label       TEXT NOT NULL,
      -- La base de precio habitual de esa categoría. Es una SUGERENCIA para el
      -- formulario, no una imposición: una cuadrilla se puede contratar por
      -- turno o por tonelada según el cliente.
      default_basis TEXT,
      status      TEXT NOT NULL DEFAULT 'ACTIVO'
                  CHECK(status IN ('ACTIVO','PROPUESTO','RETIRADO')),
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // La siembra: solo servicios que esta operación contrata de verdad —puerto,
  // ganado, exportación de granos y carne—. No invento un catálogo de servicios
  // genérico, que es como se llena un menú de opciones que nadie elige.
  const ins = db.prepare(
    `INSERT OR IGNORE INTO svc_categories (code, label, default_basis)
     VALUES (?,?,?)`);
  for (const [c, l, b] of [
    ["CUADRILLA",       "Cuadrilla de cargue y descargue", "TURNO"],
    ["ESTIBA",          "Estiba y reestiba", "TONELADA"],
    ["FUMIGACION",      "Fumigación y tratamiento cuarentenario", "TONELADA"],
    ["INSPECCION",      "Inspección o survey de carga", "FIJO"],
    ["PESAJE",          "Pesaje y báscula", "VIAJE"],
    ["ALMACENAMIENTO",  "Almacenamiento en bodega o patio", "TONELADA"],
    ["MONTACARGA",      "Alquiler de montacarga u equipo", "HORA"],
    ["TRANSPORTE_INTERNO", "Transporte interno en zona portuaria", "VIAJE"],
    ["AGENCIAMIENTO",   "Agenciamiento aduanero", "FIJO"],
    ["VETERINARIO",     "Servicio veterinario o zootécnico", "FIJO"],
    ["MANTENIMIENTO",   "Mantenimiento de equipo", "FIJO"],
    ["OTRO",            "Otro servicio", null],
  ]) ins.run(c, l, b);
};
