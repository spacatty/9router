import { CLAUDE_CONFIG } from "../constants/oauth.js";
import { PROVIDERS } from "open-sse/providers/index.js";

const CLAUDE_PROFILE_URL = PROVIDERS.claude?.usage?.profileUrl || "https://api.anthropic.com/api/oauth/profile";

const claude = {
  config: CLAUDE_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge) => {
    const params = new URLSearchParams({
      code: "true",
      client_id: config.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: config.scopes.join(" "),
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
      state: state,
    });
    return `${config.authorizeUrl}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state) => {
    // Parse code - may contain state after #
    let authCode = code;
    let codeState = "";
    if (authCode.includes("#")) {
      const parts = authCode.split("#");
      authCode = parts[0];
      codeState = parts[1] || "";
    }

    const response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code: authCode,
        state: codeState || state,
        grant_type: "authorization_code",
        client_id: config.clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Token exchange failed: ${error}`);
    }

    return await response.json();
  },
  // Best-effort: read the live subscription tier right at login so the
  // connection row can show it before the first quota refresh.
  postExchange: async (tokens) => {
    if (!tokens?.access_token) return null;
    try {
      const response = await fetch(CLAUDE_PROFILE_URL, {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${tokens.access_token}`,
          "anthropic-beta": "oauth-2025-04-20",
          "anthropic-version": "2023-06-01",
          "Accept": "application/json",
        },
      });
      if (!response.ok) return null;
      const data = await response.json();
      const org = data?.organization && typeof data.organization === "object" ? data.organization : {};
      const tier = org.rate_limit_tier || org.organization_type || null;
      if (!tier && !org.plan_display_name) return null;
      return {
        subscriptionTier: tier ? String(tier) : null,
        planDisplayName: org.plan_display_name ? String(org.plan_display_name) : null,
      };
    } catch {
      return null;
    }
  },
  mapTokens: (tokens, extra) => {
    const psd = {};
    if (extra?.subscriptionTier) psd.subscriptionTier = extra.subscriptionTier;
    if (extra?.planDisplayName) psd.subscriptionPlanName = extra.planDisplayName;
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresIn: tokens.expires_in,
      scope: tokens.scope,
      ...(Object.keys(psd).length ? { providerSpecificData: psd } : {}),
    };
  },
};

export default claude;
