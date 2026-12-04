(function () {
  "use strict";

  var SLOT_START = 6 * 60, SLOT_MIN = 30, SLOTS = 24, TZ = 8;
  var SHADOW_MIN_ZOOM = 16, MAX_SHADOW_M = 600;
  var PARK_HREF = window.SHADEHOP_PARK_HREF || "parks/{id}/";
  function parkHref(id) { return PARK_HREF.replace("{id}", encodeURIComponent(id)); }
  var filters = { rain: false, shade: false, parking: false, fast: false, slow: false, toilet: false, confirmed: false };
  var view = "explore";  // 探索 (the map and its list) or 已儲存 (only the parks the parent starred)
  var Favs = window.ShadeHopFavs, I = window.ShadeHopIcon;
  var LIST_MAX = 60;
  var CHARGER_R = window.SHADEHOP_CHARGER_RADIUS_M || 500, PARKING_R = window.SHADEHOP_PARKING_RADIUS_M || 800;
  // Parks load per region as the map view reaches it; nobody has to pick a region first.
  var pendingPark = null, panelPushes = 0;  // a shared link's park, still waiting for its region; history entries the panel added
  var state = { date: null, slot: 8, user: null, features: [], playTimer: null, regions: [], loaded: {}, sort: "shade" };
  // Chargers are off until asked for (the map is about shade); the choice is remembered.
  var chargersOn = storeGet("shadehop.chargers") === "1";
  // Shadow casters are split into ~1 km tiles; only tiles in view are downloaded.
  var tiles = { index: null, deg: 0.01, data: {} };

  var $ = function (s) { return document.querySelector(s); };
  // Phones get a full-screen map with a bottom sheet (summary, list, filters, the tapped park).
  var phone = window.matchMedia("(max-width: 600px)");
  var css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };

  function slotLabel(i) {
    var m = SLOT_START + i * SLOT_MIN;
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }
  function taipeiNow() {
    var d = new Date(Date.now() + TZ * 3600000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  function month() { return Number(state.date.slice(5, 7)); }
  function slotDate() {
    // Middle of the selected slot, Asia/Taipei.
    var p = state.date.split("-").map(Number);
    var mins = SLOT_START + state.slot * SLOT_MIN + SLOT_MIN / 2;
    return new Date(Date.UTC(p[0], p[1] - 1, p[2], 0, mins) - TZ * 3600000);
  }
  function shadeAt(f) {
    var row = f.properties.timetable[String(month())];
    return row ? row[state.slot] : null;
  }
  function shadeClass(v) { return v === null || v === undefined ? "night" : v >= 0.6 ? "hi" : v >= 0.3 ? "mid" : "lo"; }
  // The answer a parent wants, in words (colour alone fails colour-blind users and bright sun).
  function verdict(v) { return window.ShadeHopVerdict(v, state.slot); }
  // The map and lists say what the park's card says: radar rain within the hour makes every park without cover 快下雨
  // (a colour of its own) and a partly covered one 半遮雨 (rain.js, soonWord() and answer()). Only while the time shown is the current half hour.
  var rainGrid = null;
  function isNowSlot() {
    var t = taipeiNow();
    return state.date === t.y + "-" + String(t.m).padStart(2, "0") + "-" + String(t.d).padStart(2, "0") && state.slot === Math.floor((t.min - 360) / 30);
  }
  function cover(p) { return window.ShadeHopRain.shelter({ rain: p.rain, indoor: p.indoor, covered: p.covered_ratio }); }
  // Will get wet, wholly or in part: not 適合 until the rain has passed.
  function soonRain(f) {
    var p = f.properties;
    return !!rainGrid && cover(p) !== "full" && isNowSlot() && window.ShadeHopRain.radarMm(rainGrid, spot(f), Date.now()) >= 1;
  }
  function parkVerdict(f) {
    var vd = verdict(shadeAt(f));
    return soonRain(f) ? window.ShadeHopRain.soonWord({ rain: f.properties.rain, indoor: f.properties.indoor, covered: f.properties.covered_ratio }, vd.cls) || vd : vd;
  }
  // 適合, as the map, its merged circles and the summary count it.
  function isGood(f) { var c = parkVerdict(f).cls; return c === "hi" || f.properties.rain === true && c !== "lo" && !soonRain(f); }
  function distM(a, b) {
    var r = Math.PI / 180, dl = (b[0] - a[0]) * r, dp = (b[1] - a[1]) * r;
    var h = Math.sin(dp / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dl / 2) ** 2;
    return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
  }

  // ------------------------------------------------------------------ map
  // Canvas draws hundreds of markers much faster than SVG on old phones.
  // tolerance widens every marker's tap area by 12px (a 10px dot becomes a ~44px target).
  var map = L.map("map", { zoomControl: true, preferCanvas: true, renderer: L.canvas({ tolerance: 12 }) });
  map.createPane("chargers").style.zIndex = 650;
  map.createPane("near").style.zIndex = 660;  // a park's nearby places sit above the charger layer
  // ------------------------------------------------------------ base map
  // OSM vector map (OpenFreeMap "Liberty") drawn by MapLibre inside Leaflet, simplified for this
  // map: no shop/bank/restaurant icons, no 3D buildings, Chinese-only labels. MapLibre needs
  // WebGL; without it (or if anything fails to load) we fall back to OSM image tiles. Those come from
  // the volunteer-run tile.openstreetmap.org, whose usage policy rules out busy sites relying on them,
  // so phones that can draw the vector map never request them.
  var VECTOR_STYLE = "https://tiles.openfreemap.org/styles/liberty";
  var MAPLIBRE = "static/vendor/maplibre-gl-5.24.0/", BRIDGE = "static/vendor/maplibre-gl-leaflet-0.1.4/leaflet-maplibre-gl.js";
  var DROP_LAYERS = /^(poi_r\d+|building-3d|natural_earth)$/;  // keep poi_transit (MRT/rail stations)
  var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

  var rasterLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: OSM_ATTR });
  function rasterBase() { if (!map.hasLayer(rasterLayer)) rasterLayer.addTo(map); }
  function baseNote(on) {
    var el = map.getContainer().querySelector(".map-loading");
    if (on && !el) { el = L.DomUtil.create("div", "map-loading", map.getContainer()); el.textContent = "地圖載入中…"; }
    if (el) el.hidden = !on;
  }
  function hasWebGL() {
    try {
      var c = document.createElement("canvas");
      return !!(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
    } catch (e) { return false; }
  }
  function loadScript(src) {
    return new Promise(function (ok, fail) {
      var el = document.createElement("script");
      el.src = src; el.onload = ok; el.onerror = fail;
      document.head.appendChild(el);
    });
  }
  function simplifyStyle(style) {
    style.layers = style.layers.filter(function (l) { return !DROP_LAYERS.test(l.id); });
    style.layers.forEach(function (l) {
      // Transit icons: rail/MRT stations and airports only - bus stops are clutter here.
      if (l.id === "poi_transit") {
        l.filter = ["match", ["get", "class"], ["airport", "rail", "railway"], true, false];
        l.layout["icon-image"] = ["match", ["get", "subclass"], "subway", "railway_metro", ["to-string", ["get", "class"]]];
      }
      var tf = l.layout && l.layout["text-field"];
      // Labels default to "pinyin + 漢字"; show the local (Chinese) name only.
      if (tf && JSON.stringify(tf).indexOf("name:latin") >= 0) {
        l.layout["text-field"] = ["coalesce", ["get", "name:nonlatin"], ["get", "name"]];
      }
    });
    // Symbols in layers higher in the stack are placed first, so stations win over street names.
    var i = style.layers.findIndex(function (l) { return l.id === "poi_transit"; });
    if (i >= 0) style.layers.push(style.layers.splice(i, 1)[0]);
    return style;
  }
  function vectorBase() {
    var css = document.createElement("link");
    css.rel = "stylesheet"; css.href = MAPLIBRE + "maplibre-gl.css";
    document.head.appendChild(css);
    Promise.all([
      fetch(VECTOR_STYLE).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }),
      loadScript(MAPLIBRE + "maplibre-gl.js").then(function () { return loadScript(BRIDGE); }),
    ]).then(function (res) {
      // With preloading the files can arrive before the map has its first view; the MapLibre map is
      // only created once Leaflet has one.
      return new Promise(function (ok) { map.whenReady(function () { ok(res); }); });
    }).then(function (res) {
      var gl = L.maplibreGL({
        style: simplifyStyle(res[0]),
        attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> ' + OSM_ATTR,
      }).addTo(map);
      var glMap = gl.getMaplibreMap();
      var drawn = false;
      // "idle" = style, tiles and labels for the current view are drawn.
      glMap.once("idle", function () {
        drawn = true;
        baseNote(false);
        if (map.hasLayer(rasterLayer)) map.removeLayer(rasterLayer);
      });
      // Still blank after 15 s (very slow network or tile server down): show the image map meanwhile.
      setTimeout(function () { if (!drawn) { rasterBase(); baseNote(false); } }, 15000);
    }).catch(function () { rasterBase(); baseNote(false); });
  }
  if (hasWebGL()) { baseNote(true); vectorBase(); } else rasterBase();
  var shadowLayer = L.layerGroup().addTo(map);
  var markerLayer = L.layerGroup().addTo(map);
  var markers = {};

  // Parents' reports (/api/reports): a park counts as a playground once at least two report one and
  // they outnumber the "no"s; a playground counts as gone once two report none and outnumber the "yes"es.
  // An admin's verdict (r.admin, set on /admin/) beats both the map data and the reports.
  var reports = {};
  function unsure(p) {
    var r = reports[p.id];
    if (r && r.admin && r.admin.verdict) return r.admin.verdict === "no";
    if (r && r.no >= 2 && r.no > r.yes) return true;
    if (p.kind !== "park") return false;
    return !(r && r.yes >= 2 && r.yes > r.no);
  }
  function reportNote(p) {
    var r = reports[p.id];
    if (!r) return "";
    if (r.admin && r.admin.verdict) return r.admin.verdict === "no" ? "・已確認沒有遊戲場" : "";
    if (r.yes >= 2 && r.yes > r.no) return "・" + r.yes + " 位家長回報有遊戲場";
    if (r.no >= 2 && r.no > r.yes) return "・" + r.no + " 位家長回報沒有遊戲場";
    return "";
  }

  function passes(f) {
    var p = f.properties;
    if (filters.rain && p.rain !== true) return false;
    if (filters.shade && !(p.rain === true || (shadeAt(f) || 0) >= 0.6)) return false;
    if (filters.parking && !(p.parking_display_m != null && p.parking_display_m <= 300)) return false;
    if (filters.fast && p.fast_nearest_m === null) return false;
    if (filters.slow && p.slow_nearest_m === null) return false;
    if (filters.toilet && !p.toilet) return false;
    if (view === "saved" && !Favs.has(p.id)) return false;
    if (filters.confirmed && unsure(p)) return false;  // play equipment unconfirmed (or reported gone)
    return true;
  }

  // Longest run of >= 60% shade between 08:00 and 17:00 (early-morning shade is not worth planning around).
  var bestDaytime = window.ShadeHopBest;  // favs.js: the same rule on every page

  // For a 太曬 park: the nearest confirmed playground within 1.5 km that is shaded (or rain-proof) at
  // the selected time.
  function sunnyAlternatives(f) {
    var alt = null, altD = 1500;
    state.features.forEach(function (g) {
      if (g === f || unsure(g.properties) || soonRain(g)) return;
      var vg = shadeAt(g);
      if (!(g.properties.rain === true || (vg !== null && vg !== undefined && vg >= 0.6))) return;
      var d = distM(f.geometry.coordinates, g.geometry.coordinates);
      if (d < altD) { altD = d; alt = g; }
    });
    if (!alt) return "";
    return '<div class="pp-alts"><button type="button" class="alt-park" data-goto="' + esc(alt.properties.id) + '">' + I("trees") + "<span>附近較陰涼：<u>" +
      esc(alt.properties.name) + "</u></span><b>" + Math.round(altD) + "m</b></button></div>";
  }

  // Nearby places in one row, each a button that draws them around the park on this map (Google Maps frames
  // a category search its own way, never around the park). Places with no data are left out, not shown as "—".
  // Four cells in one row (icon, what, distance); the lot's name is in its map popup and on the park page. Shared by the park
  // card and the phone list's cards.
  function nearTiles(p) {
    var near = function (icon, label, m, kind, what) {
      if (m === null || m === undefined) return "";
      return '<button type="button" class="pp-tile" data-near="' + kind + '" data-park="' + esc(p.id) + '" aria-pressed="' +
        String(nearShown === p.id + "|" + kind) + '" title="在地圖上看附近的' + esc(what) + '"><span>' + icon + '</span><em class="pp-lb">' +
        esc(label) + "</em><b>" + m + "m</b></button>";
    };
    var charge = p.fast_nearest_m !== null && p.fast_nearest_m !== undefined ? near(I("bolt"), "快充", p.fast_nearest_m, "charge", "快充")
      : near(I("plug"), "慢充", p.slow_nearest_m, "charge", "慢充");
    return near(I("parking"), "停車", p.parking_display_m, "parking", p.parking_display_name || "停車場") +
      near(I("toilet"), "廁所", p.toilet_m, "toilet", "廁所") + near(I("store"), "超商", p.shop_m, "shop", "超商") + charge;
  }

  // At most one line about rain and air on a park's card, and nothing when both are fine. Filled from what
  // has arrived; the open card is redrawn when the forecast or radar does.
  var rainGot = {}, RAIN_KEEP_MS = 180000;
  function conditions(f) {
    var p = f.properties, r = state.regions.find(function (x) { return x.id === p.region; });
    if (!window.ShadeHopRain || !r || !p.district) return null;
    var key = r.city + p.district, got = rainGot[key];
    if (!got || Date.now() - got.t > RAIN_KEEP_MS) {
      got = rainGot[key] = { t: Date.now(), w: got && got.w, r: got && got.r, a: got && got.a };
      // Each is drawn as it arrives: a slow one must not hold back the others.
      var show = function (k) { return function (x) { got[k] = x; if (view === "saved" || state.selected === p.id) render(); }; };
      window.ShadeHopRain.district("", r.city, p.district).then(show("w"));
      window.ShadeHopRain.radar("").then(show("r"));
      window.ShadeHopRain.air("").then(show("a"));
    }
    return got;
  }
  function spot(f) { var c = f.geometry.coordinates; return { lat: c[1], lng: c[0] }; }
  var dayChart = window.ShadeHopRain.chart;  // rain.js: the same chart on every page
  function rainDay(w, date) { return window.ShadeHopRain.day(w, date).filter(function (x) { return x.pop !== null; }); }

  function popupHtml(f) {
    // What a parent decides on at a glance: is it hot now, can we play in the rain, when is it
    // shadiest, are parking / toilets / chargers close. Everything else is on the park page.
    var p = f.properties, v = shadeAt(f), t = slotLabel(state.slot);
    var now = taipeiNow(), today = state.date === now.y + "-" + String(now.m).padStart(2, "0") + "-" + String(now.d).padStart(2, "0");
    var vd = verdict(v);
    var best = bestDaytime((p.timetable || {})[String(month())] || []);
    var places = nearTiles(p);
    // Once today's shadiest time has really passed (or it is dark), what helps is tomorrow's, as on the park page.
    var nowSlot = Math.floor((now.min - 360) / 30), dark = v === null || v === undefined, day = today ? "今天" : "這天", tom = null;
    if (today && state.slot >= 12 && (best ? nowSlot >= best.end_slot && state.slot >= best.end_slot : dark && nowSlot >= state.slot)) {
      tom = new Date(Date.UTC(now.y, now.m - 1, now.d + 1));
      best = bestDaytime((p.timetable || {})[String(tom.getUTCMonth() + 1)] || []);
      day = "明天";
    }
    var got = p.indoor === true ? null : conditions(f), air = got && today ? window.ShadeHopRain.airAt(got.a, spot(f)) : null;
    var airText = air && !air.kind ? "・" + (tom ? "現在" : "") + "空氣" + esc(air.word) + "（AQI " + air.aqi + "）" : "";
    var date = tom ? tom.toISOString().slice(0, 10) : state.date;
    var bars = got ? rainDay(got.w, date) : [], waiting = !!got && got.w === undefined, failed = !!got && got.w === null;
    var ans = window.ShadeHopRain.answer({ rain: p.rain, covered: p.covered_ratio, indoor: p.indoor, v: v, vd: vd, t: t, slot: state.slot, best: best, tom: tom, dark: dark, bars: bars, waiting: waiting,
      soon: !tom && today && nowSlot === state.slot && !!got && window.ShadeHopRain.radarMm(got.r, spot(f), Date.now()) >= 1 });
    var answer = '<div class="pp-answer ' + ans.cls + '"><b>' + esc(ans.head) + "</b><span>" + esc(ans.sub) + "</span></div>";
    var note = got && today ? window.ShadeHopRain.notice(tom || ans.soon ? null : got.r, spot(f), got.a, !!tom) : null;
    var ahead = (Date.parse(date + "T00:00:00Z") - Date.UTC(now.y, now.m - 1, now.d)) / 86400000;
    var dayWord = ahead === 1 ? "明天" : today ? "今天" : Number(date.slice(5, 7)) + "/" + Number(date.slice(8));
    var atNowHere = today && (tom || state.slot === Math.max(0, Math.min(SLOTS - 1, nowSlot)));
    var chart = '<div class="pp-day" data-date="' + date + '"><div class="pp-when">' +
      (phone.matches ? '<label class="pp-date"><span>' + dayWord + ' <i aria-hidden="true">▾</i></span><input type="date" value="' + date + '" aria-label="看哪一天"></label>'
        : "<b>" + dayWord + "的遮陰和降雨</b>") + "<small>遮陰為推估</small>" +
      (phone.matches && !atNowHere ? '<button type="button" class="pp-now">回到現在</button>' : "") + "</div>" +
      '<div class="pp-pick" role="slider" tabindex="0" aria-label="選時間" aria-valuemin="0" aria-valuemax="' + (SLOTS - 1) + '" aria-valuenow="' + state.slot +
      '" aria-valuetext="' + esc(ans.head + "，" + ans.sub) + '">' +
      dayChart((p.timetable || {})[String(Number(date.slice(5, 7)))] || [], bars, date, tom ? -1 : state.slot, p.district, waiting, failed) + "</div></div>";
    return '<div class="pp">' +
      '<div class="pp-head"><div><div class="pp-name">' + esc(p.name) + '</div><div class="pp-sub">' + esc(p.district) +
      (reportNote(p) || (unsure(p) ? "・遊具待確認" : "")) + (p.indoor === true ? "・室內" : "") + airText + "</div></div>" + Favs.button(p.id) + "</div>" +
      answer + (note ? '<p class="pp-rain ' + note.kind + '">' + esc(note.text) + "</p>" : "") + chart +
      (vd.cls === "lo" && !tom ? sunnyAlternatives(f) : "") +
      (places ? '<div class="pp-grid">' + places + "</div>" : "") +
      // Most parents looking at this card are deciding whether to go: navigating is the main action.
      '<div class="pp-btns">' + (p.nav ? '<a class="pp-btn primary" data-nav="' + esc(p.id) + '" href="' + esc(p.nav) + '" target="_blank" rel="noopener">導航</a>' : "") +
      '<a class="pp-btn' + (p.nav ? "" : " primary") + '" data-count="detail_click" data-count-park="' + esc(p.id) + '" href="' + parkHref(p.id) + '">詳情</a>' +
      '<button type="button" class="pp-btn" data-share="' + esc(p.id) + '">分享</button>' +
      (p.gmaps ? '<a class="pp-btn" data-count="review_click" data-count-park="' + esc(p.id) + '" href="' + esc(p.gmaps) + '" target="_blank" rel="noopener" title="Google 地圖上的評論">評論</a>' : "") +
      "</div></div>";
  }

  // From this zoom up, parks that suit the time are a larger green disc ringed in white (DOM markers);
  // further out they would be a heap of DOM icons, so they are canvas dots like the rest.
  var DISC_ZOOM = 14;
  var STAR_SIZE = 30;
  function starHtml(cls, size) {
    size = size || STAR_SIZE;
    return '<span class="mk-star v-' + cls + '" style="width:' + size + "px;height:" + size + 'px">' + I("star-on") + "</span>";
  }
  var discMode = null;

  // The park the parent tapped grows and lifts (a copy of its marker drawn on top), so it is clear
  // what was hit and which dot the open card belongs to. Canvas dots cannot animate, hence the copy.
  var picking = null;  // the finger on a card's chart, if any
  var looks = {}, redrawing = false, selMarker = null, selShown = null, selKey = null;
  function selectedId() {
    if (!phone.matches) return panelOpen() ? state.selected : null;
    var sp = document.getElementById("sheetPark");
    return sp && !sp.hidden ? state.selected : null;
  }
  // A park's marker, enlarged: html and scale for a copy drawn on top of the real one.
  function liftedLook(lk) {
    var d, inner;
    if (lk.html) { d = lk.size; inner = lk.html; }
    else if (lk.disc) { d = lk.size; inner = '<span class="' + lk.cls + '" style="width:' + d + 'px;height:' + d + 'px"></span>'; }
    else {
      d = 2 * lk.r + lk.weight;
      inner = '<span class="sel-dot" style="width:' + d + "px;height:" + d + "px;background:" + lk.fill + ";border:" + lk.weight + "px solid " + lk.stroke + '"></span>';
    }
    var scale = lk.html ? 1.4 : lk.disc ? 1.5 : Math.max(1.7, 20 / d);
    return { inner: inner, scale: scale, box: Math.ceil(d * scale) + 12 };
  }
  function drawSel() {
    if (redrawing) return;
    var id = selectedId(), lk = id && looks[id];
    if (!lk) { if (selMarker) map.removeLayer(selMarker); selMarker = selShown = null; return; }
    if (hoverId === id) hoverPark(null);
    var lf = liftedLook(lk), inner = lf.inner, scale = lf.scale, box = lf.box;
    var key = id + "|" + lk.ll + "|" + inner + scale;
    if (selMarker && selKey === key) return;  // unchanged: leave it, so a running pop is not cut short
    if (selMarker) map.removeLayer(selMarker);
    selKey = key;
    selMarker = L.marker(lk.ll, { interactive: false, keyboard: false, zIndexOffset: 3000, icon: L.divIcon({
      className: "mk-sel" + (selShown === id ? "" : " pop"), iconSize: [box, box], iconAnchor: [box / 2, box / 2],
      html: '<span class="mk-sel-in" style="--s:' + scale.toFixed(2) + '">' + inner + "</span>" }) }).addTo(map);
    selShown = id;
  }
  // Wider screens: pointing at a park in the list beside the map lifts its marker the same way, so the
  // parent sees where it is before choosing it.
  var hoverMarker = null, hoverId = null;
  function hoverPark(id) {
    if (id === hoverId) return;
    if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; }
    hoverId = null;
    var lk = id && id !== selectedId() && looks[id];
    if (!lk) return;
    var lf = liftedLook(lk);
    hoverMarker = L.marker(lk.ll, { interactive: false, keyboard: false, zIndexOffset: 2900, icon: L.divIcon({
      className: "mk-sel mk-hover pop", iconSize: [lf.box, lf.box], iconAnchor: [lf.box / 2, lf.box / 2],
      html: '<span class="mk-sel-in" style="--s:' + lf.scale.toFixed(2) + '">' + lf.inner + "</span>" }) }).addTo(map);
    hoverId = id;
  }
  // True while a finger zooms the map (below): the view changes every frame, so the redraws wait for the end.
  var zoomGesture = false;
  // Far out, parks close together are one circle. Its colour is the best that is there now and its number how many
  // parks are that colour (green: the same parks the summary counts). Each zoom step in splits the circles; from SPLIT_ZOOM every park stands alone.
  var SPLIT_ZOOM = 15, clusterLayer = L.layerGroup().addTo(map), clusters = [], clusterSeen = {};
  function mergePx(z) { return z >= SPLIT_ZOOM ? 0 : z >= 14 ? 40 : z >= 13 ? 48 : 54; }
  function zoomMode() { return Math.min(SPLIT_ZOOM, Math.floor(map.getZoom())); }
  map.on("zoomend", function () {
    if (zoomGesture) return;
    if (discMode !== null && zoomMode() !== discMode) drawMarkers(true);
  });
  // Groups by distance on screen at this zoom. Seeds are taken in file order, so groups stay put while panning and
  // when the selected time changes. Saved parks (stars) stay on their own.
  function groupParks(ordered, z) {
    var px = mergePx(z), grid = {}, all = [];
    ordered.slice().sort(function (a, b) { return a.i - b.i; }).forEach(function (o) {
      var c = o.f.geometry.coordinates, q = map.project([c[1], c[0]], z), gx = Math.floor(q.x / px), gy = Math.floor(q.y / px), best = null, bd = px * px;
      if (Favs.has(o.f.properties.id)) return;
      for (var x = gx - 1; x <= gx + 1; x++) for (var y = gy - 1; y <= gy + 1; y++) (grid[x + "_" + y] || []).forEach(function (g) {
        var d = (g.q.x - q.x) * (g.q.x - q.x) + (g.q.y - q.y) * (g.q.y - q.y);
        if (d < bd) { bd = d; best = g; }
      });
      if (!best) {
        best = { q: q, ll: [c[1], c[0]], os: [] };
        (grid[gx + "_" + gy] = grid[gx + "_" + gy] || []).push(best);
        all.push(best);
      }
      best.os.push(o);
    });
    return all.filter(function (g) { return g.os.length > 1; });
  }
  function clusterIcon(g, from) {
    var total = g.os.length, by = {};
    g.os.forEach(function (o) { var k = isGood(o.f) && o.cls !== "weak" ? "hi" : o.cls; by[k] = (by[k] || 0) + 1; });
    var cls = ["hi", "mid", "weak", "lo", "wet", "night"].find(function (k) { return by[k]; }), num = by[cls];
    var size = num < 10 ? 32 : num < 100 ? 36 : 42;
    if (cls !== "hi") size -= 4;
    var dx = from ? Math.round(from.x) : 0, dy = from ? Math.round(from.y) : 0;
var word = { hi: "適合", mid: "有點曬", weak: "不太曬", lo: "太曬", wet: "快下雨", night: "" }[cls];
    g.title = total + " 座公園" + (word ? "，" + num + " 座" + word : "") + "，放大來看";
    return L.divIcon({ className: "mk-cl-wrap", iconSize: [44, 44], iconAnchor: [22, 22],
      html: '<span class="mk-cl ' + cls + (from ? " split" : "") + '" style="width:' + size + "px;height:" + size + "px;--dx:" + dx + "px;--dy:" + dy + 'px">' + num + "</span>" });
  }
  function openCluster(g) {
    var b = L.latLngBounds(g.os.map(function (o) { var c = o.f.geometry.coordinates; return [c[1], c[0]]; }));
    var r = openStrip(), size = map.getSize(), z = map.getZoom();
    var tl = L.point(r.left + 24, r.top + 24), br = L.point(size.x - r.right + 24, size.y - r.bottom + 24);
    var to = Math.max(z + 1, Math.min(SPLIT_ZOOM, Math.max(z + 2, map.getBoundsZoom(b, false, tl.add(br)))));
    var c = map.project(b.getCenter(), to).add(br.subtract(tl).divideBy(2));
    map.setView(map.unproject(c, to), to);
  }
  // Circles are page elements, so only the ones near the view are made; panning adds the rest.
  function showClusters() {
    if (!clusters.length) return;
    var view = map.getBounds().pad(0.4);
    clusters.forEach(function (g) {
      if (g.m || !view.contains(g.ll)) return;
      g.m = L.marker(g.ll, { icon: clusterIcon(g, g.from), zIndexOffset: g.os.length });
      g.m.options.title = g.m.options.alt = g.title;
      g.m.options.bubblingMouseEvents = false;
      g.m.on("click", function () { openCluster(g); });
      g.m.addTo(clusterLayer);
    });
  }
  map.on("moveend", function () { if (!zoomGesture) showClusters(); });
  function drawMarkers(zoomed) {
    redrawing = true;
    markerLayer.clearLayers();
    clusterLayer.clearLayers();
    markers = {};
    looks = {};
    // Parks that suit the selected time stand out by size and a white ring, not by colour alone (a larger
    // disc, drawn last so they sit on top); 有點曬 is a smaller amber dot, and 太曬 parks a quiet ring, so a
    // midday map of mostly sunny parks is not a wall of red.
    var was = clusterSeen, z = discMode = zoomMode(), discs = z >= DISC_ZOOM;
    var ordered = state.features.filter(passes).map(function (f, i) {
      // Parks with unconfirmed equipment look like any other: parents read the map for shade. The card
      // still says 遊具待確認, and the 遊具已確認 filter hides them.
      var p = f.properties, cls = parkVerdict(f).cls;
      return { f: f, i: i, cls: cls, rank: cls === "hi" ? 5 : p.rain === true ? 3 : cls === "mid" ? 2 : 1 };
    }).sort(function (a, b) { return a.rank - b.rank; });
    clusters = z < SPLIT_ZOOM ? groupParks(ordered, z) : [];
    clusterSeen = {};
    var inGroup = {};
    clusters.forEach(function (g) {
      g.os.forEach(function (o) { inGroup[o.f.properties.id] = true; clusterSeen[o.f.properties.id] = g.ll; });
      // Zooming in: each piece slides out of the circle it was part of.
      var old = zoomed && was[g.os[0].f.properties.id];
      if (old && (old[0] !== g.ll[0] || old[1] !== g.ll[1])) g.from = map.project(old, z).subtract(g.q);
    });
    ordered.forEach(function (o) {
      var f = o.f, p = f.properties, cls = o.cls, ll = [f.geometry.coordinates[1], f.geometry.coordinates[0]], m;
      var rain = p.rain === true;
      if (Favs.has(p.id)) {
        // A saved park is a star instead of a dot: same colour (適合 / 有點曬 / 太曬), so the answer still reads.
        var star = starHtml(cls);
        m = L.marker(ll, { title: p.name + "（已儲存）", zIndexOffset: 2000, icon: L.divIcon({
          className: "mk-star-wrap", html: star, iconSize: [STAR_SIZE, STAR_SIZE], iconAnchor: [STAR_SIZE / 2, STAR_SIZE / 2] }) });
        looks[p.id] = { ll: ll, html: star, size: STAR_SIZE };
      } else if (cls === "hi" && discs) {
        var size = 22;
        m = L.marker(ll, { title: p.name, zIndexOffset: 1000, icon: L.divIcon({
          className: "mk-hi" + (rain ? " rain" : ""), html: "",
          iconSize: [size, size], iconAnchor: [size / 2, size / 2] }) });
        looks[p.id] = { ll: ll, disc: true, size: size, cls: "mk-hi" + (rain ? " rain" : "") };
      } else if (cls === "hi") {
        m = L.circleMarker(ll, { radius: rain ? 8 : 7, color: rain ? css("--a") : "#fff", weight: rain ? 3 : 2, fillColor: css("--hi"), fillOpacity: 1 });
      } else if (cls === "lo") {
        m = L.circleMarker(ll, { radius: rain ? 8 : 5, color: rain ? css("--a") : css("--lo"), weight: rain ? 3 : 1.5, fillColor: css("--surface"), fillOpacity: .9 });
      } else {
        // 有點曬, 不太曬 (low sun) and night: a plain filled dot (the brown edge keeps the amber visible on light map areas).
        // Smaller than 適合 (radius 7 + white ring): the dark edge reads as part of the dot, so equal radii looked bigger.
        var mid = cls === "mid";
        m = L.circleMarker(ll, { radius: rain ? 8 : 5, color: rain ? css("--a") : mid ? "#6b5000" : css("--surface"),
          weight: rain ? 3 : 1.5, fillColor: css(cls === "night" ? "--muted" : "--" + cls), fillOpacity: cls === "night" ? .85 : 1 });
      }
      m.options.bubblingMouseEvents = false;  // a tap on a park is not a tap on the empty map
      if (!looks[p.id]) looks[p.id] = { ll: ll, r: m.options.radius, fill: m.options.fillColor, stroke: m.options.color, weight: m.options.weight };
      // A tapped park opens in the bottom sheet (phones) or the side panel (wider screens).
      m.on("click", function () { showPark(f); });
      if (!inGroup[p.id]) m.addTo(markerLayer);
      markers[p.id] = m;
    });
    showClusters();
    redrawing = false;
    drawSel();
    if (phone.matches && state.selected && !$("#sheetPark").hidden) {
      var sel = state.features.find(function (x) { return x.properties.id === state.selected; });
      if (sel && passes(sel)) {  // the selected time changed, or the forecast arrived
        // Not under a finger: redrawing would take away the chart being slid on, or an open date picker.
        var busy = document.activeElement && document.activeElement.closest && document.activeElement.closest("#sheetPark .pp-date");
        if (picking) pickPaint(sel);
        else if (!busy) {
          var tall = $("#sheetPark").offsetHeight;
          parkCard(sel);
          if (sheetState === "half" && $("#sheetPark").offsetHeight !== tall) {
            setSheet("half");  // still shows all of it
            if (!viewMoved) goToPark(sel);  // and the park stays in the middle of what is left
          }
        }
      }
      else { closePark(); setSheet("peek"); }  // a filter just hid it
    }
    if (panelOpen() && state.selected) {
      var cur = state.features.find(function (x) { return x.properties.id === state.selected; });
      if (cur && passes(cur)) { if (picking) pickPaint(cur); else fillPanel(cur); }  // the selected time changed
      else closePanel({ keepFocus: true });  // a filter just hid it
    }
  }

  // ---------------------------------------------------------- live shadows
  function hull(pts) {
    pts = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var cross = function (o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); };
    var lo = [], up = [];
    pts.forEach(function (p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); });
    for (var i = pts.length - 1; i >= 0; i--) { var p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    up.pop(); lo.pop();
    return lo.concat(up);
  }

  function visibleTiles() {
    var b = map.getBounds().pad(0.3), d = tiles.deg, keys = [];
    for (var x = Math.floor(b.getWest() / d); x <= Math.floor(b.getEast() / d); x++) {
      for (var y = Math.floor(b.getSouth() / d); y <= Math.floor(b.getNorth() / d); y++) {
        var k = x + "_" + y;
        if (tiles.index && tiles.index[k]) keys.push(k);
      }
    }
    return keys;
  }

  // Before sunrise / after sunset there are no shadows to draw; without a cue the map would look
  // sunny everywhere. Tint it and say when the sun rises or sets on that date at that place.
  map.createPane("night").style.zIndex = 390;  // above base map, below shadows/markers
  map.getPane("night").style.pointerEvents = "none";
  var nightLayer = L.rectangle([[-85, -180], [85, 180]], { pane: "night", stroke: false, fillColor: "#0b1a33", fillOpacity: 0.28, interactive: false });

  function sunTimes(c) {
    // Minutes after local midnight when the sun crosses the horizon (refined to 1 minute).
    var p = state.date.split("-").map(Number), up = null, down = null, prev = null;
    function alt(min) { return sunPosition(new Date(Date.UTC(p[0], p[1] - 1, p[2], 0, min) - TZ * 3600000), c.lat, c.lng).altitude; }
    for (var m = 3 * 60; m <= 21 * 60; m += 1) {
      var a = alt(m);
      // Published sunrise/sunset: upper limb on the horizon incl. refraction (centre at -0.833 deg).
      if (prev !== null && prev <= -0.833 && a > -0.833 && up === null) up = m;
      if (prev !== null && prev > -0.833 && a <= -0.833) down = m;
      prev = a;
    }
    return { up: up, down: down };
  }
  function hhmm(m) { return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); }

  // "17:05 日落，已沒有陽光": the map's night label (wider screens) and the phone sheet's summary.
  function nightText(c) {
    var t = sunTimes(c), evening = SLOT_START + state.slot * SLOT_MIN >= 12 * 60;
    return evening ? (t.down !== null ? hhmm(t.down) + " 日落，已沒有陽光" : "日落後，已沒有陽光")
      : (t.up !== null ? hhmm(t.up) + " 日出，還沒有陽光" : "日出前，還沒有陽光");
  }
  function drawNight(sun, c) {
    var label = map.getContainer().querySelector(".map-night");
    if (sun.altitude > 0) {
      if (map.hasLayer(nightLayer)) map.removeLayer(nightLayer);
      if (label) label.hidden = true;
      return;
    }
    if (!map.hasLayer(nightLayer)) nightLayer.addTo(map);
    if (!label) { label = L.DomUtil.create("div", "map-night", map.getContainer()); label.setAttribute("role", "status"); }
    var evening = SLOT_START + state.slot * SLOT_MIN >= 12 * 60;
    label.innerHTML = I(evening ? "moon" : "sunrise") + nightText(c);
    label.hidden = false;
  }

  function drawShadows() {
    shadowLayer.clearLayers();
    var c = map.getCenter();
    var sun = sunPosition(slotDate(), c.lat, c.lng);
    drawNight(sun, c);
    drawRain();
    if (!tiles.index || map.getZoom() < SHADOW_MIN_ZOOM) return;
    if (sun.altitude <= 0) return;
    var k = 1 / Math.tan(sun.altitude * Math.PI / 180);
    var ux = -Math.sin(sun.azimuth * Math.PI / 180) * k, uy = -Math.cos(sun.azimuth * Math.PI / 180) * k;
    var mPerLng = 111320 * Math.cos(c.lat * Math.PI / 180), mPerLat = 110574;
    var view = map.getBounds().pad(0.3);
    var polys = [];
    var features = [];
    visibleTiles().forEach(function (k) { if (Array.isArray(tiles.data[k])) features = features.concat(tiles.data[k]); });
    features.forEach(function (f) {
      var ring = f.geometry.coordinates[0];
      var first = ring[0];
      if (!view.contains([first[1], first[0]])) return;
      var z0 = f.properties.z0, z1 = f.properties.z1;
      var l0 = Math.min(z0 * k, MAX_SHADOW_M), l1 = Math.min(z1 * k, MAX_SHADOW_M);
      var pts = [];
      ring.forEach(function (q) {
        pts.push([q[0] + ux / k * l0 / mPerLng, q[1] + uy / k * l0 / mPerLat]);
        pts.push([q[0] + ux / k * l1 / mPerLng, q[1] + uy / k * l1 / mPerLat]);
      });
      polys.push(hull(pts).map(function (q) { return [q[1], q[0]]; }));
    });
    if (polys.length) {
      // One multipolygon (each shadow its own polygon, not a hole of the first) filled with the
      // non-zero rule: hulls all wind the same way, so overlapping shadows render as their union
      // with one even shade instead of punching holes (even-odd) or stacking opacity.
      L.polygon(polys.map(function (ring) { return [ring]; }), {
        stroke: false, fillColor: "#1e283c", fillOpacity: 0.32, fillRule: "nonzero", interactive: false,
      }).addTo(shadowLayer);
    }
  }

  function loadCasters() {
    if (map.getZoom() < SHADOW_MIN_ZOOM) return drawShadows();
    if (tiles.index === null) {
      tiles.index = false;  // loading
      fetch("api/casters/index.json").then(function (r) { return r.json(); }).then(function (ix) {
        tiles.deg = ix.tile_deg; tiles.index = {};
        ix.tiles.forEach(function (k) { tiles.index[k] = true; });
        loadCasters();
      }).catch(function () { tiles.index = null; });
      return;
    }
    if (!tiles.index) return;
    visibleTiles().forEach(function (k) {
      if (tiles.data[k] !== undefined) return;
      tiles.data[k] = "loading";
      fetch("api/casters/" + k + ".geojson").then(function (r) { return r.json(); })
        .then(function (gj) { tiles.data[k] = gj.features; drawShadows(); })
        .catch(function () { delete tiles.data[k]; });
    });
    drawShadows();
  }

  // ------------------------------------------------------------------ list
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  var dupName = {};  // names shown more than once in the list get their district beside them
  function card(f) {
    var p = f.properties, v = shadeAt(f), row = p.timetable[String(month())] || [];
    var cells = row.map(function (x, i) {
      var vx = window.ShadeHopVerdict(x, i);
      return '<span class="' + vx.cls + (i === state.slot ? " cur" : "") + '" title="' + slotLabel(i) + " " + vx.text + '"></span>';
    }).join("");
    var vd = parkVerdict(f), note = reportNote(p) ? reportNote(p).slice(1) : unsure(p) ? "遊具待確認" : "";
    var sub = [state.user ? "距離你 " + kmLabel(distM(state.user, f.geometry.coordinates)) : "", p.district, v === null || v === undefined || vd.cls === "weak" ? "" : "遮陰 " + Math.round(v * 100) + "%",
      p.level === "A" ? "下雨可玩" : "", p.indoor === true ? "室內" : "", note].filter(Boolean).join("・");
    var at = [["停車", p.parking_display_m], ["廁所", p.toilet_m], ["超商", p.shop_m]].filter(function (x) { return x[1] !== null && x[1] !== undefined; })
      .map(function (x) { return "<span>" + x[0] + " <b>" + x[1] + "m</b></span>"; }).join("");
    return '<article class="card hrow' + (state.selected === p.id ? " selected" : "") + '" data-park="' + esc(p.id) + '">' +
      '<div class="hrow-top"><h3><button type="button" class="card-name" data-focus="' + esc(p.id) + '">' + esc(p.name) + "</button></h3>" + Favs.button(p.id) + "</div>" +
      '<p class="hrow-sub"><span class="vword ' + vd.cls + '">' + vd.word + "</span>" + esc(sub) + "</p>" +
      '<div class="timeline" role="img" aria-label="' + esc(state.date.slice(5).replace("-", "/") + " 遮陰：" + window.ShadeHopStripText(row)) + '">' + cells + "</div>" +
      (at ? '<p class="hrow-near">' + at + "</p>" : "") + "</article>";
  }

  // One park in the panel beside the map: shade verdict, name, a one-line answer and the day's shade as a thin strip.
  function prow(f) {
    var p = f.properties, vd = parkVerdict(f), row = p.timetable[String(month())] || [];
    var cells = row.map(function (x, i) {
      return '<i class="' + window.ShadeHopVerdict(x, i).cls + (i === state.slot ? " cur" : "") + '"></i>';
    }).join("");
    var note = reportNote(p) ? reportNote(p).slice(1) : unsure(p) ? "遊具待確認" : "";
    var sub = [p.district, shadeAt(f) === null || shadeAt(f) === undefined || vd.cls === "weak" ? "" : "遮陰 " + Math.round(shadeAt(f) * 100) + "%", p.level === "A" ? "下雨可玩" : "", note,
      state.user ? "距離你 " + kmLabel(distM(state.user, f.geometry.coordinates)) : ""].filter(Boolean).join("・");
    return '<div class="prow' + (state.selected === p.id ? " sel" : "") + '" data-prow="' + esc(p.id) + '">' +
      '<button type="button" class="prow-go" data-prow-go="' + esc(p.id) + '"><span class="prow-l1"><b>' + esc(p.name) + "</b></span>" +
      '<small><span class="vword ' + vd.cls + '">' + vd.word + "</span>" + esc(sub) + '</small><span class="pstrip" role="img" aria-label="' + esc(state.date.slice(5).replace("-", "/") + " 遮陰：" + window.ShadeHopStripText(row)) + '">' + cells + "</span></button>" +
      Favs.button(p.id) + "</div>";
  }

  function inView(f) {
    var c = f.geometry.coordinates;
    return map.getBounds().contains([c[1], c[0]]);
  }

  function drawList() {
    // 已儲存 lists every saved park, wherever it is; otherwise only parks in view.
    var fs = state.features.filter(function (f) { return passes(f) && (view === "saved" || inView(f)); });
    var near = state.sort === "near" && state.user;
    fs.sort(function (a, b) {
      if (near) return distM(state.user, a.geometry.coordinates) - distM(state.user, b.geometry.coordinates);
      var ra = a.properties.rain === true ? 1 : 0, rb = b.properties.rain === true ? 1 : 0;
      var wa = soonRain(a) ? 0 : 1, wb = soonRain(b) ? 0 : 1;
      var ca = unsure(a.properties) ? 0 : 1, cb = unsure(b.properties) ? 0 : 1;
      // Rain-proof first, then confirmed playgrounds before parks whose equipment is unsure, then shade now.
      return rb - ra || cb - ca || wb - wa || (shadeAt(b) || 0) - (shadeAt(a) || 0);
    });
    $("#count").textContent = view === "saved" ? "已儲存（" + fs.length + "）"
      : (fs.length ? "這個範圍有 " + fs.length + " 座公園" : "沒有符合的公園") + "（" + state.date.slice(5).replace("-", "/") + " " + slotLabel(state.slot) + "）";
    dupName = {};
    fs.slice(0, LIST_MAX).forEach(function (f) { dupName[f.properties.name] = (dupName[f.properties.name] || 0) + 1; });
    var asRows = !phone.matches;  // wider screens: compact rows in the panel beside the map; phones: cards in the sheet
    var html = fs.slice(0, LIST_MAX).map(asRows ? prow : card).join("");
    if (fs.length > LIST_MAX) html += '<p class="muted">還有 ' + (fs.length - LIST_MAX) + " 處，放大地圖可以縮小範圍。</p>";
    if (!fs.length && view === "saved") {
      html = "";  // the 已儲存 panel says it
    } else if (!fs.length) {
      var covered = state.regions.some(function (r) { return regionInView(r); });
      html = covered ? (asRows ? emptyHelp() : "")  // phones: the summary above the list already says why and what to try
        : '<p class="muted">這個範圍還沒有資料。目前收錄：' + state.regions.map(function (r) { return r.city + (r.name !== r.city ? r.name : ""); }).join("、") + "。</p>";
    }
    // While a park's card is open (and until the map is back where it was) the rows stay as they were: the map
    // moving to the park would otherwise rewrite the list as it slides away.
    if (!(asRows && listHold)) {
      $("#pcount").textContent = $("#count").textContent;
      if (asRows) hoverPark(null);  // its row is being replaced
      (asRows ? $("#plist") : $("#list")).innerHTML = html;
    }
    document.body.classList.toggle("list-empty", !fs.length && view !== "saved");
    updateSummary(fs);
    var anyFilter = Object.keys(filters).some(function (k) { return filters[k]; });
    mapEmpty(!fs.length && anyFilter && view !== "saved" && state.regions.some(function (r) { return regionInView(r); }));
  }

  // No park in view matches: say which filters are on (each removable), when shade comes back, and
  // the nearest match outside the view.
  var FILTER_LABEL = { rain: "下雨可玩", shade: "此時有遮陰", confirmed: "遊具已確認", parking: "停車 ≤ 300m",
    fast: CHARGER_R + "m 內有快充", slow: CHARGER_R + "m 內有慢充", toilet: "附近有廁所" };
  // Next half-hour today with shade for some park in view (other filters kept), or -1.
  function nextShadeSlot() {
    var keep = state.slot, found = -1;
    for (var i = state.slot + 1; i < SLOTS && found < 0; i++) {
      state.slot = i;
      var n = state.features.filter(function (f) { return inView(f) && passes(f); }).length;
      if (n) found = i;
    }
    state.slot = keep;
    return found;
  }
  function mapEmpty(show) {
    var el = map.getContainer().querySelector(".map-empty");
    if (!show) { if (el) el.hidden = true; return; }
    if (!el) {
      el = L.DomUtil.create("div", "map-empty", map.getContainer()); el.setAttribute("role", "status");
      L.DomEvent.disableClickPropagation(el);  // a tap here is not a tap on the map
      el.addEventListener("click", function (e) {
        var j = e.target.closest("[data-jump]"), c = e.target.closest("[data-clear]"), g = e.target.closest("[data-goto]");
        if (j) { state.slot = Number(j.dataset.jump); $("#slot").value = state.slot; atNow = false; render(); }
        if (c) clearFilter("all");
        if (g) focusPark(g.dataset.goto);
      });
    }
    el.textContent = "這裡沒有符合的公園";
    el.hidden = false;
  }

  // Nothing in view matches: one line and up to three ways out, said the same way in the sheet and the panel.
  function noMatch() {
    var on = Object.keys(filters).some(function (k) { return filters[k]; });
    var next = filters.shade ? nextShadeSlot() : -1;
    var near = on ? nearestMatch() : null;
    return "<b>這裡沒有符合的公園</b>" + '<span class="sum-acts">' +
      (next >= 0 ? '<button type="button" class="chip" data-jump="' + next + '">' + slotLabel(next) + " 起有遮陰</button>" : "") +
      (near ? '<button type="button" class="chip" data-goto="' + esc(near.f.properties.id) + '">最近一座 ' + kmLabel(near.d) + "</button>" : "") +
      (on ? '<button type="button" class="chip" data-clear="all">取消篩選</button>' : "") + "</span>";
  }
  function emptyHelp() { return '<div class="empty">' + noMatch() + "</div>"; }
  // The closest park that passes the filters, measured from the user (if located) or the map centre.
  function nearestMatch() {
    var c = map.getCenter(), ref = state.user || [c.lng, c.lat], best = null, bestD = Infinity;
    state.features.forEach(function (f) {
      if (!passes(f)) return;
      var d = distM(ref, f.geometry.coordinates);
      if (d < bestD) { bestD = d; best = f; }
    });
    return best ? { f: best, d: bestD } : null;
  }
  function kmLabel(d) { return d < 1000 ? Math.round(d) + "m" : (d / 1000).toFixed(1) + " km"; }
  function clearFilter(k) {
    Object.keys(filters).forEach(function (x) {
      if (k !== "all" && x !== k) return;
      filters[x] = false;
      var b = document.querySelector('[data-filter="' + x + '"]');
      if (b) b.setAttribute("aria-pressed", "false");
    });
    render();
  }

  // Coalesce redraws to one per animation frame, so dragging the time slider stays smooth on slow phones.
  // Moving the map only changes the list and shadows (markers depend on the zoom, not the view).
  var pending = null;
  function render(viewOnly) {
    $("#slotOut").textContent = slotLabel(state.slot);
    if (state.date) dateLabel();
    var full = !viewOnly || pending === "full";
    if (pending) { pending = full ? "full" : "view"; return; }
    pending = full ? "full" : "view";
    requestAnimationFrame(function () {
      if (!map._loaded) { pending = null; return; }  // data beat the map's first view, which draws everything itself
      if (pending === "full") drawMarkers();
      pending = null;
      drawShadows();
      drawList();
      drawSaved();
    });
  }

  // -------------------------------------------------------------- controls
  function setNow() {
    var t = taipeiNow();
    state.date = t.y + "-" + String(t.m).padStart(2, "0") + "-" + String(t.d).padStart(2, "0");
    state.slot = Math.max(0, Math.min(SLOTS - 1, Math.floor((t.min - SLOT_START) / SLOT_MIN)));
    $("#date").value = state.date;
    $("#slot").value = state.slot;
    var early = t.min < SLOT_START, late = t.min >= SLOT_START + SLOTS * SLOT_MIN;
    atNow = !(early || late);
  }
  var atNow = true;  // any manual time change leaves "now"

  $("#slot").addEventListener("input", function (e) { state.slot = Number(e.target.value); atNow = false; render(); });
  $("#date").addEventListener("change", function (e) { if (e.target.value) { state.date = e.target.value; atNow = false; render(); } });
  $("#nowBtn").addEventListener("click", function () { setNow(); render(); });
  $("#playBtn").addEventListener("click", function (e) {
    var btn = e.currentTarget;
    if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; btn.setAttribute("aria-pressed", "false"); return; }
    btn.setAttribute("aria-pressed", "true");
    state.playTimer = setInterval(function () {
      state.slot = (state.slot + 1) % SLOTS; $("#slot").value = state.slot; render();
    }, 700);
  });
  // Wide screens: the filter row fades at the right edge only while there's more of it that way.
  var chipRow = $("#chipsMain");
  function markCut() { chipRow.classList.toggle("cut", chipRow.scrollLeft + chipRow.clientWidth < chipRow.scrollWidth - 2); }
  chipRow.addEventListener("scroll", markCut, { passive: true });
  window.addEventListener("resize", markCut);
  requestAnimationFrame(markCut);
  document.querySelectorAll("[data-filter]").forEach(function (b) {
    b.addEventListener("click", function () {
      var k = b.dataset.filter; filters[k] = !filters[k];
      if (filters[k] && window.ShadeHopTrack) window.ShadeHopTrack("filter_use", { detail: k });
      b.setAttribute("aria-pressed", String(filters[k]));
      if ((k === "fast" || k === "slow") && filters[k] && !chargersOn) setChargers(true);  // show what the filter is about
      render();
    });
  });
  function setSort(mode) {
    state.sort = mode;
    document.querySelectorAll("[data-sort]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.sort === mode)); });
    $("#sortNote").textContent = mode === "near" ? "依離你的直線距離排序" : "推薦順序：下雨可玩 → 遊具已確認 → 此時遮陰多";
    render(true);
  }
  document.querySelectorAll("[data-sort]").forEach(function (b) {
    b.addEventListener("click", function () {
      // "Nearest" needs the user's position; ask for it the first time.
      if (b.dataset.sort === "near" && !state.user) { if (locateBtn) locate(locateBtn); return; }
      setSort(b.dataset.sort);
    });
  });
  // ------------------------------------------------------- nearby places
  // 停車 / 廁所 / 超商 / 充電 on a park card: those places around the park, the park in the middle.
  var nearLayer = L.layerGroup().addTo(map), nearShown = null, parkCache = {}, nearRows = [];
  var NEAR = {
    parking: { label: "停車場", icon: "parking" }, toilet: { label: "公廁", icon: "toilet" },
    shop: { label: "便利商店", icon: "store" }, charge: { label: "充電站", icon: "bolt" },
  };
  function parkDetail(id) {
    if (!parkCache[id]) parkCache[id] = fetch("api/parks/" + encodeURIComponent(id) + ".json").then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    }).then(function (d) {
      if (!window.ShadeHopLots || !d.location) return d;
      return window.ShadeHopLots.ready("").then(function (lots) {
        // Lots added on the admin page since the data was built go in by distance, ahead of nameless ones.
        var list = (d.parking || []).slice().sort(function (a, b) { return a.display_rank - b.display_rank; });
        window.ShadeHopLots.near(lots, d.location, list).forEach(function (lot) {
          var i = 0;
          while (i < list.length && !window.ShadeHopLots.goesBefore(lot, list[i])) i++;
          list.splice(i, 0, lot);
        });
        list.forEach(function (q, i) { q.display_rank = i; });
        d.parking = list;
        return d;
      });
    }).catch(function (e) { delete parkCache[id]; throw e; });
    return parkCache[id];
  }
  function nearPlaces(d, kind) {
    var a = d.amenities || {}, one = function (x) { return x && x.value && x.location ? [x] : []; };
    if (kind === "parking") return (d.parking || []).slice().sort(function (a, b) { return a.display_rank - b.display_rank; }).slice(0, 5);
    if (kind === "charge") return d.chargers || [];
    if (kind === "toilet") return one(a.toilet);
    return one(a.convenience_store);
  }
  function placeName(x, kind) {
    if (kind === "parking" && x.display_name) return x.display_name;
    var n = (x.name || "").trim();
    return n && n !== x.kind_label ? n : NEAR[kind].label;
  }
  function placeLink(x, kind, area) {
    // A named place: Google's own listing for it (name and area find that very spot).
    var ll = x.location.lat + "," + x.location.lng;
    if (x.google_place_id) return "https://www.google.com/maps/search/?api=1&query=" + ll + "&query_place_id=" + encodeURIComponent(x.google_place_id);
    return "https://maps.google.com/maps?q=" + encodeURIComponent(placeName(x, kind) + " " + area) + "&ll=" + ll + "&sll=" + ll + "&z=18";
  }
  function placeRoute(x, kind, area) {
    // Directions straight to it. A nameless lot or toilet goes by its coordinates: searching just
    // "停車場" made the Google Maps app list the lots around the phone instead of this one.
    // Every pin's one button is directions, a lot Google knows included. A place ID pins the very spot
    // (a name alone can match a sister lot); its destination must be the name, as coordinates there
    // showed bare numbers in mobile Safari.
    var named = placeName(x, kind) !== NEAR[kind].label && placeName(x, kind) !== "未具名停車點";
    return "https://www.google.com/maps/dir/?api=1&destination=" +
      encodeURIComponent(x.google_place_id ? (named ? placeName(x, kind) : NEAR[kind].label)
        : named ? placeName(x, kind) + " " + ((x.official || {}).address || area) : x.location.lat + "," + x.location.lng) +
      (x.google_place_id ? "&destination_place_id=" + encodeURIComponent(x.google_place_id) : "");
  }
  // Bottom edge of the floating filters, measured from the top of the map.
  function overlayBottom() {
    return Math.max(0, $(".controls").getBoundingClientRect().bottom - map.getContainer().getBoundingClientRect().top);
  }
  function clearNear() {
    nearLayer.clearLayers();
    nearRows = [];
    edgeRows = []; drawEdges();
    var pn = document.getElementById("panelNear");
    if (pn) { pn.hidden = true; pn.innerHTML = ""; }
    if (!nearShown) return;
    nearShown = null;
    document.querySelectorAll("[data-near][aria-pressed=true]").forEach(function (b) { b.setAttribute("aria-pressed", "false"); });
  }
  // Places that stay off screen: the overview stops zooming out where the shade still draws, so a far
  // charger or lot gets an arrow at the edge of the open map strip instead, pointing the way with its
  // distance. Tapping it brings the park and that place into view together.
  var edgeRows = [], edgeBox = document.createElement("div"), edgeRaf = 0;
  edgeBox.className = "near-edge";
  map.getContainer().appendChild(edgeBox);
  L.DomEvent.disableClickPropagation(edgeBox);
  // The part of the map nobody's covering: below the floating chips, above the sheet on a phone.
  // The arrows also keep clear of the map's own corner controls (zoom, locate, legend, charger toggle).
  function openStrip() {
    var size = map.getSize(), box = map.getContainer().getBoundingClientRect();
    var r = { left: 0, top: overlayBottom(), right: size.x, bottom: size.y };
    if (phone.matches) r.bottom = Math.min(r.bottom, sheet.getBoundingClientRect().top - box.top);
    var corner = function (sel, f) {
      var c = map.getContainer().querySelector(sel), b = c && c.firstElementChild && c.getBoundingClientRect();
      if (b && b.width && b.height) f(b);
    };
    corner(".leaflet-top.leaflet-left", function (b) { r.left = Math.max(r.left, b.right - box.left); });
    corner(".leaflet-top.leaflet-right", function (b) { r.right = Math.min(r.right, b.left - box.left); });
    corner(".leaflet-bottom.leaflet-left", function (b) { r.bottom = Math.min(r.bottom, b.top - box.top); });
    return r;
  }
  function drawEdges() {
    if (edgeRaf) return;
    edgeRaf = requestAnimationFrame(function () {
      edgeRaf = 0;
      var r = openStrip(), html = "";
      if (edgeRows.length && r.bottom - r.top > 80) {
        var cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2, mx = 40, my = 22, far = {};
        // One arrow per kind: the nearest of that kind that is off screen.
        edgeRows.forEach(function (row, i) {
          var p = map.latLngToContainerPoint(row.mk.getLatLng());
          if (p.x > r.left + 12 && p.x < r.right - 12 && p.y > r.top + 12 && p.y < r.bottom - 12) return;
          var o = far[row.k];
          if (!o || row.x.distance_m < edgeRows[o.i].x.distance_m) far[row.k] = { i: i, p: p };
        });
        Object.keys(far).forEach(function (k) {
          var o = far[k], row = edgeRows[o.i], dx = o.p.x - cx, dy = o.p.y - cy;
          var hw = (r.right - r.left) / 2 - mx, hh = (r.bottom - r.top) / 2 - my;
          var t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
          var deg = Math.atan2(dy, dx) * 180 / Math.PI;
          html += '<button type="button" class="near-edge-btn ' + row.k + (row.fast ? " fast" : "") + '" data-edge="' + o.i + '" style="left:' +
            Math.round(cx + dx * t) + "px;top:" + Math.round(cy + dy * t) + 'px" aria-label="' + esc(row.title + " 在畫面外，離公園 " + row.x.distance_m + "m，移過去看") + '">' +
            '<span class="near-edge-dir" style="transform:rotate(' + Math.round(deg) + 'deg)" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M1.5 6h8.5M6.5 2.5L10 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
            I(row.icon) + "<b>" + row.x.distance_m + "m</b></button>";
        });
      }
      edgeBox.innerHTML = html;
      edgeBox.classList.toggle("solo", /\|all$/.test(nearShown || ""));
    });
  }
  map.on("move zoom moveend", drawEdges);
  window.addEventListener("resize", drawEdges);
  edgeBox.addEventListener("click", function (e) {
    var b = e.target.closest("[data-edge]"), row = b && edgeRows[Number(b.dataset.edge)];
    if (!row) return;
    var f = state.selected && state.features.find(function (x) { return x.properties.id === state.selected; });
    var ll = row.mk.getLatLng(), pts = [ll];
    if (f) pts.push(L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]));
    var r = openStrip(), size = map.getSize();
    map.once("moveend", function () { row.mk.openPopup(); });
    map.fitBounds(L.latLngBounds(pts), { maxZoom: map.getZoom(), paddingTopLeft: [50, r.top + 40], paddingBottomRight: [50, size.y - r.bottom + 40] });
  });
  // A tile expands its kind to every place nearby; tapping it again goes back to the overview.
  function showNear(btn) {
    var id = btn.dataset.park, kind = btn.dataset.near;
    if (nearShown === id + "|" + kind) { phone.matches || panelOpen() ? nearFor(id, "all", { fit: false }) : clearNear(); return; }
    btn.classList.add("busy");
    nearFor(id, kind, { fit: true }).then(function () { btn.classList.remove("busy"); });
  }
  // kind "all": the nearest parking, toilet, shop and charger, shown as soon as a park is tapped on a
  // phone (where to park and where the toilet is are the next questions); a kind: all of that kind.
  function nearItems(d, kind) {
    var items = [];
    (kind === "all" ? ["parking", "toilet", "shop", "charge"] : [kind]).forEach(function (k) {
      var list = nearPlaces(d, k), picked;
      var fast = k === "charge" ? list.filter(function (x) { return x.speed === "fast" || x.speed === "both"; }) : [];
      if (kind === "all") picked = (fast.length ? fast : list).slice(0, 1);  // the charger its tile names: nearest fast first
      else {
        picked = list.slice(0, 6);
        if (fast.length && picked.indexOf(fast[0]) < 0) picked.push(fast[0]);  // keep the tile's 快充 in the list
      }
      picked.forEach(function (x) { items.push({ x: x, k: k }); });
    });
    return items;
  }
  // The strip of map the floating chips and the sheet leave open: [top, bottom] padding in pixels.
  function nearPad() {
    var mapBox = map.getContainer().getBoundingClientRect();
    var top = overlayBottom() + 24;
    var bottom = phone.matches ? mapBox.bottom - (window.innerHeight - sheetMetrics().half - sheetGap()) + 24 : 40;
    return [Math.max(40, top), Math.max(40, bottom)];
  }
  // The zoom the overview of a park's nearest places wants: at most z, only less when a place would be
  // off screen, and never out past where the shade stops drawing.
  function overviewZoom(c, items, z) {
    var pts = [c];
    items.forEach(function (it) {
      var ll = L.latLng(it.x.location.lat, it.x.location.lng);
      pts.push(ll, L.latLng(2 * c.lat - ll.lat, 2 * c.lng - ll.lng));
    });
    var pad = nearPad(), bz = map.getBoundsZoom(L.latLngBounds(pts), false, L.point(110, pad[0] + pad[1]));
    return Math.min(z, Math.max(SHADOW_MIN_ZOOM, Math.floor(bz)));
  }
  // A tapped park: move to it once, at the zoom its overview ends up at, instead of zooming in to street
  // level and then back out when the nearby places arrive. The places usually come from cache or within
  // a moment; if they are slow, go anyway and let nearFor's check zoom out as before.
  function goToPark(f) {
    var id = f.properties.id, c = L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]);
    var z = Math.max(map.getZoom(), PARK_ZOOM), done = false;
    var go = function (zz) { if (done) return; done = true; clearTimeout(t); if (state.selected === id) centreOn(c, zz); };
    var t = setTimeout(function () { go(z); }, 400);
    parkDetail(id).then(function (d) { go(done ? z : overviewZoom(c, nearItems(d, "all"), z)); }, function () { go(z); });
  }
  function nearFor(id, kind, opt) {
    var f = state.features.find(function (x) { return x.properties.id === id; });
    if (!f) return Promise.resolve();
    return parkDetail(id).then(function (d) {
      if (kind === "all" ? state.selected !== id : false) return;  // the parent moved on meanwhile
      clearNear();
      var items = nearItems(d, kind);
      if (!items.length) { if (kind !== "all") mapToast("附近沒有" + NEAR[kind].label + "的資料"); return; }
      nearShown = id + "|" + kind;
      if (kind !== "all") document.querySelectorAll('[data-near="' + kind + '"][data-park="' + CSS.escape(id) + '"]').forEach(function (b) { b.setAttribute("aria-pressed", "true"); });
      var c = L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]), area = d.region ? d.region.city + (d.region.district !== d.region.city ? d.region.district : "") : "";
      var pts = [c], rows = [];
      items.forEach(function (it) {
        var x = it.x, k = it.k, ll = L.latLng(x.location.lat, x.location.lng), fast = x.speed === "fast" || x.speed === "both";
        var icon = k === "charge" ? (fast ? "bolt" : "plug") : NEAR[k].icon;
        // Mirror each place through the park too, so fitting the box keeps the park in the middle.
        pts.push(ll, L.latLng(2 * c.lat - ll.lat, 2 * c.lng - ll.lng));
        var lot = k === "parking";
        var nameless = lot && (!x.display_name || x.display_name === "未具名停車點");
        // A parking pin says one thing: what it is, whether it costs, and where to open it. Registry,
        // fare and hours stay on the park page and in the API; Google's page has the rest.
        var title = nameless ? "停車場・離公園 " + x.distance_m + "m" : placeName(x, k);
        var sub = lot ? (x.fee ? { yes: "收費", no: "免費" }[x.fee] || "" : "")
          : "離公園 " + x.distance_m + "m（直線）" + (k === "charge" && x.speed_label ? "・" + x.speed_label : "");
        var go = function (href, label, primary) {
          return '<a class="pp-btn' + (primary ? " primary" : "") + '" href="' + esc(href) + '" target="_blank" rel="noopener">' + label + "</a>";
        };
        // The main link for this place, as the map popup words it and as the panel row does (shorter).
        // [link, popup wording, row wording, row's spoken label]: a Google place page is not directions.
        // A nameless lot Google doesn't know may be a stray map point, so it searches the area instead.
        var main = lot && nameless && !x.google_place_id
          ? [placeLink({ name: d.name + " 附近停車場", location: x.location }, k, area), "搜尋附近停車場", "搜尋", "在 Google 地圖搜尋附近的"]
          : [placeRoute(x, k, area), "導航", "導航", "導航到"];
        // One action per pin: the directions page already shows the place, so no second "view" link.
        var btns = go(main[0], main[1], true);
        var mk = L.marker(ll, { pane: "near", keyboard: true, title: placeName(x, k) + " " + x.distance_m + "m", icon: L.divIcon({ className: "near-mk " + k + (fast ? " fast" : "") + (kind === "all" ? " solo" : "") + (x.distance_m < 25 ? " close" : ""),
          html: '<span class="near-in">' + I(icon) + "<b>" + x.distance_m + "m</b></span>", iconSize: [0, 0], iconAnchor: [0, 0] }) })
          .bindPopup('<div class="near-pop"><strong>' + esc(title) + "</strong>" +
            (sub ? '<span class="muted">' + esc(sub) + "</span>" : "") +
            '<div class="near-btns">' + btns + "</div></div>",
            { className: "near-popup", closeButton: false, autoPanPaddingTopLeft: L.point(16, overlayBottom() + 12),
              autoPanPaddingBottomRight: L.point(16, phone.matches ? sheetMetrics().half + 16 : 16) })
          .addTo(nearLayer);
        rows.push({ mk: mk, k: k, fast: fast, icon: icon, title: nameless ? "停車場" : title, x: x, href: main[0], go: main[2], say: main[3],
          sub: lot ? (sub ? sub + "・" : "") + "離公園 " + x.distance_m + "m" : sub });
      });
      // Fit them into the strip of map the floating chips and the sheet leave open. The overview only
      // zooms out when a place would be off screen, never in past where the park put it, and never out
      // past where the shade stops drawing: what's still off screen then gets an arrow at the edge.
      var np = nearPad();
      var b = L.latLngBounds(pts), pad = { paddingTopLeft: [40, np[0]], paddingBottomRight: [70, np[1]] };
      if (panelOpen()) renderNearList(id, kind, rows);
      edgeRows = rows; drawEdges();
      if (opt.fit) { pad.maxZoom = 18; map.fitBounds(b, pad); return; }
      // Measure against where the park's zoom-in lands, not a frame of its animation.
      var check = function () {
        var z = overviewZoom(c, items, map.getZoom());
        if (z < map.getZoom()) centreOn(c, z);
      };
      // Leaflet starts a zoom animation on the next frame, so look then (a shared link checked too early, at the old zoom).
      requestAnimationFrame(function () { if (map._animatingZoom) map.once("zoomend", check); else check(); });
    }, function () {
      if (kind !== "all") mapToast("暫時載入不到附近設施，請稍後再試");
    });
  }

  // ------------------------------------------------------ desktop park panel
  // Wider screens: a tapped park opens in a panel beside the map instead of a popup on top of it, so the
  // card can never cover the parking, toilet, shop and charger pins it asks the map to show. The same
  // card the phone sheet shows; the places it lists get a row each, lit together with their pin.
  var parkPanel = document.getElementById("parkPanel"), panelHtml = "", panelFrom = null, panelFromFocus = null;
  // The panel always shows the parks in view; opening a park pushes its card in over the list (data-view="detail").
  var panelDetail = document.getElementById("panelDetail"), panelListEl = document.getElementById("panelList"), listScroll = 0;
  // Closing a park puts the map back where it was before the park was opened (unless the map was moved by hand meanwhile).
  var viewBefore = null, viewMoved = false, listHold = false;  // listHold: the rows stay as they were until the map is back
  map.on("dragstart", function () { viewMoved = true; });
  [map.getContainer()].forEach(function (c) {
    c.addEventListener("wheel", function () { viewMoved = true; }, { passive: true });
    c.addEventListener("dblclick", function () { viewMoved = true; });
  });
  document.addEventListener("click", function (e) { if (e.target.closest && e.target.closest(".leaflet-control-zoom, .locate")) viewMoved = true; });
  map.on("zoomstart", function () { if (zoomGesture) viewMoved = true; });  // a finger zooming (pinch, tap-and-drag)
  map.getContainer().addEventListener("touchstart", function (e) { if (e.touches.length > 1) viewMoved = true; }, { passive: true });
  // Phones: the same for the bottom sheet's park card.
  var phoneViewBefore = null;
  function restorePhoneView() {
    var b = phoneViewBefore; phoneViewBefore = null;
    if (b && !viewMoved && phone.matches) map.setView(b.c, b.z, { animate: !calm.matches, duration: 0.45 });
  }
  panelDetail.addEventListener("scroll", function () { $("#panelHead").classList.toggle("stuck", panelDetail.scrollTop > 0); }, { passive: true });
  function panelOpen() { return !!parkPanel && !phone.matches && parkPanel.dataset.view === "detail"; }
  function fillPanel(f) {
    var box = document.createElement("div");
    box.innerHTML = popupHtml(f);
    var head = box.querySelector(".pp-head");
    head.remove();
    var html = head.outerHTML + "|" + box.innerHTML;
    if (html === panelHtml) return;  // nothing changed: keep focus and scroll where they are
    panelHtml = html;
    $("#panelHead").innerHTML = head.outerHTML + '<button type="button" class="panel-close" aria-label="關閉這座公園">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>';
    $("#panelBody").innerHTML = box.innerHTML;
    var name = $("#panelHead .pp-name");
    name.id = "panelTitle"; name.setAttribute("role", "heading"); name.setAttribute("aria-level", "2");
    measureHead();
  }
  // Rows scrolled into view stop below the title row, which stays on top while the panel scrolls.
  function measureHead() {
    if (parkPanel.dataset.view === "detail") panelDetail.style.setProperty("--panel-head", $("#panelHead").offsetHeight + "px");
  }
  function openPanel(f) {
    var id = f.properties.id, fresh = parkPanel.dataset.view !== "detail";
    if (fresh) {  // where focus goes back to on close: the list row, say (found again if the list redrew)
      var a = document.activeElement;
      panelFrom = a && a !== document.body && !panelDetail.contains(a) ? a : null;
      panelFromFocus = panelFrom && panelFrom.dataset ? panelFrom.dataset.prowGo || panelFrom.dataset.focus || null : null;
      listScroll = panelListEl.scrollTop;  // the list comes back exactly where it was
      viewBefore = { c: map.getCenter(), z: map.getZoom() }; viewMoved = false;  // and so does the map
      listHold = true;
    }
    if (nearShown && nearShown.split("|")[0] !== id) clearNear();
    state.selected = id;
    pushPark(id);
    panelHtml = "";
    fillPanel(f);
    parkPanel.dataset.view = "detail";  // the card slides in over the list (CSS), while the map moves to the park
    measureHead();
    panelDetail.scrollTop = 0;
    goToPark(f);
    render(true);
    drawSel();
    if (!nearShown || nearShown.split("|")[0] !== id) nearFor(id, "all", { fit: false });
    panelDetail.focus({ preventScroll: true });
  }
  function closePanel(opt) {
    if (parkPanel.dataset.view !== "detail") return;
    var hadFocus = panelDetail.contains(document.activeElement), closedId = state.selected;
    var savedOrigin = !(opt && opt.noRestore) ? savedParkOrigin : null;
    savedParkOrigin = null;
    clearNear();
    parkPanel.dataset.view = "list"; panelHtml = "";  // the list slides back in
    state.selected = null;
    drawSel(); if (!listHold) render(true);
    // The map goes back to where it was; once it has, the list is the one that was there, the park just left lit for a moment.
    var from = panelFrom, fromFocus = panelFromFocus, keep = opt && opt.keepFocus;
    var back = !savedOrigin && viewBefore && !viewMoved && !phone.matches && !(opt && opt.noRestore) ? viewBefore : null;
    viewBefore = null;
    var settled = false;
    var settle = function () { if (settled) return; settled = true; listHold = false; render(true); requestAnimationFrame(function () { setTimeout(function () {
      panelListEl.scrollTop = listScroll;
      var row = closedId && document.querySelector('#plist [data-prow="' + CSS.escape(closedId) + '"]');
      if (row) {
        var r = row.getBoundingClientRect(), box = panelListEl.getBoundingClientRect();
        if (r.top < box.top || r.bottom > box.bottom) row.scrollIntoView({ block: "center", behavior: "smooth" });
        row.classList.add("flash");
        setTimeout(function () { row.classList.remove("flash"); }, 1300);
      }
      if (hadFocus && !keep) {
        var target = from && from.isConnected && from.offsetParent ? from
          : fromFocus && document.querySelector('#plist [data-prow-go="' + CSS.escape(fromFocus) + '"], #list [data-focus="' + CSS.escape(fromFocus) + '"]') || map.getContainer();
        target.focus({ preventScroll: true });
      }
    }, 0); }); };
    if (back) {
      map.once("moveend", function () { setTimeout(settle, 30); });  // after the list has been redrawn for the old view
      setTimeout(settle, 900);  // the map was already there: no moveend
      map.setView(back.c, back.z, { animate: !calm.matches, duration: 0.45 });
    } else if (savedOrigin) listHold = false;
    else settle();
    panelFrom = panelFromFocus = null;
    silentClose = !!(opt && opt.fromHistory);  // the address is already the one without a park
    unwindParkUrl();
    silentClose = false;
    restoreSavedPark(savedOrigin);
  }
  function openPending() {
    var f = pendingPark && state.features.find(function (x) { return x.properties.id === pendingPark; });
    if (!f) return;
    pendingPark = null;
    showPark(f);
  }
  // Back and Forward: the address says whether a park's panel is open.
  window.addEventListener("popstate", function () {
    var id = hashPark(), f = id && state.features.find(function (x) { return x.properties.id === id; });
    if (f) { if (urlPark() !== id) showPark(f); }
    else if (id) pendingPark = id;
    else {
      pendingPark = null;
      if (phone.matches) { if (urlPark()) { silentClose = true; returnFromCard(); silentClose = false; } }
      else if (panelOpen()) closePanel({ keepFocus: true, fromHistory: true });
    }
    saveView();
  });
  // The places on the map, one row each. A row and its pin light up together, whichever is pointed at.
  function litNear(i, on, scroll) {
    var r = nearRows[i];
    if (!r) return;
    var el = r.mk.getElement();
    if (el) el.classList.toggle("near-hl", on);
    r.mk.setZIndexOffset(on ? 1000 : 0);
    var row = document.querySelector('#panelNear .near-row[data-i="' + i + '"]');
    if (row) { row.classList.toggle("on", on); if (on && scroll) row.scrollIntoView({ block: "nearest" }); }
  }
  function renderNearList(id, kind, rows) {
    var pn = $("#panelNear");
    nearRows = rows;
    pn.innerHTML = '<div class="panel-near-head"><h2 id="panelNearTitle">' + (kind === "all" ? "附近設施" : "附近的" + NEAR[kind].label) + "</h2>" +
      (kind === "all" ? "" : '<button type="button" class="link" data-near-all="' + esc(id) + '">看全部設施</button>') + "</div>" +
      '<ul class="near-list">' + rows.map(function (r, i) {
        return '<li class="near-row ' + r.k + (r.fast ? " fast" : "") + '" data-i="' + i + '">' +
          '<button type="button" class="near-main"><span class="near-ico">' + I(r.icon) + '</span><span class="near-txt"><b>' + esc(r.title) + "</b>" +
          (r.sub ? "<small>" + esc(r.sub) + "</small>" : "") + "</span></button>" +
          '<a class="near-go" href="' + esc(r.href) + '" target="_blank" rel="noopener" aria-label="' + esc(r.say + r.title) + '">' + r.go + "</a></li>";
      }).join("") + "</ul>";
    pn.hidden = false;
    rows.forEach(function (r, i) {
      r.mk.on("mouseover", function () { litNear(i, true, true); });
      r.mk.on("mouseout", function () { litNear(i, false); });
    });
    $("#panelStatus").textContent = kind === "all" ? "" : "地圖上顯示 " + rows.length + " 個" + NEAR[kind].label;
  }
  parkPanel.addEventListener("click", function (e) {
    if (e.target.closest(".panel-close")) { closePanel(); return; }
    if (listActions(e)) return;
    var rowGo = e.target.closest("[data-prow-go]");
    if (rowGo) { focusPark(rowGo.dataset.prowGo); return; }
    var nb = e.target.closest("[data-near]"), all = e.target.closest("[data-near-all]"), go = e.target.closest("[data-goto]"),
      j = e.target.closest("[data-jump]"), main = e.target.closest(".near-main");
    if (nb) { showNear(nb); return; }
    if (all) { nearFor(all.dataset.nearAll, "all", { fit: false }); return; }
    if (go) { e.preventDefault(); focusPark(go.dataset.goto); return; }
    if (j) { e.preventDefault(); state.slot = Number(j.dataset.jump); $("#slot").value = state.slot; atNow = false; render(); return; }
    if (main) { var r = nearRows[Number(main.closest(".near-row").dataset.i)]; if (r) r.mk.openPopup(); }
  });
  ["mouseover", "mouseout"].forEach(function (type) {
    $("#panelNear").addEventListener(type, function (e) {
      var row = e.target.closest(".near-row");
      if (!row || (e.relatedTarget && row.contains(e.relatedTarget))) return;
      litNear(Number(row.dataset.i), type === "mouseover");
    });
  });
  // Pointing at (or tabbing to) a park in the list lifts its marker on the map.
  ["mouseover", "focusin"].forEach(function (type) {
    $("#plist").addEventListener(type, function (e) { var row = e.target.closest("[data-prow]"); if (row) hoverPark(row.dataset.prow); });
  });
  $("#plist").addEventListener("mouseleave", function () { hoverPark(null); });
  $("#plist").addEventListener("focusout", function (e) { if (!$("#plist").contains(e.relatedTarget)) hoverPark(null); });
  $("#panelNear").addEventListener("focusin", function (e) { var row = e.target.closest(".near-row"); if (row) litNear(Number(row.dataset.i), true); });
  $("#panelNear").addEventListener("focusout", function (e) { var row = e.target.closest(".near-row"); if (row) litNear(Number(row.dataset.i), false); });
  // Whether a popup is open (its element lingers in the page while it fades out, so the DOM cannot say).
  var popupOn = false;
  map.on("popupopen", function () { popupOn = true; });
  map.on("popupclose", function () { popupOn = false; });
  // Esc steps back one layer: an open popup, then one kind of place back to the overview, then the panel.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented || !panelOpen() || (e.target.closest && e.target.closest("input, textarea, select"))) return;
    if (popupOn) { map.closePopup(); return; }
    var shown = nearShown && nearShown.split("|");
    if (shown && shown[1] !== "all") { nearFor(shown[0], "all", { fit: false }); return; }
    closePanel();
  }, true);
  // A weather message or wrapping toolbar can resize the map without a window resize.
  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      if (!phone.matches) map.invalidateSize({ pan: false });
    }).observe(map.getContainer());
  }
  if (phone.addEventListener) phone.addEventListener("change", function () {
    if (phone.matches) closePanel({ keepFocus: true });
    render();  // the other list (cards in the sheet, rows in the panel)
  });

  // ---------------------------------------------------------------- search
  // By city, park name or district, across all regions (they load on the first keystroke).
  var cardFromSearch = false;
  var searchQ = "", searchEl = $("#search"), resultsEl = $("#searchResults");
  function norm(t) { return String(t || "").replace(/臺/g, "台").replace(/\s+/g, "").toLowerCase(); }
  // A loose match for names with extra words in the middle ('水圳公園' → 水圳森林公園): the query's
  // characters in order, starting where it starts, spread over at most 3 more characters.
  function near(q, s) {
    for (var i = s.indexOf(q[0]); i >= 0; i = s.indexOf(q[0], i + 1)) {
      for (var j = i, k = 0; j < s.length && k < q.length && j - i < q.length + 3; j++) if (s[j] === q[k]) k++;
      if (k === q.length) return true;
    }
    return false;
  }
  function runSearch() {
    var q = norm(searchQ);
    if (!q) { resultsEl.hidden = true; searchEl.setAttribute("aria-expanded", "false"); return; }
    var hits = [], loose = [], districts = {};
    state.features.forEach(function (f) {
      var p = f.properties, name = norm(p.name) + "|" + norm(p.park), dist = norm(p.district);
      if (dist.indexOf(q) >= 0) {
        var key = p.region + "|" + p.district;
        (districts[key] = districts[key] || { region: p.region, district: p.district, fs: [] }).fs.push(f);
      }
      if (name.indexOf(q) >= 0) hits.push(f);
      else if (q.length >= 3 && (near(q, norm(p.name)) || near(q, norm(p.park)))) loose.push(f);
    });
    hits.sort(function (a, b) {
      var an = norm(a.properties.name), bn = norm(b.properties.name);
      return (bn.indexOf(q) === 0) - (an.indexOf(q) === 0) ||                       // name starts with the query
        unsure(a.properties) - unsure(b.properties) ||                             // confirmed playgrounds first
        an.length - bn.length;
    });
    loose.sort(function (a, b) { return unsure(a.properties) - unsure(b.properties) || a.properties.name.length - b.properties.name.length; });
    hits = hits.concat(loose);  // exact matches first
    // A city name ('新竹') jumps to the whole region; its districts rarely contain it.
    var html = state.regions.filter(function (r) { return norm(r.city).indexOf(q) >= 0 || norm(r.label).indexOf(q) >= 0; }).map(function (r) {
      return '<li role="option" tabindex="-1" data-region="' + esc(r.id) + '">' + I("pin") + "前往 " + esc(r.city) +
        ' <span class="muted">（' + r.parks + " 處）</span></li>";
    }).join("");
    html += Object.keys(districts).slice(0, 2).map(function (k) {
      var d = districts[k], r = state.regions.find(function (x) { return x.id === d.region; });
      return '<li role="option" tabindex="-1" data-district="' + esc(k) + '">' + I("pin") + "前往 " + esc((r ? r.city : "") + d.district) +
        ' <span class="muted">（' + d.fs.length + " 處）</span></li>";
    }).join("");
    // Several play areas of one park share its name (or its park): list the park once.
    var groups = [], byKey = {};
    hits.forEach(function (f) {
      var k = (f.properties.park || f.properties.name) + "|" + f.properties.district;
      if (!byKey[k]) groups.push(byKey[k] = []);
      byKey[k].push(f);
    });
    html += groups.slice(0, 8).map(function (g, i) {
      var p = g[0].properties;
      return '<li role="option" tabindex="-1" ' + (g.length > 1 ? 'data-group="' + i + '"' : 'data-id="' + esc(p.id) + '"') + ">" + esc(g.length > 1 && p.park || p.name) +
        ' <span class="muted">' + esc(p.district) + (g.length > 1 ? "・" + g.length + " 處遊戲場" : unsure(p) ? "・遊具待確認" : "") + "</span></li>";
    }).join("");
    resultsEl._groups = groups;
    if (!html) html = '<li class="muted">' + (Object.keys(state.loaded).length < state.regions.length ? "搜尋中…" : "找不到符合的公園") + "</li>";
    resultsEl.innerHTML = html;
    resultsEl.hidden = false;
    searchEl.setAttribute("aria-expanded", "true");
    resultsEl._districts = districts;
  }
  function chooseResult(li) {
    if (!li) return;
    if (li.dataset.id) {
      var f = state.features.find(function (x) { return x.properties.id === li.dataset.id; });
      // Its region may have loaded a moment ago, before the next redraw placed its marker.
      if (f && !markers[li.dataset.id] && passes(f)) drawMarkers();
      if (f && !markers[li.dataset.id]) mapToast("這座公園不符合目前的篩選條件，先幫你移過去");
      if (f) {
        map.setView([f.geometry.coordinates[1], f.geometry.coordinates[0]], 17);
        cardFromSearch = true;  // its ✕ comes back to these results
        if (markers[li.dataset.id]) focusPark(li.dataset.id);
        cardFromSearch = false;
      }
    } else if (li.dataset.region) {
      var r = state.regions.find(function (x) { return x.id === li.dataset.region; });
      if (r) map.fitBounds(regionBounds(r));
    } else if (li.dataset.district || li.dataset.group) {
      var fs = li.dataset.group ? resultsEl._groups[Number(li.dataset.group)] : resultsEl._districts[li.dataset.district].fs;
      map.fitBounds(L.latLngBounds(fs.map(function (f) { return [f.geometry.coordinates[1], f.geometry.coordinates[0]]; })).pad(0.2), { maxZoom: 17 });
    } else {
      return;
    }
    resultsEl.hidden = true;
    searchEl.setAttribute("aria-expanded", "false");
    searchEl.blur();
    leaveSearch(!!(li.dataset.id && markers[li.dataset.id]));
  }
  // Phones: the field sits in the bottom sheet, read-only until tapped. A tap first opens the sheet
  // to full height (no animation) so the field is already at the top, then focuses it inside the
  // same gesture: iOS then has nothing to scroll into view above the keyboard (it used to push the
  // whole page up and the field out of sight).
  var searching = false, searchFrom = "peek";
  function endSearch() {
    searching = false;
    sheet.classList.remove("searching"); document.body.classList.remove("searching");
    searchEl.readOnly = phone.matches;
    $("#searchCancel").hidden = true;
    resultsEl.hidden = true; searchEl.setAttribute("aria-expanded", "false");
    searchEl.blur();
  }
  // iOS Safari does not fire "click" for the first tap on a read-only field, so start on touchend
  // (still a user gesture, so the keyboard opens); "click" covers mouse and other browsers.
  // A drag that starts on the field moves the sheet; only a tap (finger barely moved) opens search.
  var touchAt = null;
  searchEl.addEventListener("touchstart", function (e) { var t = e.touches[0]; touchAt = [t.clientX, t.clientY]; }, { passive: true });
  function startSearch(e) {
    if (!phone.matches || searching) return;
    if (e.type === "touchend" && touchAt) {
      var t = e.changedTouches[0], moved = Math.abs(t.clientX - touchAt[0]) + Math.abs(t.clientY - touchAt[1]);
      touchAt = null;
      if (moved > 10) return;
    }
    e.preventDefault();
    searchFrom = sheetState;
    openSearch(true);
  }
  // focus=false: back from a park chosen in the results; the results come back without the keyboard.
  function openSearch(focus) {
    searching = true;
    closePark();
    sheet.classList.add("searching"); document.body.classList.add("searching");
    sheet.style.transition = "none"; setSheet("full"); void sheet.offsetHeight; sheet.style.transition = "";
    $("#searchCancel").hidden = false;
    searchEl.readOnly = false;
    if (focus) { searchEl.blur(); searchEl.focus(); }
    if (searchQ) { searchEl.value = searchQ; runSearch(); }
  }
  searchEl.addEventListener("touchend", startSearch, { passive: false });
  searchEl.addEventListener("click", startSearch);
  searchEl.addEventListener("focus", function () {
    document.body.classList.add("typing");  // the keyboard is up: the tab bar steps aside for it
    if (phone.matches) requestAnimationFrame(function () { window.scrollTo(0, 0); });
  });
  // The keyboard was put away (iOS's ✓, or a tap elsewhere): the tab bar comes back, and with nothing typed
  // there is no search to stay in, so the sheet goes back to where it was.
  searchEl.addEventListener("blur", function () {
    document.body.classList.remove("typing");
    setTimeout(function () {
      if (searching && phone.matches && document.activeElement !== searchEl && !searchEl.value.trim()) leaveSearch();
    }, 200);
  });
  function leaveSearch(toPark) {
    if (!searching) return;
    endSearch();
    if (!toPark) setSheet(searchFrom === "full" ? "half" : searchFrom);
  }
  $("#searchCancel").addEventListener("click", function () { searchEl.value = ""; searchQ = ""; leaveSearch(false); });
  if (window.visualViewport) visualViewport.addEventListener("resize", function () {
    document.documentElement.style.setProperty("--vvh", visualViewport.height + "px");
  });
  var searchTimer = null;
  searchEl.addEventListener("input", function () {
    searchQ = searchEl.value.trim();
    loadAllRegions();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 120);
  });
  searchEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); chooseResult(resultsEl.querySelector("li[tabindex]")); }
    if (e.key === "Escape") { resultsEl.hidden = true; searchEl.setAttribute("aria-expanded", "false"); leaveSearch(false); }
    if (e.key === "ArrowDown") { e.preventDefault(); var first = resultsEl.querySelector("li[tabindex]"); if (first) first.focus(); }
  });
  resultsEl.addEventListener("keydown", function (e) {
    var li = e.target.closest("li");
    if (e.key === "Enter") { e.preventDefault(); chooseResult(li); }
    if (e.key === "ArrowDown" && li && li.nextElementSibling) { e.preventDefault(); li.nextElementSibling.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); (li && li.previousElementSibling ? li.previousElementSibling : searchEl).focus(); }
  });
  resultsEl.addEventListener("click", function (e) { chooseResult(e.target.closest("li")); });
  document.addEventListener("click", function (e) {
    if (phone.matches && searching) return;  // the phone search screen keeps its results until it closes
    if (!e.target.closest(".search")) { resultsEl.hidden = true; searchEl.setAttribute("aria-expanded", "false"); }
  });

  // Show a park on the map: centre it, open its popup, mark its card, and bring the map into view.
  function focusPark(id) {
    var m = markers[id];
    if (!m) return;
    state.selected = id;
    // showPark zooms in and centres the park above the sheet (phones) or beside the panel (wider screens).
    showPark(state.features.find(function (x) { return x.properties.id === id; }));
  }

  // "clear this filter" and "go to that park" links, in the empty-list help of both lists.
  function listActions(e) {
    var clr = e.target.closest("[data-clear]"), go = e.target.closest("[data-goto]");
    if (clr) { clearFilter(clr.dataset.clear); return true; }
    if (go && !go.closest("#panelDetail")) {
      var g = state.features.find(function (x) { return x.properties.id === go.dataset.goto; });
      if (g) { map.setView([g.geometry.coordinates[1], g.geometry.coordinates[0]], 16); setTimeout(function () { focusPark(go.dataset.goto); }, 400); }
      return true;
    }
    return false;
  }
  $("#list").addEventListener("click", function (e) {
    if (listActions(e)) return;
    var j = e.target.closest("[data-jump]"), f = e.target.closest("[data-focus]"), nb = e.target.closest("[data-near]");
    if (nb) {
      // Open the park first (as tapping it would), then draw every place of that kind around it.
      var id = nb.dataset.park, kind = nb.dataset.near;
      focusPark(id);
      setTimeout(function () { if (state.selected === id) nearFor(id, kind, { fit: true }); }, 500);
      return;
    }
    if (j) { state.slot = Number(j.dataset.jump); $("#slot").value = state.slot; atNow = false; render(); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    if (f) { focusPark(f.dataset.focus); return; }
    // Anywhere else on a card (not its name link, star or other buttons) also shows it on the map.
    var card = e.target.closest("[data-park]");
    if (card && !e.target.closest("a, button, input")) focusPark(card.dataset.park);
  });
  map.on("moveend", function () {
    if (zoomGesture) return;  // every frame of a one-finger zoom: thousands of markers redrawn 60 times a second froze phones
    loadRegionsInView();
    loadCasters();
    saveView();
    countChargers();
    render(true);
    weatherIfMoved();
  });

  // ---------------------------------------------------------------- weather
  var weatherAt = null;
  function weatherIfMoved() {
    var c = map.getCenter();
    if (!weatherAt || distM([weatherAt.lng, weatherAt.lat], [c.lng, c.lat]) > 8000) weather();
  }

  // The district of the park nearest the map centre: the weather endpoint takes a district, not
  // coordinates, so no position leaves the browser.
  function centreDistrict() {
    var c = map.getCenter(), best = null, bestD = Infinity;
    state.features.forEach(function (f) {
      var d = distM([c.lng, c.lat], f.geometry.coordinates);
      if (d < bestD) { bestD = d; best = f; }
    });
    if (!best || bestD > 5000) return null;
    var r = state.regions.find(function (x) { return x.id === best.properties.region; });
    return r ? { city: r.city, district: best.properties.district } : null;
  }

  function weather() {
    var where = centreDistrict();
    if (!where) return;  // parks in view not loaded yet; loadRegion calls weatherIfMoved again
    weatherAt = map.getCenter();
    fetch("api/weather?city=" + encodeURIComponent(where.city) + "&district=" + encodeURIComponent(where.district))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (w) {
        var rainy = w.pop !== null && w.pop >= 60, msg = "", ico = "", undo = "";
        if (rainy) {
          // Say it, but leave the filter alone: whether to narrow the map is the parent's call.
          ico = "rain"; msg = where.district + "未來 3 小時降雨機率 " + w.pop + "%" + (w.weather ? "（" + w.weather + "）" : "") + "。";
          if (!filters.rain) undo = '<button type="button" class="link" data-set="rain">只看下雨可玩的公園</button>';
        } else if (w.uv !== null && w.uv >= 6) {
          ico = "sun"; msg = where.district + "紫外線指數 " + w.uv;
        }
        $("#weather").innerHTML = msg ? I(ico) + esc(msg + (rainy ? "（天氣：中央氣象署）" : " · 中央氣象署")) + (undo ? " " + undo : "") : "";
        render();
      }).catch(function () {
        $("#weather").textContent = "";  // no weather, no banner: it only shows when there is something to say
      });
  }


  $("#weather").addEventListener("click", function (e) {
    var b = e.target.closest("[data-clear]");
    if (b) { clearFilter(b.dataset.clear); b.remove(); }
    var on = e.target.closest("[data-set]");
    if (on) { var chip = document.querySelector('[data-filter="' + on.dataset.set + '"]'); if (chip && chip.getAttribute("aria-pressed") !== "true") chip.click(); on.remove(); }
  });

  // ------------------------------------------------------- regions & view
  // Car parks added on the admin page (static/lots.js) count as a park's nearest lot when they are
  // closer than the one the data names, or it has no name - the same order the park's list uses.
  var adminLots = null;
  function addLots(features) {
    if (!adminLots || !adminLots.length) return;
    features.forEach(function (f) {
      var p = f.properties, c = f.geometry && f.geometry.coordinates;
      if (!c || f.geometry.type !== "Point" || p.parking_lot_added) return;
      var lot = window.ShadeHopLots.near(adminLots, { lat: c[1], lng: c[0] },
        (p.parking_at || []).map(function (q) { return { location: { lat: q[0], lng: q[1] } }; }))[0];
      if (!lot) return;
      var cur = { distance_m: p.parking_display_m == null ? Infinity : p.parking_display_m, display_name: p.parking_display_name };
      if (!window.ShadeHopLots.goesBefore(lot, cur)) return;
      p.parking_display_m = lot.distance_m;
      p.parking_display_name = lot.name;
      p.parking_lot_added = true;
    });
  }
  if (window.ShadeHopLots) window.ShadeHopLots.ready("").then(function (lots) {
    adminLots = lots;
    if (!lots.length || !state.features.length) return;
    addLots(state.features);
    render();
  });

  function storeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function storeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function regionBounds(r) { return L.latLngBounds([r.bbox[1], r.bbox[0]], [r.bbox[3], r.bbox[2]]); }
  function regionInView(r) { return map.getBounds().intersects(regionBounds(r)); }

  function loadRegionsInView() {
    state.regions.forEach(function (r) {
      if (state.loaded[r.id] || !map.getBounds().pad(0.2).intersects(regionBounds(r))) return;
      state.loaded[r.id] = true;
      fetch("api/regions/" + r.id + ".geojson").then(function (res) { return res.json(); }).then(function (gj) {
        addLots(gj.features);
        state.features = state.features.concat(gj.features);
        render();
        openPending();
        weatherIfMoved();  // the weather needs a park nearby to know the district
        if (searchQ) runSearch();  // results can come from a region that just loaded
      }).catch(function () { state.loaded[r.id] = false; });
    });
  }

  function loadAllRegions() {
    state.regions.forEach(function (r) {
      if (state.loaded[r.id]) return;
      state.loaded[r.id] = true;
      fetch("api/regions/" + r.id + ".geojson").then(function (res) { return res.json(); }).then(function (gj) {
        addLots(gj.features);
        state.features = state.features.concat(gj.features);
        render();
        openPending();
        weatherIfMoved();  // the weather needs a park nearby to know the district
        if (searchQ) runSearch();  // results can come from a region that just loaded
      }).catch(function () { state.loaded[r.id] = false; });
    });
  }

  // Floating notes would cover an open popup (a charger's or a nearby place's); step aside while one is open.
  map.on("popupopen", function () { map.getContainer().classList.add("popup-open"); });
  map.on("popupclose", function () { map.getContainer().classList.remove("popup-open"); });

  // 分享 on a park card: the system share sheet on phones (LINE, Messages...), else copy the link.
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-share]");
    if (!b) return;
    e.preventDefault();
    var f = state.features.find(function (x) { return x.properties.id === b.dataset.share; });
    if (!f) return;
    var p = f.properties, url = new URL(parkHref(p.id) + "?open=map&utm_source=share&utm_medium=social&utm_campaign=park_share", location.href).href;  // opens the map on this card
    if (window.ShadeHopTrack) window.ShadeHopTrack("share_click", { park_id: p.id });
    // Only the link: with text as well, the share sheet's 複製 copies both, which is a broken address once
    // pasted into an address bar. The link preview (the park page's og: tags) carries the description.
    if (navigator.share) navigator.share({ title: p.name + "（" + p.district + "）幾點去不曬？", url: url }).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { mapToast("已複製連結，可以貼給朋友"); }, function () {});
  });

  // ------------------------------------------------------------ 已儲存
  // Two tabs: 探索 (the map and the list) and 已儲存 (the starred parks). On phones the tab bar sits under the
  // bottom sheet and 已儲存 is a page over the map; on wider screens the tabs are in the header and 已儲存 is a
  // panel beside the map, which then shows only the saved parks. Everything is stored in this browser.
  var savedEl = $("#saved"), savedBody = $("#savedBody"), fitPending = false, savedParkOrigin = null;
  function savedFeatures() {
    var ids = Favs.list();
    return state.features.filter(function (f) { return ids.indexOf(f.properties.id) >= 0; });
  }
  // When a park next suits the selected day: the first 適合 slot after now, else why not.
  function nextGood(p) {
    var row = (p.timetable || {})[String(month())] || [], i;
    for (var k = state.slot + 1; k < 22; k++) if (row[k] !== null && row[k] !== undefined && row[k] >= 0.6) { i = k; break; }
    if (i !== undefined) return slotLabel(i) + " 後適合";
    for (k = 4; k < 22; k++) if (row[k] !== null && row[k] !== undefined && row[k] >= 0.6) return "適合的時段已過";
    return "今天都不太適合";
  }
  function syncTabs() {
    document.querySelectorAll("[data-tab]").forEach(function (b) {
      b.setAttribute("aria-current", b.dataset.tab === view ? "page" : "false");
    });
  }
  function drawSaved() {
    if (view !== "saved") return;
    var ids = Favs.list();
    var fs = savedFeatures();
    if (fitPending && fs.length === ids.length) { fitPending = false; fitSaved(); }  // all of them have loaded
    var suitable = fs.filter(function (f) { return parkVerdict(f).cls === "hi"; }).length;
    $("#savedSub").textContent = ids.length
      ? "已儲存 " + ids.length + " 座・" + state.date.slice(5).replace("-", "/") + " " + slotLabel(state.slot) +
        (fs.length === ids.length ? " 適合 " + suitable + " 座（推估）" : "・正在載入遮陰資料")
      : "";
    if (!ids.length) {
      savedBody.innerHTML = '<div class="saved-empty">' + $("#savedArt").innerHTML + "<p>還沒有儲存的公園</p></div>";
      return;
    }
    // Grouped by how the park suits the selected time, best shade first: the top of the page is where to go.
    var GROUPS = [["hi", "現在適合"], ["mid", "現在有點曬"], ["lo", "現在太曬"], ["weak", "現在沒什麼太陽"], ["wet", "快下雨"]];
    var groups = { hi: [], wet: [], mid: [], lo: [], weak: [] };
    fs.forEach(function (f) {
      var c = parkVerdict(f).cls;
      groups[c === "night" ? "weak" : c].push(f);
    });
    var key = function (f) { var v = shadeAt(f); return v === null || v === undefined ? -1 : v; };
    // After dark the charts are about tomorrow, as on the park page.
    var now = taipeiNow(), iso = function (d) { return d.toISOString().slice(0, 10); };
    var todayIso = iso(new Date(Date.UTC(now.y, now.m - 1, now.d))), isToday = state.date === todayIso;
    var tomorrow = isToday && state.slot >= 12 && now.min >= 360 + state.slot * 30 && fs.length > 0 && fs.every(function (f) { return key(f) < 0; });
    var date = tomorrow ? iso(new Date(Date.UTC(now.y, now.m - 1, now.d + 1))) : state.date, Rain = window.ShadeHopRain;
    var info = {};
    fs.forEach(function (f) {
      var p = f.properties, got = conditions(f), out = { bars: [], air: null, say: null };
      if (got && p.indoor !== true) {
        out.bars = rainDay(got.w, date);
        // The bars already show likely rain; the notice is for radar and bad air, the same words as the park card.
        if (isToday && !tomorrow) { out.say = Rain.notice(got.r, spot(f), got.a); out.air = Rain.airAt(got.a, spot(f)); }
      }
      out.later = !!out.say && !(p.rain === true && out.say.kind === "soon");  // rain does not spoil a covered park
      info[p.id] = out;
    });
    var html = "";
    GROUPS.forEach(function (g) {
      var list = groups[g[0]].sort(function (a, b) { return info[a.properties.id].later - info[b.properties.id].later || key(b) - key(a); });
      if (!list.length) return;
      html += '<h3 class="saved-grp g-' + g[0] + '">' + (tomorrow ? "現在天黑了，看明天" : g[1]) + " <span>" + list.length + "</span></h3><ul class=\"saved-list\">" + list.map(function (f) {
        var p = f.properties, v = parkVerdict(f), row = (p.timetable || {})[String(Number(date.slice(5, 7)))] || [], c = info[p.id];
        var best = tomorrow ? bestDaytime(row) : null;
        var sub = tomorrow ? (best ? "明天 " + best.start + " 後適合" : "明天沒有明顯遮陰時段") : g[0] === "weak" ? "" : g[0] === "hi" ? "遮陰 " + Math.round(shadeAt(f) * 100) + "%" : nextGood(p);
        return '<li class="saved-row">' +
          '<button type="button" class="saved-go" data-sgo="' + esc(p.id) + '"><b>' + esc(p.name) + '</b><small>' + (tomorrow ? "" : '<span class="vword ' + v.cls + '">' + v.word + "</span>") +
          esc([p.district, sub, p.rain === true ? "下雨可玩" : ""].filter(Boolean).join("・")) +
          "</small>" + dayChart(row, c.bars, date, tomorrow ? -1 : state.slot, p.district) +
          (c.say ? '<span class="pp-rain ' + c.say.kind + '">' + esc(c.say.text) + "</span>" : c.air ? '<small class="saved-air">空氣 ' + c.air.aqi + " " + esc(c.air.word) + "</small>" : "") + "</button>" +
          Favs.button(p.id) + "</li>";
      }).join("") + "</ul>";
    });
    savedBody.innerHTML = html + (fs.length < ids.length ? '<p class="saved-wait muted">還在載入其他地區的公園…</p>' : "");
  }
  // The map has no view until the regions list has loaded and initialView() ran; drawing before that throws,
  // so a tab tapped (or ?saved=1 opened) in the meantime waits for it.
  var mapReady = false, wantView = null;
  map.whenReady(function () { mapReady = true; if (wantView) { var w = wantView; wantView = null; setView(w); } });
  function setView(v, opt) {
    if (!mapReady) { wantView = v; return; }
    // Every visit to 已儲存 starts fresh: stars set elsewhere (a park page, another tab) and, while on "now",
    // the current half hour. Tapping the tab again while on it refreshes it too.
    if (v === "saved" && !(opt && opt.restore)) {
      if (atNow) setNow();
      if (view === "saved") {
        savedEl.scrollTop = 0;
        render();
        if (!phone.matches) fitSaved();
        return;
      }
    }
    if (v === view) return;
    view = v;
    fitPending = false;
    syncTabs();
    document.body.classList.toggle("view-saved", v === "saved");
    savedEl.hidden = v !== "saved";
    if (v === "saved") {
      if (searching) endSearch();
      if (phone.matches) closePark(); else { closePanel({ keepFocus: true, noRestore: true }); parkPanel.hidden = true; }
      loadAllRegions();  // a saved park can be in any region
      savedEl.scrollTop = 0;
      if (!phone.matches) map.invalidateSize({ pan: false });
      if (!(opt && opt.quiet)) savedEl.focus({ preventScroll: true });
    } else { parkPanel.hidden = false; if (!phone.matches) map.invalidateSize({ pan: false }); }
    render();
    if (v === "saved" && !phone.matches && !(opt && opt.restore)) {
      fitPending = true;
      setTimeout(function () { if (fitPending && view === "saved") { fitPending = false; fitSaved(); } }, 2500);  // a saved park that no longer exists must not block this
    }
  }
  // Wider screens: the map shows only the saved parks, so frame them.
  function fitSaved() {
    var ids = Favs.list(), pts = state.features.filter(function (f) { return ids.indexOf(f.properties.id) >= 0; })
      .map(function (f) { return [f.geometry.coordinates[1], f.geometry.coordinates[0]]; });
    if (pts.length) map.fitBounds(L.latLngBounds(pts), { maxZoom: 15, padding: [40, 40] });
  }
  function restoreSavedPark(origin) {
    if (!origin) return false;
    setView("saved", { quiet: true, restore: true });
    map.setView(origin.center, origin.zoom, { animate: false });
    requestAnimationFrame(function () {
      if (view !== "saved") return;
      savedEl.scrollTop = origin.scrollTop;
      var row = savedEl.querySelector('[data-sgo="' + CSS.escape(origin.id) + '"]');
      (row || savedEl).focus({ preventScroll: true });
    });
    return true;
  }
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-tab]"), g = e.target.closest("[data-sgo]");
    if (t) { savedParkOrigin = null; setView(t.dataset.tab); return; }
    if (g) showPark(state.features.find(function (f) { return f.properties.id === g.dataset.sgo; }));
  });
  window.ShadeHopOpenSaved = function () { setView("saved"); };
  if (/(^|[?&])saved=1(&|$)/.test(location.search)) { wantView = "saved"; history.replaceState(null, "", location.pathname + location.hash); }
  syncTabs();

  // A star was toggled (the star buttons themselves update in favs.js): redraw the map's star markers, the
  // 已儲存 list and its shade summary.
  Favs.nameOf = function (id) {
    var f = state.features.find(function (x) { return x.properties.id === id; });
    return f && f.properties.name;
  };
  document.addEventListener("shadehop:favs", function () { render(); });

  // The address is #zoom/lat/lng, plus /park=<id> while a park's panel is open on a wider screen, so that
  // park can be shared and the Back button closes its panel. Only the view is remembered between visits.
  function viewStr() { var c = map.getCenter(); return map.getZoom() + "/" + c.lat.toFixed(5) + "/" + c.lng.toFixed(5); }
  function parkPart(id) { return id ? "/park=" + encodeURIComponent(id) : ""; }
  // The park whose card is open: in the bottom sheet on phones, in the side panel on wider screens.
  function urlPark() {
    if (phone.matches) return sheetPark && !sheetPark.hidden && cardKind === "park" ? state.selected : null;
    return panelOpen() ? state.selected : null;
  }
  // One history entry per park opened, so Back steps back through them and finally closes the card.
  function pushPark(id) {
    var now = hashPark();
    if (now === id) return;
    // An entry that already holds a park but that this card did not add (a shared link, Forward) is
    // replaced, so closing the card never lands back on it.
    if (now && !panelPushes) { history.replaceState(null, "", "#" + viewStr() + parkPart(id)); return; }
    history.pushState(null, "", "#" + viewStr() + parkPart(id));
    panelPushes++;
  }
  // The card closed: take back the entries it added (the view stays where it is); a link opened straight to
  // a park added none, so only the address changes. Back itself closes the card first (silentClose).
  var silentClose = false;
  function unwindParkUrl() {
    var n = panelPushes;
    panelPushes = 0;
    if (silentClose) return;
    if (n) history.go(-n); else if (hashPark()) history.replaceState(null, "", "#" + viewStr());
  }
  function hashPark() { var m = /\/park=([^/]+)$/.exec(location.hash); return m ? decodeURIComponent(m[1]) : null; }
  function saveView() {
    var v = viewStr();
    history.replaceState(null, "", "#" + v + parkPart(urlPark()));
    storeSet("shadehop.view", v);
  }

  function initialView() {
    // #zoom/lat/lng (shareable), an old #regionId link, the last view, or everything.
    var h = location.hash.slice(1).replace(/\/park=[^/]*$/, ""), saved = storeGet("shadehop.view");
    pendingPark = hashPark();  // a shared link: the park opens as soon as its region has loaded
    var r = state.regions.find(function (x) { return x.id === h; });
    if (r) return map.fitBounds(regionBounds(r));
    var m = /^(\d+)\/(-?[\d.]+)\/(-?[\d.]+)$/.exec(h) || /^(\d+)\/(-?[\d.]+)\/(-?[\d.]+)$/.exec(saved || "");
    if (m) return map.setView([Number(m[2]), Number(m[3])], Number(m[1]));
    var all = state.regions.reduce(function (b, x) { return b ? b.extend(regionBounds(x)) : regionBounds(x); }, null);
    if (all) map.fitBounds(all); else map.setView([25.05, 121.5], 11);
    // First visit: five cities at once is too far out to answer anything. If location is already
    // allowed, go there; otherwise ask where to start (the overview stays behind the card).
    var ask = function () { showStart(true); };
    if (navigator.permissions && navigator.permissions.query && locateBtn) {
      navigator.permissions.query({ name: "geolocation" }).then(function (p) {
        if (p.state === "granted") locate(locateBtn, function (ok) { if (!ok) ask(); }); else ask();
      }, ask);
    } else ask();
  }

  // ---------------------------------------------------------- first visit
  var START_ZOOM = 15;
  var startEl = $("#mapStart");
  map.getContainer().appendChild(startEl);
  L.DomEvent.disableClickPropagation(startEl);
  L.DomEvent.disableScrollPropagation(startEl);
  function startOpen() { return !!startEl && !startEl.hidden; }
  function showStart(on) {
    startEl.hidden = !on;
    document.body.classList.toggle("start-open", on);
    if (on) $("#startLocate").focus({ preventScroll: true });
    updateSummary(state.features.filter(function (f) { return inView(f) && passes(f); }));
  }
  $("#startLocate").addEventListener("click", function () {
    var b = this;
    b.classList.add("busy"); b.querySelector("span").textContent = "定位中…";
    locate(locateBtn, function (ok) {
      b.classList.remove("busy"); b.querySelector("span").textContent = "用我的位置";
      if (ok) showStart(false);
    });
  });
  startEl.querySelectorAll("[data-start]").forEach(function (b) {
    b.addEventListener("click", function () {
      var ll = b.dataset.start.split(",").map(Number);
      showStart(false);
      map.setView(ll, START_ZOOM);
    });
  });
  $("#startSkip").addEventListener("click", function () { showStart(false); });
  // Moving the map by hand answers the question too.
  map.on("dragstart", function () { if (startOpen()) showStart(false); });

  // ------------------------------------------------------------- chargers
  var chargerLayer = L.layerGroup().addTo(map), chargers = [], chargersLoaded = false;
  // Charger markers match the on-map toggle: fast = orange circle with a white bolt (also for
  // sites with both), slow = a blue plug, unknown = small grey "?" circle.
  var BOLT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13.5 1.5 4 13.5h6.5L9 22.5l10-12.5h-6.6z"/></svg>';
  var PLUG_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="#fff" stroke-width="2.4" paint-order="stroke" stroke-linejoin="round" d="M16 7V3h-2v4h-4V3H8v4H6v7.5L9.5 18v3h5v-3l3.5-3.5V7z"/></svg>';
  var CHG = {
    fast: { cls: "fast", html: BOLT_SVG, size: 26 },
    both: { cls: "fast", html: BOLT_SVG, size: 26 },
    slow: { cls: "slow", html: PLUG_SVG, size: 26 },
    unknown: { cls: "unknown", html: "?", size: 18 },
  };

  function chargerPopup(f) {
    var p = f.properties;
    var note = p.speed_source === "brand" ? "（依營運商判斷）" : p.speed_source === "name" ? "（依站名判斷）" : "";
    return "<strong>" + esc(p.name) + "</strong><br>" +
      (p.speed === "unknown" ? "快慢充：OSM 未標示" : esc(p.speed_label.replace(/（.*）$/, "")) + note) +
      (p.max_kw ? "，最高 " + p.max_kw + " kW" : "") + "<br>" +
      (p.sockets.length ? "插頭：" + esc(p.sockets.join("、")) + "<br>" : "") +
      (p.capacity ? "充電車位：" + p.capacity + "<br>" : "") +
      (p.charging_rate ? "充電費率：" + esc(p.charging_rate) + "<br>" : "") +
      (p.parking_rate ? "停車費率：" + esc(p.parking_rate) + "<br>" : "") +
      (p.opening_hours ? "時間：" + esc(p.opening_hours) + "<br>" : "") +
      (p.floors ? "樓層：" + esc(p.floors) + "<br>" : "") +
      (p.restriction ? "限制：" + esc(p.restriction) + "<br>" : "") +
      (p.operator ? "營運：" + esc(p.operator) + "<br>" : "") +
      '<a href="https://maps.google.com/maps?q=' + encodeURIComponent(p.name) + "&ll=" + f.geometry.coordinates[1] + "," + f.geometry.coordinates[0] + "&sll=" + f.geometry.coordinates[1] + "," + f.geometry.coordinates[0] + '&z=18" rel="noopener" target="_blank">在 Google 地圖查看</a> · ' +
      (p.source === "tdx" ? '<span class="small">資料介接「交通部TDX平臺」</span>'
        : '<a href="' + esc(p.osm) + '" rel="noopener" target="_blank">OpenStreetMap 資料</a>');
  }

  // Phones: the same facts as a card in the sheet, laid out like the park card.
  function chargerCard(f) {
    var p = f.properties, ll = f.geometry.coordinates[1] + "," + f.geometry.coordinates[0];
    var fast = p.speed === "fast" || p.speed === "both", slow = p.speed === "slow";
    var note = p.speed_source === "brand" ? "依營運商判斷" : p.speed_source === "name" ? "依站名判斷" : "";
    var speed = p.speed === "unknown" ? "快慢充未標示" : p.speed_label.replace(/（.*）$/, "");
    var pill = '<span class="pp-pill chg-pill ' + (fast ? "fast" : slow ? "slow" : "") + '">' + (fast ? BOLT_SVG : slow ? PLUG_SVG : "") +
      esc(speed) + (p.max_kw ? "・最高 " + p.max_kw + " kW" : "") + "</span>";
    var rows = [["插頭", p.sockets.length ? p.sockets.join("、") : ""], ["充電車位", p.capacity], ["充電費率", p.charging_rate],
      ["停車費率", p.parking_rate], ["時間", p.opening_hours], ["樓層", p.floors], ["限制", p.restriction]]
      .filter(function (r) { return r[1]; })
      .map(function (r) { return "<dt>" + r[0] + "</dt><dd>" + esc(String(r[1])) + "</dd>"; }).join("");
    var head = '<div class="pp-head"><div><div class="pp-name">' + esc(p.name) + '</div><div class="pp-sub">' +
      esc(p.operator || "充電站") + "</div></div></div>";
    var body = '<div class="pp">' + '<div class="pp-pills">' + pill + (note ? '<span class="pp-pill">' + note + "</span>" : "") + "</div>" +
      (rows ? '<dl class="chg-dl">' + rows + "</dl>" : '<p class="muted chg-none">OSM 沒有標示插頭、費率或時間</p>') +
      '<div class="pp-btns"><a class="pp-btn primary" href="https://maps.google.com/maps?q=' + encodeURIComponent(p.name) + "&ll=" + ll + "&sll=" + ll +
      '&z=18" target="_blank" rel="noopener">在 Google 地圖查看</a></div>' +
      '<p class="pp-src">' + (p.source === "tdx" ? "資料介接「交通部TDX平臺」"
        : '<a href="' + esc(p.osm) + '" rel="noopener" target="_blank">OpenStreetMap 資料</a>') + "</p></div>";
    return { head: head, body: body };
  }

  // Show how many stations are in view, so the toggle never looks dead when the area has none.
  function countChargers() {
    var b = map.getBounds(), n = 0;
    chargers.forEach(function (f) {
      var c = f.geometry.coordinates;
      if (b.contains([c[1], c[0]])) n++;
    });
    var btn = document.querySelector(".chg-btn");
    if (!btn) return;
    btn.querySelector(".n").textContent = chargersLoaded ? n : "…";
    btn.title = (chargersOn ? "隱藏充電站" : "顯示充電站") + (chargersLoaded ? "（畫面中 " + n + " 座）" : "");
  }

  // Zoomed out, hundreds of icons would bury the parks: draw small dots, icons from this zoom up.
  var CHARGER_ICON_ZOOM = 14;
  var DOT_COLOR = { fast: "#d9480f", both: "#d9480f", slow: "#1971c2", unknown: "#868e96" };
  var chargerMode = null;

  function drawChargers() {
    countChargers();
    chargerLayer.clearLayers();
    chargerMode = map.getZoom() >= CHARGER_ICON_ZOOM ? "icon" : "dot";
    if (!chargersOn) return;
    chargers.forEach(function (f) {
      var p = f.properties, k = CHG[p.speed] || CHG.unknown, ll = [f.geometry.coordinates[1], f.geometry.coordinates[0]];
      var title = p.name + "（" + (p.speed === "unknown" ? "未標示" : p.speed_label) + "）";
      var m = chargerMode === "icon"
        ? L.marker(ll, { pane: "chargers", title: title,
            icon: L.divIcon({ className: "chg " + k.cls, html: k.html, iconSize: [k.size, k.size], iconAnchor: [k.size / 2, k.size / 2] }) })
        // Dots share the parks' canvas: a canvas in its own pane would cover the whole map and
        // swallow every click meant for the parks underneath.
        : L.circleMarker(ll, { radius: 3.5, weight: 1, color: "#fff",
            fillColor: DOT_COLOR[p.speed] || DOT_COLOR.unknown, fillOpacity: 0.9 });
      m.options.bubblingMouseEvents = false;
      if (phone.matches) m.on("click", function () { showCharger(f); });
      else m.bindPopup(function () { return chargerPopup(f); });
      m.addTo(chargerLayer);
    });
  }
  map.on("zoomend", function () {
    if (zoomGesture) return;
    var mode = map.getZoom() >= CHARGER_ICON_ZOOM ? "icon" : "dot";
    if (mode !== chargerMode) drawChargers();
  });

  // ------------------------------------------------------- on-map controls
  // Small toast inside the map for locate errors etc.
  var toastTimer = null;
  function mapToast(msg) {
    var el = document.querySelector(".map-toast");
    if (!el) { el = L.DomUtil.create("div", "map-toast", map.getContainer()); el.setAttribute("role", "status"); }
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 4000);
  }

  // Locate me: centre on the user; the list then sorts by distance.
  var userLayer = L.layerGroup().addTo(map);
  var LocateControl = L.Control.extend({
    options: { position: "topleft" },
    onAdd: function () {
      var box = L.DomUtil.create("div", "leaflet-bar map-ctl");
      var b = locateBtn = L.DomUtil.create("button", "locate", box);
      b.type = "button"; b.title = "回到我的位置"; b.setAttribute("aria-label", "回到我的位置");
      b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/>' +
        '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/>' +
        '<path d="M12 1v3M12 20v3M1 12h3M20 12h3" stroke="currentColor" stroke-width="2"/></svg>';
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.on(b, "click", function () { locate(b); });
      return box;
    },
  });
  var locateBtn = null;
  function locate(b, done) {
    done = done || function () {};
    if (!navigator.geolocation) { mapToast("這個瀏覽器不支援定位"); done(false); return; }
    b.classList.add("busy");
    navigator.geolocation.getCurrentPosition(function (pos) {
      b.classList.remove("busy"); b.classList.add("on");
      var ll = [pos.coords.latitude, pos.coords.longitude];
      state.user = [ll[1], ll[0]];
      userLayer.clearLayers();
      L.circle(ll, { radius: pos.coords.accuracy, stroke: false, fillColor: "#2b7bff", fillOpacity: 0.12, interactive: false }).addTo(userLayer);
      L.circleMarker(ll, { radius: 7, color: "#fff", weight: 3, fillColor: "#2b7bff", fillOpacity: 1, interactive: false }).addTo(userLayer);
      map.setView(ll, Math.max(map.getZoom(), 16));
      setSort("near");  // located: nearest parks first (the user can switch back)
      done(true);
    }, function (err) {
      b.classList.remove("busy");
      done(false);
      mapToast(err.code === 1 ? "沒有定位權限：請在瀏覽器設定允許這個網站使用位置" : "暫時無法取得位置，請稍後再試");
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  }
  var locateCtl = new LocateControl();
  map.addControl(locateCtl);

  // One charger toggle on the map (like an EV map app), with the number of stations in view.
  var BOLT = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M13.5 1.5 4 13.5h6.5L9 22.5l10-12.5h-6.6z"/></svg>';
  var ChargerControl = L.Control.extend({
    options: { position: "topright" },
    onAdd: function () {
      var box = L.DomUtil.create("div", "map-ctl chg-ctl");
      var b = L.DomUtil.create("button", "chg-btn", box);
      b.type = "button"; b.setAttribute("aria-label", "地圖上顯示充電站");
      b.setAttribute("aria-pressed", String(chargersOn));
      b.innerHTML = BOLT + '<span class="n"></span>';
      L.DomEvent.on(b, "click", function () { setChargers(!chargersOn); });
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });
  var chargerCtl = new ChargerControl();
  map.addControl(chargerCtl);
  function setChargers(on) {
    chargersOn = on;
    storeSet("shadehop.chargers", on ? "1" : "0");
    var b = document.querySelector(".chg-btn");
    if (b) b.setAttribute("aria-pressed", String(on));
    drawChargers();
  }

  // 雨區: the radar's next-hour rain, drawn from the same /api/radar grid the notices read. Only offered while the
  // page shows "now" and rain is in view; it fades out close up, where one cell (1.3 km) would tint the whole screen.
  var RAIN_STEPS = [[0.5, [120, 180, 235], 0.42], [1, [72, 140, 220], 0.5], [5, [38, 98, 190], 0.56], [10, [24, 64, 150], 0.62], [20, [52, 30, 120], 0.68]];
  // On by itself while a park in view will get wet (the same parks the map marks 快下雨 or 半遮雨), off again once
  // none will; a tap decides from then on, until the page is closed.
  var RAIN_MAX_ZOOM = 15, rainOn = false, rainUser = null, rainLayer = null;
  map.createPane("rainarea").style.zIndex = 395;  // above the base map and night tint, below shadows and parks
  map.getPane("rainarea").style.pointerEvents = "none";
  function rainAt(r, x, y) {
    var i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
    function c(a, b) { return a < 0 || b < 0 || a >= r.nx || b >= r.ny ? 0 : r.cells[b * r.nx + a] || 0; }
    return (c(i, j) * (1 - u) + c(i + 1, j) * u) * (1 - v) + (c(i, j + 1) * (1 - u) + c(i + 1, j + 1) * u) * v;
  }
  function rainImage(r) {
    var K = 10, cv = document.createElement("canvas"), w = cv.width = r.nx * K, h = cv.height = r.ny * K;
    var ctx = cv.getContext("2d"), im = ctx.createImageData(w, h);
    for (var py = 0; py < h; py++) for (var px = 0; px < w; px++) {
      var mm = rainAt(r, (px + 0.5) / K - 0.5, (h - py - 0.5) / K - 0.5), s = null;
      if (mm < 0.2) continue;
      for (var k = 0; k < RAIN_STEPS.length && mm >= RAIN_STEPS[k][0]; k++) s = k;
      // Colours run smoothly from one step to the next, so no cell corners show.
      var a = RAIN_STEPS[s === null ? 0 : s], b = RAIN_STEPS[s === null ? 0 : Math.min(s + 1, RAIN_STEPS.length - 1)];
      var t = b === a ? 0 : (mm - a[0]) / (b[0] - a[0]), fade = Math.min(1, (mm - 0.2) / 0.3);
      var o = (py * w + px) * 4, edge = Math.min(1, Math.min(px, py, w - px, h - py) / (3 * K));
      for (var q = 0; q < 3; q++) im.data[o + q] = a[1][q] + (b[1][q] - a[1][q]) * t;
      im.data[o + 3] = 255 * (a[2] + (b[2] - a[2]) * t) * edge * fade;
    }
    ctx.putImageData(im, 0, 0);
    return cv.toDataURL();
  }
  // Only the part of the map not covered by the sheet, the filters or the controls: rain behind the sheet is not "in view".
  function rainInView(r) {
    var o = openStrip(), b = L.latLngBounds(map.containerPointToLatLng([o.left, o.bottom]), map.containerPointToLatLng([o.right, o.top]));
    return Object.keys(r.cells).some(function (k) {
      return r.cells[k] >= RAIN_STEPS[0][0] && b.contains([r.lat0 + Math.floor(k / r.nx) * r.step, r.lng0 + (k % r.nx) * r.step]);
    });
  }
  var RainControl = L.Control.extend({
    options: { position: "topright" },
    onAdd: function () {
      var box = L.DomUtil.create("div", "map-ctl rain-ctl"), b = L.DomUtil.create("button", "rain-btn", box);
      box.hidden = true;
      b.type = "button"; b.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-label", "地圖上顯示未來 1 小時雨區"); b.title = "未來 1 小時雨區";
      b.innerHTML = I("rain");  // a round icon button, like the charger toggle
      L.DomEvent.on(b, "click", function () { rainUser = !rainOn; drawRain(); });
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });
  var rainCtl = new RainControl();
  map.addControl(rainCtl);
  // No key on the map: the forecast hour and the credit sit in the map's attribution line while the layer is on,
  // and the colours are explained in the legend dialog.
  var rainCredit = "";
  function rainOpacity() { var z = map.getZoom(); return z > RAIN_MAX_ZOOM ? 0 : z >= 13 ? 0.65 : 0.9; }
  function hm(t) { return new Date(t + TZ * 3600000).toISOString().slice(11, 16); }
  function drawRain() {
    var age = rainGrid && Date.now() - Date.parse(rainGrid.base);
    var live = !!rainGrid && age > -10 * 60000 && age < 45 * 60000 && isNowSlot();
    var wetParks = live && state.features.some(function (f) { return passes(f) && inView(f) && soonRain(f); });
    rainOn = rainUser !== null ? rainUser : wetParks;
    var offer = live && (rainOn || rainInView(rainGrid)), show = live && rainOn;
    rainCtl.getContainer().hidden = !offer;
    rainCtl.getContainer().firstChild.setAttribute("aria-pressed", String(show));
    if (show && !rainLayer) {
      var r = rainGrid, s = r.step / 2;
      rainLayer = L.imageOverlay(rainImage(r), [[r.lat0 - s, r.lng0 - s], [r.lat0 + (r.ny - 0.5) * r.step, r.lng0 + (r.nx - 0.5) * r.step]],
        { pane: "rainarea", opacity: 0 }).addTo(map);
    }
    if (rainLayer) rainLayer.setOpacity(show ? rainOpacity() : 0);
    var t = rainGrid && Date.parse(rainGrid.base);
    var credit = show ? '<span class="nowrap">雨區：中央氣象署 ' + hm(t) + " 起 1 小時預估</span>" : "";
    document.body.classList.toggle("rain-on", show);  // the credit line may wrap, so no credit is cut off
    if (credit !== rainCredit) {
      if (rainCredit) map.attributionControl.removeAttribution(rainCredit);
      if (credit) map.attributionControl.addAttribution(credit);
      rainCredit = credit;
    }
  }
  map.on("moveend zoomend", drawRain);
  window.ShadeHopRain.radar("").then(function (r) { rainGrid = r && r.cells ? r : null; if (rainGrid) map.whenReady(function () { render(); }); });

  // Colour key on the map itself; tapping it opens the full legend in a dialog.
  var legendDlg = $("#legendDialog");
  document.body.appendChild(legendDlg);  // out of the phone sheet, which desktop hides
  function openLegend() { if (!legendDlg.open) legendDlg.showModal(); }
  legendDlg.addEventListener("click", function (e) { if (e.target === legendDlg || e.target.closest(".legend-close")) legendDlg.close(); });
  var KeyControl = L.Control.extend({
    options: { position: "bottomleft" },
    onAdd: function () {
      var box = L.DomUtil.create("button", "map-key");
      box.type = "button";
      box.setAttribute("aria-haspopup", "dialog");
      box.setAttribute("aria-label", "圖例與說明");
      box.innerHTML = '<span class="mk-dots"><span><i class="dot hi"></i>適合</span><span><i class="dot mid"></i>有點曬</span><span><i class="dot lo"></i>太曬</span>' +
        '<span><i class="dot a"></i>下雨可玩</span><span class="k-wet"><i class="dot wet"></i>快下雨</span></span><span class="mk-more">圖例說明 ›</span>';
      L.DomEvent.disableClickPropagation(box);
      box.addEventListener("click", openLegend);
      return box;
    },
  });
  map.addControl(new KeyControl());
  $(".sheet-key").addEventListener("click", openLegend);

  // ----------------------------------------------------------- phone sheet
  // Three heights: peek (one-line answer), half (the tapped park or the first cards), full (list or
  // filters). Drag the head, or tap it to step up; positions are set as a translateY.
  var sheet = $("#sheet"), sheetHead = $("#sheetHead"), sheetBody = $("#sheetBody"), sheetPark = $("#sheetPark");
  sheet.addEventListener("transitionend", function (e) { if (e.target === sheet) drawEdges(); });  // the edge arrows follow the sheet
  sheetPark.innerHTML = '<div id="sheetParkBody"></div>';
  // A tapped park (or charger) takes the sheet over like a place card: its name and ✕ on top where
  // the search was. ✕ goes back to where the parent came from: the search results, or the map.
  var cardHead = $("#sheetCardHead"), cardKind = null, cardFrom = null;
  function setCard(kind, head, body) {
    if (!cardKind) cardFrom = cardFromSearch && searchQ ? "search" : "map";
    cardKind = kind;
    cardHead.innerHTML = head + '<button type="button" class="sheet-close" aria-label="' + (kind === "chg" ? "關閉這個充電站" : "關閉這座公園") + '">✕</button>';
    cardHead.hidden = false;
    $("#sheetParkBody").innerHTML = body;
    sheetPark.hidden = false;
    sheet.classList.add("has-park");
    sheet.classList.toggle("card-chg", kind === "chg");
    cardOpen(kind === "park");
  }
  // While a park's card is open on a phone the time row, filters and tab bar step aside: the chart picks the time,
  // and the map and the card get the room. All of it is back when the card closes.
  function cardOpen(on) {
    on = on && phone.matches;
    if (document.body.classList.contains("card-open") === on) return;
    document.body.classList.toggle("card-open", on);
    syncOffsets();  // now, not when the observer gets round to it
    map.invalidateSize({ pan: false });
  }
  function parkCard(f) {
    var kept = document.activeElement && document.activeElement.closest && document.activeElement.closest("#sheetPark .pp-pick");
    var box = document.createElement("div");
    box.innerHTML = popupHtml(f);
    var head = box.querySelector(".pp-head");
    head.remove();
    setCard("park", head.outerHTML, box.innerHTML);
    var name = $("#sheetCardHead .pp-name");
    name.setAttribute("role", "heading"); name.setAttribute("aria-level", "2");
    if (kept) { var pick = sheetPark.querySelector(".pp-pick"); if (pick) pick.focus({ preventScroll: true }); }
  }
  // ✕ and a tap on the empty map: the card eases out, then the list eases back in (not at once when the address
  // is being rewound by Back, or with reduced motion).
  var calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  function returnFromCard() {
    if (sheet.classList.contains("park-out")) return;
    var back = cardFrom === "search" && searchQ;
    var run = function () {
      var savedOrigin = savedParkOrigin;
      closePark(); render(true);
      if (restoreSavedPark(savedOrigin)) { phoneViewBefore = null; setSheet("peek"); }
      else {
        restorePhoneView();
        if (back) { searchFrom = "peek"; openSearch(false); } else setSheet("peek");
      }
      sheet.classList.remove("park-out");
      sheet.classList.add("list-in");
      setTimeout(function () { sheet.classList.remove("list-in"); }, 320);
    };
    if (silentClose || calm.matches || sheetPark.hidden) { run(); return; }
    sheet.classList.add("park-out");
    setTimeout(run, 170);
  }
  cardHead.addEventListener("click", function (e) {
    if (e.target.closest(".sheet-close")) returnFromCard();
  });
  // A tap on the empty map puts the card away, as ✕ does: a moment later, because the tap may be the
  // first half of a double tap or of a tap-and-drag zoom (below), which leave the card alone.
  var tapTimer = null, gestureAt = 0;
  map.on("click", function () {
    if (!phone.matches || sheetPark.hidden || Date.now() - gestureAt < 400) return;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(function () { if (!sheetPark.hidden) returnFromCard(); }, 320);
  });

  // Google Maps' one-finger gestures on touch screens: double tap zooms in one step; tap, then touch
  // again and drag down to zoom in (up to zoom out), around the spot touched. Leaflet's own double
  // tap zoom is off on touch screens so the two do not both fire.
  (function () {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    map.doubleClickZoom.disable();
    var el = map.getContainer(), last = null, down = null, g = null, snap = map.options.zoomSnap;
    var skip = ".leaflet-control, .leaflet-popup, .map-start";
    el.addEventListener("pointerdown", function (e) {
      if (g) finish();  // a gesture whose end never arrived must not leave the map unable to pan
      if (e.pointerType !== "touch" || !e.isPrimary || e.target.closest(skip)) { last = null; return; }
      var now = Date.now();
      if (last && now - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
        clearTimeout(tapTimer);
        map.dragging.disable();  // this touch zooms; it must not also pan
        g = { id: e.pointerId, y: e.clientY, z: map.getZoom(), pt: map.mouseEventToContainerPoint(e), moved: false, want: null, raf: 0 };
        last = null;
        return;
      }
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: now };
    }, true);
    // On the window, not the map: the finger often slides onto the sheet or off the map while zooming.
    window.addEventListener("pointermove", function (e) {
      if (!g || e.pointerId !== g.id) return;
      var dy = e.clientY - g.y;
      if (!g.moved && Math.abs(dy) < 8) return;
      g.moved = true;
      zoomGesture = true;
      map.options.zoomSnap = 0;
      g.want = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), g.z + dy / 110));  // ~110px a zoom level
      // One zoom per frame, however many move events arrive.
      if (!g.raf) g.raf = requestAnimationFrame(function () {
        if (!g) return;
        g.raf = 0;
        map.setZoomAround(g.pt, g.want, { animate: false });
      });
    }, true);
    function finish() {
      var x = g;
      g = null; gestureAt = Date.now();
      if (x.raf) cancelAnimationFrame(x.raf);
      map.options.zoomSnap = snap;
      zoomGesture = false;
      map.dragging.enable();
      if (x.moved) {
        // A drag ends on the nearest whole level (links and the saved view use whole zooms); the
        // markers, regions and saved view held back during the drag catch up now.
        map.setZoomAround(x.pt, Math.round(x.want !== null ? x.want : map.getZoom()), { animate: false });
        map.fire("zoomend"); map.fire("moveend");
      } else {
        map.setZoomAround(x.pt, Math.min(map.getMaxZoom(), Math.round(map.getZoom()) + 1));  // double tap
      }
    }
    function end(e) {
      if (g && e.pointerId === g.id) { finish(); return; }
      if (down && e.pointerId === down.id) {
        // A short, still touch counts as the first tap of a gesture.
        last = Date.now() - down.t < 250 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 12
          ? { t: Date.now(), x: e.clientX, y: e.clientY } : null;
        down = null;
      }
    }
    // The second touch belongs to the zoom: keep iOS from treating it as text selection or a magnifier.
    el.addEventListener("touchstart", function (e) { if (g) e.preventDefault(); }, { passive: false, capture: true });
    el.addEventListener("touchmove", function (e) { if (g) e.preventDefault(); }, { passive: false, capture: true });
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("touchend", function (e) { if (g && !e.touches.length) finish(); }, true);
    window.addEventListener("touchcancel", function () { if (g) finish(); }, true);
  })();
  // Keep a place in the strip of map between the floating controls and the half sheet.
  function keepInView(ll) {
    var top = $(".controls").offsetHeight + 8, bottom = window.innerHeight - sheetMetrics().half - sheetGap() - map.getContainer().getBoundingClientRect().top;
    var y = map.latLngToContainerPoint(ll).y, want = (top + bottom) / 2;
    if (y < top + 20 || y > bottom - 20) map.panBy([0, y - want]);
  }
  // A tapped park: zoom in to street level (never out) with the park in the middle of the map strip
  // left open between the floating chips and the half sheet.
  var PARK_ZOOM = 17;
  function centreOn(ll, z) {
    var size = map.getSize(), mapTop = map.getContainer().getBoundingClientRect().top;
    var bottom = phone.matches ? window.innerHeight - sheetMetrics().half - sheetGap() - mapTop : size.y;
    var want = L.point(size.x / 2, (overlayBottom() + bottom) / 2);
    var centre = map.unproject(map.project(ll, z).add(size.divideBy(2)).subtract(want), z);
    map.setView(centre, z);
  }
  function showCharger(f) {
    state.selected = null;
    if (urlPark()) unwindParkUrl();  // the charger takes the card over from the park
    setCard("chg", chargerCard(f).head, chargerCard(f).body);
    sheetBody.scrollTop = 0;
    setSheet("half");
    keepInView(L.latLng(f.geometry.coordinates[1], f.geometry.coordinates[0]));
    render(true);
    drawSel();
  }
  var sheetState = "peek";
  function sheetMetrics() {
    var full = sheet.offsetHeight, peek = sheetHead.offsetHeight, half = Math.round(window.innerHeight * 0.48);
    // With a park open, "half" is just tall enough to show all of it (actions included).
    if (!sheetPark.hidden) half = peek + sheetPark.offsetHeight + 4;
    return { full: full, peek: peek, half: Math.min(full, sheetPark.hidden ? Math.max(peek + 160, half) : half) };
  }
  // The sheet floats above the tab bar; the map's open strip ends at its top edge.
  function sheetGap() { return parseFloat(getComputedStyle(sheet).bottom) || 0; }
  function sheetOffset(st) {
    var m = sheetMetrics();
    return m.full - (st === "full" ? m.full : st === "half" ? m.half : m.peek);
  }
  function setSheet(st) {
    // A park card dragged down shrinks to its name row, so the map gets the room back with the park, its
    // nearby places and the shade still on it. ✕ or a tap on the empty map closes it.
    if (st === "peek" && phone.matches && sheetPark.hidden) phoneViewBefore = null;  // no card left to come back from
    if (searching && st !== "full") endSearch();  // dragged down while searching
    sheetState = st;
    if (!phone.matches) { sheet.style.transform = ""; return; }
    sheet.style.transform = "translateY(" + sheetOffset(st) + "px)";
    sheet.dataset.state = st;
    $("#sheetHandle").setAttribute("aria-label", st === "full" ? "收起清單" : "展開清單");
    $("#sheetHandle").setAttribute("aria-expanded", String(st !== "peek"));
    document.documentElement.style.setProperty("--peek", sheetMetrics().peek + "px");
  }
  var drag = null;
  // The whole head drags the sheet (and the tapped park's title row), except its own controls.
  sheet.addEventListener("pointerdown", function (e) {
    if (!phone.matches || drag) return;
    var head = e.target.closest("#sheetHead"), title = e.target.closest("#sheetPark .pp-head");
    if (!head && !title) return;
    // Search and its results sit in the head too: a tap on a result must reach the result.
    // The field itself drags too until search opens (a tap on it, with no drag, opens search).
    var field = !searching && e.target === searchEl;
    if (!field && e.target.closest("button:not(.sheet-handle), a, input, label, select, output, .search")) return;
    drag = { y: e.clientY, from: sheetOffset(sheetState), moved: false, id: e.pointerId, tap: !!head && !field };
    sheet.classList.add("dragging");
  });
  window.addEventListener("pointercancel", function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null; sheet.classList.remove("dragging"); setSheet(sheetState);
  });
  window.addEventListener("pointermove", function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dy = e.clientY - drag.y;
    if (Math.abs(dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    var m = sheetMetrics(), y = Math.max(0, Math.min(m.full - m.peek, drag.from + dy));
    sheet.style.transform = "translateY(" + y + "px)";
    drawEdges();
  });
  window.addEventListener("pointerup", function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    sheet.classList.remove("dragging");
    var d = drag; drag = null;
    if (!d.moved) {
      if (d.tap) { ghostUntil = Date.now() + 500; setSheet(sheetState === "peek" ? "half" : sheetState === "half" ? "full" : "peek"); }
      else setSheet(sheetState);
      return;
    }
    var y = new DOMMatrix(getComputedStyle(sheet).transform).m42;
    var best = ["peek", "half", "full"].reduce(function (a, b) {
      return Math.abs(sheetOffset(b) - y) < Math.abs(sheetOffset(a) - y) ? b : a;
    });
    setSheet(best);
  });
  // A tap on the head moves the sheet, and iOS sends its click after the finger lifts: by then a tile or
  // button of the sliding card can be under it (a tap on the park's name pressed 停車). That one click is dropped.
  var ghostUntil = 0;
  document.addEventListener("click", function (e) {
    if (Date.now() > ghostUntil) return;
    ghostUntil = 0;
    if (e.target.closest && e.target.closest("#sheetHead")) return;
    e.preventDefault(); e.stopPropagation();
  }, true);
  $("#sheetHandle").addEventListener("keydown", function (e) {
    if (e.key === "ArrowUp") { e.preventDefault(); setSheet(sheetState === "peek" ? "half" : "full"); }
    if (e.key === "ArrowDown") { e.preventDefault(); setSheet(sheetState === "full" ? "half" : "peek"); }
  });
  $("#sheetHandle").addEventListener("click", function (e) {
    if (e.detail === 0) setSheet(sheetState === "peek" ? "half" : sheetState === "half" ? "full" : "peek");  // keyboard
  });

  function showPark(f) {
    if (!f) return;
    if (view === "saved") {
      var origin = savedParkOrigin = { id: f.properties.id, scrollTop: savedEl.scrollTop, center: map.getCenter(), zoom: map.getZoom() };
      setView("explore", { quiet: true });
      map.setView([f.geometry.coordinates[1], f.geometry.coordinates[0]], Math.max(map.getZoom(), 15), { animate: false });
      setTimeout(function () { if (savedParkOrigin === origin) showPark(f); }, 60);
      return;
    }
    if (window.ShadeHopTrack) window.ShadeHopTrack("park_open", { park_id: f.properties.id, detail: "card" });
    if (!phone.matches) { openPanel(f); return; }
    if (nearShown && nearShown.split("|")[0] !== f.properties.id) clearNear();
    if (!phoneViewBefore) { phoneViewBefore = { c: map.getCenter(), z: map.getZoom() }; viewMoved = false; }
    state.selected = f.properties.id;
    pushPark(f.properties.id);
    parkCard(f);  // the park answers the question; the search and area summary step aside
    sheetBody.scrollTop = 0;
    setSheet("half");
    goToPark(f);
    render(true);
    drawSel();
    if (!nearShown || nearShown.split("|")[0] !== f.properties.id) nearFor(f.properties.id, "all", { fit: false });
  }
  sheetPark.addEventListener("click", function (e) {
    var go = e.target.closest("[data-goto]"), j = e.target.closest("[data-jump]"), nb = e.target.closest("[data-near]");
    if (nb) { showNear(nb); return; }
    if (go) { e.preventDefault(); focusPark(go.dataset.goto); }
    if (j) { e.preventDefault(); state.slot = Number(j.dataset.jump); $("#slot").value = state.slot; atNow = false; render(); }
  });

  // The chart is the time control: tap it or slide along it (arrow keys too). While it is held only the answer
  // and the marked half hour are redrawn; the rest follows when it is let go.
  function pickPaint(f) {
    var root = phone.matches ? sheetPark : $("#panelBody"), box = document.createElement("div"), old = root.querySelector(".pp-answer");
    box.innerHTML = popupHtml(f);
    if (old) old.replaceWith(box.querySelector(".pp-answer"));
    root.querySelectorAll(".pp-pick .pstrip i").forEach(function (c, i) { c.classList.toggle("cur", i === state.slot); });
  }
  function pickSlot(i, date) {
    i = Math.max(0, Math.min(SLOTS - 1, i));
    if (i === state.slot && date === state.date) return;
    state.slot = i; state.date = date;
    $("#slot").value = i; $("#date").value = date; atNow = false;
    render();
  }
  function pickFrom(root) {
    var at = function (e) {
      var day = root.querySelector(".pp-day"), strip = root.querySelector(".pp-pick .pstrip");
      if (!day || !strip) return;
      var b = strip.getBoundingClientRect();
      pickSlot(Math.floor((e.clientX - b.left) / b.width * SLOTS), day.dataset.date);
    };
    root.addEventListener("pointerdown", function (e) {
      if (e.button || !e.target.closest(".pp-pick")) return;
      picking = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try { root.setPointerCapture(e.pointerId); } catch (err) { /* gone already */ }
    });
    root.addEventListener("pointermove", function (e) {
      if (!picking || e.pointerId !== picking.id) return;
      if (Math.abs(e.clientX - picking.x) > 4) picking.slid = true;
      if (picking.slid) at(e);
    });
    root.addEventListener("pointerup", function (e) {
      if (!picking || e.pointerId !== picking.id) return;
      at(e);
      picking = null;
      render();
    });
    root.addEventListener("pointercancel", function (e) {  // the page took it for a scroll
      if (picking && e.pointerId === picking.id) { picking = null; render(); }
    });
    root.addEventListener("keydown", function (e) {
      if (!e.target.closest(".pp-pick")) return;
      var d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (d) { e.preventDefault(); pickSlot(state.slot + d, root.querySelector(".pp-day").dataset.date); }
    });
    root.addEventListener("change", function (e) {
      if (!e.target.closest(".pp-date") || !e.target.value) return;
      state.date = e.target.value; $("#date").value = state.date; atNow = false;
      e.target.blur();
      render();
    });
    root.addEventListener("focusout", function (e) { if (e.target.closest(".pp-date")) render(); });  // what waited for the picker
    root.addEventListener("click", function (e) { if (e.target.closest(".pp-now")) { setNow(); render(); } });
  }
  pickFrom(sheetPark);
  pickFrom($("#panelBody"));

  function closePark() {
    var wasOpen = !sheetPark.hidden;  // closePark also runs at start-up and from the search, with no card open
    clearNear();
    sheetPark.hidden = true; cardHead.hidden = true; cardKind = null;
    cardOpen(false);
    sheet.classList.remove("has-park", "card-chg"); state.selected = null; drawSel();
    if (wasOpen) { savedParkOrigin = null; unwindParkUrl(); }
  }
  // The one-line answer in the sheet head: how many parks in view suit the selected time, or why none.
  function updateSummary(fs) {
    var el = $("#sheetSummary");
    // Early morning, evening and night have no shade to compare: the colour key would only add a
    // question ("which colour do I look for?"), so it steps aside and the answer says why.
    var dark = fs.length > 0 && fs.every(function (f) { var v = shadeAt(f); return v === null || v === undefined; });
    var low = dark || window.ShadeHopVerdict(0, state.slot).cls === "weak";
    document.body.classList.toggle("low-sun", low);
    document.body.classList.remove("rain-soon");
    if (startOpen()) { el.textContent = "選一個地方開始，看附近現在不曬的公園"; return; }
    if (!state.features.length) { el.textContent = "地圖載入中…"; return; }
    var covered = state.regions.some(function (r) { return regionInView(r); });
    if (!covered) { el.textContent = "這個範圍還沒有資料"; return; }
    var when = atNow ? "現在" : slotLabel(state.slot) + " ";
    var on = Object.keys(filters).some(function (k) { return filters[k]; });
    if (!fs.length) {
      el.innerHTML = noMatch();
      return;
    }
    if (dark) { el.innerHTML = "<b>" + esc(nightText(map.getCenter())) + "</b> 畫面中 " + fs.length + " 座公園"; return; }
    var soon = fs.filter(function (f) { return parkVerdict(f).cls === "wet"; }).length;
    document.body.classList.toggle("rain-soon", soon > 0);
    if (low && soon) { el.innerHTML = "<b>1 小時內可能下雨</b> 畫面中 " + soon + " 座沒有遮蔽"; return; }
    if (low) { el.innerHTML = "<b>" + when + "太陽低，哪座都不太曬</b> 挑近的就好・畫面中 " + fs.length + " 座公園"; return; }
    var good = fs.filter(isGood);
    if (good.length) {
      var ref = state.user || [map.getCenter().lng, map.getCenter().lat];
      good.sort(function (a, b) { return distM(ref, a.geometry.coordinates) - distM(ref, b.geometry.coordinates); });
      var g = good[0], d = distM(ref, g.geometry.coordinates);
      el.innerHTML = "<b>" + when + "有 " + good.length + " 座適合</b> " + (state.user ? "離你最近 " : "最近：") +
        '<button type="button" class="link" data-goto="' + esc(g.properties.id) + '">' + esc(g.properties.name) + "</button>" +
        (state.user ? " " + (d < 1000 ? Math.round(d) + "m" : (d / 1000).toFixed(1) + " km") : "");
      return;
    }
    var keep = state.slot, later = -1, n = 0;
    // Rain on the way: nothing is suggested inside the hour the radar speaks for.
    for (var i = Math.max(state.slot + (fs.some(soonRain) ? 3 : 1), 4); i < 22 && later < 0; i++) {
      state.slot = i;
      n = state.features.filter(function (f) { return inView(f) && passes(f) && verdict(shadeAt(f)).cls === "hi"; }).length;
      if (n) later = i;
    }
    state.slot = keep;
    el.innerHTML = "<b>" + when + "畫面中沒有適合的公園</b>" + (fs.some(soonRain) ? " 1 小時內可能下雨" : "") +
      (later >= 0 ? ' <button type="button" class="link" data-jump="' + later + '">' + slotLabel(later) + " 起有 " + n + " 座</button>" : " 往上拉清單，看哪座遮陰最多");
  }
  sheetHead.addEventListener("click", function (e) {
    var c = e.target.closest("[data-clear]"), j = e.target.closest("[data-jump]"), go = e.target.closest("[data-goto]");
    if (c) clearFilter(c.dataset.clear);
    if (j) { state.slot = Number(j.dataset.jump); $("#slot").value = state.slot; atNow = false; render(); }
    if (go) focusPark(go.dataset.goto);
  });

  // Date label (phones): 今天 / 明天 / M/D; the transparent date field on top of it opens the picker.
  function dateLabel() {
    var t = taipeiNow(), today = new Date(Date.UTC(t.y, t.m - 1, t.d)), p = state.date.split("-").map(Number);
    var diff = Math.round((Date.UTC(p[0], p[1] - 1, p[2]) - today) / 86400000);
    $("#dateBtn").textContent = diff === 0 ? "今天" : diff === 1 ? "明天" : p[1] + "/" + p[2];
  }

  // Phones share the desktop search and weather notice inside the bottom sheet.
  var moved = [["#sheetSearch", ".search"], ["#sheetHead", "#weather"]];
  var homes = moved.map(function (x) { var el = $(x[1]); var mark = document.createComment("home"); el.parentNode.insertBefore(mark, el); return { el: el, mark: mark, to: x[0] }; });
  var footer = $("footer");
  function layoutForWidth() {
    if (phone.matches) sheetBody.appendChild(footer);
    else panelListEl.append(footer);
    homes.forEach(function (h) {
      if (phone.matches) { var to = $(h.to); if (to.tagName === "P") to.after(h.el); else to.appendChild(h.el); }
      else h.mark.parentNode.insertBefore(h.el, h.mark.nextSibling);
    });
    searchEl.readOnly = phone.matches && !searching;
    // Phones: pinch replaces the zoom buttons (CSS hides them); locate and chargers sit bottom right, near the thumb.
    locateCtl.setPosition(phone.matches ? "bottomright" : "topleft");
    chargerCtl.setPosition(phone.matches ? "bottomright" : "topright");
    rainCtl.setPosition(phone.matches ? "bottomright" : "topright"); drawRain();
    if (!phone.matches) closePark();
    syncOffsets();
    drawMarkers();
    setSheet(phone.matches ? sheetState : "peek");
    map.invalidateSize();
  }
  function syncOffsets() {
    var root = document.documentElement.style;
    root.setProperty("--head-h", $(".timeline-toolbar").offsetHeight + "px");
    root.setProperty("--ctl-h", $(".controls").offsetHeight + "px");
    if (phone.matches) setSheet(sheetState);
  }
  // Space for the floating controls above the map's own buttons (they grow when search results open, etc.).
  if (window.ResizeObserver) {
    var controlsObserver = new ResizeObserver(syncOffsets);
    controlsObserver.observe($(".controls"));
    controlsObserver.observe($(".timeline-toolbar"));
    // The head grows with the summary text and weather line; keep the peek height and map in step.
    new ResizeObserver(function () { if (phone.matches) setSheet(sheetState); }).observe(sheetHead);
  }
  phone.addEventListener ? phone.addEventListener("change", layoutForWidth) : phone.addListener(layoutForWidth);
  window.addEventListener("resize", function () { if (phone.matches) setSheet(sheetState); });

  // ------------------------------------------------------------------ init
  setNow();
  // ?on=2026-12-05&t=16:00 (the weekend page): start on that day and time, if it is today or within a week.
  (function () {
    var q = new URLSearchParams(location.search), on = q.get("on"), m = /^(\d{2}):(00|30)$/.exec(q.get("t") || "");
    if (!on) return;
    var t = taipeiNow(), days = (Date.parse(on + "T00:00:00Z") - Date.UTC(t.y, t.m - 1, t.d)) / 86400000;
    if (/^\d{4}-\d{2}-\d{2}$/.test(on) && days >= 0 && days <= 7) {
      state.date = on; $("#date").value = on; atNow = false;
      var slot = m ? (Number(m[1]) * 60 + Number(m[2]) - 360) / 30 : -1;
      if (slot >= 0 && slot < 24) { state.slot = slot; $("#slot").value = slot; }
    }
    q.delete("on"); q.delete("t");
    var rest = q.toString();
    history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  })();
  layoutForWidth();
  fetch("api/regions/index.json").then(function (r) { return r.json(); }).then(function (regions) {
    state.regions = regions;
    initialView();  // fires moveend -> loads the regions in view
    loadRegionsInView();
    weather();
  });
  fetch("api/reports").then(function (r) { return r.ok ? r.json() : {}; }).then(function (all) {
    reports = all || {};
    render();
  }).catch(function () {});
  fetch("api/chargers.geojson").then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).then(function (gj) {
    chargers = gj.features; chargersLoaded = true;
    // The file can arrive before the regions list has given the map its first view; Leaflet
    // cannot place markers until then.
    map.whenReady(drawChargers);
  }, function () {
    // Only a failed download is reported as such (not a drawing error after it loaded).
    document.querySelectorAll("[data-layer] .n").forEach(function (o) { o.textContent = "!"; });
    mapToast("充電站資料暫時無法載入");
  });
})();
