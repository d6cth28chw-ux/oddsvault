// GET /api/live?sport=football|basketball|tennis|hockey|darts
// Live scores: SportyBet's own live list first (exact sr:match ids, all
// leagues, darts included), ESPN public scoreboard as fallback when
// SportyBet rate-limits (bizCode 19411) or is down. Source is labelled on
// every score; nothing is invented. Virtual/SRL/simulated events excluded.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, cacheSet } = require("./_lib/bookie");

const SPORT_IDS = { football: 1, basketball: 2, tennis: 5, hockey: 4, darts: 22 };
const ESPN = {
  football: [["https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard", "Football"]],
  basketball: [
    ["https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard", "NBA"],
    ["https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard", "NCAA Men"],
    ["https://site.api.espn.com/apis/site/v2/sports/basketball/womens-college-basketball/scoreboard", "NCAA Women"],
    ["https://site.api.espn.com/apis/site/v2/sports/basketball/wnba/scoreboard", "WNBA"],
  ],
  tennis: [["https://site.api.espn.com/apis/site/v2/sports/tennis/all/scoreboard", "Tennis"]],
  hockey: [["https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard", "NHL"]],
  darts: [],
};
const mem = new Map();
const VIRTUAL = /virtual|simulated|\bsrl\b|e-?soccer|e-?football|cyber/i;

function parseScore(s) {
  const m = String(s || "").match(/^(\d+)\s*[:\-]\s*(\d+)$/);
  return m ? [Number(m[1]), Number(m[2])] : [null, null];
}
async function sportyLive(sport) {
  const path = "/api/ng/factsCenter/configurableLiveOrPrematchEvents?sportId=sr%3Asport%3A" +
    SPORT_IDS[sport] + "&withTwoUpMarket=true&withOneUpMarket=true";
  const { status, json } = await bookieFetch("sportybet", path);
  if (!json || status !== 200 || json.bizCode !== 10000 || !Array.isArray(json.data)) {
    throw new Error(isRateLimitPayload(json) ? "rate-limited" : "sportybet " + status + "/" + (json && json.bizCode));
  }
  const scores = [];
  for (const t of json.data) {
    for (const e of t.events || []) {
      if (!e.homeTeamName || !e.awayTeamName) continue;
      const league = t.name || (e.sport && e.sport.category && e.sport.category.tournament && e.sport.category.tournament.name) || null;
      const country = t.categoryName || (e.sport && e.sport.category && e.sport.category.name) || null;
      if (VIRTUAL.test([league, country, e.homeTeamName, e.awayTeamName].join(" "))) continue;
      const st = Number(e.status); // 0 not started, 1 live, 2 suspended, 3/4 ended/finished
      let [hs, as] = parseScore(e.setScore);
      if (st === 0) { hs = null; as = null; }
      let clock = null;
      if (st === 1 || st === 2) {
        if (sport === "basketball") {
          // Plain clock: NCAA men play halves (H1/H2), most others quarters.
          const ms = String(e.matchStatus || "").trim();
          const label = { H1: "1st half", H2: "2nd half", Q1: "Q1", Q2: "Q2", Q3: "Q3", Q4: "Q4", OT: "Overtime" }[ms.toUpperCase()] ||
            (/half.?time/i.test(ms) ? "HT" : ms && !/running|not start/i.test(ms) ? ms : "");
          clock = [label, e.remainingTimeInPeriod].filter(Boolean).join(" · ") || "Live";
        }
        else if (sport === "football" && e.playedSeconds) clock = String(e.playedSeconds).split(":")[0] + "'";
        else clock = (!e.matchStatus || /running|not start/i.test(e.matchStatus)) ? "Live" : e.matchStatus;
        if (e.matchStatus === "HT" || /half.?time/i.test(String(e.matchStatus))) clock = "HT";
      }
      scores.push({
        eventId: e.eventId, home: e.homeTeamName, away: e.awayTeamName,
        league, country, kickoff: e.estimateStartTime || null,
        homeScore: hs, awayScore: as,
        minuteLabel: clock,
        status: st === 0 ? "Scheduled" : st === 2 ? "Suspended" : (st === 3 || st === 4) ? "Finished" : (e.matchStatus || "Live"),
        period: e.period || e.matchStatus || null,
        live: st === 1 || st === 2, finished: st === 3 || st === 4,
        source: "SportyBet live",
      });
    }
  }
  return scores;
}

function compName(c) {
  return (c.team && (c.team.displayName || c.team.name)) ||
    (c.athlete && (c.athlete.displayName || c.athlete.fullName)) || null;
}
async function espnLive(sport) {
  const scores = [];
  const seen = new Set();
  for (const [feed, label] of ESPN[sport]) {
    let data;
    try {
      const r = await fetch(feed, { headers: { "User-Agent": "Mozilla/5.0 OddsVault", Accept: "application/json" },
        signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      data = await r.json();
    } catch { continue; }
    for (const ev of data.events || []) {
      const comps = ev.competitions || (ev.groupings || []).flatMap((g) => g.competitions || []);
      for (const comp of comps) {
        const cs = comp.competitors || [];
        const home = cs.find((c) => c.homeAway === "home") || cs[0];
        const away = cs.find((c) => c.homeAway === "away") || cs[1];
        if (!home || !away || !compName(home) || !compName(away)) continue;
        const st = (comp.status && comp.status.type) || {};
        const state = st.state || "pre";
        let hs = home.score != null && home.score !== "" ? Number(home.score) : null;
        let as = away.score != null && away.score !== "" ? Number(away.score) : null;
        if (sport === "tennis") {
          hs = Array.isArray(home.linescores) ? home.linescores.filter((l) => l.winner).length : null;
          as = Array.isArray(away.linescores) ? away.linescores.filter((l) => l.winner).length : null;
        }
        if (state === "pre") { hs = null; as = null; }
        const n = {
          eventId: "espn:" + (comp.id || ev.id),
          home: compName(home), away: compName(away),
          league: comp.altGameNote || label,
          country: (comp.venue && comp.venue.address && comp.venue.address.country) || null,
          kickoff: Date.parse(comp.date || ev.date) || null,
          homeScore: hs, awayScore: as,
          minuteLabel: state === "in" ? ((comp.status && comp.status.displayClock) || st.description || "Live") : null,
          status: st.description || state,
          period: (comp.status && comp.status.period) || null,
          live: state === "in", finished: state === "post" || !!st.completed,
          source: "ESPN public scoreboard",
        };
        const k = n.home + "|" + n.away + "|" + n.kickoff;
        if (seen.has(k)) continue;
        seen.add(k);
        scores.push(n);
      }
    }
  }
  return scores;
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("live:" + clientKey(req), 60)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  const url = new URL(req.url, "https://oddsvault.local");
  const sport = (url.searchParams.get("sport") || "football").toLowerCase();
  if (!Object.hasOwn(SPORT_IDS, sport)) return send(res, 400, { ok: false, error: "Unknown sport." });
  const hit = mem.get(sport);
  if (hit && Date.now() - hit.at < 45000) {
    return send(res, 200, hit.body, "public, s-maxage=45, stale-while-revalidate=180");
  }
  let scores = null, source = null;
  try { scores = await sportyLive(sport); source = "SportyBet live"; }
  catch { /* fall through to ESPN / stale */ }
  if (!scores || !scores.length) {
    try {
      const espn = await espnLive(sport);
      if (espn.length) { scores = espn; source = "ESPN public scoreboard"; }
    } catch { /* keep sporty/stale */ }
  }
  if (!scores) {
    if (hit) return send(res, 200, { ...hit.body, stale: true }, "public, s-maxage=45, stale-while-revalidate=180");
    return send(res, 502, { ok: false, error: "Live scores are unavailable right now. Check your bookie for the score." });
  }
  scores.sort((a, b) => (b.live - a.live) || ((a.kickoff || 0) - (b.kickoff || 0)));
  const body = {
    ok: true, sport, source, fetchedAt: new Date().toISOString(),
    scores: scores.slice(0, 200),
    note: source === "SportyBet live"
      ? "Scores from SportyBet live. Your bookie settles the bet, not this page."
      : "SportyBet live is busy, so scores are from ESPN public scoreboard (major leagues best). Your bookie settles the bet.",
  };
  cacheSet(mem, sport, { at: Date.now(), body }, 20);
  return send(res, 200, body, "public, s-maxage=45, stale-while-revalidate=180");
};
