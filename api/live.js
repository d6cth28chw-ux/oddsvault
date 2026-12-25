// GET /api/live?sport=football|basketball|tennis|hockey|darts
// Live scores MERGED from multiple sources so a match missing in one is
// covered by another (owner request 2026-12-23 after Al Ahli v Al Nassr
// Saudi Super Cup final was absent from the ESPN fallback):
//   1. SportyBet live list (exact sr:match ids, all leagues, darts incl.)
//   2. SportScore free public API (football/basketball/tennis; attribution
//      "Powered by SportScore" shown on the Live screen per its terms)
//   3. ESPN public scoreboard (all + league feeds ESPN's all-feed omits)
// Checked and NOT used (no legal free data route, 2026-12-23): Sky Sports
// (no public API, robots disallows /api/), SofaScore / Flashscore /
// LiveScore (no official public API; terms ban scraping/commercial reuse,
// robots disallow /live/ and /api/; SofaScore offers embed widgets only,
// which cannot merge/dedupe), TheSportsDB free (dev-only, livescore paid).
// Deduped by normalised team names + kickoff window; most advanced state
// wins (finished > live > scheduled), then source priority above. Every
// score is labelled with its source(s); nothing is invented.
// Virtual/SRL/simulated events excluded.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, cacheSet, sharedCache, singleflight, capture } = require("./_lib/bookie");
const LIVE_CACHE = sharedCache(12, 60, 600); // CDN-shared: 1 upstream merge / 12s serves every user (owner 2026-12-25 faster live)

const SPORT_IDS = { football: 1, basketball: 2, tennis: 5, hockey: 4, darts: 22 };
const ESPN = {
  football: [
    ["https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard", "Football"],
    // League feeds verified 2026-12-23: ESPN "all" omits e.g. Saudi/Greek
    // cup ties; these slugs resolve (ksa.super etc. return 400 — no Saudi
    // Super Cup feed exists on ESPN, SportScore/SportyBet cover it).
    ["https://site.api.espn.com/apis/site/v2/sports/soccer/ksa.1/scoreboard", "Saudi Pro League"],
    ["https://site.api.espn.com/apis/site/v2/sports/soccer/gre.1/scoreboard", "Greek Super League"],
    ["https://site.api.espn.com/apis/site/v2/sports/soccer/tur.1/scoreboard", "Turkish Super Lig"],
    ["https://site.api.espn.com/apis/site/v2/sports/soccer/nga.1/scoreboard", "Nigerian Professional League"],
    ["https://site.api.espn.com/apis/site/v2/sports/soccer/afc.champions/scoreboard", "AFC Champions League Elite"],
  ],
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
const SPORTSCORE_SPORTS = { football: "football", basketball: "basketball", tennis: "tennis" };
const mem = new Map();
const VIRTUAL = /virtual|simulated|\bsrl\b|e-?soccer|e-?football|cyber|unique global|\bteam [a-z0-9]{6,}\b/i;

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
        period: (e.matchStatus === "HT" || /half.?time/i.test(String(e.matchStatus))) ? null : (e.period || e.matchStatus || null),
        live: st === 1 || st === 2, finished: st === 3 || st === 4,
        source: "SportyBet live",
      });
    }
  }
  return scores;
}

// SportScore free public API (sportscore.com/developers): no key, ~10k
// req/day/IP, visible "Powered by SportScore" attribution required (Live
// screen carries it). Live fixtures for the UTC day; early UTC hours also
// pull yesterday so a match crossing midnight UTC does not vanish.
async function sportscoreLive(sport) {
  const ssSport = SPORTSCORE_SPORTS[sport];
  if (!ssSport) return null; // not applicable: does not count as answered
  const now = new Date();
  const dates = [now.toISOString().slice(0, 10)];
  if (now.getUTCHours() < 3) dates.push(new Date(now - 864e5).toISOString().slice(0, 10));
  const out = [];
  let answered = 0;
  await Promise.all(dates.map(async (date) => {
    const url = "https://sportscore.com/api/v1/fixtures/?sport=" + ssSport +
      "&date=" + date + "&status=live&src=oddsvaultng.vercel.app";
    let data;
    try {
      const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 OddsVault", Accept: "application/json" },
        signal: AbortSignal.timeout(8000) });
      if (!r.ok) return;
      data = await r.json();
      answered++;
    } catch { return; }
    for (const m of data.matches || []) {
      if (!m.home || !m.away) continue;
      if (VIRTUAL.test([m.competition, m.country, m.home, m.away].join(" "))) continue;
      const hs = m.home_score != null && m.home_score !== "" ? Number(m.home_score) : null;
      const as = m.away_score != null && m.away_score !== "" ? Number(m.away_score) : null;
      const minute = m.live_minute != null && m.live_minute !== "" ? String(m.live_minute) : null;
      out.push({
        eventId: "sportscore:" + (m.url || (m.home + "|" + m.away + "|" + m.time)),
        home: m.home, away: m.away,
        league: m.competition || null, country: m.country || null,
        kickoff: Date.parse(m.time) || null,
        homeScore: Number.isFinite(hs) ? hs : null,
        awayScore: Number.isFinite(as) ? as : null,
        minuteLabel: minute === "HT" ? "HT" : minute ? minute + "'" : (m.status_text || "Live"),
        status: m.status_text || "Live", period: null,
        live: m.status === "live", finished: m.status === "finished",
        source: "SportScore",
      });
    }
  }));
  if (!answered && !out.length) throw new Error("sportscore unreachable");
  return out;
}

function compName(c) {
  return (c.team && (c.team.displayName || c.team.name)) ||
    (c.athlete && (c.athlete.displayName || c.athlete.fullName)) || null;
}
async function espnLive(sport) {
  const scores = [];
  const seen = new Set();
  let answered = 0;
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  // Sequential on purpose: 6 parallel ESPN calls from one Vercel IP got
  // throttled to zero results in prod (2026-12-23); sequential worked.
  for (const [feed, label] of ESPN[sport]) {
    let data;
    try {
      // dates= pins soccer/basketball league feeds to today UTC; without
      // it ESPN returns a week window and old results pollute the live
      // list. Tennis/NHL reject it (0 events, verified 2026-12-23).
      const q = (sport === "football" || sport === "basketball") ? "?dates=" + today : "";
      const r = await fetch(feed + q, { headers: { "User-Agent": "Mozilla/5.0 OddsVault", Accept: "application/json" },
        signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      data = await r.json();
      answered++;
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
          live: state === "in", finished: state === "post" && !!st.completed, // canceled/postponed are post but NOT finished
          source: "ESPN public scoreboard",
        };
        const k = n.home + "|" + n.away + "|" + n.kickoff;
        if (seen.has(k)) continue;
        seen.add(k);
        scores.push(n);
      }
    }
  }
  if (!answered && ESPN[sport].length && !scores.length) throw new Error("espn unreachable");
  return scores;
}

// ---- merge / dedupe -------------------------------------------------------
// Normalised team tokens: "Al Ahli Saudi FC" vs "Al Ahli SC" -> {al,ahli,saudi}
// vs {al,ahli} (subset = same team). Qualifiers (women/u21/reserve...) must
// match exactly so a women's/reserve game never merges into the senior one.
const QUAL = /^(u1[5-9]|u2[0-3]|youth|reserve|reserves|ii|iii|women|ladies|academy|development|w)$/;
const DROP = new Set(["the", "and", "fc", "cf", "sc", "club", "team", "de", "of", "pae", "ps", "aktor"]);
const ALIAS = { gounah: "gouna", orthodoxi: "orthodox", rs: "renaissance" };
function tokens(name) {
  return String(name || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/)
    .filter((w) => w && !DROP.has(w))
    .map((w) => ALIAS[w] || (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
}
function teamMatch(a, b, relaxQual) {
  const A = tokens(a), B = tokens(b);
  if (!A.length || !B.length) return false;
  const qa = A.filter((w) => QUAL.test(w)).sort().join(",");
  const qb = B.filter((w) => QUAL.test(w)).sort().join(",");
  // One feed may tag "(W)" in the name while the other only says Women in
  // the league; relaxQual (either league mentions women/youth) covers that.
  if (qa !== qb && !relaxQual) return false;
  const setB = new Set(B);
  const shared = A.filter((w) => setB.has(w));
  const hit = shared.length;
  // Subset either way (Al Nassr Club == Al Nassr), strong overlap, or a
  // shared distinctive token (Asteras Tripolis == Asteras Aktor) — the
  // other team + kickoff window must also match, so this cannot merge
  // two different Al-* fixtures.
  return hit === Math.min(A.length, B.length) ||
    hit / Math.max(A.length, B.length) >= 0.6 ||
    (hit / Math.max(A.length, B.length) >= 0.5 && shared.some((w) => w.length >= 5));
}
function sameMatch(a, b) {
  if (a.eventId && b.eventId && a.eventId === b.eventId) return true;
  if (a.kickoff && b.kickoff && Math.abs(a.kickoff - b.kickoff) > 3 * 3600 * 1000) return false;
  const relax = /women|ladies|youth|u1[5-9]|u2[0-3]/i.test([a.league, b.league].join(" "));
  return teamMatch(a.home, b.home, relax) && teamMatch(a.away, b.away, relax);
}
function stateRank(s) { return s.finished ? 2 : s.live ? 1 : 0; }
// lists: [{source, scores}] in priority order. Most advanced state wins;
// ties keep the higher-priority source's score/names (SportyBet sr: ids
// join saved legs exactly). Missing league/country/minute filled from the
// other source; all contributing sources recorded on the merged score.
function mergeScores(lists) {
  const merged = [];
  for (const { scores } of lists) {
    for (const s of scores) {
      const i = merged.findIndex((m) => sameMatch(m, s));
      if (i < 0) { merged.push({ ...s, sources: [s.source] }); continue; }
      const cur = merged[i];
      const sources = [...new Set([...(cur.sources || [cur.source]), s.source])];
      if (stateRank(s) > stateRank(cur)) {
        merged[i] = { ...s, sources,
          league: s.league || cur.league, country: s.country || cur.country,
          kickoff: s.kickoff || cur.kickoff,
          // Keep SportyBet's sr: id when present so legs join exactly.
          eventId: String(cur.eventId || "").startsWith("sr:") ? cur.eventId : s.eventId };
      } else {
        cur.sources = sources;
        if (!cur.league && s.league) cur.league = s.league;
        if (!cur.country && s.country) cur.country = s.country;
        if (!cur.minuteLabel && s.minuteLabel) cur.minuteLabel = s.minuteLabel;
        if (!cur.kickoff && s.kickoff) cur.kickoff = s.kickoff;
      }
    }
  }
  return merged;
}

async function liveHandler(req, res) {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("live:" + clientKey(req), 60)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  const url = new URL(req.url, "https://oddsvault.local");
  const sport = (url.searchParams.get("sport") || "football").toLowerCase();
  if (!Object.hasOwn(SPORT_IDS, sport)) return send(res, 400, { ok: false, error: "Unknown sport." });
  const hit = mem.get(sport);
  if (hit && Date.now() - hit.at < 12000) {
    return send(res, 200, hit.body, LIVE_CACHE);
  }
  const settled = await Promise.allSettled([
    sportyLive(sport), sportscoreLive(sport), espnLive(sport),
  ]);
  const names = ["SportyBet live", "SportScore", "ESPN public scoreboard"];
  const lists = [], used = [];
  let anyAnswered = false;
  settled.forEach((r, i) => {
    if (r.status === "fulfilled" && Array.isArray(r.value)) {
      anyAnswered = true;
      if (r.value.length) {
        lists.push({ source: names[i], scores: r.value });
        used.push(names[i]);
      }
    }
  });
  if (!lists.length) {
    if (hit) return send(res, 200, { ...hit.body, stale: true }, LIVE_CACHE);
    // A source answering with zero games (quiet hours, e.g. Christmas
    // night) is honest empty, not an outage: 200 so the Live screen
    // shows "No live games right now". 502 only when every source failed.
    if (anyAnswered) {
      const body = {
        ok: true, sport, source: "live feeds", sources: [],
        fetchedAt: new Date().toISOString(), scores: [],
        note: "Nothing is in play for this sport at this moment. Check Matches for upcoming games.",
      };
      cacheSet(mem, sport, { at: Date.now(), body }, 20);
      return send(res, 200, body, LIVE_CACHE);
    }
    return send(res, 502, { ok: false, error: "Live scores are unavailable right now. Check your bookie for the score." });
  }
  const scores = mergeScores(lists);
  scores.sort((a, b) => (b.live - a.live) || ((a.kickoff || 0) - (b.kickoff || 0)));
  const body = {
    ok: true, sport, source: used.join(" + "), sources: used,
    fetchedAt: new Date().toISOString(),
    scores: scores.slice(0, 300),
    note: "Scores merged from " + used.join(", ") +
      " — a match missing in one feed is covered by another. Your bookie settles the bet, not this page.",
  };
  cacheSet(mem, sport, { at: Date.now(), body }, 20);
  return send(res, 200, body, LIVE_CACHE);
};
// Shared-cache wrapper: identical sport requests coalesce into one
// upstream merge; last good body served stale if upstream fails.
module.exports = async (req, res) => {
  if (req.method !== "GET") return liveHandler(req, res);
  const sport = (new URL(req.url, "https://oddsvault.local").searchParams.get("sport") || "football").toLowerCase();
  if (!Object.hasOwn(SPORT_IDS, sport)) return liveHandler(req, res);
  const hit = mem.get(sport);
  if (hit && Date.now() - hit.at < 12000) return send(res, 200, hit.body, LIVE_CACHE);
  const out = await singleflight("live:" + sport, () => capture(liveHandler, req));
  if (out.status >= 400 && hit) return send(res, 200, { ...hit.body, stale: true }, LIVE_CACHE);
  return send(res, out.status, out.body, out.cache || undefined);
};
// Exported for local tests only; Vercel calls the default handler above.
module.exports._merge = mergeScores;
module.exports._sportyLive = sportyLive;
module.exports._sportscoreLive = sportscoreLive;
module.exports._sameMatch = sameMatch;
