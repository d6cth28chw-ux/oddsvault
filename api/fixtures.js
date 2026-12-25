// GET /api/fixtures — SportyBet NG upcoming fixtures. ?sport=football|basketball|tennis|hockey|darts|darts
//   /api/fixtures                 -> first page (back-compat summary)
//   /api/fixtures?date=YYYY-MM-DD -> every fixture kicking off that WAT day
//   /api/fixtures?days=N          -> fixtures in next N WAT days (1..14), grouped client-side
// Upstream: pcUpcomingEvents with timeline=<hours ahead> (max 720) + pagination.
// CDN-cached per URL so visitors do not hammer SportyBet. Honest partial/errors:
// if some upstream pages fail after retries we say so (partial:true) instead of
// silently pretending coverage is complete. Never fabricates fixtures/odds.
// Multi-source coverage fallback (owner 2026-12-23): if SportyBet fails
// entirely, Matches (not Builder) falls back to SportScore free API +
// ESPN public scoreboard for match coverage only — markets:[] , no odds
// invented, coverageOnly:true so UI cannot add them to a slip. Builder
// (lite) still errors honestly; researched pool is its fallback. MSport
// has no fixtures route (404 verified 2026-12-23), so it cannot back up
// odds; SofaScore/Flashscore/LiveScore/Sky have no legal free data route.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, cacheSet, sharedCache, singleflight, capture } = require("./_lib/bookie");
const FIX_CACHE = sharedCache(900, 3600, 86400); // CDN-shared 15min, stale served on upstream failure
const FIX_PARTIAL_CACHE = sharedCache(300, 600, 3600); // partial list still served 5min: cold rebuilds are the slow path

const WAT = 60 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const memCache = new Map(); // per warm instance; CDN cache is the main layer

function watDayKey(ms) {
  return new Date(ms + WAT).toISOString().slice(0, 10);
}
function watDayStartMs(dayKey) {
  return Date.parse(dayKey + "T00:00:00Z") - WAT;
}

const BROAD_MARKETS =
  "1,10,11,14,15,16,17,18,19,20,21,26,29,31,32,37,45,47,50,51,60,61,68,75,83,139,166," +
  "186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205," +
  "219,220,221,222,223,224,225,226,227,228,229,230,231,232,233,234,235,236,237,238,239,240";
const SPORTS = {
  football: { id: 1, markets: BROAD_MARKETS },
  basketball: { id: 2, markets: BROAD_MARKETS },
  tennis: { id: 5, markets: BROAD_MARKETS },
  hockey: { id: 4, markets: BROAD_MARKETS },
  darts: { id: 22, markets: BROAD_MARKETS },
  cricket: { id: 21, markets: BROAD_MARKETS },
  mma: { id: 117, markets: BROAD_MARKETS },
  baseball: { id: 3, markets: BROAD_MARKETS },
  "american-football": { id: 16, markets: BROAD_MARKETS },
  handball: { id: 6, markets: BROAD_MARKETS },
  volleyball: { id: 23, markets: BROAD_MARKETS },
  "table-tennis": { id: 20, markets: BROAD_MARKETS },
  rugby: { id: 12, markets: BROAD_MARKETS },
  boxing: { id: 10, markets: BROAD_MARKETS },
  snooker: { id: 19, markets: BROAD_MARKETS },
  golf: { id: 9, markets: BROAD_MARKETS },
  badminton: { id: 31, markets: BROAD_MARKETS },
  futsal: { id: 29, markets: BROAD_MARKETS },
};
const pageMem = new Map(); // sport|timeline|page -> {at, json|null} shared across date/days/lite variants
async function fetchPage(sport, timelineHours, pageNum, deadline) {
  const pk = sport + "|" + timelineHours + "|" + pageNum;
  const ph = pageMem.get(pk);
  if (ph && Date.now() - ph.at < (ph.json ? 720000 : 30000)) return ph.json; // success 12min (aligns CDN 15min), failure 30s
  const json = await singleflight("fixpage:" + pk, () => fetchPageUpstream(sport, timelineHours, pageNum, deadline));
  cacheSet(pageMem, pk, { at: Date.now(), json }, 60);
  return json;
}
async function fetchPageUpstream(sport, timelineHours, pageNum, deadline) {
  const cfg = SPORTS[sport];
  const q =
    "sportId=sr%3Asport%3A" + cfg.id + "&marketId=" + cfg.markets + "&pageSize=100&pageNum=" + pageNum +
    "&todayGames=false&timeline=" + timelineHours;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { status, json } = await bookieFetch("sportybet", "/api/ng/factsCenter/pcUpcomingEvents?" + q);
    if (json && status === 200 && json.bizCode === 10000 && json.data) return json;
    if (json && !isRateLimitPayload(json) && status === 200 && json.bizCode !== 10000) {
      // Non-rate-limit upstream refusal: one retry, then give up on this page.
      if (attempt >= 1) return null;
    }
    // Upstream throttles to roughly one success per ~6s per IP; pace retries,
    // but never sleep past the deadline or after the final attempt.
    if (attempt >= 2) break;
    const wait = 6200 + Math.floor(Math.random() * 800);
    if (deadline && Date.now() + wait > deadline) break;
    await sleep(wait);
  }
  return null;
}

function collectEvents(data) {
  const list = [];
  (function walk(node, depth) {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    if (typeof node === "object") {
      if (node.homeTeamName && node.awayTeamName && (node.eventId || node.id)) list.push(node);
      Object.values(node).forEach((v) => walk(v, depth + 1));
    }
  })(data, 0);
  return list;
}

const BUILDER_MARKETS = new Set(["1","10","11","16","18","19","20","29","31","32","37","50","51","186","189","219","223"]);
function mapFixture(e, sport, lite) {
  const cat = e.sport && e.sport.category;
  const all = (e.markets || []).filter(
    (m, i, arr) => arr.findIndex((x) => String(x.id) === String(m.id) && (x.specifier ?? null) === (m.specifier ?? null)) === i
  );
  // Keep the full priced range incl. alternative lines (alt totals ladder,
  // team totals, half/quarter totals, handicaps). Cap specifiers per market
  // id so payload stays sane; winner/result markets sort first.
  const order = { "1": 0, "219": 0, "186": 0, "10": 1, "11": 2, "18": 3, "189": 3, "29": 4, "19": 5, "20": 6 };
  const perId = {};
  const picked = all
    .filter((m) => !lite || BUILDER_MARKETS.has(String(m.id)))
    .filter((m) => (m.outcomes || []).some((o) => o.isActive !== 0 && Number(o.odds) > 1 && (!lite || (Number(o.odds) >= 1.08 && Number(o.odds) <= 2.60))))
    .sort((a, b) => (order[String(a.id)] ?? 50) - (order[String(b.id)] ?? 50) ||
      String(a.desc).localeCompare(String(b.desc)) ||
      String(a.specifier || "").localeCompare(String(b.specifier || ""), undefined, { numeric: true }))
    .filter((m) => { const k = String(m.id); perId[k] = (perId[k] || 0) + 1; return perId[k] <= 10; })
    .slice(0, 48);
  return {
    sport,
    eventId: e.eventId || e.id || null,
    home: e.homeTeamName || (e.homeTeam && e.homeTeam.name) || null,
    away: e.awayTeamName || (e.awayTeam && e.awayTeam.name) || null,
    league: (cat && cat.tournament && cat.tournament.name) || null,
    country: (cat && cat.name) || null,
    kickoff: e.estimateStartTime || e.startTime || null,
    markets: picked.map((m) => ({
      id: m.id,
      desc: m.desc,
      ...(m.specifier ? { specifier: m.specifier } : {}), // omit null specifier: smaller payload, client reads specifier||null
      outcomes: (m.outcomes || [])
        .filter((o) => o.isActive !== 0 && Number(o.odds) > 1)
        .map((o) => ({ id: o.id, desc: o.desc, odds: Number(o.odds) })),
    })).filter((m) => m.outcomes.length),
  };
}


// ---- coverage-only fallback: SportScore + ESPN (no odds) -----------------
const SS_SPORTS = { football: "football", basketball: "basketball", tennis: "tennis" };
const ESPN_FEEDS = {
  football: [["soccer/all", "Football"], ["soccer/ksa.1", "Saudi Pro League"],
    ["soccer/gre.1", "Greek Super League"], ["soccer/tur.1", "Turkish Super Lig"],
    ["soccer/nga.1", "Nigerian Professional League"]],
  basketball: [["basketball/nba", "NBA"], ["basketball/mens-college-basketball", "NCAA Men"],
    ["basketball/wnba", "WNBA"]],
  tennis: [["tennis/all", "Tennis"]],
  hockey: [["hockey/nhl", "NHL"]],
};
async function coverageFallback(sport, fromKey, toKey, now) {
  const startKey = fromKey || watDayKey(now);
  const days = [];
  for (let i = 0; i < 3; i++) {
    const k = watDayKey(watDayStartMs(startKey) + i * 864e5);
    if (toKey && k > toKey) break;
    days.push(k);
  }
  const out = [], used = [];
  const jobs = [];
  if (SS_SPORTS[sport]) for (const d of days) jobs.push((async () => {
    const r = await fetch("https://sportscore.com/api/v1/fixtures/?sport=" + SS_SPORTS[sport] +
      "&date=" + d + "&status=upcoming&src=oddsvaultng.vercel.app",
      { headers: { "User-Agent": "Mozilla/5.0 OddsVault", Accept: "application/json" },
        signal: AbortSignal.timeout(8000) });
    if (!r.ok) return;
    const data = await r.json();
    for (const m of data.matches || []) {
      if (!m.home || !m.away) continue;
      out.push({ sport, eventId: "coverage:sportscore:" + (m.url || m.home + "|" + m.away + "|" + m.time),
        home: m.home, away: m.away, league: m.competition || null, country: m.country || null,
        kickoff: Date.parse(m.time) || null, markets: [], coverageOnly: true, source: "SportScore" });
    }
    if ((data.matches || []).length) used.push("SportScore");
  })().catch(() => {}));
  for (const [feed, label] of ESPN_FEEDS[sport] || []) for (const d of days) jobs.push((async () => {
    const r = await fetch("https://site.api.espn.com/apis/site/v2/sports/" + feed +
      "/scoreboard?dates=" + d.replace(/-/g, ""),
      { headers: { "User-Agent": "Mozilla/5.0 OddsVault", Accept: "application/json" },
        signal: AbortSignal.timeout(8000) });
    if (!r.ok) return;
    const data = await r.json();
    let n = 0;
    for (const ev of data.events || []) {
      for (const comp of ev.competitions || []) {
        const cs = comp.competitors || [];
        const nm = (c) => c && ((c.team && (c.team.displayName || c.team.name)) ||
          (c.athlete && (c.athlete.displayName || c.athlete.fullName)));
        const home = nm(cs.find((c) => c.homeAway === "home") || cs[0]);
        const away = nm(cs.find((c) => c.homeAway === "away") || cs[1]);
        if (!home || !away) continue;
        out.push({ sport, eventId: "coverage:espn:" + (comp.id || ev.id),
          home, away, league: comp.altGameNote || label, country: null,
          kickoff: Date.parse(comp.date || ev.date) || null,
          markets: [], coverageOnly: true, source: "ESPN public scoreboard" });
        n++;
      }
    }
    if (n) used.push("ESPN public scoreboard");
  })().catch(() => {}));
  await Promise.all(jobs);
  const seen = new Set();
  const fixtures = out.filter((f) => {
    if (!f.kickoff || f.kickoff <= now - 2 * 60 * 1000) return false;
    if (/\bSRL\b|simulated|virtual|efootball|e-soccer|esoccer/i.test(
      (f.country || "") + " " + (f.league || "") + " " + f.home + " " + f.away)) return false;
    const k = watDayKey(f.kickoff);
    if (fromKey && toKey && (k < fromKey || k > toKey)) return false;
    const key = (f.home + "|" + f.away).toLowerCase().replace(/[^a-z0-9|]/g, "") +
      "|" + Math.round(f.kickoff / 3600000);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).sort((a, b) => a.kickoff - b.kickoff).slice(0, 500);
  return { fixtures, used: [...new Set(used)] };
}
function coverageBody(sport, dateParam, fromKey, toKey, cov) {
  return { ok: true, sport, source: cov.used.join(" + ") + " (coverage only)",
    sources: cov.used, coverageOnly: true, fetchedAt: new Date().toISOString(),
    date: dateParam || null, from: fromKey, to: toKey,
    count: cov.fixtures.length, totalNum: null, pagesFetched: 0, partial: true,
    note: "SportyBet odds are unavailable right now. Matches below are coverage only from " +
      cov.used.join(" + ") + " — no odds shown and they cannot be added to a slip. " +
      "Researched picks still work. Powered by SportScore.",
    fixtures: cov.fixtures };
}

async function fixturesHandler(req, res) {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("fixtures:" + clientKey(req), 60)) {
    return send(res, 429, { ok: false, error: "Too many requests — try again in a minute." });
  }
  const url = new URL(req.url, "https://oddsvault.local");
  const sportParam = (url.searchParams.get("sport") || "football").toLowerCase();
  if (!Object.hasOwn(SPORTS, sportParam)) {
    return send(res, 400, { ok: false, error: "sport must be one of: " + Object.keys(SPORTS).join(", ") + "." });
  }
  const lite = url.searchParams.get("lite") === "builder";
  const dateParam = url.searchParams.get("date");
  const daysParam = url.searchParams.get("days");
  const now = Date.now();
  const todayKey = watDayKey(now);

  let fromKey = null;
  let toKey = null;
  if (dateParam) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateParam);
    const realDate = dm && (() => { const d = new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
      return d.getUTCFullYear() === +dm[1] && d.getUTCMonth() === +dm[2] - 1 && d.getUTCDate() === +dm[3]; })();
    if (!realDate) {
      return send(res, 400, { ok: false, error: "date must be YYYY-MM-DD (WAT)." });
    }
    fromKey = toKey = dateParam;
  } else if (daysParam) {
    if (!/^\d+$/.test(daysParam)) return send(res, 400, { ok: false, error: "days must be a whole number 1-15." });
    const days = parseInt(daysParam, 10);
    if (days < 1 || days > 15) return send(res, 400, { ok: false, error: "days must be 1-15." });
    fromKey = todayKey;
    toKey = watDayKey(watDayStartMs(todayKey) + (days - 1) * 864e5);
  }

  // Hours of timeline needed to reach the end of the target WAT day.
  let timeline = 720;
  if (toKey) {
    const endMs = watDayStartMs(toKey) + 864e5;
    timeline = Math.max(1, Math.min(720, Math.ceil((endMs - now) / 36e5)));
    if (endMs <= now) {
      return send(res, 200, {
        ok: true, sport: sportParam, source: "SportyBet NG (unofficial)", fetchedAt: new Date().toISOString(),
        date: dateParam || null, count: 0, totalNum: 0, fixtures: [],
        note: "That day has already passed (WAT).",
      }, sharedCache(300, 600, 3600));
    }
  }

  const cacheKey = sportParam + "|" + (lite ? "lite|" : "") + (dateParam || (daysParam ? "days" + daysParam : "all")) + "|" + todayKey;
  const hit = memCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) {
    return send(res, 200, hit.body, FIX_CACHE);
  }
  const deadline = Date.now() + 25000; // return partial before client timeout; CDN caches it
  try {
    const first = await fetchPage(sportParam, timeline, 1, deadline);
    if (!first) {
      if (!lite) {
        const cov = await coverageFallback(sportParam, fromKey, toKey, now);
        if (cov.fixtures.length) return send(res, 200,
          coverageBody(sportParam, dateParam, fromKey, toKey, cov),
          FIX_PARTIAL_CACHE);
      }
      return send(res, 429, {
        ok: false,
        error: "SportyBet is rate-limiting fixture requests right now. Showing researched pool; try again shortly.",
      });
    }
    const totalNum = first.data.totalNum ?? null;
    let events = collectEvents(first.data);
    let pagesFetched = 1;
    let pagesFailed = 0;

    if (toKey && totalNum && totalNum > 100) {
      const totalPages = Math.min(12, Math.ceil(totalNum / 100));
      // Sequential + paced: parallel bursts trip SportyBet's throttle and lose pages.
      for (let p = 2; p <= totalPages; p++) {
        if (Date.now() + 7000 > deadline) { pagesFailed += totalPages - p + 1; break; }
        await sleep(5600);
        const j = await fetchPage(sportParam, timeline, p, deadline);
        if (j) { events.push(...collectEvents(j.data)); pagesFetched++; }
        else pagesFailed++;
      }
    }

    const byId = new Map();
    for (const e of events) {
      const f = mapFixture(e, sportParam, lite);
      if (f.eventId && f.home && f.away && f.kickoff && !byId.has(f.eventId)) byId.set(f.eventId, f);
    }
    // Exclude simulated/virtual (SRL = Simulated Reality League, eFootball,
    // vFootball): no real form to research, never in predictions.
    let fixtures = [...byId.values()].filter((f) => f.kickoff > now - 2 * 60 * 1000 &&
      !/\bSRL\b|simulated|virtual|efootball|e-soccer|esoccer/i.test(
        (f.country || "") + " " + (f.league || "") + " " + f.home + " " + f.away));
    if (fromKey && toKey) {
      fixtures = fixtures.filter((f) => {
        const k = watDayKey(f.kickoff);
        return k >= fromKey && k <= toKey;
      });
    }
    if (lite) fixtures = fixtures.filter((f) => f.markets.length);
    fixtures.sort((a, b) => a.kickoff - b.kickoff);
    const partial = pagesFailed > 0 || (!toKey && totalNum && totalNum > events.length);

    const body = {
      ok: true,
      sport: sportParam,
      source: "SportyBet NG (unofficial)",
      fetchedAt: new Date().toISOString(),
      date: dateParam || null,
      from: fromKey, to: toKey,
      count: fixtures.length,
      totalNum,
      pagesFetched,
      partial,
      note: partial
        ? "SportyBet rate-limited some pages — this list may be missing some matches. Odds shown are live at fetch time."
        : "Odds live at fetch time; they move. Kickoff times WAT.",
      lite: lite ? "builder" : undefined,
      fixtures: fixtures.slice(0, lite ? 500 : 1000),
    };
    if (!partial) cacheSet(memCache, cacheKey, { at: Date.now(), body }, 50);
    return send(res, 200, body, partial
      ? FIX_PARTIAL_CACHE
      : FIX_CACHE);
  } catch (err) {
    if (!lite) {
      const cov = await coverageFallback(sportParam, fromKey, toKey, now).catch(() => null);
      if (cov && cov.fixtures.length) return send(res, 200,
        coverageBody(sportParam, dateParam, fromKey, toKey, cov),
        FIX_PARTIAL_CACHE);
    }
    return send(res, 502, { ok: false, error: "Could not reach SportyBet fixtures. Showing researched pool instead." });
  }
};

// Shared-cache wrapper: identical fixture requests (same sport/date/days)
// coalesce into one upstream build for all users; last good body served
// stale (labelled) instead of an error when SportyBet rate-limits.
const bodyMem = new Map();
module.exports = async (req, res) => {
  if (req.method !== "GET") return fixturesHandler(req, res);
  const u = new URL(req.url, "https://oddsvault.local");
  const key = ["fixtures", (u.searchParams.get("sport") || "football").toLowerCase(),
    u.searchParams.get("lite") || "", u.searchParams.get("date") || "",
    u.searchParams.get("days") || "", watDayKey(Date.now())].join("|");
  const hit = bodyMem.get(key);
  const ttl = hit && hit.body && hit.body.partial ? 300000 : 600000;
  if (hit && Date.now() - hit.at < ttl) return send(res, 200, hit.body, hit.cache);
  const out = await singleflight(key, () => capture(fixturesHandler, req));
  if (out.status === 200 && out.body && out.body.ok) {
    cacheSet(bodyMem, key, { at: Date.now(), body: out.body, cache: out.cache || FIX_CACHE }, 80);
    return send(res, 200, out.body, out.cache || FIX_CACHE);
  }
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000)
    return send(res, 200, { ...hit.body, stale: true,
      note: "Showing the last loaded fixtures — SportyBet is rate-limiting right now. Odds may have moved." }, FIX_PARTIAL_CACHE);
  return send(res, out.status, out.body, out.cache || undefined);
};
// Exported for local tests only.
module.exports._coverageFallback = coverageFallback;
