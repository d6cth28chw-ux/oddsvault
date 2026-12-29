// Step 2 (owner-approved 2026-12-29): indexable server-rendered pages.
// /picks, /record and /tools rewrite here. Content comes from the same
// live daily payload as the app, so crawlers and people see the same
// codes, locked NO BET sizes and yesterday settlement summary.
// Privacy: only public ladder/slips and yesterday settlement marks are
// rendered. Owner stakes/balance/caps/routines never enter this file.
// Model policy (owner 2026-12-29, Gemini position): Dixon-Coles/Elo
// weight is 0% for published picks; chances are price-based (100%
// market) until walk-forward + clean ledger prove a gain.
const storage = require("./storage");
const BASE = "https://oddsvaultng.vercel.app";
const MODEL_WEIGHT = 0; // shadow-test only; never influences published picks

function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function pct(v) {
  const n = Number(v);
  return Number.isFinite(n) ? (n * 100).toFixed(2) + "%" : "not shown";
}
function odds(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : "not shown";
}
function lagos(ms) {
  if (!Number.isFinite(Number(ms))) return "";
  return new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(Number(ms))) + " WAT";
}
function isLocked(s) {
  return !!(s && (s.locked === true || s.playable === false ||
    /\bLOCKED\b/.test(String(s.note || ""))));
}
function slipState(s, now) {
  const kicks = (s.legs || []).map((l) => Number(l && l.kickoff)).filter(Number.isFinite);
  if (isLocked(s)) return "locked";
  if (["won", "lost", "void"].includes(String(s.result || "").toLowerCase())) return "settled";
  if (kicks.length && Math.min(...kicks) <= now) return "expired";
  return "current";
}
function legLine(l) {
  const teams = [l.home, l.away].filter(Boolean).join(" v ");
  const bits = [teams, l.sel, l.odds ? "@ " + odds(l.odds) : "", lagos(l.kickoff)]
    .filter(Boolean).join(" · ");
  return "<li>" + esc(bits) + (l.league ? " <span class=\"mut\">(" + esc(l.league) + ")</span>" : "") + "</li>";
}
function slipCard(s, now) {
  const state = slipState(s, now);
  const combined = Number(s.combined || s.odds);
  const est = Number(s.est);
  const be = combined > 1 ? 1 / combined : NaN;
  const label = state === "locked" ? "LOCKED — NO BET. Do not stake."
    : state === "expired" ? "Expired — first game has started. Do not stake."
    : state === "settled" ? "Settled: " + esc(s.result)
    : "Current playable size";
  const note = String(s.note || "").slice(0, 420);
  return "<article class=\"card" + (state === "locked" ? " locked" : "") + "\">"
    + "<p class=\"state\">" + esc(label) + "</p>"
    + "<h2>" + esc(s.target) + " odds target · " + odds(combined) + " actual</h2>"
    + (s.code ? "<p class=\"code\">" + esc(s.code) + "</p>" : "")
    + "<p>Price-based estimated chance <strong>" + pct(est) + "</strong> · break-even <strong>"
    + pct(be) + "</strong>. Below break-even means no proven edge. Nothing is sure.</p>"
    + "<ul>" + (s.legs || []).map(legLine).join("") + "</ul>"
    + (note ? "<p class=\"mut\">" + esc(note) + "</p>" : "")
    + "</article>";
}
function shell(page, title, desc, body, items) {
  const canonical = BASE + "/" + page;
  const ld = {
    "@context": "https://schema.org", "@type": "WebPage", name: title,
    url: canonical, description: desc, inLanguage: "en-NG",
    isPartOf: { "@type": "WebSite", name: "OddsVault", url: BASE + "/" },
  };
  if (items && items.length) ld.mainEntity = {
    "@type": "ItemList",
    itemListElement: items.map((name, i) => ({
      "@type": "ListItem", position: i + 1, name: String(name).slice(0, 120),
    })),
  };
  return "<!doctype html><html lang=\"en-NG\"><head><meta charset=\"utf-8\">"
    + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
    + "<title>" + esc(title) + "</title>"
    + "<meta name=\"description\" content=\"" + esc(desc) + "\">"
    + "<link rel=\"canonical\" href=\"" + canonical + "\">"
    + "<meta name=\"robots\" content=\"index,follow\">"
    + "<meta property=\"og:type\" content=\"website\"><meta property=\"og:site_name\" content=\"OddsVault\">"
    + "<meta property=\"og:title\" content=\"" + esc(title) + "\">"
    + "<meta property=\"og:description\" content=\"" + esc(desc) + "\">"
    + "<meta property=\"og:url\" content=\"" + canonical + "\">"
    + "<meta property=\"og:image\" content=\"" + BASE + "/og-image.png\">"
    + "<meta name=\"twitter:card\" content=\"summary_large_image\">"
    + "<link rel=\"icon\" type=\"image/png\" sizes=\"32x32\" href=\"/favicon-32.png?v=1\">"
    + "<script type=\"application/ld+json\">" + JSON.stringify(ld).replace(/</g, "\\u003c") + "</script>"
    + "<style>*{box-sizing:border-box}body{margin:0;background:#fff;color:#0a1220;"
    + "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:16px;line-height:1.55}"
    + "main{max-width:760px;margin:0 auto;padding:20px 16px 48px}h1{font-size:28px;line-height:1.2;margin:14px 0 8px}"
    + "h2{font-size:20px;line-height:1.25;margin:6px 0 8px}.brand{font-size:20px;font-weight:800;color:#0a1220;text-decoration:none}"
    + ".brand b{color:#1d4ed8}nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}"
    + "nav a,.cta{display:inline-flex;align-items:center;min-height:44px;padding:10px 14px;border:1.5px solid #b9cbe8;"
    + "border-radius:12px;color:#1d4ed8;font-weight:700;text-decoration:none;background:#fff}"
    + ".cta{background:#1d6fe0;color:#fff;border-color:#1d6fe0}.card{border:1.5px solid #d8deea;border-radius:16px;"
    + "padding:16px;margin:14px 0;background:#fff}.locked{background:#fff7ed;border-color:#d9a05b}"
    + ".state{font-weight:800;margin:0 0 4px}.code{font-size:26px;font-weight:800;letter-spacing:.12em;margin:8px 0;overflow-wrap:anywhere}"
    + ".mut{color:#3d4f73}ul{padding-left:20px}li{margin:6px 0;overflow-wrap:break-word}"
    + ".stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:14px 0}"
    + ".stat{background:#eef3fb;border-radius:12px;padding:12px;text-align:center}.stat b{display:block;font-size:22px}"
    + "@media(max-width:430px){h1{font-size:25px}.stats{grid-template-columns:repeat(3,minmax(0,1fr))}.stat{padding:10px 4px}}"
    + ":focus-visible{outline:3px solid #1d6fe0;outline-offset:2px}</style></head><body><main>"
    + "<a class=\"brand\" href=\"/\">Odds<b>Vault</b></a>"
    + "<nav aria-label=\"OddsVault pages\"><a href=\"/picks\">Today's picks</a><a href=\"/record\">Yesterday's results</a>"
    + "<a href=\"/tools\">Free tools</a><a href=\"/sportybet-code-converter\">Code converter</a>"
    + "<a href=\"/slip-doctor\">Slip Doctor</a><a href=\"/odds-to-chance-calculator\">Odds calculator</a></nav>"
    + body
    + "<footer><p><strong>18+. Nothing is sure.</strong> OddsVault shows price-based estimated chance next to "
    + "break-even. Our Dixon-Coles/Elo model currently has 0% weight in published picks and runs as a shadow test only "
    + "until it proves a gain. Only stake what you can afford to lose. Never chase losses.</p></footer>"
    + "</main></body></html>";
}
function renderPicks(d, now) {
  now = now || Date.now();
  const ladder = Array.isArray(d && d.ladder) ? d.ladder : [];
  const slips = Array.isArray(d && d.slips) ? d.slips : [];
  const ladderCodes = new Set(ladder.map((s) => s && s.code).filter(Boolean));
  const locked = slips.filter((s) => s && isLocked(s) && !ladderCodes.has(s.code));
  const date = (d && d.ladderDate) || "today";
  let body = "<h1>Today's least-risk picks</h1>"
    + "<p>Slip date: <strong>" + esc(date) + "</strong>. Safest first. Every size shows price-based estimated "
    + "chance and break-even. Locked sizes are NO BET and must not be staked.</p>"
    + "<p>Ten slips are published once a day (1.5, 2, 3, 5, 10, 20, 30, 50, 75 and 100 odds) "
    + "and are not refreshed or replaced during the day.</p>";
  if (!ladder.length && !locked.length) {
    body += "<section class=\"card\"><h2>No current picks published</h2><p>Check back later. "
      + "We would rather show nothing than pad a slip with weak legs.</p></section>";
  }
  body += ladder.map((s) => slipCard(s, now)).join("");
  if (locked.length) {
    body += "<h2>Locked sizes today</h2><p>These codes are kept for honest scoring only. Do not stake them.</p>"
      + locked.map((s) => slipCard(s, now)).join("");
  }
  body += "<p><a class=\"cta\" href=\"/#picks\">Open picks in the app</a></p>"
    + "<p>See <a href=\"/record\">yesterday's results</a> or use the <a href=\"/tools\">free tools</a> "
    + "to check your own slip before staking.</p>";
  const items = ladder.concat(locked).map((s) =>
    (s.target + " odds " + (s.code || "") + " " + odds(s.combined || s.odds)).trim());
  return shell("picks",
    "Today's Least-Risk Picks — Honest Chance and Break-Even | OddsVault",
    "Today's safest-first OddsVault picks with real codes, price-based estimated chance, break-even and locked NO BET sizes. Nothing is sure. 18+.",
    body, items);
}

function lagosDateKey(ms) {
  if (!Number.isFinite(Number(ms))) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Number(ms)));
}
function parseDateLabel(label) {
  const m = String(label || "").match(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})/);
  if (!m) return "";
  const months = {Jan:"01",Feb:"02",Mar:"03",Apr:"04",May:"05",Jun:"06",Jul:"07",Aug:"08",Sep:"09",Oct:"10",Nov:"11",Dec:"12"};
  return m[3] + "-" + months[m[2]] + "-" + m[1].padStart(2, "0");
}
function rowDateKey(s) {
  const kicks = (s.legs || []).map((l) => lagosDateKey(l && l.kickoff)).filter(Boolean).sort();
  if (kicks.length) return kicks[0];
  const raw = s.date || s.ladderDate || s.publishedAt || s.settledAt || "";
  return parseDateLabel(raw) || String(raw).slice(0, 10);
}
function renderRecord(d) {
  const rowsAll = Array.isArray(d && d.yesterday) ? d.yesterday : [];
  const seen = new Set(), rows = [];
  const dayKey = parseDateLabel(d && d.yesterdayDate);
  for (const s of rowsAll) {
    if (!s || !s.code || seen.has(s.code)) continue;
    // yesterday[] is cumulative append-only history; the public page is
    // one settlement day only, so filter by leg kickoff day (Lagos).
    if (dayKey && rowDateKey(s) && rowDateKey(s) !== dayKey) continue;
    seen.add(s.code); rows.push(s);
  }
  const won = rows.filter((s) => String(s.result || "").toLowerCase() === "won");
  const lost = rows.filter((s) => String(s.result || "").toLowerCase() === "lost");
  const pending = rows.filter((s) => !["won", "lost", "void"].includes(String(s.result || "").toLowerCase()));
  const biggest = won.slice().sort((a, b) =>
    Number(b.combined || b.odds || 0) - Number(a.combined || a.odds || 0))[0];
  const date = (d && d.yesterdayDate) || "yesterday";
  let body = "<h1>Yesterday's results</h1><p>Settlement date: <strong>" + esc(date) + "</strong>. "
    + "One code is one entry. Losses are shown, not hidden.</p>";
  if (!rows.length) {
    body += "<section class=\"card\"><h2>Results not available yet</h2><p>Yesterday's settlement has not "
      + "been published to this page yet. We will not guess a result.</p></section>";
  } else {
    body += "<div class=\"stats\"><div class=\"stat\"><b>" + won.length + "</b>won</div>"
      + "<div class=\"stat\"><b>" + lost.length + "</b>lost</div>"
      + "<div class=\"stat\"><b>" + pending.length + "</b>pending</div></div>"
      + "<p>" + rows.length + " unique codes settled or pending."
      + (biggest ? " Biggest win: <strong>" + esc(biggest.code) + " at " + odds(biggest.combined || biggest.odds) + " odds</strong>." : "")
      + "</p>";
    body += rows.map((s) => {
      const result = String(s.result || "pending").toLowerCase();
      const note = String(s.resultNote || s.settlementNote || "").slice(0, 300);
      return "<article class=\"card\"><p class=\"state\">" + esc(result.toUpperCase()) + "</p>"
        + "<h2>" + esc(s.code) + " · " + odds(s.combined || s.odds) + " odds</h2>"
        + "<p>Target " + esc(s.target || "not shown") + " odds · price-based estimated chance "
        + pct(s.est) + " · break-even " + pct(1 / Number(s.combined || s.odds)) + ".</p>"
        + (note && !/calledmayor|mayorxzn|balance|stake/i.test(note)
          ? "<p class=\"mut\">" + esc(note) + "</p>" : "")
        + "</article>";
    }).join("");
  }
  body += "<p><a class=\"cta\" href=\"/picks\">See today's picks</a></p>"
    + "<p>Past results do not promise future results. Check any slip with <a href=\"/slip-doctor\">Slip Doctor</a>.</p>";
  return shell("record",
    "Yesterday's Results — Won, Lost and Pending Codes | OddsVault",
    "OddsVault yesterday settlement summary: unique codes won, lost and pending, biggest win and honest chance versus break-even. 18+.",
    body, rows.map((s) => s.code + " " + String(s.result || "pending")));
}
function renderTools() {
  const body = "<h1>Free betting slip tools</h1>"
    + "<p>Plain tools, no account needed. Each one shows the maths before you stake.</p>"
    + "<article class=\"card\"><h2>SportyBet code converter</h2><p>Step 1: paste a booking code. "
    + "Step 2: check every leg and combined odds. Step 3: convert where supported or copy the slip honestly.</p>"
    + "<p><a class=\"cta\" href=\"/sportybet-code-converter\">Convert a code</a></p></article>"
    + "<article class=\"card\"><h2>Slip Doctor</h2><p>Step 1: paste your code. Step 2: see weakest legs first. "
    + "Step 3: cut the slip smaller or skip it.</p><p><a class=\"cta\" href=\"/slip-doctor\">Check my slip</a></p></article>"
    + "<article class=\"card\"><h2>Odds to chance calculator</h2><p>Step 1: enter combined odds. "
    + "Step 2: read break-even chance. Step 3: ask if the slip would win that often in 100 repeats.</p>"
    + "<p><a class=\"cta\" href=\"/odds-to-chance-calculator\">Calculate break-even</a></p></article>"
    + "<article class=\"card\"><h2>Builder and Check &amp; cut</h2><p>Build a least-risk slip or cut a big slip "
    + "down inside the app. Real codes only where minted and read back.</p>"
    + "<p><a class=\"cta\" href=\"/#builder\">Open Builder</a> <a href=\"/#doctor\">Check &amp; cut</a></p></article>"
    + "<p>Start with <a href=\"/picks\">today's picks</a> or read <a href=\"/record\">yesterday's results</a>.</p>";
  return shell("tools",
    "Free Betting Slip Tools — Converter, Doctor and Calculator | OddsVault",
    "Free OddsVault tools: SportyBet code converter, Slip Doctor checker, odds to chance calculator, Builder and Check and cut. No account needed. 18+.",
    body, ["SportyBet code converter", "Slip Doctor", "Odds to chance calculator", "Builder"]);
}
async function loadDaily() {
  try {
    const d = await storage.getDoc("oddsvault-daily.json");
    if (d && typeof d === "object") return d;
  } catch (_) {}
  // Public fallback: picks still render; yesterday is stripped there, so
  // the record page honestly says results are not available yet.
  try {
    const r = await fetch(BASE + "/api/daily", { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    if (j && j.data) return j.data;
  } catch (_) {}
  return {};
}
module.exports = async (req, res) => {
  const url = new URL(req.url || "/", BASE);
  const page = String(url.searchParams.get("seo") || url.searchParams.get("page") || "").toLowerCase();
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=300, stale-while-revalidate=900");
  if (page === "tools") return res.status(200).send(renderTools());
  const d = await loadDaily();
  if (page === "record") return res.status(200).send(renderRecord(d));
  if (page === "picks") return res.status(200).send(renderPicks(d));
  return res.status(404).send(shell("tools", "Page not found | OddsVault",
    "This OddsVault page was not found.", "<h1>Page not found</h1><p><a class=\"cta\" href=\"/picks\">See today's picks</a></p>"));
};
module.exports.renderPicks = renderPicks;
module.exports.renderRecord = renderRecord;
module.exports.renderTools = renderTools;
module.exports.MODEL_WEIGHT = MODEL_WEIGHT;
