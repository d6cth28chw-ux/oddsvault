// GET /api/live?sport=football|basketball|tennis|hockey|darts
// Live scores from ESPN's public scoreboard feeds (no key). SportyBet has
// no public live-scores endpoint we could verify, so scores are labelled
// with their real source and never invented. Darts has no reliable free
// feed: we say so honestly instead of faking scores.
const { send, rateLimited, clientKey } = require("../lib/bookie");

const FEEDS = {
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

function compName(c) {
  return (c.team && (c.team.displayName || c.team.name)) ||
    (c.athlete && (c.athlete.displayName || c.athlete.fullName)) || null;
}
function setsWon(c) {
  if (!Array.isArray(c.linescores)) return null;
  return c.linescores.filter((l) => l.winner).length;
}
function normEvent(ev, comp, leagueLabel, sport) {
  const comps = comp.competitors || [];
  const home = comps.find((c) => c.homeAway === "home") || comps[0];
  const away = comps.find((c) => c.homeAway === "away") || comps[1];
  if (!home || !away || !compName(home) || !compName(away)) return null;
  const st = (comp.status && comp.status.type) || {};
  const state = st.state || "pre"; // pre | in | post
  let hs = home.score != null && home.score !== "" ? Number(home.score) : null;
  let as = away.score != null && away.score !== "" ? Number(away.score) : null;
  if (sport === "tennis") { hs = setsWon(home); as = setsWon(away); }
  if (state === "pre") { hs = null; as = null; }
  const clock = comp.status && (comp.status.displayClock || (st.detail && st.detail !== st.description ? st.detail : null));
  return {
    eventId: "espn:" + (comp.id || ev.id),
    home: compName(home), away: compName(away),
    league: comp.altGameNote || (ev.season && ev.season.slug ? ev.season.slug.replace(/-/g, " ") : leagueLabel),
    country: (comp.venue && comp.venue.address && comp.venue.address.country) || null,
    kickoff: Date.parse(comp.date || ev.date) || null,
    homeScore: hs, awayScore: as,
    minuteLabel: state === "in" ? (clock || st.description || "Live") : null,
    status: st.description || state,
    period: (comp.status && comp.status.period) || null,
    live: state === "in", finished: state === "post" || !!st.completed,
    source: "ESPN public scoreboard",
  };
}
async function fetchFeed(url) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 OddsVault", Accept: "application/json" } });
  if (!r.ok) throw new Error("feed " + r.status);
  return r.json();
}

module.exports = async (req, res) => {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("live:" + clientKey(req), 60)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  const url = new URL(req.url, "https://oddsvault.local");
  const sport = (url.searchParams.get("sport") || "football").toLowerCase();
  if (!Object.hasOwn(FEEDS, sport)) return send(res, 400, { ok: false, error: "Unknown sport." });
  const hit = mem.get(sport);
  if (hit && Date.now() - hit.at < 45000) {
    return send(res, 200, hit.body, "public, s-maxage=45, stale-while-revalidate=120");
  }
  if (!FEEDS[sport].length) {
    const body = {
      ok: true, sport, fetchedAt: new Date().toISOString(), scores: [],
      note: "No reliable free live feed for darts yet. Check the score in your bookie — we will not fake it.",
    };
    mem.set(sport, { at: Date.now(), body });
    return send(res, 200, body, "public, s-maxage=45, stale-while-revalidate=120");
  }
  try {
    const scores = [];
    const seen = new Set();
    for (const [feed, label] of FEEDS[sport]) {
      let data;
      try { data = await fetchFeed(feed); } catch { continue; }
      for (const ev of data.events || []) {
        const comps = ev.competitions || (ev.groupings || []).flatMap((g) => g.competitions || []);
        for (const comp of comps) {
          const n = normEvent(ev, comp, label, sport);
          if (!n) continue;
          const k = n.home + "|" + n.away + "|" + n.kickoff;
          if (seen.has(k)) continue;
          seen.add(k);
          scores.push(n);
        }
      }
    }
    scores.sort((a, b) => (b.live - a.live) || ((a.kickoff || 0) - (b.kickoff || 0)));
    const body = {
      ok: true, sport, fetchedAt: new Date().toISOString(),
      scores: scores.slice(0, 200),
      note: "Scores from ESPN public scoreboard. Coverage is strongest for major leagues; small leagues may be missing. Your bookie settles the bet, not this page.",
    };
    mem.set(sport, { at: Date.now(), body });
    return send(res, 200, body, "public, s-maxage=45, stale-while-revalidate=120");
  } catch {
    return send(res, 502, { ok: false, error: "Live scores are unavailable right now. Check your bookie for the score." });
  }
};
