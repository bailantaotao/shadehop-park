"""Generate the static site (HTML + machine-readable endpoints) from data/meta.json and data/parks/*.json.

    SITE_URL=https://example.org python -m sitegen.build_site   # writes public/
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
from datetime import date
from pathlib import Path
from urllib.parse import urlparse

from jinja2 import Environment, FileSystemLoader, pass_context, select_autoescape
from markupsafe import Markup

from .areas import MIN_PARKS, PARKING_M, area_jsonld, area_pages
from .links import directions_url, google_maps_url, place_url
from .og_cards import build_cards

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "public"
OG_CACHE = ROOT / ".cache" / "og"  # drawn preview cards, reused while a park's card would look the same
SITE_URL = (os.environ.get("SITE_URL") or "https://shadehop.nookly.cloud").rstrip("/")
# The address the site lived at before it had its own domain; pages served there send visitors on to SITE_URL.
OLD_HOST = "shadehop-park.pages.dev"
# Public Cloudflare Turnstile key for the "is there a playground?" reports; without it the form is hidden.
TURNSTILE_SITE_KEY = os.environ.get("TURNSTILE_SITE_KEY", "")
# Cloudflare Web Analytics beacon token (privacy-first, no cookies); without it no beacon is emitted.
# Web Analytics alone cannot attribute channels (it does not record query strings), so channel
# attribution lives in the first-party counters under functions/ (see docs/TRACKING.md).
CF_BEACON_TOKEN = os.environ.get("CF_BEACON_TOKEN", "")
REPORT_EQUIPMENT = ["溜滑梯", "鞦韆", "攀爬架", "沙坑", "搖搖馬", "翹翹板", "戲水區", "體健設施", "腳踏車場地", "其他"]

# Date of the current 使用條款與隱私權 text; change it whenever terms.html changes in substance.
TERMS_DATE = "2026-11-30"
SPEED_LABEL = {"fast": "快充", "slow": "慢充", "both": "快充+慢充", "unknown": "未標示"}
RAIN_LABEL = {True: "可以（有遮蔽）", "partial": "部分區域有遮蔽", False: "不行（未發現遮蔽）"}
CONF_LABEL = {"high": "高", "medium": "中", "low": "低"}
METHOD_LABEL = {
    "site_visit": "實地驗證", "user_report": "使用者回報", "computed": "幾何計算推估",
    "official_data": "政府資料", "satellite": "衛星影像", "osm": "OpenStreetMap 標記",
}
SHADE_TYPE_LABEL = {
    "under_viaduct": "高架道路/軌道下方", "roof": "屋頂/遮雨棚", "pavilion": "涼亭",
    "shade_sail": "遮陽帆", "indoor": "室內場所", "tree_canopy": "樹蔭", "building_shadow": "周邊建物陰影",
}
OFFICIAL_METHOD_LABEL = {"name_match": "依名稱比對", "location_match": "依位置比對", "official_record": "OSM 尚未標示", "address_located": "依官方地址推估位置"}
SITE_NAME = "涼溜溜"
SITE_NAME_EN = "ShadeHop"  # English name: shown under the Chinese name, and listed as alternateName for search
# 關於我們: how the maker is introduced, and the public contact address (empty: the page offers only in-site reports).
AUTHOR_ROLE = "爸爸"
CONTACT_EMAIL = "info@nookly.cloud"
# The site's own social accounts: linked from 關於我們 and listed as sameAs so search engines tie them to the site.
SOCIAL_LINKS = [
    ("Threads", "https://www.threads.com/@shadehop"),
    ("Instagram", "https://www.instagram.com/shadehop/"),
    ("Facebook", "https://www.facebook.com/profile.php?id=61596791653025"),  # id form: survives a page rename
]
SITE_KIND = "遮陽公園地圖"  # what the site is, said next to the name wherever the name alone would not explain it
SLOT_LABELS = [f"{6 + i // 2:02d}:{'30' if i % 2 else '00'}" for i in range(24)]
# OSM surface=* values parents care about (hot rubber in summer, sand to clean off...).
SURFACE_LABEL = {
    "rubber": "橡膠地墊", "tartan": "塑膠地墊", "artificial_turf": "人工草皮", "grass": "草地", "sand": "沙地",
    "woodchips": "木屑", "wood": "木頭", "concrete": "水泥", "asphalt": "柏油", "paving_stones": "地磚",
    "dirt": "泥土", "ground": "泥土", "gravel": "碎石", "pebblestone": "鵝卵石", "fine_gravel": "細碎石",
}


def shade_class(v) -> str:
    if v is None:
        return "night"
    if v >= 0.6:
        return "hi"
    if v >= 0.3:
        return "mid"
    return "lo"


def park_jsonld(p: dict, meta: dict) -> dict:
    url = f"{SITE_URL}/parks/{p['id']}/"
    feats = [
        {"@type": "LocationFeatureSpecification", "name": "下雨可玩 (rain cover)", "value": p["rain_cover"]["value"] is True},
        {"@type": "LocationFeatureSpecification", "name": "遮蔽等級 (shade level)", "value": p["level"]},
        {"@type": "LocationFeatureSpecification", "name": "09-16 時遮陰時段比例 (daytime shaded share)", "value": p["daytime_shaded_share"]},
    ]
    if p["amenities"]["toilet"]["value"]:
        feats.append({"@type": "LocationFeatureSpecification", "name": "公廁 200m 內 (public toilet)", "value": True})
    if p["charger_summary"]["nearest_fast_m"] is not None:
        feats.append({"@type": "LocationFeatureSpecification", "name": "最近快充距離 m (nearest DC fast charger)", "value": p["charger_summary"]["nearest_fast_m"]})
    if p["charger_summary"]["nearest_slow_m"] is not None:
        feats.append({"@type": "LocationFeatureSpecification", "name": "最近慢充距離 m (nearest AC charger)", "value": p["charger_summary"]["nearest_slow_m"]})
    ld = {
        "@context": "https://schema.org",
        "@type": "Playground",
        "@id": url,
        "url": url,
        "name": p["name"],
        "identifier": p["id"],
        "description": describe(p),
        "geo": {"@type": "GeoCoordinates", "latitude": p["location"]["lat"], "longitude": p["location"]["lng"]},
        "address": {"@type": "PostalAddress", "addressRegion": p["region"]["city"], "addressLocality": p["region"]["district"], "addressCountry": "TW",
                    **({"streetAddress": addr} if (addr := p["address"] or (p.get("official") or {}).get("address")) else {})},
        "amenityFeature": feats,
        "sameAs": (p["osm"] or p.get("manual") or p["official"]).get("url" if p["osm"] else "source") or p["google_maps_url"],
        "dateModified": p["updated_at"],
        "isPartOf": {"@type": "Dataset", "name": "涼溜溜 遮陽公園資料集", "url": f"{SITE_URL}/about/"},
    }
    if p["park_name"]:
        ld["containedInPlace"] = {"@type": "Park", "name": p["park_name"]}
    if p["parking"]:
        q = p["parking"][0]
        ld["containsPlace"] = [{"@type": "ParkingFacility", "name": q["name"],
                                "geo": {"@type": "GeoCoordinates", "latitude": q["location"]["lat"], "longitude": q["location"]["lng"]}}]
    return ld


def describe(p: dict) -> str:
    """One-paragraph factual description, used in pages, JSON-LD and llms-full.txt."""
    parts = [f"{p['name']}位於{p['region']['city']}{p['region']['district']}。"]
    r = p["rain_cover"]
    if r["value"] is True:
        parts.append(f"約 {int(r['covered_ratio'] * 100)}% 範圍在高架或屋頂下方，下雨也能玩（{METHOD_LABEL[r['method']]}，{r['verified_at']}）。")
    elif r["value"] == "partial":
        parts.append(f"約 {int(r['covered_ratio'] * 100)}% 範圍有遮蔽，下雨時僅部分可玩。")
    else:
        parts.append("未發現高架或屋頂遮蔽，下雨不適合。")
    parts.append(f"推估 09–16 時約 {int(p['daytime_shaded_share'] * 100)}% 時段有遮陰（全年平均，模型推估）。")
    if p["parking"]:
        q = p["parking"][0]
        parts.append(f"最近停車場：{q['name']}，直線約 {q['distance_m']} 公尺。")
    cs = p["charger_summary"]
    if cs["nearest_fast_m"] is not None:
        parts.append(f"最近快充（DC）充電站直線約 {cs['nearest_fast_m']} 公尺。")
    if cs["nearest_slow_m"] is not None:
        parts.append(f"最近慢充（AC）充電站直線約 {cs['nearest_slow_m']} 公尺。")
    if cs["total"] == 0:
        parts.append(f"{cs['radius_m']} 公尺內 OSM 未標示充電站。")
    parts.append(f"資料更新：{p['updated_at']}。")
    return "".join(parts)


def openapi(meta: dict) -> dict:
    return {
        "openapi": "3.1.0",
        "info": {
            "title": "ShadeHop Park API",
            "version": "1.0.0",
            "description": f"{meta['coverage']}遮陽/避雨公園、附近停車場與電動車充電站（快充/慢充）。靜態 JSON，每筆事實都附 method/verified_at/confidence/source。",
            "license": {"name": "ODbL-1.0", "url": "https://opendatacommons.org/licenses/odbl/1-0/"},
        },
        "servers": [{"url": SITE_URL}],
        "paths": {
            "/api/parks.json": {"get": {"operationId": "listParks",
                                        "summary": "全部公園（精簡：不含遮陰時刻表、停車與充電清單、來源；完整資料見 regions/{region}.json）",
                                        "responses": {"200": {"description": "{meta, parks[]}", "content": {"application/json": {}}}}}},
            "/api/parks.geojson": {"get": {"operationId": "listParksGeoJSON", "summary": "全部公園（GeoJSON 摘要，含遮陰時刻表）",
                                           "responses": {"200": {"description": "FeatureCollection", "content": {"application/geo+json": {}}}}}},
            "/api/parks/{id}.json": {"get": {
                "operationId": "getPark", "summary": "單一公園完整資料",
                "parameters": [{"name": "id", "in": "path", "required": True, "schema": {"type": "string", "example": "nt-w123456"}}],
                "responses": {"200": {"description": "Park", "content": {"application/json": {"schema": {"$ref": f"{SITE_URL}/schema/park.schema.json"}}}},
                              "404": {"description": "Not found"}}}},
            "/api/regions/index.json": {"get": {"operationId": "listRegions", "summary": "地區清單（id、名稱、範圍、公園數）",
                                                "responses": {"200": {"description": "regions[]", "content": {"application/json": {}}}}}},
            "/api/regions/{region}.geojson": {"get": {
                "operationId": "listRegionParksGeoJSON", "summary": "單一地區的公園（GeoJSON 摘要）",
                "parameters": [{"name": "region", "in": "path", "required": True, "schema": {"type": "string", "enum": meta["region_ids"]}}],
                "responses": {"200": {"description": "FeatureCollection", "content": {"application/geo+json": {}}}}}},
            "/api/regions/{region}.json": {"get": {
                "operationId": "listRegionParks", "summary": "單一地區全部公園（完整資料）",
                "parameters": [{"name": "region", "in": "path", "required": True, "schema": {"type": "string", "enum": meta["region_ids"]}}],
                "responses": {"200": {"description": "{meta, parks[]}", "content": {"application/json": {}}}}}},
            "/api/meta.json": {"get": {"operationId": "getMeta", "summary": "資料集版本、計數與模型假設",
                                       "responses": {"200": {"description": "meta", "content": {"application/json": {}}}}}},
        },
    }


# Fields left out of the all-parks download (api/parks.json) to keep it small as cities are added;
# they are in api/parks/<id>.json and api/regions/<region>.json.
SLIM_DROP = ("shade_timetable", "chargers", "parking", "sources")


def _write_json(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n")


def _with_links(src: Path, dest: Path, links: dict[str, dict]) -> None:
    """Copy a park FeatureCollection, adding the site-build fields the map popup uses (links etc.)."""
    fc = json.loads(src.read_text())
    for f in fc["features"]:
        f["properties"].update(links.get(f["id"], {}))
    _write_json(dest, fc)


def apply_admin(parks: list[dict], path: Path) -> None:
    """Admin edits from the admin page (/admin/), pulled from D1 by `python -m sitegen.pull_admin`
    into data/admin_overrides.json. The site shows them live anyway (they ride along in
    /api/reports); baking them in here keeps park pages, JSON-LD, llms.txt and the API in step."""
    if not path.exists():
        return
    rows = {r["park_id"]: r for r in json.loads(path.read_text())["overrides"]}
    for p in parks:
        o = rows.get(p["id"])
        if not o:
            continue
        p["admin"] = {"verdict": o["verdict"], "equipment": o["equipment"], "method": "admin",
                      "confidence": "high", "verified_at": o["updated_at"][:10]}
        if o["verdict"] == "yes" and p["kind"] == "park":
            p["kind"] = "playground"
        if o["equipment"] is not None:
            p["playground"]["equipment"] = o["equipment"]


def admin_index(parks: list[dict]) -> dict:
    """The admin page's park list: [id, name, district, city, kind, equipment] per park, and the
    equipment names the city registries use (offered as checkboxes)."""
    def equipment(p: dict) -> list[str]:
        if p.get("admin") and p["admin"]["equipment"] is not None:
            return p["admin"]["equipment"]
        if p.get("official") and p["official"].get("equipment"):
            return sorted(p["official"]["equipment"])
        return p["playground"]["equipment"]
    vocab = sorted({k for p in parks for k in ((p.get("official") or {}).get("equipment") or {})})
    return {"parks": [[p["id"], p["name"], p["region"]["district"] or "", p["region"]["city"], p["kind"], equipment(p)] for p in parks],
            "vocab": vocab}


def load_dataset(data: Path = DATA) -> tuple[dict, list[dict]]:
    """meta.json plus every data/parks/<id>.json, ordered by id."""
    meta = json.loads((data / "meta.json").read_text())
    parks = [json.loads(f.read_text()) for f in sorted((data / "parks").glob("*.json"))]
    return meta, parks


SHADIER_RADIUS_M = 1500
SHADIER_MAX = 3


def shadier_nearby(parks: list[dict]) -> dict[str, list[dict]]:
    """For mostly sunny parks: up to three playgrounds within 1.5 km that have real shade or rain cover
    (level A/B/C), nearest first. A grid of ~2 km cells keeps this fast for thousands of parks."""
    cell = 0.02
    good = [q for q in parks if q["level"] in ("A", "B", "C") and q["kind"] == "playground"]
    grid: dict[tuple[int, int], list[dict]] = {}
    for q in good:
        grid.setdefault((int(q["location"]["lat"] // cell), int(q["location"]["lng"] // cell)), []).append(q)
    month = str(date.today().month)
    out = {}
    for p in parks:
        if p["level"] != "none":
            continue
        la, ln = p["location"]["lat"], p["location"]["lng"]
        cy, cx = int(la // cell), int(ln // cell)
        near = []
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for q in grid.get((cy + dy, cx + dx), []):
                    d = math.hypot((q["location"]["lat"] - la) * 111_320, (q["location"]["lng"] - ln) * 111_320 * math.cos(math.radians(la)))
                    if d <= SHADIER_RADIUS_M:
                        near.append((d, q))
        near.sort(key=lambda t: t[0])
        if near:
            out[p["id"]] = [{"id": q["id"], "name": q["name"], "distance_m": int(round(d)), "level_label": q["level_label"],
                             "best": (lambda w: f"{w['start']}–{w['end']}" if w and "08:00" <= w["start"] < "17:00" else None)(q["best_shade_windows"].get(month))}
                            for d, q in near[:SHADIER_MAX]]
    return out


def slim(p: dict) -> dict:
    return {k: v for k, v in p.items() if k not in SLIM_DROP}


def parking_name(q: dict) -> str:
    name = ((q.get("official") or {}).get("name") or q.get("name") or "").strip()
    return "" if name in {q.get("kind_label"), "停車場", "平面停車場", "地下停車場", "立體停車場", "Parking", "parking"} else name


def display_parking(lots):
    def priority(q):
        name = parking_name(q)
        return (0 if name and q.get("official") else 1 if name else 2, q["distance_m"])
    return sorted(lots, key=priority)


def best_daytime(row: list) -> dict | None:
    """Longest run of >= 60% shade between 08:00 and 17:00 (same rule as the map)."""
    best, start = None, None
    for i in range(4, 23):
        ok = i < 22 and row[i] is not None and row[i] >= 0.6
        if ok and start is None:
            start = i
        if not ok and start is not None:
            if not best or i - start > best[1] - best[0]:
                best = (start, i)
            start = None
    if not best:
        return None
    lab = lambda k: f"{(360 + k * 30) // 60}:{'30' if k % 2 else '00'}"
    return {"start": lab(best[0]), "end": lab(best[1])}


def share_summary(p: dict, month: int) -> str:
    """What a link preview (LINE, Messenger, search results) shows: the reasons to go, plainly.
    Only facts we have; nothing when we do not (no 大多曝曬 as the headline)."""
    bits = []
    rain = p["rain_cover"]["value"]
    if rain is True:
        bits.append("下雨也能玩")
    elif rain == "partial":
        bits.append("部分區域可躲雨")
    if p.get("level") == "B":
        bits.append("有樹蔭")
    w = best_daytime((p["shade_timetable"]["slots"] or {}).get(str(month)) or [])
    if w:
        bits.append(f"{month} 月最陰涼 {w['start']}–{w['end']}")
    equip = list(((p.get("official") or {}).get("equipment") or {}).keys()) or list((p.get("playground") or {}).get("equipment") or [])
    equip = [e for e in equip if e not in ("其他", "其它")]
    if equip:
        bits.append("遊具：" + "、".join(equip[:3]) + ("等" if len(equip) > 3 else ""))
    # The facilities a parent asks about, each with its straight-line distance; within 50 m it
    # reads better as "就在旁邊" than as a number like 1m.
    items = []
    t = p["amenities"].get("toilet") or {}
    if t.get("value"):
        items.append(("廁所", t["distance_m"]))
    cv = p["amenities"].get("convenience_store") or {}
    if cv.get("value"):
        items.append(("超商", cv["distance_m"]))
    if p["parking"]:
        items.append(("停車場", p["parking"][0]["distance_m"]))
    cs = p["charger_summary"]
    if cs["nearest_fast_m"] is not None:
        items.append(("快充", cs["nearest_fast_m"]))
    if cs["nearest_slow_m"] is not None:
        items.append(("慢充", cs["nearest_slow_m"]))
    beside = [w for w, m in items if m < 50]
    if beside:
        bits.append("、".join(beside) + "就在旁邊")
    far = [f"{w} {m}m" for w, m in items if m >= 50]
    if far:
        bits.append("、".join(far))
    head = "・".join(bits) if bits else f"{p['region']['district']}的兒童遊戲場"
    return head + "。打開看今天每半小時哪裡不曬，一鍵導航。"


# The weekend page (/weekend/): five hand-picked parks, sold on what there is to do. Times and distances
# come from the dataset. The picture is static/weekend/<park id>.jpg when there is one,
# else the drawing static/weekend/<scene>.svg; "big" is written over it.
WEEKEND_PICKS = [
    {"id": "tp-w606065891", "scene": "climb", "big": "沙坑 + 攀爬", "hook": "爬上去、滑下來、再去挖沙"},
    {"id": "tp-w565106273", "scene": "sand", "big": "玩沙 + 盪鞦韆", "hook": "沙坑、鞦韆、磨石滑梯一次玩"},
    {"id": "tp-w401957180", "scene": "terrazzo", "big": "磨石滑梯", "hook": "磨石滑梯加攀爬，放電一下午"},
    {"id": "tp-w1051271067", "scene": "slide", "big": "46 公尺溜滑梯", "hook": "衝台北最長的溜滑梯",
     "age": "適合大一點的孩子", "heads_up": "滑梯告示（2022 年）建議 12 歲以上使用，12 歲以下要大人陪。附近沒有登記公廁和停車場，先上完廁所再出發。",
     "credit": {"author": "靖天子", "taken": "2022 年 12 月", "license": "CC BY 4.0", "license_url": "https://creativecommons.org/licenses/by/4.0/deed.zh-hant",
                "source": "https://commons.wikimedia.org/wiki/File:%E6%96%87%E5%B1%B1%E6%A3%AE%E6%9E%97%E5%85%AC%E5%9C%92_-_45.jpg"}},
    {"id": "ty-n6075092238", "scene": "bridge", "big": "橋下遊戲場", "hook": "下雨也不怕，橋下照樣玩"},
]
# Shown only from/until these dates (Taipei), by the page's own script.
WEEKEND_EVENT = {"from": "2026-12-03", "until": "2026-12-06", "title": f"這週末上看 33 度，帶小孩去這 {len(WEEKEND_PICKS)} 座",
                 "sub": "12/5（六）–12/6（日），中午很熱，挑對時間再出門。"}


def weekend_cards(parks: list[dict], month: int) -> list[dict]:
    by_id = {p["id"]: p for p in parks}

    def card(pick: dict) -> dict:
        p = by_id[pick["id"]]
        near = lambda key: (lambda a: a.get("distance_m") if a.get("value") else None)((p.get("amenities") or {}).get(key) or {})
        # The same lot and charger the map card names.
        lot = next(iter(display_parking(p.get("parking") or [])), {})
        cs = p["charger_summary"]
        charge = ("bolt", "快充", cs["nearest_fast_m"]) if cs["nearest_fast_m"] is not None else ("plug", "慢充", cs["nearest_slow_m"])
        photo = f"static/weekend/{p['id']}.jpg"
        return {
            **pick, "name": p["name"], "lat": p["location"]["lat"], "lng": p["location"]["lng"], "city": p["region"]["city"], "district": p["region"]["district"],
            "photo": photo if (ROOT / "sitegen" / photo).exists() else None,
            "start": (best_daytime(p["shade_timetable"]["slots"][str(month)]) or {}).get("start"), "slots": p["shade_timetable"]["slots"],
            "rain": p["rain_cover"]["value"], "covered": p["rain_cover"]["covered_ratio"], "nav": p["directions_url"],
            "toilet_m": near("toilet"), "shop_m": near("convenience_store"), "parking_m": lot.get("distance_m"), "charge": charge,
        }

    return [card(pick) for pick in WEEKEND_PICKS if pick["id"] in by_id]


def build(out: Path = OUT) -> None:
    meta, parks = load_dataset(DATA)
    apply_admin(parks, DATA / "admin_overrides.json")
    # Display-only links are added here, not in the pipeline, so changing them needs no data rebuild.
    for p in parks:
        p["google_maps_url"] = google_maps_url(p)
        p["directions_url"] = directions_url(p)
    # Extra map-popup fields: links, and the nearest toilet / convenience store (the popup shows them).
    def near(p: dict, key: str):
        a = p["amenities"].get(key) or {}
        return a if a.get("value") else {}
    def charger(p: dict):
        s = p["charger_summary"]
        want = ("fast", "both") if s["nearest_fast_m"] is not None else ("slow",)
        return next((c for c in p["chargers"] if c["speed"] in want), None)
    links = {}
    for p in parks:
        c = charger(p)
        lots = display_parking(p["parking"])
        for rank, lot in enumerate(lots):
            lot["display_rank"] = rank
            lot["display_name"] = parking_name(lot) or "未具名停車點"
        first = lots[0] if lots else {}
        links[p["id"]] = {
            "gmaps": p["google_maps_url"], "nav": p["directions_url"], "share": share_summary(p, date.today().month),
            "toilet_m": near(p, "toilet").get("distance_m"), "shop_m": near(p, "convenience_store").get("distance_m"),
            "toilet_url": place_url(near(p, "toilet").get("location"), near(p, "toilet").get("name"), "公廁", p),
            # The tiles answer "where is one nearby", so they search the kind of place around the nearest
            # one: every chain (7-Eleven, 全家, OK, 萊爾富) and every lot or charger, nearest first.
            "shop_url": place_url(near(p, "convenience_store").get("location"), "", "便利商店", p),
            # Where the listed lots are, so the map can tell an admin-added lot from one already listed.
            "parking_at": [[round(q["location"]["lat"], 6), round(q["location"]["lng"], 6)] for q in lots if q.get("location")],
            "parking_display_name": first.get("display_name"), "parking_display_m": first.get("distance_m"),
            "parking_url": place_url(first.get("location"), parking_name(first), "停車場", p, first.get("google_place_id")),
            "charger_url": place_url(c["location"], "", "電動車充電站", p) if c else None,
        }
        if p.get("admin"):
            links[p["id"]]["kind"] = p["kind"]  # an admin-confirmed park shows as a playground on the map
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    env = Environment(loader=FileSystemLoader(ROOT / "sitegen" / "templates"), autoescape=select_autoescape(["html"]))
    env.filters["shade_class"] = shade_class
    env.filters["place_url"] = place_url
    env.globals["place_url"] = place_url
    env.globals["parking_name"] = parking_name
    # Fingerprint static files (?v=<content hash>) so browsers never pair a new page with an old
    # cached script or stylesheet - some mobile and in-app browsers keep stale copies.
    def asset(path: str) -> str:
        digest = hashlib.sha256((ROOT / "sitegen" / path).read_bytes()).hexdigest()[:10]
        return f"{path}?v={digest}"
    env.globals["asset"] = asset

    # One icon family (Tabler, static/icons.svg) instead of emoji, which differ per phone.
    @pass_context
    def icon(ctx, name: str, cls: str = "") -> Markup:
        href = f"{ctx['root']}{asset('static/icons.svg')}#{name}"
        return Markup(f'<svg class="i{" " + cls if cls else ""}" aria-hidden="true"><use href="{href}"></use></svg>')
    env.globals["icon"] = icon
    env.filters["tojson_ld"] = lambda d: json.dumps(d, ensure_ascii=False, indent=1).replace("</", "<\\/")
    regions = [meta["regions"][rid]["region"] for rid in meta["region_ids"]]
    publishers = [r["city_registry"]["publisher"] for r in meta["regions"].values() if r.get("city_registry")]
    ctx = {
        "site_url": SITE_URL, "site_host": urlparse(SITE_URL).hostname, "old_host": OLD_HOST, "meta": meta, "today": date.today().isoformat(), "regions": regions,
        "SITE_NAME": SITE_NAME, "SITE_NAME_EN": SITE_NAME_EN, "SITE_KIND": SITE_KIND, "COVERAGE_SHORT": "・".join(r["label"] for r in regions),
        "REGISTRY_PUBLISHERS": "、".join(dict.fromkeys(publishers)) or "政府", "OFFICIAL_METHOD_LABEL": OFFICIAL_METHOD_LABEL,
        "SPEED_LABEL": SPEED_LABEL, "TERMS_DATE": TERMS_DATE, "AUTHOR_ROLE": AUTHOR_ROLE, "CONTACT_EMAIL": CONTACT_EMAIL, "SOCIAL_LINKS": SOCIAL_LINKS,
        "TURNSTILE_SITE_KEY": TURNSTILE_SITE_KEY, "CF_BEACON_TOKEN": CF_BEACON_TOKEN, "REPORT_EQUIPMENT": REPORT_EQUIPMENT, "RAIN_LABEL": RAIN_LABEL, "SURFACE_LABEL": SURFACE_LABEL, "CONF_LABEL": CONF_LABEL,
        "METHOD_LABEL": METHOD_LABEL, "SHADE_TYPE_LABEL": SHADE_TYPE_LABEL, "SLOT_LABELS": SLOT_LABELS,
    }

    shutil.copytree(ROOT / "sitegen" / "static", out / "static")
    (out / "api" / "parks").mkdir(parents=True)
    (out / "schema").mkdir()
    shutil.copy(ROOT / "schema" / "park.schema.json", out / "schema" / "park.schema.json")
    _with_links(DATA / "parks.geojson", out / "api" / "parks.geojson", links)
    shutil.copy(DATA / "meta.json", out / "api" / "meta.json")
    shutil.copy(DATA / "parks.csv", out / "api" / "parks.csv")
    shutil.copytree(DATA / "regions", out / "api" / "regions")
    for f in (out / "api" / "regions").glob("*.geojson"):
        _with_links(f, f, links)
    if (DATA / "chargers.geojson").exists():
        shutil.copy(DATA / "chargers.geojson", out / "api" / "chargers.geojson")
    if (DATA / "casters").exists():
        shutil.copytree(DATA / "casters", out / "api" / "casters")
    for p in parks:
        (out / "api" / "parks" / f"{p['id']}.json").write_text(json.dumps(p, ensure_ascii=False, indent=1, sort_keys=True) + "\n")
    # Full data, one file per region (each stays far below Cloudflare's 25 MB per-file limit).
    for rid in meta["region_ids"]:
        mine = [p for p in parks if p["region"]["id"] == rid]
        _write_json(out / "api" / "regions" / f"{rid}.json", {"meta": meta["regions"][rid], "parks": mine})
    # Every park in one file, without the bulky per-park lists.
    _write_json(out / "api" / "parks.json", {"meta": {**meta, "slim": {"dropped": list(SLIM_DROP),
                "full": "/api/regions/{region}.json, /api/parks/{id}.json"}}, "parks": [slim(p) for p in parks]})

    dataset_ld = {
        "@context": "https://schema.org",
        "@type": "Dataset",
        "name": f"涼溜溜 遮陽公園資料集（{meta['coverage']}）",
        "description": f"{meta['coverage']}兒童遊戲場的遮陽/避雨分級、逐月逐半小時遮陰推估、附近停車場與電動車充電站（快充/慢充）。",
        "url": f"{SITE_URL}/about/",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "isAccessibleForFree": True,
        "dateModified": (meta.get("generated_from_osm_base") or "")[:10],
        "spatialCoverage": [{"@type": "Place", "name": r["city"] + (r["name"] if r["name"] != r["city"] else "")} for r in regions],
        "creditText": "© OpenStreetMap contributors; " + "、".join(dict.fromkeys(publishers)) + "（政府資料開放授權條款）",
        "distribution": [
            {"@type": "DataDownload", "encodingFormat": "application/geo+json", "contentUrl": f"{SITE_URL}/api/parks.geojson"},
            {"@type": "DataDownload", "encodingFormat": "application/json", "contentUrl": f"{SITE_URL}/api/parks.json"},
            {"@type": "DataDownload", "encodingFormat": "text/csv", "contentUrl": f"{SITE_URL}/api/parks.csv"},
        ] + [{"@type": "DataDownload", "encodingFormat": "application/json", "name": f"{r['label']}完整資料",
              "contentUrl": f"{SITE_URL}/api/regions/{r['id']}.json"} for r in regions],
    }

    def render(tpl: str, path: str, **kw) -> None:
        dest = out / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        depth = path.count("/")
        dest.write_text(env.get_template(tpl).render(**ctx, root="../" * depth or "./", **kw))

    render("index.html", "index.html", parks=parks, dataset_ld=dataset_ld)
    render("about.html", "about/index.html", dataset_ld=dataset_ld)
    render("terms.html", "terms/index.html")
    # Admin page (behind Cloudflare Access, docs/ADMIN.md); noindex, not in the sitemap.
    render("admin.html", "admin/index.html")
    _write_json(out / "admin" / "parks.json", admin_index(parks))
    weekend = weekend_cards(parks, date.today().month)
    render("weekend.html", "weekend/index.html", weekend=weekend, parks={q["id"]: {"slots": q["slots"], "rain": q["rain"], "covered": q["covered"], "at": {"lat": q["lat"], "lng": q["lng"]}} for q in weekend},
           event=WEEKEND_EVENT, month=date.today().month)
    month = date.today().month
    areas = area_pages(parks, month)
    area_of = {(a["city"], a["district"]): a for a in areas}
    render("areas.html", "areas/index.html", areas=areas, cities=list(dict.fromkeys(a["city"] for a in areas)), month=month, min_parks=MIN_PARKS)
    for a in areas:
        render("area.html", f"areas/{a['slug']}/index.html", a=a, month=month, parking_m=PARKING_M, lds=area_jsonld(a, SITE_URL, month))
    about_ld = {"@context": "https://schema.org", "@type": "AboutPage", "url": f"{SITE_URL}/about-us/", "inLanguage": "zh-Hant-TW",
                "about": {"@type": "WebSite", "name": SITE_NAME, "alternateName": SITE_NAME_EN, "url": f"{SITE_URL}/"}}
    if SOCIAL_LINKS:
        about_ld["about"]["sameAs"] = [url for _, url in SOCIAL_LINKS]
    if CONTACT_EMAIL:
        about_ld["about"]["publisher"] = {"@type": "Person", "email": CONTACT_EMAIL}
    render("about-us.html", "about-us/index.html", about_ld=about_ld)
    # Without a top-level 404.html, Cloudflare Pages answers every unknown path with the home page and
    # status 200 (search engines count those as soft 404s). It can be served at any depth: absolute links.
    (out / "404.html").write_text(env.get_template("404.html").render(**ctx, root="/"))
    shadier = shadier_nearby(parks)
    share_month = date.today().month  # link previews name this month's shadiest time
    # Each park's own preview card (this month's shade strip); ?v= changes with the picture because
    # LINE and Facebook keep a preview image per URL. Parks without a card fall back to og.png.
    og_cards = build_cards(parks, share_month, best_daytime, out / "og" / "parks", OG_CACHE,
                           urlparse(SITE_URL).hostname, ROOT / "sitegen" / "static" / "icons" / "icon-192.png")
    for p in parks:
        og = og_cards.get(p["id"])
        render("park.html", f"parks/{p['id']}/index.html", p=p, ld=park_jsonld(p, meta), description=describe(p),
               share=share_summary(p, share_month), area=area_of.get((p["region"]["city"], p["region"]["district"])),
               og_image=f"{SITE_URL}/og/parks/{p['id']}.png?v={og}" if og else None,
               shadier=shadier.get(p["id"], []))

    (out / "llms.txt").write_text(env.get_template("llms.txt").render(**ctx, parks=parks, areas=areas))
    (out / "llms-full.txt").write_text(env.get_template("llms-full.txt").render(**ctx, parks=parks, describe=describe))
    (out / "openapi.json").write_text(json.dumps(openapi(meta), ensure_ascii=False, indent=1))
    (out / "robots.txt").write_text(
        "User-agent: *\nAllow: /\n\n"
        + "".join(f"User-agent: {a}\nAllow: /\n\n" for a in ("GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "Applebot-Extended"))
        + f"Sitemap: {SITE_URL}/sitemap.xml\n"
    )
    urls = ["/", "/about/", "/about-us/", "/terms/", "/weekend/", "/areas/", "/llms.txt", "/llms-full.txt"] + [f"/areas/{a['slug']}/" for a in areas] + [f"/parks/{p['id']}/" for p in parks]
    lastmod = (meta.get("generated_from_osm_base") or date.today().isoformat())[:10]
    (out / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "".join(f"  <url><loc>{SITE_URL}{u}</loc><lastmod>{lastmod}</lastmod></url>\n" for u in urls)
        + "</urlset>\n"
    )
    (out / ".nojekyll").write_text("")
    # Region ids changed over time (Linkou lk-* became New Taipei nt-*): keep old links working.
    moves = [(old, r["id_prefix"]) for r in regions for old in r.get("former_prefixes", [])]
    (out / "_redirects").write_text("".join(
        f"/parks/{old}-* /parks/{new}-:splat 301\n/api/parks/{old}-* /api/parks/{new}-:splat 301\n" for old, new in moves)
        + "/stats/ /admin/#stats 301\n")  # the usage page moved into the admin page
    # Cloudflare Pages headers: let browser-based agents fetch the JSON, and serve
    # GeoJSON / llms.txt with explicit types.
    # Installable web app: manifest at the root, service worker at the root (so its scope is the
    # whole site), its cache name tied to the static files so a deploy replaces old copies.
    _write_json(out / "manifest.webmanifest", {
        "name": f"{SITE_NAME}｜{SITE_KIND}", "short_name": SITE_NAME, "lang": "zh-Hant-TW",
        "description": "找遮陽、下雨也能玩的兒童遊戲場，附近停車、公廁與充電站。",
        "start_url": "./", "scope": "./", "display": "standalone",
        "background_color": "#f7f7f4", "theme_color": "#1f6f5c",
        "icons": [
            {"src": "static/icons/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "static/icons/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {"src": "static/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
        ],
    })
    static_hash = hashlib.sha256(b"".join(f.read_bytes() for f in sorted((ROOT / "sitegen" / "static").rglob("*")) if f.is_file())).hexdigest()[:12]
    (out / "sw.js").write_text((ROOT / "sitegen" / "static" / "sw.js").read_text().replace("__VERSION__", static_hash))
    # Only these paths run Pages Functions (functions/); everything else stays static.
    # /api/track and /go/* are the promotion counters (docs/TRACKING.md) - without them here the
    # routes 404 even though the Function files are deployed.
    _write_json(out / "_routes.json", {"version": 1, "include": ["/api/weather", "/api/radar", "/api/air", "/api/reports", "/api/equipment", "/api/parking", "/api/track", "/api/track/summary", "/admin/api/*", "/go/*", "/s/*"], "exclude": []})
    (out / "_headers").write_text(
        "/api/*\n  Access-Control-Allow-Origin: *\n\n"
        # The admin page cannot be framed by another site (clickjacking).
        "/admin/*\n  X-Frame-Options: DENY\n  Content-Security-Policy: frame-ancestors 'none'\n\n"
        # Vendored libraries live in versioned folders, so browsers can keep them for good.
        "/static/vendor/*\n  Cache-Control: public, max-age=31536000, immutable\n\n"
        "/openapi.json\n  Access-Control-Allow-Origin: *\n\n"
        "/api/*.geojson\n  Content-Type: application/geo+json; charset=utf-8\n\n"
        "/sw.js\n  Cache-Control: no-cache\n\n"
        "/manifest.webmanifest\n  Content-Type: application/manifest+json; charset=utf-8\n\n"
        "/llms.txt\n  Content-Type: text/plain; charset=utf-8\n\n"
        "/llms-full.txt\n  Content-Type: text/plain; charset=utf-8\n"
    )
    print(f"built {len(parks)} park pages into {out}")


if __name__ == "__main__":
    build()
