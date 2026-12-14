"use strict";
// Soportes documentales.
//
// Cada momento de la operación deja un soporte: tiquete de báscula, orden de
// cargue, planilla, pase de salida, permiso de trabajo, entrega de elementos
// de protección, inspección de unidad.
//
// Tres cosas pasan con cada soporte:
//   Se emite en PDF imprimible, con original y las copias que correspondan,
//   todas en el mismo archivo y cada una marcada con su destinatario.
//   Queda archivado con su guía en el sistema, con resumen criptográfico
//   para detectar alteración.
//   Se reporta a las áreas que deben enterarse.
//
// Las copias no son decorativas: en una operación portuaria el original va al
// cliente, una copia al conductor, otra a portería y otra queda en archivo.
// Si alguien reclama, la copia dice quién la tenía.

module.exports = function documentSupportSchema(db, safeAlter) {
  db.exec(`
    -- Plantilla por tipo de soporte: cuántas copias lleva y a quién va cada una.
    CREATE TABLE IF NOT EXISTS doc_templates (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_kind       TEXT    NOT NULL UNIQUE,
      name           TEXT    NOT NULL,
      source_module  TEXT,
      copies_json    TEXT    NOT NULL,
      areas_json     TEXT,
      retention_years INTEGER,
      requires_signature INTEGER NOT NULL DEFAULT 0,
      signers_json   TEXT,
      legal_basis    TEXT,
      active         INTEGER NOT NULL DEFAULT 1
    );

    -- ─── GOS-135 · LA PLANTILLA POR ENTIDAD ─────────────────────────────────
    --
    -- El dueño lo pidió así: «no una plantilla con el logo cambiado: un
    -- documento de Brasil lleva otros campos obligatorios que uno de
    -- Colombia».
    --
    -- POR QUÉ UNA TABLA DE EXCEPCIONES Y NO UNA FILA POR EMPRESA
    --
    -- La lectura obvia de esa frase es «que 'doc_templates' tenga empresa», y
    -- eso NO se puede hacer sin reconstruir la tabla: 'doc_kind' es UNIQUE, así
    -- que dos filas del mismo tipo no entran. Quitar un UNIQUE en SQLite exige
    -- recrear la tabla con sus catorce filas y los módulos que ya la consultan,
    -- y el beneficio sería el mismo que esto.
    --
    -- Acá la plantilla general sigue siendo la que ya funciona, y una entidad
    -- puede CAMBIAR las columnas que le apliquen. Lo que no declara, lo hereda.
    -- Es aditivo: si no hay excepción, el sistema se comporta exactamente como
    -- antes.
    --
    -- NOTA DE UN DEFECTO MÍO, DEL MINUTO PASADO: este comentario llevaba los
    -- nombres de columna entre acentos invertidos, como todos los comentarios
    -- de JavaScript del repositorio. Acá adentro NO se puede: el bloque vive
    -- dentro de una plantilla de texto delimitada por acentos invertidos, así
    -- que el primero la CERRABA y la base no arrancaba. Lo cazó 'node --check'.
    --
    -- Las columnas en NULO significan «lo que diga la general», que no es lo
    -- mismo que «vacío»: por eso no llevan valor por omisión.
    CREATE TABLE IF NOT EXISTS doc_template_overrides (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_kind       TEXT    NOT NULL,
      organization_id INTEGER NOT NULL REFERENCES organizations(id),
      name           TEXT,
      copies_json    TEXT,
      areas_json     TEXT,
      retention_years INTEGER,
      requires_signature INTEGER,
      signers_json   TEXT,
      legal_basis    TEXT,
      -- El país al que pertenece la base legal de ESTA excepción. Sirve para lo
      -- mismo que en la general: no imprimir una norma que no aplica.
      legal_basis_country TEXT,
      active         INTEGER NOT NULL DEFAULT 1,
      created_by     INTEGER REFERENCES users(id),
      created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(doc_kind, organization_id)
    );

    -- Cada soporte emitido. Es la guía en el sistema.
    CREATE TABLE IF NOT EXISTS doc_issuances (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      issuance_code  TEXT    NOT NULL UNIQUE,
      doc_kind       TEXT    NOT NULL,
      doc_number     TEXT,
      source_module  TEXT,
      source_entity  TEXT,
      source_id      INTEGER,
      title          TEXT    NOT NULL,
      copies_json    TEXT    NOT NULL,
      content_hash   TEXT,
      file_ref       TEXT,
      issued_by      INTEGER REFERENCES users(id),
      issued_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      reprinted_count INTEGER NOT NULL DEFAULT 0,
      last_reprint_at TEXT,
      status         TEXT    NOT NULL DEFAULT 'EMITIDO',
      void_reason    TEXT,
      voided_by      INTEGER REFERENCES users(id),
      voided_at      TEXT
    );

    -- A qué áreas se reportó y si lo acusaron.
    CREATE TABLE IF NOT EXISTS doc_distributions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      issuance_id  INTEGER NOT NULL REFERENCES doc_issuances(id) ON DELETE CASCADE,
      area_code    TEXT    NOT NULL,
      area_name    TEXT,
      channel      TEXT    NOT NULL DEFAULT 'SISTEMA',
      recipient    TEXT,
      sent_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      acknowledged_at TEXT,
      acknowledged_by INTEGER REFERENCES users(id),
      status       TEXT    NOT NULL DEFAULT 'ENVIADO',
      UNIQUE(issuance_id, area_code)
    );

    -- Quién reimprimió qué y por qué. Una reimpresión sin motivo esconde
    -- cambios: un tiquete reimpreso después de una disputa es sospechoso.
    CREATE TABLE IF NOT EXISTS doc_reprints (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      issuance_id INTEGER NOT NULL REFERENCES doc_issuances(id) ON DELETE CASCADE,
      reason      TEXT    NOT NULL,
      copies      TEXT,
      printed_by  INTEGER REFERENCES users(id),
      printed_at  TEXT    NOT NULL DEFAULT (datetime('now')),
      ip          TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_docis_kind   ON doc_issuances(doc_kind);
    CREATE INDEX IF NOT EXISTS idx_docis_source ON doc_issuances(source_module, source_entity, source_id);
    CREATE INDEX IF NOT EXISTS idx_docdist_iss  ON doc_distributions(issuance_id);
    CREATE INDEX IF NOT EXISTS idx_docrep_iss   ON doc_reprints(issuance_id);
  `);

  // Plantillas de los soportes que ya genera la operación.
  const ins = db.prepare(`INSERT OR IGNORE INTO doc_templates
    (doc_kind, name, source_module, copies_json, areas_json, retention_years,
     requires_signature, signers_json, legal_basis)
    VALUES (?,?,?,?,?,?,?,?,?)`);

  const C = (...names) => JSON.stringify(
    names.map((n, i) => ({ label: i === 0 ? "ORIGINAL" : `COPIA ${i}`, holder: n })));

  db.transaction(() => [
    ["TIQUETE_BASCULA", "Tiquete de báscula", "port-ops",
     C("Cliente", "Conductor", "Portería", "Archivo"),
     JSON.stringify(["OPP", "COM", "FIN"]), 5, 1,
     JSON.stringify(["Operario de báscula", "Conductor"]),
     "Soporte de peso para la remesa y la facturación"],

    ["ORDEN_CARGUE", "Orden de cargue", "port-ops",
     C("Despacho", "Bodega", "Archivo"),
     JSON.stringify(["OPP", "COM"]), 5, 1,
     JSON.stringify(["Autoriza", "Despachador"]), null],

    ["PLANILLA_DESPACHO", "Planilla de despacho", "port-ops",
     C("Cliente", "Conductor", "Transportadora", "Archivo"),
     JSON.stringify(["OPP", "TRA", "COM"]), 5, 1,
     JSON.stringify(["Despachador", "Conductor"]), null],

    ["PASE_SALIDA", "Pase de salida", "port-ops",
     C("Portería", "Conductor"),
     JSON.stringify(["OPP", "SEG"]), 2, 1,
     JSON.stringify(["Portería", "Conductor"]), null],

    ["ACTA_RECIBO", "Acta de recibo", "port-ops",
     C("Cliente", "Operador portuario", "Archivo"),
     JSON.stringify(["OPP", "CAL", "COM"]), 5, 1,
     JSON.stringify(["Por GLV", "Por el cliente", "Inspector"]), null],

    ["PERMISO_TRABAJO", "Permiso de trabajo de alto riesgo", "sst",
     C("Ejecutante", "Supervisor", "Archivo SST"),
     JSON.stringify(["SST", "OPP"]), 20, 1,
     JSON.stringify(["Trabajador autorizado", "Coordinador", "Emisor del permiso"]),
     "Decreto 1072 de 2015 y Resolución 4272 de 2021"],

    ["ENTREGA_EPP", "Entrega de elementos de protección", "sst",
     C("Trabajador", "Archivo SST"),
     JSON.stringify(["SST", "TAL"]), 20, 1,
     JSON.stringify(["Trabajador", "Almacén"]),
     "Conservación de veinte años desde el retiro"],

    ["INSPECCION_SST", "Inspección de seguridad", "sst",
     C("Jefe de área", "Archivo SST"),
     JSON.stringify(["SST"]), 5, 1,
     JSON.stringify(["Inspector", "Jefe de área"]), null],

    ["REPORTE_ACCIDENTE", "Reporte de accidente de trabajo", "sst",
     C("Aseguradora de riesgos", "Trabajador", "Archivo SST"),
     JSON.stringify(["SST", "TAL", "DIR"]), 20, 1,
     JSON.stringify(["Reportante", "Responsable de seguridad"]),
     "Reporte a la aseguradora dentro de dos días hábiles"],

    ["INSPECCION_UNIDAD", "Inspección de unidad de transporte", "control-tower",
     C("Transportadora", "Conductor", "Archivo seguridad"),
     JSON.stringify(["SEG", "TRA"]), 5, 1,
     JSON.stringify(["Inspector", "Conductor", "Supervisor"]),
     "Norma BASC, inspección documentada de la unidad"],

    ["REMESA_TERRESTRE", "Remesa terrestre de carga", "control-tower",
     C("Destinatario", "Conductor", "Transportadora", "Archivo"),
     JSON.stringify(["TRA", "OPP", "FIN"]), 5, 1,
     JSON.stringify(["Remitente", "Conductor"]),
     "Registro Nacional de Despachos de Carga"],

    ["ACTA_DESCARGUE", "Acta de descargue y novedades", "control-tower",
     C("Cliente", "Conductor", "Transportadora", "Archivo"),
     JSON.stringify(["TRA", "COM", "CAL"]), 5, 1,
     JSON.stringify(["Por el cliente", "Conductor"]),
     "Prueba del estado de la carga; base del reclamo por faltante"],

    ["LIQUIDACION_TARIFA", "Liquidación de tarifa portuaria", "tariffs",
     C("Cliente", "Archivo"),
     JSON.stringify(["FIN", "COM"]), 5, 0, null, null],

    ["INFORME_OPERACION", "Informe de operación al cliente", "client-reports",
     C("Cliente", "Archivo"),
     JSON.stringify(["COM", "OPP"]), 5, 1,
     JSON.stringify(["Por GLV", "Por el cliente"]), null],
  ].forEach(r => ins.run(...r)))();

  // ─── GOS-135 · DE QUÉ PAÍS ES LA BASE LEGAL DE CADA PLANTILLA ─────────────
  //
  // EL DEFECTO, LATENTE Y COMPROBABLE
  //
  // Siete plantillas traen `legal_basis`, y cuatro de ellas son normas o
  // deberes COLOMBIANOS:
  //
  //   PERMISO_TRABAJO   «Decreto 1072 de 2015 y Resolución 4272 de 2021»
  //   REMESA_TERRESTRE  «Registro Nacional de Despachos de Carga» (el RNDC)
  //   REPORTE_ACCIDENTE «Reporte a la aseguradora dentro de dos días hábiles»
  //   ENTREGA_EPP       «Conservación de veinte años desde el retiro»
  //
  // Un documento emitido por la empresa de Brasil o la de Miami heredaba la
  // cita colombiana. Hoy ninguna pantalla la imprime —lo comprobé—, así que es
  // un defecto LATENTE y lo digo así en vez de inflarlo: está en el dato y en
  // lo que devuelve la ruta, y el día que se imprima sale una norma que no
  // aplica en el documento de otro país.
  //
  // POR QUÉ SOLO ESTAS CUATRO
  //
  // Las otras tres —el tiquete de báscula, el acta de descargue y la
  // inspección BASC— dicen PARA QUÉ sirve el papel, no qué norma lo exige, y
  // eso vale en cualquier país. Marcarlas también sería ensanchar la marca
  // hasta que no signifique nada.
  //
  // Lo que esto NO hace: inventar la base legal de Brasil ni la de Miami. No
  // la sé y no se adivina. El sistema dirá que para esa entidad no hay base
  // registrada, que es la verdad.
  safeAlter("ALTER TABLE doc_templates ADD COLUMN legal_basis_country TEXT");
  const marcar = db.prepare(
    "UPDATE doc_templates SET legal_basis_country = 'CO' WHERE doc_kind = ?");
  db.transaction(() => ["PERMISO_TRABAJO", "REMESA_TERRESTRE",
                        "REPORTE_ACCIDENTE", "ENTREGA_EPP"].forEach(k => marcar.run(k)))();
};
