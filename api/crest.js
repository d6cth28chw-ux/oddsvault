// GET /api/crest?name=...&sport=football|basketball|hockey|tennis|darts|...
// Real crest / player-photo lookup. Sources: TheSportsDB badges + player
// thumbs, ESPN team logos (exact display-name match) for basketball/hockey.
// Exact-name matching only — a wrong club/player image is never shown;
// no verified match -> ok:false and the front-end keeps its monogram.
// NCAA school logos: SportyBet names include the nickname ("Liberty
// Flames"); the school entry ("Liberty") carries the same school logo, so a
// strict name-prefix match is accepted for college sports only.
const { send, rateLimited, clientKey, sharedCache, singleflight, capture, cacheSet } = require("./_lib/bookie");

const ALIAS = {
  "Man City": "Manchester City", "Man Utd": "Manchester United",
  "Wolves": "Wolverhampton Wanderers", "PSG": "Paris SG",
  "Sporting": "Sporting CP", "Porto": "Porto", "Braga": "SC Braga",
  "Leicester": "Leicester City", "Luton": "Luton Town",
  "Huddersfield": "Huddersfield Town", "Galatasaray Istanbul": "Galatasaray",
  "Tottenham": "Tottenham Hotspur", "Brighton": "Brighton and Hove Albion",
  "Brighton & Hove Albion": "Brighton and Hove Albion", "Leeds": "Leeds United",
  "Newcastle": "Newcastle United", "Nottm Forest": "Nottingham Forest",
  "West Ham": "West Ham United", "Ipswich": "Ipswich Town",
  "Bournemouth": "AFC Bournemouth", "Man United": "Manchester United",
  "Sheff Utd": "Sheffield United", "Sheff Wed": "Sheffield Wednesday",
  "QPR": "Queens Park Rangers", "Spurs": "Tottenham Hotspur",
  "AL Ahly SC": "Al Ahly", "Al Ahly SC": "Al Ahly", "Al-Ahly": "Al Ahly",
  "Fajr Sepasi FC": "Fajr Sepasi Shiraz", "Sepahan SC": "Sepahan",
  "Al-Nasr Dubai CSC": "Al Nasr Dubai", "Khor Fakkan Club": "Khor Fakkan",
  "Shams Azar Qazvin": "Shams Azar", "Paykan FC": "Paykan",
  "Baku SC": "Baku Sporting", "Cabrayil": "Jabrayil",
  "AEK Larnaca": "AEK Larnaca", "Anadolu Efes SK": "Anadolu Efes",
  "BC Zalgiris Kaunas": "Zalgiris Kaunas", "Baskets Bonn": "Telekom Baskets Bonn",
};
const SPORT_DB = { // OddsVault sport -> TheSportsDB strSport values accepted
  football: ["Soccer"], basketball: ["Basketball"], hockey: ["Ice Hockey"],
  tennis: ["Tennis"], darts: ["Darts"], baseball: ["Baseball"],
  cricket: ["Cricket"], volleyball: ["Volleyball"], handball: ["Handball"],
  rugby: ["Rugby"], mma: ["Fighting"], boxing: ["Fighting"],
  golf: ["Golf"], snooker: ["Snooker"], badminton: ["Badminton"],
  "table tennis": ["Table Tennis"], "american football": ["American Football"],
  futsal: ["Soccer"], badminton: ["Badminton"],
};
// Same-school logo may sit under another college sport entry.
const COLLEGE_SPORTS = ["Basketball", "American Football", "Ice Hockey", "Baseball"];
const PLAYER_SPORTS = { tennis: "Tennis", darts: "Darts", golf: "Golf", snooker: "Snooker", mma: "Fighting", boxing: "Fighting", badminton: "Badminton", "table tennis": "Table Tennis" };
const ESPN_TEAMS = {
  football: ["soccer/eng.1", "soccer/eng.2", "soccer/esp.1", "soccer/ita.1", "soccer/ger.1", "soccer/fra.1"],
  basketball: ["basketball/nba", "basketball/mens-college-basketball", "basketball/womens-college-basketball", "basketball/wnba"],
  hockey: ["hockey/nhl"],
  baseball: ["baseball/mlb"],
  "american football": ["football/nfl", "football/college-football"],
};
const espnCache = new Map(); // feed -> {at, teams:[{names:[],logo}]}

const norm = (s) => String(s || "").toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const words = (s) => String(s || "").toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);

function validImage(raw) {
  if (typeof raw !== "string" || raw.length > 500) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
    const h = u.hostname.toLowerCase();
    const ok = h === "thesportsdb.com" || h.endsWith(".thesportsdb.com") ||
      h === "espncdn.com" || h.endsWith(".espncdn.com");
    return ok ? u.href : null;
  } catch { return null; }
}

async function getJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": "OddsVault/1.0" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("upstream " + r.status);
  return r.json().catch(() => null);
}
async function searchTeams(q) {
  const j = await getJson("https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=" + encodeURIComponent(q));
  return (j && j.teams) || [];
}
async function searchPlayers(q) {
  const j = await getJson("https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=" + encodeURIComponent(q));
  return (j && j.player) || [];
}

async function espnLogo(sport, name) {
  const feeds = ESPN_TEAMS[sport];
  if (!feeds) return null;
  for (const feed of feeds) {
    let hit = espnCache.get(feed);
    if (!hit || Date.now() - hit.at > 86400000) {
      try {
        const j = await getJson("https://site.api.espn.com/apis/site/v2/sports/" + feed + "/teams?limit=500");
        const list = (((j || {}).sports || [])[0] || {}).leagues?.[0]?.teams || [];
        hit = { at: Date.now(), teams: list.map((x) => {
          const t = x.team || {};
          return { names: [t.displayName, t.shortDisplayName, t.name, t.location].filter(Boolean),
            logo: validImage((t.logos && t.logos[0] && t.logos[0].href) || "") };
        }).filter((t) => t.logo) };
        espnCache.set(feed, hit);
      } catch { continue; }
    }
    const pick = hit.teams.find((t) => t.names.some((n) => norm(n) === norm(name)));
    if (pick) return { badge: pick.logo, matched: pick.names[0], source: "ESPN" };
  }
  return null;
}

function teamNames(t) {
  return [t.strTeam].concat(String(t.strTeamAlternate || "").split(",")).map((s) => s.trim()).filter(Boolean);
}
// Strict college prefix: matched entry is the school part of the full name,
// e.g. "Liberty" for "Liberty Flames", "Maryland Eastern Shore Women"
// (gender suffix ignored) for "Maryland Eastern Shore Hawks".
function collegePrefixMatch(t, name) {
  const full = words(name);
  if (full.length < 2) return false;
  return teamNames(t).some((n) => {
    const base = words(n).filter((w) => w !== "women" && w !== "men" && w !== "womens" && w !== "mens");
    return base.length >= 1 && base.length < full.length &&
      base.every((w, i) => full[i] === w);
  });
}

async function lookup(name, sport) {
  const cleaned = name.replace(/\s*\([^)]*\)\s*$/, "").replace(/^AL\s+/, "Al ").trim();
  const query = (Object.hasOwn(ALIAS, name) ? ALIAS[name] : null) ||
    (Object.hasOwn(ALIAS, cleaned) ? ALIAS[cleaned] : null) ||
    cleaned.replace(/\s+(U21|U23|II|Women|W)$/i, "");
  // Players first for individual sports.
  if (PLAYER_SPORTS[sport]) {
    // SportyBet player formats: "Surname, First", "Surname, I", "Surname I."
    let q = query.replace(/\s*\([^)]*\)\s*$/, "").trim();
    let surname = q, first = "";
    if (q.includes(",")) { const parts = q.split(",").map((x) => x.trim()); surname = parts[0]; first = parts[1] || ""; q = (first.length > 1 ? first + " " : "") + surname; }
    else { const m = q.match(/^(.+?)\s+([A-Za-z])\.?$/); if (m) { surname = m[1]; first = m[2]; q = surname; } }
    const players = await searchPlayers(q);
    const inSport = players.filter((p) => p.strSport === PLAYER_SPORTS[sport]);
    let pick = inSport.find((p) => norm(p.strPlayer) === norm(q));
    if (!pick && first) {
      // Surname exact + first name/initial exact; only if unambiguous.
      const cands = inSport.filter((p) => {
        const w = words(p.strPlayer);
        return w.length >= 2 && norm(w[w.length - 1]) === norm(surname) &&
          (first.length === 1 ? w[0][0] === first.toLowerCase() : norm(w[0]) === norm(first));
      });
      if (cands.length === 1) pick = cands[0];
    }
    const img = pick && validImage(pick.strCutout || pick.strThumb || "");
    if (pick && img) return { badge: img, matched: pick.strPlayer, source: "TheSportsDB", kind: "player" };
    return null; // never fall back to a team badge for a player sport
  }
  // ESPN exact logo (covers NCAA nicknames TheSportsDB lacks).
  const espn = await espnLogo(sport, query).catch(() => null) || await espnLogo(sport, name).catch(() => null);
  if (espn) return { ...espn, kind: "team" };
  const accepted = SPORT_DB[sport] || null;
  const tries = [query,
    query.replace(/\s+(FC|SK|SC|AFC|CF|FK|Club|Basket|Basketball)$/i, ""),
    query.replace(/^(BC|AS|AC|FC|SC|SK)\s+/i, ""),
    query.replace(/\s+(FC|SK|SC|AFC|CF|FK|Club)$/i, "").replace(/^(BC|AS|AC|FC|SC|SK)\s+/i, "")];
  // College nickname strip: try dropping trailing words for the search.
  const w = query.split(/\s+/);
  if (w.length > 1) tries.push(w.slice(0, -1).join(" "));
  if (w.length > 2) tries.push(w.slice(0, -2).join(" "));
  const seen = new Set();
  for (const q of tries) {
    if (!q || seen.has(q)) continue;
    seen.add(q);
    const teams = await searchTeams(q);
    const withBadge = teams.filter((t) => t.strBadge && validImage(t.strBadge));
    // 1) exact name in the right sport
    let pick = withBadge.find((t) => (!accepted || accepted.includes(t.strSport)) &&
      teamNames(t).some((n) => norm(n) === norm(query) || norm(n) === norm(name) || norm(n) === norm(cleaned)));
    // 2) college school-prefix (same school logo under a college sport)
    if (!pick && (sport === "basketball" || sport === "hockey" || sport === "baseball" || sport === "american football")) {
      pick = withBadge.find((t) => COLLEGE_SPORTS.includes(t.strSport) && collegePrefixMatch(t, name));
    }
    if (pick) return { badge: validImage(pick.strBadge), matched: pick.strTeam, source: "TheSportsDB", kind: "team" };
  }
  return null;
}

async function crestHandler(req, res) {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("crest:" + clientKey(req), 240)) {
    return send(res, 429, { ok: false, error: "Too many crest requests — try again in a minute." });
  }
  const q = req.query || {};
  if (Array.isArray(q.name) || Array.isArray(q.sport)) return send(res, 400, { ok: false, error: "name/sport must be single values" });
  const name = String(q.name || "").trim().slice(0, 80);
  const sport = String(q.sport || "football").trim().toLowerCase().replace(/-/g, " ").slice(0, 30);
  if (!name) return send(res, 400, { ok: false, error: "name required" });
  try {
    const hit = await lookup(name, sport);
    if (!hit || !hit.badge) {
      return send(res, 200, { ok: false, name, sport, error: "No verified crest/photo match — monogram shown." },
        sharedCache(3600, 86400, 604800));
    }
    return send(res, 200,
      { ok: true, name, sport, matched: hit.matched, badge: hit.badge, source: hit.source, kind: hit.kind },
      sharedCache(86400, 604800, 604800));
  } catch (e) {
    return send(res, 502, { ok: false, name, sport, error: "Crest lookup unavailable — monogram shown." });
  }
}
// Shared-cache wrapper: same crest looked up by every user once, then
// memoised (hit 24h / miss 1h) + CDN-shared; stale served on upstream error.
const crestMem = new Map();
async function handler(req, res) {
  if (req.method !== "GET") return crestHandler(req, res);
  const q = req.query || {};
  const name = String(q.name || "").trim().slice(0, 80);
  const sport = String(q.sport || "football").trim().toLowerCase().replace(/-/g, " ").slice(0, 30);
  if (!name || Array.isArray(q.name) || Array.isArray(q.sport)) return crestHandler(req, res);
  const key = "crest:" + sport + "|" + name.toLowerCase();
  const hit = crestMem.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return send(res, 200, hit.body, hit.cache);
  const out = await singleflight(key, () => capture(crestHandler, req));
  if (out.status === 200 && out.body) {
    cacheSet(crestMem, key, { at: Date.now(), body: out.body,
      cache: out.cache || sharedCache(86400, 604800, 604800),
      ttl: out.body.ok ? 86400000 : 3600000 }, 2000);
    return send(res, 200, out.body, out.cache || undefined);
  }
  if (hit) return send(res, 200, hit.body, hit.cache);
  return send(res, out.status, out.body, out.cache || undefined);
}
module.exports = handler;
module.exports.validBadge = validImage;
module.exports.lookup = lookup;
