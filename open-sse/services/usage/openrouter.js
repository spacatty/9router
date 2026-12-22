/**
 * OpenRouter usage — account credits balance + per-key spend cap/usage.
 *
 *   GET https://openrouter.ai/api/v1/credits
 *     { data: { total_credits, total_usage } }        (balance = credits - usage)
 *   GET https://openrouter.ai/api/v1/key
 *     { data: { limit, limit_remaining, limit_reset, usage, is_free_tier,
 *               effective_budget: { spend_usd, resets_at },
 *               free_model_daily_requests: { used, limit } } }
 *
 * /credits is account-wide and may answer 403 for non-admin inference keys;
 * /key always works with any key and still gives spend/cap data.
 */
import { loggedProxyAwareFetch as proxyAwareFetch } from "./usageLog.js";
import { U, toFiniteNumber } from "./shared.js";

const CREDITS_URL = U("openrouter").creditsUrl || "https://openrouter.ai/api/v1/credits";
const KEY_URL = U("openrouter").keyUrl || "https://openrouter.ai/api/v1/key";

function errorSnippet(text) {
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    const msg = parsed?.error?.message || parsed?.message || parsed?.error;
    if (msg) return String(typeof msg === "string" ? msg : JSON.stringify(msg)).slice(0, 160);
  } catch {}
  return String(text).replace(/\s+/g, " ").trim().slice(0, 160);
}

async function readJson(response) {
  try { return await response.json(); } catch { return null; }
}

/**
 * Next UTC midnight (daily reset for free-model request counts).
 */
function nextUtcMidnight() {
  const now = new Date();
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return tomorrow.toISOString();
}

export async function getOpenRouterUsage(apiKey = null, proxyOptions = null) {
  if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
    return { message: "OpenRouter API key not available. Add a key to view usage." };
  }
  const headers = {
    Authorization: `Bearer ${apiKey.trim()}`,
    Accept: "application/json",
  };

  let creditsData = null;
  let creditsFailure = null;
  try {
    const res = await proxyAwareFetch(CREDITS_URL, { method: "GET", headers }, proxyOptions);
    if (res.ok) {
      const body = await readJson(res);
      const data = body?.data;
      if (data && typeof data === "object") creditsData = data;
    } else {
      const text = await res.text().catch(() => "");
      creditsFailure = `HTTP ${res.status}${text ? `: ${errorSnippet(text)}` : ""}`;
    }
  } catch (error) {
    creditsFailure = error?.message || String(error);
  }

  let keyRes;
  try {
    keyRes = await proxyAwareFetch(KEY_URL, { method: "GET", headers }, proxyOptions);
  } catch (error) {
    return { message: `OpenRouter error: ${error?.message || error}` };
  }

  if (keyRes.status === 401 || keyRes.status === 403) {
    return { plan: "OpenRouter", message: "OpenRouter authentication failed. Check the API key." };
  }
  if (!keyRes.ok) {
    const text = await keyRes.text().catch(() => "");
    return { plan: "OpenRouter", message: `OpenRouter key API error (${keyRes.status})${text ? `: ${errorSnippet(text)}` : ""}` };
  }

  const keyBody = await readJson(keyRes);
  const keyData = keyBody?.data;
  if (!keyData || typeof keyData !== "object") {
    return { plan: "OpenRouter", message: "OpenRouter key response was not JSON." };
  }

  const quotas = {};

  // Account credit balance (if /credits is available for this key).
  if (creditsData) {
    const totalCredits = toFiniteNumber(creditsData.total_credits, 0);
    const totalUsage = toFiniteNumber(creditsData.total_usage, 0);
    const balance = Math.max(0, totalCredits - totalUsage);
    quotas["Balance (USD)"] = {
      used: 0,
      total: balance,
      remainingPercentage: balance > 0 ? 100 : 0,
      resetAt: null,
      unlimited: false,
      isCreditBalance: true,
      currency: "USD",
    };
  }

  // Per-key spend cap (when the key has a finite limit).
  const limit = keyData.limit == null ? null : toFiniteNumber(keyData.limit, 0);
  const limitRemaining = keyData.limit_remaining == null ? null : toFiniteNumber(keyData.limit_remaining, 0);
  const usage = Math.max(0, toFiniteNumber(keyData.usage, 0));
  if (limit != null && limit > 0) {
    const budget = keyData.effective_budget && typeof keyData.effective_budget === "object"
      ? keyData.effective_budget
      : null;
    const spentInWindow = budget && budget.spend_usd != null
      ? Math.max(0, toFiniteNumber(budget.spend_usd, 0))
      : limitRemaining != null
        ? Math.max(0, limit - limitRemaining)
        : usage;
    const remaining = limitRemaining != null
      ? Math.max(0, limitRemaining)
      : Math.max(0, limit - spentInWindow);
    quotas["Key spend limit"] = {
      used: spentInWindow,
      total: limit,
      remainingPercentage: Math.max(0, Math.min(100, (remaining / limit) * 100)),
      resetAt: budget?.resets_at || null,
      unlimited: false,
      unit: "USD",
    };
  } else {
    // No cap configured: still show what this key has spent so the card is useful.
    quotas["Key usage"] = {
      used: usage,
      total: 0,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: true,
      unit: "USD",
    };
  }

  // Free-model daily request counter (free and paid keys; resets each UTC day).
  const freeRequests = keyData.free_model_daily_requests;
  if (freeRequests && typeof freeRequests === "object") {
    const frLimit = toFiniteNumber(freeRequests.limit, 0);
    const frUsed = Math.max(0, toFiniteNumber(freeRequests.used, 0));
    quotas["Free requests"] = {
      used: frUsed,
      total: frLimit > 0 ? frLimit : 0,
      remainingPercentage: frLimit > 0 ? Math.max(0, Math.min(100, ((frLimit - frUsed) / frLimit) * 100)) : 100,
      resetAt: nextUtcMidnight(),
      unlimited: false,
      unit: "requests",
    };
  }

  const result = {
    plan: "OpenRouter",
    subscriptionTier: keyData.is_free_tier === true ? "openrouter_free" : "openrouter_paid",
    quotas,
  };
  if (Object.keys(quotas).length === 0) {
    return { plan: "OpenRouter", message: `OpenRouter returned no usage data${creditsFailure ? ` (credits: ${creditsFailure})` : ""}.` };
  }
  return result;
}
