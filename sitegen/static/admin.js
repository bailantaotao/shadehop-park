/* Admin page (sitegen/templates/admin.html). Talks only to /admin/api/* and the public data files.
   The park list comes from admin/parks.json, written at site build: [[id, name, district, city, kind, equipment]]. */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var root = document.querySelector('meta[name="shadehop-root"]').content;
  var EQUIPMENT = ["溜滑梯", "鞦韆", "攀爬架", "沙坑", "搖搖馬", "翹翹板", "戲水區", "體健設施", "腳踏車場地", "組合遊具", "磨石滑梯"];
  var parks = [], byId = {}, overrides = {}, vocab = EQUIPMENT.slice(), current = null, eqList = [];

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function msg(text, err) { var m = $("#msg"); m.textContent = text || ""; m.className = "adm-msg small" + (err ? " err" : ""); }
  function when(iso) { return iso ? new Date(iso).toLocaleString("zh-TW", { hour12: false }) : ""; }

  // Every admin call. An expired Access session answers with a redirect to the login page, which
  // fetch cannot follow across sites: say so instead of failing quietly.
  function api(path, method, body) {
    var opt = { method: method || "GET", redirect: "manual", cache: "no-store", headers: {} };
    if (body) { opt.headers["content-type"] = "application/json"; opt.body = JSON.stringify(body); }
    return fetch(root + "admin/api/" + path, opt).then(function (r) {
      if (r.type === "opaqueredirect" || r.status === 0) throw new Error("登入已過期，請重新整理頁面再登入一次");
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || "失敗（" + r.status + "）");
        return j;
      });
    });
  }

  /* ---------- tabs ---------- */
  var loaded = {};
  function show(tab) {
    document.querySelectorAll("[role=tab]").forEach(function (b) { b.setAttribute("aria-selected", String(b.dataset.tab === tab)); });
    document.querySelectorAll("[data-panel]").forEach(function (p) { p.hidden = p.dataset.panel !== tab; });
    msg("");
    if (tab === "reports") loadAllReports();
    if (tab === "stats" && !loaded.stats) { loaded.stats = true; loadStats(); }
    if (tab === "log") loadOverrides().then(renderLog);
    if (tab === "options") loadOptions();
    if (tab === "newparks") loadNewParks();
    if (tab === "parking") loadParking();
    if (tab === "links") loadLinks();
  }
  document.querySelectorAll("[role=tab]").forEach(function (b) {
    b.addEventListener("click", function () { history.replaceState(null, "", "#" + b.dataset.tab); show(b.dataset.tab); });
  });

  /* ---------- parks: search + edited list ---------- */
  function badge(id) {
    var o = overrides[id];
    if (!o) return "";
    var t = o.verdict === "yes" ? '<span class="adm-badge yes">確定有</span>' : o.verdict === "no" ? '<span class="adm-badge no">確定沒有</span>' : "";
    if (o.equipment) t += ' <span class="adm-badge">遊具 ' + o.equipment.length + "</span>";
    if (!t && o.note) t = '<span class="adm-badge">備註</span>';
    return t;
  }
  function row(p) {
    return '<li tabindex="0" data-id="' + esc(p[0]) + '"><span class="nm">' + esc(p[1]) + ' <span class="small muted">' + esc(p[3] + p[2]) +
      (p[4] === "park" ? "・遊具待確認" : "") + "</span></span>" + badge(p[0]) + "</li>";
  }
  function norm(s) { return String(s || "").toLowerCase().replace(/[\s臺]/g, function (c) { return c === "臺" ? "台" : ""; }); }
  function search() {
    var q = norm($("#q").value);
    var out = [];
    if (q) {
      for (var i = 0; i < parks.length && out.length < 40; i++) {
        var p = parks[i];
        if (p[0] === q || norm(p[1]).indexOf(q) >= 0 || norm(p[3] + p[2]).indexOf(q) >= 0) out.push(p);
      }
    }
    $("#results").innerHTML = q ? (out.length ? out.map(row).join("") : '<li class="muted">找不到符合的公園</li>') : "";
    $("#editedTitle").hidden = $("#edited").hidden = !!q;
  }
  function renderEdited() {
    var ids = Object.keys(overrides).sort(function (a, b) { return overrides[b].updated_at < overrides[a].updated_at ? -1 : 1; });
    $("#edited").innerHTML = ids.length ? ids.map(function (id) { return row(byId[id] || [id, id, "", "", ""]); }).join("") : '<li class="muted">還沒有編輯過任何公園</li>';
  }
  $("#q").addEventListener("input", search);
  [$("#results"), $("#edited")].forEach(function (ul) {
    function pick(e) { var li = e.target.closest("li[data-id]"); if (li) open(li.dataset.id); }
    ul.addEventListener("click", pick);
    ul.addEventListener("keydown", function (e) { if (e.key === "Enter") pick(e); });
  });

  function loadOverrides() {
    return api("overrides").then(function (j) {
      $("#me").textContent = j.me;
      overrides = {};
      j.overrides.forEach(function (o) { overrides[o.park_id] = o; });
      renderEdited();
      search();
      return j;
    });
  }

  /* ---------- editor ---------- */
  function open(id) {
    var p = byId[id];
    if (!p) { msg("找不到 " + id, true); return; }
    current = id;
    history.replaceState(null, "", "#park=" + id);
    $("#finder").hidden = true; $("#editor").hidden = false;
    $("#edName").textContent = p[1];
    $("#edSub").innerHTML = esc(p[3] + p[2]) + "・" + esc(id) + '・<a href="' + root + "parks/" + esc(id) + '/" target="_blank" rel="noopener">看公園頁</a>';
    $("#edData").textContent = "地圖資料的遊具：" + (p[5].length ? p[5].join("、") : "沒有") + (p[4] === "park" ? "（地圖上沒標遊戲場，目前顯示「遊具待確認」）" : "");
    var o = overrides[id] || {};
    document.querySelectorAll("input[name=verdict]").forEach(function (r) { r.checked = r.value === (o.verdict || ""); });
    $("#eqOn").checked = !!o.equipment;
    eqList = (o.equipment || p[5]).slice();
    drawChips();
    $("#note").value = o.note || "";
    $("#edWho").textContent = o.updated_at ? "上次修改：" + when(o.updated_at) + "（" + o.updated_by + "）" : "";
    $("#clear").disabled = !overrides[id];
    $("#edReports").textContent = "";
    loadParkReports(id);
    window.scrollTo(0, 0);
  }
  function close() {
    current = null;
    history.replaceState(null, "", "#parks");
    $("#editor").hidden = true; $("#finder").hidden = false;
    msg("");
  }
  $("#back").addEventListener("click", function (e) { e.preventDefault(); close(); });

  function drawChips() {
    var names = vocab.slice();
    eqList.forEach(function (e) { if (names.indexOf(e) < 0) names.push(e); });
    $("#chips").innerHTML = names.map(function (n) {
      return '<label><input type="checkbox" value="' + esc(n) + '"' + (eqList.indexOf(n) >= 0 ? " checked" : "") + "> " + esc(n) + "</label>";
    }).join("");
    $("#eqBox").hidden = !$("#eqOn").checked;
  }
  $("#chips").addEventListener("change", function (e) {
    var v = e.target.value;
    if (e.target.checked) { if (eqList.indexOf(v) < 0) eqList.push(v); } else eqList = eqList.filter(function (x) { return x !== v; });
  });
  $("#eqOn").addEventListener("change", function () { $("#eqBox").hidden = !$("#eqOn").checked; });
  function addEq() {
    var v = $("#eqNew").value.trim();
    if (!v) return;
    if (eqList.indexOf(v) < 0) eqList.push(v);
    $("#eqNew").value = "";
    drawChips();
  }
  $("#eqAdd").addEventListener("click", addEq);
  $("#eqNew").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addEq(); } });

  $("#save").addEventListener("click", function () {
    var verdict = (document.querySelector("input[name=verdict]:checked") || {}).value || null;
    var body = { park_id: current, verdict: verdict, equipment: $("#eqOn").checked ? eqList : null, note: $("#note").value };
    $("#save").disabled = true; msg("儲存中…");
    api("overrides", "PUT", body).then(function (o) {
      overrides[current] = o;
      renderEdited();
      $("#clear").disabled = false;
      $("#edWho").textContent = "上次修改：" + when(o.updated_at) + "（" + o.updated_by + "）";
      msg("已儲存，網站上幾分鐘內會看到。");
    }).catch(function (e) { msg(e.message, true); }).then(function () { $("#save").disabled = false; });
  });
  $("#clear").addEventListener("click", function () {
    if (!confirm("清掉這座公園的管理員設定，回到地圖資料與家長回報？")) return;
    var id = current;
    api("overrides", "DELETE", { park_id: id }).then(function () {
      delete overrides[id];
      renderEdited();
      open(id);
      msg("已還原。");
    }).catch(function (e) { msg(e.message, true); });
  });

  /* ---------- parents' reports ---------- */
  function reportTable(list, withPark) {
    if (!list.length) return "<p class=\"small muted\">沒有回報。</p>";
    return '<table class="adm-tbl"><thead><tr><th>時間</th>' + (withPark ? "<th>公園</th>" : "") + "<th>回報</th><th>遊具</th><th>回報者</th><th></th></tr></thead><tbody>" +
      list.map(function (r) {
        var p = byId[r.park_id];
        return '<tr class="' + (r.hidden ? "hidden" : "") + '"><td class="num">' + esc(when(r.created_at)) + "</td>" +
          (withPark ? '<td><a href="#park=' + esc(r.park_id) + '" data-open="' + esc(r.park_id) + '">' + esc(p ? p[1] : r.park_id) + "</a></td>" : "") +
          "<td>" + (r.verdict === "yes" ? "有遊戲場" : "沒有") + "</td><td>" + esc(r.equipment.join("、")) + "</td><td><code>" + esc(r.voter.slice(0, 8)) + "</code></td>" +
          '<td><button type="button" class="btn ghost" data-park="' + esc(r.park_id) + '" data-voter="' + esc(r.voter) + '" data-hidden="' + (r.hidden ? "1" : "") + '">' +
          (r.hidden ? "恢復" : "隱藏") + "</button></td></tr>";
      }).join("") + "</tbody></table>";
  }
  function tally(list) {
    var yes = 0, no = 0;
    list.forEach(function (r) { if (!r.hidden) { if (r.verdict === "yes") yes++; else no++; } });
    return list.length ? "家長回報：" + yes + " 位說有、" + no + " 位說沒有" : "還沒有家長回報";
  }
  function loadParkReports(id) {
    $("#parkReports").innerHTML = '<p class="small muted">讀取中…</p>';
    api("reports?park=" + encodeURIComponent(id)).then(function (j) {
      if (current !== id) return;
      $("#parkReports").innerHTML = reportTable(j.reports, false);
      $("#edReports").textContent = tally(j.reports);
    }).catch(function (e) { $("#parkReports").innerHTML = '<p class="small adm-msg err">' + esc(e.message) + "</p>"; });
  }
  function loadAllReports() {
    $("#allReports").innerHTML = '<p class="small muted">讀取中…</p>';
    api("reports").then(function (j) { $("#allReports").innerHTML = reportTable(j.reports, true); })
      .catch(function (e) { $("#allReports").innerHTML = '<p class="small adm-msg err">' + esc(e.message) + "</p>"; });
  }
  document.addEventListener("click", function (e) {
    var o = e.target.closest("[data-open]");
    if (o) { e.preventDefault(); show("parks"); open(o.dataset.open); return; }
    var b = e.target.closest("button[data-voter]");
    if (!b) return;
    b.disabled = true;
    api("reports", "POST", { park_id: b.dataset.park, voter: b.dataset.voter, hidden: !b.dataset.hidden }).then(function () {
      if (current === b.dataset.park && !$("#editor").hidden) loadParkReports(current); else loadAllReports();
      msg(b.dataset.hidden ? "已恢復這筆回報。" : "已隱藏這筆回報。");
    }).catch(function (err) { b.disabled = false; msg(err.message, true); });
  });

  /* ---------- usage numbers (was /stats/) ---------- */
  var NAMES = { landing: "進站", park_open: "開公園", filter_use: "用篩選", navigate_click: "點導航", fav_add: "加收藏", share_click: "點分享", detail_click: "點詳情", review_click: "點評論" };
  var ORDER = Object.keys(NAMES);
  function table(head, rows) {
    return '<div class="adm-wrap"><table class="adm-tbl"><thead><tr>' + head.map(function (h, i) { return "<th" + (i ? ' class="num"' : "") + ">" + esc(h) + "</th>"; }).join("") +
      "</tr></thead><tbody>" + rows.map(function (r) { return "<tr>" + r.map(function (c, i) { return "<td" + (i ? ' class="num"' : "") + ">" + c + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
  }
  function renderStats(d) {
    var byDay = {}, byUtm = {};
    d.daily_counts.forEach(function (r) {
      if (r.event !== "go_click") {
        var day = byDay[r.day] || (byDay[r.day] = {});
        var c = day[r.event] || (day[r.event] = { total: 0, visitors: 0 });
        c.total += r.total; c.visitors += r.visitors;
      }
      // Everything that arrived with a source (a UTM link, a /go/ link, another site), per source and campaign.
      if (!r.source || r.source === "direct") return;
      var k = r.source + "\u0000" + (r.campaign || "");
      var u = byUtm[k] || (byUtm[k] = { source: r.source, campaign: r.campaign || "", ev: {} });
      var e = u.ev[r.event] || (u.ev[r.event] = { total: 0, visitors: 0 });
      e.total += r.total; e.visitors += r.visitors;
    });
    // Crawlers and link-preview fetchers, counted apart: their link clicks get a column next to people's.
    (d.crawler_counts || []).forEach(function (r) {
      if (r.event !== "go_click" || !r.source) return;
      var k = r.source + "\u0000" + (r.campaign || "");
      var u = byUtm[k] || (byUtm[k] = { source: r.source, campaign: r.campaign || "", ev: {} });
      var e = u.ev.crawler || (u.ev.crawler = { total: 0 });
      e.total += r.total;
    });
    var days = Object.keys(byDay).sort().reverse();
    var html = '<section class="pcard"><h2 class="ptitle">每日事件（次數／不重複訪客）</h2>';
    html += days.length ? table(["日期"].concat(ORDER.map(function (e) { return NAMES[e]; })), days.map(function (day) {
      return [esc(day)].concat(ORDER.map(function (e) { var c = byDay[day][e]; return c ? c.total + (e === "landing" ? " / " + c.visitors : "") : "–"; }));
    })) : "<p>這段期間沒有資料。</p>";
    html += "</section>";
    var utm = Object.keys(byUtm).map(function (k) { return byUtm[k]; });
    var weight = function (u) { var l = u.ev.landing, g = u.ev.go_click; return (l ? l.total : 0) + (g ? g.total : 0); };
    utm.sort(function (a, b) { return weight(b) - weight(a) || a.source.localeCompare(b.source); });
    var UTM_COLS = ["go_click", "crawler", "landing", "park_open", "navigate_click", "fav_add", "share_click", "detail_click", "review_click"];
    var cell = function (u, e) { var c = u.ev[e]; return c ? c.total + (e === "landing" || e === "go_click" ? " / " + c.visitors : "") : "–"; };
    html += '<section class="pcard"><h2 class="ptitle">來源與活動（UTM）</h2>' + (utm.length ?
      table(["來源／活動"].concat(UTM_COLS.map(function (e) { return e === "go_click" ? "連結點擊" : e === "crawler" ? "爬蟲點擊" : NAMES[e]; })), utm.map(function (u) {
        return [esc(u.source) + '<span class="muted">／' + esc(u.campaign || "–") + "</span>"].concat(UTM_COLS.map(function (e) { return cell(u, e); }));
      }))
      : "<p>這段期間沒有帶來源的造訪。</p>") +
      '<p class="small muted">「連結點擊」是 /go/ 和短網址在伺服器記到的真人點擊，爬蟲和貼文縮圖程式另記在「爬蟲點擊」（2026-12-05 起；更早的「連結點擊」兩種混在一起）；進站與連結點擊顯示「次數 / 不重複訪客」。之後的開公園、導航等，是同一次瀏覽帶著這個來源發生的。站內分享按鈕的連結記為 share／park_share；從其他網站點進來、沒帶 UTM 的，來源是那個網站的網域。</p></section>';
    var tp = d.top_navigate_parks_7d || [];
    html += '<section class="pcard"><h2 class="ptitle">近 7 天最常被導航的公園</h2>' + (tp.length ?
      table(["公園", "點擊"], tp.map(function (p) {
        var k = byId[p.park_id];
        return ['<a href="' + root + "parks/" + esc(p.park_id) + '/" target="_blank" rel="noopener">' + esc(k ? k[1] : p.park_id) + "</a>", p.clicks];
      })) : "<p>沒有資料。</p>") + "</section>";
    html += '<p class="small muted">資料產生於 ' + esc(when(d.generated_at)) + "，起算日 " + esc(d.since) + "。</p>";
    $("#statsOut").innerHTML = html;
  }
  function loadStats() {
    $("#statsOut").innerHTML = '<p class="small muted">讀取中…</p>';
    api("stats?days=" + encodeURIComponent($("#days").value)).then(renderStats)
      .catch(function (e) { $("#statsOut").innerHTML = '<p class="small adm-msg err">' + esc(e.message) + "</p>"; });
  }
  $("#days").addEventListener("change", loadStats);

  /* ---------- edit log ---------- */
  var ACTION = { set: "修改", clear: "還原", hide_report: "隱藏回報", show_report: "恢復回報", equipment_options: "改回報選項", parking_add: "新增停車場", parking_delete: "刪除停車場", park_add: "新增公園", park_delete: "刪除公園", link_add: "新增短連結", link_delete: "刪除短連結" };
  function renderLog(j) {
    $("#logOut").innerHTML = j.log.length ? '<table class="adm-tbl"><thead><tr><th>時間</th><th>誰</th><th>公園</th><th>動作</th><th>內容</th></tr></thead><tbody>' +
      j.log.map(function (l) {
        var p = byId[l.park_id], d = {};
        try { d = JSON.parse(l.detail || "{}"); } catch (e) {}
        if (l.action === "equipment_options") {
          return '<tr><td class="num">' + esc(when(l.at)) + "</td><td>" + esc(l.email) + "</td><td>–</td><td>" + esc(ACTION[l.action]) + "</td><td>" + esc((d.after || []).join("、")) + "</td></tr>";
        }
        if (/^(parking|park)_(add|delete)$/.test(l.action)) {
          return '<tr><td class="num">' + esc(when(l.at)) + "</td><td>" + esc(l.email) + "</td><td>–</td><td>" + esc(ACTION[l.action]) + "</td><td>" + esc(d.name || "") + "</td></tr>";
        }
        if (l.action === "link_add" || l.action === "link_delete") {
          return '<tr><td class="num">' + esc(when(l.at)) + "</td><td>" + esc(l.email) + "</td><td>" + esc(p ? p[1] : l.park_id ? l.park_id : "首頁") + "</td><td>" + esc(ACTION[l.action]) +
            "</td><td>/s/" + esc(d.code || "") + "　" + esc([d.source, d.campaign].filter(Boolean).join("／")) + "</td></tr>";
        }
        var detail = l.action === "set" ? [d.verdict === "yes" ? "確定有" : d.verdict === "no" ? "確定沒有" : "", d.equipment ? "遊具：" + d.equipment.join("、") : "", d.note ? "備註：" + d.note : ""].filter(Boolean).join("；") : "";
        return '<tr><td class="num">' + esc(when(l.at)) + "</td><td>" + esc(l.email) + '</td><td><a href="#park=' + esc(l.park_id) + '" data-open="' + esc(l.park_id) + '">' +
          esc(p ? p[1] : l.park_id) + "</a></td><td>" + esc(ACTION[l.action] || l.action) + "</td><td>" + esc(detail) + "</td></tr>";
      }).join("") + "</tbody></table>" : '<p class="small muted">還沒有紀錄。</p>';
  }

  /* ---------- report form options ---------- */
  var opts = [], saved = "[]";
  function dirty() { return JSON.stringify(opts) !== saved; }
  function drawOpts() {
    $("#optList").innerHTML = opts.map(function (o, i) {
      return '<li class="' + (o.hidden ? "off" : "") + '" data-i="' + i + '">' +
        '<input type="text" value="' + esc(o.name) + '" maxlength="20" aria-label="選項名稱">' +
        '<button type="button" class="ic" data-move="-1" aria-label="上移"' + (i ? "" : " disabled") + ">↑</button>" +
        '<button type="button" class="ic" data-move="1" aria-label="下移"' + (i < opts.length - 1 ? "" : " disabled") + ">↓</button>" +
        '<label><input type="checkbox" data-hide' + (o.hidden ? " checked" : "") + "> 隱藏</label>" +
        '<button type="button" class="ic" data-del aria-label="刪除">✕</button></li>';
    }).join("");
    $("#optSave").disabled = $("#optReset").disabled = !dirty();
  }
  function loadOptions() {
    if (dirty()) return;
    $("#optList").innerHTML = '<li class="muted">讀取中…</li>';
    api("equipment").then(function (j) {
      opts = j.options; saved = JSON.stringify(opts);
      j.options.forEach(function (o) { if (vocab.indexOf(o.name) < 0) vocab.push(o.name); });
      drawOpts();
    }).catch(function (e) { msg(e.message, true); });
  }
  $("#optList").addEventListener("input", function (e) {
    var li = e.target.closest("li[data-i]");
    if (!li || e.target.type !== "text") return;
    opts[+li.dataset.i].name = e.target.value;
    $("#optSave").disabled = $("#optReset").disabled = !dirty();
  });
  $("#optList").addEventListener("change", function (e) {
    var li = e.target.closest("li[data-i]");
    if (li && e.target.hasAttribute("data-hide")) { opts[+li.dataset.i].hidden = e.target.checked; drawOpts(); }
  });
  $("#optList").addEventListener("click", function (e) {
    var li = e.target.closest("li[data-i]"), b = e.target.closest("button");
    if (!li || !b) return;
    var i = +li.dataset.i;
    if (b.hasAttribute("data-move")) {
      var j = i + +b.dataset.move, t = opts[i]; opts[i] = opts[j]; opts[j] = t;
    } else if (b.hasAttribute("data-del")) {
      if (!confirm("刪除「" + opts[i].name + "」？以前的回報不會被改到；只是想暫時不顯示的話，可以改用「隱藏」。")) return;
      opts.splice(i, 1);
    }
    drawOpts();
  });
  function addOpt() {
    var v = $("#optNew").value.trim();
    if (!v) return;
    if (opts.some(function (o) { return o.name === v; })) { msg("「" + v + "」已經在清單裡了", true); return; }
    var other = opts.findIndex(function (o) { return o.name === "其他"; });
    opts.splice(other >= 0 ? other : opts.length, 0, { name: v, hidden: false });  // keep 其他 last
    $("#optNew").value = ""; msg("");
    drawOpts();
  }
  $("#optAdd").addEventListener("click", addOpt);
  $("#optNew").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addOpt(); } });
  $("#optReset").addEventListener("click", function () { opts = JSON.parse(saved); drawOpts(); msg(""); });
  $("#optSave").addEventListener("click", function () {
    $("#optSave").disabled = true; msg("儲存中…");
    api("equipment", "PUT", { options: opts }).then(function (j) {
      opts = j.options; saved = JSON.stringify(opts);
      j.options.forEach(function (o) { if (vocab.indexOf(o.name) < 0) vocab.push(o.name); });
      drawOpts();
      msg("已儲存，公園頁的回報表單幾分鐘內會更新。");
    }).catch(function (e) { msg(e.message, true); $("#optSave").disabled = false; });
  });
  window.addEventListener("beforeunload", function (e) { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });

  /* ---------- parks OSM and the registries lack ---------- */
  var npEq = [], npRegions = null;
  function drawNpChips() {
    var names = vocab.slice();
    npEq.forEach(function (e) { if (names.indexOf(e) < 0) names.push(e); });
    $("#npChips").innerHTML = names.map(function (n) {
      return '<label><input type="checkbox" value="' + esc(n) + '"' + (npEq.indexOf(n) >= 0 ? " checked" : "") + "> " + esc(n) + "</label>";
    }).join("");
  }
  $("#npChips").addEventListener("change", function (e) {
    var v = e.target.value;
    npEq = npEq.filter(function (x) { return x !== v; });
    if (e.target.checked) npEq.push(v);
  });
  function addNpEq() {
    var v = $("#npEqNew").value.trim();
    if (v && npEq.indexOf(v) < 0) npEq.push(v);
    $("#npEqNew").value = "";
    drawNpChips();
  }
  $("#npEqAdd").addEventListener("click", addNpEq);
  $("#npEqNew").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addNpEq(); } });
  function loadNewParks() {
    drawNpChips();
    api("parks").then(function (j) {
      $("#npList").innerHTML = j.parks.length ? '<table class="adm-tbl"><thead><tr><th>名稱</th><th>座標</th><th>遊具</th><th>狀態</th><th>新增</th><th></th></tr></thead><tbody>' +
        j.parks.map(function (k) {
          // Once built, the park is in the site's list as <region prefix>-m<id>.
          var live = parks.filter(function (p) { return p[0].split("-")[1] === "m" + k.id; })[0];
          return "<tr><td>" + (live ? '<a href="' + root + "parks/" + esc(live[0]) + '/?view=detail" target="_blank" rel="noopener">' + esc(k.name) + "</a>" : esc(k.name)) +
            '<div class="small muted">' + esc(k.address) + '</div></td><td class="num">' + k.lat + ", " + k.lng + "</td><td>" + esc(k.equipment.join("、") || "–") +
            "</td><td>" + (live ? '<span class="adm-badge yes">已上線</span>' : '<span class="adm-badge">等待上線</span>') + "</td><td>" + esc(when(k.created_at)) +
            '</td><td><button type="button" class="btn warn" data-npdel="' + k.id + '" data-name="' + esc(k.name) + '">刪除</button></td></tr>';
        }).join("") + "</tbody></table>" : '<p class="small muted">還沒有。</p>';
    }).catch(function (e) { msg(e.message, true); });
  }
  $("#npList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-npdel]");
    if (!b || !confirm("刪除「" + b.dataset.name + "」？已上線的公園頁會在下一次更新資料後移除。")) return;
    api("parks", "DELETE", { id: +b.dataset.npdel }).then(function () { msg("已刪除。"); loadNewParks(); }).catch(function (er) { msg(er.message, true); });
  });
  $("#npForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var m = $("#npCoord").value.match(/(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)/), name = $("#npName").value.trim();
    if (!m) { msg("座標格式不對，請貼「緯度, 經度」，例如 25.0605946, 121.2957764", true); return; }
    var lat = +m[1], lng = +m[2];
    var same = parks.filter(function (p) { return norm(p[1]) === norm(name); });
    if (same.length && !confirm("已經有同名的公園：" + same.map(function (p) { return p[3] + p[2] + " " + p[1]; }).join("、") + "。還是要新增？")) return;
    $("#npAdd").disabled = true; msg("儲存中…");
    (npRegions ? Promise.resolve(npRegions) : fetch(root + "api/regions/index.json").then(function (r) { return r.json(); })).then(function (rs) {
      npRegions = rs;
      var inside = rs.some(function (r) { return lng >= r.bbox[0] && lat >= r.bbox[1] && lng <= r.bbox[2] && lat <= r.bbox[3]; });
      if (!inside) throw new Error("座標不在目前收錄的縣市：" + rs.map(function (r) { return r.city; }).join("、"));
      return api("parks", "POST", { name: name, lat: lat, lng: lng, address: $("#npAddr").value, equipment: npEq,
        source: $("#npSource").value, note: $("#npNote").value });
    }).then(function () {
      $("#npForm").reset(); npEq = []; msg("已新增，等待上線。"); loadNewParks();
    }).catch(function (er) { msg(er.message, true); }).then(function () { $("#npAdd").disabled = false; });
  });

  /* ---------- parking lots OSM lacks ---------- */
  function loadParking() {
    api("parking").then(function (j) {
      $("#pkList").innerHTML = j.lots.length ? '<table class="adm-tbl"><thead><tr><th>名稱</th><th>座標</th><th>車位</th><th>收費</th><th>新增</th><th></th></tr></thead><tbody>' +
        j.lots.map(function (l) {
          return "<tr><td>" + esc(l.name) + '<div class="small muted">' + esc(l.address) + "</div></td><td class=\"num\">" + l.lat + ", " + l.lng + "</td><td>" +
            (l.capacity == null ? "–" : l.capacity) + "</td><td>" + (l.fee === "yes" ? "收費" : l.fee === "no" ? "免費" : "–") + "</td><td>" + esc(when(l.created_at)) +
            '</td><td><button type="button" class="btn warn" data-pkdel="' + l.id + '" data-name="' + esc(l.name) + '">刪除</button></td></tr>';
        }).join("") + "</tbody></table>" : '<p class="small muted">還沒有。</p>';
    }).catch(function (e) { msg(e.message, true); });
  }
  $("#pkList").addEventListener("click", function (e) {
    var b = e.target.closest("[data-pkdel]");
    if (!b || !confirm("刪除「" + b.dataset.name + "」？")) return;
    api("parking", "DELETE", { id: +b.dataset.pkdel }).then(function () { msg("已刪除。"); loadParking(); }).catch(function (er) { msg(er.message, true); });
  });
  $("#pkForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var m = $("#pkCoord").value.match(/(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)/);
    if (!m) { msg("座標格式不對，請貼「緯度, 經度」，例如 24.9369602, 121.1889212", true); return; }
    $("#pkAdd").disabled = true; msg("儲存中…");
    api("parking", "POST", { name: $("#pkName").value, lat: +m[1], lng: +m[2], address: $("#pkAddr").value, capacity: $("#pkCap").value,
      fee: $("#pkFee").value || null, note: $("#pkNote").value }).then(function () {
      $("#pkForm").reset(); msg("已新增。下一次資料更新後會出現在附近的公園。"); loadParking();
    }).catch(function (er) { msg(er.message, true); }).then(function () { $("#pkAdd").disabled = false; });
  });

  /* ---------- short links for social posts ---------- */
  var SITE = location.origin;
  function shortUrl(code) { return SITE + "/s/" + code; }
  function parkLabel(p) { return p[1] + "（" + p[3] + (p[2] !== p[3] ? p[2] : "") + "）· " + p[0]; }
  // What was typed in the park field: "", 週末頁 (or a /weekend/ URL), a park picked from the list,
  // a bare code, or a park URL.
  var WEEKEND = "週末頁（/weekend/）";
  function pickPark(v) {
    v = String(v || "").trim();
    if (!v) return "";
    if (v === WEEKEND || v === "週末頁" || /^(https?:\/\/[^/]+)?\/weekend\/?(?:[?#].*)?$/.test(v)) return "weekend";
    var m = v.match(/([a-z]{2,4}-[a-z][0-9a-f]+)\s*\/?\s*(?:[?#].*)?$/) || v.match(/\/parks\/([a-z]{2,4}-[a-z][0-9a-f]+)/);
    if (m && byId[m[1]]) return m[1];
    var hits = parks.filter(function (p) { return p[1] === v; });
    return hits.length === 1 ? hits[0][0] : null;
  }
  function fillParkList() {
    if ($("#lkParks").childElementCount) return;
    $("#lkParks").innerHTML = '<option value="' + esc(WEEKEND) + '">' + parks.map(function (p) { return '<option value="' + esc(parkLabel(p)) + '">'; }).join("");
  }
  function copyText(t, b) {
    var done = function () { if (b) { var o = b.textContent; b.textContent = "已複製"; setTimeout(function () { b.textContent = o; }, 1500); } };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, function () { prompt("複製這個網址：", t); });
    else prompt("複製這個網址：", t);
  }
  function loadLinks() {
    fillParkList();
    api("links").then(function (j) {
      $("#lkList").innerHTML = j.links.length ? '<table class="adm-tbl"><thead><tr><th>短網址</th><th>連到</th><th>來源／活動</th><th class="num">真人點擊</th><th class="num">爬蟲</th><th>建立</th><th></th></tr></thead><tbody>' +
        j.links.map(function (l) {
          var p = byId[l.park_id], u = shortUrl(l.code);
          return '<tr><td><a href="' + esc(u) + '" target="_blank" rel="noopener">/s/' + esc(l.code) + '</a> <button type="button" class="btn ghost" data-lkcopy="' + esc(u) + '">複製</button>' +
            (l.note ? '<div class="small muted">' + esc(l.note) + "</div>" : "") + "</td><td>" +
            (l.park_id === "weekend" ? '<a href="' + root + 'weekend/" target="_blank" rel="noopener">週末頁</a>' :
             l.park_id ? '<a href="' + root + "parks/" + esc(l.park_id) + '/?view=detail" target="_blank" rel="noopener">' + esc(p ? p[1] : l.park_id) + "</a>" : "首頁") +
            "</td><td>" + esc(l.source) + '<span class="muted">／' + esc(l.campaign || "–") + (l.medium && l.medium !== "social" ? "・" + esc(l.medium) : "") + "</span></td>" +
            '<td class="num">' + l.clicks + '</td><td class="num">' + l.bot_clicks + "</td><td>" + esc(when(l.created_at)) + "<div class=\"small muted\">" + esc(l.created_by) + "</div></td>" +
            '<td><button type="button" class="btn warn" data-lkdel="' + esc(l.code) + '">刪除</button></td></tr>';
        }).join("") + "</tbody></table>" : '<p class="small muted">還沒有。</p>';
    }).catch(function (e) { msg(e.message, true); });
  }
  $("#lkList").addEventListener("click", function (e) {
    var c = e.target.closest("[data-lkcopy]");
    if (c) { copyText(c.dataset.lkcopy, c); return; }
    var b = e.target.closest("[data-lkdel]");
    if (!b || !confirm("刪除 /s/" + b.dataset.lkdel + "？已經貼出去的這條連結會改成連到首頁。")) return;
    api("links", "DELETE", { code: b.dataset.lkdel }).then(function () { msg("已刪除。"); loadLinks(); }).catch(function (er) { msg(er.message, true); });
  });
  $("#lkOut").addEventListener("click", function (e) { var c = e.target.closest("[data-lkcopy]"); if (c) copyText(c.dataset.lkcopy, c); });
  $("#lkForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var id = pickPark($("#lkPark").value);
    if (id === null) { msg("找不到這座公園，請從清單選，或貼公園頁網址（週末頁就填「週末頁」）。", true); return; }
    $("#lkAdd").disabled = true; msg("產生中…");
    api("links", "POST", { park_id: id, source: $("#lkSource").value, campaign: $("#lkCampaign").value, medium: $("#lkMedium").value, note: $("#lkNote").value }).then(function (j) {
      var u = shortUrl(j.code);
      $("#lkOut").innerHTML = '短連結：<a href="' + esc(u) + '" target="_blank" rel="noopener"><b>' + esc(u) + '</b></a> <button type="button" class="btn ghost" data-lkcopy="' + esc(u) + '">複製</button>';
      msg(""); $("#lkNote").value = ""; loadLinks();
    }).catch(function (er) { msg(er.message, true); }).then(function () { $("#lkAdd").disabled = false; });
  });

  /* ---------- start ---------- */
  msg("讀取中…");
  Promise.all([
    fetch(root + "admin/parks.json", { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("公園清單讀取失敗"); return r.json(); }),
    loadOverrides(),
  ]).then(function (res) {
    parks = res[0].parks;
    parks.forEach(function (p) { byId[p[0]] = p; });
    (res[0].vocab || []).forEach(function (v) { if (vocab.indexOf(v) < 0) vocab.push(v); });
    api("equipment").then(function (j) { j.options.forEach(function (o) { if (vocab.indexOf(o.name) < 0) vocab.push(o.name); }); }).catch(function () {});
    renderEdited();
    msg("");
    var h = location.hash.slice(1);
    if (h.indexOf("park=") === 0) open(h.slice(5));
    else if (["reports", "options", "newparks", "parking", "links", "stats", "log"].indexOf(h) >= 0) show(h);
  }).catch(function (e) { msg(e.message, true); });
})();
