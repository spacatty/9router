// Claude subscription tier: live profile lookup, stored fallback, and badge mapping.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getClaudeProfile, getClaudeUsage } from "../../open-sse/services/usage/claude.js";
import { getSubscriptionTier } from "../../src/shared/utils/subscriptionTier.js";
import claudeOAuth from "../../src/lib/oauth/providers/claude.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

const PROFILE = {
  account: { uuid: "acc-1", email: "user@example.com" },
  organization: {
    organization_type: "claude_max",
    rate_limit_tier: "default_claude_max_20x",
    plan_display_name: "Ultra",
  },
};

let tokenSeq = 0;
let token;

beforeEach(() => {
  vi.clearAllMocks();
  token = `sk-ant-oat01-tierTestToken${++tokenSeq}AAAAAAAAAAAA`;
});

describe("getSubscriptionTier", () => {
  it("maps the real Claude rate-limit tier ids", () => {
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "default_claude_max_20x" } })).toMatchObject({ label: "Max 20×", variant: "primary" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "default_claude_max_5x" } })).toMatchObject({ label: "Max 5×" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "default_claude_ai" } })).toMatchObject({ label: "Pro", variant: "info" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "default_claude_free" } })).toMatchObject({ label: "Free" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "default_claude_zero" } })).toMatchObject({ label: "Enterprise" });
    expect(getSubscriptionTier({ providerSpecificData: { chatgptPlanType: "plus" } })).toMatchObject({ label: "Plus" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "openrouter_paid" } })).toMatchObject({ label: "Paid" });
  });

  it("prefers the live usage tier over the stored value and ignores placeholders", () => {
    expect(getSubscriptionTier(
      { providerSpecificData: { subscriptionTier: "default_claude_max_5x" } },
      "default_claude_max_20x",
    )).toMatchObject({ label: "Max 20×", raw: "default_claude_max_20x" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "default_claude_max_20x" } }, "Claude Code")).toMatchObject({ label: "Max 20×" });
    expect(getSubscriptionTier({ providerSpecificData: { subscriptionTier: "Claude Code" } }, "Claude Code")).toBeNull();
  });
});

describe("Claude profile lookup", () => {
  it("reads rate_limit_tier and plan_display_name from /api/oauth/profile", async () => {
    proxyAwareFetch.mockResolvedValueOnce(json(PROFILE));

    const profile = await getClaudeProfile(token);

    expect(proxyAwareFetch.mock.calls[0][0]).toBe("https://api.anthropic.com/api/oauth/profile");
    expect(proxyAwareFetch.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${token}`);
    expect(profile).toMatchObject({
      subscriptionTier: "default_claude_max_20x",
      planDisplayName: "Ultra",
      organizationType: "claude_max",
      email: "user@example.com",
    });
  });

  it("returns null without throwing on HTTP error / network error", async () => {
    proxyAwareFetch.mockResolvedValueOnce(json({ error: "no" }, 403));
    expect(await getClaudeProfile(token)).toBeNull();
    proxyAwareFetch.mockRejectedValueOnce(new Error("ECONNRESET"));
    expect(await getClaudeProfile(token)).toBeNull();
  });

  it("attaches the live tier only when includeProfile is requested", async () => {
    const route = async (url) => {
      if (String(url).includes("/api/oauth/usage")) {
        return json({ five_hour: { utilization: 10 }, seven_day: { utilization: 20 } });
      }
      if (String(url).includes("/api/oauth/profile")) return json(PROFILE);
      throw new Error(`unexpected url ${url}`);
    };
    proxyAwareFetch.mockImplementation(route);

    const without = await getClaudeUsage(`${token}-plain`);
    expect(without.subscriptionTier).toBeUndefined();
    expect(proxyAwareFetch.mock.calls.some(([url]) => String(url).includes("/profile"))).toBe(false);

    proxyAwareFetch.mockClear();
    const withProfile = await getClaudeUsage(`${token}-with`, null, { includeProfile: true });
    expect(withProfile.quotas["session (5h)"].used).toBe(10);
    expect(withProfile.subscriptionTier).toBe("default_claude_max_20x");
    expect(withProfile.planDisplayName).toBe("Ultra");
    expect(proxyAwareFetch.mock.calls.some(([url]) => String(url).includes("/api/oauth/profile"))).toBe(true);
  });
});

describe("Claude OAuth login enrichment", () => {
  it("stores the tier read at login and maps it into providerSpecificData", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => json(PROFILE));
    try {
      const extra = await claudeOAuth.postExchange({ access_token: "tok" });
      expect(extra).toEqual({ subscriptionTier: "default_claude_max_20x", planDisplayName: "Ultra" });
      const mapped = claudeOAuth.mapTokens({ access_token: "a", refresh_token: "r", expires_in: 10, scope: "s" }, extra);
      expect(mapped).toMatchObject({
        accessToken: "a",
        refreshToken: "r",
        providerSpecificData: { subscriptionTier: "default_claude_max_20x", subscriptionPlanName: "Ultra" },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("never fails login when the profile call fails", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => { throw new Error("network down"); });
    try {
      expect(await claudeOAuth.postExchange({ access_token: "tok" })).toBeNull();
      const mapped = claudeOAuth.mapTokens({ access_token: "a" }, null);
      expect(mapped.providerSpecificData).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
