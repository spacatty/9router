/**
 * Usage-fetch log: records every upstream call a quota/usage fetcher makes,
 * plus the events that explain a fetch with no call (cache hit, cooldown,
 * missing token) and the final outcome the dashboard showed.
 *
 * open-sse stays standalone: nothing here imports from the app. The app
 * installs a sink with setUsageFetchLogSink({ record(entry) }); without one
 * every function below is a cheap no-op apart from the fetch itself.
 *
 * Context (which connection a fetch belongs to) travels in AsyncLocalStorage,
 * so fetchers keep their signatures: wrap the call in runWithUsageLog() and
 * replace proxyAwareFetch(url, opts, proxyOptions) with
 * usageFetch(step, url, opts, proxyOptions).
 *
 * Fail-open: recording never throws into the fetcher, and the response body
 * excerpt is read from a clone in the background, so it never delays the fetch.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { collectKnownSecrets, redactText, redactUrl } from "./usageLogRedact.js";

export const USAGE_LOG_BODY_MAX = 4096;
const BODY_READ_TIMEOUT_MS = 5000;
const MESSAGE_MAX = 2000;
const STORE_ENTRIES_MAX = 50;
const SINK_KEY = "__9rUsageFetchLogSink";

const als = new AsyncLocalStorage();
const pending = new Set();

// ─── Sink ─────────────────────────────────────────────────────────────────
// On globalThis: Next can load this module more than once (route bundles,
// instrumentation), and every copy must see the sink the server installed.
let localSink = null;

/**
 * Install (or remove with null) the destination for log entries.
 * @param {{ record: (entry: object) => (void|Promise<void>) } | null} sink
 */
export function setUsageFetchLogSink(sink) {
  localSink = sink || null;
  if (typeof globalThis !== "undefined") globalThis[SINK_KEY] = localSink;
}

function getSink() {
  if (typeof globalThis !== "undefined" && SINK_KEY in globalThis) return globalThis[SINK_KEY];
  return localSink;
}

// ─── Context ──────────────────────────────────────────────────────────────
function secretsFromValues(values) {
  const out = [];
  for (const v of values || []) {
    if (typeof v === "string" && v.trim().length >= 8) out.push(v.trim());
  }
  return out;
}

/**
 * Secrets held by a connection record, for by-value scrubbing.
 * @param {object} connection
 * @returns {string[]}
 */
export function connectionSecrets(connection) {
  if (!connection || typeof connection !== "object") return [];
  const vals = [connection.accessToken, connection.refreshToken, connection.idToken, connection.apiKey];
  const psd = connection.providerSpecificData;
  if (psd && typeof psd === "object") {
    for (const [k, v] of Object.entries(psd)) {
      if (typeof v === "string" && /(token|secret|key|password|cookie|session|credential)/i.test(k)) vals.push(v);
    }
  }
  return secretsFromValues(vals);
}

/**
 * Run fn with a usage-log context. Nested calls for the same connection reuse
 * the outer context so a route and the dispatcher share one entry list.
 * @param {{ connectionId?: string, provider?: string, source?: string, secrets?: string[] }} ctx
 * @param {() => any} fn
 */
export function runWithUsageLog(ctx, fn) {
  let current = null;
  try { current = als.getStore(); } catch { current = null; }
  if (current && (!ctx?.connectionId || current.connectionId === ctx.connectionId)) {
    if (ctx?.secrets?.length) {
      for (const s of secretsFromValues(ctx.secrets)) if (!current.secrets.includes(s)) current.secrets.push(s);
    }
    if (ctx?.provider && !current.provider) current.provider = ctx.provider;
    return fn();
  }
  const store = {
    connectionId: ctx?.connectionId || null,
    provider: ctx?.provider || null,
    source: ctx?.source || null,
    secrets: secretsFromValues(ctx?.secrets),
    entries: [],
  };
  return als.run(store, fn);
}

/** Entries recorded so far in the current context (newest last). */
export function getUsageLogEntries() {
  try { return als.getStore()?.entries?.slice() || []; } catch { return []; }
}

function isFailure(e) {
  return e && e.kind === "http" && (e.error || (typeof e.status === "number" && e.status >= 400));
}

/** Last failed upstream call in the current context, or null. */
export function getLastUsageFailure() {
  const entries = getUsageLogEntries();
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isFailure(entries[i])) return summarizeFailure(entries[i]);
  }
  return null;
}

export function summarizeFailure(e) {
  if (!e) return null;
  return {
    at: e.timestamp,
    step: e.step || null,
    status: typeof e.status === "number" ? e.status : null,
    error: e.error || null,
  };
}

// ─── Recording ────────────────────────────────────────────────────────────
function clip(s, max) {
  if (s == null) return null;
  const str = String(s);
  return str.length > max ? `${str.slice(0, max)}…` : str;
}

function deliver(store, entry) {
  try {
    store.entries.push(entry);
    if (store.entries.length > STORE_ENTRIES_MAX) store.entries.shift();
  } catch {}
  const sink = getSink();
  if (!sink || typeof sink.record !== "function") return;
  try {
    const p = Promise.resolve()
      .then(() => sink.record(entry))
      .catch(() => {})
      .finally(() => pending.delete(p));
    pending.add(p);
  } catch {}
}

function baseEntry(store, fields) {
  return {
    timestamp: new Date().toISOString(),
    connectionId: store.connectionId,
    provider: fields.provider || store.provider || null,
    source: store.source || null,
    kind: fields.kind,
    step: clip(fields.step, 120),
    method: null,
    url: null,
    status: null,
    durationMs: null,
    error: null,
    message: null,
    responseBody: null,
    bodyTruncated: false,
  };
}

/**
 * Record a no-HTTP event (cache hit, cooldown skip, missing token, refresh).
 * @param {{ step: string, message: string, status?: number }} ev
 */
export function logUsageEvent(ev) {
  try {
    const store = als.getStore();
    if (!store) return;
    const entry = baseEntry(store, { kind: "event", step: ev?.step || "event" });
    entry.message = clip(redactText(ev?.message ?? "", store.secrets), MESSAGE_MAX);
    if (typeof ev?.status === "number") entry.status = ev.status;
    deliver(store, entry);
  } catch {}
}

/**
 * Record the result the caller is about to return to the dashboard.
 * @param {object} result - usage payload ({ message } / { quotas } / { error })
 * @param {{ step?: string, status?: number }} [opts]
 */
export function recordUsageOutcome(result, opts = {}) {
  try {
    const store = als.getStore();
    if (!store) return;
    const entry = baseEntry(store, { kind: "outcome", step: opts.step || "result" });
    let message = "ok";
    if (result && typeof result === "object") {
      if (typeof result.error === "string" && result.error) message = result.error;
      else if (typeof result.message === "string" && result.message) message = result.message;
    } else if (typeof result === "string") {
      message = result;
    } else if (result == null) {
      message = "no result";
    }
    entry.message = clip(redactText(message, store.secrets), MESSAGE_MAX);
    if (typeof opts.status === "number") entry.status = opts.status;
    deliver(store, entry);
  } catch {}
}

function methodOf(args) {
  const opts = args[1];
  const m = opts && typeof opts === "object" && typeof opts.method === "string" ? opts.method : null;
  if (m) return m.toUpperCase();
  const req = args[0];
  if (req && typeof req === "object" && typeof req.method === "string") return req.method.toUpperCase();
  return "GET";
}

function urlOf(args) {
  const u = args[0];
  if (typeof u === "string") return u;
  if (u && typeof u === "object") {
    if (typeof u.href === "string") return u.href;
    if (typeof u.url === "string") return u.url;
  }
  try { return String(u); } catch { return ""; }
}

function headersOf(args) {
  const opts = args[1];
  return opts && typeof opts === "object" ? opts.headers : null;
}

function isBinaryContentType(ct) {
  if (!ct) return false;
  return /(octet-stream|protobuf|grpc|application\/proto|image\/|audio\/|video\/|connect\+proto)/i.test(ct);
}

async function readBodyExcerpt(response) {
  let ct = "";
  try { ct = response.headers?.get?.("content-type") || ""; } catch {}
  if (isBinaryContentType(ct)) return { text: `[binary body omitted: ${ct}]`, truncated: false };
  if (typeof response.clone !== "function") return { text: null, truncated: false };
  const clone = response.clone();
  const body = clone.body;
  if (!body || typeof body.getReader !== "function") {
    if (typeof clone.text !== "function") return { text: null, truncated: false };
    const t = await clone.text();
    return { text: t.slice(0, USAGE_LOG_BODY_MAX), truncated: t.length > USAGE_LOG_BODY_MAX };
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), BODY_READ_TIMEOUT_MS);
    if (typeof timer?.unref === "function") timer.unref();
  });
  try {
    // Read a little past the cap so we know whether it was truncated.
    while (total <= USAGE_LOG_BODY_MAX * 4) {
      const r = await Promise.race([reader.read(), timeout]);
      if (r?.timedOut) { truncated = true; break; }
      if (r.done) break;
      const chunk = r.value instanceof Uint8Array ? r.value : new TextEncoder().encode(String(r.value));
      chunks.push(chunk);
      total += chunk.byteLength;
    }
    if (total > USAGE_LOG_BODY_MAX * 4) truncated = true;
  } finally {
    clearTimeout(timer);
    try { reader.cancel().catch(() => {}); } catch {}
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  if (text.length > USAGE_LOG_BODY_MAX) return { text: text.slice(0, USAGE_LOG_BODY_MAX), truncated: true };
  return { text, truncated };
}

function recordHttp(store, step, args, startedAt, response, error) {
  try {
    const knownSecrets = collectKnownSecrets(headersOf(args), store.secrets);
    const entry = baseEntry(store, { kind: "http", step: step || deriveStep(urlOf(args)) });
    entry.method = methodOf(args);
    entry.url = clip(redactUrl(urlOf(args), knownSecrets), 2000);
    entry.durationMs = Math.max(0, Date.now() - startedAt);
    if (error) {
      const cause = error?.cause?.code || error?.cause?.message || "";
      const msg = `${error?.name && error.name !== "Error" ? `${error.name}: ` : ""}${error?.message || String(error)}${cause && !String(error?.message || "").includes(cause) ? ` (${cause})` : ""}`;
      entry.error = clip(redactText(msg, knownSecrets), MESSAGE_MAX);
      deliver(store, entry);
      return;
    }
    entry.status = typeof response?.status === "number" ? response.status : null;
    if (!response || typeof response.clone !== "function") {
      deliver(store, entry);
      return;
    }
    // Body excerpt is read in the background; the entry is delivered once
    // it's in (or immediately on failure), never blocking the fetcher.
    store.entries.push(entry);
    if (store.entries.length > STORE_ENTRIES_MAX) store.entries.shift();
    const p = readBodyExcerpt(response)
      .then(({ text, truncated }) => {
        entry.responseBody = text == null ? null : redactText(text, knownSecrets);
        entry.bodyTruncated = !!truncated;
      })
      .catch((e) => {
        entry.responseBody = null;
        entry.error = entry.error || clip(`body read failed: ${redactText(e?.message || String(e), knownSecrets)}`, 500);
      })
      .then(() => {
        const sink = getSink();
        if (sink && typeof sink.record === "function") return sink.record(entry);
      })
      .catch(() => {})
      .finally(() => pending.delete(p));
    pending.add(p);
  } catch {}
}

function deriveStep(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    return parts.slice(-2).join("/") || u.hostname;
  } catch {
    return "request";
  }
}

/**
 * Instrumented proxyAwareFetch. Arguments after `step` are passed through
 * unchanged, so call sites keep their exact proxyAwareFetch arguments.
 * @param {string|null} step - label shown in the log (e.g. "oauth-usage")
 * @param {...any} args - (url, options, proxyOptions)
 */
export async function usageFetch(step, ...args) {
  return usageFetchWith((...a) => proxyAwareFetch(...a), step, ...args);
}

/**
 * Drop-in replacement for proxyAwareFetch(url, options, proxyOptions) in
 * fetchers that don't name their steps; the step label is derived from the URL
 * path. Outside a usage-log context it is exactly proxyAwareFetch.
 */
export function loggedProxyAwareFetch(url, options, proxyOptions) {
  return usageFetch(null, url, options, proxyOptions);
}

/**
 * Drop-in replacement for the global fetch(url, init). Resolves globalThis.fetch
 * at call time so test stubs and the proxy patch both apply.
 */
export function loggedGlobalFetch(url, init) {
  return usageFetchWith((...a) => globalThis.fetch(...a), null, url, init);
}

/** True when the caller is already inside a usage-log context. */
export function hasUsageLogContext() {
  try { return !!als.getStore(); } catch { return false; }
}

/**
 * Same as usageFetch but with a caller-provided fetch implementation.
 * @param {Function} fetchImpl
 * @param {string|null} step
 * @param {...any} args
 */
export async function usageFetchWith(fetchImpl, step, ...args) {
  let store = null;
  try { store = als.getStore(); } catch { store = null; }
  if (!store) return fetchImpl(...args);
  const startedAt = Date.now();
  let response;
  try {
    response = await fetchImpl(...args);
  } catch (error) {
    recordHttp(store, step, args, startedAt, null, error);
    throw error;
  }
  recordHttp(store, step, args, startedAt, response, null);
  return response;
}

/** Wait for background body reads / sink writes (tests, graceful shutdown). */
export async function flushUsageLog() {
  while (pending.size) {
    await Promise.allSettled(Array.from(pending));
  }
}
