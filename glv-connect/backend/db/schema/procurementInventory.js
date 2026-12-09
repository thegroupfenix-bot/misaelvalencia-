"use strict";
// GOS-108 · EL ESQUEMA DEL INVENTARIO DE INSUMOS, FUERA DE LA RUTA
//
// Estas tablas —bodega, artículo, movimiento, lote, reserva, solicitud y orden
// de compra, recepción— se creaban dentro de `routes/procurement.js`, con un
// `db.exec` al requerir el archivo. Eso tiene dos consecuencias que hoy cobré:
//
//  1. Las tablas NO EXISTEN hasta que alguien carga la ruta. La prueba que
//     comprueba que cada tabla con alcance tiene de verdad la columna
//     `organization_id` leía el esquema sin cargar rutas, así que al registrar
//     las tres en ORG_SCOPED falló diciendo que no tenían la columna. La tabla
//     estaba bien; lo que faltaba era que existiera.
//
//  2. El orden de creación queda a merced de quién requiere a quién, y la
//     columna de alcance apunta a `organizations`, que se crea en
//     `schema/tenancy.js`. Una llave foránea a una tabla que todavía no
//     existe es la trampa que SST ya enseñó dos veces.
//
// Así que el esquema va donde va el de los demás módulos: un archivo en
// `db/schema/`, cargado por `db/database.js` DESPUÉS de `tenancy`.
module.exports = function (db) {
db.exec(`
  CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    country TEXT,
    address TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS warehouse_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    code TEXT NOT NULL,
    name TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(warehouse_id, code)
  );
  CREATE TABLE IF NOT EXISTS inventory_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    unit TEXT NOT NULL,
    minimum_stock REAL NOT NULL DEFAULT 0,
    standard_cost REAL NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'USD',
    active INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS inventory_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    lot_code TEXT NOT NULL,
    supplier_name TEXT,
    expiry_date TEXT,
    operation_id TEXT REFERENCES operations(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(item_id, lot_code)
  );
  CREATE TABLE IF NOT EXISTS purchase_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    priority TEXT NOT NULL DEFAULT 'medium',
    department TEXT,
    cost_center TEXT,
    operation_id TEXT REFERENCES operations(id),
    requested_by INTEGER NOT NULL REFERENCES users(id),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    rejection_reason TEXT,
    needed_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS purchase_request_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES inventory_items(id),
    description TEXT NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit TEXT NOT NULL,
    estimated_cost REAL,
    currency TEXT NOT NULL DEFAULT 'USD'
  );
  CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    request_id INTEGER REFERENCES purchase_requests(id),
    supplier_name TEXT NOT NULL,
    supplier_tax_id TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    currency TEXT NOT NULL DEFAULT 'USD',
    cost_center TEXT,
    operation_id TEXT REFERENCES operations(id),
    expected_date TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS purchase_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
    item_id INTEGER REFERENCES inventory_items(id),
    description TEXT NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit TEXT NOT NULL,
    unit_cost REAL NOT NULL CHECK(unit_cost >= 0),
    received_quantity REAL NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS goods_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    received_by INTEGER NOT NULL REFERENCES users(id),
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    document_ref TEXT,
    notes TEXT
  );
  CREATE TABLE IF NOT EXISTS goods_receipt_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id INTEGER NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
    purchase_order_item_id INTEGER NOT NULL REFERENCES purchase_order_items(id),
    quantity REAL NOT NULL CHECK(quantity > 0),
    lot_code TEXT,
    expiry_date TEXT
  );
  CREATE TABLE IF NOT EXISTS inventory_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    lot_id INTEGER REFERENCES inventory_lots(id),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    location_id INTEGER REFERENCES warehouse_locations(id),
    movement_type TEXT NOT NULL,
    quantity REAL NOT NULL CHECK(quantity > 0),
    unit_cost REAL NOT NULL DEFAULT 0,
    operation_id TEXT REFERENCES operations(id),
    reference_type TEXT,
    reference_id INTEGER,
    notes TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS inventory_reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id),
    warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
    operation_id TEXT REFERENCES operations(id),
    quantity REAL NOT NULL CHECK(quantity > 0),
    status TEXT NOT NULL DEFAULT 'active',
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS entity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor_id INTEGER REFERENCES users(id),
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_movements_item_warehouse ON inventory_movements(item_id, warehouse_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_events_entity ON entity_events(entity_type, entity_id, created_at);
`);

// GOS-101 · La causa del ajuste de inventario. Va por ALTER y no en el CREATE
// de arriba porque la tabla ya existe en las instalaciones desplegadas, y un
// CREATE TABLE IF NOT EXISTS con una columna más no la agrega: la salta en
// silencio y el INSERT revienta en producción con «no such column».
//
// Es el mismo cuidado que `safeAlter` da en db/database.js. Acá no está
// disponible, así que el try/catch dice lo mismo: si la columna ya existe,
// SQLite lanza y no hay nada que hacer.
try { db.exec("ALTER TABLE inventory_movements ADD COLUMN adjustment_cause TEXT"); }
catch { /* la columna ya existe */ }

// ─── GOS-103 · LA MONEDA DEL INVENTARIO · respuesta 12 del dueño ────────────
//
// > «Colombia: fletes en pesos para transporte terrestre, marítimos en dólares,
// >  inventarios en dólares. En Colombia debemos tener una sección de
// >  inventario en pesos.»                                     (respuesta 12)
//
// EL DEFECTO QUE ESTO CIERRA, Y LO HABÍA ESCRITO YO MISMO
//
// `inventory_movements.unit_cost` es una columna de DINERO SIN COLUMNA DE
// MONEDA, en un sistema que maneja COP, USD y BRL. La valorización de
// existencias sumaba costos de monedas desconocidas en un solo número y
// devolvía `inventory_value_sin_moneda: true` para decir que la cifra no
// significaba nada. Está anotado en docs/COLA_DE_TRABAJO.md como defecto de
// integridad financiera desde antes de hoy.
//
// Lo que faltaba para cerrarlo era la respuesta 12, y ya está: el inventario se
// valora en dólares Y Colombia necesita el suyo en pesos. Las dos cosas a la
// vez. Eso no es una contradicción: es que LA MONEDA ES DE LA BODEGA, no del
// sistema.
//
// POR QUÉ LA MONEDA NO SE DEDUCE DEL PAÍS DE LA BODEGA
//
// Era tentador: la bodega tiene país, así que CO daría COP y US daría USD. Pero
// la respuesta 12 dice las dos cosas sobre Colombia —inventarios en dólares, y
// una sección en pesos— así que una bodega colombiana puede ser de las dos
// clases. Deducirlo del país elegiría una de las dos lecturas y la escribiría
// en la base como si el dueño la hubiera dicho.
//
// Se declara por bodega, y hasta que se declare el movimiento se guarda SIN
// moneda, igual que hoy. Eso es deliberado: exigirla rompería el registro de
// movimientos en una instalación donde ninguna bodega la tiene declarada
// todavía, y mejorar no es dañar lo que funciona.
try { db.exec("ALTER TABLE warehouses ADD COLUMN currency TEXT"); }
catch { /* la columna ya existe */ }
try { db.exec("ALTER TABLE inventory_movements ADD COLUMN currency TEXT"); }
catch { /* la columna ya existe */ }

// ─── GOS-108 · EL INVENTARIO ES DE UNA EMPRESA ──────────────────────────────
//
// Lo encontró el auditor de seguridad, y lo midió: el administrador de una
// empresa del grupo VEÍA el inventario valorizado de otra, lo AJUSTABA a cero
// con causa MERMA, y le CAMBIABA la moneda de valorización. Las tres cosas con
// 200.
//
// POR QUÉ NINGUNA DE LAS TRES DETECTORAS LO VIO
//
// Y esto es lo que más importa de este arreglo. La detectora estricta solo
// mira las tablas de `ORG_SCOPED`; la de deuda heredada busca el filtro cerca
// de consultas que tocan tablas registradas. Una tabla SIN la columna
// `organization_id` no entra en ninguna de las dos listas, así que es
// INVISIBLE para las tres a la vez.
//
// Es el mismo punto ciego que ya cobró en las once tablas de SST (GOS-56):
// «el punto ciego era la ausencia de la columna, no la consulta». Lo volví a
// pagar acá, en el inventario, que es donde está la mercancía.
//
// QUÉ LLEVA COLUMNA Y QUÉ NO
//
// La llevan las tres tablas raíz: la bodega, el artículo y el movimiento. El
// movimiento la lleva propia aunque su bodega ya la tenga, porque el kardex y
// la valorización lo consultan DIRECTO, sin pasar por la bodega, y acotar por
// un JOIN que una consulta puede no hacer es acotar a medias.
//
// NO la llevan las hijas —ubicaciones, lotes, reservas, líneas de orden—: se
// alcanzan solo a través de su padre y la detectora heredada las vigila por
// ese camino.
//
// LO QUE ESTO NO ARREGLA, Y QUEDA DICHO
//
// `warehouses.code` e `inventory_items.sku` son UNIQUE globales, no por
// empresa. Así que dos empresas del grupo no pueden tener cada una su bodega
// «BOD01», y el 409 revela que el código existe en otra. Cambiar un UNIQUE en
// SQLite obliga a reconstruir la tabla con los datos dentro, y eso es una
// migración aparte: queda anotado en docs/COLA_DE_TRABAJO.md, no escondido.
for (const ddl of [
  "ALTER TABLE warehouses ADD COLUMN organization_id INTEGER REFERENCES organizations(id)",
  "ALTER TABLE inventory_items ADD COLUMN organization_id INTEGER REFERENCES organizations(id)",
  "ALTER TABLE inventory_movements ADD COLUMN organization_id INTEGER REFERENCES organizations(id)",
  // GOS-108 · Y los tres documentos de compra, en el mismo movimiento.
  //
  // No los traía el hallazgo del auditor —él midió el inventario— pero al
  // registrar la bodega y el artículo, la detectora de deuda heredada marcó
  // cuatro consultas nuevas sobre sus líneas, y tenía razón: la solicitud de
  // compra, la orden y la recepción cuelgan del mismo inventario.
  //
  // Dejarlos para después habría significado subir el trinquete de deuda
  // heredada de 11 a 15 para que la prueba pasara, que es exactamente lo que
  // no se hace: el trinquete mide lo que falta, no lo que se tolera.
  "ALTER TABLE purchase_requests ADD COLUMN organization_id INTEGER REFERENCES organizations(id)",
  "ALTER TABLE purchase_orders ADD COLUMN organization_id INTEGER REFERENCES organizations(id)",
  "ALTER TABLE goods_receipts ADD COLUMN organization_id INTEGER REFERENCES organizations(id)",
]) { try { db.exec(ddl); } catch { /* la columna ya existe */ } }

// La siembra de lo que ya existe. Va a la empresa FUNDADORA y no a «ninguna»:
// toda fila que hay se creó operando como GLV Services SAS, y dejarlas en nulo
// las volvería invisibles para todo el mundo —el filtro es `= ?` y nulo no
// iguala nada—, que es perder el inventario en vez de acotarlo.
//
// Es el mismo criterio de `organizacionFundadora()` y por el mismo motivo.
//
// ALCANCE GLOBAL A PROPOSITO: es la siembra de la columna de alcance. Acotarla
// por empresa sería circular: lo que busca son justamente las filas que
// todavía no tienen empresa, y corre una sola vez, sin usuario que pregunte.
{
  // La consulta va escrita acá y no por `tenantScope.organizacionFundadora()`
  // a propósito: ese módulo requiere `db/database`, que es quien carga este
  // archivo, así que llamarlo desde acá sería un ciclo. Es el mismo motivo por
  // el que la siembra de módulos de `db/database.js` escribe la suya.
  const fundadora = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1")
    .get()?.id ?? null;
  if (fundadora != null) {
    for (const t of ["warehouses", "inventory_items", "inventory_movements",
                     "purchase_requests", "purchase_orders", "goods_receipts"]) {
      db.prepare(`UPDATE ${t} SET organization_id = ? WHERE organization_id IS NULL`)
        .run(fundadora);
    }
  }
}
};
