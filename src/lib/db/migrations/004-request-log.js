// Per-request log (one row per routed API request, including failures and retries).
// Idempotent: CREATE TABLE/INDEX IF NOT EXISTS only, so it is safe on fresh DBs
// (TABLES already builds the table), on existing DBs and on re-runs.
// Plain DDL that every driver in driver.js accepts (bun:sqlite, better-sqlite3,
// node:sqlite, sql.js).
export const REQUEST_LOG_TABLE = "requestLog";

export const REQUEST_LOG_COLUMNS = {
  id: "TEXT PRIMARY KEY",
  timestamp: "TEXT NOT NULL",            // request start (ISO)
  endpoint: "TEXT",
  method: "TEXT",
  stream: "INTEGER DEFAULT 0",
  requestedModel: "TEXT",                // client-facing model/combo before resolution
  // API key identity only — never the raw key value.
  apiKeyId: "TEXT",
  apiKeyName: "TEXT",
  apiKeyRef: "TEXT",                     // id:<id> | masked:<masked> | none
  apiKeyMasked: "TEXT",
  // Client identity (allow-listed fields from buildClientIdentity).
  clientIp: "TEXT",
  clientApp: "TEXT",
  clientUserAgent: "TEXT",
  clientHash: "TEXT",
  // Final (or last attempted) route.
  provider: "TEXT",
  connectionId: "TEXT",
  accountName: "TEXT",                   // snapshot so history survives renames/deletes
  model: "TEXT",
  // Outcome.
  status: "INTEGER",
  errorKind: "TEXT",                     // local | upstream | transport | stream | aborted | internal
  durationMs: "INTEGER",
  ttftMs: "INTEGER",
  tokensPrompt: "INTEGER DEFAULT 0",     // canonical, cache-inclusive
  tokensCompletion: "INTEGER DEFAULT 0",
  cacheReadTokens: "INTEGER DEFAULT 0",
  cacheWriteTokens: "INTEGER DEFAULT 0",
  reasoningTokens: "INTEGER DEFAULT 0",
  cost: "REAL DEFAULT 0",
  usageSource: "TEXT DEFAULT 'none'",    // provider | missing | none
  upstreamRequestId: "TEXT",
  retryAfter: "TEXT",
  errorBody: "TEXT",                     // scrubbed + truncated
  attempts: "TEXT",                      // JSON array of attempt summaries
  attemptCount: "INTEGER DEFAULT 0",
};

export const REQUEST_LOG_INDEXES = [
  "CREATE INDEX IF NOT EXISTS idx_rl_ts ON requestLog(timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rl_status_ts ON requestLog(status, timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rl_provider_ts ON requestLog(provider, timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rl_conn_ts ON requestLog(connectionId, timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rl_key_ts ON requestLog(apiKeyRef, timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rl_model_ts ON requestLog(model, timestamp DESC)",
  "CREATE INDEX IF NOT EXISTS idx_rl_usage_ts ON requestLog(usageSource, timestamp DESC)",
];

const migration = {
  version: 4,
  name: "request-log",
  up(db) {
    const cols = Object.entries(REQUEST_LOG_COLUMNS).map(([k, v]) => `${k} ${v}`).join(", ");
    db.exec(`CREATE TABLE IF NOT EXISTS ${REQUEST_LOG_TABLE} (${cols})`);
    for (const idx of REQUEST_LOG_INDEXES) db.exec(idx);
  },
};

export default migration;
