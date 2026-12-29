# OddsVault — Vercel project

Identical OddsVault site (copied from `oddsvault-public/index.html`, dark in-app parity build)
plus zero-dependency Vercel serverless functions so live features work publicly:

| Route | What it does |
|---|---|
| `GET /api/fixtures` | SportyBet NG upcoming fixtures. `?sport=football|basketball|tennis|hockey|darts` (sportIds 1/2/5/4/22; winner markets 219 basketball/hockey, 186 tennis/darts, totals 18). `?date=YYYY-MM-DD` = that WAT day; `?days=N` (1-14) = next N WAT days. Uses upstream `timeline` + paced pagination (SportyBet throttles ~1 success/6s/IP), CDN-cached 900s + stale-while-revalidate, in-memory cache per warm instance. `partial:true` when some pages were rate-limited — never silently incomplete. Honest 429/502 otherwise. |
| `POST /api/code` | Mints a **real** booking code server-side for SportyBet or MSport. Body: `{bookmaker:"sportybet"\|"msport", selections:[{eventId,marketId,specifier,outcomeId}]}` (1–60, one per match, validated). Returns `code`, `shareUrl`, live `combinedOdds`, outcomes. Never fakes a code. |
| `GET /api/read-code?code=WY4CAN&bookmaker=sportybet` | Reads any SportyBet/MSport code into legs (teams, market, selection, current odds) so Slip Doctor audits unknown codes live. |
| `GET /api/crest?name=` | Live club-crest lookup (TheSportsDB, exact-name match only, CDN-cached 1 day); no match keeps the monogram. |

Front-end wiring (all with honest fallback to baked data / copy-slip):
- **Builder** custom slips: “Generate live code” button → real code panel with Copy + Load.
- **Slip Doctor**: unknown codes are read live and loaded for audit; “Generate live code for my slip” mints a code for the audited slip.
- **Matches**: date picker Today..+7/+14, fetches `/api/fixtures?days=15` once, live fixtures grouped by country/league sections (major leagues first), WAT kickoffs, 1X2 + more markets add-to-slip, odds-movement ▲▼ vs last-visit localStorage snapshot; researched free tips shown for the chosen day.
- **Per-match predictions (2026-12-22)**: every Matches card has an "Our prediction" panel derived from live markets returned by `/api/fixtures` (1X2, Double Chance, Draw No Bet, Over/Under 1.5/2.5/3.5, Both Teams To Score, team goals 0.5/1.5, clean sheet, win either half). Estimated chance = proportional devig (DC/DNB derived from 1X2). SAFEST-FIRST (2026-12-22 evening): main backing only if straight win ≥75%, Double Chance ≥85%, other market ≥82% at odds ≥1.10 (researched-pool pick must clear the same bar to be main, labelled researched); up to 3 extras from other families at ≥75%, ranked by estimated chance, tap-to-add, one pick per match. If nothing clears the bar: "No confident prediction — skip this match." Price-based picks are labelled as such; reasons use only price/market data, never invented form/injuries.
- **Routing**: hash per section (#home #matches #builder #bankers #tools #doctor #record #guide); refresh stays on section, back/forward + scroll restore. Last tab remembered if hash is stripped.

Other bookies (1xBet, Bet9ja, BetKing, Betway, Paripesa, 22Bet, Melbet, NairaBET, BangBet, BetWinner)
remain copy-slip only — no verified public code/odds API, never fake codes or stale prices.

- **Compare bookies** (Tools + each Today's-picks card): live SportyBet vs MSport prices for
  today's ladder picks, read back from both real booking codes (`/api/read-code`, MSport
  `bettableBetSlip` shape parsed server-side), per-leg + combined + ₦100 return, check time
  shown. Other bookies explained as copy-slip only in the UI.
- **Backing clarity**: every pick row shows full club names (wrap, no truncation), a bold
  plain "Backing: X to win / win or draw / Over 1.5 goals — 2+ goals" line, and a Why line
  (estimated chance, trust, risk in plain words; researched reason only if data has one).

## Deploy (team: mayorTeam)

**Recommended: GitHub import** (no Vercel token needed): push this folder's text files to a
GitHub repo, then Vercel dashboard → Add New → Project → import repo. Framework preset:
**Other**. Root directory: repo root (this folder). No build command, no output directory,
no env vars. Every later push auto-deploys.

**Alternative: CLI with token:**
```bash
cd oddsvault-vercel
npx vercel deploy --prod --token <VERCEL_TOKEN> --scope mayorTeam --yes
```


**Zip:** `oddsvault-vercel.zip` is provided for completeness, but Vercel dashboard does **not**
accept drag-drop zip deploys for projects with serverless functions reliably — prefer CLI token
or Git import. (Netlify Drop accepts zips; Vercel does not offer an equivalent.)

## Daily updates
**Immediate-replacement rule (owner Wed 2026-12-23 20:58 WAT, supersedes
the 20:46 once-daily no-replacement rule):** no wall of EXPIRED on
Home/Picks. The manager/agents replace a ladder code immediately when its
first game kicks off/expires (prepare at T-30 where possible): rebuild
that size from future games only, mint + read back a real code, publish
DATA via `/api/daily`. A same-day ladder replacement is allowed ONLY if
every previous ladder+slips code is preserved append-only in
`slips`/`yesterday` (cap 1000/day stays; enforced server-side in
`api/daily.js` `appendOnlyError`), so expired/settled slips stay in Track
Record — never delete/hide/rewrite a published slip. Replacement legs are
today-only, last kickoff 21:30 WAT; if no quality today-only games remain,
publish a next-day-dated ladder (clear weekday label, e.g. "Thu picks")
or a Builder CTA — never pad junk, never borrow tomorrow's legs into a
today-dated slip. Home/Picks hide kicked-off ladder tiles and show fresh/
next-day-dated picks or the Builder CTA; Record still shows expired/
settled. Odds drift/news/weak-leg before kickoff: replace only if the
code is dead/unloadable or SEV1 wrong/fake/privacy-corrupt (rollback/
correct + escalate); otherwise let it run and learn.
PUBLIC CAP 100 ODDS (owner 2026-12-24): thousand-odds slips scrapped from website/X/Builder; every public slip/ladder/Builder target/X reply max 100 odds (mint combined <=100), 30/50/100 lottery. Owner personal thousand-odds slips continue evolving PRIVATE only, never published. Daily display shows rollover; the picks
ladder 1.5/2/5/10/20/30/50/100 is built in the evening for the next date
and replaced intraday on expiry as above. Live code/fixtures need no
daily work. Nightly results update Record settlement.

### Daily odds ladder — Today's picks (1.5/2/5/10/20/30/50/100)
`LADDER_DATE` + `LADDER` in `index.html` (right after `SLIPS`) drive the Picks page,
the Home summary and Track Record entries. Built in the evening
prepare/publish for the next date, together with the new `POOL`, then
replaced size-by-size intraday on expiry (immediate-replacement rule
above; previous codes preserved in `slips`/`yesterday`):
1. Build one slip per target (1.5, 2, 5, 10, 20, 30, 50, 100 odds; 1.5/2 = safest, fewest legs, highest estimated chance for the target) from researched gate-passing
   legs only — one pick per match, diversified across slips, quality over quantity
   (if a target cannot be reached with quality legs, publish fewer/smaller and say why;
   never pad with weak games). Use live odds at build time, not stale baked odds.
2. Mint a real SportyBet code and MSport code per slip via `POST /api/code`, verify each
   SportyBet code reads back with the same leg count via `GET /api/read-code`.
3. Set `result:"pending"` and today's date. Move yesterday's LADDER+SLIPS+rollover into YESTERDAY with full legData (see Daily Record schema) — yesterday stays visible one extra day, never cleared at midnight.
4. Nightly settlement (02:00-03:00 WAT): settle every pending pick from verified scores,
   set `result:"won"` or `"lost"` plus `resultNote` naming the game that cut it, redeploy.
   Never delete or hide a losing pick — transparency is the product.

## Local test
```bash
node test-local.js   # live SportyBet/MSport calls; minted codes are real, no stake placed
```
Verified 2026-12-22: SportyBet code `MF128Z` and MSport code `B2E26YZ` minted for Ross County
home @1.10; read-code `WY4CAN` returned 36 legs; fixtures endpoint reached SportyBet
(rate-limited from the test VM at times — CDN cache + honest fallback handle this in production).

## Notes
- Unofficial SportyBet/MSport connection; may break if they change their system. Headers mimic
  the mobile web client (required — bare requests get WAF 403).
- Hobby plan is personal/non-commercial; 100GB transfer + 1M function calls/month free.
  Static page is ~71KB gzipped and CDN-cached, so reads scale; functions only fire on
  Generate/Doctor/fixtures actions and are rate-limited per IP in `api/_lib/bookie.js`.
- 18+. Research, not a guarantee.

## Logo & crests (2026-12-22 fix)
- Brand logo (green recoloured to brand blue #2f7bff), text-only snapshot: logo mark,
  full logo, favicon and apple-touch icon are embedded as data URIs in `index.html`/`404.html`;
  manifest icon is `icon.svg`. Share image: `og:image`/`twitter:image` point to
  `/og-image.png` (1200x630 PNG, source file `og-image.png` in this folder); since the
  GitHub push route is text-only, `api/og.js` serves those PNG bytes (base64) via a
  `vercel.json` rewrite, so WhatsApp/X previews render. `og-image.svg` is kept as source.
- Real club crests (TheSportsDB badge images, hotlinked with monogram fallback on error,
  lazy-loaded): baked map covers 65/69 clubs in today's researched pool
  (missing, monogram shown: Bandirmaspor, Queen of the South, Queens Park FC, Wydad Temara —
  no verified crest in source; note Queens Park FC ≠ Queens Park Rangers).
- `GET /api/crest?name=` looks up crests live for other teams (builder/live fixtures/Doctor),
  exact-name match only, CDN-cached 1 day; no match keeps the monogram, never a wrong crest.
- Crest images are club trademarks served by TheSportsDB; hotlinking can break if they
  change URLs (fallback covers it) and may need a licence review before commercial use.

<!-- deploy trigger 2026-12-22 -->

## Transparency labels (2026-12-22)
Every ladder card, daily slip and safest-picks row shows break-even chance
(1/combined odds), estimated chance and the difference in points. "Possible
value" is only claimed if the estimate beats break-even by a 10% safety margin
(est >= 1.10 x break-even); otherwise the card honestly says "No proven edge".
Estimated chance is derived from the bookmaker price with ~5% margin removed
per game — never present it as a separate proven model, and never invent a
consensus/reference price that was not checked. Track Record shows sample
size and estimated-vs-actual once picks settle; losers are never deleted.


## Safest-first rules (2026-12-22 evening)
Winning chances look low; do not let users lose money/trust. Honest position:
wins cannot be guaranteed and bookmaker margin makes long-run loss likely. Safest =
fewer legs, lower total odds, stricter thresholds, more skips, clear risk labels.
Never fake/inflate estimated chances.
- Matches: straight win ≥75%, Double Chance ≥85%, other market ≥82% @≥1.10; extras ≥75%.
- Safest picks: only ≥75% estimated chance (fallback top-5 labelled honestly if a filter has none).
- Ladder hierarchy: 1.5/2 odds = Safest/recommended, 5 = Safe, 10 = Balanced, 20 = Risky,
  30/50/100 = High risk/lottery, not recommended for protecting money. Daily routine keeps
  publishing all sizes but must keep these labels and big estimated-chance display.
  Note: at generation/replacement time, rebuilding a target from shortest-odds legs lowers estimated chance (margin per
  leg compounds); fewer legs raises it. Do not claim a safest-legs rebuild improves chance
  unless the maths (1/(combined x 1.05^legs)) actually does.
- Builder default: Safest strategy, 3 odds target, max 5 legs (one-time migration for
  saved state via safestV). Targets >10 warn; 100 labelled lottery; Builder/custom/chat target hard-capped at 100.
- Doctor: legs under 70% estimated chance flagged RISKY; "Make safer" removes them and
  shows chance/odds before→after, with Undo.
- Guide section 2 "Safest rules": fewer games = higher chance, 2-5 odds safest zone,
  skip no-prediction matches, small stake, never chase, no sure odds, bookmaker margin.

- Chance explainer (Picks + Guide safest section): odds->break-even table
  (1.25=80%, 1.5=67%, 2=50%, 3=33%, 5=20%, 10=10%, 100=1%), legs multiply
  (75% x9 games = ~7.5%), why 80% at 10 odds is impossible. Plain/reassuring/honest.
- Other sports Matches (basketball/tennis/hockey/darts): same fixtures-by-league/day,
  WAT, tap-add, prediction panel (winner >=75%, totals >=82%, extras >=75%, skip if
  unsure, price-based label) and real-code flow as football. Builder researched pool
  remains football-only and says so honestly.

## Full markets + sports + push + daily Record (2026-12-22 late)
- Matches sport tabs: football, basketball, tennis, darts, ice hockey,
  cricket, MMA, baseball, American football, handball, volleyball, table
  tennis, rugby, boxing, snooker, golf, badminton, futsal (api/fixtures
  SPORTS map, broad market sweep). Simulated SRL/virtual/eFootball filtered
  out. Empty/seasonal sports show honest no-fixtures state.
- More markets: lazy-loads ALL markets per match via /api/event-markets
  (SportyBet factsCenter/event; football ~276, basketball ~309, darts ~43
  markets on samples), grouped plain categories + market search, tap-add
  any, merged into fixture so prediction rescans every market/alt line for
  safest qualifying selection (thresholds unchanged; correct/exact/first/
  player-novelty shown, never predicted). CDN+memory cache per event.
- Catalogue: workspace/sportybet-model/SPORTYBET-CATALOGUE.md; model rules
  master prompt section 16. Daily procedure (section 17): ground every pick
  in timestamped structured tool/API outputs, output projection/P/fair
  odds/edge/drivers/freshness/uncertainty, refuse stale data, pre-register
  picks for CLV/calibration.
- Push notifications (PWA): sw.js + Notify me card (Home) + /api/push
  (config/subscribe/unsubscribe/send). Policy: only daily-ready and
  entered (won) alerts; cut/lost rejected server+SW. Sender protected by
  PUSH_ADMIN_SECRET header x-push-secret; types daily-ready|entered.
  Daily routine after publishing picks: POST /api/push?action=send
  {type:"daily-ready",body:"..."}; nightly after settlement, only if a
  pick entered: {type:"entered",body:"... entered ✅"}. Never send cut.
  Setup needed (Vercel dashboard): create free KV (Upstash) or Blob
  store and connect to project (sets KV_REST_API_URL/TOKEN or
  BLOB_READ_WRITE_TOKEN), set env VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
  VAPID_SUBJECT, PUSH_ADMIN_SECRET, redeploy. Until then subscribe returns
  honest setup-needed and client retries saved subscription on load.
  iPhone: Add to Home Screen first, open from icon, tap Notify me.
- Daily Record (REBUILT 2026-12-23): Record shows YESTERDAY +
  TODAY together, yesterday first. Yesterday stays one full extra day so
  users see results; NEVER clear Record at midnight / today-only (that hid
  yesterday's codes before results could be seen). Filters All/Yesterday/Today/Won/Lost/Pending with real
  counts; stats (tracked/settled/pending/won/lost/hit rate) are derived
  from leg statuses and follow the active filter; hit rate = won/(won+lost),
  void excluded. Every slip expands to all legs with kickoff (WAT), backing,
  published odds where verified, score and won/lost/pending/live/void tag;
  a lost slip names its killing leg. Legs auto-settle in-browser from
  /api/live final scores (exact eventId first, strict name+sport+kickoff
  match second; markets the score cannot determine stay 'verifying', never
  guessed). Nightly schema: YESTERDAY entries {title,code,kind,result,odds,
  note,killing?,legData} and SLIPS entries carry legData; compact leg =
  [eventId,home,away,league,market,sel,publishedOdds|null,kickoffMs,sport,
  marketId,specifier,finalScore|null,settledState|null]. Bake verified
  settled legs (finalScore+settled) nightly; move today's LADDER+SLIPS+
  rollover into YESTERDAY with full legData; archive the day before that
  internally (bet-log/ledger). Tests: node
  ~/workspace/goals/mayorodds-website/hidden_files/record-test.js
  (won/lost/pending/running/void/DNB/BTTS/basketball/unverifiable).

### Push setup status 2026-12-22 20:11 WAT
VAPID keypair + PUSH_ADMIN_SECRET generated locally, stored only in
`.push-secrets.local` (chmod 600, gitignored, never commit/report values).
Live `/api/push?action=config` still ready:false (no storage/env yet).
Vercel connector not connected. Remaining: in signed-in Vercel dashboard
(team mayorTeam, project oddsvault) create/connect free KV (Upstash) or
Blob storage, set Production env VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY/
VAPID_SUBJECT/PUSH_ADMIN_SECRET from .push-secrets.local, redeploy, verify
config ready:true, test subscribe + send rejects cut/lost, accepts
entered/daily-ready with x-push-secret.

## Statistical engine + calibration + consensus (2026-12-22 night)
- model.json (Elo+Dixon-Coles, 12 leagues/250 teams) at site root.
  Calibration/ledger/ROI are OWNER-ONLY internal (removed from public site
  2026-12-23): never publish calibration.json, performance ledger, CSV or
  segment analytics publicly. Matches prediction panel: Model chance vs Market chance +
  shadow model display only; model weight 0% in published picks (owner 2026-12-29), published chance 100% market/price-based.
  Record: simple same-day slips, won/lost, killing leg only.
- /api/consensus: Pinnacle sharp reference (public guest API, devigged,
  timestamped, exact match only). /api/snapshots: Blob odds snapshot store,
  POST x-push-secret from daily/nightly routines, GET movement history.
  Consensus >=3 books only (SportyBet+MSport+Pinnacle published picks).
  Bet9ja/1xBet/BetKing/Betway blocked in probe; free odds API needs an API key.
- Nightly: python3 ~/workspace/sportybet-model/engine/engine.py;
  ledger settle + ledger.py report; snapshot closing odds for CLV;
  publish model.json with site; calibration stays internal only. Daily: log every published
  leg in ledger BEFORE kickoff; snapshot opening odds.

## Bookie codes deep-check (2026-12-22 night)
- Real codes: SportyBet + MSport (orders/share), **Paripesa NG (partner 188) +
  22Bet NG (partner 151)** via 1x-family SaveCoupon/GetCoupon (`api/_lib/xfamily.js`):
  legs matched to the bookie's LineFeed by teams+kickoff, markets 1X2/DC/O-U/BTTS/
  team totals, code read back before showing; unmatched leg = honest copy-slip.
  Verified locally: Paripesa KHGHF, 22Bet VHGHF (Sporting home, read-back OK).
- Copy-only with per-game search terms + step guide: 1xBet (Cloudflare 403 from
  server egress), Melbet (403), BetWinner (NG partner ID unverified — wrong
  partner mints app-unreadable codes), Bet9ja/BetKing/Betway/NairaBET/BangBet
  (no official API; Betway minting login-gated; third-party converter APIs exist
  paid/key-gated — not integrated, no fake codes).
- No verified per-match search URL exists for copy bookies; UI copies the search
  term per leg instead of inventing links.

## 9/10 upgrade pack (2026-12-22)
- **Live scores** (`GET /api/live?sport=football|basketball|tennis|hockey|darts`): SportyBet `configurableLiveOrPrematchEvents` primary (exact sr:match ids, darts included), ESPN public scoreboard fallback on rate-limit, cached 45s, source labelled per score. Saved/published legs turn green/red/pending only where the score determines the market; corners/cards/halves say check bookie.
- **My Slips**: localStorage `ov-saved-slips` (max 50), save/delete/copy code/share slip image (Web Share files or PNG download), manual Auto/Entered/Cut/Pending + auto status from live scores.
- **Compare 4 bookies**: SportyBet/MSport/Paripesa/22Bet per-leg + combined + ₦100 return + real codes for ladder/builder/my slip; partial failures shown per bookie, never substituted prices. Paripesa/22Bet capped at 40 legs, football-only, marketId-whitelisted (corners/cards/handicaps rejected, never mapped to goals).
- **Install prompt** (beforeinstallprompt + iOS Add to Home Screen, dismiss remembered), **global search** (teams/leagues/markets/pages), **favourite teams/leagues + alerts** (push entered/daily only; price-drop alert local while app open), **first-visit onboarding** (3 steps, dismiss remembered).
- No animations; logo still; Record yesterday+today (see Daily Record above); notifications entered-only.

## Builder expanded markets + daily pool procedure (2026-12-22 late)

Builder bet types are no longer only 1X2/Double Chance. The Builder pool is:
researched POOL legs (1X2/DC, form-checked daily) PLUS safest-gated live
markets loaded in-browser from `/api/fixtures?days=7&sport=football`:
Goals Over/Under, Both Teams Score (GG/NG), Draw No Bet, Team Goals,
Clean Sheet, Win Either Half. Same safest-first bars as Matches predictions
(result 75%+, double chance 85%+, other markets 82%+, DNB unconditional win
75%+ with refund shown), estimated chance = devigged price, trust/risk from
that estimate, one pick per match, integer-total (push) lines excluded.
Corners/cards/player/exact markets are never Builder picks. Asian handicap (.5), result+goals combos and basketball handicap ARE Builder/ladder families under the mixed-market rule (below).

Code reliability (verified live 2026-12-22): SportyBet + MSport mint every
market above (goals+BTTS and DNB test codes minted/read back). Paripesa +
22Bet whitelist 1X2/DC/goals/team-goals/BTTS only; DNB/clean-sheet/
win-either-half honestly fall back to copy-slip there (422, no fake code).
The UI labels this per leg and in Slip settings.

Daily procedure: generate researched POOL/LADDER in the evening for the
next date as before (all markets scanned per match, safest qualifying
line, alt lines preferred); intraday, replace each ladder size
immediately on expiry from future today-only games (last kickoff 21:30
WAT), preserving every previous code in `slips`/`yesterday`, or publish
next-day-dated picks / Builder CTA if no quality games remain
(immediate-replacement rule above). The Builder pool may also refresh. The live
expanded Builder pool refreshes itself from fixtures, so no daily bake is
needed for it — but verify after each daily publish that Builder chips show
non-zero counts for goals/team-goals and that a goals-only build mints a real
code on the selected bookie before announcing.

## Early publish schedule (2026-12-22, immediate-replacement rule 2026-12-23 20:58)
Evening prepare + publish for the next date (clear weekday label, e.g.
"Thu picks"), daily-ready after verify; 00:15 settle/learn/verify.
Morning/hourly/15-minute checks replace kicked-off ladder sizes
immediately from future today-only games (last kickoff 21:30 WAT;
previous codes preserved in `slips`/`yesterday`), persist settlement and
refresh the Builder pool; if no quality today-only games remain they
publish next-day-dated picks or leave the Builder CTA — never an EXPIRED
wall on Home/Picks.

## Nightly 2026-12-23
Settled 22 Dec: rollover R7JFLF cut by Caernarfon 0-0 Haverfordwest (Over 2 lost,
6/7 legs won). Five long-odds slips still running.
22 Dec ladder legs were 23-28 Dec, still pending internally; Record cleared to
23 Dec. Published Wed 23 Dec ladder (all same-day legs, football/basketball/darts):
1.5 SDAWEV, 2 HFE4B7, 5 YEHHDQ, 10 G9F9RX, 20 G5SG9E, 30 ZV8X48, 50 X62Z7C,
100 M26SZK (+ MSport codes in LADDER), each minted + read-back verified.
Long-odds slips A ZF6DK7 / B L2JL6J (44 legs each, ~12.6k/13.4k odds).
Rollover restart Day 1 later today; site shows no rollover code until then. Pool 48 legs, presets rebuilt, ledger
pre-registered (66 published, 0 settled in ledger), 36 odds snapshots stored,
engine refit (data to 21 Dec, current-season refresh bug fixed).

## PRIVACY
Never publish personal stake amounts, account balances, daily caps, routine times, or personal potential returns anywhere public (site, this repo, share text/images, notifications). Generic calculator examples use the site-wide default stake of ₦100 (Builder/Doctor/Tools defaults and "₦100 returns" potential-return displays) — a generic user default, never the owner's personal stake. Public slip titles stay generic. Personal thousand-odds slips/codes never appear public (cap 100, owner 2026-12-24).


## Mixed-market safest slips + Builder (owner 2026-12-23)
Standing rule (master prompt section 25): every slip combines different
markets chosen safest per match; scan many SportyBet markets (1X2, Double
Chance, Over/Under alt lines, BTTS, team totals, clean sheet, Asian handicap
.5, result+goals combos, winner/totals/handicap other sports; DNB only
unconditional). Corners/cards/player/correct-score/first-scorer/exact-margin
never public. Optimize TRUE slip chance (product of Shin-devigged leg
chances) at target odds: margin compounds per leg, fewer mid-odds legs often
beat many tiny-odds legs. Leg floors scale with target (1.5/2 ~70%+, 5 ~62%+,
10 ~58%+, 20 ~55%+, 30 ~53%+, 50 ~52%+, 100 ~50%+). 100 odds can never be
safe (break-even 1%); 30/50/100 stay lottery-labelled. Builder Safest =
same mixedOptimize() in index.html. Record settles AH/combo/basketball
handicap from final scores.
Rebuilt Wed 23 Dec ladder (SportyBet codes minted+read-back; MSport only
where it carries the markets, else copy-slip — never fake):
- 1.5 odds UEFW92 (2 legs, 1.4 combined, est 68.76% vs old 64.3% SDAWEV)
- 2.0 odds PKVF14 (2 legs, 1.89 combined, est 50.67% vs old 44.5% HFE4B7)
- 5.0 odds V8LWWR (5 legs, 4.8 combined, est 18.12% vs old 13.3% YEHHDQ)
- 10.0 odds N7Z3ZT (6 legs, 9.71 combined, est 8.21% vs old 5.2% G9F9RX)
- 20.0 odds X16L4N (8 legs, 19.29 combined, est 3.76% vs old 2.0% G5SG9E)
- 30.0 odds X6313Q (9 legs, 29.98 combined, est 2.34% vs old 1.2% ZV8X48)
- 50.0 odds S12V5V (10 legs, 48.78 combined, est 1.34% vs old 0.63% X62Z7C)
- 100.0 odds QE0F4P (11 legs, 92.76 combined, est 0.61% vs old 0.25% M26SZK)

## Intelligence section (2026-12-23)
New `#intelligence` tab (Explore menu + footer + search): honest coverage
tracker (38 leagues, 68,207 matches, 1,072 team profiles, 61.9% half-time
coverage, source football-data.co.uk, 2021-07-01 to 2026-12-21), searchable
league scoring profiles with High/Low/BTTS/Draw ranking, team form lookup
(last 5/10, oldest-to-newest), H2H explanation (weak context, public lookup
not yet built), model honesty (market beat model in 23,736-match walk-forward
backtest; strict value gate -15.5% ROI; no edge claimed), NO BET rules,
reliability grades, and expanding-not-finished progress phases.
Data: compact `intelligence.json` (~148KB, ~54KB gzipped) generated from
`~/workspace/oddsvault-intelligence/{league_profiles,team_profiles,coverage}.json`,
lazy-fetched only when the tab opens. Regenerate it whenever the intelligence
DB rebuilds, keeping counts in the page text in sync. Privacy/defaults
unchanged: generic ₦100 defaults, safest/mixed Builder untouched.


## OddsVault Assistant (2026-12-24)
Chat is a grounded retrieval assistant, not an open LLM: platform knowledge
(curated docs + `api/_lib/assistant-knowledge.json`, regenerated by
`node scripts/sync-assistant-knowledge.js` before every publish) plus sports
knowledge, answered server-side via `POST /api/daily?assistant=1` with live
data from `/api/daily`, `/api/fixtures`, `/api/live`. Intent detection,
follow-up context, multi-question, misspellings, navigation actions, typing
indicator, copy/timestamps, dynamic suggestions, local fallback offline.
Admin: `GET /api/daily?assistant=status` and `POST /api/daily?assistant=sync`
(x-ov-admin) — knowledge version/docs, aggregate intent/unanswered counts
only (never message text/identity), live-page re-sync into private Blob.
No LLM API key exists; optional `OV_LLM_API_KEY` hook is documented in
`api/_lib/assistant.js` and stays off until owner adds a key server-side.

### Assistant five upgrades (2026-12-24, build 20261225t)
1. **RAG:** curated platform/sports docs + chunked website docs, hybrid
   BM25 + deterministic 256-dimension hashed-vector cosine retrieval.
   Free/local; not a paid embedding service and not an open LLM.
2. **Auto-sync:** Vercel `buildCommand` runs
   `node scripts/sync-assistant-knowledge.js` on deployment; Vercel Cron
   daily 03:15 UTC calls `GET /api/daily?assistant=cron-sync`; admin can
   sync manually. Cron requires `CRON_SECRET` in Vercel (or it is rejected);
   runtime sync stores chunks/history/errors in private Blob and answers
   actually read those Blob chunks.
3. **Admin intelligence dashboard:** `/admin-assistant.html` (noindex,
   secret entered per tab, never stored) shows knowledge/sync status,
   intents/topics, unanswered rate, redacted unanswered samples, feedback
   and daily activity from protected `?assistant=status`.
4. **Conversation memory:** topic/entities/history persist in browser
   `sessionStorage` for the tab session, restore after reload, follow-ups
   resolve server-side, Clear deletes memory. No server user profile.
5. **Live data:** codes/chance/break-even, least-risk pool, today/yesterday
   record, fixtures and live scores from OddsVault APIs with WAT checked
   time; failures admit unavailable instead of inventing data.
Feedback buttons store aggregate helpful/not-helpful only. Unanswered
samples are redacted (codes/links/emails/long numbers removed) for admin
review; chat never auto-trains the assistant.
