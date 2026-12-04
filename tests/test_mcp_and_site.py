import json
import re
from pathlib import Path

import pytest

import mcp_server.server as srv
import sitegen.build_site as bs
from pipeline import config
from pipeline.build_data import Builder, combine_meta, write_outputs

from .fixture import P, raw


def taipei_registry():
    lng, lat = P.lnglat(1500, 900)
    return {"kind": "playgrounds", "fetched_at": "2026-10-13T00:00:00+00:00", "source": "https://data.gov.tw/dataset/136476",
            "publisher": "臺北市政府工務局公園路燈工程管理處", "title": "臺北市公園設施資料（兒童遊戲場）", "license": "政府資料開放授權條款第1版",
            "entries": [{"ref": "1500900", "name": "官方小公園", "district": "測試區", "address": None, "management": "測試所",
                         "phone": None, "lat": lat, "lng": lng, "equipment": {"鞦韆": 2}}]}


@pytest.fixture(scope="module")
def dataset(tmp_path_factory):
    """Two regions built from the same synthetic map: newtaipei (nt-*) and taipei (tp-*)."""
    d = tmp_path_factory.mktemp("data")
    parks, metas, casters = [], [], []
    for b in (Builder(raw()), Builder(raw(), taipei_registry(), config.REGIONS["taipei"])):
        mine = b.build()
        parks += mine
        metas.append(b.meta(mine))
        casters += b.casters_geojson(mine)["features"]
    write_outputs(parks, combine_meta(metas), d, casters=casters)
    return d


@pytest.fixture
def loaded(dataset, monkeypatch):
    meta, parks = bs.load_dataset(dataset)
    payload = {"meta": meta, "parks": parks}
    monkeypatch.setattr(srv, "load", lambda: payload)
    return payload


def test_search_rain_cover(loaded):
    r = srv.search_parks(need_rain_cover=True)
    assert sorted(x["id"] for x in r["results"]) == ["nt-w10", "tp-w10"]
    r = srv.search_parks(region="newtaipei", need_rain_cover=True)
    assert [x["id"] for x in r["results"]] == ["nt-w10"]
    assert r["as_of"] and r["disclaimer"]


def test_search_min_shade_uses_time(loaded):
    noon = srv.search_parks(min_shade=0.6, when="2026-12-15T12:10")
    assert "nt-w20" in [x["id"] for x in noon["results"]]
    night = srv.search_parks(min_shade=0.6, when="2026-12-15T20:00")
    assert night["slot_note"] and all(x["rain_cover"] is True for x in night["results"])


def test_search_by_distance_and_chargers(loaded):
    lat, lng = 25.07, 121.36
    r = srv.search_parks(region="newtaipei", lat=lat, lng=lng, radius_km=0.2, need_fast_charger=True)
    assert [x["id"] for x in r["results"]] == ["nt-w10"]
    assert r["results"][0]["distance_km"] < 0.05


def test_get_tools(loaded):
    assert srv.get_park("nope")["error"] == "not_found"
    t = srv.get_shade_timeline("nt-w20", 12)
    assert len(t["slots"]) == 24 and t["slots"][12]["start"] == "12:00"
    assert all(c["speed"] in ("fast", "both") for c in srv.get_nearby_chargers("nt-w10", "fast")["chargers"])
    p = srv.get_nearby_parking("nt-w10")
    assert p["parking"][0]["name"] == "測試停車場"
    assert p["realtime"]["available"] is False  # no TDX credentials in tests


def test_mcp_server_registers_tools(loaded):
    pytest.importorskip("mcp.server.mcpserver")
    import asyncio

    tools = asyncio.run(srv.build_server().list_tools())
    assert {t.name for t in tools} == {f.__name__ for f in srv.TOOLS}


def test_site_build(dataset, tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "DATA", dataset)
    monkeypatch.setattr(bs, "OG_CACHE", tmp_path / "og-cache")
    out = tmp_path / "public"
    bs.build(out)
    page = (out / "parks" / "nt-w10" / "index.html").read_text()
    assert "application/ld+json" in page and "現在去適合嗎" in page and "附近有什麼" in page
    ld = json.loads(page.split('<script type="application/ld+json">')[1].split("</script>")[0])
    assert ld["@type"] == "Playground" and ld["geo"]["latitude"]
    assert "GPTBot" in (out / "robots.txt").read_text()
    # Link previews: the park's own card when it could be drawn (Pillow + a CJK font), else the site card.
    og = page.split('property="og:image" content="')[1].split('"')[0]
    if (out / "og" / "parks" / "nt-w10.png").exists():
        assert og.startswith(f"{bs.SITE_URL}/og/parks/nt-w10.png?v=")
    else:
        assert og.startswith(f"{bs.SITE_URL}/static/og.png?v=")
    assert 'content="' + bs.SITE_URL + '/static/og.png?v=' in (out / "index.html").read_text()
    # A real 404 page (Cloudflare Pages otherwise serves the home page with 200), with links that work at any depth.
    us = (out / "about-us" / "index.html").read_text()
    assert "關於我們" in us and '"AboutPage"' in us and "/about-us/" in (out / "sitemap.xml").read_text()
    assert 'href="../about-us/"' in (out / "terms" / "index.html").read_text()  # footer link on every page
    nf = (out / "404.html").read_text()
    assert 'name="robots" content="noindex"' in nf and 'href="/static/style.css' in nf and "../" not in nf
    terms = (out / "terms" / "index.html").read_text()
    assert "免責聲明" in terms and "隱私權" in terms and "ODbL" in terms and "/terms/" in (out / "sitemap.xml").read_text()
    assert "terms/" in page  # footer link on every page
    # Parents' reports: without a Turnstile key the form stays hidden; the Function route is allowed.
    assert "這裡有遊戲場嗎" in page and "回報功能即將開放" in page and 'id="reportForm"' not in page
    assert "/api/reports" in (out / "_routes.json").read_text()
    # Tracking routes (docs/TRACKING.md): without them in _routes.json the Functions never run.
    assert "/api/track" in (out / "_routes.json").read_text()
    assert "/go/*" in (out / "_routes.json").read_text()
    monkeypatch.setattr(bs, "TURNSTILE_SITE_KEY", "1x00000000000000000000AA")
    out2 = tmp_path / "public2"
    bs.build(out2)
    page2 = (out2 / "parks" / "nt-w10" / "index.html").read_text()
    assert 'id="reportForm"' in page2 and "challenges.cloudflare.com/turnstile" in page2 and "溜滑梯" in page2
    assert "/parks/nt-w20/" in (out / "sitemap.xml").read_text()
    assert "快充" in (out / "llms-full.txt").read_text()
    tiles = json.loads((out / "api" / "casters" / "index.json").read_text())
    assert tiles["tiles"] and all((out / "api" / "casters" / f"{k}.geojson").exists() for k in tiles["tiles"])
    regions = json.loads((out / "api" / "regions" / "index.json").read_text())
    assert [r["id"] for r in regions] == ["newtaipei", "taipei"]
    tp = json.loads((out / "api" / "regions" / "taipei.geojson").read_text())
    assert tp["features"] and all(f["id"].startswith("tp-") for f in tp["features"])
    official = (out / "parks" / "tp-o1500900" / "index.html").read_text()
    assert "官方小公園" in official and "鞦韆 2" in official and "OpenStreetMap 尚未標示" in official
    assert "臺北市" in (out / "llms.txt").read_text() and "新北市" in (out / "llms.txt").read_text()
    assert "Access-Control-Allow-Origin" in (out / "_headers").read_text()
    assert "/admin/*\n  X-Frame-Options: DENY" in (out / "_headers").read_text()
    assert json.loads((out / "openapi.json").read_text())["openapi"].startswith("3.1")
    assert not (dataset / "parks.json").exists()
    full = json.loads((out / "api" / "regions" / "taipei.json").read_text())
    assert full["meta"]["region"]["id"] == "taipei" and all(p["id"].startswith("tp-") and "shade_timetable" in p for p in full["parks"])
    allp = json.loads((out / "api" / "parks.json").read_text())
    assert len(allp["parks"]) == len(list((dataset / "parks").glob("*.json")))
    assert all("shade_timetable" not in p and "level" in p for p in allp["parks"])
    assert "regions/taipei.json" in (out / "llms.txt").read_text()
    # Google Maps links are added by the site build: park JSON, region GeoJSON (popups) and the park page.
    assert full["parks"][0]["google_maps_url"].startswith("https://www.google.com/maps/search/")
    assert all(f["properties"]["gmaps"] for f in tp["features"])
    assert "google.com/maps/search/" in page and "google.com/maps/dir/" in page
    assert all(f["properties"]["nav"] for f in tp["features"])


def test_google_maps_link_uses_real_names_only():
    from urllib.parse import unquote

    from sitegen.links import google_maps_url
    parks = {p["osm"]["id"]: p for p in Builder(raw()).build()}
    named = unquote(google_maps_url(parks[70]))  # OSM-named park
    assert named.startswith("https://www.google.com/maps/search/?api=1&query=") and "測試公園" in named
    p = dict(parks[30], name="遊戲場（近測試路）", name_source="nearest_street", park_name=None, official=None)
    assert unquote(google_maps_url(p)).endswith(f"{p['location']['lat']},{p['location']['lng']}")


def test_og_card_facts():
    """What a park's preview card says: this month's shadiest window first, honest when there is none."""
    from sitegen.og_cards import card_facts, slot_class
    def park(row, rain=False, level="C"):
        return {"name": "測試公園", "region": {"city": "臺北市", "district": "大安區"}, "level": level,
                "rain_cover": {"value": rain}, "shade_timetable": {"slots": {"7": row}},
                "amenities": {"toilet": {"value": True, "distance_m": 20}}, "parking": [{"distance_m": 300}]}
    shady = [None, 0.1] + [0.1] * 6 + [0.8] * 6 + [0.1] * 8 + [None, None]
    c = card_facts(park(shady), 7, bs.best_daytime)
    assert c["headline"] == "7 月最陰涼 10:00–13:00" and c["place"] == "臺北市大安區"
    assert c["chips"] == ["廁所就在旁邊", "停車 300m"]
    sunny = [None, 0.1] + [0.0] * 20 + [None, None]
    assert card_facts(park(sunny), 7, bs.best_daytime)["headline"] == "7 月白天少有遮陰，建議早晚去"
    assert card_facts(park(sunny, rain=True), 7, bs.best_daytime)["headline"] == "下雨也能玩，有遮蔽"
    assert card_facts(park([None] * 24), 7, bs.best_daytime)["headline"] == "遮陰資料不足"
    assert [slot_class(v, i) for v, i in ((None, 10), (0.9, 2), (0.9, 10), (0.4, 10), (0.1, 10))] == ["night", "weak", "hi", "mid", "lo"]


def test_admin_page_and_overrides(dataset, tmp_path, monkeypatch):
    """Edits from /admin/ (pulled into data/admin_overrides.json) reach the park page, the park JSON and
    the map; the admin page and its park list are built, and /stats/ points to it."""
    monkeypatch.setattr(bs, "DATA", dataset)
    monkeypatch.setattr(bs, "OG_CACHE", tmp_path / "og-cache")
    _, parks = bs.load_dataset(dataset)
    cand = next(p for p in parks if p["kind"] == "park")
    edits = {"overrides": [
        {"park_id": cand["id"], "verdict": "yes", "equipment": ["溜滑梯", "滑索"], "updated_at": "2026-12-01T00:00:00Z"},
        {"park_id": "nt-w10", "verdict": "no", "equipment": None, "updated_at": "2026-12-01T00:00:00Z"},
    ]}
    f = dataset / "admin_overrides.json"
    f.write_text(json.dumps(edits, ensure_ascii=False))
    try:
        out = tmp_path / "public"
        bs.build(out)
    finally:
        f.unlink()
    page = (out / "parks" / cand["id"] / "index.html").read_text()
    assert "遊具（已確認）" in page and "滑索" in page and "還沒有人標在地圖上" not in page
    rec = json.loads((out / "api" / "parks" / f"{cand['id']}.json").read_text())
    assert rec["kind"] == "playground" and rec["admin"]["method"] == "admin" and rec["playground"]["equipment"] == ["溜滑梯", "滑索"]
    assert "已確認這裡沒有兒童遊戲場" in (out / "parks" / "nt-w10" / "index.html").read_text()
    region = cand["region"]["id"]
    feat = next(x for x in json.loads((out / "api" / "regions" / f"{region}.geojson").read_text())["features"] if x["id"] == cand["id"])
    assert feat["properties"]["kind"] == "playground"
    admin = (out / "admin" / "index.html").read_text()
    assert 'content="noindex,nofollow"' in admin and "static/admin.js" in admin
    idx = json.loads((out / "admin" / "parks.json").read_text())
    row = next(r for r in idx["parks"] if r[0] == cand["id"])
    assert row[4] == "playground" and row[5] == ["溜滑梯", "滑索"] and "鞦韆" in idx["vocab"]
    assert "/admin/" not in (out / "sitemap.xml").read_text()
    assert "/admin/api/*" in (out / "_routes.json").read_text()
    assert "/api/equipment" in (out / "_routes.json").read_text()  # the report form's live option list
    assert "/stats/ /admin/#stats 301" in (out / "_redirects").read_text() and not (out / "stats").exists()


def test_weather_accepts_every_district_in_the_data():
    root = Path(__file__).resolve().parent.parent
    js = (root / "functions" / "api" / "weather.js").read_text()
    allowed = {c: set(d.split()) for c, d in re.findall(r'"(..[市縣])": "([^"]+)",', js)}
    for f in (root / "data" / "parks").glob("*.json"):
        region = json.loads(f.read_text())["region"]
        assert region["district"] in allowed[region["city"]], f.name
