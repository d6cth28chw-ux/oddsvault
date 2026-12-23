// Web push: subscribe / unsubscribe / send.
// Storage: Vercel KV (Upstash REST) if KV_REST_API_URL+KV_REST_API_TOKEN set,
// else Vercel Blob if BLOB_READ_WRITE_TOKEN set. Without either, subscribe
// returns honest 503 setup-needed (client keeps the subscription locally and
// retries). Sender is protected by PUSH_ADMIN_SECRET (header only) + VAPID.
// Policy: ONLY "daily-ready" and "entered" (won) notifications. Cut/lost
// alerts are rejected here and in the service worker. Record page still
// shows losers transparently for that day.
// Security: subscription endpoints are server-fetched by web-push, so they
// are allowlisted to known push-service hosts (SSRF guard), length/key
// checked, and only {endpoint, keys:{p256dh,auth}} is ever stored.
const crypto = require("crypto");
const { send, rateLimited, clientKey, secretEqual, isJsonRequest, originOk, bodyTooLarge } = require("./_lib/bookie");

const MAX_SUBS = 10000;
const SEND_CONCURRENCY = 10;
const SEND_DEADLINE_MS = 45000; // stay inside the 60s function limit
const SEND_TIMEOUT_MS = 10000;

function storageKind() {
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) return "kv";
  if (process.env.BLOB_READ_WRITE_TOKEN) return "blob";
  return null;
}
async function kv(cmd) {
  const r = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.KV_REST_API_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    signal: AbortSignal.timeout(8000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("kv " + r.status);
  return j.result;
}
const BLOB_PATH = "oddsvault-push-subscriptions.json";
async function blobRead() {
  const { get } = require("@vercel/blob");
  const result = await get(BLOB_PATH, { access: "private", abortSignal: AbortSignal.timeout(10000) });
  if (!result || result.statusCode !== 200 || !result.stream) return {};
  const text = await new Response(result.stream).text();
  try { const o = JSON.parse(text); return o && typeof o === "object" && !Array.isArray(o) ? o : {}; } catch (_) { return {}; }
}
async function blobWrite(obj) {
  const { put } = require("@vercel/blob");
  await put(BLOB_PATH, JSON.stringify(obj), {
    access: "private", contentType: "application/json",
    addRandomSuffix: false, allowOverwrite: true,
    abortSignal: AbortSignal.timeout(10000),
  });
}
function subKey(endpoint) { return crypto.createHash("sha256").update(endpoint).digest("hex").slice(0, 32); }
async function saveSub(sub) {
  const k = subKey(sub.endpoint);
  if (storageKind() === "kv") {
    const exists = await kv(["HEXISTS", "ov:push:subs", k]);
    if (!exists && Number(await kv(["HLEN", "ov:push:subs"])) >= MAX_SUBS) {
      const e = new Error("subscription cap reached"); e.code = "SUB_CAP"; throw e;
    }
    await kv(["HSET", "ov:push:subs", k, JSON.stringify(sub)]);
  } else {
    const all = await blobRead();
    if (!Object.hasOwn(all, k) && Object.keys(all).length >= MAX_SUBS) {
      const e = new Error("subscription cap reached"); e.code = "SUB_CAP"; throw e;
    }
    all[k] = sub; await blobWrite(all);
  }
  return k;
}
async function deleteSub(endpoint) {
  const k = subKey(endpoint);
  if (storageKind() === "kv") await kv(["HDEL", "ov:push:subs", k]);
  else { const all = await blobRead(); delete all[k]; await blobWrite(all); }
}
async function allSubs() {
  if (storageKind() === "kv") {
    const flat = (await kv(["HGETALL", "ov:push:subs"])) || [];
    const out = [];
    for (let i = 1; i < flat.length && out.length < MAX_SUBS; i += 2) { try { out.push(JSON.parse(flat[i])); } catch (_) {} }
    return out;
  }
  return Object.values(await blobRead()).slice(0, MAX_SUBS);
}

// Known Web Push service hosts (Chrome/FCM, Firefox/Mozilla autopush,
// Safari/Apple, Edge/WNS). Anything else is not a real browser subscription.
const PUSH_HOSTS_EXACT = new Set([
  "fcm.googleapis.com", "android.googleapis.com",
  "updates.push.services.mozilla.com",
]);
const PUSH_HOST_SUFFIXES = [".push.apple.com", ".notify.windows.com", ".wns.windows.com", ".push.services.mozilla.com"];
function validEndpoint(endpoint) {
  if (typeof endpoint !== "string" || endpoint.length < 20 || endpoint.length > 600) return false;
  let u;
  try { u = new URL(endpoint); } catch (_) { return false; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const h = u.hostname.toLowerCase();
  return PUSH_HOSTS_EXACT.has(h) || PUSH_HOST_SUFFIXES.some((s) => h.endsWith(s));
}
function b64urlBytes(s, min, max) {
  if (typeof s !== "string" || s.length < 8 || s.length > 200) return false;
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(s)) return false;
  try {
    const n = Buffer.from(s, "base64url").length;
    return n >= min && n <= max;
  } catch (_) { return false; }
}
// Returns a sanitized {endpoint, keys:{p256dh,auth}} or null. Extra fields
// (expirationTime, attacker junk) are never stored.
function sanitizeSub(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  if (!validEndpoint(s.endpoint)) return null;
  const keys = s.keys;
  if (!keys || typeof keys !== "object") return null;
  // p256dh = uncompressed P-256 point (65 bytes); auth = 16-byte secret.
  if (!b64urlBytes(keys.p256dh, 65, 65)) return null;
  if (!b64urlBytes(keys.auth, 16, 32)) return null;
  return { endpoint: s.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}
function validSub(s) { return sanitizeSub(s) !== null; }
// Push click target: same-origin relative path only (no //host, no scheme,
// no backslash/control chars). Anything else falls back to the picks anchor.
function safePushUrl(raw) {
  const fallback = "/#picks";
  if (typeof raw !== "string" || !raw || raw.length > 200) return fallback;
  if (!/^\/(?![/\\])/.test(raw) || /[\s\\<>"'`\u0000-\u001f\u007f]/.test(raw)) return fallback;
  try {
    const u = new URL(raw, "https://oddsvault.local");
    if (u.origin !== "https://oddsvault.local") return fallback;
    return u.pathname + u.search + u.hash;
  } catch (_) { return fallback; }
}

async function handler(req, res) {
  const url = new URL(req.url, "https://oddsvault.local");
  const action = url.searchParams.get("action") || "";
  if (req.method === "GET" && action === "config") {
    return send(res, 200, {
      ok: true,
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY || null,
      storage: storageKind(),
      ready: !!(process.env.VAPID_PUBLIC_KEY && storageKind()),
      types: ["daily-ready", "entered"],
      note: "Only daily picks ready + entered (won) alerts. Never cut/lost alerts.",
    });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "POST only" });
  if (!isJsonRequest(req)) return send(res, 415, { ok: false, error: "Content-Type must be application/json." });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  if (bodyTooLarge(req, 16384)) return send(res, 413, { ok: false, error: "Request too large." });
  if (rateLimited("push:" + clientKey(req), 30)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (_) { body = {}; } }
  body = body && typeof body === "object" && !Array.isArray(body) ? body : {};

  if (action === "subscribe" || action === "unsubscribe") {
    if (!storageKind()) {
      return send(res, 503, {
        ok: false, setupNeeded: true,
        error: "Notification storage is not set up yet on the server. Your phone permission is saved on this device and we will retry automatically once storage is connected.",
      });
    }
    try {
      if (action === "subscribe") {
        const sub = sanitizeSub(body.subscription);
        if (!sub) return send(res, 400, { ok: false, error: "Invalid subscription." });
        await saveSub(sub);
        return send(res, 200, { ok: true, subscribed: true, types: ["daily-ready", "entered"] });
      }
      // Delete is hash-only (no fetch), so a plain https/length check is
      // enough and legacy endpoints can still unsubscribe.
      const ep = body.endpoint;
      if (typeof ep !== "string" || ep.length > 600 || !/^https:\/\//.test(ep)) {
        return send(res, 400, { ok: false, error: "endpoint required." });
      }
      await deleteSub(ep);
      return send(res, 200, { ok: true, unsubscribed: true });
    } catch (e) {
      if (e && e.code === "SUB_CAP") return send(res, 503, { ok: false, error: "Notification list is full right now. Try again later." });
      return send(res, 502, { ok: false, error: "Could not save subscription. Try again shortly." });
    }
  }

  if (action === "send") {
    // Header only — a secret in the JSON body would end up in logs/caches.
    if (!secretEqual(req.headers["x-push-secret"], process.env.PUSH_ADMIN_SECRET || "")) {
      return send(res, 401, { ok: false, error: "Unauthorized." });
    }
    const type = body.type || "";
    if (type !== "daily-ready" && type !== "entered") {
      return send(res, 400, { ok: false, error: "Only daily-ready and entered (won) notifications are allowed. Cut/lost alerts are never sent." });
    }
    if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
      return send(res, 503, { ok: false, setupNeeded: true, error: "VAPID keys not set in Vercel env." });
    }
    if (!storageKind()) return send(res, 503, { ok: false, setupNeeded: true, error: "Push storage not set up." });
    let webpush;
    try { webpush = require("web-push"); } catch (_) {
      return send(res, 503, { ok: false, error: "web-push dependency missing." });
    }
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:oddsvault@example.com",
      process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    const payload = JSON.stringify({
      type,
      title: String(body.title || (type === "entered" ? "OddsVault — pick entered ✅" : "OddsVault — today's picks ready")).slice(0, 80),
      body: String(body.body || "").slice(0, 180),
      url: safePushUrl(body.url),
      tag: "oddsvault-" + type + "-" + new Date().toISOString().slice(0, 10),
    });
    let subs;
    try { subs = await allSubs(); } catch (_) {
      return send(res, 502, { ok: false, error: "Could not load subscriptions." });
    }
    let sent = 0, failed = 0, pruned = 0, skippedInvalid = 0, notAttempted = 0;
    const deadline = Date.now() + SEND_DEADLINE_MS;
    let idx = 0;
    async function worker() {
      while (idx < subs.length) {
        if (Date.now() > deadline) { notAttempted += subs.length - idx; idx = subs.length; break; }
        const raw = subs[idx++];
        const sub = sanitizeSub(raw); // re-validate stored rows (legacy/junk)
        if (!sub) {
          skippedInvalid++;
          if (raw && typeof raw.endpoint === "string") { await deleteSub(raw.endpoint).catch(() => {}); pruned++; }
          continue;
        }
        try {
          await Promise.race([
            webpush.sendNotification(sub, payload, { timeout: SEND_TIMEOUT_MS, TTL: 3600 }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("push timeout")), SEND_TIMEOUT_MS + 2000)),
          ]);
          sent++;
        } catch (e) {
          failed++;
          if (e.statusCode === 404 || e.statusCode === 410) { await deleteSub(sub.endpoint).catch(() => {}); pruned++; }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, subs.length || 1) }, worker));
    return send(res, 200, {
      ok: true, type, subscribers: subs.length, sent, failed, pruned, skippedInvalid,
      ...(notAttempted ? { partial: true, notAttempted, warning: "Send deadline reached; some subscribers were not attempted." } : {}),
    });
  }
  return send(res, 400, { ok: false, error: "action must be config, subscribe, unsubscribe or send." });
}
module.exports = handler;
module.exports.validSub = validSub;
module.exports.sanitizeSub = sanitizeSub;
module.exports.validEndpoint = validEndpoint;
module.exports.safePushUrl = safePushUrl;
