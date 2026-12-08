"use strict";
// GOS-70/71 · Fase 5 del alcance: darle columna propia a las tablas que la
// heredaban.
//
// POR QUÉ ESTO ES UNA LISTA Y NO UN ARCHIVO POR MÓDULO
//
// GOS-70 migró las cuatro tablas del puerto en un archivo llamado
// `portTenancy.js`. GOS-71 tenía que migrar `client_operations` y el camino
// cómodo era otro archivo igual, con el mismo relleno y la misma trampa de
// orden de carga copiados.
//
// Ese es el defecto que este repositorio ya pagó tres veces: siete copias de la
// condición de vigencia, veintitrés del año del consecutivo, dos del saldo de
// caja. La migración es la MISMA para toda tabla que hereda el alcance, así que
// es una lista y la siguiente tanda es una línea.
//
// EL DEFECTO, MEDIDO
//
// El trinquete de alcance heredado está en 63 fugas, y `routes/portOps.js` tiene
// DIECISIETE —el archivo con más de todo el sistema—. Las cuatro tablas son
// `loading_orders`, `truck_visits`, `weight_tickets` y `warehouse_movements`:
// la orden de cargue, la visita del camión, el tiquete de báscula y el
// movimiento de bodega. O sea el centro del negocio.
//
// Sin alcance, un usuario de una empresa del grupo puede leer y modificar la
// orden de cargue de otra. En un patio compartido eso no es teórico.
//
// POR QUÉ NO SE ACOTA POR EL PADRE, QUE ERA LO OBVIO
//
// Las cuatro tienen `operation_id`, y `operations_spine` sí tiene
// `organization_id`. Acotar por el padre parecía el camino corto.
//
// No sirve: el defecto 17 de la auditoría de funcionalidad —«las columnas
// `operation_id` que unen cada módulo con la operación no las escribe nadie»—
// sigue abierto, y `routes/portOps.js` no menciona `operation_id` en ninguna
// parte. Están todas en nulo.
//
// Así que acotar por el padre protegería NADA si el nulo se deja pasar, y
// apagaría el módulo entero si el nulo se deniega. Lo comprobé antes de
// construir, y es la razón de que esto sea una columna propia y no un JOIN.
//
// POR QUÉ UNA COLUMNA PROPIA Y NO DEDUCIRLA DE QUIÉN CREÓ
//
// Deducirla de `created_by` es el patrón que este repositorio usa para
// `ct_dispatches` y `animal_lots`, y funciona. Pero tiene dos costos:
//
//   depende de que el usuario que creó la fila siga existiendo y en la misma
//   empresa —si lo trasladan, la fila se muda con él—; y
//
//   obliga a escribir la subconsulta en cada una de las diecisiete consultas,
//   en vez de usar el filtro genérico que ya existe.
//
// Con columna propia, las cuatro entran en `ORG_SCOPED` y el detector de fugas
// ESTRICTO empieza a exigir el filtro en cada consulta que las toque. Eso las
// saca de la deuda heredada en lugar de administrarla.
//
// POR QUÉ ESTE ARCHIVO SE CARGA DESPUÉS DE `tenancy`
//
// La llave foránea apunta a `organizations`, que se crea en `db/schema/tenancy.js`.
// `db/schema/portOperations.js` se carga antes, así que declararla allí falla.
// Es la trampa que SST ya enseñó, y por eso esto va aparte.

// LAS TABLAS MIGRADAS, CON EL COMMIT QUE LAS TRAJO
//
// Agregar una acá hace tres cosas: le pone la columna, rellena lo que ya está y
// crea el índice. Lo que NO hace es registrarla en `ORG_SCOPED` ni filtrar sus
// consultas: eso va en `services/tenantScope.js` y en el módulo, y tiene que
// ser una decisión consciente porque a partir de ahí el detector estricto
// exige el filtro en cada consulta.
const TABLAS = [
  // GOS-70 · Operación portuaria. La orden de cargue, la visita del camión, el
  // tiquete de báscula y el movimiento de bodega.
  "loading_orders",
  "truck_visits",
  "weight_tickets",
  "warehouse_movements",
  // GOS-71 · La operación que se le reporta al cliente. De ella cuelgan los
  // documentos que el cliente ve y las entregas que se le hacen, así que
  // acotarla acota las dos.
  "client_operations",
  // GOS-72 · El despacho terrestre y la liquidación de tarifa portuaria.
  //
  // `ct_dispatches` sí recibe `operation_id` en el alta, pero es OPCIONAL: el
  // llamador puede no mandarlo y entonces queda nulo. Acotar por el padre
  // protegería solo a los despachos que lo traen, que es lo peor de los dos
  // mundos —una protección que depende de un campo que a veces se llena—.
  "ct_dispatches",
  "tariff_settlements",
];

module.exports = function tenancyFase5Schema(db, safeAlter) {
  for (const tabla of TABLAS) {
    safeAlter(`ALTER TABLE ${tabla} ADD COLUMN organization_id INTEGER ` +
              `REFERENCES organizations(id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${tabla}_org ` +
            `ON ${tabla}(organization_id)`);
  }

  // ─── El relleno de lo que ya está ──────────────────────────────────────────
  //
  // Primero por quien creó la fila, que es el dato más cercano a la verdad.
  const propia = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get();

  for (const tabla of TABLAS) {
    db.prepare(`UPDATE ${tabla}
       SET organization_id = (SELECT u.organization_id FROM users u
                               WHERE u.id = ${tabla}.created_by)
     WHERE organization_id IS NULL AND created_by IS NOT NULL`).run();

    // Y LO QUE QUEDA SIN DUEÑO SE ASIGNA A LA EMPRESA PROPIA, CON MOTIVO
    //
    // `created_by` es nullable en las cuatro, así que puede haber filas sin
    // autor: cargas de datos, migraciones viejas, filas creadas por una tarea.
    //
    // Si se dejaran en nulo, `filterFor` las volvería INVISIBLES —el filtro es
    // `organization_id = ?` y nada es igual a nulo—, y esconder datos que hoy
    // se ven es un daño peor que el que esto viene a evitar.
    //
    // Se asignan a la empresa propia porque es la única que ha existido: toda
    // fila que hay se creó operando como GLV. Es una suposición y queda escrita
    // acá, que es donde alguien la va a buscar si algún día no cuadra.
    if (propia) {
      db.prepare(`UPDATE ${tabla} SET organization_id = ?
         WHERE organization_id IS NULL`).run(propia.id);
    }
  }
};
