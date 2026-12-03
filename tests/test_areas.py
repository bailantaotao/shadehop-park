from sitegen import areas


def park(i, shade, **kw):
    slots = {str(m): [None] * 4 + [shade] * 19 + [None] for m in range(1, 13)}
    return {"id": f"tp-w{i}", "name": f"公園{i}", "kind": "playground", "indoor": False, "location": {"lat": 25.0, "lng": 121.5},
            "region": {"city": "臺北市", "district": "內湖區"}, "shade_timetable": {"slots": slots}, "best_shade_windows": {},
            "rain_cover": {"value": False}, "amenities": {}, "parking": [], **kw}


def test_area_pages_rank_and_leave_out():
    parks = [park(i, 0.1 * i) for i in range(1, 10)]
    parks += [park(20, 1.0, kind="park"), park(21, 1.0, indoor=True), park(22, 1.0, admin={"verdict": "no"})]
    parks[0]["parking"] = [{"distance_m": 10, "access": "customers"}, {"distance_m": 90, "access": None}]
    parks[1]["parking"] = [{"distance_m": 151, "access": None}]
    parks[2]["rain_cover"] = {"value": True}
    (a,) = areas.area_pages(parks, 6)
    assert a["slug"] == "taipei-neihu" and a["total"] == 9 and a["unsure"] == 1
    assert [r["id"] for r in a["windows"][2]["rows"]] == ["tp-w9", "tp-w8", "tp-w7", "tp-w6"]
    assert [(r["id"], r["parking_m"]) for r in a["near_lot"]] == [("tp-w1", 90)]
    assert [r["id"] for r in a["rain"]] == ["tp-w3"]
    assert "4 座" in a["answer"] and len(a["year"]) == 12


def test_area_pages_need_enough_parks():
    assert areas.area_pages([park(i, 1.0) for i in range(areas.MIN_PARKS - 1)], 6) == []


def test_slugs_are_unique():
    assert len(set(areas.SLUGS.values())) == len(areas.SLUGS)


def test_no_page_when_nothing_is_ever_shaded():
    assert areas.area_pages([park(i, 0.0) for i in range(9)], 6) == []
