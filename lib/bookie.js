// Shared helpers for OddsVault Vercel functions. Zero dependencies, Node 18+ (global fetch).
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
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(host + path, {
      ...options,
      headers: { ...headersFor(host), ...(options.headers || {}) },
      signal: ctrl.signal,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON upstream (e.g. WAF page) */ }
    return { status: r.status, json, text: json ? null : text.slice(0, 300) };
  } finally {
    clearTimeout(timer);
  }
}

function isRateLimitPayload(json) {
  return json && (json.bizCode === 19411 || /rate limit/i.test(json.message || json.innerMsg || ""));
}

module.exports = { HOSTS, headersFor, rateLimited, clientKey, send, bookieFetch, isRateLimitPayload };
