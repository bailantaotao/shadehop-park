"""Place registry playgrounds that OSM does not map, from the registry's own address.

    python -m pipeline.address_locate newtaipei   # add them to data/ without rebuilding the other parks

New Taipei's park list has no coordinates and is matched to OSM by name; a playground OSM has not
mapped is left out. Its address is usually a street corner ('文化街及平埔街口', '興林路、興林一街及
興林路151巷之間'): where two of the named streets meet in OSM is where the playground is. A house
number ('長江街180號') is used only when OSM has that exact address. Nothing else is guessed: an
address naming one street, or none ('河川區域無住址'), stays unplaced.

Only government open data and OSM go in (no map service's coordinates), so the licences stay clean.
Each placed record says so: official.method = "address_located", geometry_estimated = true.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from shapely.geometry import Point
from shapely.ops import nearest_points, unary_union

from .geo import element_geometry

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

MEET_M = 25        # two streets "meet" when their OSM lines come this close
SPREAD_M = 250     # corners of one address further apart than this: ambiguous, not placed
PLAYGROUND_NAME = re.compile(r"遊戲場|兒童")
_CN = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
_STREET = re.compile(r"(?:路|街|大道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?$")


def norm_street(s: str) -> str:
    """'成泰路二段235巷' and '成泰路2段235巷' compare equal; spaces and 臺/台 don't matter."""
    s = re.sub(r"\s+", "", s).replace("臺", "台")
    return re.sub(r"([一二三四五六七八九十])段", lambda m: f"{_CN[m.group(1)]}段", s)


_ROAD = r"(?:路|街|大道)(?:\d+段)?(?:\d+巷)?(?:\d+弄)?"


def parse_address(address: str | None) -> tuple[list[str], tuple[str, str] | None]:
    """(streets named as a corner, (street, number) for a house address). A corner wins when both appear."""
    if not address:
        return [], None
    a = re.sub(r"[（(][^）)]*[）)]|\s", "", address)
    a = re.sub(r"^\d{3,6}", "", a)
    a = re.sub(r"^(本市|.*?[市縣](?=.))", "", a)
    a = re.sub(r"^[^、及與和]{1,3}?[區鄉鎮市](?=[^區鄉鎮市])", "", a)
    a = norm_street(a)
    corner = re.sub(r"(交叉處|交叉口|交叉街口|交界|之間)", "", a)
    corner = re.sub(r"(旁|附近|內|上|底)$", "", corner)
    corner = re.sub(r"(?<=[路街巷弄道])口$", "", corner)
    parts, road = [], None
    for part in re.split(r"[、及與和.．,，]", corner):
        part = re.sub(r"\d+(?:-\d+)?號.*$|旁$|底$|內$", "", part)
        if not part:
            continue
        if re.match(r"^\d+巷", part) and road:  # '光復路1段108巷2弄、30巷1弄': the second lane is on the same road
            part = road + part
        m = re.match(r"^(.+?(?:路|街|大道)(?:\d+段)?)", part)
        road = m.group(1) if m else road
        parts.append(part)
    if len(parts) >= 2 and all(re.fullmatch(r".+?" + _ROAD, p) for p in parts):
        return parts, None
    house = re.match(r"^(.+?" + _ROAD + r")(\d+(?:-\d+)?)號", a)
    if house:
        return [], (house.group(1), house.group(2))
    return [], None


def _streets_by_name(builder, area) -> dict[str, object]:
    out: dict[str, list] = {}
    for s in builder.streets:
        if area is None or s["geom"].intersects(area):
            out.setdefault(norm_street(s["tags"]["name"]), []).append(s["xy"])
    return {k: unary_union(v) for k, v in out.items()}


def _line(named: dict, street: str):
    """OSM line for a street name; '東大路' without a section also matches 東大路1段, 東大路2段..."""
    if street in named:
        return named[street]
    sections = [g for k, g in named.items() if re.fullmatch(re.escape(street) + r"\d+段", k)]
    return unary_union(sections) if sections else None


def locate(builder, entry: dict) -> tuple[Point, str] | None:
    """(lng/lat point, how it was found) for a registry entry, or None when the address does not pin it."""
    streets, house = parse_address(entry.get("address"))
    area = next((g for n, g in builder.districts if entry.get("district") and n == entry["district"]), None)
    if area is not None:
        area = area.buffer(0.003)  # ~300 m: a corner street may run along the district line
    if house:
        street, number = house
        for el in builder.raw["elements"]:
            t = el.get("tags") or {}
            if t.get("addr:housenumber") == number and norm_street(t.get("addr:street", "")) == street:
                geom = element_geometry(el)
                if geom is not None and (area is None or area.contains(geom.centroid)):
                    return geom.centroid, f"OSM 門牌 {street}{number}號"
        return None
    if not streets:
        return None
    named = _streets_by_name(builder, area)
    lines = [_line(named, s) for s in streets]
    if any(x is None for x in lines):
        return None
    corners = []
    for i in range(len(lines)):
        for j in range(i + 1, len(lines)):
            a, b = nearest_points(lines[i], lines[j])
            if a.distance(b) <= MEET_M:
                corners.append(Point((a.x + b.x) / 2, (a.y + b.y) / 2))
    if not corners:
        return None
    if max(p.distance(q) for p in corners for q in corners) > SPREAD_M:
        return None
    xy = Point(sum(p.x for p in corners) / len(corners), sum(p.y for p in corners) / len(corners))
    return builder.proj.to_lnglat(xy), "、".join(streets) + " 路口"


def wanted(entry: dict) -> bool:
    return bool(entry.get("playground") or PLAYGROUND_NAME.search(entry["name"]))


def main(argv: list[str]) -> None:
    """Redo the registry step (name matching, then address placing) for regions whose registry has no
    coordinates, on the parks already built, and rewrite data/ without recomputing shade."""
    from . import config
    from .build_data import Builder, load_city, load_raw, load_tdx, load_toilets, load_711, write_outputs
    parks = [json.loads(f.read_text()) for f in sorted((DATA / "parks").glob("*.json"))]
    meta = json.loads((DATA / "meta.json").read_text())
    stores = load_711()
    for rid in argv or [r for r in config.REGIONS]:
        city = load_city(rid)
        if not city or city.get("kind") == "playgrounds":
            continue  # no registry, or one with coordinates (Taipei): nothing to place
        builder = Builder(load_raw(rid), city, config.REGIONS[rid], load_tdx(rid), load_toilets(rid), stores)
        reg = builder._registry_source()["name"]
        mine = []
        for p in parks:
            if p["region"]["id"] != rid:
                continue
            o = p.get("official") or {}
            if o.get("method") == "address_located" and p["osm"] is None:
                continue  # placed by an earlier run: placed again below
            p["_named_by_address"] = o if o.get("method") == "address_located" else None
            p["sources"] = [x for x in p["sources"] if x.get("name") != reg]
            mine.append(p)
        before = {p["id"]: (p.get("official") or {}).get("name") for p in mine}
        builder._match_city(mine)
        for p in mine:
            named = p.pop("_named_by_address")
            if named and not p["official"]:
                p["official"] = named  # an unnamed map point an earlier run named from its address
                p["sources"].append(builder._registry_source())
        taken = {p["official"]["name"] for p in mine if p["official"]}
        unmatched = [e for e in city["entries"] if e["name"] not in taken]
        new, report = builder.place_by_address(unmatched, mine)
        taken |= {p["official"]["name"] for p in mine + new if p.get("official")}
        meta["regions"][rid]["city_registry_not_in_osm"] = [{"name": e["name"], "address": e.get("address")}
                                                            for e in city["entries"] if e["name"] not in taken]
        gained = [p for p in mine if p["official"] and not before[p["id"]]]
        lost = [p for p in mine if not p["official"] and before[p["id"]]]
        print(f"== {rid}: 名稱新對上 {len(gained)}、失去 {len(lost)}、新增 {len(new)}、名冊仍未對應 "
              f"{len(meta['regions'][rid]['city_registry_not_in_osm'])}", file=sys.stderr)
        for p in gained:
            print(f"  對上：{p['name']}（{p['region']['district']}）← 名冊 {p['official']['name']}", file=sys.stderr)
        for p in lost:
            print(f"  失去：{p['name']} ← 原為 {before[p['id']]}", file=sys.stderr)
        for line in report:
            if not line.startswith("未定位"):
                print("  " + line, file=sys.stderr)
        parks = [p for p in parks if p["region"]["id"] != rid] + mine + new
    parks.sort(key=lambda p: p["id"])
    write_outputs(parks, meta)


if __name__ == "__main__":
    main(sys.argv[1:])
