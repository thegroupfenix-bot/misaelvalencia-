"use strict";
// GOS-271 · El esquema de aduanas, fuera del archivo de ruta
//
// Mismo motivo que `governance`: una tabla creada al requerir una ruta solo
// existe si la ruta se monta, ningún módulo de esquema puede apuntarle una
// llave foránea, y el orden de creación acaba dependiendo del orden en que se
// montan las rutas.
//
// `customs_cases` apunta a `operations(id)` y a `users(id)`, así que este
// módulo se carga después de los dos, igual que todos los demás.
//
// El DDL se movió TAL CUAL, sin tocar una columna.

module.exports = function customsSchema(db, _safeAlter) {
  db.exec(`CREATE TABLE IF NOT EXISTS customs_cases (
   id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, operation_id TEXT REFERENCES operations(id),
   direction TEXT NOT NULL CHECK(direction IN ('import','export','transit')), origin_country TEXT, destination_country TEXT,
   hs_code TEXT, customs_regime TEXT, customs_agency TEXT, declaration_number TEXT, status TEXT NOT NULL DEFAULT 'draft',
   duties_amount REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD', expected_clearance_date TEXT,
   cleared_at TEXT, created_by INTEGER NOT NULL REFERENCES users(id), assigned_to INTEGER REFERENCES users(id),
   created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE TABLE IF NOT EXISTS customs_requirements (
   id INTEGER PRIMARY KEY AUTOINCREMENT, customs_case_id INTEGER NOT NULL REFERENCES customs_cases(id) ON DELETE CASCADE,
   title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'document', status TEXT NOT NULL DEFAULT 'pending',
   due_date TEXT, evidence_ref TEXT, responsible_id INTEGER REFERENCES users(id), supervisor_id INTEGER REFERENCES users(id),
   completed_at TEXT, notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
   CREATE INDEX IF NOT EXISTS idx_customs_case_status ON customs_cases(status,expected_clearance_date);
   CREATE INDEX IF NOT EXISTS idx_customs_requirement_due ON customs_requirements(status,due_date);`);
};
