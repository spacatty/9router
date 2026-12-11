// Per-request client identity for /v1/* usage records: who called with which API key.
//
// Trust model:
//   - `ip` is trustworthy ONLY when custom-server.js stamped it (proven by the per-process
//     peer token). It is resolved from the TCP socket, or from forwarding headers when the
//     socket peer is a trusted proxy (TRUSTED_PROXIES). Without that proof ip is null.
//   - Everything else here (User-Agent, x-app, x-stainless-*, metadata.user_id, ...) is
//     CLIENT-REPORTED and trivially spoofable. Useful for grouping, never for auth.
//
// Credential hygiene: headers are read through an allow-list, never copied wholesale, so
// Authorization / x-api-key / cookies / tokens can never reach the usage table.
//
// Fail-open: buildClientIdentity never throws; on any error it returns null.
import crypto from "node:crypto";
import { hasTrustedPeerHeaders } from "@/lib/auth/trustedPeer.js";

const MAX_VALUE_LEN = 256;
const MAX_UA_LEN = 512;
const MAX_CHAIN_LEN = 768;

// Identifying, non-credential client headers worth keeping (all client-reported).
const APP_HEADERS = ["x-app", "originator", "x-client-name", "x-client-version", "x-title", "editor-version", "editor-plugin-version", "copilot-integration-id"];
const SDK_HEADERS = {
  lang: "x-stainless-lang",
  os: "x-stainless-os",
  arch: "x-stainless-arch",
  runtime: "x-stainless-runtime",
  runtimeVersion: "x-stainless-runtime-version",
  packageVersion: "x-stainless-package-version",
};
const SESSION_HEADERS = ["x-claude-code-session-id", "x-session-id", "session-id", "session_id", "x-amp-thread-id"];
const MISC_HEADERS = { anthropicBeta: "anthropic-beta", anthropicVersion: "anthropic-version" };

// Header names that carry credentials. Belt-and-braces: none of these are in the
// allow-lists above, but any future addition matching them is still refused.
const CREDENTIAL_HEADER_RE = /(authorization|api[-_]?key|cookie|token|secret|password|session[-_]?key|x-9r-)/i;

function clip(value, max = MAX_VALUE_LEN) {
  if (value == null) return null;
  const s = String(value).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

function headerGetter(headers) {
  if (!headers) return () => null;
  if (typeof headers.get === "function") return (k) => headers.get(k);
  return (k) => {
    const v = headers[k] ?? headers[k.toLowerCase()];
    return Array.isArray(v) ? v.join(", ") : v;
  };
}

function safeHeader(get, name, max) {
  if (CREDENTIAL_HEADER_RE.test(name) && !SESSION_HEADERS.includes(name)) return null;
  return clip(get(name), max);
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const LEGACY_USER_ID_RE = /^user_([0-9a-f]{16,128})_account_([0-9a-f-]*)_session_([0-9a-f-]+)$/i;

/**
 * Claude Code puts the device/account/session in `metadata.user_id`, either as JSON
 * `{"device_id","account_uuid","session_id"}` or legacy `user_<hex>_account_<uuid>_session_<uuid>`.
 */
export function parseClaudeUserId(userId) {
  if (typeof userId !== "string" || !userId || userId.length > 2048) return {};
  if (userId[0] === "{") {
    try {
      const o = JSON.parse(userId);
      if (!o || typeof o !== "object") return {};
      return {
        deviceId: clip(o.device_id, 128),
        accountUuid: UUID_RE.test(String(o.account_uuid || "")) ? clip(o.account_uuid, 64) : null,
        sessionId: clip(o.session_id, 128),
      };
    } catch {
      return {};
    }
  }
  const m = userId.match(LEGACY_USER_ID_RE);
  if (m) return { deviceId: m[1], accountUuid: m[2] || null, sessionId: m[3] };
  return {};
}

function decodeChain(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(String(raw)));
    if (!parsed || typeof parsed !== "object") return null;
    const out = {};
    if (parsed.xff) out.xff = clip(parsed.xff, MAX_CHAIN_LEN);
    if (parsed.xRealIp) out.xRealIp = clip(parsed.xRealIp, 128);
    if (parsed.cfIp) out.cfIp = clip(parsed.cfIp, 128);
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

// Strip version numbers so a client upgrading its CLI/SDK keeps the same hash.
function versionless(s) {
  return s ? String(s).toLowerCase().replace(/\d+(\.\d+)*([-+][0-9a-z.]+)?/g, "#") : "";
}

/**
 * Short, stable grouping hash. Inputs: resolved IP + version-stripped UA + SDK platform
 * headers + app id (+ device id when the client reports one). Not a security boundary —
 * everything except the IP is client-controlled.
 */
export function computeClientHash({ ip, userAgent, app, sdk, deviceId } = {}) {
  const parts = [
    ip || "",
    versionless(userAgent),
    versionless(app),
    sdk?.lang || "", sdk?.os || "", sdk?.arch || "", sdk?.runtime || "",
    deviceId || "",
  ].map((p) => String(p).toLowerCase());
  return crypto.createHash("sha256").update(parts.join("\u001f")).digest("hex").slice(0, 16);
}

/**
 * Build the identity for one request.
 * @param {Request|{headers: object}} request  Web Request (headers.get) or plain-object headers holder
 * @param {object} [body]                      Parsed JSON body (for metadata.user_id / session ids)
 * @returns {object|null}
 */
export function buildClientIdentity(request, body = null) {
  try {
    const headers = request?.headers;
    const get = headerGetter(headers);

    // Peer headers are only honest when custom-server.js proved it wrote them.
    const trusted = typeof headers?.get === "function"
      ? hasTrustedPeerHeaders(request)
      : Boolean(process.env.NINEROUTER_PEER_TOKEN) && get("x-9r-peer-token") === process.env.NINEROUTER_PEER_TOKEN;

    const ip = trusted ? clip(get("x-9r-real-ip"), 64) : null;
    const ipSource = trusted ? (clip(get("x-9r-ip-source"), 32) || "socket") : "unverified";
    const peerIp = trusted ? clip(get("x-9r-peer-ip"), 64) : null;
    const chain = trusted ? decodeChain(get("x-9r-fwd-chain")) : null;

    const userAgent = safeHeader(get, "user-agent", MAX_UA_LEN);

    const appParts = {};
    for (const h of APP_HEADERS) {
      const v = safeHeader(get, h);
      if (v) appParts[h] = v;
    }
    const app = appParts["x-app"] || appParts.originator || appParts["x-client-name"] || appParts["x-title"] || appParts["copilot-integration-id"] || null;

    const sdk = {};
    for (const [k, h] of Object.entries(SDK_HEADERS)) {
      const v = safeHeader(get, h, 64);
      if (v) sdk[k] = v;
    }

    const misc = {};
    for (const [k, h] of Object.entries(MISC_HEADERS)) {
      const v = safeHeader(get, h);
      if (v) misc[k] = v;
    }

    let sessionId = null;
    for (const h of SESSION_HEADERS) {
      const v = clip(get(h), 128);
      if (v) { sessionId = v; break; }
    }

    const userIdParts = parseClaudeUserId(body?.metadata?.user_id);
    if (!sessionId && userIdParts.sessionId) sessionId = userIdParts.sessionId;
    if (!sessionId) {
      sessionId = clip(body?.prompt_cache_key, 128) || clip(body?.session_id, 128) || clip(body?.conversation_id, 128) || null;
    }
    const deviceId = userIdParts.deviceId || null;

    const clientHash = computeClientHash({ ip, userAgent, app, sdk, deviceId });

    const info = {};
    if (app) info.app = app;
    if (Object.keys(appParts).length) info.appHeaders = appParts;
    if (Object.keys(sdk).length) info.sdk = sdk;
    if (misc.anthropicBeta) info.anthropicBeta = misc.anthropicBeta;
    if (misc.anthropicVersion) info.anthropicVersion = misc.anthropicVersion;
    if (sessionId) info.sessionId = sessionId;
    if (deviceId) info.deviceId = deviceId;
    if (userIdParts.accountUuid) info.accountUuid = userIdParts.accountUuid;
    if (peerIp && peerIp !== ip) info.peerIp = peerIp;

    return {
      ip,
      ipSource,
      fwdChain: chain,
      userAgent,
      clientHash,
      info,
    };
  } catch {
    return null;
  }
}

export const __test__ = { clip, versionless, decodeChain, CREDENTIAL_HEADER_RE };
