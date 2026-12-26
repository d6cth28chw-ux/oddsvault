// Web push: subscribe / unsubscribe / send.
// Storage: Cloudflare D1 via api/_lib/storage.js when OV_D1_* env set,
// else Vercel KV if KV_REST_API_* set, else Vercel Blob (rollback).
// Without any, subscribe
// returns honest 503 setup-needed (client keeps the subscription locally and
// retries). Sender is protected by PUSH_ADMIN_SECRET (header only) + VAPID.
// Policy (owner 2026-12-25): "daily-ready", "goal" (a goal in a match on
// today's public slips/pool) and "slip-won" (celebration) notifications
// only. Settlement marks stay public/honest on
// the site. The watcher (action=watch, secret header) polls the live
// feed + daily payload, dedupes via stored state, aggregates bursts and
// caps pushes per day so opted-in users are never spammed.
// Security: subscription endpoints are server-fetched by web-push, so they
// are allowlisted to known push-service hosts (SSRF guard), length/key
// checked, and only {endpoint, keys:{p256dh,auth}} is ever stored.
const crypto = require("crypto");
const { send, rateLimited, clientKey, secretEqual, isJsonRequest, originOk, bodyTooLarge } = require("./_lib/bookie");

const MAX_SUBS = 10000;
const SEND_CONCURRENCY = 10;
const SEND_DEADLINE_MS = 45000; // stay inside the 60s function limit
const SEND_TIMEOUT_MS = 10000;

const storage = require("./_lib/storage");
function storageKind() {
  if (storage.d1Configured()) return "d1";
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
    await storage.putSub(k, sub, MAX_SUBS);
  }
  return k;
}
async function deleteSub(endpoint) {
  const k = subKey(endpoint);
  if (storageKind() === "kv") await kv(["HDEL", "ov:push:subs", k]);
  else await storage.deleteSub(k);
}
async function allSubs() {
  if (storageKind() === "kv") {
    const flat = (await kv(["HGETALL", "ov:push:subs"])) || [];
    const out = [];
    for (let i = 1; i < flat.length && out.length < MAX_SUBS; i += 2) { try { out.push(JSON.parse(flat[i])); } catch (_) {} }
    return out;
  }
  return storage.allSubs(MAX_SUBS);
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


const PUSH_TYPES = ["daily-ready", "goal", "slip-won"];
const WATCH_STATE_PATH = "oddsvault-push-watch.json";
const DAILY_PATH = "oddsvault-daily.json";
const GOAL_CAP_DAY = 20;
const WIN_CAP_DAY = 6;

// Storage circuit breaker lives in api/_lib/storage.js. Watch state
// writes only on material change (the old every-30s put() suspended
// Blob); D1 free allowance is 100k row writes/day.
function blobDown() { return storage.down(); }
async function stateRead() {
  if (storageKind() === "kv") {
    const raw = await kv(["GET", "ov:push:watch"]).catch(() => null);
    try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  if (blobDown()) { const e = new Error("Push storage unavailable"); e.code = "STORAGE_DOWN"; throw e; }
  const state = await storage.getDoc(WATCH_STATE_PATH);
  if (state === undefined && blobDown()) {
    const e = new Error("Push storage unavailable"); e.code = "STORAGE_DOWN"; throw e;
  }
  return state || null;
}
async function stateWrite(state) {
  if (storageKind() === "kv") { await kv(["SET", "ov:push:watch", JSON.stringify(state)]); return; }
  if (blobDown()) return;
  await storage.putDoc(WATCH_STATE_PATH, state);
}
function stateMaterial(state) {
  if (!state) return "";
  const { lastRun, ...rest } = state;
  return JSON.stringify(rest);
}
let dailyCache = { at: 0, data: null };
async function dailyRead() {
  if (dailyCache.data && Date.now() - dailyCache.at < 60000) return dailyCache.data;
  const d = blobDown() ? undefined : await storage.getDoc(DAILY_PATH).catch(() => undefined);
  if (d) { dailyCache = { at: Date.now(), data: d }; return d; }
  try { const f = require("./_lib/fallback-daily.json");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
    if (f && f.validForLagosDay === today) return f.data;
  } catch (_) {}
  return null;
}

// Send one payload to every subscriber. Returns counts; prunes dead subs.
async function sendToAll(payloadObj) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    const e = new Error("VAPID keys not set"); e.code = "SETUP"; throw e;
  }
  if (!storageKind()) { const e = new Error("Push storage not set up"); e.code = "SETUP"; throw e; }
  const webpush = require("web-push");
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:oddsvault@example.com",
    process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const payload = JSON.stringify(payloadObj);
  const subs = await allSubs();
  let sent = 0, failed = 0, pruned = 0, skippedInvalid = 0, notAttempted = 0;
  const deadline = Date.now() + SEND_DEADLINE_MS;
  let idx = 0;
  async function worker() {
    while (idx < subs.length) {
      if (Date.now() > deadline) { notAttempted += subs.length - idx; idx = subs.length; break; }
      const raw = subs[idx++];
      const sub = sanitizeSub(raw);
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
  return { subscribers: subs.length, sent, failed, pruned, skippedInvalid,
    ...(notAttempted ? { partial: true, notAttempted } : {}) };
}

function lagosDay() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
}
function trackedEventIds(daily) {
  const ids = new Set();
  const addLegs = (legs) => { for (const l of legs || []) if (l && l.eventId) ids.add(String(l.eventId)); };
  addLegs(daily && daily.pool);
  for (const s of (daily && daily.ladder) || []) addLegs(s && s.legs);
  for (const s of (daily && daily.slips) || []) addLegs(s && s.legs);
  return ids;
}
function wonSlips(daily) {
  // One entry per code (shared codes across ladder sizes celebrate once).
  const byCode = new Map();
  const scan = (arr, date) => {
    for (const s of arr || []) {
      if (!s || s.result !== "won" || !s.code) continue;
      const key = String(date || "") + "|" + s.code;
      const prev = byCode.get(key);
      if (!prev || (s.target || 0) > (prev.target || 0)) {
        byCode.set(key, { key, code: s.code, target: s.target || null,
          combined: typeof s.combined === "number" ? s.combined : null });
      }
    }
  };
  scan(daily && daily.ladder, daily && daily.ladderDate);
  scan(daily && daily.slips, daily && daily.ladderDate);
  scan(daily && daily.yesterday, daily && daily.yesterdayDate);
  return [...byCode.values()];
}

// Pure detection step (exported for tests): given previous state, live
// scores and daily payload, returns {events, nextState, active}.
// First ever run seeds baselines and emits nothing, so deploying never
// blasts old goals/wins. A score first seen mid-match is a baseline,
// not a goal. Lost slips are never events.
function detectEvents(state, scores, daily, now) {
  const day = lagosDay();
  const seeded = !!(state && state.seededAt);
  const next = {
    v: 1,
    seededAt: seeded ? state.seededAt : new Date(now).toISOString(),
    scores: { ...((state && state.scores) || {}) },
    won: { ...((state && state.won) || {}) },
    day: state && state.day && state.day.date === day
      ? { ...state.day } : { date: day, goalPushes: 0, winPushes: 0 },
    lastRun: new Date(now).toISOString(),
    lastEvents: (state && state.lastEvents) || [],
  };
  const tracked = trackedEventIds(daily);
  const goals = [];
  let active = false;
  for (const m of scores || []) {
    if (!m || !tracked.has(String(m.eventId))) continue;
    if (m.live) active = true;
    const h = typeof m.homeScore === "number" ? m.homeScore : null;
    const a = typeof m.awayScore === "number" ? m.awayScore : null;
    if (h === null || a === null) continue;
    const prev = next.scores[m.eventId];
    if (seeded && prev && (h > prev.h || a > prev.a) && (m.live || m.finished)) {
      goals.push({ eventId: m.eventId, home: m.home, away: m.away,
        league: m.league || null, minute: m.minuteLabel || null, h, a,
        scorer: h > prev.h ? m.home : m.away });
    }
    if (!prev || h !== prev.h || a !== prev.a) {
      next.scores[m.eventId] = { h, a, at: now };
    }
  }
  // Prune score baselines older than 2 days.
  for (const [k, v] of Object.entries(next.scores)) {
    if (!v || now - (v.at || 0) > 2 * 864e5) delete next.scores[k];
  }
  const wins = [];
  for (const w of wonSlips(daily)) {
    if (next.won[w.key]) continue;
    next.won[w.key] = now;
    if (seeded) wins.push(w);
  }
  for (const [k, v] of Object.entries(next.won)) {
    if (now - v > 7 * 864e5) delete next.won[k];
  }
  // Pending slip with every leg kicked off: settlement may land any
  // minute, so keep loop-checking at seconds pace.
  if (!active) {
    for (const s of [...((daily && daily.ladder) || []), ...((daily && daily.slips) || [])]) {
      if (!s || s.result === "won" || s.result === "lost") continue;
      const legs = s.legs || [];
      if (legs.length && legs.every((l) => l && l.kickoff && l.kickoff < now)) { active = true; break; }
    }
  }
  return { seeded, goals, wins, nextState: next, active };
}

function goalPayload(goals) {
  if (goals.length === 1) {
    const g = goals[0];
    return { type: "goal",
      title: ("GOAL — " + g.home + " " + g.h + "-" + g.a + " " + g.away).slice(0, 80),
      body: [g.league, g.minute, "In today's OddsVault games. 18+"].filter(Boolean).join(" · ").slice(0, 180),
      url: "/#live", tag: "oddsvault-goal-" + g.eventId + "-" + g.h + "-" + g.a };
  }
  return { type: "goal", title: goals.length + " goals in today's games",
    body: goals.map((g) => g.home + " " + g.h + "-" + g.a + " " + g.away).join(" · ").slice(0, 160) + " · 18+",
    url: "/#live", tag: "oddsvault-goal-" + Date.now() };
}
// Scoring-team crest as notification icon/image (owner 2026-12-25).
// Existing verified crest lookup only (exact match, TheSportsDB/ESPN);
// no match or slow lookup -> no icon field, SW falls back to site icon.
// Never delays the push beyond ~1.5s.
async function addCrestIcon(payload, goals) {
  try {
    if (!goals || goals.length !== 1 || !goals[0].scorer) return payload;
    const crest = require("./crest");
    const hit = await Promise.race([
      crest.lookup(goals[0].scorer, "football"),
      new Promise((r) => setTimeout(() => r(null), 1500)),
    ]);
    const badge = hit && crest.validBadge(hit.badge || "");
    if (badge) { payload.icon = badge; payload.image = badge; }
  } catch (_) { /* fallback site icon */ }
  return payload;
}
function winPayload(wins) {
  if (wins.length === 1) {
    const w = wins[0];
    return { type: "slip-won", title: "Slip won",
      body: (w.code + (w.combined ? " (" + w.combined.toFixed(2) + " odds)" : "") +
        " landed. See it on OddsVault. 18+ only — nothing is sure.").slice(0, 180),
      url: "/#picks", tag: "oddsvault-won-" + w.code };
  }
  return { type: "slip-won", title: wins.length + " slips won",
    body: (wins.map((w) => w.code).join(", ") + " landed. See them on OddsVault. 18+ only — nothing is sure.").slice(0, 180),
    url: "/#picks", tag: "oddsvault-won-" + Date.now() };
}

// Atomic per-event claim (fix 2026-12-25 duplicate goal pushes): the
// shared watch-state file is last-write-wins and Blob reads can serve a
// stale copy for up to ~60s, so overlapping watcher runs re-detected the
// same goal and each sent. A create-only claim object per event is the
// gate: exactly one run wins it, others skip. Claim failure = no send
// (fail closed: lose a celebration, never spam duplicates).
async function claimEvent(key) {
  if (storageKind() === "kv") {
    const r = await kv(["SET", "ov:push:claim:" + key, String(Date.now()), "NX", "EX", 7 * 86400]);
    return r === "OK";
  }
  // D1: atomic INSERT OR IGNORE on ov_claims PK. Blob rollback:
  // create-only claim object. Either way exactly one run wins.
  return storage.claim(key);
}
const simulateClaims = new Set();
function claimSimulated(key) {
  if (simulateClaims.has(key)) return false;
  simulateClaims.add(key); return true;
}
async function filterClaimed(items, keyOf, simulate, report) {
  const kept = [];
  for (const item of items) {
    const key = keyOf(item);
    try {
      const won = simulate ? claimSimulated(key) : await claimEvent(key);
      if (won) kept.push(item); else report.deduped = (report.deduped || 0) + 1;
    } catch (_) { report.claimErrors = (report.claimErrors || 0) + 1; }
  }
  return kept;
}

async function watchOnce(body) {
  const dryRun = !!(body && body.dryRun);
  const simulate = body && body.simulate && typeof body.simulate === "object" ? body.simulate : null;
  const loopSecs = Math.min(50, Math.max(0, Number(body && body.loopSecs) || 0));
  const checkSecs = Math.min(15, Math.max(3, Number(body && body.checkSecs) || 5));
  const started = Date.now();
  const deadline = started + loopSecs * 1000;
  const report = { ok: true, dryRun, simulated: !!simulate, checks: 0,
    seeded: false, goalEvents: 0, winEvents: 0, pushes: [], active: false };
  let state;
  if (simulate) state = simulate.state || null;
  else {
    try { state = await stateRead(); }
    catch (e) { // never seed fresh + blast duplicates when storage is down
      return { ...report, ok: false, storageUnavailable: true,
        error: "Push storage unavailable; watcher paused, no pushes sent." };
    }
  }
  const stateAtStart = stateMaterial(state);
  for (;;) {
    const checkStart = Date.now();
    let scores, daily;
    if (simulate) {
      scores = simulate.scores || [];
      daily = simulate.daily || {};
    } else {
      daily = await dailyRead().catch(() => null);
      const live = require("./live");
      try { scores = await live._sportyLive("football"); }
      catch (_) {
        try { scores = await live._sportscoreLive("football") || []; }
        catch (_) { scores = []; }
      }
    }
    const detectedAt = Date.now();
    const det = detectEvents(state, scores, daily, detectedAt);
    report.checks++;
    report.seeded = det.seeded;
    report.active = det.active;
    if (!dryRun) {
      det.goals = await filterClaimed(det.goals,
        (g) => "goal|" + g.eventId + "|" + g.h + "-" + g.a, simulate, report);
      det.wins = await filterClaimed(det.wins,
        (w) => "won|" + w.key, simulate, report);
    }
    const toSend = [];
    if (det.goals.length && det.nextState.day.goalPushes < GOAL_CAP_DAY) {
      toSend.push({ kind: "goal", count: det.goals.length,
        payload: await addCrestIcon(goalPayload(det.goals), det.goals) });
      det.nextState.day.goalPushes++;
    }
    if (det.wins.length && det.nextState.day.winPushes < WIN_CAP_DAY) {
      toSend.push({ kind: "slip-won", count: det.wins.length, payload: winPayload(det.wins) });
      det.nextState.day.winPushes++;
    }
    report.goalEvents += det.goals.length;
    report.winEvents += det.wins.length;
    state = det.nextState;
    if (toSend.length && !dryRun && !simulate) {
      // Claim in state BEFORE sending: an overlapping run then cannot
      // duplicate the push. Worst case a crash loses one celebration,
      // never spams twice.
      state.lastEvents = toSend.map((t) => ({ kind: t.kind, count: t.count,
        title: t.payload.title, detectedAt: new Date(detectedAt).toISOString() }))
        .concat(state.lastEvents || []).slice(0, 20);
      await stateWrite(state).catch(() => {});
    }
    for (const t of toSend) {
      if (dryRun || simulate) {
        report.pushes.push({ kind: t.kind, count: t.count, wouldSend: t.payload,
          detectToPushMs: Date.now() - detectedAt });
      } else {
        const sentAt = Date.now();
        const r = await sendToAll(t.payload).catch((e) => ({ error: e.code || "send failed" }));
        report.pushes.push({ kind: t.kind, count: t.count, title: t.payload.title,
          detectToPushMs: sentAt - detectedAt, ...r });
      }
    }
    if (simulate || dryRun) break;
    if (!det.active || Date.now() + checkSecs * 1000 > deadline) break;
    const wait = Math.max(0, checkSecs * 1000 - (Date.now() - checkStart));
    await new Promise((r) => setTimeout(r, wait));
  }
  if (!dryRun && !simulate && stateMaterial(state) !== stateAtStart)
    await stateWrite(state).catch(() => {});
  report.elapsedMs = Date.now() - started;
  report.day = state && state.day;
  return report;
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
      types: PUSH_TYPES,
      note: "Daily picks ready, goals in today's slip games, and slip-won celebrations.",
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
        return send(res, 200, { ok: true, subscribed: true, types: PUSH_TYPES });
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

  if (action === "watch") {
    const secretOk = secretEqual(req.headers["x-push-secret"], process.env.PUSH_ADMIN_SECRET || "")
      || secretEqual(req.headers["x-ov-admin"], process.env.DATA_ADMIN_SECRET || process.env.PUSH_ADMIN_SECRET || "");
    if (!secretOk) return send(res, 401, { ok: false, error: "Unauthorized." });
    if (!storageKind()) return send(res, 503, { ok: false, setupNeeded: true, error: "Push storage not set up." });
    try {
      const report = await watchOnce(body);
      return send(res, 200, report);
    } catch (e) {
      return send(res, 502, { ok: false, error: "Watch failed: " + String(e && e.message || e).slice(0, 120) });
    }
  }

  if (action === "send") {
    // Header only — a secret in the JSON body would end up in logs/caches.
    if (!secretEqual(req.headers["x-push-secret"], process.env.PUSH_ADMIN_SECRET || "")) {
      return send(res, 401, { ok: false, error: "Unauthorized." });
    }
    const type = body.type || "";
    if (!PUSH_TYPES.includes(type)) {
      return send(res, 400, { ok: false, error: "Only daily-ready, goal and slip-won notifications are allowed." });
    }
    const payload = {
      type,
      title: String(body.title || "OddsVault — today's picks ready").slice(0, 80),
      body: String(body.body || "").slice(0, 180),
      url: safePushUrl(body.url),
      tag: "oddsvault-" + type + "-" + new Date().toISOString().slice(0, 10),
    };
    try {
      const r = await sendToAll(payload);
      return send(res, 200, { ok: true, type, ...r });
    } catch (e) {
      if (e && e.code === "SETUP") return send(res, 503, { ok: false, setupNeeded: true, error: e.message });
      return send(res, 502, { ok: false, error: "Could not load subscriptions." });
    }
  }
  return send(res, 400, { ok: false, error: "action must be config, subscribe, unsubscribe, send or watch." });
}
module.exports = handler;
module.exports.validSub = validSub;
module.exports.sanitizeSub = sanitizeSub;
module.exports.validEndpoint = validEndpoint;
module.exports.safePushUrl = safePushUrl;

module.exports._detectEvents = detectEvents;
module.exports._goalPayload = goalPayload;
module.exports._winPayload = winPayload;
module.exports._addCrestIcon = addCrestIcon;
module.exports._claimSimulated = claimSimulated;
module.exports._watchOnce = watchOnce;
