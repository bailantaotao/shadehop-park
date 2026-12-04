/* Park page: favourite star, share, and the "is now a good time?" card (shade now and today,
   rain chance and UV from 中央氣象署 via our /api/weather, which only gets the district). */
(function () {
  "use strict";
  document.dispatchEvent(new CustomEvent("shadehop:favs"));  // show the saved star state

  // Opening a park page is a park_open, same as opening its card on the map.
  var parkId = (location.pathname.match(/\/parks\/([a-z]{2,4}-[a-z][0-9a-f]+)\//) || [])[1];
  if (parkId && window.ShadeHopTrack) window.ShadeHopTrack("park_open", { park_id: parkId, detail: "page" });

  // ------------------------------------------------------------- share
  var status = document.getElementById("copyStatus");
  var shareBtn = document.getElementById("shareLink");
  var timer = null;
  function say(msg) {
    status.textContent = msg;
    clearTimeout(timer);
    timer = setTimeout(function () { status.textContent = ""; }, 3000);
  }
  function fallbackCopy(url) {
    // Older browsers / non-https: copy through a temporary text field.
    var t = document.createElement("textarea");
    t.value = url; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(t);
    return ok;
  }
  function copy(url) {
    var done = function (ok) { say(ok ? "已複製連結，可以貼給朋友" : "無法自動複製，請手動複製：" + url); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(function () { done(true); }, function () { done(fallbackCopy(url)); });
    } else {
      done(fallbackCopy(url));
    }
  }
  if (shareBtn) {
    shareBtn.addEventListener("click", function () {
      if (parkId && window.ShadeHopTrack) window.ShadeHopTrack("share_click", { park_id: parkId });
      var url = shareBtn.dataset.url;
      // Phones: the system share sheet (LINE, Messages...); elsewhere copy the link. Only the link is
      // shared: with text as well, the sheet's 複製 copies text and link together, and pasted into an
      // address bar that is a broken address. The link preview (og: tags) already carries the text.
      if (navigator.share) {
        navigator.share({ title: document.title, url: url }).catch(function () { /* cancelled */ });
      } else {
        copy(url);
      }
    });
  }

  // ------------------------------------------------- is now a good time?
  var dataEl = document.getElementById("parkData");
  if (!dataEl) return;
  var park = JSON.parse(dataEl.textContent);
  var SLOT_START = 6 * 60, SLOT_MIN = 30;

  // Taipei time regardless of the phone's time zone.
  var now = new Date(Date.now() + (8 * 60 + new Date().getTimezoneOffset()) * 60000);
  var month = String(now.getMonth() + 1);
  var row = park.slots[month] || [];
  var idx = Math.floor((now.getHours() * 60 + now.getMinutes() - SLOT_START) / SLOT_MIN);

  // Longest run of >= 60% shade between 08:00 and 17:00 (early-morning shade is not worth planning around).
  function bestDaytime(row) {
    var best = null, start = null, FIRST = 4, LAST = 22;  // slot 4 = 08:00, slot 22 = 17:00
    for (var i = FIRST; i <= LAST; i++) {
      var ok = i < LAST && row[i] !== null && row[i] !== undefined && row[i] >= 0.6;
      if (ok && start === null) start = i;
      if (!ok && start !== null) {
        if (!best || i - start > best.n) best = { from: start, n: i - start };
        start = null;
      }
    }
    if (!best) return null;
    var lab = function (k) { var m = 360 + k * 30; return Math.floor(m / 60) + ":" + (m % 60 ? "30" : "00"); };
    var vals = row.slice(best.from, best.from + best.n);
    return { start: lab(best.from), end: lab(best.from + best.n), mean: vals.reduce(function (a, b) { return a + b; }, 0) / vals.length };
  }

  // A fact's value, a word for it, and a coloured dot only when it needs care.
  function setFact(id, value, word, kind) {
    var el = document.getElementById(id);
    el.className = kind || "";
    el.textContent = value;
    if (word) { var w = document.createElement("small"); w.textContent = word; el.appendChild(w); }
  }
  function pct(x) { return Math.round(x * 100) + "%"; }

  var v = idx >= 0 && idx < row.length ? row[idx] : null;
  // Evening: the useful answer is tomorrow's best time, so the hint below switches to tomorrow.
  var evening = idx >= row.length || (v === null && idx >= 12);
  // After sunset everything here is about tomorrow (next month's row on the last day of a month).
  var day = evening ? new Date(now.getTime() + 86400000) : now, when = evening ? "明天" : "今天";
  var shown = park.slots[String(day.getMonth() + 1)] || row, best = bestDaytime(shown);
  var answer = document.getElementById("nowAnswer"), big = document.getElementById("nowBig"), sub = document.getElementById("nowSub");
  var bestText = best ? when + "最陰涼 " + best.start + "–" + best.end + "（平均遮陰 " + pct(best.mean) + "）" : when + " 8–17 點沒有明顯遮陰，建議避開中午、多帶帽子";
  if (v === null || v === undefined) {  // dark: the answer is when to go
    big.textContent = best ? when + " " + best.start + " 後去" : when + "沒有明顯遮陰時段";
    sub.textContent = (evening ? "現在已日落。" : "現在還沒日出。") + (best ? "最陰涼 " + best.start + "–" + best.end + "，平均遮陰 " + pct(best.mean) : "建議避開中午、多帶帽子");
    answer.className = "now-answer " + (best ? "hi" : "");
  } else {
    // The answer in words first (same wording as the map); the percentage is the evidence.
    var vd = window.ShadeHopVerdict(v, idx);
    big.textContent = "現在" + vd.word;
    sub.textContent = "遮陰 " + pct(v) + "。" + bestText;
    answer.className = "now-answer " + vd.cls;
  }

  document.getElementById("nowCap").textContent = when + "的遮陰";
  document.getElementById("todayBar").setAttribute("aria-label", when + "每半小時的遮陰：" + window.ShadeHopStripText(shown));
  document.getElementById("todayBar").innerHTML = shown.map(function (x, i) {
    var label = (6 + Math.floor(i / 2)) + ":" + (i % 2 ? "30" : "00") + " " + (x === null ? "無日照" : pct(x));
    var vx = window.ShadeHopVerdict(x, i);  // same colours as the map: 不太曬 before 08:00 / from 17:00
    return '<span class="' + vx.cls + '" title="' + label + " " + vx.word + '"></span>';
  }).join("");
  var at = (now.getHours() * 60 + now.getMinutes() - SLOT_START) / (SLOT_MIN * 24);
  if (!evening && at >= 0 && at <= 1) {
    var mark = document.getElementById("nowLine");
    mark.style.setProperty("--at", at.toFixed(4));
    mark.hidden = false;
  }

  // Rain chance (next 3 hours) and today's UV for this park's district, from 中央氣象署.
  var ctl = window.AbortController ? new AbortController() : null;
  if (ctl) setTimeout(function () { ctl.abort(); }, 8000);  // a slow weather service must not leave dashes forever
  fetch(park.weather, ctl ? { signal: ctl.signal } : {}).then(function (r) {
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }).then(function (w) {
    if (w.pop !== null) setFact("nowRain", w.pop + "%", "", w.pop >= 60 ? "lo" : w.pop >= 30 ? "mid" : "");
    else setFact("nowRain", "暫無");
    if (w.uv !== null) setFact("nowUv", String(w.uv), w.uv <= 2 ? "低" : w.uv <= 5 ? "中" : w.uv <= 7 ? "高" : w.uv <= 10 ? "過量" : "危險", w.uv >= 8 ? "lo" : w.uv >= 6 ? "mid" : "");
    else setFact("nowUv", "暫無");
  }).catch(function () {
    setFact("nowRain", "暫無"); setFact("nowUv", "暫無");
    document.getElementById("nowNote").textContent += " 暫時查不到天氣，可以稍後再試，或直接看中央氣象署。";
  });

  // AQI now at the nearest 環境部 station.
  if (window.ShadeHopRain) window.ShadeHopRain.air(park.weather.split("api/weather")[0]).then(function (a) {
    var q = window.ShadeHopRain.airAt(a, park.at), note = document.getElementById("airNote");
    if (!q) { setFact("nowAir", "暫無"); return; }
    setFact("nowAir", String(q.aqi), q.word === "對敏感族群不健康" ? "敏感族群不健康" : q.word, q.kind === "red" ? "lo" : q.kind === "org" ? "mid" : "");
    note.textContent = "空氣" + q.word + "（AQI " + q.aqi + "）：" + q.name + "測站，離公園 " + q.km.toFixed(1) + "km，" + q.time.slice(11, 16) + " 的數值；來源：環境部。";
    note.hidden = false;
  });

  // The day's 3-hour rain chances, and a line when the radar has rain coming. In the evening: tomorrow's.
  var Rain = window.ShadeHopRain, siteRoot = park.weather.split("api/weather")[0];
  if (Rain) Promise.all([Rain.district(siteRoot, park.city, park.district), Rain.radar(siteRoot)]).then(function (a) {
    var soon = document.getElementById("rainSoon");
    var today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    var date = evening ? new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10) : today;
    var rows = Rain.day(a[0], date).filter(function (s) { return s.pop !== null; });
    var say = Rain.line(a[0], a[1], park.at, today, park.district);
    if (say && say.kind === "soon") { soon.textContent = say.text; soon.hidden = false; }
    var bars = document.getElementById("rainBars");
    if (!rows.length) return;
    bars.innerHTML = rows.map(function (s) {
      var from = Math.max(6, s.from), to = Math.min(18, s.to);
      return '<div' + (s.pop >= Rain.MAY ? ' class="wet"' : "") + ' style="grid-row:1;grid-column:' + (from - 5) + "/" + (to - 5) + '"><em style="height:' + s.pop + '%"></em><b>' + s.pop + "%</b></div>";
    }).join("");
    bars.setAttribute("aria-label", rows.map(function (s) { return s.from + " 到 " + s.to + " 點 " + s.pop + "%"; }).join("，"));
    // The shadiest time is no answer if it is likely to rain then: say both.
    var hour = function (t) { return Number(t.split(":")[0]) + Number(t.split(":")[1]) / 60; };
    var wet = best ? rows.filter(function (s) { return s.pop >= Rain.MAY && s.end > Date.now() && s.from < hour(best.end) && s.to > hour(best.start); }) : [];
    if (wet.length) sub.textContent += "。但那時可能下雨（" + Math.max.apply(null, wet.map(function (s) { return s.pop; })) + "%）";
    document.getElementById("rainTrack").hidden = document.getElementById("rainLab").hidden = false;
    document.getElementById("nowCap").textContent = when + "的遮陰和" + park.district + "降雨機率";
  });
})();

/* "Is there a playground here?" - parents' reports. Saved by our /api/reports (counts show at once)
   and, if the parent agrees, sent to OpenStreetMap as a public note so volunteers can map it. */
(function () {
  "use strict";
  var box = document.getElementById("report");
  if (!box) return;
  var parkId = box.dataset.park, tally = document.getElementById("reportTally"), I = window.ShadeHopIcon;
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  var root = (document.querySelector('link[rel="manifest"]') || {}).getAttribute
    ? document.querySelector('link[rel="manifest"]').getAttribute("href").replace("manifest.webmanifest", "") : "/";

  function showTally(s) {
    if (!s || (!s.yes && !s.no)) return;
    var parts = [];
    if (s.yes) {
      var eq = Object.keys(s.equipment || {}).sort(function (a, b) { return s.equipment[b] - s.equipment[a]; })
        .map(function (k) { return k + " " + s.equipment[k]; });
      parts.push(I("thumb-up") + esc(s.yes + " 位家長回報有遊戲場"));
    }
    if (s.no) parts.push(I("thumb-down") + esc(s.no + " 位回報沒有"));
    tally.innerHTML = parts.join("；");
  }
  // Same rule as the map: two or more parents, and more of them say yes than no (or the reverse).
  var MIN_REPORTS = 2;
  function showConsensus(s) {
    if (!s) return;
    var note = document.getElementById("parkNote"), item = document.getElementById("reportedEquip");
    if (s.yes >= MIN_REPORTS && s.yes > s.no) {
      if (note) note.textContent = s.yes + " 位家長回報這裡有遊戲場（地圖資料還沒標示，請以現場為準）。";
      var eq = Object.keys(s.equipment || {}).filter(function (k) { return k !== "其他"; })
        .sort(function (a, b) { return s.equipment[b] - s.equipment[a]; });
      if (item && eq.length) {
        var box = item.lastElementChild;
        box.textContent = "家長回報的遊具：";
        eq.forEach(function (k) {
          var tag = document.createElement("span");
          tag.className = "tag";
          tag.textContent = k + (s.equipment[k] > 1 ? " " + s.equipment[k] : "");
          box.appendChild(tag);
        });
        item.hidden = false;
        var empty = document.getElementById("infoEmpty");
        if (empty) empty.hidden = true;
      }
    } else if (s.no >= MIN_REPORTS && s.no > s.yes && note) {
      note.textContent = s.no + " 位家長回報這裡沒有遊戲場。";
    }
  }
  // An admin's edit (set on /admin/) beats the map data and the parents' reports. Usually already in
  // the page from the last site build; this shows a newer one at once.
  function showAdmin(a) {
    var note = document.getElementById("parkNote");
    if (a.verdict === "no") {
      if (!note) {
        note = document.createElement("p");
        note.className = "pnote"; note.id = "parkNote";
        var after = document.getElementById("copyStatus");
        if (after) after.parentNode.insertBefore(note, after.nextSibling);
      }
      note.textContent = "已確認這裡沒有兒童遊戲場。";
    } else if (a.verdict === "yes" && note && note.hasAttribute("data-unknown")) {
      note.textContent = "已確認這裡有兒童遊戲場。";
    }
    if (a.equipment) {
      var li = document.getElementById("equipList") || document.getElementById("reportedEquip");
      if (!li) return;
      var span = li.lastElementChild;
      span.textContent = "遊具（已確認）：" + (a.equipment.length ? "" : "沒有");
      a.equipment.forEach(function (k) {
        var tag = document.createElement("span");
        tag.className = "tag"; tag.textContent = k;
        span.appendChild(tag);
      });
      li.hidden = false;
      var empty = document.getElementById("infoEmpty");
      if (empty) empty.hidden = true;
    }
  }
  fetch(root + "api/reports").then(function (r) { return r.ok ? r.json() : {}; })
    .then(function (all) {
      var s = all[parkId];
      showTally(s);
      if (!(s && s.admin && s.admin.verdict)) showConsensus(s);
      if (s && s.admin) showAdmin(s.admin);  // after the reports, so the admin's list wins
    }).catch(function () {});

  var form = document.getElementById("reportForm");
  if (!form) return;
  var verdict = null, token = null, sending = false;
  var equip = document.getElementById("reportEquip"), send = document.getElementById("reportSend");
  var status = document.getElementById("reportStatus"), osm = document.getElementById("reportOsm");
  function update() { send.disabled = sending || !verdict || !token; }

  // The page ships the starting equipment list; the admin can change it (/admin/), so use the live one.
  fetch(root + "api/equipment").then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (!j || !Array.isArray(j.options) || !j.options.length) return;
    var picked = {};
    equip.querySelectorAll("label.tag input:checked").forEach(function (c) { picked[c.value] = true; });
    equip.querySelectorAll("label.tag").forEach(function (l) { l.remove(); });
    var before = osm ? osm.closest("label") : null;
    j.options.forEach(function (name) {
      var l = document.createElement("label"), c = document.createElement("input");
      l.className = "tag"; c.type = "checkbox"; c.value = name; c.checked = !!picked[name];
      l.appendChild(c); l.appendChild(document.createTextNode(" " + name));
      equip.insertBefore(l, before);
    });
  }).catch(function () {});

  form.querySelectorAll("[data-verdict]").forEach(function (b) {
    b.addEventListener("click", function () {
      verdict = b.dataset.verdict;
      form.querySelectorAll("[data-verdict]").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      equip.hidden = verdict !== "yes";
      if (!token) status.textContent = "正在確認你不是機器人…";
      update();
    });
  });

  // Cloudflare Turnstile (loaded with render=explicit; calls this when ready).
  window.shadehopTurnstile = function () {
    window.turnstile.render("#turnstile", {
      sitekey: box.dataset.sitekey, language: "zh-tw", appearance: "interaction-only",
      callback: function (t) { token = t; if (status.textContent.indexOf("機器人") >= 0) status.textContent = ""; update(); },
      "expired-callback": function () { token = null; update(); },
      "error-callback": function () { status.textContent = "人機驗證載入失敗，請重新整理頁面"; },
    });
  };

  function osmNote(items) {
    var text = "涼溜溜家長回報：這裡有兒童遊戲場" + (items.length ? "（遊具：" + items.join("、") + "）" : "") + "。\n" +
      "公園：" + box.dataset.name + "\n" + box.dataset.url + "\n" +
      "（使用者在涼溜溜（遮陽公園地圖）送出；請志工確認後以 leisure=playground 標示。）";
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {  // never leave test notes on the real map
      console.info("[dev] OSM note not sent:", text);
      return Promise.resolve(null);
    }
    var body = new URLSearchParams({ lat: box.dataset.lat, lon: box.dataset.lng, text: text });
    return fetch("https://api.openstreetmap.org/api/0.6/notes.json", { method: "POST", body: body })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (n) { return n && n.properties ? n.properties.id : null; })
      .catch(function () { return null; });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (send.disabled) return;
    var items = [].map.call(equip.querySelectorAll("input[type=checkbox][value]:checked"), function (c) { return c.value; });
    sending = true; update(); status.textContent = "送出中…";
    fetch(root + "api/reports", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ park_id: parkId, verdict: verdict, equipment: items, token: token }),
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (res) {
      if (!res.ok) throw new Error(res.j.error || "送出失敗");
      showTally({ yes: res.j.yes, no: res.j.no, equipment: {} });
      var done = "謝謝，回報已送出。有 2 位以上家長回報、而且多數一致時，地圖和這一頁就會顯示結果。";
      if (verdict === "yes" && osm && osm.checked) {
        status.textContent = done + " 正在通知 OpenStreetMap 志工…";
        return osmNote(items).then(function (id) {
          status.innerHTML = done + (id ? ' 已在 OpenStreetMap 留下<a href="https://www.openstreetmap.org/note/' + id + '" target="_blank" rel="noopener">附註 #' + id + "</a>，志工確認後會畫上地圖。" : "");
        });
      }
      status.textContent = done;
    }).catch(function (err) {
      status.textContent = err.message || "送出失敗，請稍後再試";
      sending = false;
      if (window.turnstile) { window.turnstile.reset("#turnstile"); token = null; }
      update();
      return;
    }).then(function () {
      if (status.textContent.indexOf("謝謝") === 0 || status.innerHTML.indexOf("謝謝") === 0) {
        form.querySelectorAll("button, input").forEach(function (x) { x.disabled = true; });
      }
    });
  });
})();

/* Car parks added on the admin page since this page was built: put the ones nearby into the list. */
(function () {
  "use strict";
  var list = document.getElementById("parkingList"), box = document.getElementById("report"), L = window.ShadeHopLots;
  if (!list || !box || !L) return;
  var here = { lat: +box.dataset.lat, lng: +box.dataset.lng }, area = list.dataset.area || "";
  var manifest = document.querySelector('link[rel="manifest"]');
  var root = manifest ? manifest.getAttribute("href").replace("manifest.webmanifest", "") : "/";
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  L.ready(root).then(function (lots) {
    var rows = [].slice.call(list.querySelectorAll("li[data-lot]"));
    var have = rows.map(function (li) {
      return { li: li, distance_m: +li.dataset.m, display_name: li.hasAttribute("data-named") ? "x" : "",
        location: { lat: +li.dataset.lat, lng: +li.dataset.lng } };
    });
    var add = L.near(lots, here, have);
    if (!add.length) return;
    var pico = (list.querySelector(".pico") || {}).outerHTML || "";
    add.forEach(function (lot) {
      var ll = lot.location.lat + "," + lot.location.lng;
      var href = "https://maps.google.com/maps?q=" + encodeURIComponent(lot.name + " " + area) + "&ll=" + ll + "&sll=" + ll + "&z=18";
      var li = document.createElement("li");
      li.setAttribute("data-lot", ""); li.setAttribute("data-named", "");
      li.dataset.m = lot.distance_m; li.dataset.lat = lot.location.lat; li.dataset.lng = lot.location.lng;
      var facts = [lot.fee === "yes" ? "收費" : lot.fee === "no" ? "免費" : "", lot.capacity ? lot.capacity + " 格" : "", lot.address, "手動補充"].filter(Boolean);
      li.innerHTML = pico + '<span class="row-main"><a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(lot.name) + "</a><small>" +
        esc(facts.join("・")) + '</small></span><b class="row-m">' + lot.distance_m + "m</b>";
      var at = null;
      for (var i = 0; i < have.length; i++) if (L.goesBefore(lot, have[i])) { at = have[i]; break; }
      var item = { li: li, distance_m: lot.distance_m, display_name: lot.name, location: lot.location };
      if (at) { list.insertBefore(li, at.li); have.splice(have.indexOf(at), 0, item); }
      else { list.insertBefore(li, have.length ? have[have.length - 1].li.nextSibling : list.querySelector("[data-nolot]") || list.firstChild); have.push(item); }
    });
    var none = list.querySelector("[data-nolot]");
    if (none) none.remove();
    have.slice(3).forEach(function (q) { q.li.remove(); });  // the page lists three
  });
})();
