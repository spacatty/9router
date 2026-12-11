// Provider quota/usage fetch log (one row per upstream call / event / outcome).
// Idempotent: CREATE TABLE/INDEX IF NOT EXISTS only, so it is safe on fresh DBs
// (001 already built the table from TABLES), on existing DBs and on re-runs.
// Plain DDL that every driver in driver.js accepts (bun:sqlite, better-sqlite3,
// node:sqlite, sql.js).
export const USAGE_FETCH_LOG_TABLE = "usageFetchLog";

export const USAGE_FETCH_LOG_COLUMNS = {
  id: "INTEGER PRIMARY KEY AUTOINCREMENT",
  timestamp: "TEXT NOT NULL",
  connectionId: "TEXT",
  provider: "TEXT",
  source: "TEXT",           // who triggered it: dashboard | auto-ping | ...
  kind: "TEXT NOT NULL",    // http | event | outcome
  step: "TEXT",             // e.g. oauth-usage, legacy-settings, org-usage, cache
  method: "TEXT",
  url: "TEXT",              // redacted
  status: "INTEGER",
  durationMs: "INTEGER",
  error: "TEXT",            // network/parse failure, redacted
  message: "TEXT",          // event text / final outcome shown to the user, redacted
  responseBody: "TEXT",     // first ~4KB, redacted
  bodyTruncated: "INTEGER DEFAULT 0",
};

export const USAGE_FETCH_LOG_INDEXES = [
  "CREATE INDEX IF NOT EXISTS idx_ufl_conn_id ON usageFetchLog(connectionId, id DESC)",
  "CREATE INDEX IF NOT EXISTS idx_ufl_provider_id ON usageFetchLog(provider, id DESC)",
  "CREATE INDEX IF NOT EXISTS idx_ufl_ts ON usageFetchLog(timestamp)",
];

const migration = {
  version: 3,
  name: "usage-fetch-log",
  up(db) {
    const cols = Object.entries(USAGE_FETCH_LOG_COLUMNS).map(([k, v]) => `${k} ${v}`).join(", ");
    db.exec(`CREATE TABLE IF NOT EXISTS ${USAGE_FETCH_LOG_TABLE} (${cols})`);
    for (const idx of USAGE_FETCH_LOG_INDEXES) db.exec(idx);
  },
};

export default migration;
