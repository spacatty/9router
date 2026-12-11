// Per-request client identity on usageHistory (who used which API key).
// Additive + idempotent: each column is added only when PRAGMA table_info lacks it, so
// this is safe on fresh DBs (001 already created the columns from TABLES), on existing
// DBs, and on re-runs. Plain ALTER TABLE ADD COLUMN + CREATE INDEX IF NOT EXISTS works
// on every driver in driver.js (bun:sqlite, better-sqlite3, node:sqlite, sql.js).
export const CLIENT_IDENTITY_COLUMNS = {
  clientIp: "TEXT",        // resolved end-client IP (proxy-verified; null when unverifiable)
  clientFwd: "TEXT",       // JSON: raw forwarding headers seen {xff, xRealIp, cfIp}
  clientHash: "TEXT",      // short stable grouping hash (ip + ua + sdk + device id)
  clientUa: "TEXT",        // User-Agent (client-reported)
  clientInfo: "TEXT",      // JSON: client-reported app/sdk/session/device + ipSource
};

export const CLIENT_IDENTITY_INDEXES = [
  "CREATE INDEX IF NOT EXISTS idx_uh_apikey_ts ON usageHistory(apiKey, timestamp)",
  "CREATE INDEX IF NOT EXISTS idx_uh_client_hash ON usageHistory(clientHash)",
  "CREATE INDEX IF NOT EXISTS idx_uh_client_ip ON usageHistory(clientIp)",
];

const migration = {
  version: 2,
  name: "usage-client-identity",
  up(db) {
    const existing = new Set(db.all(`PRAGMA table_info(usageHistory)`).map((r) => r.name));
    // Table absent (partial legacy DB): syncSchemaFromTables() creates it with these columns.
    if (existing.size === 0) return;
    for (const [name, type] of Object.entries(CLIENT_IDENTITY_COLUMNS)) {
      if (!existing.has(name)) db.exec(`ALTER TABLE usageHistory ADD COLUMN ${name} ${type}`);
    }
    for (const idx of CLIENT_IDENTITY_INDEXES) db.exec(idx);
  },
};

export default migration;
