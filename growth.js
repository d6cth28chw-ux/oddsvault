/* OddsVault growth foundations — privacy-safe, no third-party tracking by default.
   - Captures utm params and ref from the landing URL into sessionStorage only (no cookies,
     no personal data, cleared when the tab closes).
   - ovShare(): share/copy links tagged with utm params + the user's local ref code.
   - ovTrack(): queues aggregate events in memory; sends ONLY if the owner sets
     window.OV_ANALYTICS_ENDPOINT (e.g. a first-party endpoint) — otherwise no network.
   - Cloudflare Web Analytics: set window.OV_CF_BEACON_TOKEN to enable the free
     cookieless beacon. Empty = disabled. */
(function () {
  "use strict";
  var SITE = "https://oddsvaultng.vercel.app/";
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function ss(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (e) { return null; } }

  // 1) Capture campaign source for this session only.
  try {
    var q = new URLSearchParams(location.search);
    var src = {};
    ["utm_source", "utm_medium", "utm_campaign", "ref"].forEach(function (k) {
      var v = q.get(k); if (v) src[k] = String(v).slice(0, 64);
    });
    if (Object.keys(src).length) ss("ov-src", JSON.stringify(src));
  } catch (e) {}

  // 2) Local referral code (random, not tied to identity; no reward promised).
  var refCode = ls("ov-ref");
  if (!refCode) {
    refCode = "ov" + Math.random().toString(36).slice(2, 8);
    ls("ov-ref", refCode);
  }

  function taggedUrl(base, medium) {
    var u = new URL(base || SITE, SITE);
    u.searchParams.set("utm_source", "share");
    u.searchParams.set("utm_medium", medium || "link");
    u.searchParams.set("utm_campaign", "user_share");
    u.searchParams.set("ref", refCode);
    return u.toString();
  }

  // 3) Share helper: native share sheet, fallback copy-to-clipboard.
  window.ovShare = function (title, text, base, medium) {
    var url = taggedUrl(base, medium);
    var payload = { title: title || "OddsVault", text: (text || "Researched slips, honest chances. 18+. Nothing is sure."), url: url };
    window.ovTrack("share_click", { medium: medium || "link" });
    if (navigator.share) return navigator.share(payload).then(function () { return "shared"; }).catch(function () { return "cancelled"; });
    if (navigator.clipboard && navigator.clipboard.writeText)
      return navigator.clipboard.writeText(payload.text + " " + url).then(function () { return "copied"; });
    return Promise.resolve(url);
  };
  window.ovRefLink = function (medium) { return taggedUrl(SITE, medium || "ref"); };
  window.ovSource = function () { try { return JSON.parse(ss("ov-src") || "{}"); } catch (e) { return {}; } };

  // 4) Aggregate event hook — no network unless owner configures an endpoint.
  var queue = [];
  window.ovTrack = function (event, props) {
    var item = { e: String(event).slice(0, 48), p: props || {}, src: window.ovSource(), t: Date.now() };
    queue.push(item); if (queue.length > 50) queue.shift();
    if (window.OV_ANALYTICS_ENDPOINT && navigator.sendBeacon) {
      try { navigator.sendBeacon(window.OV_ANALYTICS_ENDPOINT, JSON.stringify(item)); } catch (e) {}
    }
    return item;
  };
  window.ovEvents = function () { return queue.slice(); };

  // 5) Optional free cookieless analytics (Cloudflare Web Analytics).
  if (window.OV_CF_BEACON_TOKEN) {
    var s = document.createElement("script");
    s.defer = true;
    s.src = "https://static.cloudflareinsights.com/beacon.min.js";
    s.setAttribute("data-cf-beacon", JSON.stringify({ token: window.OV_CF_BEACON_TOKEN }));
    document.head.appendChild(s);
  }
})();
