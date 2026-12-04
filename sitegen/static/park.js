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

  var bestDaytime = window.ShadeHopBest;  // favs.js: the same rule on every page

  // A fact's value, a word for it, and a coloured dot only when it needs care.
  function setFact(id, value, word, kind) {
    var el = document.getElementById(id);
    el.className = kind || "";
    el.textContent = value;
    if (word) { var w = document.createElement("small"); w.textContent = word; el.appendChild(w); }
  }
  function pct(x) { return Math.round(x * 100) + "%"; }

  // The same answer, chart day and notices as the map card (rain.js), for the present half hour. Once today's
  // shadiest time has passed, or it is dark, what helps is tomorrow's.
  var Rain = window.ShadeHopRain, SLOTS = 24, slot = Math.max(0, Math.min(SLOTS - 1, idx)), v = row[slot], dark = v === null || v === undefined;
  var best = bestDaytime(row), tom = slot >= 12 && (best ? idx >= best.end_slot : dark && idx >= slot);
  var day = tom ? new Date(now.getTime() + 86400000) : now, when = tom ? "明天" : "今天";
  var shown = park.slots[String(day.getMonth() + 1)] || row;
  if (tom) best = bestDaytime(shown);
  var isoOf = function (d) { return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); };
  var date = isoOf(day), got = {};
  function showAnswer() {
    var bars = park.indoor === true ? [] : Rain.day(got.w, date).filter(function (x) { return x.pop !== null; }), m = 360 + slot * 30;
    var ans = Rain.answer({ rain: park.rain, covered: park.covered, indoor: park.indoor, v: v, vd: window.ShadeHopVerdict(v, slot), t: ("0" + Math.floor(m / 60)).slice(-2) + ":" + (m % 60 ? "30" : "00"),
      slot: slot, best: best, tom: tom, dark: dark, bars: bars, waiting: park.indoor !== true && got.w === undefined,
      soon: !tom && idx === slot && park.indoor !== true && Rain.radarMm(got.r, park.at, Date.now()) >= 1 });
    document.getElementById("nowAnswer").className = "now-answer " + ans.cls;
    document.getElementById("nowBig").textContent = ans.head;
    document.getElementById("nowSub").textContent = ans.sub;
    var note = park.indoor === true ? null : Rain.notice(tom || ans.soon ? null : got.r, park.at, got.a, tom), el = document.getElementById("rainSoon");
    el.hidden = !note;
    if (note) { el.textContent = note.text; el.className = "pp-rain " + note.kind; }
  }
  showAnswer();

  document.getElementById("nowCap").textContent = when + "的遮陰";
  document.getElementById("todayBar").setAttribute("aria-label", when + "每半小時的遮陰：" + window.ShadeHopStripText(shown));
  document.getElementById("todayBar").innerHTML = shown.map(function (x, i) {
    var label = (6 + Math.floor(i / 2)) + ":" + (i % 2 ? "30" : "00") + " " + (x === null ? "無日照" : pct(x));
    var vx = window.ShadeHopVerdict(x, i);  // same colours as the map: 不太曬 before 08:00 / from 17:00
    return '<span class="' + vx.cls + '" title="' + label + " " + vx.word + '"></span>';
  }).join("");
  var at = (now.getHours() * 60 + now.getMinutes() - SLOT_START) / (SLOT_MIN * 24);
  if (!tom && at >= 0 && at <= 1) {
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

  var siteRoot = park.weather.split("api/weather")[0];
  // AQI now at the nearest 環境部 station.
  Rain.air(siteRoot).then(function (a) {
    got.a = a;
    showAnswer();
    var q = Rain.airAt(a, park.at), note = document.getElementById("airNote");
    if (!q) { setFact("nowAir", "暫無"); return; }
    setFact("nowAir", String(q.aqi), q.word === "對敏感族群不健康" ? "敏感族群不健康" : q.word, q.kind === "red" ? "lo" : q.kind === "org" ? "mid" : "");
    note.textContent = "空氣" + q.word + "（AQI " + q.aqi + "）：" + q.name + "測站，離公園 " + q.km.toFixed(1) + "km，" + q.time.slice(11, 16) + " 的數值；來源：環境部。";
    note.hidden = false;
  });
  Rain.radar(siteRoot).then(function (r) { got.r = r; showAnswer(); });
  // The day's 3-hour rain chances, under the shade on the same time axis.
  Rain.district(siteRoot, park.city, park.district).then(function (w) {
    got.w = w;
    showAnswer();
    var rows = Rain.day(w, date).filter(function (s) { return s.pop !== null; }), bars = document.getElementById("rainBars");
    if (!rows.length) return;
    bars.innerHTML = rows.map(function (s) {
      var from = Math.max(6, s.from), to = Math.min(18, s.to);
      return '<div' + (s.pop >= Rain.MAY ? ' class="wet"' : "") + ' style="grid-row:1;grid-column:' + (from - 5) + "/" + (to - 5) + '"><em style="height:' + s.pop + '%"></em><b>' + s.pop + "%</b></div>";
    }).join("");
    bars.setAttribute("aria-label", rows.map(function (s) { return s.from + " 到 " + s.to + " 點 " + s.pop + "%"; }).join("，"));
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
