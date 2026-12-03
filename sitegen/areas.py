"""District pages (/areas/<slug>/): which playgrounds in one district are shaded in the morning, at noon
and in the afternoon, which work in the rain, and which have parking close by.

A page is only made for a district with MIN_PARKS confirmed playgrounds: below that there is nothing to
compare. Parks whose play equipment is unconfirmed (kind "park") and indoor places are left out."""

from __future__ import annotations

from collections import defaultdict

MIN_PARKS = 5
TOP = 6
PARKING_M = 150
GOOD = 0.6
# (key, heading, first half-hour slot, one past the last); slot 0 is 06:00.
WINDOWS = [("am", "上午 9:00–11:30", 6, 11), ("noon", "中午 11:30–14:00", 11, 16), ("pm", "下午 15:00–17:00", 18, 22)]

# Addresses must never change once published. A district not listed here gets no page.
SLUGS = {
    ("臺北市", "文山區"): "taipei-wenshan", ("臺北市", "內湖區"): "taipei-neihu", ("臺北市", "中山區"): "taipei-zhongshan",
    ("臺北市", "大安區"): "taipei-daan", ("臺北市", "士林區"): "taipei-shilin", ("臺北市", "北投區"): "taipei-beitou",
    ("臺北市", "信義區"): "taipei-xinyi", ("臺北市", "南港區"): "taipei-nangang", ("臺北市", "萬華區"): "taipei-wanhua",
    ("臺北市", "松山區"): "taipei-songshan", ("臺北市", "大同區"): "taipei-datong", ("臺北市", "中正區"): "taipei-zhongzheng",
    ("新北市", "板橋區"): "newtaipei-banqiao", ("新北市", "三重區"): "newtaipei-sanchong", ("新北市", "淡水區"): "newtaipei-tamsui",
    ("新北市", "新店區"): "newtaipei-xindian", ("新北市", "中和區"): "newtaipei-zhonghe", ("新北市", "樹林區"): "newtaipei-shulin",
    ("新北市", "土城區"): "newtaipei-tucheng", ("新北市", "林口區"): "newtaipei-linkou", ("新北市", "瑞芳區"): "newtaipei-ruifang",
    ("新北市", "汐止區"): "newtaipei-xizhi", ("新北市", "三峽區"): "newtaipei-sanxia", ("新北市", "永和區"): "newtaipei-yonghe",
    ("新北市", "泰山區"): "newtaipei-taishan", ("新北市", "鶯歌區"): "newtaipei-yingge", ("新北市", "深坑區"): "newtaipei-shenkeng",
    ("新北市", "新莊區"): "newtaipei-xinzhuang", ("新北市", "蘆洲區"): "newtaipei-luzhou", ("新北市", "五股區"): "newtaipei-wugu",
    ("新北市", "八里區"): "newtaipei-bali",
    ("桃園市", "桃園區"): "taoyuan-taoyuan", ("桃園市", "中壢區"): "taoyuan-zhongli", ("桃園市", "八德區"): "taoyuan-bade",
    ("桃園市", "龜山區"): "taoyuan-guishan", ("桃園市", "蘆竹區"): "taoyuan-luzhu", ("桃園市", "平鎮區"): "taoyuan-pingzhen",
    ("桃園市", "楊梅區"): "taoyuan-yangmei", ("桃園市", "大園區"): "taoyuan-dayuan", ("桃園市", "大溪區"): "taoyuan-daxi",
    ("桃園市", "龍潭區"): "taoyuan-longtan",
    ("新竹市", "東區"): "hsinchu-east", ("新竹市", "北區"): "hsinchu-north", ("新竹市", "香山區"): "hsinchu-xiangshan",
    ("新竹縣", "竹北市"): "hsinchucounty-zhubei", ("新竹縣", "竹東鎮"): "hsinchucounty-zhudong",
    ("新竹縣", "湖口鄉"): "hsinchucounty-hukou", ("新竹縣", "芎林鄉"): "hsinchucounty-qionglin",
}
CITY_ORDER = ["臺北市", "新北市", "桃園市", "新竹市", "新竹縣"]


def window_mean(p: dict, month: int, first: int, last: int) -> float | None:
    """Mean shade over the window; None when the sun is not up for part of it."""
    vals = p["shade_timetable"]["slots"][str(month)][first:last]
    return None if any(v is None for v in vals) else sum(vals) / len(vals)


def day_best(w: dict | None) -> dict | None:
    """The longest shaded run, when it falls in 08:00-17:30; earlier ones are not worth planning around."""
    return w if w and w["start"] >= "08:00" else None


def public_lot(p: dict) -> dict:
    lots = [q for q in p.get("parking") or [] if q.get("access") != "customers"]
    return min(lots, key=lambda q: q["distance_m"], default={})


def row(p: dict, shade: float | None = None) -> dict:
    toilet = (p.get("amenities") or {}).get("toilet") or {}
    return {"id": p["id"], "name": p["name"], "spot": p.get("park_name") or "" if p["name"].startswith("遊戲場") else "", "lat": p["location"]["lat"], "lng": p["location"]["lng"], "shade": shade,
            "toilet_m": toilet.get("distance_m") if toilet.get("value") else None, "parking_m": public_lot(p).get("distance_m"),
            "rain": p["rain_cover"]["value"] is True}


def best_rows(parks: list[dict], month: int, first: int, last: int) -> list[dict]:
    got = [(window_mean(p, month, first, last), p) for p in parks]
    got = [(m, p) for m, p in got if m is not None and m >= GOOD]
    # Most shade first (to the percent), then the one with a toilet closer by.
    got.sort(key=lambda mp: (-round(mp[0] * 100), row(mp[1])["toilet_m"] if row(mp[1])["toilet_m"] is not None else 9999, mp[1]["id"]))
    return [row(p, m) for m, p in got]


def area_pages(parks: list[dict], month: int) -> list[dict]:
    """One dict per district page, in city order, most playgrounds first."""
    by = defaultdict(list)
    for p in parks:
        by[(p["region"]["city"], p["region"]["district"])].append(p)
    out = []
    for (city, district), all_parks in by.items():
        slug = SLUGS.get((city, district))
        mine = [p for p in all_parks if p["kind"] != "park" and p.get("indoor") not in (True, "possible")
                and (p.get("admin") or {}).get("verdict") != "no"]
        if not slug or len(mine) < MIN_PARKS:
            continue
        windows = []
        for key, label, first, last in WINDOWS:
            rows = best_rows(mine, month, first, last)
            windows.append({"key": key, "label": label, "total": len(rows), "rows": rows[:TOP]})
        year = [{"month": m, "counts": [len(best_rows(mine, m, first, last)) for _, _, first, last in WINDOWS]} for m in range(1, 13)]
        if not any(n for y in year for n in y["counts"]) and not any(p["rain_cover"]["value"] is True for p in mine):
            continue  # no shaded or rain-proof playground all year: nothing this page could answer
        near_lot = sorted((r for r in map(row, mine) if r["parking_m"] is not None and r["parking_m"] <= PARKING_M),
                          key=lambda r: (r["parking_m"], r["id"]))
        # Plain 區 names repeat across cities (新竹市東區, 北區): say the city with them.
        name = city + district if len(district) == 2 else district
        out.append({
            "slug": slug, "city": city, "district": district, "name": name, "total": len(mine),
            "unsure": sum(p["kind"] == "park" for p in all_parks), "windows": windows, "year": year,
            "rain": sorted((row(p) for p in mine if p["rain_cover"]["value"] is True), key=lambda r: r["id"]),
            "near_lot": near_lot[:TOP], "near_lot_total": len(near_lot),
            "all": sorted(({**row(p), "best": day_best(p["best_shade_windows"].get(str(month)))} for p in mine), key=lambda r: (r["name"], r["id"])),
            "lat": sum(p["location"]["lat"] for p in mine) / len(mine), "lng": sum(p["location"]["lng"] for p in mine) / len(mine),
        })
    out.sort(key=lambda a: (CITY_ORDER.index(a["city"]) if a["city"] in CITY_ORDER else 99, -a["total"], a["slug"]))
    for a in out:
        a["answer"] = answer(a, month)
        top = max(a["windows"], key=lambda w: (w["total"], w["key"] == "pm"))
        a["head"] = {"text": f"{top['label'][:2]}最多，{top['total']} 座適合" if top["total"] else "這個月白天都偏曬", "cls": "hi" if top["total"] else "mid"}
    return out


def answer(a: dict, month: int) -> str:
    """The page's question answered in a few plain sentences (also the meta description)."""
    pm = a["windows"][2]
    names = lambda rows: "、".join(list(dict.fromkeys(r["name"] for r in rows))[:3])
    s = [f"{a['name']}有 {a['total']} 座地圖或政府名冊有登記的戶外兒童遊戲場。"]
    s.append(f"{month} 月下午 3 到 5 點，有 {pm['total']} 座平均遮陰六成以上，例如{names(pm['rows'])}。" if pm["rows"] else f"{month} 月下午 3 到 5 點沒有平均遮陰六成以上的。")
    s.append(f"上午 9 點到 11 點半有 {a['windows'][0]['total']} 座，中午有 {a['windows'][1]['total']} 座。")
    s.append(f"下雨也能玩的有 {len(a['rain'])} 座（{names(a['rain'])}）。" if a["rain"] else "目前沒有找到有高架或屋頂遮蔽、下雨也能玩的遊戲場。")
    return "".join(s)


def area_jsonld(a: dict, site_url: str, month: int) -> list[dict]:
    url = f"{site_url}/areas/{a['slug']}/"
    return [
        {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "地圖", "item": f"{site_url}/"},
            {"@type": "ListItem", "position": 2, "name": "各區公園", "item": f"{site_url}/areas/"},
            {"@type": "ListItem", "position": 3, "name": f"{a['name']}不曬的公園", "item": url}]},
        {"@context": "https://schema.org", "@type": "ItemList", "name": f"{a['name']} {month} 月下午 3 到 5 點遮陰多的遊戲場", "url": url,
         "itemListElement": [{"@type": "ListItem", "position": i, "name": r["name"], "url": f"{site_url}/parks/{r['id']}/"}
                             for i, r in enumerate(a["windows"][2]["rows"], 1)]},
    ]
