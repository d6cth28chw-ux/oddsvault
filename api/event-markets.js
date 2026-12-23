// GET /api/event-markets?eventId=sr:match:123&sport=football
// ALL priced markets for one match, lazy-loaded when a user expands
// "More markets". SportyBet has no documented event endpoint, so we try
// event-scoped factsCenter routes first, then fall back to scanning
// pcUpcomingEvents with a very wide marketId sweep (1..1500 + specials)
// and picking the requested event. CDN-cached per event. Never fabricates.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, cacheSet, sharedCache, singleflight, capture } = require("./_lib/bookie");
const EM_CACHE = sharedCache(300, 900, 3600);

const SPORT_IDS = {
  football: 1, basketball: 2, baseball: 3, hockey: 4, tennis: 5, handball: 6,
  golf: 9, boxing: 10, rugby: 12, "american-football": 16, snooker: 19,
  "table-tennis": 20, cricket: 21, darts: 22, volleyball: 23, futsal: 29,
  badminton: 31, mma: 117,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const memCache = new Map();

function allMarketIds() {
  const ids = [];
  for (let i = 1; i <= 1500; i++) ids.push(i);
  // 5-digit special/player market families seen in SportyBet payloads.
  for (let i = 60000; i <= 60200; i++) ids.push(i);
  return ids;
}
function collectEvents(data) {
  const list = [];
  (function walk(node, depth) {
    if (!node || depth > 7) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    if (typeof node === "object") {
      if (node.homeTeamName && node.awayTeamName && (node.eventId || node.id)) list.push(node);
      Object.values(node).forEach((v) => walk(v, depth + 1));
    }
  })(data, 0);
  return list;
}
const upstreamMem = new Map(); // shared scan pages: one fetch serves many events/users
async function upstream(path, deadline) {
  const uh = upstreamMem.get(path);
  if (uh && Date.now() - uh.at < (uh.json ? 120000 : 30000)) return uh.json;
  const json = await singleflight("emup:" + path, () => upstreamFetch(path, deadline));
  cacheSet(upstreamMem, path, { at: Date.now(), json }, 12);
  return json;
}
async function upstreamFetch(path, deadline) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { status, json } = await bookieFetch("sportybet", path);
    if (json && status === 200 && json.bizCode === 10000 && json.data) return json;
    if (json && status === 200 && json.bizCode !== 10000 && !isRateLimitPayload(json)) return null;
    if (attempt >= 2) break;
    const wait = 6200 + Math.floor(Math.random() * 800);
    if (deadline && Date.now() + wait > deadline) break;
    await sleep(wait);
  }
  return null;
}
function mapMarkets(e) {
  const seen = new Set();
  return (e.markets || [])
    .filter((m) => {
      const k = String(m.id) + "|" + (m.specifier || "");
      if (seen.has(k)) return false;
      seen.add(k);
      return (m.outcomes || []).some((o) => o.isActive !== 0 && Number(o.odds) > 1);
    })
    .map((m) => ({
      id: m.id,
      desc: m.desc,
      specifier: m.specifier || null,
      guide: m.marketGuide || null,
      outcomes: (m.outcomes || [])
        .filter((o) => o.isActive !== 0 && Number(o.odds) > 1)
        .map((o) => ({ id: o.id, desc: o.desc, odds: Number(o.odds) })),
    }))
    .filter((m) => m.outcomes.length)
    .sort((a, b) => String(a.desc).localeCompare(String(b.desc)) ||
      String(a.specifier || "").localeCompare(String(b.specifier || ""), undefined, { numeric: true }));
}

async function eventMarketsHandler(req, res) {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("event-markets:" + clientKey(req), 60)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  const url = new URL(req.url, "https://oddsvault.local");
  const eventId = url.searchParams.get("eventId") || "";
  const sport = (url.searchParams.get("sport") || "football").toLowerCase();
  if (!/^sr:(match|event):\d{1,20}$/.test(eventId)) {
    return send(res, 400, { ok: false, error: "eventId must look like sr:match:123456." });
  }
  if (!Object.hasOwn(SPORT_IDS, sport)) {
    return send(res, 400, { ok: false, error: "Unknown sport." });
  }
  const hit = memCache.get(eventId);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) {
    return send(res, 200, hit.body, EM_CACHE);
  }
  const deadline = Date.now() + 50000;
  const ids = allMarketIds();
  const chunks = [];
  for (let i = 0; i < ids.length; i += 600) chunks.push(ids.slice(i, i + 600).join(","));
  const enc = encodeURIComponent(eventId);
  let found = null;
  let route = null;
  try {
    // 1) Event-scoped routes (undocumented; harmless 404/refusal if absent).
    for (const path of [
      "/api/ng/factsCenter/event?eventId=" + enc,
      "/api/ng/factsCenter/pcEvent?eventId=" + enc,
      "/api/ng/factsCenter/eventDetail?eventId=" + enc,
    ]) {
      if (Date.now() > deadline) break;
      const j = await upstream(path, deadline);
      if (j) {
        const ev = collectEvents(j.data).find((e) => (e.eventId || e.id) === eventId);
        if (ev && (ev.markets || []).length) { found = ev; route = path.split("?")[0]; break; }
      }
      await sleep(1200);
    }
    // 2) pcUpcomingEvents filtered by eventId with wide market sweep, merged.
    if (!found) {
      const merged = new Map();
      let base = null;
      for (const chunk of chunks) {
        if (Date.now() + 7000 > deadline && base) break;
        const q = "sportId=sr%3Asport%3A" + SPORT_IDS[sport] + "&eventId=" + enc +
          "&marketId=" + chunk + "&pageSize=100&pageNum=1&todayGames=false&timeline=720";
        const j = await upstream("/api/ng/factsCenter/pcUpcomingEvents?" + q, deadline);
        if (j) {
          const ev = collectEvents(j.data).find((e) => (e.eventId || e.id) === eventId);
          if (ev) {
            base = base || ev;
            (ev.markets || []).forEach((m) => merged.set(String(m.id) + "|" + (m.specifier || ""), m));
          }
        }
        await sleep(1500);
      }
      if (base) { found = { ...base, markets: [...merged.values()] }; route = "pcUpcomingEvents:eventId+wide-sweep"; }
    }
    // 3) Scan upcoming pages for the event with wide sweep (first chunk only
    // per page to stay inside time/rate limits, then merge remaining chunks
    // via route 2 shape if found).
    if (!found) {
      for (let page = 1; page <= 6 && Date.now() + 7000 < deadline; page++) {
        const q = "sportId=sr%3Asport%3A" + SPORT_IDS[sport] + "&marketId=" + chunks.join(",") +
          "&pageSize=100&pageNum=" + page + "&todayGames=false&timeline=720";
        const j = await upstream("/api/ng/factsCenter/pcUpcomingEvents?" + q, deadline);
        if (!j) break;
        const ev = collectEvents(j.data).find((e) => (e.eventId || e.id) === eventId);
        if (ev) { found = ev; route = "pcUpcomingEvents:scan+wide-sweep"; break; }
        if ((j.data.totalNum || 0) <= page * 100) break;
        await sleep(5600);
      }
    }
    if (!found) {
      return send(res, 404, {
        ok: false,
        error: "Could not load all markets for this match right now (SportyBet rate limit or match closed). Main markets above still work.",
      });
    }
    const markets = mapMarkets(found);
    const body = {
      ok: true, eventId, sport, route,
      home: found.homeTeamName || null, away: found.awayTeamName || null,
      kickoff: found.estimateStartTime || found.startTime || null,
      marketCount: markets.length,
      outcomeCount: markets.reduce((a, m) => a + m.outcomes.length, 0),
      fetchedAt: new Date().toISOString(),
      note: "All priced markets SportyBet returned for this match at fetch time. Odds move; check in your bookie.",
      markets,
    };
    cacheSet(memCache, eventId, { at: Date.now(), body }, 200);
    return send(res, 200, body, EM_CACHE);
  } catch (err) {
    return send(res, 502, { ok: false, error: "Could not reach SportyBet for this match's markets. Main markets still work." });
  }
};
// Shared-cache wrapper: same match expanded by many users = one upstream
// sweep; last good markets served stale instead of 404 on rate limit.
module.exports = async (req, res) => {
  if (req.method !== "GET") return eventMarketsHandler(req, res);
  const u = new URL(req.url, "https://oddsvault.local");
  const eventId = u.searchParams.get("eventId") || "";
  if (!/^sr:(match|event):\d{1,20}$/.test(eventId)) return eventMarketsHandler(req, res);
  const hit = memCache.get(eventId);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return send(res, 200, hit.body, EM_CACHE);
  const out = await singleflight("em:" + eventId, () => capture(eventMarketsHandler, req));
  if (out.status >= 400 && hit && Date.now() - hit.at < 2 * 3600 * 1000)
    return send(res, 200, { ...hit.body, stale: true }, EM_CACHE);
  return send(res, out.status, out.body, out.cache || undefined);
};
