import json
from datetime import datetime, timedelta, timezone

import pytest
from shapely.geometry import Polygon

from pipeline.build_data import Builder, building_height, city_aliases, park_key, summary
from pipeline import config
from pipeline.chargers import classify, is_car_charger
from pipeline.shade import Caster, ShadeModel, best_windows, shadow
from pipeline.sun import sun_position

from .fixture import P, raw

TPE = timezone(timedelta(hours=8))


def test_sun_summer_solstice_noon_is_nearly_overhead():
    # Solar noon in Linkou (121.36E) is ~11:53 local; altitude ~ 90 - 25.07 + 23.44.
    alt, az = sun_position(datetime(2026, 6, 21, 11, 53, tzinfo=TPE), 25.07, 121.36)
    assert alt == pytest.approx(88.4, abs=0.5)


def test_sun_winter_noon_is_due_south():
    alt, az = sun_position(datetime(2026, 12, 21, 11, 52, tzinfo=TPE), 25.07, 121.36)
    assert alt == pytest.approx(90 - 25.07 - 23.44, abs=0.5)
    assert az == pytest.approx(180, abs=2)


def test_sun_morning_is_east_and_evening_west():
    _, am = sun_position(datetime(2026, 3, 20, 8, 0, tzinfo=TPE), 25.07, 121.36)
    _, pm = sun_position(datetime(2026, 3, 20, 16, 0, tzinfo=TPE), 25.07, 121.36)
    assert 60 < am < 130
    assert 230 < pm < 300


def test_shadow_points_away_from_sun():
    box = Caster(Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]), 0, 10, "building")
    s = shadow(box, 45, 180)  # sun due south at 45 deg -> 10 m shadow to the north
    minx, miny, maxx, maxy = s.bounds
    assert maxy == pytest.approx(20, abs=0.01) and miny == pytest.approx(0, abs=0.01)


def test_floating_deck_shadow_moves_off_the_ground_beneath():
    deck = Caster(Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]), 8, 10, "viaduct")
    zone = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    assert ShadeModel.ratio(zone, [deck], 89.9, 180) == pytest.approx(1.0, abs=0.02)
    assert ShadeModel.ratio(zone, [deck], 20, 270) == 0.0  # low western sun reaches under the deck


@pytest.mark.parametrize("tags,speed", [
    ({"socket:type2": "2"}, "slow"),
    ({"socket:type2_combo": "1"}, "fast"),
    ({"socket:chademo": "1", "socket:type2": "1"}, "both"),
    ({"socket:nacs": "2", "socket:nacs:output": "250 kW"}, "fast"),
    ({"socket:nacs": "2", "socket:nacs:output": "11 kW"}, "slow"),
    ({"socket:nacs": "2"}, "unknown"),
    ({"charging_station:output": "50 kW"}, "fast"),
    ({}, "unknown"),
    ({"socket:type": "type1_combo;type2_combo"}, "fast"),
    ({"capacity": "7kw"}, "slow"),
    ({"capacity": "360kw"}, "fast"),
    ({"capacity": "8"}, "unknown"),
    ({"brand": "U-Power 新北林口站"}, "fast"),
    ({"brand": "EVOASIS"}, "unknown"),
    ({"name": "恰吉先生快充站", "brand": "Mr.Charger恰吉先生"}, "fast"),
    ({"brand": "Power Express 全國特急電充電站(港墘路站)"}, "fast"),
    ({"brand": "EVALUE充電站"}, "unknown"),
])
def test_charger_classification(tags, speed):
    assert classify(tags)["speed"] == speed


def test_building_height_typo_falls_back_to_levels():
    assert building_height({"building": "apartments", "building:levels": "8", "height": "290"}) == (0.0, 24.0, True)
    assert building_height({"building": "office", "building:levels": "30", "height": "128.9"})[1] == 128.9
    assert building_height({"building": "apartments"}, default=24.0) == (0.0, 24.0, False)


def test_untagged_buildings_use_local_type_height():
    tall = [{"type": "way", "id": 900 + i, "tags": {"building": "apartments", "building:levels": str(10 + i)}} for i in range(20)]
    data = raw()
    data["elements"] += tall
    assert Builder(data).default_heights == {"apartments": 45.0}  # lower quartile of 30..87 m
    assert Builder(raw()).default_heights == {}  # too few samples -> global default


def test_charger_max_kw():
    info = classify({"socket:type2": "2", "socket:type2:output": "7 kW", "socket:type2_combo": "1", "socket:type2_combo:output": "120 kW"})
    assert info["max_kw"] == 120


@pytest.fixture(scope="module")
def parks():
    return {p["osm"]["id"]: p for p in Builder(raw()).build()}


def test_filters_private_and_outside(parks):
    assert set(parks) == {10, 20, 30, 70}


def test_park_candidate_and_footbridge(parks):
    p = parks[70]
    assert p["kind"] == "park" and p["playground_mapped"] is False and p["name"] == "測試公園"
    assert p["rain_cover"]["value"] is False  # a footbridge is not shelter
    assert parks[10]["kind"] == "playground" and parks[10]["park_name"] == "高架公園"


def test_under_viaduct_is_level_a(parks):
    p = parks[10]
    assert p["level"] == "A"
    assert p["rain_cover"]["value"] is True
    assert p["rain_cover"]["covered_ratio"] >= 0.95
    assert any(s["type"] == "under_viaduct" for s in p["shade_types"])


def test_north_of_tower_is_level_c(parks):
    p = parks[20]
    assert p["level"] == "C"
    assert p["rain_cover"]["value"] is False
    dec = p["shade_timetable"]["slots"]["12"]
    assert dec[12] == pytest.approx(1.0)  # 12:00-12:30 in December: fully shaded


def test_exposed_has_no_shade(parks):
    p = parks[30]
    assert p["level"] == "none"
    assert p["geometry_estimated"] is True
    assert all(v in (0.0, None) for row in p["shade_timetable"]["slots"].values() for v in row)


def test_sun_down_slots_are_null(parks):
    assert parks[30]["shade_timetable"]["slots"]["12"][0] is None  # 06:00 in December


def test_parking_and_chargers(parks):
    p = parks[10]
    assert [x["name"] for x in p["parking"]] == ["測試停車場"]  # private lot excluded
    assert p["parking"][0]["capacity"] == 120
    cs = p["charger_summary"]
    assert cs["fast"] == 1 and cs["slow"] == 1
    assert cs["nearest_slow_m"] < cs["nearest_fast_m"]
    assert p["amenities"]["toilet"]["value"] is True
    assert p["amenities"]["toilet"]["changing_table"] is True


def test_every_fact_has_provenance(parks):
    for p in parks.values():
        for f in [p["rain_cover"], p["shade_timetable"], *p["shade_types"], *p["amenities"].values()]:
            assert f["method"] and f["verified_at"] and f["confidence"] and f["source"]


def test_summary_is_flat(parks):
    s = summary(parks[10])
    assert s["level"] == "A" and s["fast_nearest_m"] == parks[10]["charger_summary"]["nearest_fast_m"]


def test_best_windows_picks_longest_run():
    row = [None, 0.1, 0.7, 0.8, 0.2, 0.9, 0.9, 0.9] + [0.0] * 16
    w = best_windows({"6": row, "7": [0.0] * 24})
    assert w["6"]["start"] == "08:30" and w["6"]["end"] == "10:00"
    assert w["7"] is None


def test_north_of_tower_best_window_includes_noon(parks):
    w = parks[20]["best_shade_windows"]["12"]
    assert w["start_slot"] <= 12 < w["end_slot"]


def test_casters_export():
    b = Builder(raw())
    gj = b.casters_geojson(b.build())
    kinds = {f["properties"]["k"] for f in gj["features"]}
    assert {"building", "viaduct"} <= kinds


def test_records_match_schema(parks):
    import json
    from pathlib import Path

    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((Path(__file__).resolve().parent.parent / "schema" / "park.schema.json").read_text())
    for p in parks.values():
        jsonschema.validate(p, schema)


def test_brand_inference_is_labelled():
    info = classify({"brand": "U-Power"})
    assert info["speed_source"] == "brand" and "營運商" in info["speed_label"]
    assert classify({"socket:type2": "1"})["speed_source"] == "sockets"


def test_scooter_swap_is_not_a_car_charger():
    assert not is_car_charger({"name": "GoStation"})
    assert not is_car_charger({"brand": "Gogoro"})
    assert is_car_charger({"brand": "EVOASIS"})
    assert not is_car_charger({"name": "BES電池交換站", "operator": "台灣城市動力", "scooter": "yes"})
    assert not is_car_charger({"name": "板橋後站", "network": "BES 電池交換站"})
    assert not is_car_charger({"scooter": "yes"})
    assert not is_car_charger({"name": "機場捷運手機充電站/無線上網站"})
    assert is_car_charger({"scooter": "yes", "motorcar": "yes"})
    assert is_car_charger({})


@pytest.mark.parametrize("name,key", [
    ("扶輪公園(公13)", "扶輪公園"),
    ("林口扶輪公園", "扶輪公園"),
    ("足夢運動公園 遊戲場", "足夢公園"),
    ("足夢公園(文小18)", "足夢公園"),
    ("林口運動公園", "林口運動公園"),  # only a place + 公園: the full name
    ("公園", None),
    (None, None),
])
def test_park_key(name, key):
    assert park_key(name, ("林口",)) == key


def test_city_aliases_include_bracketed_names():
    assert city_aliases("林口社區運動公園(小熊公園，公鄰23)", ("林口",)) == {"社區公園", "小熊公園"}


def registry(kind, entries):
    return {"kind": kind, "fetched_at": "2026-10-13T00:00:00+00:00", "source": "https://data.example/x",
            "publisher": "測試市政府", "title": "測試名冊", "license": "政府資料開放授權條款第1版", "entries": entries}


def entry(ref, name, x=None, y=None, **kw):
    lat = lng = None
    if x is not None:
        lng, lat = P.lnglat(x, y)
    return {"ref": ref, "name": name, "district": None, "address": None, "management": None, "phone": None,
            "lat": lat, "lng": lng, "equipment": None, **kw}


def test_city_registry_match():
    city = registry("parks", [
        entry("1", "測試公園(公鄰1)", address="測試路1號", management="測試區公所"),
        entry("2", "高架公園(公5)", management="測試區公所"),
        entry("3", "不存在公園", address="某路"),
    ])
    b = Builder(raw(), city)
    parks = {p["osm"]["id"]: p for p in b.build()}
    assert parks[70]["official"]["name"] == "測試公園(公鄰1)" and parks[70]["official"]["address"] == "測試路1號"
    assert parks[70]["official"]["method"] == "name_match"
    assert parks[10]["official"]["name"] == "高架公園(公5)"  # via the containing park's name
    assert parks[20]["official"] is None
    assert any(src["url"] == city["source"] for src in parks[70]["sources"])
    assert b.meta(list(parks.values()))["city_registry_not_in_osm"] == [{"name": "不存在公園", "address": "某路"}]


def test_official_points_match_by_location_and_fill_gaps():
    city = registry("playgrounds", [
        entry("510050", "塔北遊戲場", 510, 50, equipment={"鞦韆": 2}),  # 20 m north of playground C
        entry("1500900", "官方小公園", 1500, 900, district="測試區"),   # no OSM playground nearby
        entry("9000900", "區外遊戲場", 9000, 900),                        # outside the boundary
    ])
    b = Builder(raw(), city, config.REGIONS["taipei"])
    parks = {p["id"]: p for p in b.build()}
    c = parks["tp-w20"]
    assert c["official"]["method"] == "location_match" and c["official"]["distance_m"] == 20
    assert c["official"]["equipment"] == {"鞦韆": 2} and c["official"]["name"] == "塔北遊戲場"
    o = parks["tp-o1500900"]
    assert o["official"]["method"] == "official_record" and o["osm"] is None
    assert o["kind"] == "playground" and o["playground_mapped"] is False and o["name"] == "官方小公園"
    assert o["geometry_estimated"] is True and o["region"]["id"] == "taipei"
    assert "tp-o9000900" not in parks
    assert "tp-w70" not in parks  # Taipei does not list park candidates
    counts = b.meta(list(parks.values()))["counts"]
    assert counts["matched_city_registry"] == 1 and counts["official_only"] == 1


def test_official_records_match_schema():
    import json
    from pathlib import Path

    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((Path(__file__).resolve().parent.parent / "schema" / "park.schema.json").read_text())
    city = registry("playgrounds", [entry("510050", "塔北遊戲場", 510, 50), entry("1500900", "官方小公園", 1500, 900)])
    for p in Builder(raw(), city, config.REGIONS["taipei"]).build():
        jsonschema.validate(p, schema)


def test_nearby_official_points_merge_instead_of_duplicating():
    city = registry("playgrounds", [
        entry("505020", "塔北遊戲場", 505, 20, equipment={"鞦韆": 2}),     # inside playground C
        entry("515025", "塔北遊戲場", 515, 25, equipment={"鞦韆": 1, "沙坑": 1}),  # also inside C
        entry("1500900", "官方小公園", 1500, 900, equipment={"搖搖樂": 1}),
        entry("1520910", "官方小公園", 1520, 910, equipment={"搖搖樂": 2}),  # 22 m away, same name
        entry("1800900", "官方小公園", 1800, 900),                          # 300 m away: separate play area
    ])
    parks = {p["id"]: p for p in Builder(raw(), city, config.REGIONS["taipei"]).build()}
    c = parks["tp-w20"]["official"]
    assert c["registry_points"] == 2 and c["equipment"] == {"鞦韆": 3, "沙坑": 1}
    o = parks["tp-o1500900"]["official"]
    assert o["registry_points"] == 2 and o["equipment"] == {"搖搖樂": 3}
    assert "tp-o1520910" not in parks and "tp-o1800900" in parks


def test_playground_inside_a_building():
    from .fixture import node

    data = raw()
    data["elements"] += [
        node(80, 480, -25, leisure="playground", name="室內親子館", indoor="yes", fee="yes"),  # inside tower 21
        node(81, 545, -25, leisure="playground"),  # inside tower 21, untagged: indoor venue or courtyard?
    ]
    parks = {p["osm"]["id"]: p for p in Builder(data).build()}
    tagged, untagged = parks[80], parks[81]
    assert tagged["indoor"] is True and tagged["level"] == "A" and tagged["rain_cover"]["value"] is True
    assert any(s["type"] == "indoor" for s in tagged["shade_types"]) and tagged["playground"]["fee"] == "yes"
    assert untagged["indoor"] == "possible" and untagged["rain_cover"]["value"] is False
    # The enclosing outline is not treated as casting shade on its own interior.
    assert untagged["shade_timetable"]["slots"]["6"][12] == 0.0
    assert parks[20]["indoor"] is False
    jsonschema = pytest.importorskip("jsonschema")
    import json
    from pathlib import Path

    schema = json.loads((Path(__file__).resolve().parent.parent / "schema" / "park.schema.json").read_text())
    jsonschema.validate(tagged, schema)
    jsonschema.validate(untagged, schema)


def test_point_playground_zone_excludes_buildings():
    from .fixture import node

    data = raw()
    data["elements"].append(node(82, 555, -15, leisure="playground", name="牆邊遊戲場"))  # 5 m east of tower 21's wall
    p = {p["osm"]["id"]: p for p in Builder(data).build()}[82]
    circle = 3.14159 * 12 ** 2
    assert p["geometry_estimated"] and p["area_m2"] < circle * 0.85  # the part inside the tower is cut off
    # June 12:15: the near-vertical sun is just west of south, so the 60 m tower casts only a ~5 m strip
    # on the playground beside its east wall (the untrimmed circle would also count the tower itself).
    assert p["shade_timetable"]["slots"]["6"][12] < 0.4


def test_stale_overpass_data_is_rejected():
    from pipeline.fetch_osm import stale

    now = datetime(2026, 10, 13, tzinfo=timezone.utc)
    assert stale("2026-05-06T03:25:00Z", now)
    assert not stale("2026-10-12T20:21:35Z", now)
    assert not stale(None, now)


def test_official_tdx_chargers_merge_with_osm():
    def st(sid, x, y, *currents):
        lng, lat = P.lnglat(x, y)
        return {"id": sid, "name": f"官方站{sid}", "operator": "測試電能", "lat": lat, "lng": lng, "spaces": 4,
                "connectors": [{"type": "type2" if c == "AC" else "type2_combo", "label": c, "current": c, "count": 2} for c in currents],
                "service_time": "每日/00:00-24:00", "charging_rate": "計度/5元每度", "parking_rate": None, "floors": None,
                "restriction": None, "operation_type": "公辦民營"}
    tdx = {"fetched_at": "2026-10-13T00:00:00+00:00", "src_update_time": "2026-10-13T03:55:36+08:00",
           "source": "https://data.gov.tw/dataset/170220", "publisher": "交通部", "title": "充電站之基本資料",
           "license": "政府資料開放授權條款第1版", "attribution": "資料介接「交通部TDX平臺」",
           "stations": [st("A", 105, 0, "AC"),      # same spot as OSM slow charger 50 -> replaces it
                        st("B", 310, 0, "AC"),      # next to OSM fast charger 51, but AC only -> both kept
                        st("C", 450, 0, "DC")]}
    b = Builder(raw(), tdx=tdx)
    parks = {p["osm"]["id"]: p for p in b.build()}
    p = parks[10]
    names = [c["name"] for c in p["chargers"]]
    assert "官方站A" in names and "官方站B" in names and "官方站C" in names
    assert not any(c["source"] == "osm" and c["speed"] == "slow" for c in p["chargers"])  # OSM 50 merged away
    assert any(c["source"] == "osm" and c["speed"] == "fast" for c in p["chargers"])       # OSM 51 kept
    a = next(c for c in p["chargers"] if c["name"] == "官方站A")
    assert a["speed"] == "slow" and a["speed_source"] == "official" and a["osm"] is None and a["charging_rate"] == "計度/5元每度"
    cs = p["charger_summary"]
    assert cs["total"] == 4 and cs["fast"] == 2 and cs["slow"] == 2
    assert any("交通部TDX平臺" in s["name"] for s in p["sources"])
    feats = b.chargers_geojson()
    assert {f["properties"]["source"] for f in feats} == {"osm", "tdx"} and len(feats) == 4
    assert b.meta(list(parks.values()))["counts"]["chargers_official"] == 3
    jsonschema = pytest.importorskip("jsonschema")
    import json
    from pathlib import Path

    schema = json.loads((Path(__file__).resolve().parent.parent / "schema" / "park.schema.json").read_text())
    jsonschema.validate(p, schema)


def test_name_match_uses_district_and_confirms_playgrounds():
    from .fixture import ring

    data = raw()
    data["districts"] = [  # west and east halves of the test region
        {"type": "relation", "id": 801, "tags": {"name": "西區"}, "members": [{"type": "way", "role": "outer", "geometry": ring(-2000, -2000, 0, 2000)}]},
        {"type": "relation", "id": 802, "tags": {"name": "東區"}, "members": [{"type": "way", "role": "outer", "geometry": ring(0, -2000, 2000, 2000)}]},
    ]
    city = registry("parks", [
        entry("e", "測試公園", district="東區"),
        entry("w", "測試公園", district="西區", playground=True, facilities="鞦韆、溜滑梯"),
    ])
    parks = {p["osm"]["id"]: p for p in Builder(data, city).build()}
    p = parks[70]  # 測試公園 lies in the west half
    assert p["region"]["district"] == "西區"
    assert p["official"]["facilities"] == "鞦韆、溜滑梯"
    assert p["kind"] == "playground"  # confirmed by the city's playground list


def test_big_park_with_a_strip_under_a_bridge_is_only_partial():
    # 300x300 m riverside park crossed by a 30 m wide bridge: ~10% (9000 m²) covered. The equipment could
    # be anywhere, so it is partial cover, not "全天候遮蔽".
    from .fixture import ll, ring, way
    data = raw()
    data["elements"] += [
        way(80, ring(1000, 1000, 1300, 1300), leisure="park", name="河濱公園"),
        way(81, [ll(950, 1150), ll(1350, 1150)], highway="primary", bridge="yes", layer="1", width="30"),
    ]
    p = next(x for x in Builder(data).build() if x["name"] == "河濱公園")
    assert p["rain_cover"]["value"] == "partial" and p["level"] != "A"


def test_same_name_points_in_one_park_are_merged():
    # Three unnamed playground points in one park all become "社區公園 遊戲場": one marker, not three.
    from .fixture import node, ring, way
    data = raw()
    data["elements"] += [
        way(90, ring(-1500, 1000, -1400, 1100), leisure="park", name="社區公園"),
        node(91, -1480, 1050, leisure="playground"), node(92, -1460, 1050, leisure="playground"),
        node(93, -1450, 1030, leisure="playground"),
    ]
    found = [p for p in Builder(data).build() if p["name"].startswith("社區公園")]
    assert len(found) == 1



def test_shade_cache_reuses_identical_timetables(monkeypatch, tmp_path):
    from pipeline import build_data, shade_cache

    first = Builder(raw())
    cold = first.build()
    shade_cache.save("t", first.tt_used, tmp_path)

    calls = []
    monkeypatch.setattr(build_data, "timetable", lambda *a, **k: calls.append(1))
    second = Builder(raw())
    second.tt_cache = shade_cache.load("t", tmp_path)
    warm = second.build()
    assert calls == [] and warm == cold  # nothing recomputed, same output
    assert "_tt_key" not in warm[0]


def test_shade_cache_key_changes_with_buildings():
    from shapely.geometry import box

    from pipeline import shade_cache
    zone = box(0, 0, 10, 10)
    tower = Caster(box(20, 0, 30, 10), 0, 30, "building")
    taller = Caster(box(20, 0, 30, 10), 0, 45, "building")
    assert shade_cache.key(zone, [tower], 25.0, 121.0) != shade_cache.key(zone, [taller], 25.0, 121.0)
    assert shade_cache.key(zone, [tower], 25.0, 121.0) == shade_cache.key(box(0, 0, 10, 10), [tower], 25.0, 121.0)


def test_nearby_toilets_shops_and_stations():
    # Playground 10 is at the origin; OSM already has a toilet node 30 m east (fixture node 60).
    from .fixture import node
    data = raw()
    data["elements"] += [
        node(95, 150, 0, shop="convenience", brand="7-ELEVEN", name="測試門市"),
        node(97, 60, 0, shop="convenience", office="courier", name="蝦皮店到店"),  # nearer, but a parcel point
        node(98, 70, 0, shop="convenience", name="蝦皮店到店"),  # same, without the office tag
        node(96, 900, 0, railway="station", station="subway", name="測試"),
    ]
    lat0, lng0 = P.lnglat(32, 0)[1], P.lnglat(32, 0)[0]  # same spot as the OSM toilet: one place
    lat1, lng1 = P.lnglat(250, 0)[1], P.lnglat(250, 0)[0]
    toilets = {"source": "https://data.gov.tw/dataset/30794", "sites": [
        {"name": "高架公園", "lat": lat0, "lng": lng0, "types": ["男廁所", "女廁所"], "diaper": 0, "category": "公園", "address": None, "grade": "特優級"},
        {"name": "測試百貨", "lat": lat1, "lng": lng1, "types": ["親子廁所"], "diaper": 2, "category": "商業營業場所", "address": None, "grade": "特優級"},
    ]}
    p = {x["osm"]["id"]: x for x in Builder(data, toilets=toilets).build()}[10]
    a = p["amenities"]
    assert a["toilet"]["method"] == "official_data" and a["toilet"]["name"] == "高架公園"
    assert a["toilet"]["family"]["name"] == "測試百貨" and a["toilet"]["family"]["family_room"] is True
    assert a["convenience_store"]["name"] == "7-ELEVEN 測試門市" and 130 < a["convenience_store"]["distance_m"] < 150
    assert a["station"]["name"] == "捷運測試站"


def test_hsinchu_registry_normalised(monkeypatch):
    from pipeline import fetch_city

    rows = [
        {"編號": "1", "公園": "吉羊公園", "行政區": "北區", "設施內容": "組合遊具組溜滑梯1組"},
        {"編號": "2", "公園": "吉羊公園", "行政區": "北區", "設施內容": "搖搖馬2組"},
        {"編號": "3", "公園": "南寮環保公園", "行政區": "北區", "設施內容": "無"},
        {"編號": "4", "公園": "香山公園", "行政區": "香山區公所", "設施內容": "鞦韆1組"},
    ]

    class Resp:
        content = json.dumps(rows, ensure_ascii=False).encode("utf-8-sig")
        def raise_for_status(self):
            pass

    seen = {}
    monkeypatch.setattr(fetch_city.requests, "get", lambda url, **kw: seen.update(kw) or Resp())
    out = fetch_city.hsinchu_playgrounds({})
    by = {e["ref"]: e for e in out["entries"]}
    assert by["北區/吉羊公園"]["facilities"] == "組合遊具組溜滑梯1組、搖搖馬2組" and by["北區/吉羊公園"]["playground"]
    assert not by["北區/南寮環保公園"]["playground"] and by["北區/南寮環保公園"]["facilities"] is None
    assert "香山區/香山公園" in by
    assert seen["verify"].endswith(".pem")  # certificate check stays on


def test_official_711_replaces_osm_711_but_not_other_chains():
    from .fixture import node
    data = raw()
    data["elements"] += [
        node(95, 100, 0, shop="convenience", brand="7-ELEVEN", name="舊的OSM門市"),  # same chain: replaced
        node(96, 300, 0, shop="convenience", brand="全家便利商店", name="全家測試店"),
    ]
    lng, lat = P.lnglat(200, 0)
    stores = {"stores": [{"id": "1", "name": "測試", "lat": lat, "lng": lng, "address": "x", "hours": "06:00 ~ 23:59", "toilet": True}]}
    a = {x["osm"]["id"]: x for x in Builder(data, stores711=stores).build()}[10]["amenities"]["convenience_store"]
    assert a["name"] == "7-ELEVEN 測試門市" and a["source"] == "https://emap.pcsc.com.tw/emap.aspx"
    assert 180 < a["distance_m"] < 200  # the official store, not the OSM one at 100 m
    b = {x["osm"]["id"]: x for x in Builder(raw(), stores711=None).build()}[10]["amenities"]["convenience_store"]
    assert b["value"] is None


def test_parse_711_locator_xml():
    import xml.etree.ElementTree as ET
    from pipeline.fetch_711 import parse_stores
    xml = ("<r><MessageID>00000</MessageID><GeoPosition><POIID>261371   </POIID><POIName>大台</POIName>"
           "<X>121532554.5</X><Y>25017604</Y><Address>台北市大安區羅斯福路三段</Address>"
           "<StoreImageTitle>02廁所,03ATM</StoreImageTitle><OP_TIME>06:00 ~ 23:59</OP_TIME></GeoPosition>"
           "<GeoPosition><POIID></POIID><POIName>壞資料</POIName></GeoPosition></r>")
    [s] = parse_stores(ET.fromstring(xml))
    assert s == {"id": "261371", "name": "大台", "lat": 25.017604, "lng": 121.532555, "address": "台北市大安區羅斯福路三段",
                 "hours": "06:00 ~ 23:59", "toilet": True}


def test_only_the_four_chains_count_as_convenience_stores():
    from .fixture import node
    from pipeline.build_data import _is_convenience_chain as chain
    for tags in ({"brand": "全家便利商店"}, {"name": "FamilyMart 木柵店"}, {"name": "萊爾富 景美店"}, {"brand": "Hi-Life"},
                 {"name": "OK超商 中壢店"}, {"brand": "OK"}, {"name": "7-ELEVEN 木柵門市"}, {"brand": "統一超商"}):
        assert chain(tags), tags
    for tags in ({}, {"name": "家樂福超市"}, {"name": "義美食品"}, {"name": "玉霞商店"}, {"name": "蝦皮店到店"},
                 {"name": "全家 蝦皮店到店", "office": "courier"}, {"name": "OKAY 小舖"}):
        assert not chain(tags), tags
    data = raw()
    data["elements"] += [node(95, 100, 0, shop="convenience", name="家樂福超市"), node(96, 300, 0, shop="convenience", brand="全家便利商店", name="全家測試店")]
    a = {x["osm"]["id"]: x for x in Builder(data).build()}[10]["amenities"]["convenience_store"]
    assert a["name"] == "全家便利商店 全家測試店"  # the nearer supermarket at 100 m is skipped


def test_generic_playground_name_leads_with_its_park():
    from pipeline.build_data import with_park
    assert with_park("兒童遊戲區", "大安森林公園") == "大安森林公園 兒童遊戲區"
    assert with_park("天母夢想公園", "天母運動公園") == "天母夢想公園"   # already names a park
    assert with_park("大安森林公園遊戲場", "大安森林公園") == "大安森林公園遊戲場"
    assert with_park("沙坑", None) == "沙坑"


def test_registry_address_parsing():
    from pipeline.address_locate import parse_address
    assert parse_address("新北市八里區博物館路及忠孝街口") == (["博物館路", "忠孝街"], None)
    assert parse_address("興林路、興林一街及興林路151巷之間") == (["興林路", "興林一街", "興林路151巷"], None)
    assert parse_address("新北市五股區蓬萊路6巷.成泰路二段235巷交叉處") == (["蓬萊路6巷", "成泰路2段235巷"], None)
    assert parse_address("221新北市汐止區長江街180號") == ([], ("長江街", "180"))
    assert parse_address("河川區域無住址") == ([], None)
    assert parse_address("北深路三段155巷內") == ([], None)   # one street: not a corner


def test_unmapped_registry_playground_is_placed_at_its_street_corner():
    # A coordinate-less registry playground OSM does not map: placed where the two named streets meet.
    from .fixture import way, ll
    data = raw()
    data["elements"] += [
        way(95, [ll(1500, -1700), ll(1500, -1300)], highway="residential", name="測試路"),
        way(96, [ll(1300, -1500), ll(1700, -1500)], highway="residential", name="範例街"),
    ]
    b = Builder(data)
    entry = {"ref": "9001", "name": "測試兒童遊戲場", "district": None, "address": "測試路及範例街口"}
    b.city = {"entries": [entry], "fetched_at": "2026-12-01T00:00:00Z", "source": "https://example.test",
              "publisher": "測試", "title": "名冊", "license": "OGDL"}
    new, report = b.place_by_address([entry], [])
    assert len(new) == 1, report
    p = new[0]
    assert p["official"]["method"] == "address_located" and p["osm"] is None and p["geometry_estimated"]
    assert p["name"] == "測試兒童遊戲場" and p["id"].endswith("-a9001")
    # Already on the map within PLACED_NEAR_M: left out, not shown twice.
    again, report = b.place_by_address([entry], new)
    assert again == [] and "略過" in report[0]


def test_address_corner_names_an_unnamed_park_already_on_the_map():
    from .fixture import way, ll
    data = raw()
    data["elements"] += [
        way(95, [ll(1500, -1700), ll(1500, -1300)], highway="residential", name="測試路"),
        way(96, [ll(1300, -1500), ll(1700, -1500)], highway="residential", name="範例街"),
    ]
    b = Builder(data)
    b.city = {"entries": [], "fetched_at": "2026-12-01T00:00:00Z", "source": "https://example.test",
              "publisher": "測試", "title": "名冊", "license": "OGDL"}
    lng, lat = P.lnglat(1520, -1480)
    unnamed = {"id": "x-w1", "name": "公園（近測試路）", "name_source": "nearest_street", "official": None,
               "location": {"lat": lat, "lng": lng}, "sources": []}
    entry = {"ref": "9002", "name": "大地兒童公園", "district": None, "address": "測試路與範例街交叉口"}
    new, report = b.place_by_address([entry], [unnamed])
    assert new == [] and unnamed["name"] == "大地兒童公園" and unnamed["official"]["method"] == "address_located"


def _city(entries):
    return {"entries": entries, "fetched_at": "2026-12-01T00:00:00Z", "source": "https://example.test",
            "publisher": "測試", "title": "名冊", "license": "OGDL", "kind": "parks"}


def test_registry_name_matches_across_a_district_line_only_nearby():
    from .fixture import way, ring
    data = raw()
    data["districts"] = [
        {"type": "relation", "id": 501, "tags": {"name": "甲區"}, "members": [{"type": "way", "role": "outer", "geometry": ring(-2000, -2000, 0, 2000)}]},
        {"type": "relation", "id": 502, "tags": {"name": "乙區"}, "members": [{"type": "way", "role": "outer", "geometry": ring(0, -2000, 2000, 2000)}]},
    ]
    data["elements"] += [
        way(97, ring(100, 1500, 200, 1600), leisure="park", name="界邊公園"),      # 乙區, 100 m from 甲區
        way(98, ring(1800, 1500, 1900, 1600), leisure="park", name="遠方公園"),   # 乙區, 1.8 km from 甲區
    ]
    b = Builder(data, _city([
        {"ref": "1", "name": "界邊公園", "district": "甲區", "address": None},
        {"ref": "2", "name": "遠方公園", "district": "甲區", "address": None},
    ]), dict(config.REGIONS[config.DEFAULT_REGION], park_candidates=True))
    got = {p["name"]: (p.get("official") or {}).get("name") for p in b.build()}
    assert got["界邊公園"] == "界邊公園"
    assert got["遠方公園"] is None


def test_hsinchu_style_ref_gives_a_plain_file_id():
    from .fixture import way, ll
    data = raw()
    data["elements"] += [
        way(95, [ll(1500, -1700), ll(1500, -1300)], highway="residential", name="測試路"),
        way(96, [ll(1300, -1500), ll(1700, -1500)], highway="residential", name="範例街"),
    ]
    b = Builder(data)
    entry = {"ref": "北區/測試兒童遊戲場", "name": "測試兒童遊戲場", "district": None, "address": "測試路、範例街"}
    b.city = _city([entry])
    new, _ = b.place_by_address([entry], [])
    assert "/" not in new[0]["id"]


def test_manual_parking_added_unless_osm_has_it(tmp_path, monkeypatch):
    from pipeline import build_data
    osm_lot = {p["osm"]["id"]: p for p in Builder(raw()).build()}[10]["parking"][0]["location"]
    lots = [{"id": "m1", "name": "手動停車場", "lat": osm_lot["lat"] + 0.0006, "lng": osm_lot["lng"]},  # ~65 m away
            {"id": "m2", "name": "重複", "lat": osm_lot["lat"] + 0.0001, "lng": osm_lot["lng"]}]  # ~11 m: OSM wins
    (tmp_path / "raw").mkdir()
    (tmp_path / "raw" / "manual_parking.json").write_text(json.dumps({"lots": lots[:1]}))
    # admin page lots (D1 -> sitegen.pull_admin) have numeric-ish ids, a capacity and a fee
    (tmp_path / "raw" / "admin_parking.json").write_text(json.dumps({"lots": lots[1:] + [
        {"id": "admin-3", "name": "後台新增", "lat": osm_lot["lat"] - 0.0006, "lng": osm_lot["lng"], "capacity": 40, "fee": "yes"}]}))
    monkeypatch.setattr(build_data, "DATA", tmp_path)
    p = {p["osm"]["id"]: p for p in Builder(raw()).build()}[10]
    manual = [x for x in p["parking"] if x["method"] == "manual"]
    assert sorted(x["name"] for x in manual) == ["後台新增", "手動停車場"] and all(x["osm"] is None for x in manual)
    admin = next(x for x in manual if x["name"] == "後台新增")
    assert admin["capacity"] == 40 and admin["fee"] == "yes"
    assert "重複" not in [x["name"] for x in p["parking"]]


def test_manual_park_added_unless_already_listed(parks):
    lng, lat = P.lnglat(1200, -600)
    e = {"id": 7, "name": "新親子公園", "lat": lat, "lng": lng, "address": "測試路", "equipment": ["鞦韆"],
         "source": "https://example.org/news", "added_at": "2026-12-04"}
    b = Builder(raw())
    b.manual_parks = [e]
    built = {p["id"]: p for p in b.build()}
    p = built["nt-m7"]
    assert (p["name"], p["name_source"], p["osm"], p["playground_mapped"]) == ("新親子公園", "manual", None, False)
    assert p["playground"]["equipment"] == ["鞦韆"] and p["address"] == "測試路"
    assert p["rain_cover"]["source"] == "https://example.org/news"
    jsonschema = pytest.importorskip("jsonschema")
    from pathlib import Path
    schema = json.loads((Path(__file__).parent.parent / "schema" / "park.schema.json").read_text())
    jsonschema.validate(json.loads(json.dumps(p)), schema)
    # On top of a listed playground, or the same name nearby: not added twice.
    others = [q for q in built.values() if q["id"] != "nt-m7"]
    at = next(q for q in others if q["kind"] == "playground")["location"]
    assert b.place_manual([{**e, "lat": at["lat"], "lng": at["lng"]}], others) == []
    lng2, lat2 = P.lnglat(1300, -600)
    assert b.place_manual([{**e, "id": 8, "lat": lat2, "lng": lng2}], [p]) == []
