// GET /api/read-code?code=WY4CAN&bookmaker=sportybet — read a booking code's selections
// so Slip Doctor can audit any code, not just baked OddsVault codes. Honest errors only.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, HOSTS, safeShareUrl, sharedCache, singleflight, capture, cacheSet } = require("./_lib/bookie");
const RC_CACHE = sharedCache(30, 60, 600);

async function readCodeHandler(req, res) {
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
    if (json.bizCode !== undefined && json.bizCode !== 10000 && !json.data?.ticket && !json.data?.bettableBetSlip?.length) {
      // Upstream uses a non-10000 bizCode (e.g. 19000) for unknown/expired codes.
      return send(res, 404, { ok: false, error: "Code " + code + " not found on " + (bookmaker === "msport" ? "MSport" : "SportyBet") + " — check the code, or it has expired / its first match has kicked off.", bizCode: json.bizCode ?? null });
    }
    if (status !== 200) {
      return send(res, 502, { ok: false, error: "Bookmaker code service error right now. Try again shortly.", upstreamStatus: status, bizCode: json.bizCode ?? null });
    }
    const data = json.data || {};
    // MSport shape: data.bettableBetSlip[] {event, market, outcome{odds}} — no ticket/outcomes.
    if (Array.isArray(data.bettableBetSlip) && data.bettableBetSlip.length) {
      const legs = data.bettableBetSlip.map((b) => ({
        eventId: b.event?.eventId, marketId: String(b.market?.id ?? ""),
        specifier: b.market?.specifiers ? String(b.market.specifiers) : null,
        outcomeId: String(b.outcome?.id ?? ""),
        home: b.event?.homeTeam || "Unknown", away: b.event?.awayTeam || "Unknown",
        league: b.event?.tournament || "",
        market: b.market?.description || "Market",
        sel: (["1", "10"].includes(String(b.market?.id))
          ? ({ "1": "Home", "2": "Draw", "3": "Away", "9": "Home or Draw", "10": "Home or Away", "11": "Draw or Away" })[String(b.outcome?.id)]
          : null) || b.outcome?.description || "Selection",
        odds: b.outcome?.odds ? Number(b.outcome.odds) : null,
        kickoff: b.event?.startTime || null,
      }));
      const priced = legs.filter((l) => l.odds);
      return send(res, 200, {
        ok: true, bookmaker, code, fetchedAt: new Date().toISOString(),
        shareUrl: `${HOSTS[bookmaker]}/ng/?shareCode=${encodeURIComponent(code)}`,
        deadline: null, legs,
        combinedOdds: priced.length === legs.length && legs.length ? priced.reduce((a, l) => a * l.odds, 1) : null,
        note: "Odds shown are current bookmaker odds and may differ from booking time.",
      }, RC_CACHE);
    }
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
      const m = (o.markets || []).find((m) => String(m.id) === String(s.marketId) && (m.specifier ?? null) === (s.specifier ?? null)) || {};
      const oc = (m.outcomes || []).find((x) => String(x.id) === String(s.outcomeId)) || {};
      return {
        eventId: s.eventId, marketId: String(s.marketId), specifier: s.specifier ?? null,
        outcomeId: String(s.outcomeId),
        home: o.home || "Unknown", away: o.away || "Unknown", league: o.league || "",
        market: m.desc || "Market " + s.marketId, sel: oc.desc || "Selection (price unavailable)",
        odds: oc.odds || null, kickoff: o.kickoff || null,
      };
    });
    const priced = legs.filter((l) => l.odds);
    const unavailable = Array.isArray(data.unavailableOutcomes) ? data.unavailableOutcomes.slice(0, 60) : [];
    return send(res, 200, {
      ok: true, bookmaker, code, fetchedAt: new Date().toISOString(),
      ...(unavailable.length ? { partial: true, unavailable,
        warning: "Some legs in this code are unavailable at the bookie right now." } : {}),
      shareUrl: safeShareUrl(data.shareURL, bookmaker, code),
      deadline: data.deadline || null,
      legs,
      combinedOdds: priced.length === legs.length && legs.length ? priced.reduce((a, l) => a * l.odds, 1) : null,
      note: "Odds shown are current bookmaker odds and may differ from booking time.",
    }, RC_CACHE);
  } catch (err) {
    return send(res, 502, { ok: false, error: "Could not reach the bookmaker code service." });
  }
};
// Shared-cache wrapper: same booking code pasted by many users = one
// bookie read per 30s (CDN + memo + singleflight); last good read served
// stale (labelled) if the bookie rate-limits. 404 negative-cached 30s.
const readMem = new Map();
module.exports = async (req, res) => {
  if (req.method !== "GET") return readCodeHandler(req, res);
  const u = new URL(req.url, "http://localhost");
  const code = (u.searchParams.get("code") || "").trim().toUpperCase();
  const bookmaker = (u.searchParams.get("bookmaker") || "sportybet").toLowerCase();
  if (!/^[A-Z0-9]{4,12}$/.test(code) || !Object.hasOwn(HOSTS, bookmaker)) return readCodeHandler(req, res);
  const key = "read:" + bookmaker + ":" + code;
  const hit = readMem.get(key);
  if (hit && Date.now() - hit.at < 30000) return send(res, hit.status, hit.body, RC_CACHE);
  const out = await singleflight(key, () => capture(readCodeHandler, req));
  if (out.status === 200 || out.status === 404) {
    cacheSet(readMem, key, { at: Date.now(), status: out.status, body: out.body }, 500);
    return send(res, out.status, out.body, out.status === 200 ? RC_CACHE : sharedCache(30, 60, 60));
  }
  if (hit && hit.status === 200 && Date.now() - hit.at < 600000)
    return send(res, 200, { ...hit.body, stale: true,
      warning: "Showing the last read of this code — the bookie is rate-limiting. Odds may have moved." }, RC_CACHE);
  return send(res, out.status, out.body, out.cache || undefined);
};
