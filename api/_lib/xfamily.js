// 1x-family (BetB2B platform) anonymous booking codes — verified live 2026-12-22:
// Paripesa NG (partner 188) and 22Bet NG (partner 151, ref_id from site homepage)
// mint + read back real 5-char codes via SaveCoupon/GetCoupon, no login, no stake.
// 1xBet NG / Melbet NG are Cloudflare-blocked from server egress (403) and
// BetWinner NG partner ID is unverified, so they stay copy-slip — never fake codes.
// Undocumented internal API: any failure is an honest error, front-end falls back
// to copy-slip. Legs are matched to the bookie's own LineFeed by team names +
// kickoff; a leg that cannot be matched confidently aborts the whole code.
const X_FAMILY = {
  paripesa: { host: "https://paripesa.ng", partner: 188, label: "Paripesa" },
  "22bet": { host: "https://22bet.ng", partner: 151, label: "22Bet" },
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function xFetch(host, path, options = {}) {
  const { deadline, ...rest } = options;
  const remaining = deadline ? deadline - Date.now() : 15000;
  if (remaining <= 500) return { status: 0, json: null, timedOut: true };
  const r = await fetch(host + path, {
    ...rest,
    headers: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
      "User-Agent": UA,
      Referer: host + "/en",
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(Math.max(1000, Math.min(15000, remaining))),
  });
  const text = await r.text();
  if (text.length > 20 * 1024 * 1024) return { status: r.status, json: null };
  let json = null;
  try { json = JSON.parse(text); } catch { /* WAF/HTML page */ }
  return { status: r.status, json };
}

const legStr = (v, max) => typeof v === "string" && v.trim().length >= 1 && v.length <= max;
function validLeg(l) {
  if (!l || typeof l !== "object" || Array.isArray(l)) return false;
  if (!legStr(l.home, 80) || !legStr(l.away, 80)) return false;
  const kick = typeof l.kickoff === "string" && /^\d{10,14}$/.test(l.kickoff) ? Number(l.kickoff) : l.kickoff;
  if (typeof kick !== "number" || !Number.isFinite(kick) || kick < 946684800000 || kick > 4102444800000) return false;
  if (l.market != null && !legStr(l.market, 80)) return false;
  if (l.sel != null && !legStr(l.sel, 80)) return false;
  if (l.league != null && l.league !== "" && !legStr(l.league, 80)) return false;
  if (l.sport != null && !legStr(l.sport, 32)) return false;
  if (l.marketId != null && l.marketId !== "" && !/^\d{1,10}$/.test(String(l.marketId))) return false;
  if (l.outcomeId != null && l.outcomeId !== "" && !/^[\w.]{1,32}$/.test(String(l.outcomeId))) return false;
  if (l.specifier != null && l.specifier !== "" &&
      !(typeof l.specifier === "string" && l.specifier.length <= 80 && /^[\w .:=|+\/-]+$/.test(l.specifier))) return false;
  return true;
}

const STOP = new Set(["fc", "cf", "sc", "ac", "as", "ss", "us", "cd", "ca", "de", "the", "club", "clube", "football", "fk", "sk", "if", "bk", "afc", "u21", "u23", "reserves", "ii"]);
function normTokens(name) {
  return String(name || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/).filter((t) => t && !STOP.has(t))
    .map((t) => ({ 1: "one", 2: "two", 3: "three" }[t] || t));
}
// 1 = identical token sets, 0.5+ = one side's tokens mostly contained in other.
function nameScore(a, b) {
  const A = new Set(normTokens(a)), B = new Set(normTokens(b));
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const t of A) if (B.has(t)) hit++;
  return hit / Math.min(A.size, B.size);
}

// Map an OddsVault leg (SportyBet market/sel wording) to 1x-family Type/Group/Param.
// Returns null for markets we cannot map confidently (code aborted, copy-slip instead).
function mapMarket(leg) {
  const market = String(leg.market || "").toLowerCase();
  // Safety: never map corners/cards/handicaps/halves/etc. onto goals totals.
  if (/corner|card|foul|handicap|half|quarter|period|clean sheet|win either|player|scorer|correct|exact|offside|throw/.test(market)) return null;
  // Prefer SportyBet marketId whitelist when present (exact market identity).
  const mid = String(leg.marketId ?? "");
  if (mid && !["1", "10", "18", "19", "20", "29"].includes(mid)) return null;
  const sel = String(leg.sel || "").toLowerCase().trim();
  const spec = String(leg.specifier || "");
  const line = (() => {
    const m = spec.match(/total=([\d.]+)/) || sel.match(/([\d]+\.5)\b/) || market.match(/([\d]+\.5)\b/);
    return m ? Number(m[1]) : null;
  })();
  if (market.includes("double chance") || ["home or draw", "draw or away", "home or away"].includes(sel)) {
    if (sel.includes("home") && sel.includes("draw")) return { Type: 4, Group: 8, Param: 0 };
    if (sel.includes("home") && sel.includes("away")) return { Type: 5, Group: 8, Param: 0 };
    if (sel.includes("draw") && sel.includes("away")) return { Type: 6, Group: 8, Param: 0 };
    return null;
  }
  if (market === "1x2" || market.includes("match winner") || market.includes("full time result")) {
    if (sel === "home" || sel === "1") return { Type: 1, Group: 1, Param: 0 };
    if (sel === "draw" || sel === "x") return { Type: 2, Group: 1, Param: 0 };
    if (sel === "away" || sel === "2") return { Type: 3, Group: 1, Param: 0 };
    return null;
  }
  if (market.includes("both teams") || market.includes("btts") || market.includes("gg/ng")) {
    if (sel.startsWith("yes") || sel === "gg") return { Type: 180, Group: 19, Param: 0 };
    if (sel.startsWith("no") || sel === "ng") return { Type: 181, Group: 19, Param: 0 };
    return null;
  }
  const isOver = sel.startsWith("over"), isUnder = sel.startsWith("under");
  if ((isOver || isUnder) && line !== null) {
    const homeTok = normTokens(leg.home)[0], awayTok = normTokens(leg.away)[0];
    const teamTotal = market.includes("team") || (homeTok && market.includes(homeTok)) || (awayTok && market.includes(awayTok));
    if (teamTotal) {
      const isHome = market.includes("home") || (homeTok && market.includes(homeTok));
      if (isHome) return { Type: isOver ? 11 : 12, Group: 15, Param: line };
      return { Type: isOver ? 13 : 14, Group: 62, Param: line };
    }
    return { Type: isOver ? 9 : 10, Group: 17, Param: line };
  }
  return null;
}

// Collect every priced outcome {T,G,P,C} from a feed game (E + AE groups).
function outcomesOf(game) {
  const out = [];
  const push = (e) => { if (e && e.T != null && e.C) out.push(e); };
  (game.E || []).forEach(push);
  (game.AE || []).forEach((g) => (g.ME || g.E || []).forEach(push));
  return out;
}

async function mintXFamily(bookmaker, legs) {
  const cfg = X_FAMILY[bookmaker];
  if (!cfg) return { ok: false, status: 400, error: "Unknown bookmaker." };
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > 40) {
    return { ok: false, status: 400, error: "Send 1–40 legs." };
  }
  const deadline = Date.now() + 50000; // overall budget inside the 60s function limit
  for (const l of legs) {
    if (!validLeg(l)) {
      return { ok: false, status: 400, error: "Each leg needs home, away (<=80 chars), a kickoff in epoch ms, and short market/sel/league fields." };
    }
    if (l.sport && l.sport !== "football") {
      return { ok: false, status: 422, error: `${cfg.label} real codes are football-only right now. Copy the slip instead — no fake code.` };
    }
    if (!mapMarket(l)) {
      return { ok: false, status: 422, error: `Market not supported for a ${cfg.label} code yet: ${l.home} vs ${l.away} (${l.market}: ${l.sel}). Copy the slip instead — no fake code.` };
    }
  }
  // One LineFeed read (football) serves matching; count covers several days.
  const feed = await xFetch(cfg.host, `/service-api/LineFeed/Get1x2_Zip?sports=1&count=500&lng=en&mode=4&partner=${cfg.partner}`, { deadline });
  const games = feed.json?.Value;
  if (!Array.isArray(games) || !games.length) {
    return { ok: false, status: 502, error: `${cfg.label} code service unavailable right now. Copy the slip instead — no fake code.`, upstreamStatus: feed.status };
  }
  // Soonest-50 feed misses fixtures days ahead; widen via championship feeds
  // for the legs' leagues (champs=<LI>), capped to keep upstream load small.
  const leagueNames = [...new Set(legs.map((l) => l.league).filter(Boolean))];
  if (leagueNames.length) {
    try {
      const cat = await xFetch(cfg.host, `/service-api/LineFeed/GetChampsZip?sport=1&lng=en&partner=${cfg.partner}`, { deadline });
      const champs = (cat.json?.Value || [])
        .map((c) => ({ c, score: Math.max(...leagueNames.map((ln) => nameScore(ln, String(c.L || "").split(".").slice(1).join(".")))) }))
        .filter((x) => x.score >= 0.5)
        .sort((a, b) => b.score - a.score)
        .slice(0, 12).map((x) => x.c);
      if (champs.length) {
        const ids = champs.map((c) => c.LI).filter((id) => /^\d{1,12}$/.test(String(id))).join(",");
        const more = ids ? await xFetch(cfg.host, `/service-api/LineFeed/Get1x2_Zip?sports=1&champs=${ids}&count=200&lng=en&mode=4&partner=${cfg.partner}`, { deadline }) : { json: null };
        const seen = new Set(games.map((g) => g.I));
        for (const g of more.json?.Value || []) if (!seen.has(g.I)) games.push(g);
      }
    } catch { /* soonest feed may still match; honest error below if not */ }
  }
  // League-name mismatch (SportyBet "Pro League" vs "Belgium. Jupiler League")
  // can leave legs unmatched: widen to every championship in batches, but only
  // when a leg is still unmatched in what we already fetched.
  const legMatched = (leg) => {
    const ks = Math.floor(Number(leg.kickoff) / 1000);
    return games.some((g) => g.S && Math.abs(g.S - ks) <= 3 * 3600 &&
      Math.min(nameScore(leg.home, g.O1), nameScore(leg.away, g.O2)) >= 0.5);
  };
  if (legs.some((l) => !legMatched(l))) {
    try {
      const cat = await xFetch(cfg.host, `/service-api/LineFeed/GetChampsZip?sport=1&lng=en&partner=${cfg.partner}`, { deadline });
      const allIds = (cat.json?.Value || []).map((c) => c.LI).filter((id) => /^\d{1,12}$/.test(String(id)));
      const seen = new Set(games.map((g) => g.I));
      // Per-championship fetches: a multi-champ request caps at the 50
      // soonest games, which misses fixtures days ahead.
      for (let i = 0; i < allIds.length && Date.now() < deadline - 8000; i += 12) {
        const batch = allIds.slice(i, i + 12);
        const results = await Promise.all(batch.map((id) =>
          xFetch(cfg.host, `/service-api/LineFeed/Get1x2_Zip?sports=1&champs=${id}&count=200&lng=en&mode=4&partner=${cfg.partner}`, { deadline }).catch(() => ({ json: null }))));
        for (const more of results) for (const g of more.json?.Value || []) if (!seen.has(g.I)) { seen.add(g.I); games.push(g); }
        if (legs.every((l) => legMatched(l))) break;
      }
    } catch { /* honest unmatched error below */ }
  }
  const events = [];
  const matched = [];
  for (const leg of legs) {
    const kickSec = Math.floor(Number(leg.kickoff) / 1000);
    let best = null, bestScore = 0;
    for (const g of games) {
      if (!g.S || Math.abs(g.S - kickSec) > 3 * 3600) continue;
      const score = Math.min(nameScore(leg.home, g.O1), nameScore(leg.away, g.O2));
      if (score > bestScore) { bestScore = score; best = g; }
    }
    if (!best || bestScore < 0.5) {
      return { ok: false, status: 422, error: `Could not match ${leg.home} vs ${leg.away} on ${cfg.label} confidently. Copy the slip instead — no fake code.` };
    }
    const want = mapMarket(leg);
    let oc = outcomesOf(best).find((e) => e.T === want.Type && Math.abs((e.P || 0) - want.Param) < 0.001);
    if (!oc) {
      // Full markets for this game (double chance etc. may not be in the 1x2 feed).
      const full = await xFetch(cfg.host, `/service-api/LineFeed/GetGameZip?id=${encodeURIComponent(String(best.I).slice(0, 20))}&lng=en&partner=${cfg.partner}`, { deadline });
      const fg = full.json?.Value;
      if (fg) oc = outcomesOf(fg).find((e) => e.T === want.Type && Math.abs((e.P || 0) - want.Param) < 0.001);
    }
    if (!oc) {
      return { ok: false, status: 422, error: `${cfg.label} does not offer ${leg.market}: ${leg.sel} for ${leg.home} vs ${leg.away} right now. Copy the slip instead.` };
    }
    events.push({ GameId: best.I, Type: want.Type, Coef: oc.C, Group: oc.G ?? want.Group, Param: want.Param, Block: false, Finish: false, Kind: 3 });
    matched.push({ home: best.O1, away: best.O2, odds: oc.C });
  }
  if (Date.now() > deadline - 2000) {
    return { ok: false, status: 502, error: `${cfg.label} code service timed out. Copy the slip instead — no fake code.` };
  }
  const save = await xFetch(cfg.host, "/service-api/LiveBet/Open/SaveCoupon", {
    deadline,
    method: "POST",
    body: JSON.stringify({ Events: events, Vid: 1, Kind: 3, notWait: true, Partner: cfg.partner, live: false }),
  });
  const code = save.json?.Success ? save.json.Value : null;
  if (!code || typeof code !== "string" || code.length > 64 || !/^[A-Za-z0-9-]+$/.test(code)) {
    return { ok: false, status: 502, error: `${cfg.label} did not return a code (a price may have moved). Copy the slip instead — no fake code.`, upstreamStatus: save.status };
  }
  // Read back: only show the code if the bookie itself loads it with our partner.
  const back = await xFetch(cfg.host, "/service-api/LiveBet/Open/GetCoupon", {
    deadline,
    method: "POST",
    body: JSON.stringify({ Guid: code, Lng: "en", Partner: cfg.partner, CoefView: 0 }),
  });
  const backEvents = back.json?.Value?.Events;
  if (!Array.isArray(backEvents) || backEvents.length !== legs.length) {
    return { ok: false, status: 502, error: `${cfg.label} code could not be verified on read-back. Copy the slip instead — no unverified code.` };
  }
  const combinedOdds = matched.reduce((a, m) => a * m.odds, 1);
  return {
    ok: true,
    bookmaker,
    code,
    shareUrl: `${cfg.host}/en?guid=${encodeURIComponent(code)}`,
    combinedOdds,
    legs: legs.length,
    matched,
    note: `Real ${cfg.label} code, verified by loading it back. Odds at booking time; they may move. Code dies at first kickoff.`,
  };
}

module.exports = { X_FAMILY, mintXFamily, mapMarket, nameScore, validLeg };
