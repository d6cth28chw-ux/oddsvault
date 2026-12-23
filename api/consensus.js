// GET /api/consensus?home=&away=&kickoff=ms
// Sharp reference price from Pinnacle guest API (public, no key) matched by
// team names + kickoff window. Returns devigged 1X2 probabilities + decimal
// odds + fetch timestamp. Honest no-match; never fabricates a price.
// Consensus (>=3 books) is computed client/routine-side from SportyBet +
// MSport (code read-back) + Pinnacle; this endpoint supplies the Pinnacle leg.
const { send, rateLimited, clientKey, sharedCache, singleflight, capture, cacheSet } = require("./_lib/bookie");
let cache = { at: 0, matchups: null };

function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|afc|cd|ud|sd|rc|ac|as|ss|us|sk|fk|if|bk|club|de|the)\b/g, " ")
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
const ALIAS = { "manchester united":"man united","manchester city":"man city","tottenham hotspur":"tottenham",
  "wolverhampton wanderers":"wolves","brighton hove albion":"brighton","west ham united":"west ham",
  "newcastle united":"newcastle","nottingham forest":"nottm forest","atletico madrid":"ath madrid",
  "athletic bilbao":"ath bilbao","inter milan":"inter","paris saint germain":"paris sg",
  "bayern munich":"bayern","borussia dortmund":"dortmund","sporting cp":"sporting","sl benfica":"benfica",
  "fc porto":"porto","psv eindhoven":"psv","ajax amsterdam":"ajax","galatasaray istanbul":"galatasaray",
  "fenerbahce istanbul":"fenerbahce","besiktas istanbul":"besiktas" };
function key(s) { const n = norm(s); return ALIAS[n] || n; }
function americanToDecimal(p) { return p > 0 ? 1 + p / 100 : 1 + 100 / Math.abs(p); }

async function matchups() {
  if (cache.matchups && Date.now() - cache.at < 10 * 60 * 1000) return cache.matchups;
  return singleflight("pinnacle-matchups", fetchMatchups);
}
async function fetchMatchups() {
  if (cache.matchups && Date.now() - cache.at < 10 * 60 * 1000) return cache.matchups;
  const r = await fetch("https://guest.api.arcadia.pinnacle.com/0.1/sports/29/matchups?withSpecials=false",
    { headers: { Accept: "application/json", "User-Agent": "OddsVault/1.0" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("pinnacle " + r.status);
  const d = await r.json();
  cache = { at: Date.now(), matchups: Array.isArray(d) ? d.slice(0, 5000) : [] };
  return cache.matchups;
}

async function consensusHandler(req, res) {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("consensus:" + clientKey(req), 60)) return send(res, 429, { ok: false, error: "Too many requests" });
  const q = new URL(req.url, "https://x").searchParams;
  const home = (q.get("home") || "").trim(), away = (q.get("away") || "").trim();
  const kickoff = Number(q.get("kickoff") || 0);
  if (!home || !away) return send(res, 400, { ok: false, error: "home and away required" });
  if (home.length > 80 || away.length > 80) return send(res, 400, { ok: false, error: "home/away too long" });
  if (!Number.isFinite(kickoff) || kickoff < 0) return send(res, 400, { ok: false, error: "kickoff must be epoch ms" });
  try {
    const all = await matchups();
    const hk = key(home), ak = key(away);
    let best = null;
    for (const m of all) {
      const parts = (m.participants || []).filter(p => p.alignment === "home" || p.alignment === "away");
      const h = parts.find(p => p.alignment === "home"), a = parts.find(p => p.alignment === "away");
      if (!h || !a) continue;
      if (key(h.name) !== hk || key(a.name) !== ak) continue;
      const t = Date.parse(m.startTime || "");
      if (kickoff && t && Math.abs(t - kickoff) > 36 * 3600 * 1000) continue;
      best = m; break;
    }
    if (!best) return send(res, 200, { ok: true, matched: false, source: "Pinnacle (sharp reference)",
      note: "No confident Pinnacle match for this fixture. No price invented." }, sharedCache(600, 600, 3600));
    const r = await fetch(`https://guest.api.arcadia.pinnacle.com/0.1/matchups/${encodeURIComponent(String(best.id).slice(0, 32))}/markets/related/straight`,
      { headers: { Accept: "application/json", "User-Agent": "OddsVault/1.0" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error("pinnacle markets " + r.status);
    const markets = await r.json();
    const ml = (Array.isArray(markets) ? markets : []).find(m => m.type === "moneyline" && m.period === 0 && !m.isAlternate && m.status === "open");
    if (!ml) return send(res, 200, { ok: true, matched: true, priced: false, source: "Pinnacle (sharp reference)",
      league: best.league && best.league.name, note: "Match found but 1X2 not priced/open right now." }, sharedCache(300, 600, 3600));
    const odds = {};
    for (const p of ml.prices || []) odds[p.designation] = americanToDecimal(p.price);
    if (!odds.home || !odds.draw || !odds.away)
      return send(res, 200, { ok: true, matched: true, priced: false, source: "Pinnacle (sharp reference)", note: "Incomplete 1X2 prices." }, sharedCache(300, 600, 3600));
    const imp = [1 / odds.home, 1 / odds.draw, 1 / odds.away], tot = imp.reduce((a, b) => a + b, 0);
    return send(res, 200, { ok: true, matched: true, priced: true, source: "Pinnacle (sharp reference)",
      league: best.league && best.league.name, kickoff: best.startTime,
      odds: { home: +odds.home.toFixed(3), draw: +odds.draw.toFixed(3), away: +odds.away.toFixed(3) },
      devigged: imp.map(x => +(x / tot).toFixed(4)), margin: +(tot - 1).toFixed(4),
      fetchedAt: new Date().toISOString() }, sharedCache(300, 600, 3600));
  } catch (e) {
    return send(res, 200, { ok: true, matched: false, source: "Pinnacle (sharp reference)",
      note: "Reference price unavailable right now (" + String(e.message || e).slice(0, 80) + "). No price invented." }, sharedCache(60, 120, 600));
  }
};
// Shared-cache wrapper: same fixture checked by many users = one Pinnacle
// fetch; priced/no-match memoised, transient errors only 60s.
const consensusMem = new Map();
module.exports = async (req, res) => {
  if (req.method !== "GET") return consensusHandler(req, res);
  const q = new URL(req.url, "https://x").searchParams;
  const home = (q.get("home") || "").trim(), away = (q.get("away") || "").trim();
  if (!home || !away) return consensusHandler(req, res);
  const key = "consensus:" + home.toLowerCase() + "|" + away.toLowerCase() + "|" + (q.get("kickoff") || "");
  const hit = consensusMem.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return send(res, 200, hit.body, hit.cache);
  const out = await singleflight(key, () => capture(consensusHandler, req));
  if (out.status === 200 && out.body) {
    const transient = /unavailable right now/.test(out.body.note || "");
    cacheSet(consensusMem, key, { at: Date.now(), body: out.body,
      cache: out.cache || sharedCache(300, 600, 3600), ttl: transient ? 60000 : 300000 }, 500);
  }
  return send(res, out.status, out.body, out.cache || undefined);
};
