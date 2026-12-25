// OddsVault service worker v20261225b: web push + network-first pages (never stale picks).
self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil((async()=>{const ks=await caches.keys();await Promise.all(ks.map(k=>caches.delete(k)));await self.clients.claim();})()); });
self.addEventListener("fetch", (e) => { if (e.request.mode === "navigate") { e.respondWith(fetch(e.request, {cache:"no-store"}).catch(()=>caches.match(e.request))); } });
self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) { data = { body: e.data ? e.data.text() : "" }; }
  // Policy (owner 2026-12-25): daily-ready, goal (in today's slip
  // games) and slip-won celebrations only. Never lost. Require an
  // explicit allowed type - untyped pushes are dropped.
  if (data.type !== "daily-ready" && data.type !== "goal" && data.type !== "slip-won" && data.type !== "entered") return;
  const title = String(data.title || "OddsVault").slice(0, 80);
  const url = (typeof data.url === "string" && /^\/(?!\/)/.test(data.url)) ? data.url : "/#picks";
  // Team crest icon/image for goal pushes: only verified crest hosts
  // (TheSportsDB/ESPN, same allowlist as /api/crest); else site icon.
  // iOS web push may ignore custom icon/image and show the app icon.
  let crest = null;
  try {
    const u = new URL(String(data.icon || ""));
    const h = u.hostname.toLowerCase();
    if (u.protocol === "https:" && (h === "thesportsdb.com" || h.endsWith(".thesportsdb.com") ||
        h === "espncdn.com" || h.endsWith(".espncdn.com"))) crest = u.href;
  } catch (_) {}
  e.waitUntil(self.registration.showNotification(title, {
    body: String(data.body || "Today's picks are ready.").slice(0, 200),
    icon: crest || "/icon.svg",
    ...(crest ? { image: crest } : {}),
    badge: "/icon.svg",
    tag: String(data.tag || "oddsvault").slice(0, 64),
    data: { url: url },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/#picks";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ("focus" in c) { c.navigate(url); return c.focus(); } }
    return clients.openWindow(url);
  }));
});
