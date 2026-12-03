// Keeps the app shell available offline. Recipes themselves always come from Supabase.
const CACHE = "tetradio-v18";
const PHOTOS = "tetradio-photos";
const SHELL = ["./", "index.html", "styles.css?v=18", "app.js?v=18", "config.js?v=18", "i18n.js?v=18", "manifest.webmanifest", "logo.png?v=18", "icons/icon-192.png", "icons/apple-touch-icon.png",
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js"];

self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== PHOTOS).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (url.hostname.endsWith("supabase.co")) {
    // Recipe photos: keep a copy (keyed without the temporary token) so they show offline.
    if (!url.pathname.startsWith("/storage/v1/object/sign/")) return;
    const key = url.origin + url.pathname;
    e.respondWith(
      fetch(e.request).then((res) => {
        if (res.ok || res.type === "opaque") { const copy = res.clone(); caches.open(PHOTOS).then((c) => c.put(key, copy)); }
        return res;
      }).catch(() => caches.match(key).then((r) => r || Response.error()))
    );
    return;
  }
  // Network first, so updates show up right away; cache when offline.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok && (url.origin === location.origin || url.hostname === "cdn.jsdelivr.net")) {
        const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
  );
});

// Phone notifications
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: "MyRecipes.gr", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "MyRecipes.gr", {
    body: d.body || "", icon: "icons/icon-192.png", badge: "icons/icon-192.png", data: { url: d.url || "./" }, tag: d.kind || "general",
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "./";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ("focus" in c) return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
