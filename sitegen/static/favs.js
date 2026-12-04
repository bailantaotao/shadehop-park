/* Favourite parks, kept only in this browser (localStorage); no account, nothing sent anywhere.
   Shared by the map (app.js) and park pages. Storage can be unavailable (private mode,
   blocked site data), so every access is guarded and the page works without it. */
(function () {
  "use strict";
  var KEY = "shadehop.favs";
  var mem = null;  // fallback for this page view when storage is blocked

  // Park ids whose region prefix changed (Linkou lk-* became New Taipei nt-*).
  var MOVED = { "lk-": "nt-" };
  function migrate(ids) {
    return ids.map(function (id) {
      var p = id.slice(0, 3);
      return MOVED[p] ? MOVED[p] + id.slice(3) : id;
    });
  }
  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(v) ? migrate(v) : [];
    } catch (e) { return mem || []; }
  }
  function write(ids) {
    mem = ids;
    try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch (e) { /* private mode: keep in memory */ }
    document.dispatchEvent(new CustomEvent("shadehop:favs"));
  }

  // Icons for script-built HTML (map popups, cards): the same sprite the templates use.
  var iconMeta = document.querySelector('meta[name="shadehop-icons"]');
  var ICONS = iconMeta ? iconMeta.getAttribute("content") : "";
  window.ShadeHopIcon = function (name, cls) {
    return '<svg class="i' + (cls ? " " + cls : "") + '" aria-hidden="true"><use href="' + ICONS + "#" + name + '"></use></svg>';
  };
  var STAR = window.ShadeHopIcon("star", "off") + window.ShadeHopIcon("star-on", "on");

  // Is this half-hour a good time to go? v = shade share 0..1 (null: sun not up), slot = 0 for 06:00.
  // Before 08:00 and from 17:00 the sun is low and weak: a high shade share then is not a reason to go,
  // so those slots say 不太曬 instead of grading the shade (8-17 is the window the best-time hint uses).
  window.ShadeHopVerdict = function (v, slot) {
    if (v === null || v === undefined) return { cls: "night", word: "沒有直射陽光", text: "沒有直射陽光" };
    var pct = "（遮陰 " + Math.round(v * 100) + "%）";
    if (slot < 4 || slot >= 22) return { cls: "weak", word: "不太曬", text: "太陽低，不太曬" };
    var cls = v >= 0.6 ? "hi" : v >= 0.3 ? "mid" : "lo";
    var word = { hi: "適合", mid: "有點曬", lo: "太曬" }[cls];
    return { cls: cls, word: word, text: word + pct };
  };

  // Longest run of >= 60% shade between 08:00 and 17:00 (early-morning shade is not worth planning around).
  window.ShadeHopBest = function (row) {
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
    return { start: lab(best.from), end: lab(best.from + best.n), start_slot: best.from, end_slot: best.from + best.n,
             mean: vals.reduce(function (a, b) { return a + b; }, 0) / vals.length };
  };

  // The day strip in words, for screen readers: shaded and sunny spans between 08:00 and 17:00.
  window.ShadeHopStripText = function (row) {
    var lab = function (k) { var m = 360 + k * 30; return Math.floor(m / 60) + ":" + (m % 60 ? "30" : "00"); };
    var spans = { hi: [], lo: [] }, cur = null, start = 0;
    for (var i = 4; i <= 22; i++) {
      var x = row[i], c = i === 22 || x === null || x === undefined ? null : x >= 0.6 ? "hi" : x < 0.3 ? "lo" : "mid";
      if (c !== cur) {
        if (cur === "hi" || cur === "lo") spans[cur].push(lab(start) + "–" + lab(i));
        cur = c; start = i;
      }
    }
    var out = [];
    if (spans.hi.length) out.push("適合 " + spans.hi.join("、"));
    if (spans.lo.length) out.push("太曬 " + spans.lo.join("、"));
    if (out.length) return out.join("；");
    return row.slice(4, 22).some(Number.isFinite) ? "8–17 點有點曬" : "8–17 點沒有遮陰資料";
  };

  window.ShadeHopFavs = {
    list: read,
    has: function (id) { return read().indexOf(id) >= 0; },
    toggle: function (id) {
      var ids = read(), i = ids.indexOf(id);
      if (i >= 0) ids.splice(i, 1); else ids.push(id);
      write(ids);
      return i < 0;
    },
    // A star toggle for one park: <button class="fav" data-fav="id">.
    button: function (id, withLabel) {
      var on = read().indexOf(id) >= 0;
      return '<button type="button" class="fav" data-fav="' + id + '" aria-pressed="' + on + '" title="' +
        (on ? "取消儲存" : "儲存這座公園") + '">' + STAR +
        (withLabel ? '<span class="fav-label">' + (on ? "已儲存" : "儲存") + "</span>" : "") + "</button>";
    },
  };

  // One handler for every star on the page, wherever it was rendered (cards, popups, park page).
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-fav]");
    if (!b || e.defaultPrevented) return;  // already handled (e.g. inside a map popup)
    e.preventDefault();
    var id = b.dataset.fav, on = window.ShadeHopFavs.toggle(id);
    if (on && window.ShadeHopTrack) window.ShadeHopTrack("fav_add", { park_id: id });
    toast(id, on, b.dataset.name);
  });

  // A short note at the bottom after a star is tapped: what was saved and where to find it (查看), or an
  // undo. The map page registers its own 已儲存 view (ShadeHopOpenSaved); on other pages 查看 goes to the map with it open.
  var toastEl = null, toastTimer = null;
  function toast(id, on, name) {
    var f = window.ShadeHopFavs;
    name = name || (f.nameOf && f.nameOf(id)) || "這座公園";
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "fav-toast";
      toastEl.setAttribute("role", "status");
      toastEl.setAttribute("aria-live", "polite");
      document.body.appendChild(toastEl);
      toastEl.addEventListener("click", function (e) {
        var b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.act === "undo") f.toggle(b.dataset.id);
        else if (window.ShadeHopOpenSaved) window.ShadeHopOpenSaved();
        else { var m = document.querySelector('meta[name="shadehop-root"]'); location.href = (m ? m.content : "./") + "?saved=1"; }
        hide();
      });
    }
    var esc = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
    toastEl.innerHTML = "<span>" + (on ? "已儲存「" : "已取消儲存「") + esc(name) + "」" +
      "</span>" +
      (on ? '<button type="button" data-act="view">查看</button>' : '<button type="button" data-act="undo" data-id="' + esc(id) + '">復原</button>');
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, 4000);
  }
  function hide() { if (toastEl) toastEl.classList.remove("show"); }
  // Stars changed in another tab, or on a park page before Back restored this one from the cache: say so,
  // so the stars, the map and the 已儲存 list are redrawn from storage.
  window.addEventListener("storage", function (e) { if (e.key === KEY) document.dispatchEvent(new CustomEvent("shadehop:favs")); });
  window.addEventListener("pageshow", function (e) { if (e.persisted) document.dispatchEvent(new CustomEvent("shadehop:favs")); });
  // Keep every star for the same park in sync after a change.
  document.addEventListener("shadehop:favs", function () {
    document.querySelectorAll("[data-fav]").forEach(function (b) {
      var on = window.ShadeHopFavs.has(b.dataset.fav);
      b.setAttribute("aria-pressed", String(on));
      b.title = on ? "取消儲存" : "儲存這座公園";
      var label = b.querySelector(".fav-label");
      // A button can carry shorter labels (data-on / data-off), e.g. on park pages.
      if (label) label.textContent = on ? (b.dataset.on || "已儲存") : (b.dataset.off || "儲存");
    });
  });
})();

/* Nearby parking / shop / charger / toilet links on iPhone and iPad. A maps.google.com link opens the
   Google Maps app, which ignores the link's centre (ll) and frames the results its own way, often
   with the park off to one side. Its own URL scheme takes a centre, so try that first, centred on
   the place; without the app installed nothing takes over the page, and the web link (which does
   honour ll) opens instead. */
(function () {
  "use strict";
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios) return;
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest('a[href^="https://maps.google.com/maps?"]');
    if (!a || e.defaultPrevented || e.button) return;
    var u = new URL(a.href), q = u.searchParams.get("q"), ll = u.searchParams.get("ll");
    if (!q || !ll) return;
    var NO_APP = "shadehop.noGmapsApp";
    try { if (localStorage.getItem(NO_APP) === "1") return; } catch (err) { /* storage blocked: try the app */ }
    e.preventDefault();
    var web = a.href, left = false, timer;
    var gone = function () { left = true; clearTimeout(timer); };
    document.addEventListener("visibilitychange", function once() {
      if (document.hidden) { gone(); document.removeEventListener("visibilitychange", once); }
    });
    window.addEventListener("pagehide", gone, { once: true });
    // Still here: no app (Safari showed "address is invalid"). Remember, so next time goes straight to the web.
    timer = setTimeout(function () {
      if (left) return;
      try { localStorage.setItem(NO_APP, "1"); } catch (err) { /* private mode */ }
      location.href = web;
    }, 1500);
    // With a centre the app searches around it, so "<park> <area> 附近的停車場" becomes just 停車場.
    location.href = "comgooglemaps://?q=" + encodeURIComponent(q.replace(/^.* 附近的/, "")) + "&center=" + ll + "&zoom=17";
  });
})();
