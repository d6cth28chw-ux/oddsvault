// Deployment-time knowledge sync: extracts section/heading/button text from
// the shipped pages into api/_lib/assistant-knowledge.json so the assistant
// stays in step with the site. Run before every publish:
//   node scripts/sync-assistant-knowledge.js
// Admin runtime sync (POST /api/daily?assistant=sync) does the same against
// the live site into private Blob between deploys.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const root = path.join(__dirname, "..");
const pages = ["index.html", "sportybet-code-converter.html", "slip-doctor.html",
  "safest-accumulator-nigeria.html", "odds-to-chance-calculator.html"];
const strip = (s) => s.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
const docs = [];
for (const page of pages) {
  const file = path.join(root, page);
  if (!fs.existsSync(file)) continue;
  const html = fs.readFileSync(file, "utf8");
  const heads = [...html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)].map((m) => strip(m[1])).filter((t) => t.length > 3 && t.length < 120);
  const title = strip((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || page);
  const desc = strip((html.match(/<meta name="description" content="([^"]*)"/i) || [])[1] || "");
  docs.push({ id: page.replace(/\.html$/, ""), title, keys: (title + " " + heads.join(" ")).slice(0, 400),
    text: (desc || heads.join(". ")).slice(0, 600), route: "guide" });
  heads.slice(0, 12).forEach((h, i) => docs.push({ id: page + "#h" + i, title: h, keys: h, text: h + " — see " + title + " on OddsVault.", route: "guide" }));
}
let build = "unknown";
try { build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8")).build; } catch (_) {}
const payload = { version: build, generatedAt: new Date().toISOString(), docs,
  hash: crypto.createHash("sha256").update(JSON.stringify(docs)).digest("hex").slice(0, 16) };
fs.writeFileSync(path.join(root, "api/_lib/assistant-knowledge.json"), JSON.stringify(payload, null, 1));
console.log("assistant knowledge synced:", docs.length, "docs, build", build, "hash", payload.hash);
