// Generate a fresh one-time admin setup code (D1 re-setup).
// Prints the code ONCE for the owner (chat) and the env values to set
// in Vercel (Production+Preview). Only the salted hash goes in env;
// the code itself is never stored. Window: 24 hours. Setup disables
// permanently once an account exists; remove OV_ADMIN_SETUP_* after.
const crypto = require("crypto");
const code = crypto.randomBytes(6).toString("hex").toUpperCase(); // 12 hex chars
const salt = crypto.randomBytes(16).toString("hex");
const hash = crypto.createHash("sha256").update(salt + ":" + code).digest("hex");
const expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
console.log("OWNER SETUP CODE (give to owner only, once):", code);
console.log("Set in Vercel env (Production + Preview), then redeploy:");
console.log("OV_ADMIN_SETUP_SALT=" + salt);
console.log("OV_ADMIN_SETUP_HASH=" + hash);
console.log("OV_ADMIN_SETUP_EXPIRES=" + expires);
