// Odds snapshot store (line movement + stale detection + CLV).
// POST /api/snapshots  header x-push-secret: $PUSH_ADMIN_SECRET, or
//   x-ov-admin: $DATA_ADMIN_SECRET / $CRON_SECRET / $PUSH_ADMIN_SECRET
//   (same secret set as api/daily.js + api/push.js; header only)
//   body {snapshots:[{eventId,home,away,kickoff,book,market,specifier,odds:{home,draw,away}}]}
// GET  /api/snapshots?eventId=  -> history for that event (movement), max 200 rows
// Storage: Cloudflare D1 via api/_lib/storage.js (Blob rollback). Append-only list capped.
// All incoming fields are validated/coerced; junk rows are rejected, never stored raw.
const { send, rateLimited, clientKey, secretEqual, originOk } = require("./_lib/bookie");
const PATH = "oddsvault-odds-snapshots.json";
const MAX_BODY_BYTES = 256 * 1024;
const MAX_ROWS = 5000;
const MAX_GET_ROWS = 200;

const storage = require("./_lib/storage");
async function readAll() {
  if (!storage.configured()) return null;
  const v = await storage.getDoc(PATH);
  return Array.isArray(v) ? v : [];
}
async function writeAll(all) {
  await storage.putDoc(PATH, all.slice(-MAX_ROWS));
}

const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
function cleanOdds(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const out = {};
  for (const k of ["home", "draw", "away"]) {
    if (o[k] == null) continue;
    const n = Number(o[k]);
    if (!Number.isFinite(n) || n <= 1 || n > 1000) return null;
    out[k] = Math.round(n * 1000) / 1000;
  }
  return Object.keys(out).length >= 2 ? out : null;
}
function cleanKickoff(v) {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v > 946684800000 && v < 4102444800000 ? Math.trunc(v) : null;
  }
  if (typeof v === "string" && v.length <= 40) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}
// Returns a sanitized snapshot (without ts) or null.
function cleanSnapshot(s, now) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const eventId = typeof s.eventId === "number" ? String(s.eventId) : str(s.eventId, 64);
  if (!eventId || !/^[A-Za-z0-9:._-]{1,64}$/.test(eventId)) return null;
  const book = str(s.book, 32);
  if (!book || !/^[\w .'-]+$/.test(book)) return null;
  const odds = cleanOdds(s.odds);
  if (!odds) return null;
  const market = str(s.market, 64) || "1X2";
  let specifier = null;
  if (s.specifier != null && s.specifier !== "") {
    specifier = str(s.specifier, 80);
    if (!specifier || !/^[\w .:=|+\/-]+$/.test(specifier)) return null;
  }
  return {
    ts: now, eventId,
    home: str(s.home, 80), away: str(s.away, 80),
    kickoff: cleanKickoff(s.kickoff),
    book, market, specifier, odds,
  };
}
function project(s) {
  if (!s || typeof s !== "object") return null;
  return {
    ts: typeof s.ts === "string" ? s.ts.slice(0, 40) : null,
    eventId: String(s.eventId ?? "").slice(0, 64),
    home: str(s.home, 80), away: str(s.away, 80),
    kickoff: cleanKickoff(s.kickoff),
    book: str(s.book, 32), market: str(s.market, 64) || "1X2",
    specifier: str(s.specifier, 80), odds: cleanOdds(s.odds),
  };
}

async function readBody(req) {
  // Vercel may hand us a pre-parsed body; otherwise stream with a hard cap.
  if (req.body !== undefined && req.body !== null && req.body !== "") {
    const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return { tooLarge: true };
    return { raw };
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
    size += buf.length;
    if (size > MAX_BODY_BYTES) return { tooLarge: true };
    chunks.push(buf);
  }
  return { raw: Buffer.concat(chunks).toString("utf8") };
}

async function handler(req, res) {
  if (rateLimited("snap:" + clientKey(req), 60)) return send(res, 429, { ok: false, error: "Too many requests" });
  if (req.method === "GET") {
    const eventId = (new URL(req.url, "https://x").searchParams.get("eventId") || "").slice(0, 64);
    const all = await readAll();
    if (all === null) return send(res, 200, { ok: true, configured: false, snapshots: [], count: 0 });
    const rows = (eventId ? all.filter((s) => s && String(s.eventId) === eventId) : all)
      .slice(-MAX_GET_ROWS).map(project).filter(Boolean);
    return send(res, 200, { ok: true, configured: true, snapshots: rows, count: rows.length });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "GET or POST" });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  // Same accepted secret set/headers as api/daily.js (assistantAdminOk) and
  // api/push.js (watch): x-push-secret=PUSH_ADMIN_SECRET, or x-ov-admin in
  // {DATA_ADMIN_SECRET, CRON_SECRET, PUSH_ADMIN_SECRET}. secretEqual is
  // constant-time (SHA-256 + timingSafeEqual) and fails closed when unset.
  const adminSecrets = [process.env.DATA_ADMIN_SECRET, process.env.CRON_SECRET,
    process.env.PUSH_ADMIN_SECRET].filter(Boolean);
  const secretOk = secretEqual(req.headers["x-push-secret"], process.env.PUSH_ADMIN_SECRET || "")
    || adminSecrets.some((secret) => secretEqual(req.headers["x-ov-admin"], secret));
  if (!secretOk) {
    return send(res, 401, { ok: false, error: "Unauthorized" });
  }
  const { raw, tooLarge } = await readBody(req).catch(() => ({ raw: "" }));
  if (tooLarge) return send(res, 413, { ok: false, error: "Body too large (max 256KB)." });
  let j; try { j = JSON.parse(raw || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  if (!j || typeof j !== "object" || !Array.isArray(j.snapshots) || !j.snapshots.length) {
    return send(res, 400, { ok: false, error: "snapshots[] required" });
  }
  const incoming = j.snapshots.slice(0, 200);
  const now = new Date().toISOString();
  const cleaned = incoming.map((s) => cleanSnapshot(s, now)).filter(Boolean);
  if (!cleaned.length) return send(res, 400, { ok: false, error: "No valid snapshots in batch.", stored: 0, rejected: incoming.length });
  const all = await readAll();
  if (all === null) return send(res, 503, { ok: false, error: "Storage not configured" });
  all.push(...cleaned);
  const trimmed = all.slice(-MAX_ROWS);
  await writeAll(trimmed);
  return send(res, 200, {
    ok: true, stored: cleaned.length, rejected: incoming.length - cleaned.length,
    total: trimmed.length, ts: now,
  });
}
module.exports = handler;
module.exports.cleanSnapshot = cleanSnapshot;
