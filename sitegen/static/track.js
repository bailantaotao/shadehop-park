/* Anonymous usage counting, client side (docs/TRACKING.md; server: functions/api/track.js).
   Loaded on every page before the page scripts, so app.js / park.js / favs.js can call
   window.ShadeHopTrack(event, props).

   Attribution: when a visit arrives with utm_source (e.g. via a /go/<channel> link), the source
   and campaign are kept in sessionStorage - this visit only, gone when the tab closes - so a
   later navigate_click can be credited to the channel that brought the parent here. Nothing is
   stored across visits, and no identifier leaves the browser: the server hashes the connection
   address with a daily salt and stores only counts. */
(function () {
  "use strict";
  var KEY = "shadehop.attribution";
  var meta = document.querySelector('meta[name="shadehop-root"]');
  var root = meta ? meta.getAttribute("content") : "/";

  var arrived = false;  // this page itself was opened with utm_source (not just carried from earlier)
  function stored() {
    try { return JSON.parse(sessionStorage.getItem(KEY) || "{}"); } catch (e) { return {}; }
  }
  (function capture() {
    var q = new URLSearchParams(location.search);
    // The counter only keeps a-z 0-9 _ - (up to 40): fold anything else in, so "Threads" or
    // "ig.story" still counts instead of falling back to "direct".
    var norm = function (v) { return String(v || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40); };
    var source = norm(q.get("utm_source"));
    arrived = !!source;
    if (source) {
      try { sessionStorage.setItem(KEY, JSON.stringify({ source: source, campaign: norm(q.get("utm_campaign")) })); } catch (e) {}
    }
  })();

  window.ShadeHopTrack = function (event, props) {
    try {
      var a = stored();
      var body = { event: event, source: a.source || "", campaign: a.campaign || "" };
      if (props) for (var k in props) body[k] = props[k];
      var url = root + "api/track", text = JSON.stringify(body);
      if (navigator.sendBeacon) navigator.sendBeacon(url, new Blob([text], { type: "application/json" }));
      else fetch(url, { method: "POST", body: text, headers: { "content-type": "application/json" }, keepalive: true }).catch(function () {});
    } catch (e) { /* counting must never break the page */ }
  };

  // "導航" links carry data-nav="<park id>" (park page button, map popup button).
  document.addEventListener("click", function (e) {
    var a = e.target.closest("[data-nav]");
    if (a) window.ShadeHopTrack("navigate_click", { park_id: a.dataset.nav });
    // 詳情 and 評論 carry data-count="<event>" and the park they belong to.
    var b = e.target.closest("[data-count]");
    if (b) window.ShadeHopTrack(b.dataset.count, { park_id: b.dataset.countPark });
  });

  // Landing: home page and weekend page only, and only when this page was opened from somewhere - a
  // UTM-tagged link or another site (the referrer's host stands in as the source when there is no UTM).
  // Moving on inside the site (weekend page -> map) keeps the source for later events but is not a
  // second landing.
  if (location.pathname === "/" || /^\/weekend\/(index\.html)?$/.test(location.pathname)) {
    var a = arrived ? stored() : {}, source = a.source, campaign = a.campaign || "";
    if (!source && document.referrer) {
      try {
        var h = new URL(document.referrer).hostname;
        if (h && h !== location.hostname) source = h.replace(/^www\./, "");
      } catch (e) {}
    }
    if (source) window.ShadeHopTrack("landing", { source: source, campaign: campaign });
  }
})();
