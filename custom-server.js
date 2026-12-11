const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const net = require("net");
const { pathToFileURL } = require("url");

const origCreate = http.createServer.bind(http);

// Per-process secret proving x-9r-real-ip was stamped below rather than sent by the client.
// A bare `next start` / `next dev` never loads this file, so it cannot produce a matching
// header even though the env var is inherited by child processes. Named like x-9r-cli-token
// so the request-detail header sanitizer redacts it too.
const PEER_TOKEN = crypto.randomBytes(24).toString("hex");
process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;

let backgroundRefreshStarted = false;

function startBackgroundTokenRefreshFromCustomServer() {
  if (backgroundRefreshStarted) return;
  backgroundRefreshStarted = true;
  // Prefer source path (repo / standalone that still has src). Fail-open if missing
  // — initializeApp also starts the same scheduler when the Next app boots.
  const modPath = path.join(__dirname, "src", "sse", "services", "backgroundTokenRefresh.js");
  import(pathToFileURL(modPath).href)
    .then((m) => {
      try {
        m.startBackgroundTokenRefresh();
      } catch (e) {
        console.error("[BackgroundTokenRefresh] start failed:", e && e.message ? e.message : e);
      }
      const stop = () => {
        try {
          m.stopBackgroundTokenRefresh();
        } catch {
          /* ignore */
        }
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((e) => {
      // Expected in published CLI standalone (src/ not on disk). App bootstrap covers it.
      if (process.env.DEBUG_BACKGROUND_TOKEN_REFRESH) {
        console.error("[BackgroundTokenRefresh] import failed:", e && e.message ? e.message : e);
      }
    });
}

// ─── Trusted reverse proxies ────────────────────────────────────────────────
// Forwarding headers are client-controlled unless a proxy we trust wrote them.
// Loopback is always trusted; TRUSTED_PROXIES adds more peers (comma-separated
// IPs / CIDRs, plus the keywords "loopback" and "private") — e.g. the Docker
// bridge a same-host reverse proxy connects from.
const MAX_CHAIN_LEN = 512;
const MAX_XFF_HOPS = 32;

// "1.2.3.4", "1.2.3.4:5678", "[::1]:80", "::ffff:1.2.3.4", "fe80::1%eth0" → canonical IP or "".
function normalizeIp(raw) {
  if (raw == null) return "";
  let s = String(raw).trim().toLowerCase();
  if (!s) return "";
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end === -1) return "";
    s = s.slice(1, end);
  } else if (s.indexOf(":") !== -1 && s.indexOf(":") === s.lastIndexOf(":") && s.indexOf(".") !== -1) {
    s = s.slice(0, s.indexOf(":")); // IPv4 with port
  }
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);
  if (net.isIPv4(s)) return s;
  if (!net.isIPv6(s)) return "";
  const mapped = s.match(/^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/) || s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped && net.isIPv4(mapped[1])) return mapped[1];
  return s;
}

function ipToBigInt(ip) {
  if (net.isIPv4(ip)) {
    return { v: 4, n: ip.split(".").reduce((acc, o) => (acc << 8n) + BigInt(parseInt(o, 10)), 0n) };
  }
  if (!net.isIPv6(ip)) return null;
  let s = ip;
  let tail = [];
  const lastColon = s.lastIndexOf(":");
  const maybeV4 = s.slice(lastColon + 1);
  if (net.isIPv4(maybeV4)) {
    const o = maybeV4.split(".").map((x) => parseInt(x, 10));
    tail = [((o[0] << 8) | o[1]).toString(16), ((o[2] << 8) | o[3]).toString(16)];
    s = s.slice(0, lastColon + 1) + "0:0";
  }
  const [head, rest] = s.split("::");
  const h = head ? head.split(":") : [];
  const r = rest !== undefined ? (rest ? rest.split(":") : []) : null;
  let groups = r === null ? h : [...h, ...Array(8 - h.length - r.length).fill("0"), ...r];
  if (tail.length) groups = [...groups.slice(0, 6), ...tail];
  if (groups.length !== 8) return null;
  return { v: 6, n: groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g || "0", 16)), 0n) };
}

function parseCidr(entry) {
  const [addr, prefixRaw] = String(entry).trim().split("/");
  const ip = normalizeIp(addr);
  const parsed = ip ? ipToBigInt(ip) : null;
  if (!parsed) return null;
  const bits = parsed.v === 4 ? 32 : 128;
  const prefix = prefixRaw === undefined ? bits : Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;
  const shift = BigInt(bits - prefix);
  return { v: parsed.v, shift, base: parsed.n >> shift };
}

const KEYWORD_RANGES = {
  loopback: ["127.0.0.0/8", "::1/128"],
  private: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"],
};

function parseTrustedProxies(value) {
  const ranges = KEYWORD_RANGES.loopback.map(parseCidr);
  for (const raw of String(value || "").split(",")) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    const list = KEYWORD_RANGES[entry] || [entry];
    for (const item of list) {
      const r = parseCidr(item);
      if (r) ranges.push(r);
      else console.warn(`[custom-server] TRUSTED_PROXIES: ignoring invalid entry "${item}"`);
    }
  }
  return ranges;
}

function isTrustedIp(ip, ranges) {
  const parsed = ipToBigInt(ip);
  if (!parsed) return false;
  return ranges.some((r) => r.v === parsed.v && (parsed.n >> r.shift) === r.base);
}

function headerString(v) {
  if (v == null) return "";
  return Array.isArray(v) ? v.join(", ") : String(v);
}

// Resolve the end-client IP for one request. Forwarding headers count only when the TCP
// peer is a trusted proxy; then X-Forwarded-For is walked right-to-left (each proxy appends
// the address it saw) and the first untrusted hop is the client, so a client-prepended
// entry can never win. X-Real-IP / CF-Connecting-IP are used only when XFF is absent.
function resolveClientIp(socketIp, headers, ranges) {
  const peer = normalizeIp(socketIp) || String(socketIp || "");
  const xff = headerString(headers["x-forwarded-for"]);
  const xRealIp = headerString(headers["x-real-ip"]);
  const cfIp = headerString(headers["cf-connecting-ip"]);
  const chain = { xff, xRealIp, cfIp };
  if (!isTrustedIp(peer, ranges)) return { ip: peer, peer, source: "socket", chain };

  if (xff) {
    const hops = xff.split(",").slice(-MAX_XFF_HOPS);
    let candidate = "";
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = normalizeIp(hops[i]);
      if (!hop) break; // garbage hop: stop at the nearest hop we could verify
      candidate = hop;
      if (!isTrustedIp(hop, ranges)) break;
    }
    if (candidate) return { ip: candidate, peer, source: "x-forwarded-for", chain };
  } else {
    const real = normalizeIp(xRealIp);
    if (real) return { ip: real, peer, source: "x-real-ip", chain };
    const cf = normalizeIp(cfIp);
    if (cf) return { ip: cf, peer, source: "cf-connecting-ip", chain };
  }
  return { ip: peer, peer, source: "socket", chain };
}

function encodeChain(chain) {
  const parts = {};
  if (chain.xff) parts.xff = chain.xff.slice(0, MAX_CHAIN_LEN);
  if (chain.xRealIp) parts.xRealIp = chain.xRealIp.slice(0, 128);
  if (chain.cfIp) parts.cfIp = chain.cfIp.slice(0, 128);
  return Object.keys(parts).length ? encodeURIComponent(JSON.stringify(parts)) : "";
}

const TRUSTED_RANGES = parseTrustedProxies(process.env.TRUSTED_PROXIES);

// Headers this wrapper owns. Client-supplied copies are always dropped first.
const STAMPED_HEADERS = ["x-9r-real-ip", "x-9r-via-proxy", "x-9r-peer-token", "x-9r-peer-ip", "x-9r-ip-source", "x-9r-fwd-chain"];

// Wrap Next standalone HTTP server: derive client IP from the TCP socket
// (unspoofable) and strip client-supplied forwarding headers so downstream
// rate-limiting keys on the real peer address instead of attacker-controlled XFF.
http.createServer = (...args) => {
  const handler = args.find((a) => typeof a === "function");
  const rest = args.filter((a) => typeof a !== "function");
  if (!handler) return origCreate(...args);
  const wrapped = (req, res) => {
    const socketIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : "";
    const viaProxy = !!(req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || req.headers["cf-connecting-ip"]);
    let resolved;
    try {
      resolved = resolveClientIp(socketIp, req.headers, TRUSTED_RANGES);
    } catch {
      resolved = { ip: socketIp, peer: socketIp, source: "socket", chain: {} };
    }
    for (const h of STAMPED_HEADERS) delete req.headers[h];
    delete req.headers["x-forwarded-for"];
    delete req.headers["x-real-ip"];
    delete req.headers["cf-connecting-ip"];
    req.headers["x-9r-real-ip"] = resolved.ip;
    req.headers["x-9r-peer-ip"] = resolved.peer;
    req.headers["x-9r-ip-source"] = resolved.source;
    const chain = encodeChain(resolved.chain || {});
    if (chain) req.headers["x-9r-fwd-chain"] = chain;
    req.headers["x-9r-peer-token"] = PEER_TOKEN;
    if (viaProxy) req.headers["x-9r-via-proxy"] = "1";
    return handler(req, res);
  };
  const server = origCreate(...rest, wrapped);
  server.once("listening", () => {
    startBackgroundTokenRefreshFromCustomServer();
  });
  const origEmit = server.emit;
  // JBR 25 sends h2c upgrades that the HTTP/1.1 server would otherwise close.
  server.emit = function (event, ...eventArgs) {
    const [req, socket, head] = eventArgs;
    if (event !== "upgrade" || String(req.headers.upgrade || "").toLowerCase() !== "h2c") {
      return origEmit.call(this, event, ...eventArgs);
    }

    const contentLength = Number(req.headers["content-length"] || 0);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      socket.destroy();
      return true;
    }
    const chunks = [head];
    let received = head.length;
    const serve = () => {
      // Replay the upgraded request through the existing HTTP/1.1 handler.
      const replay = new http.IncomingMessage(socket);
      Object.assign(replay, { method: req.method, url: req.url, headers: req.headers, complete: true });
      if (received) replay.push(Buffer.concat(chunks, received).subarray(0, contentLength));
      replay.push(null);
      const res = new http.ServerResponse(replay);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      res.once("finish", () => socket.end());
      Promise.resolve().then(() => wrapped(replay, res)).catch((error) => {
        console.error("Failed to downgrade h2c request", error);
        socket.destroy();
      });
    };
    if (received >= contentLength) serve();
    else {
      socket.on("data", function readBody(chunk) {
        chunks.push(chunk);
        received += chunk.length;
        if (received < contentLength) return;
        socket.off("data", readBody);
        serve();
      });
      socket.resume();
    }
    delete req.headers.upgrade;
    delete req.headers["http2-settings"];
    req.headers.connection = "close";
    return true;
  };
  return server;
};

module.exports.__test__ = { normalizeIp, parseTrustedProxies, isTrustedIp, resolveClientIp };

if (require.main === module) {
  const standalone = path.join(__dirname, "server.js");
  if (fs.existsSync(standalone)) {
    require(standalone);
  } else {
    // Repo checkout has no standalone build next to us. `next start` builds its HTTP
    // server in-process, so the wrapper above still sanitizes every request.
    const nextBin = require.resolve("next/dist/bin/next");
    process.argv = [process.argv[0], nextBin, "start", ...process.argv.slice(2)];
    require(nextBin);
  }
}
