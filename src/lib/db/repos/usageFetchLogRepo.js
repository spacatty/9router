// Provider quota/usage fetch log. Rows arrive already redacted from
// open-sse/services/usage/usageLog.js; this repo re-applies the redactor as a
// second line of defence (cheap, and keeps the table safe even if a future
// caller writes here directly), then prunes on insert.
import { getAdapter } from "../driver.js";
import { USAGE_FETCH_LOG_TABLE } from "../migrations/003-usage-fetch-log.js";
import { redactText, redactUrl } from "open-sse/services/usage/usageLogRedact.js";

// Retention: newest N rows per connection, nothing older than MAX_AGE.
export const USAGE_FETCH_LOG_PER_CONNECTION = 200;
export const USAGE_FETCH_LOG_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
// Age pruning is a table scan on the timestamp index; do it at most this often.
const AGE_PRUNE_INTERVAL_MS = 10 * 60 * 1000;
const BODY_MAX = 4096;
const TEXT_MAX = 2000;

let lastAgePrune = 0;

function clip(v, max) {
  if (v == null) return null;
  const s = String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function intOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
}

function rowToEntry(r) {
  return {
    id: r.id,
    timestamp: r.timestamp,
    connectionId: r.connectionId,
    provider: r.provider,
    source: r.source,
    kind: r.kind,
    step: r.step,
    method: r.method,
    url: r.url,
    status: r.status ?? null,
    durationMs: r.durationMs ?? null,
    error: r.error,
    message: r.message,
    responseBody: r.responseBody,
    bodyTruncated: r.bodyTruncated === 1,
  };
}

/**
 * Insert one log entry and prune that connection's history.
 * @param {object} entry
 * @param {{ perConnection?: number, maxAgeMs?: number, now?: number }} [opts]
 */
export async function insertUsageFetchLog(entry, opts = {}) {
  if (!entry || typeof entry !== "object") return null;
  const db = await getAdapter();
  const perConnection = opts.perConnection ?? USAGE_FETCH_LOG_PER_CONNECTION;
  const maxAgeMs = opts.maxAgeMs ?? USAGE_FETCH_LOG_MAX_AGE_MS;
  const now = opts.now ?? Date.now();
  const connectionId = entry.connectionId ? String(entry.connectionId).slice(0, 200) : null;

  const res = db.run(
    `INSERT INTO ${USAGE_FETCH_LOG_TABLE}(timestamp, connectionId, provider, source, kind, step, method, url, status, durationMs, error, message, responseBody, bodyTruncated) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      typeof entry.timestamp === "string" ? entry.timestamp : new Date(now).toISOString(),
      connectionId,
      clip(entry.provider, 100),
      clip(entry.source, 50),
      clip(entry.kind || "event", 20),
      clip(entry.step, 120),
      clip(entry.method, 16),
      entry.url ? clip(redactUrl(entry.url), TEXT_MAX) : null,
      intOrNull(entry.status),
      intOrNull(entry.durationMs),
      entry.error ? clip(redactText(entry.error), TEXT_MAX) : null,
      entry.message ? clip(redactText(entry.message), TEXT_MAX) : null,
      entry.responseBody ? clip(redactText(entry.responseBody), BODY_MAX) : null,
      entry.bodyTruncated ? 1 : 0,
    ]
  );

  // Keep newest N for this connection.
  if (connectionId) {
    db.run(
      `DELETE FROM ${USAGE_FETCH_LOG_TABLE} WHERE connectionId = ? AND id <= (
         SELECT id FROM ${USAGE_FETCH_LOG_TABLE} WHERE connectionId = ? ORDER BY id DESC LIMIT 1 OFFSET ?
       )`,
      [connectionId, connectionId, perConnection]
    );
  } else {
    db.run(
      `DELETE FROM ${USAGE_FETCH_LOG_TABLE} WHERE connectionId IS NULL AND id <= (
         SELECT id FROM ${USAGE_FETCH_LOG_TABLE} WHERE connectionId IS NULL ORDER BY id DESC LIMIT 1 OFFSET ?
       )`,
      [perConnection]
    );
  }

  // Age cap across all connections (covers deleted connections too).
  if (opts.forceAgePrune || now - lastAgePrune > AGE_PRUNE_INTERVAL_MS) {
    lastAgePrune = now;
    const cutoff = new Date(now - maxAgeMs).toISOString();
    db.run(`DELETE FROM ${USAGE_FETCH_LOG_TABLE} WHERE timestamp < ?`, [cutoff]);
  }

  return res?.lastInsertRowid ?? null;
}

/**
 * List entries, newest first.
 * @param {{ connectionId?: string, provider?: string, page?: number, pageSize?: number, failuresOnly?: boolean }} filter
 */
export async function getUsageFetchLogs(filter = {}) {
  const db = await getAdapter();
  const page = Math.max(1, parseInt(filter.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(filter.pageSize, 10) || 50));
  const where = [];
  const params = [];
  if (filter.connectionId) { where.push("connectionId = ?"); params.push(String(filter.connectionId)); }
  if (filter.provider) { where.push("provider = ?"); params.push(String(filter.provider)); }
  if (filter.failuresOnly) where.push("kind = 'http' AND (error IS NOT NULL OR status >= 400)");
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const total = db.get(`SELECT COUNT(*) AS c FROM ${USAGE_FETCH_LOG_TABLE} ${whereSql}`, params)?.c ?? 0;
  const rows = db.all(
    `SELECT * FROM ${USAGE_FETCH_LOG_TABLE} ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  return {
    entries: rows.map(rowToEntry),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

/** Most recent failed upstream call for a connection, or null. */
export async function getLastUsageFetchFailure(connectionId) {
  if (!connectionId) return null;
  const db = await getAdapter();
  const r = db.get(
    `SELECT * FROM ${USAGE_FETCH_LOG_TABLE} WHERE connectionId = ? AND kind = 'http' AND (error IS NOT NULL OR status >= 400) ORDER BY id DESC LIMIT 1`,
    [String(connectionId)]
  );
  return r ? rowToEntry(r) : null;
}

/** Delete a connection's log. Returns the number of rows removed. */
export async function clearUsageFetchLogs(connectionId) {
  if (!connectionId) return 0;
  const db = await getAdapter();
  const res = db.run(`DELETE FROM ${USAGE_FETCH_LOG_TABLE} WHERE connectionId = ?`, [String(connectionId)]);
  return res?.changes ?? 0;
}
