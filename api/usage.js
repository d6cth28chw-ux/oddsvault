// Privacy-safe aggregate tool-usage counts (owner approved 2026-12-23).
// POST /api/usage {e:"builder_build"} -> increments today's (Africa/Lagos) count.
// GET  /api/usage (header x-ov-admin: $DATA_ADMIN_SECRET) -> counts, owner only.
// Stored: ONLY allowlisted event names + daily totals in private Blob.
// Never stored: IP, user-agent, cookies, codes, slip legs, search text, identity.
const { send, rateLimited, clientKey, secretEqual, originOk } = require("./_lib/bookie");
const PATH = "oddsvault-usage.json";
const EVENTS = new Set([
  "view_home","view_picks","view_matches","view_builder","view_bankers","view_tools",
  "view_convert","view_doctor","view_record","view_intelligence","view_guide",
  "view_live","view_myslips","view_search",
  "copy_code","copy_slip","builder_build","builder_chat","converter_run",
  "doctor_audit","generate_code","compare_bookies","save_slip","share_click",
  "share_image","add_leg",
  "add_leg","alert_pref","bankers_filter","bookie_switch","builder_followup","builder_lower_trust","builder_reset","builder_widen","clear_slip","compare_bookies","converter_cut_code","converter_use_cut","delete_saved_slip","doctor_audit","doctor_boost","doctor_make_safer","doctor_manual_leg","doctor_merge","doctor_open_code","doctor_optimise","doctor_remove_dead","doctor_safer_swap","doctor_split","doctor_undo","export_slip","favourite_league","favourite_team","generate_code","help_ask","help_open","install_app","install_dismiss","intel_filter","intel_lookup","live_refresh","live_sport_switch","load_bookie","load_saved_slip","mark_result","menu_open","notifications_off","notifications_on","onboarding_dismiss","paste_code","pull_refresh","record_csv","record_filter","remove_leg","search_open_fixture","search_use","share_click","sharp_check","theme_toggle","tool_calculator","tool_open","tool_rollover_sim","undo_delete_slip","use_as_my_slip"
]);
function lagosDay(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(d || new Date());
}
async function blobGet() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  const { get } = require("@vercel/blob");
  const r = await get(PATH, { access: "private", abortSignal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!r || r.statusCode !== 200 || !r.stream) return { days: {} };
  try { const j = JSON.parse(await new Response(r.stream).text()); return j && j.days ? j : { days: {} }; }
  catch (_) { return { days: {} }; }
}
async function blobPut(obj) {
  const { put } = require("@vercel/blob");
  await put(PATH, JSON.stringify(obj), { access: "private", contentType: "application/json",
    addRandomSuffix: false, allowOverwrite: true, abortSignal: AbortSignal.timeout(15000) });
}
async function readBody(req) {
  if (req.body !== undefined && req.body !== null && req.body !== "") {
    return typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  }
  const chunks = []; let size = 0;
  for await (const c of req) { const b = Buffer.from(c); size += b.length; if (size > 1024) return ""; chunks.push(b); }
  return Buffer.concat(chunks).toString("utf8");
}
async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (rateLimited("usage:" + clientKey(req), req.method === "GET" ? 30 : 120))
    return send(res, 429, { ok: false, error: "Too many requests" });
  if (req.method === "GET") {
    const secret = process.env.DATA_ADMIN_SECRET || process.env.PUSH_ADMIN_SECRET || "";
    if (!secret || !secretEqual(req.headers["x-ov-admin"], secret))
      return send(res, 401, { ok: false, error: "Unauthorized" });
    const data = await blobGet();
    if (!data) return send(res, 503, { ok: false, error: "Storage not configured" });
    return send(res, 200, { ok: true, today: lagosDay(), days: data.days, updatedAt: data.updatedAt || null });
  }
  if (req.method !== "POST") return send(res, 405, { ok: false, error: "GET or POST" });
  if (!originOk(req)) return send(res, 403, { ok: false, error: "Cross-origin requests are not allowed." });
  let j; try { j = JSON.parse((await readBody(req)) || "{}"); } catch (_) { return send(res, 400, { ok: false, error: "Bad JSON" }); }
  const e = j && typeof j.e === "string" ? j.e : "";
  if (!EVENTS.has(e)) return send(res, 400, { ok: false, error: "Unknown event" });
  const data = await blobGet();
  if (!data) return send(res, 503, { ok: false, error: "Storage not configured" });
  const day = lagosDay();
  data.days[day] = data.days[day] || {};
  data.days[day][e] = (data.days[day][e] || 0) + 1;
  const keys = Object.keys(data.days).sort();
  while (keys.length > 90) delete data.days[keys.shift()];
  data.updatedAt = new Date().toISOString();
  await blobPut(data);
  return send(res, 200, { ok: true });
}
module.exports = handler;
module.exports.EVENTS = EVENTS;
module.exports.lagosDay = lagosDay;
