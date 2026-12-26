// OddsVault storage adapter (2026-12-26 Cloudflare D1 migration).
//
// Primary: Cloudflare D1 (free, no card) via REST query API when
//   OV_D1_ACCOUNT_ID + OV_D1_DATABASE_ID + OV_D1_API_TOKEN are set in
//   Vercel env (token scoped: Account > D1 > Edit only, never in repo).
// Fallback: Vercel Blob when D1 env is absent (rollback path; Blob
//   Hobby store was suspended 2026-12-26 after ~2,000 advanced ops/mo).
// Static dated fallback (fallback-daily.json) stays in daily.js and
// still wins when storage is down/absent/stale on its valid day.
//
// D1 limits respected: row/string max 2,000,000 bytes -> docs over
// 800KB are chunked transparently; REST global rate limit
// (1,200 req/5min) -> callers keep their caches/batching, and this
// adapter circuit-breaks for 2 minutes after a failure instead of
// hammering. Free-plan overage = errors until 01:00 WAT reset, no bill.
const crypto = require("crypto");

const CHUNK = 800000;
let downUntil = 0;
let downReason = null;

function envTrim(k) { return String(process.env[k] || "").trim(); }
function d1Configured() {
  return !!(envTrim("OV_D1_ACCOUNT_ID") && envTrim("OV_D1_DATABASE_ID")
    && envTrim("OV_D1_API_TOKEN"));
}
function blobConfigured() { return !!process.env.BLOB_READ_WRITE_TOKEN; }
function configured() { return d1Configured() || blobConfigured(); }
function kind() { return d1Configured() ? "d1" : blobConfigured() ? "blob" : null; }
function down() { return Date.now() < downUntil; }
function noteError(e) {
  const msg = String((e && (e.name + " " + e.message)) || e || "");
  if (/BlobStoreSuspended|suspended|store is blocked/i.test(msg)) {
    downUntil = Date.now() + 10 * 60 * 1000; downReason = "suspended";
  } else if (d1Configured()) {
    downUntil = Date.now() + 2 * 60 * 1000; downReason = "d1-error";
  }
  return e;
}
function downError() {
  const e = new Error("Storage temporarily unavailable");
  e.code = "STORAGE_DOWN"; e.storageUnavailable = true;
  return e;
}

// --- Cloudflare D1 REST ---
async function d1Query(sql, params) {
  if (down()) throw downError();
  const url = "https://api.cloudflare.com/client/v4/accounts/"
    + encodeURIComponent(envTrim("OV_D1_ACCOUNT_ID"))
    + "/d1/database/" + encodeURIComponent(envTrim("OV_D1_DATABASE_ID")) + "/query";
  let r;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + envTrim("OV_D1_API_TOKEN"),
        "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params: params || [] }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) { throw noteError(e); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || j.success !== true || !Array.isArray(j.result) || !j.result[0]
      || j.result[0].success === false) {
    const detail = j && j.errors && j.errors[0] && j.errors[0].message;
    throw noteError(new Error("D1 HTTP " + r.status + (detail ? ": " + detail : "")));
  }
  return j.result[0]; // {results:[], meta:{changes, rows_read, rows_written}}
}
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS ov_docs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS ov_claims (key TEXT PRIMARY KEY, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS ov_push_subs (key TEXT PRIMARY KEY, sub TEXT NOT NULL, updated_at INTEGER NOT NULL)",
];
let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = (async () => { for (const sql of SCHEMA) await d1Query(sql); })()
      .catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}
async function d1GetRaw(key) {
  await ensureSchema();
  const out = await d1Query("SELECT value FROM ov_docs WHERE key = ?", [key]);
  const row = out.results && out.results[0];
  return row ? row.value : undefined;
}
async function d1PutRaw(key, value) {
  await ensureSchema();
  await d1Query(
    "INSERT INTO ov_docs (key, value, updated_at) VALUES (?, ?, ?) "
    + "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, value, Date.now()]);
}
async function d1DeleteRaw(key) {
  await ensureSchema();
  await d1Query("DELETE FROM ov_docs WHERE key = ?", [key]);
}
function chunkKey(key, i) { return key + "#chunk" + i; }

// --- Vercel Blob (rollback only, when D1 env absent) ---
async function blobGetRaw(path) {
  const { get } = require("@vercel/blob");
  const r = await get(path, { access: "private", abortSignal: AbortSignal.timeout(10000) })
    .catch((e) => { noteError(e); return null; });
  if (r && r.statusCode === 403) { downUntil = Date.now() + 10 * 60 * 1000; downReason = "suspended"; }
  if (!r || r.statusCode !== 200 || !r.stream) return undefined;
  try { return await new Response(r.stream).text(); } catch (_) { return undefined; }
}
async function blobPutRaw(path, value, allowOverwrite) {
  const { put } = require("@vercel/blob");
  try {
    await put(path, value, { access: "private", contentType: "application/json",
      addRandomSuffix: false, allowOverwrite: allowOverwrite !== false,
      abortSignal: AbortSignal.timeout(15000) });
  } catch (e) { throw noteError(e); }
}

// --- Doc API: getDoc returns parsed object, undefined = absent/down,
//     null = storage not configured (matches old blobGet semantics) ---
async function getDoc(key) {
  if (!configured()) return null;
  if (down()) return undefined;
  try {
    const raw = d1Configured() ? await d1GetRaw(key) : await blobGetRaw(key);
    if (raw === undefined) return undefined;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.__ovChunks) {
      const parts = [];
      for (let i = 0; i < parsed.__ovChunks; i++) {
        const part = d1Configured() ? await d1GetRaw(chunkKey(key, i))
          : await blobGetRaw(chunkKey(key, i));
        if (typeof part !== "string") return undefined; // torn write: treat absent
        parts.push(part);
      }
      return JSON.parse(parts.join(""));
    }
    return parsed;
  } catch (e) { console.error("storage getDoc", e && e.message); return undefined; }
}
async function putDoc(key, obj) {
  if (!configured()) throw downError();
  if (down()) throw downError();
  const raw = JSON.stringify(obj);
  if (raw.length <= CHUNK) {
    if (d1Configured()) await d1PutRaw(key, raw);
    else await blobPutRaw(key, raw, true);
    return;
  }
  const n = Math.ceil(raw.length / CHUNK);
  for (let i = 0; i < n; i++) {
    const part = raw.slice(i * CHUNK, (i + 1) * CHUNK);
    if (d1Configured()) await d1PutRaw(chunkKey(key, i), part);
    else await blobPutRaw(chunkKey(key, i), part, true);
  }
  // Manifest last: readers never see a half-written chunked doc.
  const manifest = JSON.stringify({ __ovChunks: n, bytes: raw.length });
  if (d1Configured()) await d1PutRaw(key, manifest);
  else await blobPutRaw(key, manifest, true);
}
// List docs under a prefix in ONE query (usage shards). Returns
// [{pathname, value}] with value parsed; chunked docs are skipped here
// (shards are small by design).
async function listDocs(prefix, limit) {
  if (!configured() || down()) return [];
  const cap = Math.min(limit || 1000, 1000);
  if (d1Configured()) {
    await ensureSchema();
    const out = await d1Query(
      "SELECT key, value FROM ov_docs WHERE key LIKE ? ESCAPE '\\' ORDER BY key LIMIT ?",
      [prefix.replace(/[%_\\]/g, "\\$&") + "%", cap + 1]);
    const rows = out.results || [];
    return {
      truncated: rows.length > cap,
      docs: rows.slice(0, cap).map((r) => {
        let value = null; try { value = JSON.parse(r.value); } catch (_) {}
        return { pathname: r.key, value };
      }),
    };
  }
  const { list } = require("@vercel/blob");
  const res = await list({ prefix, limit: cap });
  const blobs = (res && res.blobs) || [];
  const docs = await Promise.all(blobs.map(async (b) => ({
    pathname: b.pathname, value: await getDoc(b.pathname).catch(() => null),
  })));
  return { truncated: !!(res && res.hasMore), docs };
}
// Atomic create-only claim (push dedupe): true = this caller won.
// D1: INSERT OR IGNORE + meta.changes. Fail closed on error (throw).
async function claim(key) {
  if (d1Configured()) {
    await ensureSchema();
    const out = await d1Query(
      "INSERT OR IGNORE INTO ov_claims (key, created_at) VALUES (?, ?)",
      [crypto.createHash("sha256").update(key).digest("hex"), Date.now()]);
    return !!out.meta && out.meta.changes === 1;
  }
  const path = "oddsvault-push-claims/"
    + crypto.createHash("sha256").update(key).digest("hex") + ".json";
  try {
    await blobPutRaw(path, JSON.stringify({ key, at: new Date().toISOString() }), false);
    return true;
  } catch (e) {
    if (/already exists|allowOverwrite/i.test(String(e && e.message || e))) return false;
    throw e;
  }
}
// Push subscriptions as rows (no read-modify-write race on one file).
async function putSub(key, sub, maxSubs) {
  if (d1Configured()) {
    await ensureSchema();
    const existing = await d1Query("SELECT key FROM ov_push_subs WHERE key = ?", [key]);
    if (!existing.results.length) {
      const count = await d1Query("SELECT COUNT(*) AS n FROM ov_push_subs");
      if (count.results[0] && count.results[0].n >= maxSubs) {
        const e = new Error("subscription cap reached"); e.code = "SUB_CAP"; throw e;
      }
    }
    await d1Query(
      "INSERT INTO ov_push_subs (key, sub, updated_at) VALUES (?, ?, ?) "
      + "ON CONFLICT(key) DO UPDATE SET sub = excluded.sub, updated_at = excluded.updated_at",
      [key, JSON.stringify(sub), Date.now()]);
    return;
  }
  const all = (await getDoc("oddsvault-push-subscriptions.json")) || {};
  if (!Object.hasOwn(all, key) && Object.keys(all).length >= maxSubs) {
    const e = new Error("subscription cap reached"); e.code = "SUB_CAP"; throw e;
  }
  all[key] = sub;
  await putDoc("oddsvault-push-subscriptions.json", all);
}
async function deleteSub(key) {
  if (d1Configured()) {
    await ensureSchema();
    await d1Query("DELETE FROM ov_push_subs WHERE key = ?", [key]);
    return;
  }
  const all = (await getDoc("oddsvault-push-subscriptions.json")) || {};
  delete all[key];
  await putDoc("oddsvault-push-subscriptions.json", all);
}
async function allSubs(maxSubs) {
  if (d1Configured()) {
    await ensureSchema();
    const out = await d1Query("SELECT sub FROM ov_push_subs LIMIT ?", [maxSubs || 10000]);
    const subs = [];
    for (const r of out.results || []) { try { subs.push(JSON.parse(r.sub)); } catch (_) {} }
    return subs;
  }
  const all = (await getDoc("oddsvault-push-subscriptions.json")) || {};
  return Object.values(all).slice(0, maxSubs || 10000);
}
// True only when storage answered a probe (cached 60s). Lets admin
// distinguish "healthy but no account yet -> setup open" from
// "storage down -> login locked, never re-setup".
let healthCache = { at: 0, ok: false };
async function healthy() {
  if (!configured()) return false;
  if (Date.now() - healthCache.at < 60000) return healthCache.ok;
  let ok = false;
  try {
    if (d1Configured()) { await ensureSchema(); await d1Query("SELECT 1 AS ok"); ok = true; }
    else ok = !down();
  } catch (e) { console.error("storage healthy", e && e.message); ok = false; }
  healthCache = { at: Date.now(), ok };
  return ok;
}

module.exports = { configured, kind, down, noteError, getDoc, putDoc, listDocs,
  claim, putSub, deleteSub, allSubs, healthy, d1Configured,
  _resetForTest() { downUntil = 0; downReason = null; schemaReady = null; healthCache = { at: 0, ok: false }; } };
