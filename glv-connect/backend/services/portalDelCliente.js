"use strict";
// GOS-525 · El expediente que ve el cliente, y SOLO el suyo.
//
// LO QUE EL DUEÑO PIDIÓ, resumido de su mensaje:
//
//   «Sus operaciones, contratos, BL o documento equivalente si lo hay —no es
//    obligatorio—, lista de empaque, certificados de SGS o similar,
//    fotografías, videos de operaciones logísticas, facturas, recibos,
//    soportes; si es armado de descargue o transporte verá descargue
//    confirmado y toneladas; comunicaciones emitidas; documentos de aduanas,
//    ICA, INVIMA. Cada operación es diferente, por eso los requisitos solo
//    aplican a cada operación.
//
//    NO verá otros clientes, otras operaciones de otros clientes, información
//    de la empresa. Solo lo que le compete.»
//
// ─── EL ACOTAMIENTO ES EL DISEÑO, NO UN FILTRO AÑADIDO ──────────────────────
//
// Todo lo que el cliente ve cuelga de una operación SUYA. Por eso hay una sola
// puerta —`operacionDelCliente`— y las demás consultas reciben una operación ya
// comprobada. Un filtro por cliente repetido en doce consultas es doce
// oportunidades de olvidarlo una vez; una puerta es una.
//
// Esto NO es paranoia: el repositorio ya encontró dos fugas reales donde la
// columna de empresa estaba llena y ninguna lectura la filtraba. La diferencia
// entre acotar y creer que se acota no se ve leyendo el código.
//
// ─── LO QUE DELIBERADAMENTE NO SALE ─────────────────────────────────────────
//
// `supplier_name`: a quién le compra GLV es la relación comercial de GLV, no
// del cliente. El dueño dijo «no verá información de la empresa», y el
// proveedor es exactamente eso. Queda preguntado por si lo quiere adentro.
//
// `organization_id`, `owner_id`, `created_by`, `legal_entity`: estructura
// interna. Al cliente no le dice nada y revela cómo está organizada la casa.
//
// Ningún costo, margen ni tarifa de GLV. El cliente ve SU factura, no lo que a
// GLV le costó.

const db = require("../db/database");
const clientReports = require("./clientReports");

// Los campos de la operación que el cliente SÍ ve. Lista blanca y no lista
// negra, a propósito: con lista negra, la columna que alguien agregue mañana
// sale publicada sin que nadie lo decida.
const CAMPOS_VISIBLES = [
  "id", "operation_code", "operation_kind", "business_line",
  "product", "product_code", "quantity", "uom",
  "origin_country", "destination_country", "port_code",
  "vessel_name", "bl_reference", "incoterm", "currency",
  "stage", "status", "opened_at", "closed_at",
];

// ─── LA PUERTA ──────────────────────────────────────────────────────────────
//
// Devuelve la operación SOLO si es de ese cliente. Todo lo demás de este
// archivo parte de acá: si esto devuelve null, no se consulta nada más.
function operacionDelCliente(clientId, operationId) {
  if (!clientId || !operationId) return null;
  // ALCANCE GLOBAL A PROPOSITO: la frontera de este archivo es el CLIENTE de la
  // sesión, no la empresa. Un cliente del grupo puede tener una operación con
  // GLV Colombia y otra con GLVUS Miami, y las dos son suyas: esconderle su
  // propio embarque porque lo movió la otra empresa del grupo sería un defecto,
  // no una protección. Acotar por empresa acá exigiría además saber de qué
  // empresa es un cliente, y `clients` no tiene empresa: es del grupo.
  //
  // Lo que esta consulta sí garantiza, que es lo que el dueño pidió: un cliente
  // NUNCA alcanza la operación de otro cliente. El `client_id` sale del token y
  // no de nada que el cliente pueda escribir.
  //
  // (Queda preguntado al dueño si quiere que el portal separe por empresa del
  // grupo; hoy no separa, y va dicho.)
  const op = db.prepare(
    "SELECT * FROM operations_spine WHERE id = ? AND client_id = ?")
    .get(Number(operationId), Number(clientId));
  return op || null;
}

function soloVisible(op) {
  const fuera = {};
  for (const c of CAMPOS_VISIBLES) fuera[c] = op[c] ?? null;
  return fuera;
}

// ─── LAS OPERACIONES DEL CLIENTE ────────────────────────────────────────────
function misOperaciones(clientId) {
  if (!clientId) return [];
  // ALCANCE GLOBAL A PROPOSITO: mismo motivo que la puerta de arriba —la
  // frontera es el cliente de la sesión, y un cliente del grupo ve sus
  // operaciones con cualquiera de las tres empresas—.
  return db.prepare(`SELECT * FROM operations_spine
    WHERE client_id = ? ORDER BY opened_at DESC, id DESC`)
    .all(Number(clientId))
    .map(soloVisible);
}

// ─── EL EXPEDIENTE DE UNA OPERACIÓN ─────────────────────────────────────────
//
// CADA OPERACIÓN ES DIFERENTE, y eso cambia la forma de la respuesta: no se
// devuelve una lista fija de requisitos con casillas vacías, sino LO QUE HAY.
// Una lista fija haría que un embarque de contenedor seco mostrara doce
// casillas vacías de animales vivos, y doce vacíos se leen como doce pendientes.
//
// Cada bloque dice además si está vacío POR QUÉ: «no aplica a esta operación»
// no es lo mismo que «todavía no llega», y para el cliente esa diferencia es si
// tiene que esperar o no.
function expediente(clientId, operationId) {
  const op = operacionDelCliente(clientId, operationId);
  if (!op) return null;

  const id = op.id;
  const cid = Number(clientId);

  // ─── DÓNDE CUELGA CADA COSA, MEDIDO Y NO SUPUESTO ─────────────────────────
  //
  // Escribí este archivo creyendo que las siete tablas colgaban de la operación
  // del espinazo. Al leer las llaves foráneas una por una, resultó que NO:
  //
  //   facturas, despachos, etapas  → operations_spine   ✓ directo
  //   documentos                   → client_operations  ← el expediente
  //   certificados                 → sin llave; se atan por `operation_code`
  //   evidencia visual             → logistics_ops      ← OTRA operación
  //   aduanas                      → operations         ← tabla muerta (GOS-526)
  //
  // Consultar `operation_documents` con el id del espinazo no devolvía vacío:
  // devolvía los documentos del expediente QUE TUVIERA ESE MISMO NÚMERO, que
  // es exactamente la fuga que este portal existe para no tener. Un id entero
  // sirve igual de bien para dos tablas distintas, y nadie lo nota leyendo.

  // Documentos: BL, lista de empaque, certificados, soportes.
  //
  // Cuelgan del EXPEDIENTE (`client_operations`), no de la operación, así que
  // se llega por ahí —y el expediente se exige del mismo cliente Y de esta
  // operación—. Dos condiciones, no una: con solo `operation_id` bastaría que
  // alguien creara un expediente apuntando a esta operación para colarle
  // documentos a otro cliente.
  //
  // `visible_to_client` NO es un añadido mío: la tabla ya la trae. Lo que hace
  // este portal es RESPETARLA, que es distinto de inventar un criterio propio.
  //
  // OJO con su valor por omisión: es 1. Un documento cargado al expediente se
  // le muestra al cliente SALVO que alguien lo desmarque. `visual_evidence`
  // hace lo contrario —nace INTERNAL—. Los dos criterios opuestos conviven, y
  // va reportado al dueño: quien sube un soporte interno a un expediente puede
  // no saber que el cliente lo verá.
  // ALCANCE COMPROBADO ARRIBA: `id` es la operación que la puerta ya demostró
  // del cliente, y el expediente se exige además de ese mismo cliente.
  const documentos = db.prepare(`SELECT d.id, d.doc_type, d.title, d.media_kind,
    d.issued_at, d.issuer, d.uploaded_at, d.notes
    FROM operation_documents d
    JOIN client_operations e ON e.id = d.operation_id
    WHERE e.operation_id = ? AND e.client_id = ? AND d.visible_to_client = 1
    ORDER BY COALESCE(d.issued_at, d.uploaded_at) DESC`).all(id, cid);

  // Fotografías y videos.
  //
  // POR QUÉ NO VAN FILTRADAS POR ESTA OPERACIÓN
  //
  // `visual_evidence.operation_id` apunta a `logistics_ops`, que es la
  // operación del módulo de logística: OTRO registro, no el del espinazo. Y a
  // diferencia de `operations` —que está muerta y por eso se reapuntó en
  // GOS-526— `logistics_ops` sí se escribe desde su propio módulo. Reapuntarla
  // le rompería la evidencia a quien hoy la usa.
  //
  // Entonces la evidencia se acota por CLIENTE, que es el enlace que la tabla
  // sí tiene y sí es confiable, y se marca como tal en la respuesta. Son fotos
  // del cliente; no son de otro cliente, que es la regla que el dueño puso.
  // Que no se puedan atribuir a ESTA operación es un dato que el portal dice,
  // no uno que disimula: va con `alcance: "CLIENTE"` para que la pantalla lo
  // escriba y el cliente no crea que está viendo solo este embarque.
  // ALCANCE GLOBAL A PROPOSITO: la evidencia se acota por el cliente de la
  // sesión, igual que la puerta, y por la misma razón: es del cliente del
  // grupo, no de una empresa del grupo.
  const evidencia = db.prepare(`SELECT id, evidence_number, description,
    file_url, file_type, status, created_at
    FROM visual_evidence
    WHERE client_id = ? AND visibility = 'CLIENT_VISIBLE'
    ORDER BY created_at DESC LIMIT 200`).all(cid);

  // Facturas. El cliente ve LA SUYA, con su número y su estado: no el margen.
  // Sin `subtotal`, `taxes` ni `withholdings` desglosados por ahora: el cliente
  // ve SU total y su estado. Si el dueño quiere el desglose, es una línea.
  // ALCANCE COMPROBADO ARRIBA: `id` es la operación que la puerta ya demostró
  // del cliente; la factura cuelga de ella.
  const facturas = db.prepare(`SELECT id, full_number, doc_type, issue_date,
    due_date, total, currency, status FROM fe_documents WHERE operation_id = ?
    ORDER BY issue_date DESC`).all(id);

  // ─── ADUANAS: POR QUÉ ESTE BLOQUE VIENE VACÍO Y LO DICE ───────────────────
  //
  // `customs_cases.operation_id` apunta a `operations`, que es la operación del
  // MÓDULO DE OPERACIONES: otro registro, con id de texto —«OP-GOS271-PROPIA»—,
  // que su propia ruta crea y que finanzas y clientes leen. No es la operación
  // del espinazo.
  //
  // Lo intenté reapuntar al espinazo y lo revertí: medí que la tabla tiene cero
  // filas y concluí que estaba muerta, pero `routes/operations.js` la ESCRIBE y
  // dos módulos más la LEEN. Cero filas no es lo mismo que sin uso, y la
  // diferencia la encontró una prueba de aislamiento entre empresas que quedó
  // roja. Colapsar cuatro nociones de «operación» en una es una decisión del
  // dueño, no un arreglo de paso.
  //
  // Entonces NO se consulta con el id del espinazo: un id entero contra una
  // columna de texto no devolvería nada hoy y devolvería lo ajeno el día que
  // los formatos coincidan. El bloque viaja vacío CON SU MOTIVO, para que la
  // pantalla escriba «todavía no se puede mostrar» en vez de un vacío que el
  // cliente lee como «no hay trámite aduanero».
  //
  // Cuando se enlace, de aquí sale el ESTADO y no `duties_amount`: lo que GLV
  // pagó de arancel es cuenta de GLV.
  const aduanas = [];
  const aduanasMotivo = "SIN_ENLACE_A_LA_OPERACION";

  // Certificados: SGS, halal, kósher, GACC y similares.
  //
  // `lot_certificates.operation_id` NO tiene llave foránea: nadie garantiza de
  // qué tabla es ese número. Pero la tabla trae también `operation_code`, y el
  // código de operación del espinazo es ÚNICO. Así que se atan por el código y
  // se exige además que el id coincida: para equivocarse de operación tendrían
  // que coincidir las dos cosas.
  // ALCANCE COMPROBADO ARRIBA: el código de operación sale de la fila que la
  // puerta ya trajo acotada al cliente.
  const certificados = db.prepare(`SELECT id, lot_code, scheme_code, body_code,
    certificate_number, issued_at, valid_until, species, quantity_kg, status
    FROM lot_certificates
    WHERE operation_code = ? AND (operation_id IS NULL OR operation_id = ?)
    ORDER BY issued_at DESC`).all(op.operation_code, id);

  // Descargue y transporte: lo que salió y lo que llegó, con su unidad.
  // El dueño lo pidió explícito para las operaciones de armado y transporte.
  // ALCANCE COMPROBADO ARRIBA: `id` es la operación que la puerta ya demostró
  // del cliente.
  const despachos = db.prepare(`SELECT id, dispatch_code, origin, destination,
    cargo_measure, planned_kg, planned_units, cargo_unit_name, state, created_at
    FROM ct_dispatches WHERE operation_id = ? ORDER BY created_at DESC`).all(id);

  // Las actas cuelgan del despacho, no de la operación: se traen por sus
  // despachos, que ya están acotados por la operación del cliente.
  const idsDespacho = despachos.map(d => d.id);
  // ALCANCE COMPROBADO ARRIBA: los despachos ya vinieron de la operación del
  // cliente, así que sus actas también.
  const recibos = idsDespacho.length
    ? db.prepare(`SELECT id, reception_code, dispatch_id, received_at, place,
        received_kg, received_units FROM ct_receptions
        WHERE dispatch_id IN (${idsDespacho.map(() => "?").join(",")})
        ORDER BY received_at DESC`).all(...idsDespacho)
    : [];

  // Las etapas, que es cómo el cliente entiende en qué va su operación.
  // ALCANCE COMPROBADO ARRIBA: `id` es la operación que la puerta ya demostró.
  const etapas = db.prepare(`SELECT stage_code, status, completed_at
    FROM operation_stages WHERE operation_id = ? ORDER BY sequence`).all(id);

  // ─── QUÉ LE CORRESPONDE VER EN ESTA OPERACIÓN, Y NO EN GENERAL ────────────
  //
  // «Cada operación es diferente, por eso los requisitos solo aplican a cada
  // operación», dijo el dueño. Eso YA ESTÁ RESUELTO en GOS y no lo vuelvo a
  // resolver acá: `report_catalog` marca a qué tipo de carga y de operación
  // aplica cada reporte, y `clientReports.applicableReports` los cruza.
  //
  // Lo que faltaba no era la lógica: era que el cliente la viera.
  //
  // El tipo de carga vive en el expediente, no en el espinazo —el espinazo sabe
  // si es importación, no si viaja en contenedor refrigerado o en pie—. Sin
  // expediente no se adivina: se devuelve la lista vacía con el motivo, que es
  // más honesto que mostrar los reportes de carga suelta por omisión.
  // ALCANCE COMPROBADO ARRIBA: se exige la operación ya demostrada Y el mismo
  // cliente, que son las dos condiciones de la puerta.
  const cara = db.prepare(`SELECT id, cargo_type, operation_type, profile_id,
    declared_kg, received_kg, delivered_kg
    FROM client_operations WHERE operation_id = ? AND client_id = ?
    ORDER BY id DESC LIMIT 1`).get(id, cid);

  let reportes = [];
  let reportesMotivo = null;
  if (cara) {
    const habilitados = cara.profile_id ? clientReports.clientReports(cara.profile_id) : null;
    reportes = habilitados
      ? habilitados.reports.filter(r => r.enabled)
      : clientReports.applicableReports(cara.cargo_type, cara.operation_type);
  } else {
    reportesMotivo = "SIN_EXPEDIENTE";
  }

  return {
    operacion: soloVisible(op),
    // Los tres pesos que el dueño pidió por nombre: «descargue confirmado,
    // toneladas o unidad de medida». Van crudos y la pantalla los compara; acá
    // no se calcula merma, porque la merma del cliente la calcula
    // `clientReports` y dos cuentas del mismo número terminan discrepando.
    pesos: cara
      ? { declarado: cara.declared_kg, recibido: cara.received_kg,
          entregado: cara.delivered_kg, uom: op.uom || "kg" }
      : null,
    reportes, reportes_motivo: reportesMotivo,
    etapas,
    documentos,
    // El alcance va PEGADO al bloque, no en una nota aparte: si mañana alguien
    // mueve el bloque a otra pantalla, el aviso viaja con él.
    evidencia: { alcance: "CLIENTE", items: evidencia },
    facturas,
    aduanas, aduanas_motivo: aduanasMotivo,
    certificados,
    despachos, recibos,
  };
}

module.exports = { operacionDelCliente, misOperaciones, expediente,
                   CAMPOS_VISIBLES };
