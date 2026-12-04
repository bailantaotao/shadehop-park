/* Rain and air quality for the map card, park page and weekend page. 中央氣象署 data via our own /api/weather (one district,
   3-hour chances) and /api/radar (next hour, northern Taiwan; the park's cell is picked here, in the browser).
   window.ShadeHopRain:
     district(root, city, district) -> Promise of the /api/weather answer, or null
     radar(root)                    -> Promise of the /api/radar answer, or null
     air(root)                      -> Promise of the /api/air answer (環境部), or null
     airAt(air, at)                 -> the park's nearest station {name, aqi, time, km, word, kind} or null
     line(weather, radar, at, date, name, air) -> {kind: "soon"|"may"|"org"|"red", text} or null: the one
       line worth saying; bad air and rain are said together
     notice(radar, at, air, later)  -> {kind, text} or null: radar rain and bad air only */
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
  function air(root) { return get((root || "") + "api/air", KEEP_MS); }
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
  // AQI bands of 環境部; from 101 the air is unhealthy for sensitive groups, children among them.
  function airWord(aqi) { return aqi <= 50 ? "良好" : aqi <= 100 ? "普通" : aqi <= 150 ? "對敏感族群不健康" : aqi <= 200 ? "不健康" : aqi <= 300 ? "非常不健康" : "危害"; }
  function km(a, b) {
    var rad = Math.PI / 180, dy = (a.lat - b.lat) * 110.95, dx = (a.lng - b.lng) * 111.32 * Math.cos(a.lat * rad);
    return Math.sqrt(dx * dx + dy * dy);
  }
  function airAt(a, at, now) {
    now = now || Date.now();
    var best = null;
    ((a && a.stations) || []).forEach(function (s) {
      var age = now - Date.parse(s.time), d = km(at, s);
      if (age > 3 * 3600000 || age < -3600000 || d > 15 || (best && d >= best.km)) return;
      best = { name: s.name, aqi: s.aqi, time: s.time, km: d };
    });
    if (best) { best.word = airWord(best.aqi); best.kind = best.aqi > 150 ? "red" : best.aqi > 100 ? "org" : ""; }
    return best;
  }
  function line(w, r, at, date, name, a, now) {
    now = now || Date.now();
    var rain = rainSay(w, r, at, date, name, now);
    var q = date === new Date(now + TZ).toISOString().slice(0, 10) ? airAt(a, at, now) : null;
    if (!q || !q.kind) return rain;
    if (rain) return { kind: q.kind, text: "空氣" + (q.kind === "org" ? "差" : q.word) + "（AQI " + q.aqi + "），" + rain.also };
    return { kind: q.kind, text: "空氣" + (q.kind === "org" ? "差，小孩建議少跑跳" : q.word) + "（AQI " + q.aqi + "）" };
  }
  function rainSay(w, r, at, date, name, now) {
    var today = new Date(now + TZ).toISOString().slice(0, 10);
    if (date === today && radarMm(r, at, now) >= 1) return { kind: "soon", text: "雷達顯示 1 小時內可能下雨", also: "1 小時內也可能下雨" };
    var wet = day(w, date).filter(function (s) { return s.pop !== null && s.pop >= MAY && s.end > now; });
    if (!wet.length) return null;
    var first = wet[0], to = first.to, top = first.pop;
    for (var i = 1; i < wet.length && wet[i].from === to; i++) { to = wet[i].to; top = Math.max(top, wet[i].pop); }
    return { kind: "may", text: first.from + "–" + to + " 點可能下雨（" + name + " " + top + "%）", also: first.from + "–" + to + " 點也可能下雨" };
  }
  // What a chart cannot show, for a park's card and 已儲存: rain on the radar within the hour, and bad air now.
  // `later`: the card is about tomorrow, so say that the air is today's.
  function notice(r, at, a, later) {
    var now = Date.now(), q = airAt(a, at, now), soon = radarMm(r, at, now) >= 1 ? "1 小時內可能下雨" : "";
    if (!q || !q.kind) return soon ? { kind: "soon", text: soon } : null;
    var said = (later ? "現在空氣" : "空氣") + (q.kind === "org" ? "差" : q.word) + "（AQI " + q.aqi + "）";
    return { kind: q.kind, text: soon ? soon + "・" + said : said + (later ? "" : q.kind === "org" ? "，小孩少跑跳" : "，小孩避免戶外跑跳") };
  }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  // A day's shade with its 3-hour rain chances underneath, on one time axis (the park card, 已儲存 and the weekend page). Only
  // spans: in 已儲存 it sits inside a button. `bars` are Rain.day's slots; `cur` the half hour to mark, or -1.
  // `waiting`: the forecast is on its way, so its row is kept free and the card does not grow when it arrives.
  function chart(row, bars, date, cur, district, waiting, failed) {
    var cells = row.map(function (x, i) { return '<i class="' + window.ShadeHopVerdict(x, i).cls + (i === cur ? " cur" : "") + '"></i>'; }).join("");
    var rain = bars.map(function (x) {
      var from = Math.max(6, x.from), to = Math.min(18, x.to);
      return '<span class="' + (x.pop >= MAY ? "wet" : "") + '" style="grid-row:1;grid-column:' + (from - 5) + "/" + (to - 5) + '"><em style="height:' + x.pop + '%"></em><b>' + x.pop + "%</b></span>";
    }).join("");
    return '<span class="day-chart"><em>遮陰</em><span class="pstrip" role="img" aria-label="' +
      esc(date.slice(5).replace("-", "/") + " 遮陰：" + window.ShadeHopStripText(row)) + '">' + cells + "</span>" +
      (waiting ? '<em>降雨</em><span class="rain-bars wait"></span>' : failed ? '<em>降雨</em><span class="rain-bars wait">暫時查不到</span>' : rain ? '<em>降雨</em><span class="rain-bars" role="img" aria-label="' + esc(district + "降雨機率：" + bars.map(function (x) { return x.from + " 到 " + x.to + " 點 " + x.pop + "%"; }).join("，")) + '">' + rain + "</span>" : "") +
      '<em></em><span class="now-axis" aria-hidden="true"><span>6</span><span>9</span><span>12</span><span>15</span><span>18 點</span></span></span>';
  }
  // How much of a park stays dry while it rains: "full" (indoors, or 70% or more under a viaduct or roof), "part"
  // (rain-playable by the data, but less than that), or "" (no cover to count on). 70% is our own line.
  var FULL_COVER = 0.7;
  function shelter(p) {
    if (p.indoor === true) return "full";
    return p.rain !== true ? "" : p.covered >= FULL_COVER ? "full" : "part";
  }
  // With radar rain within the hour, the class and word of a park (null: what the shade says still stands).
  function soonWord(p, cls) {
    var s = shelter(p);
    if (cls === "night" || s === "full") return null;
    return s === "part" ? { cls: "mid", word: "半遮雨" } : { cls: "wet", word: "快下雨" };
  }
  // A park's one answer for a half hour, on the map card and the weekend page: {cls, head, sub}. Shade decides it, and likely rain (60% or more in the slot it talks
  // about, or radar rain now) takes the green away: the card must never send a family into the rain.
  function answer(c) {
    // c: {rain, covered, indoor, v, vd, t, slot, best, tom, dark, bars, waiting, soon}
    var best = c.best, cover = c.rain === true || c.indoor === true;
    var most = function (from, to) {
      var got = c.bars.filter(function (x) { return x.from * 2 - 12 < to && x.to * 2 - 12 > from; }).map(function (x) { return x.pop; });
      return got.length ? Math.max.apply(null, got) : null;
    };
    var pct = c.dark ? "" : "遮陰 " + Math.round(c.v * 100) + "%";
    var bestPop = best ? most(best.start_slot, best.end_slot) : null, bestWet = !cover && bestPop !== null && bestPop >= MAY;
    var nowPop = c.tom ? null : most(c.slot, c.slot + 1), wet = !cover && nowPop !== null && nowPop >= MAY;
    var range = best ? best.start + "–" + best.end : "", when = c.tom ? "明天" : "";
    // Rain may come only part way through the window: then say from when, and the rest of it is still good.
    var first = bestWet ? c.bars.filter(function (x) { return x.pop >= MAY && x.from * 2 - 12 < best.end_slot && x.to * 2 - 12 > best.start_slot; })[0] : null;
    var partly = !!first && first.from * 2 - 12 > best.start_slot;
    var rainSays = bestWet ? (partly ? first.from + " 點起" : "") + "降雨 " + bestPop + "%" : "";
    var bestText = !best ? when + "沒有明顯遮陰時段" : bestWet ? when + range + " 較陰涼，但" + rainSays : when + "最陰涼 " + range;
    var extra = c.rain === true ? "・下雨可玩" : c.rain === "partial" ? "・部分可躲雨" : "";
    var out = function (cls, head, sub) { return { cls: cls, head: head, sub: sub + extra, soon: cls === "wet" }; };
    if (c.dark && c.tom) {
      if (!best) return out("night", "現在已日落", bestText);
      if (c.waiting) return out("night", "明天 " + range + " 較陰涼", "現在已日落・降雨查詢中");
      if (partly) return out("mid", "明天 " + range + " 陰涼", rainSays + "，出門前再看一次");
      return bestWet ? out("mid", "明天 " + range + " 可能下雨", "降雨 " + bestPop + "%・這段最陰涼，出門前再看一次") : out("hi", "明天 " + range + " 陰涼", "現在已日落");
    }
    var head = c.t + " " + c.vd.word;
    if (c.dark) return out("night", head, bestText);
    // Radar rain within the hour: what keeps a covered park worth it is the answer, so it is said first.
    if (c.soon && c.rain === true && c.indoor !== true && (shelter(c) === "part" || c.vd.cls !== "lo")) {
      var part = shelter(c) === "part";
      return { cls: part ? "mid" : c.vd.cls, head: c.t + (part ? " 部分可躲雨" : " 有頂可躲雨"),
        sub: "1 小時內可能下雨・約 " + Math.round(c.covered * 100) + "% 有遮蔽・" + pct, soon: true };
    }
    // Radar rain within the hour on a park without cover: no shade level is worth going for.
    if (c.soon && !cover) return out("wet", c.t + " 快下雨", "雷達預估 1 小時內有雨・" + pct);
    if (c.vd.cls === "weak") return out("weak", head, "太陽低・" + (c.tom ? bestText : pct));
    if (wet && c.vd.cls !== "lo") {
      return out("mid", c.t + (c.vd.cls === "hi" ? " 陰涼，但可能下雨" : " 有點曬，也可能下雨"),
        "降雨 " + nowPop + "%・" + pct);
    }
    if (c.vd.cls === "hi" && bestWet && !c.tom && c.slot >= best.start_slot && c.slot < best.end_slot) return out("hi", head, pct + "・" + rainSays);
    // 0% says nothing that 太曬 does not, and the warning needs the room.
    return out(c.vd.cls, head, c.vd.cls === "lo" && bestWet ? bestText : pct + "・" + bestText);
  }
  window.ShadeHopRain = { chart: chart, answer: answer, district: district, radar: radar, air: air, airAt: airAt, day: day, line: line, notice: notice, radarMm: radarMm, shelter: shelter, soonWord: soonWord, MAY: MAY };
})();
