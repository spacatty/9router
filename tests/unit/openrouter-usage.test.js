import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const CREDITS_URL = "https://openrouter.ai/api/v1/credits";
const KEY_URL = "https://openrouter.ai/api/v1/key";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CREDITS = { data: { total_credits: 100.5, total_usage: 25.75 } };
const KEY_WITH_LIMIT = {
  data: {
    label: "sk-or-v1-abc...123",
    limit: 50,
    limit_remaining: 30,
    limit_reset: "monthly",
    usage: 120,
    usage_daily: 2,
    is_free_tier: false,
    effective_budget: { spend_usd: 20, remaining_usd: 30, reset_interval: "monthly", resets_at: "2027-01-01T00:00:00.000Z" },
  },
};

describe("openrouter registry usage flags", () => {
  it("is listed for the apikey quota dashboard", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("openrouter");
    expect(USAGE_APIKEY_PROVIDERS).toContain("openrouter");
  });
});

describe("getUsageForProvider(openrouter)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads account credits and key limit with the Bearer key", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(CREDITS))
      .mockResolvedValueOnce(jsonResponse(KEY_WITH_LIMIT));

    const usage = await getUsageForProvider({ provider: "openrouter", apiKey: "sk-or-v1-test" });

    expect(proxyAwareFetch.mock.calls[0][0]).toBe(CREDITS_URL);
    expect(proxyAwareFetch.mock.calls[1][0]).toBe(KEY_URL);
    for (const call of proxyAwareFetch.mock.calls) {
      expect(call[1].headers.Authorization).toBe("Bearer sk-or-v1-test");
    }
    expect(usage.plan).toBe("OpenRouter");
    expect(usage.subscriptionTier).toBe("openrouter_paid");
    expect(usage.quotas["Balance (USD)"]).toMatchObject({
      total: 74.75,
      used: 0,
      remainingPercentage: 100,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.quotas["Key spend limit"]).toMatchObject({
      used: 20,
      total: 50,
      remainingPercentage: 60,
      resetAt: "2027-01-01T00:00:00.000Z",
      unit: "USD",
    });
  });

  it("derives key spend from limit - limit_remaining when effective_budget is absent", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(CREDITS))
      .mockResolvedValueOnce(jsonResponse({ data: { limit: 50, limit_remaining: 30, usage: 120, is_free_tier: true } }));

    const usage = await getUsageForProvider({ provider: "openrouter", apiKey: "sk-or-test" });
    expect(usage.subscriptionTier).toBe("openrouter_free");
    expect(usage.quotas["Key spend limit"]).toMatchObject({ used: 20, total: 50, remainingPercentage: 60 });
  });

  it("still returns key usage when /credits is forbidden for an inference key", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: { message: "Only management keys can perform this operation" } }, 403))
      .mockResolvedValueOnce(jsonResponse({ data: { usage: 12.5, limit: null, limit_remaining: null, is_free_tier: false } }));

    const usage = await getUsageForProvider({ provider: "openrouter", apiKey: "sk-or-test" });
    expect(usage.message).toBeUndefined();
    expect(usage.quotas["Balance (USD)"]).toBeUndefined();
    expect(usage.quotas["Key usage"]).toMatchObject({ used: 12.5, unlimited: true, unit: "USD" });
  });

  it("returns auth failure on 401/403 from /key", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: "nope" }, 403))
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));

    const usage = await getUsageForProvider({ provider: "openrouter", apiKey: "bad" });
    expect(usage.message).toMatch(/authentication failed/i);
    expect(usage.quotas).toBeUndefined();
  });

  it("returns a message for missing key, non-JSON key body, API error and network failure", async () => {
    const missing = await getUsageForProvider({ provider: "openrouter" });
    expect(missing.message).toMatch(/api key/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();

    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(CREDITS))
      .mockResolvedValueOnce(new Response("not json", { status: 200 }));
    expect((await getUsageForProvider({ provider: "openrouter", apiKey: "k" })).message).toMatch(/not JSON/i);

    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(CREDITS))
      .mockResolvedValueOnce(jsonResponse({ error: { message: "boom" } }, 500));
    expect((await getUsageForProvider({ provider: "openrouter", apiKey: "k" })).message).toMatch(/key API error \(500\)/);

    proxyAwareFetch
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockRejectedValueOnce(new Error("ECONNRESET"));
    expect((await getUsageForProvider({ provider: "openrouter", apiKey: "k" })).message).toMatch(/ECONNRESET/);
  });
});

describe("parseQuotaData(openrouter)", () => {
  it("forwards credit balance and key spend limit fields", async () => {
    vi.clearAllMocks();
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(CREDITS))
      .mockResolvedValueOnce(jsonResponse(KEY_WITH_LIMIT));
    const usage = await getUsageForProvider({ provider: "openrouter", apiKey: "k" });
    const rows = parseQuotaData("openrouter", usage);
    expect(rows.map((r) => r.name)).toEqual(["Balance (USD)", "Key spend limit"]);
    expect(rows[0]).toMatchObject({ total: 74.75, isCreditBalance: true, currency: "USD" });
    expect(rows[1]).toMatchObject({ used: 20, total: 50, remainingPercentage: 60, unit: "USD" });
  });
});
