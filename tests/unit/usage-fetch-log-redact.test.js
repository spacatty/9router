import { describe, it, expect } from "vitest";
import {
  REDACTED,
  redactText,
  redactUrl,
  collectKnownSecrets,
} from "../../open-sse/services/usage/usageLogRedact.js";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

describe("usage-fetch log redactor", () => {
  it("scrubs JWTs, sk- keys and bearer strings from text", () => {
    const out = redactText(`token ${JWT} key sk-ant-oat01-AbCdEfGh12345678_xyz and Authorization: Bearer abcdefghijklmnop123`);
    expect(out).not.toContain(JWT);
    expect(out).not.toContain("sk-ant-oat01-AbCdEfGh12345678_xyz");
    expect(out).not.toContain("abcdefghijklmnop123");
    expect(out).toContain(REDACTED);
  });

  it("scrubs access_token / refresh_token JSON fields but keeps other fields", () => {
    const body = JSON.stringify({
      access_token: "opaque-access-value-1234",
      refresh_token: "opaque-refresh-value-5678",
      apiKey: "plainkeyvalue123",
      error: { type: "authentication_error", message: "Invalid bearer token" },
      utilization: 42,
    });
    const out = redactText(body);
    expect(out).not.toContain("opaque-access-value-1234");
    expect(out).not.toContain("opaque-refresh-value-5678");
    expect(out).not.toContain("plainkeyvalue123");
    expect(out).toContain("authentication_error");
    expect(out).toContain("Invalid bearer token");
    expect(out).toContain("42");
    // Still valid JSON after redaction
    expect(JSON.parse(out).access_token).toBe(REDACTED);
  });

  it("scrubs known secrets by value even when they have no recognizable shape", () => {
    const secret = "qwertyuiopasdfgh";
    const out = redactText(`upstream echoed ${secret} back`, [secret]);
    expect(out).toBe(`upstream echoed ${REDACTED} back`);
  });

  it("collects secrets from auth headers (with scheme stripped) and cookies, ignoring others", () => {
    const secrets = collectKnownSecrets({
      Authorization: "Bearer abc123def456ghi789",
      Cookie: "session=cookievalue12345; theme=dark",
      "x-api-key": "xkeyvalue987654",
      "Content-Type": "application/json",
      "User-Agent": "claude-cli/2.0.0 (external, cli)",
    });
    expect(secrets).toContain("abc123def456ghi789");
    expect(secrets).toContain("cookievalue12345");
    expect(secrets).toContain("xkeyvalue987654");
    expect(secrets).not.toContain("application/json");
    expect(secrets.some((s) => s.includes("claude-cli"))).toBe(false);
  });

  it("removes query-string secrets and userinfo from URLs, keeps the rest", () => {
    const out = redactUrl("https://user:pass@api.example.com/v1/usage?key=AIzaSyA1234567890abcdefghijk&access_token=xyz12345678&cedar_ember=1");
    expect(out).not.toContain("AIzaSyA1234567890abcdefghijk");
    expect(out).not.toContain("xyz12345678");
    expect(out).not.toContain("user:pass");
    expect(out).toContain("cedar_ember=1");
    expect(out).toContain("api.example.com/v1/usage");
    expect(out).toContain(`key=${REDACTED}`);
  });

  it("scrubs a token embedded in a URL path by value", () => {
    const out = redactUrl("https://api.example.com/v1/keys/secretpathtoken999/usage", ["secretpathtoken999"]);
    expect(out).not.toContain("secretpathtoken999");
  });

  it("leaves ordinary text alone and tolerates non-strings", () => {
    expect(redactText("Claude connected. Usage API requires admin permissions.")).toBe("Claude connected. Usage API requires admin permissions.");
    expect(redactText(null)).toBeNull();
    expect(redactUrl("not a url")).toBe("not a url");
  });
});
