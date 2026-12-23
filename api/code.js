// POST /api/code — mint a real booking code server-side (browser CORS blocks this client-side).
// Body: { bookmaker: "sportybet"|"msport", selections: [{eventId, marketId, specifier, outcomeId}] }
// Returns the bookmaker's real shareCode/shareURL + live outcomes. Never fabricates a code:
// any upstream failure is an honest error and the front-end falls back to copy-slip.
const { send, bookieFetch, isRateLimitPayload, rateLimited, clientKey, HOSTS, safeShareUrl, isJsonRequest, originOk, bodyTooLarge, singleflight, capture, cacheSet } = require("./_lib/bookie");
const crypto = require("crypto");
const { X_FAMILY, mintXFamily } = require("./_lib/xfamily");

function validSelection(s) {
  return (
    s && typeof s === "object" && !Array.isArray(s) &&
    typeof s.eventId === "string" && /^sr:(match|event):\d{1,20}$/.test(s.eventId) &&
    (typeof s.marketId === "string" || typeof s.marketId === "number") && /^\d{1,10}$/.test(String(s.marketId)) &&
    (typeof s.outcomeId === "string" || typeof s.outcomeId === "number") && /^[\w.]{1,32}$/.test(String(s.outcomeId)) &&
    (s.specifier == null || s.specifier === "" ||
      (typeof s.specifier === "string" && s.specifier.length <= 80 && /^[\w .:=|+\/-]+$/.test(s.specifier)))
  );
}

async function mintHandler(req, res) {
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "POST only" });
  if (!isJsonRequest(req)) return send(res, 415, { ok: false, error: "Content-Type must be application/json." });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  if (bodyTooLarge(req, 65536)) return send(res, 413, { ok: false, error: "Request too large." });
  if (rateLimited("code:" + clientKey(req), 20)) {
    return send(res, 429, { ok: false, error: "Too many code requests — wait a minute and try again." });
  }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { ok: false, error: "JSON body required." });

  const bookmaker = String(body.bookmaker || "sportybet").toLowerCase();
  if (Object.hasOwn(X_FAMILY, bookmaker)) {
    // 1x-family: legs matched to the bookie's own feed, code minted + read back.
    try {
      const out = await mintXFamily(bookmaker, body.legs);
      const { status, ...rest } = out;
      return send(res, out.ok ? 200 : status || 502, rest);
    } catch {
      return send(res, 502, { ok: false, error: "Could not reach the bookmaker code service. Copy the slip instead — no fake code." });
    }
  }
  if (!Object.hasOwn(HOSTS, bookmaker)) {
    return send(res, 400, { ok: false, error: "Real codes are available for SportyBet, MSport, Paripesa and 22Bet. Other bookies use copy-slip." });
  }
  const selections = body.selections;
  if (!Array.isArray(selections) || selections.length < 1 || selections.length > 60) {
    return send(res, 400, { ok: false, error: "Send 1–60 selections." });
  }
  if (!selections.every(validSelection)) {
    return send(res, 400, { ok: false, error: "Each selection needs eventId (sr:match:…), numeric marketId and outcomeId." });
  }
  const seen = new Set();
  for (const s of selections) {
    if (seen.has(s.eventId)) return send(res, 400, { ok: false, error: "One selection per match — duplicate event " + s.eventId });
    seen.add(s.eventId);
  }
  const payload = {
    selections: selections.map((s) => ({
      eventId: s.eventId,
      marketId: String(s.marketId),
      specifier: s.specifier ?? null,
      outcomeId: String(s.outcomeId),
    })),
  };

  try {
    const { status, json } = await bookieFetch(bookmaker, "/api/ng/orders/share", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!json) {
      return send(res, 502, { ok: false, error: "Bookmaker code service unavailable right now. Copy the slip instead — no fake code.", upstreamStatus: status });
    }
    if (isRateLimitPayload(json)) {
      return send(res, 429, { ok: false, error: "Bookmaker is rate-limiting code requests. Wait a moment, or copy the slip." });
    }
    const data = json.data || {};
    const unavailable = Array.isArray(data.unavailableOutcomes) ? data.unavailableOutcomes.slice(0, 60) : [];
    const code = typeof data.shareCode === "string" && /^[A-Za-z0-9-]{3,32}$/.test(data.shareCode) ? data.shareCode : null;
    if (code && unavailable.length) {
      // A leg dropped out: the minted code is NOT the slip the user built.
      // Refuse to present it as ok (one UI path ignores `unavailable`).
      return send(res, 200, {
        ok: false, partial: true, bookmaker,
        warning: "Some legs are unavailable at this bookie right now, so no code was issued for the full slip.",
        error: "A leg is unavailable at this bookie right now. Copy the slip instead — no partial code.",
        unavailable,
      });
    }
    if (!code) {
      return send(res, 502, {
        ok: false,
        error: "Bookmaker did not return a code (a leg may be unavailable or already kicked off). Copy the slip instead.",
        unavailable: unavailable.length ? unavailable : undefined,
      });
    }
    const outcomes = (data.outcomes || []).map((o) => ({
      eventId: o.eventId,
      home: o.homeTeamName || null,
      away: o.awayTeamName || null,
      kickoff: o.estimateStartTime || null,
      markets: (o.markets || []).map((m) => ({
        id: m.id, desc: m.desc, specifier: m.specifier || null,
        outcomes: (m.outcomes || []).map((x) => ({ id: x.id, desc: x.desc, odds: x.odds ? Number(x.odds) : null })),
      })),
    }));
    let combinedOdds = null;
    const prices = selections.map((s) => {
      const o = outcomes.find((x) => x.eventId === s.eventId);
      const m = (o?.markets || []).find((m) => String(m.id) === String(s.marketId) && (m.specifier ?? null) === (s.specifier ?? null));
      const oc = (m?.outcomes || []).find((x) => String(x.id) === String(s.outcomeId));
      return oc?.odds || null;
    });
    if (prices.every(Boolean)) combinedOdds = prices.reduce((a, b) => a * b, 1);
    // MSport mint returns only a code (no outcomes) — read it back for live odds.
    if (combinedOdds === null) {
      try {
        const back = await bookieFetch(bookmaker, "/api/ng/orders/share/" + encodeURIComponent(code));
        const slip = back.json?.data?.bettableBetSlip || [];
        const oddsList = slip.map((b) => (b.outcome?.odds ? Number(b.outcome.odds) : null));
        if (oddsList.length === selections.length && oddsList.every(Boolean)) {
          combinedOdds = oddsList.reduce((a, b) => a * b, 1);
        }
      } catch { /* code is still real; combined odds simply unknown */ }
    }

    return send(res, 200, {
      ok: true,
      bookmaker,
      code,
      shareUrl: safeShareUrl(data.shareURL, bookmaker, code),
      deadline: data.deadline || null,
      combinedOdds,
      legs: selections.length,
      outcomes,
      unavailable: [],
      note: "Odds at booking time; they may move before you load the code. Code dies at first kickoff.",
    });
  } catch (err) {
    return send(res, 502, { ok: false, error: "Could not reach the bookmaker code service. Copy the slip instead — no fake code." });
  }
}
// Shared mint cache: a booking code is a share code, not personal — the
// identical slip minted by many users within 2 minutes reuses ONE upstream
// mint (singleflight + memo). Only ok:true results are reused; failures
// always retry upstream. Odds note already warns prices may move.
const mintMem = new Map();
async function handler(req, res) {
  if (req.method !== "POST" || !isJsonRequest(req) || !originOk(req) || bodyTooLarge(req, 65536))
    return mintHandler(req, res);
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== "object" || Array.isArray(body)) return mintHandler(req, res);
  const bookmaker = String(body.bookmaker || "sportybet").toLowerCase();
  let key = null;
  if (Array.isArray(body.selections) && body.selections.length >= 1 && body.selections.length <= 60 &&
      body.selections.every(validSelection)) {
    const norm = body.selections.map((s) => [s.eventId, String(s.marketId), s.specifier ?? "", String(s.outcomeId)].join(":")).sort().join("|");
    key = "mint:" + bookmaker + ":" + crypto.createHash("sha256").update(norm).digest("hex");
  } else if (Object.hasOwn(X_FAMILY, bookmaker) && Array.isArray(body.legs) && body.legs.length >= 1 && body.legs.length <= 60) {
    key = "mint:" + bookmaker + ":" + crypto.createHash("sha256").update(JSON.stringify(body.legs)).digest("hex");
  }
  if (!key) return mintHandler(req, res);
  const hit = mintMem.get(key);
  if (hit && Date.now() - hit.at < 120000) return send(res, 200, { ...hit.body, cached: true });
  const out = await singleflight(key, () => capture(mintHandler, req));
  if (out.status === 200 && out.body && out.body.ok)
    cacheSet(mintMem, key, { at: Date.now(), body: out.body }, 200);
  return send(res, out.status, out.body);
}
module.exports = handler;
module.exports.validSelection = validSelection;
