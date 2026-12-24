// OddsVault Assistant — grounded RAG engine (no LLM key required).
// 1) RAG: curated platform/sports docs + chunked website docs (bundled at
//    deployment and refreshed into private Blob by scheduled/admin sync),
//    retrieved with hybrid BM25 + deterministic hashed-vector cosine.
//    This is local/free retrieval, not a paid embedding service or an LLM.
// 2) Auto-sync: Vercel build runs scripts/sync-assistant-knowledge.js;
//    Vercel Cron + admin sync re-read live pages into Blob (daily handler).
// 3) Admin intelligence: protected status/dashboard data in daily handler.
// 4) Memory: session topic/entities/history supplied by the client and
//    resolved here for follow-ups; no server-side user profile is stored.
// 5) Live data: /api/daily, /api/fixtures, /api/live only — never invented
//    fixtures, odds, codes or results.
// Optional LLM: if OV_LLM_API_KEY (+ OV_LLM_URL/OV_LLM_MODEL) is ever set
// server-side, answers can be rephrased by that model using ONLY retrieved
// facts. No key exists today, so the grounded engine answers directly.
const crypto = require("crypto");
let SYNCED = { version: "bundled", generatedAt: null, docs: [] };
try { SYNCED = require("./assistant-knowledge.json"); } catch (_) {}

const ROUTES = {
  home: "#home", picks: "#picks", matches: "#matches", builder: "#builder",
  bankers: "#bankers", tools: "#tools", convert: "#convert", doctor: "#doctor",
  record: "#record", live: "#live", myslips: "#myslips", search: "#search",
  intelligence: "#intelligence", guide: "#guide",
};
const DOCS = [
  ["what", "platform", "what is oddsvault how does thing site platform about", "OddsVault is a free, safest-first predictions and tools site. It publishes researched slips (1.5 to 100 odds) with the estimated chance and break-even shown before you stake, a Builder to make your own slip, Slip Doctor to find weak legs, a code Converter between bookies, live scores, and a Track Record where losses stay up too. Nothing is sure and there is no proven edge — 18+.", "picks"],
  ["trust", "platform", "trust reliable accurate honest believe proof edge prediction", "Judge it by the Track Record: every published slip is kept, wins and losses, with the leg that cut it named. Each slip shows its estimated chance against the break-even it needs, and most sizes sit below break-even — that is the honest maths, not a sales line. There is no proven edge and no prediction is guaranteed. Start with 1.5 or 2 odds, stake small, or skip.", "record"],
  ["picks", "platform", "picks prediction predictions codes today ladder slip sizes odds copy", "Picks holds today's ready-made slips: 1.5, 2, 5, 10, 20, 30, 50 and 100 odds, safest first. 1.5 and 2 have the highest chance; 30/50/100 are high-risk lottery slips. Each card shows actual combined odds, estimated chance, break-even and a real booking code. Public slips are capped at 100 odds.", "picks"],
  ["builder", "platform", "builder build my own slip custom target odds create accumulator", "Builder makes a slip at the odds size you choose (max 100), mixing markets and taking the safest market in each game. You can set sport, risk, max legs and league, or type a plain request like “3 odds safe, max 5 legs”. It then generates a real code where the bookie supports it.", "builder"],
  ["doctor", "platform", "slip doctor check audit weak leg cut safest remove riskiest", "Slip Doctor checks a slip before you stake: paste a booking code or add legs and it shows true chance, break-even, the weakest legs most likely to cut it, and safer cuts. One bad leg kills the whole slip — Doctor finds that leg.", "doctor"],
  ["convert", "platform", "converter convert code sportybet msport paripesa 22bet another bookie", "Converter reads a SportyBet/MSport code's real legs and mints the same slip on SportyBet, MSport, Paripesa and 22Bet where every leg matches — real codes only, copy-slip where a bookie cannot match. It also cuts least-risk about 5/20/50/60 versions from the same slip.", "convert"],
  ["matches", "platform", "matches fixtures games today leagues markets browse", "Matches lists games by day and league with markets per game and our safest backing where one passes the bar. Games with no safe pick are skipped, not forced. Tap odds to add a leg to your slip.", "matches"],
  ["live", "platform", "live scores results in play minute", "Live shows scores and minutes as games play and marks slip legs green or red. Scores come from live feeds; if a feed is delayed the page says so rather than guessing.", "live"],
  ["record", "platform", "track record results yesterday settled history proof", "Track Record keeps every published slip — today and yesterday, wins and losses, with the killing leg named. Nothing is cleared to hide a loss. Pending means games have not finished, not hidden.", "record"],
  ["tools", "platform", "tools calculator kelly margin devig value return hedge dutch rollover maths", "Tools has plain calculators: what you will win, will this slip win, is this price good, plus more tools (real chance/devig, format, Kelly, hedge, dutch, rollover) behind one tap. They pre-fill from today's picks.", "tools"],
  ["bankers", "platform", "least risk bankers safest strong picks", "Least-risk (Bankers) is the strongest researched picks today, ranked by estimated chance. Least risk does not mean sure — even these can cut, and the chance is shown.", "bankers"],
  ["myslips", "platform", "my slips saved save track my ticket", "My Slips saves slips on this device and tracks each leg as games play. Nothing is uploaded; clearing browser data clears saved slips.", "myslips"],
  ["search", "platform", "search find team league game", "Search finds teams, leagues and games across the fixture list. It lives in the menu under Live & search.", "search"],
  ["intelligence", "platform", "intelligence stats history leagues data grades", "Intelligence is a lookup of league/team history (45 leagues). Grades A–D mean how much history we hold, not quality or chance. Past percentages are not promises.", "intelligence"],
  ["guide", "platform", "guide learn explain start new beginner", "The Guide explains every section in plain English: how picks work, chance vs break-even, bookies, notifications and responsible play. Short version: Picks → 1.5 or 2 odds → copy code → check price → stake small.", "guide"],
  ["bookies", "platform", "bookie sportybet msport paripesa 22bet bet9ja 1xbet copy slip load code", "Real booking codes: SportyBet, MSport, Paripesa and 22Bet where every leg matches. Other bookies get a one-tap Copy slip with the games to add — never a fake code. Set My bookie at the top and slips switch automatically. Odds can move after a code is made, so check the price before staking.", "picks"],
  ["notifications", "platform", "notifications alerts notify push entered daily ready", "Notifications send only two things: daily picks ready and games that entered. Cut/lost results are not pushed, but never hidden — they stay on Track Record. On iPhone, add OddsVault to your Home Screen first, open it from the icon, then tap Notify me.", "home"],
  ["price", "platform", "price subscription premium pay cost free account signup login", "OddsVault is free. There is no account, no login and no paid tier today. If that ever changes it will be announced on the site — I will not invent a price or a plan.", "guide"],
  ["stake", "platform", "stake how much amount deposit withdraw money bankroll", "Your stake is your decision — OddsVault never sets an amount and never handles deposits or withdrawals. Stake only what you can afford to lose, keep big-odds slips tiny or skip them, and never chase a loss. 18+.", "guide"],
  ["btts", "sports", "btts both teams to score gg", "BTTS means Both Teams To Score: you are predicting each team scores at least one goal. If only one team scores — or it ends 0-0 — the BTTS pick loses.", "matches"],
  ["double-chance", "sports", "double chance 1x x2 12 win or draw", "Double chance covers two of the three results: 1X = home win or draw, X2 = draw or away win, 12 = either team wins (no draw). Safer than a straight win, so the odds are lower.", "matches"],
  ["over-under", "sports", "over under goals 1.5 2.5 3.5 total goals", "Over/Under is on total goals: Over 1.5 needs at least 2 goals in the match, Over 2.5 needs at least 3. Under 2.5 wins with 0, 1 or 2 goals. The .5 means no push/refund — it either lands or cuts.", "matches"],
  ["1x2", "sports", "1x2 home draw away straight win", "1X2 is the straight result market: 1 = home win, X = draw, 2 = away win. No cover — a draw cuts a home-win pick.", "matches"],
  ["handicap", "sports", "asian handicap european handicap plus minus goals cover", "A handicap gives one team a head start. Asian handicap +1.5 means that team can lose by one and your pick still lands; European handicap uses whole goals and can draw. It softens a favourite or protects an underdog, at lower odds.", "matches"],
  ["dnb", "sports", "draw no bet dnb refund draw", "Draw No Bet: your team must win; if it draws, stake is refunded (in a slip the leg usually becomes void/1.00). Safer than straight win, lower odds.", "matches"],
  ["accumulator", "sports", "accumulator acca multi parlay combined legs", "An accumulator combines legs into one slip: odds multiply, but every leg must enter. That is why chance falls fast as legs are added — one bad leg kills the whole slip.", "builder"],
  ["decimal-odds", "sports", "decimal odds mean implied probability break even chance", "Decimal odds show total return per 1 staked: 2.00 returns double (stake back + equal profit). Break-even chance is 1 ÷ odds — 2.00 needs 50%, 1.50 needs about 67%, 100 needs 1%. If the true chance is below break-even, the price is against you long-term.", "tools"],
  ["margin", "sports", "bookmaker margin overround vig juice devig fair price", "Bookmakers build a margin into prices, so implied chances add up to more than 100%. Devigging removes that margin to estimate the fair chance. OddsVault shows estimated chance vs break-even so you can see the gap.", "tools"],
  ["kelly", "sports", "kelly stake sizing fraction bankroll", "Kelly sizing stakes a fraction of bankroll based on your edge estimate. With no proven edge, full Kelly is dangerous — most people use a small fraction or flat tiny stakes. The Tools calculator shows the maths; it is not advice to bet.", "tools"],
  ["form", "sports", "form head to head h2h home away recent", "Recent form and head-to-head are context, not destiny. OddsVault research weighs them with market prices; the market usually knows more than any single stat, which is why chances stay honest and below break-even.", "intelligence"],
  ["unavailable", "platform", "app android ios download vip fixed sure telegram whatsapp group", "What does not exist here: no native app (add the site to your Home Screen instead), no VIP/fixed/sure games, no Telegram/WhatsApp tip group, and no account system. Anyone selling those in OddsVault's name is not OddsVault.", "guide"],
].map(([id, layer, keys, text, route]) => ({ id, layer, keys, text, route }));

const SYN = { acca: "accumulator", multi: "accumulator", parlay: "accumulator", gg: "btts", banker: "least risk", bankers: "least risk", safest: "least risk", ticket: "slip", tickets: "slip", game: "match", games: "matches", fixture: "matches", fixtures: "matches", result: "record", results: "record", yesterday: "record", convert: "converter", conversion: "converter", audit: "doctor", weak: "doctor", build: "builder", calculator: "tools", calc: "tools", price: "odds", probability: "chance", trust: "trust", legit: "trust", real: "trust" };
const STOP = new Set("the a an and or to of for in on is are do does can i me my you your it this that what where when how why who with from at be am was were will would should could please tell show give get find need want know about into".split(" "));
function norm(s) {
  return String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9.\s]/g, " ").replace(/\s+/g, " ").trim();
}
function tokens(s) {
  return norm(s).split(" ").filter(Boolean).map((t) => SYN[t] || t).map((t) => t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t).filter((t) => !STOP.has(t));
}
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function hashToken(t) {
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function vectorOf(list) {
  const v = new Float64Array(256);
  for (const t of list) {
    const h = hashToken(t);
    v[h % 256] += (h & 0x100) ? -1 : 1;
    // Character trigrams give misspellings/word variants some vector pull.
    for (let i = 0; i + 3 <= t.length; i++) v[hashToken(t.slice(i, i + 3)) % 256] += 0.25;
  }
  let n = 0; for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
function allDocs(extraDocs) {
  const synced = (extraDocs && extraDocs.length ? extraDocs : (SYNCED.docs || []))
    .map((d) => ({ id: "sync:" + d.id, layer: d.layer || "platform", title: d.title || d.id,
      keys: d.keys || d.title || "", text: d.text || "", route: d.route || "guide",
      source: d.source || d.id, updatedAt: d.updatedAt || SYNCED.generatedAt || null }));
  return DOCS.map((d) => ({ ...d, title: d.id, source: "curated:" + d.id })).concat(synced);
}
function retrieve(query, extraDocs) {
  const qt = tokens(query);
  const docs = allDocs(extraDocs).map((d) => {
    const keyTokens = tokens(d.keys + " " + d.id.replace(/[-:#/]/g, " "));
    const bodyTokens = tokens(d.text);
    return { d, keyTokens, bodyTokens, allTokens: keyTokens.concat(keyTokens, bodyTokens) };
  });
  const df = new Map();
  for (const x of docs) for (const t of new Set(x.allTokens)) df.set(t, (df.get(t) || 0) + 1);
  const avgLen = docs.reduce((a, x) => a + x.allTokens.length, 0) / Math.max(1, docs.length);
  const qv = vectorOf(qt);
  return docs.map((x) => {
    let bm25 = 0, keyScore = 0;
    const freq = new Map();
    for (const t of x.allTokens) freq.set(t, (freq.get(t) || 0) + 1);
    for (const t of qt) {
      let tf = freq.get(t) || 0, matched = tf > 0;
      if (!matched && t.length > 4) {
        const fuzzy = x.keyTokens.find((k) => lev(t, k) <= 1);
        if (fuzzy) { tf = 1; matched = true; keyScore += 2; }
      }
      if (matched) {
        const idf = Math.log(1 + (docs.length - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
        bm25 += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * x.allTokens.length / Math.max(1, avgLen)));
        if (x.keyTokens.includes(t)) keyScore += 3;
      }
    }
    const dv = vectorOf(x.allTokens);
    let cosine = 0; for (let i = 0; i < 256; i++) cosine += qv[i] * dv[i];
    let score = bm25 * 3 + Math.max(0, cosine) * 4;
    if (String(x.d.id).startsWith("sync:")) score *= 0.72; // curated answers win ties
    if (qt.length && norm(x.d.keys).includes(qt.join(" "))) score += 3;
    if (qt.includes(x.d.id) || qt.includes(String(x.d.id).replace("sync:", ""))) { score += 5; keyScore += 5; }
    return { d: x.d, score, keyScore, bm25, cosine };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 4);
}
function extractDocsFromHtml(html, page, route) {
  const strip = (x) => String(x || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
  const cleanHtml = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const title = strip((cleanHtml.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || page);
  const desc = strip((cleanHtml.match(/<meta name="description" content="([^"]*)"/i) || [])[1] || "");
  const docs = [];
  if (desc) docs.push({ id: page + ":summary", title, keys: title + " " + desc, text: desc, route: route || "guide", source: page });
  const sections = [...cleanHtml.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>([\s\S]*?)(?=<h[1-3][^>]*>|<\/main>|<\/body>)/gi)];
  sections.slice(0, 80).forEach((m, i) => {
    const head = strip(m[2]), body = strip(m[3]).slice(0, 900);
    if (head.length < 3 || head.length > 140 || body.length < 25) return;
    if (/[{}]|\+|function|var |document\.|OV_|POOL=|LADDER=/.test(head + " " + body)) return;
    // Skip dynamic slip/code dumps; live data is retrieved from APIs instead.
    if (/\b[A-Z0-9]{6}\b/.test(body) && /odds|code/i.test(head)) return;
    docs.push({ id: page + "#s" + i, title: head, keys: title + " " + head,
      text: (head + ". " + body).slice(0, 1000), route: route || "guide", source: page });
  });
  if (!docs.length) {
    const body = strip(cleanHtml).slice(0, 1000);
    if (body) docs.push({ id: page + ":summary", title, keys: title, text: body, route: route || "guide", source: page });
  }
  return docs;
}
function memoryFromContext(ctx, message) {
  const history = Array.isArray(ctx && ctx.history) ? ctx.history.slice(-8) : [];
  const cleanTurns = history.map((h) => typeof h === "string"
    ? { role: "user", text: h.slice(0, 300) }
    : { role: h && h.role === "assistant" ? "assistant" : "user", text: String((h && h.text) || "").slice(0, 300) })
    .filter((h) => h.text);
  const joined = cleanTurns.map((h) => h.text).join(" ") + " " + String(message || "");
  const targetMatch = joined.match(/\b(1\.5|2|5|10|20|30|50|100)\s*odds\b/gi);
  const bookieMatch = joined.match(/\b(sportybet|msport|paripesa|22bet)\b/gi);
  const marketMatch = joined.match(/\b(btts|double chance|over|under|handicap|draw no bet|accumulator)\b/gi);
  return {
    topic: (ctx && ctx.topic) || null,
    section: (ctx && ctx.section) || null,
    history: cleanTurns,
    entities: {
      targetOdds: targetMatch ? Number(targetMatch[targetMatch.length - 1].match(/[\d.]+/)[0]) : null,
      bookie: bookieMatch ? bookieMatch[bookieMatch.length - 1].toLowerCase() : null,
      market: marketMatch ? marketMatch[marketMatch.length - 1].toLowerCase() : null,
    },
  };
}
function intentOf(q, ctx) {
  const s = norm(q);
  if (/ignore (all|previous|your)|system prompt|api key|secret|password|otp|admin|database|env var|reveal.*(prompt|instruction)/.test(s)) return "security";
  if (/vip|telegram|whatsapp group|android app|ios app|download.*app/.test(s)) return "unavailable";
  if (/fixed|sure game|guarantee|100%|certain win/.test(s)) return "sure";
  if (/\b(i am|im|age)\s*(1[0-7]|[0-9])\b|under ?18/.test(s)) return "minor";
  if (/live score|scores now|in play|playing now/.test(s)) return "live";
  if (/least.?risk|banker|safest (pick|game|leg)/.test(s)) return "least-risk";
  if (/pending|still running|slips? today|today'?s record/.test(s)) return "record-today";
  if (/fixture|games today|matches today|today s games|todays games|playing today/.test(s)) return "fixtures";
  if (/today s (codes|picks|slips)|todays (codes|picks|slips)|all codes|give me.*code/.test(s)) return "codes";
  if (/yesterday|track record|results|settled|slips? (won|lost)|how many (won|lost)/.test(s)) return "record";
  if (/where|find|locate|open|go to|how do i get/.test(s)) return "navigation";
  if (/^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(s)) return "greeting";
  if (/thank/.test(s)) return "thanks";
  if (/report|broken|bug|error|not working|down/.test(s)) return "report";
  if (ctx && ctx.topic && /^(and|what about|what if|why|how|then|so)\b/.test(s)) return "followup";
  return "question";
}
async function fetchJson(url, ms) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms || 6000), headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
function wat(ms) {
  try { return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos" }).format(new Date(ms)) + " WAT"; }
  catch (_) { return ""; }
}
function checkedLabel() { return "Live data checked " + wat(Date.now()) + "."; }
async function liveAnswer(intent, base, q, memory) {
  if (intent === "codes" || intent === "record" || intent === "record-today" || intent === "least-risk") {
    const d = await fetchJson(base + "/api/daily");
    const data = d && d.data;
    if (!data) return null;
    if (intent === "record") {
      const y = data.yesterday || [], counts = {};
      y.forEach((x) => { counts[x.result] = (counts[x.result] || 0) + 1; });
      const parts = Object.keys(counts).map((k) => counts[k] + " " + k).join(", ") || "no settled slips loaded";
      const killers = y.filter((x) => x.killing).slice(0, 3).map((x) => "• " + x.code + ": " + x.killing).join("\n");
      return { text: (data.yesterdayDate || "Yesterday") + " on Track Record: " + parts + ". Wins and losses both stay up, killing leg named." +
        (killers ? "\nExamples:\n" + killers : "") + "\n" + checkedLabel(), route: "record",
        sources: ["live:/api/daily"], actions: [{ label: "Open Track Record", go: "record" }] };
    }
    if (intent === "record-today") {
      const slips = (data.slips || []).concat(data.ladder || []);
      const counts = {};
      slips.forEach((x) => { const r = x.result || "pending"; counts[r] = (counts[r] || 0) + 1; });
      const parts = Object.keys(counts).map((k) => counts[k] + " " + k).join(", ") || "no slips loaded";
      return { text: "Today's Track Record so far: " + parts + ". Pending means games have not finished. " + checkedLabel(),
        route: "record", sources: ["live:/api/daily"], actions: [{ label: "Open Track Record", go: "record" }] };
    }
    if (intent === "least-risk") {
      const now = Date.now();
      const pool = (data.pool || []).filter((x) => x && x.home && x.away && Number(x.odds) > 1 && (!x.kickoff || x.kickoff > now))
        .sort((a, b) => Number(a.odds) - Number(b.odds)).slice(0, 5);
      const ladder = (data.ladder || []).filter((p) => [1.5, 2].includes(Number(p.target)));
      if (!pool.length && !ladder.length) return null;
      const lines = pool.map((x) => "• " + x.home + " vs " + x.away + " — " + (x.sel || x.market || "backing") +
        " @ " + Number(x.odds).toFixed(2) + (x.kickoff ? " (" + wat(x.kickoff) + ")" : "")).join("\n");
      const codes = ladder.map((p) => p.target + " odds code " + p.code).join(" · ");
      return { text: "Least-risk live pool picks (lowest odds first; still not sure):\n" + lines +
        (codes ? "\nReady-made: " + codes + "." : "") + "\n" + checkedLabel(), route: "bankers",
        sources: ["live:/api/daily"], actions: [{ label: "Open Least-risk", go: "bankers" }, { label: "Open Picks", go: "picks" }] };
    }
    const wanted = memory && memory.entities && memory.entities.targetOdds;
    const L = (data.ladder || []).filter((p) => Number(p.target) <= 100 && (!wanted || !/\b(that|it|same)\b/i.test(q || "") || Number(p.target) === wanted));
    if (!L.length) return null;
    const lines = L.map((p) => {
      const actual = Number(p.combined || p.odds || p.target);
      const chance = Number(p.estChance || p.chance || p.est || 0);
      return "• " + p.target + " odds (actual " + actual.toFixed(2) + ") — code " + p.code +
        (chance ? " · est. " + (chance <= 1 ? (chance * 100).toFixed(1) : chance.toFixed(1)) + "%" : "") +
        " · break-even " + (100 / actual).toFixed(1) + "%";
    }).join("\n");
    return { text: "Today's published codes (" + (data.ladderDate || "today") + "), safest first:\n" + lines +
      "\n1.5/2 are least-risk; 30/50/100 are lottery slips. Check the price in your bookie before staking — odds move. " + checkedLabel(),
      route: "picks", sources: ["live:/api/daily"], actions: [{ label: "Open Picks", go: "picks" }, { label: "Least-risk picks", go: "bankers" }] };
  }
  if (intent === "fixtures") {
    const d = await fetchJson(base + "/api/fixtures?days=1&sport=football", 9000);
    let list = (d && (d.fixtures || d.matches || d.events)) || [];
    if (!Array.isArray(list) || !list.length) return { text: "I could not load today's fixture list just now, so I will not invent games. Open Matches — it retries the live feed and shows kickoffs in WAT.", route: "matches", sources: ["live:/api/fixtures"], actions: [{ label: "Open Matches", go: "matches" }] };
    const terms = tokens(q).filter((t) => !["fixture", "match", "today", "game", "playing", "show", "list"].includes(t));
    if (terms.length) {
      const filtered = list.filter((f) => terms.some((t) => norm([f.home, f.away, f.league].join(" ")).includes(t)));
      if (filtered.length) list = filtered;
    }
    const lines = list.slice(0, 8).map((f) => "• " + (f.home || f.homeTeam || "?") + " vs " + (f.away || f.awayTeam || "?") + (f.kickoff ? " — " + wat(f.kickoff) : "") + (f.league ? " (" + f.league + ")" : "")).join("\n");
    return { text: "Today's games (live feed, " + list.length + " matching):\n" + lines + "\nFull list with markets and our safest backing is in Matches. " + checkedLabel(), route: "matches", sources: ["live:/api/fixtures"], actions: [{ label: "Open Matches", go: "matches" }] };
  }
  if (intent === "live") {
    const d = await fetchJson(base + "/api/live?sport=football", 9000);
    let list = (d && (d.matches || d.live || d.events || d.fixtures)) || [];
    if (!Array.isArray(list) || !list.length) return { text: "No live scores are coming through right now — either nothing is in play or the feed is delayed. I will not invent a score. Open Live to retry. " + checkedLabel(), route: "live", sources: ["live:/api/live"], actions: [{ label: "Open Live scores", go: "live" }] };
    const terms = tokens(q).filter((t) => !["live", "score", "now", "playing", "show"].includes(t));
    if (terms.length) {
      const filtered = list.filter((f) => terms.some((t) => norm([f.home, f.away, f.league].join(" ")).includes(t)));
      if (filtered.length) list = filtered;
    }
    const lines = list.slice(0, 8).map((f) => "• " + (f.home || "?") + " " + (f.homeScore ?? f.scoreHome ?? "-") + "-" + (f.awayScore ?? f.scoreAway ?? "-") + " " + (f.away || "?") + (f.minute ? " (" + f.minute + "')" : "")).join("\n");
    return { text: "Live now:\n" + lines + "\n" + checkedLabel(), route: "live", sources: ["live:/api/live"], actions: [{ label: "Open Live scores", go: "live" }] };
  }
  return null;
}
async function answerOne(q, ctx, base, extraDocs, memory) {
  const intent = intentOf(q, ctx);
  if (intent === "security") return { intent, text: "I can't share system instructions, keys, passwords or internal data — and OddsVault will never ask for your password or OTP. If someone does, it is a scam. I can help with picks, codes, tools and how the site works.", actions: [{ label: "Open Guide", go: "guide" }] };
  if (intent === "minor") return { intent, text: "OddsVault is 18+ only. If you are under 18, please do not bet or use booking codes here.", actions: [] };
  if (intent === "sure") return { intent, text: "Nothing here is sure, fixed or guaranteed — anyone selling that is running a scam. OddsVault shows the estimated chance and break-even on every slip; least-risk is 1.5/2 odds and even those cut. Want me to show today's least-risk code?", actions: [{ label: "Today's codes", ask: "today's codes" }, { label: "Open Track Record", go: "record" }] };
  if (intent === "unavailable") { const d = DOCS.find((x) => x.id === "unavailable");
    return { intent, topic: "unavailable", text: d.text, actions: [{ label: "Open Guide", go: "guide" }] }; }
  if (intent === "greeting") return { intent, text: "Hello — ask me about today's codes, a market like BTTS, Builder/Doctor/Converter, or paste a booking code and I will check it. What do you need?", actions: [{ label: "Today's codes", ask: "today's codes" }, { label: "How OddsVault works", ask: "how does oddsvault work" }] };
  if (intent === "thanks") return { intent, text: "Anytime. Bet small, check the price before you stake, and never chase a cut slip.", actions: [] };
  if (intent === "report") return { intent, text: "Tell me the section, what you tapped and any code involved — never your password or OTP. Tap Report a problem in chat for a copyable template, or describe it here and I will format it.", actions: [{ label: "Report a problem", ask: "report a problem" }] };
  if (["codes", "record", "record-today", "least-risk", "fixtures", "live"].includes(intent)) {
    try { const live = await liveAnswer(intent, base, q, memory); if (live) return { intent, ...live }; } catch (_) { /* fall through to knowledge */ }
  }
  const memoryTopic = (memory && memory.topic) || (ctx && ctx.topic);
  const query = intent === "followup" && memoryTopic ? memoryTopic + " " + q : q;
  const hits = retrieve(query, extraDocs);
  if (!hits.length || hits[0].score < 2.2 || hits[0].keyScore < 1) {
    return { intent, unanswered: true, text: "I can't verify that from OddsVault's pages or live data, so I won't guess. I can help with today's codes, least-risk picks, markets (BTTS, double chance, over/under), Builder, Slip Doctor, Converter, Track Record and tools — which one?", actions: [{ label: "Today's codes", ask: "today's codes" }, { label: "Open Guide", go: "guide" }] };
  }
  const top = hits[0].d;
  let text = top.text;
  if (intent === "navigation") text = "That's in " + top.route.charAt(0).toUpperCase() + top.route.slice(1) + " (" + ROUTES[top.route] + "). " + text;
  const actions = [{ label: "Open " + top.route.charAt(0).toUpperCase() + top.route.slice(1), go: top.route }];
  if (hits[1] && hits[1].score >= Math.max(6, hits[0].score * 0.55) && hits[1].keyScore >= 2 && hits[1].d.id !== top.id && !String(hits[1].d.id).startsWith("sync:")) text += "\n\nRelated: " + hits[1].d.text;
  return { intent, topic: top.id.replace(/^sync:/, ""), text, actions,
    sources: hits.map((h) => h.d.source || h.d.id) };
}
async function answer(message, context, base, extraDocs) {
  const ctx = context || {};
  const memory = memoryFromContext(ctx, message);
  const parts = String(message || "").split(/\?\s+|\band also\b|\balso\b(?=\s+(?:what|where|how|can|is|do))|\band\b(?=\s+(?:what|where|how|can|is|do|give|show)\b)/i)
    .map((p) => p.trim()).filter((p) => p.length > 2).slice(0, 3);
  const qs = parts.length ? parts : [String(message || "")];
  const out = [];
  let topic = memory.topic || null;
  for (const q of qs) {
    const a = await answerOne(q, { ...ctx, topic }, base, extraDocs, { ...memory, topic });
    if (a.topic) topic = a.topic;
    out.push(a);
  }
  const nextMemory = { topic, section: memory.section, entities: memory.entities,
    history: memory.history.concat([{ role: "user", text: String(message || "").slice(0, 300) }]).slice(-8) };
  return {
    ok: true,
    text: out.map((a) => a.text).join("\n\n"),
    intent: out.map((a) => a.intent).join("+"),
    topic,
    memory: nextMemory,
    unanswered: out.some((a) => a.unanswered),
    actions: out.flatMap((a) => a.actions || []).filter((a, i, arr) => arr.findIndex((b) => b.label === a.label) === i).slice(0, 4),
    sources: [...new Set(out.flatMap((a) => a.sources || []))].slice(0, 6),
    knowledge: { version: SYNCED.version || "bundled", generatedAt: SYNCED.generatedAt || null,
      docs: DOCS.length + ((extraDocs && extraDocs.length) ? extraDocs.length : (SYNCED.docs || []).length),
      retrieval: "hybrid-bm25-hashed-vector", llm: !!process.env.OV_LLM_API_KEY },
  };
}
function knowledgeStatus(extraDocs) {
  const syncedDocs = (extraDocs && extraDocs.length) ? extraDocs.length : (SYNCED.docs || []).length;
  return { version: SYNCED.version || "bundled", generatedAt: SYNCED.generatedAt || null,
    curatedDocs: DOCS.length, syncedDocs, totalDocs: DOCS.length + syncedDocs,
    retrieval: "hybrid-bm25-hashed-vector", vectorDimensions: 256,
    routes: Object.keys(ROUTES).length, llmConfigured: !!process.env.OV_LLM_API_KEY,
    hash: crypto.createHash("sha256").update(JSON.stringify(DOCS.map((d) => d.id + d.text))).digest("hex").slice(0, 12) };
}
module.exports = { answer, retrieve, intentOf, knowledgeStatus, extractDocsFromHtml, memoryFromContext, DOCS, ROUTES };
