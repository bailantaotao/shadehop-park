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


def parse_address(address: str | None) -> tuple[list[str], tuple[str, str] | None]:
    """(streets named as a corner, (street, number) for a house address)."""
    if not address:
        return [], None
    a = re.sub(r"[（(][^）)]*[）)]", "", address)
    a = re.sub(r"^\d{3,6}", "", a.strip())
    a = re.sub(r"^.*?[市縣]", "", a)
    a = re.sub(r"^[^、及與和]{1,3}?[區鄉鎮市](?=[^區鄉鎮市])", "", a)
    house = re.match(r"^(.+?(?:路|街|大道)(?:[\d一二三四五六七八九十]+段)?(?:\d+巷)?(?:\d+弄)?)(\d+(?:-\d+)?)號", a)
    if house:
        return [], (norm_street(house.group(1)), house.group(2))
    a = re.sub(r"(交叉處|交叉口|交叉街口|之間|旁|附近|內|上)$", "", a)
    a = re.sub(r"(?<=[路街巷弄道])口$", "", a)
    a = re.sub(r"(交叉處|交叉口|交叉街口|之間)", "", a)
    parts = [norm_street(p) for p in re.split(r"[、及與和.．,，]", a) if p.strip()]
    if len(parts) < 2 or not all(_STREET.search(p) for p in parts):
        return [], None
    return parts, None


def _streets_by_name(builder, area) -> dict[str, object]:
    out: dict[str, list] = {}
    for s in builder.streets:
        if area is None or s["geom"].intersects(area):
            out.setdefault(norm_street(s["tags"]["name"]), []).append(s["xy"])
    return {k: unary_union(v) for k, v in out.items()}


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
    lines = [named.get(s) for s in streets]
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
    """Place the unmatched playgrounds of the given regions and rewrite data/ (other parks untouched)."""
    from . import config
    from .build_data import Builder, load_city, load_raw, load_tdx, load_toilets, load_711, write_outputs
    parks = [json.loads(f.read_text()) for f in sorted((DATA / "parks").glob("*.json"))]
    meta = json.loads((DATA / "meta.json").read_text())
    for rid in argv or ["newtaipei"]:
        region = config.REGIONS[rid]
        builder = Builder(load_raw(rid), load_city(rid), region, load_tdx(rid), load_toilets(rid), load_711())
        placed_before = [p for p in parks if p["region"]["id"] == rid and p["osm"] is None
                         and (p.get("official") or {}).get("method") == "address_located"]
        # Placed by an earlier run: place them again (the rules may have changed), not keep or lose them.
        unmatched = {x["name"] for x in meta["regions"][rid]["city_registry_not_in_osm"]} | {p["official"]["name"] for p in placed_before}
        mine = [p for p in parks if p["region"]["id"] == rid and p not in placed_before]
        parks = [p for p in parks if p["region"]["id"] != rid] + mine
        entries = [e for e in builder.city["entries"] if e["name"] in unmatched]
        new, report = builder.place_by_address(entries, mine)
        parks += new
        meta["regions"][rid]["city_registry_not_in_osm"] = [x for x in meta["regions"][rid]["city_registry_not_in_osm"]
                                                            if x["name"] not in {p["official"]["name"] for p in mine + new
                                                                                 if (p.get("official") or {}).get("method") == "address_located"}]
        for line in report:
            print(line, file=sys.stderr)
    parks.sort(key=lambda p: p["id"])
    write_outputs(parks, meta)


if __name__ == "__main__":
    main(sys.argv[1:])
