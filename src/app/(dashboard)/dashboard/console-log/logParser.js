// Fast, pure parser, indexer, and filter utilities for server console logs.
// Entries are parsed once on ingestion so filtering & virtualized rendering
// across thousands of lines stays sub-millisecond.

export const SESSION_DOTS = ["🟢", "🔵", "🟣", "🟡", "🟠", "🔴", "⚪", "🟤"];
const SESSION_DOT_SET = new Set(SESSION_DOTS);

const MODEL_CALL_CONTEXTS = new Set([
  "CHAT",
  "ROUTING",
  "FALLBACK",
  "STREAM",
  "EMBEDDINGS",
  "FETCH",
  "COMBO",
  "TRANSLATOR",
  "MODELS",
  "IMAGE",
  "VIDEO",
  "AUDIO",
  "TTS",
  "STT",
  "PXPIPE",
  "REQUEST",
  "RESPONSE",
  "API",
]);

// Matches: "[12:34:56] " optional, then rest
const TIME_PREFIX_RE = /^\[(\d{1,2}:\d{2}:\d{2}(?:\.\d{1,3})?)\]\s*/;
// Leading symbols (emojis / arrows / variation selectors / spaces) before optional [CONTEXT]
const CONTEXT_TAG_RE = /^([^\w[\]]*)\[([A-Za-z][A-Za-z0-9_.:/\- ]{0,28})\]\s*([\s\S]*)$/;
const LEADING_SYMBOL_RE = /^([^\w[\]{}()'"`]{1,6})\s+([\s\S]*)$/;

// Best-effort model / status / duration extractors for quick model-call exploration
const ROUTING_MODEL_RE = /(?:→|->)\s*([a-z0-9._-]+\/[a-z0-9._:@/-]+)/i;
const BRACKET_MODEL_RE = /\[([a-z0-9._-]+\/[a-z0-9._:@/-]+)\]/i;
const PIPE_MODEL_RE = /\|\s*([a-z0-9._:/@-]{3,80})(?:\s|$)/i;
const KV_MODEL_RE = /(?:\bmodel\s*[:=]\s*["']?)([a-z0-9._:/@-]{3,80})/i;
const STATUS_EXPLICIT_RE = /(?:📤|💥|HTTP\/?\d*(?:\.\d+)?|status\s*[:= ]|\()\s*([1-5]\d{2})(?:\b|\))/i;
const STATUS_COMMON_RE = /\b(200|201|204|400|401|403|404|408|409|422|429|499|500|502|503|504)\b/;
const DURATION_RE = /\((\d+(?:\.\d+)?)\s*ms\)|\b(\d+(?:\.\d+)?)\s*ms\b/;

function formatTs(ts) {
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function normalizeLevel(level) {
  if (level === "error") return "error";
  if (level === "warn") return "warn";
  if (level === "debug") return "debug";
  return "info";
}

function extractModelHint(message, raw) {
  const m1 = ROUTING_MODEL_RE.exec(message);
  if (m1) return m1[1];
  const m2 = BRACKET_MODEL_RE.exec(message);
  if (m2) return m2[1];
  const m3 = PIPE_MODEL_RE.exec(message);
  if (m3 && !m3[1].startsWith("/")) return m3[1];
  const m4 = KV_MODEL_RE.exec(raw);
  if (m4) return m4[1];
  return null;
}

function extractStatusHint(message, raw) {
  const m1 = STATUS_EXPLICIT_RE.exec(raw);
  if (m1) {
    const code = Number(m1[1]);
    if (code >= 100 && code <= 599) return code;
  }
  const m2 = STATUS_COMMON_RE.exec(message);
  if (m2) return Number(m2[1]);
  return null;
}

function extractDurationHint(message) {
  const m = DURATION_RE.exec(message);
  if (!m) return null;
  const val = Number(m[1] ?? m[2]);
  return Number.isFinite(val) ? Math.round(val) : null;
}

export function parseLogEntry(entry, fallbackId = 0) {
  const raw = String(entry?.line ?? "");
  const level = entry?.level || "log";
  const normLevel = normalizeLevel(level);
  const ts = Number.isFinite(entry?.ts) ? entry.ts : null;
  const id = entry?.id ?? fallbackId;

  let rest = raw;
  let time = "";
  const timeMatch = TIME_PREFIX_RE.exec(rest);
  if (timeMatch) {
    time = timeMatch[1];
    rest = rest.slice(timeMatch[0].length);
  } else if (ts) {
    time = formatTs(ts);
  }

  // Check for session correlation dot (🟢, 🔵, etc.)
  let sessionDot = null;
  const firstCp = rest.codePointAt(0);
  if (firstCp !== undefined) {
    const firstChar = String.fromCodePoint(firstCp);
    if (SESSION_DOT_SET.has(firstChar)) {
      sessionDot = firstChar;
      rest = rest.slice(firstChar.length).trimStart();
    }
  }

  let symbol = "";
  let context = null;
  let message = rest;

  const ctxMatch = CONTEXT_TAG_RE.exec(rest);
  if (ctxMatch) {
    const rawSym = ctxMatch[1].trim();
    const rawCtx = ctxMatch[2].trim();
    // Avoid mistaking "[provider/model]" as a context tag if it has a slash and no prior context
    if (!rawCtx.includes("/") && rawCtx.length <= 24) {
      symbol = rawSym;
      context = rawCtx.toUpperCase();
      message = ctxMatch[3];
    }
  }

  if (!context) {
    const symMatch = LEADING_SYMBOL_RE.exec(rest);
    if (symMatch) {
      symbol = symMatch[1].trim();
      message = symMatch[2];
    }
  }

  const modelHint = extractModelHint(message, raw);
  const statusHint = extractStatusHint(message, raw);
  const durationHint = extractDurationHint(message);

  const isModelCall = Boolean(
    (context && MODEL_CALL_CONTEXTS.has(context)) ||
    sessionDot ||
    modelHint ||
    symbol.includes("📥") ||
    symbol.includes("📤") ||
    symbol.includes("💥") ||
    symbol.includes("🌊") ||
    raw.includes("/v1/")
  );

  return {
    id,
    ts,
    raw,
    level,
    normLevel,
    time,
    sessionDot,
    symbol,
    context,
    message,
    modelHint,
    statusHint,
    durationHint,
    isModelCall,
    searchLower: raw.toLowerCase(),
  };
}

/**
 * Lazily extract an embedded JSON object/array from a single inspected log line.
 */
export function extractJsonPayload(text) {
  if (!text || typeof text !== "string") return null;
  const objIdx = text.indexOf("{");
  const arrIdx = text.indexOf("[");
  let start = -1;
  if (objIdx !== -1 && arrIdx !== -1) start = Math.min(objIdx, arrIdx);
  else start = objIdx !== -1 ? objIdx : arrIdx;
  if (start === -1) return null;

  // Try parsing from the first { or [ to the last matching } or ]
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  const end = text.lastIndexOf(close);
  if (end <= start) return null;

  const candidate = text.slice(start, end + 1);
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // Fallback: walk from each { if the first one wasn't valid JSON (e.g. [CHAT] ...)
    if (open === "[" && objIdx !== -1 && objIdx > start) {
      const endObj = text.lastIndexOf("}");
      if (endObj > objIdx) {
        try {
          const parsed = JSON.parse(text.slice(objIdx, endObj + 1));
          if (parsed && typeof parsed === "object") return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compile a fast query matcher once per filter state change.
 */
export function compileQueryMatcher(query, { useRegex = false, caseSensitive = false } = {}) {
  const trimmed = (query || "").trim();
  if (!trimmed) {
    return { matcher: null, highlightRegex: null, error: null };
  }

  if (useRegex) {
    try {
      const flags = caseSensitive ? "g" : "gi";
      const testRe = new RegExp(trimmed, caseSensitive ? "" : "i");
      const highlightRegex = new RegExp(`(${trimmed})`, flags);
      return {
        matcher: (entry) => testRe.test(entry.raw),
        highlightRegex,
        error: null,
      };
    } catch (err) {
      return {
        matcher: () => false,
        highlightRegex: null,
        error: err?.message || "Invalid regular expression",
      };
    }
  }

  const needle = caseSensitive ? trimmed : trimmed.toLowerCase();
  const highlightRegex = new RegExp(`(${escapeRegex(trimmed)})`, caseSensitive ? "g" : "gi");
  return {
    matcher: caseSensitive
      ? (entry) => entry.raw.includes(needle)
      : (entry) => entry.searchLower.includes(needle),
    highlightRegex,
    error: null,
  };
}

/**
 * Single-pass filter over parsed log entries.
 */
export function filterParsedLogs(entries, options = {}) {
  const {
    focus = "all", // "all" | "model" | "issues"
    levels = null, // Set<string> | null (null or size 0 means all)
    context = "",
    sessionDot = "",
    matcher = null,
  } = options;

  const hasLevels = levels && levels.size > 0 && levels.size < 4;
  if (focus === "all" && !hasLevels && !context && !sessionDot && !matcher) {
    return entries;
  }

  const out = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (focus === "model" && !e.isModelCall) continue;
    if (focus === "issues" && e.normLevel !== "error" && e.normLevel !== "warn") continue;
    if (hasLevels && !levels.has(e.normLevel)) continue;
    if (context && e.context !== context) continue;
    if (sessionDot && e.sessionDot !== sessionDot) continue;
    if (matcher && !matcher(e)) continue;
    out.push(e);
  }
  return out;
}

/**
 * Format entries for UI download (.log plain text or .jsonl structured NDJSON).
 */
export function buildDownloadContent(entries, format = "log") {
  if (format === "jsonl") {
    return entries
      .map((e) =>
        JSON.stringify({
          id: e.id,
          ts: e.ts,
          time: e.time || undefined,
          level: e.level,
          context: e.context || undefined,
          sessionDot: e.sessionDot || undefined,
          model: e.modelHint || undefined,
          status: e.statusHint || undefined,
          durationMs: e.durationHint ?? undefined,
          line: e.raw,
        })
      )
      .join("\n");
  }
  return entries.map((e) => e.raw).join("\n");
}
