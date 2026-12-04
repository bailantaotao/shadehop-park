"""Five-park social card (1600x2000 PNG) in the site's UI style, with data-driven illustrations.

Every drawn object comes from a fact in data/parks/<id>.json:
  - play equipment only from the official registry text (official.equipment / official.facilities);
    a park with no equipment data gets an empty play-area outline and the label 遊具待確認;
  - trees only when shade_types lists a tree count; parking drawn as underground/surface/multi-storey
    according to parking[].kind; toilet, store, charger shown with their real distances.
The scene is a sketch (not to scale); distances are straight-line. HTML+SVG is rendered by Playwright.

Usage: python -m sitegen.social_card OUT.png [--month 12] [--font-dir DIR]
"""

from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PARKS = ["tp-o3036242769171", "nt-w239613955", "ty-w1009116031", "hc-w1531809158", "hcy-w492346303"]
CITY_SHORT = {"臺北市": "臺北", "新北市": "新北", "桃園市": "桃園", "新竹市": "新竹市", "新竹縣": "新竹縣"}
CLS = {"hi": "#0e6e50", "mid": "#c08a00", "lo": "#d4462f", "weak": "#5b8fc4", "night": "#9aa3a0"}


def esc(s) -> str:
    return html.escape(str(s))


def slot_class(v, i: int) -> str:
    if v is None:
        return "night"
    if i < 4 or i >= 22:
        return "weak"
    return "hi" if v >= 0.6 else "mid" if v >= 0.3 else "lo"


# ---------------------------------------------------------------- facts -> scene
def equipment_items(p: dict) -> list[tuple[str, int]] | None:
    """[(kind, count)] from the official registry only; None when the registry has nothing."""
    off = p.get("official") or {}
    out: list[tuple[str, int]] = []
    eq = off.get("equipment")
    if isinstance(eq, dict):
        for name, n in eq.items():
            out.append((name, int(n)))
    elif off.get("facilities"):
        for part in re.split(r"[、，,]", off["facilities"]):
            part = part.strip()
            if not part:
                continue
            m = re.search(r"(\d+)\s*[座組]", part)
            out.append((re.sub(r"\d+\s*[座組]", "", part), int(m.group(1)) if m else 1))
    return out or None


# Registry wording -> a drawable piece. Anything not listed (e.g. 其他) is shown as text only.
def piece_for(name: str) -> str | None:
    table = [("組合遊具", "combo"), ("複合式", "combo"), ("搖搖樂", "rocker"), ("鳥巢", "nest"),
             ("地景式溜滑梯", "slide"), ("磨石子溜滑梯", "slide"), ("攀岩牆溜滑梯", "slide"),
             ("沙坑", "sand"), ("攀爬", "climb"), ("旋轉", "spinner"), ("彈跳床", "trampoline"),
             ("小車車", "minicar")]
    for key, kind in table:
        if key in name:
            return kind
    return None


def tree_count(p: dict) -> int:
    return sum(int(s.get("trees") or 0) for s in p.get("shade_types", []) if s.get("type") == "tree_canopy")


def facts(p: dict, month: int) -> dict:
    a = p["amenities"]
    chg = p["charger_summary"]
    win = p["best_shade_windows"].get(str(month))
    slots = p["shade_timetable"]["slots"][str(month)]
    pk = p["parking"][0] if p["parking"] else None
    peak = [slots[i] for i in range(win["start_slot"], win["end_slot"])] if win else []
    return {
        "id": p["id"], "name": p["park_name"] or p["name"], "city": CITY_SHORT.get(p["region"]["city"], p["region"]["city"]),
        "district": p["region"]["district"], "level": p["level"],
        "win": win, "win_pct": round(100 * sum(peak) / len(peak)) if peak else None, "slots": slots,
        "parking": pk, "toilet": a.get("toilet", {}), "store": a.get("convenience_store", {}),
        "fast_m": chg.get("nearest_fast_m"), "slow_m": chg.get("nearest_slow_m"),
        "n_fast": chg.get("fast", 0), "n_slow": chg.get("slow", 0),
        "equipment": equipment_items(p), "trees": tree_count(p), "area": p.get("area_m2"),
        "rain_proof": p["rain_cover"]["value"], "date": p["updated_at"],
    }


# ---------------------------------------------------------------- SVG pieces
# All pieces are drawn on a ground line y=0 and anchored at x=0 (their left edge).
def svg_piece(kind: str, x: float, y: float) -> str:
    g = f'<g transform="translate({x:.0f},{y:.0f})">'
    if kind == "combo":
        return g + ('<rect x="0" y="-62" width="16" height="62" rx="3" fill="#2563c9"/><rect x="58" y="-46" width="14" height="46" rx="3" fill="#2563c9"/>'
                    '<rect x="-4" y="-76" width="82" height="16" rx="6" fill="#d9480f"/><rect x="16" y="-44" width="42" height="8" fill="#c08a00"/>'
                    '<path d="M72 -46 L112 0 L96 0 L66 -36Z" fill="#e8b73a"/></g>')
    if kind == "slide":
        return g + ('<rect x="0" y="-58" width="14" height="58" rx="3" fill="#2563c9"/><rect x="-6" y="-70" width="40" height="14" rx="6" fill="#d9480f"/>'
                    '<path d="M28 -56 C70 -50 84 -20 104 -4 L104 0 L90 0 C74 -14 62 -38 28 -42Z" fill="#e8b73a"/></g>')
    if kind == "rocker":
        return g + ('<path d="M0 -4 Q36 12 72 -4" stroke="#7a5c3c" stroke-width="7" fill="none" stroke-linecap="round"/>'
                    '<ellipse cx="36" cy="-26" rx="26" ry="18" fill="#d4462f"/><circle cx="52" cy="-34" r="9" fill="#d4462f"/>'
                    '<rect x="30" y="-12" width="8" height="10" rx="3" fill="#8b2f21"/></g>')
    if kind == "nest":
        return g + ('<path d="M0 0 L34 -78 L68 0" stroke="#5d6763" stroke-width="6" fill="none" stroke-linejoin="round"/>'
                    '<path d="M34 -78 V-30" stroke="#5d6763" stroke-width="3"/><ellipse cx="34" cy="-22" rx="28" ry="9" fill="none" stroke="#7a5c3c" stroke-width="6"/></g>')
    if kind == "sand":
        return g + '<ellipse cx="46" cy="-6" rx="48" ry="12" fill="#ead7a1" stroke="#c9b06a" stroke-width="3"/></g>'
    if kind == "climb":
        return g + ('<path d="M0 0 V-62 M70 0 V-62 M0 -62 H70 M0 -42 H70 M0 -22 H70 M23 0 V-62 M46 0 V-62" stroke="#5d6763" stroke-width="4" fill="none"/></g>')
    if kind == "spinner":
        return g + ('<rect x="30" y="-18" width="8" height="18" fill="#5d6763"/><ellipse cx="34" cy="-22" rx="34" ry="9" fill="#2563c9"/>'
                    '<ellipse cx="34" cy="-22" rx="14" ry="4" fill="#e8b73a"/></g>')
    if kind == "trampoline":
        return g + ('<ellipse cx="48" cy="-24" rx="48" ry="10" fill="#1d2321"/><ellipse cx="48" cy="-26" rx="40" ry="6" fill="#2563c9"/>'
                    '<path d="M10 -20 L4 0 M86 -20 L92 0 M48 -14 V0" stroke="#5d6763" stroke-width="4"/></g>')
    if kind == "minicar":
        return g + ('<rect x="0" y="-26" width="70" height="18" rx="8" fill="#d9480f"/><rect x="16" y="-42" width="34" height="18" rx="7" fill="#f2a56b"/>'
                    '<circle cx="16" cy="-6" r="9" fill="#1d2321"/><circle cx="54" cy="-6" r="9" fill="#1d2321"/></g>')
    return g + "</g>"


def svg_tree(x: float, y: float, s: float = 1.0) -> str:
    return (f'<g transform="translate({x:.0f},{y:.0f}) scale({s})"><rect x="-6" y="-60" width="12" height="60" fill="#7a5c3c"/>'
            '<circle cx="0" cy="-92" r="44" fill="#2f8f5b"/><circle cx="-26" cy="-72" r="28" fill="#3aa86b"/><circle cx="28" cy="-74" r="28" fill="#278050"/></g>')


def svg_parking(kind: str | None, x: float, y: float) -> str:
    g = f'<g transform="translate({x:.0f},{y:.0f})">'
    if kind == "underground":  # a ramp going below the ground line
        return g + ('<path d="M0 0 L70 0 L70 44 L0 12Z" fill="#c8cfca"/><rect x="0" y="-34" width="14" height="34" fill="#5d6763"/>'
                    '<rect x="-6" y="-60" width="38" height="28" rx="6" fill="#1f6f5c"/><text x="13" y="-39" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">P</text></g>')
    if kind == "multi-storey":
        return g + ('<rect x="0" y="-78" width="86" height="78" rx="4" fill="#9aa3a0"/>'
                    + "".join(f'<rect x="8" y="{-70 + i * 18}" width="70" height="10" fill="#dde1dc"/>' for i in range(4)) +
                    '<rect x="26" y="-100" width="34" height="24" rx="6" fill="#1f6f5c"/><text x="43" y="-82" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">P</text></g>')
    # surface (and unknown kind): a flat lot with a sign
    return g + ('<rect x="0" y="-6" width="96" height="6" fill="#c8cfca"/><rect x="42" y="-62" width="6" height="58" fill="#5d6763"/>'
                '<rect x="26" y="-96" width="38" height="36" rx="6" fill="#1f6f5c"/><text x="45" y="-70" font-size="24" font-weight="700" fill="#fff" text-anchor="middle">P</text></g>')


def svg_toilet(x: float, y: float) -> str:
    return (f'<g transform="translate({x:.0f},{y:.0f})"><rect x="0" y="-52" width="52" height="52" rx="4" fill="#dde1dc"/><rect x="-4" y="-60" width="60" height="12" rx="4" fill="#5d6763"/>'
            '<circle cx="18" cy="-34" r="5" fill="#2563c9"/><path d="M12 -26 h12 v14 h-12z" fill="#2563c9"/><circle cx="36" cy="-34" r="5" fill="#d4462f"/><path d="M30 -26 h12 l-2 6 v8 h-8 v-8z" fill="#d4462f"/></g>')


def svg_store(x: float, y: float) -> str:
    return (f'<g transform="translate({x:.0f},{y:.0f})"><rect x="0" y="-60" width="84" height="60" rx="4" fill="#f7f7f4" stroke="#9aa3a0" stroke-width="3"/>'
            + "".join(f'<rect x="{i * 14}" y="-76" width="14" height="22" fill="{"#1f6f5c" if i % 2 == 0 else "#fff"}" stroke="#1f6f5c" stroke-width="2"/>' for i in range(6)) +
            '<rect x="30" y="-36" width="26" height="36" fill="#cfe6df"/><rect x="8" y="-44" width="14" height="22" fill="#cfe6df"/></g>')


def svg_charger(fast: bool, x: float, y: float) -> str:
    c = "#d9480f" if fast else "#1971c2"
    return (f'<g transform="translate({x:.0f},{y:.0f})"><rect x="0" y="-70" width="34" height="70" rx="8" fill="{c}"/><rect x="6" y="-62" width="22" height="26" rx="4" fill="#fff"/>'
            f'<path d="M19 -60 l-8 14 h7 l-3 12 l10 -16 h-7z" fill="{c}"/><path d="M34 -40 q16 0 16 18 v22" stroke="#1d2321" stroke-width="4" fill="none"/></g>')


def scene(f: dict) -> str:
    """420x300 sketch. Left: the park's own content. Right: nearby places in order of straight-line distance."""
    W, H, GY = 740, 300, 236
    out = [f'<svg viewBox="0 0 {W} {H}" width="{W}" height="{H}" xmlns="http://www.w3.org/2000/svg">',
           f'<rect width="{W}" height="{H}" rx="14" fill="#e9f3ee"/>',
           f'<rect y="{GY}" width="{W}" height="{H - GY}" fill="#c9e3d4"/>',
           f'<rect y="{GY}" width="{W}" height="5" fill="#9fc9b3"/>']
    # park content ------------------------------------------------------------
    x = 20
    items = f["equipment"]
    trees = min(f["trees"], 2)
    for _ in range(trees):
        out.append(svg_tree(x + 36, GY + 6))
        x += 90
    if items:
        drawn = []
        for name, n in items:
            kind = piece_for(name)
            if kind:
                drawn.append((kind, min(n, 2)))
        budget = 330 - (x - 20)
        for kind, n in drawn:
            for _ in range(n):
                w = {"combo": 118, "slide": 110, "rocker": 80, "nest": 76, "sand": 100, "climb": 78, "spinner": 74, "trampoline": 100, "minicar": 78}[kind]
                if x + w > 372:
                    break
                out.append(svg_piece(kind, x, GY + 4))
                x += w + 10
    else:  # no equipment data: an empty, dashed play-area outline. We do not guess what is in it.
        out.append(f'<rect x="{x}" y="{GY - 54}" width="270" height="52" rx="10" fill="none" stroke="#5d6763" stroke-width="3" stroke-dasharray="10 8"/>'
                   f'<text x="{x + 135}" y="{GY - 22}" font-size="24" fill="#5d6763" text-anchor="middle" font-weight="600">遊具待確認</text>')
    # nearby places, ordered by real distance, evenly spaced on the right ---------
    near = []
    pk = f["parking"]
    if pk:
        kind = pk.get("kind")
        if not kind and "地下" in ((pk.get("official") or {}).get("address") or "") + (pk.get("name") or ""):
            kind = "underground"
        near.append((pk["distance_m"], "parking", kind))
    if f["store"].get("distance_m") is not None:
        near.append((f["store"]["distance_m"], "store", None))
    if f["toilet"].get("distance_m") is not None:
        near.append((f["toilet"]["distance_m"], "toilet", None))
    if f["fast_m"] is not None:
        near.append((f["fast_m"], "fast", None))
    elif f["slow_m"] is not None:
        near.append((f["slow_m"], "slow", None))
    near.sort(key=lambda t: t[0])
    start, step = 392, 84
    for i, (d, kind, sub) in enumerate(near[:4]):
        nx = start + i * step + (0 if kind in ("fast", "slow") else 0)
        if kind == "parking":
            out.append(svg_parking(sub, nx, GY + 4))
        elif kind == "store":
            out.append(svg_store(nx, GY + 4))
        elif kind == "toilet":
            out.append(svg_toilet(nx, GY + 4))
        else:
            out.append(svg_charger(kind == "fast", nx, GY + 4))
    out.append("</svg>")
    return "".join(out)


# ---------------------------------------------------------------- HTML
def m(v) -> str:
    return "—" if v is None else f"{v} m"


def card_html(f: dict, aqi, pop) -> str:
    cells = "".join(f'<i class="{slot_class(v, i)}"></i>' for i, v in enumerate(f["slots"]))
    win = f["win"]
    s, e = (win["start_slot"], win["end_slot"]) if win else (0, 0)
    band = f'<b class="band" style="left:calc({s}/24*100%);width:calc({e - s}/24*100%)"></b>' if win else ""
    pk = f["parking"]
    pkind = pk.get("kind_label") if pk else None
    stats = [
        ("parking", "停車", m(pk["distance_m"]) if pk else "—", pkind or "停車場"),
        ("toilet", "廁所", m(f["toilet"].get("distance_m")), ""),
        ("store", "超商", m(f["store"].get("distance_m")), ""),
        ("bolt", "快充", m(f["fast_m"]), f"{f['n_fast']} 座" if f["n_fast"] else "無"),
        ("plug", "慢充", m(f["slow_m"]), f"{f['n_slow']} 座" if f["n_slow"] else "無"),
    ]
    tiles = "".join(f'<div class="tile {k}"><div><svg class="i"><use href="#{k}"/></svg><span>{esc(l)}</span></div><b>{esc(v)}</b><em>{esc(sub)}</em></div>' for k, l, v, sub in stats)
    eq = f["equipment"]
    if eq:
        eq_txt = "、".join(f"{n}{'×' + str(c) if c > 1 else ''}" for n, c in eq)
        eq_html = f'<div class="eq">官方登記遊具：{esc(eq_txt)}</div>'
    else:
        eq_html = '<div class="eq none">遊具資料待確認（未畫出遊具）</div>'
    shade = (f'<div class="best"><span>最遮陰時段</span><b>{win["start"]}–{win["end"]}</b>'
             f'<span class="pct">遮陰約 {f["win_pct"]}%</span></div>' if win else '<div class="best"><span>本月沒有明顯遮陰時段</span></div>')
    wx = ""
    if aqi is not None or pop is not None:
        wx = '<div class="wx">' + (f'<span class="chip">空氣品質 AQI {aqi}</span>' if aqi is not None else "") + (
            f'<span class="chip">降雨機率 {pop}%</span>' if pop is not None else "") + "</div>"
    rain = '<span class="pill">下雨可玩</span>' if f["rain_proof"] is True else '<span class="pill off">無遮雨</span>'
    return f'''<section class="park">
  <div class="art">{scene(f)}<div class="cap">示意圖・非比例</div></div>
  <div class="info">
    <div class="head"><span class="city">{esc(f["city"])}</span><h2>{esc(f["name"])}</h2><span class="dist">{esc(f["district"])}</span>{rain}</div>
    {shade}
    <div class="strip">{band}<div class="cells">{cells}</div></div>
    <div class="axis">{"".join(f'<span style="left:{(h - 6) * 2 / 24 * 100:.2f}%">{h}</span>' for h in (6, 9, 12, 15, 18))}</div>
    <div class="tiles">{tiles}</div>
    <div class="meta">{eq_html}{wx}</div>
  </div>
</section>'''


CSS = """
:root{--bg:#f7f7f4;--surface:#fff;--text:#1d2321;--muted:#5d6763;--line:#dde1dc;--accent:#1f6f5c;--chip:#eef1ec;
--hi:#0e6e50;--mid:#c08a00;--lo:#d4462f;--weak:#5b8fc4;--night:#9aa3a0;--fast:#d9480f;--slow:#1971c2;--blue:#2563c9}
*{box-sizing:border-box;margin:0}
body{width:1600px;height:2000px;background:var(--bg);color:var(--text);font-family:"Noto Sans TC","Noto Sans CJK TC","WenQuanYi Zen Hei",sans-serif;padding:44px 64px 30px;display:flex;flex-direction:column;gap:14px;overflow:hidden}
header .brand{display:flex;align-items:center;gap:14px;color:var(--accent);font-weight:700;font-size:34px}
header .brand small{font-weight:400;color:var(--muted);font-size:26px}
h1{font-size:50px;line-height:1.15;margin-top:4px}
.sub{font-size:26px;color:var(--muted);margin-top:4px}
.park{overflow:hidden;display:grid;grid-template-columns:640px 1fr;gap:24px;background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:14px;flex:1;min-height:0;align-items:center}
.art{position:relative}.art svg{display:block;width:640px;height:auto}
.cap{position:absolute;right:12px;top:10px;font-size:17px;color:var(--muted);background:rgba(255,255,255,.8);padding:1px 10px;border-radius:999px}
.info{display:flex;flex-direction:column;justify-content:space-between;gap:2px;min-width:0;align-self:stretch}
.head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.city{background:var(--accent);color:#fff;border-radius:999px;padding:2px 14px;font-size:22px;font-weight:600}
h2{font-size:34px}.dist{color:var(--muted);font-size:22px}
.pill{margin-left:auto;background:color-mix(in srgb,var(--blue) 16%,#fff);color:var(--blue);border-radius:999px;padding:2px 14px;font-size:20px;font-weight:600}
.pill.off{background:var(--chip);color:var(--muted)}
.best{display:flex;align-items:baseline;gap:14px;font-size:24px;color:var(--muted)}
.best b{font-size:32px;color:var(--hi);font-variant-numeric:tabular-nums}.best .pct{margin-left:auto;font-size:22px}
.strip{position:relative;height:30px}.cells{display:grid;grid-template-columns:repeat(24,1fr);gap:2px;height:100%;position:relative}
.cells i{border-radius:3px}.hi{background:var(--hi)}.mid{background:var(--mid)}.lo{background:var(--lo)}.weak{background:var(--weak)}.night{background:var(--night)}
.band{position:absolute;top:-5px;bottom:-5px;border:3px solid var(--text);border-radius:6px;z-index:2}
.axis{position:relative;height:18px;margin-top:2px;font-size:18px;color:var(--muted)}
.axis span{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}.axis span:first-child{transform:none}
.tiles{margin-top:6px;display:grid;grid-template-columns:repeat(5,1fr);gap:8px;text-align:center}
.tile{background:var(--chip);border-radius:12px;padding:4px 2px}.tile .i{width:22px;height:22px;color:var(--accent);display:inline-block;vertical-align:-4px;margin-right:4px}
.tile.bolt .i{color:var(--fast)}.tile.plug .i{color:var(--slow)}
.tile span{font-size:17px;color:var(--muted)}.tile b{display:block;font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums}.tile em{display:block;font-style:normal;font-size:15px;line-height:1.2;color:var(--muted);min-height:18px}
.eq{font-size:18px;line-height:1.35;color:var(--muted);display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden}.eq.none{color:var(--mid);font-weight:600}
.meta{display:flex;flex-direction:column;gap:4px}.wx{display:flex;gap:8px}.chip{background:var(--chip);border-radius:999px;padding:0 12px;font-size:17px;color:var(--muted)}
footer{display:flex;flex-direction:column;gap:4px;font-size:18px;color:var(--muted)}
footer .legend{display:flex;gap:18px;align-items:center}footer .legend i{display:inline-block;width:16px;height:16px;border-radius:50%;margin-right:6px;vertical-align:-2px}
footer .row{display:flex;justify-content:space-between;align-items:center}footer .url{color:var(--accent);font-weight:700;font-size:26px}
"""


def page(cards: list[dict], aqi: dict, pop: dict, month: int, font_dir: Path | None, icons: str) -> str:
    face = ""
    if font_dir:
        for w in (400, 700):
            face += (f'@font-face{{font-family:"Noto Sans TC";font-weight:{w};'
                     f'src:url("file://{font_dir}/noto-sans-tc-chinese-traditional-{w}-normal.woff2")}}')
    body = "".join(card_html(f, aqi.get(f["id"]), pop.get(f["id"])) for f in cards)
    legend = "".join(f'<span><i style="background:{CLS[k]}"></i>{t}</span>' for k, t in
                     [("hi", "多半遮陰"), ("mid", "部分遮陰"), ("lo", "多半曝曬"), ("weak", "太陽較低・不太曬"), ("night", "太陽未升起")])
    dates = sorted({c["date"] for c in cards})
    return f'''<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><style>{face}{CSS}</style></head><body>
<div style="display:none">{icons}</div>
<header><div class="brand">涼溜溜 <small>ShadeHop｜遮陽公園地圖</small></div>
<h1>停車・超商・廁所・充電，五座公園一次看</h1>
<div class="sub">北北桃竹各挑一座，附近設施距離與{month}月的遮陰時段都標出來</div></header>
{body}
<footer><div class="legend">{legend}</div>
<div>遮陰為依 OSM 建物高度與太陽位置的模型推估，以現場為準；距離為直線距離；插圖只畫資料中有的設施，非比例。</div>
<div class="row"><span>資料日期 {esc(dates[0])}・© OpenStreetMap 貢獻者・政府資料開放授權・交通部 TDX</span><span class="url">shadehop.nookly.cloud　免費・不用註冊</span></div></footer>
</body></html>'''


def render(html_path: Path, out: Path) -> None:
    js = """
const { chromium } = require('playwright');
(async()=>{const b=await chromium.launch();const pg=await b.newPage({viewport:{width:1600,height:2000},deviceScaleFactor:1});
await pg.goto('file://'+process.argv[2]);await pg.evaluate(()=>document.fonts.ready);await pg.screenshot({path:process.argv[3]});await b.close();})();
"""
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as t:
        t.write(js)
    npm = subprocess.run(["npm", "root", "-g"], capture_output=True, text=True).stdout.strip()
    subprocess.run(["node", t.name, str(html_path), str(out)], check=True, env={**__import__("os").environ, "NODE_PATH": npm})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--month", type=int, default=date.today().month)
    ap.add_argument("--font-dir", type=Path)
    ap.add_argument("--aqi", default="", help="park_id=value,... (optional; not fetched, shown as given)")
    ap.add_argument("--pop", default="", help="park_id=percent,... rain chance (optional)")
    a = ap.parse_args(argv)
    cards = [facts(json.loads((ROOT / "data/parks" / f"{i}.json").read_text()), a.month) for i in PARKS]
    kv = lambda s: {k: int(v) for k, v in (x.split("=") for x in s.split(",") if x)}
    icons = (ROOT / "sitegen/static/icons.svg").read_text()
    out = Path(a.out)
    html_path = out.with_suffix(".html")
    html_path.write_text(page(cards, kv(a.aqi), kv(a.pop), a.month, a.font_dir and a.font_dir.resolve(), icons))
    render(html_path.resolve(), out.resolve())
    print("wrote", out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
