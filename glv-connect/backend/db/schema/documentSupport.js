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
};
