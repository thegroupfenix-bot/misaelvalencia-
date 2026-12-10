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
// DE DÓNDE SALE LA EMPRESA AL RELLENAR
//
// Hasta GOS-72 todas las tablas migradas tenían `created_by`, así que el
// relleno era uno solo y no hacía falta decirlo. `ct_rndc_queue` no lo tiene
// —ninguna columna dice quién encoló— y el relleno genérico habría reventado
// con «no such column: created_by» al arrancar la base.
//
// Así que cada tabla puede declarar DE DÓNDE sale su empresa. El valor por
// omisión sigue siendo quien creó la fila, que es el caso de siete de las
// nueve, y por eso esas siguen siendo una línea de texto.
// GOS-83 · La columna del autor no siempre se llama `created_by`:
// `authorization_requests` la llama `requested_by`. Se pasa como parámetro en
// vez de agregar un segundo ayudante casi igual.
const PORQUIEN = (tabla, columna = "created_by") =>
  `(SELECT u.organization_id FROM users u WHERE u.id = ${tabla}.${columna})`;
// GOS-131 · Y en cuatro tablas la columna del autor guarda el NOMBRE DE
// USUARIO, no su id: `visual_evidence.submitted_by`, `count_events.created_by`,
// `logistics_ops.created_by` y `charter_fixtures.created_by` son TEXT.
//
// Lo vi al mirar el tipo de cada columna antes de escribir el relleno, y por
// poco no lo miro. `PORQUIEN` compara `u.id = tabla.columna`, o sea un entero
// contra un nombre: no casa NUNCA, así que las cuatro habrían quedado en nulo
// y habrían caído enteras en la empresa fundadora, en silencio y pareciendo
// migradas. Es la peor clase de error de relleno, porque el resultado tiene
// cara de correcto.
const PORNOMBRE = (tabla, columna = "created_by") =>
  `(SELECT u.organization_id FROM users u WHERE u.username = ${tabla}.${columna})`;
const PORPADRE = (tabla, padre, fk) =>
  `(SELECT p.organization_id FROM ${padre} p WHERE p.id = ${tabla}.${fk})`;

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
  // ─── GOS-128 · La entrega al cliente ──────────────────────────────────────
  //
  // El comentario de GOS-71 decía que acotar la operación acotaba también sus
  // entregas, y para LEER es cierto: la entrega se busca siempre por su
  // operación, que sí está acotada.
  //
  // Lo que ese razonamiento no cubría es el CONSECUTIVO. `ENT-…` se numera por
  // empresa desde GOS-126, y numerar por empresa es contar las filas de esa
  // empresa: sin columna no hay nada que contar y la consulta reventaba con
  // «no such column: organization_id». Dos empresas del grupo compartirían la
  // numeración de sus entregas, que es justo lo que GOS-126 existe para evitar.
  //
  // El relleno sale del PADRE, que es NOT NULL acá —toda entrega pertenece a
  // una operación—, con quien la envió como segundo origen por si alguna fila
  // vieja quedó apuntando a una operación sin empresa.
  //
  // NO se registra en `ORG_SCOPED`, y no es un olvido: para leer, una entrega
  // se alcanza SIEMPRE a través de su operación, que ya está acotada, así que
  // exigir el filtro otra vez sería escribir dos veces el mismo hecho. La
  // columna no queda escrita y sin leer —el defecto de GOS-83—: la lee el
  // contador del consecutivo, que es para lo que existe.
  { tabla: "client_deliveries",
    origen: t => [PORPADRE(t, "client_operations", "operation_id"), PORQUIEN(t, "sent_by")] },
  // GOS-72 · El despacho terrestre y la liquidación de tarifa portuaria.
  //
  // `ct_dispatches` sí recibe `operation_id` en el alta, pero es OPCIONAL: el
  // llamador puede no mandarlo y entonces queda nulo. Acotar por el padre
  // protegería solo a los despachos que lo traen, que es lo peor de los dos
  // mundos —una protección que depende de un campo que a veces se llena—.
  "ct_dispatches",
  "tariff_settlements",
  // ─── GOS-73 · Las dos hijas del despacho que el padre NO puede responder ──
  //
  // `ct_events` y `ct_delivery_issues` NO están acá a propósito: su
  // `dispatch_id` es NOT NULL, así que la empresa de un evento es la empresa
  // de su despacho, siempre, y darles columna propia sería escribir dos veces
  // el mismo hecho. Esas se acotan por el padre.
  //
  // Estas dos no pueden: su `dispatch_id` es NULLABLE y de verdad llega nulo
  // —`enqueueRndc` inserta `dispatchId ?? null` y el anticipo admite no
  // llevar despacho—. Una fila sin padre no tiene a quién preguntarle de qué
  // empresa es: acotarla por el padre con un JOIN la volvería invisible, y con
  // un LEFT JOIN la dejaría visible para todos. Las dos salidas son peores que
  // el defecto.
  { tabla: "ct_advances", origen: t => [PORQUIEN(t), PORPADRE(t, "ct_dispatches", "dispatch_id")] },
  // La cola del RNDC no tiene `created_by`: el despacho es su único origen, y
  // lo que quede sin despacho cae en la empresa propia como todo lo demás.
  { tabla: "ct_rndc_queue", origen: t => [PORPADRE(t, "ct_dispatches", "dispatch_id")] },
  // GOS-74 · El lote de animales. De él cuelgan el dictamen veterinario y la
  // mortalidad, y la detectora lo contaba como hijo de `operations_spine`
  // aunque `animal_lots` NI SIQUIERA TIENE `operation_id`: la herencia venía
  // por otro camino y no había padre al que preguntarle. Tiene `created_by`,
  // así que es el caso de siempre y es una línea.
  "animal_lots",
  // ─── GOS-83 · La solicitud de autorización ────────────────────────────────
  //
  // Esta tabla YA TENÍA `organization_id` y la columna se escribía desde el
  // CUERPO de la petición y no se leía NUNCA: ni para acotar, ni para mostrar.
  // Una columna de alcance escrita por el cliente y nunca consultada.
  //
  // Lo que había detrás: `dossier(requestId)` no recibe usuario, así que
  // cualquiera con `authority.VER` leía la solicitud de autorización de otra
  // empresa —asunto, importe, descripción y quién la pidió—. Es el módulo que
  // gobierna las aprobaciones de dinero.
  //
  // El relleno sale de QUIEN LA PIDIÓ, que acá se llama `requested_by`.
  { tabla: "authorization_requests", origen: t => [PORQUIEN(t, "requested_by")] },
  // ─── GOS-85 · La factura electrónica, y el dueño lo contestó ──────────────
  //
  // Era la ÚLTIMA de la deuda de alcance, y esperaba una respuesta que no me
  // correspondía dar: una factura emitida no se reasigna de empresa sin más.
  //
  // El dueño contestó el 2026-12-08: «si existen facturas son de GLV Services
  // SAS, no de la empresa de Miami». Y al ir a aplicarlo resultó aún más
  // seguro: en el sistema existe UNA sola empresa, así que no hay ninguna
  // factura que pudiera ser de otra.
  //
  // El relleno sale de `created_by` y lo que quede sin autor cae en la PROPIA,
  // que es el camino genérico. Hoy las dos rutas dan lo mismo —hay una sola
  // empresa— pero `created_by` es la que seguirá siendo correcta cuando exista
  // la segunda, que es GLV Global Food Services LLC y factura en Estados
  // Unidos, o sea FUERA de la DIAN: otro régimen de emisión y no una fila más.
  "fe_documents",
  // ─── GOS-129 · El dictamen veterinario ────────────────────────────────────
  //
  // `vet_inspections.lot_id` es NULLABLE en el esquema, así que NO se puede
  // acotar por el padre —una fila sin lote no tiene a quién preguntarle de qué
  // empresa es, y es la misma razón por la que `ct_advances` tiene columna
  // propia—. Que hoy el único escritor exija el lote no cambia el esquema:
  // apoyarse en eso sería apoyarse en que nadie agregue el segundo escritor.
  //
  // Hace falta para numerar `INS-…` por empresa: contar por empresa es contar
  // filas de esa empresa, y sin columna la serie es una sola para las tres.
  //
  // El relleno sale del LOTE primero, que es el dato del negocio —el dictamen
  // es de la empresa dueña del lote que embarca—, y de quien lo firmó después.
  { tabla: "vet_inspections",
    origen: t => [PORPADRE(t, "animal_lots", "lot_id"), PORQUIEN(t)] },
  // ─── GOS-130 · La auditoría interna, el hallazgo y el costeo de agro ───────
  //
  // Las tres son el caso de siempre —tienen `created_by`— y entran por una
  // línea. Hacían falta por lo mismo que las anteriores: contar por empresa es
  // contar filas de esa empresa, y sin columna `AUD-…`, `HAL-…` y `COST-…` son
  // una sola serie para las tres empresas del grupo.
  //
  // El hallazgo es además el que peor lleva una serie compartida: se le hace
  // seguimiento por código ante una certificación, y un hallazgo 7 que en el
  // expediente de una empresa no existe porque es de otra no se puede explicar.
  "mg_audits",
  "mg_findings",
  "agro_costings",
  // ─── GOS-131 · Las seis últimas series ────────────────────────────────────
  //
  // Con estas, toda serie del sistema numera por empresa. Cuatro salen de
  // `created_by` y son una línea; dos tienen la columna del autor con otro
  // nombre, que es la razón por la que `PORQUIEN` lo recibe como parámetro.
  //
  // `operations` es la que más pesa, y no por el formato: su código es la
  // LLAVE PRIMARIA de la tabla, `BR-AV-2026-004`. Con la serie compartida, la
  // cuarta exportación de animales vivos de Brasil de la segunda empresa
  // choca con la de la primera y el alta REVIENTA —no es un código feo, es una
  // operación que no se puede crear—. Por eso la empresa entra en la serie.
  //
  // `operations` y `doc_issuances` guardan el id del autor; las otras cuatro
  // guardan su NOMBRE DE USUARIO, así que su relleno va por `PORNOMBRE`.
  "operations",
  { tabla: "logistics_ops",   origen: t => [PORNOMBRE(t)] },
  { tabla: "charter_fixtures", origen: t => [PORNOMBRE(t)] },
  { tabla: "count_events",    origen: t => [PORNOMBRE(t)] },
  // La evidencia visual no tiene `created_by`: la columna del autor es
  // `submitted_by`, porque la sube quien la toma, y guarda su nombre.
  { tabla: "visual_evidence", origen: t => [PORNOMBRE(t, "submitted_by")] },
  // Y el documento soporte la llama `issued_by`: lo emite quien lo emite, y
  // ahí sí es el id.
  { tabla: "doc_issuances", origen: t => [PORQUIEN(t, "issued_by")] },
  // ─── GOS-133 · LA RESOLUCIÓN DE LA DIAN, QUE ES DE UN SOLO NIT ─────────────
  //
  // MEDIDO, Y ES EL PEOR DE LOS QUE HE ENCONTRADO EN ESTA FILA
  //
  // `fe_resolutions` no tenía empresa, así que era un POZO COMÚN. Con
  // `FE_NUMERACION=PROPIA` reproduje esto: la empresa de BRASIL numeró su
  // factura contra la resolución de la DIAN de COLOMBIA y consumió el número
  // SETP1 del rango autorizado a Colombia.
  //
  // La resolución la expide la DIAN a UN NIT. Un número de ese rango gastado
  // por otra empresa es un hueco en la numeración de Colombia que Colombia no
  // puede explicar, y un hueco en la numeración es sancionable. El comentario
  // de `numberDocument` ya decía exactamente esto —«hacerlo sobre el documento
  // de otra empresa le consume un número de SU rango»— y protegía el alcance
  // del DOCUMENTO, no el de la RESOLUCIÓN, porque la resolución no tenía de
  // qué empresa ser.
  //
  // El relleno: TODAS las resoluciones existentes son de Colombia, y no es una
  // suposición cómoda —la DIAN es la autoridad colombiana, así que una
  // resolución de la DIAN no puede ser de la sede de Miami ni de la de Brasil—.
  // Por eso el origen es `created_by` con caída a la empresa fundadora, que es
  // Colombia.
  "fe_resolutions",

  // ─── GOS-162 · Las dos hijas de la visita del camión ──────────────────────
  //
  // POR QUÉ ENTRAN AHORA Y NO EN LA FASE 5
  //
  // En GOS-161 cerré una fuga de `dispatch_sheets` acotándola por la visita del
  // camión, y dejé escrito en la cola lo que eso NO arreglaba: el alcance
  // quedaba dependiendo de una validación de ruta —`VISIT_REQUIRED`— y no de la
  // forma de los datos. Las tres llaves foráneas de la tabla son NULABLES en el
  // esquema, así que una planilla sin visita no tendría empresa por ningún
  // lado, y el día que alguien quite esa validación la fuga vuelve sin que
  // ninguna detectora lo note, porque la consulta seguiría teniendo su JOIN.
  //
  // Con la columna propia, el alcance deja de depender de que una ruta valide.
  //
  // `exit_passes` entra junto con ella: es la hija hermana de la misma visita y
  // tiene exactamente la misma forma. Dejar una con columna y la otra sin ella
  // sería volver a la media regla que este sistema ya pagó muchas veces.
  //
  // EL ORDEN DE LOS ORÍGENES, Y POR QUÉ ESTAS DOS VAN AL FINAL DE LA LISTA
  //
  // `truck_visits` se rellena al comienzo de esta misma lista, así que cuando
  // le toca a estas dos su padre ya está completo. Moverlas por encima de él
  // las dejaría enteras en la empresa fundadora sin que nada fallara.
  //
  // Los orígenes se prueban en orden: la visita primero, porque es la única
  // llave que la ruta exige hoy; después la orden de cargue y el tiquete, que
  // son nulables pero existen en filas viejas; y de último quién la emitió, que
  // es un id de usuario y no un nombre —lo comprobé en el esquema antes de
  // elegir `PORQUIEN` y no `PORNOMBRE`, que es el error que me costó cuatro
  // tablas rellenadas en silencio en la fase 5—.
  { tabla: "dispatch_sheets", origen: t => [
      PORPADRE(t, "truck_visits", "visit_id"),
      PORPADRE(t, "loading_orders", "loading_order_id"),
      PORPADRE(t, "weight_tickets", "weight_ticket_id"),
      PORQUIEN(t, "dispatcher_id"),
    ] },
  { tabla: "exit_passes", origen: t => [
      PORPADRE(t, "truck_visits", "visit_id"),
      PORQUIEN(t, "issued_by"),
    ] },
];

// Las dos formas conviven: texto para el caso de siempre, objeto cuando la
// tabla tiene algo que declarar.
const nombreDe = t => (typeof t === "string" ? t : t.tabla);
const origenesDe = t =>
  (typeof t === "string" ? [PORQUIEN(t)] : t.origen(t.tabla));

module.exports = function tenancyFase5Schema(db, safeAlter) {
  for (const entrada of TABLAS) {
    const tabla = nombreDe(entrada);
    safeAlter(`ALTER TABLE ${tabla} ADD COLUMN organization_id INTEGER ` +
              `REFERENCES organizations(id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${tabla}_org ` +
            `ON ${tabla}(organization_id)`);
  }

  // ─── El relleno de lo que ya está ──────────────────────────────────────────
  //
  // Primero por quien creó la fila, que es el dato más cercano a la verdad.
  // GOS-87 · Esta consulta se queda escrita a mano, y NO es un descuido.
  //
  // `services/tenantScope.js` tiene ahora `organizacionFundadora()` y los
  // otros seis sitios pasaron a usarla. Este no puede: `tenantScope` requiere
  // `db/database`, y este archivo corre DENTRO de la inicialización de
  // `db/database`. Requerirlo acá sería un ciclo.
  //
  // El `ORDER BY id LIMIT 1` es lo que la vuelve determinista ahora que hay
  // tres empresas propias: la fundadora es Colombia, y es a quien pertenece lo
  // que no tiene autor conocido.
  const propia = db.prepare(
    "SELECT id FROM organizations WHERE kind = 'PROPIA' ORDER BY id LIMIT 1").get();

  // EL ORDEN DE LA LISTA IMPORTA, Y ES LA ÚNICA PARTE QUE LO HACE
  //
  // Una tabla que se rellena DESDE SU PADRE necesita que el padre ya esté
  // relleno. `ct_dispatches` está antes que `ct_advances` y `ct_rndc_queue`, y
  // cada tabla se termina entera —orígenes y relleno a la propia— antes de
  // pasar a la siguiente, así que el padre está completo cuando le toca a la
  // hija. Mover una hija por encima de su padre la dejaría toda en la empresa
  // propia sin que nada fallara, que es la peor clase de error. La prueba
  // `tenancy-fase5` lo fija.
  for (const entrada of TABLAS) {
    const tabla = nombreDe(entrada);
    // Los orígenes se prueban EN ORDEN y cada uno solo toca lo que sigue en
    // nulo: el primero que sabe responder gana. Para las siete de siempre hay
    // uno solo y esto es el mismo UPDATE de antes.
    for (const origen of origenesDe(entrada)) {
      db.prepare(`UPDATE ${tabla} SET organization_id = ${origen}
         WHERE organization_id IS NULL`).run();
    }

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
