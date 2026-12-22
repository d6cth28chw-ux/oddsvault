// OddsVault service worker: web push (daily picks ready + entered/won only).
self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener("push", (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) { data = { body: e.data ? e.data.text() : "" }; }
  // Owner rule: only daily-ready and entered (won) alerts. Never cut/lost.
  if (data.type && data.type !== "daily-ready" && data.type !== "entered") return;
  const title = data.title || "OddsVault";
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || "Today's picks are ready.",
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag: data.tag || "oddsvault",
    data: { url: data.url || "/#picks" },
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
