"""Build the parks added on the admin page, without a full rebuild.

    python -m sitegen.pull_admin                                  # copy the admin page's list first
    python -m pipeline.extract_pbf --pbf <taiwan.osm.pbf> taoyuan # raw map data of the region, when missing
    python -m pipeline.manual_parks                               # update data/ in place

Only new or changed parks are computed, and only their regions need data/raw/<region>.osm.json.gz.
Parks removed from the list are removed from data/. Running it again changes nothing.
"""

from __future__ import annotations

import json
import sys

from shapely.geometry import Point, shape

from . import config, google_place, official_parking
from .build_data import (DATA, Builder, caster_tiles, load_711, load_manual_parks, load_raw, load_tdx, load_toilets,
                         write_outputs)
from .manual_parking import metres


def add_casters(features: list[dict]) -> None:
    """Add shadow objects around a new park to the map's tiles, skipping ones already drawn."""
    folder = DATA / "casters"
    index = json.loads((folder / "index.json").read_text())
    dump = lambda p, o: p.write_text(json.dumps(o, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n")
    for key, feats in caster_tiles(features).items():
        path = folder / f"{key}.geojson"
        tile = json.loads(path.read_text()) if path.exists() else {"type": "FeatureCollection", "features": []}
        have = [(f["properties"]["k"], shape(f["geometry"]).buffer(0)) for f in tile["features"]]
        new = [f for f in feats if not any(k == f["properties"]["k"] and g.contains(shape(f["geometry"]).representative_point())
                                           for k, g in have)]
        if new:
            tile["features"] += new
            dump(path, tile)
            index["tiles"] = sorted({*index["tiles"], key})
    dump(folder / "index.json", index)


def recount(meta: dict, parks: list[dict]) -> None:
    for rid, m in meta["regions"].items():
        mine = [p for p in parks if p["region"]["id"] == rid]
        m["counts"]["parks"] = len(mine)
        m["counts"]["by_level"] = {k: sum(p["level"] == k for p in mine) for k in m["counts"]["by_level"]}
    meta["counts"]["parks"] = len(parks)
    meta["counts"]["by_level"] = {k: sum(p["level"] == k for p in parks) for k in meta["counts"]["by_level"]}


def main() -> None:
    wanted = {e["id"]: e for e in load_manual_parks()}
    meta = json.loads((DATA / "meta.json").read_text())
    parks = [json.loads(f.read_text()) for f in sorted((DATA / "parks").glob("*.json"))]
    # Keep what is unchanged; anything else added by hand is dropped here and rebuilt below if still wanted.
    kept = [p for p in parks if not p.get("manual") or wanted.get(p["manual"]["id"]) == p["manual"]]
    done = {p["manual"]["id"] for p in kept if p.get("manual")}
    todo = [e for i, e in wanted.items() if i not in done]
    # The regions' bboxes overlap a lot; the nearest listed park tells which city a point is in.
    region_of = {e["id"]: min(parks, key=lambda p: metres(p["location"], e))["region"]["id"] for e in todo}
    added = []
    for rid in meta["region_ids"]:
        mine = [e for e in todo if region_of[e["id"]] == rid]
        if not mine:
            continue
        try:
            raw = load_raw(rid)
        except FileNotFoundError:
            raise SystemExit(f"需要 {rid} 的地圖原始資料：python -m pipeline.extract_pbf --pbf <taiwan.osm.pbf> {rid}")
        b = Builder(raw, None, config.REGIONS[rid], load_tdx(rid), load_toilets(rid), load_711())
        matcher, gp = official_parking.Matcher(official_parking.load(rid)), google_place.load()
        new = b.place_manual([e for e in mine if b.boundary.contains(Point(e["lng"], e["lat"]))], kept)
        for p in new:
            p.pop("_tt_key", None)
            official_parking.apply(p, matcher)
            google_place.apply(p, gp)
        if new:
            add_casters(b.casters_geojson(new)["features"])
        added += new
    for e in todo:
        if e["id"] not in {p["manual"]["id"] for p in added}:
            print(f"略過（已收錄或不在收錄範圍）：{e['name']}", file=sys.stderr)
    out = sorted(kept + added, key=lambda p: p["id"])
    if added or len(kept) != len(parks):
        recount(meta, out)
        write_outputs(out, meta)
    print(f"{len(added)} built, {len(done)} unchanged, {len(parks) - len(kept)} dropped or replaced: "
          + "、".join(f"{p['id']} {p['name']}" for p in added), file=sys.stderr)


if __name__ == "__main__":
    main()
