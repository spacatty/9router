// Per-request log context.
//
// Created at the API boundary (handleChat) and passed down into the chat core.
// One context = one client request row; each upstream attempt (account fallback,
// combo member, capacity adapter) is recorded inside `attempts`. Writes are
// serialized per context so the final streaming update can never be overwritten
// by an earlier in-flight save.
import crypto from "node:crypto";
import { saveRequestLog, normalizeRequestLogTokens } from "@/lib/db/repos/requestLogRepo.js";
import { getApiKeyByKey } from "@/lib/db/repos/apiKeysRepo.js";
import { maskApiKey } from "@/lib/db/repos/usageRepo.js";

const ALLOWED_META_KEYS = [
  "endpoint", "method", "stream", "requestedModel", "timestamp",
  "provider", "connectionId", "accountName", "model",
];

function attemptAccountName(credentials, connectionId) {
  return credentials?.connectionName
    || credentials?.name
    || credentials?.email
    || credentials?.displayName
    || (connectionId ? String(connectionId).slice(0, 8) : "—");
}

function safeErrorText(error) {
  if (!error) return null;
  if (typeof error === "string") return error;
  return error.message || String(error);
}

function responseHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  return headers[lower] ?? headers[name] ?? null;
}

export function createRequestLogContext({ request = null, clientRawRequest = null } = {}) {
  const startedAt = Date.now();
  const entry = {
    id: `req_${startedAt.toString(36)}_${crypto.randomBytes(4).toString("hex")}`,
    timestamp: new Date(startedAt).toISOString(),
    endpoint: clientRawRequest?.endpoint || null,
    method: request?.method || "POST",
    stream: false,
    requestedModel: null,
    apiKeyId: null,
    apiKeyName: null,
    apiKeyRef: "none",
    apiKeyMasked: null,
    clientIp: null,
    clientApp: null,
    clientUserAgent: null,
    clientHash: null,
    provider: null,
    connectionId: null,
    accountName: null,
    model: null,
    status: null,
    errorKind: null,
    durationMs: 0,
    ttftMs: null,
    tokens: null,
    cost: null,
    usageSource: "none",
    upstreamRequestId: null,
    retryAfter: null,
    errorBody: null,
    attempts: [],
    attemptCount: 0,
  };

  if (!entry.endpoint && request?.url) {
    try { entry.endpoint = new URL(request.url).pathname; } catch { /* keep null */ }
  }

  const secrets = new Set();
  let writeChain = Promise.resolve();
  let finished = false;

  function snapshot() {
    return {
      ...entry,
      // Only plain data reaches the repo; secrets are never part of `entry`.
      attempts: entry.attempts.map((a) => ({
        provider: a.provider,
        model: a.model,
        account: a.account,
        connectionId: a.connectionId,
        status: a.status,
        ms: a.ms,
        ttftMs: a.ttftMs,
        error: a.error,
        upstreamRequestId: a.upstreamRequestId,
        retryAfter: a.retryAfter,
        usageSource: a.usageSource,
        errorKind: a.errorKind,
        cost: a.cost,
      })),
      attemptCount: entry.attempts.length,
    };
  }

  function persist() {
    const data = snapshot();
    const knownSecrets = [...secrets];
    writeChain = writeChain
      .then(() => saveRequestLog(data, { secrets: knownSecrets }))
      .catch((err) => console.error("[requestLog] persist failed:", err?.message || err));
    return writeChain;
  }

  const ctx = {
    entry,
    startedAt,
    get finished() { return finished; },

    setMeta(patch = {}) {
      for (const key of ALLOWED_META_KEYS) {
        if (patch[key] !== undefined) entry[key] = patch[key];
      }
      return ctx;
    },

    async setApiKey(rawKey, resolvedRecord = undefined) {
      const key = typeof rawKey === "string" ? rawKey.trim() : "";
      if (!key) {
        entry.apiKeyId = null;
        entry.apiKeyName = "Local (No API Key)";
        entry.apiKeyRef = "none";
        entry.apiKeyMasked = null;
        return ctx;
      }
      secrets.add(key);
      const masked = maskApiKey(key);
      try {
        const record = resolvedRecord !== undefined && key === rawKey
          ? resolvedRecord
          : await getApiKeyByKey(key);
        if (record) {
          entry.apiKeyId = record.id || null;
          entry.apiKeyName = record.name || masked;
          entry.apiKeyRef = record.id ? `id:${record.id}` : `masked:${masked}`;
          entry.apiKeyMasked = masked;
          return ctx;
        }
      } catch { /* fall through to masked identity */ }
      entry.apiKeyId = null;
      entry.apiKeyName = masked;
      entry.apiKeyRef = `masked:${masked}`;
      entry.apiKeyMasked = masked;
      return ctx;
    },

    setClient(client) {
      if (!client || typeof client !== "object") return ctx;
      entry.clientIp = client.ip || null;
      entry.clientApp = client.info?.app || null;
      entry.clientUserAgent = client.userAgent || null;
      entry.clientHash = client.clientHash || null;
      return ctx;
    },

    beginAttempt({ provider, model, connectionId, credentials, stream } = {}) {
      const account = attemptAccountName(credentials, connectionId);
      const attempt = {
        provider: provider || null,
        model: model || null,
        connectionId: connectionId || null,
        account,
        startedAt: Date.now(),
        status: null,
        ms: null,
        ttftMs: null,
        error: null,
        errorBody: null,
        upstreamRequestId: null,
        retryAfter: null,
        usageSource: "none",
        tokens: null,
        cost: null,
        errorKind: null,
        finalized: false,
      };
      entry.attempts.push(attempt);
      entry.attemptCount = entry.attempts.length;
      entry.provider = attempt.provider;
      entry.connectionId = attempt.connectionId;
      entry.accountName = account;
      entry.model = attempt.model;
      entry.status = null;
      entry.errorKind = null;
      entry.ttftMs = null;
      entry.tokens = null;
      entry.cost = null;
      entry.usageSource = "none";
      entry.upstreamRequestId = null;
      entry.retryAfter = null;
      entry.errorBody = null;
      if (stream !== undefined) entry.stream = !!stream;

      function applyToEntry() {
        entry.provider = attempt.provider;
        entry.connectionId = attempt.connectionId;
        entry.accountName = attempt.account;
        entry.model = attempt.model;
        entry.status = attempt.status;
        entry.errorKind = attempt.errorKind;
        entry.ttftMs = attempt.ttftMs;
        entry.tokens = attempt.tokens;
        entry.cost = attempt.cost;
        entry.usageSource = attempt.usageSource;
        entry.upstreamRequestId = attempt.upstreamRequestId;
        entry.retryAfter = attempt.retryAfter;
        entry.errorBody = attempt.errorBody;
        entry.durationMs = attempt.ms != null ? attempt.ms : Date.now() - startedAt;
      }

      return {
        markUpstream({ status, upstreamRequestId, retryAfter } = {}) {
          if (attempt.finalized) return;
          if (status != null) attempt.status = Number(status);
          if (upstreamRequestId) attempt.upstreamRequestId = String(upstreamRequestId);
          if (retryAfter != null && retryAfter !== "") attempt.retryAfter = String(retryAfter);
          applyToEntry();
        },

        complete({ status = 200, ms, ttftMs, usage, usageSource, upstreamRequestId, retryAfter, error, errorBody, errorKind } = {}) {
          if (attempt.finalized) return writeChain;
          attempt.finalized = true;
          attempt.status = Number(status) || 200;
          attempt.ms = ms != null ? ms : Date.now() - attempt.startedAt;
          attempt.ttftMs = ttftMs != null ? ttftMs : null;
          const tokens = usageSource === "missing" ? null : normalizeRequestLogTokens(usage);
          attempt.tokens = tokens;
          attempt.usageSource = tokens
            ? "provider"
            : (attempt.status >= 200 && attempt.status < 300 ? "missing" : "none");
          if (usageSource === "none") attempt.usageSource = "none";
          attempt.cost = null;
          if (upstreamRequestId) attempt.upstreamRequestId = String(upstreamRequestId);
          if (retryAfter != null && retryAfter !== "") attempt.retryAfter = String(retryAfter);
          attempt.error = safeErrorText(error) || null;
          attempt.errorBody = errorBody || null;
          attempt.errorKind = attempt.status >= 400 ? (errorKind || "upstream") : null;
          applyToEntry();
          if (attempt.status >= 200 && attempt.status < 300) entry.errorKind = null;
          return persist();
        },

        fail({ status = 502, ms, usage, upstreamRequestId, retryAfter, error, errorBody, errorKind } = {}) {
          if (attempt.finalized) return writeChain;
          attempt.finalized = true;
          attempt.status = Number(status) || 502;
          attempt.ms = ms != null ? ms : Date.now() - attempt.startedAt;
          attempt.error = safeErrorText(error) || `HTTP ${attempt.status}`;
          attempt.errorBody = errorBody || null;
          attempt.usageSource = "none";
          attempt.tokens = usage ? normalizeRequestLogTokens(usage) : null;
          if (attempt.tokens) attempt.usageSource = "provider";
          attempt.cost = null;
          if (upstreamRequestId) attempt.upstreamRequestId = String(upstreamRequestId);
          if (retryAfter != null && retryAfter !== "") attempt.retryAfter = String(retryAfter);
          attempt.errorKind = errorKind || (attempt.status === 499 ? "aborted" : "upstream");
          applyToEntry();
          return persist();
        },
      };
    },

    async flush() {
      await writeChain;
    },

    async finish({ response = null, error = null } = {}) {
      if (finished) return ctx.flush();
      finished = true;
      const status = error
        ? 500
        : (Number.isFinite(Number(response?.status)) ? Number(response.status) : (entry.status || 500));

      // If a 2xx attempt already finalized (non-streaming completion or fast-finishing
      // stream / client disconnect), keep its exact duration/status/usage and avoid
      // clobbering entry.durationMs or running a duplicate DB write.
      const lastAttempt = entry.attempts.length > 0 ? entry.attempts[entry.attempts.length - 1] : null;
      if (!error && lastAttempt?.finalized && status >= 200 && status < 300) {
        return ctx.flush();
      }

      entry.status = status;
      entry.durationMs = Date.now() - startedAt;

      if (error) {
        entry.errorKind = "internal";
        entry.errorBody = safeErrorText(error);
        entry.usageSource = entry.usageSource || "none";
      } else if (!entry.attempts.length) {
        if (status >= 400) {
          entry.errorKind = "local";
          if (!entry.errorBody && response) {
            try {
              const text = await response.clone().text();
              if (text) entry.errorBody = text;
            } catch { /* body unavailable */ }
          }
        }
      } else if (status >= 400) {
        const last = entry.attempts[entry.attempts.length - 1];
        entry.errorKind = entry.errorKind || last?.errorKind || "upstream";
        if (!entry.errorBody && last?.errorBody) entry.errorBody = last.errorBody;
      }

      if (!entry.retryAfter && response) {
        const ra = responseHeader(response.headers, "retry-after");
        if (ra) entry.retryAfter = String(ra);
      }
      return persist();
    },
  };

  return ctx;
}

export async function finalizeRequestLog(ctx, response, { error = null } = {}) {
  if (!ctx) return;
  try {
    await ctx.finish({ response, error });
  } catch (err) {
    console.error("[requestLog] finalize failed:", err?.message || err);
  }
}
