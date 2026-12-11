/**
 * Redaction for the usage-fetch log.
 *
 * Everything the log stores (URL, response body excerpt, error text, messages)
 * passes through here first. Request headers are never stored at all; the
 * secrets they carry are still used here as "known secrets" so an upstream that
 * echoes the caller's token back in a body or error is scrubbed by value, not
 * only by shape.
 *
 * Pure functions, no imports: safe to call from open-sse and from the app.
 */

export const REDACTED = "[REDACTED]";

// Query/form/JSON field names whose value is always a secret.
const SECRET_FIELD_RE = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|auth[_-]?token|token|api[_-]?key|apikey|x[_-]?api[_-]?key|key|secret|client[_-]?secret|password|passwd|authorization|cookie|set[_-]?cookie|code|code[_-]?verifier|signature|sig|x[_-]?amz[_-]?signature|x[_-]?amz[_-]?security[_-]?token|credential|credentials|private[_-]?key|session|sessionid|session[_-]?id|jwt|bearer)$/i;

// Field names that look secret-ish even with a prefix/suffix (e.g. "copilotToken").
const SECRET_FIELD_LOOSE_RE = /(token|secret|password|api[_-]?key|apikey|authorization|cookie|credential|private[_-]?key)/i;

// Shape-based patterns. Order matters: specific prefixes before generic ones.
const VALUE_PATTERNS = [
  // JWT (header.payload.signature, base64url)
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g,
  // OpenAI / Anthropic / generic "sk-" style keys (sk-, sk-ant-oat01-, sk-proj-, rk-, pk-)
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/g,
  // GitHub tokens
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g,
  // Google API keys / OAuth access tokens
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bya29\.[0-9A-Za-z_.-]{10,}/g,
  // Google refresh tokens
  /\b1\/\/[0-9A-Za-z_-]{20,}/g,
  // xAI, Groq, misc prefixed keys
  /\b(?:xai|gsk|csk|nvapi|hf|pplx|tvly|fw|r8)[-_][A-Za-z0-9_-]{16,}/g,
  // AWS access key id
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
];

// "Bearer xxx" / "Basic xxx" / "token xxx" anywhere in text.
const AUTH_SCHEME_RE = /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=:-]{8,}/gi;

// "access_token": "..."  (JSON, also single-quoted / unquoted key forms)
const JSON_FIELD_RE = /(["']?)([A-Za-z0-9_-]*(?:token|secret|password|api[_-]?key|apikey|authorization|cookie|credential|private[_-]?key)[A-Za-z0-9_-]*)\1(\s*:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/gi;

// key=value in query strings / form bodies / log lines
const KV_FIELD_RE = /\b([A-Za-z0-9_-]*(?:token|secret|password|api[_-]?key|apikey|signature|sig|code|session|cookie|credential)[A-Za-z0-9_-]*)=([^&\s"'<>,;]+)/gi;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pull secret values out of request headers / extra values so they can be
 * scrubbed by exact match. Values shorter than 8 chars are ignored (too likely
 * to collide with ordinary text).
 * @param {object|Headers|null} headers
 * @param {string[]} [extra]
 * @returns {string[]}
 */
export function collectKnownSecrets(headers, extra = []) {
  const out = new Set();
  const add = (v) => {
    if (typeof v !== "string") return;
    const t = v.trim();
    if (t.length >= 8) out.add(t);
  };
  try {
    let entries = [];
    if (headers && typeof headers.entries === "function" && !(headers instanceof Array)) {
      entries = Array.from(headers.entries());
    } else if (Array.isArray(headers)) {
      entries = headers;
    } else if (headers && typeof headers === "object") {
      entries = Object.entries(headers);
    }
    for (const [name, value] of entries) {
      if (typeof name !== "string" || value == null) continue;
      const lower = name.toLowerCase();
      if (!(SECRET_FIELD_LOOSE_RE.test(lower) || lower === "authorization" || lower.includes("auth") || lower.includes("key") || lower.includes("session") || lower.includes("signature"))) continue;
      const str = String(value);
      add(str);
      // "Bearer abc" → also "abc"; "Cookie: a=b; c=d" → each value
      const schemeMatch = str.match(/^\s*(?:Bearer|Basic|token)\s+(.+)$/i);
      if (schemeMatch) add(schemeMatch[1]);
      if (lower === "cookie") {
        for (const part of str.split(";")) {
          const eq = part.indexOf("=");
          if (eq > 0) add(part.slice(eq + 1));
        }
      }
      // Composite tokens like "machineId::token" (cursor)
      if (str.includes("::")) for (const piece of str.split("::")) add(piece.replace(/^\s*(?:Bearer|Basic|token)\s+/i, ""));
    }
  } catch {
    // fail-open: best effort only
  }
  for (const v of extra || []) add(v);
  // Longest first so a secret that contains another is replaced whole.
  return Array.from(out).sort((a, b) => b.length - a.length);
}

/**
 * Scrub secrets from free text (response body, error message).
 * @param {string} text
 * @param {string[]} [knownSecrets]
 * @returns {string}
 */
export function redactText(text, knownSecrets = []) {
  if (text == null) return text;
  let s = typeof text === "string" ? text : String(text);
  try {
    for (const secret of knownSecrets || []) {
      if (!secret || secret.length < 8) continue;
      s = s.replace(new RegExp(escapeRegExp(secret), "g"), REDACTED);
    }
    s = s.replace(JSON_FIELD_RE, (_m, q, key, sep, val) => {
      const quote = val[0];
      return `${q}${key}${q}${sep}${quote}${REDACTED}${quote}`;
    });
    s = s.replace(KV_FIELD_RE, (_m, key) => `${key}=${REDACTED}`);
    s = s.replace(AUTH_SCHEME_RE, (_m, scheme) => `${scheme} ${REDACTED}`);
    for (const re of VALUE_PATTERNS) s = s.replace(re, REDACTED);
  } catch {
    // If anything goes wrong, store nothing rather than a possibly-unscrubbed string.
    return REDACTED;
  }
  return s;
}

/**
 * Scrub a URL: drop userinfo, blank secret-named query params, then run the
 * text scrubber over the result (catches tokens embedded in the path).
 * @param {string|URL} url
 * @param {string[]} [knownSecrets]
 * @returns {string}
 */
export function redactUrl(url, knownSecrets = []) {
  if (url == null) return url;
  const raw = typeof url === "string" ? url : String(url);
  let out = raw;
  try {
    const u = new URL(raw);
    u.username = "";
    u.password = "";
    for (const name of Array.from(new Set(u.searchParams.keys()))) {
      if (SECRET_FIELD_RE.test(name) || SECRET_FIELD_LOOSE_RE.test(name)) {
        u.searchParams.set(name, REDACTED);
      }
    }
    out = u.toString();
    // URLSearchParams encodes [ and ]; keep the marker readable.
    out = out.split(encodeURIComponent(REDACTED)).join(REDACTED);
  } catch {
    // Not an absolute URL — fall through to text scrubbing only.
  }
  return redactText(out, knownSecrets);
}
