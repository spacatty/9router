const FORWARDED = new Set(["retry-after", "x-should-retry"]);
const FORWARDED_PREFIX = "anthropic-ratelimit-";

// Headers that commonly carry the upstream request/trace id (for support tickets
// and matching a router row to the provider's billing/usage log).
const REQUEST_ID_HEADERS = [
  "x-request-id",
  "request-id",
  "openai-request-id",
  "anthropic-request-id",
  "x-amzn-requestid",
  "x-ms-request-id",
  "x-goog-request-id",
  "cf-ray",
];

export function getUpstreamHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = String(name).toLowerCase();
  return headers[lower] ?? headers[name] ?? null;
}

export function extractUpstreamRequestId(headers) {
  for (const name of REQUEST_ID_HEADERS) {
    const value = getUpstreamHeader(headers, name);
    if (value) return String(value).slice(0, 200);
  }
  return null;
}

export function upstreamResponseHeaders(headers) {
  const out = {};
  if (typeof headers?.forEach !== "function") return out;
  headers.forEach((value, name) => {
    const key = name.toLowerCase();
    if (FORWARDED.has(key) || key.startsWith(FORWARDED_PREFIX)) out[key] = value;
  });
  return out;
}
