"use strict";
// GOS-271 · El esquema de gobernanza, fuera del archivo de ruta
//
// POR QUÉ UNA TABLA NO PUEDE NACER EN UNA RUTA
//
// Una tabla creada al requerir `routes/governance.js` solo existe si esa ruta
// se monta. Consecuencias medidas, no hipotéticas:
//
//   · Ningún módulo de esquema puede tener una llave foránea hacia ella: con
//     `foreign_keys` en 1, toda alta que la lleve revienta con «no such
//     table».
//   · El orden de creación pasa a depender del orden en que `server.js` monta
//     las rutas, que no es el orden del esquema. Es la trampa que GOS-262
//     destapó con los cuatro ALTER de `media_assets`.
//   · Y una prueba que no monta esa ruta corre contra una base sin la tabla,
//     así que el defecto aparece en una prueba y no en otra sin motivo visible.
//
// El DDL se movió TAL CUAL, sin tocar una columna: mover y cambiar a la vez
// hace imposible saber cuál de las dos cosas rompió algo.
//
// La siembra de `module_ownership` se queda en la ruta a propósito: es DATO,
// no esquema, y usa una constante que vive allá.

module.exports = function governanceSchema(db, _safeAlter) {
  db.exec(`CREATE TABLE IF NOT EXISTS module_ownership (
  module TEXT PRIMARY KEY, department TEXT NOT NULL, owner_role TEXT NOT NULL,
  supervisor_role TEXT NOT NULL, escalation_role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS operational_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id),
  module TEXT NOT NULL DEFAULT 'operations', department TEXT, alert_type TEXT NOT NULL,
  escalation_level INTEGER NOT NULL DEFAULT 1, recipient_role TEXT NOT NULL, message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT, UNIQUE(task_id, escalation_level, alert_type));
  CREATE TABLE IF NOT EXISTS integration_connectors (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, provider_name TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('carrier','customs','freight_forwarder','port','tracking')),
  base_url TEXT, auth_mode TEXT NOT NULL DEFAULT 'api_key_reference',
  status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','sandbox','active','paused')),
  config_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_operational_alerts_task ON operational_alerts(task_id,status);`);
};
