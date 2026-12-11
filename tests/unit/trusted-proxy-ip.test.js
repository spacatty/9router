// Trusted-proxy client IP resolution in custom-server.js (TRUSTED_PROXIES).
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { __test__: cs } = require("../../custom-server.js");
const { normalizeIp, parseTrustedProxies, isTrustedIp, resolveClientIp } = cs;

const LOOPBACK_ONLY = parseTrustedProxies("");
const DOCKER = parseTrustedProxies("172.17.0.0/16");

describe("normalizeIp", () => {
  it("canonicalizes common socket/header forms", () => {
    expect(normalizeIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(normalizeIp("203.0.113.5:4444")).toBe("203.0.113.5");
    expect(normalizeIp("[2001:db8::1]:443")).toBe("2001:db8::1");
    expect(normalizeIp("fe80::1%eth0")).toBe("fe80::1");
    expect(normalizeIp(" 10.0.0.1 ")).toBe("10.0.0.1");
  });
  it("rejects non-IPs", () => {
    expect(normalizeIp("unknown")).toBe("");
    expect(normalizeIp("evil.example.com")).toBe("");
    expect(normalizeIp("1.2.3.4.5")).toBe("");
    expect(normalizeIp("")).toBe("");
  });
});

describe("parseTrustedProxies / isTrustedIp", () => {
  it("always trusts loopback", () => {
    expect(isTrustedIp("127.0.0.1", LOOPBACK_ONLY)).toBe(true);
    expect(isTrustedIp("127.8.9.10", LOOPBACK_ONLY)).toBe(true);
    expect(isTrustedIp("::1", LOOPBACK_ONLY)).toBe(true);
    expect(isTrustedIp("172.17.0.2", LOOPBACK_ONLY)).toBe(false);
  });
  it("matches CIDRs and single IPs, v4 and v6", () => {
    const r = parseTrustedProxies("172.17.0.0/16, 10.1.2.3, fd00::/8");
    expect(isTrustedIp("172.17.200.1", r)).toBe(true);
    expect(isTrustedIp("172.18.0.1", r)).toBe(false);
    expect(isTrustedIp("10.1.2.3", r)).toBe(true);
    expect(isTrustedIp("10.1.2.4", r)).toBe(false);
    expect(isTrustedIp("fd12:3456::1", r)).toBe(true);
    expect(isTrustedIp("2001:db8::1", r)).toBe(false);
  });
  it("supports the private keyword and ignores garbage entries", () => {
    const r = parseTrustedProxies("private, not-an-ip, 1.2.3.4/99");
    expect(isTrustedIp("192.168.1.10", r)).toBe(true);
    expect(isTrustedIp("8.8.8.8", r)).toBe(false);
    expect(isTrustedIp("1.2.3.4", r)).toBe(false);
  });
});

describe("resolveClientIp", () => {
  it("uses the socket and ignores forwarding headers from an untrusted peer (spoof attempt)", () => {
    const r = resolveClientIp("198.51.100.7", { "x-forwarded-for": "127.0.0.1", "x-real-ip": "1.1.1.1", "cf-connecting-ip": "2.2.2.2" }, DOCKER);
    expect(r.ip).toBe("198.51.100.7");
    expect(r.source).toBe("socket");
    expect(r.chain.xff).toBe("127.0.0.1"); // raw chain still recorded for forensics
  });

  it("docker bridge proxy is untrusted by default: socket IP wins", () => {
    const r = resolveClientIp("172.17.0.5", { "x-forwarded-for": "203.0.113.9" }, LOOPBACK_ONLY);
    expect(r.ip).toBe("172.17.0.5");
  });

  it("docker bridge proxy trusted via TRUSTED_PROXIES: XFF client is used", () => {
    const r = resolveClientIp("::ffff:172.17.0.5", { "x-forwarded-for": "203.0.113.9" }, DOCKER);
    expect(r.ip).toBe("203.0.113.9");
    expect(r.peer).toBe("172.17.0.5");
    expect(r.source).toBe("x-forwarded-for");
  });

  it("client-prepended XFF cannot choose the IP (proxy appends the real one)", () => {
    // nginx $proxy_add_x_forwarded_for yields "<client-supplied...>, <real client>"
    const r = resolveClientIp("172.17.0.5", { "x-forwarded-for": "127.0.0.1, 6.6.6.6, 203.0.113.9" }, DOCKER);
    expect(r.ip).toBe("203.0.113.9");
  });

  it("skips trusted hops in a multi-proxy chain", () => {
    const r = resolveClientIp("127.0.0.1", { "x-forwarded-for": "203.0.113.9, 172.17.0.9" }, DOCKER);
    expect(r.ip).toBe("203.0.113.9");
  });

  it("stops at a garbage hop and falls back to the peer", () => {
    const r = resolveClientIp("172.17.0.5", { "x-forwarded-for": "203.0.113.9, not-an-ip" }, DOCKER);
    expect(r.ip).toBe("172.17.0.5");
  });

  it("uses X-Real-IP then CF-Connecting-IP only when XFF is absent", () => {
    expect(resolveClientIp("127.0.0.1", { "x-real-ip": "203.0.113.1" }, LOOPBACK_ONLY).ip).toBe("203.0.113.1");
    expect(resolveClientIp("127.0.0.1", { "cf-connecting-ip": "203.0.113.2" }, LOOPBACK_ONLY).ip).toBe("203.0.113.2");
    expect(resolveClientIp("127.0.0.1", { "x-real-ip": "garbage" }, LOOPBACK_ONLY).ip).toBe("127.0.0.1");
  });

  it("a trusted peer with every hop trusted resolves to the leftmost hop", () => {
    expect(resolveClientIp("127.0.0.1", { "x-forwarded-for": "172.17.0.3" }, DOCKER).ip).toBe("172.17.0.3");
  });
});
