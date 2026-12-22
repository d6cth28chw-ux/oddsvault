// GET /api/read-code?code=WY4CAN&bookmaker=sportybet — read a booking code's selections
// so Slip Doctor can audit any code, not just baked OddsVault codes. Honest errors only.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, HOSTS } = require("../lib/bookie");

module.exports = async (req, res) => {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("read:" + clientKey(req), 30)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  const url = new URL(req.url, "http://localhost");
  const code = (url.searchParams.get("code") || "").trim().toUpperCase();
  const bookmaker = (url.searchParams.get("bookmaker") || "sportybet").toLowerCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return send(res, 400, { ok: false, error: "Enter a valid booking code." });
  if (!Object.hasOwn(HOSTS, bookmaker)) return send(res, 400, { ok: false, error: "Reading codes works for SportyBet and MSport only." });

  try {
    const { status, json } = await bookieFetch(bookmaker, "/api/ng/orders/share/" + encodeURIComponent(code));
    if (!json) return send(res, 502, { ok: false, error: "Bookmaker code service unavailable right now.", upstreamStatus: status });
    if (isRateLimitPayload(json)) return send(res, 429, { ok: false, error: "Bookmaker is rate-limiting. Try again shortly." });
    if (status !== 200 || (json.bizCode !== undefined && json.bizCode !== 10000 && !json.data?.ticket)) {
      return send(res, 502, { ok: false, error: "Bookmaker code service error right now. Try again shortly.", upstreamStatus: status, bizCode: json.bizCode ?? null });
    }
    const data = json.data || {};
    const selections = data.ticket?.selections || [];
    if (!selections.length && !(data.outcomes || []).length) {
      return send(res, 404, { ok: false, error: "Code " + code + " not found, expired, or its first match has kicked off." });
    }
    const outcomes = (data.outcomes || []).map((o) => ({
      eventId: o.eventId,
      home: o.homeTeamName || null,
      away: o.awayTeamName || null,
      league: o.sport?.category?.tournament?.name || null,
      kickoff: o.estimateStartTime || null,
      markets: (o.markets || []).map((m) => ({
        id: m.id, desc: m.desc, specifier: m.specifier || null,
        outcomes: (m.outcomes || []).map((x) => ({ id: x.id, desc: x.desc, odds: x.odds ? Number(x.odds) : null })),
      })),
    }));
    // Join ticket selections with outcome detail into front-end leg shape.
    const legs = selections.map((s) => {
      const o = outcomes.find((x) => x.eventId === s.eventId) || {};
      const m = (o.markets || []).find((m) => String(m.id) === String(s.marketId) && (m.specifier ?? null) === (s.specifier ?? null)) || (o.markets || [])[0] || {};
      const oc = (m.outcomes || []).find((x) => String(x.id) === String(s.outcomeId)) || (m.outcomes || [])[0] || {};
      return {
        eventId: s.eventId, marketId: String(s.marketId), specifier: s.specifier ?? null,
        outcomeId: String(s.outcomeId),
        home: o.home || "Unknown", away: o.away || "Unknown", league: o.league || "",
        market: m.desc || "Market " + s.marketId, sel: oc.desc || "Selection",
        odds: oc.odds || null, kickoff: o.kickoff || null,
      };
    });
    const priced = legs.filter((l) => l.odds);
    return send(res, 200, {
      ok: true, bookmaker, code,
      shareUrl: (data.shareURL || "").replace(/^http:/, "https:") || `${HOSTS[bookmaker]}/ng/?shareCode=${encodeURIComponent(code)}`,
      deadline: data.deadline || null,
      legs,
      combinedOdds: priced.length === legs.length && legs.length ? priced.reduce((a, l) => a * l.odds, 1) : null,
      note: "Odds shown are current bookmaker odds and may differ from booking time.",
    }, "public, s-maxage=60, stale-while-revalidate=300");
  } catch (err) {
    return send(res, 502, { ok: false, error: "Could not reach the bookmaker code service." });
  }
};
