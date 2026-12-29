// Self-publishing daily DATA layer (picks/record; ten slips once daily,
// owner 2026-12-29: no expiry replacements or intraday refresh).
// GET  /api/daily            -> current published daily payload (public, cache 60s)
// POST /api/daily            -> header x-ov-admin: $DATA_ADMIN_SECRET (or PUSH_ADMIN_SECRET)
//   body {version,pool,ladder,ladderDate,yesterday,yesterdayDate,slips?}
// POST /api/daily {rollback:true} -> swap current with previous version
// GET  /api/daily?admin=manager -> Manager v2 agent snapshot (admin session/secret)
// POST /api/daily?admin=manager-snapshot -> secret header only, agents[] max 64KB
// Code/design still ship via GitHub + owner approval. This endpoint can only
// replace validated data arrays; it cannot inject code (strings are stripped
// of <>, sizes capped, schema checked, privacy scan, version must increase).
const crypto = require("crypto");
const { send, rateLimited, clientKey, secretEqual, originOk, sharedCache, singleflight, cacheSet } = require("./_lib/bookie");
const CUR = "oddsvault-daily.json";
const PREV = "oddsvault-daily-prev.json";
const MAX_BODY = 4400 * 1024;
const BANNED = /calledmayor|mayorxzn|getoddsvault|pulsearsenal|duck\.com/i;

// Storage adapter (2026-12-26): Cloudflare D1 primary when OV_D1_*
// env set, Vercel Blob rollback otherwise, dated static fallback below
// when storage is down/absent/stale. See api/_lib/storage.js.
const storage = require("./_lib/storage");
function blobDown() { return storage.down(); }
async function blobGet(path) { return storage.getDoc(path); }
async function blobPut(path, obj) { return storage.putDoc(path, obj); }
// Dated static fallback: last-good PUBLIC daily payload baked into the
// deploy. Served only when storage is down/absent/stale AND only on its
// valid Africa/Lagos day, so an old ladder is never shown as fresh.
// Live storage data with a higher version always wins when storage returns.
let fallbackCache = undefined;
function fallbackDaily() {
  if (fallbackCache === undefined) {
    try { fallbackCache = require("./_lib/fallback-daily.json"); }
    catch (_) { fallbackCache = null; }
  }
  const f = fallbackCache;
  if (!f || !f.data || f.validForLagosDay !== lagosDay()) return null;
  return f.data;
}
function clean(v, depth) {
  if (depth > 8) return undefined;
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") return v.replace(/[<>]/g, "").slice(0, 600);
  if (Array.isArray(v)) {
    if (v.length > 600) return undefined;
    const out = [];
    for (const x of v) { const c = clean(x, depth + 1); if (c === undefined) return undefined; out.push(c); }
    return out;
  }
  if (v && typeof v === "object") {
    const keys = Object.keys(v);
    if (keys.length > 60) return undefined;
    const out = {};
    for (const k of keys) {
      if (!/^[A-Za-z0-9_ \/+.-]{1,60}$/.test(k)) return undefined;
      const c = clean(v[k], depth + 1);
      if (c === undefined) return undefined;
      out[k] = c;
    }
    return out;
  }
  return undefined;
}
// --- Step 1 validator (owner-approved partial-rebuild roadmap 2026-12-28) ---
// Scope design: PLAYABLE = ladder[] entries that are not locked. Only
// playable slips are gated by reuse-cap-1 / dual EV floor / flat-offset /
// q2 / Home-Away rules, so locked, expired and settled archive codes in
// slips[]/yesterday[] stay append-only and settlement/record publishes
// never break on history. Pending slips[] codes that are NOT in ladder[]
// and NOT locked count as earlier playable codes for reuse history
// (intraday replacements must not reuse their legs); locked/settled
// slips and all of yesterday[] are archive-exempt. Known gap: legs of a
// code locked after being playable are not counted against replacements
// (routines remain bound by MASTER-PROMPT day-wide cap 1).
function isLockedSlip(s) {
  if (!s || typeof s !== "object") return false;
  if (s.locked === true || s.playable === false) return true;
  const st = String(s.status || s.state || "").toLowerCase();
  if (st === "locked" || st === "no bet" || st === "no_bet") return true;
  return /\bLOCKED\b/.test(String(s.note || ""));
}
function legKey(l) {
  if (!l || typeof l !== "object") return null;
  if (l.eventId && (l.marketId || l.market) && (l.outcomeId || l.sel))
    return [l.eventId, l.marketId || l.market, l.specifier || "", l.outcomeId || l.sel].join("|");
  if (l.home && l.away && l.sel)
    return [l.home, l.away, l.market || l.family || "", l.specifier || "", l.sel].join("|").toLowerCase();
  return null;
}
function slipCombined(s) {
  const c = Number(s.combined || s.odds);
  if (Number.isFinite(c) && c > 1) return c;
  let p = 1, n = 0;
  for (const l of s.legs || []) { const o = Number(l && l.odds); if (o > 1) { p *= o; n++; } }
  return n ? p : NaN;
}
function slipEst(s) {
  const e = Number(s.est);
  if (Number.isFinite(e) && e > 0 && e < 1) return e;
  let p = 1, n = 0;
  for (const l of s.legs || []) {
    const v = Number(l && (l.p_final > 0 && l.p_final < 1 ? l.p_final : l.est));
    if (v > 0 && v < 1) { p *= v; n++; }
  }
  return n ? p : NaN;
}
function honestPriceLabel(j, s, l) {
  const src = String((l && (l.chanceSource || l.chance_source)) ||
    (s && (s.chanceSource || s.chance_source)) ||
    (j && (j.chanceSource || j.chance_source)) || "").toLowerCase();
  if (/price|market|haircut/.test(src)) return true;
  return /price-based|market haircut|not a model/i.test(String((s && s.note) || ""));
}
function isStraightHomeAway(l) {
  const sel = String(l.sel || "").trim().toLowerCase();
  const mkt = String(l.market || l.family || "").toLowerCase();
  if (/double chance|draw no bet|dnb|handicap|over|under|both teams|btts/.test(mkt + " " + sel)) return false;
  if (["home", "away", "1", "2", "home win", "away win"].includes(sel)) return true;
  if (/\b(1x2|match result|full time result|moneyline|winner)\b/.test(mkt)
      && sel !== "draw" && sel !== "x") return true;
  return false;
}
function teamNewsConfirmed(l) {
  if (l.teamNewsConfirmed === true || l.team_news_confirmed === true) return true;
  const t = String(l.teamNews || l.team_news || l.context_verdict || "").toLowerCase();
  return /confirmed (xi|lineup|line-up|team news)|lineups? confirmed|xi confirmed/.test(t);
}
function playableGateError(j) {
  const ladder = j.ladder || [];
  const playable = ladder.filter((s) => !isLockedSlip(s));
  const ladderCodes = new Set(ladder.map((s) => s && s.code).filter(Boolean));
  // Reuse cap 1 across playable ladder + earlier pending non-ladder slips.
  const seen = new Map();
  const countLegs = (s, label) => {
    for (const l of s.legs || []) {
      const k = legKey(l);
      if (!k) continue;
      if (seen.has(k) && seen.get(k) !== (s.code || label))
        return "reuse cap 1: leg " + k + " already used in playable code " + seen.get(k)
          + "; one leg may appear in only one public code per day (lock or rebuild disjoint)";
      if (seen.get(k) === (s.code || label))
        return "reuse cap 1: leg " + k + " duplicated inside code " + (s.code || label);
      seen.set(k, s.code || label);
    }
    return null;
  };
  for (const s of j.slips || []) {
    if (!s || typeof s !== "object" || !Array.isArray(s.legs)) continue;
    if (s.code && ladderCodes.has(s.code)) continue; // duplicate of ladder entry
    if (isLockedSlip(s)) continue; // locked archive exempt
    if (["won", "lost", "void"].includes(String(s.result || "").toLowerCase())) continue;
    const e = countLegs(s, "earlier-slip");
    if (e) return e;
  }
  for (const s of playable) {
    const e = countLegs(s, "ladder");
    if (e) return e;
  }
  // Dual EV floor + leg gates on playable slips only.
  const flatLegs = [];
  for (const s of playable) {
    const combined = slipCombined(s), est = slipEst(s);
    if (!Number.isFinite(combined) || !Number.isFinite(est))
      return "validator: playable slip " + (s.code || s.target)
        + " needs combined odds and estimated chance so the EV floor can be checked";
    const gapPp = (1 / combined - est) * 100;
    if (gapPp > 8)
      return "EV floor: playable slip " + (s.code || s.target) + " estimated chance is "
        + gapPp.toFixed(2) + " points below break-even (max 8); lock it NO BET instead of publishing playable";
    if (est * combined < 0.85)
      return "EV ratio floor: playable slip " + (s.code || s.target) + " p*odds="
        + (est * combined).toFixed(3) + " is below 0.85; lock it NO BET instead of publishing playable";
    for (const l of s.legs || []) {
      if (!l || typeof l !== "object") continue;
      if (typeof l.quality === "number" && l.quality <= 2)
        return "quality ban: playable slip " + (s.code || s.target)
          + " contains a quality-" + l.quality + " leg; quality-2 legs are banned from public slips";
      if (isStraightHomeAway(l) && !(Number(l.quality) >= 4 && teamNewsConfirmed(l)))
        return "Home/Away rule: playable slip " + (s.code || s.target)
          + " has a straight Home/Away leg without quality-4 + confirmed team news";
      if (Number.isFinite(l.p_fair) && Number.isFinite(l.p_blind) && Number.isFinite(l.p_final))
        flatLegs.push({ j, s, l });
    }
  }
  // Flat-offset fake model: p_blind=p_fair-0.05 and p_final=p_fair-0.015
  // across (almost) every playable leg is a market haircut, not a blind
  // model. Reject unless honestly labelled price-based/market-haircut.
  if (flatLegs.length >= 3) {
    const flat = flatLegs.filter(({ l }) =>
      Math.abs((l.p_fair - l.p_blind) - 0.05) <= 0.0015
      && Math.abs((l.p_fair - l.p_final) - 0.015) <= 0.0015);
    if (flat.length / flatLegs.length >= 0.9
        && !flat.every(({ j: jj, s, l }) => honestPriceLabel(jj, s, l)))
      return "flat-offset chance: p_blind=p_fair-0.05 / p_final=p_fair-0.015 on "
        + flat.length + "/" + flatLegs.length + " playable legs is a market haircut, not a model; "
        + "publish a real blind chance or label chanceSource \"price-based\"";
  }
  return null;
}

const TEN_SLIP_TARGETS = [1.5, 2, 3, 5, 10, 20, 30, 50, 75, 100];
const TEN_SLIP_START_DAY = Date.UTC(2026, 11, 30) / 86400000;
function ladderDayNumber(s) {
  const m = String(s || "").match(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})/);
  if (!m) return -Infinity;
  const mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].indexOf(m[2]);
  return Date.UTC(Number(m[3]), mon, Number(m[1])) / 86400000;
}
function validate(j) {
  if (!j || typeof j !== "object" || Array.isArray(j)) return "object required";
  if (!Number.isInteger(j.version) || j.version <= 0) return "integer version required";
  if (!Array.isArray(j.pool) || !j.pool.length || j.pool.length > 400) return "pool[] 1-400 required";
  if (!Array.isArray(j.ladder) || !j.ladder.length || j.ladder.length > 10) return "ladder[] 1-10 required: ten slips once daily (owner 2026-12-29)";
  if (!Array.isArray(j.yesterday) || j.yesterday.length > 1000) return "yesterday[] max 1000 required";
  if (typeof j.ladderDate !== "string" || j.ladderDate.length > 40) return "ladderDate required";
  if (typeof j.yesterdayDate !== "string" || j.yesterdayDate.length > 40) return "yesterdayDate required";
  if (j.slips !== undefined && (!Array.isArray(j.slips) || j.slips.length > 1000)) return "slips[] max 1000";
  for (const s of j.ladder) {
    if (!s || typeof s !== "object" || !Array.isArray(s.legs) || !s.legs.length || s.legs.length > 60) return "each ladder slip needs legs[]";
    if (typeof s.target !== "number" || s.target < 1 || s.target > 100) return "ladder target invalid: public cap is 100 odds";
    if (s.combined > 100 || s.odds > 100) return "public cap 100 odds: ladder combined/odds above 100";
  }
  // Owner 2026-12-24: thousand-odds slips scrapped from public site.
  // Public slips/yesterday/ladder max 100 odds; personal thousand-odds
  // slips stay private and must never be published here.
  for (const s of j.slips || []) {
    if (!s || typeof s !== "object") continue;
    if (s.kind === "longodds") return "public cap 100 odds: longodds slips scrapped";
    if (s.odds > 100 || s.combined > 100) return "public cap 100 odds: slips above 100 rejected";
  }
  // yesterday[] is admin-only record (stripped from public payload); keep
  // thousand-odds rejection so personal slips never enter the record.
  for (const s of j.yesterday) {
    if (!s || typeof s !== "object") continue;
    if (s.kind === "longodds") return "public cap 100 odds: longodds slips scrapped";
    if (s.odds > 1000 || s.combined > 1000) return "public cap 100 odds: thousand-odds slip rejected";
  }

  // Ten slips once daily (owner 2026-12-29 08:37 WAT): from the Wed
  // 30 Dec 2026 ladder, daily entries (unique codes across ladder+slips)
  // must be exactly the 10 target sizes. Earlier archive (Tue 29 Dec
  // 8-size set, locked/settled/yesterday) is exempt.
  if (ladderDayNumber(j.ladderDate) >= TEN_SLIP_START_DAY) {
    const byTarget = new Map();
    for (const s of [...j.ladder, ...(j.slips || [])]) {
      if (!s || !s.code) continue;
      if (byTarget.has(s.target) && byTarget.get(s.target) !== s.code)
        return "ten slips once daily: duplicate target " + s.target + " with two codes";
      byTarget.set(s.target, s.code);
    }
    const targets = [...byTarget.keys()].sort((a, b) => a - b);
    if (targets.length !== TEN_SLIP_TARGETS.length
        || targets.some((v, i) => v !== TEN_SLIP_TARGETS[i]))
      return "ten slips once daily: daily entries must be exactly targets "
        + TEN_SLIP_TARGETS.join(",") + " (got " + (targets.join(",") || "none") + ")";
  }
  const raw = JSON.stringify(j);
  if (BANNED.test(raw)) return "privacy scan failed";
  const gateErr = playableGateError(j);
  if (gateErr) return gateErr;
  return null;
}
// Record cap 1000 slips/day stays (validate() caps slips[] and
// yesterday[] at 1000 each): worst-case expiry-replacement generation
// = 8 initial + 24 hourly x8 + 56 watch (08-22, 15m) x8 + 3 extra
// = 651/day; 1000 gives >50% headroom.
// IMMEDIATE REPLACEMENT / APPEND-ONLY RECORD (owner Wed 2026-12-23
// 20:58 WAT, supersedes the 20:46 once-daily no-replacement rule): no
// wall of EXPIRED on Home/Picks -- manager/agents replace a ladder code
// immediately on expiry. A same-day ladder replacement (ladder code set
// changes for the same ladderDate) is allowed ONLY if every previous
// ladder+slips code is preserved in slips[]/yesterday[] (append-only),
// so expired/settled slips stay in Track Record. Without a ladder
// change, previous codes must still survive somewhere in
// ladder+slips+yesterday. Day rotation (new ladderDate, incl. a
// next-day-dated ladder published the evening before) must carry every
// previous ladder+slips code into yesterday[].
function codesOf(arr){return new Set((arr||[]).map(x=>x&&x.code).filter(Boolean))}
function appendOnlyError(cur,j){
  if(!cur) return null;
  const prevCodes=new Set([...codesOf(cur.ladder),...codesOf(cur.slips)]);
  if(j.ladderDate===cur.ladderDate){
    // Ten slips once daily: same-day publishes may only mark
    // started/expired/settled/locked with the SAME codes; adding any
    // new code is a forbidden replacement/refresh.
    if(ladderDayNumber(j.ladderDate)>=TEN_SLIP_START_DAY){
      for(const c of [...codesOf(j.ladder),...codesOf(j.slips)])
        if(!prevCodes.has(c)) return "ten slips once daily: no replacement/refresh codes same day (new code "+c+")";
      for(const c of prevCodes)
        if(!codesOf(j.ladder).has(c)&&!codesOf(j.slips).has(c)&&!codesOf(j.yesterday).has(c))
          return "append-only record: code "+c+" would disappear";
      return null;
    }
    const prevLadder=codesOf(cur.ladder),nextLadder=codesOf(j.ladder);
    const replaced=prevLadder.size!==nextLadder.size||[...prevLadder].some(c=>!nextLadder.has(c));
    if(replaced){
      const preserved=new Set([...codesOf(j.slips),...codesOf(j.yesterday)]);
      for(const c of prevCodes) if(!preserved.has(c))
        return "append-only record: same-day ladder replacement requires previous code "+c+" preserved in slips/yesterday";
      return null;
    }
    const nextCodes=new Set([...nextLadder,...codesOf(j.slips),...codesOf(j.yesterday)]);
    for(const c of prevCodes) if(!nextCodes.has(c)) return "append-only record: code "+c+" would disappear";
    return null;
  }
  const y=codesOf(j.yesterday);
  for(const c of prevCodes) if(!y.has(c)) return "record rotation: previous code "+c+" missing from yesterday";
  return null;
}
async function readBody(req) {
  if (req.body !== undefined && req.body !== null && req.body !== "") {
    const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    return Buffer.byteLength(raw) > MAX_BODY ? { tooLarge: true } : { raw };
  }
  const chunks = []; let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
    size += b.length;
    if (size > MAX_BODY) return { tooLarge: true };
    chunks.push(b);
  }
  return { raw: Buffer.concat(chunks).toString("utf8") };
}

// --- Privacy-safe aggregate usage counts (owner approved 2026-12-23) ---
// Folded into /api/daily?usage=1 to stay within Hobby function limit.
// POST {e:"builder_build",u:"<random device id>"} increments today's
// Africa/Lagos total. GET (admin) returns counts. Stored: allowlisted event
// names, daily totals, and salted HMAC hashes of the random device ID for
// anonymous unique-user counting (owner 2026-12-24, 90-day retention on
// read). Never IP/UA/cookies/codes/legs/search/identity.
const USAGE_PATH = "oddsvault-usage.json";
const USAGE_EVENTS = new Set([
  "view_home","view_picks","view_matches","view_builder","view_bankers","view_tools",
  "view_convert","view_doctor","view_record","view_intelligence","view_guide",
  "view_live","view_myslips","view_search",
  "copy_code","copy_slip","builder_build","builder_chat","converter_run",
  "doctor_audit","generate_code","compare_bookies","save_slip","share_click",
  "share_image","add_leg","x_click",
  "add_leg","alert_pref","bankers_filter","bookie_switch","builder_followup","builder_lower_trust","builder_reset","builder_widen","clear_slip","compare_bookies","converter_cut_code","converter_use_cut","delete_saved_slip","doctor_audit","doctor_boost","doctor_make_safer","doctor_manual_leg","doctor_merge","doctor_open_code","doctor_optimise","doctor_remove_dead","doctor_safer_swap","doctor_split","doctor_undo","export_slip","favourite_league","favourite_team","generate_code","help_ask","help_open","install_app","install_dismiss","intel_filter","intel_lookup","live_refresh","live_sport_switch","load_bookie","load_saved_slip","mark_result","menu_open","notifications_off","notifications_on","onboarding_dismiss","paste_code","pull_refresh","record_csv","record_filter","remove_leg","search_open_fixture","search_use","share_click","sharp_check","theme_toggle","tool_calculator","tool_open","tool_rollover_sim","undo_delete_slip","use_as_my_slip"
]);
function lagosDay(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(d || new Date());
}
let usagePending = {}, usagePendingCount = 0, usageLastFlush = Date.now(), usageTimer = null;
let uniquePending = new Set(), toolUniquePending = {}; // salted hashes only
const TOOL_GROUPS = [["Slip Doctor","doctor_"],["Converter","converter_"],["Builder","builder_"],
  ["Tools & calculator","tool_"],["Copy code / slip","copy_"],["Search","search_"],
  ["Share","share_"],["Live scores","live_"],["Help chat","help_"],
  ["Saved slips","save_slip"],["Generate code","generate_code"],["Add leg","add_leg"]];
function uniqueHash(u) {
  const secret = process.env.DATA_ADMIN_SECRET || "ov-unique-salt";
  return crypto.createHmac("sha256", secret).update("ov-uid:" + u).digest("hex").slice(0, 24);
}
async function flushUsage() {
  if (blobDown()) return; // keep counts in memory, burn no ops while suspended
  if (!usagePendingCount && !uniquePending.size) return;
  const batch = usagePending; usagePending = {}; usagePendingCount = 0; usageLastFlush = Date.now();
  const uBatch = [...uniquePending]; uniquePending = new Set();
  const tBatch = {}; for (const [g, set] of Object.entries(toolUniquePending)) tBatch[g] = [...set];
  toolUniquePending = {};
  try {
    // Owner 2026-12-24 admin analytics: unique shard per batch instead of
    // read-modify-write on one file (concurrent instances overwrote each
    // other and counts dropped). GET aggregates legacy file + shards.
    const day = lagosDay();
    const shard = "oddsvault-usage-shards/" + day + "/" + Date.now() + "-"
      + crypto.randomBytes(4).toString("hex") + ".json";
    await blobPut(shard, { day, counts: batch, uniques: uBatch, toolUniques: tBatch, at: new Date().toISOString() });
  } catch { // keep counts for next flush rather than losing them
    for (const [k, v] of Object.entries(batch)) usagePending[k] = (usagePending[k] || 0) + v;
    usagePendingCount += Object.values(batch).reduce((a, b) => a + b, 0);
    for (const h of uBatch) uniquePending.add(h);
    for (const [g, arr] of Object.entries(tBatch)) { toolUniquePending[g] = toolUniquePending[g] || new Set(); for (const h of arr) toolUniquePending[g].add(h); }
  }
}
let usageAggCache = { at: 0, data: null };
async function usageDays() {
  if (usageAggCache.data && Date.now() - usageAggCache.at < 10 * 60 * 1000)
    return usageAggCache.data;
  const data = await blobGet(USAGE_PATH);
  const days = data && data.days ? JSON.parse(JSON.stringify(data.days)) : {};
  let shards = 0, truncated = false;
  const uniquesByDay = {}, toolUniquesToday = {};
  try {
    const listed = await storage.listDocs("oddsvault-usage-shards/", 1000);
    truncated = listed.truncated;
    shards = listed.docs.length;
    const fetched = listed.docs.map((d) => d.value);
    const cutoff = lagosDay(new Date(Date.now() - 90 * 864e5));
    for (const sh of fetched) {
      if (!sh || !sh.day || sh.day < cutoff) continue; // 90-day retention
      if (sh.counts) {
        days[sh.day] = days[sh.day] || {};
        for (const [k, v] of Object.entries(sh.counts))
          if (USAGE_EVENTS.has(k)) days[sh.day][k] = (days[sh.day][k] || 0) + (Number(v) || 0);
      }
      if (Array.isArray(sh.uniques)) {
        uniquesByDay[sh.day] = uniquesByDay[sh.day] || new Set();
        for (const h of sh.uniques) if (typeof h === "string") uniquesByDay[sh.day].add(h);
      }
      if (sh.toolUniques && sh.day === lagosDay())
        for (const [g, arr] of Object.entries(sh.toolUniques)) {
          toolUniquesToday[g] = toolUniquesToday[g] || new Set();
          if (Array.isArray(arr)) for (const h of arr) if (typeof h === "string") toolUniquesToday[g].add(h);
        }
    }
  } catch (_) {}
  // unique summary: today / last 7d / returning (seen in prior 89d)
  const todayK = lagosDay();
  for (const h of uniquePending) { uniquesByDay[todayK] = uniquesByDay[todayK] || new Set(); uniquesByDay[todayK].add(h); }
  for (const [g, set] of Object.entries(toolUniquePending)) {
    toolUniquesToday[g] = toolUniquesToday[g] || new Set();
    for (const h of set) toolUniquesToday[g].add(h);
  }
  const dayKeys = Object.keys(uniquesByDay).sort();
  const last7Set = new Set(), priorSet = new Set();
  const weekAgo = lagosDay(new Date(Date.now() - 6 * 864e5));
  for (const d of dayKeys) for (const h of uniquesByDay[d]) {
    if (d >= weekAgo) last7Set.add(h);
    if (d < todayK) priorSet.add(h);
  }
  const todaySet = uniquesByDay[todayK] || new Set();
  let returning = 0; for (const h of todaySet) if (priorSet.has(h)) returning++;
  const uniques = {
    today: todaySet.size, last7: last7Set.size, returningToday: returning,
    byDay: Object.fromEntries(dayKeys.slice(-14).map((d) => [d, uniquesByDay[d].size])),
    toolsToday: Object.fromEntries(Object.entries(toolUniquesToday).map(([g, set]) => [g, set.size])),
    since: dayKeys[0] || null,
  };
  const agg = { days, shards, truncated, uniques, legacyUpdatedAt: (data && data.updatedAt) || null };
  usageAggCache = { at: Date.now(), data: agg };
  return agg;
}
function scheduleUsageFlush() {
  if (usageTimer) return;
  usageTimer = setTimeout(() => { usageTimer = null; flushUsage().catch(() => {}); }, 5 * 60 * 1000);
  if (usageTimer.unref) usageTimer.unref();
}
// Cloudflare Web Analytics report (owner 2026-12-24): like the Cloudflare
// dashboard, in admin. Needs CF_API_TOKEN (Account Analytics Read),
// CF_ACCOUNT_ID, CF_SITE_TAG env. Beacon alone cannot read totals.
// CF has no true "visitors" field: visits = sessions, count = page views.
// People approx = our anonymous unique-users count (shown alongside).
let cfCache = { at: 0, data: null };
const CF_SNAPSHOT_PATH = "oddsvault-cloudflare-snapshot.json";
async function cloudflareReport() {
  const token = process.env.CF_API_TOKEN, acct = process.env.CF_ACCOUNT_ID, tag = process.env.CF_SITE_TAG;
  if (!token || !acct || !tag) {
    // Snapshot mode (owner 2026-12-24): CF token lives in Muse Secure
    // Vault, never in Vercel. Hourly Muse cron fetches aggregates via
    // connector and POSTs snapshot here (admin secret). Admin shows it.
    const snap = await blobGet(CF_SNAPSHOT_PATH).catch(() => null);
    if (snap && snap.connected && snap.today && snap.last7) return snap;
    return null;
  }
  if (cfCache.data && Date.now() - cfCache.at < 5 * 60 * 1000) return cfCache.data;
  const today = lagosDay();
  const weekAgo = lagosDay(new Date(Date.now() - 6 * 864e5));
  const F = "filter:{siteTag:$s,bot:0,date_geq:$from,date_leq:$to}";
  const G = "rumPageloadEventsAdaptiveGroups";
  const query = "query($a:String!,$s:String!,$from:Date!,$to:Date!,$today:Date!){viewer{accounts(filter:{accountTag:$a}){"
    + "total7:" + G + "(limit:1," + F + "){count sum{visits}}"
    + "totalToday:" + G + "(limit:1,filter:{siteTag:$s,bot:0,date_geq:$today,date_leq:$today}){count sum{visits}}"
    + "daily:" + G + "(limit:10," + F + ",orderBy:[date_ASC]){count sum{visits} dimensions{date}}"
    + "countries:" + G + "(limit:8," + F + ",orderBy:[count_DESC]){count sum{visits} dimensions{countryName}}"
    + "devices:" + G + "(limit:5," + F + ",orderBy:[count_DESC]){count sum{visits} dimensions{deviceType}}"
    + "referrers:" + G + "(limit:8," + F + ",orderBy:[count_DESC]){count sum{visits} dimensions{refererHost}}"
    + "pages:" + G + "(limit:8," + F + ",orderBy:[count_DESC]){count sum{visits} dimensions{requestPath}}"
    + "browsers:" + G + "(limit:5," + F + ",orderBy:[count_DESC]){count dimensions{userAgentBrowser}}"
    + "}}}";
  const r = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ query, variables: { a: acct, s: tag, from: weekAgo, to: today, today } }),
  });
  if (!r.ok) return { connected: false, error: "Cloudflare API HTTP " + r.status };
  const j = await r.json().catch(() => null);
  const a = j && j.data && j.data.viewer && j.data.viewer.accounts && j.data.viewer.accounts[0];
  if (!a) return { connected: false, error: "Cloudflare returned no data (check token/account/site tag)" };
  const tot = (g) => ({ pageViews: (g && g[0] && g[0].count) || 0, visits: (g && g[0] && g[0].sum && g[0].sum.visits) || 0 });
  const rows = (g, key) => (g || []).map((x) => ({
    name: (x.dimensions && x.dimensions[key]) || "", pageViews: x.count || 0,
    visits: (x.sum && x.sum.visits) || 0 }));
  const data = { connected: true, today: tot(a.totalToday), last7: tot(a.total7),
    daily: rows(a.daily, "date"), countries: rows(a.countries, "countryName"),
    devices: rows(a.devices, "deviceType"), referrers: rows(a.referrers, "refererHost"),
    pages: rows(a.pages, "requestPath"), browsers: rows(a.browsers, "userAgentBrowser"),
    checkedAt: new Date().toISOString() };
  cfCache = { at: Date.now(), data };
  return data;
}
async function usageHandler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (rateLimited("usage:" + clientKey(req), req.method === "GET" ? 30 : 120))
    return send(res, 429, { ok: false, error: "Too many requests" });
  if (req.method === "GET") {
    if (!(await adminAuthed(req)))
      return send(res, 401, { ok: false, error: "Unauthorized" });
    await flushUsage().catch(() => {});
    if (!storage.configured()) return send(res, 503, { ok: false, error: "Storage not configured" });
    const agg = await usageDays();
    const days = agg.days;
    const todayKey = lagosDay();
    if (usagePendingCount) { days[todayKey] = days[todayKey] || {};
      for (const [k, v] of Object.entries(usagePending)) days[todayKey][k] = (days[todayKey][k] || 0) + v; }
    const cf = await cloudflareReport().catch(() => null);
    return send(res, 200, { ok: true, today: lagosDay(), days,
      uniques: agg.uniques, cloudflare: cf,
      cloudflareNote: cf && cf.connected ? "Cloudflare connected."
        : "Cloudflare report not connected yet — beacon is live, totals need a token. Steps in the Cloudflare card above.",
      shards: agg.shards, truncated: agg.truncated, updatedAt: agg.legacyUpdatedAt,
      note: "Action counts are actions, not people; unique users are anonymous approx (random device ID, salted hash only, 90-day retention, from 2026-12-24). Historical action counts before the 2026-12-24 shard fix are a floor; x_click only counts from 2026-12-24." });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "GET or POST" });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  const { raw } = await readBody(req).catch(() => ({ raw: "" }));
  let j; try { j = JSON.parse(raw || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  const e = j && typeof j.e === "string" ? j.e : "";
  if (!USAGE_EVENTS.has(e)) return send(res, 400, { ok: false, error: "Unknown event" });
  if (!storage.configured()) return send(res, 503, { ok: false, error: "Storage not configured" });
  // Batched writes: at scale one Blob read+write per click would max out
  // storage ops. Counts accumulate in-process and flush every ~10s (or on
  // the next event after that); aggregate analytics, approximate by design.
  usagePending[e] = (usagePending[e] || 0) + 1;
  usagePendingCount++;
  const u = j && typeof j.u === "string" ? j.u : "";
  if (/^[A-Za-z0-9_-]{16,64}$/.test(u)) {
    const h = uniqueHash(u);
    uniquePending.add(h);
    for (const [g, prefix] of TOOL_GROUPS) if (e.startsWith(prefix)) {
      toolUniquePending[g] = toolUniquePending[g] || new Set();
      toolUniquePending[g].add(h);
    }
  }
  if (usagePendingCount >= 200 || Date.now() - usageLastFlush > 5 * 60 * 1000) await flushUsage();
  else scheduleUsageFlush();
  return send(res, 200, { ok: true });
}

// --- OddsVault Assistant: RAG + auto-sync + admin intelligence + memory ---
// POST /api/daily?assistant=1 {message, context:{section,topic,history,memory}}
// POST /api/daily?assistant=feedback {helpful,intent,topic} (aggregate only)
// GET  /api/daily?assistant=status   (admin) dashboard data
// POST /api/daily?assistant=sync     (admin) re-read live pages -> Blob
// GET  /api/daily?assistant=cron-sync (Vercel Cron, CRON_SECRET/admin auth)
// Privacy: aggregate intents/topics/feedback + redacted unanswered samples
// for admin review. Never IP, identity, passwords, OTPs or booking codes.
const ASSIST_STATS = "oddsvault-assistant-stats.json";
const ASSIST_KNOWLEDGE = "oddsvault-assistant-knowledge.json";
let assistKnowledgeMem = { at: 0, docs: null, meta: null };
function assistantAdminOk(req) {
  const secrets = [process.env.DATA_ADMIN_SECRET, process.env.PUSH_ADMIN_SECRET, process.env.CRON_SECRET].filter(Boolean);
  if (!secrets.length) return false;
  const supplied = [req.headers["x-ov-admin"],
    String(req.headers.authorization || "").replace(/^Bearer\s+/i, "")].filter(Boolean);
  return supplied.some((v) => secrets.some((secret) => secretEqual(v, secret)));
}
function redactSample(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/gi, "[link]")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, "[email]")
    .replace(/\b(?:password|otp|pin|code)\s*[:=]?\s*\S+/gi, "$1 [redacted]")
    .replace(/\b[A-Za-z0-9]{5,8}\b/g, (m) => /[A-Za-z]/.test(m) && /[0-9]/.test(m) ? "[code]" : m)
    .replace(/\b\d{7,}\b/g, "[number]")
    .replace(/\s+/g, " ").trim().slice(0, 120);
}
function emptyAssistStats() {
  return { intents: {}, topics: {}, days: {}, unanswered: 0, total: 0,
    feedback: { helpful: 0, notHelpful: 0 }, unansweredSamples: [], syncHistory: [] };
}
async function loadAssistStats() {
  const raw = await blobGet(ASSIST_STATS).catch(() => null);
  return { ...emptyAssistStats(), ...(raw && typeof raw === "object" ? raw : {}) };
}
let assistStatsPending = null, assistStatsDirty = 0, assistStatsLastSave = 0;
async function saveAssistStats(stats, force) {
  // Batch: one Blob put per chat message burns the 2,000/month advanced
  // -op Hobby allowance. Aggregate stats tolerate a few minutes' delay.
  assistStatsPending = stats; assistStatsDirty++;
  if (blobDown()) return;
  if (!force && assistStatsDirty < 20 && Date.now() - assistStatsLastSave < 5 * 60 * 1000) return;
  stats.updatedAt = new Date().toISOString();
  if (storage.configured()) await blobPut(ASSIST_STATS, stats);
  assistStatsDirty = 0; assistStatsLastSave = Date.now(); assistStatsPending = null;
}
async function loadSyncedDocs(force) {
  if (!force && assistKnowledgeMem.docs && Date.now() - assistKnowledgeMem.at < 5 * 60 * 1000)
    return assistKnowledgeMem;
  const synced = await blobGet(ASSIST_KNOWLEDGE).catch(() => null);
  if (synced && Array.isArray(synced.docs) && synced.docs.length) {
    assistKnowledgeMem = { at: Date.now(), docs: synced.docs,
      meta: { version: synced.version, generatedAt: synced.generatedAt, docs: synced.docs.length,
        hash: synced.hash || null, syncType: synced.syncType || "runtime", errors: synced.errors || [], history: synced.history || [] } };
  } else {
    assistKnowledgeMem = { at: Date.now(), docs: null, meta: null };
  }
  return assistKnowledgeMem;
}
async function syncAssistantKnowledge(syncType) {
  const assistant = require("./_lib/assistant");
  const started = Date.now();
  const base = "https://oddsvaultng.vercel.app";
  const pages = [["/", "home"], ["/sportybet-code-converter", "convert"],
    ["/slip-doctor", "doctor"], ["/safest-accumulator-nigeria", "picks"],
    ["/odds-to-chance-calculator", "tools"]];
  const docs = [], errors = [];
  for (const [page, route] of pages) {
    try {
      const r = await fetch(base + page, { signal: AbortSignal.timeout(10000),
        headers: { accept: "text/html" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const html = await r.text();
      docs.push(...assistant.extractDocsFromHtml(html, page === "/" ? "index" : page.slice(1), route));
    } catch (e) { errors.push(page + ": " + e.message); }
  }
  const hash = crypto.createHash("sha256").update(JSON.stringify(docs)).digest("hex").slice(0, 16);
  const previous = await blobGet(ASSIST_KNOWLEDGE).catch(() => null);
  const run = { at: new Date().toISOString(), type: syncType, docs: docs.length,
    errors: errors.length, hash, durationMs: Date.now() - started };
  const payload = { version: "live-sync-" + hash, generatedAt: run.at,
    syncType, docs, errors, hash, durationMs: run.durationMs,
    history: [run].concat((previous && previous.history) || []).slice(0, 20) };
  if (!docs.length) throw new Error("No knowledge docs extracted: " + errors.join("; "));
  if (storage.configured()) await blobPut(ASSIST_KNOWLEDGE, payload);
  assistKnowledgeMem = { at: Date.now(), docs,
    meta: { version: payload.version, generatedAt: payload.generatedAt, docs: docs.length,
      hash, syncType, errors, history: payload.history } };
  // History lives in the knowledge payload itself, avoiding stats races.
  return payload;
}
async function assistantHandler(req, res, mode) {
  res.setHeader("Cache-Control", "no-store");
  const assistant = require("./_lib/assistant");
  if (mode === "status" || mode === "sync" || mode === "cron-sync") {
    if (!assistantAdminOk(req) && !(mode !== "cron-sync" && await adminAuthed(req)))
      return send(res, 401, { ok: false, error: "Unauthorized" });
    if (mode === "status") {
      const [stats, synced] = await Promise.all([loadAssistStats(), loadSyncedDocs(true)]);
      const total = stats.total || 0;
      return send(res, 200, { ok: true,
        knowledge: assistant.knowledgeStatus(synced.docs),
        blobSync: synced.meta,
        sync: { deployment: "Vercel buildCommand: node scripts/sync-assistant-knowledge.js",
          scheduled: "Vercel Cron daily 03:15 UTC (04:15 WAT) -> ?assistant=cron-sync",
          cronSecretConfigured: !!process.env.CRON_SECRET,
          history: (synced.meta && synced.meta.history) || stats.syncHistory || [] },
        liveData: { codesRecordPool: "/api/daily", fixtures: "/api/fixtures", scores: "/api/live" },
        stats: { ...stats,
          unansweredRate: total ? Number(((stats.unanswered || 0) / total).toFixed(4)) : 0,
          helpfulRate: (stats.feedback.helpful + stats.feedback.notHelpful)
            ? Number((stats.feedback.helpful / (stats.feedback.helpful + stats.feedback.notHelpful)).toFixed(4)) : null } });
    }
    if (mode === "sync" && req.method !== "POST") return send(res, 405, { ok: false, error: "POST" });
    if (mode === "cron-sync" && req.method !== "GET") return send(res, 405, { ok: false, error: "GET" });
    try {
      const payload = await syncAssistantKnowledge(mode === "cron-sync" ? "scheduled" : "admin");
      return send(res, 200, { ok: true, synced: payload.docs.length, errors: payload.errors,
        generatedAt: payload.generatedAt, version: payload.version, hash: payload.hash,
        durationMs: payload.durationMs });
    } catch (e) {
      return send(res, 502, { ok: false, error: "Knowledge sync failed", detail: String(e.message || e).slice(0, 300) });
    }
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "POST" });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  if (rateLimited("assistant:" + clientKey(req), 30)) return send(res, 429, { ok: false, error: "Too many requests — wait a minute." });
  const { raw, tooLarge } = await readBody(req).catch(() => ({ raw: "" }));
  if (tooLarge || Buffer.byteLength(raw || "") > 16384) return send(res, 413, { ok: false, error: "Message too large." });
  let j; try { j = JSON.parse(raw || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  if (mode === "feedback") {
    if (typeof j.helpful !== "boolean") return send(res, 400, { ok: false, error: "helpful boolean required" });
    try {
      const stats = await loadAssistStats();
      stats.feedback[j.helpful ? "helpful" : "notHelpful"]++;
      const day = lagosDay();
      stats.days[day] = stats.days[day] || { total: 0, unanswered: 0, helpful: 0, notHelpful: 0 };
      stats.days[day][j.helpful ? "helpful" : "notHelpful"]++;
      await saveAssistStats(stats);
    } catch (_) {}
    return send(res, 200, { ok: true });
  }
  const message = typeof j.message === "string" ? j.message.slice(0, 1000).trim() : "";
  if (!message) return send(res, 400, { ok: false, error: "message required" });
  const rawCtx = (j.context && typeof j.context === "object") ? j.context : {};
  const ctx = {
    section: String(rawCtx.section || "").slice(0, 30),
    topic: String(rawCtx.topic || (rawCtx.memory && rawCtx.memory.topic) || "").slice(0, 60) || null,
    history: Array.isArray(rawCtx.history) ? rawCtx.history.slice(-8) : [],
  };
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "oddsvaultng.vercel.app").split(",")[0].trim();
  const base = "https://" + host;
  const synced = await loadSyncedDocs(false).catch(() => ({ docs: null }));
  const out = await assistant.answer(message, ctx, base, synced.docs);
  out.knowledge.blobSync = synced.meta || null;
  // Admin-reviewed learning signal only; never auto-trains or changes rules.
  try {
    const stats = await loadAssistStats();
    const day = lagosDay();
    stats.days[day] = stats.days[day] || { total: 0, unanswered: 0, helpful: 0, notHelpful: 0 };
    stats.total = (stats.total || 0) + 1;
    stats.days[day].total++;
    for (const intent of String(out.intent || "question").split("+").slice(0, 3)) {
      const k = intent.slice(0, 40);
      stats.intents[k] = (stats.intents[k] || 0) + 1;
    }
    if (out.topic) stats.topics[String(out.topic).slice(0, 60)] = (stats.topics[String(out.topic).slice(0, 60)] || 0) + 1;
    if (out.unanswered) {
      stats.unanswered = (stats.unanswered || 0) + 1;
      stats.days[day].unanswered++;
      const sample = redactSample(message);
      if (sample && !stats.unansweredSamples.some((x) => x.text === sample)) {
        stats.unansweredSamples = [{ text: sample, at: new Date().toISOString(), section: ctx.section || null }]
          .concat(stats.unansweredSamples || []).slice(0, 50);
      }
    }
    const dayKeys = Object.keys(stats.days).sort();
    while (dayKeys.length > 90) delete stats.days[dayKeys.shift()];
    await saveAssistStats(stats);
  } catch (_) {}
  return send(res, 200, out);
}
// Owner 2026-12-24: won/lost outcomes are PRIVATE (admin only).
// Public payload strips every outcome field; full record stays in the
// private Blob and is served only by the authenticated admin endpoint.
const OUTCOME_KEYS = new Set(["result","resultNote","killing","settled","score","finalScore","homeScore","awayScore"]);
function stripOutcomes(v) {
  if (Array.isArray(v)) return v.map(stripOutcomes);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) if (!OUTCOME_KEYS.has(k)) out[k] = stripOutcomes(val);
    return out;
  }
  return v;
}
function publicDaily(cur) {
  // Owner correction 2026-12-24: Track Record section is admin-only, so the
  // yesterday/record dataset never leaves the server publicly. Settlement
  // marks on today's slips (Picks/Live/My Slips) may stay public.
  const d = { ...cur };
  delete d.yesterday;
  delete d.yesterdayDate;
  return d;
}
function adminCounts(cur) {
  // One code = one entry (owner 2026-12-26): a code shared across target
  // sizes counts ONCE. Underlying record stays append-only; only the
  // displayed/counted view collapses. Entries without a code count singly.
  const count = (arr) => { const c = { total: 0, won: 0, lost: 0, void: 0, pending: 0 };
    const seen = new Set();
    for (const e of arr || []) { if (e && e.code) { if (seen.has(e.code)) continue; seen.add(e.code); }
      c.total++; const r = e && e.result;
      if (r === "won") c.won++; else if (r === "lost") c.lost++;
      else if (r === "void") c.void++; else c.pending++; }
    const denom = c.won + c.lost;
    c.settled = c.won + c.lost + c.void;
    c.hitRate = denom ? Math.round(c.won / denom * 100) + "%" : null;
    return c; };
  return { yesterday: count(cur.yesterday), slips: count(cur.slips), ladder: count(cur.ladder) };
}

// --- Owner admin email+password login (2026-12-24) ---
// One-time setup: owner enters a single-use setup code (only its salted
// SHA-256 hash lives here; code itself was given to the owner in chat,
// expires below, and setup disables permanently once an account exists)
// plus the email+password he chose. Password stored only as a salted
// scrypt hash in the private Blob. Session = HMAC-signed token in an
// httpOnly Secure SameSite=Strict cookie (12h). The existing admin secret
// remains break-glass for internal routines only.
const ADMIN_AUTH_PATH = "oddsvault-admin-auth.json";
const SETUP_SALT = "f32be375c0fa5cfd1811bdf6c9bbdc8b";
const SETUP_HASH = "ed447529e9684553204a110644244f7e53bf1c475705d09bbfc6de6f6a542000";
const SETUP_EXPIRES = "2026-12-25T09:30:18.015Z";
// D1 re-setup (2026-12-26): old account hash is trapped in suspended
// Blob. A fresh one-time code is armed ONLY via Vercel env
// OV_ADMIN_SETUP_SALT / OV_ADMIN_SETUP_HASH (sha256(salt+":"+CODE)) /
// OV_ADMIN_SETUP_EXPIRES (ISO, <=24h window). No env = no setup path.
// Setup still disables permanently once an account exists in D1, and
// only opens when storage probes healthy (down storage != re-setup).
function setupConfig() {
  const salt = process.env.OV_ADMIN_SETUP_SALT, hash = process.env.OV_ADMIN_SETUP_HASH,
    expires = process.env.OV_ADMIN_SETUP_EXPIRES;
  if (salt && /^[0-9a-f]{64}$/i.test(hash || "") && expires
      && Date.now() < Date.parse(expires)) return { salt, hash, expires };
  if (Date.now() < Date.parse(SETUP_EXPIRES))
    return { salt: SETUP_SALT, hash: SETUP_HASH, expires: SETUP_EXPIRES };
  return null;
}
const SESSION_MAX_AGE = 12 * 3600;
function adminSecret() { return process.env.DATA_ADMIN_SECRET || process.env.PUSH_ADMIN_SECRET || ""; }
function secretHeaderOk(req) { const s = adminSecret(); return !!s && secretEqual(req.headers["x-ov-admin"], s); }
async function loadAdminAccount() {
  const raw = await blobGet(ADMIN_AUTH_PATH).catch(() => null);
  return raw && raw.account && raw.account.email && raw.account.hash ? raw.account : null;
}
function scryptHash(password, saltHex) {
  return new Promise((resolve, reject) => crypto.scrypt(password, Buffer.from(saltHex, "hex"),
    64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
    (e, k) => e ? reject(e) : resolve(k.toString("hex"))));
}
function sessionToken(account) {
  const payload = Buffer.from(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
    em: crypto.createHash("sha256").update(account.email).digest("hex"),
    v: account.createdAt })).toString("base64url");
  const sig = crypto.createHmac("sha256", adminSecret()).update(payload).digest("base64url");
  return payload + "." + sig;
}
function setSessionCookie(res, account) {
  res.setHeader("Set-Cookie", "ov_admin=" + sessionToken(account)
    + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" + SESSION_MAX_AGE);
}
async function sessionOk(req) {
  if (!adminSecret()) return false;
  const cookie = String(req.headers.cookie || "");
  const m = cookie.match(/(?:^|;\s*)ov_admin=([A-Za-z0-9_.-]+)/);
  if (!m) return false;
  const [payload, sig] = m[1].split(".");
  if (!payload || !sig) return false;
  const expect = crypto.createHmac("sha256", adminSecret()).update(payload).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  let j; try { j = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch (_) { return false; }
  if (!j.exp || j.exp < Math.floor(Date.now() / 1000)) return false;
  const account = await loadAdminAccount();
  if (!account) return false;
  return j.v === account.createdAt
    && j.em === crypto.createHash("sha256").update(account.email).digest("hex");
}
async function adminAuthed(req) { return secretHeaderOk(req) || sessionOk(req); }
async function readJsonSmall(req) {
  const { raw, tooLarge } = await readBody(req).catch(() => ({ raw: "" }));
  if (tooLarge || Buffer.byteLength(raw || "") > 4096) return null;
  try { return JSON.parse(raw || "{}"); } catch (_) { return null; }
}
function validEmail(e) { return typeof e === "string" && e.length <= 120
  && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
async function adminAuthHandler(req, res, mode) {
  res.setHeader("Cache-Control", "no-store");
  if (mode === "auth-status") {
    if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET" });
    if (rateLimited("admin-auth-status:" + clientKey(req), 30))
      return send(res, 429, { ok: false, error: "Too many requests" });
    const account = await loadAdminAccount();
    // Missing account + healthy storage + armed one-time code = setup
    // open (D1 re-setup). Missing account otherwise = storage down /
    // locked, never an invitation to re-setup.
    const cfg = setupConfig();
    const healthy = !account && cfg ? await storage.healthy() : false;
    const setupOpen = !account && !!cfg && healthy;
    const storageUnavailable = !account && !setupOpen;
    return send(res, 200, { ok: true,
      // Storage down != never set up: never tell the owner to re-setup
      // (that would also be a security downgrade path). Login stays
      // locked until the account record is readable again.
      setupRequired: !account && !storageUnavailable, setupOpen,
      storageUnavailable,
      setupExpires: setupOpen ? cfg.expires : null,
      loggedIn: await adminAuthed(req) });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "POST" });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  if (mode === "logout") {
    res.setHeader("Set-Cookie", "ov_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0");
    return send(res, 200, { ok: true });
  }
  if (rateLimited("admin-" + mode + ":" + clientKey(req), mode === "setup" ? 5 : 10, 10 * 60000))
    return send(res, 429, { ok: false, error: "Too many attempts — wait and try again." });
  const j = await readJsonSmall(req);
  if (!j) return send(res, 400, { ok: false, error: "Bad request" });
  const email = String(j.email || "").trim().toLowerCase();
  const password = typeof j.password === "string" ? j.password : "";
  if (mode === "setup") {
    if (!storage.configured() || !adminSecret())
      return send(res, 503, { ok: false, error: "Admin storage not configured" });
    if (await loadAdminAccount())
      return send(res, 409, { ok: false, error: "Admin account already set up. Log in instead." });
    const cfg = setupConfig();
    if (!cfg || !(await storage.healthy()))
      return send(res, 410, { ok: false, error: "Setup is not open — ask Muse for a new one-time code." });
    const code = String(j.code || "").trim().toUpperCase();
    const given = crypto.createHash("sha256").update(cfg.salt + ":" + code).digest();
    const expect = Buffer.from(cfg.hash, "hex");
    if (!crypto.timingSafeEqual(given, expect))
      return send(res, 401, { ok: false, error: "Setup code not recognised." });
    if (!validEmail(email)) return send(res, 400, { ok: false, error: "Enter a valid email." });
    if (password.length < 6 || password.length > 200)
      return send(res, 400, { ok: false, error: "Password must be at least 6 characters." });
    const salt = crypto.randomBytes(16).toString("hex");
    const account = { email, salt, hash: await scryptHash(password, salt),
      algo: "scrypt N=16384 r=8 p=1", createdAt: new Date().toISOString() };
    await blobPut(ADMIN_AUTH_PATH, { account });
    const back = await loadAdminAccount();
    if (!back || back.email !== email)
      return send(res, 502, { ok: false, error: "Setup could not be saved — try again." });
    setSessionCookie(res, account);
    return send(res, 200, { ok: true, setup: true });
  }
  if (mode === "login") {
    const account = await loadAdminAccount();
    if (!account) return send(res, 503, { ok: false, storageUnavailable: true, error: "Admin login is paused while storage is unavailable." });
    const salt = account.email === email ? account.salt : "00".repeat(16);
    const hash = await scryptHash(password.slice(0, 200), salt);
    const ok = account.email === email && password.length >= 1
      && crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(account.hash, "hex"));
    if (!ok) return send(res, 401, { ok: false, error: "Email or password not recognised." });
    setSessionCookie(res, account);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { ok: false, error: "Unknown admin action" });
}

async function cloudflareSnapshotHandler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "POST" });
  if (!secretHeaderOk(req)) return send(res, 401, { ok: false, error: "Unauthorized" });
  if (!storage.configured()) return send(res, 503, { ok: false, error: "Storage not configured" });
  const { raw, tooLarge } = await readBody(req).catch(() => ({ raw: "" }));
  if (tooLarge || Buffer.byteLength(raw || "") > 65536) return send(res, 413, { ok: false, error: "Too large" });
  let j; try { j = JSON.parse(raw || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  const snap = clean(j, 0);
  if (!snap || snap.connected !== true || !snap.today || !snap.last7
      || typeof snap.today.visits !== "number" || typeof snap.last7.visits !== "number")
    return send(res, 400, { ok: false, error: "Snapshot needs connected/today/last7" });
  if (blobDown()) return send(res, 503, { ok: false, error: "Storage temporarily unavailable", storageUnavailable: true });
  snap.source = "cloudflare-snapshot";
  snap.checkedAt = typeof snap.checkedAt === "string" ? snap.checkedAt : new Date().toISOString();
  await blobPut(CF_SNAPSHOT_PATH, snap);
  cfCache = { at: 0, data: null };
  return send(res, 200, { ok: true, checkedAt: snap.checkedAt,
    today: snap.today, last7: snap.last7 });
}

// Manager v2 snapshot (owner 2026-12-24): the new Manager posts a clean
// snapshot of every agent (role/status/last+next run/work done today/
// failures/log lines) to the private Blob; the admin Manager tab reads
// it back. Snapshot write is secret-header only (internal routine, like
// cloudflare-snapshot); read needs an admin session or the secret.
// No snapshot yet = honest found:false, never invented agent activity.
const MANAGER_SNAPSHOT_PATH = "oddsvault-manager-snapshot.json";
async function managerHandler(req, res, mode) {
  res.setHeader("Cache-Control", "no-store");
  if (mode === "manager") {
    if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET" });
    if (rateLimited("admin-manager:" + clientKey(req), 30))
      return send(res, 429, { ok: false, error: "Too many requests" });
    if (!(await adminAuthed(req)))
      return send(res, 401, { ok: false, error: "Unauthorized" });
    const snap = await blobGet(MANAGER_SNAPSHOT_PATH).catch(() => null);
    if (!snap || !Array.isArray(snap.agents))
      return send(res, 200, { ok: true, found: false,
        note: "No Manager snapshot yet. The Manager has not posted agent activity — nothing is guessed here." });
    return send(res, 200, { ok: true, found: true, snapshot: snap });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "POST" });
  if (!secretHeaderOk(req)) return send(res, 401, { ok: false, error: "Unauthorized" });
  if (!storage.configured()) return send(res, 503, { ok: false, error: "Storage not configured" });
  const { raw, tooLarge } = await readBody(req).catch(() => ({ raw: "" }));
  if (tooLarge || Buffer.byteLength(raw || "") > 65536) return send(res, 413, { ok: false, error: "Too large (max 64KB)" });
  let j; try { j = JSON.parse(raw || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  if (!j || typeof j !== "object" || Array.isArray(j) || !Array.isArray(j.agents) || j.agents.length > 50)
    return send(res, 400, { ok: false, error: "Snapshot needs agents[] (max 50)" });
  for (const a of j.agents) {
    if (!a || typeof a !== "object" || Array.isArray(a)
        || !(typeof a.name === "string" && a.name.trim())
        && !(typeof a.id === "string" && a.id.trim())
        && !(typeof a.role === "string" && a.role.trim()))
      return send(res, 400, { ok: false, error: "Each agent needs a name, id or role" });
    if (a.status !== undefined && typeof a.status !== "string")
      return send(res, 400, { ok: false, error: "Agent status must be a string" });
    for (const k of ["workDoneToday", "workDone", "failures", "logLines", "logs"])
      if (a[k] !== undefined && !Array.isArray(a[k]) && typeof a[k] !== "number")
        return send(res, 400, { ok: false, error: "Agent " + k + " must be a list" });
  }
  const snap = clean(j, 0);
  if (!snap || !Array.isArray(snap.agents))
    return send(res, 400, { ok: false, error: "Snapshot failed sanitisation" });
  if (blobDown()) return send(res, 503, { ok: false, error: "Storage temporarily unavailable", storageUnavailable: true });
  snap.source = "manager-snapshot";
  snap.updatedAt = typeof snap.updatedAt === "string" ? snap.updatedAt
    : (typeof snap.generatedAt === "string" ? snap.generatedAt : new Date().toISOString());
  await blobPut(MANAGER_SNAPSHOT_PATH, snap);
  return send(res, 200, { ok: true, agents: snap.agents.length, updatedAt: snap.updatedAt });
}
async function adminRecordHandler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "GET" });
  if (rateLimited("admin-record:" + clientKey(req), 30))
    return send(res, 429, { ok: false, error: "Too many requests" });
  if (!(await adminAuthed(req)))
    return send(res, 401, { ok: false, error: "Unauthorized" });
  const cur = await blobGet(CUR);
  if (!cur) {
    const fb = fallbackDaily();
    if (fb) return send(res, 200, { ok: true, found: true, storageUnavailable: true,
      note: "Storage unavailable: showing today's public ladder from the dated fallback. Yesterday/record returns when storage does.",
      counts: adminCounts({ ...fb, yesterday: [] }), data: { ...fb, yesterday: [] } });
    return send(res, 200, { ok: true, found: false, storageUnavailable: blobDown() });
  }
  return send(res, 200, { ok: true, found: true, counts: adminCounts(cur), data: cur });
}
let dailyMem = { at: 0, body: null };
async function handler(req, res) {
  try { const u = new URL(req.url, "https://x"); const adm = u.searchParams.get("admin"); if (adm === "record") return adminRecordHandler(req, res); if (adm === "cloudflare-snapshot") return cloudflareSnapshotHandler(req, res); if (adm === "manager" || adm === "manager-snapshot") return managerHandler(req, res, adm); if (adm === "auth-status" || adm === "setup" || adm === "login" || adm === "logout") return adminAuthHandler(req, res, adm); if (u.searchParams.get("usage")) return usageHandler(req, res); const am = u.searchParams.get("assistant"); if (am) return assistantHandler(req, res, am); if (u.searchParams.get("seo")) return require("./_lib/seo")(req, res); } catch (_) {}
  if (rateLimited("daily:" + clientKey(req), req.method === "GET" ? 120 : 20))
    return send(res, 429, { ok: false, error: "Too many requests" });
  if (req.method === "GET") {
    // CDN-shared 60s + in-process memo/singleflight: 20k users = ~1 Blob
    // read per minute, not one per visitor. (Previously send() overwrote
    // the cache header with no-store, so every visitor hit Blob.)
    if (dailyMem.body && Date.now() - dailyMem.at < 60000)
      return send(res, 200, dailyMem.body, sharedCache(60, 300, 86400));
    const cur = await singleflight("daily-get", () => blobGet(CUR));
    const fb = fallbackDaily();
    const useFb = fb && (!cur || (fb.version || 0) > (cur.version || 0));
    if (cur === null && !useFb) return send(res, 200, { ok: true, configured: false, found: false });
    if (!cur && !useFb) return send(res, 200, { ok: true, configured: true, found: false,
      storageUnavailable: blobDown() });
    const body = { ok: true, configured: true, found: true,
      ...(useFb ? { fallback: true, storageUnavailable: true } : {}),
      data: publicDaily(useFb ? fb : cur) };
    dailyMem = { at: Date.now(), body };
    return send(res, 200, body, sharedCache(60, 300, 86400));
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "GET or POST" });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  const secret = process.env.DATA_ADMIN_SECRET || process.env.PUSH_ADMIN_SECRET || "";
  if (!secret || !secretEqual(req.headers["x-ov-admin"], secret))
    return send(res, 401, { ok: false, error: "Unauthorized" });
  if (!storage.configured()) return send(res, 503, { ok: false, error: "Storage not configured" });
  const { raw, tooLarge } = await readBody(req).catch(() => ({ raw: "" }));
  if (tooLarge) return send(res, 413, { ok: false, error: "Body too large (max 4400KB)." });
  let j; try { j = JSON.parse(raw || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  if (blobDown()) return send(res, 503, { ok: false, storageUnavailable: true,
    error: "Blob storage suspended: publish queued, public site serving dated fallback. Republish when storage returns." });
  const cur = await blobGet(CUR);
  if (j && j.rollback === true) {
    const prev = await blobGet(PREV);
    if (!prev) return send(res, 400, { ok: false, error: "No previous version to roll back to" });
    if (cur) await blobPut(PREV, cur);
    await blobPut(CUR, prev);
    dailyMem = { at: 0, body: null };
    return send(res, 200, { ok: true, rolledBackTo: prev.version, ladderDate: prev.ladderDate });
  }
  const err = validate(j);
  if (err) return send(res, 400, { ok: false, error: err });
  if (cur && j.version <= cur.version)
    return send(res, 409, { ok: false, error: "Version must increase", currentVersion: cur.version });
  const aoErr = appendOnlyError(cur, j);
  if (aoErr) return send(res, 409, { ok: false, error: aoErr });
  const payload = clean({ version: j.version, pool: j.pool, ladder: j.ladder, ladderDate: j.ladderDate,
    yesterday: j.yesterday, yesterdayDate: j.yesterdayDate, slips: j.slips || [] }, 0);
  if (!payload) return send(res, 400, { ok: false, error: "Payload failed sanitisation" });
  payload.publishedAt = new Date().toISOString();
  payload.sha256 = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  if (cur) await blobPut(PREV, cur);
  await blobPut(CUR, payload);
  dailyMem = { at: 0, body: null };
  let back = null;
  for (let i = 0; i < 4; i++) { back = await blobGet(CUR);
    if (back && back.version === payload.version) break;
    await new Promise((r) => setTimeout(r, 800)); }
  const readBack = !!(back && back.version === payload.version); // Blob is eventually consistent; manager verifies via GET
  return send(res, 200, { ok: true, version: payload.version, ladderDate: payload.ladderDate,
    pool: payload.pool.length, ladder: payload.ladder.length, sha256: payload.sha256, readBack });
}
module.exports = async (req, res) => {
  try { await handler(req, res); }
  catch (e) { noteBlobError(e); console.error("daily handler", e && e.message);
    if (!res.headersSent) send(res, blobDown() ? 503 : 500,
      { ok: false, storageUnavailable: blobDown(),
        error: blobDown() ? "Storage temporarily unavailable" : "Server error" }); }
};
module.exports.validate = validate;
module.exports.playableGateError = playableGateError;
module.exports.validate = validate;
module.exports.appendOnlyError = appendOnlyError;
module.exports.TEN_SLIP_TARGETS = TEN_SLIP_TARGETS;
module.exports.appendOnlyError = appendOnlyError;
module.exports.clean = clean;
module.exports.publicDaily = publicDaily;
module.exports.adminCounts = adminCounts;
