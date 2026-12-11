// Pure helpers for bulk-importing Claude Code OAuth tokens and Anthropic Console
// API keys. No I/O here so the classification rules stay unit-testable and can
// be shared by the API route and the dashboard modal.

export const ANTHROPIC_IMPORT_PROVIDERS = Object.freeze(["claude", "anthropic"]);

export const KEY_KIND = Object.freeze({
  OAUTH: "oauth_token",
  API_KEY: "api_key",
});

const DEFAULT_NAME_PREFIX = {
  claude: "Company Key",
  anthropic: "Anthropic Key",
};

export const MAX_IMPORT_LINES = 200;
const MAX_KEY_LENGTH = 512;
const MAX_NAME_LENGTH = 100;

// Order matters: specific rejections before the broader accepts.
const RULES = [
  { prefix: "sk-ant-admin", reject: "Admin keys cannot call models" },
  { prefix: "sk-ant-ort", reject: "This is a refresh token, not an access token" },
  { prefix: "sk-ant-oat", kind: KEY_KIND.OAUTH, provider: "claude", authType: "oauth", label: "Claude Code OAuth token" },
  { prefix: "sk-ant-api", kind: KEY_KIND.API_KEY, provider: "anthropic", authType: "apikey", label: "Anthropic API key" },
  { prefix: "sk-ant-usr", kind: KEY_KIND.API_KEY, provider: "anthropic", authType: "apikey", label: "Anthropic API key" },
  { prefix: "sk-ant-svc", kind: KEY_KIND.API_KEY, provider: "anthropic", authType: "apikey", label: "Anthropic API key" },
];

/**
 * Classify one key by prefix. All whitespace is stripped first.
 * @returns {{ ok: true, key, kind, provider, authType, label } | { ok: false, key, error }}
 */
export function classifyAnthropicKey(raw) {
  const key = typeof raw === "string" ? raw.replace(/\s+/g, "") : "";
  if (!key) return { ok: false, key, error: "Empty key" };
  if (key.length > MAX_KEY_LENGTH) return { ok: false, key, error: "Key is too long" };
  for (const rule of RULES) {
    if (!key.startsWith(rule.prefix)) continue;
    if (rule.reject) return { ok: false, key, error: rule.reject };
    return { ok: true, key, kind: rule.kind, provider: rule.provider, authType: rule.authType, label: rule.label };
  }
  return { ok: false, key, error: "Unsupported key format (expected sk-ant-oat…, sk-ant-api…, sk-ant-usr… or sk-ant-svc…)" };
}

/** Mask a secret for display: first 10 chars + … + last 4. Short values are fully hidden. */
export function maskKey(key) {
  if (typeof key !== "string" || !key) return "";
  if (key.length <= 16) return "…";
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

/**
 * Parse pasted text: one entry per line, optional `key, name`.
 * Blank lines and `#` comments are skipped. The key has all whitespace stripped;
 * the name is trimmed.
 * @returns {{ line: number, key: string, name: string }[]}
 */
export function parseImportText(text) {
  if (typeof text !== "string") return [];
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const comma = trimmed.indexOf(",");
    const keyPart = comma === -1 ? trimmed : trimmed.slice(0, comma);
    const namePart = comma === -1 ? "" : trimmed.slice(comma + 1);
    out.push({
      line: i + 1,
      key: keyPart.replace(/\s+/g, ""),
      name: namePart.trim().slice(0, MAX_NAME_LENGTH),
    });
  }
  return out;
}

function secretOf(conn) {
  return conn?.authType === "apikey" ? conn?.apiKey : conn?.accessToken;
}

/**
 * Classify, dedupe and name a batch.
 * @param {{ key: string, name?: string, line?: number }[]} entries
 * @param {object[]} existingConnections  stored connections for claude + anthropic (with secrets)
 * @returns {object[]} rows: { index, line, key, masked, status, kind?, provider?, authType?, label?, name?, error? }
 *   status: "ready" | "rejected" | "duplicate"
 */
export function planAnthropicImport(entries, existingConnections = []) {
  const existingSecrets = new Set();
  const usedNames = { claude: new Set(), anthropic: new Set() };
  const counts = { claude: 0, anthropic: 0 };
  for (const c of existingConnections || []) {
    if (!ANTHROPIC_IMPORT_PROVIDERS.includes(c?.provider)) continue;
    counts[c.provider]++;
    if (c.name) usedNames[c.provider].add(c.name);
    const s = secretOf(c);
    if (s) existingSecrets.add(s);
  }

  const seenInBatch = new Set();
  const rows = [];
  // Pre-reserve explicit names so auto-numbering never collides with a later row's name.
  const explicit = { claude: new Set(), anthropic: new Set() };
  const classified = (entries || []).map((e) => classifyAnthropicKey(e?.key));
  classified.forEach((c, i) => {
    const name = typeof entries[i]?.name === "string" ? entries[i].name.trim() : "";
    if (c.ok && name) explicit[c.provider].add(name);
  });

  const next = { claude: counts.claude + 1, anthropic: counts.anthropic + 1 };

  classified.forEach((c, index) => {
    const entry = entries[index] || {};
    const base = { index, line: entry.line ?? index + 1, key: c.key, masked: maskKey(c.key) };
    if (!c.ok) {
      rows.push({ ...base, status: "rejected", error: c.error });
      return;
    }
    const meta = { kind: c.kind, provider: c.provider, authType: c.authType, label: c.label };
    if (existingSecrets.has(c.key)) {
      rows.push({ ...base, ...meta, status: "duplicate", error: "Already stored as a connection" });
      return;
    }
    if (seenInBatch.has(c.key)) {
      rows.push({ ...base, ...meta, status: "duplicate", error: "Duplicate of an earlier line" });
      return;
    }
    seenInBatch.add(c.key);

    const names = usedNames[c.provider];
    let name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (name) {
      if (names.has(name)) {
        rows.push({ ...base, ...meta, name, status: "rejected", error: `Name "${name}" is already used` });
        return;
      }
    } else {
      const prefix = DEFAULT_NAME_PREFIX[c.provider];
      while (names.has(`${prefix} ${next[c.provider]}`) || explicit[c.provider].has(`${prefix} ${next[c.provider]}`)) {
        next[c.provider]++;
      }
      name = `${prefix} ${next[c.provider]}`;
      next[c.provider]++;
    }
    names.add(name);
    rows.push({ ...base, ...meta, name, status: "ready" });
  });

  return rows;
}

/** Strip the raw key from a planned/validated row before it leaves the server. */
export function toPublicRow(row) {
  const { key: _key, ...rest } = row;
  return rest;
}

/** Connection payload matching the owner's script and the normal create paths. */
export function buildConnectionData(row) {
  if (row.provider === "claude") {
    return {
      provider: "claude",
      authType: "oauth",
      name: row.name,
      accessToken: row.key,
      providerSpecificData: {},
      testStatus: "active",
      isActive: true,
    };
  }
  return {
    provider: "anthropic",
    authType: "apikey",
    name: row.name,
    apiKey: row.key,
    providerSpecificData: {},
    testStatus: "active",
    isActive: true,
    // Same as POST /api/providers: refuse to overwrite a same-named key.
    allowOverwrite: false,
  };
}

/** Run async fn over items with at most `limit` in flight; preserves order. */
export async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Remove any occurrence of the given secrets from a message (defence in depth). */
export function redactSecrets(message, secrets) {
  let out = typeof message === "string" ? message : String(message ?? "");
  for (const s of secrets || []) {
    if (s && s.length >= 8) out = out.split(s).join(maskKey(s));
  }
  return out.slice(0, 300);
}
