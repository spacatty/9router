// Per-API-key usage + client identity queries (who is using which key).
// Reads usageHistory's client columns (migration 002). Full API key values never leave
// this module: callers get a stable `keyRef` (key id / masked key) and a masked display.
import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";
import { maskApiKey } from "./usageRepo.js";

// A client/IP first seen for a key within this window is flagged NEW, provided the key
// itself (and client capture) predate the window — otherwise everything would be "new".
export const NEW_CLIENT_WINDOW_MS = 48 * 3600 * 1000;

export const PERIOD_MS = { "24h": 86400000, "7d": 604800000, "30d": 2592000000, "60d": 5184000000 };
export const NO_KEY_REF = "none";

const MAX_CLIENTS = 200;
const MAX_IPS = 200;

function periodCutoff(period) {
  const ms = PERIOD_MS[period];
  return ms ? new Date(Date.now() - ms).toISOString() : null;
}

async function loadKeyIndex(db) {
  let rows = [];
  try { rows = db.all(`SELECT id, key, name, createdAt, isActive FROM apiKeys`); } catch { rows = []; }
  const byValue = new Map();
  for (const r of rows) if (r.key) byValue.set(String(r.key).trim(), r);
  return byValue;
}

// keyRef: "id:<apiKeys.id>" for known keys, "masked:<mask>" for keys no longer in the
// apiKeys table (deleted / imported), "none" for requests made without a key.
function describeKey(apiKeyValue, keyIndex) {
  if (!apiKeyValue) {
    return { keyRef: NO_KEY_REF, keyId: null, keyName: "Local (No API Key)", apiKeyMasked: null, keyCreatedAt: null, keyActive: null, keyKnown: false };
  }
  const known = keyIndex.get(String(apiKeyValue).trim());
  const masked = maskApiKey(apiKeyValue);
  if (known) {
    return { keyRef: `id:${known.id}`, keyId: known.id, keyName: known.name || masked, apiKeyMasked: masked, keyCreatedAt: known.createdAt || null, keyActive: known.isActive === 1 || known.isActive === true, keyKnown: true };
  }
  return { keyRef: `masked:${masked}`, keyId: null, keyName: `${masked} (deleted key)`, apiKeyMasked: masked, keyCreatedAt: null, keyActive: null, keyKnown: false };
}

/**
 * Resolve a browser-supplied keyRef to the stored apiKey value(s). Returns
 * { values: [string|null] } or null when the ref matches nothing. Never trusts the ref
 * as a raw key — it is only compared against values already in the DB.
 */
export async function resolveKeyRef(keyRef) {
  if (typeof keyRef !== "string" || !keyRef || keyRef.length > 200) return null;
  const db = await getAdapter();
  if (keyRef === NO_KEY_REF) return { values: [null] };
  if (keyRef.startsWith("id:")) {
    const row = db.get(`SELECT key FROM apiKeys WHERE id = ?`, [keyRef.slice(3)]);
    return row?.key ? { values: [row.key] } : null;
  }
  if (keyRef.startsWith("masked:")) {
    const mask = keyRef.slice(7);
    const distinct = db.all(`SELECT DISTINCT apiKey FROM usageHistory WHERE apiKey IS NOT NULL`);
    const values = distinct.map((r) => r.apiKey).filter((v) => maskApiKey(v) === mask);
    return values.length ? { values } : null;
  }
  return null;
}

function keyWhere(values, params) {
  const conds = [];
  for (const v of values) {
    if (v === null) conds.push("apiKey IS NULL");
    else { conds.push("apiKey = ?"); params.push(v); }
  }
  return conds.length ? `(${conds.join(" OR ")})` : "0";
}

// Earliest row carrying client identity: before capture existed nothing can be "new".
function captureStartMs(db) {
  try {
    const row = db.get(`SELECT MIN(timestamp) AS t FROM usageHistory WHERE clientHash IS NOT NULL`);
    return row?.t ? new Date(row.t).getTime() : null;
  } catch {
    return null;
  }
}

/**
 * Decide whether NEW flags are meaningful for a key at `now`:
 *  - client capture must have been running longer than the window (baseline exists)
 *  - the key must be older than the window (createdAt, else its first recorded use)
 */
export function newFlagContext({ now = Date.now(), keyCreatedAt, keyFirstUse, captureStart, windowMs = NEW_CLIENT_WINDOW_MS }) {
  const cutoff = now - windowMs;
  const keyStart = keyCreatedAt ? new Date(keyCreatedAt).getTime() : (keyFirstUse ? new Date(keyFirstUse).getTime() : null);
  const keyOldEnough = keyStart != null && Number.isFinite(keyStart) && keyStart < cutoff;
  const baselineReady = captureStart != null && captureStart < cutoff;
  return { enabled: keyOldEnough && baselineReady, cutoff, keyOldEnough, baselineReady };
}

export function isNewSince(firstSeen, ctx) {
  if (!ctx?.enabled || !firstSeen) return false;
  return new Date(firstSeen).getTime() >= ctx.cutoff;
}

/**
 * Per-key totals for a period.
 * @returns {Promise<{period, newWindowHours, keys: object[]}>}
 */
export async function getApiKeyUsageSummary(period = "7d") {
  const db = await getAdapter();
  const keyIndex = await loadKeyIndex(db);
  const cutoff = periodCutoff(period);
  const params = [];
  const where = cutoff ? (params.push(cutoff), "WHERE timestamp >= ?") : "";

  const rows = db.all(
    `SELECT apiKey, COUNT(*) AS requests, SUM(promptTokens) AS promptTokens, SUM(completionTokens) AS completionTokens,
            SUM(cost) AS cost, MAX(timestamp) AS lastUsed, MIN(timestamp) AS firstInPeriod,
            COUNT(DISTINCT clientIp) AS distinctIps, COUNT(DISTINCT clientHash) AS distinctClients
     FROM usageHistory ${where} GROUP BY apiKey ORDER BY requests DESC`,
    params
  );

  const captureStart = captureStartMs(db);
  const now = Date.now();
  const newCutoffIso = new Date(now - NEW_CLIENT_WINDOW_MS).toISOString();

  // Lifetime first-use per key + per-key first-seen of each client/IP — new = first seen in window.
  const firstUse = new Map(db.all(`SELECT apiKey, MIN(timestamp) AS t FROM usageHistory GROUP BY apiKey`).map((r) => [r.apiKey, r.t]));
  const newClients = new Map(db.all(
    `SELECT apiKey, COUNT(*) AS n FROM (SELECT apiKey, clientHash, MIN(timestamp) AS fs FROM usageHistory WHERE clientHash IS NOT NULL GROUP BY apiKey, clientHash) WHERE fs >= ? GROUP BY apiKey`,
    [newCutoffIso]
  ).map((r) => [r.apiKey, r.n]));
  const newIps = new Map(db.all(
    `SELECT apiKey, COUNT(*) AS n FROM (SELECT apiKey, clientIp, MIN(timestamp) AS fs FROM usageHistory WHERE clientIp IS NOT NULL GROUP BY apiKey, clientIp) WHERE fs >= ? GROUP BY apiKey`,
    [newCutoffIso]
  ).map((r) => [r.apiKey, r.n]));

  const keys = rows.map((r) => {
    const k = describeKey(r.apiKey, keyIndex);
    const ctx = newFlagContext({ now, keyCreatedAt: k.keyCreatedAt, keyFirstUse: firstUse.get(r.apiKey), captureStart });
    return {
      ...k,
      requests: r.requests || 0,
      promptTokens: r.promptTokens || 0,
      completionTokens: r.completionTokens || 0,
      totalTokens: (r.promptTokens || 0) + (r.completionTokens || 0),
      cost: r.cost || 0,
      lastUsed: r.lastUsed,
      firstUsed: firstUse.get(r.apiKey) || r.firstInPeriod,
      distinctIps: r.distinctIps || 0,
      distinctClients: r.distinctClients || 0,
      newClients: ctx.enabled ? (newClients.get(r.apiKey) || 0) : 0,
      newIps: ctx.enabled ? (newIps.get(r.apiKey) || 0) : 0,
      newFlagsEnabled: ctx.enabled,
    };
  });

  // Keys that exist but saw no traffic in the period still deserve a row.
  for (const [, row] of keyIndex) {
    if (keys.some((k) => k.keyId === row.id)) continue;
    const k = describeKey(row.key, keyIndex);
    keys.push({ ...k, requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0, lastUsed: null, firstUsed: firstUse.get(row.key) || null, distinctIps: 0, distinctClients: 0, newClients: 0, newIps: 0, newFlagsEnabled: false });
  }

  return {
    period,
    newWindowHours: NEW_CLIENT_WINDOW_MS / 3600000,
    captureStartedAt: captureStart ? new Date(captureStart).toISOString() : null,
    keys,
  };
}

function summarizeInfo(info) {
  const sdk = info?.sdk || {};
  return {
    app: info?.app || null,
    os: sdk.os || null,
    arch: sdk.arch || null,
    sdkLang: sdk.lang || null,
    sdkRuntime: sdk.runtime ? `${sdk.runtime}${sdk.runtimeVersion ? ` ${sdk.runtimeVersion}` : ""}` : null,
    sdkVersion: sdk.packageVersion || null,
    deviceId: info?.deviceId ? String(info.deviceId).slice(0, 16) : null,
    sessionId: info?.sessionId ? String(info.sessionId).slice(0, 64) : null,
    ipSource: info?.ipSource || null,
  };
}

/**
 * Clients and IPs seen for one key.
 */
export async function getApiKeyClients(keyRef, period = "all") {
  const resolved = await resolveKeyRef(keyRef);
  if (!resolved) return null;
  const db = await getAdapter();
  const keyIndex = await loadKeyIndex(db);
  const key = describeKey(resolved.values[0], keyIndex);

  const kp = [];
  const kw = keyWhere(resolved.values, kp);
  const cutoff = periodCutoff(period);

  // first-seen is lifetime (so "new" is honest); counts/last-seen honor the period.
  const clientRows = db.all(
    `SELECT clientHash, MIN(timestamp) AS firstSeen, MAX(timestamp) AS lastSeen, COUNT(*) AS lifetimeRequests,
            SUM(CASE WHEN ? IS NULL OR timestamp >= ? THEN 1 ELSE 0 END) AS requests,
            SUM(CASE WHEN ? IS NULL OR timestamp >= ? THEN promptTokens + completionTokens ELSE 0 END) AS tokens,
            SUM(CASE WHEN ? IS NULL OR timestamp >= ? THEN cost ELSE 0 END) AS cost,
            COUNT(DISTINCT clientIp) AS distinctIps, MAX(id) AS lastId
     FROM usageHistory WHERE ${kw} GROUP BY clientHash ORDER BY lastSeen DESC LIMIT ${MAX_CLIENTS}`,
    [cutoff, cutoff, cutoff, cutoff, cutoff, cutoff, ...kp]
  );

  const firstUse = db.get(`SELECT MIN(timestamp) AS t FROM usageHistory WHERE ${kw}`, kp)?.t || null;
  const ctx = newFlagContext({ keyCreatedAt: key.keyCreatedAt, keyFirstUse: firstUse, captureStart: captureStartMs(db) });

  const clients = clientRows.map((r) => {
    const last = db.get(`SELECT clientIp, clientUa, clientInfo FROM usageHistory WHERE id = ?`, [r.lastId]) || {};
    const info = parseJson(last.clientInfo, {}) || {};
    return {
      clientHash: r.clientHash || null, // null = rows recorded before client capture existed
      ip: last.clientIp || null,
      userAgent: last.clientUa || null,
      ...summarizeInfo(info),
      firstSeen: r.firstSeen,
      lastSeen: r.lastSeen,
      requests: r.requests || 0,
      lifetimeRequests: r.lifetimeRequests || 0,
      tokens: r.tokens || 0,
      cost: r.cost || 0,
      distinctIps: r.distinctIps || 0,
      isNew: r.clientHash ? isNewSince(r.firstSeen, ctx) : false,
    };
  }).filter((c) => c.requests > 0 || !cutoff);

  const ipRows = db.all(
    `SELECT clientIp, MIN(timestamp) AS firstSeen, MAX(timestamp) AS lastSeen, COUNT(*) AS requests, COUNT(DISTINCT clientHash) AS clients
     FROM usageHistory WHERE ${kw} AND clientIp IS NOT NULL GROUP BY clientIp ORDER BY lastSeen DESC LIMIT ${MAX_IPS}`,
    kp
  );
  const ips = ipRows.map((r) => ({
    ip: r.clientIp, firstSeen: r.firstSeen, lastSeen: r.lastSeen, requests: r.requests || 0, clients: r.clients || 0,
    isNew: isNewSince(r.firstSeen, ctx),
  }));

  return {
    key,
    period,
    newWindowHours: NEW_CLIENT_WINDOW_MS / 3600000,
    newFlags: { enabled: ctx.enabled, keyOldEnough: ctx.keyOldEnough, baselineReady: ctx.baselineReady },
    clients,
    ips,
  };
}

/**
 * Recent usage rows, filterable by key / IP / client hash, paginated (newest first).
 */
export async function getUsageRequests({ keyRef = null, ip = null, clientHash = null, period = null, page = 1, pageSize = 50 } = {}) {
  const db = await getAdapter();
  const keyIndex = await loadKeyIndex(db);
  const conds = [];
  const params = [];

  if (keyRef) {
    const resolved = await resolveKeyRef(keyRef);
    if (!resolved) return { requests: [], pagination: { page, pageSize, totalItems: 0, totalPages: 0 } };
    conds.push(keyWhere(resolved.values, params));
  }
  if (ip) { conds.push("clientIp = ?"); params.push(ip); }
  if (clientHash) { conds.push("clientHash = ?"); params.push(clientHash); }
  const cutoff = periodCutoff(period);
  if (cutoff) { conds.push("timestamp >= ?"); params.push(cutoff); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

  const totalItems = db.get(`SELECT COUNT(*) AS c FROM usageHistory ${where}`, params)?.c || 0;
  const offset = (page - 1) * pageSize;
  const rows = db.all(
    `SELECT id, timestamp, provider, model, apiKey, endpoint, promptTokens, completionTokens, cost, status, clientIp, clientFwd, clientHash, clientUa, clientInfo
     FROM usageHistory ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  // NEW flag per row: was this client first seen for its key inside the window?
  const captureStart = captureStartMs(db);
  const ctxCache = new Map();
  const firstSeenCache = new Map();
  const ctxFor = (apiKey) => {
    if (!ctxCache.has(apiKey)) {
      const k = describeKey(apiKey, keyIndex);
      const first = db.get(`SELECT MIN(timestamp) AS t FROM usageHistory WHERE ${apiKey === null ? "apiKey IS NULL" : "apiKey = ?"}`, apiKey === null ? [] : [apiKey])?.t;
      ctxCache.set(apiKey, newFlagContext({ keyCreatedAt: k.keyCreatedAt, keyFirstUse: first, captureStart }));
    }
    return ctxCache.get(apiKey);
  };
  const firstSeenFor = (apiKey, hash) => {
    const ck = `${apiKey}\u0000${hash}`;
    if (!firstSeenCache.has(ck)) {
      const sql = `SELECT MIN(timestamp) AS t FROM usageHistory WHERE ${apiKey === null ? "apiKey IS NULL" : "apiKey = ?"} AND clientHash = ?`;
      firstSeenCache.set(ck, db.get(sql, apiKey === null ? [hash] : [apiKey, hash])?.t || null);
    }
    return firstSeenCache.get(ck);
  };

  const requests = rows.map((r) => {
    const k = describeKey(r.apiKey, keyIndex);
    const info = parseJson(r.clientInfo, {}) || {};
    return {
      id: r.id,
      timestamp: r.timestamp,
      provider: r.provider,
      model: r.model,
      endpoint: r.endpoint,
      status: r.status,
      promptTokens: r.promptTokens || 0,
      completionTokens: r.completionTokens || 0,
      cost: r.cost || 0,
      keyRef: k.keyRef,
      keyName: k.keyName,
      apiKeyMasked: k.apiKeyMasked,
      ip: r.clientIp || null,
      forwarded: parseJson(r.clientFwd, null),
      clientHash: r.clientHash || null,
      userAgent: r.clientUa || null,
      ...summarizeInfo(info),
      anthropicBeta: info.anthropicBeta || null,
      isNewClient: r.clientHash ? isNewSince(firstSeenFor(r.apiKey ?? null, r.clientHash), ctxFor(r.apiKey ?? null)) : false,
    };
  });

  return { requests, pagination: { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) } };
}
