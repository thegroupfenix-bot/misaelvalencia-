"use strict";
// Esquema antiguo de quote_leads (PR 181: columnas form_type/estado, sin retry_id). Se aparta a una tabla de respaldo
// ANTES de que routes/quotes.js cree el esquema vigente; sin esto el arranque falla con "no such column: lead_status".
const LEGACY_TABLE = "quote_leads_pr181_legacy";

function quarantineLegacyQuoteLeads(db) {
  const cols = db.prepare("PRAGMA table_info(quote_leads)").all().map((c) => c.name);
  if (!cols.length || cols.includes("retry_id") || !cols.includes("estado")) return false;
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(LEGACY_TABLE);
  db.transaction(() => {
    if (has) {
      db.exec(`INSERT OR IGNORE INTO ${LEGACY_TABLE} SELECT * FROM quote_leads`);
      db.exec("DROP TABLE quote_leads");
    } else db.exec(`ALTER TABLE quote_leads RENAME TO ${LEGACY_TABLE}`);
  })();
  return true;
}

module.exports = { LEGACY_TABLE, quarantineLegacyQuoteLeads };
