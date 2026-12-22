// Web push: subscribe / unsubscribe / send.
// Storage: Vercel KV (Upstash REST) if KV_REST_API_URL+KV_REST_API_TOKEN set,
// else Vercel Blob if BLOB_READ_WRITE_TOKEN set. Without either, subscribe
// returns honest 503 setup-needed (client keeps the subscription locally and
// retries). Sender is protected by PUSH_ADMIN_SECRET and needs VAPID keys.
// Owner rule: ONLY "daily-ready" and "entered" (won) notifications. Cut/lost
// alerts are rejected here and in the service worker. Record page still
// shows losers transparently for that day.
const crypto = require("crypto");
const { send, rateLimited, clientKey } = require("../lib/bookie");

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
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("kv " + r.status);
  return j.result;
}
const BLOB_PATH = "oddsvault-push-subscriptions.json";
async function blobRead() {
  const r = await fetch("https://blob.vercel-storage.com/" + BLOB_PATH, {
    headers: { Authorization: "Bearer " + process.env.BLOB_READ_WRITE_TOKEN },
  });
  if (r.status === 404) return {};
  if (!r.ok) throw new Error("blob read " + r.status);
  return r.json().catch(() => ({}));
}
async function blobWrite(obj) {
  const r = await fetch("https://blob.vercel-storage.com/" + BLOB_PATH, {
    method: "PUT",
    headers: {
      Authorization: "Bearer " + process.env.BLOB_READ_WRITE_TOKEN,
      "x-api-version": "7", "x-content-type": "application/json", "x-add-random-suffix": "0",
    },
    body: JSON.stringify(obj),
  });
  if (!r.ok) throw new Error("blob write " + r.status);
}
function subKey(endpoint) { return crypto.createHash("sha256").update(endpoint).digest("hex").slice(0, 32); }
async function saveSub(sub) {
  const k = subKey(sub.endpoint);
  if (storageKind() === "kv") await kv(["HSET", "ov:push:subs", k, JSON.stringify(sub)]);
  else { const all = await blobRead(); all[k] = sub; await blobWrite(all); }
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
    for (let i = 1; i < flat.length; i += 2) { try { out.push(JSON.parse(flat[i])); } catch (_) {} }
    return out;
  }
  return Object.values(await blobRead());
}
function validSub(s) {
  return s && typeof s.endpoint === "string" && /^https:\/\//.test(s.endpoint) &&
    s.keys && typeof s.keys.p256dh === "string" && typeof s.keys.auth === "string";
}

module.exports = async (req, res) => {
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
  if (rateLimited("push:" + clientKey(req), 30)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (_) { body = {}; } }
  body = body || {};

  if (action === "subscribe" || action === "unsubscribe") {
    if (!storageKind()) {
      return send(res, 503, {
        ok: false, setupNeeded: true,
        error: "Notification storage is not set up yet on the server. Your phone permission is saved on this device and we will retry automatically once storage is connected.",
      });
    }
    try {
      if (action === "subscribe") {
        if (!validSub(body.subscription)) return send(res, 400, { ok: false, error: "Invalid subscription." });
        await saveSub(body.subscription);
        return send(res, 200, { ok: true, subscribed: true, types: ["daily-ready", "entered"] });
      }
      if (!body.endpoint) return send(res, 400, { ok: false, error: "endpoint required." });
      await deleteSub(body.endpoint);
      return send(res, 200, { ok: true, unsubscribed: true });
    } catch (e) {
      return send(res, 502, { ok: false, error: "Could not save subscription. Try again shortly." });
    }
  }

  if (action === "send") {
    const secret = process.env.PUSH_ADMIN_SECRET || "";
    const given = req.headers["x-push-secret"] || body.secret || "";
    if (!secret || given !== secret) return send(res, 401, { ok: false, error: "Unauthorized." });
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
      url: String(body.url || "/#picks").slice(0, 200),
      tag: "oddsvault-" + type + "-" + new Date().toISOString().slice(0, 10),
    });
    const subs = await allSubs();
    let sent = 0, failed = 0, pruned = 0;
    for (const sub of subs) {
      try { await webpush.sendNotification(sub, payload); sent++; }
      catch (e) {
        failed++;
        if (e.statusCode === 404 || e.statusCode === 410) { await deleteSub(sub.endpoint).catch(() => {}); pruned++; }
      }
    }
    return send(res, 200, { ok: true, type, subscribers: subs.length, sent, failed, pruned });
  }
  return send(res, 400, { ok: false, error: "action must be config, subscribe, unsubscribe or send." });
};
