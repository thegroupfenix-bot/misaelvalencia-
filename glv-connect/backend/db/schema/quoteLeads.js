"use strict";
// GOS-271 · El esquema de los leads de cotización, fuera del archivo de ruta
//
// Mismo motivo que `governance` y `customs`. Esta tabla además la escribe el
// formulario público del sitio, así que una base sin ella no es un error de
// configuración: es una solicitud de cotización perdida.
//
// El DDL se movió TAL CUAL, sin tocar una columna.

module.exports = function quoteLeadsSchema(db, _safeAlter) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quote_leads (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      glv_code              TEXT NOT NULL UNIQUE,
      retry_id              TEXT NOT NULL UNIQUE,
      kind                  TEXT NOT NULL,
      company               TEXT NOT NULL,
      contact_name          TEXT,
      email                 TEXT NOT NULL,
      phone                 TEXT,
      destination           TEXT,
      product               TEXT,
      quantity              TEXT,
      source                TEXT,
      utm                   TEXT,
      payload_hash          TEXT NOT NULL,
      data                  TEXT NOT NULL,
      lead_status           TEXT NOT NULL DEFAULT 'UNASSIGNED',
      assigned_agent        INTEGER REFERENCES users(id),
      assigned_at           TEXT,
      agent_notify_state    TEXT NOT NULL DEFAULT 'NONE',
      agent_notify_for      INTEGER,
      agent_notify_attempts INTEGER NOT NULL DEFAULT 0,
      agent_notify_error    TEXT,
      agent_notified_at     TEXT,
      received_at           TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at          TEXT NOT NULL DEFAULT (datetime('now')),
      receipts              INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_quote_leads_status ON quote_leads(lead_status);
  `);
};
