// GET /api/crest?name=Real%20Madrid — real club crest lookup for teams beyond
// the baked researched pool (live fixtures / builder / Doctor legs).
// Source: TheSportsDB badge images (hotlinked, not copied). Exact-name match
// only, so a wrong club's crest is never shown; no match -> ok:false and the
// front-end keeps its monogram. CDN-cached a day per name.
const { send, rateLimited, clientKey } = require("./_lib/bookie");

const ALIAS = {
  "Man City": "Manchester City", "Man Utd": "Manchester United",
  "Wolves": "Wolverhampton Wanderers", "PSG": "Paris SG",
  "Atletico Madrid": "Atletico Madrid", "Sporting": "Sporting CP",
  "Porto": "Porto", "Braga": "SC Braga", "Leicester": "Leicester City",
  "Luton": "Luton Town", "Huddersfield": "Huddersfield Town",
  "Galatasaray Istanbul": "Galatasaray",
};
const norm = (s) => String(s || "").toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");

async function search(q) {
  const r = await fetch(
    "https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=" + encodeURIComponent(q),
    { headers: { "User-Agent": "OddsVault/1.0" }, signal: AbortSignal.timeout(8000) }
  );
  if (!r.ok) throw new Error("crest upstream " + r.status);
  const j = await r.json().catch(() => null);
  return (j && j.teams) || [];
}

// Badge must be https on thesportsdb.com itself or a subdomain of it
// (endsWith("thesportsdb.com") alone would accept evilthesportsdb.com).
function validBadge(raw) {
  if (typeof raw !== "string" || raw.length > 500) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
    const h = u.hostname.toLowerCase();
    return h === "thesportsdb.com" || h.endsWith(".thesportsdb.com") ? u.href : null;
  } catch { return null; }
}

async function handler(req, res) {
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET only" });
  if (rateLimited("crest:" + clientKey(req), 120)) {
    return send(res, 429, { ok: false, error: "Too many crest requests — try again in a minute." });
  }
  const rawName = req.query && req.query.name;
  if (Array.isArray(rawName)) return send(res, 400, { ok: false, error: "name must be a single team name" });
  const name = String(rawName || "").trim().slice(0, 80);
  if (!name) return send(res, 400, { ok: false, error: "name required" });
  const query = (Object.hasOwn(ALIAS, name) ? ALIAS[name] : null) || name.replace(/\s+(U21|U23|II)$/i, "");
  try {
    let teams = await search(query);
    if (!teams.length) teams = await search(query.replace(/\s+(FC|SK|SC|AFC)$/i, ""));
    const soccer = teams.filter((t) => t.strSport === "Soccer" && t.strBadge);
    const pick = soccer.find((t) =>
      [t.strTeam].concat(String(t.strTeamAlternate || "").split(","))
        .some((n) => norm(n) === norm(query) || norm(n) === norm(name)));
    const badge = validBadge(pick?.strBadge || "");
    if (!pick || !badge) {
      return send(res, 200, { ok: false, name, error: "No verified crest match — monogram shown." },
        "public, s-maxage=3600, stale-while-revalidate=86400");
    }
    return send(res, 200,
      { ok: true, name, matched: pick.strTeam, badge, source: "TheSportsDB" },
      "public, s-maxage=86400, stale-while-revalidate=604800");
  } catch (e) {
    return send(res, 502, { ok: false, name, error: "Crest lookup unavailable — monogram shown." });
  }
}
module.exports = handler;
module.exports.validBadge = validBadge;
