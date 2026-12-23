// Shared helpers for OddsVault Vercel functions. Zero dependencies, Node 22 (global fetch).
// Lives in api/_lib (underscore dir = not a route, not served statically).
const HOSTS = {
  sportybet: "https://www.sportybet.com",
  msport: "https://www.msport.com",
};

function headersFor(host) {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    "Current-Country": "NG",
    "User-Agent":
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    Referer: host + "/ng/",
    Origin: host,
  };
}

// Simple in-memory rate limit per warm instance (best-effort; CDN cache does the heavy lifting).
const hits = new Map();
function rateLimited(key, limit = 30, windowMs = 60000) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) { hits.set(key, arr); return true; }
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) { for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k); }
  while (hits.size > 10000) hits.delete(hits.keys().next().value); // hard cap vs key-spray
  return false;
}

function clientKey(req) {
  const fwd = req.headers["x-vercel-forwarded-for"] || req.headers["x-real-ip"] || req.headers["x-forwarded-for"];
  return (Array.isArray(fwd) ? fwd[0] : fwd || req.socket?.remoteAddress || "unknown")
    .split(",")[0]
    .trim();
}

function send(res, status, body, cache) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (status === 429) res.setHeader("Retry-After", "60");
  if (cache) res.setHeader("Cache-Control", cache);
  else res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function bookieFetch(bookmaker, path, options = {}) {
  const host = HOSTS[bookmaker];
  const { timeoutMs = 15000, ...rest } = options;
  const r = await fetch(host + path, {
    ...rest,
    headers: { ...headersFor(host), ...(options.headers || {}) },
    signal: AbortSignal.timeout(Math.max(1000, Math.min(timeoutMs, 30000))),
  });
  const text = await r.text();
  if (text.length > 20 * 1024 * 1024) return { status: r.status, json: null, text: "upstream response too large" };
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON upstream (e.g. WAF page) */ }
  return { status: r.status, json, text: json ? null : text.slice(0, 300) };
}

// Constant-time secret compare (hash first so lengths don't leak / mismatch).
const crypto = require("crypto");
function secretEqual(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}
// POST guards: require JSON content-type; if an Origin header is present it
// must match Host (browsers always send it cross-origin; server routines /
// curl send none and are allowed through to their own auth/validation).
function isJsonRequest(req) {
  const ct = String(req.headers["content-type"] || "").toLowerCase();
  return ct.split(";")[0].trim() === "application/json";
}
function bodyTooLarge(req, maxBytes) {
  const n = Number(req.headers["content-length"]);
  if (Number.isFinite(n) && n > maxBytes) return true;
  const body = req.body;
  if (typeof body === "string") return Buffer.byteLength(body) > maxBytes;
  if (body && typeof body === "object") {
    try { return Buffer.byteLength(JSON.stringify(body)) > maxBytes; } catch { return true; }
  }
  return false;
}
function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(Array.isArray(origin) ? origin[0] : origin);
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
    return !!host && o.host === host && (o.protocol === "https:" || o.protocol === "http:");
  } catch { return false; }
}
// Only trust a bookmaker share URL if https on that bookie's own host;
// anything else (incl. http, other hosts, credentials) -> constructed fallback.
const SHARE_HOSTS = {
  sportybet: new Set(["www.sportybet.com", "sportybet.com"]),
  msport: new Set(["www.msport.com", "msport.com"]),
};
function safeShareUrl(raw, bookmaker, code) {
  const fallback = `${HOSTS[bookmaker]}/ng/?shareCode=${encodeURIComponent(code)}`;
  if (typeof raw !== "string" || raw.length > 500) return fallback;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return fallback;
    if (!SHARE_HOSTS[bookmaker] || !SHARE_HOSTS[bookmaker].has(u.hostname)) return fallback;
    return u.href;
  } catch { return fallback; }
}
// ---- Shared cache (owner approved 2026-12-23) ---------------------------
// One upstream fetch serves ALL users: (1) Vercel CDN shared cache via
// s-maxage (browser max-age=0 so no per-user stale copy), stale-while-
// revalidate + stale-if-error so expiry/failure never stampedes upstream;
// (2) in-process singleflight so concurrent misses on a warm instance
// share ONE upstream call; (3) per-endpoint memo with stale-if-error.
function sharedCache(sMaxAge, swr = 0, staleIfError = 0) {
  let v = "public, max-age=0, s-maxage=" + sMaxAge;
  if (swr) v += ", stale-while-revalidate=" + swr;
  if (staleIfError) v += ", stale-if-error=" + staleIfError;
  return v;
}
const inflight = new Map();
function singleflight(key, fn) {
  const hit = inflight.get(key);
  if (hit) return hit;
  if (inflight.size > 500) return Promise.resolve().then(fn); // key-spray guard
  const p = Promise.resolve().then(fn).finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
}
// Run a (req,res) handler against a capture res so wrappers can memoise /
// coalesce its JSON result and replay it to every user with the same key.
async function capture(handler, req) {
  const headers = {};
  let raw = "";
  const fake = { statusCode: 200,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    end(s) { raw = s || ""; } };
  await handler(req, fake);
  let body = null;
  try { body = JSON.parse(raw); } catch { /* non-JSON: body stays null */ }
  return { status: fake.statusCode, body, cache: headers["cache-control"] || null };
}

// Bounded Map cache: refresh recency on set, evict oldest past max.
function cacheSet(map, key, value, max) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

function isRateLimitPayload(json) {
  return json && (json.bizCode === 19411 || /rate limit/i.test(json.message || json.innerMsg || ""));
}

module.exports = { HOSTS, headersFor, rateLimited, clientKey, send, bookieFetch, isRateLimitPayload,
  secretEqual, isJsonRequest, originOk, bodyTooLarge, safeShareUrl, cacheSet,
  sharedCache, singleflight, capture };
