const CACHE = "byt-hawa-store-v1";
const CORE = ["/", "/index.html", "/index.webmanifest", "/icons/store-192.png", "/icons/store-512.png"];
self.addEventListener("install", function (e) {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(CORE).catch(function () {}); }));
});
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  if (u.pathname.indexOf("/admin") === 0) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(function (r) {
      var cp = r.clone();
      caches.open(CACHE).then(function (c) { c.put(req, cp); });
      return r;
    }).catch(function () {
      return caches.match(req).then(function (m) { return m || caches.match("/index.html"); });
    }));
    return;
  }
  if (/\.(png|jpg|jpeg|webp|svg|ico|css|js|webmanifest)$/.test(u.pathname)) {
    e.respondWith(caches.match(req).then(function (m) {
      return m || fetch(req).then(function (r) {
        var cp = r.clone();
        caches.open(CACHE).then(function (c) { c.put(req, cp); });
        return r;
      });
    }));
  }
});
