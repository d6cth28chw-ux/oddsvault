// GET /api/fixtures — proxy SportyBet NG upcoming football events.
// CDN-cached (s-maxage) so 1m visitors do not hammer SportyBet; stale-while-revalidate
// keeps the page fast. Honest errors: upstream rate limit / WAF is reported, never faked.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey } = require("../lib/bookie");

module.exports = async (req, res) => {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("fixtures:" + clientKey(req), 60)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  try {
    const { status, json } = await bookieFetch(
      "sportybet",
      "/api/ng/factsCenter/pcUpcomingEvents?sportId=sr%3Asport%3A1&marketId=1,10,11,18&pageSize=100&pageNum=1"
    );
    if (!json) {
      return send(res, 502, {
        ok: false,
        error: "SportyBet fixtures unavailable right now (upstream blocked or changed). Showing researched pool instead.",
        upstreamStatus: status,
      });
    }
    if (isRateLimitPayload(json)) {
      return send(res, 429, {
        ok: false,
        error: "SportyBet is rate-limiting fixture requests. Showing researched pool; try again shortly.",
      });
    }
    if (status !== 200 || json.bizCode !== 10000) {
      return send(res, 502, {
        ok: false,
        error: "SportyBet fixtures unavailable right now. Showing researched pool instead.",
        upstreamStatus: status, bizCode: json.bizCode ?? null,
      });
    }
    // Upstream shape varies (events list, or tournaments[].events[]); collect recursively.
    const list = [];
    (function walk(node, depth) {
      if (!node || depth > 6 || list.length > 600) return;
      if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
      if (typeof node === "object") {
        if (node.homeTeamName && node.awayTeamName && (node.eventId || node.id)) list.push(node);
        Object.values(node).forEach((v) => walk(v, depth + 1));
      }
    })(json.data, 0);
    const fixtures = list.slice(0, 300).map((e) => ({
      eventId: e.eventId || e.id || null,
      home: e.homeTeamName || e.homeTeam?.name || null,
      away: e.awayTeamName || e.awayTeam?.name || null,
      league: e.sport?.category?.tournament?.name || e.tournament?.name || null,
      kickoff: e.estimateStartTime || e.startTime || null,
      markets: (() => { const all=(e.markets||[]).filter((m,i,arr)=>arr.findIndex(x=>String(x.id)===String(m.id)&&(x.specifier??null)===(m.specifier??null))===i);
        const firsts=all.filter((m,i)=>all.findIndex(x=>String(x.id)===String(m.id))===i);
        return firsts.concat(all.filter(m=>!firsts.includes(m))).slice(0,8); })().map((m) => ({
        id: m.id,
        desc: m.desc,
        specifier: m.specifier || null,
        outcomes: (m.outcomes || []).map((o) => ({
          id: o.id,
          desc: o.desc,
          odds: o.odds ? Number(o.odds) : null,
          isActive: o.isActive,
        })),
      })),
    })).filter((f) => f.eventId && f.home && f.away);

    return send(
      res,
      200,
      { ok: true, source: "SportyBet NG (unofficial)", fetchedAt: new Date().toISOString(), count: fixtures.length, totalNum: json.data?.totalNum ?? fixtures.length, fixtures },
      "public, s-maxage=120, stale-while-revalidate=600"
    );
  } catch (err) {
    return send(res, 502, { ok: false, error: "Could not reach SportyBet fixtures. Showing researched pool instead." });
  }
};
