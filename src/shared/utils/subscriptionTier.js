// Normalizes the subscription tier a provider reports for an OAuth account
// into a short label + badge variant. Sources, in priority order:
//   1. live usage response `plan` (fresh on every quota fetch)
//   2. providerSpecificData.subscriptionTier (stored at login / refresh)
//   3. providerSpecificData.chatgptPlanType (Codex, stored at login)
// Unknown values pass through verbatim so new tiers still show something.

const TIER_LABELS = {
  // Claude (organization.rate_limit_tier / organization_type from /api/oauth/profile)
  default_claude_max_20x: { label: "Max 20×", variant: "primary" },
  default_claude_max_5x: { label: "Max 5×", variant: "primary" },
  default_claude_ai: { label: "Pro", variant: "info" },
  default_claude_free: { label: "Free", variant: "default" },
  default_claude_zero: { label: "Enterprise", variant: "info" },
  claude_max: { label: "Max", variant: "primary" },
  max: { label: "Max", variant: "primary" },
  claude_pro: { label: "Pro", variant: "info" },
  pro: { label: "Pro", variant: "info" },
  claude_team: { label: "Team", variant: "info" },
  team: { label: "Team", variant: "info" },
  claude_enterprise: { label: "Enterprise", variant: "info" },
  enterprise: { label: "Enterprise", variant: "info" },
  free: { label: "Free", variant: "default" },
  // Codex / ChatGPT plan_type
  plus: { label: "Plus", variant: "info" },
  business: { label: "Business", variant: "info" },
  // OpenRouter key info
  openrouter_free: { label: "Free tier", variant: "default" },
  openrouter_paid: { label: "Paid", variant: "success" },
};

// Placeholder plans some usage handlers return; not a real tier.
const IGNORED = new Set(["claude code", "unknown", ""]);

export function getSubscriptionTier(connection, usagePlan = null) {
  const candidates = [
    usagePlan,
    connection?.providerSpecificData?.subscriptionTier,
    connection?.providerSpecificData?.chatgptPlanType,
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const key = raw.trim().toLowerCase();
    if (IGNORED.has(key)) continue;
    const known = TIER_LABELS[key];
    if (known) return { ...known, raw };
    return { label: raw.trim(), variant: "default", raw };
  }
  return null;
}
