/* Car parks added on the admin page, merged into parks as the page loads (no data rebuild needed).
   window.ShadeHopLots.ready(root) -> Promise of the lots (never rejects; [] when unavailable)
   window.ShadeHopLots.near(lots, here, existing) -> park-shaped parking items within RADIUS_M of
     here ({lat, lng}), nearest first, leaving out any lot within DUP_M of one the park already lists.
   A full data build matches the same lots from the outline (pipeline.build_data); afterwards they
   are in the park's own list and the DUP_M rule keeps them from showing twice. */
(function () {
  "use strict";
  var RADIUS_M = 800, DUP_M = 30, promise = null;
  function metres(a, b) {
    var r = 6371008.8, rad = Math.PI / 180, p1 = a.lat * rad, p2 = b.lat * rad;
    var dp = p2 - p1, dl = (b.lng - a.lng) * rad;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * r * Math.asin(Math.sqrt(h));
  }
  function ready(root) {
    if (!promise) promise = fetch((root || "") + "api/parking").then(function (r) { return r.ok ? r.json() : { lots: [] }; })
      .then(function (j) { return (j && j.lots) || []; }).catch(function () { return []; });
    return promise;
  }
  function near(lots, here, existing) {
    var out = [];
    (lots || []).forEach(function (lot) {
      var spot = { lat: +lot.lat, lng: +lot.lng }, d = metres(here, spot);
      if (!(d <= RADIUS_M)) return;
      if ((existing || []).some(function (q) { return q && q.location && metres(q.location, spot) <= DUP_M; })) return;
      out.push({
        name: lot.name, display_name: lot.name, kind_label: "停車場", distance_m: Math.round(d),
        distance_method: "straight_line", location: spot, fee: lot.fee || null, capacity: lot.capacity || null,
        address: lot.address || "", method: "manual",
      });
    });
    return out.sort(function (a, b) { return a.distance_m - b.distance_m; });
  }
  // Where an added lot goes in a park's list: ahead of the first lot that is farther or has no name.
  function goesBefore(lot, q) { return q.distance_m > lot.distance_m || !q.display_name || q.display_name === "未具名停車點"; }
  window.ShadeHopLots = { ready: ready, near: near, goesBefore: goesBefore, metres: metres };
})();
