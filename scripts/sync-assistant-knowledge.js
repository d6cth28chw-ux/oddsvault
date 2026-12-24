// Deployment-time RAG knowledge sync. Vercel buildCommand runs this before
// every deployment, extracting chunked section docs from shipped pages into
// api/_lib/assistant-knowledge.json. Scheduled/admin runtime sync in
// api/daily.js refreshes the same chunks from the live site into Blob.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { extractDocsFromHtml } = require("../api/_lib/assistant");
const root = path.join(__dirname, "..");
const pages = [
  ["index.html", "home"],
  ["sportybet-code-converter.html", "convert"],
  ["slip-doctor.html", "doctor"],
  ["safest-accumulator-nigeria.html", "picks"],
  ["odds-to-chance-calculator.html", "tools"],
];
const docs = [], errors = [];
for (const [page, route] of pages) {
  const file = path.join(root, page);
  if (!fs.existsSync(file)) { errors.push(page + ": missing"); continue; }
  try {
    const html = fs.readFileSync(file, "utf8");
    docs.push(...extractDocsFromHtml(html, page.replace(/\.html$/, ""), route));
  } catch (e) { errors.push(page + ": " + e.message); }
}
let build = "unknown";
try { build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8")).build; } catch (_) {}
const payload = {
  version: build,
  generatedAt: new Date().toISOString(),
  syncType: "deployment",
  docs,
  errors,
  hash: crypto.createHash("sha256").update(JSON.stringify(docs)).digest("hex").slice(0, 16),
};
fs.writeFileSync(path.join(root, "api/_lib/assistant-knowledge.json"), JSON.stringify(payload, null, 1));
console.log("assistant knowledge synced:", docs.length, "docs, build", build, "hash", payload.hash, "errors", errors.length);
if (!docs.length) process.exit(1);
