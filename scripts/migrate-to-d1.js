// Seed Cloudflare D1 with the current public daily payload.
// Run AFTER OV_D1_ACCOUNT_ID / OV_D1_DATABASE_ID / OV_D1_API_TOKEN are
// set in the shell env (values from Secure Vault, never committed):
//   node scripts/migrate-to-d1.js
// Idempotent: only writes when D1 has no daily doc or a lower version.
// Admin account + push subs cannot migrate (trapped in suspended
// Blob): owner re-runs admin setup (scripts/arm-admin-setup.js) and
// re-taps notifications Allow (1 subscriber = owner).
const storage = require("../api/_lib/storage");

(async () => {
  if (!storage.d1Configured()) {
    console.error("OV_D1_ACCOUNT_ID / OV_D1_DATABASE_ID / OV_D1_API_TOKEN not set. Stop.");
    process.exit(2);
  }
  if (!(await storage.healthy())) {
    console.error("D1 probe failed. Check token scope (Account > D1 > Edit) and IDs. Stop.");
    process.exit(2);
  }
  const fallback = require("../api/_lib/fallback-daily.json");
  const seed = fallback && fallback.data;
  if (!seed || !seed.version) { console.error("No fallback payload to seed."); process.exit(2); }
  const cur = await storage.getDoc("oddsvault-daily.json");
  if (cur && (cur.version || 0) >= seed.version) {
    console.log("D1 daily already at version", cur.version, "- no write.");
  } else {
    await storage.putDoc("oddsvault-daily.json", seed);
    const back = await storage.getDoc("oddsvault-daily.json");
    if (!back || back.version !== seed.version) {
      console.error("Read-back mismatch after seed. Do not deploy."); process.exit(1);
    }
    console.log("Seeded D1 daily version", seed.version,
      "ladder", (seed.ladder || []).length, "pool", (seed.pool || []).length);
  }
  console.log("Next: set OV_D1_* + OV_ADMIN_SETUP_* in Vercel env, deploy with owner tap,");
  console.log("verify /api/daily (fallback:false), auth-status setupOpen, moderator PASS,");
  console.log("owner completes admin setup, re-taps notifications, test push, re-enable watcher.");
})().catch((e) => { console.error("Migration failed:", e.message); process.exit(1); });
