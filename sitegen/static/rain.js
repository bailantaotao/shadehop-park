/* Rain for the map card, park page and weekend page. 中央氣象署 data via our own /api/weather (one district,
   3-hour chances) and /api/radar (next hour, northern Taiwan; the park's cell is picked here, in the browser).
   window.ShadeHopRain:
     district(root, city, district) -> Promise of the /api/weather answer, or null
     radar(root)                    -> Promise of the /api/radar answer, or null
     line(weather, radar, at, date, name) -> {kind: "soon"|"may", text} or null: the one thing worth saying */
(function () {
  "use strict";
  var MAY = 60, KEEP_MS = 10 * 60000, RADAR_MS = 3 * 60000, RADAR_OLD_MS = 45 * 60000, TZ = 8 * 3600000;
  var store = {};
  function get(url, keep) {
    var s = store[url];
    if (s && Date.now() - s.t < keep) return s.p;
    var ctl = window.AbortController ? new AbortController() : null;
    if (ctl) setTimeout(function () { ctl.abort(); }, 8000);
    var p = fetch(url, ctl ? { signal: ctl.signal } : {}).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    store[url] = { t: Date.now(), p: p };
    return p;
  }
  function district(root, city, name) {
    return get((root || "") + "api/weather?city=" + encodeURIComponent(city) + "&district=" + encodeURIComponent(name), KEEP_MS);
  }
  function radar(root) { return get((root || "") + "api/radar", RADAR_MS); }

  // The forecast slots of one Taipei date between 06:00 and 18:00: [{from, to, pop, end}].
  function day(w, date) {
    return ((w && w.slots) || []).map(function (s) {
      var a = new Date(Date.parse(s.start) + TZ), from = a.getUTCHours();
      return { date: a.toISOString().slice(0, 10), from: from, to: from + Math.round((Date.parse(s.end) - Date.parse(s.start)) / 3600000), pop: s.pop, end: Date.parse(s.end) };
    }).filter(function (s) { return s.date === date && s.from < 18 && s.to > 6; });
  }
  // The heaviest of the park's radar cell and its eight neighbours (echoes drift, a cell is about 1.3 km).
  // The grid's values are at points, so the park belongs to the nearest one.
  function radarMm(r, at, now) {
    if (!r || !r.cells || !at) return null;
    var age = now - Date.parse(r.base);
    if (!(age > -10 * 60000 && age < RADAR_OLD_MS)) return null;
    var x = Math.round((at.lng - r.lng0) / r.step), y = Math.round((at.lat - r.lat0) / r.step), max = 0;
    if (x < 0 || y < 0 || x >= r.nx || y >= r.ny) return null;
    for (var j = y - 1; j <= y + 1; j++) for (var i = x - 1; i <= x + 1; i++) {
      if (i >= 0 && j >= 0 && i < r.nx && j < r.ny) max = Math.max(max, r.cells[j * r.nx + i] || 0);
    }
    return max;
  }
  function line(w, r, at, date, name, now) {
    now = now || Date.now();
    var today = new Date(now + TZ).toISOString().slice(0, 10);
    if (date === today && radarMm(r, at, now) >= 1) return { kind: "soon", text: "雷達顯示 1 小時內可能下雨" };
    var wet = day(w, date).filter(function (s) { return s.pop !== null && s.pop >= MAY && s.end > now; });
    if (!wet.length) return null;
    var first = wet[0], to = first.to, top = first.pop;
    for (var i = 1; i < wet.length && wet[i].from === to; i++) { to = wet[i].to; top = Math.max(top, wet[i].pop); }
    return { kind: "may", text: first.from + "–" + to + " 點可能下雨（" + name + " " + top + "%）" };
  }
  window.ShadeHopRain = { district: district, radar: radar, day: day, line: line, radarMm: radarMm, MAY: MAY };
})();
