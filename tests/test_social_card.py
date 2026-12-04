"""The social card draws only what the park data contains."""
import json
from pathlib import Path

from sitegen import social_card as sc

ROOT = Path(__file__).resolve().parent.parent


def load(pid):
    return json.loads((ROOT / "data/parks" / f"{pid}.json").read_text())


def test_equipment_only_from_official_registry():
    assert sc.equipment_items(load("hcy-w492346303")) is None  # no registry entry: draw nothing
    assert sc.equipment_items(load("nt-w239613955")) is None
    names = [n for n, _ in sc.equipment_items(load("hc-w1531809158"))]
    assert any("沙坑" in n for n in names)


def test_no_trees_unless_listed():
    assert sc.tree_count(load("tp-o3036242769171")) == 1
    assert sc.tree_count(load("hc-w1531809158")) == 0


def test_scene_marks_unknown_equipment():
    f = sc.facts(load("hcy-w492346303"), 12)
    assert "遊具待確認" in sc.scene(f)
    assert "遊具待確認" not in sc.scene(sc.facts(load("hc-w1531809158"), 12))
