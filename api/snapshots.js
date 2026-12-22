// Odds snapshot store (line movement + stale detection + CLV).
// POST /api/snapshots  header x-push-secret: $PUSH_ADMIN_SECRET
//   body {snapshots:[{eventId,home,away,kickoff,book,market,specifier,odds:{home,draw,away}}]}
// GET  /api/snapshots?eventId=  -> history for that event (movement)
// Storage: private Vercel Blob (same store as push). Append-only list capped.
const { send, rateLimited, clientKey } = require("../lib/bookie");
const PATH = "oddsvault-odds-snapshots.json";
async function readAll() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  const { get } = require("@vercel/blob");
  const r = await get(PATH, { access: "private" }).catch(() => null);
  if (!r || r.statusCode !== 200 || !r.stream) return [];
  try { return JSON.parse(await new Response(r.stream).text()) || []; } catch (_) { return []; }
}
async function writeAll(all) {
  const { put } = require("@vercel/blob");
  await put(PATH, JSON.stringify(all.slice(-5000)), { access: "private",
    contentType: "application/json", addRandomSuffix: false, allowOverwrite: true });
}
module.exports = async (req, res) => {
  if (rateLimited("snap:" + clientKey(req), 60)) return send(res, 429, { ok: false, error: "Too many requests" });
  if (req.method === "GET") {
    const eventId = new URL(req.url, "https://x").searchParams.get("eventId") || "";
    const all = await readAll();
    if (all === null) return send(res, 200, { ok: true, configured: false, snapshots: [] });
    return send(res, 200, { ok: true, configured: true,
      snapshots: eventId ? all.filter(s => String(s.eventId) === eventId) : all.slice(-200) });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "GET or POST" });
  if (!process.env.PUSH_ADMIN_SECRET || req.headers["x-push-secret"] !== process.env.PUSH_ADMIN_SECRET)
    return send(res, 401, { ok: false, error: "Unauthorized" });
  let body = ""; for await (const c of req) body += c;
  let j; try { j = JSON.parse(body || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  const incoming = Array.isArray(j.snapshots) ? j.snapshots.slice(0, 200) : [];
  if (!incoming.length) return send(res, 400, { ok: false, error: "snapshots[] required" });
  const all = await readAll();
  if (all === null) return send(res, 503, { ok: false, error: "Blob storage not configured" });
  const now = new Date().toISOString();
  for (const s of incoming) {
    if (!s.eventId || !s.book || !s.odds) continue;
    all.push({ ts: now, eventId: String(s.eventId), home: s.home || null, away: s.away || null,
      kickoff: s.kickoff || null, book: s.book, market: s.market || "1X2",
      specifier: s.specifier || null, odds: s.odds });
  }
  await writeAll(all);
  return send(res, 200, { ok: true, stored: incoming.length, total: Math.min(all.length, 5000), ts: now });
};
