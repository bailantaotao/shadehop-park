/* Service worker: lets phones install the map to the home screen and reopen it offline.
   Pages and data are network-first (always the latest when online; the last copy when offline).
   Versioned static files are cache-first, then refreshed. Weather and other sites are never cached here. */
var VERSION = "__VERSION__";
var CACHE = "shadehop-" + VERSION;

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.add("./"); })
    .catch(function () { /* offline install: cache as pages are visited */ }));
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf("shadehop-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function networkFirst(req) {
  return fetch(req).then(function (res) {
    if (res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
    return res;
  }).catch(function () {
    return caches.match(req, { ignoreSearch: req.mode === "navigate" }).then(function (hit) { return hit || caches.match("./"); });
  });
}

// Right after a deploy an edge can answer a new versioned address with the old file. So every copy is
// checked with the server ("no-cache": a 304 when unchanged), and a cached one is refreshed in the
// background: a wrong copy lasts one visit, not until the next deploy. Vendored files never change.
function cacheFirst(e, req, vendored) {
  var refresh = function () {
    return fetch(req, vendored ? {} : { cache: "no-cache" }).then(function (res) {
      if (!res.ok) return res;
      var copy = res.clone();
      return caches.open(CACHE).then(function (c) { return c.put(req, copy); }).catch(function () {}).then(function () { return res; });
    });
  };
  return caches.match(req).then(function (hit) {
    if (!hit) return refresh();
    if (!vendored) e.waitUntil(refresh().catch(function () { /* offline */ }));
    return hit;
  });
}

self.addEventListener("fetch", function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;  // map tiles, Google, etc.
  if (/\/api\/(weather|radar|air)$/.test(url.pathname)) return;                     // always live
  if (/\/(api\/)?admin(\/|$)/.test(url.pathname)) return;                     // behind Cloudflare Access; never cached
  if (url.pathname.indexOf("/static/") >= 0) { e.respondWith(cacheFirst(e, req, url.pathname.indexOf("/static/vendor/") >= 0)); return; }
  e.respondWith(networkFirst(req));
});
