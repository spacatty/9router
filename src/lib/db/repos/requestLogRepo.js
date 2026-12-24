// Per-request log storage + query/aggregation for the Requests dashboard tab.
//
// Privacy rules:
//   - only request metadata is stored (no prompt/response bodies, no raw API key)
//   - upstream error bodies and attempt messages are scrubbed + truncated
//   - retention prunes the oldest rows once the table exceeds the cap
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { calculateCost } from "./usageRepo.js";
import { canonicalizeUsage, hasValidUsage } from "open-sse/utils/usageTracking.js";
import { redactText } from "open-sse/services/usage/usageLogRedact.js";
import {
  AI_PROVIDERS,
  OPENAI_COMPATIBLE_PREFIX,
  ANTHROPIC_COMPATIBLE_PREFIX,
  CUSTOM_EMBEDDING_PREFIX,
} from "@/shared/constants/providers";

export const DEFAULT_REQUEST_LOG_MAX_RECORDS = 5000;
export const MAX_ERROR_BODY_CHARS = 2000;
export const MAX_ATTEMPT_ERROR_CHARS = 500;

const PERIOD_MS = {
  "1h": 3600 * 1000,
  "24h": 86400 * 1000,
  "7d": 7 * 86400 * 1000,
  "30d": 30 * 86400 * 1000,
};
const TIMELINE_BUCKETS = 40;
const MAX_FILTER_VALUE_LEN = 200;

const STATUS_FILTERS = new Set(["all", "errors", "5xx", "4xx", "2xx"]);
const PERIODS = new Set(["1h", "24h", "7d", "30d", "all"]);

// Registry display names for built-in provider ids (custom node ids are
// resolved per-query against providerNodes in providerLabelFor).
const BUILT_IN_PROVIDER_NAMES = new Map(
  Object.values(AI_PROVIDERS).filter((p) => p.name).map((p) => [p.id, p.name])
);

export function getRequestLogMaxRecords() {
  const parsed = Number.parseInt(process.env.REQUEST_LOG_MAX_RECORDS || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_REQUEST_LOG_MAX_RECORDS;
}

/**
 * Scrub secrets and control characters, then clamp the text length.
 * Pure + fail-closed: on any scrubber error nothing is returned.
 */
export function sanitizeLogText(value, { secrets = [], maxLen = MAX_ERROR_BODY_CHARS } = {}) {
  if (value == null) return null;
  let text;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (!text) return null;
  try {
    text = redactText(text, secrets);
  } catch {
    return "[REDACTED]";
  }
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
  if (!text) return null;
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

/** Canonicalize a provider usage object into the stored token shape (or null). */
export function normalizeRequestLogTokens(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  try {
    const canonical = canonicalizeUsage(usage);
    if (!canonical || !hasValidUsage(canonical)) return null;
    return {
      prompt_tokens: canonical.prompt_tokens || 0,
      completion_tokens: canonical.completion_tokens || 0,
      cached_tokens: canonical.cached_tokens || 0,
      cache_creation_input_tokens: canonical.cache_creation_input_tokens || 0,
      ...(canonical.reasoning_tokens ? { reasoning_tokens: canonical.reasoning_tokens } : {}),
      total_tokens: canonical.total_tokens || 0,
    };
  } catch {
    return null;
  }
}

function cleanAttempts(attempts, secrets) {
  if (!Array.isArray(attempts)) return [];
  return attempts.slice(0, 50).map((a) => {
    if (!a || typeof a !== "object") return null;
    const out = {
      provider: a.provider || null,
      model: a.model || null,
      account: a.account || null,
      connectionId: a.connectionId || null,
      status: Number.isFinite(Number(a.status)) ? Number(a.status) : null,
      ms: Number.isFinite(Number(a.ms)) ? Number(a.ms) : null,
      error: sanitizeLogText(a.error, { secrets, maxLen: MAX_ATTEMPT_ERROR_CHARS }),
    };
    if (a.ttftMs != null && Number.isFinite(Number(a.ttftMs))) out.ttftMs = Number(a.ttftMs);
    if (a.upstreamRequestId) out.upstreamRequestId = String(a.upstreamRequestId).slice(0, 200);
    if (a.retryAfter != null && a.retryAfter !== "") out.retryAfter = String(a.retryAfter).slice(0, 80);
    if (a.usageSource) out.usageSource = String(a.usageSource).slice(0, 20);
    if (a.errorKind) out.errorKind = String(a.errorKind).slice(0, 20);
    return out;
  }).filter(Boolean);
}

function clip(value, max = MAX_FILTER_VALUE_LEN) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * Insert or update one request-log row. Also enforces the retention cap.
 * @param {object} entry
 * @param {{ maxRecords?: number, secrets?: string[] }} [options]
 */
export async function saveRequestLog(entry, options = {}) {
  if (!entry || typeof entry !== "object") return;
  const db = await getAdapter();
  const id = clip(entry.id, 120);
  if (!id) throw new Error("requestLog entry requires an id");

  const timestamp = entry.timestamp || new Date().toISOString();
  const tokens = normalizeRequestLogTokens(entry.tokens);
  let cost = Number.isFinite(Number(entry.cost)) && entry.cost !== null && entry.cost !== undefined
    ? Number(entry.cost)
    : null;
  if (cost == null) {
    cost = tokens && entry.provider && entry.model
      ? await calculateCost(entry.provider, entry.model, tokens)
      : 0;
  }

  const secrets = options.secrets || [];
  const attempts = cleanAttempts(entry.attempts, secrets);
  const errorBody = sanitizeLogText(entry.errorBody, { secrets, maxLen: MAX_ERROR_BODY_CHARS });
  const attemptCount = Math.max(attempts.length, Number(entry.attemptCount) || 0);

  const row = {
    id,
    timestamp,
    endpoint: clip(entry.endpoint),
    method: clip(entry.method, 16),
    stream: entry.stream ? 1 : 0,
    requestedModel: clip(entry.requestedModel, 300),
    apiKeyId: clip(entry.apiKeyId, 120),
    apiKeyName: clip(entry.apiKeyName),
    apiKeyRef: clip(entry.apiKeyRef, 240),
    apiKeyMasked: clip(entry.apiKeyMasked, 120),
    clientIp: clip(entry.clientIp, 64),
    clientApp: clip(entry.clientApp, 120),
    clientUserAgent: clip(entry.clientUserAgent, 512),
    clientHash: clip(entry.clientHash, 32),
    provider: clip(entry.provider, 120),
    connectionId: clip(entry.connectionId, 120),
    accountName: clip(entry.accountName),
    model: clip(entry.model, 300),
    status: Number.isFinite(Number(entry.status)) ? Number(entry.status) : null,
    errorKind: clip(entry.errorKind, 24),
    durationMs: Number.isFinite(Number(entry.durationMs)) ? Math.max(0, Math.round(Number(entry.durationMs))) : 0,
    ttftMs: entry.ttftMs != null && Number.isFinite(Number(entry.ttftMs)) ? Math.max(0, Math.round(Number(entry.ttftMs))) : null,
    tokensPrompt: tokens?.prompt_tokens || 0,
    tokensCompletion: tokens?.completion_tokens || 0,
    cacheReadTokens: tokens?.cached_tokens || 0,
    cacheWriteTokens: tokens?.cache_creation_input_tokens || 0,
    reasoningTokens: tokens?.reasoning_tokens || 0,
    cost: cost || 0,
    usageSource: ["provider", "missing", "none"].includes(entry.usageSource) ? entry.usageSource : "none",
    upstreamRequestId: clip(entry.upstreamRequestId, 200),
    retryAfter: entry.retryAfter != null ? clip(entry.retryAfter, 80) : null,
    errorBody,
    attempts: stringifyJson(attempts),
    attemptCount,
  };

  const columns = Object.keys(row);
  const placeholders = columns.map(() => "?").join(", ");
  const updates = columns.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ");
  const maxRecords = options.maxRecords || getRequestLogMaxRecords();

  db.transaction(() => {
    db.run(
      `INSERT INTO requestLog(${columns.join(", ")}) VALUES(${placeholders})
       ON CONFLICT(id) DO UPDATE SET ${updates}`,
      columns.map((c) => row[c])
    );
    const count = db.get(`SELECT COUNT(*) AS c FROM requestLog`)?.c || 0;
    if (count > maxRecords) {
      db.run(
        `DELETE FROM requestLog WHERE id IN (
           SELECT id FROM requestLog ORDER BY timestamp ASC, rowid ASC LIMIT ?
         )`,
        [count - maxRecords]
      );
    }
  });
}

function normalizeFilters(raw = {}) {
  const period = PERIODS.has(raw.period) ? raw.period : "24h";
  const status = STATUS_FILTERS.has(raw.status) ? raw.status : "all";
  const page = Math.max(1, Number.parseInt(raw.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, Number.parseInt(raw.pageSize, 10) || 20));
  return {
    period,
    status,
    key: clip(raw.key),
    provider: clip(raw.provider),
    account: clip(raw.account),
    model: clip(raw.model),
    noUsage: raw.noUsage === true || raw.noUsage === "1" || raw.noUsage === "true",
    fallback: raw.fallback === true || raw.fallback === "1" || raw.fallback === "true",
    q: clip(raw.q),
    page,
    pageSize,
  };
}

function buildWhere(filters, now) {
  const conds = [];
  const params = [];

  if (filters.period !== "all") {
    const cutoff = new Date(now - PERIOD_MS[filters.period]).toISOString();
    conds.push("timestamp >= ?");
    params.push(cutoff);
  }
  if (filters.status === "5xx") conds.push("status >= 500");
  else if (filters.status === "4xx") conds.push("status >= 400 AND status < 500 AND status <> 499");
  else if (filters.status === "2xx") conds.push("status >= 200 AND status < 300");
  else if (filters.status === "errors") conds.push("((status >= 400 AND status < 500 AND status <> 499) OR status >= 500)");

  if (filters.key) {
    conds.push("apiKeyRef = ?");
    params.push(filters.key);
  }
  if (filters.provider) {
    conds.push("provider = ?");
    params.push(filters.provider);
  }
  if (filters.account) {
    conds.push("connectionId = ?");
    params.push(filters.account);
  }
  if (filters.model) {
    conds.push("model = ?");
    params.push(filters.model);
  }
  if (filters.noUsage) conds.push("usageSource = 'missing'");
  if (filters.fallback) conds.push("attemptCount > 1");

  if (filters.q) {
    const like = `%${filters.q.toLowerCase()}%`;
    conds.push(`LOWER(
      COALESCE(id, '') || ' ' || COALESCE(apiKeyName, '') || ' ' || COALESCE(apiKeyMasked, '') || ' ' ||
      COALESCE(provider, '') || ' ' || COALESCE(accountName, '') || ' ' || COALESCE(model, '') || ' ' ||
      COALESCE(requestedModel, '') || ' ' || COALESCE(clientApp, '') || ' ' || COALESCE(clientIp, '') || ' ' ||
      COALESCE(upstreamRequestId, '') || ' ' || COALESCE(errorBody, '') || ' ' || CAST(COALESCE(status, '') AS TEXT)
    ) LIKE ?`);
    params.push(like);
  }

  return { where: conds.length ? `WHERE ${conds.join(" AND ")}` : "", params };
}

function statusClassSql(alias) {
  return `CASE
    WHEN ${alias} >= 200 AND ${alias} < 300 THEN 'ok'
    WHEN ${alias} = 499 THEN 'ab'
    WHEN ${alias} >= 400 AND ${alias} < 500 THEN 'e4'
    ELSE 'e5'
  END`;
}

function formatRow(r) {
  const hasTokens = (r.tokensPrompt || 0) + (r.tokensCompletion || 0) + (r.cacheReadTokens || 0) +
    (r.cacheWriteTokens || 0) + (r.reasoningTokens || 0) > 0;
  return {
    id: r.id,
    timestamp: r.timestamp,
    endpoint: r.endpoint,
    method: r.method || "POST",
    stream: !!r.stream,
    requestedModel: r.requestedModel || null,
    apiKey: r.apiKeyName || r.apiKeyMasked || "Local (No API Key)",
    apiKeyRef: r.apiKeyRef || "none",
    apiKeyName: r.apiKeyName || null,
    apiKeyMasked: r.apiKeyMasked || null,
    client: {
      app: r.clientApp || null,
      ip: r.clientIp || null,
      userAgent: r.clientUserAgent || null,
    },
    provider: r.provider || null,
    account: r.accountName || (r.connectionId ? String(r.connectionId).slice(0, 8) : "—"),
    accountName: r.accountName || null,
    connectionId: r.connectionId || null,
    model: r.model || null,
    status: Number(r.status) || 0,
    errorKind: r.errorKind || null,
    ttft: r.ttftMs,
    durationMs: r.durationMs || 0,
    usageSource: r.usageSource || "none",
    tokens: hasTokens ? {
      prompt: r.tokensPrompt || 0,
      out: r.tokensCompletion || 0,
      cacheRead: r.cacheReadTokens || 0,
      cacheWrite: r.cacheWriteTokens || 0,
      reasoning: r.reasoningTokens || 0,
    } : null,
    cost: r.cost || 0,
    attempts: parseJson(r.attempts, []) || [],
    upstreamRequestId: r.upstreamRequestId || null,
    errorBody: r.errorBody || null,
    retryAfter: r.retryAfter || null,
  };
}

/**
 * Resolve a human display name for a stored provider id.
 * - Custom compatible/embedding nodes (ids like `anthropic-compatible-<uuid>`):
 *   use the node's own name from the providerNodes table.
 * - Built-in providers: use the registry display name.
 * Falls back to the raw id when nothing is found.
 * @param {string} providerId
 * @param {Map<string, {name: string|null, type: string|null}>} [nodeById]
 */
function providerLabelFor(providerId, nodeById) {
  if (!providerId) return null;
  if (providerId.startsWith(OPENAI_COMPATIBLE_PREFIX)
    || providerId.startsWith(ANTHROPIC_COMPATIBLE_PREFIX)
    || providerId.startsWith(CUSTOM_EMBEDDING_PREFIX)) {
    return nodeById?.get(providerId)?.name || providerId;
  }
  return BUILT_IN_PROVIDER_NAMES.get(providerId) || providerId;
}

/**
 * Map every distinct stored provider id in the log to its human label.
 * @param {object} db
 * @param {Map<string, {name: string|null, type: string|null}>} [nodeById]
 */
export function buildProviderLabels(db, nodeById) {
  let distinct;
  try {
    distinct = db.all(`SELECT DISTINCT provider FROM requestLog WHERE provider IS NOT NULL`);
  } catch {
    return {};
  }
  const labels = {};
  for (const r of distinct) {
    const label = providerLabelFor(r.provider, nodeById);
    if (label && label !== r.provider) labels[r.provider] = label;
  }
  return labels;
}

function getOptions(db, nodeById) {
  const safeDistinct = (sql, params = []) => {
    try { return db.all(sql, params); } catch { return []; }
  };
  const keyRows = safeDistinct(
    `SELECT apiKeyRef, MAX(apiKeyName) AS apiKeyName, MAX(apiKeyMasked) AS apiKeyMasked
     FROM requestLog WHERE apiKeyRef IS NOT NULL GROUP BY apiKeyRef ORDER BY apiKeyName ASC LIMIT 500`
  );
  const accountRows = safeDistinct(
    `SELECT connectionId, MAX(provider) AS provider, MAX(accountName) AS accountName
     FROM requestLog WHERE connectionId IS NOT NULL GROUP BY connectionId ORDER BY provider ASC, accountName ASC LIMIT 500`
  );
  return {
    keys: keyRows.map((k) => ({
      value: k.apiKeyRef,
      label: k.apiKeyName || k.apiKeyMasked || "Local (No API Key)",
      sub: k.apiKeyMasked || null,
    })),
    providers: safeDistinct(`SELECT DISTINCT provider FROM requestLog WHERE provider IS NOT NULL ORDER BY provider ASC LIMIT 500`).map((r) => ({
      value: r.provider,
      label: providerLabelFor(r.provider, nodeById),
    })),
    accounts: accountRows.map((a) => ({
      value: a.connectionId,
      label: `${providerLabelFor(a.provider, nodeById) || "unknown"} · ${a.accountName || String(a.connectionId).slice(0, 8)}`,
    })),
    models: safeDistinct(`SELECT DISTINCT model FROM requestLog WHERE model IS NOT NULL ORDER BY model ASC LIMIT 500`).map((r) => r.model),
  };
}

/**
 * Query filtered request logs plus dashboard aggregates/options.
 * @param {object} rawFilters
 * @param {{ now?: number }} [options]
 */
export async function queryRequestLogs(rawFilters = {}, options = {}) {
  const db = await getAdapter();
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const filters = normalizeFilters(rawFilters);
  const { where, params } = buildWhere(filters, now);

  // Resolve custom node names (compatible/embedding nodes store ids like
  // `anthropic-compatible-<uuid>` in the log; the node table has the display name).
  let nodeById;
  try {
    const nodes = db.all(`SELECT id, type, name FROM providerNodes`);
    nodeById = new Map(nodes.map((n) => [n.id, n]));
  } catch {
    nodeById = new Map();
  }

  const totalItems = db.get(`SELECT COUNT(*) AS c FROM requestLog ${where}`, params)?.c || 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / filters.pageSize));
  const page = Math.min(filters.page, totalPages);
  const offset = (page - 1) * filters.pageSize;

  const rows = db.all(
    `SELECT * FROM requestLog ${where} ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?`,
    [...params, filters.pageSize, offset]
  ).map((r) => {
    const row = formatRow(r);
    row.providerLabel = providerLabelFor(r.provider, nodeById);
    return row;
  });

  const agg = db.get(
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN status >= 200 AND status < 300 THEN 1 ELSE 0 END), 0) AS ok,
       COALESCE(SUM(CASE WHEN status >= 400 AND status < 500 AND status <> 499 THEN 1 ELSE 0 END), 0) AS e4,
       COALESCE(SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END), 0) AS e5,
       COALESCE(SUM(CASE WHEN status = 499 THEN 1 ELSE 0 END), 0) AS ab,
       COALESCE(SUM(CASE WHEN usageSource = 'missing' THEN 1 ELSE 0 END), 0) AS missing,
       COALESCE(SUM(tokensPrompt), 0) AS prompt,
       COALESCE(SUM(tokensCompletion), 0) AS out,
       COALESCE(SUM(cacheReadTokens), 0) AS cacheRead,
       COALESCE(SUM(cacheWriteTokens), 0) AS cacheWrite,
       COALESCE(SUM(reasoningTokens), 0) AS reasoning,
       COALESCE(SUM(cost), 0) AS cost
     FROM requestLog ${where}`,
    params
  ) || {};
  const errors = (agg.e4 || 0) + (agg.e5 || 0);
  const summary = {
    total: agg.total || 0,
    ok: agg.ok || 0,
    e4: agg.e4 || 0,
    e5: agg.e5 || 0,
    aborted: agg.ab || 0,
    errors,
    errRate: agg.total ? (errors / agg.total) * 100 : 0,
    prompt: agg.prompt || 0,
    out: agg.out || 0,
    cacheRead: agg.cacheRead || 0,
    cacheWrite: agg.cacheWrite || 0,
    reasoning: agg.reasoning || 0,
    cacheShare: agg.prompt ? (agg.cacheRead / agg.prompt) * 100 : 0,
    cost: agg.cost || 0,
    missing: agg.missing || 0,
  };

  // Timeline: 40 buckets over the selected period (for "all", earliest row → now).
  let start;
  let span;
  if (filters.period === "all") {
    const earliest = db.get(`SELECT MIN(timestamp) AS t FROM requestLog ${where}`, params)?.t;
    const earliestMs = earliest ? new Date(earliest).getTime() : NaN;
    start = Number.isFinite(earliestMs) ? Math.min(earliestMs, now - 3600 * 1000) : now - PERIOD_MS["7d"];
    span = Math.max(now - start, 1000);
  } else {
    span = PERIOD_MS[filters.period];
    start = now - span;
  }
  const step = span / TIMELINE_BUCKETS;
  const buckets = Array.from({ length: TIMELINE_BUCKETS }, (_, i) => {
    const t = start + i * step;
    const d = new Date(t);
    return {
      t,
      label: d.toLocaleString(),
      short: span > PERIOD_MS["24h"]
        ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
        : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
      ok: 0, e4: 0, e5: 0, ab: 0,
    };
  });
  const tsRows = db.all(`SELECT timestamp, status FROM requestLog ${where}`, params);
  for (const r of tsRows) {
    const t = new Date(r.timestamp).getTime();
    if (!Number.isFinite(t)) continue;
    const idx = Math.min(TIMELINE_BUCKETS - 1, Math.max(0, Math.floor((t - start) / step)));
    const status = Number(r.status) || 0;
    const key = status >= 200 && status < 300 ? "ok" : status === 499 ? "ab" : status >= 400 && status < 500 ? "e4" : "e5";
    buckets[idx][key]++;
  }

  const cls = statusClassSql("status");
  const breakdownRows = db.all(
    `SELECT provider, connectionId, accountName,
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status >= 400 AND status < 500 AND status <> 499 THEN 1 ELSE 0 END), 0) AS e4,
            COALESCE(SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END), 0) AS e5
     FROM requestLog ${where}
     GROUP BY provider, connectionId, accountName
     HAVING COUNT(*) > 0 AND SUM(CASE WHEN (${cls}) IN ('e4','e5') THEN 1 ELSE 0 END) > 0
     ORDER BY (SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END) + SUM(CASE WHEN status >= 400 AND status < 500 AND status <> 499 THEN 1 ELSE 0 END)) DESC
     LIMIT 6`,
    params
  );
  const errorBreakdown = breakdownRows.map((r) => {
    const account = r.accountName || (r.connectionId ? String(r.connectionId).slice(0, 8) : "—");
    const label = `${providerLabelFor(r.provider, nodeById) || "unknown"} · ${account}`;
    return {
      key: label,
      label,
      total: r.total || 0,
      e4: r.e4 || 0,
      e5: r.e5 || 0,
    };
  });

  return {
    rows,
    pagination: { page, pageSize: filters.pageSize, totalItems, totalPages },
    summary,
    timeline: buckets,
    errorBreakdown,
    options: getOptions(db, nodeById),
    filters,
  };
}

/** Fetch a single log row by id (used by tests/links). */
export async function getRequestLogById(id) {
  if (!id) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM requestLog WHERE id = ?`, [String(id)]);
  return row ? formatRow(row) : null;
}
