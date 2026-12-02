"""Add the car parks OSM lacks to the parks already built, without a full rebuild.

    python -m sitegen.pull_admin          # optional: copy lots added on the /admin/ page first
    python -m pipeline.manual_parking     # update data/parks/*.json, region maps and CSV in place

The lots come from data/raw/manual_parking.json (kept in git) and data/raw/admin_parking.json
(the admin page). Lots added on the admin page already show on the site without this step: the map
and park pages merge GET /api/parking as they load (sitegen/static/lots.js); this bakes them in. build_data merges the same lists while building; this step exists because a full
build needs the raw OSM extracts and recomputes shade, which is far too slow just to add one lot.

Distances here are straight lines from the park's point to the lot, while build_data measures from
the park's outline, so a lot can read a few metres farther until the next full build. A lot within
DUPLICATE_M of a car park the park already lists from OSM is skipped (OSM covers it), the same rule
build_data uses. Running it again replaces the manual lots it added before, so it is safe to repeat.
"""

from __future__ import annotations

import json
import math
import sys
from datetime import date
from pathlib import Path

from . import config, google_place, official_parking

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DUPLICATE_M = 30
SOURCES = ("manual_parking.json", "admin_parking.json")


def load_lots() -> list[dict]:
    lots = []
    for name in SOURCES:
        p = DATA / "raw" / name
        if p.exists():
            lots += [x for x in json.loads(p.read_text())["lots"]
                     if math.isfinite(float(x.get("lat", "nan"))) and math.isfinite(float(x.get("lng", "nan")))]
    return lots


def metres(a: dict, b: dict) -> float:
    """Great-circle distance between two {lat, lng} points."""
    r = 6371008.8
    p1, p2 = math.radians(a["lat"]), math.radians(b["lat"])
    dp, dl = p2 - p1, math.radians(b["lng"] - a["lng"])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def entry(lot: dict, dist: float) -> dict:
    """One park's parking item for a manual lot, shaped like build_data's."""
    from .build_data import PARKING_KIND
    kind = lot.get("kind") or lot.get("parking")
    cap = lot.get("capacity")
    return {
        "name": lot["name"],
        "kind": kind,
        "kind_label": PARKING_KIND.get(kind or "", "停車場"),
        "distance_m": int(round(dist)),
        "distance_method": "straight_line",
        "capacity": int(cap) if str(cap or "").isdigit() else None,
        "capacity_disabled": None,
        "capacity_parent": None,
        "fee": lot.get("fee"),
        "maxheight_m": None,
        "operator": None,
        "opening_hours": None,
        "access": None,
        "location": {"lat": round(float(lot["lat"]), 6), "lng": round(float(lot["lng"]), 6)},
        "osm": None,
        "verified_at": lot.get("added_at") or date.today().isoformat(),
        "method": "manual",
    }


def apply(p: dict, lots: list[dict]) -> bool:
    """Put the manual lots near this park into its parking list. True when the list changed."""
    before = p.get("parking") or []
    keep = [q for q in before if q.get("method") != "manual"]  # drop what an earlier run added
    here = p["location"]
    for lot in lots:
        spot = {"lat": float(lot["lat"]), "lng": float(lot["lng"])}
        dist = metres(here, spot)
        if dist > config.PARKING_RADIUS_M:
            continue
        if any(q.get("location") and metres(q["location"], spot) <= DUPLICATE_M for q in keep):
            continue
        keep.append(entry(lot, dist))
    if len(keep) == len(before) and all(q.get("method") != "manual" for q in before):
        return False  # no manual lot near this park, before or now: leave it exactly as built
    keep.sort(key=lambda q: q["distance_m"])  # stable: lots at the same distance keep build_data's order
    after = keep[: config.PARKING_MAX]
    p["parking"] = after
    return after != before


def main(argv: list[str]) -> None:
    from .build_data import write_outputs
    lots = load_lots()
    parks = [json.loads(f.read_text()) for f in sorted((DATA / "parks").glob("*.json"))]
    regions = set(argv or config.REGIONS)
    matchers = {rid: official_parking.Matcher(official_parking.load(rid)) for rid in regions}
    gp = google_place.load()
    changed = 0
    for p in parks:
        rid = p["region"]["id"]
        if rid not in regions:
            continue
        if apply(p, lots):
            official_parking.apply(p, matchers[rid])
            google_place.apply(p, gp)
            changed += 1
    write_outputs(parks, json.loads((DATA / "meta.json").read_text()))
    print(f"{len(lots)} manual lots; updated {changed} parks", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1:])
